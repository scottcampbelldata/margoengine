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
 * Every contact that misses on this frame, without stopping at the first and without requiring the world-anchor path:
 * for auditing an asset before a render. Unresolved targets (a model not loaded) are listed too.
 */
export function auditGLTFSceneContacts(engine: Engine): { surfaces: number; misses: SceneContactMiss[] };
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
