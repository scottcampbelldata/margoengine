// @margoengine/blender/components: tagged `margo:` custom properties of a static .margo scene become glTF PBR colliders,
// physics bodies, punctual lights and named scripts on load, as Godot's and Unity's import pipelines read tagged
// objects. The tags become KHR_implicit_shapes, KHR_physics_rigid_bodies, KHR_lights_punctual and glTF cameras in the
// decoded document, so glTF PBR's own readers (`applyGLTFPhysics`, `applyGLTFLights`, `viewGLTFCamera`) do the rest.
// The add-on writes the tags itself for Blender's lights and cameras, so a lit, framed scene opens as authored.
import type { EngineKernel } from '@margoengine/core';
import {
  parsePreparedPBR,
  resolveMargoTags,
  type GLTFDocument,
  type GLTFLightReceiver,
  type PBRModel,
} from '@margoengine/gltf/pbr-model';
import type { GLTFPhysics, GLTFPhysicsOptions } from '@margoengine/gltf/physics';
import { readResponse } from '../../shared/loading.js';
import { captureScene } from '../../shared/scene-scope.js';
import { decodeImages, maxBytes } from './container.js';
import { decodeMargo, type MargoAsset, type MargoOptions } from './index.js';

type Json = Record<string, unknown>;
type Properties = Readonly<Record<string, string | number | boolean | readonly number[]>>;

/** What a script is given for one tagged object. */
export interface MargoScriptContext {
  /** The object's scene node in the model. */
  readonly node: PBRModel['nodes'][number];
  /** Its index in `model.asset.doc.nodes`. */
  readonly nodeIndex: number;
  /** Every `margo:` property of the object, as exported. */
  readonly properties: Properties;
  readonly model: PBRModel;
  /** The physics of the scene, when any object has a collider or body. */
  readonly physics?: GLTFPhysics;
}
/** A script: runs once per object that names it, after physics and lights; may return a cleanup that `dispose` calls. */
export type MargoScript = (context: MargoScriptContext) => void | (() => void);
/** One `margo:script` use, found without a GPU. */
export interface MargoScriptUse {
  readonly name: string;
  readonly nodeIndex: number;
  readonly properties: Properties;
}
/** The document with the components as glTF extensions, and the scripts it names. */
export interface MargoComponentsDocument {
  /** A copy of the asset's document: tagged nodes carry KHR_physics_rigid_bodies and KHR_lights_punctual; added
   * collider nodes (one per offset collider) follow the exported nodes. */
  readonly document: GLTFDocument;
  readonly scripts: readonly MargoScriptUse[];
  /** True when any object has a collider, body or trigger. */
  readonly hasPhysics: boolean;
  /** True when any object is a light. */
  readonly hasLights: boolean;
  /** The node index of the camera the scene opens with (the one tagged `margo:active`, else the first), if any. */
  readonly camera?: number;
}
/** Options of {@link parseMargoComponents} and {@link loadMargoComponents}. */
export interface MargoComponentsOptions extends MargoOptions {
  signal?: AbortSignal;
  /** Scripts by the names `margo:script` uses. A name not here is an error. */
  scripts?: Readonly<Record<string, MargoScript>>;
  /** Passed to `applyGLTFPhysics`: the world to add to (default a new one on the engine). */
  physics?: GLTFPhysicsOptions['physics'];
  /** Passed to `applyGLTFLights`: the @margoengine/clustered instance for point and spot lights, and the exposure. */
  clustered?: GLTFLightReceiver;
  exposure?: number;
  /** Views through the scene's camera ({@link MargoComponentsDocument.camera}) when it has one (default true). */
  view?: boolean;
}
/** A loaded scene with its components. */
export interface MargoScene {
  readonly model: PBRModel;
  /** The scene's physics, when any object has a collider, body or trigger. */
  readonly physics?: GLTFPhysics;
  /** Runs the scripts' cleanups, removes the lights from `clustered`, the bodies, then the model. */
  dispose(): void;
}

/**
 * Turns the `margo:` tags of a decoded static scene into glTF extensions, without a GPU (FORMAT.md, "Components").
 * Throws a TypeError naming the object for a tag it cannot read. The tags resolve through the same resolver that
 * `loadGLTF` runs on .glb and .gltf files (@margoengine/gltf/pbr-model `resolveMargoTags`).
 *
 * @example
 * const { document, scripts } = margoComponents(decodeMargo(bytes));
 * console.log(document.extensions?.KHR_implicit_shapes, scripts.map((s) => s.name));
 */
