// @margoengine/physics/ballistics/kernel: the flight step of `stepFlight` for a whole list of shots in Rust and Wasm
// (BREAK-04 point 6), two shots to a SIMD pair and the list split across 1, 2 or 4 participants. Every shot keeps the
// bits `stepFlight` gives it (tests/coupling/ballistics-kernel.test.js); the kernel is
// packages/physics/ballistics-kernel, loaded only when this entry is.
import { MargoError } from '@margoengine/math/errors';
import { createNativePhasePool, type NativePhasePool } from '../native-phase-pool.js';
import { MAX_MEMORY_PAGES } from '../world/memory.js';
import type { DragLaw } from './drag.js';
import { ballisticsError } from './errors.js';
import { FLIGHT_WORDS, type FlightModel } from './flight.js';

type Vec3 = readonly [number, number, number];

const JOB = 16;
const CONTROL = 64;
const WORK = 256;
const PAGE = 65_536;
const MODEL_WORDS = 36;
const WORK_WORDS = 4;
const GRID_WORDS = 13;
const INVALID_JOB = 0xffff_ffff;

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
    close,
    [Symbol.dispose]: close,
  };
}
