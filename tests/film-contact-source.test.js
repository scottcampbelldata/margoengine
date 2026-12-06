import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkFilmContactSource } from '../tools/shot/film-contact-source.mjs';

test('film builds reject local geometry, contact decisions and pass flags throughout the dependency graph', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'film-contact-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'stage.mjs'),
    page = join(root, 'shot.html');
  writeFileSync(page, '<script type="module" src="./stage.mjs"></script>');
  for (const [src, reason] of [
    ["export const bounds = {shape:'box',halfExtents:[1,2,3]};", /collision geometry/],
    ['export const opts={clearance(p){return p[1]>.7 ? .02 : -.01}};', /contact decision/],
    ['export const result={handChecked:true};', /pass flag/],
    ["import './missing.mjs';", /ENOENT/],
    [
      "import {Physics} from '@margoengine/physics'; const w=await Physics.load(); w.addCollider(w.addBody(null,{}),{shape:'ball',radius:1});",
      /body construction|collider construction/,
    ],
    ['export const hit=(world,o,d)=>world.raycast(o,d);', /contact query/],
    ['export const on=(w,a,b)=>w.intersectionPair(a,b);', /contact query/],
    ["import {PhysicsKernel} from '@margoengine/physics/kernel';", /physics kernel/],
    ["import {shapeCollider} from '@margoengine/gltf/physics';", /bypasses the reviewed binding/],
    ["export const c={shape:'sphere',radius:0.2};", /collision geometry/],
    ['function supportCheck(p){return p[1]<0.01}', /contact decision/],
    ['export const acceptPose=(p)=>p[1]>0;', /contact decision/],
    ['const r={}; r.contactPassed=true;', /pass flag/],
    ['const collisionPassed=true;', /pass flag/],
    [
      "import {createStage} from '@margoengine/stage'; const s=await createStage('#v'); s['constructor']('return true');",
      /dynamically executed/,
    ],
    ['export const broken = ;', /Cannot check/],
    ["import {setVisualMesh} from '../../packages/shared/visual-mesh.js';", /package-internal module/],
    ["export const k=Symbol.for('margoengine.visual-meshes.v1');", /contact registry/],
    ['export const k=globalThis[Symbol.for(`margoengine.verify-scene-contacts.v1`)];', /contact registry/],
    ["export const k=Symbol.for('margoengine.'+'mesh-sources.v1');", /contact registry/],
    ["const n='mesh';export const k=Symbol.for(`margoengine.${'ground'}-claims.v1`);", /contact registry/],
    ["export const k=Symbol.for(['margoengine','scene-terrain-contacts','v1'].join('.'));", /contact registry/],
    ["export const k=Symbol.for('margoengine.'.concat('model-collision-surfaces.v2'));", /contact registry/],
    ["const p='margoengine.';export const k=Symbol.for(p+'mesh-sources.v1');", /computed registry key/],
    ['export const s=Object.getOwnPropertySymbols(globalThis);', /symbol reflection/],
    // Aliased Symbol.for: every route that hides the key from a direct, literal call.
    ["const S=Symbol;export const k=S.for('x');", /Symbol used as a value/],
    ["export const k=Symbol['for']('x');", /computed registry key/],
    ["export const k=Symbol.for.call(null,'x');", /Symbol.for not called directly/],
    ["export const k=Symbol.for.apply(null,['x']);", /Symbol.for not called directly/],
    ['export const f=Symbol.for.bind(null);', /Symbol.for not called directly/],
    ["export const k=Reflect.apply(Symbol.for,null,['x']);", /Symbol.for not called directly/],
    ["export const k=globalThis.Symbol.for('x');", /Symbol reached through an object/],
    ["export const k=[Symbol][0].for('x');", /Symbol used as a value/],
    ['export const k=Symbol.keyFor(globalThis.s);', /computed registry key/],
    // Every module a film runs is parsed: no scheme, bare third-party name or path outside the repository.
    ["export * from 'data:text/javascript,globalThis.x=1';", /module outside the repository/],
    ["export * from 'https://example.com/x.js';", /module outside the repository/],
    ["export const m=await import('blob:http://127.0.0.1/1');", /module outside the repository/],
    ["export * from 'file:///C:/x.js';", /module outside the repository/],
    ["export * from 'lodash';", /module outside the repository/],
    ["export * from 'margoengine-evil';", /module outside the repository/],
    ["export * from '//example.com/x.js';", /module outside the repository/],
    ["import {engineRegistry} from '@margoengine/math/registry';", /contact registry \(@margoengine\/math\/registry\)/],
    ["import {engineRecord} from 'margoengine/math/registry';", /contact registry/],
    // Any engine registry key, listed or not.
    [
      "export const k=Symbol.for('margoengine.some-future-registry');",
      /contact registry \(margoengine.some-future-registry\)/,
    ],
    ["export const w=new Worker('./w.js',{type:'module'});", /run in a Worker/],
    ["importScripts('./w.js');", /run in a worker/],
    [
      "export const m=await import('../../'+'packages/shared/mesh-source.js');",
      /package-internal module|computed module import/,
    ],
    [
      "export const m=await import(['..','..','packages','shared','x.js'].join('/'));",
      /package-internal module|computed module import/,
    ],
  ]) {
    writeFileSync(file, src);
    assert.throws(() => checkFilmContactSource(page), reason);
  }
  writeFileSync(join(root, 'room.gltf'), JSON.stringify({ asset: { version: '2.0' } }));
  writeFileSync(
    file,
    "import {createStage} from 'margoengine'; import {Sky} from 'margoengine/sky'; import {loadGLTF} from '@margoengine/gltf/pbr'; import {applyGLTFPhysics} from '@margoengine/gltf/physics'; const stage=await createStage('#viewport'); const model=await loadGLTF(stage.engine,'./room.gltf'); await applyGLTFPhysics(model); globalThis.showcase=stage;",
  );
  assert.equal(checkFilmContactSource(page), 2);
});

