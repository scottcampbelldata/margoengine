// Voronoi fracture off the main thread: the cells are cut on a helper thread (./thread.ts, built as
// breakable-thread.js) and their render geometries built here from the arrays it posts back, the same bits as
// voronoiFractureParts gives.
import { Geometry } from '@margoengine/core';
import type { Vec3 } from '../math.js';
import { breakableInput } from './errors.js';
import {
  checkFractureInput,
  voronoiFractureParts,
  type BreakablePolyhedron,
  type VoronoiFractureResult,
} from './polyhedron.js';
import type { FractureReply, FractureRequest, ThreadGeometry } from './thread.js';

/** How a fracture is run off the main thread. */
export interface BreakableWorkerOptions {
  /** Stops the fracture: its worker is ended and the promise rejects with the signal's reason. Default none. */
  signal?: AbortSignal;
  /**
   * What happens when the worker cannot start or fails (no module workers, or `breakable-thread.js` is not served beside
   * the entry): `true` cuts the same cells on the main thread, `false` rejects with a coded `MargoError`. Default `true`.
   */
  fallback?: boolean;
}

interface FractureWorker {
  post(request: FractureRequest): void;
  listen(receive: (reply: FractureReply) => void, fail: (cause: unknown) => void): void;
  end(): void;
}

// ponytail: one worker per fracture, ended when it answers; a shared pool if scenes add hundreds of bodies at once.
async function startWorker(): Promise<FractureWorker> {
  if (typeof Worker === 'function') {
    const worker = new Worker(new URL(/* @vite-ignore */ './breakable-thread.js', import.meta.url), {
      type: 'module',
    });
    return {
      post: (request) => worker.postMessage(request),
      listen: (receive, fail) => {
        worker.onmessage = (event: MessageEvent<FractureReply>) => receive(event.data);
        worker.onerror = fail;
        worker.onmessageerror = fail;
      },
      end: () => worker.terminate(),
    };
  }
  const name = 'node:worker_threads';
  const { Worker: NodeWorker } = (await import(/* @vite-ignore */ /* webpackIgnore: true */ name)) as {
    Worker: new (
      url: URL,
    ) => {
      postMessage(request: FractureRequest): void;
      on(event: string, listener: (value: never) => void): void;
      terminate(): Promise<number>;
    };
  };
  const worker = new NodeWorker(new URL(/* @vite-ignore */ './breakable-thread.js', import.meta.url));
  return {
    post: (request) => worker.postMessage(request),
    listen: (receive, fail) => {
      worker.on('message', receive);
      worker.on('error', fail);
      worker.on('messageerror', fail);
      worker.on('exit', fail);
    },
    end: () => void worker.terminate(),
  };
}

async function askWorker(request: FractureRequest, signal?: AbortSignal): Promise<FractureReply> {
  const worker = await startWorker();
  let abort: (() => void) | undefined;
  try {
    // An abort while the worker was starting had no listener yet.
    signal?.throwIfAborted();
    return await new Promise<FractureReply>((resolve, reject) => {
      abort = () => reject(signal!.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker.listen(resolve, reject);
      worker.post(request);
    });
  } finally {
    if (abort) signal?.removeEventListener('abort', abort);
    worker.end();
  }
}

const build = (made: ThreadGeometry | null): Geometry | null =>
  made && new Geometry(made.positions, made.normals, made.indices);

/**
 * {@link voronoiFractureParts} off the main thread: the convex parts of one body (or one convex polyhedron) are split
 * along the Voronoi diagram of `sites` on a worker, and the promise resolves to the same cells, bonds and work counts,
 * bit for bit. Only the cells' render geometries are built on the calling thread, from the arrays the worker hands over.
 */
export async function voronoiFractureAsync(
  parts: BreakablePolyhedron | readonly BreakablePolyhedron[],
  sites: readonly Vec3[],
  density: number,
  uvScale = 1,
  options: BreakableWorkerOptions = {},
): Promise<VoronoiFractureResult> {
  const { signal, fallback = true } = options;
  signal?.throwIfAborted();
  checkFractureInput(sites, density, uvScale);
  const list = 'vertices' in parts ? [parts] : parts;
  let reply: FractureReply;
  try {
    reply = await askWorker({ parts: list, sites, density, uvScale }, signal);
    if ('error' in reply) throw new Error(reply.error);
  } catch (cause) {
    if (signal?.aborted) throw signal.reason;
    if (fallback) return voronoiFractureParts(list, sites, density, uvScale);
    throw Object.assign(
      breakableInput(
        'The fracture worker could not run: serve breakable-thread.js beside the breakable entry in a runtime with module workers, or leave fallback on to cut on the main thread',
      ),
      { cause },
    );
  }
  const { cells, adjacencies, work } = reply.result;
  return {
    cells: cells.map((cell) => ({
      ...cell,
      geometry: build(cell.geometry)!,
      exteriorGeometry: build(cell.exteriorGeometry),
      interiorGeometry: build(cell.interiorGeometry),
    })),
    adjacencies,
    work,
  };
}
