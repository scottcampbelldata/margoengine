#!/usr/bin/env node
// Certifies a place: runs the place checks (packages/scenes/src/place-certify.ts) and, with --certify, writes the record
// into the place file. A place folder holds `asset.json` (its manifest, `data` naming the margo-place file and `parts` its
// glTF models) like any library asset.
//
//   node tools/place-certify.mjs <place folder>... [--certify] [--ground <module.mjs>] [--json]
//
//   contacts   the contact audit (tools/shot/contact-audit.mjs `auditContacts`) over the folder's glTF parts, which covers
//              every level-of-detail state of them; its total is applied to every era and level of the place. Parts that
//              are not .glb/.gltf, or no part declaring contact intent, leave the check NOT RUN.
//   corridor   needs `--ground <module>`: a module exporting `drawnHeight(x, z)` (the ground the terrain corridor band
//              draws under the place's rail lines, e.g. the stream's `corridorHeightAt`) and/or `waterDepth(x, z)` (a sea
//              lane's depth). A route with no function for it is NOT RUN.
//   headless   built in, no GPU.
// Exit 0 when every folder passes, 1 when any check fails, 2 when none failed but a check could not run (NOT RUN never
// certifies). Fails closed: a folder it cannot read is NOT RUN.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { certifyPlace, parsePlaceData, placeFile } from '@margoengine/scenes/place-route';
import { parseAssetManifest } from '@margoengine/scenes/library';

/** Runs the checks on the place folder; resolves `{ folder, id, result, checks, certified? }`. */
export async function certifyFolder(folder, { certify = false, ground, engine } = {}) {
  const report = { folder, id: null, result: 'not-run', checks: [] };
  let manifest, file, place;
  try {
    manifest = parseAssetManifest(JSON.parse(readFileSync(join(folder, 'asset.json'), 'utf8')), folder);
    report.id = manifest.id;
    if (!manifest.data) throw new Error('asset.json names no data file; add "data": "place.json"');
    file = join(folder, manifest.data.replace(/^.*[\/]/, ''));
    place = parsePlaceData(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    report.checks.push({ name: 'manifest', result: 'not-run', details: [error?.message ?? String(error)] });
    return report;
  }
  const commit = engine ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8', timeout: 30_000 }).trim();
  const evidence = { engine: commit };
  const eras = Object.entries(place.eras).filter(([, e]) => e.built.length).map(([era]) => era);
  if (eras.length) {
    try {
      if (manifest.parts.some((p) => !/\.(glb|gltf)$/i.test(p))) throw new Error('the contact audit reads glTF parts only; export the parts as .glb');
      const { auditContacts } = await import('./shot/contact-audit.mjs');
      const { surfaces, misses } = await auditContacts(manifest.parts);
      evidence.contacts = [];
      for (const era of eras) for (let lod = 0; lod < (place.lods ?? 1); lod++) evidence.contacts.push({ era, lod, checked: surfaces ?? 0, missed: misses.length });
    } catch (error) {
      report.checks.push({ name: 'contacts', result: 'not-run', details: [error?.message ?? String(error)] });
      evidence.contacts = undefined;
    }
  }
  if (ground) {
    try {
      const mod = await import(pathToFileURL(resolve(ground)).href);
      if (typeof mod.drawnHeight === 'function') evidence.drawnHeight = mod.drawnHeight;
      if (typeof mod.waterDepth === 'function') evidence.waterDepth = mod.waterDepth;
    } catch (error) {
      report.checks.push({ name: 'corridor', result: 'not-run', details: [`--ground ${ground}: ${error?.message ?? String(error)}`] });
    }
  }
  const out = certifyPlace(place, evidence);
  // A check that could not even start (reported above) is merged over the library's own NOT RUN for it.
  const own = new Set(report.checks.map((c) => c.name));
  report.checks.push(...out.checks.filter((c) => !own.has(c.name)));
  report.result = report.checks.some((c) => c.result === 'fail') ? 'fail' : report.checks.some((c) => c.result === 'not-run') ? 'not-run' : 'pass';
  if (certify && report.result === 'pass') {
    writeFileSync(file, JSON.stringify(placeFile(out.place), null, 2) + '\n');
    report.certified = commit;
  }
  return report;
}

export function formatReport(report) {
  const lines = [`${report.result.toUpperCase()} ${report.id ?? '(unreadable)'} ${report.folder}${report.certified ? ` certified on ${report.certified}` : ''}`];
  for (const c of report.checks) {
    lines.push(`  ${c.result.toUpperCase().padEnd(7)} ${c.name}`);
    for (const d of c.details) lines.push(`          ${d}`);
  }
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2), flags = new Set(['--certify', '--json']);
  const gi = args.indexOf('--ground'), ground = gi >= 0 ? args[gi + 1] : undefined;
  const folders = args.filter((a, i) => !a.startsWith("--") && (gi < 0 || i !== gi + 1));
  const unknown = args.filter((a) => a.startsWith('--') && !flags.has(a) && a !== '--ground');
  if (!folders.length || unknown.length || (gi >= 0 && !ground)) {
    console.error(`usage: node tools/place-certify.mjs <place folder>... [--certify] [--ground <module.mjs>] [--json]${unknown.length ? ` (unknown ${unknown.join(' ')})` : ''}`);
    process.exit(2);
  }
  const reports = [];
  for (const folder of folders) reports.push(await certifyFolder(resolve(folder), { certify: args.includes('--certify'), ground }));
  console.log(args.includes('--json') ? JSON.stringify(reports, null, 2) : reports.map(formatReport).join('\n'));
  process.exit(reports.some((r) => r.result === 'fail') ? 1 : reports.some((r) => r.result === 'not-run') ? 2 : 0);
}
