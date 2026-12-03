import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pictureFile,pictureRoute,nativePictureFile} from '../tools/shot/production-page.mjs';
import {recordFilmSources,verifyFilmSources} from '../tools/shot/film-contact-source.mjs';

test('native private shot and source evidence resolve the same persistent files',()=>{
  const root=mkdtempSync(join(tmpdir(),'margo private set '));
  try {
    const page=join(root,'shot.html');
    writeFileSync(page,'<canvas id="viewport"></canvas><script type="module">import {createStage} from "@margoengine/stage";import {loadGLTF} from "@margoengine/gltf/pbr";const stage=await createStage("#viewport");await loadGLTF(stage.engine,"./prop.gltf");globalThis.showcase=stage;</script>');
    const prop=join(root,'prop.gltf');
    writeFileSync(prop,JSON.stringify({asset:{version:'2.0'}}));
    const source=pictureFile('shot.html',root);
    assert.equal(nativePictureFile(decodeURIComponent(pictureRoute('shot.html',root)),root),realpathSync(page));
    const record=recordFilmSources([source]);
    assert.ok(record.sources[realpathSync(prop)]);
    writeFileSync(prop,JSON.stringify({asset:{version:'2.0'},extras:{changed:true}}));
    assert.throws(()=>verifyFilmSources(record),/changed/);
    assert.throws(()=>nativePictureFile('/@fs/'+import.meta.filename,root),/outside/);
    assert.throws(()=>pictureFile('missing.html',root),/ENOENT/);
  }finally{rmSync(root,{recursive:true,force:true})}
});
