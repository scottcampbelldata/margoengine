// Joints as data: a moving part's declared travel (FORMAT.md, Contact intent: `margo:joint`, `margo:jointAxis`,
// `margo:jointRange`, read at load into `extras.margo.contact.travel`) bound to the part, so a film or a vehicle runtime
// names a part and a value, or schedules open and close events, and never passes an axis, a hinge point or a range.
//
// The pose at travel value v is the one the contact sweep checks (packages/shared/scene-contacts.js sweepTravel):
// parent x authored local x joint(v), the joint a turn by v about the local axis through the node's origin (hinge, in
// radians) or a move of v along it (slide, in metres before the node's own scale).
//
// Event motion follows the minimum-jerk path of Flash and Hogan, "The coordination of arm movements: an experimentally
// confirmed mathematical model", Journal of Neuroscience 5(7), 1985 (https://doi.org/10.1523/JNEUROSCI.05-07-01688.1985):
// a hand-moved door or window. A later event that interrupts a move re-plans from the part's position, speed and
// acceleration at that moment, with the general quintic of Biagiotti and Melchiorri, "Trajectory Planning for Automatic
// Machines and Robots", Springer, 2008, section 2.1.5 (https://doi.org/10.1007/978-3-540-85629-0), so speed and
// acceleration stay continuous through it. Every pose is a function of the time alone: a seek backwards is exact.
import { NodeRig, type RigModel } from './scene.js';

/** A model {@link JointRig} reads: its node handles and its glTF JSON with the resolved `extras.margo` of each node. */
export interface JointModel extends RigModel {
  readonly asset?: {
    readonly doc?: {
      readonly nodes?: readonly {
        readonly name?: string;
        readonly translation?: readonly number[];
        readonly rotation?: readonly number[];
        readonly scale?: readonly number[];
        readonly matrix?: readonly number[];
        readonly extras?: unknown;
      }[];
    };
  };
}

/** One moving part's declared travel, as the asset gives it. */
export interface JointTravel {
  /** The node's name. */
  readonly name: string;
  /** `hinge` turns about the axis (radians), `slide` moves along it (metres). */
  readonly type: 'hinge' | 'slide';
  /** 0, 1 or 2: the node's local X, Y or Z. */
  readonly axis: 0 | 1 | 2;
  /** The declared range about the rest pose. */
  readonly min: number;
  readonly max: number;
  /** The receiver the part keeps its contact with over the travel, when declared. */
  readonly guide?: string;
  /** The closed value: the rest pose (0) held inside the range. */
  readonly closed: number;
  /** The open value: the end of the range farther from `closed`. */
  readonly open: number;
}

/**
 * What a physics joint between the part's parent body (A) and the part's body (B) takes, both bodies with their origins
 * at their nodes' origins: `@margoengine/physics` `world.createJoint(parentBody, partBody, rig.physicsJoint(name))`. The
 * frames line up at the rest pose, so the joint reads 0 there, and its x axis is the declared axis.
 */
