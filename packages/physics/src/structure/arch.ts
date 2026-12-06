// A masonry arch of dry-jointed voussoirs as loose rigid blocks: no mortar, no tension, friction at the joints. This is the
// arch of Heyman's limit analysis (Heyman 1966, "The stone skeleton", Int. J. Solids Struct. 2, 249-279; Heyman 1995, The
// Stone Skeleton, Cambridge University Press): masonry has no tensile strength, ample compressive strength and does not
// slide, so an arch stands while a line of thrust fits inside it, and fails as a mechanism of hinges opening at its joints
// when none does. The least thickness of a semicircular arch under its own weight, t / R = 0.1075 of the centre-line
// radius with radial joints (Milankovitch 1907, "Beitrag zur Theorie der Druckkurven", dissertation, TH Wien; Ochsendorf
// 2002, Collapse of masonry structures, PhD thesis, Cambridge; Makris and Alexakis 2013, Arch. Appl. Mech. 83, 1511-1533;
// Heyman 1969, "The safety of masonry arches", Int. J. Mech. Sci. 11, 363-385, gave 0.106 by an approximation), is the
// solver's validation (`tests/masonry-arch.test.js` holds it to the exact bound of the same blocks).
//
// The blocks are the kernel's convex hulls: each voussoir is the annular sector between two radial joints, its extrados
// sampled along the arc and its intrados the chord between the joints (so it stays convex), extruded across the barrel.
// The optional centring is the intrados polygon, a kinematic body the shot lowers by `lowering(time)` (sand boxes or screw
// jacks); the optional piers are fixed blocks under the springings.
import type { Physics } from '../physics.js';
import type { PhysicsBody } from '../body.js';
import type { Vec3, Quat } from '../math.js';
import { densityOf, type MaterialName } from '../shapes.js';
import { cos, sin, atan2 } from '@margoengine/math/pinned';
import { createRandom } from '@margoengine/math/mathutils';
import { invalidStructure } from './errors.js';

/** Options of {@link masonryArch}. Lengths in metres; the arch stands in its local XY plane, its barrel along local Z. */
export interface MasonryArchOptions {
  /** Radius of the ring's centre line (m). Required. */
  radius: number;
  /** Depth of the ring, extrados less intrados (m). Required; under 2 x `radius`. */
  thickness: number;
  /** Width of the barrel along local Z (m, default 1). */
  width?: number;
  /** Voussoirs in the semicircle (default 15; an odd count puts a keystone at the crown). */
  voussoirs?: number;
  /** Indices of voussoirs left out, 0 at the left (-X) springing: `[7]` of 15 is an arch without its keystone. */
  omit?: readonly number[];
  /** The centre of the springing line in the world (default the origin). */
  position?: Vec3;
  /** The arch's turn in the world (default none). */
  rotation?: Quat;
  /** Stone density, kg/m³ or a name of `densities` (default 2600, limestone: CRC Handbook, 2.3 to 2.7 t/m³). */
  density?: number | MaterialName;
  /**
   * Coulomb friction at the joints (default 0.7): dry sawn stone joints, tan phi = 0.75 fitted by Lourenço, Ramos and
   * Vasconcelos (2004, "On the cyclic behaviour of stone dry masonry joints", 13th IBMAC); Byerlee (1978, "Friction of
   * rocks", Pure Appl. Geophys. 116, 615-626) gives 0.85 for rock at low normal stress. A semicircular arch at its least
   * thickness needs about 0.4 to hinge before it slides (Ochsendorf 2002).
   */
  friction?: number;
  /**
   * Restitution of stone striking stone (default 0.2): rockfall drop tests of blocks on rock slabs (Asteriou, Saroglou and
   * Tsiambaos 2012, Int. J. Rock Mech. Min. Sci. 54, 103-113) find the normal coefficient low and falling with impact angle.
   */
  restitution?: number;
  /**
   * Fixed piers under the springings, `height` below the springing line (default 2 m) and reaching `overhang` past the ring
   * on each side (default half the thickness); `false` leaves them out (the scene's own colliders carry the arch).
   */
  piers?: false | { height?: number; overhang?: number };
  /**
   * A timber centring under the intrados: a kinematic body that `lowering(time)` metres below its place at `time` seconds of
   * the world (its step count times its fixed step), 0 while it carries the arch. Default none.
   */
  centring?: false | { lowering?: (time: number) => number };
  /**
   * Building tolerance: each voussoir sits up to `jitter` metres out along its radius (default 0.002, 2 mm), drawn from
   * `seed` (default 1), so two arches of one seed are the same arch and a failure is not mirror-perfect.
   */
  jitter?: number;
  seed?: number;
}

