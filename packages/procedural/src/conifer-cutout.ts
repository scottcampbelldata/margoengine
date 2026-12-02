// The needle-shoot cut-out a conifer spray draws (KB-PROCEDURAL-SPRAYBLADES1). A spray's triangles are its outline; drawn
// solid, a branch several metres long beside the camera is a huge flat triangle. The cut-out is the same branch as it
// stands: a twig axis, lateral shoots leaving it forward on both sides in two ranks (Weber and Penn 1995, "Creation and
// rendering of realistic trees", SIGGRAPH, https://doi.org/10.1145/218380.218427; the same layout as the placed
// spruce's geometric shoots, foliage.ts), each a band of needle strokes about its own twig, with the sky between the
// strokes and between the shoots. A shoot's silhouette covers only part of its outline (Stenberg 1996; Smolander and
// Stenberg 2003, "A method to account for shoot scale clumping in coniferous canopy reflectance models", Remote Sensing
// of Environment 88(4), https://doi.org/10.1016/j.rse.2003.06.003). One alpha image serves every spray: a coverage
// drawn by a binary test per fragment, kept through the mips by Scatter (Castaño 2010, "Computing alpha mipmaps").

/** The cupped band's half width at `t` along a branch (0 the stem, 1 the tip) over its widest: the spray's outline. */
export const sprayProfile = (t: number): number =>
  Math.sin(Math.PI * Math.min(1, 0.15 + 0.85 * (Math.max(0, t - 0.12) / 0.88))) ** 0.7 * Math.min(1, 0.3 + 2 * t);

// Lengths in branch lengths. The widest half width of a spray over its length (0.34 x the species' fill, here the middle
// species'); the twig axis' half width; the lateral shoots' spacing along the axis (each rank), their angle forward of
// it, their needles' reach to a side at the base, the solid core about their twig; the needle strokes' spacing along a
// shoot, the share of it a stroke fills and how far a stroke sweeps back per unit out from the twig.
const HALF = 0.34,
  AXIS = 0.012,
  SPACING = 0.09,
  ANGLE = (52 * Math.PI) / 180,
  COS = Math.cos(ANGLE),
  SIN = Math.sin(ANGLE),
  REACH = 0.034,
  CORE = 0.009,
  STROKE = 0.022,
  FILL = 0.62,
  SWEEP = 0.7;

// A spray's mesh is rows of vertices on its outline at t = 0.12 + 0.88 i / rows (4 rows near, 3 middle), straight
// between them, so its edge is the chord, inside the curved outline where it bulges. The shoots end inside both rings'
// chords: reaching the edge, they were cut off along it and the spray's side showed as one straight line.
const chord = (t: number, rows: number): number => {
  const f = Math.min(rows - 1e-9, Math.max(0, ((t - 0.12) / 0.88) * rows)),
    i = Math.floor(f),
    a = sprayProfile(0.12 + (0.88 * i) / rows),
    b = sprayProfile(0.12 + (0.88 * (i + 1)) / rows);
  return a + (b - a) * (f - i);
};
/** The whorl's hub: nearer the stem than this the spray is whole, so a whorl's sprays still meet round it. */
const HUB = 0.14;

// The near ring's fronds are one triangle each (KB-PROCEDURAL-SHOOTSCALE1): the widest half width across at the hub's
// end, a point at the tip, so a frond tapers from its base as a branch's lateral shoot system does (its oldest laterals
// at the base the longest). The triangle's chord, over the widest half width.
const frond = (t: number): number => Math.max(0, Math.min(1, (1 - t) / (1 - HUB)));

/** The spray's edge as every ring's mesh draws it: inside both rings' chords and the near ring's frond triangle. */
export const sprayEdge = (t: number): number => Math.min(chord(t, 3), chord(t, 4), frond(t), sprayProfile(t));

