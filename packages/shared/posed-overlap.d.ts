import type { Physics, PhysicsBody } from '@margoengine/physics';
import type { EmbedDeclaration } from './embed-media.js';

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
 * `found`, every interpenetrating pair is appended to it instead of throwing on the first (an audit). A pair passes
 * where one surface is an embedding medium and the other declares it passes into it (`embed.into`, or a declared
 * contact between the two) and its deepest edge point inside lies within the bound (packages/blender/FORMAT.md,
 * "Embedding media"); a found pair that was declared but sits too deep carries `medium`, `depth` and `allowed`.
 */
export function verifyPosedOverlap(
  bodies: ReadonlyMap<
    PhysicsBody,
    {
      readonly record: PosedSurface;
      readonly name: string;
      /** What the surface declares about embedding (embed-media.js `embedOf`). */
      readonly embed?: EmbedDeclaration;
      /** The bodies it is declared in contact with (its resolved receivers and dependents). */
      readonly declared?: ReadonlySet<PhysicsBody>;
      /** The records of the one rigid part this surface is a material primitive of; two of one part are never tested. */
      readonly part?: readonly PosedSurface[];
    }
  >,
  subject?: ReadonlySet<PhysicsBody>,
  found?: {
    a: string;
    b: string;
    message: string;
    medium?: string;
    depth?: number;
    allowed?: number;
  }[],
): void;
/** Whether `record`'s drawn surface, moved by the column-major 4x4 `matrix`, comes within `band` metres of `other`'s (triangle to triangle). */
export function surfacesWithin(
  record: PosedSurface,
  other: PosedSurface,
  matrix: ArrayLike<number>,
  band: number,
): boolean;
/** The distance within which a posed vertex counts as on a surface: 0.1 mm, or 8 float32 steps at its largest coordinate. */
export function surfaceTolerance(point: ArrayLike<number>): number;
/** Whether the witness segment from `origin` along unit `direction` for `far` metres passes within surfaceTolerance of a front face of `record` facing back along `direction`. */
export function witnessTouchesFacingSurface(
  record: PosedSurface,
  origin: ArrayLike<number>,
  direction: readonly number[],
  far: number,
): boolean;
