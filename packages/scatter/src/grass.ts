// Procedural grass blades (`@margoengine/scatter/grass`): a `Scatter` that takes no mesh. Each instance is a clump of
// blades the vertex stage builds on the GPU: a blade is a quadratic Bezier spine from its root (Jahrmann and Wimmer,
// Responsive Real-Time Grass Rendering for General 3D Scenes, I3D 2017) widened into a tapering strip, with its root
// offset, facing, height and lean drawn from a hash of the instance's world root and the blade's number, and its normal
// rounded across the width (after Wohllaib, Procedural Grass in Ghost of Tsushima, GDC 2021). The rings' vertex
// buffers hold only (side, along, blade number), so every LOD ring is the same clump with fewer segments.
import { Geometry, type EngineKernel } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { Scatter, type ScatterOptions } from '@margoengine/scatter';
import { rangeError, typeError } from '../../shared/errors.js';

/** The blades of every clump. All lengths are in instance units: `ScatterOptions.scale` scales the whole clump. */
export interface GrassShape {
  /** Tallest blade, above 0 (default 0.6). */
  height?: number;
  /** Fraction of `height` a blade may lose at random, 0 to 0.95 (default 0.4). */
  heightVariance?: number;
  /** Blade width at the root, above 0 (default 0.04); blades taper to a point. */
  width?: number;
  /** Blades a clump draws, an integer 1 to 64 (default 8). */
  blades?: number;
  /** Radius of the disc the blade roots of a clump fall in, 0 or more (default 0.15). */
  radius?: number;
  /** Largest sideways lean of a blade tip, as a fraction of its height, 0 to 0.95 (default 0.35). */
  lean?: number;
  /** How far the normal turns across the width so a flat blade shades round, 0 to 1 (default 0.3). */
  round?: number;
  /** Segments along a blade in rings 0, 1 and 2, integers 1 to 16 and not increasing (default [5, 3, 1]). */
  segments?: readonly [number, number, number];
  /**
   * How much a clump grows as a bunchgrass tussock, 0 to 1 (default 0.6): its blades root toward the crown at the
   * clump's centre and fan outward, the inner ones upright and the outer ones arching out to the full `lean`. At 0 the
   * roots fill the disc evenly and every blade leans its own random way, as before 2026-11-28.
   */
  tussock?: number;
  /**
   * Share of the blades that are cured (dead, straw coloured), 0 to 1 (default 0.2): standing dead leaves stay in a
   * living bunchgrass through the season. Each is picked by a hash of the blade, so it stays put as the camera moves.
   */
  dry?: number;
  /**
   * Linear RGB albedo of a cured blade (default [0.3476, 0.2394, 0.0983], wild oat litter measured by the ECOSTRESS
   * Spectral Library 1.0, samples VH354 and VH355). It keeps the brightness of the blade's root shade and variation.
   */
  dryColor?: readonly [number, number, number];
  /** Brightness spread from blade to blade within a clump, 0 to 1 (default 0.25): leaves differ in age and angle. */
  tone?: number;
  /**
   * Hue spread from blade to blade, a turn about the grey axis of up to this fraction of a full turn either way, 0 to
   * 0.5 (default 0.02): leaves of one sward run from yellow green to blue green with age, water and species.
   */
  hue?: number;
  /**
   * Share of the blades that are losing their chlorophyll, 0 to 1 (default 0.15): each such blade turns part of the
   * way, by a hash of the blade, to `yellowColor`, at the brightness its green would have had.
   */
  yellow?: number;
  /**
   * Linear RGB albedo of a yellowing leaf (default [0.1432, 0.1794, 0.0382]: the mean reflectance of the 39 sycamore
   * maple leaves of 8 to 20 ug/cm2 chlorophyll in the ANGERS 2003 leaf optical properties database).
   */
  yellowColor?: readonly [number, number, number];
  /**
   * Longest dead tip, as a fraction of the blade's length, 0 to 1 (default 0.25): grass leaves die back from the tip,
   * so each blade takes `dryColor` over its last 0 to `tipBrown` of its length (a hash of the blade picks how much),
   * blending in over that span.
   */
  tipBrown?: number;
  /**
   * Light through a living blade over the light it reflects, per linear RGB channel, each 0 to 4 (default
   * [1.0909, 1.1726, 0], the ANGERS 2003 green leaves of 40 ug/cm2 chlorophyll and more: transmittance integrates to
   * [0.0528, 0.0856, 0] and reflectance to [0.0484, 0.073, 0.0364]). It tints `blades.translucency`, so sunlight seen
   * through a blade glows yellow green with no blue, as a leaf held to the sun does.
   */
  transmittance?: readonly [number, number, number];
}
/** Options of `new GrassScatter(options)`: a Scatter's, with `blades` shading on by default, plus the blade shape. */
export interface GrassScatterOptions extends ScatterOptions {
  grass?: GrassShape;
}

