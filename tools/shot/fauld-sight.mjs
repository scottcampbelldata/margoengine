// What stands between a Fauld shot camera and its subject: the scene's own ground and planting on the CPU
// (`layFauldGround` of @margoengine/scenes, `BiomePlacement` of @margoengine/biomes), each placed tree and hedge shrub as
// the upright cylinders of its library model, for `sightClearance` of @margoengine/cameras. Reads the asset library.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BiomePlacement } from '../../packages/biomes/dist/placement.js';
import {
  FAULD_PLANT_MODELS,
  FAULD_SIZE,
  fauldDem,
  layFauldGround,
} from '../../packages/scenes/dist/fauld-countryside.js';
import { libraryMesh } from '../../packages/scenes/dist/library.js';
import { FAULD_BLASTS, fauldDig, fauldGypsum } from '../../packages/scenes/dist/fauld-blast.js';
import { COVER_CHANNELS, resolveEvent, sampleEvent } from '../../packages/terrain/dist/ground-change.js';
import { nearestRank } from '../../scripts/lib/percentile.mjs';

/** The film second the 1944 places show their dug ground at (fauld-world's FAULD_SETTLED). */
const SETTLED = 3600;
/** The covers that clear plants (as the terrain's GroundChange keeps a plant only where none lies). */
const CLEARING = ['mud', 'ash', 'char', 'lava', 'soil'].map((c) => COVER_CHANNELS.indexOf(c) + 1);

/**
 * The 1944 ground as the places draw it: the filled ground dug by `fauldDig` (its crater and its blocks' secondaries),
 * each event resolved against the ground's highest point and sampled in order at the settled film time, as the terrain's
 * GroundChange samples them on the CPU; and whether its covers have cleared the plants at a place. The dust falls change
 * the height by millimetres and are left out.
 */
export async function dugGround(ground) {
  const dig = await fauldDig(FAULD_BLASTS, 9.80665, { height: ground.height });
  let top = -Infinity;
  for (let x = -FAULD_SIZE / 2; x <= FAULD_SIZE / 2; x += 50)
    for (let z = -FAULD_SIZE / 2; z <= FAULD_SIZE / 2; z += 50) top = Math.max(top, ground.height(x, z));
  const events = [dig.event, dig.secondaries]
    .filter(Boolean)
    .map((e, order) => resolveEvent(e, order, top))
    .sort((a, b) => a.start - b.start || a.order - b.order);
  const sample = (x, z) => {
    const base = ground.height(x, z),
      out = new Float64Array(9);
    for (const e of events)
      if (x >= e.bounds[0] && x <= e.bounds[2] && z >= e.bounds[1] && z <= e.bounds[3])
        sampleEvent(e, x, z, SETTLED, base, out);
    return { height: base + out[0], cleared: Math.max(...CLEARING.map((k) => out[k])) > 0.5 };
  };
  return { dig, height: (x, z) => sample(x, z).height, cleared: (x, z) => sample(x, z).cleared };
}

/** Plants are read this far from the lens at most, metres: farther ones are too small to cover a frame. */
const REACH = 600;
// A bare winter broadleaf crown lets most of a sight line through; the holly and the hedge shrubs mostly stop it.
const OPACITY = { oak: 0.35, ash: 0.3, birch: 0.3, holly: 0.85, hazel: 0.7, hawthorn: 0.7, blackthorn: 0.6 };
const SHRUBS = ['holly', 'hazel', 'hawthorn', 'blackthorn'];

/** The nearest-rank quantile (0 < q <= 1) of a radius set; an empty or non-finite set throws instead of giving undefined. */
const quantile = (values, q) => nearestRank(values, q * 100);

/**
 * A model's cylinders at scale 1, from its vertices: a tree's trunk (their spread 0.3 to 1.5 m up) and its crown (from
 * the lowest of twenty height bands that spreads past three trunks), or one cylinder for a shrub. Radii are quantiles,
 * so a stray twig does not widen the whole cylinder. A low-poly trunk may have no vertex in that band (the library's
 * oak, ash and birch are rings at 0 and about 2 m): the band then reaches out to the nearest vertex below and above it,
 * the rings that bound the trunk's surface there (KB-SHOT-FAULDSIGHT1; an empty band once gave a trunk of no radius).
 */
export function plantCylinders(positions, opacity, shrub) {
  let height = 0;
  for (let i = 1; i < positions.length; i += 3) height = Math.max(height, positions[i]);
  const radii = (lo, hi) => {
    const out = [];
    for (let i = 0; i < positions.length; i += 3)
      if (positions[i + 1] >= lo && positions[i + 1] <= hi) out.push(Math.hypot(positions[i], positions[i + 2]));
    return out;
  };
  if (shrub) return [{ bottom: 0, top: height, radius: quantile(radii(0, height), 0.75), opacity }];
  let below = 0,
    above = height;
  for (let i = 1; i < positions.length; i += 3) {
    const y = positions[i];
    if (y <= 0.3) below = Math.max(below, y);
    if (y >= 1.5) above = Math.min(above, y);
  }
  const trunk = quantile(radii(below, above), 0.9);
  let base = height * 0.5;
  for (let k = 1; k < 20; k++) {
    const band = radii((k / 20) * height, ((k + 1) / 20) * height);
    if (band.length && quantile(band, 0.9) > 3 * trunk) {
      base = (k / 20) * height;
      break;
    }
  }
  return [
    { bottom: 0, top: base, radius: trunk, opacity: 1 },
    { bottom: base, top: height, radius: quantile(radii(base, height), 0.75), opacity },
  ];
}

