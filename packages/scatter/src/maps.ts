// Texture maps for Scatter (`ScatterOptions.textures`): a scanned plant or rock drawn with its glTF 2.0 metallic-roughness
// maps (base colour with an alpha MASK cut-out, a tangent-space normal map and an occlusion-roughness-metal map) instead
// of one flat colour per part. Everything here is pure: the option checks, the mip chains built on the CPU and the WGSL
// edits that Scatter applies to its lit colour pass and its shadow pass.
//
// Sources (clean room, from the papers and the specification):
// - Khronos glTF 2.0 specification (2021), sections 3.9.2 to 3.9.6: baseColorFactor times the base colour texture,
//   roughness in G and metalness in B of the metallicRoughness texture, occlusion in R scaling indirect light only,
//   alphaMode MASK with alphaCutoff (default 0.5) and doubleSided back faces with flipped normals.
//   https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
// - C. Schueler, "Normal Mapping Without Precomputed Tangents", ShaderX5 (2006), and the follow-up note (2013):
//   the cotangent frame from screen derivatives of position and texture coordinate, so a mesh needs no tangents.
//   http://www.thetenthplanet.de/archives/1180
//   The frame is divided by the sign of its determinant, so it holds with WebGPU's y-down screen derivatives
//   (the note assumes y up) and on mirrored meshes. Green follows grad(-v), up the image, as glTF 2.0 section 3.9.3
//   puts it (UV (0, 0) at the upper left, normal-map +Y up), the same frame as shared/tangent-frame.js
//   (KB-SCATTER-NORMALGREEN1: it followed grad(v) and tilted every normal map's green the wrong way).
// - M. Mikkelsen, "Bump Mapping Unparametrized Surfaces on the GPU", JGT 2010: the surface-gradient form the frame
//   above is a case of. https://doi.org/10.1080/2151237X.2010.10390356
// - I. Castano, "Computing Alpha Mipmaps" (2010): each mip level's alpha is scaled so the share of texels passing the
//   cut-off matches the full-size image, so cut-out foliage does not thin out and vanish with distance.
//   http://www.ludicon.com/castano/blog/articles/computing-alpha-mipmaps/
// - C. Wyman and M. McGuire, "Hashed Alpha Testing", I3D 2017 / JCGT 6(2): why plain mips of alpha lose coverage
//   (the problem the scaling above answers). https://jcgt.org/published/0006/02/02/
//   A ring drawn with `alphaCoverage` takes their test itself on one sample and in the depth-only passes: the threshold
//   a hash of the texture coordinate quantised at the pixel's footprint, at the two powers of two either side of it and
//   blended, with the paper's correction of the blend's distribution (section 4), so a texel of alpha a is drawn on a
//   share a of the pixels it covers and the pattern holds still as the camera moves. The hash is the paper's 2D one.
// - Alpha to coverage on a multisampled target (the hardware form of the same, ARB_multisample, OpenGL 1.3, 2001):
//   the raw alpha is the share of samples covered, so a soft bake's fractional alpha (a board texel the leaves partly
//   cover) keeps its partial coverage. Such areas take plain box-filtered alpha in their mips, the mean coverage, not
//   Castano's rescale for a cut.
import { rangeError, typeError } from '../../shared/errors.js';
import { occludeAmbient } from '../../shared/occlude-ambient.js';

declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number };

/** An image a scatter map can be made from: decoded pixels (RGBA, 8 bits a channel, rows top first) or an image the
 * browser can draw (ImageBitmap, image element, canvas). */
export type ScatterImage =
  | { readonly width: number; readonly height: number; readonly data: Uint8Array | Uint8ClampedArray }
  | ImageBitmap
  | OffscreenCanvas
  | HTMLCanvasElement
  | HTMLImageElement;

/**
 * Texture maps of a scatter mesh (`ScatterOptions.textures`), as a glTF metallic-roughness material reads them. The
 * scatter's `material` colour, roughness and metalness multiply the maps (glTF factors); give a textured mesh a white
 * material colour to show the map as authored. Needs `material`.
 */
