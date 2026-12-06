// tools/asset-gate.mjs, the library export gate the Blender add-on's library export, the batch import cleanup and
// certification run: one passing asset, then one planted defect per check, each refused with its check named, and the
// fail-closed cases (no folder, no asset.json, a part the audit cannot read, a .margo part) reported NOT RUN.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { boxOnFloor } from './support/box-on-floor.js';
import { gateAsset, GATE_CHECKS, lodNameFindings } from '../tools/asset-gate.mjs';

const v = (value, unit, kind = 'typical', source = 'handbook') => ({ value, unit, kind, source });
const railSpec = (gauge = 'metre') => ({
  format: 'margo-rail-spec',
  version: 2,
  gauge: v(gauge, '', 'measured', 'class'),
  sources: { handbook: { title: 'A handbook' }, asset: { title: 'the asset' }, class: { title: 'the class' } },
  vehicles: {
    Coach: {
      modelledOn: 'a test coach',
      values: {
        tareMass: v(24600, 'kg', 'measured', 'class'),
        sprungMass: v(17000, 'kg'),
        bogieMass: v(1600, 'kg'),
        axleMass: v(1100, 'kg'),
        centreHeight: v(1.5, 'm'),
        bogiePivots: v([6, -6], 'm', 'geometry', 'asset'),
        bogieWheelbase: v(1.8, 'm', 'geometry', 'asset'),
        wheelRadius: v(0.35, 'm', 'geometry', 'asset'),
        driveTorque: v(0, 'N m', 'geometry', 'asset'),
        brakeTorque: {
          value: 2000,
          unit: 'N m',
          kind: 'typical',
          from: ['handbook', 'asset'],
          derived: 'test working',
        },
        conicity: v(0.05, ''),
        primaryStiffness: v(1.8e6, 'N/m'),
        primaryDamping: v(6000, 'N s/m'),
        secondaryStiffness: v(6.3e5, 'N/m'),
        secondaryDamping: v(29000, 'N s/m'),
      },
    },
  },
});