/** One joint that has opened: the joint index (0 the left springing, `voussoirs` the right) and the edge it turns on. */
export interface ArchHinge {
  joint: number;
  side: 'intrados' | 'extrados';
  /** How far its two faces have turned apart (rad). */
  rotation: number;
}

/** What {@link masonryArch} built. */
export interface MasonryArch {
  /** The voussoirs left to right, `null` where `omit` left one out. */
  readonly voussoirs: readonly (PhysicsBody | null)[];
  /** Each voussoir's hull points (x, y, z, ... in its body's frame), for its mesh; left to right like `voussoirs`. */
  readonly outlines: readonly Float32Array[];
  /** The index of the voussoir at the crown (the keystone for an odd count; the left of the two for an even one). */
  readonly keystone: number;
  readonly piers: readonly PhysicsBody[];
  readonly centring: PhysicsBody | null;
  /** The joints turned apart by more than `threshold` rad (default 0.02), each with the edge it turns on. */
  hinges(threshold?: number): ArchHinge[];
  /** Stops lowering the centring. The bodies stay in the world. */
  dispose(): void;
}

const IDENTITY: Quat = [0, 0, 0, 1];
const rotate = (q: Quat, v: readonly number[]): Vec3 => {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
};
const inverse = (q: readonly number[]): Quat => [-q[0], -q[1], -q[2], q[3]];
const multiply = (a: readonly number[], b: readonly number[]): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const positive = (value: unknown, what: string): number => {
  if (typeof value !== 'number' || !(value > 0) || !Number.isFinite(value))
    throw invalidStructure(`masonryArch: ${what} must be a finite number above 0; got ${String(value)}.`);
  return value;
};

/**
 * Builds a semicircular arch of loose voussoirs in `physics`: dynamic convex hulls on fixed piers, optionally on a
 * centring that the shot lowers. The world's fidelity sets how near it stands to the limit-analysis least thickness;
 * use `new Physics(engine, { fidelity: 'high' })` for an arch near its limit.
 * @throws MargoError code `unsupported` for a bad option.
 */
