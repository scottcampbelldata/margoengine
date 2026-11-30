import type { EngineKernel } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';

/** Per engine: settles once every async load called so far has attached its model or failed. */
const tails = new WeakMap<object, Promise<void>>();

/**
 * Runs one async glTF load so that loads of the same engine attach their models in the order they were called, not the
 * order their downloads finish. `body` starts at once (the fetch and decode run in parallel with the other loads) and
 * awaits `turn()` just before it attaches: that resolves once every earlier call has attached or failed. The turn is
 * released when `body` settles, so a failed or aborted load never holds up the ones after it.
 *
 * Why: every model is a frame-graph pass of the same order, and core keeps equal orders in the order they were added,
 * so a load that attached on arrival drew in network order. Two quay pieces with coplanar faces then swapped which one
 * won the depth tie at their seam, and a replay of the same film frame drew 8 pixels differently from the first render
 * (KB-FILMS-WAKEREPLAY1). Attaching in call order makes the draw order a function of the program, as JavaScript's own
 * module evaluation is of import order whatever order the files arrive in (ECMA-262, 16.2.1.5.3, "InnerModuleEvaluation").
 *
 * `signal` aborts the wait too, so an aborted load rejects at once rather than after the loads before it.
 */
export function inCallOrder<T>(
  instance: EngineKernel,
  signal: AbortSignal | undefined,
  body: (turn: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const key = engineRuntime(instance),
    earlier = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const own = new Promise<void>((resolve) => (release = resolve));
  tails.set(
    key,
    Promise.all([earlier, own]).then(() => undefined),
  );
  const turn = () => waitFor(earlier, signal);
  let result: Promise<T>;
  try {
    result = body(turn);
  } catch (error) {
    release();
    throw error;
  }
  return result.finally(release);
}

function waitFor(earlier: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return earlier;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void earlier.then(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
  });
}
