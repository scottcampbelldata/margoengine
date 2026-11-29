// @margoengine/physics/ballistics/kernel: the flight step of `stepFlight` for a whole list of shots in Rust and Wasm
// (BREAK-04 point 6), two shots to a SIMD pair and the list split across 1, 2 or 4 participants, and the strike laws
// (penetration, the concrete, plate and glance laws) for a whole list of strikes the same way (BREAK-05 point 6). Every
// shot and strike keeps the bits TypeScript gives it (tests/coupling/ballistics-kernel.test.js,
// tests/ballistics-kernel-strikes.test.js); the kernel is packages/physics/ballistics-kernel, loaded only when this
// entry is.
import { MargoError } from '@margoengine/math/errors';
import { createNativePhasePool, type NativePhasePool } from '../native-phase-pool.js';
import { MAX_MEMORY_PAGES } from '../world/memory.js';
import type { DragLaw } from './drag.js';
import { ballisticsError } from './errors.js';
import { FLIGHT_WORDS, type FlightModel, type Shot } from './flight.js';
import {
  type Medium,
  type Penetration,
  type StrikeFidelity,
  ballisticLimit,
  passageTime,
  penetration,
  residualSpeed,
} from './penetration.js';
import { type Plate, plateBallisticLimit, plateResidualSpeed } from './plate.js';
import { type Passage, passage, ricochet } from './ricochet.js';

type Vec3 = readonly [number, number, number];

const JOB = 16;
const CONTROL = 64;
const WORK = 256;
const PAGE = 65_536;
const MODEL_WORDS = 36;
const WORK_WORDS = 4;
const GRID_WORDS = 13;
const INVALID_JOB = 0xffff_ffff;
const STRIKE_IN = 24;
const STRIKE_OUT = 8;
const KINDS: readonly Passage['kind'][] = ['ricochet', 'buried', 'through'];

/** The strike laws the kernel works, each the function of that name in `@margoengine/physics/ballistics`. */
export type StrikeLaw =
  | 'penetration'
  | 'residualSpeed'
  | 'passageTime'
  | 'ballisticLimit'
  | 'plateResidualSpeed'
  | 'plateBallisticLimit'
  | 'ricochet'
  | 'passage';

/** Every {@link StrikeLaw}, in the kernel's order. */
export const STRIKE_LAWS: readonly StrikeLaw[] = [
  'penetration',
  'residualSpeed',
  'passageTime',
  'ballisticLimit',
  'plateResidualSpeed',
  'plateBallisticLimit',
  'ricochet',
  'passage',
];

/**
 * One strike for `BallisticsKernel.strikes`: the law and the arguments its function takes. `penetration(target, shot,
 * speed)`, `residualSpeed(..., speed, thickness)`, `passageTime(..., speed, left)`, `ballisticLimit(..., thickness)`,
 * `plateResidualSpeed(..., speed, thickness)`, `plateBallisticLimit(..., thickness)`, `ricochet(..., speed, angle,
 * gravity, air)` and `passage(..., speed, angle, thickness, gravity)`, with those functions' defaults.
 */
export interface StrikeRequest {
  readonly law: StrikeLaw;
  /** The medium, plate or surface struck. */
  readonly target: Medium;
  readonly shot: Shot;
  /** The striking speed, m/s (every law but the two ballistic limits). */
  readonly speed?: number;
  /** The speed left, m/s (`passageTime`). */
  readonly left?: number;
  /** The thickness, m (the residual speeds, the limits and `passage`). */
  readonly thickness?: number;
  /** The angle below the surface, rad (`ricochet`, `passage`). */
  readonly angle?: number;
  /** The pull into the surface, m/s^2 (`ricochet`, default 9.80665; `passage`, default 0). */
  readonly gravity?: number;
  /** The air's drag while it touches, 1/m (`ricochet`, default 0). */
  readonly air?: number;
  /** Which tier works it (`StrikeFidelity`, default `'high'`), as the law's function takes it. */
  readonly fidelity?: StrikeFidelity;
}

