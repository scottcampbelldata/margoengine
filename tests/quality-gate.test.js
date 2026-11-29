// The quality gate's ratchet and detectors (scripts/quality-gate.mjs): baselines only shrink unless a reason is given,
// and each detector sees what it claims to see.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanRoomGate, ENGINES } from '../scripts/quality/clean-room.js';
import { FAMILIES, normalise, duplicatesGate } from '../scripts/quality/duplicates.js';
import {
  BASELINES,
  compare,
  frozenItems,
  readBaseline,
  staleTotal,
  updateBaseline,
} from '../scripts/quality/ratchet.js';
import { headroom } from '../scripts/quality/sizes.js';

test('compare fails on new and worse items and lists improvements', () => {
  const baseline = { items: { a: 2, b: 1, gone: 1 } };
  const { worse, better } = compare({ a: 3, b: 0, fresh: 1 }, baseline);
  assert.deepEqual(
    worse.map((w) => w.key),
    ['a', 'fresh'],
  );
  assert.deepEqual(better.map((b) => b.key).sort(), ['b', 'gone']);
  // Byte budgets: within the limit passes; a measurement whose own budget is tighter can shrink.
  const sizes = compare({ x: 1000 }, { items: { x: headroom(1000) + 10 } }, (v) => headroom(v));
  assert.deepEqual(sizes.worse, []);
  assert.equal(sizes.better.length, 1);
});

