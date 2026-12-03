import type { Physics, PhysicsBody } from '@margoengine/physics';

interface PosedSurface {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly body: PhysicsBody;
  readonly physics: Physics;
  readonly closed: boolean;
  version(): number;
}

/** Locate the solver's contact on the actual drawn primitive or its seam with the same mesh. */
export function hitsDrawnSolverContact(
  record: PosedSurface,
  surfaces: readonly PosedSurface[],
  point: readonly number[],
  direction: readonly number[],
  far: number,
): boolean;

/** Reject intersections between registered surfaces. A subject filters pairs to that subject against the rest. */
export function verifyPosedOverlap(
  bodies: ReadonlyMap<PhysicsBody, { readonly record: PosedSurface; readonly name: string }>,
  subject?: ReadonlySet<PhysicsBody>,
): void;
