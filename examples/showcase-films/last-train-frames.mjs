// Last Train's frame report (tools/shot/page-frames.mjs): one real frame per shot-file probe (or --times story moments)
// at the shot file's size, with the GPU work, texture memory and camera of each, then the live player's frame time
// (measured and printed, never asserted: AGENTS.md, build phase). Writes <out>/<probe>.png, <out>/contact.png and
// <out>/report.json. Only the film's choices are here: its page, shot file and moments.
// Usage: node examples/showcase-films/last-train-frames.mjs [--out=test-results/last-tram-2/film] [--only=probe,...]
//   [--times=name:seconds,...] [--size=WxH] [--no-timing] [--timing-frames=120]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPageFrames } from '../../tools/shot/page-frames.mjs';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = arg('out', 'test-results/last-tram-2/film');
const only = arg('only', null);
const shotFile = JSON.parse(readFileSync('examples/showcase-films/last-train.shot.json', 'utf8')).shot;
// --size=7680x4320 renders the master's canvas (3840 x 2160 at supersample 2) for a frame time at film size.
const [width, height] = arg('size', null)?.split('x').map(Number) ?? shotFile.size;
// --times=name:seconds,... renders those story moments instead of the shot file's probes (before/after pairs).
const times = arg('times', null)
  ?.split(',')
  .map((pair) => [pair.split(':')[0], Number(pair.split(':')[1])]);
if (times?.some(([name, t]) => !name || !Number.isFinite(t))) throw new RangeError('Pass --times as name:seconds,...');
const probes = times ?? Object.entries(shotFile.probes).filter(([name]) => !only || only.split(',').includes(name));
mkdirSync(out, { recursive: true });

const frames = await openPageFrames({ path: 'examples/showcase-films/last-train.html', size: [width, height] });
const report = { size: [width, height], adapter: frames.adapter, shots: {} };
try {
  await frames.load({ capture: 1 });
  const cells = [];
  for (const [name, time] of probes) {
    const { file, name: _, ...shot } = await frames.capture(name, time, { out });
    report.shots[name] = shot;
    cells.push({ name, time, file });
    console.log(name, JSON.stringify(shot));
  }
  if (!process.argv.includes('--no-timing'))
    for (const [name, time] of probes) {
      report.shots[name].frameMs = await frames.frameMs(time, Number(arg('timing-frames', 120)));
      console.log(name, 'frame', report.shots[name].frameMs, 'ms');
    }
  report.textureMBPeak = await frames.textureMBPeak();
  await frames.sheet(cells, join(out, 'contact.png'), { columns: 3 });
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await frames.close();
}
