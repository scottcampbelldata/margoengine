// Writes face.glb beside this file: a 32 x 32 vertex sheet with two face shapes stored as sparse morph targets, the
// layout glTF exporters write morph targets in. The gltf README's sparseAccessor example loads it as /models/face.glb.
// Run after building exporters: node packages/gltf/test/fixtures/readme/make-face.mjs
import { writeFileSync } from 'node:fs';
import { exportGLB } from '../../../../exporters/dist/index.js';

const side = 32,
  count = side * side,
  positions = [],
  normals = [],
  indices = [];
for (let y = 0; y < side; y++)
  for (let x = 0; x < side; x++) {
    positions.push(x / (side - 1) - 0.5, y / (side - 1) - 0.5, 0);
    normals.push(0, 0, 1);
  }
for (let y = 0; y < side - 1; y++)
  for (let x = 0; x < side - 1; x++) {
    const v = y * side + x;
    indices.push(v, v + 1, v + side, v + 1, v + side + 1, v + side);
  }
// A shape that moves the 24 vertices of a mouth row, and one that lifts 8 brow vertices.
const shape = (name, rows) => {
  const moved = rows.flatMap(([y, x0, x1]) => Array.from({ length: x1 - x0 }, (_, i) => y * side + x0 + i));
  return { name, indices: moved, positions: moved.flatMap((v) => [0, 0.02 + (v % side) * 0.001, 0.01]) };
};
const glb = exportGLB({
  nodes: [
    {
      name: 'Face',
      geometry: {
        positions,
        normals,
        indices,
        morphs: [
          shape('mouthSmile', [[8, 4, 28]]),
          shape('browRaise', [
            [24, 6, 10],
            [24, 22, 26],
          ]),
        ],
      },
      morphWeights: [0, 0],
    },
  ],
});
writeFileSync(new URL('./face.glb', import.meta.url), glb);
console.log(`face.glb: ${glb.byteLength} bytes, ${count} vertices`);
