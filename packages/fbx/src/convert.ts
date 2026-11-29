import { importLimits } from './limits.js';
import { exportGLB } from '@margoengine/exporters/gltf';
import { parseDocument } from './document.js';
import { context, buildScene } from './scene.js';
import { attachMaterials } from './material.js';
import { attachSkin } from './skin.js';
import { attachMorphs, type MorphBinding } from './morph.js';
import { buildAnimations } from './animation.js';
import type { ExtensionHooks, FBXExtension } from './extension.js';

export async function convert(
  input: ArrayBuffer | ArrayBufferView,
  resourcePath: string,
  signal?: AbortSignal,
  options: {
    fetch?: typeof fetch;
    allowedURLs?: readonly string[];
    extensions?: readonly FBXExtension[];
    layers?: boolean;
    vertexColors?: 'data' | 'tint';
  } = {},
): Promise<ArrayBuffer> {
  const document = await parseDocument(
      input,
      signal,
      importLimits(options.extensions),
      options.extensions as readonly ExtensionHooks[] | undefined,
    ),
    ctx = context(document, signal, options.extensions as readonly ExtensionHooks[] | undefined, options.layers);
  buildScene(ctx);
  const morphs: MorphBinding[] = [];
  for (const mesh of ctx.meshes) {
    signal?.throwIfAborted();
    attachSkin(ctx, mesh);
    const morph = attachMorphs(ctx, mesh);
    if (morph) morphs.push(morph);
  }
  await attachMaterials(ctx, resourcePath, options);
  signal?.throwIfAborted();
  const animations = buildAnimations(ctx, morphs),
    bytes = exportGLB(
      { nodes: ctx.roots, animations },
      {
        generator: 'Margo Engine fbx',
        vertexColors: options.vertexColors === 'tint' ? 'tint' : 'data',
      },
    );
  signal?.throwIfAborted();
  if (bytes.byteLength > ctx.budget.limits.outputBytes)
    throw new RangeError(
      'FBX conversion budget exceeded; simplify or split the scene, the import limits are listed in the README',
    );
  return bytes.buffer as ArrayBuffer;
}
