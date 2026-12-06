// Ballistic debris over film time (entry `@margoengine/vfx/debris`): earth clods, rock blocks and timber thrown out by
// an explosion or an impact, flying on drag-slowed paths, tumbling, landing and raising a puff of dust where each lands.
// Every output is a function of the film time and the seed: each piece's path is solved once when the Debris is made
// (fourth-order Runge-Kutta, 1/60 s steps, read back by cubic Hermite interpolation of position and velocity), so a seek,
// a re-render or a frame rendered out of order shows the same pieces. Sources (papers, read as text; no code;
// docs/clean-room.md "Ballistic debris"):
// - L. G. Mastin, "A simple calculator of ballistic trajectories for blocks ejected during volcanic eruptions", USGS
//   Open-File Report 01-45, 2001, https://pubs.usgs.gov/of/2001/0045/: a block on a ballistic path through still air
//   decelerated by the drag 1/2 rho_a Cd A v^2, with Cd about 1 for rough blocks at these Reynolds numbers.
// - K. R. Housen, R. M. Schmidt and K. A. Holsapple, "Crater ejecta scaling laws: fundamental forms based on
//   dimensional analysis", J. Geophys. Res. 88(B3), 2485-2499, 1983, https://doi.org/10.1029/JB088iB03p02485; K. R.
//   Housen and K. A. Holsapple, "Ejecta from impact craters", Icarus 211, 856-875, 2011,
//   https://doi.org/10.1016/j.icarus.2010.09.017: ejecta leave the ground at a speed falling as a power of the launch
//   point's distance from the centre, v proportional to (x / R)^(-1/mu), mu about 0.41 for dry sand and soil, at a
//   launch angle near 45 degrees.
// - S. Glasstone and P. J. Dolan, "The Effects of Nuclear Weapons", 3rd ed., 1977, ch. 2 and 6: the throw-out of a
//   buried burst falls back around the crater as its ejecta; the dust it raises where it lands.
// The dust puff of a landing grows as the cube root of its age (a model choice, the spreading of a small thermal of
// fixed energy) to a size set by the piece's kinetic energy at impact, and fades over `puffLife`.
import { lowbias32 } from './hash.js';
import { filmTime } from '../../shared/film-time.js';

/** What {@link Debris.draw} writes into: a gltf `PBRInstances` (mesh.instances) fits. */
export interface DebrisInstanceTarget {
  readonly capacity: number;
  count: number;
  setMatrixAt(i: number, m: ArrayLike<number>): unknown;
  setColorAt?(i: number, color: ArrayLike<number>): unknown;
}

/** What {@link Debris.drawPuffs} draws into: a `Clouds` of `@margoengine/vfx/clouds` fits. */
export interface DebrisPuffTarget {
  add(options: object): { readonly options: object; readonly matrix: Float32Array };
  remove(cloud: object): boolean;
}

/** Options of {@link Debris}. Every field has a documented default; the constructor checks the ranges. */
export interface DebrisOptions {
  /** World centre of the throw (the crater's centre on the ground), [x, y, z] metres. Default [0, 0, 0]. */
  origin?: readonly [number, number, number];
  /** Radius the pieces are launched from, metres above 0 (the crater's). Default 30. */
  radius?: number;
  /** Pieces, 1 to 20,000. Default 300. */
  count?: number;
  /** Film seconds the throw starts. Default 0. */
  start?: number;
  /** Seconds over which the pieces leave, inner first, 0 to 30. Default 1.5. */
  spread?: number;
  /** Launch speed at the rim, m/s, 1 to 1,000. Default 40. */
  speed?: number;
  /** Fastest launch speed (the inner pieces), m/s, at least `speed`, at most 2,000. Default 4 times `speed`. */
  maxSpeed?: number;
  /** Ejecta exponent mu of v proportional to (x / R)^(-1/mu) (Housen and Holsapple 2011), 0.2 to 0.7. Default 0.41. */
  mu?: number;
  /** Mean launch angle above the horizon, degrees, 10 to 90. Default 50. */
  angle?: number;
  /** Spread of the launch angle, degrees, 0 to 40. Default 12. */
  angleSpread?: number;
  /** Smallest and largest piece size (edge length), metres, each above 0. Default [0.2, 1.2]. */
  size?: readonly [number, number];
  /** Piece density, kg/m^3, 100 to 5,000. Default 1,800 (moist earth; 2,300 gypsum, 600 timber). */
  density?: number;
  /** Drag coefficient, 0 to 3 (Mastin 2001). Default 1. */
  drag?: number;
  /** Air density, kg/m^3, 0 to 2. Default 1.2. */
  airDensity?: number;
  /** Ground height under a world point; pieces land on it. Default flat at the origin's height. */
  ground?: (x: number, z: number) => number;
  /** Tumble rate, radians a second at most, 0 to 100. Default 6. */
  tumble?: number;
  /** Colour of the pieces, linear RGB 0 to 1, multiplied with each piece's shade. Default [0.22, 0.16, 0.1]. */
  color?: readonly [number, number, number];
  /** Seconds a landing puff lasts, 0 to 60 (0: no puffs). Default 6. */
  puffLife?: number;
  /** Colour of the landing dust, linear RGB 0 to 1. Default [0.36, 0.3, 0.23]. */
  puffColor?: readonly [number, number, number];
  /** Puff size per cube root of impact energy, metres per J^(1/3), 0 to 1. Default 0.04. */
  puffScale?: number;
  /** Seed of the pieces, an integer. Default 1. */
  seed?: number;
}

/** One piece at a film time, from {@link Debris.pieces}. */
export interface DebrisPiece {
  readonly position: readonly [number, number, number];
  readonly velocity: readonly [number, number, number];
  /** Edge length, metres. */
  readonly size: number;
  /** 'waiting' before it leaves, 'flying', or 'landed'. */
  readonly state: 'waiting' | 'flying' | 'landed';
  /** Film seconds it leaves the ground. */
  readonly launch: number;
  /** Film seconds it lands (Infinity if it never does within 120 s). */
  readonly landing: number;
}

