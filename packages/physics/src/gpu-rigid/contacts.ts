import { MargoError, type MargoErrorCode } from '@margoengine/math/errors';
import type { Vec3 } from '../math.js';
import { DYNAMIC_BASE, MAX_MEMORY_PAGES } from '../world/memory.js';

const PAGE = 65_536;
export const BODY_WORDS = 8;
const WORD_BYTES = Float64Array.BYTES_PER_ELEMENT;

interface ContactExports {
  readonly __stack_pointer: WebAssembly.Global;
  gpu_rigid_pairs(
    input: number,
    bodyCount: number,
    pairs: number,
    pairCount: number,
    restitution: number,
    trial: number,
    receipt: number,
  ): number;
  gpu_rigid_plane(
    input: number,
    axis: number,
    normalSign: number,
    planeCoordinate: number,
    dt: number,
    restitution: number,
    output: number,
  ): number;
  gpu_rigid_settle(
    input: number,
    bodyCount: number,
    pairs: number,
    pairCount: number,
    settings: number,
    trial: number,
    receipt: number,
  ): number;
}

/** Accepted sphere velocities and the native work of one ordered contact pass. */
export interface RigidSphereContactResult {
  readonly velocities: Float64Array<ArrayBuffer>;
  readonly testedPairs: number;
  readonly appliedImpulses: number;
}

/** Motion of one sphere during a constant-velocity substep with an axis-aligned plane. */
export interface RigidSpherePlaneResult {
  readonly position: Vec3;
  readonly velocity: Vec3;
  /** Seconds from the start of the substep to contact, or null for a free substep. */
  readonly hitTime: number | null;
  /** Signed impulse on the plane along the affected axis in N s. */
  readonly wallImpulse: number;
}

/** Stateless frictionless contact operations with caller-owned inputs. */
export interface RigidSphereContactResponse {
  /** Apply closing normal impulses in candidate order. Restitution defaults to 0. */
  resolve(
    spheres: Float32Array,
    velocities: Float64Array,
    masses: Float64Array,
    candidatePairs: Uint32Array,
    restitution?: number,
  ): RigidSphereContactResult;
  /** Sweep [x,y,z,radius,vx,vy,vz,mass] against a plane facing normalSign along axis. Restitution defaults to 0. */
  sweepPlane(
    body: Float64Array,
    axis: 0 | 1 | 2,
    normalSign: -1 | 1,
    planeCoordinate: number,
    dt: number,
    restitution?: number,
  ): RigidSpherePlaneResult;
}

export function contactError(message: string, code: MargoErrorCode = 'state', cause?: unknown): MargoError {
  return Object.assign(new MargoError(code, message + ' See https://margoengine.com/errors#gpu-rigid'), { cause });
}

function checkRestitution(value: number): void {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    throw contactError('Set contact restitution to a number from 0 to 1.');
}

function checkStatus(status: number): void {
  switch (status) {
    case 0:
      return;
    case 1:
      throw contactError(
        'Pass finite sphere and plane data with positive mass, radius and step length, valid pair indices and restitution from 0 to 1.',
      );
    case 2:
      throw contactError(
        'Separate coincident sphere centres before resolving their contact so a normal can be computed.',
      );
    case 3:
      throw contactError('Put the sphere on or above the plane along its normal before sweeping this substep.');
    case 4:
      throw contactError(
        'Use a nearer local origin, smaller velocities or better-scaled masses so the contact result is finite.',
      );
    default:
      throw contactError('Serve the matching native sphere-contact Wasm asset and load it again.', 'failed');
  }
}

async function loadModule(signal?: AbortSignal): Promise<WebAssembly.Module> {
  const url = new URL(/* @vite-ignore */ './gpu-rigid-kernel.wasm?no-inline', import.meta.url);
  if (url.protocol === 'file:') {
    url.search = '';
    const fs = 'node:fs/promises';
    const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
    return WebAssembly.compile(await readFile(url, { signal }));
  }
  const response = await fetch(url, { signal });
  if (!response.ok)
    throw contactError(
      `Sphere-contact kernel HTTP ${response.status}. Serve gpu-rigid-kernel.wasm beside the entry.`,
      'failed',
    );
  return WebAssembly.compile(await response.arrayBuffer());
}

export function ensureCapacity(memory: WebAssembly.Memory, end: number): void {
  if (!Number.isSafeInteger(end) || end >= MAX_MEMORY_PAGES * PAGE)
    throw contactError('Reduce the contact batch so its input, candidate pairs and result fit Wasm memory.');
  const pages = Math.ceil((end - memory.buffer.byteLength) / PAGE);
  if (pages <= 0) return;
  try {
    memory.grow(pages);
  } catch (cause) {
    throw contactError('Reduce the contact batch so the Wasm scratch memory can be allocated.', 'failed', cause);
  }
}

