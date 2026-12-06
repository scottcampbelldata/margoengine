import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { pictureFile, pictureRoute, nativePictureFile, privatePictureServer } from '../tools/shot/production-page.mjs';
import { recordFilmSources, verifyFilmSources } from '../tools/shot/film-contact-source.mjs';

test('native private shot and source evidence resolve the same persistent files', () => {
  const root = mkdtempSync(join(tmpdir(), 'margo private set '));
  try {
    const page = join(root, 'shot.html');
    writeFileSync(
      page,
      '<canvas id="viewport"></canvas><script type="module">import {createStage} from "@margoengine/stage";import {loadGLTF} from "@margoengine/gltf/pbr";const stage=await createStage("#viewport");await loadGLTF(stage.engine,"./prop.gltf");globalThis.showcase=stage;</script>',
    );
    const prop = join(root, 'prop.gltf');
    writeFileSync(prop, JSON.stringify({ asset: { version: '2.0' } }));
    const source = pictureFile('shot.html', root);
    assert.equal(nativePictureFile(decodeURIComponent(pictureRoute('shot.html', root)), root), realpathSync(page));
    const record = recordFilmSources([source]);
    assert.ok(record.sources[realpathSync(prop)]);
    writeFileSync(prop, JSON.stringify({ asset: { version: '2.0' }, extras: { changed: true } }));
    assert.throws(() => verifyFilmSources(record), /changed/);
    assert.throws(() => nativePictureFile('/@fs/' + import.meta.filename, root), /outside/);
    assert.throws(() => pictureFile('missing.html', root), /ENOENT/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('browser private shots resolve package imports in the engine snapshot', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'margo private browser '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [plugin] = privatePictureServer(root);
  const [engine, base] = plugin.config().server.fs.allow;
  assert.equal(base, realpathSync(root));
  let imported;
  const hook = {
    resolve: (...args) => {
      imported = args;
      return 'engine-package';
    },
  };
  assert.equal(
    await plugin.resolveId.call(hook, '@margoengine/water/production', join(base, 'shot.html'), {}),
    'engine-package',
  );
  assert.deepEqual(imported, ['@margoengine/water/production', join(engine, 'vite.config.mjs'), { skipSelf: true }]);
  assert.equal(plugin.resolveId.call(hook, './bed.glb', join(base, 'shot.html'), {}), undefined);
  assert.equal(plugin.resolveId.call(hook, '@margoengine/water/production', join(engine, 'any.mjs'), {}), undefined);
});

test('the shot server serves and transforms a private page and reads its model by canonical path', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'margo private film '));
  const page = 'shot.html';
  const model = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02]);
  writeFileSync(
    join(root, page),
    '<!doctype html><html><body><script type="module">export const picture = 42;</script></body></html>',
  );
  writeFileSync(join(root, 'bed.glb'), model);
  const server = await createServer({
    configFile: false,
    plugins: privatePictureServer(root),
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, watch: null },
  });
  t.after(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const pageUrl = new URL(pictureRoute(page, root), origin);
  const response = await fetch(pageUrl);
  assert.equal(response.status, 200);
  const document = await response.text();
  const proxy = document.match(/src="([^"]+\?html-proxy[^"]+)"/)?.[1];
  assert.ok(proxy, 'Vite did not turn the inline stage into a module');
  const script = await fetch(new URL(proxy.replaceAll('&amp;', '&'), pageUrl));
  assert.equal(script.status, 200);
  assert.match(await script.text(), /export const picture = 42/);
  const asset = await fetch(new URL('./bed.glb', pageUrl));
  assert.equal(asset.status, 200);
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), model);
});
