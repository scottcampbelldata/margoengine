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

/**
 * Reject intersections between registered surfaces. A subject filters pairs to that subject against the rest. With
 * `found`, every interpenetrating pair is appended to it instead of throwing on the first (an audit).
 */
export function verifyPosedOverlap(
  bodies: ReadonlyMap<PhysicsBody, { readonly record: PosedSurface; readonly name: string }>,
  subject?: ReadonlySet<PhysicsBody>,
  found?: { a: string; b: string; message: string }[],
): void;
/** The distance within which a posed vertex counts as on a surface: 0.1 mm, or 8 float32 steps at its largest coordinate. */
export function surfaceTolerance(point: ArrayLike<number>): number;
/** Whether the witness segment from `origin` along unit `direction` for `far` metres passes within surfaceTolerance of a front face of `record` facing back along `direction`. */
export function witnessTouchesFacingSurface(
  record: PosedSurface,
  origin: ArrayLike<number>,
  direction: readonly number[],
  far: number,
): boolean;