export interface ScatterTextures {
  /** Texture coordinates, two per vertex (glTF TEXCOORD_0), one array per LOD ring geometry or one for all three. */
  readonly uvs: ArrayLike<number> | readonly [ArrayLike<number>, ArrayLike<number>, ArrayLike<number>];
  /** Base colour in sRGB with alpha (glTF baseColorTexture). Default white. */
  readonly baseColor?: ScatterImage;
  /** Tangent-space normal map, OpenGL convention (glTF normalTexture, green up). Default flat. */
  readonly normal?: ScatterImage;
  /** Occlusion in R, roughness in G, metalness in B (glTF occlusion and metallicRoughness textures packed). Default
   * white (no occlusion; the material's roughness and metalness as they are). */
  readonly occlusionRoughnessMetal?: ScatterImage;
  /**
   * Alpha cut-off (glTF alphaMode MASK): pixels with base colour alpha below it are not drawn, in the colour pass and
   * in the shadow casters, so leaf cards cast leaf-shaped shadows. 0 draws every pixel (OPAQUE). Default 0.5 when
   * `baseColor` is given, else 0.
   */
  readonly alphaCutoff?: number;
  /**
   * Draw the base colour's alpha as coverage instead of cutting at `alphaCutoff`, one flag for every ring or one per
   * ring (near, middle, far): alpha to coverage on a multisampled target, a hashed alpha test (Wyman and McGuire 2017)
   * on one sample and in the shadow casters, and plain box-filtered alpha in the mips of the texels only those rings
   * draw (the uv rectangles they reach and no cut ring reaches). For soft alpha baked as coverage, as the far boards of
   * `broadleafLevels(species, {softAlpha: true})`. Needs `baseColor`. Default false.
   */
  readonly alphaCoverage?: boolean | readonly [boolean, boolean, boolean];
}

/** A map's mip chain: RGBA8 levels, full size first. */
export interface MipChain {
  readonly width: number;
  readonly height: number;
  readonly levels: Uint8Array[];
}

const isImage = (v: unknown): boolean =>
  typeof v === 'object' &&
  v !== null &&
  ((ArrayBuffer.isView((v as { data?: unknown }).data) &&
    Number.isInteger((v as { width: number }).width) &&
    Number.isInteger((v as { height: number }).height)) ||
    typeof (v as { width?: unknown }).width === 'number');

/** Checks `textures` against the ring geometries' vertex counts; returns the three uv arrays as Float32Array. */
export function checkTextures(textures: unknown, vertexCounts: readonly number[]): Float32Array[] {
  if (typeof textures !== 'object' || textures === null || Array.isArray(textures))
    throw typeError('Scatter textures must be an object with uvs and maps', 'scatter');
  const t = textures as ScatterTextures;
  for (const key of ['baseColor', 'normal', 'occlusionRoughnessMetal'] as const)
    if (t[key] !== undefined && !isImage(t[key]))
      throw typeError(
        `Scatter textures.${key} must be an ImageBitmap, canvas, image or { width, height, data }`,
        'scatter',
      );
  const cut = t.alphaCutoff ?? 0;
  if (!Number.isFinite(cut) || cut < 0 || cut > 1)
    throw rangeError('Scatter textures.alphaCutoff must be 0 to 1', 'scatter');
  const ac = t.alphaCoverage;
  if (
    ac !== undefined &&
    typeof ac !== 'boolean' &&
    !(Array.isArray(ac) && ac.length === 3 && ac.every((v) => typeof v === 'boolean'))
  )
    throw typeError('Scatter textures.alphaCoverage must be a boolean or three (near, middle, far)', 'scatter');
  if (coverageRings(t).some(Boolean) && !t.baseColor)
    throw typeError('Scatter textures.alphaCoverage needs a baseColor map whose alpha it draws', 'scatter');
  const ring = (t.uvs as ArrayLike<unknown>)?.[0];
  const list =
    typeof ring === 'object' && ring !== null ? (t.uvs as readonly ArrayLike<number>[]) : [t.uvs, t.uvs, t.uvs];
  if (list.length !== 3) throw typeError('Scatter textures.uvs is one array or three (near, middle, far)', 'scatter');
  return list.map((uv, i) => {
    if (!uv || typeof (uv as ArrayLike<number>).length !== 'number')
      throw typeError('Scatter textures.uvs must hold numbers, two per vertex', 'scatter');
    const a = Float32Array.from(uv as ArrayLike<number>);
    if (a.length !== vertexCounts[i] * 2)
      throw rangeError(
        `Scatter textures.uvs ring ${i} holds ${a.length / 2} coordinates for ${vertexCounts[i]} vertices`,
        'scatter',
      );
    if (!a.every(Number.isFinite)) throw rangeError('Scatter textures.uvs must be finite numbers', 'scatter');
    return a;
  });
}