/** What a strike gives: its law's function's result, a speed or time (number), a `Penetration` or a `Passage`. */
export type StrikeResult = number | Penetration | Passage;

/** A strike law's work: its strikes and their law evaluations (glance steps, plate cavity stresses; closed forms 0). */
export interface StrikeLawWork {
  readonly strikes: number;
  readonly evaluations: number;
}

/** Work counts of the last `strikes`: each law's totals, with each participant's share in `workers`, caller first. */
export interface StrikeWorkCounts {
  /** Participants that shared the strikes, the caller included. */
  readonly threads: number;
  readonly laws: Readonly<Record<StrikeLaw, StrikeLawWork>>;
  readonly workers: readonly Readonly<Record<StrikeLaw, StrikeLawWork>>[];
}

// The TypeScript law a strike names: it refuses a strike the kernel refused with that law's own coded error.
function reference(q: StrikeRequest): StrikeResult {
  const { target: t, shot, speed, left, thickness, angle, gravity, air, fidelity } = q;
  switch (q.law) {
    case 'penetration':
      return penetration(t, shot, speed!, fidelity);
    case 'residualSpeed':
      return residualSpeed(t, shot, speed!, thickness!, fidelity);
    case 'passageTime':
      return passageTime(t, shot, speed!, left!, fidelity);
    case 'ballisticLimit':
      return ballisticLimit(t, shot, thickness!, fidelity);
    case 'plateResidualSpeed':
      return plateResidualSpeed(t as Plate, shot, speed!, thickness!);
    case 'plateBallisticLimit':
      return plateBallisticLimit(t as Plate, shot, thickness!);
    case 'ricochet':
      return ricochet(t, shot, speed!, angle!, gravity, air, fidelity);
    case 'passage':
      return passage(t, shot, speed!, angle!, thickness!, gravity, fidelity);
  }
}

// A strike's row: law, the medium (strength, inertia, crater), the shot (mass, diameter, crh), the law's four
// arguments, whether the shot has a crh, then a plate's cavity law and metal, and the tier: 0 high, 1 fast (strike.rs
// `ask`).
function strikeRow(q: StrikeRequest, law: number): number[] {
  const { target: t, shot } = q,
    c = (t as Plate | undefined)?.cavity,
    metal = (t as Plate | undefined)?.metal,
    rate = metal?.rate,
    args =
      law === 0
        ? [q.speed]
        : law === 2
          ? [q.speed, q.left]
          : law === 3 || law === 5
            ? [q.thickness]
            : law === 6
              ? [q.speed, q.angle, q.gravity ?? 9.80665, q.air ?? 0]
              : law === 7
                ? [q.speed, q.angle, q.thickness, q.gravity ?? 0]
                : [q.speed, q.thickness];
  const row: unknown[] = [law, t?.strength, t?.inertia, t?.crater ?? 0, shot?.mass, shot?.diameter, shot?.crh ?? 0];
  for (let i = 0; i < 4; i++) row.push(args[i]);
  row.push(shot?.crh === undefined ? 0 : 1, c ? 1 : 0);
  row.push(c?.statical, c?.front, c?.wave, c?.plastic, c?.elastic, metal?.density, rate ? 1 : 0);
  row.push(rate?.stress, rate?.exponent, rate?.reference, q.fidelity === 'fast' ? 1 : 0);
  return row.map((x) => (typeof x === 'number' ? x : Number.NaN));
}

/** Work one participant (the caller or a helper worker) did in the ballistics kernel. */
export interface BallisticsWorkerWork {
  /** Shots it stepped. */
  readonly shots: number;
  /** Runge-Kutta steps over its shots, each shot's cut parts counted (what `stepFlight` returns, summed). */
  readonly steps: number;
  /** Flight-law rate evaluations: four a Runge-Kutta step. */
  readonly rates: number;
  /** Runge-Kutta steps run two shots to a f64x2 pair, each pair's step counted once. */
  readonly pairedSteps: number;
}

