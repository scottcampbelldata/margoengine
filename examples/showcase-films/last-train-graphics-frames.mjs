// Last Train graphics: stills of each graphic at its probe moments (last-train-graphics.js GRAPHICS) through
// tools/shot/page-frames.mjs, for judging the look on real frames (AGENTS.md rule 9) and for the making-of record. Writes
// <out>/<graphic>-<seconds>s.png and <out>/contact.png, and the numbers each graphic computed from its data (shortfall,
// grades, lengths) to <out>/numbers.json. Only the film's choices are here: its graphics page and their moments.
// Usage: node examples/showcase-films/last-train-graphics-frames.mjs --out=<folder> [--only=c3-map,title] [--size=1920x1080]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPageFrames } from '../../tools/shot/page-frames.mjs';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = arg('out', 'test-results/last-train-graphics');
const only = arg('only', null)?.split(',');
const [width, height] = arg('size', '1920x1080').split('x').map(Number);
mkdirSync(out, { recursive: true });

const frames = await openPageFrames({
  path: 'examples/showcase-films/last-train-graphics.html',
  size: [width, height],
});
const stills = [],
  numbers = {};
try {
  // The page lists the graphics (last-train-graphics.js GRAPHICS); the first load reads it.
  await frames.load({ capture: 1, shot: 'title' });
  const GRAPHICS = await frames.numbers('showcase.graphics');
  for (const graphic of GRAPHICS.filter((g) => !only || only.includes(g.name))) {
    await frames.load({ capture: 1, shot: graphic.name });
    numbers[graphic.name] = await frames.numbers('showcase.numbers');
    for (const time of graphic.probes) {
      const file = `${graphic.name}-${String(time).padStart(2, '0')}s.png`;
      stills.push(await frames.capture(graphic.name, time, { out, file, preRoll: 2, settle: 12, work: false }));
      console.log(join(out, file));
    }
  }
  await frames.sheet(stills, join(out, 'contact.png'), { columns: 4 });
  writeFileSync(join(out, 'numbers.json'), JSON.stringify(numbers, null, 2) + '\n');
} finally {
  await frames.close();
}
