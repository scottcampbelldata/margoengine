// A live body must print small. util.inspect, console.log and a failed assert's diff walk every enumerable field; when
// the kernel world kept its view of the world memory in plain fields, they printed every byte of that memory, and one
// failed assert.equal on a body in packages/react tests/physics-rival.test.js grew to 189 GB (KB-PHYS-INSPECT1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { Physics } from '../dist/index.js';

const warn = console.warn;
console.warn = () => {};
await Physics.load();
console.warn = warn;

// The options node:assert prints a failed comparison with (lib/internal/assert/assertion_error.js).
const ASSERT_DIFF = {
  compact: false,
  customInspect: false,
  depth: 1000,
  maxArrayLength: Infinity,
  showHidden: false,
  showProxy: false,
  sorted: true,
  getters: true,
};

test('a live body, with its world, prints under 100 KB with the options a failed assert uses', () => {
  const world = new Physics(null, {});
  try {
    const body = world.addBody(null, {
      position: [0, 1, 0],
      colliders: [{ shape: 'box', halfExtents: [0.5, 0.5, 0.5] }],
    });
    world.step(1 / 60);
    const text = inspect(body, ASSERT_DIFF);
    assert.ok(text.length < 100_000, `a body prints in ${text.length} characters`);
    assert.ok(inspect(world, ASSERT_DIFF).length < 100_000);
  } finally {
    world.dispose();
  }
});
