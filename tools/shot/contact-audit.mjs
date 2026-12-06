#!/usr/bin/env node
// Audits a model's authored contacts before any render, on the CPU: loads each glTF/GLB the way a film page does
// (decode with the margo: tags, the PBR model, bindGLTFCollisionSurfaces in one physics world), poses it at rest and
// lists every contact that misses (auditGLTFSceneContacts): node, instance, vertex, point, direction, target and the
// signed gap to the nearest receiver along the contact direction. Nothing draws: the GPU is a no-op stand-in.
//
//   node tools/shot/contact-audit.mjs <model.glb> [<other.gltf> ...] [--place <file>=<x,y,z,yawDeg | 16 numbers>]
//     [--terrain <terrain.json> [--camera <x,z> --clipmap <cell,resolution,rings>
//       [--origin <x,z>] [--corridor <track-centreline.json> --half-width <m>]]] [--json]
//
// Load every model the contacts name (a train with its line) for complete results; a target in a model not given is
// listed as unresolved. Two kinds of contact cannot be met at rest and are listed apart, never as misses or a pass:
// rolling treads of a model that is not placed (`notAtRest`: the train stands at its own origin, not on its rails) and
// contacts on the film's terrain when no grid is given (`needsTerrain`). Parts that pass into each other are listed as
// `overlaps`, in every level state, and parts whose contacts hold but that no chain of supports joins to the world anchor
// as `unanchored` (the frame check's last stop), each with its nearest attempted path. Exits 1 when any contact misses,
// any parts overlap or any part is unanchored, 2 when the audit cannot run, 3 when nothing misses but rolling contacts
// were not checkable, 4 when nothing else is left but terrain contacts or the scene has no world anchor.
// With --camera the terrain contacts meet the ground a streamed terrain draws for a camera there, not the survey: the
// clipmap's triangles (`clipmapHeightAt` on rings planned around the camera, ring 0 `cell` wide, `resolution` cells a
// side, `rings` of them) over the survey's heights, and with --corridor the band `corridorBand` keeps along the line's
// centreline (its [x, y, z] points, `half-width` either side, on the finest grid's lattice (the corridor survey's
// when there is one), as a stream places its tiles, or on `origin`) where it draws
// (`corridorHeightAt`), as `TerrainStream.drawnHeightAt` reads them.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Engine, TransformStore } from '@margoengine/core/extension';
import { GLTFAsset, PBRModel } from '@margoengine/gltf/pbr-model';
import { instancing } from '@margoengine/gltf/pbr-instancing';
import { auditGLTFSceneContacts, bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { lodSwitch } from '@margoengine/gltf/scene';
import { Physics } from '@margoengine/physics';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { gridHeightField, nestedHeightField } from '@margoengine/terrain/height-grid';
import { TerrainHoles } from '@margoengine/terrain/holes';
import { planRings } from '@margoengine/terrain';
import { corridorBand } from '@margoengine/terrain/corridor';
import { clipmapHeightAt, corridorHeightAt } from '@margoengine/terrain/stream';

/** A GPU device whose every call succeeds and does nothing: the audit reads CPU geometry and transforms only. */
function inertDevice() {
  const inert = () =>
    new Proxy(function () {}, {
      get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : key === 'then' ? undefined : inert()),
      apply: () => inert(),
    });
  return new Proxy(
    {
      limits: {
        maxBufferSize: 2 ** 31,
        maxStorageBufferBindingSize: 2 ** 30,
        maxTextureDimension2D: 8192,
        maxComputeWorkgroupsPerDimension: 65535,
      },
      features: new Set(),
      lost: new Promise(() => {}),
      queue: inert(),
    },
    { get: (target, key) => (key in target ? target[key] : inert()) },
  );
}

/** The document and binary chunk of a .glb, or a .gltf with its buffers read beside it. */
function readModel(file) {
  const bytes = readFileSync(file);
  if (bytes.readUInt32LE(0) === 0x46546c67) {
    const jsonLength = bytes.readUInt32LE(12);
    const doc = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
    const binLength = bytes.readUInt32LE(20 + jsonLength);
    return { doc, buffers: [new Uint8Array(bytes.buffer, bytes.byteOffset + 28 + jsonLength, binLength)] };
  }
  const doc = JSON.parse(bytes.toString('utf8'));
  const buffers = (doc.buffers ?? []).map(
    (b) => new Uint8Array(readFileSync(new URL(b.uri, pathToFileURL(dirname(file) + '/')))),
  );
  return { doc, buffers };
}