export interface JointPhysicsOptions {
  readonly type: 'revolute' | 'prismatic';
  readonly anchorA: [number, number, number];
  readonly anchorB: [number, number, number];
  readonly frameA: [number, number, number, number];
  readonly frameB: [number, number, number, number];
  readonly limits: readonly [number, number];
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const S = Math.SQRT1_2;
/** The rotation taking +X to the local axis (identity, +90 degrees about Z, -90 degrees about Y). */
const X_TO_AXIS: readonly [number, number, number, number][] = [[0, 0, 0, 1], [0, 0, S, S], [0, -S, 0, S]];
const UNIT: readonly [number, number, number][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const qmul = (a: readonly number[], b: readonly number[]): [number, number, number, number] => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qrot = (q: readonly number[], v: readonly number[]): [number, number, number] => {
  const r = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [r[0], r[1], r[2]];
};
/** Tolerance for a value at the very end of its range (float noise from a fraction). */
const END = 1e-9;

interface Bound extends JointTravel {
  readonly position: [number, number, number];
  readonly rotation: [number, number, number, number];
  readonly scale: number;
}

/**
 * Binds every declared moving part of loaded models to its travel. `set` and `setOpen` pose a part by its name alone: the
 * axis, the turning point (the node's origin) and the range come from the asset. A value outside the declared range,
 * which the contact sweep never checked, throws.
 * @example
 * const rig = new JointRig([train]);
 * rig.setOpen('CarA_DropWindow_L4', 1); // fully down, as far as its declared margo:jointRange goes
 * rig.set('CarA_EndDoor_R', 0.6); // radians about its declared axis
 */
export class JointRig {
  private readonly rig: NodeRig;
  private readonly bound = new Map<string, Bound>();
  private readonly values = new Map<string, number>();
  /** @throws TypeError when a model has no node list, or a moving part is given by a matrix rather than TRS. */
  constructor(models: readonly JointModel[]) {
    this.rig = new NodeRig(models);
    for (const model of models)
      for (const n of model.asset?.doc?.nodes ?? []) {
        const margo = record(n?.extras) ? n.extras.margo : undefined;
        const contact = record(margo) ? margo.contact : undefined;
        const travel = record(contact) ? contact.travel : undefined;
        if (!record(travel) || !n.name || this.bound.has(n.name)) continue;
        const { type, axis, min, max, guide } = travel as Record<string, unknown>;
        if ((type !== 'hinge' && type !== 'slide') || (axis !== 0 && axis !== 1 && axis !== 2) ||
          typeof min !== 'number' || typeof max !== 'number' || !(min <= max) || !Number.isFinite(min) || !Number.isFinite(max))
          throw new TypeError(`${n.name}: its travel is not a hinge or slide with an axis 0 to 2 and a range`);
        if (n.matrix)
          throw new TypeError(`${n.name}: a moving part is posed by translation, rotation and scale, not a matrix (glTF 2.0, 5.25)`);
        const closed = Math.min(max, Math.max(min, 0));
        const open = Math.abs(max - closed) >= Math.abs(min - closed) ? max : min;
        const s = n.scale?.[axis] ?? 1;
        this.bound.set(n.name, {
          name: n.name, type, axis, min, max, ...(typeof guide === 'string' ? { guide } : {}), closed, open,
          position: [n.translation?.[0] ?? 0, n.translation?.[1] ?? 0, n.translation?.[2] ?? 0],
          rotation: [n.rotation?.[0] ?? 0, n.rotation?.[1] ?? 0, n.rotation?.[2] ?? 0, n.rotation?.[3] ?? 1],
          scale: s,
        });
      }
  }
  /** Every declared moving part, in file order. */
  joints(): JointTravel[] {
    return [...this.bound.values()].map(({ position: _p, rotation: _r, scale: _s, ...travel }) => travel);
  }
  /** A part's declared travel. @throws RangeError for a name with none. */
  travel(name: string): JointTravel {
    const b = this.bound.get(name);
    if (!b) throw new RangeError(`${name}: no declared joint (margo:joint) on a part of that name`);
    const { position: _p, rotation: _r, scale: _s, ...travel } = b;
    return travel;
  }
  /** The value a part was last set to (its closed value before any). */
  value(name: string): number {
    return this.values.get(name) ?? this.travel(name).closed;
  }
  /** Poses a part at `value` (radians for a hinge, metres for a slide) about its rest pose. @throws RangeError outside its range. */
  set(name: string, value: number): this {
    const b = this.bound.get(name);
    if (!b) throw new RangeError(`${name}: no declared joint (margo:joint) on a part of that name`);
    if (!Number.isFinite(value) || value < b.min - END || value > b.max + END)
      throw new RangeError(`${name}: ${value} is outside its declared ${b.type} range ${b.min} to ${b.max}`);
    const v = Math.min(b.max, Math.max(b.min, value));
    this.values.set(name, v);
    if (b.type === 'hinge') this.rig.turn(name, UNIT[b.axis], v, { space: 'local' });
    else this.rig.slide(name, qrot(b.rotation, UNIT[b.axis].map((u) => u * v * b.scale)));
    return this;
  }
  /** Poses a part `fraction` of the way from closed (0) to open (1). @throws RangeError outside 0 to 1. */
  setOpen(name: string, fraction: number): this {
    if (!(fraction >= 0 && fraction <= 1)) throw new RangeError(`${name}: an open fraction is 0 to 1; got ${fraction}`);
    const { closed, open } = this.travel(name);
    return this.set(name, closed + (open - closed) * fraction);
  }
  /** The physics joint that holds the part to its parent on its declared axis and range; see {@link JointPhysicsOptions}. */
  physicsJoint(name: string): JointPhysicsOptions {
    this.travel(name);
    const b = this.bound.get(name)!, frameB = X_TO_AXIS[b.axis];
    return {
      type: b.type === 'hinge' ? 'revolute' : 'prismatic',
      anchorA: [...b.position],
      anchorB: [0, 0, 0],
      frameA: qmul(b.rotation, frameB),
      frameB: [...frameB],
      limits: b.type === 'hinge' ? [b.min, b.max] : [b.min * b.scale, b.max * b.scale],
    };
  }
}

/**
 * An intent group's state at a time, as the vehicle's state source gives it (`@margoengine/physics/schedule`
 * `schedule.intent(group, t)`): `to` is how far open it is ordered (0 closed to 1 fully open), `since` the time of the
 * last change (-Infinity before any) and `changes` how many changes so far.
 */
export interface IntentState {
  readonly open: boolean;
  readonly to: number;
  readonly since: number;
  readonly changes: number;
}
/**
 * Anything that says when an intent group opens or closes: a vehicle schedule, a solver's state source, or
 * {@link jointIntents} over plain rows. The schedule owns when; the asset's joints own how.
 */
export interface IntentSource {
  intent(group: string, time: number): IntentState;
  /** The groups the source can change, when it knows them: each must name moving parts. */
  readonly groups?: readonly string[];
}

/** One joint action as a plain JSON row, for {@link jointIntents}: open, close or set an intent group at `at` seconds. */
export interface JointEvent {
  /** Seconds on the vehicle's clock. */
  readonly at: number;
  /** An intent group (a key of {@link JointActuatorOptions.groups}), a part's name, or a LOD group's base name. */
  readonly group: string;
  readonly action: 'open' | 'close' | 'set';
  /** `set` only: 0 closed to 1 open. */
  readonly to?: number;
}

/**
 * An intent event as a vehicle schedule resolves it (`@margoengine/physics/schedule` `schedule.events(from, to)`): the
 * group opens to `to` (0 to 1) or closes at `time`. {@link jointIntents} takes these as they are, beside
 * {@link JointEvent}s; any other kind of schedule event in the list (arrive, depart, action, damage) is skipped.
 */
export interface ScheduleIntentEvent {
  readonly kind: 'intent';
  readonly time: number;
  readonly group: string;
  readonly open: boolean;
  readonly to: number;
}

/**
 * An {@link IntentSource} over plain rows, for a page or a test with no schedule: {@link JointEvent}s and a schedule's
 * resolved intent events, in any order (rows at one time apply in list order).
 * @throws TypeError for a row that is not a finite time, a group, an action and (for `set`) a 0 to 1 target.
 */
export function jointIntents(events: readonly (JointEvent | ScheduleIntentEvent | { readonly kind: string })[]): IntentSource {
  const rows: { at: number; group: string; to: number }[] = [];
  for (const e of events) {
    if (record(e) && 'kind' in e) {
      if (e.kind !== 'intent') continue;
      const i = e as ScheduleIntentEvent;
      if (!Number.isFinite(i.time) || typeof i.group !== 'string' || typeof i.open !== 'boolean' ||
        !(i.open ? i.to > 0 && i.to <= 1 : i.to === 0))
        throw new TypeError(`jointIntents schedule intent at ${i.time}: a group, open with a "to" above 0 up to 1, or closed with "to" 0`);
      rows.push({ at: i.time, group: i.group, to: i.to });
      continue;
    }
    const j = e as JointEvent;
    if (!record(j) || !Number.isFinite(j.at)) throw new TypeError('jointIntents row: a finite time `at` in seconds');
    if (typeof j.group !== 'string' || !j.group) throw new TypeError(`jointIntents row at ${j.at}: a group name`);
    if (j.action !== 'open' && j.action !== 'close' && j.action !== 'set')
      throw new TypeError(`jointIntents row at ${j.at}: action is open, close or set`);
    if (j.action === 'set' ? !(typeof j.to === 'number' && j.to >= 0 && j.to <= 1) : j.to !== undefined)
      throw new TypeError(`jointIntents row at ${j.at}: \`to\` is a 0 to 1 open fraction, on a set row only`);
    if ('duration' in j) throw new TypeError(`jointIntents row at ${j.at}: no duration; how fast a part moves is the asset's`);
    rows.push({ at: j.at, group: j.group, to: j.action === 'open' ? 1 : j.action === 'close' ? 0 : j.to! });
  }
  const sorted = rows.map((r, i) => [r, i] as const).sort((a, b) => a[0].at - b[0].at || a[1] - b[1]).map(([r]) => r);
  return {
    groups: [...new Set(sorted.map((r) => r.group))],
    intent(group: string, time: number): IntentState {
      let to = 0, since = -Infinity, changes = 0;
      for (const r of sorted) {
        if (r.at > time) break;
        if (r.group === group) (to = r.to), (since = r.at), changes++;
      }
      return { open: to > 0, to, since, changes };
    },
  };
}

/** Options of {@link JointActuator}. */
export interface JointActuatorOptions {
  /**
   * Intent groups: a name to its parts' names, or to one `/pattern/` string matched against every moving part's name.
   * Every part is also its own group, and a LOD member `<base>_lodN` is in group `<base>`.
   */
  readonly groups?: Readonly<Record<string, readonly string[] | string>>;
  /**
   * Peak speed of a move: radians per second for a hinge, metres per second for a slide. Default `{ hinge: 2, slide:
   * 0.6 }` (assumed: a hand-swung door turns 90 degrees in about 1.5 s and a drop window falls 0.45 m in about 1.4 s,
   * and a minimum-jerk move peaks at 1.875 times its mean speed). The asset format has no speed tag yet.
   */
  readonly speed?: { readonly hinge?: number; readonly slide?: number };
  /** Open fractions (0 to 1) of groups before their first change. Default closed. */
  readonly initial?: Readonly<Record<string, number>>;
}

interface Segment {
  readonly t0: number;
  readonly T: number;
  readonly c: readonly number[];
  readonly end: number;
}
/** The quintic from (x0, v0, a0) to (x1, 0, 0) over T (Biagiotti and Melchiorri 2008, eq. 2.5 with v1 = a1 = 0). */
function quintic(t0: number, x0: number, v0: number, a0: number, x1: number, T: number): Segment {
  const h = x1 - x0, T2 = T * T, T3 = T2 * T;
  return {
    t0, T, end: x1,
    c: [
      x0, v0, a0 / 2,
      (20 * h - 12 * v0 * T - 3 * a0 * T2) / (2 * T3),
      (-30 * h + 16 * v0 * T + 3 * a0 * T2) / (2 * T3 * T),
      (12 * h - 6 * v0 * T - a0 * T2) / (2 * T3 * T2),
    ],
  };
}
/** Position, speed and acceleration of a segment at time t. */
function sample(s: Segment, t: number): [number, number, number] {
  const u = t - s.t0;
  if (u >= s.T) return [s.end, 0, 0];
  const c = s.c;
  return [
    c[0] + u * (c[1] + u * (c[2] + u * (c[3] + u * (c[4] + u * c[5])))),
    c[1] + u * (2 * c[2] + u * (3 * c[3] + u * (4 * c[4] + u * 5 * c[5]))),
    2 * c[2] + u * (6 * c[3] + u * (12 * c[4] + u * 20 * c[5])),
  ];
}

/** A change of one group: at `at` it is ordered to `to`; `changes` is the source's count after it. */
interface Change {
  readonly at: number;
  readonly to: number;
  readonly changes: number;
}

/**
 * Drives a {@link JointRig}'s parts from a vehicle's intent state rather than time ramps: `apply(t)` reads
 * `source.intent(group, t)` for every group and poses its parts. The source says when (a schedule, a solver, or
 * {@link jointIntents} over rows); how fast comes from the joints. Each part moves on a minimum-jerk path to its group's
 * `to`, re-planned from its pose, speed and acceleration at `since` when a change interrupts a move, and holds at its
 * declared end stops. Earlier changes are found by asking the source just before each `since`, so the pose is a function
 * of `t` alone and seeking is exact.
 * @throws RangeError for a group that names no moving part, and TypeError for a source state out of shape.
 * @example
 * const doors = new JointActuator(rig, schedule, { groups: { 'doors-left': '/^Car[A-F]_Door_L/' } });
 * doors.apply(clock.seconds);
 */
export class JointActuator {
  private readonly rig: JointRig;
  private readonly source: IntentSource;
  private readonly tracks = new Map<string, { travel: JointTravel; start: number; groups: string[] }>();
  private readonly groups: Map<string, string[]>;
  private readonly speed: { hinge: number; slide: number };
  private readonly history = new Map<string, Change[]>();
  constructor(
    rig: JointRig,
    source: IntentSource | readonly (JointEvent | ScheduleIntentEvent | { readonly kind: string })[],
    options: JointActuatorOptions = {},
  ) {
    this.rig = rig;
    this.source = Array.isArray(source) ? jointIntents(source) : (source as IntentSource);
    if (!this.source || typeof this.source.intent !== 'function')
      throw new TypeError('JointActuator needs a source with intent(group, time), or a list of rows');
    const joints = rig.joints(), names = joints.map((j) => j.name);
    this.groups = new Map();
    const add = (group: string, name: string) => {
      const list = this.groups.get(group) ?? [];
      if (!list.includes(name)) list.push(name);
      this.groups.set(group, list);
    };
    for (const name of names) {
      add(name, name);
      const base = /^(.*)_lod\d+$/.exec(name)?.[1];
      if (base) add(base, name);
    }
    for (const [group, members] of Object.entries(options.groups ?? {})) {
      let list: string[];
      if (typeof members === 'string') {
        const m = /^\/(.+)\/([a-z]*)$/.exec(members);
        if (!m) throw new TypeError(`group ${group}: a pattern is written "/pattern/"; got ${members}`);
        const re = new RegExp(m[1], m[2]);
        list = names.filter((n) => re.test(n));
      } else {
        list = [...members];
        for (const n of list) if (!names.includes(n)) throw new RangeError(`group ${group}: ${n} is not a declared moving part`);
      }
      if (!list.length) throw new RangeError(`group ${group}: no declared moving part matches ${String(members)}`);
      this.groups.set(group, list);
    }
    const speed = { hinge: options.speed?.hinge ?? 2, slide: options.speed?.slide ?? 0.6 };
    if (!(speed.hinge > 0 && speed.slide > 0) || !Number.isFinite(speed.hinge) || !Number.isFinite(speed.slide))
      throw new TypeError('JointActuator speed: positive finite peak speeds');
    this.speed = speed;
    for (const j of joints) this.tracks.set(j.name, { travel: j, start: j.closed, groups: [] });
    for (const [group, list] of this.groups) for (const name of list) this.tracks.get(name)!.groups.push(group);
    for (const [group, fraction] of Object.entries(options.initial ?? {})) {
      if (!(fraction >= 0 && fraction <= 1)) throw new RangeError(`initial ${group}: an open fraction is 0 to 1; got ${fraction}`);
      for (const name of this.members(group)) {
        const t = this.tracks.get(name)!;
        t.start = t.travel.closed + (t.travel.open - t.travel.closed) * fraction;
      }
    }
    for (const group of this.source.groups ?? []) this.members(group);
  }
  /** The parts in a group. @throws RangeError for a group that names no moving part. */
  members(group: string): string[] {
    const list = this.groups.get(group);
    if (!list) throw new RangeError(`${group}: neither an intent group nor a declared moving part`);
    return [...list];
  }
  /** Every change of `group` up to `t`, oldest first, found by asking the source just before each change. */
  private changes(group: string, t: number): Change[] {
    const state = (time: number): IntentState => {
      const s = this.source.intent(group, time);
      if (!record(s) || !(s.to >= 0 && s.to <= 1) || !Number.isSafeInteger(s.changes) || s.changes < 0 ||
        !(s.changes === 0 ? s.since === -Infinity || Number.isFinite(s.since) : Number.isFinite(s.since) && s.since <= time))
        throw new TypeError(`intent(${group}, ${time}): a state { open, to 0 to 1, since, changes }`);
      return s;
    };
    const now = state(t);
    if (now.changes === 0) return [];
    const known = this.history.get(group) ?? [];
    const hit = known.findIndex((c) => c.changes === now.changes && c.at === now.since && c.to === now.to);
    if (hit >= 0) return known.slice(0, hit + 1);
    const found: Change[] = [];
    for (let s = now; s.changes > 0; ) {
      found.push({ at: s.since, to: s.to, changes: s.changes });
      const before = state(s.since - Math.max(1e-9, Math.abs(s.since) * 1e-15));
      // Several changes at one instant count at once; the last of them is the order that stands.
      if (!(before.changes < s.changes)) throw new TypeError(`intent(${group}): its changes do not fall as time goes back`);
      s = before;
    }
    found.reverse();
    if (found.length > known.length) this.history.set(group, found);
    return found;
  }
  /** A part's value at time `t` (radians or metres), without posing it. */
  valueAt(name: string, t: number): number {
    const track = this.tracks.get(name);
    if (!track) throw new RangeError(`${name}: no declared joint (margo:joint) on a part of that name`);
    if (!Number.isFinite(t)) throw new TypeError('JointActuator: a finite time in seconds');
    const { travel } = track;
    const all = track.groups.flatMap((g, order) => this.changes(g, t).map((c) => ({ ...c, order })));
    all.sort((a, b) => a.at - b.at || a.order - b.order);
    let seg: Segment = { t0: -Infinity, T: 0, c: [], end: track.start };
    for (const c of all) {
      const [x, v, a] = sample(seg, c.at);
      const target = travel.closed + (travel.open - travel.closed) * c.to;
      seg = quintic(c.at, x, v, a, target, Math.max(0.25, (1.875 * Math.abs(target - x)) / this.speed[travel.type]));
    }
    // A re-planned move can carry past an end of the travel: the part's stop holds it there.
    return Math.min(travel.max, Math.max(travel.min, sample(seg, t)[0]));
  }
  /** Poses every part whose groups have changed by `t`, or that starts open. */
  apply(t: number): this {
    if (!Number.isFinite(t)) throw new TypeError('JointActuator apply: a finite time in seconds');
    for (const [name, track] of this.tracks)
      if (track.start !== track.travel.closed || track.groups.some((g) => this.changes(g, t).length))
        this.rig.set(name, this.valueAt(name, t));
    return this;
  }
}

/**
 * What {@link ShipJoints} reads of a ship's physics: a `ShipSolver` (`@margoengine/physics/ship`), which a `ShipRide`
 * (`@margoengine/physics/ship-ride`) holds as `ride.ships`. `rudder` is the rudder's angle, rad, positive to starboard;
 * `shaft` the propeller shaft's angle, rad, 0 to below 2 pi, turning positive ahead.
 */
export interface ShipJointSource {
  status(index: number): { readonly rudder: number; readonly shaft: number };
}

/** The parts {@link ShipJoints} drives. A name may be a list: the same part at several levels of detail. */
export interface ShipJointsOptions {
  /** The ship's index in the solver (default 0). */
  readonly index?: number;
  /** Hinges turned by the rudder angle: the declared axis turns the trailing edge to starboard for a positive value. */
  readonly rudder?: string | readonly string[];
  /** Hinges turned by the shaft angle, each with a whole turn of range (2 pi): the axis turns them ahead for a positive value. */
  readonly propeller?: string | readonly string[];
}

const TURN = 2 * Math.PI;
const listOf = (names: string | readonly string[] | undefined): readonly string[] =>
  names === undefined ? [] : typeof names === 'string' ? [names] : names;

/**
 * A ship's rudder and propeller posed from her solver's state, never from a value of their own: `apply()` reads
 * `ships.status(index)` and sets each rudder part to the rudder's angle and each propeller part to the shaft's. The solver
 * turns the rudder at its rate toward the order (MMG; Yasukawa and Yoshimura, "Introduction of MMG standard method for
 * ship maneuvering predictions", Journal of Marine Science and Technology 20, 2015, https://doi.org/10.1007/s00773-014-0293-y)
 * and sums the revolutions each step ran into the shaft's angle, so the drawn screw turns with the thrust and race the
 * ship feels. Hatches, doors and ramps are intent groups: a {@link JointActuator} whose source is the ship's
 * `shipState(ride, { schedule })`. Call `apply()` after the ride has advanced to the frame's time.
 */
export class ShipJoints {
  private readonly index: number;
  private readonly rudders: readonly string[];
  private readonly propellers: readonly { readonly name: string; readonly min: number }[];
  /**
   * @throws RangeError for a part with no declared joint; TypeError for a slide, or a propeller whose range is less than a
   * whole turn, or no parts at all.
   */
  constructor(
    private readonly rig: JointRig,
    private readonly ships: ShipJointSource,
    options: ShipJointsOptions = {},
  ) {
    if (typeof ships?.status !== 'function') throw new TypeError('ShipJoints: a ship solver with status(index), such as ride.ships');
    const index = options.index ?? 0;
    if (!Number.isInteger(index) || index < 0) throw new TypeError(`ShipJoints: a ship index is a whole number 0 or more; got ${index}`);
    this.index = index;
    const hinge = (name: string) => {
      const travel = rig.travel(name);
      if (travel.type !== 'hinge') throw new TypeError(`${name}: a rudder or propeller turns, so its joint is a hinge, not a ${travel.type}`);
      return travel;
    };
    this.rudders = listOf(options.rudder);
    for (const name of this.rudders) hinge(name);
    this.propellers = listOf(options.propeller).map((name) => {
      const { min, max } = hinge(name);
      if (max - min < TURN - 1e-6)
        throw new TypeError(`${name}: a propeller turns without end, so its range is a whole turn (2 pi), not ${min} to ${max}`);
      return { name, min };
    });
    if (!this.rudders.length && !this.propellers.length) throw new TypeError('ShipJoints: name a rudder or a propeller part');
  }
  /** Poses the parts from the solver's last step. @throws RangeError when the rudder's angle is outside a part's declared range. */
  apply(): this {
    const { rudder, shaft } = this.ships.status(this.index);
    if (!Number.isFinite(rudder) || !Number.isFinite(shaft))
      throw new TypeError(`ShipJoints: ship ${this.index}'s solver gave no finite rudder and shaft angles (a solver without a shaft?)`);
    for (const name of this.rudders) this.rig.set(name, rudder);
    for (const { name, min } of this.propellers) {
      const turn = (shaft - min) % TURN;
      this.rig.set(name, min + (turn < 0 ? turn + TURN : turn));
    }
    return this;
  }
}