const DEFAULTS = {
  height: 0.6,
  heightVariance: 0.4,
  width: 0.04,
  blades: 8,
  radius: 0.15,
  lean: 0.35,
  round: 0.3,
  segments: [5, 3, 1] as const,
  tussock: 0.6,
  dry: 0.2,
  dryColor: [0.3476, 0.2394, 0.0983] as const,
  tone: 0.25,
  hue: 0.02,
  yellow: 0.15,
  yellowColor: [0.1432, 0.1794, 0.0382] as const,
  tipBrown: 0.25,
  transmittance: [1.0909, 1.1726, 0] as const,
};
type RGB = readonly [number, number, number];
type Shape = typeof DEFAULTS & {
  segments: readonly [number, number, number];
  dryColor: RGB;
  yellowColor: RGB;
  transmittance: RGB;
};

/** Checks a shape and fills in its defaults. */
export function grassShape(shape: GrassShape = {}): Shape {
  if (!shape || typeof shape !== 'object')
    throw typeError(
      'GrassScatter grass must be a shape object such as { height: 0.6, blades: 8 }; omit it for the defaults',
      'scatter',
    );
  const s = { ...DEFAULTS, ...shape } as Shape;
  const { height, heightVariance, width, blades, radius, lean, round, segments, tussock, dry, dryColor, tone } = s;
  const within = (v: number, lo: number, hi: number) => Number.isFinite(v) && v >= lo && v <= hi;
  const rgb = (c: unknown, hi: number) =>
    Array.isArray(c) && c.length === 3 && c.every((v) => typeof v === 'number' && within(v, 0, hi));
  if (
    !within(s.hue, 0, 0.5) ||
    !within(s.yellow, 0, 1) ||
    !within(s.tipBrown, 0, 1) ||
    !rgb(s.yellowColor, 1) ||
    !rgb(s.transmittance, 4)
  )
    throw rangeError(
      'GrassScatter grass needs hue 0-0.5, yellow and tipBrown 0-1, yellowColor three linear RGB numbers 0-1 and transmittance three numbers 0-4',
      'scatter',
    );
  if (
    !(within(height, 1e-4, 1e4) && within(width, 1e-5, 1e3) && within(radius, 0, 1e4)) ||
    !within(heightVariance, 0, 0.95) ||
    !within(lean, 0, 0.95) ||
    !within(round, 0, 1) ||
    !within(tussock, 0, 1) ||
    !within(dry, 0, 1) ||
    !within(tone, 0, 1) ||
    !Array.isArray(dryColor) ||
    dryColor.length !== 3 ||
    !dryColor.every((v) => within(v, 0, 1)) ||
    !Number.isInteger(blades) ||
    !within(blades, 1, 64) ||
    !Array.isArray(segments) ||
    segments.length !== 3 ||
    !segments.every((v, i) => Number.isInteger(v) && within(v, 1, 16) && (!i || v <= segments[i - 1]))
  )
    throw rangeError(
      'GrassScatter grass needs height 0.0001-10000, width 0.00001-1000, radius 0-10000, heightVariance, lean 0-0.95, round, tussock, dry and tone 0-1, dryColor three linear RGB numbers 0-1, blades an integer 1-64 and three non-increasing integer segments 1-16',
      'scatter',
    );
  return s;
}

/** Horizontal reach of a clump from its root: the root disc, the widest lean and half a blade width. */
const reach = (s: Shape) => s.radius + s.lean * s.height + s.width / 2;

/**
 * The three ring meshes of a grass clump. Each vertex holds `(side * reach, along * height, slot * reach)`: `side` is
 * -1 or 1, `along` runs 0 to 1 up the blade and `slot` maps the blade number onto -1 to 1. The tip is a pair too, which
 * the GPU draws as one point until the pixel floor gives it a pixel's width (see {@link grassPoseCode}). The boxes these
 * positions span hold every blade the GPU builds, so culling by the mesh bounds stays conservative (a one-blade clump
 * puts its sides at `slot = side` for that).
 */