/** A model placement: `[x, y, z, yawDeg]` (yaw about +Y) or a rigid column-major 4x4, as a position and quaternion. */
export function placement(values) {
  const v = typeof values === 'string' ? values.split(',').map(Number) : values;
  if (!Array.isArray(v) || !(v.length === 4 || v.length === 16) || !v.every(Number.isFinite))
    throw TypeError('A placement is x,y,z,yawDeg or 16 numbers of a column-major 4x4');
  if (v.length === 4) {
    const half = (v[3] * Math.PI) / 360;
    return { position: v.slice(0, 3), quaternion: [0, Math.sin(half), 0, Math.cos(half)] };
  }
  // Rigid only: unit, orthogonal, right-handed columns (a scaled or sheared placement would misplace every contact).
  const c = [0, 4, 8].map((o) => v.slice(o, o + 3)),
    dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const det = dot(c[0], [
    c[1][1] * c[2][2] - c[1][2] * c[2][1],
    c[1][2] * c[2][0] - c[1][0] * c[2][2],
    c[1][0] * c[2][1] - c[1][1] * c[2][0],
  ]);
  if (
    c.some((a, i) => c.some((b, j) => Math.abs(dot(a, b) - (i === j)) > 1e-4)) ||
    Math.abs(det - 1) > 1e-4 ||
    v[3] ||
    v[7] ||
    v[11] ||
    v[15] !== 1
  )
    throw TypeError('A 4x4 placement must be rigid (rotation and translation only)');
  // Rotation matrix to quaternion (Shoemake, "Animating rotation with quaternion curves", SIGGRAPH 1985).
  const [m00, m10, m20] = c[0],
    [m01, m11, m21] = c[1],
    [m02, m12, m22] = c[2],
    t = m00 + m11 + m22;
  let q;
  if (t > 0) {
    const s = 2 * Math.sqrt(t + 1);
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }
  return { position: v.slice(12, 15), quaternion: q };
}

/**
 * The contact terrain a film manifest describes (`terrain.json`: `grids.{corridor?, near, mid, far}` of little-endian
 * u16 samples, row-major, row 0 at minimum z, metres = 500 + sample / 16, each `{ file, width, height, spacing,
 * origin }`; optional `holes.polygons` of world [x, z] points), read as the film reads it: each grid through
 * `gridHeightField`, the finest covering a point first (`nestedHeightField`), and holes cut even-odd by the centres of
 * 0.5 m cells on the near grid's lattice (`TerrainHoles.polygon`), as the film's streamed tiles cut them.
 * @param {string} file the manifest; its grid files are read beside it
 */
export function manifestTerrain(file) {
  const info = JSON.parse(readFileSync(file, 'utf8'));
  const { format, metres } = info.encoding ?? {};
  if (format !== 'little-endian u16, row-major' || metres !== '500 + sample / 16')
    throw Error(
      `${file}: unknown terrain encoding ${JSON.stringify(info.encoding)}; expected little-endian u16, metres = 500 + sample / 16`,
    );
  if (!info.grids?.near) throw Error(file + ': no near grid');
  const fields = ['corridor', 'near', 'mid', 'far']
    .filter((name) => info.grids[name])
    .map((name) => {
      const g = info.grids[name],
        bytes = readFileSync(join(dirname(file), g.file));
      if (bytes.length !== 2 * g.width * g.height) throw Error(`${g.file} is not ${g.width} x ${g.height} u16 samples`);
      const heights = new Uint16Array(g.width * g.height);
      for (let i = 0; i < heights.length; i++) heights[i] = bytes.readUInt16LE(2 * i);
      return gridHeightField({
        width: g.width,
        height: g.height,
        heights,
        exaggeration: 1 / 16,
        base: 500,
        size: [(g.width - 1) * g.spacing, (g.height - 1) * g.spacing],
        origin: g.origin,
      });
    });
  const height = nestedHeightField(fields),
    [ox, oz] = info.grids.near.origin,
    cell = 0.5;
  const masks = (info.holes?.polygons ?? []).map((polygon) => {
    const xs = polygon.map((p) => p[0]),
      zs = polygon.map((p) => p[1]);
    const x0 = ox + Math.floor((Math.min(...xs) - ox) / cell) * cell,
      z0 = oz + Math.floor((Math.min(...zs) - oz) / cell) * cell;
    const columns = Math.ceil((Math.max(...xs) - x0) / cell) + 1,
      rows = Math.ceil((Math.max(...zs) - z0) / cell) + 1;
    return new TerrainHoles({ origin: [x0, z0], size: [columns * cell, rows * cell] }, columns, rows).polygon(polygon);
  });
  const finest = info.grids.corridor ?? info.grids.near;
  return {
    drawnHeightAt: height,
    drawnHoleAt: (x, z) => masks.some((mask) => mask.hole(x, z)),
    origin: finest.origin,
    spacing: finest.spacing,
  };
}

