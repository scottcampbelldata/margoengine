// Interior heights of any model a walker moves through (a train's cars, a house's storeys, a ship's decks): how high
// each door leaf and each overhead fitting (a luggage rack, a shelf) stands over the floor of the part it is in, given
// by node name. A doorway under a standing adult's head or a rack at head height reads wrong in every
// interior shot (Scott on Last Train's preview-02, KB-TRAIN-DOORHEIGHT1: "the person's eye line is like 3 ft above the
// top of the doors"); the carriage's doors were 1.48 to 1.66 m over a 1.05 m floor and its racks 1.57 m.
// Limits: a doorway at least 1.85 m clear (an adult of 1.80 m in shoes passes upright; the film's walker is 1.72 m),
// a rack at least 1.80 m (above the 1,680 mm clear headroom the PRM TSI asks over a seat, Regulation (EU)
// 1300/2014, 4.2.2.1.2.1(10)). Period coaches had doorways of about 1.95 to 2.0 m and racks at 1.9 to 2.0 m.
//
//   node tools/shot/interior-heights.mjs <model.glb> <floors.json> [--doorway=1.85] [--rack=1.8] [--doors=<regexp>]
//     [--racks=<regexp>]
// floors.json is `{ "floors": { "<node>": <floor height in that node's own frame>, ... } }`, or a railway consist
// (`vehicles: [{ node, floor_y }]`). Prints each part's lowest door and rack over its floor; exits 1 when one is under
// its limit. The same run reports fittings over glazing (glazingCovered) and fittings run into each other
// (fittingClashes).
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The lowest clear height over the floor a door leaf may have, metres. */
export const MIN_DOORWAY = 1.85;
/** The lowest a luggage rack's top may stand over the floor, metres. */
export const MIN_RACK = 1.8;

const FLOAT = 5126;

/**
 * Opens a binary glTF (glTF 2.0 section 4.4) for reading: its JSON, and float accessors read from the file on demand,
 * so a model of hundreds of megabytes is never loaded whole.
 * @param {string} path
 * @returns {{ json: any, floats: (accessor: number) => Float32Array, ints: (accessor: number) => Uint32Array, close: () => void }}
 */
