// The skin around an eye, built to the eye, for close-ups of an eye with `@margoengine/materials/eye` on the eyeball and
// `skin()` on the face, where a whole head's mesh is too coarse about the eye or not to hand. One radial sheet runs from
// the conjunctiva behind the lid margins, over the wet margins, the lids, the crease and the fold above it, out to the
// brow ridge, the nose's side, the temple and the cheek; with it come the caruncle in the inner corner, the red
// conjunctiva behind the fissure, the tear meniscus on the lower margin, eyelashes as tapered tubes in two to three
// rows gathered in clumps, and brow hairs rooted in the skin. `eyeRegionSkinMaps` bakes the sheet's colour, relief,
// roughness, thickness and pore density: the lids' fine concentric lines, crow's feet, the brow's darker skin, freckles,
// the wet margin and the redder, thinner lid skin, nearly free of pores.
//
// Measurements (adult, in millimetres, the eyeball 24 across):
// - The palpebral fissure is about 28 to 30 wide and 9 to 10 high in primary gaze; the upper margin crosses the cornea
//   about 4 to 5 above the pupil's centre (margin reflex distance 1) and the lower margin sits 5 to 5.5 below it (MRD2),
//   the outer corner 1 to 2 higher than the inner (Putterman, "Margin reflex distance (MRD) 1, 2, and 3", Ophthalmic
//   Plastic and Reconstructive Surgery 28(4), 2012; Farkas, Anthropometry of the Head and Face, 1994).
// - The lid margin is a strip about 2 thick between the skin and the conjunctiva; the lashes leave its front edge and the
//   tear film wets its back edge (Bermano, Beeler, Kozlov, Bradley, Bickel and Gross, "Detailed Spatio-Temporal
//   Reconstruction of Eyelids", SIGGRAPH 2015, whose captured lids show the strip, the crease and the fold rolling over
//   it in a blink).
// - The upper lid crease is 7 to 10 above the margin in a Western lid, where the levator's fibres reach the skin; the
//   fold of skin and fat above it hangs toward the crease and deepens as the lid closes.
// - The upper lid follows the eye up and down nearly one for one, the lower lid less (Becker and Fuchs, "Lid-eye
//   coordination during vertical gaze changes in man and monkey", J Neurophysiology 60, 1988); in a blink the upper lid
//   travels down over the eye and the lower lid rises a little (Casse et al. 2007, the timing in ./blink). The lid rides
//   over the cornea's bulge, which shifts with the gaze.
// - Upper lashes number about 90 to 160 in two to three rows, 6 to 12 long, longest in the middle and outer third,
//   curling up; the lower lashes are fewer, shorter and curl down (Thibaut, De Becker, Caisey, Baras, Karatas, Jammayrac,
//   Pisella and Bernard, "Human eyelash characterization", British Journal of Dermatology 162, 2010; Na, Kwon, Kim, Park,
//   Lee and Kim, "Ethnic characteristics of eyelashes", 2006). They gather in small clumps toward the tips.
// - Brow hairs are 0.05 to 0.1 thick; at the head they stand up, along the body they lie flat pointing out toward the
//   temple, those above the middle line down and those below it up, so the brow reads as two streams meeting.
// - The cornea's apex stands about 16 in front of the lateral orbital rim (Hertel exophthalmometry), so the face falls
//   away toward the temple and rises toward the nose's bridge.
//
// Everything is in the eye's frame: its centre at the origin, looking along +z, +y up, in scene units with the eyeball's
// radius `radius`. `side` 'left' (the person's left eye) puts the nose toward -x as seen from in front; 'right' mirrors.
import { Texture } from '@margoengine/materials';
import { skinColor, type SkinPhysiology } from '@margoengine/materials/skin';
import { parabolaFit } from '../../shared/parabola-fit.js';

/** Geometry in the shape `@margoengine/materials` createMesh takes. */
export interface EyeRegionGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /**
   * The skin's second UV set: each vertex's x and y on the resting face, in metres, so `skin({micro, microSpace: 'uv1'})`
   * keeps its pores on the skin through a blink. Only the skin sheet has one.
   */
  uvs1?: Float32Array;
  indices: Uint32Array;
}

/** A lid margin for `eye()` (`lid`, `lowerLid`): height + tilt s + curve s^2 at s radii toward the eye's right. */
export interface EyeRegionLid {
  height: number;
  tilt: number;
  curve: number;
}

/** Options of {@link eyeRegion}. */
export interface EyeRegionOptions {
  /** Eyeball radius in scene units. Default 0.012 (12 mm); everything scales with it. */
  radius?: number;
  /** Which eye: 'left' puts the nose toward -x seen from in front, 'right' toward +x. Default 'left'. */
  side?: 'right' | 'left';
  /** Upper lashes, how many. Default 142 (90 to 160 measured). 0 for none. */
  lashes?: number;
  /** Lower lashes, how many. Default 78 (75 to 80 measured). 0 for none. */
  lowerLashes?: number;
  /** Brow hairs, how many. Default 960. 0 for none. */
  brows?: number;
  /** Seed of the hair layout, an integer. Default 1. */
  seed?: number;
}

/** A pose of {@link EyeRegion}. Angles in radians. */
export interface EyeRegionPose {
  /** 0 open to 1 closed. Default 0. */
  blink?: number;
  /** The eye's up-down turn, up positive. Default 0. */
  gaze?: number;
  /** The eye's left-right turn, toward +x positive. Default 0. */
  yaw?: number;
  /** How far the fold's soft tissue trails the lid in a blink, -0.25 to 0.25 (a share of the fold). Default 0. */
  lag?: number;
  /** The lashes' flex, radians, -0.25 to 0.25: positive bends the upper lashes up. Default 0. */
  flex?: number;
}

/** What {@link eyeRegion} returns. Its geometries are rewritten in place by `pose`; pass them to `mesh.setGeometry`. */
export interface EyeRegion {
  /** The skin sheet: u round the fissure (0 the outer corner, 0.5 the inner, upper lid first), v from the conjunctiva (0) out. */
  skin: EyeRegionGeometry;
  /** The caruncle, a moist pink dome in the inner corner. Fixed. */
  caruncle: EyeRegionGeometry;
  /** The red conjunctiva behind the fissure, seen at the corners and between the lids in a blink. Fixed. */
  conjunctiva: EyeRegionGeometry;
  /** The tear meniscus along the lower margin: a thin clear strip for a glossy, transparent material. */
  meniscus: EyeRegionGeometry;
  /** Eyelashes, three-sided tubes: v from root (0) to tip (1). */
  lashes: EyeRegionGeometry;
  /** Brow hairs, three-sided tubes rooted in the skin, v root to tip. */
  brows: EyeRegionGeometry;
  /** The open lids for `eye({lid, lowerLid})`. */
  lid: EyeRegionLid;
  lowerLid: EyeRegionLid;
  /** The upper and lower margins' middle heights in radii at the last pose, for `eye()`'s live `lidHeight`. */
  lidHeight: number;
  lowerLidHeight: number;
  /**
   * The eyeball's turn at the last pose, a column-major 4x4 rotation about the ball's centre: yaw about y toward +x,
   * then the gaze about x, up positive, so the ball looks where the lids were posed for. Pass it as `eye()`'s `follow`
   * (`follow: () => region.turn`) for a ball whose centre is the origin of its mesh.
   */
  turn: Float32Array;
  /** Moves the lids, the lashes, the meniscus and the brow hairs to a pose. Returns this. */
  pose(pose?: EyeRegionPose): EyeRegion;
}

