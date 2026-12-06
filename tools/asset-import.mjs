#!/usr/bin/env node
// Batch import cleanup (docs/vehicle-library.md, item 13): turns a folder of downloaded models (Tripo, Poly Haven,
// ambientCG, Smithsonian Open Access, Kenney, Quaternius) into library assets, as a render-runner script job on the dev
// PC (Blender never runs on the laptop):
//
//   node tools/asset-import.mjs --in <download folder> --out <folder> [--notices <file>] [--triangles <n>] [--minutes <n>]
//
// 1. Licence: each model needs a licence record, `<name>.licence.json` beside it or `licence.json` in its folder:
//    { "title", "author", "url", "licence": "CC0-1.0" | "CC-BY-4.0" | "CC-BY-3.0", "kind"?, "tags"?, "height"? (m),
//      "forward"? ("+z" | "-z" | "+x" | "-x", the file's front in glTF axes), "bakedLight"?, "generated"?, "maintenance"? }.
//    A model with no record, another licence, or generated (Tripo) with no real height is rejected before Blender.
// 2. Cleanup in headless Blender (tools/blender-addon/cleanup.py): scale, facing, triangle budget, UVs, baked light,
//    materials, LODs, Margo names, contact intent.
// 3. The export gate (tools/asset-gate.mjs, with --certify) on every result: passing assets go to <out>/accepted/<id>,
//    with a NOTICE.md; failures to <out>/rejected/<id> with gate-report.txt, so a person only sees what a script cannot
//    judge. <out>/report.md lists every input's verdict; <out>/notices.md holds the THIRD-PARTY-NOTICES rows of the
//    accepted assets, and --notices appends the new ones to that file (the library's notices).
// Exit 0 when every input got a verdict (accepted or rejected), 2 when there was no input, Blender could not run, or an
// input got no verdict (fails closed). The staging folder is deleted before it reports.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ASSET_LICENCES, MAINTENANCE_PRESETS } from '@margoengine/scenes/library';
import { formatGateReport, gateAsset } from './asset-gate.mjs';
import { runBlender } from './blender-run.mjs';

export const MODEL_FILES = /\.(glb|gltf|fbx|obj)$/i;
const FORWARDS = ['+z', '-z', '+x', '-x'];

