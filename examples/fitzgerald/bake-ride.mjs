// Bakes the Fitzgerald's physics ride for cold-open shots, once each, into the asset library (never git):
//   MARGO_ASSET_LIBRARY=<asset library folder> node examples/fitzgerald/bake-ride.mjs fz001 fz002 ...
// Each bake is filed by its key (@margoengine/physics/ship-ride rideBakeKey) at edmund-fitzgerald/bakes/ride-<key>.mrb;
// a bake already there is kept. The page (main.js) reads the file for its shot and refuses one of other inputs. The
// physics runs in full here: about 0.7 s a 60 Hz step on the real model, so a 45 s ride takes about half an hour.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Physics } from '@margoengine/physics';
import { SpectralSea } from '@margoengine/physics/sea';
import { jonswap, tobaPeriod } from '@margoengine/physics/waves';
import { ShipRide, bakeRide, encodeRideBake, readHull, rideBakeKey } from '@margoengine/physics/ship-ride';
import { SHOTS, STATES } from './course.js';
import { bakeOptions, bakePath, lakeSea, rideOptions } from './ride.js';

const MODEL = 'edmund-fitzgerald/SS Edmund Fitzgerald - exterior v2 (1971-75).glb';

/** The model's triangle lists as loadGLTF gives them to a ride: vertices (20 floats each), indices, node name and world matrix. */
export function glbPrimitives(bytes) {
  const json = bytes.readUInt32LE(12),
    j = JSON.parse(bytes.subarray(20, 20 + json).toString('utf8')),
    bin = bytes.subarray(20 + json + 8);
  const read = (index) => {
    const a = j.accessors[index],
      v = j.bufferViews[a.bufferView],
      at = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0),
      size = { SCALAR: 1, VEC3: 3 }[a.type],
      Type = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
    if (v.byteStride && v.byteStride !== size * Type.BYTES_PER_ELEMENT)
      throw new Error('interleaved glTF data is not read here');
    return new Type(bin.buffer.slice(at, at + a.count * size * Type.BYTES_PER_ELEMENT));
  };
  const out = [];
  // A ride reads a glTF primitive as gltf/pbr lays it out: 20 floats a vertex, the position first.
  const wide = (positions) => {
    const v = new Float32Array((positions.length / 3) * 20);
    for (let i = 0, k = 0; i < positions.length; i += 3, k += 20) v.set(positions.subarray(i, i + 3), k);
    return v;
  };
  // Each node's world matrix (column-major): its matrix, or translation x rotation x scale (glTF 2.0, 5.25), under its
  // parent's.
  const local = (n) => {
    if (n.matrix) return n.matrix;
    const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1],
      [sx, sy, sz] = n.scale ?? [1, 1, 1],
      [tx, ty, tz] = n.translation ?? [0, 0, 0];
    return [
      (1 - 2 * (y * y + z * z)) * sx,
      2 * (x * y + z * w) * sx,
      2 * (x * z - y * w) * sx,
      0,
      2 * (x * y - z * w) * sy,
      (1 - 2 * (x * x + z * z)) * sy,
      2 * (y * z + x * w) * sy,
      0,
      2 * (x * z + y * w) * sz,
      2 * (y * z - x * w) * sz,
      (1 - 2 * (x * x + y * y)) * sz,
      0,
      tx,
      ty,
      tz,
      1,
    ];
  };
  const times = (a, b) => {
    if (!a) return b;
    const o = new Array(16).fill(0);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o;
  };
  const moved = (n) => Boolean(n.matrix || n.translation || n.rotation || n.scale);
  const visit = (index, parent) => {
    const n = j.nodes[index],
      matrix = moved(n) || parent ? times(parent, local(n)) : null;
    if (n.mesh !== undefined)
      for (const p of j.meshes[n.mesh].primitives)
        out.push({
          vertices: wide(read(p.attributes.POSITION)),
          indices: read(p.indices),
          node: { name: n.name, matrix },
        });
    for (const c of n.children ?? []) visit(c, matrix);
  };
  for (const root of j.scenes[j.scene ?? 0].nodes) visit(root, null);
  return out;
}

const library = process.env.MARGO_ASSET_LIBRARY;
if (!library) throw new Error('Set MARGO_ASSET_LIBRARY to the asset library folder.');
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Name the shots to bake, such as fz001.');
await Physics.load();
const model = { primitives: glbPrimitives(readFileSync(join(library, MODEL))) };
for (const id of ids) {
  const shot = SHOTS.find((s) => s.id === id);
  if (!shot) throw new Error(`No shot ${id} in examples/fitzgerald/course.js.`);
  // The hindcast's sea for the shot's hour (ride.js lakeSea).
  const sea = lakeSea({ SpectralSea, jonswap, tobaPeriod }, STATES[shot.state].date);
  const ride = await ShipRide.create(rideOptions({ Physics, readHull }, { sea, model, shot })),
    options = bakeOptions(shot),
    key = rideBakeKey(ride, options),
    file = join(library, bakePath(key));
  if (existsSync(file)) {
    console.log(`${id}: ${key} already baked`);
    continue;
  }
  const t0 = Date.now();
  console.log(`${id}: baking ${key}, ${options.frames} frames`);
  const bytes = encodeRideBake(bakeRide(ride, options));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.part`, bytes);
  renameSync(`${file}.part`, file);
  console.log(`${id}: ${key} baked in ${((Date.now() - t0) / 60000).toFixed(1)} min, ${bytes.length} bytes`);
}
