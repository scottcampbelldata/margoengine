// The README's ship-ride examples finish inside check:readme-run's limits (30 s in Node, 20 s in a page). The bake
// example timed out (measured 43 s in Node on the workstation): it baked 49 frames, 121 steps, on the TypeScript sea,
// whose 408 waves the hull's 8,490 pressure points sum one by one every step (0.26 s a step; 0.085 s on the native SIMD
// sea of `SpectralSea.load`, its sums the same bit for bit). The split example rode 33 s of a 100 m barge (21 s).
// The work, not the clock, is held here: a stepped full-spectrum sea is the native one, and a ride example covers at
// most 20 s of film time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const from = readme.indexOf('### A model riding the sea under way'),
  to = readme.indexOf('\n### ', from + 1);
const blocks = [...readme.slice(from, to).matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);

test('the ship-ride README examples are found', () => assert.ok(blocks.length >= 4, `${blocks.length} examples`));

test('a ship-ride README example that steps a full-spectrum sea makes it native', () => {
  for (const code of blocks.filter((c) => /jonswap\(/.test(c) && /bakeRide\(|\.advance\(/.test(c)))
    assert.match(code, /SpectralSea\.load\(/, `an example steps the TypeScript sea:\n${code.slice(0, 400)}`);
});

test('a ship-ride README example rides at most 20 s of film time', () => {
  for (const code of blocks) {
    for (const [, t] of code.matchAll(/\.advance\(([\d.]+)\)/g)) assert.ok(+t <= 20, `advance(${t})`);
    for (const [, frames] of code.matchAll(/bakeRide\([^)]*frames: (\d+)/g)) assert.ok(+frames <= 24 * 20, `${frames} frames`);
    // A bake at 24 fps of more than 1 s on a full-spectrum sea is the 121-step bake that timed out.
    if (/jonswap\(/.test(code))
      for (const [, frames] of code.matchAll(/bakeRide\([^)]*frames: (\d+)/g)) assert.ok(+frames <= 25, `${frames} frames on a full sea`);
  }
});
