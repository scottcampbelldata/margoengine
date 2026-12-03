import type { Physics, PhysicsBody } from '@margoengine/physics';

interface PosedSurface {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly body: PhysicsBody;
  readonly physics: Physics;
  readonly closed: boolean;
  version(): number;
}

/** Reject intersections between registered surfaces. A subject filters pairs to that subject against the rest. */
export function verifyPosedOverlap(
  bodies: ReadonlyMap<PhysicsBody, { readonly record: PosedSurface; readonly name: string }>,
  subject?: ReadonlySet<PhysicsBody>,
): void;
