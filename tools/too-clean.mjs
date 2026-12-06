#!/usr/bin/env node
// The "too clean" gate (docs/vehicle-library.md, "Imperfections"): every library asset (generated, converted or
// cleaned) shows its service. It reads each asset folder's asset.json wear record and the wear masks (COLOR_0) of the
// LOD0 meshes in its glTF parts, and runs the engine's own rule (`@margoengine/vehicles/wear` `wearFindings`) over the
// whole set, so identical instances across a consist or fleet are caught too.
//
//   node tools/too-clean.mjs <asset folder | folder holding asset folders at any depth>...
//
// Exit 0: every asset passes. Exit 1: findings (each printed with its code: wear-missing, wear-invalid, wear-clean,
// wear-uniform, wear-identical, wear-stale). Exit 2: an input could not be checked (missing, unreadable, no
// asset.json, a .glb with no asset.json, a part that is not a .glb, or no asset at all); a gate that cannot check never
// passes.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseAssetManifest } from '@margoengine/scenes/library';
import { wearFindings } from '@margoengine/vehicles/wear';

const COMPONENTS = {
  5120: [Int8Array, 127],
  5121: [Uint8Array, 255],
  5122: [Int16Array, 32767],
  5123: [Uint16Array, 65535],
  5126: [Float32Array, 1],
};
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** The JSON and BIN chunks of a .glb. */
export function splitGlb(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a)
    throw new TypeError('not a binary glTF with a JSON chunk');
  const jsonLength = view.getUint32(12, true),
    json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const at = 20 + jsonLength,
    bin =
      at + 8 <= bytes.length && view.getUint32(at + 4, true) === 0x004e4942
        ? bytes.subarray(at + 8, at + 8 + view.getUint32(at, true))
        : undefined;
  return { json, bin };
}

/** COLOR_0 of each LOD0 mesh node as RGBA floats, in node order. A colour without alpha reads alpha 1. */
export function lod0Masks({ json, bin }) {
  const out = [];
  for (const node of json.nodes ?? []) {
    if (typeof node.name !== 'string' || !/_lod0$/.test(node.name) || node.mesh === undefined) continue;
    for (const primitive of json.meshes[node.mesh].primitives) {
      const index = primitive.attributes?.COLOR_0;
      if (index === undefined) {
        out.push(new Float32Array(0));
        continue;
      }
      const accessor = json.accessors[index],
        view = json.bufferViews[accessor.bufferView],
        [Type, max] = COMPONENTS[accessor.componentType],
        width = WIDTH[accessor.type];
      if (!bin || !Type || !(width === 3 || width === 4)) throw new TypeError(`COLOR_0 of ${node.name} cannot be read`);
      const size = Type.BYTES_PER_ELEMENT,
        stride = view.byteStride ?? width * size,
        start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
        data = new DataView(bin.buffer, bin.byteOffset, bin.byteLength),
        masks = new Float32Array(accessor.count * 4);
      const read = {
        1: (o) => data.getUint8(o),
        2: (o) => data.getUint16(o, true),
        4: (o) => data.getFloat32(o, true),
      }[size];
      for (let i = 0; i < accessor.count; i++)
        for (let c = 0; c < 4; c++) masks[i * 4 + c] = c < width ? read(start + i * stride + c * size) / max : 1;
      out.push(masks);
    }
  }
  return out;
}

/**
 * Every asset folder (one holding asset.json) at or under `input`, at any depth. A folder holding a .glb but no
 * asset.json makes the input unchecked: a library asset is never skipped for want of its manifest.
 */
async function assetFolders(input) {
  if (!(await stat(input)).isDirectory()) throw new TypeError('is not a folder');
  const found = [],
    strays = [];
  const walk = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true });
    if (entries.some((e) => e.isFile() && e.name === 'asset.json')) return void found.push(dir);
    if (entries.some((e) => e.isFile() && /.glb$/i.test(e.name))) strays.push(dir);
    for (const e of entries) if (e.isDirectory()) await walk(join(dir, e.name));
  };
  await walk(input);
  if (strays.length) throw new TypeError(`holds .glb files with no asset.json in ${strays.join(', ')}; give each asset its manifest`);
  if (!found.length) throw new TypeError('holds no asset.json and no asset folders');
  return found;
}

/**
 * Checks `inputs` (asset folders, or folders of asset folders) as one set. Returns `{ findings, unchecked, checked }`.
 */
export async function checkTooClean(inputs) {
  const assets = [],
    unchecked = [];
  if (!inputs.length) unchecked.push({ input: '(none)', reason: 'no asset folder given' });
  for (const input of inputs) {
    let folders;
    try {
      folders = await assetFolders(input);
    } catch (error) {
      unchecked.push({ input, reason: error?.message ?? String(error) });
      continue;
    }
    for (const folder of folders)
      try {
        const raw = JSON.parse(await readFile(join(folder, 'asset.json'), 'utf8')),
          manifest = parseAssetManifest(raw, folder),
          masks = [];
        for (const part of manifest.parts) {
          if (!/\.glb$/i.test(part))
            throw new TypeError(`part ${part} is not a .glb; the gate reads wear masks from glTF binaries`);
          masks.push(...lod0Masks(splitGlb(new Uint8Array(await readFile(part)))));
        }
        assets.push({ id: manifest.id, record: raw.imperfections, masks });
      } catch (error) {
        unchecked.push({ input: folder, reason: error?.message ?? String(error) });
      }
  }
  if (!assets.length && !unchecked.length) unchecked.push({ input: inputs.join(' '), reason: 'no asset was checked' });
  return { findings: wearFindings(assets), unchecked, checked: assets.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { findings, unchecked, checked } = await checkTooClean(process.argv.slice(2));
  for (const f of findings) console.log(`FAIL ${f.message} (${f.code})`);
  for (const u of unchecked) console.error(`NOT CHECKED ${u.input}: ${u.reason}`);
  if (!unchecked.length && !findings.length) console.log(`PASS ${checked} asset(s)`);
  process.exitCode = unchecked.length ? 2 : findings.length ? 1 : 0;
}
