// A fleet steaming by orders (docs/vehicle-library.md, "Ships and fleets"): formations (column, line abreast, a screen
// round a guide), station-keeping, turns together and in succession, zigzags and speed changes, from orders and times
// only. Each ship is still its own ShipSolver ship: the fleet orders only a heading and a speed (the autopilot and the
// telegraph), so her rudder rate, power and turning circle limit how she answers.
//
// The guidance is the guided leader-follower scheme of Breivik, Hovstein and Fossen, "Ship formation control: a guided
// leader-follower approach", Proc. 17th IFAC World Congress, Seoul, 2008, pp. 16008-16014 (read): each member keeps an
// assigned path-relative position against the guide's path, its errors decomposed in the path-tangential frame
// (eq. 18); its course is the path's plus the helmsman-like lookahead correction atan(-e / Δe) (eqs. 31 and 34), and for
// an underactuated ship the heading ordered is that course (eq. 59); its speed synchronises it with the guide along the path,
// U = U_l (1 - κ ϖ / sqrt(ϖ^2 + Δϖ^2)) with κ in (0, 1] (eqs. 50 to 52 on an arc-length path, |p'| = 1), so it is never
// ordered astern and closes up only as fast as its own top speed allows. The guide's path is made of its own wheel-over
// points: where it stood when each course order came, so a column following that path turns where its guide turned. The
// guide herself steers the ordered course: her advance and transfer carry her off the new segment's line, and steering
// her back onto it overshot a 90 degree turn by 57 degrees (KB-FLEET-GUIDE-OVERSHOOT1). How far off it she runs is kept
// for each segment, and every other ship keeps that much off it too, so the column stays in her wake.

import { atan, atan2, cos, hypot, sin } from '@margoengine/math/pinned';
import { wrap } from './autopilot.js';
import type { ShipSolver } from './solver.js';

/** One ship of a fleet: her row in the ShipSolver, her length and top speed, and her role. */
export interface FleetMember {
  /** Her index in the ShipSolver (`ships.control(index)`). */
  readonly index: number;
  /** Her length, m: sets her lookahead and synchronisation distances (default 5 and 2 lengths). */
  readonly length: number;
  /** Her top speed through the water, m/s: the fleet never orders more. */
  readonly maxSpeed: number;
  /** `guide` (the ship the others keep station on; default the first member), `main` (default) or `screen`. */
  readonly role?: 'guide' | 'main' | 'screen';
}

/** A formation: `column` (each in the wake of the one ahead), `line` (abreast), `screen` (screen ships on an arc ahead). */
export type FleetFormation = 'column' | 'line' | 'screen';

/** One order, at a time in seconds: a formation, a speed, a course change, or a zigzag started or stopped. */
export type FleetOrder =
  | {
      readonly at: number;
      /** Take up this formation, its axis along the guide's course now. */
      readonly formation: FleetFormation;
      /** Distance between ships in a column, and interval between ships in line, m (default 2.5 times the longest ship). */
      readonly spacing?: number;
      /** The screen's distance from the guide, m (default 2 spacings). */
      readonly radius?: number;
    }
  | { readonly at: number; /** The fleet speed, m/s (the guide's). */ readonly speed: number }
  | {
      readonly at: number;
      /** `together`: every ship turns at once, keeping her bearing and distance from the guide. `succession`: the guide turns and each ship turns where she did. */
      readonly turn: 'together' | 'succession';
      /** The new course, rad on the ground plane (from +X toward +Z), or `by` a change of course, rad (positive to starboard). */
      readonly course?: number;
      readonly by?: number;
    }
  | {
      readonly at: number;
      /** Zigzag about the course now, all ships turning together, `amplitude` rad either side for `leg` s each; null ends it on the base course. */
      readonly zigzag: { readonly amplitude: number; readonly leg: number } | null;
    };

/** A fleet's members, its course and speed at the start and its orders. */
export interface FleetOptions {
  readonly members: readonly FleetMember[];
  /** The course and speed at the start, rad and m/s: the guide's course and the fleet speed until an order changes them. */
  readonly course: number;
  readonly speed: number;
  readonly orders?: readonly FleetOrder[];
  /** The synchronisation gain κ, in (0, 1] (default 0.5). */
  readonly gain?: number;
}

/** Where a member stands against her station: along-track (positive ahead of it) and cross-track errors, m. */
export interface FleetStation {
  readonly index: number;
  readonly along: number;
  readonly cross: number;
  /** The heading and speed the fleet ordered her, rad and m/s. */
  readonly heading: number;
  readonly speed: number;
}

