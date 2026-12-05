export interface GroundClaim {
  readonly owner: string;
  readonly ring: Float64Array;
  readonly embed: number;
}
export declare function setGroundClaim(mesh: object, owner: string, ring: ArrayLike<number>, embed: number): void;
export declare function groundClaim(mesh: object | undefined): GroundClaim | undefined;
