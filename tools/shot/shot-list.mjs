#!/usr/bin/env node
import { existsSync, mkdtempSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cueFile } from './cue-sheet.mjs';
import { toFrames } from './cut-frames.mjs';
import { editFile } from './edit-compiler.mjs';
import { parseEdit } from './film.mjs';
import { checkPackagePage } from './package-picture.mjs';
import { pageShotFile } from './page-shot.mjs';
import { parseShot } from './shot-file.mjs';

const columns = ['shot', 'seconds', 'camera preset', 'subject', 'narration line'];
const triple = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function csvRows(source) {
  const text = source.replace(/^\uFEFF/, '');
  const field = /"((?:[^"]|"")*)"|([^,"\r\n]*)/y;
  const rows = [];
  let at = 0;
  while (at < text.length) {
    const row = [];
    while (true) {
      field.lastIndex = at;
      const [, quoted, plain] = field.exec(text);
      row.push(quoted === undefined ? plain : quoted.replaceAll('""', '"'));
      at = field.lastIndex;
      if (text[at] !== ',') break;
      at++;
    }
    if (text[at] === '\r' && text[at + 1] === '\n') at += 2;
    else if (text[at] === '\n') at++;
    else if (at < text.length) throw new SyntaxError(`CSV row ${rows.length + 1}: malformed field or row ending`);
    rows.push(row);
  }
  return rows;
}

function cameraTrack(preset, subject, seconds, fail) {
  if (!Array.isArray(preset?.keys) || !preset.keys.length) fail('camera preset must have at least one key');
  const offset = (vector) => vector.map((value, axis) => value + subject.target[axis]);
  const keys = preset.keys.map((key, i) => {
    if (
      !Number.isFinite(key?.time) ||
      key.time < 0 ||
      key.time > 1 ||
      !triple(key.position) ||
      !triple(key.target ?? [0, 0, 0])
    )
      fail(`camera key ${i + 1} needs a time from 0 to 1 and finite metre offsets`);
    return {
      ...key,
      time: key.time * seconds,
      position: offset(key.position),
      target: offset(key.target ?? [0, 0, 0]),
    };
  });
  return { type: 'camera', id: 'camera', path: preset.path ?? 'linear', keys };
}

/** Translate the shot-list CSV and the production's camera/subject definitions into standard shot and edit documents. */
export function compileShotList(csv, { page, cameras = {}, subjects = {}, fps = 24, warmup = 8, draft = false } = {}) {
  if (!Number.isInteger(fps) || fps < 2 || fps > 240) throw new RangeError('fps must be an integer from 2 to 240');
  const [header, ...rows] = csvRows(csv);
  const headings = header?.map((value) => value.trim().toLowerCase()) ?? [];
  const indices = columns.map((name) => headings.indexOf(name));
  if (headings.length !== columns.length || indices.includes(-1))
    throw new TypeError(`CSV header must contain ${columns.join(', ')}`);

  const shots = [];
  const pieces = [];
  const narration = [];
  const narrationLines = [];
  const ids = new Set();
  let clock = 0;
  let frame = 0;
  for (const [i, row] of rows.entries()) {
    if (row.length === 1 && !row[0].trim()) continue;
    const fail = (message) => {
      throw new TypeError(`CSV row ${i + 2}: ${message}`);
    };
    if (row.length !== columns.length) fail('expected five fields');
    const [id, length, camera, name, line] = indices.map((index) => row[index].trim());
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || ids.has(id)) fail(`invalid or repeated shot id "${id}"`);
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(length) || !(Number(length) > 0)) fail('seconds must be a positive decimal');
    if (!Object.hasOwn(cameras, camera)) fail(`unknown camera preset "${camera}"`);
    if (!Object.hasOwn(subjects, name)) fail(`unknown subject "${name}"`);
    const subject = subjects[name];
    if (!triple(subject?.target) || !Number.isFinite(subject.size) || subject.size <= 0)
      fail(`subject "${name}" needs a finite target and a positive size in metres`);
    const end = toFrames((clock += Number(length)), fps);
    const count = end - frame;
    if (!Number.isSafeInteger(end) || count < 1) fail('shot must occupy at least one frame on the edit timeline');
    const seconds = count / fps;
    const document = pageShotFile({
      id,
      path: page,
      seconds,
      fps,
      warmup,
      draft,
      hooks: { engine: 'showcase.engine' },
    });
    document.tracks.push(cameraTrack(cameras[camera], subject, seconds, fail));
    document.shot.subject = { target: [...subject.target], size: subject.size };
    document.shot.probes = { middle: Math.floor(count / 2) / fps, end: (count - 1) / fps };
    try {
      parseShot(document);
      checkPackagePage(document.shot.page);
    } catch (error) {
      fail(error.message);
    }
    ids.add(id);
    shots.push(document);
    pieces.push({ kind: 'film', footage: id, from: frame / fps, to: end / fps, at: 0 });
    if (line) {
      const file = cueFile(narration.length);
      narration.push([file, frame / fps]);
      narrationLines.push({ file, shot: id, text: line });
    }
    frame = end;
  }
  if (!shots.length) throw new TypeError('CSV shot list needs at least one shot');
  const edit = editFile({ fps, seconds: frame / fps, pieces, narration }, { size: shots[0].shot.size });
  return { shots, edit: parseEdit({ ...edit, narrationLines }) };
}

function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { config: { type: 'string' }, out: { type: 'string' }, draft: { type: 'boolean' } },
  });
  if (positionals.length !== 1 || !values.config || !values.out)
    throw new TypeError(
      'Usage: node tools/shot/shot-list.mjs shots.csv --config cameras.json --out new-directory [--draft]',
    );
  const cfg = JSON.parse(readFileSync(values.config, 'utf8'));
  const { shots, edit } = compileShotList(readFileSync(positionals[0], 'utf8'), {
    ...cfg,
    draft: values.draft ?? cfg.draft,
  });
  const out = resolve(values.out);
  if (existsSync(out)) throw new Error(`Shot output directory already exists: ${out}`);
  const temp = mkdtempSync(join(dirname(out), '.shot-list-'));
  const written = [];
  function write(name, value) {
    const path = join(temp, name);
    written.push(path);
    writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  }
  try {
    for (const doc of shots) write(`shot-${doc.shot.id}.json`, doc);
    write('edit.json', edit);
    renameSync(temp, out);
  } catch (error) {
    for (const path of written) if (existsSync(path)) unlinkSync(path);
    rmdirSync(temp);
    throw error;
  }
  console.log(`Wrote ${shots.length} shots and an edit to ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