/**
 * The ground a streamed terrain draws over `surface` (a {@link manifestTerrain}) for a camera at world `camera` [x, z]:
 * the clipmap's triangles with the survey's heights at their vertices, and with `corridor` its band where it draws.
 * @param {{ drawnHeightAt(x: number, z: number): number, drawnHoleAt(x: number, z: number): boolean, origin: number[] }} surface
 * @param {{ camera: number[], cell: number, resolution: number, rings: number, corridor?: { centreline: number[][], halfWidth: number } }} options
 */
export function drawnTerrain(surface, { camera, cell, resolution, rings, corridor }) {
  if (
    !(
      camera?.length === 2 &&
      camera.every(Number.isFinite) &&
      cell > 0 &&
      Number.isInteger(resolution) &&
      resolution >= 4 &&
      Number.isInteger(rings) &&
      rings >= 1 &&
      rings <= 12
    )
  )
    throw Error(
      'A drawn terrain needs a camera [x, z], a ring 0 cell above 0, a resolution of 4 or more and 1 to 12 rings',
    );
  const clipmap = { plan: planRings([camera[0], 0, camera[1]], [0, 0, 0], cell, rings), cell, resolution },
    height = surface.drawnHeightAt,
    drawn = (x, z) => clipmapHeightAt(x, z, clipmap, height, height);
  const band =
    corridor &&
    corridorBand({
      heights: height,
      spacing: surface.spacing ?? 0.5,
      origin: surface.origin,
      centreline: corridor.centreline.map((p) => [p[0], p[p.length - 1]]),
      halfWidth: corridor.halfWidth,
      tolerance: corridor.tolerance,
    });
  return { drawnHeightAt: (x, z) => corridorHeightAt(x, z, drawn, band), drawnHoleAt: surface.drawnHoleAt, band };
}

/**
 * Loads `files`, places them, binds their collision surfaces in one world and returns every missed contact, with the
 * contacts that cannot be met at rest listed apart.
 * @param {string[]} files
 * @param {{ place?: Record<string, string | number[]>, terrain?: string | import('@margoengine/terrain/contact').TerrainContactSurface }} [options]
 *   placements by file as given, and the film's terrain manifest ({@link manifestTerrain}) for contacts on its terrain, or
 *   a terrain contact surface itself (a coarser drawn ground, say, to audit what a distant clipmap ring draws)
 * @returns {Promise<{ surfaces: number, misses: object[], overlaps: object[], notAtRest: object[], needsTerrain: object[], anchored: boolean, unanchored: object[] }>}
 *   `overlaps`: every pair of parts that pass into each other in any level state, which the frame check stops on;
 *   `unanchored`: parts no chain of verified supports joins to the world anchor, which the frame check stops on too;
 *   `anchored`: false when some level state has no world anchor (no terrain given and no fixed model)
 */