interface Slot {
  readonly member: FleetMember;
  /** Distance astern of the guide along its path, m (negative ahead). */
  lag: number;
  /** A fixed offset from the guide's path on the ground plane, [x, z] m. */
  dx: number;
  dz: number;
  /** The path segment she is on. */
  segment: number;
  along: number;
  cross: number;
  heading: number;
  speed: number;
}

const fleetError = (message: string): RangeError => new RangeError(message);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * A fleet under orders on a {@link ShipSolver}: call {@link Fleet.update} with the time before each world step and it
 * sets each member's autopilot heading and telegraph speed. It never moves a ship: where she is comes from the solver.
 */
export class Fleet {
  private readonly ships: ShipSolver;
  private readonly slots: Slot[];
  private readonly guide: Slot;
  private readonly orders: FleetOrder[];
  private readonly gain: number;
  private next = 0;
  private fleetSpeed: number;
  private course: number;
  /** The guide's path: vertices [x, z], each segment's direction and the arc length at each vertex. */
  private readonly vx: number[] = [];
  private readonly vz: number[] = [];
  private readonly dir: number[] = [];
  private readonly arc: number[] = [];
  /**
   * The guide's track against each segment: her distance off its line to starboard, m, sampled every sixteenth of her
   * length along it (`along` from the segment's start, rising), so a ship behind keeps off it what the guide kept there.
   */
  private readonly off: { along: number[]; cross: number[]; run: number[] }[] = [];
  /** How far the guide has run over the ground since the fleet started, m, and where she was when it was last added to. */
  private run = 0;
  private last: [number, number] = [0, 0];
  private zig: { base: number; amplitude: number; leg: number; start: number; legs: number } | null = null;
  private started = false;

  constructor(ships: ShipSolver, options: FleetOptions) {
    const { members, course, speed, orders = [], gain = 0.5 } = options ?? ({} as FleetOptions);
    if (!Array.isArray(members) || !members.length) throw fleetError('A fleet needs at least one member.');
    if (!finite(course) || !finite(speed) || speed < 0)
      throw fleetError('A fleet needs a finite course, rad, and a speed of 0 m/s or more.');
    if (!(gain > 0 && gain <= 1)) throw fleetError('The synchronisation gain must be in (0, 1].');
    const seen = new Set<number>();
    for (const m of members) {
      if (!Number.isInteger(m?.index) || seen.has(m.index))
        throw fleetError('Each fleet member needs its own ShipSolver index.');
      seen.add(m.index);
      ships.control(m.index);
      if (!(m.length > 0) || !(m.maxSpeed > 0) || !finite(m.length) || !finite(m.maxSpeed))
        throw fleetError(`Fleet member ${m.index} needs a length, m, and a top speed, m/s, above 0.`);
      if (m.role !== undefined && !['guide', 'main', 'screen'].includes(m.role))
        throw fleetError(`Fleet member ${m.index}: role must be guide, main or screen.`);
    }
    if (members.filter((m) => m.role === 'guide').length > 1) throw fleetError('A fleet has one guide.');
    for (const o of orders) checkOrder(o);
    this.ships = ships;
    this.gain = gain;
    this.fleetSpeed = speed;
    this.course = course;
    this.orders = [...orders].sort((a, b) => a.at - b.at);
    const guideMember = members.find((m) => m.role === 'guide') ?? members[0]!;
    const ordered = [guideMember, ...members.filter((m) => m !== guideMember)];
    this.slots = ordered.map((member) => ({
      member,
      lag: 0,
      dx: 0,
      dz: 0,
      segment: 0,
      along: 0,
      cross: 0,
      heading: course,
      speed: Math.min(speed, member.maxSpeed),
    }));
    this.guide = this.slots[0]!;
    for (const s of this.slots) {
      const c = ships.control(s.member.index);
      c.track = null;
      c.heading = course;
      c.speed = s.speed;
    }
  }

  /** The fleet's speed and the guide's course now, m/s and rad. */
  get speed(): number {
    return this.fleetSpeed;
  }
  get heading(): number {
    return this.course;
  }

  /** Each member's errors against her station and what she was ordered, guide first. */
  stations(): FleetStation[] {
    return this.slots.map((s) => ({
      index: s.member.index,
      along: s.along,
      cross: s.cross,
      heading: s.heading,
      speed: s.speed,
    }));
  }

