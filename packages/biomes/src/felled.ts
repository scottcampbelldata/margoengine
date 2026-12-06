// Trees a blast fells, dropped through the 3D physics to where they come to rest (entry `@margoengine/biomes/felled`):
// each felled tree (`blastFate` of ./blast-damage.ts) is a rigid stem with its main limbs, started at its break (a
// snapped stem, on the stump it leaves) or its root plate's hinge (an uprooted one), pushed over by the blast and let
// fall onto the ground (a height field of the terrain under it) and onto the trees beside it. Its limbs are held to the
// stem by joints that break at the moment that breaks green wood, (pi / 32) MOR d^3 (Hale et al. 2015, eq 6, the same
// law and MOR the stem broke by), so a limb that strikes the ground hard snaps off. What comes to rest is a pose per
// tree and per limb, baked once, so a shot seeks to the same picture at every time.
// The push: the blast's drag over its positive phase, the dynamic pressure's impulse I (Pa s, word 2 of a cell of
// `groundLoad` of @margoengine/physics/explosive), on the tree's crown and stem as the wind risk model loads them
// (`blastTurningMoment`): an angular impulse about the stem's foot of the turning moment per pascal times I, tipping it
// the way the wind blew (`toward`).
// The tree's body is a model of the felled tree's mass and reach, not of its every branch (docs/limits.md): its stem a
// capsule to 0.7 of its height of its dbh, and five limbs from 0.55 of its height, four leaning out 45 degrees and its
// leader up, each 0.3 of its height long and 0.4 of its dbh across, of the wood's density.
import { blastTurningMoment, rootPlateSize } from './blast-damage.js';

/** A tree a blast felled, to drop through the physics. */
export interface FelledTree {
  /** The caller's key for it, returned with its pose. */
  readonly id: number | string;
  /** Where its stem stood, world [x, z] m. */
  readonly base: readonly [number, number];
  /** How it fell: its stem snapped (it lies from its stump) or it was uprooted (it turns on its root plate's hinge). */
  readonly fate: 'broken' | 'uprooted';
  /** The way the blast's wind blew over it, radians from +X toward +Z. */
  readonly toward: number;
  /** Its height and its stem's diameter at breast height, m. */
  readonly height: number;
  readonly dbh: number;
  /** Its green wood's modulus of rupture, Pa (its species', `BLAST_TREES`). */
  readonly mor: number;
  /**
   * The blast's drag impulse beyond what the tree resisted, Pa s (`excessImpulse` of the ground load's impulse, its peak
   * and the tree's critical pressure). Default 0: it just topples.
   */
  readonly impulse?: number;
  /** An uprooted tree's root plate (default `rootPlateSize` of its dbh, well drained). */
  readonly plate?: { readonly radius: number; readonly thickness: number };
}

/** Where a felled tree came to rest: its stem's and each limb's pose, as the standing tree's frame turned and moved. */
export interface FelledPose {
  readonly id: number | string;
  /** The stem's foot, world m, and its turn from standing (quaternion x, y, z, w). */
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  /** Its limbs, in order (four leaning, then the leader): whether each snapped, and its foot's pose. */
  readonly limbs: readonly {
    readonly broken: boolean;
    readonly position: readonly [number, number, number];
    readonly rotation: readonly [number, number, number, number];
  }[];
  /** Whether it came to rest within the time given (every body still for a second). */
  readonly resting: boolean;
  /**
   * How deep its stem or limbs pressed into what they rest on at the end, m: the deepest of its contacts with the ground,
   * its stump and other trees (0 where none overlaps).
   */
  readonly penetration: number;
  /** What its stem and unbroken limbs rest on at the end: `'ground'`, `'stump'` (its own) and the ids of other trees. */
  readonly restsOn: readonly ('ground' | 'stump' | number | string)[];
}

/** Options of {@link settleFelled}. */
export interface SettleFelledOptions {
  /** The ground's height field cell, m, above 0. Default 1. */
  readonly cell?: number;
  /** Seconds of fall at most, above 0 (longer for a thrown tree: its flight and ten seconds more). Default 20. */
  readonly seconds?: number;
  /** The wood's density, kg/m^3, or a name of `densities` of @margoengine/physics. Default 'oak' (air dry: docs/limits.md). */
  readonly density?: number | string;
}

