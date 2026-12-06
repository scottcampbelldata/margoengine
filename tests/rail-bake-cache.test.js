import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RAIL_EXAMPLE_CAR, RailRun, railTrack } from '@margoengine/physics/rail';
import {
  bakeRailToCache,
  engineCommit,
  railBakeKey,
  railBakePath,
  readRailBakeCache,
} from '../tools/shot/rail-bake.mjs';

const track = railTrack(Array.from({ length: 101 }, (_, i) => ({ centre: [0, 0, 2 * i] })));
const schedule = { runs: [{ start: 0, from: 60, speed: 5 }] };
const options = (speed = 5) => ({
  cars: [{ ...RAIL_EXAMPLE_CAR, track, distance: 60 }],
  timetable: new RailRun({ start: 0, from: 60, speed }),
  end: 0.5,
});
const commit = 'abcdef1234567';

test('R-c2: the rail bake cache key covers track content, spec, schedule and engine commit', async () => {
  const key = await railBakeKey({ track, spec: { a: 1 }, schedule, commit });
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(await railBakeKey({ track, spec: { a: 1 }, schedule, commit }), key);
  // The browser-safe key (Web Crypto) is node's SHA-256 of the same JSON: a page finds the bake a job wrote, and the
  // bake keys written before it (988d5306) still name their files.
  const { createHash } = await import('node:crypto');
  assert.equal(
    key,
    createHash('sha256')
      .update(JSON.stringify([track.key, { a: 1 }, schedule, commit]))
      .digest('hex')
      .slice(0, 32),
  );
  const bent = railTrack(Array.from({ length: 101 }, (_, i) => ({ centre: [i > 50 ? 0.1 : 0, 0, 2 * i] })));
  for (const other of [
    { track: bent, spec: { a: 1 }, schedule, commit },
    { track, spec: { a: 2 }, schedule, commit },
    { track, spec: { a: 1 }, schedule: { runs: [] }, commit },
    { track, spec: { a: 1 }, schedule, commit: 'abcdef1234568' },
  ])
    assert.notEqual(await railBakeKey(other), key);
  await assert.rejects(railBakeKey({ track, spec: { a: 1 }, schedule }), /engine commit/);
  assert.match(engineCommit(), /^[0-9a-f]{40}$/);
  assert.throws(() => engineCommit(tmpdir()), /No engine commit/);
});

test('R-c2: a bake is made once, read back exactly, and a missing or stale bake fails with its key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rail-bake-'));
  try {
    const key = await railBakeKey({ track, spec: { a: 1 }, schedule, commit });
    await assert.rejects(
      readRailBakeCache({ dir, key, options: options() }),
      (e) => e.code === 'rail-bake-missing' && e.key === key && e.message.includes(key),
    );
    assert.deepEqual(await bakeRailToCache({ dir, key, options: options() }), {
      path: railBakePath(dir, key),
      cached: false,
    });
    assert.deepEqual(readdirSync(dir), [`${key}.railbake`], 'no half-written file left');
    assert.equal((await bakeRailToCache({ dir, key, options: options() })).cached, true);
    const read = await readRailBakeCache({ dir, key, options: options() });
    const fresh = await (await import('@margoengine/physics/rail')).loadRailBake(options());
    assert.deepEqual(read.read(0, 0.3), fresh.read(0, 0.3));
    await assert.rejects(readRailBakeCache({ dir, key, options: options(6) }), /stale/);
    await assert.rejects(bakeRailToCache({ dir, key, options: options(6) }), /stale/);
    assert.ok(existsSync(railBakePath(dir, key)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the Vite define of the engine commit is the commit, or code that throws when git cannot answer', async () => {
  const { engineCommitDefine } = await import('../vite.config.mjs');
  assert.equal(JSON.parse(engineCommitDefine()), engineCommit());
  for (const run of [
    () => {
      throw new Error('git missing');
    },
    () => 'not a commit\n',
  ]) {
    const text = engineCommitDefine('.', run);
    assert.throws(() => new Function(`return ${text}`)(), /No engine commit/);
  }
});
