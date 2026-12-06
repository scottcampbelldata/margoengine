#!/usr/bin/env node
// Converts an asset's baked contact points into contact intent (packages/blender/FORMAT.md, Contact intent) without
// a Blender rebuild: each node keeps its mode and receivers (`margo:contact`, `margo:contactTarget`,
// `margo:contactTargetModel`, `margo:contactTargetInstance`, per instance row too) and loses `margo:contactPoints`;
// a per-point receiver list folds to its distinct receivers. Moving parts get their travel (`margo:joint`,
// `margo:jointAxis`, `margo:jointRange`, `margo:jointGuide`) from a joints file, as data; an animated node with no joint
// is reported. Only the JSON changes: a GLB's binary chunk, and so its geometry, textures and materials' data, is
// copied byte for byte.
//
//   node tools/shot/contact-intent.mjs <in.glb|gltf> <out.glb|gltf> [--joints <joints.json>] [--json]
//
// joints.json (the parts file), keyed by node name or "/pattern/": { "joint": "slide" | "hinge", "axis": 0 | 1 | 2,
// "range": [min, max] (an end may be "size" or "-size"), "guide"?: "<name>" } | { "cloth": "<FABRICS name>" } |
// { "driven": "<runtime>" } | { "hold": "<gap id>" }. A builder's margo:moving or margo:cloth = 1 marker needs an entry.
// Exits 0 when converted, 1 for a problem (a marked part with no entry, a joint naming no node, an animated node with no
// joint), 2 when it cannot run.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FABRICS } from '@margoengine/physics/soft';

const record = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The object holding a node's `margo:` tags: its extras (Blender custom properties) or extras.margo.properties. */
function tagsOf(holder) {
  if (!record(holder?.extras)) return [];
  const own = Object.keys(holder.extras).some((k) => k.startsWith('margo:')) ? [holder.extras] : [];
  const nested = holder.extras.margo?.properties;
  return record(nested) ? [...own, nested] : own;
}
const TARGET_KEYS = ['margo:contactTarget', 'margo:contactTargetModel', 'margo:contactTargetInstance'];
/** 3x3 column-major products and the linear part of a glTF node's TRS (or matrix). */
const mul3 = (a, b) =>
  Array.from(
    { length: 9 },
    (_, i) =>
      a[i % 3] * b[3 * Math.floor(i / 3)] +
      a[3 + (i % 3)] * b[3 * Math.floor(i / 3) + 1] +
      a[6 + (i % 3)] * b[3 * Math.floor(i / 3) + 2],
  );
function trs3([x, y, z, w] = [0, 0, 0, 1], [sx, sy, sz] = [1, 1, 1]) {
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y + z * w),
    2 * (x * z - y * w),
    2 * (x * y - z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z + x * w),
    2 * (x * z + y * w),
    2 * (y * z - x * w),
    1 - 2 * (x * x + y * y),
  ].map((v, i) => v * [sx, sy, sz][Math.floor(i / 3)]);
}
/** Element `i` of accessor `index` as numbers (float, or normalized signed byte/short), or undefined without its data. */
function element(doc, buffers, index, i) {
  const a = doc.accessors?.[index],
    view = doc.bufferViews?.[a?.bufferView],
    data = buffers[view?.buffer];
  if (!a || !view || !data) return undefined;
  // A row past the accessor's count would read the next attribute's floats in an interleaved view.
  if (!(Number.isInteger(i) && i >= 0 && i < a.count)) return undefined;
  const n = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type],
    size = { 5126: 4, 5122: 2, 5120: 1 }[a.componentType];
  if (!n || !size) return undefined;
  const at = (view.byteOffset ?? 0) + (a.byteOffset ?? 0) + i * (view.byteStride || n * size);
  if (at + n * size > data.length) return undefined;
  const dv = new DataView(data.buffer, data.byteOffset + at, n * size);
  return Array.from({ length: n }, (_, k) =>
    size === 4
      ? dv.getFloat32(4 * k, true)
      : size === 2
        ? Math.max(dv.getInt16(2 * k, true) / 32767, -1)
        : Math.max(dv.getInt8(k) / 127, -1),
  );
}
/**
 * Whether a supported tag set bears down: some baked direction (mesh-local, FORMAT.md) points within 60 degrees of
 * gravity (-Y) under `linear`, the node's world linear map (times the instance row's). The same 60 degrees bound the
 * engine derives supported points with (scene-contacts.js); a part held against its receiver sideways is attached.
 */
