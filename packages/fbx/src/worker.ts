import { importLimits } from './limits.js';
import type { EngineKernel } from '@margoengine/core';
import type { PBRModel } from '@margoengine/gltf/pbr-model';
import { modelFromPrepared, type PreparedGLTF } from '@margoengine/gltf/worker';
import { captureScene } from '../../shared/scene-scope.js';
import { canUseWorker, movable, runWorker } from '../../shared/worker.js';
import type { FBXOptions } from './index.js';
// The main-thread fallback loads the converter lazily, so the worker entry stays small.
const workerURL = () => new URL(/* @vite-ignore */ './workers/fbx.js?no-inline', import.meta.url);
// Texture paths resolve against the page here, so the worker gets them absolute ('' is the page's folder).
const absolute = (path: string | undefined) =>
  path === undefined ? undefined : new URL(path || '.', globalThis.location.href).href;
/**
 * parseFBX with FBX reading, GLB conversion, glTF parsing and texture decoding in a worker; same model as parseFBX.
 * A whole ArrayBuffer input moves to the worker and is detached here (pass a copy to keep it). Runs on this thread
 * when Workers are unavailable or `fetch` is passed.
 */
export async function parseFBXInWorker(
  engine: EngineKernel,
  input: ArrayBuffer | ArrayBufferView,
  options: FBXOptions = {},
): Promise<PBRModel> {
  // The model is built after the awaits below: in the scene this call started in.
  const scope = captureScene(engine);
  if (!canUseWorker() || options.fetch) {
    const { parseFBX } = await import('./index.js');
    return scope.run(() => parseFBX(engine, input, options));
  }
  const prepared = await runWorker<PreparedGLTF>(
    workerURL(),
    {
      input: movable(input),
      resourcePath: absolute(options.resourcePath ?? ''),
      allowedURLs: options.allowedURLs,
      extensions: options.extensions?.map((extension) => extension.name),
      layers: options.layers,
      vertexColors: options.vertexColors,
      limits: options.extensions?.some((extension) => extension.limits) ? importLimits(options.extensions) : undefined,
    },
    options.signal,
  );
  return scope.run(() => modelFromPrepared(engine, prepared, options.signal));
}
/** loadFBX with the download and all parsing in a worker; same model as loadFBX. Runs on this thread when `fetch` is passed. */
export async function loadFBXInWorker(
  engine: EngineKernel,
  url: string | URL,
  options: FBXOptions = {},
): Promise<PBRModel> {
  // The model is built after the awaits below: in the scene this call started in.
  const scope = captureScene(engine);
  if (!canUseWorker() || options.fetch) {
    const { loadFBX } = await import('./index.js');
    return scope.run(() => loadFBX(engine, url, options));
  }
  const target = new URL(url, globalThis.location.href);
  if (!['http:', 'https:'].includes(target.protocol)) throw new TypeError('FBX URL needs HTTP(S)');
  const prepared = await runWorker<PreparedGLTF>(
    workerURL(),
    {
      url: target.href,
      resourcePath: absolute(options.resourcePath),
      allowedURLs: options.allowedURLs,
      extensions: options.extensions?.map((extension) => extension.name),
      layers: options.layers,
      vertexColors: options.vertexColors,
      limits: options.extensions?.some((extension) => extension.limits) ? importLimits(options.extensions) : undefined,
    },
    options.signal,
  );
  return scope.run(() => modelFromPrepared(engine, prepared, options.signal));
}
