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
  /**
   * The rings drawn as coverage (`alphaCoverage`) fade as a face turns edge-on to the eye: a texel is kept where its
   * keep threshold, the `normal` map's alpha t, has (t + 0.5) / 256 under min(1, sqrt(3) |n . v|), n the face's own
   * normal (from its position derivatives), v toward the eye. With thresholds spread evenly the expected coverage is
   * alpha times that weight; `broadleafLevels` bakes one threshold a card, so every kept leaf stays whole and a card
   * is kept or dropped together on every board of its cluster. The choice is made once a pixel, on the level whose
   * texels are at least a pixel, and the normal map's mips pick their alpha rather than average it. For crossed boards
   * of three orthonormal normals (the far ring of `broadleafLevels`): the squares of a view's three cosines sum to 1,
   * so one board of each cluster always meets the eye at 1/sqrt(3) or more and is drawn whole, while a board seen
   * edge-on, whose texels stretch into streaks, gives way to the boards facing the eye (view-weighted slices: Jakulin
   * 2000). Colour passes only; shadow casters keep the full alpha. Needs a coverage ring and a `normal` map carrying the
   * thresholds. Default false.
   */
  readonly edgeFade?: boolean;
  /**
   * The far coverage share of the rings drawn as coverage (`alphaCoverage`), 0 to 1: one for every coverage ring or one
   * per ring (near, middle, far; undefined leaves a ring as it is). Box mips keep level 0's mean alpha, the right far
   * share for a card whose shapes are the whole plant; a card that stands for a branch several shoots deep, cut out
   * with the sky between its shoots near the camera, covers more of its outline far away, once the gaps fall under a
   * texel (shoot clumping: Smolander and Stenberg 2003). From mip level `coverageFarLevels[0]` the mean alpha over the
   * ring's drawn triangles rises from level 0's mean over them to this share, reached at `coverageFarLevels[1]` and
   * held below it. Level 0 and the levels above the rise are unchanged; the colour pass, the hashed test and the
   * shadow casters all read the same mips, on WebGPU and the WebGL2 layer alike. Rings with different shares must not
   * share texels. Default undefined (box mips).
   */
  readonly coverageFar?: number | readonly [number | undefined, number | undefined, number | undefined];
  /**
   * The mip levels of `coverageFar`'s rise: the first level that rises (a third of the way with the default) and the
   * level that reaches the share, 1 to 16 with the first at most the second. Default [3, 5], for features 6 to 10
   * texels apart that fall under a texel at mip 3.
   */
  readonly coverageFarLevels?: readonly [number, number];
  /**
   * Repeat an atlas region across a ring's faces, one region or undefined per ring (near, middle, far). A ring with a
   * region gives its `uvs` in copies of the region: uv (0, 0) to (1, 1) is the region once and (0, 0) to (3, 2) three
   * copies along u and two along v, so a face of any size keeps the region's texels at the size it was drawn for.
   * Every stage reads the region's texel at `region.xy + fract(uv) * (region.zw - region.xy)` with the screen rate of
   * the unbroken uv times the region's size (`textureSampleGrad`), so the mip level holds across a seam: the colour
   * pass, the coverage and hashed alpha, `edgeFade`, the capture and the shadow casters, on WebGPU and the WebGL2 layer
   * alike. Keep a transparent or matching border round a region the filters reach past (a texel or two a mip level
   * drawn). Each region is u0, v0, u1, v1 inside 0 to 1, u0 below u1 and v0 below v1. Default undefined (no repeat).
   */
  readonly repeat?: readonly [ScatterRegion | undefined, ScatterRegion | undefined, ScatterRegion | undefined];
  /**
   * An outline over a repeating ring's faces, one or undefined per ring (near, middle, far), each on a ring with a
   * `repeat` region. Its uvs run 0 to `copies` (across u, along v), whole copies of the repeated region, and the
   * outline's `region` is read once over them at the uv over `copies` with that uv's own screen rate: its alpha
   * multiplies the repeated region's. So the repeat carries a fine pattern at the size it was drawn for while the
   * outline carries the face's shape at the face's size, as a conifer bough repeats its shoots life size inside its
   * spray's ragged outline (KB-PROCEDURAL-SHOOTSCALE3). Every stage that reads the repeated region's alpha reads the
   * product: the coverage and hashed alpha, the cut-off, `edgeFade`, the capture and the shadow casters, on WebGPU and
   * the WebGL2 layer alike; the colour stays the repeated region's. `copies` are two whole numbers from 1 to 4096.
   * Default undefined (no outline).
   */
  readonly outline?: readonly [ScatterOutline | undefined, ScatterOutline | undefined, ScatterOutline | undefined];
  /**
   * The rings (near, middle, far) whose `normal` map holds a crown's shading normals baked about each face's own plane,
   * as the far boards of `broadleafLevels` carry them (a billboard cloud: each texel the mean shading normal of the
   * cards it shows). With `ScatterOptions.crownLight`, such a ring bends the face as drawn, its normal sided toward the
   * eye, by the map, as a ring without `crownLight` does; the other rings take each card's blend of the face the eye
   * sees and the way out of its mass (`crownLight`). Bending that crown blend by a board's map turned 30 percent of a
   * far broadleaf's board pixels away from the eye (n . v 0.23 against the near crown's 0.59) and mirrored 1.3 times
   * the near crown's sky (KB-PROCEDURAL-BOARDSPEC1). The map's length is the mean resultant length of the normals each
   * texel averages (1 where they agree), and such a ring, with or without `crownLight`, widens its roughness by that
   * spread (Toksvig 2005), so a board reflects the sky over the spread of the leaves it stands for. With
   * `leafTransmission` it passes the light of those leaves at every angle, (1 - v . l) / 4, not its own face's
   * (KB-SCATTER-BAKEDLEAF1). Needs a `normal`
   * map. Default false on every ring.
   */
  readonly bakedNormals?: readonly [boolean, boolean, boolean];
  /**
   * Per ring (near, middle, far): 0, or the number (2 to 6) of vertical cards, evenly turned about the instance's up
   * axis, that each carry a whole crown seen side on (`generateConiferImposter`'s `whole`), drawn view-blended: the two
   * cards nearest the view (by the angle phi between a card's normal and the way to the eye about the up axis) share
   * its pixels linearly in angle, 1 - phi count / pi each, by a per-pixel threshold that gives them complementary
   * pixels, and each draws its own alpha there (Jakulin, "Interactive Vegetation Rendering with Slicing and Blending",
   * Eurographics 2000; the billboard cloud's cards of Decoret, Durand, Sillion and Dorsey, SIGGRAPH 2003). The card
   * seen face on draws the whole crown, a card seen edge on draws nothing instead of its crown as a line, and the crown
   * between two cards is the mean of their views, linear in alpha, so mips and filtering keep its cover. The share
   * follows the eye in the colour and capture passes and the light in the shadow casters. With wedge cards (each
   * holding a share of the crown) the edge-on card drew its needles along the line of sight as a line, 0.71 of the
   * near crown's cover; weighting every card's alpha as 1 - (1 - a)^w instead thinned the crown's flanks to 0.54 on the
   * GPU, as the filtered alpha read lower than the mean of the blended texels (KB-PROCEDURAL-CONIFERDENSE1). Default 0
   * on every ring.
   */
  readonly blendCards?: readonly [number, number, number];
}

/** A repeating ring's outline (`ScatterTextures.outline`): the atlas region read once over `copies` of the repeat. */
export interface ScatterOutline {
  /** The outline's atlas region: u0, v0, u1, v1 in texture coordinates. */
  readonly region: ScatterRegion;
  /** The repeated region's copies across the outline, along u and v: two whole numbers from 1 to 4096. */
  readonly copies: readonly [number, number];
}

/** An atlas region of a scatter map (`ScatterTextures.repeat`): u0, v0, u1, v1, the corners in texture coordinates. */
export type ScatterRegion = readonly [number, number, number, number];