/** Height of the stump a snapped stem leaves, m (`generateStumpMesh`). */
export const FELLED_STUMP = 0.8;

const LIMB_FROM = 0.55,
  LIMB_LENGTH = 0.3,
  LIMB_DIAMETER = 0.4,
  STEM_TO = 0.7,
  LIMB_LEAN = Math.PI / 4;

/**
 * The part of a blast's dynamic-pressure impulse `impulse` (Pa s) that a tree did not resist: while the pulse stands
 * under its critical pressure `critical` (Pa, `criticalBlast`) the stem or roots hold it, so only the excess over it
 * pushes the tree over. For a pulse falling from its peak `peak` to nothing (a triangle of the same impulse) the excess
 * is impulse (1 - critical / peak)^2; none when the peak is under the critical pressure.
 * @example excessImpulse(300, 2000, 745); // 117.9 Pa s
 */
export function excessImpulse(impulse: number, peak: number, critical: number): number {
  if (!(impulse >= 0) || !(peak >= 0) || !(critical > 0))
    throw new RangeError('excessImpulse: an impulse and a peak of 0 or more, a critical pressure above 0.');
  return peak > critical ? impulse * (1 - critical / peak) ** 2 : 0;
}

/** Where the drag on a tree's crown acts, over its height (a model choice: the crown's middle). */
const CENTRE_OF_PRESSURE = 0.6;

/** The drag impulse on a tree's crown, N s: the blast's moment about its foot over its centre of pressure's height. */
function pushImpulse(t: FelledTree): number {
  return t.impulse ? blastTurningMoment(t.dbh, t.height, t.impulse) / (CENTRE_OF_PRESSURE * t.height) : 0;
}

/**
 * How far the blast can throw a tree, m: the ballistic range v^2 / g of the speed its push gives its whole mass (its
 * stem and limbs, of `density`). 0 for a tree it only topples.
 */
function throwRange(t: FelledTree, density: number): number {
  const r = t.dbh / 2,
    d = LIMB_DIAMETER * t.dbh,
    mass = density * (Math.PI * r * r * STEM_TO * t.height + 5 * d * d * LIMB_LENGTH * t.height),
    v = pushImpulse(t) / mass;
  return (v * v) / 9.81;
}

/** The moment, N m, that snaps a limb of diameter `d` m of green wood of modulus of rupture `mor` Pa: (pi / 32) MOR d^3. */
export function limbBreakingMoment(mor: number, d: number): number {
  return (Math.PI / 32) * mor * d * d * d;
}

/**
 * Drops every felled tree through the physics until it rests (or `seconds` pass), on the ground `height(x, z)` and on the
 * trees beside it, and returns where each came to rest, in the order given. Trees whose reach does not overlap settle
 * apart (each group in a world of its own), so the result does not hang on the order they come in. Deterministic.
 * @throws RangeError for a tree or an option out of range.
 * @example
 * const [pose] = await settleFelled([{ id: 1, base: [0, 0], fate: 'broken', toward: 0, height: 19, dbh: 0.54, mor: 61.6e6, impulse: 300 }], () => 0);
 * console.log(pose.resting, pose.position[1] < 3); // true true: lying on the ground
 */
