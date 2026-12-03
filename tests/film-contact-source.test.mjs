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
    ['export const broken = ;',/Cannot check/],
  ]){
    writeFileSync(file,src);
    assert.throws(()=>checkFilmContactSource(page),reason);
  }
  writeFileSync(file,"import {applyGLTFPhysics} from '@margoengine/gltf/physics'; export const stage=(model,physics)=>applyGLTFPhysics(model,{physics});");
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
  assert.deepEqual(await verifyFootageSources(movie),receipt);
  writeFileSync(movie,'unverified replacement');
  await assert.rejects(verifyFootageSources(movie),/Footage does not match/);
  writeFileSync(path,"export const camera=[0,2,4];");
  assert.throws(()=>verifyFilmSources(receipt),/changed since capture/);
});