test('updateBaseline shrinks freely, grows only with a reason, and logs the reason', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-'));
  try {
    mkdirSync(join(root, BASELINES), { recursive: true });
    updateBaseline(root, 'demo', 'test', { a: 2 }, readBaseline(root, 'demo'), { reason: 'first' });
    assert.throws(
      () => updateBaseline(root, 'demo', 'test', { a: 3 }, readBaseline(root, 'demo')),
      /would grow the baseline .*--reason=/,
    );
    updateBaseline(root, 'demo', 'test', { a: 1 }, readBaseline(root, 'demo'));
    assert.deepEqual(readBaseline(root, 'demo').items, { a: 1 });
    updateBaseline(root, 'demo', 'test', { a: 1, b: 4 }, readBaseline(root, 'demo'), { reason: 'b is accepted' });
    const written = JSON.parse(readFileSync(join(root, BASELINES, 'demo.json'), 'utf8'));
    assert.deepEqual(written.items, { a: 1, b: 4 });
    assert.deepEqual(
      written.history.map((h) => h.reason),
      ['first', 'b is accepted'],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Bug (2026-11-11): after a rebase onto another lane's raised video/record budget (1,996 B), a lane whose video dist
// was still the old build ran `--update` and wrote 1,460, so main's sizes gate failed at 1,740 for everyone.
test('updateBaseline keeps the budgets of items measured from a stale build', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-'));
  try {
    mkdirSync(join(root, BASELINES), { recursive: true });
    updateBaseline(root, 'demo', 'test', { mine: 100, theirs: 1996 }, readBaseline(root, 'demo'), { reason: 'first' });
    const frozen = (key) => key === 'theirs';
    // A stale, smaller measurement of theirs leaves its budget alone while mine still shrinks.
    updateBaseline(root, 'demo', 'test', { mine: 90, theirs: 1460 }, readBaseline(root, 'demo'), { frozen });
    assert.deepEqual(readBaseline(root, 'demo').items, { mine: 90, theirs: 1996 });
    // A stale, larger one is not growth to accept either.
    updateBaseline(root, 'demo', 'test', { mine: 90, theirs: 3000 }, readBaseline(root, 'demo'), { frozen });
    assert.equal(readBaseline(root, 'demo').items.theirs, 1996);
    assert.equal(readBaseline(root, 'demo').total, 90 + 1996);
    // A stale build cannot set a first budget.
    assert.throws(
      () =>
        updateBaseline(root, 'demo', 'test', { mine: 90, theirs: 1996, newer: 5 }, readBaseline(root, 'demo'), {
          reason: 'x',
          frozen: (key) => key === 'newer',
        }),
      /stale build .*npm run build:packages/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--update of a gate with no owner map keeps no item frozen instead of crashing', () => {
  const stale = new Set(['@margoengine/sky']);
  assert.equal(frozenItems(undefined, stale)('environment | studio'), false);
  const owner = (key) => key.split('/').slice(0, 2).join('/');
  assert.equal(frozenItems(owner, stale)('@margoengine/sky/moon'), true);
  assert.equal(frozenItems(owner, stale)('@margoengine/vfx/fire'), false);
});
test('the sizes gate names the package each item measures, so stale builds can be kept', async () => {
  const { sizesGate } = await import('../scripts/quality/sizes.js');
  const { packageList, repoFiles } = await import('../scripts/quality/packages.js');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const packages = packageList(root, repoFiles(root));
  const result = await sizesGate({ root, packages });
  assert.equal(result.owner('@margoengine/video/record'), 'video');
  assert.equal(result.owner('@margoengine/core'), 'core');
  for (const key of Object.keys(result.items)) assert.ok(result.owner(key), `no owner for ${key}`);
});

test('a baseline total is the sum of its items, in the committed files too', () => {
  // A merge settled by hand once kept sizes.json's total by adding the growth: 22,126 B off the sum of its items.
  assert.equal(staleTotal({ total: 3, items: { a: 1, b: 2 } }), undefined);
  assert.equal(staleTotal({ total: 2, items: { a: 1, b: 2 } }), 3);
  assert.equal(staleTotal({ items: { a: 1 } }), undefined);
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const file of readdirSync(join(root, BASELINES)).filter((n) => n.endsWith('.json'))) {
    const baseline = readBaseline(root, file.slice(0, -5));
    assert.equal(staleTotal(baseline), undefined, `${file}: total ${baseline.total}; run npm run quality -- --update`);
  }
});

test('the gate refuses a bare gate name and growth with no gate, and writes nothing', () => {
  const script = fileURLToPath(new URL('../scripts/quality-gate.mjs', import.meta.url)),
    run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' }),
    bare = run('sizes', '--update', '--reason=x'),
    wide = run('--update', '--reason=x');
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /--gate=sizes/);
  assert.equal(wide.status, 2);
  assert.match(wide.stderr, /--gate=<gate>/);
});

test('clean-room patterns catch engines and libraries, not the word three', () => {
  const hits = (text) =>
    [...text.matchAll(ENGINES)].filter((m) => !/^three$/i.test(m[0]) || m[0] === 'THREE').map((m) => m[0]);
  assert.deepEqual(hits("import * as THREE from 'three';"), ['THREE', "'three'"]);
  assert.deepEqual(hits('like three.js and Babylon.js, ThreeJS'), ['three.js', 'Babylon', 'ThreeJS']);
  assert.deepEqual(hits("import { mat4 } from 'gl-matrix'; import 'pixi.js'"), ["'gl-matrix'", "'pixi.js'"]);
  assert.deepEqual(hits('three vertices per triangle; Three cameras'), []);
});

test('clean-room gate allows only noticed optional peers and absence-asserting tests', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-cr-'));
  try {
    writeFileSync(
      join(root, 'THIRD-PARTY-NOTICES.md'),
      [
        '| Package | Version (lock) | Licence | Kind | Used by | Why |',
        '| --- | --- | --- | --- | --- | --- |',
        '| `rapier` | 1.0.0 | Apache-2.0 | optional peer | @margoengine/physics, margoengine | solver |',
        '| `lodash` | 1.0.0 | MIT | dependency | @margoengine/physics | helpers |',
      ].join('\r\n'),
    );
    const pkg = (name, manifest) => ({ name, manifest });
    const peerMeta = { rapier: { optional: true } };
    const run = (packages, files = []) => cleanRoomGate({ root, files, packages }).items;
    // Optional peer with a notices row for this package: allowed.
    assert.deepEqual(
      run([pkg('@margoengine/physics', { peerDependencies: { rapier: '1' }, peerDependenciesMeta: peerMeta })]),
      {},
    );
    // Same peer, not optional / not noticed for this package / a runtime dependency / not in the notices: all counted.
    assert.deepEqual(run([pkg('@margoengine/physics', { peerDependencies: { rapier: '1' } })]), {
      'dependency @margoengine/physics rapier': 1,
    });
    assert.deepEqual(
      run([pkg('@margoengine/other', { peerDependencies: { rapier: '1' }, peerDependenciesMeta: peerMeta })]),
      { 'dependency @margoengine/other rapier': 1 },
    );
    assert.deepEqual(run([pkg('@margoengine/physics', { dependencies: { rapier: '1', lodash: '1' } })]), {
      'dependency @margoengine/physics rapier': 1,
      'dependency @margoengine/physics lodash': 1,
    });
    // A mention is counted, except in the one test that asserts the engine is absent.
    const file = 'packages/react/tests/subpaths.test.js';
    mkdirSync(join(root, 'packages/react/tests'), { recursive: true });
    mkdirSync(join(root, 'packages/other'), { recursive: true });
    writeFileSync(join(root, file), "assert.equal(name === 'three', false);");
    writeFileSync(join(root, 'packages/other/a.js'), "import 'three';");
    assert.deepEqual(run([], [file, 'packages/other/a.js']), { 'mention packages/other/a.js': 1 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('normalise drops comments, blank lines, imports and dispose boilerplate', () => {
  const lines = normalise(
    [
      "import { a } from './a.js';",
      '/* block',
      '   comment */ const x = 1; // trailing',
      '',
      '  });',
      "const url = 'https://example.com';",
      '[(Symbol.dispose ?? Symbol()) as symbol](): void {',
    ].join('\n'),
  );
  assert.deepEqual(lines, [
    { text: 'const x = 1;', line: 3 },
    { text: "const url = 'https://example.com';", line: 6 },
  ]);
});

test('multiline imports and re-exports are excluded as complete declarations, while implementation stays', () => {
  const source = [
    'import {',
    '  engineRuntime,',
    '  type Engine,',
    '  type EnginePlugin,',
    '  type FrameGraph,',
    '  type PassContext,',
    "} from '@margoengine/core/extension';",
    'export {',
    '  thing,',
    "} from './other.js';",
    'export function sharedWork() {',
    '  const rows = [];',
    '  for (let i = 0; i < 10; i++) {',
    '    rows.push(i * i);',
    '  }',
    '  return rows;',
    '}',
  ].join('\n');
  const lines = normalise(source);
  assert.equal(lines[0].line, 11);
  assert.ok(lines.every((l) => !/engineRuntime|EnginePlugin|FrameGraph|PassContext|thing/.test(l.text)));
  assert.ok(lines.some((l) => l.text === 'rows.push(i * i);'));
  assert.ok(lines.some((l) => l.text.startsWith('export function sharedWork')));
});

test('family signatures match the known copies', () => {
  assert.ok(FAMILIES['crc32-table'].test('c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1'));
  assert.ok(FAMILIES['ggx-ndf'].test('let k=nh*nh*(a2-1.0)+1.0;'));
  assert.ok(
    FAMILIES['hidden-ancestor'].test(
      'for (let id = node.id; id !== -1; id = engine.store.parents[id]) if (engine.store.hidden[id]) visible = false;',
    ),
  );
  assert.ok(
    FAMILIES['gltf-accessor'].test(
      'if (type === 5126) return data.getFloat32(at, true);\nif (type === 5125) return data.getUint32(at, true);\nif (type === 5123) return data.getUint16(at, true);\nreturn data.getInt16(at, true);',
    ),
  );
  assert.ok(FAMILIES['hex-colour'].test('/^#([0-9a-f]{3}|[0-9a-f]{6})$/i'));
  assert.ok(FAMILIES['partial-view'].test('r[0] !== 0 || r[1] !== 0 || r[2] !== c.width'));
});

test('GGX family requires the squared-cosine term and excludes convolution output geometry', () => {
  for (const code of [
    'let denominator = cosine * cosine * (alphaSquared - 1) + 1;',
    'let denominator = pow(cosine, 2.0) * (alphaSquared - 1.0) + 1.0;',
    'let d=a2/(3.14159265*pow(nh*nh*(a2-1.0)+1.0,2.0));',
  ])
    assert.ok(FAMILIES['ggx-ndf'].test(code), code);
  for (const code of [
    '(h - 1) * sh - 2 * ph + dh * (kh - 1) + 1',
    '(w - 1) * sw - 2 * pw + dw * (kw - 1) + 1',
    '(a + 2) * t * t * t - (a + 3) * t * t + 1',
  ])
    assert.equal(FAMILIES['ggx-ndf'].test(code), false, code);
});

test('reexports distinguish package boundaries from shared name prefixes', () => {
  const root = mkdtempSync(join(tmpdir(), 'quality-prefix-'));
  assert.ok(root.startsWith(join(tmpdir(), 'quality-prefix-')));
  const src = 'packages/webgl/src/index.ts';
  try {
    mkdirSync(join(root, 'packages/webgl/src'), { recursive: true });
    writeFileSync(
      join(root, src),
      [
        "export { webglRenderer } from '@margoengine/webgl2-compat/preview';",
        "export * from '@margoengine/webgl2-compat/pick';",
        "export type { PreviewOptions } from '@margoengine/webgl2-compat/preview';",
        "export { local } from '@margoengine/webgl/local';",
        "export * from '@margoengine/webgl';",
      ].join('\n'),
    );
    const { items } = duplicatesGate({
      root,
      files: [src],
      packages: [{ name: '@margoengine/webgl', entries: [{ src }] }],
    });
    assert.deepEqual(items, {
      [`reexport ${src} webglRenderer from @margoengine/webgl2-compat/preview`]: 1,
      [`reexport ${src} * from @margoengine/webgl2-compat/pick`]: 1,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a baseline that lost history entries origin/main has is caught (3bcef614ed dropped two lanes' accepted growth)", async () => {
  const { historyMissing } = await import('../scripts/quality/ratchet.js');
  const msdf = { date: '2026-11-25', commit: '6aa08e59b4', reason: 'GAP-FILM-MSDF', grew: 4 },
    cone = { date: '2026-11-25', commit: '519453f01', reason: 'reflection cone', grew: 4 },
    weather = { date: '2026-11-25', commit: 'lane-B', reason: 'Weather resetTime', grew: 2 };
  // The parent had both entries; the commit kept only its own.
  assert.deepEqual(historyMissing([cone, msdf], [weather]), [cone, msdf]);
  assert.deepEqual(historyMissing([cone, msdf], [cone, msdf, weather]), []);
});

test('no baseline holds a history entry twice, whatever the order of its keys (KB-REBASE-HISTORYDUP1)', async () => {
  const { historyRepeated } = await import('../scripts/quality/ratchet.js');
  const cone = { date: '2026-11-25', commit: '519453f01', reason: 'reflection cone', grew: 4 },
    again = { date: '2026-11-25', commit: '519453f01', grew: 4, reason: 'reflection cone' },
    other = { date: '2026-11-25', commit: '519453f01', reason: 'another entry of that commit', grew: 1 };
  assert.deepEqual(historyRepeated([cone, other, again]), [again]);
  assert.deepEqual(historyRepeated([cone, other]), []);
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const file of readdirSync(join(root, BASELINES)).filter((n) => n.endsWith('.json')))
    assert.deepEqual(historyRepeated(readBaseline(root, file.slice(0, -5)).history ?? []), [], file);
});

// The source-size gate (2026-11-28): god files grew because nothing stopped them; water's index.ts and the WebGL2 layer's
// render.ts took 33 fixes each in a month. A new file past 100 KiB fails; a baselined one gets 4 KiB, then fails.
test('the source-size gate measures hand-written package sources over the limit, the same on every checkout', async () => {
  const { HEADROOM_BYTES, LIMIT_BYTES, isSource, sizeOf, sourceSizeGate } = await import(
    '../scripts/quality/source-size.js'
  );
  const root = mkdtempSync(join(tmpdir(), 'quality-size-'));
  try {
    const put = (file, text) => {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    const big = 'x'.repeat(LIMIT_BYTES) + '\n';
    put('packages/water/src/index.ts', big);
    put('packages/water/src/foam.ts', 'x'.repeat(LIMIT_BYTES - 1) + '\n');
    put('packages/water/src/crlf.ts', 'x\r\n'.repeat(LIMIT_BYTES / 2 - 1)); // over on disk, under in LF bytes
    put('packages/physics/src/wasm.ts', '// Generated by scripts/build-kernel.mjs\n' + big);
    put('packages/exporters/src/table.generated.ts', big);
    put('packages/water/test/big.test.js', big);
    const files = [
      'packages/water/src/index.ts',
      'packages/water/src/foam.ts',
      'packages/water/src/crlf.ts',
      'packages/physics/src/wasm.ts',
      'packages/exporters/src/table.generated.ts',
      'packages/water/test/big.test.js',
      'packages/water/src/gone.ts',
    ];
    const result = sourceSizeGate({ root, files });
    assert.deepEqual(result.items, { 'packages/water/src/index.ts': LIMIT_BYTES + 1 });
    // Baselined at size + headroom: growing within it passes, one byte more fails, a new big file fails.
    const baseline = { items: { 'packages/water/src/index.ts': result.allowance(LIMIT_BYTES + 1) } };
    assert.deepEqual(compare(result.items, baseline, result.allowance).worse, []);
    const grown = { 'packages/water/src/index.ts': LIMIT_BYTES + 2 + HEADROOM_BYTES };
    assert.deepEqual(
      compare(grown, baseline, result.allowance).worse.map((w) => w.key),
      ['packages/water/src/index.ts'],
    );
    assert.deepEqual(
      compare({ ...result.items, 'packages/water/src/new.ts': LIMIT_BYTES + 1 }, baseline).worse.map((w) => w.key),
      ['packages/water/src/new.ts'],
    );
    assert.equal(isSource('packages/shared/gpu.js'), true);
    assert.equal(isSource('packages/water/src/index.d.ts'), false);
    assert.equal(sizeOf('a\r\nb\r\n'), sizeOf('a\nb\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// KB-QUALITY-SIZEBLIND1: a lazy file with no measurement threw out of the sizes gate before any budget was compared, so
// two CI runs named no over-budget entry while lod grew past its ceiling.
test('a record problem fails the sizes gate beside the budgets, not instead of them', async () => {
  const { sizesGate } = await import('../scripts/quality/sizes.js');
  const root = mkdtempSync(join(tmpdir(), 'margo-sizeblind-'));
  try {
    mkdirSync(join(root, 'packages/a/dist'), { recursive: true });
    writeFileSync(join(root, 'packages/a/dist/index.js'), 'export const a = 1;\n');
    const packages = [
      {
        name: '@margoengine/a',
        dir: 'a',
        entries: [{ specifier: '@margoengine/a', dist: 'packages/a/dist/index.js' }],
      },
    ];
    const result = await sizesGate({ root, packages });
    assert.ok(result.items['@margoengine/a'] > 0, 'the entry is still measured');
    assert.ok(
      result.problems.some((line) => /no measurement in entry-sizes\.json/.test(line)),
      'the unmeasured lazy files are reported',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const gate = readFileSync(new URL('../scripts/quality-gate.mjs', import.meta.url), 'utf8');
  assert.match(gate, /if \(result\.problems\?\.length\) \{\s*failed\+\+;/, 'the gate fails on them');
});