export async function settleFelled(
  trees: readonly FelledTree[],
  height: (x: number, z: number) => number,
  options: SettleFelledOptions = {},
): Promise<FelledPose[]> {
  const cell = options.cell ?? 1,
    seconds = options.seconds ?? 20;
  if (!(cell > 0 && Number.isFinite(cell)) || !(seconds > 0 && Number.isFinite(seconds)))
    throw new RangeError('settleFelled: cell and seconds above 0.');
  for (const t of trees)
    if (
      !t ||
      !(t.height > 2 && Number.isFinite(t.height)) ||
      !(t.dbh > 0 && t.dbh < t.height) ||
      !(t.mor > 0) ||
      !(t.fate === 'broken' || t.fate === 'uprooted') ||
      !Number.isFinite(t.toward) ||
      !(t.base?.length === 2 && t.base.every(Number.isFinite)) ||
      !(t.impulse === undefined || (t.impulse >= 0 && Number.isFinite(t.impulse)))
    )
      throw new RangeError(
        'settleFelled: each tree needs a finite base [x, z], a fate broken or uprooted, a finite toward, a height above 2 m, a dbh above 0 and under its height, a MOR above 0 and an impulse of 0 or more.',
      );
  if (!trees.length) return [];
  const physicsEntry = await import('@margoengine/physics'),
    { Physics } = physicsEntry;
  await Physics.load();
  const density =
    typeof options.density === 'number'
      ? options.density
      : physicsEntry.densityOf((options.density ?? 'oak') as Parameters<typeof physicsEntry.densityOf>[0]);
  if (!(density > 0)) throw new RangeError('settleFelled: density above 0 kg/m^3, or a name of densities.');
  // Groups whose reach overlaps: union-find over each pair's feet nearer than their heights together.
  const parent = trees.map((_, i) => i),
    find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!))),
    reach = (t: FelledTree) => t.height + (t.plate?.radius ?? rootPlateSize(t.dbh).radius) + 1 + throwRange(t, density);
  for (let i = 0; i < trees.length; i++)
    for (let j = i + 1; j < trees.length; j++) {
      const a = trees[i]!,
        b = trees[j]!;
      if (Math.hypot(a.base[0] - b.base[0], a.base[1] - b.base[1]) < reach(a) + reach(b)) parent[find(i)] = find(j);
    }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < trees.length; i++) {
    const root = find(i);
    let list = groups.get(root);
    if (!list) groups.set(root, (list = []));
    list.push(i);
  }
  const out: FelledPose[] = new Array(trees.length),
    // A group's trees go into its world in a fixed order (by id, then where they stood), so the result does not hang on
    // the order they were given in.
    key = (t: FelledTree) => `${typeof t.id}:${String(t.id)}`,
    order = (i: number, j: number) => {
      const a = trees[i]!,
        b = trees[j]!;
      return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.base[0] - b.base[0] || a.base[1] - b.base[1];
    };
  for (const members of [...groups.values()].map((m) => m.sort(order)))
    settleGroup(
      Physics,
      members.map((i) => trees[i]!),
      height,
      cell,
      seconds,
      density,
    ).forEach((pose, k) => (out[members[k]!] = pose));
  return out;
}

type PhysicsClass = typeof import('@margoengine/physics').Physics;
type Quat = [number, number, number, number];

/** The turn about unit axis `k` by `angle`, as a quaternion. */
const axisAngle = (k: readonly [number, number, number], angle: number): Quat => {
  const s = Math.sin(angle / 2);
  return [k[0] * s, k[1] * s, k[2] * s, Math.cos(angle / 2)];
};

