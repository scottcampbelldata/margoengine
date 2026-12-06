#!/usr/bin/env node
import { linkSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { joinGLB, readAccessor, splitGLB } from '@margoengine/exporters';
import { composeMatrix, multiplyMatrices } from '@margoengine/math/mat4';
import { cleanTrimesh, estimateMeshMassProperties, meshHalfEdges, Physics } from '@margoengine/physics';
import {
  contactDirection,
  contactWitnessDistance,
  contactWitnessFacesSource,
  contactWitnessOrigin,
  localContactDirection,
} from '../../packages/shared/contact-witness.js';
import { hitsPosedSurface, verifyPosedOverlap } from '../../packages/shared/posed-overlap.js';
import { bakeModelBoundaries } from './bake-model-boundaries.mjs';

function posedTriangles(parts, primitive, matrix, name) {
  const position = readAccessor(parts, primitive.attributes.POSITION);
  const topology = primitive.mode ?? 4;
  if (
    position.width !== 3 ||
    !(position.values instanceof Float32Array) ||
    topology !== 4 ||
    primitive.indices === undefined
  )
    throw new Error(`Contact authoring requires indexed float-position triangles on ${name}`);
  const index = readAccessor(parts, primitive.indices);
  if (
    index.width !== 1 ||
    index.count % 3 ||
    index.values instanceof Float32Array ||
    index.values.some((vertex) => vertex >= position.count)
  )
    throw new Error(`Invalid triangle indices on ${name}`);
  const positions = new Float32Array(position.values.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = position.values.subarray(i, i + 3);
    for (let axis = 0; axis < 3; axis++)
      positions[i + axis] = matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
  }
  const indices = Uint32Array.from(index.values);
  const welded = cleanTrimesh(positions, indices, { mergeDuplicateVertices: true });
  const closed = meshHalfEdges(welded.indices).twin.every((edge) => edge !== 0xffffffff);
  if (closed && estimateMeshMassProperties(welded.vertices, welded.indices).method === 'flipped')
    for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions, indices, closed };
}

function modelSurfaces(parts, physics) {
  const doc = parts.json;
  if (doc.animations?.length) throw new Error('Automatic contact authoring requires a static pose');
  const roots = doc.scenes?.[doc.scene ?? 0]?.nodes;
  if (!roots?.length) throw new Error('Contact authoring requires an active glTF scene');
  const pending = roots.map((index) => ({ index, parent: null }));
  const visited = new Set();
  const models = new Map();
  const bodies = new Map();
  for (const { index, parent } of pending) {
    const node = doc.nodes[index];
    if (!node || visited.has(index)) throw new Error(`Invalid scene hierarchy at glTF node ${index}`);
    visited.add(index);
    const local =
      node.matrix ??
      composeMatrix(
        node.translation ?? [0, 0, 0],
        node.rotation ?? [0, 0, 0, 1],
        node.scale ?? [1, 1, 1],
        new Float64Array(16),
      );
    const matrix = parent ? multiplyMatrices(parent, local) : local;
    for (const child of node.children ?? []) pending.push({ index: child, parent: matrix });
    if (node.mesh === undefined) continue;
    const name = node.name || `node ${index}`;
    const primitives = doc.meshes[node.mesh].primitives;
    if (
      node.skin !== undefined ||
      node.extensions?.EXT_mesh_gpu_instancing ||
      node.extensions?.MSFT_lod ||
      node.extensions?.KHR_physics_rigid_bodies?.motion ||
      primitives.some((p) => p.targets?.length)
    )
      throw new Error(`Automatic contact authoring requires a static uninstanced mesh on ${name}`);
    const records = primitives.map((primitive) => {
      const { positions, indices, closed } = posedTriangles(parts, primitive, matrix, name);
      const body = physics.addBody(null, {
        type: 'fixed',
        colliders: { shape: 'trimesh', vertices: positions, indices, oriented: closed, fixInternalEdges: true },
      });
      const record = { body, physics, positions, indices, closed, version: () => 0, matrix };
      bodies.set(body, { record, name, index });
      return record;
    });
    models.set(index, { name, records, metadata: node.extras.margo });
  }
  if (!models.size) throw new Error('No mesh surfaces to tag');
  return { models, bodies };
}