function asset(
  root,
  name,
  { glb = boxOnFloor(), meta = { kind: 'prop', tags: ['crate'] }, spec, parts = ['crate.glb'] } = {},
) {
  const folder = join(root, name);
  mkdirSync(folder);
  writeFileSync(join(folder, 'crate.glb'), glb);
  if (spec) writeFileSync(join(folder, 'rail-spec.json'), JSON.stringify(spec));
  writeFileSync(
    join(folder, 'asset.json'),
    JSON.stringify({ format: 'margo-asset', version: 1, id: name, parts, ...(meta ? { meta } : {}) }),
  );
  return folder;
}
const check = (report, name) => report.checks.find((c) => c.name === name);
/** A second box on the floor, passing halfway into the crate (boxOnFloor `peg`). */
const peg = { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': 'floor' };

test('the export gate passes a sound asset and certifies it on the engine commit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-gate-'));
  try {
    const folder = asset(root, 'crate');
    const report = await gateAsset(folder, { certify: true, engine: 'abcdef1' });
    assert.equal(report.result, 'pass', JSON.stringify(report, null, 1));
    assert.deepEqual(
      report.checks.map((c) => c.name),
      [...GATE_CHECKS, 'certification'],
    );
    assert.equal(check(report, 'contacts').surfaces > 0, true);
    const written = JSON.parse(readFileSync(join(folder, 'asset.json'), 'utf8'));
    assert.equal(written.meta.certification.engine, 'abcdef1');
    assert.equal(written.meta.certification.result, 'pass');

    // A rail vehicle: its spec read, every car complete, its gauge the metadata's.
    const rail = { kind: 'coach', gauge: 'metre', coupler: 'buffers-chain', spec: 'rail-spec.json' };
    assert.equal((await gateAsset(asset(root, 'coach', { meta: rail, spec: railSpec() }))).result, 'pass');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the export gate refuses each planted defect, naming its check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-gate-'));
  try {
    const rail = { kind: 'coach', gauge: 'metre', coupler: 'buffers-chain', spec: 'rail-spec.json' };
    const incomplete = railSpec();
    delete incomplete.vehicles.Coach.values.primaryDamping;
    const planted = {
      'no metadata': [{ meta: null }, 'manifest', 'fail'],
      'bad metadata': [{ meta: { kind: 'Crate' } }, 'manifest', 'not-run'],
      'share-alike licence': [
        { meta: { kind: 'prop', source: { title: 't', author: 'a', url: 'https://x.test', licence: 'CC-BY-SA-4.0' } } },
        'manifest',
        'not-run',
      ],
      'rail vehicle without its spec': [
        { meta: { kind: 'coach', gauge: 'metre', coupler: 'knuckle' } },
        'manifest',
        'not-run',
      ],
      'level suffix in capitals': [{ glb: boxOnFloor({ boxName: 'crate_LOD0' }) }, 'lod-names', 'fail'],
      'unknown margo tag': [{ glb: boxOnFloor({ extra: { 'margo:uv1': 1 } }) }, 'asset-rule', 'fail'],
      'baked contact points': [
        { glb: boxOnFloor({ extra: { 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } }) },
        'asset-rule',
        'fail',
      ],
      'floating box': [{ glb: boxOnFloor({ lift: 0.05 }) }, 'contacts', 'fail'],
      // The frame check refuses parts that pass into each other, so the gate does too (KB-EMBED-GATE1).
      'two parts passing into each other': [{ glb: boxOnFloor({ peg }) }, 'contacts', 'fail'],
      // The engine refuses to bind a model with no collider at all, so the audit cannot run on it.
      'no contact intent': [{ glb: boxOnFloor({ intent: false }) }, 'contacts', 'not-run'],
      'incomplete rail spec': [{ meta: rail, spec: incomplete }, 'rail-spec', 'fail'],
      'gauge disagreement': [{ meta: rail, spec: railSpec('standard') }, 'rail-spec', 'fail'],
      'unreadable rail spec': [{ meta: rail, spec: 'not json' }, 'rail-spec', 'not-run'],
      '.margo part the audit cannot read': [{ parts: ['crate.margo'] }, 'contacts', 'not-run'],
    };
    for (const [what, [options, name, result]] of Object.entries(planted)) {
      const folder = asset(root, what.replace(/\W+/g, '-'), options);
      if (options.spec === 'not json') writeFileSync(join(folder, 'rail-spec.json'), 'not json');
      if (options.parts) writeFileSync(join(folder, 'crate.margo'), 'not a margo file');
      const report = await gateAsset(folder, { certify: true, engine: 'abcdef1' });
      // A defect found makes the asset FAIL even when another check could not run (no metadata: no rail-spec check).
      assert.equal(
        report.result,
        report.checks.some((c) => c.result === 'fail') ? 'fail' : 'not-run',
        `${what}: ${JSON.stringify(report, null, 1)}`,
      );
      assert.equal(check(report, name).result, result, `${what}: ${JSON.stringify(report.checks, null, 1)}`);
      assert.equal(
        JSON.parse(readFileSync(join(folder, 'asset.json'), 'utf8')).meta?.certification,
        undefined,
        `${what} was certified`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a part mounts on its host: a contact onto a surface class only the host draws waits for placement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-gate-'));
  try {
    const mount = boxOnFloor({
      extra: {
        'margo:contact': 'attached',
        'margo:contactTarget': undefined,
        'margo:contactTargetSurface': 'rail_mount',
      },
    });
    const part = await gateAsset(asset(root, 'part', { glb: mount, meta: { kind: 'part', tags: ['bell'] } }));
    assert.equal(check(part, 'contacts').result, 'pass', JSON.stringify(part.checks, null, 1));
    assert.match(check(part, 'contacts').details.join(), /1 host contact\(s\) \(a host drawing rail_mount\)/);
    // Anything else must draw what it rests on itself.
    const prop = await gateAsset(asset(root, 'prop', { glb: mount }));
    assert.equal(prop.result, 'fail');
    assert.match(check(prop, 'contacts').details.join(), /no drawn rail_mount surface/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the gate refuses parts that pass into each other, as the frame check does, unless declared within depth', async () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-gate-'));
  try {
    const rigid = await gateAsset(asset(root, 'rigid', { glb: boxOnFloor({ peg }) }));
    assert.equal(check(rigid, 'contacts').result, 'fail');
    assert.match(
      check(rigid, 'contacts').details.join('\n'),
      /Posed surfaces interpenetrate: (crate_lod0 and peg|peg and crate_lod0)/,
    );
    // The crate a medium the peg declares: 0.5 m into it, far past upholstery's 0.04 m, still fails, with its depth.
    const soft = await gateAsset(
      asset(root, 'soft', {
        glb: boxOnFloor({
          extra: { 'margo:medium': 'upholstery' },
          peg: { ...peg, 'margo:embedsIn': 'upholstery' },
        }),
      }),
    );
    assert.match(
      check(soft, 'contacts').details.join('\n'),
      /passes 0\.\d+ m into upholstery crate_lod0, deeper than its 0\.04 m/,
    );
    // Within depth (into foliage, 5 m), the same pair passes.
    const porous = await gateAsset(
      asset(root, 'porous', {
        glb: boxOnFloor({
          extra: { 'margo:medium': 'foliage' },
          peg: { ...peg, 'margo:embedsIn': 'foliage' },
        }),
      }),
    );
    assert.equal(check(porous, 'contacts').result, 'pass', JSON.stringify(porous.checks, null, 1));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lodNameFindings: lower-case _lodN, no duplicate suffix, no gap', () => {
  assert.deepEqual(lodNameFindings(['body_lod0', 'body_lod1', 'roof', 'door_lod0']), []);
  assert.match(lodNameFindings(['body_LOD0', 'body_lod1']).join(), /lower case/);
  assert.match(lodNameFindings(['body_lod0', 'body_lod1.001']).join(), /duplicate suffix/);
  assert.match(lodNameFindings(['body_lod0', 'body_lod2']).join(), /no gap/);
});

test('the gate command fails closed: no folder, an unknown option, a folder with no asset.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'asset-gate-'));
  try {
    const gate = (...args) =>
      spawnSync(process.execPath, ['tools/asset-gate.mjs', ...args], { encoding: 'utf8', timeout: 120_000 });
    assert.equal(gate().status, 2);
    assert.equal(gate(root, '--fast').status, 2);
    const run = gate(root);
    assert.equal(run.status, 2, run.stdout + run.stderr);
    assert.match(run.stdout, /NOT-RUN .*\n.*NOT-RUN manifest/);
    assert.match(run.stdout, /NOT-RUN contacts\n\s+no readable asset.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