/** Work counts of the last `step`: totals over every participant, with each one's share in `workers`, caller first. */
export interface BallisticsWorkCounts extends BallisticsWorkerWork {
  /** Participants that shared the shots, the caller included. */
  readonly threads: number;
  readonly workers: readonly BallisticsWorkerWork[];
}

/**
 * A wind grid the kernel reads for every model with a wind function, as `BallisticsSolver` reads ATMO-01's: samples of
 * 5 words (velocity first, m/s) along X, then Y, then Z, trilinear between them and the nearest face's outside.
 */
export interface BallisticsKernelWind {
  /** The samples, 5 words each, at least `cells[0] * cells[1] * cells[2]` of them. */
  readonly samples: Float64Array;
  /** Samples along X, Y and Z, whole numbers of 1 or more. */
  readonly cells: Vec3;
  /** Position of the first sample, m. */
  readonly origin: Vec3;
  /** Step between samples, m, above 0. */
  readonly spacing: Vec3;
  /** Added to a shot's position before the grid is read, m (the grid's frame less the shots'). Default [0, 0, 0]. */
  readonly shift?: Vec3;
}

/** The ballistics kernel, from `loadBallisticsKernel`. */
export interface BallisticsKernel {
  /** Participants sharing each step, the caller included. */
  readonly threads: number;
  /**
   * Advances every shot's flight state by `dt` seconds in place, as `stepFlight(models[i], state i, dt)` does, bit for
   * bit: shot i's state is words 8i to 8i + 7 of `states` (`FLIGHT_WORDS` each: position, velocity, time, spin).
   * Returns each shot's Runge-Kutta steps. A model with a wind function reads `wind` in its place (the function must
   * be that grid's, as `BallisticsSolver`'s is); without `wind` such a model is refused.
   */
  step(models: readonly FlightModel[], states: Float64Array, dt: number, wind?: BallisticsKernelWind): Uint32Array;
  /** What the last `step` did, or undefined before the first. */
  workCounts(): BallisticsWorkCounts | undefined;
  /**
   * Works every strike's law, as the function it names does, bit for bit, the list split across the kernel's
   * participants in contiguous ranges. A strike its function refuses is refused with that function's own coded error.
   */
  strikes(requests: readonly StrikeRequest[]): StrikeResult[];
  /** What the last `strikes` did, or undefined before the first. */
  strikeWorkCounts(): StrikeWorkCounts | undefined;
  /** Stops the helper workers; the kernel refuses further steps. */
  close(): void;
  [Symbol.dispose](): void;
}

/** How `loadBallisticsKernel` runs. */
export interface BallisticsKernelOptions {
  /** Participants, the caller included: 1, 2 or 4 (default 1). More than 1 needs shared memory (Node, or an isolated page). */
  readonly threads?: 1 | 2 | 4;
  readonly signal?: AbortSignal;
}

async function loadModule(shared: boolean, signal?: AbortSignal): Promise<WebAssembly.Module> {
  const url = shared
    ? new URL(/* @vite-ignore */ './ballistics-kernel-shared.wasm?no-inline', import.meta.url)
    : new URL(/* @vite-ignore */ './ballistics-kernel.wasm?no-inline', import.meta.url);
  try {
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      return await WebAssembly.compile(await readFile(url, { signal }));
    }
    const response = await fetch(url, { signal });
    if (!response.ok)
      throw ballisticsError(`The ballistics kernel answered HTTP ${response.status}; serve its shipped Wasm asset.`);
    return await WebAssembly.compile(await response.arrayBuffer());
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw Object.assign(
      ballisticsError('The ballistics kernel did not load; run it with Wasm SIMD and its matching Wasm asset.'),
      { cause },
    );
  }
}

/**
 * Loads the ballistics kernel: the flight step for many shots at once, in Rust and Wasm with SIMD, split across
 * `threads` participants, every shot keeping the bits `stepFlight` gives it.
 */