/** Each ring's repeated region (`textures.repeat`): undefined for a ring that maps its uvs as they are. */
export const repeatRings = (t: ScatterTextures): (ScatterRegion | undefined)[] => [
  ...(t.repeat ?? [undefined, undefined, undefined]),
];

/** Each ring's outline (`textures.outline`): undefined for a ring without one. */
export const outlineRings = (t: ScatterTextures): (ScatterOutline | undefined)[] => [
  ...(t.outline ?? [undefined, undefined, undefined]),
];

/** Each ring's far coverage share (`textures.coverageFar`): undefined for a ring left as it is. */
export const coverageFarRings = (t: ScatterTextures): (number | undefined)[] => {
  const f = t.coverageFar,
    soft = coverageRings(t);
  if (f === undefined) return [undefined, undefined, undefined];
  return soft.map((s, i) => (typeof f === 'number' ? (s ? f : undefined) : f[i]));
};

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
  if (t.edgeFade !== undefined && typeof t.edgeFade !== 'boolean')
    throw typeError('Scatter textures.edgeFade must be a boolean', 'scatter');
  if (t.edgeFade && !coverageRings(t).some(Boolean))
    throw typeError('Scatter textures.edgeFade fades the rings drawn as coverage: set alphaCoverage', 'scatter');
  if (t.edgeFade && !t.normal)
    throw typeError(
      "Scatter textures.edgeFade reads each texel's keep threshold from the normal map's alpha",
      'scatter',
    );
  const far = t.coverageFar,
    share = (v: unknown) => v === undefined || (typeof v === 'number' && v >= 0 && v <= 1);
  if (
    far !== undefined &&
    !(typeof far === 'number' ? share(far) : Array.isArray(far) && far.length === 3 && far.every(share))
  )
    throw rangeError('Scatter textures.coverageFar must be a share 0 to 1 or three (near, middle, far)', 'scatter');
  if (far !== undefined && !coverageRings(t).some(Boolean))
    throw typeError(
      'Scatter textures.coverageFar sets the far share of rings drawn as coverage: set alphaCoverage',
      'scatter',
    );
  if (Array.isArray(far) && far.some((v, i) => v !== undefined && !coverageRings(t)[i]))
    throw typeError('Scatter textures.coverageFar gives a share for a ring not drawn as coverage', 'scatter');
  const lv = t.coverageFarLevels;
  if (
    lv !== undefined &&
    !(
      Array.isArray(lv) &&
      lv.length === 2 &&
      lv.every((v) => Number.isInteger(v) && v >= 1 && v <= 16) &&
      lv[0] <= lv[1]
    )
  )
    throw rangeError(
      'Scatter textures.coverageFarLevels must be two mip levels 1 to 16, the first at most the second',
      'scatter',
    );
  const rep = t.repeat,
    region = (r: unknown) =>
      r === undefined ||
      (Array.isArray(r) &&
        r.length === 4 &&
        r.every((v) => typeof v === 'number' && v >= 0 && v <= 1) &&
        r[0] < r[2] &&
        r[1] < r[3]);
  if (rep !== undefined && !(Array.isArray(rep) && rep.length === 3 && rep.every(region)))
    throw rangeError(
      'Scatter textures.repeat must be three regions or undefined (near, middle, far), each u0, v0, u1, v1 in 0 to 1 with u0 < u1 and v0 < v1',
      'scatter',
    );
  const out = t.outline,
    whole = (c: unknown) =>
      Array.isArray(c) && c.length === 2 && c.every((v) => Number.isInteger(v) && v >= 1 && v <= 4096);
  if (
    out !== undefined &&
    !(
      Array.isArray(out) &&
      out.length === 3 &&
      out.every(
        (o, i) =>
          o === undefined ||
          (typeof o === 'object' &&
            o !== null &&
            region(o.region) &&
            o.region !== undefined &&
            whole(o.copies) &&
            rep?.[i]),
      )
    )
  )
    throw rangeError(
      'Scatter textures.outline must be three outlines or undefined (near, middle, far), each { region, copies } on a ring with a repeat region: region u0, v0, u1, v1 in 0 to 1 with u0 < u1 and v0 < v1, copies two whole numbers 1 to 4096',
      'scatter',
    );
  const baked = t.bakedNormals;
  if (
    baked !== undefined &&
    !(Array.isArray(baked) && baked.length === 3 && baked.every((v) => typeof v === 'boolean'))
  )
    throw typeError('Scatter textures.bakedNormals must be three booleans (near, middle, far)', 'scatter');
  if (baked?.some(Boolean) && !t.normal)
    throw typeError('Scatter textures.bakedNormals names rings whose normal map is baked: set normal', 'scatter');
  const bc = t.blendCards;
  if (
    bc !== undefined &&
    !(Array.isArray(bc) && bc.length === 3 && bc.every((v) => v === 0 || (Number.isInteger(v) && v >= 2 && v <= 6)))
  )
    throw rangeError(
      'Scatter textures.blendCards must be three card counts (near, middle, far), each 0 or 2 to 6',
      'scatter',
    );
  if (bc?.some((v) => v > 0) && !t.baseColor)
    throw typeError('Scatter textures.blendCards blends the alpha of a baseColor map: set baseColor', 'scatter');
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

/** Which rings (near, middle, far) carry normals baked about each face (`textures.bakedNormals`). */
export const bakedRings = (t: ScatterTextures): boolean[] => [...(t.bakedNormals ?? [false, false, false])];

/** Each ring's view-blended card count (`textures.blendCards`), 0 for a ring drawn as it is. */
export const cardRings = (t: ScatterTextures): number[] => [...(t.blendCards ?? [0, 0, 0])];

/**
 * WGSL of `textures.blendCards`. `scatterCardTurn`: how far card normal `n` turns from `d` (unit, toward the eye or the
 * light) about the instance's `up`, in steps of pi / count between the cards, signed, the normal folded toward `d`
 * (a card has two faces). `scatterCardKeep`: whether the card draws at `pixel`. The two cards nearest the view share
 * it linearly in angle (Jakulin 2000 blends the two nearest slicings so): a card t steps off takes 1 - |t| of the
 * pixels, the one turned one way the low end of a per-pixel threshold and the other the high end, so the two take
 * complementary pixels and the card seen face on takes them all. Each card is a whole crown seen side on, drawn with
 * its own alpha: the crown is the mean of the two views, linear in alpha, so texture filtering keeps it. The threshold
 * is interleaved gradient noise (Jimenez, "Next Generation Post Processing in Call of Duty: Advanced Warfare",
 * SIGGRAPH 2014), not the LOD fade's Bayer matrix, so a ring fading in keeps its cards' shares. `scatterCardSamples`
 * splits a pixel's n samples the same way, sample k at threshold (k + r) / n (stratified, as Enderton et al. 2010
 * stratify a fragment's samples): on a ring writing its own sample mask both cards reach every pixel and share its
 * samples, so the far crown resolves to the mean of the two views. A per-pixel split there showed a screen door on the
 * far crowns of the tele3 frames. r is a hash of the pixel (`scatterPcg`, white noise): interleaved gradient noise
 * steps about 0.555 a pixel along x, so the samples' split, which moves with r in steps of 1 / n, drew a two-pixel
 * checker where the two cards' alphas differ.
 */
export const cardShader = `
fn scatterCardTurn(n:vec3f,up:vec3f,d:vec3f,count:f32)->f32 {
 let u=normalize(up);let h=d-u*dot(d,u);let m=(n-u*dot(n,u))*select(1.0,-1.0,dot(n,h)<0.0);
 return atan2(dot(cross(m,h),u),dot(m,h))*count/3.14159265;
}
fn scatterCardKeep(pixel:vec2f,t:f32)->bool {
 let w=max(0.0,1.0-abs(t));let lo=select(1.0-w,0.0,t>=0.0);
 let x=fract(52.9829189*fract(dot(floor(pixel),vec2f(0.06711056,0.00583715))));return x>=lo&&x<lo+w;
}
fn scatterCardSamples(r:f32,t:f32,n:u32)->u32 {
 let w=max(0.0,1.0-abs(t));let lo=select(1.0-w,0.0,t>=0.0);var m=0u;
 for(var k=0u;k<n;k++){let x=(f32(k)+r)/f32(n);if(x>=lo&&x<lo+w){m|=1u<<k;}}
 return m;
}
`;