/** Where along the cut-out a frond's kite starts: the hub's end, nearer the stem than which the cut-out is whole. */
export const FROND_BASE = HUB;
/** The cut-out's widest half width in branch lengths: a frond `L` long is `SPRAY_HALF L` wide each side. */
export const SPRAY_HALF = HALF;

// The repeating tile (KB-PROCEDURAL-SHOOTSCALE3): two shoot spacings along from 0.2 (past the hub, and past where the
// earliest shoots start, so every shoot that reaches it is one spacing behind another that does) and 0.1 branch
// lengths each side of the twig axis (inside 0.7 of the outline there, where no shoot ends at density 0.8 or more).
const TILE_START = 0.2,
  TILE_HALF = 0.1;
/**
 * A part of the cut-out that repeats without a seam along it (KB-PROCEDURAL-SHOOTSCALE3), [across0, along0, across1,
 * along1] in the cut-out's fractions: two shoot spacings of the twig axis and its two ranks of shoots, all inside the
 * outline and past the hub. Repeated across, each copy's shoots meet the next copy's, so a bough drawn in copies of it
 * shows needles and the sky between shoots throughout, with no empty corners and no solid hub rows. Its middle across
 * is the twig axis, needles at every density.
 */
export const SPRAY_TILE: readonly [number, number, number, number] = [
  0.5 - TILE_HALF / (2 * HALF),
  TILE_START,
  0.5 + TILE_HALF / (2 * HALF),
  TILE_START + 2 * SPACING,
];
/** {@link SPRAY_TILE}'s size in branch lengths of the cut-out: across, along. */
export const SPRAY_TILE_SIZE: readonly [number, number] = [2 * TILE_HALF, 2 * SPACING];

/**
 * The needles' reach to a side at a shoot's base, in branch lengths of the cut-out, at shoot `density`: a frond whose
 * needles reach `n` metres is `n / sprayNeedleReach(density)` long (KB-PROCEDURAL-SHOOTSCALE1).
 */
export const sprayNeedleReach = (density: number): number => REACH * density;

