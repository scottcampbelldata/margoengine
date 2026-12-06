// `npm run test:shot` (WebGPU): a jittered shot (shot.jitter, docs/shots.md "Jittered sub-frames") on the shot tool's
// test scene (tools/shot/test/scene.js).
// 1. The GPU sum and resolve give the CPU maths' frames (pixels.js addSubframe and resolveFrame): the same shot at 2x
//    supersampling and four sub-frames over the shutter, once through the CPU and once summed on the GPU with no
//    offsets (`jitter` width 0), differ by at most one 8-bit code, in under 0.01 percent of the channels (float32 on the
//    GPU against float64 in script, at the dither's rounding), and record the same probe camera.
// 2. Jittered sub-frames (Blackman-Harris, 2 pixels, 8 sub-frames, no supersampling) render identically twice, differ
//    from the unjittered frames, and record the probe's camera without the last sub-frame's shift.
// Needs `npm run build:packages` first.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decodePNG } from '@margoengine/headless/compare';
import { parseShot } from '../shot-file.mjs';
import { shoot } from '../render.mjs';

const root = resolve(import.meta.dirname, '../../..');
process.chdir(root);
const FPS = 60,
  FRAMES = 6;
const shotFile = (id, extra) =>
  parseShot({
    format: 'margo-cutscene',
    version: 1,
    duration: 1,
    tracks: [
      {
        type: 'camera',
        id: 'orbit',
        keys: [
          { time: 0, position: [0, 6, 14], target: [0, 1, 0], fov: 50 },
          { time: 1, position: [10, 4, 9], target: [0, 1, 0], fov: 40, ease: 'smoothstep' },
        ],
      },
    ],
    shot: {
      format: 'margo-shot',
      version: 1,
      id,
      seed: 4242,
      size: [270, 480],
      fps: FPS,
      seconds: FRAMES / FPS,
      warmup: 4,
      probes: { late: 4 / FPS },
      shutter: 180,
      page: {
        path: 'tools/shot/test/scene.html',
        css: '#viewport{position:fixed;inset:0;width:100%!important;height:100%!important}',
        engine: 'shotScene.engine',
        canvas: '#viewport',
      },
      ...extra,
    },
  });
const quiet = () => {};
const render = async (id, extra) => {
  const out = join(root, 'test-results', 'shots', id);
  rmSync(out, { recursive: true, force: true });
  const manifest = await shoot(shotFile(id, extra), { out, log: quiet });
  assert.equal(manifest.determinism.identical, true, `two renders of ${id} differ`);
  const frames = [];
  for (const record of manifest.files)
    frames.push(await decodePNG(new Uint8Array(readFileSync(join(out, record.file)))));
  return { manifest, frames };
};

// 1. The GPU sum against the CPU maths.
const cpu = await render('test-scene-cpu-sum', { supersample: 2, subframes: 4, msaa: 1 }),
  gpu = await render('test-scene-gpu-sum', {
    supersample: 2,
    subframes: 4,
    msaa: 1,
    jitter: { filter: 'box', width: 0 },
  });
{
  let max = 0,
    differ = 0,
    total = 0;
  for (let f = 0; f < FRAMES; f++)
    for (let i = 0; i < cpu.frames[f].data.length; i++) {
      if (i % 4 === 3) continue;
      const d = Math.abs(cpu.frames[f].data[i] - gpu.frames[f].data[i]);
      total++;
      if (d) differ++;
      if (d > max) max = d;
    }
  assert.ok(max <= 1, `the GPU resolve is ${max} codes from the CPU maths`);
  assert.ok(differ / total < 1e-4, `${differ} of ${total} channels differ from the CPU maths`);
  assert.equal(gpu.manifest.capture, 'gpu');
  assert.deepEqual(gpu.manifest.probes.late.viewProjection, cpu.manifest.probes.late.viewProjection);
}

// 2. Jittered sub-frames.
{
  const jittered = await render('test-scene-jitter', {
    supersample: 1,
    subframes: 8,
    msaa: 1,
    jitter: { filter: 'blackman-harris', width: 2 },
  });
  const still = await render('test-scene-no-jitter', {
    supersample: 1,
    subframes: 8,
    msaa: 1,
    jitter: { filter: 'box', width: 0 },
  });
  assert.notDeepEqual(jittered.frames[0].data, still.frames[0].data, 'the jitter changed no pixel');
  // The probe's camera is the unjittered one: float32 rounding of the shift taken out, nothing more.
  const a = jittered.manifest.probes.late.viewProjection,
    b = still.manifest.probes.late.viewProjection;
  for (let i = 0; i < 16; i++)
    assert.ok(
      Math.abs(a[i] - b[i]) <= 1e-5 * Math.max(1, Math.abs(b[i])),
      `matrix entry ${i}: ${a[i]} against ${b[i]}`,
    );
}
console.log('jitter check passed');