// The model is built for a 12 mm eyeball and scaled to `radius`.
const BALL = 0.012;
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const unit = (x: number) => clamp(x, 0, 1);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, x: number) => {
  const t = unit((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const ease = (t: number) => t * t * (3 - 2 * t);
const gauss = (x: number, w: number) => Math.exp(-((x / w) ** 2));
const check = (v: unknown, low: number, high: number, label: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < low || v > high)
    throw new RangeError(`eyeRegion ${label} must be from ${low} to ${high}`);
  return v;
};
// A hash of integer lattice points to 0..1, and smooth value noise and fractal sums built on it.
const hash = (i: number, j: number, k = 0) => {
  let h = (Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(k | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const noise = (x: number, y: number, seed = 0) => {
  const x0 = Math.floor(x),
    y0 = Math.floor(y),
    tx = ease(x - x0),
    ty = ease(y - y0),
    a = hash(x0, y0, seed),
    b = hash(x0 + 1, y0, seed),
    c = hash(x0, y0 + 1, seed),
    d = hash(x0 + 1, y0 + 1, seed);
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
};
const fractal = (x: number, y: number, octaves = 4, seed = 0) => {
  let sum = 0,
    amplitude = 0.5,
    frequency = 1,
    total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amplitude * noise(x * frequency, y * frequency, seed + o * 37);
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return sum / total;
};

// Area-weighted vertex normals of an indexed mesh.
function vertexNormals(p: Float32Array, idx: Uint32Array, out: Float32Array) {
  out.fill(0);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3,
      b = idx[t + 1] * 3,
      c = idx[t + 2] * 3,
      ux = p[b] - p[a],
      uy = p[b + 1] - p[a + 1],
      uz = p[b + 2] - p[a + 2],
      vx = p[c] - p[a],
      vy = p[c + 1] - p[a + 1],
      vz = p[c + 2] - p[a + 2],
      nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) {
      out[k] += nx;
      out[k + 1] += ny;
      out[k + 2] += nz;
    }
  }
  for (let k = 0; k < out.length; k += 3) {
    const l = Math.hypot(out[k], out[k + 1], out[k + 2]);
    if (l > 1e-12) {
      out[k] /= l;
      out[k + 1] /= l;
      out[k + 2] /= l;
    } else {
      out[k] = 0;
      out[k + 1] = 0;
      out[k + 2] = 1;
    }
  }
}
// A grid of (columns + 1) x (rows + 1) vertices, u along columns, v along rows, facing +z.
function grid(columns: number, rows: number): EyeRegionGeometry {
  const count = (columns + 1) * (rows + 1),
    uvs = new Float32Array(count * 2),
    indices = new Uint32Array(columns * rows * 6);
  for (let r = 0, k = 0; r <= rows; r++)
    for (let c = 0; c <= columns; c++, k += 2) [uvs[k], uvs[k + 1]] = [c / columns, r / rows];
  for (let r = 0, o = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      const a = r * (columns + 1) + c,
        d = a + columns + 1;
      indices.set([a, d, a + 1, a + 1, d, d + 1], o);
      o += 6;
    }
  return { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), uvs, indices };
}

/** A point of a lid margin: s from -1 (inner corner) to 1 (outer corner), in metres for a 12 mm ball, nose at -x. */
interface MarginPoint {
  x: number;
  y: number;
  z: number;
}
// The lid margins. The open fissure rises from the inner corner to the outer; the upper lid follows the gaze nearly one
// for one, the lower about a third; closed, the lids meet on a line a little below the middle. The margin sits on the
// ball (radius 12.3 mm, the lid's thickness over the 12 mm globe), flattening into the corners, and rides out over the
// cornea's bulge where the gaze points.
function margin(s: number, upper: boolean, blink: number, yaw: number, pitch: number): MarginPoint {
  const a = (s + 1) * 0.5,
    x = s * 0.0125,
    base = mix(-0.0013, 0.0008, a),
    arch = Math.sin(Math.PI * unit(a) ** 0.8),
    sag = Math.sin(Math.PI * unit(a) ** 1.18),
    medial = 0.00045 * Math.sin(Math.PI * unit(a / 0.18)) * (1 - blink),
    upperOpen = base + 0.0054 * Math.max(0, arch) ** 0.84 + medial,
    lowerOpen = base - 0.0049 * Math.max(0, sag) ** 0.88 - medial,
    follow = (1 - blink) * Math.max(0, arch) ** 0.6,
    upperY = upperOpen + clamp(pitch * 0.006, -0.0024, 0.0018) * follow,
    lowerY = lowerOpen + clamp(pitch * 0.0022, -0.0011, 0.0008) * follow,
    closed = base - 0.0034 * Math.max(0, sag) ** 0.92;
  const y = upper
    ? mix(upperY, closed - 0.00072 * Math.max(0, sag), blink)
    : mix(lowerY, closed + 0.00005 * Math.max(0, sag), blink);
  const r2 = x * x + y * y,
    lid = 0.0123,
    onBall = r2 < lid * lid ? Math.sqrt(lid * lid - r2) : 0,
    corner = smooth(0.68, 1, Math.abs(s));
  let z = mix(Math.max(onBall, 0.004), s < 0 ? 0.0042 : 0.0036, corner * 0.72);
  z += upper ? blink * 0.00055 * Math.max(0, arch) : -blink * 0.00035 * Math.max(0, sag);
  // The cornea's bulge under the lid, where the eye looks.
  const gx = Math.sin(yaw) * Math.cos(pitch),
    gy = Math.sin(pitch),
    gz = Math.cos(yaw) * Math.cos(pitch),
    along = (x * gx + y * gy + z * gz) / (Math.hypot(x, y, z) || 1);
  if (along > 0.72) z += 0.00068 * ((along - 0.72) / 0.28) ** 2;
  return { x, y, z };
}

/**
 * The skin, lashes and brow hairs about one eye, posable for blinks and gaze. Pair it with an eyeball of `radius` at the
 * origin carrying `eye({lid: region.lid, lowerLid: region.lowerLid})` (made with `follow` so the ball's mesh stays put
 * while the iris turns), and set the eye feature's `lidHeight` and `lowerLidHeight` from the region after each `pose`.
 * Give the skin the maps of {@link eyeRegionSkinMaps}.
 * @example
 * const region = eyeRegion();
 * const maps = eyeRegionSkinMaps();
 * const face = new PbrMaterial({ map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.roughnessMap, features: [skin()] });
 * const skinMesh = createMesh(engine, region.skin, face);
 * region.pose({ blink: 0.5 });
 * skinMesh.setGeometry(region.skin);
 */
export function eyeRegion(options: EyeRegionOptions = {}): EyeRegion {
  const { radius = BALL, side = 'left', lashes = 142, lowerLashes = 78, brows = 960, seed = 1 } = options;
  check(radius, 1e-6, 1e6, 'radius');
  if (side !== 'right' && side !== 'left') throw new TypeError("eyeRegion side must be 'right' or 'left'");
  for (const [v, label, max] of [
    [lashes, 'lashes', 400],
    [lowerLashes, 'lowerLashes', 300],
    [brows, 'brows', 4000],
  ] as const)
    if (!Number.isInteger(v) || v < 0 || v > max)
      throw new RangeError(`eyeRegion ${label} must be an integer from 0 to ${max}`);
  if (!Number.isInteger(seed)) throw new TypeError('eyeRegion seed must be an integer');
  const scale = radius / BALL,
    mirror = side === 'right',
    salt = seed * 7919;
  const rand = (i: number, j: number) => hash(i, j + salt);

  // The skin sheet: columns round the fissure (u 0 the outer corner, the upper lid to u 0.5 at the inner corner, then
  // the lower lid back), rows from the conjunctiva behind the margin (v 0) to the sheet's edge (v 1).
  const U = 144,
    V = 42,
    skin = grid(U, V);
  const sheet = (blink: number, yaw: number, pitch: number, lag: number) => {
    const p = skin.positions,
      gx = Math.sin(yaw) * Math.cos(pitch),
      gy = Math.sin(pitch),
      gz = Math.cos(yaw) * Math.cos(pitch);
    let k = 0;
    for (let row = 0; row <= V; row++) {
      const v = row / V;
      for (let column = 0; column <= U; column++) {
        const c = column === U ? 0 : column,
          angle = (c / U) * Math.PI * 2,
          cu = Math.cos(angle),
          su = Math.sin(angle),
          upper = c <= U / 2,
          m = margin(cu, upper, blink, yaw, pitch),
          up = Math.max(0, su),
          down = Math.max(0, -su),
          across = Math.abs(cu);
        let x = m.x,
          y = m.y,
          z = m.z;
        if (v < 0.19) {
          // The margin strip, rolling from the conjunctiva in the socket (v 0) over the wet margin to the skin's edge.
          const e = v / 0.19,
            thick = 0.00185 * (0.45 + 0.55 * (1 - across * 0.5)),
            press = upper ? 1 - blink * 0.88 : 1 - blink * 0.55,
            out = (0.5 + 0.5 * Math.sin((e - 0.5) * Math.PI)) * thick * 0.52 * press,
            depth = e < 0.45 ? mix(-0.0016, 0.00045, e / 0.45) : mix(0.00045, thick, (e - 0.45) / 0.55);
          x += cu * out * 0.35;
          y += su * out * 0.92;
          z += depth - (upper ? blink * (1 - e) * 0.00065 : 0);
        } else {
          // The skin, from the margin out; rings pack toward the margin.
          const e = (v - 0.19) / 0.81,
            thick = 0.00185 * (0.45 + 0.55 * (1 - across * 0.5)),
            press = upper ? 1 - blink * 0.88 : 1 - blink * 0.55,
            spread = e ** 1.48,
            reachX = mix(0.03, 0.034, 0.5 + 0.5 * cu),
            reachY = mix(0.025, 0.027, 0.5 + 0.5 * su),
            edgeX = m.x + cu * reachX,
            edgeY = -0.0002 + su * (0.004 + reachY),
            near = e < 0.52 ? (1 - e / 0.52) ** 2.25 : 0,
            rest = margin(cu, upper, 0, 0, 0),
            // The skin's rest path starts at the margin strip's outer edge, where the strip leaves it: started at the
            // margin's own line, the first rings were pulled back up toward it and the lower lid stood out as a flat
            // ledge facing up, a thick pink shelf under the eye.
            restX = mix(rest.x + cu * thick * 0.35, edgeX, spread),
            restY = mix(rest.y + su * thick * 0.48, edgeY, spread),
            // The upper lid's skin is pulled down in a blink and up with the gaze.
            pull = (-blink * 0.00095 + Math.max(0, pitch) * 0.0014) * gauss(e - 0.48, 0.2) * up ** 0.85;
          x = mix(restX, m.x + cu * thick * 0.35 * press, near);
          y = mix(restY, m.y + su * thick * 0.48 * press, near) + pull;
          // Near the eye the lids ride the ball; further out the face's own shape: the brow ridge, the nose's side,
          // the cheek, the temple falling back, and the whole curving away top and bottom.
          const r2 = x * x + y * y,
            hug = BALL + thick + 0.00025,
            onBall = r2 < hug * hug ? Math.sqrt(hug * hug - r2) : 0,
            browRidge = 0.0056 * gauss(y - 0.0112, 0.0068) * (1 - 0.35 * smooth(0.013, 0.028, x)),
            noseSide = 0.0095 * smooth(-0.01, -0.028, x) * gauss(y - 0.001, 0.02),
            cheek = 0.0054 * smooth(-0.006, -0.02, y) * (1 - 0.35 * smooth(0.015, 0.03, x)),
            temple = -0.0125 * smooth(0.011, 0.034, x),
            round = -0.004 * (y / 0.026) ** 2,
            face = 0.0086 + browRidge + noseSide + cheek + temple + round;
          z = mix(Math.max(onBall, m.z + thick), face, smooth(0.06, 0.54, e));
          // The upper lid's crease, moving up a little in a blink, and the fold of skin above it; the fold trails the
          // lid by `lag`.
          const creaseAt = 0.28 + blink * 0.05,
            onUpper = up ** 0.78 * (1 - smooth(0.84, 1, Math.abs(cu))),
            fold = 1 - blink * 0.88 + lag * 0.35;
          z += -0.0046 * gauss(e - creaseAt, 0.052) * onUpper * Math.max(0.04, fold);
          z += 0.0028 * gauss(e - 0.42, 0.11) * onUpper * (0.68 + 0.32 * (1 - blink));
          // The lower lid's bulge over the tarsus and the lid-cheek junction below it.
          const onLower = down ** 0.85 * (1 - smooth(0.8, 1, Math.abs(cu)));
          z += 0.0005 * gauss(e - 0.2, 0.09) * onLower * (1 + blink * 0.22) - 0.00135 * gauss(e - 0.34, 0.14) * onLower;
          // The cornea's bulge pushes the lid skin out where the eye looks; nothing near the eye sinks into the ball.
          const along = (x * gx + y * gy + z * gz) / (Math.hypot(x, y, z) || 1),
            bulge = along > 0.72 ? 0.00075 * ((along - 0.72) / 0.28) ** 2 * (1 - smooth(0.28, 0.55, e)) : 0,
            keep = 0.01345 + bulge;
          if (z > -0.002 && x * x + y * y < keep * keep) z = Math.max(z, Math.sqrt(keep * keep - x * x - y * y));
          else z += bulge;
        }
        p[k++] = x;
        p[k++] = y;
        p[k++] = z;
      }
    }
  };

  // The caruncle: a lobed dome 2.9 by 2.1 in the inner corner.
  const caruncle = (() => {
    const g = grid(24, 16);
    for (let row = 0, k = 0; row <= 16; row++) {
      const phi = (row / 16) * Math.PI;
      for (let column = 0; column <= 24; column++, k += 3) {
        const th = (column / 24) * Math.PI * 2,
          lobes = 1 + 0.08 * Math.sin(th * 3 + 0.5) * Math.sin(phi * 2);
        g.positions[k] = -0.011 + Math.cos(th) * Math.sin(phi) * 0.00145 * lobes;
        g.positions[k + 1] = -0.0013 + Math.sin(th) * Math.sin(phi) * 0.00105 * lobes;
        g.positions[k + 2] = 0.0036 + Math.cos(phi) * 0.00095 * lobes;
      }
    }
    return g;
  })();
  // The conjunctiva behind the fissure: a shallow red bowl.
  const conjunctiva = (() => {
    const g = grid(32, 16);
    for (let row = 0, k = 0; row <= 16; row++) {
      const y = mix(-0.012, 0.012, row / 16);
      for (let column = 0; column <= 32; column++, k += 3) {
        const x = mix(-0.017, 0.017, column / 32);
        g.positions[k] = x;
        g.positions[k + 1] = y;
        g.positions[k + 2] = 0.0022 - (x * x * 12 + y * y * 16);
      }
    }
    return g;
  })();
  // The tear meniscus: a thin wedge of tear along the lower margin, highest toward the inner corner.
  const MU = 64,
    MV = 4,
    meniscus = grid(MU, MV);
  const tear = (blink: number, yaw: number, pitch: number) => {
    const p = meniscus.positions;
    for (let row = 0, k = 0; row <= MV; row++) {
      const e = row / MV,
        bow = Math.sin(e * Math.PI),
        fall = (1 - e) ** 1.35;
      for (let column = 0; column <= MU; column++, k += 3) {
        const t = column / MU,
          m = margin(mix(-0.93, 0.92, t), false, blink, yaw, pitch),
          inner = 1 + 0.55 * gauss(t - 0.12, 0.11),
          height = 0.00046 * (Math.sin(t * Math.PI) ** 0.72 * (1 - blink * 0.94)) * inner;
        p[k] = m.x;
        p[k + 1] = m.y + fall * height;
        p[k + 2] = m.z + 0.00014 + e * 0.00062 - bow * 0.00024;
      }
    }
  };

  // Lashes. Each has a root along the margin, a row (the rows step back from the margin's front edge), a length, a root
  // radius, a curl, a sideways splay that fans them out toward the outer corner, and a clump whose members bend toward a
  // shared tip.
  interface Lash {
    s: number;
    upper: boolean;
    length: number;
    root: number;
    curl: number;
    splay: number;
    rowY: number;
    rowZ: number;
    clumpS: number;
    clumpCurl: number;
    pull: number;
    taper: number;
  }
  const lashList: Lash[] = [];
  const addLashes = (count: number, upper: boolean) => {
    const offset = upper ? 0 : 300,
      clumpCount = upper ? 26 : 14,
      [from, to] = upper ? [-0.78, 0.9] : [-0.62, 0.86],
      clumps = Array.from({ length: clumpCount }, (_, c) => ({
        s: mix(from, to, clamp((c + 0.25 + 0.5 * rand(c + offset / 3, 41)) / clumpCount, 0.02, 0.98)),
        curl: (rand(c + offset / 3, 42) - 0.5) * (upper ? 0.26 : 0.2),
        splay: (rand(c + offset / 3, 43) - 0.5) * (upper ? 0.18 : 0.16),
      }));
    for (let n = 0; n < count; n++) {
      const i = n + offset,
        // The lower lashes stand in three to four imperfect rows with gaps (Thibaut et al. 2010), so their spacing is
        // far less even than the upper row's.
        s = mix(from, to, unit((n + 0.5) / count + (rand(i, 1) - 0.5) * (upper ? 0.022 : 2.4 / count))),
        a = (s + 1) * 0.5,
        loose = rand(i, 19) < (upper ? 0.22 : 0.26);
      let clump = clumps[0];
      for (const c of clumps) if (Math.abs(c.s - s) < Math.abs(clump.s - s)) clump = c;
      if (upper) {
        const row = n % 3,
          middle = Math.sin(Math.PI * clamp(a, 0.06, 0.98) ** 0.72),
          outer = 0.66 + 0.5 * smooth(0.18, 0.82, a),
          rowLength = row === 0 ? 0.76 : row === 1 ? 1.04 : 0.94,
          short = loose ? 0.72 + 0.28 * rand(i, 21) : 1,
          thick = (0.64 + 0.7 * rand(i, 3) ** 1.2) * (row === 0 ? 0.8 : 1.05),
          pull = loose ? 0.08 + 0.14 * rand(i, 6) : 0.56 + 0.34 * rand(i, 6);
        lashList.push({
          s,
          upper,
          length: (0.0024 + 0.004 * middle * outer) * rowLength * short * (0.76 + 0.44 * rand(i, 2)),
          root: 0.000084 * thick * (0.72 + 0.34 * middle),
          curl: 0.6 + 0.32 * rand(i, 4) + 0.15 * smooth(0.4, 0.95, a) + clump.curl * pull,
          splay: mix(-0.28, 0.7, a) + clump.splay * pull + (rand(i, 5) - 0.5) * 0.24,
          rowY: row === 0 ? 0.00014 : row === 1 ? 0.00034 : 0.00054,
          rowZ: row === 0 ? 0.00158 : row === 1 ? 0.00174 : 0.00188,
          clumpS: clump.s,
          clumpCurl: clump.curl,
          pull,
          taper: 0.78 + 0.38 * rand(i, 23),
        });
      } else {
        const middle = Math.sin(Math.PI * clamp(a, 0.05, 0.98) ** 0.85),
          pull = loose ? 0.08 : 0.42 + 0.34 * rand(i, 6);
        lashList.push({
          s,
          upper,
          // 6 to 8 long in the middle (Thibaut et al. 2010), shorter toward the corners, some short new growth. The
          // longest stop near 7: at up to 7.6, lying down the cheek, they read as stray hairs.
          length: (0.0022 + 0.004 * middle) * (rand(i, 24) < 0.2 ? 0.45 + 0.3 * rand(i, 25) : 0.84 + 0.24 * rand(i, 2)),
          // Finer than the upper lashes, and each aimed its own way: alike in curl and splay they hung as an even comb
          // of black strokes.
          root: 0.000038 * (0.65 + 0.65 * rand(i, 3)) * (0.72 + 0.32 * middle),
          curl: 0.28 + 0.56 * rand(i, 4) + clump.curl * pull,
          splay: mix(-0.22, 0.52, a) + clump.splay * pull + (rand(i, 5) - 0.5) * 0.3,
          // Rooted in the lid margin's front edge, a row or two deep: rooted up to 0.6 below it, they rose from the
          // cheek's skin.
          rowY: -0.00008 - rand(i, 8) * 0.00016,
          rowZ: 0.00162 + rand(i, 9) * 0.00014,
          clumpS: clump.s,
          clumpCurl: clump.curl,
          pull,
          taper: 0.82 + 0.34 * rand(i, 23),
        });
      }
    }
  };
  addLashes(lashes, true);
  addLashes(lowerLashes, false);
  // A tube of `sides` sides and `segments` segments per hair.
  const tubes = (count: number, segments: number, sides: number): EyeRegionGeometry => {
    const per = (segments + 1) * sides,
      uvs = new Float32Array(count * per * 2),
      indices = new Uint32Array(count * segments * sides * 6);
    for (let h = 0, u = 0, o = 0; h < count; h++) {
      const base = h * per;
      for (let g = 0; g <= segments; g++)
        for (let s = 0; s < sides; s++) [uvs[u++], uvs[u++]] = [(h + s / sides) / count, g / segments];
      for (let g = 0; g < segments; g++) {
        const a = base + g * sides,
          b = a + sides;
        for (let s = 0; s < sides; s++) {
          const t = (s + 1) % sides;
          indices.set([a + s, a + t, b + s, a + t, b + t, b + s], o);
          o += 6;
        }
      }
    }
    return { positions: new Float32Array(count * per * 3), normals: new Float32Array(count * per * 3), uvs, indices };
  };
  const LASH_SEGMENTS = 7,
    ringX = [1, -0.5, -0.5],
    ringY = [0, 0.8660254, -0.8660254],
    lashGeometry = tubes(lashList.length, LASH_SEGMENTS, 3);
  const lay = (blink: number, yaw: number, pitch: number, flex: number) => {
    const p = lashGeometry.positions;
    let k = 0;
    for (const lash of lashList) {
      const m = margin(lash.s, lash.upper, blink, yaw, pitch),
        middle = 1 - Math.abs(lash.s) * 0.45,
        rootX = m.x,
        rootY = m.y + lash.rowY * (lash.upper ? 1 - blink * 0.88 : 1 - blink * 0.35),
        rootZ = m.z + lash.rowZ * (0.48 + 0.52 * middle) - 0.00022 - (lash.upper ? blink * 0.00014 : 0),
        // A closing upper lid pushes its lashes down; the lower lid's tilt a little up.
        tilt = lash.upper ? -blink * 1.18 + flex * 0.9 : blink * 0.28 - flex * 0.35,
        towardX = (lash.clumpS - lash.s) * 0.0115 * lash.pull,
        towardY = lash.clumpCurl * 0.0009 * lash.pull;
      for (let g = 0; g <= LASH_SEGMENTS; g++) {
        const f = g / LASH_SEGMENTS,
          along = lash.length * f,
          pitchAngle = lash.upper
            ? -0.34 + tilt + f ** 1.25 * lash.curl * (1.02 - blink * 0.42)
            : // Out from the lid first, then curving down near the tip, so a lash stays close to the lid's edge seen
              // from in front (lying down the cheek from the root, each one read as a stray hair).
              0.12 + tilt - f ** 1.8 * lash.curl * 0.9,
          // A lower lash bends a little sideways along its length, one way or the other, so none is a straight rod.
          splay = lash.splay * (0.55 + 0.65 * f) + (lash.upper ? 0 : (lash.taper - 0.99) * 1.4 * Math.sin(Math.PI * f)),
          gather = f ** 1.65,
          cx = rootX + Math.sin(splay) * along + towardX * gather,
          cy = rootY + Math.sin(pitchAngle) * along + towardY * gather,
          cz = rootZ + Math.cos(pitchAngle) * Math.cos(splay) * along,
          // Full width just past the root and along most of the shaft, tapering over its outer part to a fine tip (an
          // eyelash's shaft keeps its diameter and narrows toward the tip: Thibaut et al. 2010). Thinning evenly from the
          // root, a lash was half as wide by its middle and the fringe read as wisps.
          r = lash.root * (0.72 + 0.28 * smooth(0, 0.14, f)) * (1 - 0.96 * smooth(0.35, 1, f)) ** lash.taper;
        for (let s = 0; s < 3; s++) {
          p[k++] = cx + ringX[s] * r;
          p[k++] = cy + ringY[s] * r * 0.85;
          p[k++] = cz + ringY[s] * r * 0.35;
        }
      }
    }
  };

  // Brow hairs, rooted in the skin sheet's vertices over the brow, so they move with the skin. The brow runs from its
  // head over the inner corner (-x) to its tail past the outer corner, arching highest about two thirds out and
  // thinning toward the tail; its hairs follow guide strands so neighbours flow together.
  const BROW_SEGMENTS = 4,
    browGeometry = tubes(brows, BROW_SEGMENTS, 3),
    browRoots = new Uint32Array(brows * (BROW_SEGMENTS + 1) * 3),
    browOffsets = new Float32Array(brows * (BROW_SEGMENTS + 1) * 3 * 3);
  const browY = (t: number) => 0.0098 + 0.0024 * Math.sin(Math.PI * t ** 0.82) - 0.0016 * smooth(0.7, 1, t),
    browX = (t: number) => mix(-0.0195, 0.0225, t),
    browHalf = (t: number) => mix(0.0033, 0.0011, smooth(0.38, 1, t));
  sheet(0, 0, 0, 0);
  if (brows > 0) {
    const p = skin.positions,
      candidates: number[] = [];
    for (let row = Math.floor(V * 0.3); row <= V; row++)
      for (let column = 0; column <= Math.floor(U * 0.54); column++) {
        const i = row * (U + 1) + column;
        if (p[i * 3 + 1] > 0.004) candidates.push(i);
      }
    const nearest = (x: number, y: number) => {
      let best = Infinity,
        at = candidates[0];
      for (const i of candidates) {
        const d = (p[i * 3] - x) ** 2 + (p[i * 3 + 1] - y) ** 2;
        if (d < best) [best, at] = [d, i];
      }
      return at;
    };
    const guides = Array.from({ length: 42 }, (_, g) => {
      const t = clamp((g + 0.2 + 0.6 * rand(g, 501)) / 42, 0.01, 0.99);
      return {
        x: browX(t),
        y: browY(t) + (rand(g, 502) - 0.5) * mix(0.0028, 0.0009, smooth(0.38, 1, t)) * 1.4,
        turn: (rand(g, 503) - 0.5) * 0.24,
        bend: (rand(g, 504) - 0.5) * 0.00035,
      };
    });
    let k = 0,
      o = 0;
    for (let h = 0; h < brows; h++) {
      const t = unit((h + 0.5) / brows + (rand(h, 1) - 0.5) * 0.04),
        x0 = browX(t),
        half = browHalf(t),
        off = (rand(h, 2) + rand(h, 9) - 1) * half,
        y0 = browY(t) + off,
        centre = 1 - Math.min(1, Math.abs(off) / half),
        loose = rand(h, 31) < 0.24;
      let guide = guides[0],
        best = Infinity;
      for (const g of guides) {
        const d = (g.x - x0) ** 2 + ((g.y - y0) * 1.8) ** 2;
        if (d < best) [best, guide] = [d, g];
      }
      const follow = loose ? 0.06 : 0.42 + 0.36 * rand(h, 33),
        head = smooth(0, 0.14, t),
        length = mix(0.004, 0.0036, t) * (0.65 + 0.52 * rand(h, 3)) * (0.72 + 0.28 * head),
        width = 0.000044 * (0.58 + 0.8 * rand(h, 4) ** 1.15) * (0.74 + 0.34 * centre) * (0.78 + 0.22 * head),
        taper = 0.8 + 0.4 * rand(h, 35),
        // Up at the head, turning to lie along the brow toward the tail; hairs above the middle point down, below up.
        angle = mix(1.08, -0.36, smooth(0, 0.78, t)) - off * 78 + guide.turn * follow + (rand(h, 5) - 0.5) * 0.24;
      for (let g = 0; g <= BROW_SEGMENTS; g++) {
        const f = g / BROW_SEGMENTS,
          pullG = f * f * follow,
          dx = Math.cos(angle) * length * f + (guide.x - x0) * 0.22 * pullG,
          dy = Math.sin(angle) * length * f - (0.00032 - guide.bend * follow) * f * f + (guide.y - y0) * 0.28 * pullG,
          hx = x0 + dx,
          hy = y0 + dy,
          root = nearest(hx, hy),
          lift = mix(-0.00012, 0.00048, smooth(0, 0.38, f)) + 0.00018 * Math.sin(f * Math.PI),
          hz = p[root * 3 + 2] + lift,
          r = width * (0.42 + 0.58 * smooth(0, 0.24, f)) * (1 - f * 0.95) ** taper;
        for (let s = 0; s < 3; s++) {
          const px = hx + ringX[s] * r,
            py = hy + ringY[s] * r,
            pz = hz + ringY[s] * r * 0.45;
          browRoots[k++] = root;
          browOffsets[o++] = px - p[root * 3];
          browOffsets[o++] = py - p[root * 3 + 1];
          browOffsets[o++] = pz - p[root * 3 + 2];
        }
      }
    }
  }
  const settleBrows = () => {
    const p = skin.positions,
      q = browGeometry.positions;
    for (let i = 0, a = 0; i < browRoots.length; i++, a += 3) {
      const r = browRoots[i] * 3;
      q[a] = p[r] + browOffsets[a];
      q[a + 1] = p[r + 1] + browOffsets[a + 1];
      q[a + 2] = p[r + 2] + browOffsets[a + 2];
    }
  };

  // Scale to `radius`, mirror for the right eye (turning the triangles so they keep facing out), then normals.
  const finish = (g: EyeRegionGeometry, fresh: boolean) => {
    const p = g.positions;
    if (scale !== 1 || mirror)
      for (let i = 0; i < p.length; i += 3) {
        p[i] *= mirror ? -scale : scale;
        p[i + 1] *= scale;
        p[i + 2] *= scale;
      }
    if (fresh && mirror)
      for (let t = 0; t < g.indices.length; t += 3)
        [g.indices[t + 1], g.indices[t + 2]] = [g.indices[t + 2], g.indices[t + 1]];
    vertexNormals(p, g.indices, g.normals);
  };
  // The sheet's first and last columns are the same points: give them one normal.
  const seam = () => {
    const n = skin.normals;
    for (let row = 0; row <= V; row++) {
      const a = row * (U + 1) * 3,
        b = (row * (U + 1) + U) * 3,
        x = n[a] + n[b],
        y = n[a + 1] + n[b + 1],
        z = n[a + 2] + n[b + 2],
        l = Math.hypot(x, y, z) || 1;
      n[a] = n[b] = x / l;
      n[a + 1] = n[b + 1] = y / l;
      n[a + 2] = n[b + 2] = z / l;
    }
  };
  finish(caruncle, true);
  finish(conjunctiva, true);

  // The open lids, fitted for eye(): the margins' heights at s radii across, s toward the eye's right (+x).
  const fit = (upper: boolean): EyeRegionLid => {
    const xs: number[] = [],
      ys: number[] = [];
    for (let i = -8; i <= 8; i++) {
      const m = margin((i / 8) * 0.85, upper, 0, 0, 0);
      xs.push(((mirror ? -m.x : m.x) / BALL) * 1);
      ys.push(m.y / BALL);
    }
    const [height, tilt, curve] = parabolaFit(xs, ys)!;
    return { height, tilt, curve };
  };
  let first = true;
  const region: EyeRegion = {
    skin,
    caruncle,
    conjunctiva,
    meniscus,
    lashes: lashGeometry,
    brows: browGeometry,
    lid: fit(true),
    lowerLid: fit(false),
    lidHeight: 0,
    lowerLidHeight: 0,
    turn: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    pose({ blink = 0, gaze = 0, yaw = 0, lag = 0, flex = 0 }: EyeRegionPose = {}) {
      check(blink, 0, 1, 'blink');
      check(gaze, -0.8, 0.8, 'gaze');
      check(yaw, -0.8, 0.8, 'yaw');
      check(lag, -0.25, 0.25, 'lag');
      check(flex, -0.25, 0.25, 'flex');
      // The model is built nose at -x; a right eye's yaw toward +x is the model's toward -x.
      const y = mirror ? -yaw : yaw;
      sheet(blink, y, gaze, lag);
      settleBrows();
      tear(blink, y, gaze);
      lay(blink, y, gaze, flex);
      finish(skin, first);
      seam();
      // The rest pose (the first) sets the skin's second UVs: where each point of skin sits on the resting face.
      if (first) {
        const rest = new Float32Array((skin.positions.length / 3) * 2);
        for (let k = 0, o = 0; o < rest.length; k += 3, o += 2)
          [rest[o], rest[o + 1]] = [skin.positions[k], skin.positions[k + 1]];
        skin.uvs1 = rest;
      }
      finish(meniscus, first);
      finish(lashGeometry, first);
      finish(browGeometry, first);
      first = false;
      region.lidHeight = margin(0, true, blink, y, gaze).y / BALL;
      region.lowerLidHeight = margin(0, false, blink, y, gaze).y / BALL;
      // Ry(yaw) Rx(-gaze): a turn about x by +gaze would tip the gaze down, against the lids.
      const cy = Math.cos(yaw),
        sy = Math.sin(yaw),
        cg = Math.cos(gaze),
        sg = Math.sin(gaze);
      region.turn.set([cy, 0, -sy, 0, -sy * sg, cg, -cy * sg, 0, sy * cg, sg, cy * cg, 0, 0, 0, 0, 1]);
      return region;
    },
  };
  return region.pose();
}

/** Options of {@link eyeRegionSkinMaps}. */
export interface EyeRegionSkinMapOptions {
  /** The skin's make-up, as `skinColor` takes it; sets the base colour. Default skinColor()'s. */
  physiology?: SkinPhysiology;
  /** Texels round the fissure and out from it, a power of two from 64 to 4096. Default 1024. */
  resolution?: number;
  /** Seed of the freckles, an integer. Default 1. */
  seed?: number;
}
/** The maps {@link eyeRegionSkinMaps} bakes, for the skin sheet's UVs (repeating round the fissure). */
export interface EyeRegionSkinMaps {
  /** Colour (sRGB): the skin's colour with the redder lid skin, the darker brow skin, the wet margin and freckles. */
  map: Texture;
  /** Tangent-space normals (linear): the lids' fine lines, the lower lid's lines, crow's feet and a faint unevenness. */
  normalMap: Texture;
  /** Roughness (linear, grey): the wet margin and lid skin smoother, the rest varying slowly. */
  roughnessMap: Texture;
  /** Thickness (linear, grey), for `subsurfaceThicknessMap`: the lids thin, the face thicker. */
  thicknessMap: Texture;
  /**
   * Pore density (linear, grey, 0 to 1), for `skin({ micro, poreMap })`: almost none on the lids' thin skin and the wet
   * margin, rising toward the cheek and brow.
   */
  poreMap: Texture;
  dispose(): void;
}

/**
 * Bakes the colour, relief, roughness and thickness of {@link eyeRegion}'s skin sheet, in the sheet's own UVs. The
 * relief is measured in millimetres on the resting face (the lids' fine lines running round the eye, crow's feet
 * fanning from the outer corner), so it neither stretches with the sheet's packed rings nor swims in a blink.
 * @example
 * const maps = eyeRegionSkinMaps({ physiology: { melanin: 0.016 } });
 */
export function eyeRegionSkinMaps(options: EyeRegionSkinMapOptions = {}): EyeRegionSkinMaps {
  const { physiology, resolution = 1024, seed = 1 } = options;
  if (!Number.isInteger(resolution) || resolution < 64 || resolution > 4096 || resolution & (resolution - 1))
    throw new RangeError('eyeRegionSkinMaps resolution must be a power of two from 64 to 4096');
  if (!Number.isInteger(seed)) throw new TypeError('eyeRegionSkinMaps seed must be an integer');
  const n = resolution,
    base = skinColor(physiology),
    color = new Uint8Array(n * n * 4),
    rough = new Uint8Array(n * n * 4),
    thick = new Uint8Array(n * n * 4),
    poreDensity = new Uint8Array(n * n * 4),
    height = new Float32Array(n * n),
    srgb = (v: number) => {
      const c = unit(v);
      return Math.round(unit(c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
    };
  // Freckles and small marks round the eye, kept off the lid's middle.
  const marks: { x: number; y: number; r: number; strength: number }[] = [];
  for (let i = 0; i < 42; i++) {
    const a = hash(i, 1, 733 + seed) * Math.PI * 2,
      d = 0.011 + hash(i, 2, 733 + seed) * 0.022,
      x = Math.cos(a) * d * 1.15,
      y = Math.sin(a) * d * 0.9 - 0.003;
    if (!(y > 0.01 && Math.abs(x) < 0.016))
      marks.push({
        x,
        y,
        r: 0.00055 + hash(i, 3, 733 + seed) * 0.00095,
        strength: 0.08 + hash(i, 4, 733 + seed) * 0.14,
      });
  }
  // What depends only on the column (the angle round the fissure) or only on the row (v) is worked out once for it;
  // each texel then combines them in the same order as before, so the maps are the same to the bit.
  const cosU = new Float64Array(n),
    sinU = new Float64Array(n),
    upperZone = new Float64Array(n),
    browSide = new Float64Array(n),
    outerSide = new Float64Array(n);
  for (let column = 0; column < n; column++) {
    const angle = ((column + 0.5) / n) * Math.PI * 2;
    cosU[column] = Math.cos(angle);
    sinU[column] = Math.sin(angle);
    upperZone[column] = 0.68 * ease(unit(sinU[column] / 0.82));
    browSide[column] = ease(unit((sinU[column] + 0.2) / 0.6));
    outerSide[column] = Math.max(0, cosU[column]) ** 2.2;
  }
  for (let row = 0; row < n; row++) {
    const v = (row + 0.5) / n,
      // The resting face's position of this row, metres, before the angle.
      out = Math.max(0, (v - 0.19) / 0.81) ** 1.48,
      reachX = 0.0125 + out * 0.032,
      reachY = 0.0052 + out * 0.026,
      lid = smooth(0.19, 0.24, v) * (1 - smooth(0.42, 0.58, v)),
      speckFade = smooth(0.24, 0.32, v),
      browRise = ease(unit((v - 0.38) / 0.14)),
      conj = 1 - ease(unit((v - 0.065) / 0.065)),
      // The wet strip ends at the lash line (v 0.19, the strip's front edge); at 0.056 wide it tinted the first rows of
      // lid skin as well and the margin read as a thick pink band.
      wet = gauss(v - 0.13, 0.04),
      lashLine = gauss(v - 0.195, 0.026),
      creaseRow = gauss(v - 0.415, 0.038),
      belowRow = gauss(v - 0.47, 0.16),
      skinEdge = ease(unit((v - 0.19) / 0.045)),
      zoneUp = ease(unit((v - 0.42) / 0.36)),
      zoneOut = 1 - 0.52 * ease(unit((v - 0.54) / 0.36)),
      lidRow = gauss(v - 0.31, 0.16),
      lowerRow = gauss(v - 0.35, 0.12),
      outerRow = ease(unit((v - 0.21) / 0.16)),
      outerEnd = 1 - ease(unit((v - 0.72) / 0.2)),
      outward = ease(unit((v - 0.4) / 0.5)),
      thickRow = 0.18 + 0.78 * ease(unit((v - 0.14) / 0.42)),
      density = skinEdge * (0.12 + 0.88 * ease(unit((v - 0.36) / 0.3)));
    for (let column = 0; column < n; column++) {
      const cu = cosU[column],
        su = sinU[column],
        // The resting face's position of this texel, metres, and noise coordinates (58 per metre-ish millimetre scale).
        mx = cu * reachX,
        my = su * reachY,
        gx = mx * 58,
        gy = my * 58,
        broad = fractal(gx * 1.8 + 5.2, gy * 1.8 - 3.1, 3, 17),
        blotch = fractal(gx * 7.5 - 1.4, gy * 7.5 + 2.7, 2, 43),
        fine = noise(gx * 32 + 7.1, gy * 32 - 4.3, 89),
        finer = noise(gx * 76 - 3, gy * 76 + 1.5, 137),
        // Furrows: two families of wandering lines at about 60 degrees to each other.
        fa = (gx * 0.84 + gy * 0.54) * 52,
        fb = (-gx * 0.54 + gy * 0.84) * 52,
        la = Math.abs(noise(fa, fb * 0.55, 211) - 0.5) * 2,
        lb = Math.abs(noise(fb, fa * 0.55, 317) - 0.5) * 2,
        furrow = Math.max(0, 1 - Math.min(la, lb) * 3.2);
      let r = base[0],
        g = base[1],
        b = base[2];
      // Slow variation of blood and pigment.
      // Blotches 2 to 5 across vary the colour by 5 to 10 percent (Jimenez et al. 2010 map such patches of melanin and
      // hemoglobin on real faces), the redder ones from blood alone.
      const vary = (broad - 0.5) * 0.2 + (blotch - 0.5) * 0.12 + (fine - 0.5) * 0.04,
        flush = Math.max(0, blotch - 0.42) * 0.26;
      r *= 1 + vary * 0.84 + flush * 0.48;
      g *= 1 + vary * 0.92 - flush * 0.44;
      b *= 1 + vary * 1.06 - flush * 0.36;
      // The lids' thin skin, redder over the vessels.
      r = mix(r, r * 0.96 + 0.028, lid * 0.6);
      g = mix(g, g * 0.8, lid * 0.6);
      b = mix(b, b * 0.83 + 0.01, lid * 0.6);
      // A little warmth under the eye, a shade in the inner corner.
      const under = gauss(my + 0.014, 0.01) * gauss(mx - 0.004, 0.018),
        corner = gauss(mx + 0.014, 0.007) * gauss(my - 0.002, 0.008);
      // Under the eye the skin is thin over the orbicularis and its veins: darker and cooler, not warmer (deoxygenated
      // blood seen through thin dermis; Jimenez et al. 2010 decompose such zones into melanin and hemoglobin).
      r *= (1 - under * 0.085) * (1 - corner * 0.11);
      g *= (1 - under * 0.07) * (1 - corner * 0.17);
      b *= (1 - under * 0.025) * (1 - corner * 0.15);
      // Melanin specks: a few small brown dots, 0.15 to 0.4 across, scattered over the skin about 5 to a square
      // centimetre, none on the wet margin.
      {
        const sx = mx * 1000,
          sy = my * 1000,
          cx = Math.floor(sx / 3),
          cy = Math.floor(sy / 3);
        for (let j = -1; j <= 1; j++)
          for (let k = -1; k <= 1; k++) {
            const hx = cx + k,
              hy = cy + j;
            if (hash(hx, hy, 977 + seed) > 0.45) continue;
            const px = (hx + 0.1 + 0.8 * hash(hx, hy, 978 + seed)) * 3,
              py = (hy + 0.1 + 0.8 * hash(hx, hy, 979 + seed)) * 3,
              rr = 0.08 + 0.12 * hash(hx, hy, 980 + seed),
              q = ((sx - px) ** 2 + (sy - py) ** 2) / (rr * rr);
            if (q < 6) {
              const e = Math.exp(-q * 1.3) * (0.1 + 0.16 * hash(hx, hy, 981 + seed)) * speckFade;
              r *= 1 - e * 0.3;
              g *= 1 - e * 0.46;
              b *= 1 - e * 0.58;
            }
          }
      }
      if (v > 0.3)
        for (const m of marks) {
          const dx = mx - m.x,
            dy = my - m.y,
            reach = m.r * 1.7;
          if (Math.abs(dx) > reach || Math.abs(dy) > reach) continue;
          const q = (dx * dx + dy * dy) / (m.r * m.r);
          if (q < 2.8) {
            const e = Math.exp(-q * 1.6) * m.strength;
            r *= 1 - e * 0.32;
            g *= 1 - e * 0.52;
            b *= 1 - e * 0.68;
          }
        }
      // The brow's skin, darker and greyer under its hairs.
      const along = unit((mx + 0.0195) / 0.042),
        browCentre = 0.0096 + 0.0024 * Math.sin(Math.PI * along ** 0.82) - 0.0016 * ease(unit((along - 0.7) / 0.3)),
        browHalf = mix(0.0033, 0.0012, ease(unit((along - 0.38) / 0.62))),
        browEnds = ease(unit((mx + 0.0205) / 0.006)) * (1 - ease(unit((mx - 0.0185) / 0.007))),
        brow = gauss((my - browCentre) / browHalf, 1) * browEnds * browRise;
      r *= 1 - brow * 0.28;
      g *= 1 - brow * 0.36;
      b *= 1 - brow * 0.4;
      // The conjunctiva (deep red), the wet margin, the lash line, the upper crease and the shade under the eye.
      const crease = Math.max(0, su) * creaseRow,
        below = Math.max(0, -su) * belowRow;
      r = mix(r, 0.44, conj * 0.8);
      g = mix(g, 0.17, conj * 0.8);
      b = mix(b, 0.16, conj * 0.8);
      // The margin between the lash line and the conjunctiva is moist and full of vessels, pinker and darker than the lid
      // (the intermarginal strip); a little redder than skin it read as a pale plastic shelf.
      r = mix(r, base[0] * 0.94 + 0.03, wet * 0.72);
      g = mix(g, base[1] * 0.62, wet * 0.72);
      b = mix(b, base[2] * 0.64, wet * 0.72);
      r *= (1 - lashLine * 0.28) * (1 - crease * 0.26) * (1 - below * 0.06);
      g *= (1 - lashLine * 0.4) * (1 - crease * 0.44) * (1 - below * 0.13);
      b *= (1 - lashLine * 0.44) * (1 - crease * 0.49) * (1 - below * 0.09);
      // Relief: a faint unevenness (softer on the mobile lid and the brow), the lids' fine concentric lines, the lower lid's
      // lines and crow's feet fanning from the outer corner.
      const zone = (1 - upperZone[column] * zoneUp) * zoneOut,
        // Soft unevenness between the pores: kept low, or the skin reads as plaster.
        grain = ((finer - 0.5) * 0.12 + (fine - 0.5) * 0.08) * (0.35 + 0.65 * zone),
        // The colour keeps only a trace of the furrows: pores baked here at map texels came out as identical dark
        // pinholes over the whole sheet, lids included; skin({micro}) draws them in millimetres where poreMap allows.
        cavity = furrow * 0.03 * zone;
      r *= 1 - cavity * 0.85;
      g *= 1 - cavity;
      b *= 1 - cavity;
      // Wrinkles are creases: narrow troughs between broad flat skin, not ripples (a sine's peaks raised to a high power
      // leaves only its narrow tops, here turned down). Their depth fades along each line where the noise says.
      const trough = (phase: number, sharp: number) => -((0.5 + 0.5 * Math.sin(phase)) ** sharp),
        phase = v * 205 + (broad - 0.5) * 8.2 + (blotch - 0.5) * 3.6,
        lidLines =
          (trough(phase, 10) * 0.7 + trough(phase * 2.15 + 1.3, 14) * 0.3) * 0.2 * lidRow * (0.4 + 0.6 * blotch),
        // The lower lid's lines: a few fine creases following the lid, their spacing uneven and each line broken into
        // runs, not a comb of evenly spaced rings.
        lowerWarp = (broad - 0.5) * 9 + (blotch - 0.5) * 4.5 + cu * 3.1,
        lowerRuns = ease(unit((noise(su * 9 + 3.7, v * 14 - 1.1, 601) - 0.32) / 0.4)),
        lowerLines =
          Math.max(0, -su) *
          (trough(v * 74 + lowerWarp, 12) * 0.7 + trough(v * 131 + lowerWarp * 1.6 + 2.1, 16) * 0.3) *
          lowerRuns *
          0.15 *
          lowerRow,
        outer = outerSide[column] * outerRow * outerEnd,
        crows = trough(su * 36 + (blotch - 0.5) * 3.6, 8) * 0.24 * outer * (0.5 + 0.5 * broad),
        at = row * n + column;
      // Pores, furrows and grain are left to skin({micro})'s relief in real millimetres: at this map's texels they came
      // out as soft blobs, the plaster look. Here only what a texel resolves: the creases and a faint unevenness.
      height[at] = skinEdge * (0.28 + grain * 0.25 + lidLines + lowerLines + crows);
      // Measured roughness by region (Ghosh et al. 2008, Weyrich et al. 2006): about 0.25 round the eyes, 0.3 on the
      // brow and 0.325 on the cheek; the micro-relief adds its own where pores and furrows cut the skin.
      const regional = mix(0.25, mix(0.325, 0.3, browSide[column]), outward);
      let roughness = regional + (broad - 0.5) * 0.06 + (blotch - 0.5) * 0.04;
      roughness = unit(mix(mix(mix(roughness, 0.09, conj), 0.14, wet * 0.9), 0.26, lid * 0.42));
      const thickness = unit(thickRow + (broad - 0.5) * 0.08),
        o = at * 4;
      color[o] = srgb(r);
      color[o + 1] = srgb(g);
      color[o + 2] = srgb(b);
      color[o + 3] = 255;
      rough[o] = rough[o + 1] = rough[o + 2] = Math.round(roughness * 255);
      rough[o + 3] = 255;
      thick[o] = thick[o + 1] = thick[o + 2] = Math.round(thickness * 255);
      thick[o + 3] = 255;
      // Pores: few on the lids (their skin is the body's thinnest), none on the margin, full toward the cheek and the
      // brow (the forehead has as many as the cheek or more: Kim et al. 2018).
      poreDensity[o] = poreDensity[o + 1] = poreDensity[o + 2] = Math.round(unit(density) * 255);
      poreDensity[o + 3] = 255;
    }
  }
  // The relief holds pores and grain finer than a 512 map's texels; its strength (2.25 at 512) was judged on how a 512
  // map draws them. A finer map first averages the height over a 512 texel's footprint (a box n/512 texels wide, its
  // end texels at half weight so it stays centred, run twice: a tent, which leaks less fine detail than one box), so every resolution draws the same relief, only cleaner: at 1024
  // unfiltered, the pores came out about 45 percent steeper and the skin read as plaster.
  if (n > 512) {
    const k = n / 512,
      half = k / 2,
      blurred = new Float32Array(n * n),
      weight = (d: number) => (Math.abs(d) === half ? 0.5 : 1) / k;
    for (let pass = 0; pass < 2; pass++) {
      for (let row = 0; row < n; row++)
        for (let column = 0; column < n; column++) {
          let s = 0;
          for (let d = -half; d <= half; d++) s += height[row * n + ((column + d + n) % n)] * weight(d);
          blurred[row * n + column] = s;
        }
      for (let row = 0; row < n; row++)
        for (let column = 0; column < n; column++) {
          let s = 0;
          for (let d = -half; d <= half; d++)
            s += blurred[Math.min(n - 1, Math.max(0, row + d)) * n + column] * weight(d);
          height[row * n + column] = s;
        }
    }
  }
  // Normals from the relief, wrapping round the fissure, clamped at the sheet's inner and outer edges.
  // Slopes are differences over two texels, so a finer map takes a larger factor for the same relief: 2.25 at 512.
  const normals = new Uint8Array(n * n * 4),
    strength = 2.25 * (n / 512);
  for (let row = 0; row < n; row++) {
    const up = Math.max(0, row - 1),
      down = Math.min(n - 1, row + 1);
    for (let column = 0; column < n; column++) {
      const left = (column - 1 + n) % n,
        right = (column + 1) % n,
        dx = (height[row * n + right] - height[row * n + left]) * strength,
        dy = (height[down * n + column] - height[up * n + column]) * strength,
        l = Math.hypot(dx, dy, 1),
        o = (row * n + column) * 4;
      normals[o] = Math.round((-dx / l) * 127.5 + 127.5);
      normals[o + 1] = Math.round((-dy / l) * 127.5 + 127.5);
      normals[o + 2] = Math.round((1 / l) * 127.5 + 127.5);
      normals[o + 3] = 255;
    }
  }
  const wrap = { wrapS: 'repeat', wrapT: 'clamp' } as const,
    map = new Texture({ data: color, width: n, height: n }, { colorSpace: 'srgb', ...wrap }),
    normalMap = new Texture({ data: normals, width: n, height: n }, { colorSpace: 'linear', ...wrap }),
    roughnessMap = new Texture({ data: rough, width: n, height: n }, { colorSpace: 'linear', ...wrap }),
    thicknessMap = new Texture({ data: thick, width: n, height: n }, { colorSpace: 'linear', ...wrap }),
    poreMap = new Texture({ data: poreDensity, width: n, height: n }, { colorSpace: 'linear', ...wrap });
  return {
    map,
    normalMap,
    roughnessMap,
    thicknessMap,
    poreMap,
    dispose() {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      thicknessMap.dispose();
      poreMap.dispose();
    },
  };
}

/** Options of {@link eyeRegionFov}. */
export interface EyeRegionFovOptions {
  /** Distance from the camera to the plane of the eye's corners, metres for a 12 mm ball. Default 0.076. */
  distance?: number;
  /** The widest vertical field of view wanted, degrees, above 0 and below 180. Default 25. */
  fov?: number;
  /** The region's `radius`, scaling the sheet. Default 0.012. */
  radius?: number;
}
/**
 * The vertical field of view, degrees, that keeps the frame on {@link eyeRegion}'s skin sheet for a camera looking at
 * the eye: `fov` where the window is narrow enough, and narrower in a wide one. The sheet reaches about 26 mm either
 * side of the eye at the frame's top corners, so at 25 degrees a 16:9 window saw past its edge (a black corner).
 * @example
 * camera.fov = eyeRegionFov(canvas.clientWidth / canvas.clientHeight); // call when the canvas resizes
 */
export function eyeRegionFov(aspect: number, options: EyeRegionFovOptions = {}): number {
  const { distance = 0.076, fov = 25, radius = BALL } = options;
  if (!(Number.isFinite(aspect) && aspect > 0)) throw new RangeError('eyeRegionFov aspect must be above 0');
  check(distance, 1e-6, 1e6, 'distance');
  check(radius, 1e-6, 1e6, 'radius');
  if (!(fov > 0 && fov < 180)) throw new RangeError('eyeRegionFov fov must be above 0 and below 180 degrees');
  const half = Math.min(Math.tan((fov * Math.PI) / 360), (0.026 * (radius / BALL)) / (aspect * distance));
  return (2 * Math.atan(half) * 180) / Math.PI;
}

/**
 * An eyeball sphere of `radius` whose UVs suit `@margoengine/materials/iris`'s `scleraTexture`: u runs round the eye from
 * +x through +y, v from the cornea's pole (+z, 0) to the back (1). `around` and `along` are its segments.
 * @example
 * const ball = createMesh(engine, eyeballGeometry(0.012), new PbrMaterial({ map: scleraTexture().map, features: [eye()] }));
 */
export function eyeballGeometry(radius = BALL, around = 192, along = 128): EyeRegionGeometry {
  check(radius, 1e-6, 1e6, 'radius');
  if (!Number.isInteger(around) || around < 8 || !Number.isInteger(along) || along < 4)
    throw new RangeError('eyeballGeometry needs at least 8 segments around and 4 along, whole numbers');
  const g = grid(around, along);
  for (let row = 0, k = 0; row <= along; row++) {
    const polar = (row / along) * Math.PI,
      s = Math.sin(polar),
      c = Math.cos(polar);
    for (let column = 0; column <= around; column++, k += 3) {
      const a = (column / around) * Math.PI * 2,
        x = Math.cos(a) * s,
        y = Math.sin(a) * s;
      g.positions.set([x * radius, y * radius, c * radius], k);
      g.normals.set([x, y, c], k);
    }
  }
  return g;
}