/** One group of trees whose reach overlaps, settled in a world of its own. */
function settleGroup(
  Physics: PhysicsClass,
  group: readonly FelledTree[],
  height: (x: number, z: number) => number,
  cellGiven: number,
  seconds: number,
  density: number,
): FelledPose[] {
  // A tree's own stem and limbs do not touch each other (their joints hold them); they touch the ground, its stump and
  // every other tree.
  const physics = new Physics(null, {
    fixedTimestep: 1 / 60,
    contactFilter: (a, b) => a.userData === undefined || a.userData !== b.userData,
  });
  try {
    // The ground under the group: a height field over its trees' reach, its cells `cell` m.
    let cell = cellGiven,
      x0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      z1 = -Infinity;
    // Out to where it can land: its height, and as far as the blast can throw it (cells coarser as the patch grows, about
    // 150 a side at most beyond the 1 m near a tree that only topples).
    for (const t of group) {
      const r = t.height + 2 + throwRange(t, density);
      x0 = Math.min(x0, t.base[0] - r);
      z0 = Math.min(z0, t.base[1] - r);
      x1 = Math.max(x1, t.base[0] + r);
      z1 = Math.max(z1, t.base[1] + r);
    }
    cell = Math.max(cell, Math.max(x1 - x0, z1 - z0) / 150);
    const columns = Math.max(1, Math.ceil((x1 - x0) / cell)),
      rows = Math.max(1, Math.ceil((z1 - z0) / cell)),
      heights = new Float32Array((rows + 1) * (columns + 1));
    for (let c = 0; c <= columns; c++)
      for (let r = 0; r <= rows; r++) {
        const h = height(x0 + c * cell, z0 + r * cell);
        if (!Number.isFinite(h))
          throw new RangeError(
            `settleFelled: the ground's height is not finite at (${x0 + c * cell}, ${z0 + r * cell}).`,
          );
        heights[r + (rows + 1) * c] = h;
      }
    const ground = physics.addBody(null, {
      type: 'fixed',
      position: [x0 + (columns * cell) / 2, 0, z0 + (rows * cell) / 2],
      colliders: {
        shape: 'heightfield',
        rows,
        columns,
        heights,
        scale: [columns * cell, 1, rows * cell],
        fixInternalEdges: true,
        friction: 0.8,
      },
    });
    const stumps: ReturnType<typeof physics.addBody>[] = [];
    const made = group.map((t, index) => {
      const w: [number, number, number] = [Math.cos(t.toward), 0, Math.sin(t.toward)],
        // The axis that tips the stem's top toward w: up x w.
        k: [number, number, number] = [w[2], 0, -w[0]],
        foot = height(t.base[0], t.base[1]),
        r = t.dbh / 2,
        broken = t.fate === 'broken',
        bottom = broken ? FELLED_STUMP : 0,
        plate = t.plate ?? rootPlateSize(t.dbh),
        // The root plate's hinge: its leeward edge, at the ground.
        hinge: [number, number, number] = [t.base[0] + w[0] * plate.radius, foot, t.base[1] + w[2] * plate.radius],
        // Started past its balance, the way it falls: a snapped stem a degree over its stump; an uprooted tree turned on
        // its hinge until its mass (taken at 0.4 of its height) is over the hinge, and a degree more.
        tilt = axisAngle(k, (broken ? 0 : Math.atan2(plate.radius, 0.4 * t.height)) + Math.PI / 180),
        // Where a point of the standing tree (its frame at the foot) starts: turned about the foot, or about the hinge.
        place = (local: readonly [number, number, number]): [number, number, number] => {
          if (broken) {
            const v = rotate(tilt, local);
            return [t.base[0] + v[0], foot + bottom + v[1], t.base[1] + v[2]];
          }
          const v = rotate(tilt, [local[0] - w[0] * plate.radius, local[1], local[2] - w[2] * plate.radius]);
          return [hinge[0] + v[0], hinge[1] + v[1], hinge[2] + v[2]];
        },
        stemLength = STEM_TO * t.height - bottom,
        // The limbs' ways: four leaning out 45 degrees round the stem, a quarter turn apart from the wind's way, and the
        // leader up; where they join, the stem carries a stub of each (what a snapped limb leaves), so it does not roll.
        from = LIMB_FROM * t.height - bottom,
        length = LIMB_LENGTH * t.height,
        d = LIMB_DIAMETER * t.dbh,
        ways = [0, 1, 2, 3, 4].map((n): [number, number, number] =>
          n === 4
            ? [0, 1, 0]
            : [
                Math.sin(LIMB_LEAN) * Math.cos(t.toward + Math.PI / 4 + (n * Math.PI) / 2),
                Math.cos(LIMB_LEAN),
                Math.sin(LIMB_LEAN) * Math.sin(t.toward + Math.PI / 4 + (n * Math.PI) / 2),
              ],
        ),
        stub = r + 1.5 * d,
        stem = physics.addBody(null, {
          position: place([0, 0, 0]),
          rotation: tilt,
          userData: index,
          // The soil and the stem's stubs resist its rolling: a bare capsule would roll down any slope like a log on ice.
          angularDamping: 1.5,
          linearDamping: 0.2,
          colliders: [
            {
              shape: 'capsule',
              a: [0, r, 0],
              b: [0, Math.max(r * 2, stemLength - r), 0],
              radius: r,
              density,
              friction: 0.8,
            },
            ...ways.slice(0, 4).map((dir) => ({
              shape: 'box' as const,
              halfExtents: [d / 2, stub / 2, d / 2] as [number, number, number],
              offset: [(dir[0] * stub) / 2, from + (dir[1] * stub) / 2, (dir[2] * stub) / 2] as [
                number,
                number,
                number,
              ],
              rotation: upTo(dir),
              density,
              friction: 0.8,
            })),
          ],
        });
      if (broken)
        // The stump it leaves: fixed, its broken top 0.8 m up.
        stumps.push(
          physics.addBody(null, {
            type: 'fixed',
            position: [t.base[0], foot + FELLED_STUMP / 2, t.base[1]],
            colliders: { shape: 'cylinder', halfHeight: FELLED_STUMP / 2, radius: r, friction: 0.8 },
          }),
        );
      else {
        // The root plate turns on its hinge, about the axis across the wind.
        const pin = physics.addBody(null, { type: 'fixed', position: hinge, colliders: [] });
        physics.addJoint(pin, stem, {
          type: 'revolute',
          axis: k,
          anchorA: [0, 0, 0],
          anchorB: [w[0] * plate.radius, 0, w[2] * plate.radius],
          contactsEnabled: false,
        });
      }
      // The limbs, on their ways.
      const limbs = ways.map((dir, n) => {
        const start = n === 4 ? stemLength : from,
          // The limb's body shares the stem's turn, its foot where it joins the stem.
          body = physics.addBody(null, {
            position: place([0, start, 0]),
            rotation: tilt,
            userData: index,
            // A limb's side branches drag on the ground and stop it rolling: a bare capsule would roll for ever.
            angularDamping: 2,
            // Square in section, not round: a limb's side branches keep it from rolling as a capsule would.
            colliders: {
              shape: 'box',
              halfExtents: [d / 2, length / 2, d / 2],
              offset: [(dir[0] * length) / 2, (dir[1] * length) / 2, (dir[2] * length) / 2],
              rotation: upTo(dir),
              density,
              friction: 0.8,
            },
          }),
          joint = physics.addJoint(stem, body, {
            type: 'fixed',
            anchorA: [0, start, 0],
            anchorB: [0, 0, 0],
            contactsEnabled: false,
          });
        return { body, joint, anchor: [0, start, 0] as const, strength: limbBreakingMoment(t.mor, d), broken: false };
      });
      // The blast's push: its drag impulse as the wind risk model loads the tree, a moment about the foot, given as the
      // drag's impulse on the crown at its centre of pressure (CENTRE_OF_PRESSURE of its height) the way the wind blew.
      const push = pushImpulse(t);
      if (push > 0)
        stem.applyImpulseAtPoint([w[0] * push, 0, w[2] * push], place([0, CENTRE_OF_PRESSURE * t.height - bottom, 0]));
      return { stem, limbs };
    });
    // A limb snaps where what it strikes bends it past its strength: the moment of its contact forces of the step (the
    // pairs' total, at the centre of its contact points) about where it joins the stem. The joint itself carries the
    // limb's own weight and swing, which a rigid stem stopped in one step would overstate a hundredfold.
    const limbOf = new Map<unknown, (typeof made)[number]['limbs'][number] & { stem: (typeof made)[number]['stem'] }>();
    for (const m of made) for (const l of m.limbs) limbOf.set(l.body, Object.assign(l, { stem: m.stem }));
    const load = new Map<unknown, [number, number, number]>();
    physics.on('contactforce', (e) => {
      for (const [body, sign] of [
        [e.bodyA, 1],
        [e.bodyB, -1],
      ] as const)
        if (limbOf.has(body)) {
          const f = load.get(body) ?? [0, 0, 0];
          f[0] += sign * e.totalForce[0];
          f[1] += sign * e.totalForce[1];
          f[2] += sign * e.totalForce[2];
          load.set(body, f);
        }
    });
    const snap = () => {
      for (const [body, f] of load) {
        const l = limbOf.get(body)!;
        if (l.broken) continue;
        const points = physics.contactPoints(l.body);
        if (!points.length) continue;
        const c = [0, 0, 0];
        for (const q of points) for (let a = 0; a < 3; a++) c[a]! += q[a]! / points.length;
        const at = rotate(l.stem.rotation as Quat, l.anchor),
          r = [
            c[0]! - (l.stem.position[0] + at[0]),
            c[1]! - (l.stem.position[1] + at[1]),
            c[2]! - (l.stem.position[2] + at[2]),
          ],
          moment = Math.hypot(r[1]! * f[2] - r[2]! * f[1], r[2]! * f[0] - r[0]! * f[2], r[0]! * f[1] - r[1]! * f[0]);
        if (moment > l.strength) {
          l.broken = true;
          // Let go at the next step: the joint breaks under any load.
          l.joint.setBreakLimits(Infinity, 1e-9);
        }
      }
      load.clear();
    };
    // Fall until every body has been still for a second (slower than 15 cm/s and 0.15 rad/s, or asleep), or the time
    // runs out.
    // At least as long as its longest flight (2 v / g, a thrown tree's time in the air) and ten seconds to settle.
    const longest = Math.max(0, ...group.map((t) => (2 * Math.sqrt(throwRange(t, density) * 9.81)) / 9.81)),
      steps = Math.ceil(Math.max(seconds, longest + 10) * 60),
      bodies = made.flatMap((m) => [m.stem, ...m.limbs.map((l) => l.body)]),
      still = (b: (typeof bodies)[number]) =>
        b.sleeping || (Math.hypot(...b.linearVelocity) < 0.15 && Math.hypot(...b.angularVelocity) < 0.15);
    let resting = false,
      quiet = 0;
    for (let s = 0; s < steps; s++) {
      physics.step();
      snap();
      quiet = s > 30 && bodies.every(still) ? quiet + 1 : 0;
      if (quiet >= 60) {
        resting = true;
        break;
      }
    }
    void ground;
    // Each tree's deepest contact at the end, and what its stem and unbroken limbs press on: its colliders' pairs with
    // anything else.
    const owner = new Map<number, number>(),
      carried = new Map<number, number>(),
      groundHandles = new Set(ground.colliders.map((c) => c.handle)),
      stumpHandles = new Set(stumps.flatMap((b) => b.colliders.map((c) => c.handle)));
    made.forEach((m, i) => {
      for (const b of [m.stem, ...m.limbs.map((l) => l.body)]) for (const c of b.colliders) owner.set(c.handle, i);
      for (const b of [m.stem, ...m.limbs.filter((l) => !l.broken).map((l) => l.body)])
        for (const c of b.colliders) carried.set(c.handle, i);
    });
    const deepest = new Float64Array(made.length),
      on = made.map(() => new Set<'ground' | 'stump' | number | string>());
    for (const pair of physics.kernel.contacts()) {
      const pressed = pair.points.some((q) => q.normalImpulse > 0);
      for (const [self, other] of [
        [pair.colliderA, pair.colliderB],
        [pair.colliderB, pair.colliderA],
      ] as const) {
        const at = owner.get(self);
        if (at === undefined) continue;
        for (const q of pair.points)
          if (q.normalImpulse > 0 || q.separation <= 0) deepest[at] = Math.max(deepest[at]!, -q.separation);
        const tree = carried.get(self);
        if (!pressed || tree === undefined) continue;
        if (groundHandles.has(other)) on[tree]!.add('ground');
        else if (stumpHandles.has(other)) on[tree]!.add('stump');
        else if (owner.has(other) && owner.get(other) !== tree) on[tree]!.add(group[owner.get(other)!]!.id);
      }
    }
    return made.map((m, i) => ({
      id: group[i]!.id,
      position: [...m.stem.position] as [number, number, number],
      rotation: [...m.stem.rotation] as Quat,
      limbs: m.limbs.map((l) => ({
        broken: l.broken,
        position: [...l.body.position] as [number, number, number],
        rotation: [...l.body.rotation] as Quat,
      })),
      resting,
      penetration: deepest[i]!,
      restsOn: [...on[i]!],
    }));
  } finally {
    physics.dispose();
  }
}

/** The turn that takes +Y to unit vector `v`, as a quaternion. */
function upTo(v: readonly [number, number, number]): Quat {
  // Half way between +Y and v: the quaternion (y x v, 1 + y . v), normalised.
  const x = v[2],
    z = -v[0],
    w = 1 + v[1],
    n = Math.hypot(x, z, w);
  return n > 1e-9 ? [x / n, 0, z / n, w / n] : [1, 0, 0, 0];
}

/** Vector `v` turned by quaternion `q`. */
function rotate(q: Quat, v: readonly [number, number, number]): [number, number, number] {
  const [x, y, z, w] = q,
    tx = 2 * (y * v[2] - z * v[1]),
    ty = 2 * (z * v[0] - x * v[2]),
    tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
