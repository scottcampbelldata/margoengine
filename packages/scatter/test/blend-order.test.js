// Bug KB-SCATTER-BLENDORDER1: a camera-following scatter that draws a ring by coverage (GrassScatter's rings) blends
// each blade over what is drawn with Porter and Duff's over, writing no depth, so the last blade drawn shows on top. The
// ordered cull compacted each ring in candidate order, row by row across the grid, so a blade behind another was often
// drawn after it and showed through it. Now such a scatter compacts each ring far to near (farFirstRank in
// src/order.ts). Here one frame's compute passes run on the WebGL2 layer's CPU tier, as order.test.js runs them, and
// every ring of a GrassScatter must hold its instances farthest first, to within a cell.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GrassScatter } from '../dist/grass.js';
import { runComputeOnCPU } from '../../webgl2-compat/dist/compute.js';
import { optionalGPU } from '../../../tests/support/optional-gpu.js';

const flat = (code) =>
  code
    .replace('@group(0) @binding(1) var terrain:texture_2d<f32>;\n', '')
    .replaceAll('textureDimensions(terrain)', 'vec2u(1u)')
    .replace(/textureLoad\(terrain,.*?,0\)\.r/, '0.0');

function cpuGPU() {
  const h = optionalGPU();
  h.context.encoder.clearBuffer = (b, offset = 0, size = b.size - offset) =>
    new Uint8Array(b.data, offset, size).fill(0);
  h.context.encoder.beginComputePass = () => {
    let pipeline, group;
    return {
      setPipeline: (p) => (pipeline = p),
      setBindGroup: (_index, g) => (group = g),
      dispatchWorkgroups(x, y = 1) {
        const buffers = new Map();
        for (const { binding, resource } of group.entries)
          if (resource.buffer) {
            const offset = resource.offset ?? 0;
            buffers.set(
              `0:${binding}`,
              new Uint8Array(resource.buffer.data, offset, resource.size ?? resource.buffer.size - offset),
            );
          }
        runComputeOnCPU({ source: flat(pipeline.compute.module.code), workgroups: [x, y], buffers });
      },
      end() {},
    };
  };
  return h;
}

test('a following grass scatter draws each covered ring farthest first', () => {
  const h = cpuGPU(),
    // 40 x 40 cells of 0.5 m round the stand-in camera at (0, 1, 4), rings out to 6, 12 and 18 m.
    grass = new GrassScatter({ count: 1600, area: [20, 20], follow: true, lod: [6, 12, 18] });
  h.engine.use(grass);
  h.frame();
  const counts = new Uint32Array(grass.commands.data),
    eye = h.engine.camera.position;
  let checked = 0;
  for (let ring = 0; ring < 3; ring++) {
    const data = new Float32Array(grass.instances[ring].data, 0, counts[ring * 5 + 1] * 8),
      d = [];
    for (let k = 0; k < data.length; k += 8) d.push(Math.hypot(data[k] - eye[0], data[k + 2] - eye[2]));
    assert.ok(d.length > 20, `ring ${ring} holds instances: ${d.length}`);
    // No instance farther than one drawn before it, but for two cell diagonals (1.5 m): the order is by cell, and an
    // instance lies anywhere in its cell and the camera anywhere in its own. Row by row, the nearest instance of a row
    // came before the far end of the next, metres farther.
    let nearest = d[0];
    for (let k = 1; k < d.length; k++) {
      assert.ok(
        d[k] <= nearest + 1.5,
        `ring ${ring}: instance ${k} at ${d[k].toFixed(2)} m after one at ${nearest.toFixed(2)} m`,
      );
      nearest = Math.min(nearest, d[k]);
    }
    checked += d.length;
  }
  assert.ok(checked > 300);
  grass.dispose();
});
