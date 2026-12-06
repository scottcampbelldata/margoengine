// More plant generators for the biome presets (decision D5): palm, birch, acacia and a dead snag as trunk + canopy
// pairs like generateTreeMesh, and cactus, reeds and a tundra shrub as single meshes. Our own shapes from primitives:
// heights in metres for a tree of reference size, local origin at the root, +Y up.
import { coneGeometry, cylinderGeometry, sphereGeometry, icosahedronGeometry } from '@margoengine/geometry/primitives';
import {
  geometryData,
  mergeGeometries,
  computeTangents,
  computeVertexNormals,
  toNonIndexed,
  type GeometryData,
} from '@margoengine/geometry/utils';
import {
  consecutiveGroups,
  FULL_HULLS,
  fitToHull,
  mergeLobeGroups,
  perturb,
  placed,
  resolveDetail,
  shrubLeaves,
  shrubStems,
  type LobeSpec,
  type MeshDetailOptions,
} from './foliage.js';
import { windToNormals } from './card-winding.js';

/** A tree as two meshes: wood and foliage (empty for a snag). */
export interface TreeMesh {
  readonly trunk: GeometryData;
  readonly canopy: GeometryData;
}

/**
 * A trunk of `segments` stacked cylinders tapering from radius `base` at the root to `tip` at the top, along a bend
 * `lean` (metres of sideways drift at the top).
 */
function trunk(height: number, tip: number, base: number, lean: number, segments = 4, radial = 7): GeometryData {
  const parts: GeometryData[] = [],
    radius = (t: number) => base + (tip - base) * t;
  for (let s = 0; s < segments; s++) {
    const t0 = s / segments,
      t1 = (s + 1) / segments,
      h = height / segments,
      // cylinderGeometry takes the top radius first.
      piece = cylinderGeometry(radius(t1), radius(t0), h * 1.02, radial, 1),
      x = lean * ((t0 + t1) / 2) ** 2;
    parts.push(placed(piece, x, height * (t0 + t1) * 0.5, 0, 1, 1, 1, 0, (-lean / height) * 1.6 * (t0 + t1) * 0.5));
  }
  return computeVertexNormals(toNonIndexed(mergeGeometries(parts)));
}

/** A fan of drooping leaf ribbons from (x, y, z): palm fronds. */
function fronds(x: number, y: number, z: number, count: number, length: number, rows = 6): GeometryData {
  const leaves: GeometryData[] = [];
  for (let f = 0; f < count; f++) {
    const positions: number[] = [],
      uvs: number[] = [],
      indices: number[] = [];
    for (let s = 0; s <= rows; s++) {
      const t = s / rows,
        q = t * length,
        width = 0.35 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.02,
        px = q,
        py = 0.45 * q - (0.42 * q * q) / length;
      positions.push(px, py, -width, px, py, width);
      uvs.push(t, 0, t, 1);
      if (s < rows) indices.push(s * 2, s * 2 + 1, s * 2 + 2, s * 2 + 1, s * 2 + 3, s * 2 + 2);
    }
    const leaf = computeVertexNormals(geometryData(positions, new Float32Array(positions.length), uvs, indices));
    leaves.push(placed(leaf, x, y, z, 1, 1, 1, (f * Math.PI * 2) / count + (f % 2) * 0.2, 0));
  }
  return mergeGeometries(leaves);
}

/**
 * A coconut-style palm: a slender leaning trunk and a crown of drooping fronds. Render fronds double sided.
 * `options.detail` (default 2, the full mesh) gives 7 fronds of 4 segments at 1 and 5 fronds of 2 segments at 0.
 * @throws RangeError when `options.detail` is not 0, 1 or 2.
 */
export function generatePalmMesh(options?: MeshDetailOptions): TreeMesh {
  const detail = resolveDetail(options);
  const crown = fronds(1.2, 8, 0, [5, 7, 9][detail], 3.2, [2, 4, 6][detail]);
  if (detail === 0) fitToHull([crown], FULL_HULLS.palm);
  return {
    trunk: computeTangents(trunk(8, 0.13, 0.22, 1.2, [2, 4, 6][detail], [5, 6, 7][detail])),
    canopy: computeTangents(crown),
  };
}

/**
 * A birch: a thin straight trunk and a narrow, loose oval crown of small lobes. `options.detail` (default 2, the
 * full mesh) uses coarser lobes at 1 and three merged coarse lobes at 0.
 * @throws RangeError when `options.detail` is not 0, 1 or 2.
 */
