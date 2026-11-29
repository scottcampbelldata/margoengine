// The guard for files generated from the physics kernel's sources (KB-PHYS-REPLAYSTALE1). Two rod commits (b9c1e6083f,
// 9f772c51b8) changed kernel sources and left packages/physics/tests/fixtures/replay-hash.json naming the old ones, and no
// check before a push saw it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { STAMPED, staleStamps, stampOf } from '../scripts/check-kernel-stamps.mjs';
import { kernelSourceHash } from '../packages/physics/scripts/build-kernel.mjs';

const now = 'a'.repeat(64),
  old = 'b'.repeat(64);
const blueprint = (hash) => `// Generated\nexport const kernelSource: string = '${hash}';\nexport const wasmBase64 = '';\n`;
const fixture = (hash) => JSON.stringify({ kernelSource: hash, steps: 600, kernel: [1, 2] });

test('a replay fixture left on the old kernel sources is stale, and the fix names how to make it again', () => {
  const stale = staleStamps(now, [
    ['packages/physics/src/wasm.ts', blueprint(now), 'rebuild'],
    ['packages/physics/tests/fixtures/replay-hash.json', fixture(old), 'regenerate'],
  ]);
  assert.equal(stale.length, 1);
  assert.match(stale[0], /^packages\/physics\/tests\/fixtures\/replay-hash\.json: records b{64}, the sources hash to a{64} \(fix: regenerate\)$/);
});

test('a stale blueprint, and a file that records no hash, are stale too', () => {
  const stale = staleStamps(now, [
    ['packages/physics/src/wasm-scalar.ts', blueprint(old), 'rebuild'],
    ['packages/physics/src/wasm-threads.ts', '// no constant\n', 'rebuild'],
    ['packages/physics/tests/fixtures/replay-hash.json', fixture(now), 'regenerate'],
  ]);
  assert.deepEqual(
    stale.map((line) => line.split(':')[0]),
    ['packages/physics/src/wasm-scalar.ts', 'packages/physics/src/wasm-threads.ts'],
  );
  assert.equal(stampOf('x.json', '{"steps":1}'), null);
});

test('every committed blueprint and the replay fixture record the current kernel sources', () => {
  const source = kernelSourceHash();
  assert.deepEqual(
    STAMPED.map(([path]) => path).sort(),
    [
      'packages/physics/src/wasm-scalar.ts',
      'packages/physics/src/wasm-threads.ts',
      'packages/physics/src/wasm.ts',
      'packages/physics/tests/fixtures/replay-hash.json',
    ],
  );
  assert.deepEqual(
    staleStamps(
      source,
      STAMPED.map(([path, fix]) => [path, readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), fix]),
    ),
    [],
  );
});
