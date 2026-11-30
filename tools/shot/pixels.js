// Pixel maths of the shot tool's capture (tools/shot/driver.js runs it in the page; tests/shot-file.test.js runs it in
// Node): sub-frames summed in linear light, a cubic (Mitchell-Netravali) downsample of the colour from the supersampled
// canvas to the shot's size and an area-filter one of its masks, and one encode to 8-bit sRGB with a blue-noise dither.
// The functions use no imports and nothing of this module but each other, because render.mjs installs their source in
// the page together (pixelScript).
//
// Sources: accumulation of sub-frames over the shutter, Haeberli and Akeley, "The accumulation buffer: hardware support
// for high-quality rendering", SIGGRAPH 1990. Area (box) resampling in linear light, Wolberg, "Digital Image Warping",
// IEEE Computer Society Press 1990, chapter 5. The colour's reconstruction filter: Mitchell and Netravali,
// "Reconstruction Filters in Computer Graphics", SIGGRAPH 1988 (the B, C family, here B = 5/24, C = 19/48 on its line
// B + 2C = 1); Keys, "Cubic Convolution Interpolation for Digital Image Processing", IEEE TASSP 29(6), 1981,
// https://doi.org/10.1109/TASSP.1981.1163711 (B = 0, Catmull-Rom, used first: it rang to black, KB-SHOT-RESOLVE2);
// a bound measured and not taken, Zalesak, "Fully multidimensional flux-corrected transport algorithms for fluids",
// J. Comput. Phys. 31(3), 1979. Overlays laid over the resolved frame: Porter and Duff, "Compositing Digital Images",
// SIGGRAPH 1984, https://doi.org/10.1145/964965.808606 (premultiplied over); Blinn, "Compositing, Part 1: Theory",
// IEEE CG&A 14(5), 1994; and the upscalers' rule that the UI is drawn at the output size over the upscaled frame, not
// at the render size under it (AMD FidelityFX Super Resolution 3 manual, UI composition, GPUOpen 2023; NVIDIA DLSS
// Frame Generation's UI colour and alpha inputs at the back buffer's size, Streamline programming guide). Spaces measured and not taken, Karis, "High Quality Temporal
// Supersampling", SIGGRAPH 2014 Advances in Real-Time Rendering; Pharr, Jakob and Humphreys, "Physically Based Rendering", 4th ed.,
// 2023, section 8.8 (filters over a pixel's samples); compared by ISO 12233:2017 slanted-edge MTF (Burns, "Slanted-Edge
// MTF for Digital Camera and Scanner Analysis", PICS 2000), KB-SHOT-RESOLVE1 in docs/limits.md. The sRGB transfer
// functions, IEC 61966-2-1:1999. Blue-noise dither arrays by the void-and-cluster method, Ulichney, "The
// void-and-cluster method for dither array generation", Proc. SPIE 1913, 1993; blue noise for dithering, Ulichney, "Dithering with blue noise", Proc. IEEE 76(1), 1988. The
// triangular (TPDF) dither: Lipshitz, Wannamaker and Vanderkooy, "Quantization and Dither: A Theoretical Survey", J.
// AES 40(5), 1992; Wannamaker, Lipshitz, Vanderkooy and Wright, "A Theory of Nonsubtractive Dither", IEEE TSP 48(2),
// 2000, https://doi.org/10.1109/78.823966; blue noise remapped to the triangular law, Wronski, "Dithering part three:
// real world 2D quantization dithering", 2016, and Gjoel and Svendsen, "Low Complexity, High Fidelity: INSIDE
// Rendering", GDC 2016.

