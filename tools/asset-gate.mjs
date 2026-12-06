#!/usr/bin/env node
// The library export gate and certification (docs/vehicle-library.md, item 13): every check an asset folder must pass
// before it enters the library, run headless on the CPU by the Blender add-on's library export, the batch import
// cleanup (tools/asset-import.mjs) and certification. It runs the engine's own checks, never copies of them:
//
//   manifest   asset.json and its metadata (`@margoengine/scenes/library` `parseAssetManifest`, `meta` required)
//   lod-names  level-of-detail members named `<name>_lod0`, `<name>_lod1`, ... with no gap (`lodSwitch`'s rule)
//   asset-rule what an asset may hold (tools/asset-rule.mjs, `@margoengine/gltf/asset` `assetRuleFindings`)
//   contacts   the contact audit at rest over every LOD state (tools/shot/contact-audit.mjs `auditContacts`): no miss,
//              no two parts passing into each other (bar a declared embedding within its depth: the frame check's own
//              rule), and at least one declared contact; rolling and terrain contacts need a placement and are listed
//              as deferred to it (an asset cannot know the ground of the next film), never as passes
//   rail-spec  a rail vehicle's margo-rail-spec (`@margoengine/physics/rail` `readRailSpec`, then every vehicle's
//              complete car spec), its gauge the metadata's
//
//   node tools/asset-gate.mjs <asset folder>... [--certify] [--json]
//
// --certify writes `meta.certification` ({ result: 'pass', engine: <commit>, date }) into each passing folder's
// asset.json. Fails closed (AGENTS.md, "Every mandatory gate fails closed"): a check that cannot run is NOT RUN and the
// asset does not pass. Exit 0: every folder passes. 1: findings. 2: a check could not run, or no folder was given.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseAssetManifest, RAIL_KINDS } from '@margoengine/scenes/library';
import { checkAssetRule, readDocument } from './asset-rule.mjs';

/** The gate's checks, in the order they run. */
export const GATE_CHECKS = Object.freeze(['manifest', 'lod-names', 'asset-rule', 'contacts', 'rail-spec']);

/** LOD problems in node `names`: a level suffix in another spelling, a Blender duplicate suffix, or a gap in a group. */
export function lodNameFindings(names) {
  const findings = [],
    groups = new Map();
  for (const name of names) {
    if (/_lod\d+\.\d+$/i.test(name)) findings.push(`${name}: a duplicate suffix after the level; name it <name>_lodN`);
    else if (/_lod\d+$/i.test(name) && !/_lod\d+$/.test(name))
      findings.push(`${name}: write the level suffix as _lod<N> (lower case)`);
    const m = /^(.*)_lod(\d+)$/.exec(name);
    if (m) groups.set(m[1], [...(groups.get(m[1]) ?? []), Number(m[2])]);
  }
  for (const [base, levels] of groups) {
    levels.sort((a, b) => a - b);
    if (levels.some((level, i) => level !== i))
      findings.push(`${base}: levels ${levels.join(', ')}; number them _lod0, _lod1, ... with no gap or repeat`);
  }
  return findings;
}

async function contactCheck(parts, meta) {
  if (parts.some((p) => !/\.(glb|gltf)$/i.test(p)))
    return { result: 'not-run', details: ['the contact audit reads glTF parts only; export the parts as .glb'] };
  const { auditContacts } = await import('./shot/contact-audit.mjs');
  const { surfaces, misses, overlaps, notAtRest, needsTerrain } = await auditContacts(parts);
  // The frame check refuses parts that pass into each other, so certification must too (one rule, posed-overlap.js).
  if (!Array.isArray(overlaps)) return { result: 'not-run', details: ['the contact audit returned no overlap list'] };
  if (!surfaces)
    return { result: 'fail', details: ['no part declares contact intent (margo:contact): nothing was checked'] };
  // A part (meta.kind 'part') mounts on a host: a contact onto a surface class none of its own meshes draws, with no
  // model named, is met by the host it is placed on, so it is checked at placement like a terrain contact.
  const hosted = (m) =>
    meta?.kind === 'part' &&
    m.target?.surface &&
    m.target.model === undefined &&
    / no drawn \S+ surface/.test(m.message);
  const host = misses.filter(hosted),
    own = misses.filter((m) => !hosted(m));
  const deferred = { rolling: notAtRest.length, terrain: needsTerrain.length, host: host.length };
  const surfaceClasses = [...new Set(host.map((m) => m.target.surface))];
  return {
    result: own.length || overlaps.length ? 'fail' : 'pass',
    details: [
      ...own.map((m) => m.message + (m.nearest ? ` (nearest ${m.nearest.name} at ${m.nearest.gap} m)` : '')),
      ...overlaps.map((o) => o.message),
      ...(deferred.rolling || deferred.terrain || deferred.host
        ? [
            `deferred to placement: ${deferred.rolling} rolling, ${deferred.terrain} terrain, ${deferred.host} host contact(s)${surfaceClasses.length ? ` (a host drawing ${surfaceClasses.join(', ')})` : ''}`,
          ]
        : []),
    ],
    surfaces,
    deferred,
  };
}