const hash = (n: number) => {
  const v = Math.sin(n * 12.9898 + 4.1414) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * The shoot density at which the spray first holds needles at `t` along it (0 the stem, 1 the tip) and `p` across it flat
 * (0 and 1 the two edges where the spray is widest, 0.5 its axis): 0 on the hub and the twig axis, Infinity outside the
 * outline. At density d a shoot reaches d times its needles' reach to a side and its solid core, its strokes fill d times
 * their share, and it ends d times as far towards the edge (at most at the edge), so the drawn set only grows with d; at
 * d = 1 it is the layout drawn before densities were derived (KB-PROCEDURAL-CROWNGAP1).
 */
export function sprayThreshold(t: number, p: number): number {
  if (t <= HUB) return 0;
  const y = (2 * p - 1) * HALF,
    side = y < 0 ? 0 : 1,
    ay = Math.abs(y),
    outline = sprayEdge(t) * HALF;
  if (ay <= AXIS) return 0;
  if (ay > outline) return Infinity;
  let best = Infinity;
  for (let k = 0; ; k++) {
    // The two ranks alternate: half a spacing apart.
    const start = 0.06 + (k + side / 2) * SPACING;
    if (start > t) return best;
    const dx = t - start,
      along = dx * COS + ay * SIN,
      off = Math.abs(ay * COS - dx * SIN),
      // Nearer the tip the shoot is younger and narrower.
      reach = REACH * (1 - 0.45 * Math.min(1, along / 0.4)),
      // Each shoot ends between 0.7 and 0.97 of the way to the edge at density 1, so the spray's side is ragged.
      end = ay / ((0.7 + 0.27 * hash(2 * k + side)) * outline),
      phase = (along - SWEEP * off) / STROKE,
      stroke = Math.min(off / CORE, (phase - Math.floor(phase)) / FILL);
    best = Math.min(best, Math.max(off / reach, end, stroke));
  }
}

// The mean of a shoot's taper (its needles' reach over the reach at its base) along the shoot axes the cut-out draws at
// a density, each shoot walked from its twig to where it ends (`end` above, at most the outline) in steps of 1/400.
function shootTaper(density: number): number {
  let sum = 0,
    length = 0;
  for (let side = 0; side < 2; side++)
    for (let k = 0; ; k++) {
      const start = 0.06 + (k + side / 2) * SPACING;
      if (start > 1) break;
      const reachOut = 0.7 + 0.27 * hash(2 * k + side);
      for (let s = 0.5 / 400; ; s += 1 / 400) {
        const t = start + s * COS,
          ay = s * SIN;
        if (t > 1 || ay > Math.min(1, density * reachOut) * sprayEdge(t) * HALF) break;
        if (t <= HUB) continue;
        sum += 1 - 0.45 * Math.min(1, s / 0.4);
        length++;
      }
    }
  return length ? sum / length : 1;
}

/**
 * The cut-out's shoots at shoot `density` as straight segments in branch lengths, `[t0, y0, t1, y1]` (t along, y across
 * from the twig axis, + the side the cut-out draws at across 1): the twig axis first, then every lateral from the axis
 * to where it ends, as `sprayThreshold` draws them. A hero twig (`conifer-hero`) stands its needles on the same shoots.
 */
export function sprayShoots(density = 1): [number, number, number, number][] {
  const out: [number, number, number, number][] = [[0, 0, 1, 0]];
  for (let side = 0; side < 2; side++)
    for (let k = 0; ; k++) {
      const start = 0.06 + (k + side / 2) * SPACING;
      if (start > 1) break;
      const reachOut = 0.7 + 0.27 * hash(2 * k + side);
      let end = 0;
      for (let s = 0.5 / 400; ; s += 1 / 400) {
        const t = start + s * COS,
          ay = s * SIN;
        if (t > 1 || ay > Math.min(1, density * reachOut) * sprayEdge(t) * HALF) break;
        end = s;
      }
      if (end > 0) out.push([start, 0, start + end * COS, (side ? 1 : -1) * end * SIN]);
    }
  return out;
}

/**
 * The sky between neighbouring shoots of one rank at shoot `density`, across them, in branch lengths of the cut-out: the
 * shoots' spacing across their own direction less a shoot's width (2 x its needles' reach x density x its mean taper).
 * Below 0 the shoots overlap. A conifer's shoots show as shoots while this gap holds a pixel (KB-PROCEDURAL-CROWNGAP1).
 */
export function sprayShootGap(density: number): number {
  return SPACING * SIN - 2 * REACH * density * shootTaper(density);
}

/**
 * The metres a cut-out branch length spans across a shoot on a spray `length` long whose widest half width is `half`:
 * the cut-out maps a branch length along to `length` and across to `half` over its own widest half width, so a strip
 * across the shoots (normal (-sin a, cos a) in the cut-out, a the shoots' angle off the twig) is 1 / |(-sin a / length,
 * cos a x HALF / half)| metres wide per branch length.
 */
export function sprayShootScale(length: number, half: number): number {
  return 1 / Math.hypot(SIN / length, (COS * HALF) / half);
}

/**
 * The most shoot density the cut-out `width` texels across by `rows` along draws with sky between its shoots: the density
 * at which the gap between neighbouring shoots ({@link sprayShootGap}) narrows to one texel's extent across it (a texel
 * a / (width - 1) across and 1 / (rows - 1) along, a = the spray's widest width, extends sin x along + cos x across
 * over the shoots' normal), so no texel lies wholly in the sky between them. Denser shoots close the gaps into a filled
 * leaf (KB-PROCEDURAL-CROWNGAP1).
 */
export function sprayDensityCap(width: number, rows: number): number {
  const texel = SIN / (rows - 1) + (COS * 2 * HALF) / (width - 1);
  let d = 1;
  // A fixed point: the drawn shoots lengthen with the density, which moves their mean taper a little.
  for (let i = 0; i < 4; i++) d = (SPACING * SIN - texel) / (2 * REACH * shootTaper(d));
  return d;
}

/** Whether the spray holds needles at `t` along it and `p` across it at shoot density 1. */
export const sprayCovers = (t: number, p: number): boolean => sprayThreshold(t, p) <= 1;

/**
 * A mesh vertex's place across the flat cut-out, from its mesh uv (`along` the spray, `across` its local width). Linear
 * in the vertex's own offset from the axis, so the pattern lies flat on the spray down to its tip; mapped by local
 * width instead, the rows closing to the tip's one point sheared it.
 */
export const sprayAcross = (along: number, across: number): number => 0.5 + (across - 0.5) * sprayProfile(along);

const fields = new Map<string, Float32Array>();
/**
 * Every texel's 4 x 4 sample densities (`sprayThreshold`), `width` across by `rows` along, sorted within the texel: the
 * field every density's image is read from. Built once a size.
 */
function sprayField(width: number, rows: number): Float32Array {
  const key = `${width} ${rows}`;
  let field = fields.get(key);
  if (field) return field;
  field = new Float32Array(width * rows * 16);
  const one = new Float32Array(16);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < width; x++) {
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const along = (y + (j + 0.5) / 4 - 0.5) / (rows - 1),
            across = (x + (i + 0.5) / 4 - 0.5) / (width - 1);
          one[j * 4 + i] = sprayThreshold(Math.min(1, Math.max(0, along)), Math.min(1, Math.max(0, across)));
        }
      one.sort();
      field.set(one, (y * width + x) * 16);
    }
  fields.set(key, field);
  return field;
}