/**
 * Edits a lit vertex stage (after `texturedVertex`) for `textures.blendCards`: the Output gains `cardTurn` at
 * `location`, the card's turn from the view (`scatterCardTurn`), from its posed normal and the instance's posed up axis,
 * toward the eye from the instance's root, so it is the same over the card.
 */
export function cardVertex(code: string, location: number, count: number): string {
  const output = '@location(3) material:vec4f',
    pose = /let pose=scatterPose\(p,\w+,([^;]*)\);/.exec(code),
    normal = 'o.normal=pose.normal;';
  if (!pose || !code.includes(output) || !code.includes(normal))
    throw typeError('Scatter textures.blendCards needs the lit vertex stage it was written for', 'scatter');
  return (
    cardShader +
    code
      .replace(output, `${output},@location(${location}) cardTurn:f32`)
      .replace(
        normal,
        `${normal}o.cardTurn=scatterCardTurn(pose.normal,scatterPose(p,vec3f(0,1,0),${pose[1]}).normal,normalize(frame.eye.xyz-data.position.xyz),${count.toFixed(1)});`,
      )
  );
}

/** Which rings (near, middle, far) draw their alpha as coverage (`textures.alphaCoverage`). */
export const coverageRings = (t: ScatterTextures): [boolean, boolean, boolean] => {
  const a = t.alphaCoverage ?? false;
  return typeof a === 'boolean' ? [a, a, a] : [a[0], a[1], a[2]];
};

/**
 * Level-0 texels of a `width` by `height` map that only coverage rings draw, as 1: inside the uv rectangle of a ring in
 * `soft` and outside every other ring's (a rectangle reaching past 0 to 1 takes the whole axis, as the sampler repeats
 * it; a ring with a `repeat` region takes the region, and its `outline` region too). A cut ring's texels are 0 and texels no ring's rectangle reaches 2. Undefined when no texel is 1.
 */
export function plainTexels(
  uvs: readonly Float32Array[],
  soft: readonly boolean[],
  width: number,
  height: number,
  repeat: readonly (ScatterRegion | undefined)[] = [],
  outline: readonly (ScatterOutline | undefined)[] = [],
): Uint8Array | undefined {
  if (!soft.some(Boolean)) return undefined;
  const rect = (uv: Float32Array, r?: ScatterRegion): number[] | undefined => {
    if (r)
      return [Math.floor(r[0] * width), Math.ceil(r[2] * width), Math.floor(r[1] * height), Math.ceil(r[3] * height)];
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
  const mask = new Uint8Array(width * height).fill(2);
  const paint = (r: number[] | undefined, value: number) => {
    if (r) for (let y = r[2]; y < r[3]; y++) mask.fill(value, y * width + r[0], y * width + r[1]);
  };
  // A ring's outline region (`textures.outline`) is its texels too.
  for (const value of [1, 0])
    uvs.forEach((uv, i) => {
      if (soft[i] !== (value === 1)) return;
      paint(rect(uv, repeat[i]), value);
      const o = outline[i]?.region;
      if (o) paint(rect(uv, o), value);
    });
  return mask.includes(1) ? mask : undefined;
}

/**
 * Level-0 texels of a `width` by `height` map whose centres a ring's triangles cover in uv (`indices` three a
 * triangle, or consecutive vertices without them), the sampler's repeat folding them into the map: its drawn outline.
 * A triangle spanning more than 16 copies of the map covers all of it.
 */
export function outlineTexels(
  uv: Float32Array,
  indices: ArrayLike<number> | undefined,
  width: number,
  height: number,
): Uint8Array {
  const mask = new Uint8Array(width * height),
    count = indices ? indices.length : uv.length / 2,
    at = (k: number) => (indices ? indices[k] : k) * 2;
  for (let k = 0; k + 2 < count; k += 3) {
    const a = at(k),
      b = at(k + 1),
      c = at(k + 2),
      ax = uv[a] * width,
      ay = uv[a + 1] * height,
      bx = uv[b] * width,
      by = uv[b + 1] * height,
      cx = uv[c] * width,
      cy = uv[c + 1] * height,
      area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!(Math.abs(area) > 0)) continue;
    const x0 = Math.ceil(Math.min(ax, bx, cx) - 0.5),
      x1 = Math.floor(Math.max(ax, bx, cx) - 0.5),
      y0 = Math.ceil(Math.min(ay, by, cy) - 0.5),
      y1 = Math.floor(Math.max(ay, by, cy) - 0.5);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 16 * width * height) {
      mask.fill(1);
      break;
    }
    const e = 1e-9 * Math.abs(area);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5,
          py = y + 0.5,
          w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * Math.sign(area),
          w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * Math.sign(area),
          w2 = Math.abs(area) - w0 - w1;
        if (w0 >= -e && w1 >= -e && w2 >= -e)
          mask[(((y % height) + height) % height) * width + (((x % width) + width) % width)] = 1;
      }
  }
  return mask;
}

/**
 * `outlineTexels` of a ring whose uvs repeat `region` (`textures.repeat`): its triangles rasterised in copies of the
 * region, folded into one copy and placed at the region in a `width` by `height` mask.
 */
export function regionOutline(
  uv: Float32Array,
  indices: ArrayLike<number> | undefined,
  width: number,
  height: number,
  region: ScatterRegion,
): Uint8Array {
  const x0 = Math.floor(region[0] * width),
    y0 = Math.floor(region[1] * height),
    w = Math.max(1, Math.ceil(region[2] * width) - x0),
    h = Math.max(1, Math.ceil(region[3] * height) - y0),
    copy = outlineTexels(uv, indices, w, h),
    mask = new Uint8Array(width * height);
  for (let y = 0; y < h && y0 + y < height; y++)
    for (let x = 0; x < w && x0 + x < width; x++) mask[(y0 + y) * width + x0 + x] = copy[y * w + x];
  return mask;
}

/** A far coverage share (`textures.coverageFar`) for the mips of the texels under its rings' outlines. */
export interface FarShare {
  /** Per share: the level-0 texels it applies to (its rings' outlines, only coverage rings drawing them) and its value. */
  readonly groups: readonly { readonly mask: Uint8Array; readonly share: number }[];
  /** The first level that rises and the level that reaches the share. */
  readonly levels: readonly [number, number];
}

/**
 * The far coverage shares of `t` over a `width` by `height` base colour map: each distinct share's texels, the drawn
 * outlines of its rings among the `plain` texels (those only coverage rings draw). Undefined when no ring has one.
 * @throws RangeError when rings of different shares draw the same texel.
 */
