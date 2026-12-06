// The page gate every job passes before the queue and every render passes before its browser (film-contact-source.mjs
// checkShotPage, queue.mjs checkJobPages), in Node without a GPU, and the render's setup pass (setup-pass.mjs). Each
// failure class that reached the render machine (lanes B2 and C2, 2026-12-06) is planted here and must be refused.
// Needs the terrain, gltf and scatter packages built, as every shot does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkPageModules } from '../tools/shot/film-contact-source.mjs';
import { checkJobPages, jobPages, writeJob } from '../tools/shot/queue.mjs';
import { SETUP_WIDTH, setupPass, setupShot } from '../tools/shot/setup-pass.mjs';
import { parseShot } from '../tools/shot/shot-file.mjs';

const VERIFIERS = "import '@margoengine/gltf/physics'; import '@margoengine/scatter/contact-check';";
function pages(t) {
  const root = mkdtempSync(join(tmpdir(), 'page-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return (name, src, hooks = {}) => {
    writeFileSync(join(root, name + '.mjs'), src);
    writeFileSync(join(root, name + '.html'), `<script type="module" src="./${name}.mjs"></script>`);
    return { path: join(root, name + '.html'), engine: 'showcase.engine', canvas: '#viewport', ...hooks };
  };
}

test('the page gate passes a page whose modules load, whose imports exist and which defines its hooks', (t) => {
  const page = pages(t);
  const good = page(
    'good',
    `${VERIFIERS} import { heightfieldGeometry } from '@margoengine/terrain';
globalThis.showcase = { engine: heightfieldGeometry, apply(state) {}, shutter: null };`,
    { apply: 'showcase.apply', shutter: 'showcase.shutter' },
  );
  assert.deepEqual(checkPageModules(good), ['verify-scene-contacts', 'verify-scatter-contacts']);
});

test('the page gate refuses a module that does not load (a missing import, an unbuilt package)', (t) => {
  const bad = pages(t)(
    'missing',
    `${VERIFIERS} import '@margoengine/no-such-package'; globalThis.showcase = { engine: 1 };`,
  );
  assert.throws(() => checkPageModules(bad), /modules the page imports do not load: @margoengine\/no-such-package/);
  assert.throws(() => checkPageModules(bad, { graphicsOnly: true }), /do not load/, 'a card loads its modules too');
});

test('the page gate refuses a name the page imports that its package does not export', (t) => {
  const bad = pages(t)(
    'unexported',
    `${VERIFIERS} import { heightfieldGeometry, noSuchExport } from '@margoengine/terrain';
globalThis.showcase = { engine: [heightfieldGeometry, noSuchExport] };`,
  );
  assert.throws(() => checkPageModules(bad), /not exported: noSuchExport from @margoengine\/terrain/);
});

test('the page gate leaves out type-only imports of a TypeScript page, which have no runtime export', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'page-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'typed.ts'),
    `${VERIFIERS} import { type OnlyAType, heightfieldGeometry } from '@margoengine/terrain';
import type { AlsoOnlyAType } from '@margoengine/terrain';
const keep: OnlyAType | AlsoOnlyAType | null = null;
globalThis.showcase = { engine: [heightfieldGeometry, keep] };`,
  );
  writeFileSync(join(root, 'typed.html'), '<script type="module">import "./typed.ts";</script>');
  const page = { path: join(root, 'typed.html'), engine: 'showcase.engine', canvas: '#viewport' };
  assert.deepEqual(checkPageModules(page), ['verify-scene-contacts', 'verify-scatter-contacts']);
});

test('the page gate refuses a shot hook the page never defines (showcase.apply is not a function)', (t) => {
  const bad = pages(t)('nohook', `${VERIFIERS} globalThis.showcase = { engine: 1 };`, { apply: 'showcase.apply' });
  assert.throws(() => checkPageModules(bad), /hooks the page never defines: apply \(showcase\.apply\)/);
});

test('the page gate refuses a world shot whose page installs no frame verifier', (t) => {
  const bad = pages(t)('noverifier', 'globalThis.showcase = { engine: 1 };');
  assert.throws(() => checkPageModules(bad), /verifier, which no module the page loads installs/);
  assert.deepEqual(checkPageModules(bad, { graphicsOnly: true }), []);
});

test('a job is refused before the queue when its page fails the gate or its shot file is missing', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'job-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const shot = (name, path) => {
    const json = {
      format: 'margo-cutscene',
      version: 1,
      duration: 2,
      tracks: [],
      shot: {
        format: 'margo-shot',
        version: 1,
        id: name,
        seconds: 2,
        page: { path, engine: 'showcase.engine', canvas: '#c' },
      },
    };
    writeFileSync(join(root, name + '.json'), JSON.stringify(json));
    return name + '.json';
  };
  const job = { format: 'margo-shot-job', version: 1, shot: shot('a', 'pages/a.html') };
  // The pages each kind of job opens: a shot job's, a film job's master, film.mjs render's; a script job's none.
  writeFileSync(join(root, 'f.film.json'), JSON.stringify({ master: 'a.json' }));
  for (const j of [job, { film: 'f.film.json' }, { script: 'tools/shot/film.mjs', args: ['render', 'f.film.json'] }])
    assert.equal(jobPages(j, root)[0].page.path, 'pages/a.html');
  assert.deepEqual(jobPages({ script: 'tools/shot/bake.mjs', args: [] }, root), []);
  const refuse = () => {
    throw new Error('Missing solver boundary');
  };
  assert.throws(
    () => checkJobPages(job, { repo: root, check: refuse }),
    /Refused before the queue: a\.json: Missing solver boundary/,
  );
  assert.throws(() => jobPages({ shot: 'gone.json' }, root), /ENOENT/, 'a missing shot file fails closed');
  // writeJob runs the gate itself: a job naming no shot file in this repository never reaches the folder.
  const queue = join(root, 'queue');
  mkdirSync(queue);
  assert.throws(() => writeJob(queue, { format: 'margo-shot-job', version: 1, shot: 'no/such/shot.json' }), /ENOENT/);
  assert.deepEqual(readdirSync(queue), []);
});

test('the setup pass draws one small frame of the same page and reports the page error, leaving nothing behind', async (t) => {
  const file = parseShot({
    format: 'margo-cutscene',
    version: 1,
    duration: 8,
    tracks: [],
    shot: {
      format: 'margo-shot',
      version: 1,
      id: 's',
      seconds: 8,
      size: [1920, 1080],
      supersample: 1.5,
      subframes: 4,
      probes: { mid: 4 },
      page: { path: 'p.html', engine: 'showcase.engine', canvas: '#c', query: { glb: 'x' } },
    },
  });
  const quick = setupShot(file);
  assert.deepEqual(quick.shot.size, [SETUP_WIDTH, 216]);
  assert.equal(Math.round(quick.shot.seconds * quick.shot.fps), 1);
  assert.deepEqual(quick.shot.probes, {});
  assert.deepEqual(quick.shot.page, file.shot.page);
  const out = mkdtempSync(join(tmpdir(), 'setup-pass-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const shoot = async (shot, { out: dir }) => {
    mkdirSync(dir, { recursive: true });
    throw new Error('page.evaluate: Error: Missing solver boundary for carbody_lod0');
  };
  await assert.rejects(setupPass(file, { out, shoot }), /Missing solver boundary for carbody_lod0/);
  assert.ok(!existsSync(join(out, 'setup-pass')));
});
