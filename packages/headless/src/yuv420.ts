// RGB to 8-bit 4:2:0 Y'CbCr (BT.709, limited range) made by the engine, and the player's way back, so a film's encode
// and the look check that judges it use one conversion (KB-LOOK-RAIL-CHROMA1).
//
// A plain 4:2:0 conversion filters Cb and Cr down to one sample per 2 x 2 block and keeps each pixel's luma. Where a
// dark thin shape crosses a saturated colour (conifer needles against a fire wall) the block's chroma is mostly the
// colour's, and the dark pixel comes back the wrong hue (dark orange turns red-brown), clipped on the way back to RGB.
// `chroma: 'sharp'` instead chooses each block's Cb and Cr and each pixel's Y' so that the frame a player decodes
// (bilinear chroma from the stated siting, the matrix, the clamp) is as close to the source as it can be, by CIE76
// colour difference: each pixel's Y' is the best one for the chroma it will be decoded with (luma adjustment), and
// each block's chroma is moved by Gauss-Newton steps on the squared colour error of the pixels that read it, a step
// kept only when that error falls, weighted so the sum of colour differences falls (L1: it leaves fewer pixels
// visibly off than the sum of squares, which spreads a miss over its neighbours). Blocks whose pixels all decode
// within 3 already keep the plain result.
//
// Sources (clean room, papers and specifications only):
// - J. Strom, J. Samuelsson, K. Dovstam, "Luma Adjustment for High Dynamic Range Video", Data Compression Conference
//   (DCC) 2016, https://ieeexplore.ieee.org/document/7786165 : after chroma subsampling, choose each pixel's luma so
//   the decoded pixel (with the upsampled chroma) matches the source.
// - K. Chung, Y. Lee, W. Chien, "Improved gradient descent-based chroma subsampling method for color images in VVC",
//   arXiv:2009.10934 (2020), https://arxiv.org/abs/2009.10934 : subsampled chroma chosen by gradient descent on the
//   error after the decoder's known upsampling.
// - S. Wang, K. Gu, S. Ma, W. Lin, X. Liu, W. Gao, "Joint Chroma Downsampling and Upsampling for Screen Content
//   Image", IEEE TCSVT 26(9), 2016, https://doi.org/10.1109/TCSVT.2015.2478706 : the downsampler designed around the
//   upsampler's error.
// - ITU-R BT.709-6 (matrix and limited range); ITU-T H.273 (2016) 8.7 chroma_sample_loc_type (0: left column, between
//   rows; 1: centre); CIE 15:2004 (CIELAB, CIE76 difference); IEC 61966-2-1 (sRGB transfer).
import { rangeError } from '../../shared/errors.js';

/** Where a chroma sample sits: `'left'` (H.273 type 0, the H.264 default) or `'center'` (type 1). */
export type ChromaSiting = 'left' | 'center';

/** Options of {@link toYuv420}. */
export interface Yuv420Options {
  /** `'sharp'` (default): chroma and luma chosen so the decoded frame matches the source. `'average'`: the plain
   * linear filter (left siting: 1, 2, 1 across and 1, 1 down; centre: the 2 x 2 mean) and each pixel's own luma. */
  chroma?: 'sharp' | 'average';
  /** Chroma siting the stream states and the player reads. Default `'left'`. */
  siting?: ChromaSiting;
  /** Rounds of the sharp search (luma, then chroma). Default 4. */
  rounds?: number;
}

/** An 8-bit I420 picture: Y (width x height), then Cb and Cr (each width / 2 x height / 2), limited range. */
export interface Yuv420 {
  width: number;
  height: number;
  siting: ChromaSiting;
  y: Uint8Array;
  cb: Uint8Array;
  cr: Uint8Array;
}

// A block is searched when a pixel reading it decodes more than 3 (CIE76) from the source with the plain picture; below
// that the plain one is kept (on the rail-line frames a trigger of 1 searched 45 percent of the blocks for 0.02 points).
const ACTIVE2 = 3 ** 2;
const KR = 0.2126,
  KB = 0.0722,
  KG = 0.7152,
  // R = Y + CR_R cr, B = Y + CB_B cb, G = Y - CB_G cb - CR_G cr (BT.709, normalised Y in 0..1, cb and cr in -0.5..0.5).
  CR_R = 2 * (1 - KR),
  CB_B = 2 * (1 - KB),
  CB_G = (KB * CB_B) / KG,
  CR_G = (KR * CR_R) / KG;

