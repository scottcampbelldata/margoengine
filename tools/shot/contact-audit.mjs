#!/usr/bin/env node
// Audits a model's authored contacts before any render, on the CPU: loads each glTF/GLB the way a film page does
// (decode with the margo: tags, the PBR model, bindGLTFCollisionSurfaces in one physics world), poses it at rest and
// lists every contact that misses (auditGLTFSceneContacts): node, instance, vertex, point, direction, target and the
// signed gap to the nearest receiver along the contact direction. Nothing draws: the GPU is a no-op stand-in.
//
//   node tools/shot/contact-audit.mjs <model.glb> [<other.gltf> ...] [--json]
//
// Load every model the contacts name (a train with its line) for complete results; a target in a model not given is
// listed as unresolved. Exits 1 when any contact misses, 2 when the audit cannot run.
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Engine, TransformStore } from '@margoengine/core/extension';
import { GLTFAsset, PBRModel } from '@margoengine/gltf/pbr-model';
import { instancing } from '@margoengine/gltf/pbr-instancing';
import { auditGLTFSceneContacts, bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { Physics } from '@margoengine/physics';

/** A GPU device whose every call succeeds and does nothing: the audit reads CPU geometry and transforms only. */
function inertDevice() {
  const inert = () =>
    new Proxy(function () {}, {
      get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : key === 'then' ? undefined : inert()),
      apply: () => inert(),
    });
  return new Proxy(
    { limits: { maxBufferSize: 2 ** 31, maxStorageBufferBindingSize: 2 ** 30, maxTextureDimension2D: 8192, maxComputeWorkgroupsPerDimension: 65535 },
      features: new Set(), lost: new Promise(() => {}), queue: inert() },
    { get: (target, key) => (key in target ? target[key] : inert()) },
  );
}

/** The document and binary chunk of a .glb, or a .gltf with its buffers read beside it. */
function readModel(file) {
  const bytes = readFileSync(file);
  if (bytes.readUInt32LE(0) === 0x46546c67) {
    const jsonLength = bytes.readUInt32LE(12);
    const doc = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
    const binLength = bytes.readUInt32LE(20 + jsonLength);
    return { doc, buffers: [new Uint8Array(bytes.buffer, bytes.byteOffset + 28 + jsonLength, binLength)] };
  }
  const doc = JSON.parse(bytes.toString('utf8'));
  const buffers = (doc.buffers ?? []).map((b) => new Uint8Array(readFileSync(new URL(b.uri, pathToFileURL(dirname(file) + '/')))));
  return { doc, buffers };
}

/**
 * Loads `files`, binds their collision surfaces in one world at rest and returns every missed contact.
 * @param {string[]} files
 * @returns {Promise<{ surfaces: number, misses: import('@margoengine/gltf/physics').SceneContactMiss[] }>}
 */
export async function auditContacts(files) {
  if (!files.length) throw Error('Name at least one model to audit');
  await Physics.load();
  const store = await TransformStore.create(1 << 16);
  const engine = new Engine({ width: 8, height: 8, clientWidth: 8, clientHeight: 8 }, store,
    { backend: 'webgpu', gpu: inertDevice(), add() {}, remove() {}, render() {}, dispose() {} }, { position: [0, 0, 4], target: [0, 0, 0] }, null);
  using world = new Physics(null);
  const bindings = [], labels = new Map();
  try {
    for (const file of files) {
      const { doc, buffers } = readModel(file);
      for (const b of doc.buffers ?? []) delete b.uri;
      const asset = new GLTFAsset(doc, buffers, undefined, { instancing }, 2 ** 31);
      await asset.decode();
      const model = new PBRModel(engine, asset, []);
      // The scene verifier walks the engine's drawn meshes; the models register theirs as they are built.
      const binding = bindGLTFCollisionSurfaces(model, world);
      bindings.push(binding);
      let k = 0;
      for (const p of model.primitives)
        for (let i = 0; i < (p.instances?.count ?? 1); i++) labels.set(binding.bodies[k++], p.instances ? `${p.node.name} instance ${i}` : p.node.name);
    }
    const result = auditGLTFSceneContacts(engine);
    // What the point does meet along its direction, whatever the declared target: the asset fix names it.
    for (const m of result.misses) if (m.point && m.direction) m.nearest = nearestAlong(world, labels, m);
    return result;
  } finally {
    for (const b of bindings) b.dispose();
  }
}

/** The first surface of any bound body other than the missing one along the contact direction, within 1 m each way. */
function nearestAlong(world, labels, { name, point, direction }) {
  let best = null;
  const start = point.map((v, i) => v - direction[i]);
  for (const [body, label] of labels) {
    if (label === name) continue;
    for (const collider of body.colliders) {
      const hit = world.raycastCollider(collider, start, direction, { maxDistance: 2, solid: false });
      if (hit && hit.normal.reduce((d, n, i) => d + n * direction[i], 0) < -0.5 && (!best || Math.abs(hit.distance - 1) < Math.abs(best.gap)))
        best = { name: label, gap: +(hit.distance - 1).toFixed(4) };
    }
  }
  return best;
}

/** Counts by node family: the node name with its car prefix kept and instance and trailing digits dropped. */
export function missFamilies(misses) {
  const families = new Map();
  for (const m of misses) {
    const family = m.name.replace(/ instance \d+$/, '').replace(/_\d+$/, '');
    families.set(family, (families.get(family) ?? 0) + 1);
  }
  return [...families].sort((a, b) => b[1] - a[1]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2), json = args.includes('--json');
  try {
    const { surfaces, misses } = await auditContacts(args.filter((a) => a !== '--json'));
    if (json) console.log(JSON.stringify({ surfaces, misses }, null, 1));
    else {
      console.log(`${surfaces} surfaces, ${misses.length} missed contact${misses.length === 1 ? '' : 's'}`);
      for (const [family, count] of missFamilies(misses)) console.log(`  ${count}\t${family}`);
      for (const m of misses) console.log(m.message + (m.nearest ? ` -> nearest ${m.nearest.name} at ${m.nearest.gap} m` : ' -> nothing within 1 m'));
    }
    process.exitCode = misses.length ? 1 : 0;
  } catch (error) {
    console.error(error?.stack ?? error);
    process.exitCode = 2;
  }
}