async function railSpecCheck(meta) {
  if (!RAIL_KINDS.includes(meta.kind)) return { result: 'pass', details: [`not a rail vehicle (${meta.kind})`] };
  const { readRailSpec } = await import('@margoengine/physics/rail');
  const spec = readRailSpec(JSON.parse(readFileSync(meta.spec, 'utf8')));
  const details = [];
  for (const vehicle of spec.vehicles)
    try {
      spec.car(vehicle);
    } catch (error) {
      details.push(error.message);
    }
  if (spec.file.gauge.value !== meta.gauge)
    details.push(`the spec's gauge ${spec.file.gauge.value} is not the metadata's ${meta.gauge}`);
  return { result: details.length ? 'fail' : 'pass', details, typical: spec.typical, assumed: spec.assumed };
}

/**
 * Runs every gate check on the asset in `folder`. Resolves `{ folder, id, result, checks }`: `result` is `pass`, `fail`
 * (findings) or `not-run` (a check could not run); each check is `{ name, result, details }`. With `certify` a passing
 * folder's asset.json gains `meta.certification` on `engine` (a commit; default the checkout's HEAD).
 */
export async function gateAsset(folder, { certify = false, engine } = {}) {
  const checks = [],
    report = { folder, id: null, result: 'pass', checks };
  const run = async (name, fn) => {
    try {
      checks.push({ name, ...(await fn()) });
    } catch (error) {
      checks.push({ name, result: 'not-run', details: [error?.message ?? String(error)] });
    }
  };
  let manifest, raw;
  await run('manifest', () => {
    raw = JSON.parse(readFileSync(join(folder, 'asset.json'), 'utf8'));
    manifest = parseAssetManifest(raw, folder);
    report.id = manifest.id;
    return manifest.meta
      ? { result: 'pass', details: [] }
      : { result: 'fail', details: ['asset.json has no meta: give at least its kind'] };
  });
  if (!manifest) {
    // Nothing else can be read without the manifest: every other check is NOT RUN, never skipped.
    for (const name of GATE_CHECKS.slice(1))
      checks.push({ name, result: 'not-run', details: ['no readable asset.json'] });
  } else {
    await run('lod-names', async () => {
      const names = [];
      for (const part of manifest.parts)
        for (const node of (await readDocument(part)).nodes ?? []) if (node.name) names.push(node.name);
      const details = lodNameFindings(names);
      return { result: details.length ? 'fail' : 'pass', details };
    });
    await run('asset-rule', async () => {
      const { findings, unchecked } = await checkAssetRule([folder]);
      if (unchecked.length) return { result: 'not-run', details: unchecked.map((u) => `${u.input}: ${u.reason}`) };
      return {
        result: findings.length ? 'fail' : 'pass',
        details: findings.map((f) => `${f.input}: ${f.message} (${f.code})`),
      };
    });
    await run('contacts', () => contactCheck(manifest.parts, manifest.meta));
    await run('rail-spec', () =>
      manifest.meta ? railSpecCheck(manifest.meta) : { result: 'not-run', details: ['no meta'] },
    );
  }
  // A defect found is FAIL even when another check could not run: the asset is known bad, not merely unchecked.
  report.result = checks.some((c) => c.result === 'fail')
    ? 'fail'
    : checks.some((c) => c.result === 'not-run')
      ? 'not-run'
      : 'pass';
  if (certify && report.result === 'pass') {
    await run('certification', () => {
      const commit =
        engine ??
        execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: import.meta.dirname,
          encoding: 'utf8',
          timeout: 30_000,
        }).trim();
      raw.meta = { ...raw.meta, certification: { result: 'pass', engine: commit, date: new Date().toISOString() } };
      parseAssetManifest(raw, folder);
      writeFileSync(join(folder, 'asset.json'), JSON.stringify(raw, null, 2) + '\n');
      report.certified = commit;
      return { result: 'pass', details: [] };
    });
    if (checks.at(-1).result !== 'pass') report.result = 'not-run';
  }
  return report;
}

/** The report as text, one line per check and one per finding. */
export function formatGateReport(report) {
  const lines = [`${report.result.toUpperCase()} ${report.id ?? '(unreadable)'} ${report.folder}`];
  for (const c of report.checks) {
    lines.push(`  ${c.result.toUpperCase().padEnd(7)} ${c.name}`);
    for (const d of c.details ?? []) lines.push(`          ${d}`);
  }
  if (report.certified) lines.push(`  certified on engine ${report.certified}`);
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2),
    folders = args.filter((a) => !a.startsWith('--'));
  const unknown = args.filter((a) => a.startsWith('--') && !['--certify', '--json'].includes(a));
  if (unknown.length || !folders.length) {
    console.error(
      `usage: node tools/asset-gate.mjs <asset folder>... [--certify] [--json]${unknown.length ? ` (unknown ${unknown.join(' ')})` : ''}`,
    );
    process.exitCode = 2;
  } else {
    const reports = [];
    for (const folder of folders)
      reports.push(await gateAsset(resolve(folder), { certify: args.includes('--certify') }));
    console.log(args.includes('--json') ? JSON.stringify(reports, null, 1) : reports.map(formatGateReport).join('\n'));
    process.exitCode = reports.some((r) => r.result === 'not-run')
      ? 2
      : reports.some((r) => r.result === 'fail')
        ? 1
        : 0;
  }
}
