// The treeline film's sun takes its colour from the sky package's sunlight() at the film's altitude and haze, over the
// whole film (KB-TREELINE-ROCKCAST1: the film hand-set (1, 0.86, 0.67) ramping to (1, 0.82, 0.60), a sun far warmer
// than the air it is drawn through, which read the granite boulders pink).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { sunlight } from '@margoengine/sky';

test("the treeline film's sun is the sky's sunlight() at every time", async () => {
  const { sunColor, sunAt, ridgeLook } = await import('../above-the-treeline.js'),
    sun = [0.72, 0.36, -0.6],
    expected = Array.from(sunlight(sun[1] / Math.hypot(...sun), 3.3, 2.8));
  assert.deepEqual([...sunColor], expected);
  assert.deepEqual(ridgeLook.radiance.slice(0, 3), expected);
  for (const t of [0, 40, 64, 72, 80, 120]) {
    const lighting = sunAt(t, { radiance: new Float32Array([9, 9, 9, 0.36]), direction: new Float32Array(4) });
    assert.deepEqual(Array.from(lighting.radiance.slice(0, 3)), Array.from(Float32Array.from(expected)), `t ${t}`);
    assert.equal(lighting.radiance[3], Float32Array.of(0.36)[0], 'the ambient share stays the scene look');
  }
  // Strength still rises as the cloud deck opens.
  assert.ok(sunAt(80, { radiance: [0, 0, 0], direction: [0, 0, 0, 0] }).direction[3] > 4.4);
  // No hand-set light colour comes back in the scene file.
  const source = await readFile(new URL('../above-the-treeline.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /lighting\.radiance\[\d\]\s*=\s*(mix\(|\d)/);
  assert.doesNotMatch(source, /radiance:\s*\[\s*\d/);
});