// sRGB decoding to linear by table (4096 steps, linear between them): the sharp search calls it millions of times.
const STEPS = 4096,
  LINEAR = new Float32Array(STEPS + 2);
for (let i = 0; i <= STEPS + 1; i++) {
  const c = Math.min(i / STEPS, 1);
  LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const linear = (c: number) => {
  const f = c * STEPS,
    i = f | 0;
  return LINEAR[i] + (LINEAR[i + 1] - LINEAR[i]) * (f - i);
};
const cieF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** CIELAB (D65) of a gamma-encoded RGB pixel in 0..1, written to `out` at `o`. */
function labOf(r: number, g: number, b: number, out: Float64Array, o: number) {
  const lr = linear(r),
    lg = linear(g),
    lb = linear(b),
    fx = cieF((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047),
    fy = cieF(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb),
    fz = cieF((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  out[o] = 116 * fy - 16;
  out[o + 1] = 500 * (fx - fy);
  out[o + 2] = 200 * (fy - fz);
}

const scratch = new Float64Array(3);
/** Squared CIE76 difference between the pixel a player decodes from Y', Cb, Cr (code values) and `lab` at `o`. */
function error2(Y: number, U: number, V: number, lab: Float32Array, o: number): number {
  const yn = (Y - 16) / 219,
    cb = (U - 128) / 224,
    cr = (V - 128) / 224;
  labOf(clamp01(yn + CR_R * cr), clamp01(yn - CB_G * cb - CR_G * cr), clamp01(yn + CB_B * cb), scratch, 0);
  const dl = scratch[0] - lab[o],
    da = scratch[1] - lab[o + 1],
    db = scratch[2] - lab[o + 2];
  return dl * dl + da * da + db * db;
}

/** Per column (or row): the two chroma samples a pixel reads and the second one's weight. */
function taps(pixels: number, samples: number, offset: number) {
  const i0 = new Int32Array(pixels),
    i1 = new Int32Array(pixels),
    t = new Float32Array(pixels);
  for (let p = 0; p < pixels; p++) {
    const f = Math.min(Math.max((p - offset) / 2, 0), samples - 1),
      a = Math.floor(f);
    i0[p] = a;
    i1[p] = Math.min(a + 1, samples - 1);
    t[p] = f - a;
  }
  return { i0, i1, t };
}

function checkSize(width: number, height: number, what: string) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width % 2 || height % 2)
    throw rangeError(`${what} needs an even width and height of at least 2, got ${width} x ${height}`, 'headless');
}

/**
 * The 4:2:0 picture of 8-bit RGB(A) `pixels` (`channels` 4 or 3 per pixel, sRGB-encoded, full range), BT.709 at
 * limited range. Even width and height only (H.264 4:2:0 codes sizes in steps of two). Deterministic.
 */
export function toYuv420(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  { chroma = 'sharp', siting = 'left', rounds = 4 }: Yuv420Options = {},
  channels: 3 | 4 = 4,
): Yuv420 {
  checkSize(width, height, 'toYuv420');
  if (pixels.length !== width * height * channels)
    throw rangeError(`toYuv420: ${pixels.length} values for ${width} x ${height} x ${channels}`, 'headless');
  if (chroma !== 'sharp' && chroma !== 'average')
    throw rangeError(`toYuv420: chroma must be 'sharp' or 'average', got ${String(chroma)}`, 'headless');
  if (siting !== 'left' && siting !== 'center')
    throw rangeError(`toYuv420: siting must be 'left' or 'center', got ${String(siting)}`, 'headless');
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > 64)
    throw rangeError(`toYuv420: rounds must be a whole number from 0 to 64, got ${rounds}`, 'headless');
  const n = width * height,
    cw = width / 2,
    ch = height / 2,
    yf = new Float32Array(n),
    cbf = new Float32Array(n),
    crf = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += channels) {
    const r = pixels[j] / 255,
      g = pixels[j + 1] / 255,
      b = pixels[j + 2] / 255,
      y = KR * r + KG * g + KB * b;
    yf[i] = y;
    cbf[i] = (b - y) / CB_B;
    crf[i] = (r - y) / CR_R;
  }
  // The plain filter: the transpose of the player's bilinear read for left siting (1, 2, 1 across, 1, 1 down), the
  // 2 x 2 mean for centre siting; taps past the edge are left out and the rest renormalised.
  const U = new Float32Array(cw * ch),
    V = new Float32Array(cw * ch),
    across = siting === 'left' ? [-1, 0, 1] : [0, 1],
    weight = siting === 'left' ? [0.25, 0.5, 0.25] : [0.5, 0.5];
  for (let j = 0; j < ch; j++)
    for (let i = 0; i < cw; i++) {
      let su = 0,
        sv = 0,
        sw = 0;
      for (let dy = 0; dy < 2; dy++)
        for (let k = 0; k < across.length; k++) {
          const x = 2 * i + across[k],
            y = 2 * j + dy;
          if (x < 0 || x >= width) continue;
          const w = weight[k] * 0.5;
          su += w * cbf[y * width + x];
          sv += w * crf[y * width + x];
          sw += w;
        }
      U[j * cw + i] = Math.min(240, Math.max(16, 128 + (224 * su) / sw));
      V[j * cw + i] = Math.min(240, Math.max(16, 128 + (224 * sv) / sw));
    }
  const Y = new Uint8Array(n);
  for (let i = 0; i < n; i++) Y[i] = Math.round(16 + 219 * yf[i]);
  if (chroma === 'sharp') sharpen(pixels, channels, width, height, siting, rounds, Y, U, V);
  const cb = new Uint8Array(cw * ch),
    cr = new Uint8Array(cw * ch);
  for (let k = 0; k < cw * ch; k++) {
    cb[k] = Math.round(U[k]);
    cr[k] = Math.round(V[k]);
  }
  if (chroma === 'sharp') {
    // Luma again for the rounded chroma, so each pixel's Y' is the best one for what the player reads.
    const lab = labPlane(pixels, channels, n),
      { read } = reader(width, height, siting);
    const Ur = Float32Array.from(cb),
      Vr = Float32Array.from(cr);
    for (let p = 0; p < n; p++) {
      const [u, v] = read(Ur, Vr, p);
      Y[p] = bestLuma(Y[p], u, v, lab, p * 3, 2);
    }
  }
  return { width, height, siting, y: Y, cb, cr };
}

