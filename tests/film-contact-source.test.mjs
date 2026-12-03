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