export function farShares(
  t: ScatterTextures,
  uvs: readonly Float32Array[],
  indices: readonly (ArrayLike<number> | undefined)[],
  plain: Uint8Array | undefined,
  width: number,
  height: number,
): FarShare | undefined {
  const shares = coverageFarRings(t);
  if (!plain || shares.every((s) => s === undefined)) return undefined;
  const groups: { mask: Uint8Array; share: number }[] = [];
  shares.forEach((share, i) => {
    if (share === undefined || !uvs[i]) return;
    const r = repeatRings(t)[i],
      o = outlineRings(t)[i],
      outline = r
        ? regionOutline(uvs[i], indices[i], width, height, r)
        : outlineTexels(uvs[i], indices[i], width, height);
    // An outline region (`textures.outline`) is read once over the ring: its uvs over the copies, unfolded.
    if (o) {
      const once = uvs[i].map((v, k) => v / o.copies[k & 1]),
        more = regionOutline(once, indices[i], width, height, o.region);
      for (let p = 0; p < more.length; p++) outline[p] |= more[p];
    }
    let group = groups.find((g) => g.share === share);
    if (!group) groups.push((group = { mask: new Uint8Array(width * height), share }));
    for (let p = 0; p < outline.length; p++) if (outline[p] && plain[p] === 1) group.mask[p] = 1;
  });
  for (let p = 0; p < width * height; p++)
    if (groups.reduce((n, g) => n + g.mask[p], 0) > 1)
      throw rangeError('Scatter textures.coverageFar: rings with different shares draw the same texels', 'scatter');
  const live = groups.filter((g) => g.mask.includes(1));
  return live.length ? { groups: live, levels: [...(t.coverageFarLevels ?? [3, 5])] as [number, number] } : undefined;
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
  if (mask) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += mask[y * w + x] ? 1 : 0;
  return n;
}

/**
 * `out` (mip `level` of a coverage map's chain, its plain texels box-filtered) with each far share's texels scaled
 * toward the share (`textures.coverageFar`): the mean alpha over a share's texels, each weighted by the part of its
 * level-0 footprint they cover, rises from their level-0 mean `start` to `share` over `levels`, by one alpha scale k
 * for the level, min(255, a k), found by bisection on its logarithm. Only texels whose footprint is all plain change; a
 * texel two shares reach takes the one covering more of it. Colour is premultiplied in these texels, so it scales with
 * the alpha (in linear light) and the drawn colour, divided by the alpha, stays the same. `out` itself is not changed:
 * the next level filters the unscaled one. Coverage kept by a scale of alpha per mip level: Castano, "Computing Alpha
 * Mipmaps", 2010; a share set per level in the shader instead (Golus, "Anti-aliased Alpha Test: The Esoteric Alpha To
 * Coverage", 2017, alpha times 1 + mip x a constant) read 0.75 and 0.70 at mips 5 and 6 where 0.85 was asked on a
 * conifer spray, the clamp at 1 and the empty texels outside the outline lowering it, where this bisection over the
 * drawn outline reads 0.850.
 */