/** Witnesses cast along the world `direction`; each is written in its mesh's local frame (localContactDirection). */
function candidates(index, records, bodies, physics, direction) {
  const supports = new Map();
  for (const [primitive, record] of records.entries()) {
    const local = localContactDirection(record.matrix, direction);
    if (!local) throw new Error('A mesh with a degenerate transform cannot carry a contact direction');
    for (let vertex = 0; vertex < record.positions.length / 3; vertex++) {
      const origin = contactWitnessOrigin(record.positions, vertex, direction);
      const hits = physics.raycastAll(origin, direction, { maxDistance: contactWitnessDistance, solid: false });
      for (const hit of hits) {
        const receiver = bodies.get(hit.body);
        if (
          !receiver ||
          receiver.index === index ||
          !contactWitnessFacesSource(hit.normal, direction) ||
          !hitsPosedSurface(receiver.record, origin, direction, contactWitnessDistance)
        )
          continue;
        const { index: target } = receiver;
        const samples = supports.get(target) ?? [];
        if (!supports.has(target)) supports.set(target, samples);
        if (samples.length < 4 && !samples.some((sample) => sample.primitive === primitive && sample.vertex === vertex))
          samples.push({ primitive, vertex, target: { node: target }, direction: local });
      }
    }
  }
  return supports;
}

/** Author contact witnesses for a static GLB. The per-frame solver still validates the baked results during capture. */
export async function tagModelContacts(bytes, { anchor, direction = [0, -1, 0] } = {}) {
  const length = Math.hypot(...direction);
  if (direction.length !== 3 || !Number.isFinite(length) || !length)
    throw new TypeError('Contact direction must have three finite components and be nonzero');
  const down = direction.map((value) => value / length);
  const original = splitGLB(bytes);
  if (original.json.nodes?.some((node) => node.extensions?.KHR_physics_rigid_bodies?.motion))
    throw new Error('Automatic contact authoring requires static colliders');
  const parts = splitGLB(bakeModelBoundaries(bytes).bytes);
  await Physics.load();
  using physics = new Physics(null);
  const { models, bodies } = modelSurfaces(parts, physics);
  verifyPosedOverlap(bodies);

  const supports = new Map();
  for (const [i, model] of models) {
    const authored = model.metadata.contact;
    if (authored === undefined) {
      supports.set(i, candidates(i, model.records, bodies, physics, down));
      continue;
    }
    const targets = new Map();
    if (authored.mode !== 'fixed') {
      if (
        !['supported', 'attached'].includes(authored.mode) ||
        !Array.isArray(authored.samples) ||
        !authored.samples.length
      )
        throw new Error(`Invalid authored contact on ${model.name}`);
      for (const sample of authored.samples) {
        const recipient = models.get(sample.target?.node);
        const record = model.records[sample.primitive];
        const ray =
          record &&
          Array.isArray(sample.direction) &&
          sample.direction.length === 3 &&
          Math.abs(Math.hypot(...sample.direction) - 1) <= 1e-5
            ? contactDirection(record.matrix, sample.direction)
            : undefined;
        if (
          !recipient ||
          recipient === model ||
          sample.target.model !== undefined ||
          !Number.isInteger(sample.primitive) ||
          !record ||
          !Number.isInteger(sample.vertex) ||
          sample.vertex < 0 ||
          sample.vertex >= record.positions.length / 3 ||
          !Array.isArray(ray) ||
          ray.length !== 3 ||
          !ray.every(Number.isFinite) ||
          Math.abs(Math.hypot(...ray) - 1) > 1e-5
        )
          throw new Error(`Unresolved authored contact on ${model.name}`);
        const origin = contactWitnessOrigin(record.positions, sample.vertex, ray);
        const hit = recipient.records.some((receiver) => {
          const q = physics.raycastCollider(receiver.body.colliders[0], origin, ray, {
            maxDistance: contactWitnessDistance,
            solid: false,
          });
          return (
            q &&
            contactWitnessFacesSource(q.normal, ray) &&
            hitsPosedSurface(receiver, origin, ray, contactWitnessDistance)
          );
        });
        if (!hit) throw new Error(`Missing authored contact on ${model.name}`);
        targets.set(sample.target.node, []);
      }
    }
    supports.set(i, targets);
  }

  const metadata = ((parts.json.extras ??= {}).margo ??= {});
  const roots =
    anchor !== undefined
      ? [...models].filter(([, model]) => model.name === anchor).map(([i]) => i)
      : metadata.worldAnchor !== undefined
        ? [metadata.worldAnchor]
        : [...models.keys()].filter((i) => !supports.get(i).size);
  if (roots.length !== 1 || !models.has(roots[0]))
    throw new Error('No unique world anchor among the active meshes; choose one with --anchor');
  const [root] = roots;
  if (
    (metadata.worldAnchor !== undefined && metadata.worldAnchor !== root) ||
    (models.get(root).metadata.contact && models.get(root).metadata.contact.mode !== 'fixed') ||
    [...models].some(([i, model]) => i !== root && model.metadata.contact?.mode === 'fixed')
  )
    throw new Error('The chosen world anchor conflicts with authored contacts');
  metadata.worldAnchor = root;
  models.get(root).metadata.contact = { mode: 'fixed' };

  const dependents = new Map();
  for (const [i, options] of supports) {
    for (const [target, samples] of options) {
      if (!dependents.has(target)) dependents.set(target, []);
      dependents.get(target).push({ i, samples });
    }
  }
  const reached = new Set([root]);
  for (const support of reached) {
    for (const { i, samples } of dependents.get(support) ?? []) {
      if (reached.has(i)) continue;
      const { metadata } = models.get(i);
      metadata.contact ??= { mode: 'supported', samples };
      reached.add(i);
    }
  }
  const unsupported = [...models].filter(([i]) => !reached.has(i)).map(([, model]) => model.name);
  if (unsupported.length) throw new Error(`No verified support path to the world anchor for ${unsupported.join(', ')}`);
  return { bytes: joinGLB(parts), anchor: models.get(root).name, taggedMeshes: reached.size };
}