/** sRGB-encoded 0 to 1 to linear light (IEC 61966-2-1). */
export function srgbToLinear(v) {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/** Linear light to sRGB-encoded 0 to 1 (IEC 61966-2-1). */
export function linearToSrgb(v) {
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/**
 * The area filter from `from` pixels to `to` pixels along one axis: output pixel j covers input [j, j + 1) * from / to
 * and takes each input pixel by the share of it inside that span. Returns, per output pixel, its first input pixel
 * and weights that add up to 1, flat: `first[j]`, `count[j]`, and `weights` from `offset[j]`.
 */
export function areaWeights(from, to) {
  const scale = from / to,
    first = new Int32Array(to),
    count = new Int32Array(to),
    offset = new Int32Array(to),
    list = [];
  for (let j = 0; j < to; j++) {
    const a = j * scale,
      b = (j + 1) * scale,
      start = Math.floor(a),
      end = Math.min(from, Math.ceil(b - 1e-9));
    first[j] = start;
    offset[j] = list.length;
    for (let i = start; i < end; i++) list.push((Math.min(b, i + 1) - Math.max(a, i)) / scale);
    count[j] = end - start;
  }
  return { first, count, offset, weights: Float64Array.from(list) };
}

/**
 * The colour's resolve filter from `from` pixels to `to` pixels along one axis, laid out like `areaWeights`: Mitchell
 * and Netravali's cubic at B = 5/24, C = 19/48, two output pixels either side of output pixel j's centre, read at the
 * input pixels' centres and scaled to add up to 1 (a pixel at the frame's edge loses the taps beyond it). It keeps the
 * detail under half the Nyquist rate as the films' 1.5x box did (slanted-edge MTF at 0.25 cycles a pixel 0.87, the box
 * 0.86) and lets almost nothing above Nyquist fold back as single bright or dark pixels (0.05 to 0.08 at 0.75 cycles, the
 * 2x box 0.36), and its sharpness is the same at every step, where the box's blurs at a step that is not a whole number
 * (KB-SHOT-RESOLVE1, KB-SHOT-RESOLVE2). At the same size it is the identity. The last weight takes what rounding leaves,
 * so the weights summed in order are exactly 1 and a flat field stays exact.
 */
export function cubicWeights(from, to) {
  const scale = from / to,
    // Upsampling reads the input at its own spacing; downsampling stretches the kernel over the output's.
    span = Math.max(scale, 1),
    first = new Int32Array(to),
    count = new Int32Array(to),
    offset = new Int32Array(to),
    list = [];
  // Mitchell and Netravali's cubic at B = 5/24, C = 19/48 (on their line B + 2C = 1), times 6; the scale goes with the
  // normalising below.
  const kernel = (x) => {
    const t = Math.abs(x);
    return t < 1
      ? ((31 / 4) * t - 105 / 8) * t * t + 67 / 12
      : t < 2
        ? (((-31 / 12) * t + 105 / 8) * t - 43 / 2) * t + 67 / 6
        : 0;
  };
  // At the same size there is nothing to resample: the canvas is kept as it is (a cubic with B above 0 does not
  // interpolate, so filtering would only blur it).
  if (from === to)
    return {
      first: Int32Array.from({ length: to }, (_, j) => j),
      count: new Int32Array(to).fill(1),
      offset: Int32Array.from({ length: to }, (_, j) => j),
      weights: new Float64Array(to).fill(1),
    };
  for (let j = 0; j < to; j++) {
    const centre = (j + 0.5) * scale,
      start = Math.max(0, Math.ceil(centre - 2 * span - 0.5)),
      end = Math.min(from - 1, Math.floor(centre + 2 * span - 0.5)),
      taps = [];
    let total = 0;
    for (let i = start; i <= end; i++) {
      const w = kernel((i + 0.5 - centre) / span);
      taps.push(w);
      total += w;
    }
    first[j] = start;
    offset[j] = list.length;
    count[j] = taps.length;
    let sum = 0;
    for (let k = 0; k < taps.length; k++) {
      const w = k === taps.length - 1 ? 1 - sum : taps[k] / total;
      list.push(w);
      sum += w;
    }
  }
  return { first, count, offset, weights: Float64Array.from(list) };
}

/**
 * Adds one sub-frame to `sum` (linear RGB, three floats a pixel): 8-bit sRGB RGBA bytes through a 256-entry table, or
 * half floats (`rgba16float`, sRGB-encoded, clamped to 0 to 1) from `half` with `stride` 16-bit words a row.
 */
export function addSubframe(sum, { width, height, rgba, half, stride }) {
  if (rgba) {
    const table = new Float64Array(256);
    for (let k = 0; k < 256; k++) table[k] = srgbToLinear(k / 255);
    for (let p = 0, q = 0; p < width * height; p++, q += 4) {
      sum[p * 3] += table[rgba[q]];
      sum[p * 3 + 1] += table[rgba[q + 1]];
      sum[p * 3 + 2] += table[rgba[q + 2]];
    }
    return;
  }
  const value = (bits) => {
    const exponent = (bits >> 10) & 31,
      fraction = bits & 1023;
    if (bits & 0x8000 || (exponent === 31 && fraction)) return 0;
    const v = exponent === 0 ? fraction * 2 ** -24 : exponent === 31 ? 1 : (1 + fraction / 1024) * 2 ** (exponent - 15);
    return srgbToLinear(v >= 1 ? 1 : v);
  };
  for (let y = 0; y < height; y++)
    for (let x = 0, at = y * stride, p = y * width * 3; x < width; x++, at += 4, p += 3) {
      sum[p] += value(half[at]);
      sum[p + 1] += value(half[at + 1]);
      sum[p + 2] += value(half[at + 2]);
    }
}

/**
 * The kept frame from the summed sub-frames: the mean of `count` sub-frames, the cubic filter (`cubicWeights`) from
 * `width` x `height` to `outWidth` x `outHeight`, then one encode to 8-bit sRGB with the blue-noise dither `noise` (ranks 0 to n - 1 of a
 * `noiseSize` square, tiled; each channel reads it at its own offset), remapped to a triangular law two levels wide so
 * the dither's noise does not depend on where a colour falls between two codes, so the step from float to 8 bits leaves no
 * bands in slow gradients. Returns RGBA bytes, alpha 255, row 0 at the top. `precise` (a Float32Array of
 * `outWidth` x `outHeight` x 3), when given, takes the same frame before the dither and the 8 bits: RGB, sRGB coded 0 to
 * 1, for the look checks that need more than 8 bits (KB-LOOK-TV-TINTRES1). `overlay` (`outWidth` x `outHeight` RGBA bytes,
 * premultiplied, sRGB coded: @margoengine/ui's `UiRenderer.renderLayer`) is laid over the resolved frame before the dither
 * by Porter and Duff's over, `o + (1 - a) * f`, so captions and cards drawn at the output size never pass through the
 * cubic: in the supersampled canvas its negative lobes took the dark box beside a white letter below 0, which the encode
 * clipped to black (KB-SHOT-RESOLVE3).
 */
export function resolveFrame({ sum, width, height, count, outWidth, outHeight, noise, noiseSize, precise, overlay }) {
  if (precise && precise.length !== outWidth * outHeight * 3)
    throw new RangeError(`precise holds ${precise.length} floats, not ${outWidth} x ${outHeight} x 3`);
  if (overlay && overlay.length !== outWidth * outHeight * 4)
    throw new RangeError(`the overlay holds ${overlay.length} bytes, not ${outWidth} x ${outHeight} x 4`);
  // The colour takes the cubic of cubicWeights (KB-SHOT-RESOLVE1, KB-SHOT-RESOLVE2); its overshoot past 1 at a hard edge
  // and undershoot below 0 are clipped by the encode below (KB-SHOT-RESOLVE3: a pixel can still clip to black). Masks,
  // motion and nearness keep the area filter: they are shares of the footprint.
  const across = cubicWeights(width, outWidth),
    down = cubicWeights(height, outHeight),
    rows = new Float32Array(outWidth * height * 3);
  for (let y = 0; y < height; y++)
    for (let j = 0; j < outWidth; j++) {
      let r = 0,
        g = 0,
        b = 0;
      for (
        let k = 0, at = (y * width + across.first[j]) * 3, w = across.offset[j];
        k < across.count[j];
        k++, at += 3, w++
      ) {
        const weight = across.weights[w];
        r += sum[at] * weight;
        g += sum[at + 1] * weight;
        b += sum[at + 2] * weight;
      }
      const to = (y * outWidth + j) * 3;
      rows[to] = r;
      rows[to + 1] = g;
      rows[to + 2] = b;
    }
  const out = new Uint8ClampedArray(outWidth * outHeight * 4),
    levels = noiseSize * noiseSize,
    // Channel offsets into the dither tile, far apart so the three channels' dithers are not one pattern.
    shift = [
      [0, 0],
      [Math.floor(noiseSize / 2) + 3, Math.floor(noiseSize / 3)],
      [Math.floor(noiseSize / 3), Math.floor(noiseSize / 2) + 5],
    ];
  const line = new Float64Array(outWidth * 3);
  for (let i = 0; i < outHeight; i++) {
    line.fill(0);
    for (let k = 0; k < down.count[i]; k++) {
      const weight = down.weights[down.offset[i] + k] / count,
        from = (down.first[i] + k) * outWidth * 3;
      for (let q = 0; q < line.length; q++) line[q] += rows[from + q] * weight;
    }
    const noiseRow = [0, 1, 2].map((c) => ((i + shift[c][1]) % noiseSize) * noiseSize);
    for (let x = 0; x < outWidth; x++)
      for (let c = 0; c < 3; c++) {
        const v = line[x * 3 + c],
          scene = v <= 0 ? 0 : v >= 1 ? 1 : linearToSrgb(v),
          at = (i * outWidth + x) * 4,
          // The overlay over the resolved scene, both sRGB coded, as the UI pass blends over an 8-bit canvas.
          cover = overlay ? overlay[at + 3] : 0,
          encoded = cover ? overlay[at + c] / 255 + (1 - cover / 255) * scene : scene,
          rank = noise[noiseRow[c] + ((x + shift[c][0]) % noiseSize)],
          u = (rank + 0.5) / levels,
          // The rank's uniform u through the inverse CDF of the triangular law on (-1, 1): a dither two levels wide
          // whose error power is the same, 1/4 of a level squared, wherever the value falls between two codes
          // (KB-SHOT-DITHERMOD1). A rectangular one level wide left a value on a code with no noise at all. A value
          // clipped to 0 or 1 stays exact: it holds nothing below the code, and the crush and clip checks own it.
          // A pixel the overlay covers whole is its own code, exact, as the UI draws it on an 8-bit canvas.
          t =
            encoded <= 0 || encoded >= 1 || cover === 255
              ? 0
              : u < 0.5
                ? Math.sqrt(2 * u) - 1
                : 1 - Math.sqrt(2 - 2 * u),
          level = Math.round(encoded * 255 + t);
        out[(i * outWidth + x) * 4 + c] = level < 0 ? 0 : level > 255 ? 255 : level;
        // The dither is for the 8-bit frame only: the precise frame keeps the encoded value as it is.
        if (precise) precise[(i * outWidth + x) * 3 + c] = encoded;
      }
    for (let x = 0; x < outWidth; x++) out[(i * outWidth + x) * 4 + 3] = 255;
  }
  return out;
}

/**
 * `overlay` (premultiplied RGBA bytes, sRGB coded) over the RGBA bytes `rgba` of the same size, in place, by Porter and
 * Duff's over in coded values, rounded to the nearest level: the frame a canvas at the output size shows when the UI is
 * drawn on it. Alpha stays 255.
 */
export function overlayBytes(rgba, overlay) {
  if (overlay.length !== rgba.length)
    throw new RangeError(`the overlay holds ${overlay.length} bytes, the frame ${rgba.length}`);
  for (let p = 0; p < rgba.length; p += 4) {
    const cover = overlay[p + 3];
    if (!cover) continue;
    for (let c = 0; c < 3; c++) rgba[p + c] = Math.round(overlay[p + c] + ((255 - cover) * rgba[p + c]) / 255);
  }
  return rgba;
}

/**
 * An 8-bit grey mask from `width` x `height` to `outWidth` x `outHeight` by the area filter (coverage at the edges).
 * Coverage rounds to the nearest level with an exact half rounding down (127.5 to 127), so 128 and above (the look
 * masks' inside, @margoengine/headless/look) means more than half the pixel is covered: two masks that never share a
 * sample (plants and lit ground) never both read inside, where rounding half up put a half-and-half edge pixel in both
 * (KB-LOOK-MASKTIE1). The 1e-7 takes up the float error of the weights, so a sum that is half in exact maths ties.
 */
export function resampleMask({ grey, width, height, outWidth, outHeight }) {
  if (width === outWidth && height === outHeight) return grey;
  const across = areaWeights(width, outWidth),
    down = areaWeights(height, outHeight),
    out = new Uint8Array(outWidth * outHeight);
  for (let i = 0; i < outHeight; i++)
    for (let j = 0; j < outWidth; j++) {
      let v = 0;
      for (let a = 0; a < down.count[i]; a++)
        for (let b = 0; b < across.count[j]; b++)
          v +=
            grey[(down.first[i] + a) * width + across.first[j] + b] *
            down.weights[down.offset[i] + a] *
            across.weights[across.offset[j] + b];
      out[i * outWidth + j] = Math.max(0, Math.ceil(v - 0.5 - 1e-7));
    }
  return out;
}

/**
 * Two floats a pixel (a velocity's x and y) from `width` x `height` to `outWidth` x `outHeight`, each output pixel the
 * area-weighted mean of its footprint: the motion of what the pixel shows, as the frame's own filter mixes its colour.
 */
export function resampleVector({ vector, width, height, outWidth, outHeight }) {
  if (width === outWidth && height === outHeight) return vector;
  const across = areaWeights(width, outWidth),
    down = areaWeights(height, outHeight),
    out = new Float32Array(outWidth * outHeight * 2);
  for (let i = 0; i < outHeight; i++)
    for (let j = 0; j < outWidth; j++) {
      let x = 0,
        y = 0;
      for (let a = 0; a < down.count[i]; a++)
        for (let b = 0; b < across.count[j]; b++) {
          const w = down.weights[down.offset[i] + a] * across.weights[across.offset[j] + b],
            k = ((down.first[i] + a) * width + across.first[j] + b) * 2;
          x += vector[k] * w;
          y += vector[k + 1] * w;
        }
      out[(i * outWidth + j) * 2] = x;
      out[(i * outWidth + j) * 2 + 1] = y;
    }
  return out;
}

/**
 * A light image (one float a pixel: linear luminance, any scale) from `width` x `height` to `outWidth` x `outHeight`,
 * each output pixel the area-weighted mean of its footprint, as the frame's own resolve mixes the light it shows.
 */
export function resampleLight({ value, width, height, outWidth, outHeight }) {
  if (width === outWidth && height === outHeight) return value;
  const across = areaWeights(width, outWidth),
    down = areaWeights(height, outHeight),
    out = new Float32Array(outWidth * outHeight);
  for (let i = 0; i < outHeight; i++)
    for (let j = 0; j < outWidth; j++) {
      let v = 0;
      for (let a = 0; a < down.count[i]; a++)
        for (let b = 0; b < across.count[j]; b++)
          v +=
            value[(down.first[i] + a) * width + across.first[j] + b] *
            down.weights[down.offset[i] + a] *
            across.weights[across.offset[j] + b];
      out[i * outWidth + j] = v;
    }
  return out;
}

/**
 * A nearness mask (a larger value is a nearer surface, 0 is nothing drawn) from `width` x `height` to `outWidth` x
 * `outHeight`: each output pixel takes the largest value its footprint covers, so a silhouette pixel holds the nearest
 * surface's own distance and never a mix with the background's, which is no distance at all.
 */
export function resampleNearness({ value, width, height, outWidth, outHeight }) {
  if (width === outWidth && height === outHeight) return value;
  const across = areaWeights(width, outWidth),
    down = areaWeights(height, outHeight),
    out = new Float32Array(outWidth * outHeight);
  for (let i = 0; i < outHeight; i++)
    for (let j = 0; j < outWidth; j++) {
      let v = 0;
      for (let a = 0; a < down.count[i]; a++)
        for (let b = 0; b < across.count[j]; b++) {
          const read = value[(down.first[i] + a) * width + across.first[j] + b];
          if (read > v) v = read;
        }
      out[i * outWidth + j] = v;
    }
  return out;
}

/**
 * A `size` x `size` blue-noise dither array by the void-and-cluster method (Ulichney 1993): ranks 0 to size^2 - 1, each
 * once, so a threshold at any level gives an even scatter with no clumps. Toroidal Gaussian energy of `sigma` pixels;
 * the starting pattern is seeded (mulberry32), so the array is the same on every machine.
 */
export function blueNoise(size = 64, { sigma = 1.5, seed = 1 } = {}) {
  const n = size * size,
    kernel = new Float64Array(n);
  for (let dy = 0; dy < size; dy++)
    for (let dx = 0; dx < size; dx++) {
      const x = Math.min(dx, size - dx),
        y = Math.min(dy, size - dy);
      kernel[dy * size + dx] = Math.exp(-(x * x + y * y) / (2 * sigma * sigma));
    }
  const energy = new Float64Array(n),
    on = new Uint8Array(n),
    splat = (p, sign) => {
      const px = p % size,
        py = (p - px) / size;
      for (let y = 0; y < size; y++) {
        const row = ((y - py + size) % size) * size;
        for (let x = 0; x < size; x++) energy[y * size + x] += sign * kernel[row + ((x - px + size) % size)];
      }
    };
  const tightest = () => {
    let best = -1;
    for (let p = 0; p < n; p++) if (on[p] && (best < 0 || energy[p] > energy[best])) best = p;
    return best;
  };
  const emptiest = () => {
    let best = -1;
    for (let p = 0; p < n; p++) if (!on[p] && (best < 0 || energy[p] < energy[best])) best = p;
    return best;
  };
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const start = Math.max(1, Math.floor(n / 10));
  for (let placed = 0; placed < start; ) {
    const p = Math.floor(random() * n);
    if (on[p]) continue;
    on[p] = 1;
    splat(p, 1);
    placed++;
  }
  // The initial binary pattern: move the tightest cluster's point to the largest void until it lands where it was.
  for (let round = 0; round < n; round++) {
    const from = tightest();
    on[from] = 0;
    splat(from, -1);
    const to = emptiest();
    on[to] = 1;
    splat(to, 1);
    if (to === from) break;
  }
  const prototype = on.slice(),
    base = energy.slice(),
    rank = new Uint16Array(n);
  // Phase 1: ranks below the starting count, removing the tightest cluster each time.
  for (let r = start - 1; r >= 0; r--) {
    const p = tightest();
    on[p] = 0;
    splat(p, -1);
    rank[p] = r;
  }
  on.set(prototype);
  energy.set(base);
  // Phases 2 and 3: the rest, filling the largest void each time (the tightest cluster of the empty pixels past half,
  // which is the same pixel: the two energies add up to a constant on the torus).
  for (let r = start; r < n; r++) {
    const p = emptiest();
    on[p] = 1;
    splat(p, 1);
    rank[p] = r;
  }
  return rank;
}
