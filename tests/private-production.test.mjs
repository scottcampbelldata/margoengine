import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runPrivateProduction } from '../tools/shot/private-production.mjs';

test('private production runs only the locally approved bytes against the selected snapshot', async (t) => {
  const records = await mkdtemp(join(tmpdir(), 'production-test-'));
  t.after(() => rm(records, { recursive: true, force: true }));
  const entry = join(records, 'independent.mjs');
  const source = 'export function run({snapshot}) { return snapshot; }';
  const sha256 = createHash('sha256').update(source).digest('hex');
  await writeFile(entry, source);
  await writeFile(join(records, 'sample.json'), JSON.stringify({ entry, sha256 }));
  const options = { records, snapshot: 'selected snapshot' };
  assert.equal(await runPrivateProduction('sample', sha256, options), options.snapshot);
  await assert.rejects(runPrivateProduction('sample', '0'.repeat(64), options), /Unapproved/);
  await assert.rejects(runPrivateProduction('../sample', sha256, options), /production name/);
  await writeFile(entry, 'throw new Error("must never run")');
  await assert.rejects(runPrivateProduction('sample', sha256, options), /entry changed/);
});