/**
 * The density at which each texel of the cut-out is drawn at the alpha cut (8 of its 16 samples held), `width` across by
 * `rows` along: Infinity where it never is.
 */
export function sprayTexelThresholds(width: number, rows: number): Float32Array {
  const field = sprayField(width, rows),
    out = new Float32Array(width * rows);
  for (let k = 0; k < out.length; k++) out[k] = field[k * 16 + 7];
  return out;
}

const images = new Map<string, Uint8Array>();
/**
 * The cut-out's alpha at shoot `density` (default 1), `width` across by `rows` along (texel (x, y) at across
 * x / (width - 1), along y / (rows - 1)): the share of 4 x 4 samples of each texel that hold needles. One image a size
 * and density.
 */
export function sprayImage(width: number, rows: number, density = 1): Uint8Array {
  const key = `${width} ${rows} ${density}`;
  let alpha = images.get(key);
  if (alpha) return alpha;
  const field = sprayField(width, rows);
  alpha = new Uint8Array(width * rows);
  for (let k = 0; k < alpha.length; k++) {
    let n = 0;
    while (n < 16 && field[k * 16 + n] <= density) n++;
    alpha[k] = Math.round((255 * n) / 16);
  }
  images.set(key, alpha);
  return alpha;
}

/**
 * The cut-out's outline at shoot `density`, `width` across by `rows` along as {@link sprayImage}: 255 in each row from
 * its first texel drawn at the alpha cut to its last, the sky between its shoots filled and the ragged reach of their
 * tips kept, 0 elsewhere (KB-PROCEDURAL-SHOOTSCALE3). A grown bough reads it once over its whole span (scatter
 * `textures.outline`) while its shoots repeat a tile of the cut-out at the near fronds' size inside it.
 */
export function sprayOutline(width: number, rows: number, density = 1): Uint8Array {
  const alpha = sprayImage(width, rows, density),
    out = new Uint8Array(width * rows);
  for (let y = 0; y < rows; y++) {
    let a = -1,
      b = -1;
    for (let x = 0; x < width; x++)
      if (alpha[y * width + x] >= 128) {
        if (a < 0) a = x;
        b = x;
      }
    if (a >= 0) out.fill(255, y * width + a, y * width + b + 1);
  }
  return out;
}
