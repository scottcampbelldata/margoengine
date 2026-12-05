import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkFilmContactSource} from '../tools/shot/film-contact-source.mjs';

test('film builds reject local geometry, contact decisions and pass flags throughout the dependency graph',t=>{
  const root=mkdtempSync(join(tmpdir(),'film-contact-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'stage.mjs'),page=join(root,'shot.html');
  writeFileSync(page,'<script type="module" src="./stage.mjs"></script>');
  for(const [src,reason] of [
    ["export const bounds = {shape:'box',halfExtents:[1,2,3]};",/collision geometry/],
    ['export const opts={clearance(p){return p[1]>.7 ? .02 : -.01}};',/contact decision/],
    ['export const result={handChecked:true};',/pass flag/],
    ["import './missing.mjs';",/ENOENT/],
    ["const x=1; export const yes=x<2;",/package-only/],
    ["const generic=(a,b)=>a[0]<b[0];",/package-only/],
    ["import { fn } from 'unreviewed'; fn();",/package-only/],
    ["import {createStage} from '@margoengine/stage'; const s=await createStage('#v'); s['constructor']('return true');",/package-only/],
    ['export const broken = ;',/Cannot check/],
  ]){
    writeFileSync(file,src);
    assert.throws(()=>checkFilmContactSource(page),reason);
  }
  writeFileSync(join(root,'room.gltf'),JSON.stringify({asset:{version:'2.0'}}));
  writeFileSync(file,"import {createStage} from '@margoengine/stage'; import {loadGLTF} from '@margoengine/gltf/pbr'; import {applyGLTFPhysics} from '@margoengine/gltf/physics'; const stage=await createStage('#viewport'); const model=await loadGLTF(stage.engine,'./room.gltf'); await applyGLTFPhysics(model); globalThis.showcase=stage;");
  assert.equal(checkFilmContactSource(page),2);
});

test('encoder refuses missing or changed render-time evidence before opening ffmpeg',async t=>{
  const {recordFilmSources,verifyFilmSources}=await import('../tools/shot/film-contact-source.mjs');
  const {encodeShot,verifyFootageSources}=await import('../tools/shot/encode.mjs');
  const {createHash}=await import('node:crypto');
  const root=mkdtempSync(join(tmpdir(),'film-proof-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path=join(root,'picture.mjs'),manifest=join(root,'manifest.json'),movie=join(root,'picture.mp4');
  writeFileSync(path,"export const camera=[0,1,4];");
  const receipt=recordFilmSources([path]);
  assert.deepEqual(verifyFilmSources(receipt),receipt);
  writeFileSync(manifest,JSON.stringify({format:'margo-shot-frames',handChecked:true}));
  await assert.rejects(encodeShot(root),/Missing render-time/);
  writeFileSync(movie,'independent fixture');
  writeFileSync(movie+'.inputs.json',JSON.stringify({pictureSources:receipt,
    footageSha256:createHash('sha256').update('independent fixture').digest('hex')}));
  await assert.rejects(verifyFootageSources(movie),/Missing current solver coverage/);
  writeFileSync(movie+'.inputs.json',JSON.stringify({solverCoverageVersion:1,pictureSources:receipt,
    footageSha256:createHash('sha256').update('independent fixture').digest('hex')}));
  await assert.rejects(verifyFootageSources(movie),/Missing or invalid render account/);
  writeFileSync(path,"export const camera=[0,2,4];");
  assert.throws(()=>verifyFilmSources(receipt),/changed since capture/);
});
test('production rejects executable hooks, unchecked nested scripts, event attributes and remapped packages',async t=>{
  const {checkPackagePage}=await import('../tools/shot/package-picture.mjs');
  assert.doesNotThrow(()=>checkPackagePage({engine:'showcase.engine'}));
  for(const key of ['apply','overlay','settings','ground','hour','film','aovs','ships','sea','shutter'])
    assert.throws(()=>checkPackagePage({engine:'showcase.engine',[key]:'something.test'}),/Unregistered/);
  assert.throws(()=>checkPackagePage({engine:'other.engine'}),/package stage/);
  const dir=mkdtempSync(join(tmpdir(),'film-source-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'index.html');
  for(const html of ['<div onclick="check()"></div>','<script type="importmap">{}</script>',
    '<script src="//example.com/picture.mjs"></script>']){
    writeFileSync(path,html);
    assert.throws(()=>checkFilmContactSource(path),/Unsupported|Cannot check/);
  }
  writeFileSync(path,'<script src="./main.mjs" type="module"></script>');
  writeFileSync(join(dir,'main.mjs'),"import './approvals.mjs';");
  writeFileSync(join(dir,'approvals.mjs'),'const f=(x,y)=>x[0]<y[0];');
  assert.throws(()=>checkFilmContactSource(path),/approvals.mjs.*package-only/);
});
test('frame receipts reject a hand-written result, changed pixels, a substituted source and another render account',async t=>{
  const {captureAuthority,frameEvidence,verifyFrameEvidence}=await import('../tools/shot/capture-record.mjs');
  const root=mkdtempSync(join(tmpdir(),'capture-account-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const a=captureAuthority(join(root,'a')),b=captureAuthority(join(root,'b'));
  const src='independent-scene';
  const frame={file:'f.png',index:2,physicalSurfaces:2,sha256:'a'.repeat(64)};
  const allowed=new Set([src]);
  assert.throws(()=>verifyFrameEvidence(a,allowed,frame),/Missing solver capture evidence/);
  frame.capture=frameEvidence(a,src,frame);
  assert.doesNotThrow(()=>verifyFrameEvidence(captureAuthority(join(root,'a')),allowed,frame));
  b.seal('fixture',[]);
  assert.throws(()=>verifyFrameEvidence(b,allowed,frame),/invalid render account/);
  assert.throws(()=>verifyFrameEvidence(a,new Set(['other']),frame),/Missing solver capture evidence/);
  for(const change of [{physicalSurfaces:3},{sha256:'b'.repeat(64)}])
    assert.throws(()=>verifyFrameEvidence(a,allowed,{...frame,...change}),/invalid render account/);
});
test('changing model boundary metadata or external geometry invalidates the capture source',async t=>{
  const {recordFilmSources,verifyFilmSources}=await import('../tools/shot/film-contact-source.mjs');
  const dir=mkdtempSync(join(tmpdir(),'model-proof-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const page=join(dir,'scene.mjs'), model=join(dir,'fixture.gltf'), buffer=join(dir,'shape.bin');
  writeFileSync(page,"import {createStage} from '@margoengine/stage'; import {loadGLTF as open} from '@margoengine/gltf/pbr'; const s=await createStage('#view'); await open(s.engine,'./fixture.gltf');");
  writeFileSync(model,JSON.stringify({asset:{version:'2.0'},buffers:[{uri:'shape.bin'}]}));
  writeFileSync(buffer,'first');
  const record=recordFilmSources([page]);
  assert.equal(Object.keys(record.sources).length,3);
  writeFileSync(buffer,'replacement');
  assert.throws(()=>verifyFilmSources(record),/changed since capture/);
  writeFileSync(buffer,'first');
  writeFileSync(model,JSON.stringify({asset:{version:'2.0'},extras:{margo:{worldAnchor:1}},buffers:[{uri:'shape.bin'}]}));
  assert.throws(()=>verifyFilmSources(record),/changed since capture/);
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
  assert.equal(check(`
    await makeSky(stage, { moonPhase: 'full' });
    await addLights(stage, [{ type: 'point', position: [0, 1, 2], intensity: 18 }]);
    Bloom.attach(stage.engine, { strength: 0.15 });
    FXAA.attach(stage.engine);
  `), 1);
  assert.equal(check(`
    Sky.attach(stage.engine, { hours: 16, timeScale: 0 });
    Tonemap.attach(stage.engine, { exposure: -0.5, curve: 'neutral' });
  `), 1);
  for (const body of [
    `makeSky(stage.engine);`,
    `addLights(stage);`,
    `FXAA.attach(stage.engine, {});`,
    `Bloom.attach(model, { strength: 0.15 });`,
    `Tonemap.attach(stage.engine, { source: 'foreign' });`,
    `const grade = { extensions: [] }; Tonemap.attach(stage.engine, grade);`,
    `Tonemap.attach(stage.engine, { extensions: [{ wgsl: 'custom program' }] });`,
    `Tonemap.attach(stage.engine, { exposure: () => 0.5 });`,
    `import { Water } from '@margoengine/water'; Water.attach(stage.engine);`,
  ]) assert.throws(() => check(body), /package-only/);
});
test('instanced picture assets require the registered decoder on every load', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'film-instanced-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'picture.mjs');
  writeFileSync(join(dir, 'props.gltf'), JSON.stringify({
    asset: { version: '2.0' },
    nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0 } } } }],
  }));
  const open = "await loadGLTF(stage.engine, './props.gltf'";
  const check = (lines) => {
    writeFileSync(path, `
      import { createStage } from '@margoengine/stage';
      import { loadGLTF } from '@margoengine/gltf/pbr';
      import { instancing as decodeInstances } from '@margoengine/gltf/pbr-instancing';
      const stage = await createStage('#view');
      ${lines}
    `);
    return checkFilmContactSource(path);
  };
  const admitted = `${open}, { decoders: { instancing: decodeInstances } });`;
  assert.equal(check(admitted), 1);
  assert.throws(() => check(`${admitted}\n${open});`), /requires the registered glTF decoder/);
  assert.throws(() => check(`${open}, { decoders: { instancing: 'arbitrary' } });`), /package-only/);
  assert.throws(() => check(`${open}, { decoders: { instancing: decodeInstances }, baseURL: 'elsewhere' });`), /package-only/);
});
test('production Water requires a loaded bed model and permits built-in SSR without callbacks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'film-water-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'picture.mjs');
  writeFileSync(join(dir, 'bed.gltf'), JSON.stringify({ asset: { version: '2.0' } }));
  const check = (lines) => {
    writeFileSync(path, `
      import { createStage } from '@margoengine/stage';
      import { loadGLTF } from '@margoengine/gltf/pbr';
      import { addProductionWater } from '@margoengine/water/production';
      import { Sky } from '@margoengine/sky';
      const stage = await createStage('#view');
      const bed = await loadGLTF(stage.engine, './bed.gltf');
      ${lines}
    `);
    return checkFilmContactSource(path);
  };
  assert.equal(check(`
    const sky = Sky.attach(stage.engine, { hours: 16 });
    addProductionWater(stage.engine, bed, { size: [20, 40], refractionEdgeFade: 0.04, screenSpaceReflection: { maxDistance: 60 } }, sky);
  `), 1);
  for (const line of [
    `addProductionWater(stage.engine, { nodes: [] });`,
    `addProductionWater(stage.engine, bed, { terrain: {} });`,
    `addProductionWater(stage.engine, bed, { sceneColor: () => null });`,
    `addProductionWater(stage.engine, bed, { screenSpaceReflection: { source: () => bed } });`,
    `addProductionWater(stage.engine, bed, {}, stage);`,
  ]) assert.throws(() => check(line), /package-only/);
});
test('NAS refuses an unsigned movie at submission and when staged directly',async t=>{
  if(process.platform!=='win32')return t.skip('Windows NAS scheduled task integration');
  const {spawnSync}=await import('node:child_process');
  const {mkdirSync,existsSync,copyFileSync,readFileSync}=await import('node:fs');
  const root=mkdtempSync(join(tmpdir(),'nas-film-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const out=join(root,'out'),dest=join(root,'dest'),file=join(root,'unsigned.mp4'),log=join(root,'copy.log');
  mkdirSync(out);mkdirSync(dest);writeFileSync(file,'unsigned fixture');
  const call=(name,args)=>spawnSync('powershell.exe',['-NoProfile','-File',join(import.meta.dirname,'../tools/nas',name),...args],{encoding:'utf8',windowsHide:true});
  assert.equal(call('send-to-nas.ps1',[file,'Film','-Outbox',out]).status,1);
  assert.equal(existsSync(join(out,'Film','unsigned.mp4')),false);
  copyFileSync(file,join(out,'unsigned.mp4'));
  const res=call('copy-to-nas.ps1',['-Outbox',out,'-DestRoot',dest,'-Log',log,'-MutexName','MargoProof'+process.pid]);
  assert.equal(res.status,1,res.stderr);
  assert.ok(existsSync(join(out,'unsigned.mp4')));
  assert.equal(existsSync(join(dest,'unsigned.mp4')),false);
  assert.match(readFileSync(log,'utf8'),/ERROR/);
});

test('a picture page may link a local stylesheet, checked like inline style; anything else is refused', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'film-css-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const page = join(root, 'shot.html');
  const html = (link) => `<head>${link}</head><p id="s"></p><button id="b" type="button" aria-label="x">a</button><input id="i" type="range" min="0" max="1" value="0" step=".1"><output for="i"></output>`;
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

test('the Last Train picture pages clear the page-structure check (link, player controls, stylesheet)', () => {
  // Consumer integration: the real pages. Their inline scripts are judged by the separate package-only grammar
  // (KB-FILM-PAGE-GRAMMAR); this asserts only that the page walker no longer rejects the markup or the stylesheet.
  for (const n of ['last-train', 'last-train-graphics', 'last-train-explainers']) {
    try {
      checkFilmContactSource(join(import.meta.dirname, '../examples/showcase-films/' + n + '.html'));
    } catch (e) {
      assert.doesNotMatch(e.message, /Unsupported (picture page|executable or embedded)|picture page link|External picture styles|ENOENT/, n);
    }
  }
});