export function masonryArch(physics: Physics, options: MasonryArchOptions): MasonryArch {
  const R = positive(options?.radius, 'radius'),
    t = positive(options.thickness, 'thickness'),
    b = positive(options.width ?? 1, 'width'),
    n = options.voussoirs ?? 15;
  if (!Number.isInteger(n) || n < 3 || n > 999)
    throw invalidStructure(`masonryArch: voussoirs must be a whole number from 3 to 999; got ${String(n)}.`);
  if (!(t < 2 * R)) throw invalidStructure(`masonryArch: thickness ${t} must be under twice the radius ${R}.`);
  const omit = new Set(options.omit ?? []);
  for (const i of omit)
    if (!Number.isInteger(i) || i < 0 || i >= n)
      throw invalidStructure(`masonryArch: omit holds ${String(i)}, not a voussoir index from 0 to ${n - 1}.`);
  const origin = options.position ?? [0, 0, 0],
    turn = options.rotation ?? IDENTITY,
    density = densityOf(options.density ?? 2600),
    friction = options.friction ?? 0.7,
    restitution = options.restitution ?? 0.2,
    jitter = options.jitter ?? 0.002,
    random = createRandom(options.seed ?? 1),
    ri = R - t / 2,
    ro = R + t / 2,
    arc = 4,
    place = (v: readonly number[]): Vec3 => {
      const r = rotate(turn, v);
      return [r[0] + origin[0], r[1] + origin[1], r[2] + origin[2]];
    },
    jointAngle = (j: number) => Math.PI - (j * Math.PI) / n;
  if (!(friction >= 0) || !(restitution >= 0 && restitution <= 1) || !(jitter >= 0))
    throw invalidStructure('masonryArch: friction must be 0 or more, restitution from 0 to 1 and jitter 0 or more.');

  const piers: PhysicsBody[] = [];
  if (options.piers !== false) {
    const height = positive(options.piers?.height ?? 2, 'piers.height'),
      overhang = options.piers?.overhang ?? t / 2;
    for (const side of [-1, 1])
      piers.push(
        physics.addBody(null, {
          type: 'fixed',
          position: place([side * R, -height / 2, 0]),
          rotation: turn,
          colliders: { shape: 'box', halfExtents: [t / 2 + overhang, height / 2, b / 2], friction },
        }),
      );
  }

  let centring: PhysicsBody | null = null,
    stop = () => {};
  if (options.centring) {
    const points: number[] = [];
    for (let j = 0; j <= n; j++)
      for (const z of [-b / 2, b / 2]) points.push(ri * cos(jointAngle(j)), ri * sin(jointAngle(j)), z);
    const body = (centring = physics.addBody(null, {
      type: 'kinematicPosition',
      position: place([0, 0, 0]),
      rotation: turn,
      colliders: { shape: 'convexHull', points, friction },
    }));
    const lowering = options.centring.lowering;
    if (lowering) {
      const down = rotate(turn, [0, -1, 0]);
      stop = physics.on('beforestep', (dt) => {
        const drop = lowering((physics.stepCount + 1) * dt);
        body.setNextPosition([origin[0] + down[0] * drop, origin[1] + down[1] * drop, origin[2] + down[2] * drop]);
      });
    }
  }

  const voussoirs: (PhysicsBody | null)[] = [],
    outlines: Float32Array[] = [],
    // Per joint, its intrados and extrados points in the frames of the bodies either side (left, right).
    marks: { left: PhysicsBody | null; right: PhysicsBody | null; at: Vec3[][] }[] = [];
  for (let i = 0; i < n; i++) {
    const a0 = jointAngle(i),
      a1 = jointAngle(i + 1),
      mid = (a0 + a1) / 2,
      shift = jitter * random(),
      dx = shift * cos(mid),
      dy = shift * sin(mid),
      ring: number[][] = [
        [ri * cos(a0), ri * sin(a0)],
        [ri * cos(a1), ri * sin(a1)],
      ];
    for (let k = 0; k <= arc; k++)
      ring.push([ro * cos(a0 + ((a1 - a0) * k) / arc), ro * sin(a0 + ((a1 - a0) * k) / arc)]);
    let cx = 0,
      cy = 0;
    for (const p of ring) (cx += p[0] / ring.length), (cy += p[1] / ring.length);
    const outline = new Float32Array(ring.length * 6);
    ring.forEach((p, k) => {
      outline.set([p[0] - cx, p[1] - cy, -b / 2, p[0] - cx, p[1] - cy, b / 2], k * 6);
    });
    outlines.push(outline);
    voussoirs.push(
      omit.has(i)
        ? null
        : physics.addBody(null, {
            position: place([cx + dx, cy + dy, 0]),
            rotation: turn,
            colliders: { shape: 'convexHull', points: [...outline], density, friction, restitution },
          }),
    );
  }
  // A joint's two edge points in the frame of each body beside it: piers and the left and right voussoirs.
  const frameOf = (body: PhysicsBody | null, local: readonly number[]): Vec3 | null => {
    if (!body) return null;
    const p = place(local),
      o = body.position,
      inv = inverse(body.rotation);
    return rotate(inv, [p[0] - o[0], p[1] - o[1], p[2] - o[2]]);
  };
  for (let j = 0; j <= n; j++) {
    const left = j === 0 ? (piers[0] ?? null) : voussoirs[j - 1],
      right = j === n ? (piers[1] ?? null) : voussoirs[j],
      a = jointAngle(j),
      edges = [
        [ri * cos(a), ri * sin(a), 0],
        [ro * cos(a), ro * sin(a), 0],
      ];
    marks.push({ left, right, at: edges.map((e) => [frameOf(left, e), frameOf(right, e)] as Vec3[]) });
  }
  const spin = (body: PhysicsBody): number => {
    const q = multiply(inverse(turn), body.rotation);
    return 2 * atan2(q[2], q[3]);
  };
  const world = (body: PhysicsBody, local: Vec3): Vec3 => {
    const r = rotate(body.rotation, local),
      o = body.position;
    return [r[0] + o[0], r[1] + o[1], r[2] + o[2]];
  };
  const gap = (m: (typeof marks)[number], edge: number): number => {
    const p = world(m.left!, m.at[edge][0]),
      q = world(m.right!, m.at[edge][1]);
    const dx = p[0] - q[0],
      dy = p[1] - q[1],
      dz = p[2] - q[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };

  return {
    voussoirs,
    outlines,
    keystone: (n - 1) >> 1,
    piers,
    centring,
    hinges(threshold = 0.02) {
      const found: ArchHinge[] = [];
      marks.forEach((m, joint) => {
        if (!m.left || !m.right) return;
        let turned = Math.abs(spin(m.right) - spin(m.left));
        if (turned > Math.PI) turned = 2 * Math.PI - turned;
        if (!(turned > threshold)) return;
        found.push({ joint, side: gap(m, 0) < gap(m, 1) ? 'intrados' : 'extrados', rotation: turned });
      });
      return found;
    },
    dispose() {
      stop();
      stop = () => {};
    },
  };
}