  /**
   * Applies the orders due by `time`, s, and sets every member's heading and speed for the next step. Until the solver
   * has stepped once (it has no positions yet) it only holds the starting course and speed.
   */
  update(time: number): void {
    if (!finite(time)) throw fleetError('Fleet.update needs a finite time, s.');
    const g = this.ships.status(this.guide.member.index);
    if (!g.forward[0] && !g.forward[2]) return;
    if (!this.started) {
      this.started = true;
      this.vx.push(g.midship[0]);
      this.vz.push(g.midship[2]);
      this.dir.push(this.course);
      this.arc.push(0);
      this.last = [g.midship[0], g.midship[2]];
      this.off.push({ along: [], cross: [], run: [] });
    }
    while (this.next < this.orders.length && this.orders[this.next]!.at <= time) this.apply(this.orders[this.next++]!);
    if (this.zig) {
      const legs = Math.floor((time - this.zig.start) / this.zig.leg);
      if (legs > this.zig.legs) {
        this.zig.legs = legs;
        this.alter(this.zig.base + (legs % 2 ? -1 : 1) * this.zig.amplitude);
      }
    }
    this.run += hypot(g.midship[0] - this.last[0], g.midship[2] - this.last[1]);
    this.last = [g.midship[0], g.midship[2]];
    const sg = this.locate(this.guide);
    this.record(sg);
    this.guide.cross = 0;
    for (const s of this.slots) {
      const L = s.member.length,
        own = s === this.guide ? sg : this.locate(s),
        lookahead = 5 * L;
      // The guide steers the fleet's course. A ship astern in column steers the guide's path where she is on it (turning
      // at the guide's wheel-over point); one on a fixed offset (abreast, or after a turn together) steers the fleet's
      // course, so she turns when the guide does. Both close by the lookahead law on the guide's own distance off the line.
      if (s !== this.guide) s.cross -= this.offAt(s.segment, own - this.arc[s.segment]!);
      const course =
        s === this.guide
          ? this.course
          : (s.lag ? this.dir[s.segment]! : this.course) + atan(-s.cross / lookahead);
      // Eq. 59: the heading ordered is the course; a follower's less her drift angle, so her course over the ground is the
      // line's. The guide steers her course as a compass course: less her drift, which is large only while she turns, she
      // was ordered past every turn.
      const st = this.ships.status(s.member.index);
      s.heading = wrap(s === this.guide ? course : course - atan2(st.v, st.u));
      if (s === this.guide) s.speed = Math.min(this.fleetSpeed, s.member.maxSpeed);
      else {
        // Breivik et al. 2008, eq. 52 on an arc-length path: ahead of her station she slows, astern she closes up. A ship
        // astern in column measures her station along the guide's own track (how far the guide had run where she is), so
        // while the guide runs round a turn, her arc length on the path hardly growing, the ships astern keep their speed.
        const lead = s.lag ? this.runAt(s.segment, own - this.arc[s.segment]!) - (this.run - s.lag) : own - (sg - s.lag),
          window = 2 * L;
        s.along = lead;
        s.speed = Math.min(
          s.member.maxSpeed,
          Math.max(0, this.fleetSpeed * (1 - (this.gain * lead) / Math.sqrt(lead * lead + window * window))),
        );
      }
      const c = this.ships.control(s.member.index);
      c.track = null;
      c.heading = s.heading;
      c.speed = s.speed;
    }
    this.guide.along = 0;
  }

  /**
   * Samples the guide's distance off her segment at arc length `sg`: every L/16 of along, and more often where her
   * distance off changes faster than her along (in a turn she runs nearly across the new segment, so along hardly grows),
   * every L/64 of distance off; only forward, so the samples stay in order of along.
   */
  private record(sg: number): void {
    const k = this.guide.segment,
      o = this.off[k]!,
      along = sg - this.arc[k]!,
      n = o.along.length;
    const L = this.guide.member.length;
    if (n && !(along > o.along[n - 1]! && (along - o.along[n - 1]! >= L / 16 || Math.abs(this.guide.cross - o.cross[n - 1]!) >= L / 64)))
      return;
    o.along.push(along);
    o.cross.push(this.guide.cross);
    o.run.push(this.run);
  }

  /** The guide's distance off segment `k` where she was `along` m along it (0 before her first sample, her last after it). */
  private offAt(k: number, along: number): number {
    const { along: a, cross: c } = this.off[k]!,
      n = a.length;
    if (!n || along <= a[0]!) return n ? c[0]! : 0;
    if (along >= a[n - 1]!) return c[n - 1]!;
    let i = 1;
    while (a[i]! < along) i++;
    const t = (along - a[i - 1]!) / (a[i]! - a[i - 1]!); // float division: linear between samples
    return c[i - 1]! + t * (c[i]! - c[i - 1]!);
  }