export function generateBirchMesh(options?: MeshDetailOptions): TreeMesh {
  const detail = resolveDetail(options),
    specs: LobeSpec[] = [];
  for (let i = 0; i < 9; i++) {
    const a = i * 2.399963,
      t = i / 8,
      r = 0.55 * Math.sin(Math.PI * (0.15 + t * 0.7));
    specs.push({ x: Math.cos(a) * r, y: 5.2 + t * 4.2, z: Math.sin(a) * r, sx: 0.75, sy: 1.0, sz: 0.75, yaw: a });
  }
  const drawn = detail === 0 ? mergeLobeGroups(specs, consecutiveGroups(9, 3)) : specs,
    lobes = drawn.map((l) =>
      placed(perturb(icosahedronGeometry(1, [1, 1, 2][detail])), l.x, l.y, l.z, l.sx, l.sy, l.sz, l.yaw),
    );
  if (detail === 0) fitToHull(lobes, FULL_HULLS.birch);
  return {
    trunk: computeTangents(trunk(9.5, 0.06, 0.16, 0.25, [2, 5, 5][detail], [5, 6, 7][detail])),
    canopy: computeTangents(mergeGeometries(lobes)),
  };
}

/**
 * An acacia: a short forked trunk and a wide, flat umbrella crown. `options.detail` (default 2, the full mesh) uses
 * coarser discs at 1 and three merged coarse discs at 0.
 * @throws RangeError when `options.detail` is not 0, 1 or 2.
 */
export function generateAcaciaMesh(options?: MeshDetailOptions): TreeMesh {
  const detail = resolveDetail(options),
    radial = [5, 6, 7][detail],
    wood = [trunk(2.6, 0.12, 0.2, 0.3, [1, 3, 3][detail], radial)];
  for (const side of [-1, 1])
    wood.push(
      placed(trunk(2.2, 0.06, 0.12, 0, [1, 3, 3][detail], radial), 0.2 * side, 2.4, 0, 1, 1, 1, 0, side * 0.55),
    );
  const specs: LobeSpec[] = [];
  for (let i = 0; i < 7; i++) {
    const a = i * 2.399963,
      r = i ? 1.6 : 0;
    specs.push({ x: Math.cos(a) * r, y: 4.1, z: Math.sin(a) * r, sx: 1.9, sy: 0.55, sz: 1.9, yaw: a });
  }
  const drawn =
      detail === 0
        ? mergeLobeGroups(specs, [
            [0, 1, 2],
            [3, 4],
            [5, 6],
          ])
        : specs,
    crown = drawn.map((l) =>
      placed(
        perturb(sphereGeometry(1, [7, 10, 14][detail], [3, 4, 6][detail], 0, Math.PI * 2, 0, Math.PI / 2)),
        l.x,
        l.y,
        l.z,
        l.sx,
        l.sy,
        l.sz,
        l.yaw,
      ),
    );
  if (detail === 0) fitToHull(crown, FULL_HULLS.acacia);
  return {
    trunk: computeTangents(computeVertexNormals(toNonIndexed(mergeGeometries(wood)))),
    canopy: computeTangents(mergeGeometries(crown)),
  };
}

/** A dead standing tree: a bare trunk with a few broken limbs, no foliage (the canopy is empty). */
export function generateSnagMesh(): TreeMesh {
  const wood = snagWood();
  return {
    trunk: computeTangents(computeVertexNormals(toNonIndexed(mergeGeometries(wood)))),
    canopy: geometryData([], [], [], []),
  };
}

/** The snag's wood: a 7 m bare stem tapering from 0.3 m to 0.07 m with four branches up it. */
function snagWood(): GeometryData[] {
  const wood = [trunk(7, 0.07, 0.3, 0.4, 5)];
  for (let i = 0; i < 4; i++)
    wood.push(
      placed(trunk(1.6 - i * 0.2, 0.03, 0.07, 0, 2), 0, 2.8 + i * 1.1, 0, 1, 1, 1, i * 2.1, 0.9 + (i % 2) * 0.3),
    );
  return wood;
}

/** Height of the stump a snapped stem leaves, m: the snag's base kept below the break. */
const STUMP = 0.8;

/**
 * A stump: the 0.8 m of a 0.3 m stem a snapped tree leaves standing, with splinters up from its broken top. Rooted at
 * the origin, +Y up; empty canopy, like generateSnagMesh.
 */
export function generateStumpMesh(): TreeMesh {
  const wood = [trunk(STUMP, 0.28, 0.3, 0, 1, 9)];
  for (let i = 0; i < 5; i++)
    wood.push(
      placed(
        coneGeometry(0.05 + 0.02 * (i % 2), 0.35 - 0.05 * i, 4, 1),
        0.2 * Math.cos(i * 1.3),
        STUMP + 0.12,
        0.2 * Math.sin(i * 1.3),
      ),
    );
  return {
    trunk: computeTangents(computeVertexNormals(toNonIndexed(mergeGeometries(wood)))),
    canopy: geometryData([], [], [], []),
  };
}

