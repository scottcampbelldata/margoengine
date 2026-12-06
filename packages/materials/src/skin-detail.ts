// Skin microstructure: the relief a close-up of real skin shows under a raking light, baked once into tileable maps for
// a PbrMaterial with skin() (normalMap, metalRoughnessMap, map). Skin's surface is a network of furrows. The primary
// lines, the widest and deepest and the only ones the naked eye sees, are 30 to 100 micrometres deep; the secondary
// lines between them are 5 to 40 micrometres deep and narrower; with age the primary lines deepen and the secondary
// ones thin out (the skin microrelief review in PMC4337418, "Skin microrelief: definitions and measurements"). The
// furrows bound polygonal plateaus and stretch along the skin's tension lines, so the polygons are longer one way
// (Graham, Tunwattanapong, Busch, Yu, Jones, Debevec and Ghosh, "Measurement-Based Synthesis of Facial
// Microgeometry", Eurographics 2013, whose measured patches at 10 micrometres show both scales and the stretch;
// Nagano, Fyffe, Alexander, Barbic, Li, Ghosh and Debevec, "Skin Microstructure Deformation with Displacement Map
// Convolution", SIGGRAPH 2015, on the stretch along tension). Facial pores open where furrows meet; their density on
// the face is tens to a few hundred per square centimetre, varying by region and by the size threshold counted
// (Flament, Francois, Qiu, Ye, Hanaya, Batisse, Cointereau-Chardon, Seixas, Dal Belo, Bazin, "Facial skin pores: a
// multiethnic study", Clinical, Cosmetic and Investigational Dermatology 8, 2015: about 10 to 90 per square centimetre
// above 250 micrometres on cheeks; smaller openings are more). The primary furrows are three families of long,
// wandering lines of integer frequency over the tile, crossing into rhombi and triangles and broken into runs; the
// secondary furrows are the edges of a periodic Voronoi diagram (Worley, "A Cellular Texture Basis Function",
// SIGGRAPH 1996), F2 - F1 wrapped on a torus, so the whole tile repeats without seams. Colour varies at a millimetre
// and less by blood under the skin (more under pores and furrows, where capillary loops sit close) and in small
// melanin specks; furrows and pores keep a little less light (they see less of the sky). Blotches larger than a few
// millimetres are left to the model's own colours, where they do not repeat with the tile.
import { mipTexture } from './mips.js';
import { boxChain as chain, toSrgb } from './bake.js';
import type { Texture } from './built-material.js';

/** Options of {@link skinDetail} and {@link skinDetailHeights}. Lengths in millimetres unless named otherwise. */
export interface SkinDetailOptions {
  /** Side of the square tile, in scene units (metres at `unitsPerMeter` 1). Default 0.016 (16 mm, wide enough that a face in close-up shows no repeat). */
  size?: number;
  /** Scene units in a metre. Default 1. */
  unitsPerMeter?: number;
  /** Texels along a side, a power of two from 64 to 4096. Default 1024 (about 16 micrometres per texel on 16 mm). */
  resolution?: number;
  /** Spacing of the primary furrows, millimetres, above 0. Default 0.6. */
  lines?: number;
  /** Depth of the primary furrows, millimetres, 0 or more. Default 0.012 (young facial skin round the eyes; measured 0.03 to 0.1 on older and body skin, deeper with age). */
  lineDepth?: number;
  /** Spacing of the secondary furrows, millimetres, above 0. Default 0.15. */
  fineLines?: number;
  /** Depth of the secondary furrows, millimetres, 0 or more. Default 0.006 (measured 0.005 to 0.04). */
  fineDepth?: number;
  /**
   * Height of the skin's mesostructure, millimetres, 0 or more: the soft cobbles between the primary furrows and the
   * follicles' shallow funnels, about 0.2 to 0.5 millimetres across, which are what a photograph of a face at arm's
   * length still resolves when the finer lines have blurred away. Default 0.018.
   */
  relief?: number;
  /** Pores per square millimetre, 0 or more. Default 1.5 (150 per square centimetre). */
  pores?: number;
  /** Smallest and largest pore opening radius, millimetres. Default [0.04, 0.12] (the funnel a photograph shows, wider than the duct itself). */
  poreRadius?: readonly [number, number];
  /** Depth of a pore, millimetres, 0 or more. Default 0.07. */
  poreDepth?: number;
  /** Direction the plateaus stretch along (the tension line), radians from the tile's u axis. Default 0. */
  direction?: number;
  /** How much longer the plateaus are along `direction` than across it, 1 or more. Default 1.3. */
  stretch?: number;
  /** Share by which colour varies with blood and melanin, 0 to 0.5. Default 0.16. */
  mottle?: number;
  /** Share of light a furrow's floor and a pore keep less, 0 to 0.5. Default 0.1. */
  cavity?: number;
  /** Roughness multiplier inside furrows and pores over the plateaus', 1 or more. Default 1.3. */
  cavityRoughness?: number;
  /** Seed of the layout, an integer. Default 1. */
  seed?: number;
}