const G = 9.80665;
const DT = 1 / 60;
const MAX_FLIGHT = 120;

const bad = (message: string): never => {
  throw new RangeError(`Debris option out of range; ${message}`);
};
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** lowbias32 as a number in [0, 1). */
const hash = (x: number): number => lowbias32(x) / 4294967296;

const RANGES: Record<string, readonly [number, number]> = {
  radius: [1e-3, 1e5],
  count: [1, 20000],
  start: [0, 1e9],
  spread: [0, 30],
  speed: [1, 1000],
  maxSpeed: [1, 2000],
  mu: [0.2, 0.7],
  angle: [10, 90],
  angleSpread: [0, 40],
  density: [100, 5000],
  drag: [0, 3],
  airDensity: [0, 2],
  tumble: [0, 100],
  puffLife: [0, 60],
  puffScale: [0, 1],
};

interface Path {
  readonly launch: number;
  readonly size: number;
  readonly mass: number;
  readonly shade: number;
  readonly axis: readonly [number, number, number];
  readonly spin: number;
  /** Per step: x, y, z, vx, vy, vz. */
  readonly rows: Float64Array;
  /** Seconds of flight to landing. */
  readonly flight: number;
  readonly impact: number;
}

/**
 * Ballistic debris of an explosion or impact over film time: `count` pieces launched from within `radius` of `origin`,
 * the inner ones first and fastest (Housen and Holsapple 2011), flying through drag (Mastin 2001), tumbling, and landing
 * on `ground` with a dust puff. `draw(instances)` writes the pieces into a gltf `PBRInstances` (any mesh: a clod, a
 * block, a plank); `drawPuffs(clouds)` puts the landing dust into a `Clouds` of `@margoengine/vfx/clouds`.
 */
export class Debris {
  readonly options: Readonly<DebrisOptions>;
  private readonly paths: Path[];
  private film = 0;
  private puff: { readonly options: object; readonly matrix: Float32Array } | null = null;
  private puffTarget: DebrisPuffTarget | null = null;