function farShare(
  out: Uint8Array<ArrayBuffer>,
  plainHere: Uint8Array,
  groups: readonly { share: number; start: number; weight: Float32Array }[],
  level: number,
  levels: readonly [number, number],
): Uint8Array<ArrayBuffer> {
  const ramp = Math.min(1, (level - levels[0] + 1) / (levels[1] - levels[0] + 1)); // float division: ramp only
  if (!(ramp > 0)) return out;
  const n = plainHere.length,
    owner = new Int8Array(n).fill(-1);
  for (let p = 0; p < n; p++) {
    if (plainHere[p] !== 1) continue;
    let best = 0;
    groups.forEach((g, i) => {
      if (g.weight[p] > best) {
        best = g.weight[p];
        owner[p] = i;
      }
    });
  }
  const shown = Uint8Array.from(out);
  groups.forEach((g, i) => {
    const want = g.start + (g.share - g.start) * ramp,
      alpha: number[] = [],
      weight: number[] = [],
      at: number[] = [];
    let total = 0;
    for (let p = 0; p < n; p++)
      if (owner[p] === i) {
        alpha.push(out[p * 4 + 3] / 255);
        weight.push(g.weight[p]);
        at.push(p);
        total += g.weight[p];
      }
    if (!(total > 0)) return;
    const mean = (k: number) => {
      let s = 0;
      for (let j = 0; j < alpha.length; j++) s += weight[j] * Math.min(1, alpha[j] * k);
      return s / total; // float division: mean only
    };
    let lo = -8,
      hi = 8;
    for (let it = 0; it < 32; it++) {
      const mid = (lo + hi) / 2; // float division: search only
      if (mean(2 ** mid) < want) lo = mid;
      else hi = mid;
    }
    const k = 2 ** ((lo + hi) / 2); // float division: search only
    for (const p of at) {
      const o = p * 4,
        a = out[o + 3],
        b = Math.min(255, Math.round(a * k));
      if (a === 0 || b === a) continue;
      const f = b / a; // float division: scale only
      for (let c = 0; c < 3; c++) shown[o + c] = toSrgb(toLinear[out[o + c]] * f);
      shown[o + 3] = b;
    }
  });
  return shown;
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
 * directions so a block that gained coverage in the box filter is thinned as one that lost it is thickened. With
 * `keep` a `'normal'` chain's alpha is `textures.edgeFade`'s keep threshold, each level's texel taking the first of
 * its block's, so the thresholds stay evenly spread on every level.
 */
export function mipChain(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  kind: 'color' | 'normal' | 'data',
  cut = 0,
  plain?: Uint8Array,
  keep = false,
  far?: FarShare,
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
        row += plain[y * width + x] ? 1 : 0;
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
    flat = flatSum || (far && kind === 'color') ? plain : undefined,
    // The level the box filter reads next: the far share scales a copy, so no level is filtered from a scaled one.
    prev = levels[0];
  // Each far share's level-0 mean alpha over its texels, and its texels' weight at the current level (the share of a
  // texel's level-0 footprint they cover, box-filtered as the alpha is).
  const farGroups =
    far && kind === 'color' && plain
      ? far.groups.map((g) => {
          let n = 0,
            a = 0;
          for (let p = 0; p < width * height; p++)
            if (g.mask[p]) {
              n++;
              a += levels[0][p * 4 + 3];
            }
          return { share: g.share, start: n ? a / (255 * n) : 0, weight: Float32Array.from(g.mask) }; // float division: share only
        })
      : undefined;
  while (w > 1 || h > 1) {
    const src = prev,
      nw = Math.max(1, w >> 1),
      nh = Math.max(1, h >> 1),
      out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++) {
        const s = [0, 0, 0, 0],
          lit = [0, 0, 0];
        let weight = 0;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const texel = Math.min(h - 1, y * 2 + dy) * w + Math.min(w - 1, x * 2 + dx),
              at = texel * 4;
            for (let c = 0; c < 4; c++) s[c] += kind === 'color' && c < 3 ? toLinear[src[at + c]] : src[at + c];
            if (kind === 'color') {
              // A cut texel's colour counts by its alpha, so the colour a cut-out leaf's texels hold under their
              // alpha (often dark) does not darken the leaf at a coarser level. A plain texel (a coverage ring's) holds
              // its colour premultiplied already, so it counts whole, as the box filter takes it.
              const k = flat?.[texel] === 1 ? 255 : src[at + 3];
              for (let c = 0; c < 3; c++) lit[c] += toLinear[src[at + c]] * k;
              weight += k;
            }
          }
        const o = (y * nw + x) * 4;
        if (kind === 'color') {
          // A block with no alpha at all keeps the plain mean, so a bilinear read beside a leaf blends toward it.
          for (let c = 0; c < 3; c++) out[o + c] = toSrgb(weight > 0 ? lit[c] / weight : s[c] / 4); // float division: texel only
          out[o + 3] = Math.round(s[3] / 4);
        } else if (kind === 'normal') {
          const v = [s[0] / 4 / 127.5 - 1, s[1] / 4 / 127.5 - 1, s[2] / 4 / 127.5 - 1], // float division: texel only
            l = Math.hypot(v[0], v[1], v[2]) || 1;
          for (let c = 0; c < 3; c++) out[o + c] = Math.round((v[c] / l + 1) * 127.5);
          // With `keep` the alpha is `textures.edgeFade`'s threshold: picked (the block's first texel), not averaged, so
          // it stays evenly spread on every level.
          out[o + 3] = keep ? src[(y * 2 * w + x * 2) * 4 + 3] : Math.round(s[3] / 4);
        } else for (let c = 0; c < 4; c++) out[o + c] = Math.round(s[c] / 4);
      }
    step *= 2;
    let next: Uint8Array | undefined;
    if (flat) {
      next = new Uint8Array(nw * nh);
      for (let y = 0; y < nh; y++)
        for (let x = 0; x < nw; x++) {
          // Plain (1) when none under it is a cut ring's and one is a coverage ring's; unreached (2) when none is any
          // ring's. Only a cut ring's (0) take the cut's rescale: a texel half a coverage ring's and half unreached
          // took it, and so did the unreached ones beside it that the next level filters, so the side texels of a
          // spray ending inside its region read 255 or 0 at mip 5 instead of their mean coverage
          // (KB-SCATTER-MIPSTRADDLE1). Unreached texels count in no block's coverage, as plain ones do not.
          let cutIn = false,
            softIn = false;
          for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) {
              const v = flat[Math.min(h - 1, y * 2 + dy) * w + Math.min(w - 1, x * 2 + dx)];
              cutIn ||= v === 0;
              softIn ||= v === 1;
            }
          next[y * nw + x] = cutIn ? 0 : softIn ? 1 : 2;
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
    let shown = out;
    if (farGroups && next && far) {
      for (const g of farGroups) {
        const wt = new Float32Array(nw * nh);
        for (let y = 0; y < nh; y++)
          for (let x = 0; x < nw; x++) {
            let s = 0;
            for (let dy = 0; dy < 2; dy++)
              for (let dx = 0; dx < 2; dx++)
                s += g.weight[Math.min(h - 1, y * 2 + dy) * w + Math.min(w - 1, x * 2 + dx)];
            wt[y * nw + x] = s / 4;
          }
        g.weight = wt;
      }
      shown = farShare(out, next, farGroups, levels.length, far.levels);
    }
    levels.push(shown);
    prev = out;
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

/**
 * A copy of an RGBA8 sRGB image with its `plain` texels' (the coverage rings') colour premultiplied by their alpha in
 * linear light, so the sampler's bilinear and trilinear filters weigh each texel's colour by its coverage and the
 * fragment divides by the filtered alpha (`texturedFragment`): the colour of a partly covered pixel is its covered
 * texels' mean, not darkened or tinted by the empty texels' fill colour (Porter and Duff, "Compositing Digital Images",
 * SIGGRAPH 1984). A far crown read 1.1 to 1.7 percent darker than its near tree without it, the empty board texels' fill
 * mixed into the leaves' edges once a pixel (KB-PROCEDURAL-OAKIMPOSTER1).
 */
export function premultiplied(data: Uint8Array | Uint8ClampedArray, plain: Uint8Array): Uint8Array {
  const out = Uint8Array.from(data);
  for (let i = 0; i < plain.length; i++)
    if (plain[i] === 1) {
      const a = out[i * 4 + 3] / 255;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = toSrgb(toLinear[out[i * 4 + c]] * a);
    }
  return out;
}

/**
 * The three maps' mip chains (a default 1x1 texel for a map not given); `indices` (three a triangle per ring) give the
 * rings' drawn outlines for `coverageFar`.
 */
export function chainsOf(
  t: ScatterTextures,
  uvs: readonly Float32Array[] = [],
  indices: readonly (ArrayLike<number> | undefined)[] = [],
): { base: MipChain; normal: MipChain; orm: MipChain } {
  const make = (image: ScatterImage | undefined, kind: 'color' | 'normal' | 'data', fallback: number[]) => {
    if (!image) return { width: 1, height: 1, levels: [Uint8Array.from(fallback)] };
    const p = pixelsOf(image);
    if (kind !== 'color')
      return mipChain(p.data, p.width, p.height, kind, 0, undefined, kind === 'normal' && (t.edgeFade ?? false));
    const plain = plainTexels(uvs, coverageRings(t), p.width, p.height, repeatRings(t), outlineRings(t));
    return mipChain(
      plain ? premultiplied(p.data, plain) : p.data,
      p.width,
      p.height,
      kind,
      cutoffOf(t),
      plain,
      false,
      farShares(t, uvs, indices, plain, p.width, p.height),
    );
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
 * WGSL of `textures.edgeFade`'s weight: min(1, sqrt(3) |n . v|), n the face's normal from the fragment's position
 * derivatives (`sdp1`, `sdp2`), v toward the eye (core's `frame.eye`).
 */
export const edgeFadeShader =
  'min(1.0,1.7320508*abs(dot(normalize(cross(sdp1,sdp2)),normalize(frame.eye.xyz-i.position))))';

/**
 * WGSL of pcg2d (Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT 9(3), 2020) as a chance in [0, 1), the
 * first word's top 24 bits: `scatterSharp`'s draws.
 */
export const pcgShader = `
fn scatterPcg(c:vec2u)->f32 {
 var v=c*1664525u+1013904223u;v.x+=v.y*1664525u;v.y+=v.x*1664525u;v=v^(v>>vec2u(16u));
 v.x+=v.y*1664525u;v.y+=v.x*1664525u;v=v^(v>>vec2u(16u));
 return f32(v.x>>8u)*(1.0/16777216.0);
}
`;

/**
 * WGSL of `textures.edgeFade`'s keep: 1 for a texel kept, 0 for one dropped. A texel is kept when its keep threshold t
 * (the normal map's alpha, 0 to 255) has (t + 0.5) / 256 under `fade`, read with `textureLoad` from the level whose
 * texels are at least a pixel (the larger screen rate, rounded up), so the choice is one a pixel and holds still on the
 * board as it moves. Scaling the alpha by the weight instead drew each faded board's leaves half covered, pale glass
 * against the sky. `broadleafLevels` bakes each board texel's threshold from the card it shows, so a card is kept or
 * dropped whole, and together on every board of its cluster: hashing each texel on its own cut the cards into squares
 * whose edges, where faded boards overlapped, turned full pixels partial (KB-PROCEDURAL-OAKIMPOSTER1). The normal
 * map's mips pick their alpha (`mipChain` with `keep`), so a threshold stays uniform on every level.
 */
export const edgeKeepShader = `
fn scatterEdgeKeep(uv:vec2f,d1:vec2f,d2:vec2f,fade:f32)->f32 {
 let dims=vec2f(textureDimensions(scatterNormal));
 let top=floor(log2(max(dims.x,dims.y)));
 let lod=min(max(ceil(log2(max(max(length(d1*dims),length(d2*dims)),1e-20))),0.0),top);
 let size=vec2i(textureDimensions(scatterNormal,u32(lod)));
 let at=clamp(vec2i(floor(uv*dims/exp2(lod))),vec2i(0),size-vec2i(1));
 return select(0.0,1.0,(round(textureLoad(scatterNormal,at,i32(lod)).a*255.0)+0.5)/256.0<fade);
}
`;

/**
 * WGSL of a coverage ring's alpha drawn on 4 samples (`scatterSharp(uv, d1, d2, alpha)`). Magnified, where a texel
 * spans more than a pixel, its soft alpha drawn as coverage made every pixel under it partly covered, a fuzz the near
 * leaves' edges do not have (a texel s pixels across holds an edge through about s of its s^2 pixels). So with the
 * chance 1 - min(1, (ru + rv) / 2), ru and rv the texels a pixel along u and v (the edge-crossing share of a texel that
 * many pixels across), a pixel draws the texel binary instead, covered where a hash of a cell at least a pixel across
 * each way (2^ceil(log2 ru) by 2^ceil(log2 rv) texels) is under its alpha. Either draw keeps the alpha as the expected coverage. The cell hash
 * is the pixel-scale hash of Wyman and McGuire ("Hashed Alpha Testing", I3D 2017); the sharpening of alpha to coverage
 * at magnification follows Golus ("Anti-aliased Alpha Test: The Esoteric Alpha To Coverage", 2017).
 *
 * Minified (`scatterSpan`), the sampler's trilinear alpha is a tent about two pixels wide, so an edge's partly covered
 * band was about twice the near leaves' one pixel and a far crown drew about 1.55 times their partly covered pixels
 * (KB-PROCEDURAL-OAKIMPOSTER1). So the alpha is read with `textureLoad` on level L = floor(log2 rate), texels half a
 * pixel to a pixel, where each axis takes its own texel or the pair under its level L + 1 texel, the pair with the
 * chance 1 - min(1, max(0, 2 - r / 2^L)) for that axis' rate r: each axis' footprint is a pixel on average, a box as
 * a pixel's own coverage is, and the axes are drawn apart, so a small feature's partly covered area (the product of
 * the two) is a pixel's on average too; one level drawn for both axes made it the larger. The box mips keep the mean,
 * so the alpha is still the expected coverage. Choosing one texel or level at random a lookup, unbiased in
 * expectation, is stochastic texture filtering (Pharr, Wronski, Salvi and Fajardo, "Filtering After Shading With
 * Stochastic Texture Filtering", I3D 2024); each choice is hashed on its level L + 1 texel, so it holds still on the
 * board as it moves.
 */
export const sharpShader = `
fn scatterSpan(uv:vec2f,dims:vec2f,rate:f32,ru:f32,rv:f32)->f32 {
 let lv=min(floor(log2(rate)),floor(log2(max(dims.x,dims.y))));let li=i32(lv);let lu=u32(lv);
 let size=vec2i(textureDimensions(scatterBase,lu));
 let at=clamp(vec2i(floor(uv*vec2f(size))),vec2i(0),size-vec2i(1));let b=at&vec2i(-2);let c=bitcast<vec2u>(b)>>vec2u(1u);
 let p=clamp(vec2f(2.0)-vec2f(ru,rv)/exp2(lv),vec2f(0.0),vec2f(1.0));
 let one=vec2<bool>(scatterPcg(vec2u(c.x+0x51ed27u,c.y^(lu*0x9e3779b9u)))<p.x,scatterPcg(vec2u(c.x+0x3c6ef3u,c.y^((lu+64u)*0x9e3779b9u)))<p.y);
 let lo=select(b,at,one);let hi=min(select(b+vec2i(1),at,one),size-vec2i(1));
 return (textureLoad(scatterBase,lo,li).a+textureLoad(scatterBase,vec2i(hi.x,lo.y),li).a+textureLoad(scatterBase,vec2i(lo.x,hi.y),li).a+textureLoad(scatterBase,hi,li).a)*0.25;
}
fn scatterSharp(uv:vec2f,d1:vec2f,d2:vec2f,a:f32)->f32 {
 let dims=vec2f(textureDimensions(scatterBase));
 let rate=max(length(d1*dims),length(d2*dims));
 let ru=max(abs(d1.x),abs(d2.x))*dims.x;let rv=max(abs(d1.y),abs(d2.y))*dims.y;
 if(rate>1.0){return scatterSpan(uv,dims,rate,ru,rv);}
 if(!(rate<1.0)||a<=0.0||a>=1.0){return a;}
 let l=ceil(log2(max(vec2f(ru,rv),vec2f(1e-20))));let k=u32(-l.x)*32u+u32(-l.y);
 let cell=bitcast<vec2u>(vec2i(floor(uv*dims/exp2(l))));
 let h=scatterPcg(cell+vec2u(k*2u*0x9e3779b9u,0u));let h2=scatterPcg(cell+vec2u((k*2u+1u)*0x9e3779b9u,0u));
 return select(a,select(0.0,1.0,h<a),h2<1.0-min(1.0,(ru+rv)*0.5));
}
`;

/**
 * WGSL of a coverage ring's own sample mask (KB-SCATTER-A2CLAYERS1). Hardware alpha to coverage turns an alpha into a
 * fixed set of samples, the same set for every layer at a pixel: measured on the workstation's GPU, two and three
 * full-screen layers of alpha 0.25, 0.5 and 0.75 at 4 samples cover 0.251, 0.498 and 0.749, as one layer does, where
 * layers passing light independently cover 1 - (1 - a)^n (0.75 and 0.875 at 0.5). So a far crown, whose texels its
 * mips average into partial alphas, was as open as its least open layer. `scatterMask(a, salt, n)` covers k of the n
 * samples, k = floor(a n + u), and rotates that run of k by r: u and r drawn from `salt`, a hash of the texture
 * coordinate's cell at the pixel's footprint (`scatterCell`), so the mask holds still on the card as it moves and
 * differs between layers. Each sample is then covered with chance a, independently of every other layer's, so n
 * layers cover 1 - (1 - a)^n in expectation: Enderton, Sintorn, Shirley and Luebke, "Stochastic Transparency",
 * I3D 2010 (a random subset of samples a fragment of alpha a, so that coverage multiplies as transmission does,
 * with a stratified count of samples); the cell hash is the stable pixel-scale hash of Wyman and McGuire ("Hashed
 * Alpha Testing", I3D 2017).
 */
export const maskShader = `
fn scatterCell(uv:vec2f,d1:vec2f,d2:vec2f)->u32 {
 let dims=vec2f(textureDimensions(scatterBase));
 let l=max(0.0,ceil(log2(max(max(length(d1*dims),length(d2*dims)),1e-20))));
 let cell=bitcast<vec2u>(vec2i(floor(uv*dims/exp2(l))));
 return u32(scatterPcg(cell+vec2u(u32(l)*0x632be5abu,0x2545f491u))*16777216.0);
}
fn scatterMask(a:f32,salt:u32,n:u32)->u32 {
 let u=f32(salt&0xfffu)*(1.0/4096.0);let r=(salt>>12u)%n;
 let k=min(n,u32(max(0.0,floor(clamp(a,0.0,1.0)*f32(n)+u))));
 let full=(1u<<n)-1u;let m=(1u<<k)-1u;
 return ((m<<r)|(m>>(n-r)))&full;
}
fn scatterMaskOf(a:f32,salt:u32,allowed:u32,n:u32)->u32 {
 let m=countOneBits(allowed);if(m==0u){return 0u;}
 let u=f32(salt&0xfffu)*(1.0/4096.0);let r=(salt>>12u)%m;
 let k=min(m,u32(max(0.0,floor(clamp(a,0.0,1.0)*f32(m)+u))));
 var out=0u;var j=0u;
 for(var b=0u;b<n;b++){if(((allowed>>b)&1u)==1u){if((j+m-r)%m<k){out|=1u<<b;}j++;}}
 return out;
}
`;

/** A WGSL vec2f literal. */
const vec2 = (x: number, y: number) => `vec2f(${x.toFixed(7)},${y.toFixed(7)})`;

/**
 * The WGSL of a repeated region (`textures.repeat`, `region` u0, v0, u1, v1) in a stage reading `i.uv`: the folded uv
 * `suv` (the region's corner plus the uv's fraction times its size), the unbroken uv's screen rates in the region's
 * units (`suv1`, `suv2`), so the level holds across a seam (a fold read with its own rate jumps to the coarsest level
 * there: a seam line), and the unbroken uv in the region's units for the hashed test, whose hash and rate need no fold.
 * The folded uv keeps half a texel of the coarser level the filter reads inside the region, so the bilinear footprint
 * never reaches the atlas past it: at a seam the region's edge texels clamp, as an atlas sampled with clamp-to-edge
 * does, instead of blending in a neighbour (texture atlas filtering: NVIDIA, "Improve Batching Using Texture Atlases",
 * SDK white paper WP-01387-001, 2004). Returns the folded uv's name, the declarations, the rates' declarations (in
 * the first) and the unbroken uv. With `outline` (`textures.outline`) the declarations also read the outline region's
 * alpha once over the copies (`sout`, at the uv over the copies with its own rate, clamped as the fold is), and the
 * fifth entry multiplies an alpha by it.
 */
function tileShader(region: ScatterRegion, outline?: ScatterOutline): [string, string, string, string, string] {
  const o = vec2(region[0], region[1]),
    s = vec2(region[2] - region[0], region[3] - region[1]),
    // A read's footprint is held to a quarter of its region's smaller side (KB-SCATTER-REPEATMIP1): a coarser level's
    // texels straddle the region's edge (the region sits anywhere in the atlas, not on that level's grid), so
    // grazing faces read past a quarter blended the atlas round the region in: pale slivers across repeated boughs.
    cap = (size: string, r1: string, r2: string) =>
      `min(1.0,0.25*min(${size}.x*sdim.x,${size}.y*sdim.y)/max(max(length(${r1}*sdim),length(${r2}*sdim)),1e-20))`,
    edge = (r1: string, r2: string) =>
      `0.5*exp2(ceil(max(log2(max(max(length(${r1}*sdim),length(${r2}*sdim)),1e-20)),0.0)))/sdim`;
  let more = '';
  if (outline) {
    const r = outline.region,
      oo = vec2(r[0], r[1]),
      os = vec2(r[2] - r[0], r[3] - r[1]),
      inv = vec2(1 / outline.copies[0], 1 / outline.copies[1]);
    more =
      `let souv=clamp(i.uv*${inv},vec2f(0.0),vec2f(1.0));let sor1=dpdx(i.uv)*${inv}*${os};let sor2=dpdy(i.uv)*${inv}*${os};` +
      `let socap=${cap(os, 'sor1', 'sor2')};let sou1=sor1*socap;let sou2=sor2*socap;` +
      `let soedge=${edge('sou1', 'sou2')};` +
      `let sout=textureSampleGrad(scatterBase,scatterSampler,clamp(${oo}+souv*${os},${oo}+soedge,${oo}+${os}-soedge),sou1,sou2).a;`;
  }
  return [
    'suv',
    `let sdim=vec2f(textureDimensions(scatterBase));let sraw1=dpdx(i.uv)*${s};let sraw2=dpdy(i.uv)*${s};` +
      `let scap=${cap(s, 'sraw1', 'sraw2')};let suv1=sraw1*scap;let suv2=sraw2*scap;` +
      `let sedge=${edge('suv1', 'suv2')};` +
      `let suv=clamp(${o}+fract(i.uv)*${s},${o}+sedge,${o}+${s}-sedge);` +
      more,
    '',
    `(${o}+i.uv*${s})`,
    outline ? '*sout' : '',
  ];
}

/**
 * WGSL of the lobe a baked normal map's spread widens (`textures.bakedNormals`), `surfLobe`: its texel's length is the
 * mean resultant length r of the normals it averages (its mips shorten it further), 1 where they agree. A von
 * Mises-Fisher lobe of concentration k = r (3 - r^2) / (1 - r^2) (Banerjee, Dhillon, Ghosh and Sra, "Clustering on the
 * Unit Hypersphere using von Mises-Fisher Distributions", JMLR 2005) adds 2 / k to the GGX alpha^2 (Han, Sun,
 * Ramamoorthi and Grinspun, "Frequency Domain Normal Map Filtering", SIGGRAPH 2007; Toksvig, "Mipmapping Normal Maps",
 * JGT 2005), as `@margoengine/lod`'s foliage imposters do. sqrt(3) / 255 is the most an 8-bit unit normal falls short
 * of length 1, so a texel of one normal keeps the material's roughness.
 */
const spreadShader =
  'let surfR=min(length(surfMap)+0.0067924,1.0);let surfA=surfRough*surfRough;' +
  'let surfLobe=sqrt(sqrt(min(surfA*surfA+2.0*(1.0-surfR*surfR)/max(surfR*(3.0-surfR*surfR),0.0001),1.0)));';

/**
 * WGSL of Sky's split-sum reflection (`skyLighting`) over a texel whose normals spread: the reflected sky read through
 * the widened lobe (`surfLobe`), the environment BRDF at the texel's own roughness. The spread is of whole leaves,
 * each with its own Fresnel and masking (a mixture of facets: only the normal distribution widens, as Toksvig and Han
 * et al. widen it), so the sky's blur grows and its Smith masking does not. Widening the roughness the BRDF reads too
 * took 30 percent off the alder's far boards' environment BRDF, their sky 0.78 times the near crown's, against 1.19
 * unwidened and 1.10 split (KB-PROCEDURAL-BOARDSPEC1). The dielectric reflection is rescaled; a metal texel keeps its
 * own roughness.
 */
/**
 * Core's direct GGX normal distribution (Walter, Marschner, Li and Torrance 2007, in the |n x h|^2 form of KB6016c) and
 * the same over a texel whose normals spread: alpha^2 widened to surfLobe^4, the vMF lobe of `spreadShader`. The sun's
 * highlight on a board is the sum of its leaves' highlights, each leaf's facets about its own normal, so its normal
 * distribution is the leaves' D convolved with their spread (Han, Sun, Ramamoorthi and Grinspun 2007; Toksvig 2005);
 * each facet keeps its own masking and Fresnel. Unwidened, a far board's sun glint was as sharp as one leaf's.
 */
const directGgx = 'let q=max(dot(k,k),step(nh,0.0))+a2*nh*nh;let d=a2/(3.14159265*q*q);';
const directLobe =
  'let surfLa2=surfLobe*surfLobe*surfLobe*surfLobe;let q=max(dot(k,k),step(nh,0.0))+surfLa2*nh*nh;let d=surfLa2/(3.14159265*q*q);';

const skyLobeShader = `fn scatterSkyLobe(lobe:f32,n:vec3f,v:vec3f,base:vec3f,metal:f32,rough:f32,f0:vec3f,f90:f32)->vec3f {
 let r=reflect(-v,n);let s=skyLighting(n,v,vec3f(0.0),0.0,rough,f0,f90);
 return skyLighting(n,v,base,metal,rough,f0,f90)+s*(1.0-metal)*(skyRadiance(r,lobe)/max(skyRadiance(r,clamp(rough,0.0,1.0)),vec3f(1e-6))-1.0);
}
`;

/**
 * Edits core's lit fragment stage (already carrying Scatter's other edits) to read the maps: base colour times the
 * material colour, the alpha cut-off, roughness and metalness times the material's, occlusion on the ambient term
 * and the normal map through the cotangent frame. With `edgeFade` a coverage ring's alpha fades by
 * `edgeFadeShader`. Every map is sampled first, in uniform control flow.
 */
export function texturedFragment(
  code: string,
  cut: number,
  normalLine: string,
  coverage?: 'samples' | 'hashed',
  edgeFade = false,
  tile?: ScatterRegion,
  outline?: ScatterOutline,
  spread = false,
  cards = false,
): string {
  const at = code.indexOf('@fragment fn fragment');
  if (at < 0) throw typeError('Scatter textures need a lit shader with a fragment stage', 'scatter');
  const head = code.slice(0, at),
    body = code.slice(at),
    brace = body.indexOf('{') + 1,
    // Scatter's positiveColor stage copies its input to a `var i` first: the maps are read after that line.
    open = body.slice(brace).trimStart().startsWith('var i=') ? body.indexOf('\n', brace + 1) + 1 : brace;
  // A repeated region (`textures.repeat`): the region's texel at the folded uv, its rate the unbroken uv's.
  // With an outline (`textures.outline`) every alpha read is the region's times the outline's.
  const [uv, read, rates, wide, times] = tile
      ? tileShader(tile, outline)
      : ['i.uv', '', 'let suv1=dpdx(i.uv);let suv2=dpdy(i.uv);', 'i.uv', ''],
    alpha = `surfBase.a${times}`,
    map = (m: string) =>
      tile ? `textureSampleGrad(${m},scatterSampler,suv,suv1,suv2)` : `textureSample(${m},scatterSampler,i.uv)`;
  const sample =
    '\n ' +
    read +
    // A view-blended card (`textures.blendCards`) draws its share of the pixels (`cardShader`).
    // On a 'samples' ring the share is of its samples, taken where its output is written (`sampleAlpha`).
    (cards
      ? coverage === 'samples'
        ? 'scatterCardPixel=i.clip.xy;scatterCardT=i.cardTurn;'
        : 'if(!scatterCardKeep(i.clip.xy,i.cardTurn)){discard;}'
      : '') +
    `let surfBase=${map('scatterBase')};let surfOrm=${map('scatterOrm')};` +
    `let surfMap=${map('scatterNormal')}.xyz*2.0-1.0;` +
    `let sdp1=dpdx(i.position);let sdp2=dpdy(i.position);${rates}` +
    (coverage
      ? `let surfAlpha=${coverage === 'samples' ? `scatterSharp(${uv},suv1,suv2,${alpha})` : alpha}${edgeFade ? `*scatterEdgeKeep(${uv},suv1,suv2,${edgeFadeShader})` : ''};`
      : '') +
    (coverage === 'hashed'
      ? `if(surfAlpha<scatterHashed(${wide})){discard;}`
      : coverage === 'samples'
        ? `scatterAlpha=surfAlpha;scatterSalt=scatterCell(${uv},suv1,suv2);`
        : cut > 0
          ? `if(${alpha}<${cut.toFixed(6)}){discard;}`
          : '') +
    (coverage
      ? 'var surfColor=min(surfBase.rgb/max(surfBase.a,0.0039216),vec3f(1.0))*i.color;'
      : 'var surfColor=surfBase.rgb*i.color;') +
    'var surfRough=clamp(surfOrm.g*i.material.x,0.02,1.0);var surfMetal=surfOrm.b*i.material.y;' +
    (spread ? spreadShader : '');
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
  // A baked ring reads Sky's reflection through its texels' spread (`skyLobeShader`).
  const lobe = spread && code.includes('fn skyRadiance(') && rest.includes('let margoAmbient=skyLighting(');
  if (lobe) rest = rest.replace('let margoAmbient=skyLighting(', 'let margoAmbient=scatterSkyLobe(surfLobe,');
  // ... and the sun's highlight through it: core's direct GGX D reads the widened alpha^2 (surfLobe^4), its Smith
  // masking and Fresnel the texel's roughness, as the sky's split does (`directLobe`).
  if (spread && rest.includes(directGgx)) rest = rest.replace(directGgx, directLobe);
  return (
    (coverage === 'samples' ? 'var<private> scatterAlpha:f32=1.0;var<private> scatterSalt:u32=0u;\n' : '') +
    (coverage === 'samples' && cards
      ? 'var<private> scatterCardPixel:vec2f;var<private> scatterCardT:f32=0.0;\n'
      : '') +
    head +
    mapsShader(2) +
    (coverage === 'hashed' ? hashedAlphaShader : '') +
    (coverage === 'samples' ? pcgShader + sharpShader + maskShader : '') +
    (coverage && edgeFade ? edgeKeepShader : '') +
    (lobe ? skyLobeShader : '') +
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
 * wrapped, its colour returned with `scatterAlpha`. Applied last, after every other edit of the stage. With `mask`, the
 * target's sample count, the stage writes its own sample mask instead (`maskShader`, KB-SCATTER-A2CLAYERS1), so layers
 * pass light independently: draw it with alpha to coverage off. Without it, for a target that cannot take a written
 * mask (the WebGL2 layer), the hardware's alpha to coverage, whose layers share one set of samples.
 * @throws TypeError for a stage of another output (a capture's or a multiple render target's: draw those hashed).
 */
export function sampleAlpha(code: string, mask?: number): string {
  const head = oneColour.exec(code);
  if (!head) throw typeError('Scatter alpha to coverage needs a fragment stage writing one colour', 'scatter');
  // The inner function's parameters lose their attributes (builtins belong to the entry point only).
  const params = head[1].split(',').map((x) => x.replace(/@\w+(\([^)]*\))?\s*/g, '').trim()),
    names = params.map((x) => x.split(':')[0].trim()),
    // A view-blended card (`textures.blendCards`): its share of the samples with a written mask, else of the pixels.
    cards = code.includes('scatterCardT=i.cardTurn;'),
    keep = cards ? 'if(!scatterCardKeep(scatterCardPixel,scatterCardT)){discard;}' : '',
    share =
      cards && mask !== undefined
        ? `scatterCardSamples(scatterPcg(bitcast<vec2u>(vec2i(floor(scatterCardPixel)))),scatterCardT,${mask >>> 0}u)`
        : '';
  return (
    code.replace(head[0], `fn scatterSampled(${params.join(',')})->vec4f {`) +
    (mask === undefined
      ? `\n@fragment fn fragment(${head[1]})->@location(0) vec4f {let c=scatterSampled(${names.join(',')});${keep}return vec4f(c.rgb,scatterAlpha);}\n`
      : `\nstruct ScatterSamples {@location(0) color:vec4f,@builtin(sample_mask) mask:u32}\n@fragment fn fragment(${head[1]})->ScatterSamples {let c=scatterSampled(${names.join(',')});return ScatterSamples(vec4f(c.rgb,scatterAlpha),${share ? `scatterMaskOf(scatterAlpha,scatterSalt,${share},${mask >>> 0}u)` : `scatterMask(scatterAlpha,scatterSalt,${mask >>> 0}u)`});}\n`)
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
export function texturedShadow(
  code: string,
  cut: number,
  hashed = false,
  tile?: ScatterRegion,
  outline?: ScatterOutline,
  cards = 0,
): string {
  const t = tile && tileShader(tile, outline);
  const head = '->@builtin(position) @invariant vec4f {',
    back = /\n return (frame\.light\*[^\n]+);\n\}/;
  if (!code.includes(head) || !back.test(code))
    throw typeError('Scatter textures need the shadow stage they were written for', 'scatter');
  // A view-blended card (`textures.blendCards`) casts its share toward the light: the cascade's light matrix is
  // orthographic, so its depth row is the light's direction (a card's turn folds its normal toward it either way).
  const pose = /scatterPose\(p,n,([^;]*)\)\.world/.exec(code);
  if (cards > 0 && !pose)
    throw typeError('Scatter textures.blendCards needs the shadow stage it was written for', 'scatter');
  const weight =
      cards > 0
        ? `o.cardTurn=scatterCardTurn(scatterPose(p,n,${pose![1]}).normal,scatterPose(p,vec3f(0,1,0),${pose![1]}).normal,normalize(vec3f(frame.light[0].z,frame.light[1].z,frame.light[2].z)),${cards.toFixed(1)});`
        : '',
    read = `${t ? 'textureSampleGrad(scatterBase,scatterSampler,suv,suv1,suv2)' : 'textureSample(scatterBase,scatterSampler,i.uv)'}.a${t ? t[4] : ''}`;
  return (
    (cards > 0 ? cardShader : '') +
    `struct ScatterShadow {@builtin(position) @invariant clip:vec4f,@location(0) uv:vec2f${cards > 0 ? ',@location(1) cardTurn:f32' : ''}}
@group(1) @binding(0) var scatterSampler:sampler;
@group(1) @binding(1) var scatterBase:texture_2d<f32>;
` +
    code
      .replace('@location(1) n:vec3f,', '@location(1) n:vec3f,@location(2) uv:vec2f,')
      .replace(head, '->ScatterShadow {')
      .replace(back, `\n var o:ScatterShadow;o.clip=$1;o.uv=uv;${weight}return o;\n}`) +
    `
${hashed ? hashedAlphaShader : ''}@fragment fn fragment(i:ScatterShadow) {${t ? t[1] : ''}${cards > 0 ? 'if(!scatterCardKeep(i.clip.xy,i.cardTurn)){discard;}' : ''}if(${read}<${hashed ? `scatterHashed(${t ? t[3] : 'i.uv'})` : cut.toFixed(6)}){discard;}}
`
  );
}