function labPlane(pixels: ArrayLike<number>, channels: number, n: number): Float32Array {
  const lab = new Float32Array(n * 3);
  for (let p = 0, j = 0; p < n; p++, j += channels) {
    labOf(pixels[j] / 255, pixels[j + 1] / 255, pixels[j + 2] / 255, scratch, 0);
    lab[p * 3] = scratch[0];
    lab[p * 3 + 1] = scratch[1];
    lab[p * 3 + 2] = scratch[2];
  }
  return lab;
}

/** The player's bilinear chroma read for pixel `p`, and the samples and weights behind it. */
function reader(width: number, height: number, siting: ChromaSiting) {
  const cw = width / 2,
    ch = height / 2,
    tx = taps(width, cw, siting === 'left' ? 0 : 0.5),
    ty = taps(height, ch, 0.5),
    pair = [0, 0];
  const read = (Up: Float32Array, Vp: Float32Array, p: number): number[] => {
    const x = p % width,
      y = (p - x) / width,
      a = ty.i0[y] * cw,
      b = ty.i1[y] * cw,
      c = tx.i0[x],
      d = tx.i1[x],
      s = tx.t[x],
      t = ty.t[y];
    pair[0] = (Up[a + c] * (1 - s) + Up[a + d] * s) * (1 - t) + (Up[b + c] * (1 - s) + Up[b + d] * s) * t;
    pair[1] = (Vp[a + c] * (1 - s) + Vp[a + d] * s) * (1 - t) + (Vp[b + c] * (1 - s) + Vp[b + d] * s) * t;
    return pair;
  };
  /** The weight sample `k` has in pixel `p`'s read. */
  const weightOf = (k: number, p: number): number => {
    const x = p % width,
      y = (p - x) / width,
      i = k % cw,
      j = (k - i) / cw,
      wx = (tx.i0[x] === i ? 1 - tx.t[x] : 0) + (tx.i1[x] === i ? tx.t[x] : 0),
      wy = (ty.i0[y] === j ? 1 - ty.t[y] : 0) + (ty.i1[y] === j ? ty.t[y] : 0);
    return wx * wy;
  };
  return { read, weightOf };
}