/**
 * The root plate an uprooted tree tears out, on edge at the foot of its stem lying along +X: a torn disc of roots and
 * soil `radius` m across its half and `thickness` m thick (`rootPlateSize` of @margoengine/biomes gives both from the
 * stem's diameter), its rim ragged, its faces lumpy, broken root ends standing out round the rim and from the earth face
 * (-X, away from the stem), and clods clinging to that face. Its centre stands `radius` m up less a fifth: its lower
 * edge still in the pit it came from. The raggedness, the roots' count and lengths and the clods are a model choice,
 * deterministic in `seed`.
 * @throws RangeError for a radius or thickness not above 0, or a seed that is not a whole number.
 */
export function generateRootPlateMesh(radius = 1.4, thickness = 0.35, seed = 1): GeometryData {
  if (
    !(radius > 0 && Number.isFinite(radius)) ||
    !(thickness > 0 && Number.isFinite(thickness)) ||
    !Number.isInteger(seed)
  )
    throw new RangeError('generateRootPlateMesh: radius and thickness above 0 m, and a whole-number seed.');
  // A fixed hash of (seed, k) in [0, 1): the same plate for the same seed.
  const rand = (k: number) => {
      const v = Math.sin((seed * 7919 + k) * 12.9898) * 43758.5453;
      return v - Math.floor(v);
    },
    phase = [rand(1), rand(2), rand(3)].map((u) => u * 2 * Math.PI),
    // The rim: torn by three waves round the disc.
    rim = (a: number) =>
      1 + 0.12 * Math.sin(3 * a + phase[0]!) + 0.07 * Math.sin(7 * a + phase[1]!) + 0.04 * Math.sin(13 * a + phase[2]!),
    disc = cylinderGeometry(radius, radius, thickness, 32, 3),
    q = disc.positions;
  // Rag the rim and lump the faces (the cylinder's axis is +Y here, its faces at y = +-thickness / 2).
  for (let i = 0; i < q.length; i += 3) {
    const x = q[i]!,
      z = q[i + 2]!,
      a = Math.atan2(z, x),
      out = Math.hypot(x, z) / radius,
      k = rim(a);
    q[i] = x * k;
    q[i + 2] = z * k;
    q[i + 1] = q[i + 1]! * (1 + 0.35 * out * Math.sin(5 * a + phase[2]! + 3 * out));
  }
  const up = radius * 0.8,
    parts: GeometryData[] = [placed(computeVertexNormals(disc), 0, up, 0, 1, 1, 1, 0, Math.PI / 2)];
  // Broken root ends: round the rim, standing out and back, and from the earth face.
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * 2 * Math.PI + 0.3 * rand(10 + i),
      length = radius * (0.15 + 0.35 * rand(40 + i)),
      thick = radius * (0.02 + 0.03 * rand(70 + i)),
      at = radius * rim(a) * 0.95;
    parts.push(
      placed(
        coneGeometry(thick, length, 5, 1),
        -0.2 * thickness,
        up + at * Math.sin(a),
        at * Math.cos(a),
        1,
        1,
        1,
        a,
        Math.PI / 2 + 0.5,
      ),
    );
  }
  for (let i = 0; i < 10; i++) {
    const a = 2 * Math.PI * rand(100 + i),
      r = radius * 0.7 * Math.sqrt(rand(130 + i));
    parts.push(
      placed(
        coneGeometry(radius * 0.025, radius * (0.1 + 0.25 * rand(160 + i)), 5, 1),
        -0.5 * thickness,
        up + r * Math.sin(a),
        r * Math.cos(a),
        1,
        1,
        1,
        0,
        Math.PI / 2 + 0.3 * (rand(190 + i) - 0.5),
      ),
    );
  }
  // Clods of wet clay clinging to the earth face.
  for (let i = 0; i < 9; i++) {
    const a = 2 * Math.PI * rand(220 + i),
      r = radius * 0.75 * Math.sqrt(rand(250 + i)),
      size = radius * (0.06 + 0.08 * rand(280 + i));
    parts.push(
      placed(icosahedronGeometry(size, 0), -0.5 * thickness - 0.4 * size, up + r * Math.sin(a), r * Math.cos(a)),
    );
  }
  return computeTangents(computeVertexNormals(toNonIndexed(mergeGeometries(parts))));
}

