// KB-DEMO-DISPOSEGRAPH1 (native Firefox 161, the extension demo check, 2026-11-29): the demo's pagehide handler called
// stage.dispose() while a frame's passes ran, and engine.dispose() threw "Graph executing" from removing the plugins'
// passes, then freed the renderer under the running pass. A dispose asked for during a draw now waits for it to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Camera, Engine } from '../dist/index.js';
import { install } from './fake-gpu.js';

// A fallback renderer that runs the frame graph, as the real ones do, and records whether it was freed mid-draw.
function runner() {
  const renderer = {
    backend: 'webgl2',
    disposed: false,
    draws: [],
    add() {},
    remove() {},
    render(camera, lighting, batches, graph) {
      graph.execute({ backend: 'webgl2', draw() {} });
      renderer.draws.push({ freedDuring: renderer.disposed });
    },
    dispose: () => (renderer.disposed = true),
  };
  return renderer;
}
const quitter = (engine) => ({
  name: 'quitter',
  setup() {
    engine.frameGraph.add({ name: 'quit', order: 1, execute: () => engine.dispose() });
  },
});

test('dispose() inside a pass during render() ends the draw, then disposes, with no throw', async () => {
  const gpu = install();
  try {
    const renderer = runner(),
      engine = await Engine.create(gpu.canvas, { capacity: 8, backend: 'webgl2', fallback: () => renderer });
    engine.use(quitter(engine));
    assert.doesNotThrow(() => engine.render());
    assert.equal(engine.disposed, true);
    assert.equal(renderer.disposed, true);
    assert.deepEqual(renderer.draws, [{ freedDuring: false }], 'the renderer is freed after its draw, not under it');
  } finally {
    gpu.uninstall();
  }
});

test('dispose() inside a pass with views draws no later view', async () => {
  const gpu = install();
  try {
    const renderer = runner(),
      engine = await Engine.create(gpu.canvas, { capacity: 8, backend: 'webgl2', fallback: () => renderer });
    engine.use(quitter(engine));
    const views = [
      { camera: new Camera(), viewport: [0, 0, 0.5, 1] },
      { camera: new Camera(), viewport: [0.5, 0, 0.5, 1] },
    ];
    assert.doesNotThrow(() => engine.render({ views }));
    assert.equal(engine.disposed, true);
    assert.deepEqual(renderer.draws, [{ freedDuring: false }]);
  } finally {
    gpu.uninstall();
  }
});
