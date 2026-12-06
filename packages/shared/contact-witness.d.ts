export const contactWitnessDistance: number;
export function contactWitnessOrigin(
  positions: ArrayLike<number>,
  vertex: number,
  direction: readonly number[],
): number[];
export function contactWitnessFacesSource(normal: readonly number[], direction: readonly number[]): boolean;
/** The posed world direction of a mesh-local contact direction under a mesh's world matrix; undefined when degenerate. */
export function contactDirection(matrix: ArrayLike<number>, direction: readonly number[]): number[] | undefined;
/** The mesh-local contact direction whose posed world direction under `matrix` is `direction`; undefined when degenerate. */
export function localContactDirection(matrix: ArrayLike<number>, direction: readonly number[]): number[] | undefined;