export function grassRings(shape: GrassShape = {}): [Geometry, Geometry, Geometry] {
  const s = grassShape(shape),
    r = reach(s);
  return s.segments.map((segments) => {
    const positions: number[] = [],
      normals: number[] = [],
      indices: number[] = [];
    for (let k = 0; k < s.blades; k++) {
      const z = (s.blades > 1 ? (k / (s.blades - 1)) * 2 - 1 : 0) * r,
        base = positions.length / 3;
      // One blade decodes as blade 0 whatever its z, so its sides take z = side * reach: the box must span the
      // reach in z too, as the GPU turns the blade to any heading.
      for (let i = 0; i <= segments; i++)
        for (const side of [-1, 1]) positions.push(side * r, (i / segments) * s.height, s.blades > 1 ? z : side * r);
      for (let i = 0; i < segments; i++) {
        const a = base + i * 2;
        indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    for (let i = 0; i < positions.length; i += 3) normals.push(0, 0, 1);
    return new Geometry(positions, normals, indices);
  }) as [Geometry, Geometry, Geometry];
}

const f = (v: number) => (Number.isInteger(v) ? `${v}.0` : `${v}`);

/**
 * WGSL that turns a ring vertex of {@link grassRings} into a blade vertex for the instance at `position`, wrapping
 * `scatterPose`: the shape's numbers are compiled in. Blades widen with distance like `ScatterOptions.blades` meshes,
 * but only across their own width: clumps do not spread.
 *
 * Pixel floor: no part of a blade is drawn narrower than the camera's pixel at its distance (`pixel`, the footprint
 * per metre), so a far blade is a connected line, never the broken runs and lone pixels a sub-pixel strip leaves
 * without multisampling (the phone-wire floor of Persson, "Phone-wire AA", 2012). The floor adds area, so each blade
 * is kept with the chance its own area over the floored area, by a hash of the blade: the field keeps its coverage and
 * colour while far blades thin out, as in stochastic simplification (Cook, Halstead, Planck and Ryu, "Stochastic
 * Simplification of Aggregate Detail", SIGGRAPH 2007). A blade of root width w tapering to a point, floored at a
 * pixel p, keeps w^2 / (w^2 + p^2) of its blades while w > p, and w / 2p below it.
 *
 * A stage with `coverDeclaration` (a ring `GrassScatter` draws by coverage) keeps every blade instead, draws it the
 * filter's radius wider on each side across its screen axis and hands the fragment its pixel distance across and true
 * half width for the tent filter of `coverCode`, so a blade adds its true share of each pixel, and a hash of the blade
 * as the coverage above which its coverage-depth stage writes depth (`coverCode` with `depth`). A stage with
 * `splitDeclaration` alone draws the blade's opaque core, the filter's radius in from each edge, writing depth.
 */
export function grassPoseCode(code: string, shape: GrassShape = {}): string {
  const s = grassShape(shape),
    r = reach(s),
    cover = code.includes('var<private> scatterCover'),
    split = code.includes('const scatterSplit'),
    head = 'fn scatterPose(p:vec3f,n:vec3f,position:vec4f,';
  if (code.split(head).length !== 2) throw typeError('grassPoseCode takes a scatter vertex stage', 'scatter');
  // In grassVertex, key is the clump's own seed: the bits of its yaw (rotation.x), which the cull draws from the
  // instance's hash, of its world cell on a follow grid (KB-SCATTER-FOLLOWSEED1). The world position is no seed: a
  // follow grid computes it from a centre that moves with the camera, so one world cell rounds to neighbouring floats
  // from different camera cells and its blades would take new shapes as the camera moved.
  // In grassVertex, pix is the pixel in the blade's own units, foot the floor of an opaque ring (1.5 pixels) and view
  // the eye's direction in them. A strip seen at an angle shows seen of its width, so the floor is foot / seen across
  // it (seen at least 0.25, so a blade seen edge on is not widened without bound; one still under a pixel there is
  // left out, as orientation culling does, Jahrmann and Wimmer 2017). A blade the floor leaves out shrinks to its root
  // over a band of the hash centred on keep (no pop as the camera moves; at most 0.05 wide and inside 0 to 1), so the
  // field keeps keep of its blade area on average, and every blade stays whole while keep is 1. scatterPose widens x
  // and z by wide, so `at` divides the spine and root out and only the width grows (across too). In scatterPose, view
  // is the eye's direction turned back by the instance's yaw into the clump's own axes (scatterTurn's yaw, inverted).
  return (
    code.replace(head, 'fn scatterPoseBase(p:vec3f,n:vec3f,position:vec4f,') +
    `
struct GrassVertex {p:vec3f,n:vec3f}
var<private> grassTone:vec4f=vec4f(1.0,0.0,0.0,0.0);
var<private> grassTip:f32=0.0;
fn grassHash(value:u32)->f32 {var x=value;x=(x^(x>>16u))*0x7feb352du;x=(x^(x>>15u))*0x846ca68bu;x=x^(x>>16u);return f32(x)/4294967296.0;}
fn grassVertex(p:vec3f,key:u32,wide:f32,pix:f32,view:vec3f)->GrassVertex {
 let side=p.x/${f(r)};let along=p.y/${f(s.height)};let k=u32(round((p.z/${f(r)}+1.0)*0.5*${f(s.blades - 1)}));
 let seed=(key*0x9e3779b9u)^((k+1u)*0xc2b2ae35u);
 let a=grassHash(seed)*6.2831853;${
   s.tussock > 0
     ? // A tussock: roots gather toward the crown, blades fan out from it and the outer ones arch furthest.
       `let u=grassHash(seed^0x68e31da4u);let d=${f(s.radius)}*mix(sqrt(u),u,${f(s.tussock)});
 let heading=a+(grassHash(seed^0xb5297a4du)-0.5)*6.2831853*(1.0-0.85*${f(s.tussock)});let fan=sqrt(d/max(${f(s.radius)},1e-6));`
     : `let d=${f(s.radius)}*sqrt(grassHash(seed^0x68e31da4u));
 let heading=grassHash(seed^0xb5297a4du)*6.2831853;`
 }let dir=vec3f(cos(heading),0.0,sin(heading));let right=vec3f(-dir.z,0.0,dir.x);
 grassTone=vec4f(1.0+(grassHash(seed^0x5bd1e995u)*2.0-1.0)*${f(s.tone)},select(0.0,1.0,grassHash(seed^0x27d4eb2fu)<${f(s.dry)}),(grassHash(seed^0x1656671bu)*2.0-1.0)*${f(s.hue)},select(0.0,grassHash(seed^0x6c078965u),grassHash(seed^0x41c64e6du)<${f(s.yellow)}));
 let dieback=${f(s.tipBrown)}*grassHash(seed^0x0bf03d2bu);grassTip=clamp((along-1.0+dieback)/max(dieback,1e-4),0.0,1.0);grassTip*=grassTip;
 let foot=1.5*pix;let w=${f(s.width)};let face=sqrt(max(1.0-dot(view,right)*dot(view,right),0.0));let seen=max(face,0.25);let wp=w*face;
${
  cover || split
    ? ` let grow=1.0;let t=along;
`
    : ` var keep=select(select(wp*wp/(wp*wp+foot*foot),wp/(2.0*foot),wp<foot),1.0,foot<=0.0);
 keep=select(keep,0.0,face<0.25&&wp<foot);
 let t=along;
 let band=max(min(0.05,2.0*min(keep,1.0-keep)),1e-6);
 let grow=select(clamp((keep-grassHash(seed^0x2c1b3c6du))/band+0.5,0.0,1.0),1.0,keep>=1.0);
 if(grow<=0.0){return GrassVertex(vec3f(0.0),vec3f(0.0,1.0,0.0));}
`
} let height=grow*${f(s.height)}*(1.0-${f(s.heightVariance)}*grassHash(seed^0x1b56c4e9u));
 let lean=${f(s.lean)}*${
   s.tussock > 0
     ? `mix(0.25+0.75*grassHash(seed^0x7f4a7c15u),(0.3+0.7*fan)*(0.75+0.25*grassHash(seed^0x7f4a7c15u)),${f(s.tussock)})`
     : '(0.25+0.75*grassHash(seed^0x7f4a7c15u))'
 };
 // Root (0,0,0), control point straight above at the blade's height, tip leaning along dir at the same length.
 let ctrl=vec3f(0.0,height,0.0);let tip=vec3f(0.0,height*sqrt(1.0-lean*lean),0.0)+dir*(height*lean);
 let spine=2.0*t*(1.0-t)*ctrl+t*t*tip;let tangent=2.0*(1.0-t)*ctrl+2.0*t*(tip-ctrl);
 let root=vec3f(cos(a)*d,0.0,sin(a)*d);
 let wt=w*(1.0-t);${
   cover || split
     ? // Coverage measures across the blade as the screen shows it: perp is perpendicular to the spine and the eye's
       // direction (turned to the side of right), rp how much of the blade's width shows along it and h the true half
       // width in pixels. A blade under 8 pixels tall turns to the two-pixel filter over 4 pixels (far, the weight of cover.ts)
       // and fr is the radius drawn, the larger filter's while it has any weight.
       ` var perp=cross(tangent,view);perp=select(right,perp/length(perp),dot(perp,perp)>1e-12);
 perp=select(perp,-perp,dot(perp,right)<0.0);let rp=dot(right,perp);let h=0.5*wt*rp/max(pix,1e-30);
 let far=clamp((8.0-height/max(pix,1e-30))/4.0,0.0,1.0);let fr=select(1.0,2.0,far>0.0);
${
  cover
    ? // Covered: the true strip plus the filter's radius each side, with the pixel distance from the centre line
      // and the true half width in pixels; w, the blade's hashed depth threshold (`coverCode` depth), so a blade
      // writes depth with the chance of its coverage and the pattern holds still on the blade.
      ` let across=select(right*(side*0.5*wt),right*(side*0.5*wt)+perp*(side*fr*pix),pix>0.0);
 scatterCover=select(vec4f(0.0,65536.0,0.0,0.5),vec4f(side*(h+fr),h,far,grassHash(seed^0x3c6ef372u)),pix>0.0);
`
    : // The opaque core of a split ring: the strip less the filter's radius each side, which the covered stage
      // covers fully.
      ` let across=right*(side*select(0.5*wt,max(h-fr,0.0)*pix/max(rp,1e-3),pix>0.0));
`
}`
     : ` let drawn=max(wt,foot/seen);let across=right*(side*0.5*drawn);
`
 } let at=vec3f((root.x+spine.x)/wide,spine.y,(root.z+spine.z)/wide)+vec3f(across.x,across.y*wide,across.z);
 let normal=normalize(cross(right,tangent));
 return GrassVertex(at,normalize(normal+right*(side*${f(s.round)})));
}
fn scatterPose(p:vec3f,n:vec3f,position:vec4f,rotation:vec4f,ground:vec4f,blade:vec4f,eye:vec3f,wind:vec4f,pixel:f32,sway:vec4f)->ScatterPose {
 let d=distance(position.xyz,eye);let wide=1.0+d*blade.y;let c=cos(rotation.x);let s=sin(rotation.x);
 let look=(position.xyz-eye)/max(d,1e-6);let view=vec3f(c*look.x-s*look.z,look.y,s*look.x+c*look.z);
 let g=grassVertex(p,bitcast<u32>(rotation.x),wide,d*pixel/(wide*position.w),view);
 var pose=scatterPoseBase(g.p,g.n,position,rotation,ground,blade,eye,wind,pixel,sway);pose.shade*=grassTone.x;return pose;
}
`
  )
    .replace(
      // A lit stage: the blade's hue turns by its own share (Rodrigues about the grey axis), a yellowing blade moves
      // toward the yellow colour and a cured blade, or the dead part of a tip, toward the dry colour, each at the
      // brightness its green would have had (root shade, tone and variation kept): the ratio of the drawn colour's
      // luminance to the material's.
      /(o\.color=[^;]+;)/,
      (line) =>
        `${line}{let lum=dot(o.color,vec3f(0.2126,0.7152,0.0722))/max(dot(material[0].rgb,vec3f(0.2126,0.7152,0.0722)),1e-4);` +
        `let k=vec3f(0.57735027);let turn=grassTone.z*6.2831853;o.color=max(o.color*cos(turn)+cross(k,o.color)*sin(turn)+k*dot(k,o.color)*(1.0-cos(turn)),vec3f(0.0));` +
        `o.color=mix(o.color,vec3f(${s.yellowColor.map(f).join(',')})*lum,grassTone.w);` +
        `o.color=mix(o.color,vec3f(${s.dryColor.map(f).join(',')})*lum,max(grassTone.y,grassTip));}`,
    )
    .replace(
      // Light through the blade: the measured transmittance over reflectance tints the translucency term.
      'i.transl)*',
      `i.transl)*vec3f(${s.transmittance.map(f).join(',')})*`,
    );
}

/** `grassHash` of {@link grassPoseCode} on the CPU: the same 32-bit integer hash, to a fraction 0 to 1. */
function grassHash(value: number): number {
  let x = value >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return Math.fround(((x ^ (x >>> 16)) >>> 0) / 4294967296);
}
const yawBits = new DataView(new ArrayBuffer(4));

/**
 * Where each blade of a clump meets the ground, in the clump's own units before its scale (y = 0): one `[x, 0, z]`
 * per blade, from the same hash, seed and root disc as the vertex stage of {@link grassPoseCode} (`key` the bits of
 * the instance's f32 yaw, blade `k`'s seed, its root angle and distance, tussock or even). The per-frame contact check
 * (`@margoengine/scatter/contact-check`) meets each against the drawn ground; `yaw` is a `readScatter` ring's `yaw`.
 */
export function grassBladeRoots(shape: GrassShape, yaw: number): Float64Array {
  const s = grassShape(shape),
    out = new Float64Array(3 * s.blades);
  yawBits.setFloat32(0, yaw, true);
  const key = yawBits.getUint32(0, true);
  for (let k = 0; k < s.blades; k++) {
    const seed = (Math.imul(key, 0x9e3779b9) ^ Math.imul(k + 1, 0xc2b2ae35)) >>> 0,
      a = grassHash(seed) * 6.2831853,
      u = grassHash(seed ^ 0x68e31da4),
      d = s.radius * (s.tussock > 0 ? Math.sqrt(u) + (u - Math.sqrt(u)) * s.tussock : Math.sqrt(u));
    out[3 * k] = Math.cos(a) * d;
    out[3 * k + 2] = Math.sin(a) * d;
  }
  return out;
}

/**
 * A grass `Scatter` with no mesh input: every instance is a clump of GPU-built blades (see {@link GrassShape}).
 * `blades` shading is on unless `options.blades` says otherwise; the shape is fixed for the scatter's life.
 * @throws as `Scatter`, and RangeError or TypeError for a bad `grass` shape.
 */
export class GrassScatter extends Scatter {
  readonly grass: Readonly<Shape>;
  constructor(options: GrassScatterOptions = {}) {
    if (!options || typeof options !== 'object')
      throw typeError('GrassScatter takes an options object; omit it for the defaults', 'scatter');
    const { grass, ...rest } = options;
    const shape = grassShape(grass);
    // Default albedo: green grass leaves, wild oat and ripgut brome (ECOSTRESS Spectral Library 1.0 samples VH352 and
    // VH350), each spectrum integrated to linear RGB under a 6504 K black body and averaged.
    super(grassRings(shape), { color: [0.1617, 0.2024, 0.0917], blades: {}, ...rest });
    this.grass = Object.freeze({
      ...shape,
      segments: Object.freeze([...shape.segments]) as Shape['segments'],
      dryColor: Object.freeze([...shape.dryColor]) as Shape['dryColor'],
      yellowColor: Object.freeze([...shape.yellowColor]) as Shape['yellowColor'],
      transmittance: Object.freeze([...shape.transmittance]) as Shape['transmittance'],
    });
  }
  /**
   * Makes a grass scatter and adds it to `engine`: `GrassScatter.attach(engine, options)`. The parameter also admits
   * meshes only so the class can stand in for a `Scatter`; passing them throws, since the blades are built on the GPU.
   */
  static override attach(
    engine: EngineKernel,
    options?: GrassScatterOptions | Geometry | readonly [Geometry, Geometry, Geometry],
  ): GrassScatter {
    if (options instanceof Geometry || Array.isArray(options))
      throw typeError(
        'GrassScatter builds its own blades; call GrassScatter.attach(engine, options) without meshes',
        'scatter',
      );
    const scatter = new GrassScatter(options as GrassScatterOptions | undefined);
    engineRuntime(engine).use(scatter);
    return scatter;
  }
  /**
   * The middle and far rings are drawn by coverage (`Scatter.coverRing`): every blade is tent-filtered into the pixels
   * it touches as alpha instead of a hashed keep, so the far field blends into the ground at its mean colour with no
   * lone pixels. The near ring is split: each blade's core is opaque and writes depth, and the whole blade is then
   * blended over it by coverage, so its edges and its tip are soft rather than stepped.
   */
  protected override coverRing(ring: number): 'cover' | 'split' {
    return ring > 0 ? 'cover' : 'split';
  }
  protected override poseCode(code: string, group: number, binding: number): string {
    return grassPoseCode(super.poseCode(code, group, binding), this.grass);
  }
}
