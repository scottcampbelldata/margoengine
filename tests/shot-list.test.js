import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseEdit } from '../tools/shot/film.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';
import { compileShotList } from '../tools/shot/shot-list.mjs';

const header = 'shot,seconds,camera preset,subject,narration line';
const config = {
  page: 'tools/shot/test/physical-stage.html',
  cameras: {
    dolly: {
      keys: [
        { time: 0, position: [0, 1, 5], fov: 42 },
        { time: 1, position: [1, 1, 2], target: [0, 0.5, 0], fov: 42 },
      ],
    },
  },
  subjects: { prop: { target: [12, 2, 7], size: 1.2 } },
};

test('shot list compiles CSV rows into frame-aligned shots, a playable edit and narration cues', () => {
  const csv =
    '\uFEFF' +
    header +
    '\r\nintro,0.101,dolly,prop,"Hello, ""room"".\r\nNext line."\r\n' +
    'detail,0.101,dolly,prop,\r\nclose,0.101,dolly,prop,The end.';
  const { shots, edit } = compileShotList(csv, { ...config, draft: true });
  assert.deepEqual(
    shots.map((shot) => parseShot(shot).shot.seconds),
    [2 / 24, 3 / 24, 2 / 24],
  );
  assert.deepEqual(shots[1].tracks[0].keys[1], {
    time: 3 / 24,
    position: [13, 3, 9],
    target: [12, 2.5, 7],
    fov: 42,
  });
  assert.deepEqual(shots[0].shot.probes, { middle: 1 / 24, end: 1 / 24 });
  assert.deepEqual(shots[0].shot.subject, config.subjects.prop);
  assert.deepEqual(parseEdit(edit).picture, [
    { footage: 'intro', from: 0, to: 2 / 24 },
    { footage: 'detail', from: 0, to: 3 / 24 },
    { footage: 'close', from: 0, to: 2 / 24 },
  ]);
  assert.deepEqual(edit.narration, [
    ['N001.wav', 0],
    ['N002.wav', 5 / 24],
  ]);
  assert.deepEqual(edit.narrationLines[0], { file: 'N001.wav', shot: 'intro', text: 'Hello, "room".\r\nNext line.' });
  assert.equal(edit.seconds, 7 / 24);
});

test('shot list rejects malformed CSV, invalid camera input and unusable durations before writing', () => {
  for (const [rows, problem] of [
    ['intro,1,dolly,prop,"missing closer', /row 2.*malformed/],
    ['intro,1,dolly,prop,"closed"tail', /row 2.*malformed/],
    ['intro,1,dolly,prop', /row 2.*five fields/],
    ['oops,1,constructor,prop,', /unknown camera preset/],
    ['oops,1,dolly,__proto__,', /unknown subject/],
    ['oops,0.001,dolly,prop,', /at least one frame/],
    ['intro,1,dolly,prop,\nintro,1,dolly,prop,', /row 3.*repeated shot id/],
  ])
    assert.throws(() => compileShotList(header + '\n' + rows, config), problem);
  assert.throws(() => compileShotList(header, config), /at least one shot/);
  const bad = { ...config, cameras: { dolly: { keys: [{ time: 1.4, position: [1, 2, 3], fov: 30 }] } } };
  assert.throws(() => compileShotList(header + '\nintro,1,dolly,prop,', bad), /row 2.*camera key/);
});

test('shot list CLI writes standard files in a fresh directory and preserves an existing directory', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'margo-shot-list-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const csv = join(root, 'shots.csv'),
    cameraConfig = join(root, 'cameras.json'),
    out = join(root, 'out');
  writeFileSync(csv, header + '\none,1,dolly,prop,First.');
  writeFileSync(cameraConfig, JSON.stringify(config));
  const run = () =>
    spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, '../tools/shot/shot-list.mjs'),
        csv,
        '--config',
        cameraConfig,
        '--out',
        out,
        '--draft',
      ],
      { encoding: 'utf8', timeout: 10_000 },
    );
  const result = run();
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  assert.deepEqual(readdirSync(out).sort(), ['edit.json', 'shot-one.json']);
  assert.equal(parseShot(readFileSync(join(out, 'shot-one.json'), 'utf8')).shot.seconds, 1);
  assert.deepEqual(parseEdit(readFileSync(join(out, 'edit.json'), 'utf8')).size, [1920, 1080]);
  writeFileSync(csv, header + '\ntwo,1,dolly,prop,Second.');
  const exists = run();
  assert.equal(exists.status, 1, exists.error?.message ?? exists.stderr);
  assert.match(exists.stderr, /already exists/);
  assert.deepEqual(readdirSync(out).sort(), ['edit.json', 'shot-one.json']);
  assert.deepEqual(readdirSync(root).sort(), ['cameras.json', 'out', 'shots.csv']);
});
