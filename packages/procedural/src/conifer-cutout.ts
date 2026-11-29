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
/** The spray's edge as every ring's mesh draws it: inside both rings' chords. */
export const sprayEdge = (t: number): number => Math.min(chord(t, 3), chord(t, 4), sprayProfile(t));

/** The whorl's hub: nearer the stem than this the spray is whole, so a whorl's sprays still meet round it. */
const HUB = 0.14;

const hash = (n: number) => {
  const v = Math.sin(n * 12.9898 + 4.1414) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * Whether the spray holds needles at `t` along it (0 the stem, 1 the tip) and `p` across it flat (0 and 1 the two edges
 * where the spray is widest, 0.5 its axis).
 */
export function sprayCovers(t: number, p: number): boolean {
  if (t <= HUB) return true;
  const y = (2 * p - 1) * HALF,
    side = y < 0 ? 0 : 1,
    ay = Math.abs(y),
    outline = sprayEdge(t) * HALF;
  if (ay <= AXIS) return true;
  for (let k = 0; ; k++) {
    // The two ranks alternate: half a spacing apart.
    const start = 0.06 + (k + side / 2) * SPACING;
    if (start > t) return false;
    const dx = t - start,
      along = dx * COS + ay * SIN,
      off = Math.abs(ay * COS - dx * SIN),
      // Nearer the tip the shoot is younger and narrower.
      reach = REACH * (1 - 0.45 * Math.min(1, along / 0.4));
    // Each shoot ends between 0.7 and 0.97 of the way to the edge, so the spray's side is ragged.
    if (off > reach || ay > (0.7 + 0.27 * hash(2 * k + side)) * outline) continue;
    if (off <= CORE) return true;
    const phase = (along - SWEEP * off) / STROKE;
    if (phase - Math.floor(phase) < FILL) return true;
  }
}

/**
 * A mesh vertex's place across the flat cut-out, from its mesh uv (`along` the spray, `across` its local width). Linear
 * in the vertex's own offset from the axis, so the pattern lies flat on the spray down to its tip; mapped by local
 * width instead, the rows closing to the tip's one point sheared it.
 */
export const sprayAcross = (along: number, across: number): number => 0.5 + (across - 0.5) * sprayProfile(along);

const images = new Map<string, Uint8Array>();
/**
 * The cut-out's alpha, `width` across by `rows` along (texel (x, y) at across x / (width - 1), along y / (rows - 1)):
 * the share of 4 x 4 samples of each texel that hold needles. One image serves every species; built once a size.
 */
export function sprayImage(width: number, rows: number): Uint8Array {
  const key = `${width} ${rows}`;
  let alpha = images.get(key);
  if (alpha) return alpha;
  alpha = new Uint8Array(width * rows);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const along = (y + (j + 0.5) / 4 - 0.5) / (rows - 1),
            across = (x + (i + 0.5) / 4 - 0.5) / (width - 1);
          if (sprayCovers(Math.min(1, Math.max(0, along)), Math.min(1, Math.max(0, across)))) n++;
        }
      alpha[y * width + x] = Math.round((255 * n) / 16);
    }
  images.set(key, alpha);
  return alpha;
}