  constructor(options: DebrisOptions = {}) {
    if (typeof options !== 'object' || options === null)
      throw new TypeError('Debris options must be an object; pass {} or leave it out.');
    const o = options as Record<string, unknown>;
    for (const [key, [lo, hi]] of Object.entries(RANGES))
      if (o[key] !== undefined && (!finite(o[key]) || (o[key] as number) < lo || (o[key] as number) > hi))
        bad(`${key} must be a number from ${lo} to ${hi}.`);
    for (const key of ['color', 'puffColor'])
      if (o[key] !== undefined) {
        const c = o[key];
        if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => finite(v) && v >= 0 && v <= 1))
          bad(`${key} must be three linear RGB numbers from 0 to 1.`);
      }
    if (o.origin !== undefined && (!Array.isArray(o.origin) || o.origin.length !== 3 || !o.origin.every(finite)))
      throw new TypeError('Debris origin must be three numbers; pass [x, y, z].');
    if (
      o.size !== undefined &&
      (!Array.isArray(o.size) ||
        o.size.length !== 2 ||
        !o.size.every((v) => finite(v) && v > 0) ||
        o.size[0] > o.size[1])
    )
      bad('size must be [smallest, largest], each above 0.');
    if (o.count !== undefined && !Number.isInteger(o.count)) bad('count must be a whole number.');
    if (o.seed !== undefined && !Number.isInteger(o.seed)) bad('seed must be an integer.');
    if (o.ground !== undefined && typeof o.ground !== 'function')
      throw new TypeError('Debris ground must be a function; pass (x, z) => height.');
    const speed = options.speed ?? 40,
      maxSpeed = options.maxSpeed ?? Math.min(4 * speed, 2000);
    if (maxSpeed < speed) bad('maxSpeed must be at least speed.');
    this.options = options;
    const [ox, oy, oz] = options.origin ?? [0, 0, 0],
      R = options.radius ?? 30,
      n = options.count ?? 300,
      seed = options.seed ?? 1,
      mu = options.mu ?? 0.41,
      angle = ((options.angle ?? 50) * Math.PI) / 180,
      angleSpread = ((options.angleSpread ?? 12) * Math.PI) / 180,
      [s0, s1] = options.size ?? [0.2, 1.2],
      rho = options.density ?? 1800,
      cd = options.drag ?? 1,
      air = options.airDensity ?? 1.2,
      ground = options.ground ?? (() => oy),
      start = options.start ?? 0,
      spread = options.spread ?? 1.5,
      tumble = options.tumble ?? 6;
    const rnd = (i: number, c: number) =>
      hash((Math.imul(seed, 0x9e3779b1) ^ Math.imul(i + 1, 0x85ebca6b) ^ Math.imul(c + 1, 0xc2b2ae35)) >>> 0);
    this.paths = [];
    for (let i = 0; i < n; i++) {
      // Launch point uniform over the disc, its speed by the ejecta power law, capped at maxSpeed.
      const x = R * Math.sqrt(Math.max(rnd(i, 0), 1e-6)),
        phi = rnd(i, 1) * 2 * Math.PI,
        v = Math.min(speed * (x / R) ** (-1 / mu), maxSpeed),
        el = Math.min(Math.max(angle + angleSpread * (rnd(i, 2) + rnd(i, 3) - 1), 0.05), Math.PI / 2),
        // Sizes spread log-uniformly: many small pieces, few big.
        size = s0 * (s1 / s0) ** rnd(i, 4),
        mass = rho * size ** 3,
        k = (0.5 * air * cd * size * size) / mass,
        px = ox + x * Math.cos(phi),
        pz = oz + x * Math.sin(phi);
      const launch = start + spread * (x / R) ** 2 * (0.8 + 0.2 * rnd(i, 5));
      let st = [
        px,
        ground(px, pz),
        pz,
        v * Math.cos(el) * Math.cos(phi),
        v * Math.sin(el),
        v * Math.cos(el) * Math.sin(phi),
      ];
      const rows: number[] = [...st];
      const f = (s: number[]): number[] => {
        const sp = Math.hypot(s[3]!, s[4]!, s[5]!);
        return [s[3]!, s[4]!, s[5]!, -k * sp * s[3]!, -G - k * sp * s[4]!, -k * sp * s[5]!];
      };
      let flight = Infinity,
        impact = 0;
      for (let step = 1; step * DT <= MAX_FLIGHT; step++) {
        const a = f(st),
          b = f(st.map((v, j) => v + 0.5 * DT * a[j]!)),
          c = f(st.map((v, j) => v + 0.5 * DT * b[j]!)),
          d = f(st.map((v, j) => v + DT * c[j]!));
        const next = st.map((v, j) => v + (DT / 6) * (a[j]! + 2 * b[j]! + 2 * c[j]! + d[j]!));
        const below = next[1]! - ground(next[0]!, next[2]!);
        if (next[4]! < 0 && below <= 0) {
          // Land between the steps where the height above the ground crosses 0.
          const above = st[1]! - ground(st[0]!, st[2]!),
            u = above / Math.max(above - below, 1e-12);
          const hit = st.map((v, j) => v + (next[j]! - v) * u);
          hit[1] = ground(hit[0]!, hit[2]!);
          rows.push(...hit);
          flight = (step - 1 + u) * DT;
          impact = 0.5 * mass * (hit[3]! ** 2 + hit[4]! ** 2 + hit[5]! ** 2);
          break;
        }
        rows.push(...next);
        st = next;
      }
      const ax = rnd(i, 6) * 2 - 1,
        ay = rnd(i, 7) * 2 - 1,
        az = rnd(i, 8) * 2 - 1,
        al = Math.hypot(ax, ay, az) || 1;
      this.paths.push({
        launch,
        size,
        mass,
        shade: 0.7 + 0.6 * rnd(i, 9),
        axis: [ax / al, ay / al, az / al],
        spin: tumble * (0.3 + 0.7 * rnd(i, 10)),
        rows: Float64Array.from(rows),
        flight,
        impact,
      });
    }
  }

  /** Film time now, seconds. */
  get time(): number {
    return this.film;
  }
  /** Sets the film time; the debris is a function of it alone. */
  seek(t: number): void {
    this.film = filmTime(t, bad, 'seek time');
  }
  /** Moves the film time on by `delta` seconds. */
  update(delta: number): void {
    this.film += filmTime(delta, bad, 'update delta');
  }

  private at(p: Path, t: number): { pos: number[]; vel: number[]; state: DebrisPiece['state']; age: number } {
    const age = t - p.launch,
      last = p.rows.length / 6 - 1;
    if (age < 0) return { pos: [p.rows[0]!, p.rows[1]!, p.rows[2]!], vel: [0, 0, 0], state: 'waiting', age };
    if (age >= p.flight) {
      const r = last * 6;
      return { pos: [p.rows[r]!, p.rows[r + 1]!, p.rows[r + 2]!], vel: [0, 0, 0], state: 'landed', age };
    }
    // Cubic Hermite between the stored steps (the landing row is a partial step; flight caps it).
    const f = age / DT,
      i = Math.min(Math.floor(f), last - 1),
      h = Math.min((i + 1) * DT, p.flight) - i * DT,
      u = (age - i * DT) / h,
      a = i * 6,
      b = (i + 1) * 6,
      h00 = 2 * u ** 3 - 3 * u ** 2 + 1,
      h10 = u ** 3 - 2 * u ** 2 + u,
      h01 = -2 * u ** 3 + 3 * u ** 2,
      h11 = u ** 3 - u ** 2,
      pos = [0, 1, 2].map(
        (c) =>
          h00 * p.rows[a + c]! + h10 * h * p.rows[a + 3 + c]! + h01 * p.rows[b + c]! + h11 * h * p.rows[b + 3 + c]!,
      ),
      vel = [3, 4, 5].map((c) => p.rows[a + c]! * (1 - u) + p.rows[b + c]! * u);
    return { pos, vel, state: 'flying', age };
  }

  /** Every piece at film time `t` (default now). */
  pieces(t = this.film): DebrisPiece[] {
    return this.paths.map((p) => {
      const s = this.at(p, t);
      return {
        position: s.pos as [number, number, number],
        velocity: s.vel as [number, number, number],
        size: p.size,
        state: s.state,
        launch: p.launch,
        landing: p.launch + p.flight,
      };
    });
  }

  /**
   * Writes the flying and landed pieces into `target` (a gltf `PBRInstances` of a unit-sized mesh: each instance is
   * scaled to its piece's size, turned by its tumble and tinted by `color` times its shade). Returns the count written.
   */
  draw(target: DebrisInstanceTarget): number {
    const color = this.options.color ?? [0.22, 0.16, 0.1],
      m = new Float32Array(16),
      tint = new Float32Array(3);
    let n = 0;
    for (const p of this.paths) {
      if (n >= target.capacity) break;
      const s = this.at(p, this.film);
      if (s.state === 'waiting') continue;
      const angle = p.spin * Math.min(Math.max(s.age, 0), p.flight),
        [x, y, z] = p.axis,
        c = Math.cos(angle),
        si = Math.sin(angle),
        t = 1 - c,
        k = p.size;
      // Rotation about the tumble axis (Rodrigues), scaled by the size, column-major; a landed piece sits half sunk.
      m.set([
        (t * x * x + c) * k,
        (t * x * y + si * z) * k,
        (t * x * z - si * y) * k,
        0,
        (t * x * y - si * z) * k,
        (t * y * y + c) * k,
        (t * y * z + si * x) * k,
        0,
        (t * x * z + si * y) * k,
        (t * y * z - si * x) * k,
        (t * z * z + c) * k,
        0,
        s.pos[0]!,
        s.pos[1]! + (s.state === 'landed' ? 0.25 * k : 0),
        s.pos[2]!,
        1,
      ]);
      target.setMatrixAt(n, m);
      if (target.setColorAt) {
        tint[0] = Math.min(1, color[0] * p.shade);
        tint[1] = Math.min(1, color[1] * p.shade);
        tint[2] = Math.min(1, color[2] * p.shade);
        target.setColorAt(n, tint);
      }
      n++;
    }
    target.count = n;
    return n;
  }

  /** The landing puffs alive at film time `t` (default now): centre, size (metres across) and opacity 0 to 1. */
  puffs(t = this.film): { centre: [number, number, number]; size: number; opacity: number }[] {
    const life = this.options.puffLife ?? 6,
      scale = this.options.puffScale ?? 0.04,
      out: { centre: [number, number, number]; size: number; opacity: number }[] = [];
    if (life === 0 || scale === 0) return out;
    for (const p of this.paths) {
      const age = t - p.launch - p.flight;
      if (!(age >= 0 && age < life)) continue;
      const full = scale * Math.cbrt(p.impact),
        size = full * Math.cbrt(Math.max(age / life, 1e-3)) + p.size,
        r = (p.rows.length / 6 - 1) * 6;
      out.push({
        centre: [p.rows[r]!, p.rows[r + 1]! + 0.3 * size, p.rows[r + 2]!],
        size,
        opacity: (1 - age / life) ** 2,
      });
    }
    return out;
  }

  /** Puts the landing puffs into `clouds` (a `Clouds` of `@margoengine/vfx/clouds`) as one cloud. */
  drawPuffs(clouds: DebrisPuffTarget): void {
    if (this.puffTarget && this.puffTarget !== clouds) this.clearPuffs();
    this.puffTarget = clouds;
    const list = this.puffs();
    if (!list.length) {
      if (this.puff) {
        clouds.remove(this.puff);
        this.puff = null;
      }
      return;
    }
    let x0 = Infinity,
      y0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity,
      z1 = -Infinity,
      big = 0,
      fade = 0;
    for (const p of list) {
      x0 = Math.min(x0, p.centre[0]);
      x1 = Math.max(x1, p.centre[0]);
      y0 = Math.min(y0, p.centre[1]);
      y1 = Math.max(y1, p.centre[1]);
      z0 = Math.min(z0, p.centre[2]);
      z1 = Math.max(z1, p.centre[2]);
      big = Math.max(big, p.size);
      fade += p.opacity;
    }
    const cx = 0.5 * (x0 + x1),
      cy = 0.5 * (y0 + y1),
      cz = 0.5 * (z0 + z1),
      bounds: [number, number, number] = [Math.max(x1 - x0, 1e-3), Math.max(y1 - y0, 1e-3), Math.max(z1 - z0, 1e-3)];
    const options: Record<string, unknown> = {
      seed: this.options.seed ?? 1,
      segments: list.length,
      bounds,
      volume: big,
      color: [...(this.options.puffColor ?? [0.36, 0.3, 0.23])],
      // One opacity per cloud: the mean of the puffs' (each puff's own fade shows as its shrinking share of the size).
      opacity: Math.min(1, fade / list.length),
      distribute: (i: number) => {
        const p = list[i]!;
        return {
          point: [
            ((p.centre[0] - cx) * 2) / bounds[0],
            ((p.centre[1] - cy) * 2) / bounds[1],
            ((p.centre[2] - cz) * 2) / bounds[2],
          ],
          volume: (p.size / big) * (0.4 + 0.6 * p.opacity),
        };
      },
    };
    if (!this.puff) this.puff = clouds.add(options);
    else Object.assign(this.puff.options, options);
    const m = this.puff.matrix;
    m.fill(0);
    m[0] = m[5] = m[10] = m[15] = 1;
    m[12] = cx;
    m[13] = cy;
    m[14] = cz;
  }

  /** Takes the puff cloud {@link drawPuffs} added out of its `Clouds`. */
  clearPuffs(): void {
    if (this.puff) this.puffTarget?.remove(this.puff);
    this.puff = null;
  }
}