/** A library id from a file or record name: lower case, other characters as one dash. */
export const slug = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** The model files under `folder` (any depth), sorted. */
export function modelFiles(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && MODEL_FILES.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

/** The problems of one licence record, empty when the library can take the model under it. */
export function licenceProblems(record) {
  const p = [],
    text = (v) => typeof v === 'string' && v.trim() !== '';
  if (typeof record !== 'object' || record === null) return ['the licence record is not a JSON object'];
  for (const f of ['title', 'author', 'url']) if (!text(record[f])) p.push(`no ${f}`);
  if (!ASSET_LICENCES.includes(record.licence))
    p.push(`licence ${JSON.stringify(record.licence)} is not one the library accepts (${ASSET_LICENCES.join(', ')})`);
  if (record.height !== undefined && !(typeof record.height === 'number' && record.height > 0))
    p.push('height must be metres above 0');
  if (record.generated === true && record.height === undefined)
    p.push('a generated model has no real size: give its height in metres');
  if (record.forward !== undefined && !FORWARDS.includes(record.forward))
    p.push(`forward must be one of ${FORWARDS.join(', ')}`);
  if (record.maintenance !== undefined && !MAINTENANCE_PRESETS.includes(record.maintenance))
    p.push(`maintenance must be one of ${MAINTENANCE_PRESETS.join(', ')}`);
  if (record.kind !== undefined && !(text(record.kind) && record.kind === record.kind.toLowerCase()))
    p.push('kind must be a lower-case word');
  if (record.tags !== undefined && !(Array.isArray(record.tags) && record.tags.every(text)))
    p.push('tags must be a list of words');
  return p;
}

/**
 * Plans the import of the models in `folder`: `{ items, rejected }`, each item what cleanup.py needs (file, unique id,
 * source, hints), each rejection `{ file, reason }`.
 */
export function planImport(folder, { triangles } = {}) {
  const items = [],
    rejected = [],
    ids = new Set();
  for (const file of modelFiles(folder)) {
    const own = file.replace(/\.[^.]+$/, '.licence.json'),
      shared = join(dirname(file), 'licence.json');
    const at = existsSync(own) ? own : existsSync(shared) ? shared : null;
    if (!at) {
      rejected.push({ file, reason: `no licence record (${basename(own)} or licence.json beside it)` });
      continue;
    }
    let record;
    try {
      record = JSON.parse(readFileSync(at, 'utf8'));
    } catch (error) {
      rejected.push({ file, reason: `${basename(at)} is not JSON: ${error.message}` });
      continue;
    }
    const problems = licenceProblems(record);
    if (problems.length) {
      rejected.push({ file, reason: `${basename(at)}: ${problems.join('; ')}` });
      continue;
    }
    // One shared licence.json names a folder's source, so each file keeps its own name as its id.
    let id = slug(at === own && record.id ? record.id : basename(file, extname(file)));
    if (!id) {
      rejected.push({ file, reason: 'its name gives no library id' });
      continue;
    }
    for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    ids.add(id);
    items.push({
      file: resolve(file),
      id,
      source: { title: record.title, author: record.author, url: record.url, licence: record.licence },
      ...Object.fromEntries(
        ['kind', 'tags', 'height', 'forward', 'maintenance']
          .filter((k) => record[k] !== undefined)
          .map((k) => [k, record[k]]),
      ),
      bakedLight: record.bakedLight ?? record.generated === true,
      ...(triangles ? { triangles } : {}),
    });
  }
  return { items, rejected };
}

/** The THIRD-PARTY-NOTICES row of an accepted asset. */
export const noticeRow = (id, s) => `| \`${id}\` | ${s.title} by ${s.author} | ${s.licence} | ${s.url} |`;

/**
 * Runs the whole import. `blender(plan, staging)` runs the cleanup (default: cleanup.py in headless Blender); tests
 * pass their own. Resolves `{ accepted, rejected, unjudged }`.
 */
export async function importFolder({ input, out, notices, triangles, minutes = 240, blender, log = console.log }) {
  if (!existsSync(input)) throw Object.assign(new Error(`no input folder ${input}`), { code: 2 });
  const inside = relative(input, out);
  if (inside === '' || (!inside.startsWith('..') && !isAbsolute(inside)))
    throw Object.assign(new Error(`the output folder ${out} is inside the input ${input}; put it elsewhere`), {
      code: 2,
    });
  const plan = planImport(input, { triangles });
  if (!plan.items.length && !plan.rejected.length)
    throw Object.assign(new Error(`no model files under ${input}`), { code: 2 });
  const staging = join(out, '.staging');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  for (const sub of ['accepted', 'rejected']) mkdirSync(join(out, sub), { recursive: true });
  const accepted = [],
    rejected = plan.rejected.map((r) => ({ ...r, id: null })),
    unjudged = [];
  try {
    if (plan.items.length) {
      writeFileSync(join(staging, 'plan.json'), JSON.stringify({ items: plan.items }, null, 2));
      await (blender ?? ((p, s) => runBlender('tools/blender-addon/cleanup.py', [p, s], { minutes })))(
        join(staging, 'plan.json'),
        staging,
      );
    }
    for (const item of plan.items) {
      const folder = join(staging, item.id),
        error = join(staging, `${item.id}.error.txt`);
      if (existsSync(error)) {
        const reason = readFileSync(error, 'utf8').trim().split('\n').at(-1);
        rejected.push({ file: item.file, id: item.id, reason: `cleanup failed: ${reason}` });
        mkdirSync(join(out, 'rejected', item.id), { recursive: true });
        renameSync(error, join(out, 'rejected', item.id, 'cleanup-error.txt'));
        continue;
      }
      if (!existsSync(join(folder, 'asset.json'))) {
        unjudged.push({ file: item.file, id: item.id, reason: 'the cleanup gave no result' });
        continue;
      }
      const report = await gateAsset(folder, { certify: true });
      writeFileSync(join(folder, 'gate-report.txt'), formatGateReport(report) + '\n');
      const where = join(out, report.result === 'pass' ? 'accepted' : 'rejected', item.id);
      rmSync(where, { recursive: true, force: true });
      renameSync(folder, where);
      if (report.result === 'pass') {
        writeFileSync(
          join(where, 'NOTICE.md'),
          `${item.source.title} by ${item.source.author}, ${item.source.licence}, ${item.source.url}. Cleaned for the Margo library from ${basename(item.file)}.\n`,
        );
        accepted.push({ ...item, folder: where });
      } else
        rejected.push({
          file: item.file,
          id: item.id,
          reason: `export gate ${report.result}: ${report.checks
            .filter((c) => c.result !== 'pass')
            .map((c) => c.name)
            .join(', ')}`,
        });
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const rows = accepted.map((a) => noticeRow(a.id, a.source));
  writeFileSync(
    join(out, 'notices.md'),
    ['| Asset | Source | Licence | URL |', '| --- | --- | --- | --- |', ...rows, ''].join('\n'),
  );
  if (notices && rows.length) {
    const have = existsSync(notices) ? readFileSync(notices, 'utf8') : '';
    const fresh = rows.filter((r) => !have.includes(r.split(' | ')[0]));
    if (fresh.length) appendFileSync(notices, (have && !have.endsWith('\n') ? '\n' : '') + fresh.join('\n') + '\n');
  }
  const line = (r, verdict) =>
    `- ${verdict} ${r.id ?? '-'}: ${relative(input, r.file)}${r.reason ? ` (${r.reason})` : ''}`;
  writeFileSync(
    join(out, 'report.md'),
    [
      `# Import of ${input}`,
      '',
      `${accepted.length} accepted, ${rejected.length} rejected, ${unjudged.length} without a verdict.`,
      '',
      ...accepted.map((a) => line(a, 'ACCEPTED')),
      ...rejected.map((r) => line(r, 'REJECTED')),
      ...unjudged.map((u) => line(u, 'NO VERDICT')),
      '',
    ].join('\n'),
  );
  log(
    `asset-import: ${accepted.length} accepted, ${rejected.length} rejected, ${unjudged.length} without a verdict; report in ${join(out, 'report.md')}`,
  );
  return { accepted, rejected, unjudged };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      in: { type: 'string' },
      out: { type: 'string' },
      notices: { type: 'string' },
      triangles: { type: 'string' },
      minutes: { type: 'string' },
    },
  });
  if (!values.in || !values.out) {
    console.error(
      'usage: node tools/asset-import.mjs --in <download folder> --out <folder> [--notices <file>] [--triangles <n>] [--minutes <n>]',
    );
    process.exitCode = 2;
  } else
    await importFolder({
      input: resolve(values.in),
      out: resolve(values.out),
      notices: values.notices && resolve(values.notices),
      triangles: values.triangles && Number(values.triangles),
      minutes: values.minutes ? Number(values.minutes) : undefined,
    }).then(
      ({ unjudged }) => (process.exitCode = unjudged.length ? 2 : 0),
      (error) => {
        console.error(`asset-import: ${error.message}`);
        process.exitCode = 2;
      },
    );
}