/** Which rings (near, middle, far) draw their alpha as coverage (`textures.alphaCoverage`). */
export const coverageRings = (t: ScatterTextures): [boolean, boolean, boolean] => {
  const a = t.alphaCoverage ?? false;
  return typeof a === 'boolean' ? [a, a, a] : [a[0], a[1], a[2]];
};

/**
 * Level-0 texels of a `width` by `height` map that only coverage rings draw: inside the uv rectangle of a ring in
 * `soft` and outside every other ring's (a rectangle reaching past 0 to 1 takes the whole axis, as the sampler repeats
 * it). Undefined when no texel is.
 */
export function plainTexels(
  uvs: readonly Float32Array[],
  soft: readonly boolean[],
  width: number,
  height: number,
): Uint8Array | undefined {
  if (!soft.some(Boolean)) return undefined;
  const rect = (uv: Float32Array): number[] | undefined => {
    let u0 = Infinity,
      u1 = -Infinity,
      v0 = Infinity,
      v1 = -Infinity;
    for (let i = 0; i < uv.length; i += 2) {
      u0 = Math.min(u0, uv[i]);
      u1 = Math.max(u1, uv[i]);
      v0 = Math.min(v0, uv[i + 1]);
      v1 = Math.max(v1, uv[i + 1]);
    }
    if (!(u1 >= u0)) return undefined;
    const wide = u0 < 0 || u1 > 1,
      tall = v0 < 0 || v1 > 1;
    return [
      wide ? 0 : Math.max(0, Math.floor(u0 * width)),
      wide ? width : Math.min(width, Math.ceil(u1 * width)),
      tall ? 0 : Math.max(0, Math.floor(v0 * height)),
      tall ? height : Math.min(height, Math.ceil(v1 * height)),
    ];
  };
  const mask = new Uint8Array(width * height);
  const paint = (r: number[] | undefined, value: number) => {
    if (r) for (let y = r[2]; y < r[3]; y++) mask.fill(value, y * width + r[0], y * width + r[1]);
  };
  uvs.forEach((uv, i) => soft[i] && paint(rect(uv), 1));
  uvs.forEach((uv, i) => !soft[i] && paint(rect(uv), 0));
  return mask.includes(1) ? mask : undefined;
}

/** The cut-off a textures option draws with. */
export const cutoffOf = (t: ScatterTextures): number => t.alphaCutoff ?? (t.baseColor ? 0.5 : 0);

/** Interleaves a ring's 24-byte core vertices (position, normal) with its uvs: 32 bytes a vertex. */
export function interleave(vertices: Float32Array, uvs: Float32Array): Float32Array {
  const n = vertices.length / 6,
    out = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) {
    out.set(vertices.subarray(i * 6, i * 6 + 6), i * 8);
    out[i * 8 + 6] = uvs[i * 2];
    out[i * 8 + 7] = uvs[i * 2 + 1];
  }
  return out;
}

const toLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  toLinear[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const toSrgb = (l: number): number => {
  const c = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
};

/** Texels of rows y0..y1 and columns x0..x1 of a level `w` wide whose alpha scaled by `scale` reaches `cut`. */
function covered(
  level: Uint8Array,
  w: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cut: number,
  scale: number,
  plain?: Uint8Array,
): number {
  let n = 0;
  const limit = (cut * 255) / scale; // float division: share only
  for (let y = y0; y < y1; y++)
    for (let x = x0, i = (y * w + x0) * 4 + 3; x < x1; x++, i += 4) if (level[i] >= limit && !plain?.[y * w + x]) n++;
  return n;
}

/** Plain texels of rows y0..y1 and columns x0..x1 of a level `w` wide (0 without a mask). */
function plainOut(mask: Uint8Array | undefined, w: number, x0: number, y0: number, x1: number, y1: number): number {
  let n = 0;
  if (mask) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += mask[y * w + x];
  return n;
}

// Alpha mips keep coverage per block of this many texels a side of each level, against the same area of level 0.
const COVERAGE_BLOCK = 8;

/**
 * The mip chain of an RGBA8 image, each level a 2x2 box of the one above (odd sizes clamp at the edge). `kind` picks the
 * filter: `'color'` averages sRGB colour in linear light and, with `cut` > 0, rescales each level's alpha so its
 * coverage at `cut` matches level 0 (Castano 2010); `'normal'` averages and renormalises the vectors; `'data'` averages.
 * The alpha scale is found per block of 8 x 8 texels of the level against the same area of level 0, not once for the
 * whole level (KB-SCATTER-MIPCOVER1): one scale matches only the total, so on an atlas whose areas lose coverage at
 * different rates (a broadleaf's leaf tiles beside its far ring's baked boards) one area thinned while another
 * thickened to make up for it, and editing one area moved the other. Yuksel's alpha distribution ("Alpha Distribution
 * for Alpha Testing", PACMCGIT 1(1), I3D 2018, https://doi.org/10.1145/3203185) keeps coverage local by spreading
 * alpha between neighbouring texels; the block scale is our own, a cheaper form of the same aim, found in both
 * directions so a block that gained coverage in the box filter is thinned as one that lost it is thickened.
 */
export function mipChain(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  kind: 'color' | 'normal' | 'data',
  cut = 0,
  plain?: Uint8Array,
): MipChain {
  if (!(width > 0 && height > 0 && data.length === width * height * 4))
    throw rangeError('Scatter texture data must hold width x height RGBA texels', 'scatter');
  const levels = [Uint8Array.from(data)],
    scaled = kind === 'color' && cut > 0;
  // Plain texels (drawn as coverage, box-filtered as they are) count in no block: a summed-area table of them.
  const flatSum = scaled && plain ? new Float64Array((width + 1) * (height + 1)) : undefined;
  if (flatSum && plain)
    for (let y = 0; y < height; y++)
      for (let x = 0, row = 0; x < width; x++) {
        row += plain[y * width + x];
        flatSum[(y + 1) * (width + 1) + x + 1] = flatSum[y * (width + 1) + x + 1] + row;
      }
  const plainIn = (x0: number, y0: number, x1: number, y1: number) =>
    flatSum
      ? flatSum[y1 * (width + 1) + x1] -
        flatSum[y0 * (width + 1) + x1] -
        flatSum[y1 * (width + 1) + x0] +
        flatSum[y0 * (width + 1) + x0]
      : 0;
  // Covered texels of level 0 as a summed-area table, so any block's level-0 share is four reads.
  const sum = scaled ? new Float64Array((width + 1) * (height + 1)) : undefined;
  if (sum)
    for (let y = 0; y < height; y++)
      for (let x = 0, row = 0; x < width; x++) {
        row += levels[0][(y * width + x) * 4 + 3] >= cut * 255 && !plain?.[y * width + x] ? 1 : 0;
        sum[(y + 1) * (width + 1) + x + 1] = sum[y * (width + 1) + x + 1] + row;
      }
  let w = width,
    h = height,
    step = 1,
    // This level's plain texels: every level-0 texel under it plain.
    flat = flatSum ? plain : undefined;
  while (w > 1 || h > 1) {
    const src = levels[levels.length - 1],
      nw = Math.max(1, w >> 1),
      nh = Math.max(1, h >> 1),
      out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++) {
        const s = [0, 0, 0, 0];
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const at = (Math.min(h - 1, y * 2 + dy) * w + Math.min(w - 1, x * 2 + dx)) * 4;
            for (let c = 0; c < 4; c++) s[c] += kind === 'color' && c < 3 ? toLinear[src[at + c]] : src[at + c];
          }
        const o = (y * nw + x) * 4;
        if (kind === 'color') {
          for (let c = 0; c < 3; c++) out[o + c] = toSrgb(s[c] / 4);
          out[o + 3] = Math.round(s[3] / 4);
        } else if (kind === 'normal') {
          const v = [s[0] / 4 / 127.5 - 1, s[1] / 4 / 127.5 - 1, s[2] / 4 / 127.5 - 1], // float division: texel only
            l = Math.hypot(v[0], v[1], v[2]) || 1;
          for (let c = 0; c < 3; c++) out[o + c] = Math.round((v[c] / l + 1) * 127.5);
          out[o + 3] = Math.round(s[3] / 4);
        } else for (let c = 0; c < 4; c++) out[o + c] = Math.round(s[c] / 4);
      }
    step *= 2;
    let next: Uint8Array | undefined;
    if (flat) {
      next = new Uint8Array(nw * nh);
      for (let y = 0; y < nh; y++)
        for (let x = 0; x < nw; x++) {
          let all = 1;
          for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) all &= flat[Math.min(h - 1, y * 2 + dy) * w + Math.min(w - 1, x * 2 + dx)];
          next[y * nw + x] = all;
        }
    }
    if (sum) {
      // Each block's alpha scale: the smallest whose coverage at the cut reaches the same area's share of level 0 (in
      // whole texels, rounded up), found by bisection on its logarithm from 1/256 to 256, so a block that gained
      // coverage in the box filter is thinned as one that lost it is thickened. A block already at its share is left
      // as it is.
      for (let by = 0; by < nh; by += COVERAGE_BLOCK)
        for (let bx = 0; bx < nw; bx += COVERAGE_BLOCK) {
          const ex = Math.min(nw, bx + COVERAGE_BLOCK),
            ey = Math.min(nh, by + COVERAGE_BLOCK),
            // The block's area in level 0; the last row and column reach the edge of an odd-sized image.
            x0 = bx * step,
            y0 = by * step,
            x1 = ex === nw ? width : Math.min(width, ex * step),
            y1 = ey === nh ? height : Math.min(height, ey * step),
            area = (x1 - x0) * (y1 - y0) - plainIn(x0, y0, x1, y1),
            share =
              area > 0
                ? (sum[y1 * (width + 1) + x1] -
                    sum[y0 * (width + 1) + x1] -
                    sum[y1 * (width + 1) + x0] +
                    sum[y0 * (width + 1) + x0]) /
                  area // float division: share only
                : 0,
            // At least the share, so a feature never drops out of a block smaller than one texel of it.
            want = Math.ceil(share * ((ex - bx) * (ey - by) - plainOut(next, nw, bx, by, ex, ey)) - 1e-9);
          if (covered(out, nw, bx, by, ex, ey, cut, 1, next) === want) continue;
          let lo = -8,
            hi = 8;
          for (let k = 0; k < 24; k++) {
            const mid = (lo + hi) / 2; // float division: search only
            if (covered(out, nw, bx, by, ex, ey, cut, 2 ** mid, next) < want) lo = mid;
            else hi = mid;
          }
          const scale = 2 ** hi;
          for (let y = by; y < ey; y++)
            for (let x = bx, i = (y * nw + bx) * 4 + 3; x < ex; x++, i += 4)
              if (!next?.[y * nw + x]) out[i] = Math.min(255, Math.round(out[i] * scale));
        }
    }
    levels.push(out);
    w = nw;
    h = nh;
    flat = next;
  }
  return { width, height, levels };
}

