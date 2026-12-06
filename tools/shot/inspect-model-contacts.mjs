import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openNativeGPU } from './native.mjs';
import { probePassage } from './probe-passage.mjs';
import { blenderGeometry } from './bake-model-boundaries.mjs';
import { splitGLB, joinGLB } from '@margoengine/exporters';
import { margoComponents } from '@margoengine/blender/components';
import { Engine } from '@margoengine/core';
import { installGPU, createHeadlessCanvas } from '@margoengine/headless';
import { createFrameReader } from '@margoengine/headless/frames';
import sharp from 'sharp';
import { parseGLTFAsync, viewGLTFCamera, applyGLTFLights } from '@margoengine/gltf/pbr';
import { bindGLTFCollisionSurfaces, verifyGLTFSceneContacts } from '@margoengine/gltf/physics';
import { Physics } from '@margoengine/physics';
export async function inspectModelContacts(out, models, source = out) {
  if (!Array.isArray(models) || !models.length) throw Error('Missing structural probe models');
  for (const { asset, cases } of models) {
    if (
      typeof asset !== 'string' ||
      !asset ||
      /[\\/:]/.test(asset) ||
      ['.', '..'].includes(asset) ||
      !Array.isArray(cases) ||
      !cases.length
    )
      throw Error('Expected a model basename and at least one probe');
  }
  const native = await openNativeGPU();
  using _installed = installGPU({ gpu: native.gpu, globals: native.globals });
  await Physics.load();
  for (const { asset, cases } of models) {
    const file = join(out, asset + '.glb');
    const parts = splitGLB(readFileSync(join(source, asset + '.glb')));
    const geometry = blenderGeometry(parts);
    const converted = margoComponents({ document: parts.json, geometry });
    if (!converted.hasPhysics) throw Error('Blender model has no physical bodies');
    const bytes = joinGLB({ ...parts, json: converted.document });
    writeFileSync(file, bytes);
    const engine = await Engine.create(createHeadlessCanvas({ width: 768, height: 432 }), { backend: 'webgpu' });
    try {
      using world = new Physics(null, { gravity: [0, 0, 0] });
      const model = await parseGLTFAsync(engine, bytes);
      try {
        const binding = bindGLTFCollisionSurfaces(model, world);
        try {
          const surfaces = verifyGLTFSceneContacts(engine);
          applyGLTFLights(model);
          viewGLTFCamera(model, 0);
          engine.render({ camera: engine.camera });
          const reader = createFrameReader(engine, { depth: 1 });
          try {
            const frame = await reader.push();
            await sharp(Buffer.from(frame.data ?? frame.pixels ?? frame), {
              raw: { width: 768, height: 432, channels: 4 },
            })
              .png()
              .toFile(join(out, asset + '-inspection.png'));
          } finally {
            reader.dispose();
          }
          const traces = [];
          const probes = probePassage(world, binding, cases, {
            model,
            observe(result) {
              traces.push(result);
              writeFileSync(join(out, asset + '-trace.json'), JSON.stringify({ surfaces, traces }, null, 2));
            },
          });
          native.check();
          writeFileSync(
            join(out, asset + '-physics.json'),
            JSON.stringify(
              {
                asset,
                adapter: native.info,
                surfaces,
                nodes: converted.document.nodes
                  .filter((n) => n.mesh !== undefined)
                  .map((n) => ({ name: n.name, contact: n.extras.margo.contact })),
                probes,
              },
              null,
              2,
            ),
          );
        } finally {
          binding.dispose();
        }
      } finally {
        model.dispose();
      }
    } finally {
      engine.dispose();
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [out, plans, source] = process.argv.slice(2);
  await inspectModelContacts(out, JSON.parse(readFileSync(plans)), source);
}