/** `fetch` for `file:` URLs, so the scene's model loader reads the library from disk. */
const files = async (url) => {
  const bytes = readFileSync(fileURLToPath(url));
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(bytes.toString('utf8')),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  };
};

/** The sight scenes of the Fauld place, one per era, from the asset library and the height grid. */
export function fauldSight({ library, dem: demPath }) {
  const meta = JSON.parse(readFileSync(demPath.replace(/\.f32$/, '.json'), 'utf8')),
    bytes = readFileSync(demPath),
    dem = fauldDem(meta, new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4));
  const model = async (path) =>
    (
      await libraryMesh(pathToFileURL(`${library}/margo-library/fauld/${path}.gltf`).href, {
        kind: 'stone',
        color: [0.5, 0.5, 0.5],
        maxTriangles: 600000,
        fetch: files,
      })
    ).geometry.positions;
  let plants;
  const eras = new Map();
  const cylinders = async () => {
    const out = {};
    for (const [key, path] of Object.entries(FAULD_PLANT_MODELS))
      out[`library:${key}`] = plantCylinders(await model(path), OPACITY[key], SHRUBS.includes(key));
    return out;
  };
  const make = async (era) => {
    plants ??= await cylinders();
    // Today's hollow is its model's; 1944's crater is the dig's, as the places draw it (dugGround), not a model.
    const crater = era === 'today' ? { geometry: { positions: await model('crater/crater_inner_today') } } : undefined,
      laid = await layFauldGround({ era, dem, ...(crater ? { crater } : {}) }),
      dug = era === '1944' ? await dugGround(laid) : null,
      ground = dug ? { world: laid.world, exclusions: laid.exclusions, height: dug.height } : laid,
      placement = BiomePlacement.attach(ground.world, { exclusions: ground.exclusions }),
      meshes = new Map(placement.species.map((s) => [s.key, s.mesh])),
      tiles = new Map();
    const blocks = (dug?.dig.landed ?? []).map((b, i) => {
      const y = dug.height(b.at[0], b.at[1]);
      return {
        x: b.at[0],
        z: b.at[1],
        bottom: y,
        top: y + (fauldGypsum(i) ? 0.34 : 0.33) * b.diameter,
        radius: b.diameter / 2,
        opacity: 1,
      };
    });
    const tile = async (x, z) => {
      const key = x + z * ground.world.tilesX;
      let list = tiles.get(key);
      if (!list) {
        const placed = await placement.tile(x, z),
          heights = [];
        placed.forEachInstance((p) => {
          // Fallen logs lie below any sight line; the dug ground's covers have cleared the plants under them.
          const parts = plants[meshes.get(p.key)];
          if (parts && p.age !== 3 && !dug?.cleared(p.x, p.z)) heights.push({ x: p.x, z: p.z, scale: p.scale, parts });
        });
        list = heights.flatMap(({ x: px, z: pz, scale, parts }) => {
          const y = ground.height(px, pz);
          return parts.map((c) => ({
            x: px,
            z: pz,
            bottom: y + c.bottom * scale,
            top: y + c.top * scale,
            radius: c.radius * scale,
            opacity: c.opacity,
          }));
        });
        tiles.set(key, list);
      }
      return list;
    };
    return {
      ground: ground.height,
      /** The placed plants within `radius` metres (at most 600) of `(x, z)`. */
      async near(x, z, radius = REACH) {
        const r = Math.min(radius, REACH) + 15,
          size = ground.world.tileSize,
          index = (v, n) => Math.max(0, Math.min(n - 1, Math.floor((v + FAULD_SIZE / 2) / size))),
          out = [];
        if (Math.abs(x) > FAULD_SIZE / 2 + r || Math.abs(z) > FAULD_SIZE / 2 + r) return out;
        for (let j = index(z - r, ground.world.tilesZ); j <= index(z + r, ground.world.tilesZ); j++)
          for (let i = index(x - r, ground.world.tilesX); i <= index(x + r, ground.world.tilesX); i++)
            for (const c of await tile(i, j)) if (Math.hypot(c.x - x, c.z - z) - c.radius < r) out.push(c);
        // The blocks the blast landed, as the 1944 places draw them, half buried: a gypsum block stands a third of its
        // width out of the ground and a mudstone block (rock_07) about a third too; each blocks sight as a solid column.
        for (const b of blocks) if (Math.hypot(b.x - x, b.z - z) - b.radius < r) out.push(b);
        return out;
      },
    };
  };
  return (era) => {
    let pending = eras.get(era);
    if (!pending) eras.set(era, (pending = make(era)));
    return pending;
  };
}