/** The heights {@link skinDetailHeights} bakes: millimetres per texel, row-major, row 0 at v = 0. */
export interface SkinDetailHeights {
  resolution: number;
  /** Millimetres a texel spans. */
  texel: number;
  /** Height in millimetres, 0 the plateau top, negative into furrows and pores. */
  heights: Float32Array;
  /** 0 on plateaus, toward 1 in furrows and pores. */
  cavity: Float32Array;
  /** Linear colour multiplier per texel, rgb. */
  color: Float32Array;
}

/** The maps {@link skinDetail} makes. Put the tile's UVs at `size` scene units per 1 (repeat wrapping is set). */
export interface SkinDetail {
  /** Tangent-space normal map (linear). */
  normalMap: Texture;
  /** glTF metal-roughness map: green multiplies the material's roughness, blue (metalness) 0. */
  roughnessMap: Texture;
  /** Colour multiplier (sRGB), averaging about 1: multiplies the material's colour. */
  colorMap: Texture;
  /** Side of the tile in scene units. */
  size: number;
  dispose(): void;
}

const mulberry = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const finite = (v: unknown, low: number, high: number, label: string, open = false) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || (open ? v <= low : v < low) || v > high)
    throw new RangeError(`skinDetail ${label} must be ${open ? 'above' : 'at least'} ${low} and at most ${high}`);
  return v;
};

// A periodic Voronoi layer: one jittered point per cell of an n x n grid over the unit torus, in a frame stretched by
// `stretch` along `direction`. Returns F1 and F2 (in millimetres) for a point given in tile millimetres.
function voronoi(n: number, tile: number, random: () => number, direction: number, stretch: number) {
  const px = new Float64Array(n * n),
    py = new Float64Array(n * n);
  for (let k = 0; k < n * n; k++) {
    px[k] = ((k % n) + 0.15 + 0.7 * random()) / n;
    py[k] = (Math.floor(k / n) + 0.15 + 0.7 * random()) / n;
  }
  const c = Math.cos(direction),
    s = Math.sin(direction),
    along = Math.sqrt(stretch),
    across = 1 / along;
  const out = [0, 0];
  return (x: number, y: number) => {
    // x, y in [0, 1) tile coordinates.
    const cx = Math.floor(x * n),
      cy = Math.floor(y * n);
    let f1 = Infinity,
      f2 = Infinity;
    for (let j = -2; j <= 2; j++)
      for (let i = -2; i <= 2; i++) {
        const gx = cx + i,
          gy = cy + j,
          wx = ((gx % n) + n) % n,
          wy = ((gy % n) + n) % n,
          k = wy * n + wx,
          dx = (px[k] + (gx - wx) / n - x) * tile,
          dy = (py[k] + (gy - wy) / n - y) * tile,
          u = (dx * c + dy * s) / along,
          v = (-dx * s + dy * c) / across,
          d = Math.sqrt(u * u + v * v);
        if (d < f1) {
          f2 = f1;
          f1 = d;
        } else if (d < f2) f2 = d;
      }
    out[0] = f1;
    out[1] = f2;
    return out;
  };
}

// Periodic value noise on the unit torus, smooth (quintic), period n cells.
function valueNoise(n: number, random: () => number) {
  const lattice = Float64Array.from({ length: n * n }, random);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number) => {
    const fx = x * n,
      fy = y * n,
      x0 = Math.floor(fx),
      y0 = Math.floor(fy),
      tx = fade(fx - x0),
      ty = fade(fy - y0),
      at = (i: number, j: number) => lattice[((((y0 + j) % n) + n) % n) * n + ((((x0 + i) % n) + n) % n)],
      a = at(0, 0) + (at(1, 0) - at(0, 0)) * tx,
      b = at(0, 1) + (at(1, 1) - at(0, 1)) * tx;
    return a + (b - a) * ty;
  };
}