function bearsDown(tags, linear) {
  const p = tags['margo:contactPoints'];
  if (!Array.isArray(p) || p.length < 6 || p.length % 6) return true;
  for (let i = 0; i < p.length; i += 6) {
    const d = [0, 1, 2].map((k) => linear[k] * p[i + 3] + linear[3 + k] * p[i + 4] + linear[6 + k] * p[i + 5]);
    if (-d[1] >= 0.5 * Math.hypot(...d)) return true;
  }
  return false;
}
/** Drops the points of one tag set and folds its per-point receiver lists to distinct receivers; true if it changed. */
function toIntent(tags) {
  if (tags['margo:contactPoints'] === undefined) return false;
  delete tags['margo:contactPoints'];
  const lists = TARGET_KEYS.filter((k) => Array.isArray(tags[k]));
  if (lists.length) {
    const n = tags[lists[0]].length;
    const at = (k, i) => (Array.isArray(tags[k]) ? tags[k][i] : tags[k]);
    const seen = new Map();
    for (let i = 0; i < n; i++) {
      const combo = TARGET_KEYS.map((k) => at(k, i));
      seen.set(JSON.stringify(combo), combo);
    }
    const combos = [...seen.values()];
    TARGET_KEYS.forEach((k, j) => {
      if (tags[k] === undefined && combos.every((c) => c[j] === undefined)) return;
      tags[k] = combos.length === 1 ? combos[0][j] : combos.map((c) => c[j]);
    });
  }
  return true;
}

/** The extent of node `index`'s mesh along local axis `axis` (POSITION accessor min/max), or NaN with no mesh. */
function extent(doc, index, axis) {
  const mesh = doc.meshes?.[doc.nodes[index]?.mesh];
  let lo = Infinity,
    hi = -Infinity;
  for (const p of mesh?.primitives ?? []) {
    const a = doc.accessors?.[p.attributes?.POSITION];
    if (Array.isArray(a?.min) && Array.isArray(a?.max))
      (lo = Math.min(lo, a.min[axis])), (hi = Math.max(hi, a.max[axis]));
  }
  return hi >= lo ? hi - lo : NaN;
}

/**
 * The parts file entry for `name`: its exact key, else the one `/pattern/` key that matches. `{ entry, key }`, or
 * `{ problem }` when two patterns match.
 */
function entryFor(parts, name) {
  if (Object.hasOwn(parts, name) && !name.startsWith('/')) return { entry: parts[name], key: name };
  const hits = Object.keys(parts).filter(
    (k) => k.length > 2 && k.startsWith('/') && k.endsWith('/') && new RegExp(k.slice(1, -1)).test(name),
  );
  if (hits.length > 1)
    return { problem: `${name}: matches ${hits.join(' and ')} in the parts file; make one pattern specific` };
  return hits.length ? { entry: parts[hits[0]], key: hits[0] } : {};
}

/**
 * Converts `doc` (a parsed glTF document) in place. `parts` (the parts file) says what each moving part is, by exact
 * node name or `/pattern/` key: a joint (`{ joint: 'slide' | 'hinge', axis, range: [min, max], guide? }`, where a range
 * end may be `'size'` or `'-size'`, the part's mesh extent along the axis), cloth (`{ cloth: <FABRICS name> }`, its faces
 * on its receiver pinned), moved by a runtime (`{ driven: <who> }`, for example a bogie the rail runtime poses) or held
 * closed pending an asset fix (`{ hold: <gap id> }`). The builder's `margo:moving` and `margo:cloth: 1` markers are
 * removed; every node carrying one needs an entry. The entry's tags go on the node with `margo:contact` (the marked
 * node, or its one child that has it). Returns the report: nodes and rows converted, joints, cloth, driven and held
 * parts written, and the problems.
 */