/** A crater's spoil as `ejectaSpoil` of @margoengine/physics/crater gives it: per cell, fragments per size bin. */
export interface SpoilScatterSource {
  readonly columns: number;
  readonly rows: number;
  /** The cell's size, m, and the grid's minimum corner, [x, z] m. */
  readonly cell: number;
  readonly origin: readonly [number, number];
  /** The size bins' edges, m (bins + 1). */
  readonly sizes: readonly number[];
  /** Expected fragments landing in each cell in each bin, at (c + r * columns) * bins + bin. */
  readonly counts: ArrayLike<number>;
  /** Where each cell's spoil left the ground, [x, z] m at 2 (c + r * columns) (NaN where none landed). Optional. */
  readonly launch?: ArrayLike<number>;
}

/** Options of {@link drawSpoil}. */
export interface SpoilScatterOptions {
  /** The ground's height at (x, z), m. Default flat at 0. */
  readonly height?: (x: number, z: number) => number;
  /**
   * The size of the clods a fragment breaks into on landing, over its own, 0.1 to 1 (default 0.5: eight clods of half
   * its size, its volume kept). A look choice: no measurement of how ejecta clods break was found.
   */
  readonly breakup?: number;
  /** How far each clod sits in the ground, as a share of its size, 0 to 1 (default 0.35, half buried as at Fauld). */
  readonly bury?: number;
  /** The drawn mesh's own size at a scale of 1, m (default 1). */
  readonly meshSize?: number;
  /** The clods' colours, linear RGBA, each clod one of them in turn (default the red-brown mudstone of Fauld's spoil). */
  readonly colors?: readonly (readonly [number, number, number, number])[];
  /**
   * The ground's colour at (x, z), linear RGB, read where each cell's spoil left the ground (the source's `launch`, else
   * the cell's centre): the clods are the ground they were thrown from. Given, it replaces `colors`.
   */
  readonly color?: (x: number, z: number) => readonly number[];
  /**
   * The ground the clods came from, each a linear RGB colour and its share (any positive weights), such as the beds a
   * crater cut through by the volume dug from each (`strataShares` of @margoengine/terrain/ground-change): every clod
   * takes one of them by a hash, in proportion to its share, so the spoil shows each bed's clods. Given, it replaces
   * `color` and `colors`.
   */
  readonly sources?: readonly { readonly color: readonly number[]; readonly share: number }[];
  /** How much each clod's brightness varies about its colour, 0 to 1 (default 0.15). */
  readonly tone?: number;
  /** The layout seed, a whole number (default 1). */
  readonly seed?: number;
  /**
   * The viewer's position, [x, y, z] m. Given, the clods are drawn by their size on screen: every clod at least
   * `detail` of its distance across, down to the smallest the field holds, so the small ones fill the ground near the
   * camera and only the largest are drawn far out. Left out, by size alone: the largest down to the size the target
   * holds. Either way each size is drawn at the field's own count wherever it is drawn, never thinned.
   */
  readonly camera?: readonly [number, number, number];
  /**
   * The loose clods' angle of repose, radians in (0, pi/2), such as wet clay's (`LOW_SPEED_GROUNDS.wetClay.repose` of
   * @margoengine/physics/crater). Given, a clod placed where the ground (`height`, by central differences over half a
   * metre) is steeper rolls down it in metre steps, at most 32, to where it is not: the field's cells, as `settleSpoil`
   * settles them, are coarser than a crater's bench risers. Left out, clods lie where they are placed.
   */
  readonly repose?: number;
  /**
   * With a `camera`, the radius across the ground about it, m, inside which no clod's body lies (default 0): one placed
   * there is moved out along the line from the camera until its edge is at the radius, so none is lost. The ground a
   * camera stands on is clear, as a crew stands where it can, and no clod fills the lens.
   */
  readonly clear?: number;
  /**
   * Which fragments land shattered, as heaps of their debris rather than clods (`spoilHeaps` gives the heaps): those
   * are not drawn. Left out, every fragment is drawn as clods.
   */
  readonly shatter?: SpoilShatter;
}

