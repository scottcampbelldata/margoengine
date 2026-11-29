// Renders cloth-walk.html: a person wearing their coat as cloth (@margoengine/humans/cloth), walking, at chosen times and
// sides. With no model the code-built body walks in the generated overcoat; `--model=<file.glb>` draws a loaded person
// with its textures. `--shots=walk@0.5:q34,walk@0.85:back` picks the frames (clip@seconds:view, view front, back, side,
// q34 or q34back); `--options={json}` passes clothPerson options; `--skinned` draws the garments by their skin instead (the before picture); `--out=<dir>` writes there.
// Writes cloth-walk-<name>-<clip>-<time>-<view>.png and a .txt beside them.
//   node scripts/run-with-timeout.mjs --max=10 -- node packages/humans/test/cloth-walk.browser.mjs [--model=x.glb]
// Fails on a GPU or page error.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { openBrowser } from '../../../scripts/browser.js';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const modelFile = arg('model'),
  skinned = process.argv.includes('--skinned'),
  outDir = arg('out') ?? 'test-results/humans',
  shots = (arg('shots') ?? 'walk@0.5:q34,walk@0.85:back,walk@1.2:side,walk@1.6:front').split(',').map((s) => {
    const [clip, rest] = s.split('@'),
      [time, view] = rest.split(':');
    return { clip, time: Number(time), view };
  });
mkdirSync('test-results/humans', { recursive: true });
mkdirSync(outDir, { recursive: true });
let url = null,
  name = 'addbody';
if (modelFile) {
  name = basename(modelFile, '.glb');
  copyFileSync(modelFile, 'test-results/humans/cloth-walk-model.glb');
  url = '/test-results/humans/cloth-walk-model.glb';
}
const { page, close, hardware } = await openBrowser({
  startPath: '/packages/humans/test/cloth-walk.html',
  port: 'free',
});
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('console', (m) => m.type() === 'log' && m.text().startsWith('cloth-walk ') && console.log(m.text()));
try {
  await page.waitForFunction(() => window.ready, null, { timeout: 60_000 });
  const backend = hardware.compat ? 'webgl2' : 'webgpu',
    result = await page.evaluate((o) => window.renderWalk(o), {
      model: url,
      shots,
      cloth: !skinned,
      options: JSON.parse(arg('options') ?? '{}'),
    });
  const lines = [`Cloth walk: ${name} on ${backend}${skinned ? ', skinned' : ''}`, JSON.stringify(result.info)];
  for (const shot of result.shots) {
    const file = join(
      outDir,
      `cloth-walk-${name}${skinned ? '-skinned' : ''}-${shot.clip}-${shot.time}-${shot.view}.png`,
    );
    writeFileSync(file, Buffer.from(shot.png, 'base64'));
    lines.push(file);
    console.log(file);
  }
  writeFileSync(join(outDir, `cloth-walk-${name}${skinned ? '-skinned' : ''}.txt`), lines.join('\n'));
  assert.deepEqual([...errors, ...result.errors], [], 'no page or GPU errors');
} finally {
  await close();
}