/** A columnar cactus with two arms, ribbed. */
export function generateCactusMesh(): GeometryData {
  // Ribs: push every vertex out from its own cylinder's axis (local Y) by a 12-fold wave, before placing it.
  const ribbed = (data: GeometryData) => {
    for (let i = 0; i < data.positions.length; i += 3) {
      const x = data.positions[i],
        z = data.positions[i + 2],
        rib = 1 + 0.06 * Math.cos(12 * Math.atan2(z, x));
      data.positions[i] = x * rib;
      data.positions[i + 2] = z * rib;
    }
    return data;
  };
  const parts = [placed(ribbed(cylinderGeometry(0.22, 0.26, 3, 12, 6)), 0, 1.5, 0)];
  for (const [side, y, h] of [
    [-1, 1.2, 1.1],
    [1, 1.7, 0.8],
  ] as const) {
    parts.push(placed(ribbed(cylinderGeometry(0.13, 0.15, 0.5, 10, 1)), side * 0.38, y, 0, 1, 1, 1, 0, Math.PI / 2));
    parts.push(placed(ribbed(cylinderGeometry(0.12, 0.14, h, 10, 3)), side * 0.6, y + h / 2, 0));
  }
  return computeTangents(computeVertexNormals(toNonIndexed(mergeGeometries(parts))));
}

/** A clump of reeds: thin upright tapered blades, a few with seed heads. Render double sided. */
export function generateReedMesh(stems = 9): GeometryData {
  if (!Number.isInteger(stems) || stems < 1 || stems > 64)
    throw new RangeError('Invalid reed stem count; pass an integer from 1 to 64.');
  const parts: GeometryData[] = [];
  for (let s = 0; s < stems; s++) {
    const a = s * 2.399963,
      r = 0.12 * Math.sqrt(s),
      h = 1.4 + (s % 3) * 0.35;
    parts.push(
      placed(
        coneGeometry(0.018, h, 4, 1),
        Math.cos(a) * r,
        h / 2,
        Math.sin(a) * r,
        1,
        1,
        1,
        a,
        (s % 2 ? 1 : -1) * 0.08,
      ),
    );
    if (s % 3 === 0)
      parts.push(placed(cylinderGeometry(0.03, 0.03, 0.22, 6, 1), Math.cos(a) * r, h - 0.05, Math.sin(a) * r));
  }
  return computeTangents(computeVertexNormals(toNonIndexed(mergeGeometries(parts))));
}

/** Leaves and twigs per lobe and detail level (0, 1, 2) of a tundra shrub. */
const TUNDRA_LEAVES = [12, 44, 130] as const,
  TUNDRA_TWIGS = [3, 5, 8] as const;
/** A tundra shrub's six low lobes as [x, z, x radius, height, z radius, phase]. */
const TUNDRA_LOBES: readonly (readonly number[])[] = [0, 1, 2, 3, 4, 5].map((i) => {
  const a = i * 2.399963,
    r = 0.12 + 0.18 * (i % 3);
  return [Math.cos(a) * r, Math.sin(a) * r, 0.42, 0.24 + 0.05 * (i % 2), 0.36, a];
});

/**
 * A low, wind-pressed tundra shrub, as a dwarf birch grows: a flat, ragged mat of small rounded leaves; draw
 * `generateTundraShrubStemsMesh` with it for its twigs. `options.detail` (default 2, 3,120 triangles) draws fewer,
 * larger leaves at 1 (1,056) and 0 (288), in the same bounding box. A leaf has one winding: draw it double sided.
 * @throws RangeError when `options.detail` is not 0, 1 or 2.
 */
export function generateTundraShrubMesh(options?: MeshDetailOptions): GeometryData {
  const count = TUNDRA_LEAVES[resolveDetail(options)],
    long = 0.035 * Math.sqrt(TUNDRA_LEAVES[2] / count),
    // Lit from well under the ground, so a flat mat shades as mostly facing the sky.
    lobes = TUNDRA_LOBES.map((lobe) => shrubLeaves(count, lobe, long, 0.6));
  fitToHull(lobes, FULL_HULLS.tundra);
  const leaves = mergeGeometries(lobes);
  windToNormals(leaves);
  return computeTangents(leaves);
}

/**
 * The twigs inside `generateTundraShrubMesh`'s leaves, in its coordinates, for a bark material. `options.detail`
 * (default 2, 576 triangles) draws fewer, thicker twigs at 1 (360) and 0 (216).
 * @throws RangeError when `options.detail` is not 0, 1 or 2.
 */
export function generateTundraShrubStemsMesh(options?: MeshDetailOptions): GeometryData {
  const detail = resolveDetail(options);
  return computeTangents(shrubStems(TUNDRA_LOBES, TUNDRA_TWIGS[detail], [0.018, 0.014, 0.01][detail]));
}
