import { MargoError } from '@margoengine/math/errors';
import { canShareMemory, STACK_BYTES } from '../world/memory.js';
import type { SolverHost } from '../world/solver.js';

/**
 * f64 words of each packed row: row and mass, force xyz, torque xyz, 3×3 added translation and rotation, then
 * dry inverse inertia in world axes [xx, xy, xz, yy, yz, zz]. Both added matrices are row-major.
 */
export const LOADS_KERNEL_WORDS = 32;

/** The regular row followed by the 3×3 linear/angular cross-inertia block. */
export const LOADS_KERNEL_COUPLED_WORDS = LOADS_KERNEL_WORDS + 9;

export interface LoadsBuilds {
  readonly plain: WebAssembly.Module;
  readonly shared?: WebAssembly.Module;
}

/** f64 words of a hydrostatics input row and of its output row (loads-kernel/src/hydrostatics.rs). */
export const LOADS_HYDRO_INPUT_WORDS = 16;
export const LOADS_HYDRO_OUTPUT_WORDS = 8;

/** f64 words of a drag input row and of its output row (loads-kernel/src/drag.rs). */
export const LOADS_DRAG_INPUT_WORDS = 56;
export const LOADS_DRAG_OUTPUT_WORDS = 16;

/** f64 words of a windage row, read and written in place (loads-kernel/src/wind.rs). */
export const LOADS_WIND_WORDS = 64;

/** f64 words of a radiation-memory row, one a body (loads-kernel/src/radiation.rs). */
export const LOADS_RADIATION_INPUT_WORDS = 28;

export interface LoadsKernel {
  /**
   * The hydrostatics of rows [from, to) of `rows` packed inputs, each written to its own output row: 0 on success,
   * -1 for bad arguments, or the one-based index of a bad row.
   */
  loads_hydrostatics(input: number, output: number, rows: number, from: number, to: number): number;
  /** The drag of rows [from, to) of `rows` packed inputs: 0 on success, -1 for bad arguments, or a refused row + 1. */
  loads_drag(input: number, output: number, rows: number, from: number, to: number): number;
  /**
   * One round of the windage of rows [from, to) of `rows` rows, with the caller's own scratch: 0 on success, -1 for
   * bad arguments. A row the kernel cannot take is marked as left to the TypeScript path.
   */
  loads_wind(input: number, rows: number, from: number, to: number, scratch: number, scratchBytes: number): number;
  /**
   * The radiation memory of rows [from, to) of `rows` bodies: advances each body's words of the history and writes
   * its modes' loads at its words of the output, reading its modes from the table (lengths in f64 words). 0 on
   * success, -1 for bad arguments, or the one-based index of a row that points outside a region.
   */
  loads_radiation(
    input: number,
    rows: number,
    from: number,
    to: number,
    table: number,
    tableWords: number,
    history: number,
    historyWords: number,
    output: number,
    outputWords: number,
  ): number;
  /** One thread's share of a stage's batch (the stage's u32 words in the job): 0 on success. */
  loads_thread_phase(job: number, stage: number, part: number, parts: number): number;
  /** Adds held wrenches into the selected output rows. Success is 0, invalid arguments -1, bad row index + 1. */
  loads_hold(scratch: number, count: number, forceRegion: number, forceRows: number, gravity: number): number;
  /** The same receipt and return codes for six-axis coupled radiation rows. */
  loads_hold_coupled(scratch: number, count: number, forceRegion: number, forceRows: number, gravity: number): number;
  /** Coupled rows with linear axes selected by the layout-1 f32 rigid mobility port. */
  loads_hold_coupled_mobility(
    scratch: number,
    count: number,
    forceRegion: number,
    forceRows: number,
    gravity: number,
    mobility: number,
  ): number;
}

export async function loadLoadsBuilds(signal?: AbortSignal): Promise<LoadsBuilds> {
  signal?.throwIfAborted();
  const [plain, shared] = await Promise.all([
    compile(new URL(/* @vite-ignore */ './loads-kernel.wasm?no-inline', import.meta.url), signal),
    canShareMemory()
      ? compile(new URL(/* @vite-ignore */ './loads-kernel-shared.wasm?no-inline', import.meta.url), signal)
      : undefined,
  ]);
  return { plain, shared };
}

async function compile(url: URL, signal?: AbortSignal): Promise<WebAssembly.Module> {
  try {
    let module: WebAssembly.Module;
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      module = await WebAssembly.compile(await readFile(url, { signal }));
    } else {
      const response = await fetch(url, { signal });
      if (!response.ok)
        throw new MargoError(
          'failed',
          `Loads Wasm request returned HTTP ${response.status}; serve the loads kernel asset.`,
        );
      module =
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/wasm'
          ? await WebAssembly.compileStreaming(response)
          : await WebAssembly.compile(await response.arrayBuffer());
    }
    signal?.throwIfAborted();
    return module;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw Object.assign(
      new MargoError('failed', 'Loads Wasm failed to load; use a SIMD runtime and serve the optional loads kernel.'),
      { cause },
    );
  }
}

/** A worker's stack in the world's memory: its top, 16-byte aligned. */
export function loadsStackTop(host: SolverHost, name: string): number {
  const stack = host.allocate(name, STACK_BYTES + 8, 'u8', 1);
  return Math.floor((stack.byteOffset + stack.byteLength) / 16) * 16;
}

export function bindLoadsKernel(host: SolverHost, builds: LoadsBuilds): LoadsKernel {
  const shared = typeof SharedArrayBuffer !== 'undefined' && host.memory.buffer instanceof SharedArrayBuffer;
  const module = shared ? builds.shared : builds.plain;
  if (!module)
    throw new MargoError(
      'unsupported',
      'The shared loads kernel is unavailable; use the matching shared build or a plain world.',
    );
  const stack = host.allocate('loads-kernel-stack', STACK_BYTES + 8, 'u8', 1);
  const { exports } = new WebAssembly.Instance(module, { env: { memory: host.memory } });
  if (
    !(exports.__stack_pointer instanceof WebAssembly.Global) ||
    typeof exports.loads_hold !== 'function' ||
    typeof exports.loads_hydrostatics !== 'function' ||
    typeof exports.loads_drag !== 'function' ||
    typeof exports.loads_wind !== 'function' ||
    typeof exports.loads_radiation !== 'function' ||
    typeof exports.loads_thread_phase !== 'function' ||
    typeof exports.loads_hold_coupled !== 'function' ||
    typeof exports.loads_hold_coupled_mobility !== 'function'
  )
    throw new MargoError('failed', 'The loads kernel ABI is invalid; rebuild the optional Wasm assets.');
  exports.__stack_pointer.value = Math.floor((stack.byteOffset + stack.byteLength) / 16) * 16;
  return exports as unknown as LoadsKernel;
}