export function openGlb(path) {
  const fd = openSync(path, 'r');
  const read = (length, position) => {
    const out = Buffer.alloc(length);
    if (readSync(fd, out, 0, length, position) !== length)
      throw new RangeError(`${path}: ends before byte ${position + length}`);
    return out;
  };
  try {
    const head = read(20, 0);
    if (head.readUInt32LE(0) !== 0x46546c67 || head.readUInt32LE(16) !== 0x4e4f534a)
      throw new TypeError(`${path} is not a binary glTF with its JSON chunk first`);
    const jsonLength = head.readUInt32LE(12);
    const json = JSON.parse(read(jsonLength, 20).toString('utf8'));
    const binStart = 20 + jsonLength + 8; // the BIN chunk's data, after its length and type
    const floats = (index) => {
      const accessor = json.accessors[index];
      if (accessor?.componentType !== FLOAT || accessor.sparse)
        throw new TypeError(`accessor ${index} is not a dense float accessor`);
      const view = json.bufferViews[accessor.bufferView];
      const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[accessor.type];
      const stride = view.byteStride ?? width * 4;
      const bytes = read(
        stride * (accessor.count - 1) + width * 4,
        binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
      );
      const out = new Float32Array(accessor.count * width);
      for (let i = 0; i < accessor.count; i++)
        for (let k = 0; k < width; k++) out[i * width + k] = bytes.readFloatLE(i * stride + k * 4);
      return out;
    };
    const ints = (index) => {
      const accessor = json.accessors[index];
      const size = { 5121: 1, 5123: 2, 5125: 4 }[accessor?.componentType];
      if (!size || accessor.type !== 'SCALAR' || accessor.sparse)
        throw new TypeError(`accessor ${index} is not a dense unsigned integer accessor`);
      const view = json.bufferViews[accessor.bufferView];
      const stride = view.byteStride ?? size;
      const bytes = read(
        stride * (accessor.count - 1) + size,
        binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
      );
      const out = new Uint32Array(accessor.count);
      for (let i = 0; i < accessor.count; i++)
        out[i] =
          size === 1 ? bytes[i * stride] : size === 2 ? bytes.readUInt16LE(i * stride) : bytes.readUInt32LE(i * stride);
      return out;
    };
    return { json, floats, ints, close: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// 4x4 column-major matrices, as glTF stores them.
const multiply = (a, b) => {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
};
const compose = ([tx, ty, tz] = [0, 0, 0], [x, y, z, w] = [0, 0, 0, 1], [sx, sy, sz] = [1, 1, 1]) => [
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
const local = (node) => node.matrix ?? compose(node.translation, node.rotation, node.scale);
/** The highest y of the box `min`..`max` under the matrix `m`. */
const topOf = (m, min, max) => {
  let top = -Infinity;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? max[0] : min[0],
      y = i & 2 ? max[1] : min[1],
      z = i & 4 ? max[2] : min[2];
    top = Math.max(top, m[1] * x + m[5] * y + m[9] * z + m[13]);
  }
  return top;
};

/** A node's EXT_mesh_gpu_instancing instance matrices (node space), or one identity for a node drawn once. */
function instancesOf(gltf, floats, node) {
  const attributes = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
  if (!attributes) return [compose()];
  const read = (name) => (attributes[name] === undefined ? null : floats(attributes[name]));
  const t = read('TRANSLATION'),
    r = read('ROTATION'),
    s = read('SCALE');
  const count = gltf.accessors[attributes.TRANSLATION ?? attributes.ROTATION ?? attributes.SCALE].count;
  return Array.from({ length: count }, (_, i) =>
    compose(
      t ? [...t.subarray(i * 3, i * 3 + 3)] : undefined,
      r ? [...r.subarray(i * 4, i * 4 + 4)] : undefined,
      s ? [...s.subarray(i * 3, i * 3 + 3)] : undefined,
    ),
  );
}

/**
 * The height over its part's floor of every door leaf's top and every overhead fitting's top, in the part's own frame
 * (the part's node transform and those above it do not count, so a train on a gradient or a tilted ship measures the
 * same). A part is any node with a floor: a vehicle, a storey, a deck.
 * @param {any} gltf the glTF JSON.
 * @param {(accessor: number) => Float32Array} floats reads a float accessor (instance translations, rotations, scales).
 * @param {{ floors: Record<string, number>, door?: RegExp, rack?: RegExp }} options `floors` maps a part node's name
 *   to its floor height; `door` picks door leaf nodes by name (default /door/i; a node ending `_geo` is a leaf's mesh,
 *   measured with its leaf); `rack` picks overhead fittings, instanced or not (default /rack|bracket|shelf/i: a rack's
 *   brackets, whose top is the rack's).
 * @returns {{ vehicle: string, kind: 'door' | 'rack', node: string, height: number }[]}
 */
export function interiorHeights(gltf, floats, { floors, door = /door/i, rack = /rack|bracket|shelf/i }) {
  const out = [];
  const meshTop = (m, mesh) => {
    let top = -Infinity;
    for (const primitive of gltf.meshes[mesh].primitives) {
      const position = gltf.accessors[primitive.attributes.POSITION];
      if (!position.min || !position.max)
        throw new TypeError(`mesh ${mesh}: POSITION has no min and max (glTF 2.0 requires them)`);
      top = Math.max(top, topOf(m, position.min, position.max));
    }
    return top;
  };
  const subtreeTop = (index, m) => {
    const node = gltf.nodes[index];
    const here = multiply(m, local(node));
    let top = node.mesh === undefined ? -Infinity : meshTop(here, node.mesh);
    for (const child of node.children ?? []) top = Math.max(top, subtreeTop(child, here));
    return top;
  };
  const instanceMatrices = (node) => instancesOf(gltf, floats, node);
  const walk = (index, m, vehicle, floor) => {
    const node = gltf.nodes[index];
    const name = node.name ?? `node ${index}`;
    const here = multiply(m, local(node));
    if (door.test(name) && !name.endsWith('_geo')) {
      out.push({
        vehicle,
        kind: 'door',
        node: name,
        height: subtreeTop(index, m) - floor,
      });
      return;
    }
    if (rack.test(name) && node.mesh !== undefined) {
      const top = Math.min(...instanceMatrices(node).map((instance) => meshTop(multiply(here, instance), node.mesh)));
      out.push({ vehicle, kind: 'rack', node: name, height: top - floor });
    }
    for (const child of node.children ?? []) walk(child, here, vehicle, floor);
  };
  gltf.nodes.forEach((node, index) => {
    if (node.name in floors)
      for (const child of node.children ?? []) walk(child, compose(), node.name, floors[node.name]);
  });
  return out;
}

/**
 * One line for each door under `doorway` metres over its floor and each rack under `rack` metres; empty when every
 * height is good.
 * @param {ReturnType<typeof interiorHeights>} heights
 */
export function interiorHeightFaults(heights, { doorway = MIN_DOORWAY, rack = MIN_RACK } = {}) {
  return heights
    .filter((h) => h.height < (h.kind === 'door' ? doorway : rack))
    .map(
      (h) =>
        `${h.vehicle}: ${h.kind} ${h.node} stands ${h.height.toFixed(3)} m over the floor, under ${(h.kind === 'door' ? doorway : rack).toFixed(2)} m`,
    );
}

/**
 * Each part's primitives whose material or node `pick` takes, as triangles in the part's own frame: `{ node, material,
 * points }` with 9 numbers a triangle (instanced nodes expanded). Reads only those primitives' accessors.
 */
function partTriangles(gltf, reader, part, pick) {
  const out = [];
  const visit = (index, m) => {
    const node = gltf.nodes[index];
    const here = multiply(m, local(node));
    if (node.mesh !== undefined)
      for (const primitive of gltf.meshes[node.mesh].primitives) {
        if ((primitive.mode ?? 4) !== 4) continue;
        const material = gltf.materials?.[primitive.material]?.name ?? '';
        if (!pick(material, node.name ?? '')) continue;
        const positions = reader.floats(primitive.attributes.POSITION),
          indices =
            primitive.indices === undefined
              ? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
              : reader.ints(primitive.indices);
        for (const instance of instancesOf(gltf, reader.floats, node)) {
          const t = multiply(here, instance),
            points = new Float64Array(indices.length * 3);
          for (let k = 0; k < indices.length; k++) {
            const v = indices[k] * 3,
              x = positions[v],
              y = positions[v + 1],
              z = positions[v + 2];
            for (let r = 0; r < 3; r++) points[k * 3 + r] = t[r] * x + t[4 + r] * y + t[8 + r] * z + t[12 + r];
          }
          out.push({ node: node.name ?? `node ${index}`, material, points });
        }
      }
    for (const child of node.children ?? []) visit(child, here);
  };
  for (const child of gltf.nodes.find((n) => n.name === part)?.children ?? []) visit(child, compose());
  return out;
}

/**
 * Fittings that cover glazing: in each part (a car, a storey: the keys of `floors`, or any node names), every triangle
 * of a fitting (`fittings`, a material or node name pattern: prints, maps, mirrors, signs) whose centre lies within
 * `depth` metres (default 0.06) in front of or behind a glazing triangle (`glazing`, default /glass|glazing|window/i by
 * material or node name, less `notGlazing`, default lamp globes, bulbs, lenses and glassware) and inside it seen along the
 * glass's normal: a picture hung over a window. One record per fitting primitive, with how many of its triangles cover
 * glass and where the first one is. Before this, Last Train's corridor route map hung over a fixed light unseen
 * (KB-TRAIN-ROUTEMAP1).
 * @param {any} gltf the glTF JSON.
 * @param {{ floats: (a: number) => Float32Array, ints: (a: number) => Uint32Array }} reader
 * @param {{ parts: string[], fittings?: RegExp, glazing?: RegExp, notGlazing?: RegExp, depth?: number }} options
 * @returns {{ part: string, node: string, material: string, triangles: number, at: number[] }[]}
 */
export function glazingCovered(
  gltf,
  reader,
  {
    parts,
    fittings = /print|poster|map|picture|mirror|sign/i,
    glazing = /glass|glazing|window/i,
    notGlazing = /lamp|bulb|lens|bottle|tumbler/i,
    depth = 0.06,
  },
) {
  const out = [];
  for (const part of parts) {
    const isGlazing = (material, node) =>
      (glazing.test(material) || glazing.test(node)) && !notGlazing.test(material) && !notGlazing.test(node);
    const glass = partTriangles(gltf, reader, part, isGlazing);
    if (!glass.length) continue;
    // Each glass triangle once: its corner, edges, unit normal and the dot products a barycentric test needs.
    const panes = [];
    for (const { points: g } of glass)
      for (let t = 0; t < g.length; t += 9) {
        const a = [g[t], g[t + 1], g[t + 2]],
          e1 = [g[t + 3] - a[0], g[t + 4] - a[1], g[t + 5] - a[2]],
          e2 = [g[t + 6] - a[0], g[t + 7] - a[1], g[t + 8] - a[2]],
          n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]],
          l = Math.hypot(...n);
        if (!(l > 1e-12)) continue;
        const d11 = e1[0] ** 2 + e1[1] ** 2 + e1[2] ** 2,
          d12 = e1[0] * e2[0] + e1[1] * e2[1] + e1[2] * e2[2],
          d22 = e2[0] ** 2 + e2[1] ** 2 + e2[2] ** 2;
        panes.push({ a, e1, e2, n: n.map((v) => v / l), d11, d12, d22, det: d11 * d22 - d12 * d12 });
      }
    const covers = (c) =>
      panes.some(({ a, e1, e2, n, d11, d12, d22, det }) => {
        const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
          h = w[0] * n[0] + w[1] * n[1] + w[2] * n[2];
        if (Math.abs(h) > depth || !(det > 0)) return false;
        const p = [w[0] - h * n[0], w[1] - h * n[1], w[2] - h * n[2]],
          w1 = p[0] * e1[0] + p[1] * e1[1] + p[2] * e1[2],
          w2 = p[0] * e2[0] + p[1] * e2[1] + p[2] * e2[2],
          u = (d22 * w1 - d12 * w2) / det,
          v = (d11 * w2 - d12 * w1) / det;
        return u >= 0 && v >= 0 && u + v <= 1;
      });
    const pickFitting = (material, node) => (fittings.test(material) || fittings.test(node)) && !glazing.test(material);
    for (const f of partTriangles(gltf, reader, part, pickFitting)) {
      let count = 0,
        at = null;
      for (let t = 0; t < f.points.length; t += 9) {
        const c = [0, 1, 2].map((r) => (f.points[t + r] + f.points[t + 3 + r] + f.points[t + 6 + r]) / 3);
        if (covers(c)) {
          count++;
          at ??= c;
        }
      }
      if (count) out.push({ part, node: f.node, material: f.material, triangles: count, at });
    }
  }
  return out;
}

/**
 * Fittings that run into each other: in each part, every placed copy (each instance of an instanced node) of a node
 * matching `a` whose box, grown by `margin` metres, meets the box of a copy of a node matching `b`: a coat hook on a
 * rack bracket's tip, a lamp in a rack. Boxes from the meshes' POSITION bounds, in the part's frame.
 * @param {any} gltf the glTF JSON.
 * @param {(a: number) => Float32Array} floats
 * @param {{ parts: string[], a?: RegExp, b?: RegExp, margin?: number }} options
 * @returns {{ part: string, a: string, b: string, at: number[] }[]}
 */
export function fittingClashes(gltf, floats, { parts, a = /hook/i, b = /bracket/i, margin = 0.005 }) {
  const out = [];
  for (const part of parts) {
    const boxes = { a: [], b: [] };
    const visit = (index, m) => {
      const node = gltf.nodes[index];
      const here = multiply(m, local(node)),
        name = node.name ?? `node ${index}`,
        which = a.test(name) ? 'a' : b.test(name) ? 'b' : null;
      if (which && node.mesh !== undefined)
        instancesOf(gltf, floats, node).forEach((instance, i) => {
          const t = multiply(here, instance),
            min = [Infinity, Infinity, Infinity],
            max = [-Infinity, -Infinity, -Infinity];
          for (const primitive of gltf.meshes[node.mesh].primitives) {
            const box = gltf.accessors[primitive.attributes.POSITION];
            for (let c = 0; c < 8; c++) {
              const v = [
                c & 1 ? box.max[0] : box.min[0],
                c & 2 ? box.max[1] : box.min[1],
                c & 4 ? box.max[2] : box.min[2],
              ];
              for (let r = 0; r < 3; r++) {
                const x = t[r] * v[0] + t[4 + r] * v[1] + t[8 + r] * v[2] + t[12 + r];
                min[r] = Math.min(min[r], x);
                max[r] = Math.max(max[r], x);
              }
            }
          }
          boxes[which].push({ name: `${name}#${i}`, min, max });
        });
      for (const child of node.children ?? []) visit(child, here);
    };
    for (const child of gltf.nodes.find((n) => n.name === part)?.children ?? []) visit(child, compose());
    for (const p of boxes.a)
      for (const q of boxes.b)
        if ([0, 1, 2].every((r) => p.min[r] - margin <= q.max[r] && q.min[r] <= p.max[r] + margin))
          out.push({ part, a: p.name, b: q.name, at: p.min.map((v, r) => (v + p.max[r]) / 2) });
  }
  return out;
}

/**
 * The floors a floors file gives, node name to floor height: `{ floors: { node: height } }`, or a railway consist's
 * vehicles with a `floor_y` (`vehicles: [{ node, floor_y }]`).
 */
export function floorsOf(file) {
  if (file?.floors && typeof file.floors === 'object')
    return Object.fromEntries(Object.entries(file.floors).filter(([, y]) => Number.isFinite(y)));
  return Object.fromEntries(
    (file?.vehicles ?? []).filter((v) => Number.isFinite(v.floor_y)).map((v) => [v.node, v.floor_y]),
  );
}

/**
 * Measures a model against its floors file; the faults, and each part's lowest door and rack. `options`: the limits
 * (`doorway`, `rack`, metres) and the node patterns (`door`, `rack` RegExps of {@link interiorHeights}).
 */
export function checkModel(glbPath, floorsPath, options = {}) {
  const floors = floorsOf(JSON.parse(readFileSync(floorsPath, 'utf8')));
  if (!Object.keys(floors).length)
    throw new TypeError(`${floorsPath}: names no floor; write { "floors": { "<node>": <height> } }`);
  const glb = openGlb(glbPath);
  try {
    const heights = interiorHeights(glb.json, glb.floats, {
      floors,
      ...(options.door ? { door: options.door } : {}),
      ...(options.racks ? { rack: options.racks } : {}),
    });
    const lowest = {};
    for (const h of heights) {
      const key = `${h.vehicle} ${h.kind}`;
      if (!(key in lowest) || h.height < lowest[key].height) lowest[key] = h;
    }
    const parts = Object.keys(floors);
    const covered = glazingCovered(glb.json, glb, {
      parts,
      ...(options.fittings ? { fittings: options.fittings } : {}),
    });
    const clashes = fittingClashes(glb.json, glb.floats, { parts });
    const where = (p) => p.map((v) => v.toFixed(2)).join(', ');
    return {
      covered,
      clashes,
      faults: [
        ...covered.map(
          (c) => `${c.part}: ${c.material} of ${c.node} covers glazing (${c.triangles} triangles, at ${where(c.at)})`,
        ),
        ...clashes.map((c) => `${c.part}: ${c.a} runs into ${c.b} (at ${where(c.at)})`),
        ...interiorHeightFaults(heights, {
          ...(options.doorway !== undefined ? { doorway: options.doorway } : {}),
          ...(options.rack !== undefined ? { rack: options.rack } : {}),
        }),
      ],
      lowest: Object.values(lowest),
      heights,
    };
  } finally {
    glb.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2),
    [glbPath, floorsPath] = args.filter((a) => !a.startsWith('--')),
    option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (!glbPath || !floorsPath) {
    console.error(
      'usage: node tools/shot/interior-heights.mjs <model.glb> <floors.json> [--doorway=1.85] [--rack=1.8] [--doors=<regexp>] [--racks=<regexp>]',
    );
    process.exit(2);
  }
  const number = (v) => (v === undefined ? undefined : Number(v));
  const { faults, lowest } = checkModel(glbPath, floorsPath, {
    doorway: number(option('doorway')),
    rack: number(option('rack')),
    ...(option('doors') ? { door: new RegExp(option('doors')) } : {}),
    ...(option('racks') ? { racks: new RegExp(option('racks'), 'i') } : {}),
  });
  for (const h of lowest) console.log(`${h.vehicle} lowest ${h.kind}: ${h.node} ${h.height.toFixed(3)} m`);
  for (const fault of faults) console.error(fault);
  process.exit(faults.length ? 1 : 0);
}