  /** How far the guide had run when she was `along` m along segment `k` (a straight run before and after her samples). */
  private runAt(k: number, along: number): number {
    const { along: a, run: r } = this.off[k]!,
      n = a.length;
    if (!n) return this.arc[k]! + along;
    if (along <= a[0]!) return r[0]! + along - a[0]!;
    if (along >= a[n - 1]!) return r[n - 1]! + along - a[n - 1]!;
    let i = 1;
    while (a[i]! < along) i++;
    const t = (along - a[i - 1]!) / (a[i]! - a[i - 1]!); // float division: linear between samples
    return r[i - 1]! + t * (r[i]! - r[i - 1]!);
  }

  /** Projects member `s` onto the guide's path shifted by her offset; returns her arc length and sets her cross error. */
  private locate(s: Slot): number {
    const st = this.ships.status(s.member.index),
      x = st.midship[0] - s.dx,
      z = st.midship[2] - s.dz,
      last = this.vx.length - 1;
    const on = (k: number) => (x - this.vx[k]!) * cos(this.dir[k]!) + (z - this.vz[k]!) * sin(this.dir[k]!);
    let k = Math.min(s.segment, last),
      along = on(k);
    // On past each segment she has run beyond, then back only onto one she is still within: outside a turn's corner she
    // is past the old segment's end and before the new one's start, and stays on the new one (along below 0) rather than
    // swinging between the two (KB-FLEET-GUIDE-OVERSHOOT1).
    while (k < last && along >= this.arc[k + 1]! - this.arc[k]!) along = on(++k);
    while (k > 0 && along < 0) {
      const before = on(k - 1);
      if (before >= this.arc[k]! - this.arc[k - 1]!) break;
      along = before;
      k--;
    }
    const a = this.dir[k]!;
    s.segment = k;
    s.cross = -(x - this.vx[k]!) * sin(a) + (z - this.vz[k]!) * cos(a);
    return this.arc[k]! + along;
  }

  /** The guide's path point at arc length `s` (before its start, on its first segment extended astern). */
  private point(s: number): [number, number] {
    let k = 0;
    while (k + 1 < this.arc.length && this.arc[k + 1]! <= s) k++;
    const t = s - this.arc[k]!,
      a = this.dir[k]!;
    return [this.vx[k]! + t * cos(a), this.vz[k]! + t * sin(a)];
  }

  /** The guide's path turns to `course` where the guide is now (projected onto the path), its wheel-over point. */
  private alter(course: number): void {
    const s = this.locate(this.guide),
      [x, z] = this.point(s);
    const k = this.vx.length - 1;
    if (s <= this.arc[k]!) {
      // A second order before she has run on from the last vertex: turn that vertex instead.
      this.dir[k] = course;
    } else {
      this.vx.push(x);
      this.vz.push(z);
      this.dir.push(course);
      this.arc.push(s);
      this.off.push({ along: [], cross: [], run: [] });
    }
    this.course = course;
  }

  /** Every ship keeps her bearing and distance from the guide from now on: her place astern becomes a fixed offset. */
  private fix(): void {
    const sg = this.locate(this.guide),
      [gx, gz] = this.point(sg);
    for (const s of this.slots) {
      if (!s.lag) continue;
      const [x, z] = this.point(sg - s.lag);
      s.dx += x - gx;
      s.dz += z - gz;
      s.lag = 0;
      s.segment = this.guide.segment;
    }
  }

  private apply(o: FleetOrder): void {
    if ('speed' in o) this.fleetSpeed = o.speed;
    else if ('turn' in o) {
      const course = o.course ?? this.course + o.by!;
      if (o.turn === 'together') this.fix();
      this.zig = null;
      this.alter(wrap(course));
    } else if ('zigzag' in o) {
      if (o.zigzag) {
        this.fix();
        const base = this.zig?.base ?? this.course;
        this.zig = { base, amplitude: o.zigzag.amplitude, leg: o.zigzag.leg, start: o.at, legs: 0 };
        this.alter(base + o.zigzag.amplitude);
      } else if (this.zig) {
        const base = this.zig.base;
        this.zig = null;
        this.alter(base);
      }
    } else this.form(o);
  }