/** The relief, cavity and colour {@link skinDetail} bakes, on the CPU, for tests and custom maps. */
export function skinDetailHeights(options: SkinDetailOptions = {}): SkinDetailHeights {
  const {
    size = 0.016,
    unitsPerMeter = 1,
    resolution = 1024,
    lines = 0.6,
    lineDepth = 0.012,
    fineLines = 0.15,
    fineDepth = 0.006,
    relief = 0.018,
    pores = 1.5,
    poreRadius = [0.04, 0.12],
    poreDepth = 0.07,
    direction = 0,
    stretch = 1.3,
    mottle = 0.16,
    cavity = 0.1,
    seed = 1,
  } = options;
  finite(size, 0, Number.MAX_VALUE, 'size', true);
  finite(unitsPerMeter, 0, Number.MAX_VALUE, 'unitsPerMeter', true);
  if (!Number.isInteger(resolution) || resolution < 64 || resolution > 4096 || resolution & (resolution - 1))
    throw new RangeError('skinDetail resolution must be a power of two from 64 to 4096');
  finite(lines, 0, 100, 'lines', true);
  finite(fineLines, 0, 100, 'fineLines', true);
  finite(lineDepth, 0, 10, 'lineDepth');
  finite(fineDepth, 0, 10, 'fineDepth');
  finite(relief, 0, 10, 'relief');
  finite(pores, 0, 1000, 'pores');
  finite(poreDepth, 0, 10, 'poreDepth');
  finite(direction, -1e3, 1e3, 'direction');
  finite(stretch, 1, 10, 'stretch');
  finite(mottle, 0, 0.5, 'mottle');
  finite(cavity, 0, 0.5, 'cavity');
  if (
    !Array.isArray(poreRadius) ||
    poreRadius.length !== 2 ||
    !(poreRadius[0] > 0) ||
    !(poreRadius[1] >= poreRadius[0])
  )
    throw new RangeError('skinDetail poreRadius must be [smallest, largest] millimetres, above 0, smallest first');
  if (!Number.isInteger(seed)) throw new TypeError('skinDetail seed must be an integer');
  const tile = (size * 1000) / unitsPerMeter,
    n = resolution,
    texel = tile / n,
    random = mulberry(seed * 7919 + 13),
    cellsOf = (spacing: number) => Math.max(2, Math.round(tile / spacing)),
    secondary = voronoi(cellsOf(fineLines), tile, random, direction + 0.6, Math.sqrt(stretch)),
    // Blood under the skin at a millimetre and less: the larger blotches belong to the face (they must not repeat with
    // the tile), so a model's own colours carry them.
    blood = valueNoise(Math.max(2, Math.round(tile / 1.2)), random),
    blood2 = valueNoise(Math.max(2, Math.round(tile / 0.45)), random),
    cobble = valueNoise(Math.max(2, Math.round(tile / 0.38)), random),
    cobble2 = valueNoise(Math.max(2, Math.round(tile / 0.17)), random),
    tone = valueNoise(Math.max(2, Math.round(tile / 0.35)), random),
    heights = new Float32Array(n * n),
    cave = new Float32Array(n * n),
    color = new Float32Array(n * n * 3),
    // A furrow's half-width follows its depth: a shallow V whose walls slope about 10 to 15 degrees once the epidermis'
    // translucency has softened it (what a photograph of the surface shows, not a profilometer's trace).
    wide = Math.max(lineDepth * 4.5, texel * 1.5),
    fine = Math.max(fineDepth * 2.5, texel * 1.2);
  // The primary furrows: three families of long, gently wandering lines that cross into rhombi and triangles, the main
  // family along the tension line, the others at about 60 and 120 degrees to it, each broken into runs. Each family is a
  // wave of integer frequency over the tile so it repeats without a seam.
  const families = [
    [direction, lines, 0.5],
    [direction + 1.05, lines * 1.15, 0.45],
    [direction - 1.1, lines * 1.35, 0.4],
  ].map(([angle, spacing, weight]) => {
    const along = tile / spacing,
      a = Math.round(Math.cos(angle + Math.PI / 2) * along),
      b = Math.round(Math.sin(angle + Math.PI / 2) * along),
      period = tile / Math.max(1, Math.hypot(a, b));
    return {
      a,
      b,
      period,
      weight: weight * (angle === direction ? 1 : 1 / Math.sqrt(stretch)),
      warp: valueNoise(Math.max(2, Math.round(tile / 2.2)), random),
      warp2: valueNoise(Math.max(2, Math.round(tile / 0.7)), random),
      runs: valueNoise(Math.max(2, Math.round(tile / 1.3)), random),
    };
  });
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) {
      const x = (col + 0.5) / n,
        y = (row + 0.5) / n;
      let groove1 = 0,
        near = Infinity;
      for (const f of families) {
        const w = f.a * x + f.b * y + 1.1 * (f.warp(x, y) - 0.5) + 0.35 * (f.warp2(x, y) - 0.5),
          d = Math.abs(w - Math.round(w)) * f.period,
          present = f.weight * Math.min(1, Math.max(0, (f.runs(x, y) - 0.42) / 0.25));
        groove1 = Math.max(groove1, present * Math.exp(-((d / wide) ** 2)));
        near = Math.min(near, d / f.period);
      }
      const dome = Math.min(1, near * 2);
      const [b1, b2] = secondary(x, y),
        e2 = (b2 - b1) * 0.5,
        groove2 = Math.exp(-((e2 / fine) ** 2)),
        // Secondary furrows fade where a primary furrow already cuts.
        depthScale = 0.75 + 0.5 * tone(x, y),
        h =
          -lineDepth * depthScale * groove1 -
          fineDepth * groove2 * (1 - 0.7 * groove1) +
          lineDepth * 0.15 * Math.sqrt(dome) +
          relief * ((cobble(x, y) - 0.5) * 1.4 + (cobble2(x, y) - 0.5) * 0.6) * (1 - 0.6 * groove1);
      const k = row * n + col;
      heights[k] = h;
      cave[k] = Math.min(1, groove1 * 0.9 + groove2 * 0.35);
    }
  // Pores: openings with a smooth bowl and a slight raised rim, at random spots drawn toward furrow crossings.
  const count = Math.round(pores * tile * tile);
  for (let p = 0; p < count; p++) {
    // Of four candidate spots, the deepest (most furrowed) wins: pores sit where lines meet.
    let best = -1,
      bx = 0,
      by = 0;
    for (let t = 0; t < 4; t++) {
      const cx = random(),
        cy = random(),
        k = Math.min(n - 1, Math.floor(cy * n)) * n + Math.min(n - 1, Math.floor(cx * n));
      if (cave[k] > best) {
        best = cave[k];
        bx = cx;
        by = cy;
      }
    }
    const r = poreRadius[0] + (poreRadius[1] - poreRadius[0]) * random() ** 1.5,
      depth = poreDepth * (0.6 + 0.8 * random()) * (r / poreRadius[1]) ** 0.5,
      reach = Math.ceil((r * 1.8) / texel);
    const ox = bx * n,
      oy = by * n;
    for (let j = -reach; j <= reach; j++)
      for (let i = -reach; i <= reach; i++) {
        const col = (((Math.floor(ox) + i) % n) + n) % n,
          row = (((Math.floor(oy) + j) % n) + n) % n,
          dx = (Math.floor(ox) + i + 0.5 - ox) * texel,
          dy = (Math.floor(oy) + j + 0.5 - oy) * texel,
          q = Math.sqrt(dx * dx + dy * dy) / r;
        if (q >= 1.8) continue;
        const k = row * n + col,
          bowl = q < 1 ? (1 - q * q) ** 2 : 0,
          rim = q >= 0.8 ? Math.exp(-(((q - 1.15) / 0.25) ** 2)) * 0.12 : 0;
        heights[k] += -depth * bowl + depth * rim;
        cave[k] = Math.max(cave[k], bowl);
      }
  }
  // Colour: blood under the skin (redder, darker blotches a few millimetres across), small melanin specks, and the
  // cavities' lost light.
  const specks = Math.round(0.12 * tile * tile),
    melanin = new Float32Array(n * n);
  for (let p = 0; p < specks; p++) {
    const cx = random() * n,
      cy = random() * n,
      r = (0.03 + 0.1 * random() ** 2) / texel,
      strength = 0.3 + 0.7 * random(),
      reach = Math.ceil(r * 2);
    for (let j = -reach; j <= reach; j++)
      for (let i = -reach; i <= reach; i++) {
        const col = (((Math.floor(cx) + i) % n) + n) % n,
          row = (((Math.floor(cy) + j) % n) + n) % n,
          q = Math.hypot(Math.floor(cx) + i + 0.5 - cx, Math.floor(cy) + j + 0.5 - cy) / r;
        melanin[row * n + col] = Math.max(melanin[row * n + col], strength * Math.exp(-q * q * 2));
      }
  }
  let sum = [0, 0, 0];
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) {
      const x = (col + 0.5) / n,
        y = (row + 0.5) / n,
        k = row * n + col,
        // Pores and furrows hold a little more blood colour: the capillary loops sit close under them.
        b = (blood(x, y) - 0.5) * 1.1 + (blood2(x, y) - 0.5) * 0.6 + 0.35 * cave[k],
        m = melanin[k],
        dark = 1 - cavity * cave[k];
      // Blood moves red against green and blue (haemoglobin absorbs green and blue most); melanin darkens all, blue most.
      const r = (1 + mottle * 0.35 * b) * (1 - mottle * 1.2 * m),
        g = (1 - mottle * 0.9 * b) * (1 - mottle * 1.7 * m),
        bl = (1 - mottle * 0.8 * b) * (1 - mottle * 2.2 * m);
      color[k * 3] = r * dark;
      color[k * 3 + 1] = g * dark;
      color[k * 3 + 2] = bl * dark;
      sum[0] += color[k * 3];
      sum[1] += color[k * 3 + 1];
      sum[2] += color[k * 3 + 2];
    }
  // Keep the average 1, so the material's colour stays the skin's measured colour.
  sum = sum.map((s) => s / (n * n));
  for (let k = 0; k < n * n; k++) for (let c = 0; c < 3; c++) color[k * 3 + c] /= sum[c];
  return { resolution: n, texel, heights, cavity: cave, color };
}

