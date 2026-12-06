import type { Engine } from '@margoengine/core';
/** The capture clock can supply elapsed seconds to require the exact number of completed fixed solver steps. */
export function verifyGLTFSceneContacts(engine: Engine, elapsed?: number): number;
/** One contact that missed: where, which way, what it targets and its signed gap along the direction (null: none within 1 m). */
export interface SceneContactMiss {
  name: string;
  vertex?: number;
  tread?: number;
  mode: string;
  target?: unknown;
  point?: number[];
  direction?: number[];
  gap: number | null;
  message: string;
}
/**
 * A part whose contacts all hold but that no chain of verified supports joins to the world anchor, the frame check's
 * last stop: its name, and its nearest attempted path (the longest chain of receivers it does bear on, `path[0]` itself)
 * ending where that chain bears on nothing or loops back.
 */
export interface SceneContactUnanchored {
  name: string;
  path: string[];
  message: string;
}
/**
 * Every contact that misses on this frame, without stopping at the first: for auditing an asset before a render.
 * Unresolved targets (a model not loaded) are listed too, every pair of drawn surfaces that pass into each other
 * (`overlaps`), and every part the world-anchor path does not reach although its own contacts and those it bears on
 * hold (`unanchored`), all of which the frame check would stop on. `anchored` is false when the scene has no world
 * anchor (no contact terrain and no fixed model), and then every part is unanchored.
 */
export function auditGLTFSceneContacts(engine: Engine): {
  surfaces: number;
  misses: SceneContactMiss[];
  overlaps: { a: string; b: string; message: string }[];
  anchored: boolean;
  unanchored: SceneContactUnanchored[];
};
/**
 * Where a scene's models meet the terrain, before a terrain is bound: the world [x, z] of every contact sample that
 * targets it (`terrain`, default 'terrain'), one within `merge` (default 0.25 m), as a corridor band region of discs
 * of `radius` (default 2 m) for `corridorBand({ regions })`.
 */
export function terrainContactRegion(
  engine: Engine,
  options?: { radius?: number; merge?: number; terrain?: string },
): { points: [number, number][]; radius: number };
/** Counts of `misses` by node family (instance and numbered segments folded: `line_#_ballast_#_lod1`) and kind, largest first. */
export function missFamilies(misses: readonly SceneContactMiss[]): [string, number][];
/** Options of {@link tagMeshContact}. */
export interface MeshContactOptions {
  /** The mesh's contact model name, unique in the scene and not 'terrain'; receivers are named by it. */
  name: string;
  mode: 'fixed' | 'supported' | 'attached' | 'embedded' | 'rolling';
  /**
   * The receiver: 'terrain', a mesh tagged with tagMeshContact, any drawn mesh of a surface class `{ surface, model? }`,
   * or a glTF target `{ model, name }`. Rolling: the model holding the surfaces.
   */
  on?:
    | 'terrain'
    | object
    | { surface: string; model?: string }
    | { model: string; name?: string; node?: number; instance?: number };
  /** Explicit contact points: mesh-local vertex positions and unit directions, six numbers each. Default: derived by the frame check. */
  points?: readonly number[];
  /** Most contact points the frame check derives, spread over the contact. Default 8. */
  count?: number;
  /** The surface class this mesh is (rail, deck) for rolling objects. */
  surface?: string;
  /** Rolling: the surface class it rolls on. */
  rollsOn?: string;
  /** Rolling: tread circles, [x, y, z, radius] mesh-local. */
  treads?: readonly (readonly [number, number, number, number])[];
  /** Rolling: the mesh-local unit axle. Default [1, 0, 0]. */
  axle?: readonly [number, number, number];
}
/**
 * Tags a mesh built in code (a @margoengine/materials `createMesh` mesh) with contact intent, the model a glTF
 * `margo:contact` tag declares; bind it after with `bindGLTFCollisionSurfaces` and the frame check derives its points
 * and checks it exactly like a tagged glTF asset.
 */
export function tagMeshContact<M extends object>(mesh: M, options: MeshContactOptions): M;
/**
 * Drops the contact points the frame check derived from intent for `engine`'s meshes, so the next check derives them
 * again at the current pose and terrain: call it after placing or moving an object or rebuilding the ground.
 */
export function deriveSceneContacts(engine: Engine): void;
/**
 * Seats a placed model along gravity onto what its supported parts bear on (receivers outside the model, or the drawn
 * terrain), before their contact points are sampled: the root moves by the smallest gap along gravity from any
 * candidate vertex (its contact face set, else all) found within `maxDistance` above or below it, then
 * deriveSceneContacts runs. Returns that travel, m (negative lifts the model).
 * @throws Error when no supported part meets its receiver within `maxDistance` (default 0.5 m).
 */
export function seatSceneContacts(model: { root: { name?: string; position: { x: number; y: number; z: number }; setPosition(p: [number, number, number]): unknown } }, options?: { maxDistance?: number }): number;