  private form(o: Extract<FleetOrder, { formation: FleetFormation }>): void {
    const a = this.dir[this.guide.segment]!,
      // Starboard of the axis on the ground plane (+Z is starboard of +X).
      [nx, nz] = [-sin(a), cos(a)];
    formationStations(
      this.slots.map((s) => s.member),
      o.formation,
      o,
    ).forEach(({ lag, across }, k) => {
      const s = this.slots[k]!;
      if (s === this.guide) return;
      s.lag = lag;
      s.dx = across * nx;
      s.dz = across * nz;
      s.segment = this.guide.segment;
    });
  }
}

/** A member's station in a formation: distance astern of the guide along its path (negative ahead) and to starboard of it, m. */
export interface FormationStation {
  readonly lag: number;
  readonly across: number;
}

/**
 * Where each member stands in a formation, in the members' order (the guide, the member with the `guide` role or else
 * the first, at 0, 0): a `column` astern of the guide `spacing` apart; a `line` abreast of her, alternately to
 * starboard and to port; a `screen`, its heavy ships in column and its screen ships on an arc `radius` ahead from 100
 * degrees to port to 100 degrees to starboard. `spacing` defaults to 2.5 times the longest member, `radius` to 2 spacings.
 * The one layout a {@link Fleet} takes up and a loader places ships on at the start.
 */
export function formationStations(
  members: readonly Pick<FleetMember, 'length' | 'role'>[],
  formation: FleetFormation,
  options: { readonly spacing?: number; readonly radius?: number } = {},
): FormationStation[] {
  const longest = Math.max(...members.map((m) => m.length)),
    spacing = options.spacing ?? 2.5 * longest,
    radius = options.radius ?? 2 * spacing,
    guide = members.find((m) => m.role === 'guide') ?? members[0],
    out = members.map(() => ({ lag: 0, across: 0 })),
    rest = members.map((m, i) => ({ m, i })).filter((r) => r.m !== guide),
    set = (i: number, lag: number, across: number) => (out[i] = { lag, across });
  if (formation === 'column') rest.forEach((r, k) => set(r.i, (k + 1) * spacing, 0));
  else if (formation === 'line') rest.forEach((r, k) => set(r.i, 0, (k % 2 ? -1 : 1) * Math.ceil((k + 1) / 2) * spacing));
  else if (formation === 'screen') {
    const screen = rest.filter((r) => r.m.role === 'screen'),
      heavy = rest.filter((r) => r.m.role !== 'screen');
    heavy.forEach((r, k) => set(r.i, (k + 1) * spacing, 0));
    const span = (100 * Math.PI) / 180; // float division: degrees to radians
    screen.forEach((r, k) => {
      const bearing = screen.length === 1 ? 0 : -span + (2 * span * k) / (screen.length - 1); // float division: even arc
      set(r.i, -radius * cos(bearing), radius * sin(bearing));
    });
  } else throw fleetError('formation must be column, line or screen.');
  return out;
}

function checkOrder(o: FleetOrder): void {
  if (!o || !finite(o.at) || o.at < 0) throw fleetError('Each fleet order needs a time `at`, s, of 0 or more.');
  const at = `The fleet order at ${o.at} s`;
  if ('formation' in o) {
    if (!['column', 'line', 'screen'].includes(o.formation))
      throw fleetError(`${at}: formation must be column, line or screen.`);
    for (const k of ['spacing', 'radius'] as const)
      if (o[k] !== undefined && !(finite(o[k]) && o[k]! > 0)) throw fleetError(`${at}: ${k} must be above 0 m.`);
  } else if ('speed' in o) {
    if (!finite(o.speed) || o.speed < 0) throw fleetError(`${at}: speed must be 0 m/s or more.`);
  } else if ('turn' in o) {
    if (o.turn !== 'together' && o.turn !== 'succession') throw fleetError(`${at}: turn must be together or succession.`);
    if ((o.course === undefined) === (o.by === undefined) || !finite(o.course ?? o.by))
      throw fleetError(`${at}: give a course or a change \`by\`, rad, not both.`);
  } else if ('zigzag' in o) {
    const z = o.zigzag;
    if (z !== null && !(finite(z?.amplitude) && z.amplitude > 0 && z.amplitude < Math.PI / 2 && finite(z.leg) && z.leg > 0))
      throw fleetError(`${at}: a zigzag needs an amplitude in (0, pi/2) rad and a leg above 0 s, or null to end it.`);
  } else throw fleetError(`${at} is none of formation, speed, turn or zigzag.`);
}
