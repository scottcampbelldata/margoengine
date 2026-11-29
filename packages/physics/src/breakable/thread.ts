// The fracture helper thread of `@margoengine/physics/breakable`: it cuts a body's Voronoi cells off the main thread
// and posts them back as plain data. Started by ./async.ts and never imported.
import type { Vec3 } from '../math.js';
import { fracturePartsWith, type BreakablePolyhedron, type FractureOf } from './polyhedron.js';

/** A cell's render geometry as the arrays a core `Geometry` is built from, in float64 so the build sees the same bits. */
export interface ThreadGeometry {
  positions: Float64Array;
  normals: Float64Array;
  indices: Uint32Array;
}

/** What the main thread asks: the body's convex parts and the fracture's sites, already checked. */
export interface FractureRequest {
  parts: readonly BreakablePolyhedron[];
  sites: readonly Vec3[];
  density: number;
  uvScale: number;
}

/** What the thread answers: the fracture, or the message of what stopped it. */
export type FractureReply = { result: FractureOf<ThreadGeometry> } | { error: string };

function respond({ parts, sites, density, uvScale }: FractureRequest): [FractureReply, ArrayBuffer[]] {
  const buffers: ArrayBuffer[] = [];
  try {
    const result = fracturePartsWith(parts, sites, density, uvScale, (p, n, i): ThreadGeometry => {
      const made = { positions: Float64Array.from(p), normals: Float64Array.from(n), indices: Uint32Array.from(i) };
      buffers.push(made.positions.buffer, made.normals.buffer, made.indices.buffer);
      return made;
    });
    for (const cell of result.cells)
      buffers.push(
        cell.hullPoints.buffer as ArrayBuffer,
        cell.edges.buffer as ArrayBuffer,
        cell.uvs.buffer as ArrayBuffer,
      );
    return [{ result }, buffers];
  } catch (error) {
    return [{ error: error instanceof Error ? error.message : String(error) }, []];
  }
}

const node = (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node;
if (typeof node === 'string') {
  type ParentPort = {
    once(event: 'message', listener: (request: FractureRequest) => void): void;
    postMessage(reply: FractureReply, transfer: ArrayBuffer[]): void;
  };
  const name = 'node:worker_threads';
  void (import(/* @vite-ignore */ /* webpackIgnore: true */ name) as Promise<{ parentPort: ParentPort | null }>).then(
    ({ parentPort }) => parentPort?.once('message', (request) => parentPort.postMessage(...respond(request))),
  );
} else {
  const worker = globalThis as unknown as {
    onmessage: (event: MessageEvent<FractureRequest>) => void;
    postMessage(reply: FractureReply, transfer: ArrayBuffer[]): void;
  };
  worker.onmessage = ({ data }) => worker.postMessage(...respond(data));
}