/**
 * Tileable skin microstructure maps for a PbrMaterial with `skin()`: furrows, plateaus and pores as a normal map, their
 * rougher floors as a roughness map, and blood and melanin as a colour multiplier. Set the mesh's UVs at `size` scene
 * units per 1 and repeat. Each mip level of the normal map averages the level above's normals and renormalises, so
 * distant skin turns smooth as the relief falls below a texel instead of shimmering.
 * @example
 * const detail = skinDetail({ pores: 0.8, stretch: 1.8, direction: Math.PI / 2 });
 * const face = new PbrMaterial({ color: [...skinColor(), 1], roughness: skinRoughness.eyes, normalMap: detail.normalMap,
 *   metalRoughnessMap: detail.roughnessMap, map: detail.colorMap, features: [skin()] });
 */
export function skinDetail(options: SkinDetailOptions = {}): SkinDetail {
  const { cavityRoughness = 1.3, size = 0.016 } = options;
  finite(cavityRoughness, 1, 4, 'cavityRoughness');
  const { resolution: n, texel, heights, cavity, color } = skinDetailHeights(options);
  // Slopes by central differences on the torus, in millimetres per millimetre.
  const normals = new Float32Array(n * n * 3);
  for (let row = 0; row < n; row++)
    for (let col = 0; col < n; col++) {
      const h = (c: number, r: number) => heights[((r + n) % n) * n + ((c + n) % n)],
        dx = (h(col + 1, row) - h(col - 1, row)) / (2 * texel),
        dy = (h(col, row + 1) - h(col, row - 1)) / (2 * texel),
        l = Math.sqrt(dx * dx + dy * dy + 1),
        k = (row * n + col) * 3;
      normals[k] = -dx / l;
      normals[k + 1] = -dy / l;
      normals[k + 2] = 1 / l;
    }
  const repeat = { wrapS: 'repeat', wrapT: 'repeat', minFilter: 'linear', magFilter: 'linear', anisotropy: 8 } as const;
  const normalMap = mipTexture(
      chain(n, 3, normals, (v) => {
        const l = Math.hypot(v[0], v[1], v[2]) || 1;
        return [(v[0] / l) * 0.5 + 0.5, (v[1] / l) * 0.5 + 0.5, (v[2] / l) * 0.5 + 0.5, 1];
      }),
      { ...repeat, colorSpace: 'linear' },
    ),
    // Roughness rises in furrows and pores, and the plateaus sit a little under 1 so the average stays the material's.
    rough = Float32Array.from(cavity, (c) => 1 + (cavityRoughness - 1) * c),
    mean = rough.reduce((a, b) => a + b, 0) / rough.length,
    roughnessMap = mipTexture(
      chain(n, 1, rough, (v) => [0, Math.min(1, v[0] / mean / 1.6), 0, 1]),
      { ...repeat, colorSpace: 'linear' },
    ),
    colorMap = mipTexture(
      chain(n, 3, color, (v) => [toSrgb(v[0] / 1.25), toSrgb(v[1] / 1.25), toSrgb(v[2] / 1.25), 1]),
      { ...repeat, colorSpace: 'srgb' },
    );
  return {
    normalMap,
    roughnessMap,
    colorMap,
    size,
    dispose() {
      normalMap.dispose();
      roughnessMap.dispose();
      colorMap.dispose();
    },
  };
}

/**
 * The material factors that undo {@link skinDetail}'s map ranges: the colour map holds colour / 1.25 (so a slightly
 * bright texel still fits a byte) and the roughness map roughness / 1.6. Multiply the material's colour by `color` and
 * its roughness by `roughness` (capped at 1).
 */
export const skinDetailScale = { color: 1.25, roughness: 1.6 } as const;