/**
 * Which of a spoil field's fragments land shattered: as a heap of their debris (`spoilHeaps`), not as the clods
 * `drawSpoil` draws. Each cell and size bin is judged by its fragments' mean size and their strike speed, sqrt(g d)
 * for the range d from where the cell's spoil left the ground (the field's `launch`) at 45 degrees; a cell with no
 * launch point lands whole.
 */
export interface SpoilShatter {
  /**
   * Whether a fragment `size` m across striking at `speed` m/s lands as a heap, such as
   * `(size, speed) => largestRemnant(size, speed) < 0.125` (@margoengine/physics/crater: its largest piece smaller
   * than the eighth `drawSpoil`'s halved clods stand for).
   */
  readonly shatters: (size: number, speed: number) => boolean;
  /** Gravity, m/s^2, above 0. Default 9.80665. */
  readonly gravity?: number;
  /**
   * The smallest heap, m^3: shattered fragments of less (by their mean size) stay clods, the size of their debris.
   * Default 1.
   */
  readonly least?: number;
}

/** A heap of shattered spoil (`spoilHeaps`): where it lies and its volume, for `GroundChange`'s heaps event. */
export interface SpoilHeapAt {
  readonly center: readonly [number, number];
  readonly volume: number;
}

/** Per cell and bin (at i * bins + k), 1 where the field's fragments land as heaps under `shatter`. */
function shattered(source: SpoilScatterSource, shatter: SpoilShatter | undefined): Uint8Array {
  const bins = source.sizes.length - 1,
    cells = source.columns * source.rows,
    out = new Uint8Array(cells * bins);
  if (!shatter) return out;
  const g = shatter.gravity ?? 9.80665,
    least = shatter.least ?? 1;
  if (
    typeof shatter.shatters !== 'function' ||
    !(g > 0 && Number.isFinite(g)) ||
    !(least >= 0 && Number.isFinite(least))
  )
    throw new RangeError(
      'drawSpoil: shatter needs a shatters function, a gravity above 0 and a least volume of 0 or more.',
    );
  for (let i = 0; i < cells; i++) {
    const lx = source.launch?.[2 * i],
      lz = source.launch?.[2 * i + 1];
    if (!Number.isFinite(lx) || !Number.isFinite(lz)) continue;
    const c = i % source.columns,
      r = (i - c) / source.columns,
      range = Math.hypot(
        source.origin[0] + (c + 0.5) * source.cell - lx!,
        source.origin[1] + (r + 0.5) * source.cell - lz!,
      ),
      speed = Math.sqrt(g * range);
    for (let k = 0; k < bins; k++) {
      if (!(source.counts[i * bins + k]! > 0)) continue;
      const size = Math.sqrt(source.sizes[k]! * source.sizes[k + 1]!);
      if ((Math.PI / 6) * size * size * size >= least && shatter.shatters(size, speed)) out[i * bins + k] = 1;
    }
  }
  return out;
}

/**
 * About a cell's centre with a tent two cells wide, mirrored back from a neighbour holding no spoil: the offset [u, v]
 * in cells from the cell's minimum corner.
 */