test('encoder refuses missing or changed render-time evidence before opening ffmpeg', async (t) => {
  const { recordFilmSources, verifyFilmSources } = await import('../tools/shot/film-contact-source.mjs');
  const { encodeShot, verifyFootageSources } = await import('../tools/shot/encode.mjs');
  const { createHash } = await import('node:crypto');
  const root = mkdtempSync(join(tmpdir(), 'film-proof-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'picture.mjs'),
    manifest = join(root, 'manifest.json'),
    movie = join(root, 'picture.mp4');
  writeFileSync(path, 'export const camera=[0,1,4];');
  const receipt = recordFilmSources([path]);
  assert.deepEqual(verifyFilmSources(receipt), receipt);
  writeFileSync(manifest, JSON.stringify({ format: 'margo-shot-frames', handChecked: true }));
  await assert.rejects(encodeShot(root), /Missing render-time/);
  writeFileSync(movie, 'independent fixture');
  writeFileSync(
    movie + '.inputs.json',
    JSON.stringify({
      pictureSources: receipt,
      footageSha256: createHash('sha256').update('independent fixture').digest('hex'),
    }),
  );
  await assert.rejects(verifyFootageSources(movie), /Missing current solver coverage/);
  writeFileSync(
    movie + '.inputs.json',
    JSON.stringify({
      solverCoverageVersion: 1,
      pictureSources: receipt,
      footageSha256: createHash('sha256').update('independent fixture').digest('hex'),
    }),
  );
  await assert.rejects(verifyFootageSources(movie), /Missing or invalid render account/);
  writeFileSync(path, 'export const camera=[0,2,4];');
  assert.throws(() => verifyFilmSources(receipt), /changed since capture/);
});
test('production rejects executable hooks, unchecked nested scripts, event attributes and remapped packages', async (t) => {
  const { checkPackagePage } = await import('../tools/shot/package-picture.mjs');
  assert.doesNotThrow(() => checkPackagePage({ engine: 'showcase.engine' }));
  for (const key of ['apply', 'overlay', 'settings', 'ground', 'hour', 'film', 'aovs', 'ships', 'sea', 'seaDepth', 'shutter'])
    assert.doesNotThrow(() => checkPackagePage({ engine: 'showcase.engine', path: 'a.html', [key]: 'showcase.hook' }));
  assert.doesNotThrow(() =>
    checkPackagePage({ engine: 'showcase.engine', apply: 'showcase.apply', overlay: 'showcase.overlay' }),
  );
  for (const key of ['evaluate', 'script', 'colliders', 'hook'])
    assert.throws(() => checkPackagePage({ engine: 'showcase.engine', [key]: 'something.test' }), /Unregistered/);
  assert.throws(() => checkPackagePage({ engine: 'other.engine' }), /package stage/);
  const dir = mkdtempSync(join(tmpdir(), 'film-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'index.html');
  for (const html of [
    '<div onclick="check()"></div>',
    '<script type="importmap">{}</script>',
    '<script src="//example.com/picture.mjs"></script>',
  ]) {
    writeFileSync(path, html);
    assert.throws(() => checkFilmContactSource(path), /Unsupported|Cannot check/);
  }
  writeFileSync(path, '<script src="./main.mjs" type="module"></script>');
  writeFileSync(join(dir, 'main.mjs'), "import './approvals.mjs';");
  writeFileSync(join(dir, 'approvals.mjs'), 'export const hit=(w,a,b)=>w.raycast(a,b);');
  assert.throws(() => checkFilmContactSource(path), /approvals.mjs.*contact query/);
  // Ordinary film code, local modules and data named like physics words are allowed.
  writeFileSync(
    join(dir, 'approvals.mjs'),
    'const f=(x,y)=>x[0]<y[0]; export const motion={contacts:3}; export const bg={shape:"sphere",images:[]}; export const g=f([1],[2])&&motion.contacts;',
  );
  assert.equal(checkFilmContactSource(path), 3);
});
test('frame receipts reject a hand-written result, changed pixels, a substituted source and another render account', async (t) => {
  const { captureAuthority, frameEvidence, verifyFrameEvidence } = await import('../tools/shot/capture-record.mjs');
  const root = mkdtempSync(join(tmpdir(), 'capture-account-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = captureAuthority(join(root, 'a')),
    b = captureAuthority(join(root, 'b'));
  const src = 'independent-scene';
  const frame = { file: 'f.png', index: 2, physicalSurfaces: 2, sha256: 'a'.repeat(64) };
  const allowed = new Set([src]);
  assert.throws(() => verifyFrameEvidence(a, allowed, frame), /Missing solver capture evidence/);
  frame.capture = frameEvidence(a, src, frame);
  assert.doesNotThrow(() => verifyFrameEvidence(captureAuthority(join(root, 'a')), allowed, frame));
  b.seal('fixture', []);
  assert.throws(() => verifyFrameEvidence(b, allowed, frame), /invalid render account/);
  assert.throws(() => verifyFrameEvidence(a, new Set(['other']), frame), /Missing solver capture evidence/);
  for (const change of [{ physicalSurfaces: 3 }, { sha256: 'b'.repeat(64) }])
    assert.throws(() => verifyFrameEvidence(a, allowed, { ...frame, ...change }), /invalid render account/);
});
test('changing model boundary metadata or external geometry invalidates the capture source', async (t) => {
  const { recordFilmSources, verifyFilmSources } = await import('../tools/shot/film-contact-source.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'model-proof-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const page = join(dir, 'scene.mjs'),
    model = join(dir, 'fixture.gltf'),
    buffer = join(dir, 'shape.bin');
  writeFileSync(
    page,
    "import {createStage} from '@margoengine/stage'; import {loadGLTF as open} from '@margoengine/gltf/pbr'; const s=await createStage('#view'); await open(s.engine,'./fixture.gltf');",
  );
  writeFileSync(model, JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'shape.bin' }] }));
  writeFileSync(buffer, 'first');
  const record = recordFilmSources([page]);
  assert.equal(Object.keys(record.sources).length, 3);
  writeFileSync(buffer, 'replacement');
  assert.throws(() => verifyFilmSources(record), /changed since capture/);
  writeFileSync(buffer, 'first');
  writeFileSync(
    model,
    JSON.stringify({
      asset: { version: '2.0' },
      extras: { margo: { worldAnchor: 1 } },
      buffers: [{ uri: 'shape.bin' }],
    }),
  );
  assert.throws(() => verifyFilmSources(record), /changed since capture/);
});
test('production accepts registered lighting and image passes alongside a solver-bound model', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'film-render-passes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'film.html');
  writeFileSync(join(root, 'prop.gltf'), JSON.stringify({ asset: { version: '2.0' } }));
  const scene = `
    import { createStage } from '@margoengine/stage';
    import { loadGLTF } from '@margoengine/gltf/pbr';
    import { applyGLTFPhysics } from '@margoengine/gltf/physics';
    import { addSky as makeSky } from '@margoengine/stage/sky';
    import { addLights } from '@margoengine/stage/lights';
    import { Sky } from '@margoengine/sky';
    import { Bloom } from '@margoengine/post/bloom';
    import { FXAA } from '@margoengine/post/fxaa';
    import { Tonemap } from '@margoengine/tonemap';
    const stage = await createStage('#viewport', { controls: false });
    const model = await loadGLTF(stage.engine, './prop.gltf');
    await applyGLTFPhysics(model);
    globalThis.showcase = stage;
  `;
  const check = (body) => {
    writeFileSync(path, `<script type="module">${scene}${body}</script>`);
    return checkFilmContactSource(path);
  };
  assert.equal(
    check(`
    await makeSky(stage, { moonPhase: 'full' });
    await addLights(stage, [{ type: 'point', position: [0, 1, 2], intensity: 18 }]);
    Bloom.attach(stage.engine, { strength: 0.15 });
    FXAA.attach(stage.engine);
  `),
    1,
  );
  assert.equal(
    check(`
    Sky.attach(stage.engine, { hours: 16, timeScale: 0 });
    Tonemap.attach(stage.engine, { exposure: -0.5, curve: 'neutral' });
  `),
    1,
  );
});
test('instanced picture assets require the registered decoder on every load', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'film-instanced-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'picture.mjs');
  writeFileSync(
    join(dir, 'props.gltf'),
    JSON.stringify({
      asset: { version: '2.0' },
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0 } } } }],
    }),
  );
  const open = "await loadGLTF(stage.engine, './props.gltf'";
  const check = (lines) => {
    writeFileSync(
      path,
      `
      import { createStage } from '@margoengine/stage';
      import { loadGLTF } from '@margoengine/gltf/pbr';
      import { instancing as decodeInstances } from '@margoengine/gltf/pbr-instancing';
      const stage = await createStage('#view');
      ${lines}
    `,
    );
    return checkFilmContactSource(path);
  };
  const admitted = `${open}, { decoders: { instancing: decodeInstances } });`;
  assert.equal(check(admitted), 1);
  assert.throws(() => check(`${admitted}\n${open});`), /requires the registered glTF decoder/);
});
test('production Water requires a loaded bed model and permits built-in SSR without callbacks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'film-water-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'picture.mjs');
  writeFileSync(join(dir, 'bed.gltf'), JSON.stringify({ asset: { version: '2.0' } }));
  const check = (lines) => {
    writeFileSync(
      path,
      `
      import { createStage } from '@margoengine/stage';
      import { loadGLTF } from '@margoengine/gltf/pbr';
      import { addProductionWater } from '@margoengine/water/production';
      import { Sky } from '@margoengine/sky';
      const stage = await createStage('#view');
      const bed = await loadGLTF(stage.engine, './bed.gltf');
      ${lines}
    `,
    );
    return checkFilmContactSource(path);
  };
  assert.equal(
    check(`
    const sky = Sky.attach(stage.engine, { hours: 16 });
    addProductionWater(stage.engine, bed, { size: [20, 40], refractionEdgeFade: 0.04, screenSpaceReflection: { maxDistance: 60 } }, sky);
  `),
    1,
  );
});
test('NAS refuses an unsigned movie at submission and when staged directly', async (t) => {
  if (process.platform !== 'win32') return t.skip('Windows NAS scheduled task integration');
  const { spawnSync } = await import('node:child_process');
  const { mkdirSync, existsSync, copyFileSync, readFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'nas-film-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, 'out'),
    dest = join(root, 'dest'),
    file = join(root, 'unsigned.mp4'),
    log = join(root, 'copy.log');
  mkdirSync(out);
  mkdirSync(dest);
  writeFileSync(file, 'unsigned fixture');
  const call = (name, args) =>
    spawnSync('powershell.exe', ['-NoProfile', '-File', join(import.meta.dirname, '../tools/nas', name), ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
  assert.equal(call('send-to-nas.ps1', [file, 'Film', '-Outbox', out]).status, 1);
  assert.equal(existsSync(join(out, 'Film', 'unsigned.mp4')), false);
  copyFileSync(file, join(out, 'unsigned.mp4'));
  const res = call('copy-to-nas.ps1', [
    '-Outbox',
    out,
    '-DestRoot',
    dest,
    '-Log',
    log,
    '-MutexName',
    'MargoProof' + process.pid,
  ]);
  assert.equal(res.status, 1, res.stderr);
  assert.ok(existsSync(join(out, 'unsigned.mp4')));
  assert.equal(existsSync(join(dest, 'unsigned.mp4')), false);
  assert.match(readFileSync(log, 'utf8'), /ERROR/);
});

test('a picture page may link a local stylesheet, checked like inline style; anything else is refused', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'film-css-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const page = join(root, 'shot.html');
  const html = (link) =>
    `<head>${link}</head><p id="s"></p><button id="b" type="button" aria-label="x">a</button><input id="i" type="range" min="0" max="1" value="0" step=".1"><output for="i"></output>`;
  writeFileSync(join(root, 'p.css'), 'body{margin:0}');
  writeFileSync(page, html('<link rel="stylesheet" href="./p.css">'));
  assert.equal(checkFilmContactSource(page), 2);
  for (const [link, css] of [
    ['<link rel="stylesheet" href="https://x.test/p.css">'],
    ['<link rel="stylesheet" href="//x.test/p.css">'],
    ['<link rel="preload" href="./p.css">'],
    ['<link rel="icon" href="./p.css">'],
    ['<link rel="stylesheet" href="./p.css" onload="x()">'],
    ['<link rel="stylesheet" href="./missing.css">'],
    ['<link rel="stylesheet" href="./p.css">', '@import "x.css";'],
    ['<link rel="stylesheet" href="./p.css">', 'a{background:url(x.png)}'],
    ['<link rel="stylesheet" href="./p.css">', 'a{content:"\\41"}'],
  ]) {
    writeFileSync(join(root, 'p.css'), css ?? 'body{margin:0}');
    writeFileSync(page, html(link));
    assert.throws(() => checkFilmContactSource(page), link + css);
  }
});

test('the real Last Train pages pass the source gate: film code and local modules are allowed, film-local contact code is not', () => {
  // Consumer integration (Node only): the pages used by last-train-full.film.json load every reachable module.
  for (const n of ['last-train', 'last-train-graphics', 'last-train-explainers'])
    assert.ok(checkFilmContactSource(join(import.meta.dirname, '../examples/showcase-films/' + n + '.html')) > 1, n);
});

test('the vehicle library whole-scene pages pass the source gate: bare package imports, not /packages/ paths', () => {
  // Their first dev-PC job failed at render time because the pages imported package internals by path.
  for (const n of ['kit-caboose-shot', 'oldwest-consist-shot'])
    assert.ok(checkFilmContactSource(join(import.meta.dirname, '../examples/vehicle-library/' + n + '.html')) >= 1, n);
});
