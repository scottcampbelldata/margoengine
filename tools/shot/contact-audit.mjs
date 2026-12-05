#!/usr/bin/env node
// Audits a model's authored contacts before any render, on the CPU: loads each glTF/GLB the way a film page does
// (decode with the margo: tags, the PBR model, bindGLTFCollisionSurfaces in one physics world), poses it at rest and
// lists every contact that misses (auditGLTFSceneContacts): node, instance, vertex, point, direction, target and the
// signed gap to the nearest receiver along the contact direction. Nothing draws: the GPU is a no-op stand-in.
//
//   node tools/shot/contact-audit.mjs <model.glb> [<other.gltf> ...] [--place <file>=<x,y,z,yawDeg | 16 numbers>]
//     [--terrain <grid.json>] [--json]
//
// Load every model the contacts name (a train with its line) for complete results; a target in a model not given is
// listed as unresolved. Two kinds of contact cannot be met at rest and are listed apart, never as misses or a pass:
// rolling treads of a model that is not placed (`notAtRest`: the train stands at its own origin, not on its rails) and
// contacts on the film's terrain when no grid is given (`needsTerrain`). Exits 1 when any contact misses, 2 when the
// audit cannot run, 3 when nothing misses but rolling contacts were not checkable, 4 when nothing else is left but
// terrain contacts.
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Engine, TransformStore } from '@margoengine/core/extension';
import { GLTFAsset, PBRModel } from '@margoengine/gltf/pbr-model';
import { instancing } from '@margoengine/gltf/pbr-instancing';
import { auditGLTFSceneContacts, bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { Physics } from '@margoengine/physics';
import { bindTerrainContacts } from '@margoengine/terrain/contact';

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

/** A model placement: `[x, y, z, yawDeg]` (yaw about +Y) or a rigid column-major 4x4, as a position and quaternion. */
export function placement(values) {
  const v = typeof values === 'string' ? values.split(',').map(Number) : values;
  if (!Array.isArray(v) || !(v.length === 4 || v.length === 16) || !v.every(Number.isFinite))
    throw TypeError('A placement is x,y,z,yawDeg or 16 numbers of a column-major 4x4');
  if (v.length === 4) {
    const half = (v[3] * Math.PI) / 360;
    return { position: v.slice(0, 3), quaternion: [0, Math.sin(half), 0, Math.cos(half)] };
  }
  // Rigid only: unit, orthogonal, right-handed columns (a scaled or sheared placement would misplace every contact).
  const c = [0, 4, 8].map((o) => v.slice(o, o + 3)), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const det = dot(c[0], [c[1][1] * c[2][2] - c[1][2] * c[2][1], c[1][2] * c[2][0] - c[1][0] * c[2][2], c[1][0] * c[2][1] - c[1][1] * c[2][0]]);
  if (c.some((a, i) => c.some((b, j) => Math.abs(dot(a, b) - (i === j)) > 1e-4)) || Math.abs(det - 1) > 1e-4 || v[3] || v[7] || v[11] || v[15] !== 1)
    throw TypeError('A 4x4 placement must be rigid (rotation and translation only)');
  // Rotation matrix to quaternion (Shoemake, "Animating rotation with quaternion curves", SIGGRAPH 1985).
  const [m00, m10, m20] = c[0], [m01, m11, m21] = c[1], [m02, m12, m22] = c[2], t = m00 + m11 + m22;
  let q;
  if (t > 0) { const s = 2 * Math.sqrt(t + 1); q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]; }
  else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]; }
  else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]; }
  else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]; }
  return { position: v.slice(12, 15), quaternion: q };
}

/**
 * A terrain heightfield for offline checks: `{ origin: [x, z], spacing, columns, rows, heights }`, heights in metres,
 * row-major with x along a row and z down the rows, sampled bilinearly (the clipmap draws triangles; at the grid's own
 * spacing the two differ by under the grid's curvature). Outside the grid no ground is drawn.
 */
export function terrainGrid({ origin, spacing, columns, rows, heights }) {
  if (!Array.isArray(origin) || origin.length !== 2 || !origin.every(Number.isFinite) || !(spacing > 0) ||
    !Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 2 ||
    heights?.length !== columns * rows || !Array.prototype.every.call(heights, Number.isFinite))
    throw TypeError('A terrain grid is { origin: [x, z], spacing > 0, columns >= 2, rows >= 2, heights: columns * rows finite numbers }');
  return {
    drawnHeightAt(x, z) {
      const u = (x - origin[0]) / spacing, w = (z - origin[1]) / spacing;
      if (!(u >= 0 && w >= 0 && u <= columns - 1 && w <= rows - 1)) return undefined;
      const i = Math.min(Math.floor(u), columns - 2), j = Math.min(Math.floor(w), rows - 2), fu = u - i, fw = w - j;
      const h = (a, b) => heights[(j + b) * columns + i + a];
      return (h(0, 0) * (1 - fu) + h(1, 0) * fu) * (1 - fw) + (h(0, 1) * (1 - fu) + h(1, 1) * fu) * fw;
    },
  };
}