function tent(holds: (c: number, r: number) => boolean, c: number, r: number, h: number): [number, number] {
  let u = hash(h * 5 + 1) + hash(Math.imul(h, 0x27d4eb2d) + 11) - 0.5,
    v = hash(h * 5 + 2) + hash(Math.imul(h, 0x27d4eb2d) + 13) - 0.5;
  if (!holds(c + Math.floor(u), r + Math.floor(v))) {
    if (!holds(c + Math.floor(u), r)) u = u < 0 ? -u : u > 1 ? 2 - u : u;
    if (!holds(c, r + Math.floor(v))) v = v < 0 ? -v : v > 1 ? 2 - v : v;
    if (!holds(c + Math.floor(u), r + Math.floor(v))) {
      u = u < 0 ? -u : u > 1 ? 2 - u : u;
      v = v < 0 ? -v : v > 1 ? 2 - v : v;
    }
  }
  return [u, v];
}

/** Whether each cell of a spoil field holds any fragment. */
function heldCells(source: SpoilScatterSource): (c: number, r: number) => boolean {
  const bins = source.sizes.length - 1,
    cells = source.columns * source.rows,
    held = new Uint8Array(cells);
  for (let i = 0; i < cells; i++)
    for (let k = 0; k < bins; k++)
      if (source.counts[i * bins + k]! > 0) {
        held[i] = 1;
        break;
      }
  return (c, r) => c >= 0 && c < source.columns && r >= 0 && r < source.rows && held[c + r * source.columns] === 1;
}

/**
 * The heaps a crater's shattered spoil lies in (`shatter`, as `drawSpoil` takes it): each fragment the field lands in a
 * cell and bin that shatters, at a size even in its logarithm across the bin and a place about the cell's centre with
 * the clods' tent, its volume pi l^3 / 6. Give them to `GroundChange` as a heaps event (@margoengine/terrain) and the
 * same `shatter` to `drawSpoil`, which then leaves them out. Deterministic in its seed.
 * @throws RangeError for a source of the wrong shape or a `shatter` out of range.
 */
export function spoilHeaps(source: SpoilScatterSource, shatter: SpoilShatter, seed = 1): SpoilHeapAt[] {
  const bins = source.sizes.length - 1,
    cells = source.columns * source.rows;
  if (!(bins >= 1 && source.counts.length === cells * bins && source.cell > 0))
    throw new RangeError(
      'spoilHeaps: pass a spoil field of counts per cell and bin (ejectaSpoil of @margoengine/physics/crater).',
    );
  const heaped = shattered(source, shatter),
    holds = heldCells(source),
    out: SpoilHeapAt[] = [];
  for (let i = 0; i < cells; i++)
    for (let k = 0; k < bins; k++) {
      if (!heaped[i * bins + k]) continue;
      const c = i % source.columns,
        r = (i - c) / source.columns,
        // Salted apart from the clods' draws, rounded by a hash so the expected number holds over the field.
        key = (Math.imul(i, 64) + k) ^ Math.imul(seed ^ 0x5bd1e995, 0x9e3779b9),
        count = Math.floor(source.counts[i * bins + k]! + hash(key));
      for (let j = 0; j < count; j++) {
        const h = Math.imul(key, 0x85ebca6b) + j,
          size = source.sizes[k]! * (source.sizes[k + 1]! / source.sizes[k]!) ** hash(h * 5 + 3),
          [u, v] = tent(holds, c, r, h);
        out.push({
          center: [source.origin[0] + (c + u) * source.cell, source.origin[1] + (r + v) * source.cell],
          volume: (Math.PI / 6) * size * size * size,
        });
      }
    }
  return out;
}

/**
 * What {@link drawSpoil} drew: clods, the smallest size it reached, m, the share of the spoil's clods drawn, and
 * `detail`, the smallest clod drawn over its distance from the camera (with no camera, the smallest size drawn, m; 0
 * when every clod is drawn).
 */
export interface SpoilScatterResult {
  readonly drawn: number;
  readonly smallest: number;
  readonly share: number;
  readonly detail: number;
  /**
   * The share of each cell's ground (at c + r * columns, as the source's grid) the clods left undrawn cover, 0 to 1: a
   * Poisson scatter of discs leaves a point bare with the chance exp(-A), A the discs' projected area per area, so the
   * cover is 1 - exp(-A) with A from the expected clods under the cell's cut (at its centre) and their mean size squared.
   * For a ground layer (`GroundChange.setRubble` of @margoengine/terrain/ground-change) to draw them as rubble.
   */
  readonly ground: Float32Array;
}

/**
 * Draws a crater's spoil into `target` as clods: each fragment breaks on landing into 1 / breakup^3 clods of `breakup`
 * its size, scattered about its cell's centre with a tent two cells wide into the neighbours that hold spoil too (so
 * their clods blend and no cell edge shows, and none is drawn where the field holds none), turned and half buried. When the target cannot hold them all, a clod is drawn when
 * it is at least `detail` of its distance from the `camera` across (by its size alone with no camera), `detail` the
 * smallest that fits the target: every size the field holds is drawn at its own count where it passes, so the drawn
 * mass per area is the field's down to the cut, which falls with distance. Deterministic in its seed.
 * @throws RangeError for an option out of range or a source of the wrong shape.
 */
