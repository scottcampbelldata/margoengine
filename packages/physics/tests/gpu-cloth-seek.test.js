// A film seek moves the GPU cloth (KB-FILM-CLOTH1): `@margoengine/cutscene/seek` replays every clock's
// `advanceTime(1 / fps)` to a scene's film time, so a cloth with a clock is where a continuous run has it at every cut
// instead of hanging from its pins at rest. This is the CPU route (Node and the WebGL2 layer); the WebGPU route's owed
// frames are checked by tests/gpu-cloth-check.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Physics } from '../dist/index.js';
import { GPUCloth } from '../dist/gpu-cloth.js';
import { SoftBodyDesc } from '../dist/soft.js';

await Physics.load();
await GPUCloth.load();

const flag = () =>
  new GPUCloth(SoftBodyDesc.cloth([0, 2, 0], [0.1, 0, 0], [0, -0.1, 0], 8, 6).setPinnedParticles([0, 1, 2, 3, 4, 5]), {
    wind: [4, 0, 1],
  });

test('a cloth is a seek clock: fresh at 0, and 90 advanceTime frames step it as 90 live frames do', async () => {
  const live = flag(),
    seeked = flag(),
    rest = await flag().hash();
  assert.equal(seeked.time, 0, 'a fresh cloth reads 0, as a seek wants');
  // A seek's frames (no draw) against the engine's own frame updates, at 60 fps for 1.5 s.
  for (let k = 0; k < 90; k++) {
    live.onPreUpdate(1 / 60);
    seeked.advanceTime(1 / 60);
  }
  assert.ok(Math.abs(seeked.time - 1.5) < 1e-9, `1.5 s of cloth time: ${seeked.time}`);
  assert.notEqual(await seeked.hash(), rest, 'the seek moved the cloth');
  assert.equal(await seeked.hash(), await live.hash(), 'to where live frames have it');
  // And to where the cloth's own steps have it.
  const stepped = flag();
  stepped.step(90);
  assert.equal(await seeked.hash(), await stepped.hash(), 'and where 90 steps have it');
});
