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
/** Counts of `misses` by node family (instance and numbered segments folded: `line_#_ballast_#_lod1`) and kind, largest first. */
export function missFamilies(misses: readonly SceneContactMiss[]): [string, number][];