/**
 * Seat a certified single-anchor static model on a second certified model's foundation. Placement belongs in the
 * exported nodes, including a parent if needed. The named receiver must be the scene's live world anchor.
 */
export async function tagFoundationSeat(bytes, { foundation, model }) {
  if (typeof model !== 'string' || !model.trim() || !foundation)
    throw new TypeError('Seating needs the named foundation model and its exported GLB');
  const source = splitGLB(bytes),
    target = splitGLB(foundation);
  const named = target.json.extras?.margo?.contactModel;
  if (named !== undefined && named !== model)
    throw new Error('The requested foundation name disagrees with its authored contact model name');
  const from = source.json.extras?.margo?.worldAnchor;
  const into = target.json.extras?.margo?.worldAnchor;
  for (const [parts, anchor] of [
    [source, from],
    [target, into],
  ]) {
    const fixed = (parts.json.nodes ?? []).filter((node) => node.extras?.margo?.contact?.mode === 'fixed');
    if (
      !Number.isSafeInteger(anchor) ||
      fixed.length !== 1 ||
      fixed[0] !== parts.json.nodes[anchor] ||
      fixed[0].mesh === undefined
    )
      throw new Error('Seating requires one model-authored mesh anchor in each input');
  }
  await Physics.load();
  using physics = new Physics(null);
  const a = modelSurfaces(source, physics),
    b = modelSurfaces(target, physics);
  const base = a.models.get(from),
    receiver = b.models.get(into);
  if (!base || !receiver) throw new Error('Both authored anchors must be visible');
  verifyPosedOverlap(new Map([...a.bodies, ...b.bodies]));
  const surfaces = new Map(receiver.records.map((record) => [record.body, b.bodies.get(record.body)]));
  const found = candidates(-1, base.records, surfaces, physics, [0, -1, 0]).get(into);
  if (!found?.length) throw new Error(`No verified foundation bearing for ${base.name} on ${receiver.name}`);
  base.metadata.contact = {
    mode: 'supported',
    samples: found.map((sample) => ({
      ...sample,
      target: { model, node: into },
    })),
  };
  delete source.json.extras.margo.worldAnchor;
  return { bytes: joinGLB(source), source: from, receiver: into, samples: found.length };
}

async function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { anchor: { type: 'string' }, direction: { type: 'string' } },
  });
  if (positionals.length !== 2)
    throw new TypeError(
      'Usage: node tools/shot/contact-tag.mjs source.glb tagged.glb [--anchor Mesh] [--direction 0,-1,0]',
    );
  const direction = values.direction?.split(',').map((part) => (part.trim() ? Number(part) : NaN));
  const result = await tagModelContacts(readFileSync(positionals[0]), { anchor: values.anchor, direction });
  const target = resolve(positionals[1]);
  const temp = mkdtempSync(join(dirname(target), '.contact-tag-'));
  const staged = join(temp, 'model.glb');
  try {
    writeFileSync(staged, result.bytes, { flag: 'wx' });
    linkSync(staged, target);
  } finally {
    rmSync(staged, { force: true });
    rmdirSync(temp);
  }
  console.log(`Authored ${result.taggedMeshes} meshes with ${result.anchor} as the world anchor`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