export async function auditContacts(files, { place = {}, terrain } = {}) {
  if (!files.length) throw Error('Name at least one model to audit');
  for (const file of Object.keys(place))
    if (!files.includes(file)) throw Error('A placement names a model not audited: ' + file);
  await Physics.load();
  const store = await TransformStore.create(1 << 16);
  const engine = new Engine(
    { width: 8, height: 8, clientWidth: 8, clientHeight: 8 },
    store,
    { backend: 'webgpu', gpu: inertDevice(), add() {}, remove() {}, render() {}, dispose() {} },
    { position: [0, 0, 4], target: [0, 0, 0] },
    null,
  );
  using world = new Physics(null);
  const bindings = [],
    labels = new Map(),
    placed = new Set(),
    models = [];
  let ground;
  try {
    for (const file of files) {
      const { doc, buffers } = readModel(file);
      for (const b of doc.buffers ?? []) delete b.uri;
      const asset = new GLTFAsset(doc, buffers, undefined, { instancing }, 2 ** 31);
      await asset.decode();
      const model = new PBRModel(engine, asset, []);
      models.push(model);
      if (place[file] !== undefined) {
        const { position, quaternion } = placement(place[file]);
        model.root.setPosition(position).setQuaternion(quaternion);
        engine.store.tick();
        for (const node of model.nodes) placed.add(node.name);
      }
      // The scene verifier walks the engine's drawn meshes; the models register theirs as they are built.
      const binding = bindGLTFCollisionSurfaces(model, world);
      bindings.push(binding);
      let k = 0;
      for (const p of model.primitives)
        for (let i = 0; i < (p.instances?.count ?? 1); i++)
          labels.set(binding.bodies[k++], p.instances ? `${p.node.name} instance ${i}` : p.node.name);
    }
    ground = terrain && bindTerrainContacts(engine, typeof terrain === 'string' ? manifestTerrain(terrain) : terrain);
    // Every level state lodSwitch can show, never all levels at once (no runtime state): each pair of groups meets in
    // every pair of their levels (lodStates), so a contact from one group into another holds whichever two are drawn.
    const lods = lodSwitch(engine, models, { distances: Array.from({ length: 31 }, (_, i) => i + 1) });
    const seen = new Set(),
      all = [],
      overlaps = [],
      unanchored = [];
    let surfaces = 0,
      anchored = true;
    for (const state of lodStates(lods.members.map((m) => m.length))) {
      lods.members.forEach((members, g) => members.forEach((m, k) => (m.visible = k === state[g])));
      const found = auditGLTFSceneContacts(engine);
      surfaces = Math.max(surfaces, found.surfaces);
      anchored &&= found.anchored;
      // The frame check's world-anchor path, in every level state (KB-CONTACT-ANCHORNAME1).
      for (const u of found.anchored ? found.unanchored : []) {
        if (seen.has(u.message)) continue;
        seen.add(u.message);
        const levels = lods.members.flatMap((members, g) => (members.length ? [members[state[g]].name] : []));
        unanchored.push(levels.length ? { ...u, levels } : u);
      }
      for (const o of found.overlaps) {
        if (seen.has(o.message)) continue;
        seen.add(o.message);
        overlaps.push(o);
      }
      for (const m of found.misses) {
        const levels = lods.members.flatMap((members, g) => (members.length ? [members[state[g]].name] : []));
        if (seen.has(m.message)) continue;
        seen.add(m.message);
        all.push(levels.length ? Object.assign(m, { levels }) : m);
      }
    }
    const misses = [],
      notAtRest = [],
      needsTerrain = [];
    for (const m of all) {
      if (m.mode === 'rolling' && !placed.has(m.name)) notAtRest.push(m);
      else if (!terrain && (m.target === 'terrain' || m.target?.model === 'terrain')) needsTerrain.push(m);
      else misses.push(m);
    }
    // What the point does meet along its direction, whatever the declared target: the asset fix names it.
    for (const m of misses) if (m.point && m.direction) m.nearest = nearestAlong(world, labels, m);
    return { surfaces, misses, overlaps, notAtRest, needsTerrain, anchored, unanchored };
  } finally {
    ground?.dispose();
    for (const b of bindings) b.dispose();
  }
}

/**
 * Level states covering every pair of groups in every pair of levels: each uniform level, then for each bit of the group
 * index and each ordered pair of levels (p, q), groups with that bit set at p and the rest at q (two groups differ in
 * some bit). `counts` is each group's level count; a group with fewer levels stays at its last. Returns one level per group.
 */
export function lodStates(counts) {
  const top = Math.max(1, ...counts),
    states = [];
  const at = (g, level) => Math.min(level, counts[g] - 1);
  for (let k = 0; k < top; k++) states.push(counts.map((_, g) => at(g, k)));
  for (let bit = 0; 1 << bit < counts.length; bit++)
    for (let p = 0; p < top; p++)
      for (let q = 0; q < top; q++) if (p !== q) states.push(counts.map((_, g) => at(g, (g >> bit) & 1 ? p : q)));
  return states;
}

/** The first surface of any bound body other than the missing one along the contact direction, within 1 m each way. */
function nearestAlong(world, labels, { name, point, direction }) {
  let best = null;
  const start = point.map((v, i) => v - direction[i]);
  for (const [body, label] of labels) {
    if (label === name) continue;
    for (const collider of body.colliders) {
      const hit = world.raycastCollider(collider, start, direction, { maxDistance: 2, solid: false });
      if (
        hit &&
        hit.normal.reduce((d, n, i) => d + n * direction[i], 0) < -0.5 &&
        (!best || Math.abs(hit.distance - 1) < Math.abs(best.gap))
      )
        best = { name: label, gap: +(hit.distance - 1).toFixed(4) };
    }
  }
  return best;
}

