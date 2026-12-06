// The frame check imports the verifier modules in the page by URL and requires the installed verifier to be that very
// function, so the URLs must be the ones the render server (scripts/browser.js startDevServer, the repository's Vite
// config, rooted at the working directory, as the render runner serves its snapshot) rewrites a page's imports to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { startDevServer } from '../scripts/browser.js';
import { packageVerifierUrls } from '../tools/shot/physical-frame.mjs';

test('the verifier URLs are the ones the render server serves a film page', async (t) => {
  mkdirSync('test-results', { recursive: true });
  const dir = mkdtempSync(join('test-results', 'verifier-urls-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'page.js'),
    "export { verifyGLTFSceneContacts } from '@margoengine/gltf/physics';\nexport { verifyProductionWater } from '@margoengine/water/production';\nexport { verifyScatterContacts } from '@margoengine/scatter/contact-check';\n",
  );
  const { server, close } = await startDevServer({ startPath: '/tools/shot/blank.html', port: 'free' });
  try {
    const url = `http://127.0.0.1:${server.httpServer.address().port}/${relative('.', dir).split('\\').join('/')}/page.js`;
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    assert.equal(response.status, 200);
    const served = [...(await response.text()).matchAll(/from\s*["']([^"']+)["']/g)].map((m) => m[1]);
    const own = packageVerifierUrls();
    assert.deepEqual(served, [own.scene, own.water, own.scatter]);
    for (const path of served)
      assert.equal((await fetch(new URL(path, url), { signal: AbortSignal.timeout(60_000) })).status, 200);
  } finally {
    await close();
  }
});

test('a package outside the served root is named by its /@fs/ path', () => {
  const urls = packageVerifierUrls(tmpdir());
  assert.match(urls.scene, /^\/@fs\/.*\/packages\/gltf\/dist\/physics\.js$/);
  assert.match(urls.water, /^\/@fs\/.*\/packages\/water\/dist\/production\.js$/);
  assert.match(urls.scatter, /^\/@fs\/.*\/packages\/scatter\/dist\/contact-check\.js$/);
});