/** The luma code (16 to 235) whose decoded pixel with chroma `u`, `v` is closest to the source, by pattern search. */
function bestLuma(start: number, u: number, v: number, lab: Float32Array, o: number, first = 16): number {
  let y = Math.min(235, Math.max(16, start)),
    e = error2(y, u, v, lab, o);
  for (let step = first; step >= 1; step >>= 1)
    for (let moved = true; moved; ) {
      moved = false;
      for (const s of [step, -step]) {
        const c = y + s;
        if (c < 16 || c > 235) continue;
        const ec = error2(c, u, v, lab, o);
        if (ec < e) {
          e = ec;
          y = c;
          moved = true;
        }
      }
    }
  return y;
}

/** The sharp search (see the file's head). Changes `Y`, `U` and `V` in place. */
function sharpen(
  pixels: ArrayLike<number>,
  channels: number,
  width: number,
  height: number,
  siting: ChromaSiting,
  rounds: number,
  Y: Uint8Array,
  U: Float32Array,
  V: Float32Array,
) {
  const n = width * height,
    cw = width / 2,
    ch = height / 2,
    lab = labPlane(pixels, channels, n),
    { read, weightOf } = reader(width, height, siting),
    // The pixels that read sample (i, j): columns 2i - 1 to 2i + 1 (left) or 2i - 1 to 2i + 2 (centre), rows 2j - 1
    // to 2j + 2; the weight test drops the ones that do not.
    x0 = siting === 'left' ? -1 : -1,
    x1 = siting === 'left' ? 1 : 2;
  const support = (k: number): number[] => {
    const i = k % cw,
      j = (k - i) / cw,
      out: number[] = [];
    for (let y = 2 * j - 1; y <= 2 * j + 2; y++)
      for (let x = 2 * i + x0; x <= 2 * i + x1; x++)
        if (x >= 0 && y >= 0 && x < width && y < height && weightOf(k, y * width + x) > 0) out.push(y * width + x);
    return out;
  };
  // Active samples: any pixel they feed decodes more than 3 (CIE76, ACTIVE2) from the source with the plain picture.
  const active = new Uint8Array(cw * ch);
  for (let p = 0; p < n; p++) {
    const [u, v] = read(U, V, p);
    if (error2(Y[p], u, v, lab, p * 3) <= ACTIVE2) continue;
    const x = p % width,
      y = (p - x) / width;
    for (let j = Math.max(0, (y >> 1) - 1); j <= Math.min(ch - 1, (y >> 1) + 1); j++)
      for (let i = Math.max(0, (x >> 1) - 1); i <= Math.min(cw - 1, (x >> 1) + 1); i++) active[j * cw + i] = 1;
  }
  const list: number[] = [];
  for (let k = 0; k < cw * ch; k++) if (active[k]) list.push(k);
  if (!list.length) return;
  const supports = list.map(support),
    // Each pixel the active samples feed, once (a pixel reads up to four samples).
    seen = new Uint8Array(n),
    touched: number[] = [];
  for (const pts of supports)
    for (const p of pts)
      if (!seen[p]) {
        seen[p] = 1;
        touched.push(p);
      }
  const supportError = (pts: number[]) => {
    let e = 0;
    for (const p of pts) {
      const [u, v] = read(U, V, p);
      e += Math.sqrt(error2(Y[p], u, v, lab, p * 3));
    }
    return e;
  };
  const H = 0.5; // code values: the step of the numerical Jacobian
  for (let round = 0; round < rounds; round++) {
    // Luma adjustment for the pixels the active samples feed: a wide search first, then near the last answer, as a
    // round moves the chroma a little.
    for (const p of touched) {
      const [u, v] = read(U, V, p);
      Y[p] = bestLuma(Y[p], u, v, lab, p * 3, round === 0 ? 16 : 4);
    }
    // Chroma: one damped Gauss-Newton step per active sample, in raster order, kept only when it lowers the error.
    for (let s = 0; s < list.length; s++) {
      const k = list[s],
        pts = supports[s];
      let huu = 0,
        huv = 0,
        hvv = 0,
        gu = 0,
        gv = 0;
      const base = new Float64Array(3),
        du = new Float64Array(3),
        dv = new Float64Array(3);
      for (const p of pts) {
        const w = weightOf(k, p),
          [u, v] = read(U, V, p),
          yn = (Y[p] - 16) / 219,
          o = p * 3;
        const decode = (uu: number, vv: number, out: Float64Array) => {
          const cb = (uu - 128) / 224,
            cr = (vv - 128) / 224;
          labOf(clamp01(yn + CR_R * cr), clamp01(yn - CB_G * cb - CR_G * cr), clamp01(yn + CB_B * cb), out, 0);
        };
        decode(u, v, base);
        decode(u + H, v, du);
        decode(u, v + H, dv);
        // Iteratively reweighted: each pixel's squared residual weighted by 1 / its colour difference, so the step
        // lowers the sum of differences (L1), which leaves fewer pixels visibly off than the sum of squares does.
        const e = Math.hypot(base[0] - lab[o], base[1] - lab[o + 1], base[2] - lab[o + 2]),
          irls = 1 / Math.max(e, 0.5);
        for (let c = 0; c < 3; c++) {
          const r = (base[c] - lab[o + c]) * Math.sqrt(irls),
            ju = ((du[c] - base[c]) / H) * w * Math.sqrt(irls),
            jv = ((dv[c] - base[c]) / H) * w * Math.sqrt(irls);
          huu += ju * ju;
          huv += ju * jv;
          hvv += jv * jv;
          gu += ju * r;
          gv += jv * r;
        }
      }
      const damp = 1e-3 * (huu + hvv) + 1e-9,
        a = huu + damp,
        d = hvv + damp,
        det = a * d - huv * huv;
      if (!(det > 0)) continue;
      const stepU = -(d * gu - huv * gv) / det,
        stepV = -(a * gv - huv * gu) / det,
        u0 = U[k],
        v0 = V[k],
        before = supportError(pts);
      let kept = false;
      for (let scale = 1; scale >= 0.125 && !kept; scale /= 2) {
        U[k] = Math.min(240, Math.max(16, u0 + scale * stepU));
        V[k] = Math.min(240, Math.max(16, v0 + scale * stepV));
        if (supportError(pts) < before) kept = true;
      }
      if (!kept) {
        U[k] = u0;
        V[k] = v0;
      }
    }
  }
}