export async function loadBallisticsKernel({
  threads = 1,
  signal,
}: BallisticsKernelOptions = {}): Promise<BallisticsKernel> {
  signal?.throwIfAborted();
  if (threads !== 1 && threads !== 2 && threads !== 4)
    throw ballisticsError(`The ballistics kernel's threads is ${threads}; pass 1, 2 or 4.`);
  const shared = threads > 1;
  const module = await loadModule(shared, signal);
  signal?.throwIfAborted();
  const memory = new WebAssembly.Memory({ initial: threads + 1, maximum: MAX_MEMORY_PAGES, shared });
  const { exports } = new WebAssembly.Instance(module, { env: { memory } });
  const { __stack_pointer: stack, ballistics_thread_phase: phase } = exports;
  if (!(stack instanceof WebAssembly.Global) || typeof phase !== 'function')
    throw ballisticsError('The ballistics kernel has the wrong exports; rebuild it with its build script.', 'state');
  const apply = phase as (job: number, stage: number, part: number, parts: number) => number;
  stack.value = 2 * PAGE;
  let pool: NativePhasePool | undefined;
  if (shared) {
    pool = await createNativePhasePool(threads, {
      subject: 'Ballistics',
      phaseExport: 'ballistics_thread_phase',
      phase: 'flight step',
      signal,
    });
    pool.init({
      memory,
      module,
      job: JOB,
      control: CONTROL,
      stackTops: Array.from({ length: threads - 1 }, (_, i) => (i + 3) * PAGE),
    });
  }
  const dataAt = (threads + 1) * PAGE;
  let closed = false;
  let work: BallisticsWorkCounts | undefined;
  let strikeWork: StrikeWorkCounts | undefined;
  const close = (): void => {
    closed = true;
    pool?.close();
  };
  return {
    threads,
    step(models, states, dt, wind) {
      if (closed) throw ballisticsError('This ballistics kernel is closed; load a new one.', 'state');
      const count = models.length;
      if (!(states instanceof Float64Array && states.length === FLIGHT_WORDS * count))
        throw ballisticsError(
          `The ballistics kernel was given ${count} models and ${states?.length} state words; pass ${FLIGHT_WORDS} words a shot.`,
        );
      if (!(dt > 0 && Number.isFinite(dt))) throw ballisticsError(`The kernel's dt is ${dt}; pass seconds above 0.`);
      const cells = wind?.cells,
        shift = wind?.shift ?? [0, 0, 0];
      if (
        wind &&
        !(
          cells &&
          cells.length === 3 &&
          cells.every((n) => Number.isSafeInteger(n) && n >= 1) &&
          [wind.origin, wind.spacing, shift].every((v) => v?.length === 3 && v.every(Number.isFinite)) &&
          wind.spacing.every((d) => d > 0) &&
          wind.samples instanceof Float64Array &&
          wind.samples.length >= 5 * cells[0] * cells[1] * cells[2]
        )
      )
        throw ballisticsError(
          'The kernel wind grid has whole cells of 1 or more, a finite origin, shift and spacings above 0, and 5 sample words a cell; pass the grid as BallisticsSolver reads it.',
        );
      // The distinct models and tables, each written once.
      const rows = new Map<FlightModel, number>(),
        laws = new Map<DragLaw | Float64Array, number>(),
        list: FlightModel[] = [];
      const index = new Uint32Array(count);
      let words = 0;
      const table = (t: DragLaw | Float64Array | null): void => {
        if (t && !laws.has(t)) {
          laws.set(t, words);
          words += t instanceof Float64Array ? t.length : 2 * t.mach.length;
        }
      };
      for (let i = 0; i < count; i++) {
        const f = models[i]!;
        let row = rows.get(f);
        if (row === undefined) {
          if (f.wind && !wind)
            throw ballisticsError(
              'The ballistics kernel reads a steady wind or a wind grid; pass the grid, or fly a shot with a wind function by stepFlight.',
            );
          rows.set(f, (row = list.length));
          list.push(f);
          table(f.law);
          table(f.bands);
          const s = f.spin;
          if (s) for (const t of [s.lift, s.overturning, s.spinDamping, s.magnus, s.yawDrag]) table(t);
        }
        index[i] = row;
      }
      const modelsAt = dataAt,
        tablesAt = modelsAt + 8 * MODEL_WORDS * list.length,
        indexAt = tablesAt + 8 * words,
        statesAt = indexAt + 8 * Math.ceil(count / 2),
        stepsAt = statesAt + 8 * states.length,
        gridAt = stepsAt + 8 * Math.ceil(count / 2),
        samplesAt = gridAt + 8 * GRID_WORDS,
        end = wind ? samplesAt + 8 * wind.samples.length : gridAt;
      const pages = Math.ceil(end / PAGE);
      if (pages > MAX_MEMORY_PAGES)
        throw ballisticsError('These shots do not fit the kernel memory; step fewer at a time.', 'state');
      if (pages > memory.buffer.byteLength / PAGE) memory.grow(pages - memory.buffer.byteLength / PAGE);
      const buffer = memory.buffer;
      const tables = new Float64Array(buffer, tablesAt, words);
      for (const [t, at] of laws)
        if (t instanceof Float64Array) tables.set(t, at);
        else {
          tables.set(t.mach, at);
          tables.set(t.cd, at + t.mach.length);
        }
      const ref = (t: DragLaw | null): [number, number] => (t ? [laws.get(t)!, t.mach.length] : [0, 0]);
      const out = new Float64Array(buffer, modelsAt, MODEL_WORDS * list.length);
      for (const [n, f] of list.entries()) {
        const st = f.station,
          s = f.spin,
          b = f.bands;
        out.set(
          [
            f.k,
            f.altitude,
            f.seaLevelTemperature,
            ...f.gravity,
            ...f.omega,
            ...f.steady,
            st ? 1 : 0,
            st?.warmer ?? 0,
            st?.pressure ?? 0,
            st?.vapour ?? 0,
            st?.gas ?? 0,
            ...ref(f.law),
            b ? laws.get(b)! : 0,
            b ? b.length / 2 : 0,
            s ? 1 : 0,
            s?.q ?? 0,
            s?.diameter ?? 0,
            s?.axialInertia ?? 0,
            ...ref(s?.lift ?? null),
            ...ref(s?.overturning ?? null),
            ...ref(s?.spinDamping ?? null),
            ...ref(s?.magnus ?? null),
            ...ref(s?.yawDrag ?? null),
            f.wind ? 1 : 0,
          ],
          n * MODEL_WORDS,
        );
      }
      new Uint32Array(buffer, indexAt, count).set(index);
      new Float64Array(buffer, statesAt, states.length).set(states);
      if (wind) {
        new Uint32Array(buffer, gridAt, 2).set([samplesAt, 0]);
        new Float64Array(buffer, gridAt + 8, GRID_WORDS - 1).set([
          ...cells!,
          ...wind.origin,
          ...wind.spacing,
          ...shift,
        ]);
        new Float64Array(buffer, samplesAt, wind.samples.length).set(wind.samples);
      }
      new Uint32Array(buffer, JOB, 8).set([
        modelsAt,
        tablesAt,
        indexAt,
        statesAt,
        stepsAt,
        WORK,
        count,
        wind ? gridAt : 0,
      ]);
      new Float64Array(buffer, JOB + 32, 1)[0] = dt;
      const status = pool ? pool.phase(0, () => apply(JOB, 0, 0, threads)) : apply(JOB, 0, 0, 1);
      if (status === INVALID_JOB)
        throw ballisticsError('The ballistics kernel refused its job; rebuild it with its build script.', 'state');
      if (status !== 0)
        throw ballisticsError(
          `Shot ${status - 1}'s flight step cannot follow its drag (or its state is not finite): pass a smaller dt, and check its state.`,
          'state',
        );
      states.set(new Float64Array(buffer, statesAt, states.length));
      const receipt = new Float64Array(buffer, WORK, WORK_WORDS * threads);
      const workers = Array.from({ length: threads }, (_, part) => {
        const at = part * WORK_WORDS;
        return {
          shots: receipt[at]!,
          steps: receipt[at + 1]!,
          rates: receipt[at + 2]!,
          pairedSteps: receipt[at + 3]!,
        };
      });
      const sum = (key: keyof BallisticsWorkerWork): number => workers.reduce((total, w) => total + w[key], 0);
      work = {
        threads,
        shots: sum('shots'),
        steps: sum('steps'),
        rates: sum('rates'),
        pairedSteps: sum('pairedSteps'),
        workers,
      };
      return new Uint32Array(buffer, stepsAt, count).slice();
    },
    workCounts: () => work,
    strikes(requests) {
      if (closed) throw ballisticsError('This ballistics kernel is closed; load a new one.', 'state');
      const count = requests.length,
        inputAt = dataAt,
        outputAt = inputAt + 8 * STRIKE_IN * count,
        pages = Math.ceil((outputAt + 8 * STRIKE_OUT * count) / PAGE);
      if (pages > MAX_MEMORY_PAGES)
        throw ballisticsError('These strikes do not fit the kernel memory; work fewer at a time.', 'state');
      if (pages > memory.buffer.byteLength / PAGE) memory.grow(pages - memory.buffer.byteLength / PAGE);
      const buffer = memory.buffer,
        input = new Float64Array(buffer, inputAt, STRIKE_IN * count),
        laws = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        const q = requests[i]!,
          law = STRIKE_LAWS.indexOf(q?.law);
        if (law < 0) throw ballisticsError(`Strike ${i}'s law is ${q?.law}; pass one of ${STRIKE_LAWS.join(', ')}.`);
        if (q.fidelity !== undefined && q.fidelity !== 'high' && q.fidelity !== 'fast')
          throw ballisticsError(`A strike's fidelity is ${String(q.fidelity)}; pass 'high' or 'fast'.`);
        laws[i] = law;
        input.set(strikeRow(q, law), i * STRIKE_IN);
      }
      new Uint32Array(buffer, JOB, 4).set([inputAt, outputAt, WORK, count]);
      const status = pool ? pool.phase(1, () => apply(JOB, 1, 0, threads)) : apply(JOB, 1, 0, 1);
      if (status === INVALID_JOB)
        throw ballisticsError('The ballistics kernel refused its job; rebuild it with its build script.', 'state');
      if (status !== 0) {
        reference(requests[status - 1]!);
        throw ballisticsError(
          `Strike ${status - 1} did not end in the kernel though TypeScript works it; this is a bug, please report it.`,
          'state',
        );
      }
      const output = new Float64Array(buffer, outputAt, STRIKE_OUT * count),
        receipt = new Float64Array(buffer, WORK, 2 * STRIKE_LAWS.length * threads),
        share = (part: number) =>
          Object.fromEntries(
            STRIKE_LAWS.map((name, l) => {
              const at = (part * STRIKE_LAWS.length + l) * 2;
              return [name, { strikes: receipt[at]!, evaluations: receipt[at + 1]! }];
            }),
          ) as Record<StrikeLaw, StrikeLawWork>,
        workers = Array.from({ length: threads }, (_, part) => share(part)),
        total = (name: StrikeLaw, key: keyof StrikeLawWork) => workers.reduce((n, w) => n + w[name][key], 0);
      strikeWork = {
        threads,
        laws: Object.fromEntries(
          STRIKE_LAWS.map((name) => [
            name,
            { strikes: total(name, 'strikes'), evaluations: total(name, 'evaluations') },
          ]),
        ) as Record<StrikeLaw, StrikeLawWork>,
        workers,
      };
      return Array.from(laws, (law, i): StrikeResult => {
        const o = i * STRIKE_OUT;
        if (law === 0) return { depth: output[o]!, time: output[o + 1]! };
        if (law < 6) return output[o]!;
        return {
          kind: KINDS[output[o]!]!,
          speed: output[o + 1]!,
          angle: output[o + 2]!,
          depth: output[o + 3]!,
          travel: output[o + 4]!,
          time: output[o + 5]!,
          steps: output[o + 6]!,
        };
      });
    },
    strikeWorkCounts: () => strikeWork,
    close,
    [Symbol.dispose]: close,
  };
}