export function margoComponents(asset: MargoAsset): MargoComponentsDocument {
  const document = structuredClone(asset.document) as GLTFDocument;
  return { document, ...resolveMargoTags(document, (mesh) => asset.geometry[mesh]) };
}

/**
 * Decodes static `.margo` bytes, attaches the scene (WebGPU only) and its components: bodies and colliders through
 * `applyGLTFPhysics` (loads @margoengine/physics, only when an object has one), lights through `applyGLTFLights` (the
 * first directional light becomes the engine's light; point and spot lights need `clustered`), then each named script.
 * A script name missing from `scripts` fails before any GPU work. Aborting `signal` rejects with its reason.
 *
 * @example
 * const scene = await parseMargoComponents(engine, bytes, { scripts: { spin: ({ node }) => void node } });
 * scene.physics?.physics.step();
 */
export async function parseMargoComponents(
  engine: EngineKernel,
  input: ArrayBuffer | ArrayBufferView,
  { signal, maxNodes, scripts = {}, physics, clustered, exposure, view = true }: MargoComponentsOptions = {},
): Promise<MargoScene> {
  signal?.throwIfAborted();
  // The model, its lights and what its scripts make are built after the awaits below: they go in the scene this call
  // started in (KB-OWN-BLEND2). The physics world follows the model's scene.
  const scope = captureScene(engine),
    asset = decodeMargo(input, { maxNodes }),
    parts = margoComponents(asset);
  for (const use of parts.scripts)
    if (typeof scripts[use.name] !== 'function')
      throw new TypeError(
        `Object '${(parts.document.nodes![use.nodeIndex] as Json).name}': script '${use.name}' is not registered; pass it in the scripts option`,
      );
  const images = await decodeImages(asset.images, signal),
    cleanups: (() => void)[] = [];
  let model: PBRModel | undefined, world: GLTFPhysics | undefined;
  const dispose = () => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    world?.dispose();
    model?.dispose();
  };
  try {
    signal?.throwIfAborted();
    try {
      model = scope.run(() => parsePreparedPBR(engine, parts.document, asset.geometry, images, { maxNodes }));
    } catch (error) {
      for (const image of images) image.close();
      throw error;
    }
    if (parts.hasPhysics) {
      const { applyGLTFPhysics } = await import('@margoengine/gltf/physics');
      world = await applyGLTFPhysics(model, { physics });
      signal?.throwIfAborted();
    }
    if (parts.hasLights) {
      const { applyGLTFLights } = await import('@margoengine/gltf/pbr');
      const lit = model;
      cleanups.push(scope.run(() => applyGLTFLights(lit, { clustered, exposure })));
      signal?.throwIfAborted();
    }
    if (view && parts.camera !== undefined) {
      const { viewGLTFCamera } = await import('@margoengine/gltf/pbr');
      signal?.throwIfAborted();
      viewGLTFCamera(model, model.cameras.find((camera) => camera.nodeIndex === parts.camera)!);
    }
    const built = model;
    for (const use of parts.scripts) {
      const cleanup = scope.run(() =>
        scripts[use.name]({
          node: built.nodes[use.nodeIndex],
          nodeIndex: use.nodeIndex,
          properties: use.properties,
          model: built,
          physics: world,
        }),
      );
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return { model, physics: world, dispose };
}

/**
 * Fetches a static .margo file over HTTP(S) through `fetch` (default `globalThis.fetch`) and loads it like
 * parseMargoComponents.
 *
 * @example
 * const scene = await loadMargoComponents(engine, '/level.margo', { scripts: { door: openOnTouch } });
 */
export async function loadMargoComponents(
  engine: EngineKernel,
  url: string | URL,
  { fetch: get = globalThis.fetch, ...options }: MargoComponentsOptions & { fetch?: typeof fetch } = {},
): Promise<MargoScene> {
  options.signal?.throwIfAborted();
  const scope = captureScene(engine),
    target = new URL(url, globalThis.location?.href);
  if (!['http:', 'https:'].includes(target.protocol))
    throw new TypeError(
      '.margo URL must use HTTP(S); pass an http: or https: URL, or read the file yourself and call parseMargoComponents',
    );
  const bytes = await readResponse(await get(target, { signal: options.signal }), {
    maxBytes,
    signal: options.signal,
    label: '.margo download',
  });
  // Parsed in the scene this call started in, not the one active once the download is done.
  return scope.run(() => parseMargoComponents(engine, bytes, options));
}