export function convertContactPoints(doc, parts = {}, fabrics = [], buffers = []) {
  const report = { nodes: 0, rows: 0, joints: 0, cloth: 0, driven: 0, attached: [], held: [], problems: [] };
  const nodes = doc.nodes ?? [];
  const parent = new Map(nodes.flatMap((n, i) => (n.children ?? []).map((c) => [c, i])));
  const world = (i) => {
    const n = nodes[i],
      m = n.matrix;
    const own = Array.isArray(m) ? [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]] : trs3(n.rotation, n.scale);
    return parent.has(i) ? mul3(world(parent.get(i)), own) : own;
  };
  // A supported tag set whose baked directions do not bear down (within 60 degrees of gravity) is held against its
  // receiver: attached (FORMAT.md, Contact intent). Judged before the points are dropped, at the node's world pose and
  // each instance row's; a row the binary cannot be read for is a problem, never a guess.
  // An instanced node has one mode for all its rows (the loader's rule), so rows that bear down beside rows held
  // sideways cannot both be right: that is a problem naming the sideways rows, never a guess.
  const settle = (tags, linears, label, quiet = false) => {
    if (tags['margo:contact'] !== 'supported' || tags['margo:contactPoints'] === undefined) return;
    if (linears.some((l) => !l))
      return report.problems.push(`${label}: its instance rotation cannot be read to judge which way it bears`);
    const bears = linears.map((l) => bearsDown(tags, l));
    if (!bears.some(Boolean)) return (tags['margo:contact'] = 'attached'), report.attached.push(label);
    const sideways = bears.flatMap((b, i) => (b ? [] : [i]));
    if (sideways.length && !quiet)
      report.problems.push(
        `${label}: instance rows ${sideways.join(', ')} are held sideways while the others bear down; one instanced object has one mode, so move those rows to an object of their own (attached)`,
      );
  };
  for (const [index, node] of nodes.entries()) {
    const instancing = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
    const linear = world(index),
      count = instancing ? (doc.accessors?.[instancing.ROTATION ?? instancing.SCALE]?.count ?? 0) : 0;
    const row = (i) => {
      if (!instancing || (instancing.ROTATION === undefined && instancing.SCALE === undefined)) return linear;
      const q = instancing.ROTATION === undefined ? [0, 0, 0, 1] : element(doc, buffers, instancing.ROTATION, i);
      const s = instancing.SCALE === undefined ? [1, 1, 1] : element(doc, buffers, instancing.SCALE, i);
      return q && s ? mul3(linear, trs3(q, s)) : undefined;
    };
    const rows = instancing && count ? Array.from({ length: count }, (_, i) => row(i)) : [linear];
    const listed = (node.extras?.margo?.contact?.instances ?? []).filter((r) => record(r?.properties));
    // With rows of its own, the rows say which way each bears and are reported once, below.
    for (const tags of tagsOf(node)) settle(tags, rows, node.name ?? `node ${index}`, listed.length > 0);
    for (const r of listed)
      settle(r.properties, [row(r.instance ?? 0)], `${node.name ?? `node ${index}`} instance ${r.instance ?? 0}`);
    const modes = new Set(listed.map((r) => r.properties['margo:contact']));
    if (modes.has('supported') && modes.has('attached'))
      report.problems.push(
        `${node.name ?? `node ${index}`}: instance rows ${listed.filter((r) => r.properties['margo:contact'] === 'attached').map((r) => r.instance ?? 0).join(', ')} are held sideways while the others bear down; one instanced object has one mode, so move those rows to an object of their own (attached)`,
      );
  }
  for (const node of nodes) {
    for (const tags of tagsOf(node)) if (toIntent(tags)) report.nodes++;
    const contact = node.extras?.margo?.contact;
    if (record(contact)) {
      // The exporter's resolved copy (mode, targets, points) is derived data: the loader rebuilds it from the tags.
      for (const key of ['mode', 'targets', 'points', 'samples']) delete contact[key];
      for (const row of contact.instances ?? []) {
        if (record(row?.properties) && toIntent(row.properties)) report.rows++;
        if (record(row)) delete row.contact;
      }
      if (!Object.keys(contact).length) delete node.extras.margo.contact;
      if (!Object.keys(node.extras.margo).length) delete node.extras.margo;
    }
  }
  // A part cannot be held by what it holds: receivers that lead back to the part (a glass held by its own wine) leave the
  // whole loop with nothing under it, so every one of them misses at the frame check. Judged after the points are dropped
  // and per-point receiver lists folded, so a list of receivers counts each one. A part rests when any of its receivers
  // is outside the parts it leads to (another model, the terrain, a part with no supported or attached tags); the parts
  // left over are held only by each other, and each loop among them is a problem, never a guess.
  const sets = new Map(),
    rowsOf = new Map(),
    key = (name, instance) => `${name}${instance === undefined ? '' : ` instance ${instance}`}`;
  for (const node of nodes) {
    const rows = (node.extras?.margo?.contact?.instances ?? []).filter((r) => record(r?.properties));
    const list = rows.length
      ? rows.map((r) => [r.properties, r.instance ?? 0])
      : tagsOf(node).map((t) => [t, undefined]);
    for (const [tags, instance] of list) {
      if (!['supported', 'attached'].includes(tags['margo:contact'])) continue;
      const k = key(node.name, instance);
      const n = Math.max(1, ...TARGET_KEYS.map((t) => (Array.isArray(tags[t]) ? tags[t].length : 1))),
        at = (t, i) => (Array.isArray(tags[t]) ? tags[t][i] : tags[t]);
      const on = Array.from({ length: n }, (_, i) =>
        at('margo:contactTargetModel', i) === undefined && typeof at('margo:contactTarget', i) === 'string'
          ? { name: at('margo:contactTarget', i), instance: at('margo:contactTargetInstance', i) }
          : null,
      );
      sets.set(k, on);
      (rowsOf.get(node.name) ?? rowsOf.set(node.name, []).get(node.name)).push(k);
    }
  }
  // A target with an instance is that row (or the object's own tags, which hold for every row); without one, an
  // instanced receiver is every row of it.
  const receivers = (r) =>
    r === null
      ? [null]
      : r.instance !== undefined
        ? [sets.has(key(r.name, r.instance)) ? key(r.name, r.instance) : sets.has(key(r.name)) ? key(r.name) : null]
        : (rowsOf.get(r.name) ?? [null]);
  const edges = new Map([...sets].map(([k, on]) => [k, on.flatMap(receivers)]));
  const rests = new Set();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [k, to] of edges)
      if (!rests.has(k) && to.some((t) => t === null || !edges.has(t) || rests.has(t))) rests.add(k), (grew = true);
  }
  const reported = new Set();
  for (const start of edges.keys()) {
    if (rests.has(start) || reported.has(start)) continue;
    // Every part that does not rest has a receiver that does not rest either: follow those to the loop.
    const path = [];
    let end = start;
    while (!path.includes(end) && !reported.has(end)) path.push(end), (end = edges.get(end).find((t) => !rests.has(t)));
    path.forEach((k) => reported.add(k));
    if (!path.includes(end)) continue;
    const cycle = path.slice(path.indexOf(end));
    report.problems.push(
      `${cycle.join(' -> ')} -> ${end}: each is held by the next, so nothing holds them; give one a receiver outside the loop`,
    );
  }
  const holder = (index) => {
    const own = tagsOf(nodes[index])[0];
    if (own?.['margo:contact']) return { index, tags: own };
    const kids = (nodes[index].children ?? []).filter((c) => tagsOf(nodes[c])[0]?.['margo:contact']);
    return kids.length === 1 ? { index: kids[0], tags: tagsOf(nodes[kids[0]])[0] } : null;
  };
  const apply = (index, entry, label) => {
    const at = holder(index);
    if (!at) return report.problems.push(`${label}: neither the node nor exactly one child has margo:contact`);
    if (!record(entry)) return report.problems.push(`${label}: give a joint, cloth, driven or hold entry`);
    if (typeof entry.hold === 'string' && entry.hold) return report.held.push(`${nodes[index].name} (${entry.hold})`);
    if (typeof entry.driven === 'string' && entry.driven) return report.driven++;
    if (entry.cloth !== undefined) {
      if (!fabrics.includes(entry.cloth))
        return report.problems.push(`${label}: cloth must name a fabric (${fabrics.join(', ')})`);
      at.tags['margo:cloth'] = entry.cloth;
      return report.cloth++;
    }
    const { joint, axis = 0, guide } = entry;
    const range = Array.isArray(entry.range)
      ? entry.range.map((r) =>
          r === 'size' ? extent(doc, at.index, axis) : r === '-size' ? -extent(doc, at.index, axis) : r,
        )
      : entry.range;
    if (
      (joint !== 'slide' && joint !== 'hinge') ||
      ![0, 1, 2].includes(axis) ||
      !Array.isArray(range) ||
      range.length !== 2 ||
      !range.every(Number.isFinite) ||
      !(range[0] < range[1])
    )
      return report.problems.push(`${label}: needs joint slide or hinge, axis 0 to 2 and a range [min, max]`);
    Object.assign(at.tags, {
      'margo:joint': joint,
      'margo:jointAxis': axis,
      'margo:jointRange': range.map((r) => +r.toFixed(6)),
      ...(guide ? { 'margo:jointGuide': guide } : {}),
    });
    report.joints++;
  };
  const done = new Set();
  for (const [index, node] of nodes.entries()) {
    const marks = tagsOf(node).filter((t) => t['margo:moving'] !== undefined || t['margo:cloth'] === 1);
    if (!marks.length) continue;
    const { entry, key, problem } = entryFor(parts, node.name ?? '');
    for (const t of marks) {
      delete t['margo:moving'];
      if (t['margo:cloth'] === 1) delete t['margo:cloth'];
    }
    if (problem) report.problems.push(problem);
    else if (entry === undefined)
      report.problems.push(`${node.name}: a moving or cloth part with no entry in the parts file`);
    else apply(index, entry, `${key} for ${node.name}`), done.add(key);
  }
  for (const key of Object.keys(parts)) {
    if (done.has(key) || key.startsWith('/')) continue;
    const index = nodes.findIndex((n) => n.name === key);
    if (index < 0) report.problems.push(`joint for ${key}: no node of that name`);
    else if (!tagsOf(nodes[index])[0]?.['margo:contact'])
      report.problems.push(`joint for ${key}: the node has no margo:contact`);
    else apply(index, parts[key], `joint for ${key}`);
  }
  const animated = new Set((doc.animations ?? []).flatMap((a) => (a.channels ?? []).map((c) => c.target?.node)));
  for (const index of animated) {
    const node = doc.nodes?.[index];
    const tags = node && tagsOf(node)[0];
    if (
      tags?.['margo:contact'] &&
      tags['margo:contact'] !== 'dynamic' &&
      tags['margo:contact'] !== 'rolling' &&
      tags['margo:joint'] === undefined
    )
      report.problems.push(`${node.name}: animated, but no joint can be inferred; add it to the joints file`);
  }
  return report;
}

