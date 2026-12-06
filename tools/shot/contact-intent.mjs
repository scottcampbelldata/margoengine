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
// joints.json: { "<node name>": { "joint": "slide" | "hinge", "axis": 0 | 1 | 2, "range": [min, max], "guide"?: "<name>" } }
// Exits 0 when converted, 1 when a joint names no node or an animated node has no joint, 2 when it cannot run.
import { readFileSync, writeFileSync } from 'node:fs';

const record = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The object holding a node's `margo:` tags: its extras (Blender custom properties) or extras.margo.properties. */
function tagsOf(holder) {
  if (!record(holder?.extras)) return [];
  const own = Object.keys(holder.extras).some((k) => k.startsWith('margo:')) ? [holder.extras] : [];
  const nested = holder.extras.margo?.properties;
  return record(nested) ? [...own, nested] : own;
}
const TARGET_KEYS = ['margo:contactTarget', 'margo:contactTargetModel', 'margo:contactTargetInstance'];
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

/**
 * Converts `doc` (a parsed glTF document) in place; `joints` maps node names to travel. Returns the report: nodes and
 * rows converted, joints written, and the problems (a joint naming no node, an animated node with no joint).
 */
export function convertContactPoints(doc, joints = {}) {
  const report = { nodes: 0, rows: 0, joints: 0, problems: [] };
  const byName = new Map((doc.nodes ?? []).map((n, i) => [n.name, i]));
  for (const node of doc.nodes ?? []) {
    for (const tags of tagsOf(node)) if (toIntent(tags)) report.nodes++;
    for (const row of node.extras?.margo?.contact?.instances ?? []) if (record(row?.properties) && toIntent(row.properties)) report.rows++;
  }
  for (const [name, travel] of Object.entries(joints)) {
    const index = byName.get(name);
    if (index === undefined) {
      report.problems.push(`joint for ${name}: no node of that name`);
      continue;
    }
    const tags = tagsOf(doc.nodes[index])[0];
    if (!tags?.['margo:contact']) {
      report.problems.push(`joint for ${name}: the node has no margo:contact`);
      continue;
    }
    const { joint, axis = 0, range, guide } = travel ?? {};
    if ((joint !== 'slide' && joint !== 'hinge') || ![0, 1, 2].includes(axis) || !Array.isArray(range) || range.length !== 2 ||
      !range.every(Number.isFinite) || !(range[0] < range[1])) {
      report.problems.push(`joint for ${name}: needs joint slide or hinge, axis 0 to 2 and a range [min, max]`);
      continue;
    }
    Object.assign(tags, { 'margo:joint': joint, 'margo:jointAxis': axis, 'margo:jointRange': [...range], ...(guide ? { 'margo:jointGuide': guide } : {}) });
    report.joints++;
  }
  const animated = new Set((doc.animations ?? []).flatMap((a) => (a.channels ?? []).map((c) => c.target?.node)));
  for (const index of animated) {
    const node = doc.nodes?.[index];
    const tags = node && tagsOf(node)[0];
    if (tags?.['margo:contact'] && tags['margo:contact'] !== 'dynamic' && tags['margo:contact'] !== 'rolling' && tags['margo:joint'] === undefined)
      report.problems.push(`${node.name}: animated, but no joint can be inferred; add it to the joints file`);
  }
  return report;
}

/** A GLB's JSON and binary chunks (glTF 2.0, 4.4 GLB file format). */
function readGLB(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new TypeError('Not a glTF 2.0 GLB');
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
/** Converts the bytes of a GLB (or a .gltf's text): `{ bytes, report }`, the binary chunk copied unchanged. */
export function convertFile(bytes, joints, gltf = false) {
  if (gltf) {
    const json = JSON.parse(new TextDecoder().decode(bytes));
    const report = convertContactPoints(json, joints);
    return { bytes: new TextEncoder().encode(JSON.stringify(json)), report };
  }
  const { json, rest } = readGLB(bytes);
  const report = convertContactPoints(json, joints);
  return { bytes: writeGLB(json, rest), report };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(name);
    return at >= 0 ? args.splice(at, 2)[1] : undefined;
  };
  try {
    const jointsFile = option('--joints'), json = args.includes('--json');
    const [input, output] = args.filter((a) => !a.startsWith('--'));
    if (!input || !output) throw new TypeError('usage: contact-intent.mjs <in.glb|gltf> <out.glb|gltf> [--joints <joints.json>] [--json]');
    const joints = jointsFile ? JSON.parse(readFileSync(jointsFile, 'utf8')) : {};
    const { bytes, report } = convertFile(readFileSync(input), joints, input.endsWith('.gltf'));
    writeFileSync(output, bytes);
    console.log(json ? JSON.stringify(report) : `contact-intent: ${report.nodes} nodes and ${report.rows} instance rows to intent, ${report.joints} joints; ` +
      (report.problems.length ? `${report.problems.length} problems:\n  ${report.problems.join('\n  ')}` : 'no problems'));
    process.exitCode = report.problems.length ? 1 : 0;
  } catch (error) {
    console.error('contact-intent: cannot run: ' + error.message);
    process.exitCode = 2;
  }
}