/** RGBA8 texels of an image (decoded pixels as they are; a drawable image through a 2D canvas). */
export function pixelsOf(image: ScatterImage): { width: number; height: number; data: Uint8Array | Uint8ClampedArray } {
  const raw = image as { width: number; height: number; data?: Uint8Array | Uint8ClampedArray };
  if (raw.data && ArrayBuffer.isView(raw.data)) return { width: raw.width, height: raw.height, data: raw.data };
  const width = raw.width,
    height = raw.height,
    canvas = new OffscreenCanvas(width, height),
    ctx = canvas.getContext('2d');
  if (!ctx)
    throw typeError('Scatter textures need a 2D canvas to read an image; pass { width, height, data }', 'scatter');
  ctx.drawImage(image as CanvasImageSource, 0, 0);
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}

/** Uploads a mip chain to a new texture of `format`. */
export function uploadChain(d: GPUDevice, chain: MipChain, format: GPUTextureFormat): GPUTexture {
  let first = 0;
  while (
    chain.width >> first > d.limits.maxTextureDimension2D ||
    chain.height >> first > d.limits.maxTextureDimension2D
  )
    first++;
  const levels = chain.levels.slice(first),
    width = Math.max(1, chain.width >> first),
    height = Math.max(1, chain.height >> first),
    texture = d.createTexture({
      size: [width, height],
      format,
      mipLevelCount: levels.length,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  levels.forEach((level, mip) => {
    const w = Math.max(1, width >> mip),
      h = Math.max(1, height >> mip);
    d.queue.writeTexture({ texture, mipLevel: mip }, level as Uint8Array<ArrayBuffer>, { bytesPerRow: w * 4 }, [w, h]);
  });
  return texture;
}

/** The three maps' mip chains (a default 1x1 texel for a map not given). */
export function chainsOf(
  t: ScatterTextures,
  uvs: readonly Float32Array[] = [],
): { base: MipChain; normal: MipChain; orm: MipChain } {
  const make = (image: ScatterImage | undefined, kind: 'color' | 'normal' | 'data', fallback: number[]) => {
    if (!image) return { width: 1, height: 1, levels: [Uint8Array.from(fallback)] };
    const p = pixelsOf(image);
    return kind === 'color'
      ? mipChain(p.data, p.width, p.height, kind, cutoffOf(t), plainTexels(uvs, coverageRings(t), p.width, p.height))
      : mipChain(p.data, p.width, p.height, kind, 0);
  };
  return {
    base: make(t.baseColor, 'color', [255, 255, 255, 255]),
    normal: make(t.normal, 'normal', [128, 128, 255, 255]),
    orm: make(t.occlusionRoughnessMetal, 'data', [255, 255, 255, 255]),
  };
}

/**
 * WGSL of the hashed alpha test (Wyman and McGuire 2017): `scatterHashed(uv)` is a threshold in (0, 1] that holds
 * still on the surface, from a hash of `uv` quantised at the pixel's footprint (the larger screen rate of `uv`) at the
 * powers of two below and above it, blended by where the footprint falls between them, the blend's distribution
 * flattened back to uniform (their section 4). Call it in uniform control flow (it takes screen derivatives).
 */
export const hashedAlphaShader = `
fn scatterHash2(p:vec2f)->f32 {return fract(1.0e4*sin(17.0*p.x+0.1*p.y)*(0.1+abs(sin(13.0*p.y+p.x))));}
fn scatterHashed(uv:vec2f)->f32 {
 let rate=max(length(dpdx(uv)),length(dpdy(uv)));let s=log2(max(rate,1e-20));let f=fract(s);
 let lo=exp2(floor(s));let hi=exp2(ceil(s));let x=mix(scatterHash2(floor(uv/lo)),scatterHash2(floor(uv/hi)),f);
 let a=max(min(f,1.0-f),1e-6);let b=1.0-a;
 let c=select(select(1.0-(1.0-x)*(1.0-x)/(2.0*a*b),(x-0.5*a)/b,x<b),x*x/(2.0*a*b),x<a);
 return clamp(c,1e-6,1.0);
}
`;

/** WGSL the textured colour pass adds before its fragment stage: the maps and the cotangent-frame normal. */
export const mapsShader = (group: number) => `
@group(${group}) @binding(0) var scatterSampler:sampler;
@group(${group}) @binding(1) var scatterBase:texture_2d<f32>;
@group(${group}) @binding(2) var scatterNormal:texture_2d<f32>;
@group(${group}) @binding(3) var scatterOrm:texture_2d<f32>;
fn scatterPerturb(n:vec3f,dp1:vec3f,dp2:vec3f,duv1:vec2f,duv2:vec2f,t:vec3f)->vec3f {
 let a=cross(dp2,n);let b=cross(n,dp1);let e=select(-1.0,1.0,dot(dp1,a)>=0.0);
 let tu=(a*duv1.x+b*duv2.x)*e;let tv=(a*duv1.y+b*duv2.y)*(-e);
 let m=max(dot(tu,tu),dot(tv,tv));if(!(m>1e-30)){return n;}
 let s=inverseSqrt(m);return normalize(tu*s*t.x+tv*s*t.y+n*t.z);
}
`;

/**
 * Edits core's lit fragment stage (already carrying Scatter's other edits) to read the maps: base colour times the
 * material colour, the alpha cut-off, roughness and metalness times the material's, occlusion on the ambient term
 * and the normal map through the cotangent frame. Every map is sampled first, in uniform control flow.
 */
export function texturedFragment(
  code: string,
  cut: number,
  normalLine: string,
  coverage?: 'samples' | 'hashed',
): string {
  const at = code.indexOf('@fragment fn fragment');
  if (at < 0) throw typeError('Scatter textures need a lit shader with a fragment stage', 'scatter');
  const head = code.slice(0, at),
    body = code.slice(at),
    brace = body.indexOf('{') + 1,
    // Scatter's positiveColor stage copies its input to a `var i` first: the maps are read after that line.
    open = body.slice(brace).trimStart().startsWith('var i=') ? body.indexOf('\n', brace + 1) + 1 : brace;
  const sample =
    '\n let surfBase=textureSample(scatterBase,scatterSampler,i.uv);let surfOrm=textureSample(scatterOrm,scatterSampler,i.uv);' +
    'let surfMap=textureSample(scatterNormal,scatterSampler,i.uv).xyz*2.0-1.0;' +
    'let sdp1=dpdx(i.position);let sdp2=dpdy(i.position);let suv1=dpdx(i.uv);let suv2=dpdy(i.uv);' +
    (coverage === 'hashed'
      ? 'if(surfBase.a<scatterHashed(i.uv)){discard;}'
      : coverage === 'samples'
        ? 'scatterAlpha=surfBase.a;'
        : cut > 0
          ? `if(surfBase.a<${cut.toFixed(6)}){discard;}`
          : '') +
    'var surfColor=surfBase.rgb*i.color;var surfRough=clamp(surfOrm.g*i.material.x,0.02,1.0);var surfMetal=surfOrm.b*i.material.y;';
  let rest = body
    .slice(open)
    .replaceAll('i.color', 'surfColor')
    .replaceAll('i.material.x', 'surfRough')
    .replaceAll('i.material.y', 'surfMetal');
  rest = occludeAmbient(rest, 'surfOrm.r');
  if (rest.includes(normalLine))
    rest = rest.replace(
      normalLine,
      normalLine.replace(
        /^let n=(.*);$/,
        'let n=scatterPerturb($1,sdp1,sdp2,suv1,suv2,vec3f(surfMap.xy,max(surfMap.z,0.0)));',
      ),
    );
  return (
    (coverage === 'samples' ? 'var<private> scatterAlpha:f32=1.0;\n' : '') +
    head +
    mapsShader(2) +
    (coverage === 'hashed' ? hashedAlphaShader : '') +
    body.slice(0, open) +
    sample +
    rest
  );
}

const oneColour = /@fragment fn fragment\(((?:[^()]|\([^()]*\))*)\)->@location\(0\) vec4f \{/;
/** Whether `code`'s fragment stage writes one colour (`@location(0) vec4f`), as alpha to coverage needs. */
export const writesOneColour = (code: string): boolean => oneColour.test(code);

/**
 * `code` (a fragment stage writing one colour, `@location(0) vec4f`, edited by `texturedFragment` with 'samples') with
 * the base colour's alpha as its output alpha, for alpha to coverage: the stage is kept whole as a function and
 * wrapped, its colour returned with `scatterAlpha`. Applied last, after every other edit of the stage.
 * @throws TypeError for a stage of another output (a capture's or a multiple render target's: draw those hashed).
 */
export function sampleAlpha(code: string): string {
  const head = oneColour.exec(code);
  if (!head) throw typeError('Scatter alpha to coverage needs a fragment stage writing one colour', 'scatter');
  // The inner function's parameters lose their attributes (builtins belong to the entry point only).
  const params = head[1].split(',').map((x) => x.replace(/@\w+(\([^)]*\))?\s*/g, '').trim()),
    names = params.map((x) => x.split(':')[0].trim());
  return (
    code.replace(head[0], `fn scatterSampled(${params.join(',')})->vec4f {`) +
    `\n@fragment fn fragment(${head[1]})->@location(0) vec4f {let c=scatterSampled(${names.join(',')});return vec4f(c.rgb,scatterAlpha);}\n`
  );
}

/** Edits the lit vertex stage to take texture coordinates (vertex location 2) and pass them on at `location`. */
export function texturedVertex(code: string, location: number): string {
  const signature = '@location(1) n:vec3f,',
    output = '@location(3) material:vec4f';
  if (!code.includes(signature) || !code.includes(output))
    throw typeError('Scatter textures need the lit vertex stage they were written for', 'scatter');
  const start = code.indexOf('@vertex fn vertex'),
    end = code.indexOf('@fragment', start),
    stage = code
      .slice(start, end < 0 ? undefined : end)
      .replace(signature, signature + '@location(2) uv:vec2f,')
      .replace(/return o;\s*\}/, 'o.uv=uv;return o;\n}');
  return (
    code.slice(0, start).replace(output, `${output},@location(${location}) uv:vec2f`) +
    stage +
    (end < 0 ? '' : code.slice(end))
  );
}

/**
 * Edits a shadow vertex stage (Scatter's depth-only casters) to take texture coordinates and add a fragment stage
 * that drops texels under the cut-off, so cut-out leaves cast leaf-shaped shadows.
 */
export function texturedShadow(code: string, cut: number, hashed = false): string {
  const head = '->@builtin(position) @invariant vec4f {',
    back = /\n return (frame\.light\*[^\n]+);\n\}/;
  if (!code.includes(head) || !back.test(code))
    throw typeError('Scatter textures need the shadow stage they were written for', 'scatter');
  return (
    `struct ScatterShadow {@builtin(position) @invariant clip:vec4f,@location(0) uv:vec2f}
@group(1) @binding(0) var scatterSampler:sampler;
@group(1) @binding(1) var scatterBase:texture_2d<f32>;
` +
    code
      .replace('@location(1) n:vec3f,', '@location(1) n:vec3f,@location(2) uv:vec2f,')
      .replace(head, '->ScatterShadow {')
      .replace(back, '\n var o:ScatterShadow;o.clip=$1;o.uv=uv;return o;\n}') +
    `
${hashed ? hashedAlphaShader : ''}@fragment fn fragment(i:ScatterShadow) {if(textureSample(scatterBase,scatterSampler,i.uv).a<${hashed ? 'scatterHashed(i.uv)' : cut.toFixed(6)}){discard;}}
`
  );
}
