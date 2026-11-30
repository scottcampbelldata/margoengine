// EARTH-01 hull contact from a real mesh: reads a binary glTF (every primitive of every mesh, in the file's own frame,
// node transforms not applied), cuts it into slices along an axis (convexSlices) and builds each slice's face planes
// (hullPlanes), printing the faces per slice, the bounding radii and the time taken. For the Edmund Fitzgerald's
// breakup kit the glTF frame is Y up with the bow toward -X, so slices run along x.
// Run: node packages/physics/scripts/measure-granular-hull-slices.mjs <file.glb> [slices] [axis 0|1|2]
import { readFileSync } from 'node:fs';
import { convexSlices, hullPlanes } from '../dist/granular-mpm.js';

const [file, slicesArg = '16', axisArg = '0'] = process.argv.slice(2);
if (!file) throw new Error('Give a .glb file.');
const bytes = readFileSync(file);
const jsonLength = bytes.readUInt32LE(12);
const gltf = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
const binStart = 20 + jsonLength + 8;
const view = (accessor) => {
  const a = gltf.accessors[accessor];
  const v = gltf.bufferViews[a.bufferView];
  const start = binStart + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const size = { SCALAR: 1, VEC3: 3 }[a.type];
  const Type = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType];
  const stride = v.byteStride ? v.byteStride / Type.BYTES_PER_ELEMENT : size;
  const out = [];
  const data = new Type(bytes.buffer, bytes.byteOffset + start, (a.count - 1) * stride + size);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) out.push(data[i * stride + k]);
  return out;
};
const positions = [];
const indices = [];
for (const mesh of gltf.meshes)
  for (const primitive of mesh.primitives) {
    const base = positions.length / 3;
    positions.push(...view(primitive.attributes.POSITION));
    if (primitive.indices !== undefined) for (const i of view(primitive.indices)) indices.push(base + i);
  }
const start = performance.now();
const slices = convexSlices(positions, indices, Number(slicesArg), Number(axisArg));
const hulls = slices.map((points) => hullPlanes(points));
const ms = performance.now() - start;
console.log(
  JSON.stringify({
    file: file.split(/[\\/]/).pop(),
    vertices: positions.length / 3,
    triangles: indices.length / 3,
    slices: hulls.length,
    faces: hulls.map((h) => h.planes.length / 4),
    radii: hulls.map((h) => Number(h.radius.toFixed(2))),
    centres: hulls.map((h) => h.centre.map((v) => Number(v.toFixed(2)))),
    ms: Math.round(ms),
  }),
);
