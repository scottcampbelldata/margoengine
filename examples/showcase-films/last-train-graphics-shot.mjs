// Render one Last Train graphic as footage with the shot tool (tools/shot): writes its shot file (4K, 24 fps, 8
// sub-frames, the master's settings) to test-results/last-train-graphics/<name>.shot.json and runs tools/shot/cli.mjs
// on it, passing any arguments after `--` through.
// Usage: node examples/showcase-films/last-train-graphics-shot.mjs --shot=c3-map [--chapter=3] [--seconds=75] [--draft] -- --production --encode
// --shot=<explainer> renders an asset explainer instead (last-train-explainers.js EXPLAINERS): a landscape one in the film
// page itself (last-train.html?explainer=, the film tier, the film's warm-up for its streamed ground), a studio one on
// last-train-explainers.html.
// --draft renders a preview's footage instead: 1920 x 1080, one sub-frame, no supersampling (the film's preview cuts).
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
// Lengths and stills as in last-train-graphics.js GRAPHICS.
const LENGTHS = { 'c3-map': 75, 'c1-gradient': 40, 'c2-gauge': 34, 'c6-spiral': 50, 'c11-planting': 14, 'c13-coal': 23, title: 6, chapter: 5, 'lower-third': 5, count: 10, end: 10 };
const name = arg('shot', null);
const { EXPLAINERS } = await import('./last-train-explainers.js');
const explainer = name in EXPLAINERS, valley = EXPLAINERS[name]?.where === 'valley';
if (explainer) LENGTHS[name] = EXPLAINERS[name].seconds;
if (!(name in LENGTHS)) throw new RangeError(`--shot must be one of ${Object.keys(LENGTHS).join(', ')}`);
const chapter = arg('chapter', null);
const seconds = Number(arg('seconds', LENGTHS[name]));
const draft = process.argv.includes('--draft');
const id = `last-train-${name}${chapter ? '-' + chapter : ''}${draft ? '-draft' : ''}`;
const shot = {
  format: 'margo-cutscene',
  version: 1,
  duration: seconds,
  tracks: [],
  shot: {
    format: 'margo-shot',
    version: 1,
    id,
    kind: 'long',
    seed: 71180,
    size: draft ? [1920, 1080] : [3840, 2160],
    fps: 24,
    seconds,
    msaa: 4,
    supersample: draft ? 1 : 2,
    tier: 'high',
    kit: null,
    subframes: draft ? 1 : 8,
    shutter: 180,
    grade: null,
    endCard: null,
    warmup: valley ? 240 : 8,
    probes: { middle: Math.round(seconds / 2), end: Math.max(0, seconds - 1) },
    page: {
      path: `examples/showcase-films/last-train${valley ? '' : explainer ? '-explainers' : '-graphics'}.html`,
      query: { capture: 1, ...(valley ? { tier: 'film' } : {}), ...(explainer ? { explainer: name } : { shot: name }), ...(chapter ? { chapter: Number(chapter) } : {}) },
      css: '#controls,#status{display:none!important}',
      engine: 'showcase.engine',
      apply: 'showcase.apply',
      overlay: 'showcase.overlay',
      ready: '#viewport[data-ready="true"]',
    },
  },
};
const folder = 'test-results/last-train-graphics';
mkdirSync(folder, { recursive: true });
const file = join(folder, `${id}.shot.json`);
writeFileSync(file, JSON.stringify(shot, null, 2) + '\n');
const rest = process.argv.includes('--') ? process.argv.slice(process.argv.indexOf('--') + 1) : [];
const run = spawnSync(process.execPath, ['tools/shot/cli.mjs', file, ...rest], { stdio: 'inherit' });
process.exit(run.status ?? 1);