/**
 * Loads `files`, places them, binds their collision surfaces in one world and returns every missed contact, with the
 * contacts that cannot be met at rest listed apart.
 * @param {string[]} files
 * @param {{ place?: Record<string, string | number[]>, terrain?: object }} [options] placements by file as given, and a
 *   terrain grid ({@link terrainGrid}) for contacts on the film's terrain
 * @returns {Promise<{ surfaces: number, misses: object[], notAtRest: object[], needsTerrain: object[] }>}
 */
export async function auditContacts(files, { place = {}, terrain } = {}) {
  if (!files.length) throw Error('Name at least one model to audit');
  for (const file of Object.keys(place)) if (!files.includes(file)) throw Error('A placement names a model not audited: ' + file);
  await Physics.load();
  const store = await TransformStore.create(1 << 16);
  const engine = new Engine({ width: 8, height: 8, clientWidth: 8, clientHeight: 8 }, store,
    { backend: 'webgpu', gpu: inertDevice(), add() {}, remove() {}, render() {}, dispose() {} }, { position: [0, 0, 4], target: [0, 0, 0] }, null);
  using world = new Physics(null);
  const bindings = [], labels = new Map(), placed = new Set();
  let ground;
  try {
    for (const file of files) {
      const { doc, buffers } = readModel(file);
      for (const b of doc.buffers ?? []) delete b.uri;
      const asset = new GLTFAsset(doc, buffers, undefined, { instancing }, 2 ** 31);
      await asset.decode();
      const model = new PBRModel(engine, asset, []);
      if (place[file] !== undefined) {
        const { position, quaternion } = placement(place[file]);
        model.root.setPosition(position).setQuaternion(quaternion);
        engine.store.tick();
        for (const node of model.nodes) placed.add(node.name);
      }
      // The scene verifier walks the engine's drawn meshes; the models register theirs as they are built.
      const binding = bindGLTFCollisionSurfaces(model, world);
      bindings.push(binding);
      let k = 0;
      for (const p of model.primitives)
        for (let i = 0; i < (p.instances?.count ?? 1); i++) labels.set(binding.bodies[k++], p.instances ? `${p.node.name} instance ${i}` : p.node.name);
    }
    ground = terrain && bindTerrainContacts(engine, terrainGrid(terrain), { holes: false });
    const { surfaces, misses: all } = auditGLTFSceneContacts(engine);
    const misses = [], notAtRest = [], needsTerrain = [];
    for (const m of all) {
      if (m.mode === 'rolling' && !placed.has(m.name)) notAtRest.push(m);
      else if (!terrain && (m.target === 'terrain' || m.target?.model === 'terrain')) needsTerrain.push(m);
      else misses.push(m);
    }
    // What the point does meet along its direction, whatever the declared target: the asset fix names it.
    for (const m of misses) if (m.point && m.direction) m.nearest = nearestAlong(world, labels, m);
    return { surfaces, misses, notAtRest, needsTerrain };
  } finally {
    ground?.dispose();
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
  const args = process.argv.slice(2), files = [], place = {};
  let json = false, terrain;
  try {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--json') json = true;
      else if (args[i] === '--place' || args[i] === '--terrain') {
        const value = args[++i];
        if (value === undefined) throw Error(args[i - 1] + ' needs a value');
        if (args[i - 1] === '--terrain') terrain = JSON.parse(readFileSync(value, 'utf8'));
        else {
          const at = value.lastIndexOf('=');
          if (at < 1) throw Error('--place is <model-file>=<x,y,z,yawDeg or 16 numbers>');
          place[value.slice(0, at)] = value.slice(at + 1);
        }
      } else if (args[i].startsWith('--')) throw Error('Unknown option ' + args[i]);
      else files.push(args[i]);
    }
    const result = await auditContacts(files, { place, terrain });
    const { surfaces, misses, notAtRest, needsTerrain } = result;
    if (json) console.log(JSON.stringify(result, null, 1));
    else {
      console.log(`${surfaces} surfaces, ${misses.length} missed contact${misses.length === 1 ? '' : 's'}`);
      for (const [family, count] of missFamilies(misses)) console.log(`  ${count}\t${family}`);
      for (const m of misses) console.log(m.message + (m.nearest ? ` -> nearest ${m.nearest.name} at ${m.nearest.gap} m` : ' -> nothing within 1 m'));
      if (notAtRest.length)
        console.log(`${notAtRest.length} rolling contact${notAtRest.length === 1 ? '' : 's'} not checkable at rest (${missFamilies(notAtRest).length} nodes): place the model on its track with --place <file>=<x,y,z,yawDeg>`);
      if (needsTerrain.length)
        console.log(`${needsTerrain.length} contact${needsTerrain.length === 1 ? '' : 's'} need the film terrain (${missFamilies(needsTerrain).length} nodes): give its grid with --terrain <grid.json>`);
    }
    process.exitCode = misses.length ? 1 : notAtRest.length ? 3 : needsTerrain.length ? 4 : 0;
  } catch (error) {
    console.error(error?.stack ?? error);
    process.exitCode = 2;
  }
}
