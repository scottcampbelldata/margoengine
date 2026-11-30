// `@margoengine/physics/wind-traction`: the native wind traction evaluator (AERO-01) behind its own entry. Its kernel loads
// as a Wasm file, so it lives here and not on the physics root: an app that never imports this entry emits none.
import { nativeWindForce, type WindForce, type WindOptions } from '../fields.js';
import type { Physics } from '../physics.js';
import { WindTractionPhase, type WindTractionPhaseOptions } from './traction-phase.js';

export type { WindTractionPhaseOptions, WindTractionWorkCounts, WindTractionWorkerWork } from './traction-phase.js';

/**
 * Creates a wind load whose panel traction and torque run in the Rust Wasm SIMD evaluator. It takes the options of
 * `new WindForce(physics, options)` and steps to the same wrench; `workCounts()` reports the evaluator's work, and
 * `remove()` or `using` releases the load, its evaluator and its workers.
 * @param native - `threads`: 1 (the default), 2 or 4 participants, the caller counting as one; `signal` cancels loading.
 * @throws MargoError `state` for a thread count outside 1 to 13, `failed` when the Wasm asset cannot be served or compiled.
 */
export async function createWindForce(
  physics: Physics,
  options: WindOptions,
  native?: WindTractionPhaseOptions,
): Promise<WindForce> {
  const phase = await WindTractionPhase.load(native);
  try {
    return nativeWindForce(physics, options, phase);
  } catch (cause) {
    phase.dispose();
    throw cause;
  }
}
