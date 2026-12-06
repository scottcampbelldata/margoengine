#!/usr/bin/env node
// The library asset rule as a gate (FORMAT.md of @margoengine/blender, "Library assets: what an asset may and may not
// hold"): certification and the Blender add-on's export run it on each file or asset folder before it enters the
// library. It checks with the engine's own rule (`@margoengine/gltf/asset` `assetRuleFindings`), so the gate, the
// certification and the library loader (`@margoengine/scenes/library` `loadLibraryAsset`) can never disagree.
//
//   node tools/asset-rule.mjs <file.glb|file.gltf|file.margo|asset folder>...
//
// An asset folder is checked through its asset.json: every part, with the manifest's declared exceptions applied as
// the loader applies them. Exit 0: every input passes. Exit 1: findings (each printed with its code, node and tag).
// Exit 2: an input could not be checked (missing, unreadable, not a glTF, .margo or asset folder, or no input at all);
// a gate that cannot check never passes.
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assetRuleFindings } from '@margoengine/gltf/asset';
import { decodeMargoObjects } from '@margoengine/blender/objects';
import { parseAssetManifest } from '@margoengine/scenes/library';

/** The glTF document of one file: a `.glb` JSON chunk, a `.gltf`, or a `.margo` read as glTF. */
export async function readDocument(file) {
  const bytes = await readFile(file);
  if (/\.margo$/i.test(file))
    return decodeMargoObjects(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)).document;
  if (/\.glb$/i.test(file)) {
    if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(16) !== 0x4e4f534a)
      throw new TypeError(`${file} is not a binary glTF with a JSON chunk`);
    return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
  }
  if (/\.gltf$/i.test(file)) return JSON.parse(bytes.toString('utf8'));
  throw new TypeError(`${file} is not a .glb, .gltf or .margo file or an asset folder`);
}

/**
 * Checks `inputs` (files or asset folders). Returns `{ findings, unchecked }`: the findings no declared exception
 * covers (and each declared exception no finding matches), and the inputs that could not be checked, with the reason.
 */
export async function checkAssetRule(inputs) {
  const findings = [],
    unchecked = [];
  if (!inputs.length) unchecked.push({ input: '(none)', reason: 'no file or asset folder given' });
  for (const input of inputs) {
    try {
      if (!(await stat(input)).isDirectory()) {
        for (const f of assetRuleFindings(await readDocument(input))) findings.push({ input, ...f });
        continue;
      }
      const manifest = parseAssetManifest(JSON.parse(await readFile(join(input, 'asset.json'), 'utf8')), input);
      const declared = manifest.exceptions ?? [],
        used = new Set();
      for (const part of manifest.parts)
        for (const f of assetRuleFindings(await readDocument(part))) {
          const e = declared.find(
            (x) => x.code === f.code && (x.node ?? f.node) === f.node && (x.what ?? f.what) === f.what,
          );
          if (e) used.add(e);
          else findings.push({ input: part, ...f });
        }
      for (const e of declared)
        if (!used.has(e))
          findings.push({
            input,
            code: 'asset-stale-exception',
            node: e.node ?? '*',
            what: e.what ?? '*',
            message: `the declared exception ${e.code} (${e.gap}) matches nothing; remove it`,
          });
    } catch (error) {
      unchecked.push({ input, reason: error?.message ?? String(error) });
    }
  }
  return { findings, unchecked };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { findings, unchecked } = await checkAssetRule(process.argv.slice(2));
  for (const f of findings) console.log(`FAIL ${f.input}: ${f.message} (${f.code})`);
  for (const u of unchecked) console.error(`NOT CHECKED ${u.input}: ${u.reason}`);
  if (!unchecked.length && !findings.length) console.log(`PASS ${process.argv.length - 2} input(s)`);
  process.exitCode = unchecked.length ? 2 : findings.length ? 1 : 0;
}