/** Counts by node family: the node name with its car prefix kept and instance and trailing digits dropped. */
export function missFamilies(misses) {
  const families = new Map();
  for (const m of misses) {
    const family = m.name.replace(/ instance \d+$/, '').replace(/_\d+$/, '');
    families.set(family, (families.get(family) ?? 0) + 1);
  }
  return [...families].sort((a, b) => b[1] - a[1]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2),
    files = [],
    place = {};
  let json = false,
    terrain,
    camera,
    clipmap,
    corridor,
    halfWidth,
    origin;
  try {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--json') json = true;
      else if (
        ['--place', '--terrain', '--camera', '--clipmap', '--corridor', '--half-width', '--origin'].includes(args[i])
      ) {
        const value = args[++i];
        if (value === undefined) throw Error(args[i - 1] + ' needs a value');
        if (args[i - 1] === '--terrain') terrain = value;
        else if (args[i - 1] === '--camera') camera = value.split(',').map(Number);
        else if (args[i - 1] === '--clipmap') clipmap = value.split(',').map(Number);
        else if (args[i - 1] === '--corridor') corridor = value;
        else if (args[i - 1] === '--half-width') halfWidth = Number(value);
        else if (args[i - 1] === '--origin') origin = value.split(',').map(Number);
        else {
          const at = value.lastIndexOf('=');
          if (at < 1) throw Error('--place is <model-file>=<x,y,z,yawDeg or 16 numbers>');
          place[value.slice(0, at)] = value.slice(at + 1);
        }
      } else if (args[i].startsWith('--')) throw Error('Unknown option ' + args[i]);
      else files.push(args[i]);
    }
    if ((camera || clipmap || corridor || origin || halfWidth !== undefined) && !(terrain && camera && clipmap))
      throw Error(
        '--camera, --clipmap, --origin, --corridor and --half-width model the drawn ground: give --terrain, --camera and --clipmap',
      );
    if (corridor && !(halfWidth > 0)) throw Error('--corridor needs --half-width <m> above 0');
    if (origin && !(origin.length === 2 && origin.every(Number.isFinite))) throw Error('--origin needs <x,z>');
    let ground = terrain;
    if (camera) {
      const centreline = corridor && JSON.parse(readFileSync(corridor, 'utf8')).centreline;
      if (corridor && !Array.isArray(centreline)) throw Error(corridor + ': no centreline');
      const surface = manifestTerrain(terrain);
      ground = drawnTerrain(origin ? { ...surface, origin } : surface, {
        camera,
        cell: clipmap[0],
        resolution: clipmap[1],
        rings: clipmap[2],
        ...(corridor ? { corridor: { centreline, halfWidth } } : {}),
      });
      if (!json)
        console.log(
          `drawn ground for a camera at ${camera.join(', ')}${ground.band ? `, corridor band ${ground.band.cells.length / 2} cells (${(ground.band.bytes / 1e6).toFixed(1)} MB)` : ''}`,
        );
    }
    const result = await auditContacts(files, { place, terrain: ground });
    const { surfaces, misses, overlaps, notAtRest, needsTerrain, anchored, unanchored } = result;
    if (json) console.log(JSON.stringify(result, null, 1));
    else {
      console.log(`${surfaces} surfaces, ${misses.length} missed contact${misses.length === 1 ? '' : 's'}`);
      for (const [family, count] of missFamilies(misses)) console.log(`  ${count}\t${family}`);
      console.log(`${overlaps.length} interpenetrating pair${overlaps.length === 1 ? '' : 's'}`);
      for (const o of overlaps) console.log(o.message);
      for (const m of misses)
        console.log(
          m.message + (m.nearest ? ` -> nearest ${m.nearest.name} at ${m.nearest.gap} m` : ' -> nothing within 1 m'),
        );
      console.log(`${unanchored.length} part${unanchored.length === 1 ? '' : 's'} with no contact path to the world anchor`);
      for (const u of unanchored) console.log('  ' + u.message);
      if (!anchored)
        console.log(
          'no world anchor: give the film terrain with --terrain <terrain.json> or load the fixed model the scene stands on',
        );
      if (notAtRest.length)
        console.log(
          `${notAtRest.length} rolling contact${notAtRest.length === 1 ? '' : 's'} not checkable at rest (${missFamilies(notAtRest).length} nodes): place the model on its track with --place <file>=<x,y,z,yawDeg>`,
        );
      if (needsTerrain.length)
        console.log(
          `${needsTerrain.length} contact${needsTerrain.length === 1 ? '' : 's'} need the film terrain (${missFamilies(needsTerrain).length} nodes): give its manifest with --terrain <terrain.json>`,
        );
    }
    process.exitCode =
      misses.length || overlaps.length || unanchored.length
        ? 1
        : notAtRest.length
          ? 3
          : needsTerrain.length || !anchored
            ? 4
            : 0;
  } catch (error) {
    console.error(error?.stack ?? error);
    process.exitCode = 2;
  }
}
