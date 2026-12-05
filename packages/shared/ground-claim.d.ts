export interface GroundClaim {
  readonly owner: string;
  readonly ring: Float64Array;
}
export declare const GROUND_EMBED_MAX: number;
export declare function setGroundClaim(mesh: object, owner: string, ring: ArrayLike<number>): void;
export declare function groundClaim(mesh: object | undefined): GroundClaim | undefined;