export async function loadGpuRigidKernel(signal?: AbortSignal): Promise<{
  memory: WebAssembly.Memory;
  kernel: ContactExports;
}> {
  signal?.throwIfAborted();
  let memory: WebAssembly.Memory;
  let kernel: ContactExports;
  try {
    const module = await loadModule(signal);
    signal?.throwIfAborted();
    memory = new WebAssembly.Memory({ initial: DYNAMIC_BASE / PAGE, maximum: MAX_MEMORY_PAGES });
    kernel = new WebAssembly.Instance(module, { env: { memory } }).exports as unknown as ContactExports;
    if (
      !(kernel.__stack_pointer instanceof WebAssembly.Global) ||
      typeof kernel.gpu_rigid_pairs !== 'function' ||
      typeof kernel.gpu_rigid_plane !== 'function' ||
      typeof kernel.gpu_rigid_settle !== 'function'
    ) {
      throw contactError('Rebuild and serve the sphere-contact Wasm paired with this package version.', 'failed');
    }
    // The stack grows down into the reserved page. Mutable scratch starts above it.
    kernel.__stack_pointer.value = DYNAMIC_BASE;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof MargoError) throw cause;
    throw contactError('Use Wasm SIMD and serve the matching sphere-contact kernel asset.', 'failed', cause);
  }
  return { memory, kernel };
}

/** Load the optional native sphere-contact operations. The module owns private scratch memory. */
export async function loadGpuRigidContactResponse(
  options: { signal?: AbortSignal } = {},
): Promise<RigidSphereContactResponse> {
  const { memory, kernel } = await loadGpuRigidKernel(options.signal);
  return {
    resolve(spheres, velocities, masses, candidatePairs, restitution = 0) {
      checkRestitution(restitution);
      if (
        !(spheres instanceof Float32Array) ||
        !(velocities instanceof Float64Array) ||
        !(masses instanceof Float64Array) ||
        !(candidatePairs instanceof Uint32Array) ||
        spheres.length !== masses.length * 4 ||
        velocities.length !== masses.length * 3 ||
        candidatePairs.length % 2 !== 0
      ) {
        throw contactError('Supply matching XYZR, velocity XYZ and mass arrays, with pairs of uint32 row indices.');
      }
      const count = masses.length;
      const input = DYNAMIC_BASE;
      const trial = input + count * BODY_WORDS * WORD_BYTES;
      const pairs = trial + count * BODY_WORDS * WORD_BYTES;
      const receipt = pairs + candidatePairs.byteLength;
      ensureCapacity(memory, receipt + 2 * WORD_BYTES);
      const bodies = new Float64Array(memory.buffer, input, count * BODY_WORDS);
      for (let row = 0; row < count; row++) {
        const at = row * BODY_WORDS;
        const sphere = row * 4;
        const velocity = row * 3;
        bodies[at] = spheres[sphere]!;
        bodies[at + 1] = spheres[sphere + 1]!;
        bodies[at + 2] = spheres[sphere + 2]!;
        bodies[at + 3] = spheres[sphere + 3]!;
        bodies[at + 4] = velocities[velocity]!;
        bodies[at + 5] = velocities[velocity + 1]!;
        bodies[at + 6] = velocities[velocity + 2]!;
        bodies[at + 7] = masses[row]!;
      }
      new Uint32Array(memory.buffer, pairs, candidatePairs.length).set(candidatePairs);
      const pairCount = candidatePairs.length / 2;
      checkStatus(kernel.gpu_rigid_pairs(input, count, pairs, pairCount, restitution, trial, receipt));
      const [testedPairs, appliedImpulses] = new Float64Array(memory.buffer, receipt, 2);
      if (
        testedPairs !== pairCount ||
        !Number.isInteger(appliedImpulses) ||
        appliedImpulses! < 0 ||
        appliedImpulses! > pairCount
      )
        throw contactError(
          'Serve the matching sphere-contact kernel and retry after its invalid work receipt.',
          'failed',
        );
      const accepted = new Float64Array(memory.buffer, trial, count * BODY_WORDS);
      const output = new Float64Array(velocities.length);
      for (let row = 0; row < count; row++) {
        const at = row * BODY_WORDS + 4;
        const velocity = row * 3;
        output[velocity] = accepted[at]!;
        output[velocity + 1] = accepted[at + 1]!;
        output[velocity + 2] = accepted[at + 2]!;
      }
      return { velocities: output, testedPairs, appliedImpulses: appliedImpulses! };
    },
    sweepPlane(body, axis, normalSign, planeCoordinate, dt, restitution = 0) {
      checkRestitution(restitution);
      if (
        !(body instanceof Float64Array) ||
        body.length !== BODY_WORDS ||
        (axis !== 0 && axis !== 1 && axis !== 2) ||
        (normalSign !== 1 && normalSign !== -1)
      ) {
        throw contactError('Pack eight f64 body words and use axis 0, 1 or 2 with a normal sign of -1 or 1.');
      }
      if (!Number.isFinite(planeCoordinate) || !Number.isFinite(dt) || dt <= 0)
        throw contactError('Pass a finite plane coordinate and a positive finite step length in seconds.');
      const input = DYNAMIC_BASE;
      const output = input + BODY_WORDS * WORD_BYTES;
      ensureCapacity(memory, output + BODY_WORDS * WORD_BYTES);
      new Float64Array(memory.buffer, input, BODY_WORDS).set(body);
      checkStatus(kernel.gpu_rigid_plane(input, axis, normalSign, planeCoordinate, dt, restitution, output));
      const result = new Float64Array(memory.buffer, output, BODY_WORDS);
      return {
        position: [result[0]!, result[1]!, result[2]!],
        velocity: [result[3]!, result[4]!, result[5]!],
        hitTime: result[6] === -1 ? null : result[6]!,
        wallImpulse: result[7]!,
      };
    },
  };
}