/** A GLB's JSON and binary chunks (glTF 2.0, 4.4 GLB file format). */
function readGLB(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2)
    throw new TypeError('Not a glTF 2.0 GLB');
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) throw new TypeError('The GLB does not start with its JSON chunk');
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  return { json, rest: bytes.subarray(20 + jsonLength) };
}
/** The GLB of `json` followed by `rest` (the original binary chunk, header included) unchanged. */
export function writeGLB(json, rest) {
  let text = new TextEncoder().encode(JSON.stringify(json));
  const padded = new Uint8Array((text.length + 3) & ~3).fill(0x20);
  padded.set(text);
  text = padded;
  const out = new Uint8Array(20 + text.length + rest.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, text.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(text, 20);
  out.set(rest, 20 + text.length);
  return out;
}
/**
 * Converts the bytes of a GLB (or a .gltf's text, with `buffers` its buffers' bytes by index): `{ bytes, report }`, the
 * binary chunk copied unchanged.
 */
export function convertFile(bytes, joints, gltf = false, fabrics = [], buffers = []) {
  if (gltf) {
    const json = JSON.parse(new TextDecoder().decode(bytes));
    const report = convertContactPoints(json, joints, fabrics, buffers);
    return { bytes: new TextEncoder().encode(JSON.stringify(json)), report };
  }
  const { json, rest } = readGLB(bytes);
  // The BIN chunk (glTF 2.0, 4.4.3.3): its length, its type, then buffer 0's bytes.
  const head = rest.length >= 8 ? new DataView(rest.buffer, rest.byteOffset, 8) : null;
  const bin = head?.getUint32(4, true) === 0x004e4942 ? rest.subarray(8, 8 + head.getUint32(0, true)) : undefined;
  const report = convertContactPoints(json, joints, fabrics, bin ? [bin] : []);
  return { bytes: writeGLB(json, rest), report };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args.splice(at, 2)[1] : undefined;
  };
  try {
    const jointsFile = option('--joints'),
      json = args.includes('--json');
    const [input, output] = args.filter((a) => !a.startsWith('--'));
    if (!input || !output)
      throw new TypeError('usage: contact-intent.mjs <in.glb|gltf> <out.glb|gltf> [--joints <joints.json>] [--json]');
    const joints = jointsFile ? JSON.parse(readFileSync(jointsFile, 'utf8')) : {};
    const gltf = input.endsWith('.gltf'),
      text = readFileSync(input);
    const buffers = gltf
      ? (JSON.parse(text.toString('utf8')).buffers ?? []).map((b) =>
          b.uri && !b.uri.startsWith('data:')
            ? readFileSync(new URL(b.uri, pathToFileURL(dirname(input) + '/')))
            : undefined,
        )
      : [];
    const { bytes, report } = convertFile(text, joints, gltf, Object.keys(FABRICS), buffers);
    writeFileSync(output, bytes);
    console.log(
      json
        ? JSON.stringify(report)
        : `contact-intent: ${report.nodes} nodes and ${report.rows} instance rows to intent, ${report.joints} joints, ${report.cloth} cloth, ${report.driven} driven, ${report.attached.length} supported parts held sideways made attached, ${report.held.length} held${report.held.length ? ` (${report.held.join(', ')})` : ''}; ` +
            (report.problems.length
              ? `${report.problems.length} problems:\n  ${report.problems.join('\n  ')}`
              : 'no problems'),
    );
    process.exitCode = report.problems.length ? 1 : 0;
  } catch (error) {
    console.error('contact-intent: cannot run: ' + error.message);
    process.exitCode = 2;
  }
}