/**
 * The 8-bit RGBA frame a player shows for `picture`: chroma read bilinearly from its siting, BT.709 at limited range
 * to full-range RGB, each channel clamped and rounded.
 */
export function fromYuv420(picture: Yuv420): Uint8ClampedArray {
  const { width, height, siting, y, cb, cr } = picture;
  checkSize(width, height, 'fromYuv420');
  if (y.length !== width * height || cb.length !== (width * height) / 4 || cr.length !== cb.length)
    throw rangeError('fromYuv420: plane sizes do not match the picture', 'headless');
  const n = width * height,
    out = new Uint8ClampedArray(n * 4),
    U = Float32Array.from(cb),
    V = Float32Array.from(cr),
    { read } = reader(width, height, siting);
  for (let p = 0; p < n; p++) {
    const [u, v] = read(U, V, p),
      yn = (y[p] - 16) / 219,
      cbn = (u - 128) / 224,
      crn = (v - 128) / 224,
      o = p * 4;
    out[o] = Math.round(clamp01(yn + CR_R * crn) * 255);
    out[o + 1] = Math.round(clamp01(yn - CB_G * cbn - CR_G * crn) * 255);
    out[o + 2] = Math.round(clamp01(yn + CB_B * cbn) * 255);
    out[o + 3] = 255;
  }
  return out;
}

/** The I420 bytes ffmpeg's `-f rawvideo -pix_fmt yuv420p` reads: Y, then Cb, then Cr. */
export function i420Bytes(picture: Yuv420): Uint8Array {
  const out = new Uint8Array(picture.y.length + 2 * picture.cb.length);
  out.set(picture.y, 0);
  out.set(picture.cb, picture.y.length);
  out.set(picture.cr, picture.y.length + picture.cb.length);
  return out;
}
