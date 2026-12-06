// tools/asset-import.mjs, the batch import cleanup: licence records checked before Blender, every input given a
// verdict, the export gate judging each cleaned result, notices written for what is accepted, and the fail-closed cases
// (no input, Blender failing, a cleanup that gives no result). The Blender step is stood in for: cleanup.py runs in
// Blender on the dev PC only.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { importFolder, licenceProblems, planImport } from '../tools/asset-import.mjs';
import { boxOnFloor } from './support/box-on-floor.js';

const cc0 = { title: 'Crate', author: 'A. Maker', url: 'https://x.test/crate', licence: 'CC0-1.0' };

/** A stand-in for cleanup.py: writes each planned item's result as `make(item)` says. */
const fakeBlender = (make) => async (planFile, staging) => {
  for (const item of JSON.parse(readFileSync(planFile, 'utf8')).items) {
    const what = make(item);
    if (what === 'error')
      writeFileSync(join(staging, `${item.id}.error.txt`), 'Traceback\nValueError: the file holds no mesh\n');
    if (what === 'nothing' || what === 'error') continue;
    mkdirSync(join(staging, item.id));
    writeFileSync(join(staging, item.id, `${item.id}.glb`), boxOnFloor({ lift: what === 'floating' ? 0.05 : 0 }));
    writeFileSync(
      join(staging, item.id, 'asset.json'),
      JSON.stringify({
        format: 'margo-asset',
        version: 1,
        id: item.id,
        parts: [`${item.id}.glb`],
        meta: { kind: 'prop', source: item.source, imperfection: { seed: 1, maintenance: 'fair' } },
      }),
    );
  }
};

test('licence records: CC0 and CC-BY pass, others and incomplete records are refused', () => {
  assert.deepEqual(licenceProblems(cc0), []);
  assert.deepEqual(licenceProblems({ ...cc0, licence: 'CC-BY-4.0', height: 2.4, forward: '+x', tags: ['barrel'] }), []);
  assert.match(licenceProblems({ ...cc0, licence: 'CC-BY-NC-4.0' }).join(), /not one the library accepts/);
  assert.match(licenceProblems({ ...cc0, author: '' }).join(), /no author/);
  assert.match(licenceProblems({ ...cc0, generated: true }).join(), /generated model has no real size/);
  assert.match(licenceProblems({ ...cc0, forward: 'up' }).join(), /forward/);
  assert.match(licenceProblems(null).join(), /not a JSON object/);
});

test('the batch import gives every input a verdict and accepts only what the export gate passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-import-'));
  try {
    const input = join(root, 'downloads'),
      out = join(root, 'out'),
      notices = join(root, 'NOTICES.md');
    mkdirSync(join(input, 'kenney'), { recursive: true });
    const model = (name, record, where = input) => {
      writeFileSync(join(where, name), 'model bytes');
      if (record) writeFileSync(join(where, name.replace(/\.[^.]+$/, '.licence.json')), JSON.stringify(record));
    };
    model('Good Crate.glb', cc0);
    model('floating.glb', cc0);
    model('broken.fbx', cc0);
    model('no-licence.obj', null);
    model('nc.glb', { ...cc0, licence: 'CC-BY-NC-4.0' });
    model('tripo-lamp.glb', { ...cc0, generated: true });
    model('barrel.obj', null, join(input, 'kenney'));
    writeFileSync(
      join(input, 'kenney', 'licence.json'),
      JSON.stringify({ ...cc0, title: 'Kenney props', tags: ['barrel'] }),
    );
    writeFileSync(notices, '| `good-crate` | Crate by A. Maker | CC0-1.0 | https://x.test/crate |\n');

    const plan = planImport(input);
    assert.deepEqual(plan.items.map((i) => i.id).sort(), ['barrel', 'broken', 'floating', 'good-crate']);
    assert.equal(plan.items.find((i) => i.id === 'barrel').source.title, 'Kenney props');
    assert.deepEqual(plan.rejected.map((r) => r.file.replace(/^.*[\\/]/, '')).sort(), [
      'nc.glb',
      'no-licence.obj',
      'tripo-lamp.glb',
    ]);

    const make = (item) => ({ floating: 'floating', broken: 'error' })[item.id] ?? 'good';
    const result = await importFolder({ input, out, notices, blender: fakeBlender(make), log: () => {} });
    assert.deepEqual(result.accepted.map((a) => a.id).sort(), ['barrel', 'good-crate']);
    assert.deepEqual(result.rejected.map((r) => r.id ?? '-').sort(), ['-', '-', '-', 'broken', 'floating']);
    assert.deepEqual(result.unjudged, []);
    assert.ok(existsSync(join(out, 'accepted', 'good-crate', 'NOTICE.md')));
    assert.equal(
      JSON.parse(readFileSync(join(out, 'accepted', 'good-crate', 'asset.json'), 'utf8')).meta.certification.result,
      'pass',
    );
    assert.match(readFileSync(join(out, 'rejected', 'floating', 'gate-report.txt'), 'utf8'), /FAIL\s+contacts/);
    assert.match(readFileSync(join(out, 'rejected', 'broken', 'cleanup-error.txt'), 'utf8'), /no mesh/);
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    assert.match(report, /2 accepted, 5 rejected, 0 without a verdict/);
    assert.match(report, /REJECTED -: nc\.glb \(nc\.licence\.json: licence "CC-BY-NC-4\.0"/);
    assert.match(
      readFileSync(join(out, 'notices.md'), 'utf8'),
      /\| `barrel` \| Kenney props by A\. Maker \| CC0-1\.0 \|/,
    );
    // The library's notices gain the new row only once.
    const lines = readFileSync(notices, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines.filter((l) => l.includes('`good-crate`')).length, 1);
    assert.ok(!existsSync(join(out, '.staging')), 'the staging folder is deleted');

    // Fails closed: a cleanup that gives no result is no verdict; Blender failing or no input stops the run.
    const silent = await importFolder({
      input,
      out: join(root, 'out2'),
      blender: fakeBlender(() => 'nothing'),
      log: () => {},
    });
    assert.equal(silent.unjudged.length, 4);
    await assert.rejects(
      importFolder({
        input,
        out: join(root, 'out3'),
        blender: async () => {
          throw new Error('Blender ended with exit code 1');
        },
        log: () => {},
      }),
      /exit code 1/,
    );
    assert.ok(!existsSync(join(root, 'out3', '.staging')));
    mkdirSync(join(root, 'empty'));
    await assert.rejects(
      importFolder({ input: join(root, 'empty'), out: join(root, 'out4'), log: () => {} }),
      /no model files/,
    );
    await assert.rejects(importFolder({ input, out: join(input, 'out'), log: () => {} }), /inside the input/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