export function drawSpoil(
  target: DebrisInstanceTarget,
  source: SpoilScatterSource,
  options: SpoilScatterOptions = {},
): SpoilScatterResult {
  const height = options.height ?? (() => 0),
    breakup = options.breakup ?? 0.5,
    bury = options.bury ?? 0.35,
    meshSize = options.meshSize ?? 1,
    colors = options.colors ?? [[0.36, 0.2, 0.14, 1]],
    tone = options.tone ?? 0.15,
    color = options.color,
    seed = options.seed ?? 1,
    bins = source.sizes.length - 1,
    cells = source.columns * source.rows;
  if (
    !(breakup >= 0.1 && breakup <= 1) ||
    !(bury >= 0 && bury <= 1) ||
    !(meshSize > 0) ||
    !colors.length ||
    !(tone >= 0 && tone <= 1)
  )
    throw new RangeError(
      'drawSpoil: breakup 0.1 to 1, bury 0 to 1, tone 0 to 1, meshSize above 0 and one colour or more; pass them so.',
    );
  if (!(bins >= 1 && source.counts.length === cells * bins && source.cell > 0))
    throw new RangeError(
      'drawSpoil: pass a spoil field of counts per cell and bin (ejectaSpoil of @margoengine/physics/crater).',
    );
  const sources = options.sources;
  let sourceTotal = 0;
  if (sources !== undefined) {
    if (!Array.isArray(sources) || !sources.length)
      throw new RangeError('drawSpoil: sources is one { color, share } or more; pass them or leave it out.');
    for (const src of sources) {
      if (
        !(
          src &&
          src.share >= 0 &&
          Number.isFinite(src.share) &&
          src.color?.length >= 3 &&
          [0, 1, 2].every((j) => Number.isFinite(src.color[j]))
        )
      )
        throw new RangeError('drawSpoil: each source is a { color: [r, g, b], share: 0 or more }; pass them so.');
      sourceTotal += src.share;
    }
    if (!(sourceTotal > 0)) throw new RangeError('drawSpoil: the sources share nothing; give one a share above 0.');
  }
  const camera = options.camera;
  if (camera && !(camera.length === 3 && camera.every(Number.isFinite)))
    throw new RangeError('drawSpoil: camera is a finite [x, y, z]; pass one or leave it out.');
  const repose = options.repose;
  if (repose !== undefined && !(repose > 0 && repose < Math.PI / 2))
    throw new RangeError("drawSpoil: repose is an angle in (0, pi/2) radians; pass the ground's or leave it out.");
  const clear = options.clear ?? 0;
  if (!(clear >= 0 && Number.isFinite(clear)))
    throw new RangeError('drawSpoil: clear is a radius of 0 or more m about the camera; pass one or leave it out.');
  // Fragments that land as heaps (`shatter`, `spoilHeaps`) are not drawn.
  const heaped = shattered(source, options.shatter);
  const steepest = repose === undefined ? Infinity : Math.tan(repose),
    // Where a clod placed at (x, z) comes to rest: down the ground's slope in metre steps while it is steeper than repose.
    rest = (x: number, z: number): [number, number] => {
      if (steepest === Infinity) return [x, z];
      let px = x,
        pz = z;
      for (let step = 0; step < 32; step++) {
        const gx = height(px + 0.25, pz) - height(px - 0.25, pz),
          gz = height(px, pz + 0.25) - height(px, pz - 0.25),
          slope = Math.hypot(gx, gz) / 0.5;
        if (!(slope > steepest)) break;
        px -= gx / (slope * 0.5);
        pz -= gz / (slope * 0.5);
      }
      return [px, pz];
    };
  // Each bin's clods are even in the logarithm of their size between its broken edges, so the share of them at least c
  // across is ln(b / c) / ln(b / a), clamped.
  const pieces = 1 / (breakup * breakup * breakup),
    above = (k: number, c: number): number => {
      const a = breakup * source.sizes[k]!,
        b = breakup * source.sizes[k + 1]!;
      return c <= a ? 1 : c >= b ? 0 : Math.log(b / c) / Math.log(b / a);
    },
    // Distance to the camera (1 with none, so the cut is a size), never under a centimetre.
    distance = (x: number, z: number): number =>
      camera ? Math.max(0.01, Math.hypot(x - camera[0], height(x, z) - camera[1], z - camera[2])) : 1,
    // The cut in each cell, estimated at the centres of its four quarters, for the detail that fits the target.
    quarters: number[][] = [],
    filled: number[] = [];
  let wanted = 0;
  for (let i = 0; i < cells; i++) {
    let any = 0;
    for (let k = 0; k < bins; k++) if (!heaped[i * bins + k]) any += source.counts[i * bins + k]!;
    if (!(any > 0)) continue;
    wanted += any * pieces;
    const c = i % source.columns,
      r = (i - c) / source.columns;
    filled.push(i);
    quarters.push(
      [0.25, 0.75].flatMap((u) =>
        [0.25, 0.75].map((v) =>
          distance(source.origin[0] + (c + u) * source.cell, source.origin[1] + (r + v) * source.cell),
        ),
      ),
    );
  }
  const expectedAt = (detail: number): number => {
    let total = 0;
    for (let f = 0; f < filled.length; f++) {
      const i = filled[f]!,
        d = quarters[f]!;
      for (let k = 0; k < bins; k++) {
        const n = heaped[i * bins + k] ? 0 : source.counts[i * bins + k]!;
        if (n > 0)
          total +=
            n *
            pieces *
            0.25 *
            (above(k, detail * d[0]!) + above(k, detail * d[1]!) + above(k, detail * d[2]!) + above(k, detail * d[3]!));
      }
    }
    return total;
  };
  // Room for the rounding of each cell's count and the estimate's error over each cell.
  const room = Math.floor(0.9 * target.capacity);
  let detail = 0;
  if (wanted > room) {
    let lo = Math.log(1e-9),
      hi = Math.log(1e9);
    for (let it = 0; it < 60; it++) {
      const mid = 0.5 * (lo + hi);
      if (expectedAt(Math.exp(mid)) > room) lo = mid;
      else hi = mid;
    }
    detail = Math.exp(hi);
  }
  const matrix = new Float32Array(16),
    tint = [0, 0, 0, 1],
    // Whether a cell holds any spoil (none past the field).
    holds = heldCells(source);
  let n = 0,
    smallest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < cells && n < target.capacity; i++) {
    const c = i % source.columns,
      r = (i - c) / source.columns,
      x0 = source.origin[0] + c * source.cell,
      z0 = source.origin[1] + r * source.cell,
      // The cell's nearest point to the camera, across the ground: no clod in the cell is nearer, so none smaller than
      // detail times this distance is drawn.
      near = camera
        ? Math.max(
            0.01,
            Math.hypot(
              Math.max(x0 - camera[0], 0, camera[0] - x0 - source.cell),
              Math.max(z0 - camera[2], 0, camera[2] - z0 - source.cell),
            ),
          )
        : 1,
      floor = detail * near,
      lx = source.launch?.[2 * i],
      lz = source.launch?.[2 * i + 1];
    let ground: readonly number[] | null = null;
    for (let k = bins - 1; k >= 0 && n < target.capacity; k--) {
      if (heaped[i * bins + k]) continue;
      const share = above(k, floor),
        expected = source.counts[i * bins + k]! * pieces * share;
      if (!(expected > 0)) continue;
      ground ??= sources
        ? null
        : color
          ? color(
              Number.isFinite(lx) ? lx! : x0 + 0.5 * source.cell,
              Number.isFinite(lz) ? lz! : z0 + 0.5 * source.cell,
            )
          : null;
      // Rounded by a hash of the cell and bin, so the expected number holds over the field; sizes even in their
      // logarithm from the floor (or the bin's low edge) to its high edge.
      const key = (Math.imul(i, 64) + k) ^ Math.imul(seed, 0x9e3779b9),
        count = Math.floor(expected + hash(key)),
        low = Math.max(breakup * source.sizes[k]!, Math.min(floor, breakup * source.sizes[k + 1]!)),
        high = breakup * source.sizes[k + 1]!;
      for (let j = 0; j < count && n < target.capacity; j++) {
        // About the cell's centre with a tent two cells wide (the sum of two uniform draws): the field's count is the
        // landings over the cell, their density continuous across it, so each cell's clods blend into its
        // neighbours' and a cell holding three times its neighbour's draws no edge where they meet. A neighbour
        // holding none (a steep wall the spoil slid off, or past the field) takes none: the clod is mirrored back.
        const h = Math.imul(key, 0x85ebca6b) + j,
          size = low * (high / low) ** hash(h * 5 + 3);
        const [u, v] = tent(holds, c, r, h);
        let [x, z] = rest(x0 + u * source.cell, z0 + v * source.cell);
        // Out of the camera's standing ground: its edge at the clear radius, along the line from the camera.
        if (camera && clear > 0) {
          const dx = x - camera[0],
            dz = z - camera[2],
            d = Math.hypot(dx, dz),
            reach = clear + 0.5 * size;
          if (d < reach) {
            const a = d > 1e-6 ? Math.atan2(dz, dx) : 2 * Math.PI * hash(h * 5 + 6);
            x = camera[0] + reach * Math.cos(a);
            z = camera[2] + reach * Math.sin(a);
          }
        }
        // Too small for its own distance (the cell's cut is its nearest point's): left to the ground.
        if (size < detail * distance(x, z)) continue;
        const turn = 2 * Math.PI * hash(h * 5 + 4),
          s = size / meshSize,
          cs = Math.cos(turn),
          sn = Math.sin(turn);
        matrix.fill(0);
        matrix[0] = s * cs;
        matrix[2] = -s * sn;
        matrix[5] = s;
        matrix[8] = s * sn;
        matrix[10] = s * cs;
        matrix[12] = x;
        matrix[13] = height(x, z) - bury * size;
        matrix[14] = z;
        matrix[15] = 1;
        target.setMatrixAt(n, matrix);
        if (sources) {
          // One of the sources by its share, picked by the clod's own hash.
          let pick = hash(h * 5 + 7) * sourceTotal,
            from = sources[sources.length - 1]!;
          for (const src of sources)
            if ((pick -= src.share) < 0) {
              from = src;
              break;
            }
          const shade = 1 + tone * (2 * hash(h * 5 + 5) - 1);
          tint[0] = from.color[0]! * shade;
          tint[1] = from.color[1]! * shade;
          tint[2] = from.color[2]! * shade;
          target.setColorAt?.(n, tint);
        } else if (ground) {
          const shade = 1 + tone * (2 * hash(h * 5 + 5) - 1);
          tint[0] = ground[0]! * shade;
          tint[1] = ground[1]! * shade;
          tint[2] = ground[2]! * shade;
          target.setColorAt?.(n, tint);
        } else target.setColorAt?.(n, colors[n % colors.length]!);
        smallest = Math.min(smallest, size);
        n++;
      }
    }
  }
  target.count = n;
  // The cover of the clods left to the ground: in each cell, those of each bin under the cut at its centre, their
  // projected area pi l^2 / 4 at the mean l^2 of sizes even in their logarithm from the bin's low edge to the cut.
  const ground = new Float32Array(cells),
    cellArea = source.cell * source.cell;
  for (let f = 0; f < filled.length; f++) {
    const i = filled[f]!,
      c = i % source.columns,
      r = (i - c) / source.columns,
      cut = detail * distance(source.origin[0] + (c + 0.5) * source.cell, source.origin[1] + (r + 0.5) * source.cell);
    let projected = 0;
    for (let k = 0; k < bins; k++) {
      const n0 = heaped[i * bins + k] ? 0 : source.counts[i * bins + k]!,
        a = breakup * source.sizes[k]!,
        top = Math.min(breakup * source.sizes[k + 1]!, cut);
      if (!(n0 > 0) || !(top > a)) continue;
      const below = 1 - above(k, top),
        squared = (top * top - a * a) / (2 * Math.log(top / a));
      projected += n0 * pieces * below * (Math.PI / 4) * squared;
    }
    ground[i] = 1 - Math.exp(-projected / cellArea);
  }
  return {
    ground,
    drawn: n,
    smallest: Number.isFinite(smallest) ? smallest : 0,
    share: wanted > 0 && detail > 0 ? expectedAt(detail) / wanted : 1,
    detail,
  };
}
