// Last Train's explainer graphics, made in Margo (AGENTS.md rule 1): the C1 gradient section, C2 gauge and curve radii,
// C3 map of Switzerland, C6 spiral line, C11 protective planting, C13 coal chart, and the house cards (title, chapter
// cards, lower third, the C21 count card, the end card). Shot ids follow the film's shots.md (its
// working files, beside the script). Each graphic is a shot of its own: last-train-graphics.html?shot=<name> renders it from 0 to its length;
// the cards are also an overlay any film page lays over its own picture (houseCards).
//
// The house look: every explainer is a museum model under a low sun. Real survey terrain cast in warm plaster on an ink
// ground, soft sun shadows, lines that draw themselves on, labels set in Source Sans 3 (SIL OFL 1.1, Adobe) that stand
// in the scene and turn to the camera, one restrained palette (HOUSE). Data: swisstopo (swissALTIRegio, swissALTI3D,
// swissBOUNDARIES3D, swiss map vector 1000), the Federal Office of Transport's rail network, OpenStreetMap (ODbL) for
// the Albula alignment; prepared by prepare-last-train-graphics.mjs, credited on the end card and in
// THIRD-PARTY-NOTICES.md.
import { boxGeometry, applyMatrix4, mergeGeometries } from '@margoengine/geometry';
import { Line, Lines } from '@margoengine/lines';
import { Material, Texture, createMesh } from '@margoengine/materials';
import { Text, TextRenderer } from '@margoengine/text';
import { GlyphFieldFont } from '@margoengine/text/outline';
import { legibleStyle, scrimOpacity } from '@margoengine/text/legible';
import { CARTOGRAPHIC_LIGHTS, filterHeights, reliefExaggeration, reliefImage } from '@margoengine/sciviz/contour2d';
import { gridHeightField } from '@margoengine/terrain/height-grid';
import { asset as libraryAsset } from './assets.js';
import { clamp, ease, mix, ramp, rng } from './film.js';
import { CARD_IN, CARD_OUT, cameraPath, cardFade, cardSpan } from './last-train-motion.js';

// ------------------------------------------------------------------------------------------------ the house style
/** The palette (sRGB hex) and type of every Last Train graphic. */
export const HOUSE = Object.freeze({
  ink: '#141a1f', // the ground the models stand on, and the card backgrounds
  plaster: '#ebe4d5', // survey terrain cast as a relief model
  stone: '#7d858a', // land outside the subject (neighbouring countries)
  lake: '#5b7c8f',
  paper: '#f3eee3', // text
  muted: '#a9b2b7', // secondary text, sources
  red: '#c9432b', // the Rhaetian Railway; "too steep"
  slate: '#8fb3cc', // standard gauge, the Gotthard
  gold: '#efb45a', // electric current, highlights, rules
  font: '/site/fonts/SourceSans3-latin.woff2', // Source Sans 3 variable, Latin subset (site/fonts/OFL.txt)
});
/** Credits the end card carries (THIRD-PARTY-NOTICES.md has the full terms). */
export const CREDITS = [
  'Terrain, borders and lakes: Federal Office of Topography swisstopo (swissALTI3D, swissALTIRegio, swissBOUNDARIES3D, swiss map vector 1000)',
  'Rail network: Federal Office of Transport FOT  ·  Albula alignment: © OpenStreetMap contributors (ODbL)',
  'Type: Source Sans 3 by Adobe (SIL Open Font License)',
];
const linear = (hex, k = 1) => {
  const n = parseInt(hex.slice(1), 16);
  return [16, 8, 0].map((s) => (((n >> s) & 255) / 255) ** 2.2 * k);
};
const ROOT = 'last-tram-2/graphics/';
const asset = (path) => libraryAsset(ROOT + path);
// The film's valley lives in the reusable alpine-railway library (served at /asset-library/, beside showcase-films).
const valleyAsset = (path) =>
  new URL(
    'alpine-railway/valley/valley-film/' + path,
    new URL('/asset-library/', globalThis.location?.href ?? 'http://localhost/'),
  ).href;

/** The graphics, each a shot: its length in seconds and the moments the frame report stills. */
export const GRAPHICS = [
  { name: 'c3-map', seconds: 75, probes: [3, 9, 15, 24, 40, 50, 59, 70] },
  { name: 'c1-gradient', seconds: 40, probes: [2, 10, 24, 36] },
  { name: 'c2-gauge', seconds: 34, probes: [6, 12, 24, 32] },
  { name: 'c6-spiral', seconds: 50, probes: [3, 10, 22, 30, 42] },
  { name: 'c11-planting', seconds: 14, probes: [1, 6, 13] },
  { name: 'c13-coal', seconds: 23, probes: [6, 20] },
  { name: 'title', seconds: 6, probes: [4] },
  { name: 'chapter', seconds: 5, probes: [3] },
  { name: 'lower-third', seconds: 5, probes: [3] },
  { name: 'count', seconds: 10, probes: [7] },
  { name: 'end', seconds: 10, probes: [7] },
];
const params = new URLSearchParams(globalThis.location?.search ?? '');
export const GRAPHIC = GRAPHICS.find((g) => g.name === params.get('shot')) ?? GRAPHICS[0];
// ?seconds= plays a graphic longer than its build: its last state holds while the camera keeps drifting.
export const DURATION = Number(params.get('seconds')) || GRAPHIC.seconds;
/** How far each graphic's sun shadows reach (scene units) and how near its camera sees. */
const REACH = {
  'c3-map': [500, 0.5],
  'c1-gradient': [120, 0.1],
  'c2-gauge': [900, 0.05],
  'c6-spiral': [140, 0.05],
  'c11-planting': [900, 0.5],
  'c13-coal': [40, 0.05],
};
const [reach, near] = REACH[GRAPHIC.name] ?? [200, 0.05];
/** The house light for openFilm's `look`: a low sun from the north-west, as relief maps are lit, soft and warm. */
export const LOOK = {
  direction: [-0.5217, 0.5618, -0.6421, 3.1],
  radiance: [1, 0.93, 0.82, 0.33],
  ambient: [0.55, 0.62, 0.72],
  environment: 0.62,
  sky: { zenith: [0.13, 0.16, 0.2], horizon: [0.34, 0.33, 0.31], ground: [0.1, 0.11, 0.12] },
  exposure: { 'c1-gradient': 0.7, 'c2-gauge': 0.62 }[GRAPHIC.name] ?? 0.42,
  contrast: 1.04,
  bloom: 0.14,
  grain: 0.06,
  dither: true,
  shadows: { resolution: 4096, distance: reach, cascades: 4, normalBias: reach * 0.0004 },
};
export const CAMERA = { near, fov: 40 };

// ------------------------------------------------------------------------------------------------ small maths
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => scale(a, 1 / (Math.hypot(...a) || 1));
const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

const cameraKeys = (keys) => cameraPath(keys);

/** A polyline's cumulative lengths. */
function lengths(points) {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + Math.hypot(...sub(points[i], points[i - 1])));
  return out;
}
/** The point at arc length s, and the polyline's points up to it. */
function upTo(points, cum, s) {
  if (s <= 0) return [points[0]];
  if (s >= cum.at(-1)) return points;
  let i = 1;
  while (cum[i] < s) i++;
  const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1]);
  return [...points.slice(0, i), lerp3(points[i - 1], points[i], t)];
}
const at = (points, cum, s) => upTo(points, cum, s).at(-1);

// ------------------------------------------------------------------------------------------------ grids and meshes
/** A prepared u16 grid (prepare-last-train-graphics.mjs): metres = sample / 4, row 0 north. */
async function loadGrid(info, signal) {
  const response = await fetch(asset(info.file), { signal });
  if (!response.ok) throw new Error('Cannot load ' + info.file);
  const raw = new Uint16Array(await response.arrayBuffer());
  const heights = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) heights[i] = raw[i] / 4;
  return { ...info, heights, height: info.height, rows: info.height };
}
/**
 * Bilinear height at LV95 (E, N), held at the edge outside the grid: the grid as a terrain/height-grid field, made on
 * first use (after any filtering of `grid.heights`), x east and z north with row 0 at the north edge.
 */
function heightAt(grid, e, n) {
  grid.field ??= gridHeightField({
    width: grid.width,
    height: grid.rows,
    heights: grid.heights,
    size: [(grid.width - 1) * grid.spacing, (grid.rows - 1) * grid.spacing],
    origin: [grid.west, grid.north - (grid.rows - 1) * grid.spacing],
    flipRows: true,
  });
  return grid.field(e, n);
}

/**
 * A height field as meshes of at most 961 x 961 vertices (a materials mesh takes up to 1,000,000; core's 256 MiB vertex buffer about 3.3
 * million of gltf/pbr's 80-byte vertices): `point(i, j)` gives a vertex in world space, `uv(i, j)` its texture place.
 */
function fieldMeshes(engine, { columns, rows, point, uv, colour }, material) {
  const meshes = [],
    TILE = 960; // materials meshes take at most 1,000,000 vertices
  for (let j0 = 0; j0 < rows - 1; j0 += TILE)
    for (let i0 = 0; i0 < columns - 1; i0 += TILE) {
      const w = Math.min(TILE, columns - 1 - i0) + 1,
        h = Math.min(TILE, rows - 1 - j0) + 1;
      const positions = new Float32Array(w * h * 3),
        normals = new Float32Array(w * h * 3),
        uvs = new Float32Array(w * h * 2);
      const colors = colour ? new Float32Array(w * h * 4) : null;
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
          const k = j * w + i,
            I = i0 + i,
            J = j0 + j,
            p = point(I, J);
          positions.set(p, k * 3);
          const dx = sub(point(Math.min(columns - 1, I + 1), J), point(Math.max(0, I - 1), J));
          const dz = sub(point(I, Math.min(rows - 1, J + 1)), point(I, Math.max(0, J - 1)));
          normals.set(norm(cross(dz, dx)), k * 3);
          uvs.set(uv ? uv(I, J) : [I / (columns - 1), J / (rows - 1)], k * 2);
          if (colors) colors.set(colour(I, J), k * 4);
        }
      const indices = new Uint32Array((w - 1) * (h - 1) * 6);
      let o = 0;
      for (let j = 0; j < h - 1; j++)
        for (let i = 0; i < w - 1; i++) {
          const a = j * w + i,
            b = a + 1,
            c = a + w,
            d = c + 1;
          indices.set([a, c, b, b, c, d], o);
          o += 6;
        }
      meshes.push(createMesh(engine, { positions, normals, uvs, indices, ...(colors ? { colors } : {}) }, material));
    }
  return meshes;
}

/** A closed prism from a convex outline in the x-y plane, `depth` along z (centred). */
function prism(outline, depth) {
  const positions = [],
    normals = [],
    indices = [];
  const quad = (a, b, c, d, n) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    for (let k = 0; k < 4; k++) normals.push(...n);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const z0 = -depth / 2,
    z1 = depth / 2,
    n = outline.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = outline[i],
      [x1, y1] = outline[(i + 1) % n];
    // Wound counter-clockwise seen from outside, so a double-sided material keeps the outward normal.
    quad([x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1], norm([y1 - y0, x0 - x1, 0]));
  }
  for (const [z, nz] of [
    [z1, 1],
    [z0, -1],
  ]) {
    const base = positions.length / 3;
    for (const [x, y] of outline) positions.push(x, y, z), normals.push(0, 0, nz);
    for (let i = 1; i < n - 1; i++)
      indices.push(...(nz > 0 ? [base, base + i, base + i + 1] : [base, base + i + 1, base + i]));
  }
  return { positions, normals, uvs: new Array((positions.length / 3) * 2).fill(0), indices };
}
const box = (size, at) => applyMatrix4(boxGeometry(...size), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...at, 1]);

const plaster = (color = HOUSE.plaster, extra = {}) =>
  new Material({ color, roughness: 0.93, diffuseRoughness: 0.75, side: 'double', ...extra });

// ------------------------------------------------------------------------------------------------ type, lines, labels
let fonts;
/** The house faces: Source Sans 3 at three weights, built from the font file's outlines (identical in any process). */
export async function houseFonts(signal) {
  fonts ??= Promise.all(
    [300, 400, 620].map((wght) => GlyphFieldFont.load(HOUSE.font, { signal, size: 96, variations: { wght } })),
  ).then(([light, regular, bold]) => ({ light, regular, bold }));
  return fonts;
}

/**
 * Line widths are set for the 1920 x 1080 layout, like the type; the lines package measures them in CSS pixels of the canvas,
 * so a 4K frame would draw them half as thick. `stage` sets the scale from the canvas height, and no line is thinner
 * than MIN_LINE CSS pixels, so a phone-sized frame keeps every line legible.
 */
/** Lines are measured on a 1080-pixel frame (`Lines` referenceHeight), so a 4K master draws them in the same proportion. */
const REFERENCE_HEIGHT = 1080;
const MIN_LINE = 2;
/** The smallest label size (layout pixels of 1080): a 22 px label is 7 px high on a phone watching 360p, so none is set smaller than 26. */
const MIN_LABEL = 34;

/**
 * Text options that keep a label legible on any picture: the dark halo `@margoengine/text/legible` computes so the fill holds 4.5:1
 * (WCAG AA) against the halo over the worst background, `size` the text's font size.
 */
function halo(color, size = 1) {
  const l = legibleStyle(linear(color).map((v) => Math.min(1, v)));
  return {
    outlineColor: l.outlineColor,
    outlineWidth: l.outlineWidthEm * size,
    outlineOpacity: l.outlineOpacity,
    shadowColor: l.shadowColor,
    shadowOpacity: l.shadowOpacity,
    shadowBlur: l.shadowBlurEm * size,
    shadowOffset: [0, -0.02 * size],
  };
}

/** A line that draws itself on: `reveal(s)` shows its first s of length (world units), `glow` lights a moving head. */
class DrawLine {
  constructor(
    lines,
    points,
    {
      width = 4,
      color = HOUSE.paper,
      opacity = 1,
      onTop = false,
      dashed = false,
      dash = 1,
      bias = 0,
      glow = 1,
      casing = 1.5,
    } = {},
  ) {
    width = Math.max(width, MIN_LINE);
    // A dark casing wider than the line by `casing` px each side, drawn first, so the line reads on any ground.
    this.under =
      casing && !dashed
        ? lines.add(
            new Line({
              positions: points.flat(),
              width: width + 2 * casing,
              opacity: 0.8 * opacity,
              onTop,
              depthBias: bias * 0.5,
              cap: 'round',
              join: 'round',
            }),
          )
        : null;
    this.under?.material.color.set(linear(HOUSE.ink, 0.6));
    this.points = points;
    this.cum = lengths(points);
    this.length = this.cum.at(-1);
    this.base = linear(color, glow);
    this.line = lines.add(
      new Line({
        positions: points.flat(),
        width,
        opacity,
        onTop,
        dashed,
        dashSize: dash,
        gapSize: dash * 0.8,
        depthBias: bias,
        cap: 'round',
        join: 'round',
      }),
    );
    this.line.material.color.set(this.base);
    this.shown = -1;
  }
  /** Show the first `fraction` of the line (0 hides it). */
  reveal(fraction, opacity = 1) {
    this.line.visible = fraction > 0 && opacity > 0;
    if (this.under) {
      this.under.visible = this.line.visible;
      this.under.material.opacity = 0.8 * clamp(opacity);
    }
    this.line.material.opacity = clamp(opacity);
    const s = clamp(fraction) * this.length;
    if (fraction > 0 && s !== this.shown) {
      const pts = upTo(this.points, this.cum, s);
      if (pts.length < 2) pts.push(pts[0]);
      this.line.setPositions(pts.flat());
      this.under?.setPositions(pts.flat());
      this.shown = s;
    }
  }
  /** Colour the line by arc length: `f(s)` returns linear [r, g, b] (values above 1 bloom). */
  paint(f) {
    const n = this.points.length,
      colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colors.set(f(this.cum[i]), i * 3);
    this.line.material.color.set([1, 1, 1]);
    this.line.material.colorMode = 'set';
    this.line.setPositions(this.points.flat(), colors);
    this.under?.setPositions(this.points.flat());
    this.shown = this.length;
  }
  set color(rgb) {
    this.line.material.color.set(rgb);
  }
}

/**
 * A label that stands at a point in the scene and turns to the camera at a steady size on screen: a leader line from
 * the point up to the words, and the words, in the house type with a soft shadow.
 */
class Pin {
  constructor(
    text,
    lines,
    point,
    words,
    { size = 32, color = HOUSE.paper, font, lift = 60, leader = true, weight } = {},
  ) {
    this.point = point;
    this.size = Math.max(size, MIN_LABEL);
    this.lift = lift;
    this.text = text.add(
      new Text({
        text: words,
        font,
        fontSize: 1,
        letterSpacing: 0.04,
        anchorX: 'center',
        anchorY: 'bottom',
        color: linear(color, 1.25),
        ...halo(color),
        billboard: true,
        onTop: true,
      }),
    );
    // A leader of at least 2 px with a dot at its anchor, both cased in dark.
    this.leader = leader
      ? new DrawLine(lines, [point, point], { width: 2.4, color, onTop: true, glow: 1.2, casing: 1.2 })
      : null;
    this.dot = leader
      ? new DrawLine(lines, [point, point], { width: 9, color, onTop: true, glow: 1.2, casing: 2 })
      : null;
    this.opacity = 0;
  }
  /** Place for a view: `pixel` is world units per screen pixel at distance 1 (2 tan(fov / 2) / 1080). */
  update(view, pixel, opacity) {
    const d = Math.hypot(...sub(this.point, view.position)),
      k = d * pixel;
    const top = add(this.point, [0, this.lift * k, 0]);
    this.text.setTransform(add(top, [0, 6 * k, 0]), [0, 0, 0], this.size * k);
    this.text.opacity = clamp(opacity);
    this.text.visible = opacity > 0;
    if (this.leader) {
      this.leader.points = [this.point, top];
      this.leader.cum = lengths(this.leader.points);
      this.leader.length = this.leader.cum.at(-1);
      this.leader.shown = -1;
      this.leader.reveal(clamp(opacity * 1.5), clamp(opacity) * 0.95);
      this.dot.points = [this.point, add(this.point, [0, 0.3 * k, 0])];
      this.dot.cum = lengths(this.dot.points);
      this.dot.length = this.dot.cum.at(-1);
      this.dot.shown = -1;
      this.dot.reveal(clamp(opacity * 1.5), clamp(opacity));
    }
  }
}

/**
 * Screen space for cards: places text and lines on a plane just in front of the camera, so 1 unit is one pixel of a
 * 1920 x 1080 frame with (0, 0) the centre, x right and y up.
 */
class Screen {
  constructor(engine) {
    this.engine = engine;
    this.items = [];
  }
  frame(view) {
    const f = norm(sub(view.target, view.position)),
      r = norm(cross(f, [0, 1, 0])),
      u = cross(r, f);
    const D = 4,
      px = (2 * D * Math.tan(((view.fov ?? 45) * Math.PI) / 360)) / 1080;
    const canvas = this.engine.canvas,
      aspect = canvas.width / canvas.height || 16 / 9;
    // The layout is 1920 x 1080; another aspect keeps the height and moves the edges.
    this.width = 1080 * aspect;
    this.place = ([x, y]) => add(add(add(view.position, scale(f, D)), scale(r, x * px)), scale(u, y * px));
    this.px = px;
  }
}

/** Text on the screen plane (Screen units). */
function screenText(
  text,
  font,
  words,
  { size, color = HOUSE.paper, align = 'center', spacing = 0, line = 1.2, width = Infinity, shadow = 0.6 },
) {
  return text.add(
    new Text({
      text: words,
      font,
      fontSize: size,
      letterSpacing: spacing,
      lineHeight: line,
      maxWidth: width,
      textAlign: align === 'center' ? 'center' : align,
      anchorX: align,
      anchorY: 'middle',
      color: linear(color, 1.3),
      ...halo(color, size),
      billboard: true,
      onTop: true,
    }),
  );
}

// ------------------------------------------------------------------------------------------------ the house cards
/**
 * The house cards as an overlay for any film page: title, chapter cards, the lower third, the C21 count card and the
 * end card, each on its own time span, fading and drawing on in the house style over whatever the page renders.
 * Call `apply(view, time)` each frame with the camera the frame will use ({position, target, fov}).
 * @example
 * const cards = await houseCards(engine, [
 *   { card: 'title', from: 40, to: 46 },
 *   { card: 'lower-third', text: 'A fictional train on a real landscape', from: 61, to: 68 },
 *   { card: 'count', from: 1105, to: 1115 },
 *   { card: 'end', from: 1188, to: 1200 },
 * ]);
 * // in the film's apply(time): const view = camera(time); cards.apply(view, time); return view;
 */
export async function houseCards(engine, timeline, { signal } = {}) {
  const type = await houseFonts(signal);
  const text = TextRenderer.attach(engine, { name: 'text:cards' });
  const lines = new Lines({ name: 'lines:cards', order: 24, referenceHeight: REFERENCE_HEIGHT });
  engine.use(lines);
  const screen = new Screen(engine);
  // Each card's span is cut to the house limit (last-train-motion.js cardSpan: 10 s for all but the count card).
  const cards = timeline.map((entry) => ({
    ...entry,
    ...cardSpan(entry),
    panel: scrim(lines),
    parts: CARDS[entry.card](text, lines, type, entry),
  }));
  return {
    apply(view, time) {
      screen.frame(view);
      for (const c of cards) {
        const fade = cardFade(c, time);
        c.panel(screen, SCRIM[c.card](screen), fade);
        c.parts(screen, time - c.from, fade);
      }
    },
  };
}

/** House labels the film's lines use over their own shots, by name: the words, colour and size each one carries. */
export const LABELS = Object.freeze({
  // C14, the hydro chain: the head the water falls from the lake to the turbines, "about 800 m" (the film's own figure).
  'c14-head': { text: 'about 800 m', note: 'of fall to the turbines', color: HOUSE.slate, size: 40 },
});

/**
 * 3D labels as an overlay for any film page, in the house style of the C1 and C3 labels: words that stand at a point in
 * the scene, turn to the camera at a steady size on screen, fade in and out, and hang from a leader line that draws on.
 * Each entry is `{ label: 'c14-head', at: [x, y, z], from, to }` with a LABELS name, or its own `text` (and optional
 * `note`, `color`, `size`, `lift`, `leader`); `at` is in the film's world units. Unlike a card a label has no time limit.
 * Call `apply(view, time)` each frame with the camera the frame will use ({position, target, fov}).
 * @example
 * const labels = await houseLabels(engine, [{ label: 'c14-head', at: [120, 340, -85], from: 52, to: 60 }]);
 * // in the film's apply(time): const view = camera(time); labels.apply(view, time); return view;
 */
export async function houseLabels(engine, timeline, { signal } = {}) {
  const type = await houseFonts(signal);
  const text = TextRenderer.attach(engine, { name: 'text:labels' });
  const lines = new Lines({ name: 'lines:labels', order: 24, referenceHeight: REFERENCE_HEIGHT });
  engine.use(lines);
  const labels = timeline.map((entry) => {
    const preset = entry.label ? LABELS[entry.label] : null;
    if (entry.label && !preset)
      throw new RangeError(`unknown house label ${entry.label}; use one of ${Object.keys(LABELS).join(', ')}`);
    if (!(entry.to > entry.from)) throw new RangeError(`label needs from < to, got ${entry.from} to ${entry.to}`);
    const o = { ...preset, ...entry };
    // With a note, the leader runs to the note and the words stand on it; alone, the leader runs to the words.
    const lift = o.lift ?? 70,
      leader = o.leader ?? true;
    const main = new Pin(text, lines, o.at, o.text, {
      font: type.bold,
      size: o.size ?? 36,
      color: o.color,
      lift: o.note ? lift + 36 : lift,
      leader: leader && !o.note,
    });
    const note = o.note
      ? new Pin(text, lines, o.at, o.note, { font: type.regular, size: 26, color: HOUSE.paper, lift, leader })
      : null;
    return { from: o.from, to: o.to, main, note };
  });
  return {
    apply(view, time) {
      const pixel = (2 * Math.tan(((view.fov ?? 45) * Math.PI) / 360)) / 1080;
      for (const l of labels) {
        const fade =
          time < l.from || time > l.to ? 0 : ease((time - l.from) / CARD_IN) * ease((l.to - time) / CARD_OUT);
        l.main.update(view, pixel, fade);
        l.note?.update(view, pixel, fade * ramp(time - l.from, 0.6, 1.4));
      }
    },
  };
}

const CHAPTERS = [
  'A line like the ones they built',
  'Stone',
  'Circles',
  'Under the mountain',
  'Snow',
  'White coal',
  'The golden age',
  'Arrival',
];
const ORDINAL = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

/** A horizontal rule on the screen plane that draws out from its centre. */
function rule(lines, color = HOUSE.gold, width = 2.2) {
  const line = lines.add(
    new Line({ positions: [0, 0, 0, 0, 0, 0], width: Math.max(width, MIN_LINE), onTop: true, cap: 'butt' }),
  );
  line.material.color.set(linear(color, 1.4));
  return (screen, [x, y], half, opacity) => {
    line.visible = opacity > 0 && half > 0;
    line.material.opacity = clamp(opacity);
    line.setPositions([...screen.place([x - half, y]), ...screen.place([x + half, y])]);
  };
}
/**
 * A soft dark panel behind a card's words, so they hold 4.5:1 over busy footage: nested translucent bands that thin out
 * toward the edges (a scrim, no hard edge). Its strength is the least that lifts paper text over the brightest plausible
 * picture (`scrimOpacity` of @margoengine/text/legible), at most `cap`.
 */
function scrim(lines) {
  const K = 14,
    bands = [];
  const need = Math.min(
      0.78,
      scrimOpacity(
        linear(HOUSE.paper).map((v) => Math.min(1, v)),
        [0.62, 0.62, 0.62],
      ) + 0.12,
    ),
    each = 1 - (1 - need) ** (1 / K);
  for (let k = 0; k < K; k++) {
    const line = lines.add(
      new Line({ positions: [0, 0, 0, 0, 0, 0], width: 8, opacity: each, onTop: true, cap: 'butt' }),
    );
    line.material.color.set(linear(HOUSE.ink, 0.5));
    bands.push(line);
  }
  return (screen, [x, y, halfW, halfH], opacity) => {
    bands.forEach((line, k) => {
      const f = k / K,
        hw = halfW * (1 - 0.55 * f);
      line.visible = opacity > 0.001;
      line.material.opacity = clamp(opacity) * each * 1.0;
      line.material.width = Math.max(2, 2 * halfH * (1 - 0.8 * f));
      line.setPositions([...screen.place([x - hw, y]), ...screen.place([x + hw, y])]);
    });
  };
}
/** Where each card's words sit on the 1920 x 1080 layout, as [x, y, half width, half height] of its scrim. */
const SCRIM = {
  title: () => [0, -30, 640, 230],
  chapter: () => [0, 20, 780, 170],
  'lower-third': (screen) => [-screen.width / 2 + 120 + 380, -378, 520, 110],
  count: () => [0, 60, 780, 340],
  end: () => [0, -120, 700, 360],
};
const put = (item, screen, xy, opacity) => {
  item.setTransform(screen.place(xy), [0, 0, 0], screen.px);
  item.opacity = clamp(opacity);
  item.visible = opacity > 0.001;
};

const CARDS = {
  title(text, lines, type) {
    const title = screenText(text, type.regular, 'LAST TRAIN', { size: 150, spacing: 0.28 });
    const subtitle = screenText(text, type.light, 'How the Swiss built railways where trains should not go', {
      size: 44,
      color: HOUSE.paper,
    });
    const bar = rule(lines);
    return (screen, t, o) => {
      put(title, screen, [0, 40], o * ramp(t, 0, 1.2));
      bar(screen, [0, -52], 260 * ramp(t, 0.6, 2.2), o);
      put(subtitle, screen, [0, -110], o * ramp(t, 1.4, 2.6));
    };
  },
  chapter(text, lines, type, { number = 1 }) {
    const n = Math.min(8, Math.max(1, number));
    const over = screenText(text, type.bold, `CHAPTER ${ORDINAL[n - 1].toUpperCase()}`, {
      size: 30,
      spacing: 0.32,
      color: HOUSE.gold,
    });
    const name = screenText(text, type.light, CHAPTERS[n - 1], { size: 104 });
    const bar = rule(lines);
    return (screen, t, o) => {
      put(over, screen, [0, 92], o * ramp(t, 0, 0.9));
      bar(screen, [0, 58], 90 * ramp(t, 0.3, 1.4), o);
      put(name, screen, [0, -20], o * ramp(t, 0.5, 1.6));
    };
  },
  'lower-third'(
    text,
    lines,
    type,
    { text: words = 'A fictional train on a real landscape', note = 'Terrain: swisstopo survey data' },
  ) {
    const main = screenText(text, type.bold, words, { size: 46, align: 'left' });
    const small = screenText(text, type.regular, note, { size: 26, align: 'left', color: HOUSE.muted });
    const bar = rule(lines, HOUSE.gold, 3);
    return (screen, t, o) => {
      const left = -screen.width / 2 + 120;
      bar(screen, [left + 36, -330], 36 * ramp(t, 0, 0.7), o);
      put(main, screen, [left, -378], o * ramp(t, 0.3, 1.1));
      put(small, screen, [left, -424], o * ramp(t, 0.6, 1.4));
    };
  },
  count(text, lines, type) {
    const head = screenText(text, type.bold, 'ALBULA AND BERNINA LINES  ·  UNESCO WORLD HERITAGE 2008', {
      size: 28,
      spacing: 0.22,
      color: HOUSE.gold,
    });
    const left = screenText(text, type.light, '0', { size: 210 });
    const right = screenText(text, type.light, '0', { size: 210 });
    const leftWords = screenText(text, type.regular, 'tunnels and galleries', { size: 40 });
    const rightWords = screenText(text, type.regular, 'bridges and viaducts', { size: 40 });
    const source = screenText(text, type.regular, 'Source: ICOMOS evaluation No. 1276 (2008)', {
      size: 22,
      color: HOUSE.muted,
    });
    const bar = rule(lines);
    let shown = '';
    return (screen, t, o) => {
      const a = Math.round(55 * ease(ramp(t, 0.8, 4))),
        b = Math.round(196 * ease(ramp(t, 1.2, 4.6)));
      if (shown !== `${a}/${b}`) {
        left.set({ text: String(a) });
        right.set({ text: String(b) });
        shown = `${a}/${b}`;
      }
      put(head, screen, [0, 250], o * ramp(t, 0, 1));
      bar(screen, [0, 205], 120 * ramp(t, 0.3, 1.4), o);
      put(left, screen, [-340, 40], o * ramp(t, 0.6, 1.4));
      put(right, screen, [340, 40], o * ramp(t, 1, 1.8));
      put(leftWords, screen, [-340, -110], o * ramp(t, 1, 2));
      put(rightWords, screen, [340, -110], o * ramp(t, 1.4, 2.4));
      put(source, screen, [0, -440], o * 0.85 * ramp(t, 2, 3));
    };
  },
  end(text, lines, type) {
    const made = screenText(text, type.bold, 'MADE WITH MARGO ENGINE', { size: 30, spacing: 0.3, color: HOUSE.gold });
    const title = screenText(text, type.regular, 'LAST TRAIN', { size: 120, spacing: 0.28 });
    const credits = CREDITS.map((c) => screenText(text, type.regular, c, { size: 22, color: HOUSE.muted }));
    const fiction = screenText(
      text,
      type.light,
      'The train, the line and the village are fictional. The mountains are real.',
      { size: 34 },
    );
    const bar = rule(lines);
    return (screen, t, o) => {
      put(made, screen, [0, 190], o * ramp(t, 0, 1));
      put(title, screen, [0, 90], o * ramp(t, 0.3, 1.4));
      bar(screen, [0, 10], 200 * ramp(t, 0.8, 2.2), o);
      put(fiction, screen, [0, -50], o * ramp(t, 1.4, 2.4));
      credits.forEach((c, i) => put(c, screen, [0, -330 - i * 34], o * 0.9 * ramp(t, 2 + i * 0.3, 3 + i * 0.3)));
    };
  },
};

// ------------------------------------------------------------------------------------------------ the scenes
/** Common set-up of a graphic scene: the ink ground, type, lines and labels. */
async function stage(engine, signal) {
  engine.scene.background = HOUSE.ink;
  const type = await houseFonts(signal);
  const text = TextRenderer.attach(engine);
  const lines = new Lines({ referenceHeight: REFERENCE_HEIGHT });
  engine.use(lines);
  const screen = new Screen(engine);
  const pins = [];
  return {
    type,
    text,
    lines,
    screen,
    pins,
    pin(point, words, options = {}) {
      const p = new Pin(text, lines, point, words, { font: type.bold, ...options });
      pins.push(p);
      return p;
    },
    /** A note on the screen plane (sources, scale notes): bottom left by default. */
    note(words, xy = null, size = 24) {
      const t = screenText(text, type.regular, words, { size, align: 'left', color: HOUSE.muted, shadow: 0.4 });
      return Object.assign((o) => put(t, screen, xy ?? [-screen.width / 2 + 60, -500], o), { t });
    },
    caption(words, size = 40, font = type.bold) {
      const t = screenText(text, font, words || ' ', { size, align: 'left' });
      return Object.assign((xy, o) => put(t, screen, [-screen.width / 2 + xy[0], xy[1]], o), { t });
    },
    frame(view) {
      screen.frame(view);
      return (2 * Math.tan((view.fov * Math.PI) / 360)) / 1080;
    },
  };
}
/** A flat ink ground under a model, so it casts and catches soft shadows. */
function ground(engine, y, size, color = '#161c21') {
  const thick = 0.001 * size;
  // Unlit, so the bench is the colour it is given whatever the sun does (a lit ink ground crushed to black).
  return createMesh(engine, box([size, thick, size], [0, y - thick / 2, 0]), new Material({ color, shading: 'basic' }));
}

// ---------------------------------------------------------------- C3: the map of Switzerland
async function mapScene(engine, signal) {
  const s = await stage(engine, signal);
  const data = await (await fetch(asset('map.json'), { signal })).json();
  const grid = await loadGrid(data.grid, signal);
  // Band-limit the 160 m samples for the map's scale, so no single sample draws as a sharp peak (the sawtooth of an exaggerated coarse grid).
  grid.heights = filterHeights(grid.heights, grid.width, grid.rows, 2);
  const E0 = 2660000,
    N0 = 1185000,
    EX = reliefExaggeration(grid.spacing); // 1 unit = 1 km; heights x1.5 at 160 m
  const world = ([e, n], lift = 0) => [(e - E0) / 1000, (heightAt(grid, e, n) / 1000) * EX + lift, -(n - N0) / 1000];
  // The map's colour: a hypsometric tint in the house palette (green-grey valleys, warm slopes, snow toned, never white) under a soft
  // multi-directional hillshade with occlusion in the hollows, baked once; then lakes, the border, and the land outside in stone.
  const W = grid.width * 2,
    H = grid.rows * 2;
  const canvas = new OffscreenCanvas(W, H),
    g = canvas.getContext('2d');
  const shaded = reliefImage(
    {
      x: Array.from({ length: grid.width }, (_, i) => grid.west + i * grid.spacing),
      y: Array.from({ length: grid.rows }, (_, j) => grid.north - j * grid.spacing),
      values: grid.heights,
    },
    {
      width: W,
      height: H,
      stops: [
        { at: 300, color: '#8e9a80' },
        { at: 900, color: '#a9a78c' },
        { at: 1700, color: '#bfae92' },
        { at: 2600, color: '#c7bcab' },
        { at: 3600, color: '#d3cdc2' },
        { at: 4600, color: '#dedad2' },
      ],
      shade: 0.62,
      exaggeration: 2.2,
      lights: CARTOGRAPHIC_LIGHTS,
      occlusion: 0.5,
      occlusionRadius: 5,
      maxLuminance: 0.62,
    },
  );
  g.putImageData(new ImageData(new Uint8ClampedArray(shaded.data), W, H), 0, 0);
  const px = ([e, n]) => [((e - grid.west) / grid.spacing) * 2, ((grid.north - n) / grid.spacing) * 2];
  const path = (ring) => {
    g.moveTo(...px(ring[0]));
    for (const p of ring.slice(1)) g.lineTo(...px(p));
    g.closePath();
  };
  g.fillStyle = '#6f8da0';
  for (const lake of data.lakes) {
    g.beginPath();
    path(lake.ring);
    g.fill();
  }
  // Outside the border: the land falls back to stone, softly.
  g.save();
  g.filter = 'blur(3px)';
  g.beginPath();
  g.rect(-50, -50, W + 100, H + 100);
  path(data.border);
  g.fillStyle = 'rgba(52, 58, 63, 0.8)';
  g.fill('evenodd');
  g.restore();
  g.lineJoin = 'round';
  g.strokeStyle = 'rgba(250, 246, 238, 0.95)';
  g.lineWidth = 3;
  g.beginPath();
  path(data.border);
  g.stroke();
  const map = new Texture(canvas, { colorSpace: 'srgb', anisotropy: 16 });
  const meshes = fieldMeshes(
    engine,
    {
      columns: grid.width,
      rows: grid.rows,
      point: (i, j) => [
        (grid.west + i * grid.spacing - E0) / 1000,
        (grid.heights[j * grid.width + i] / 1000) * EX,
        -(grid.north - j * grid.spacing - N0) / 1000,
      ],
    },
    // The shading is baked into the map (cartographic relief shading), so the surface is unlit and reads the same from any angle.
    new Material({ color: '#ffffff', map, shading: 'basic', side: 'double' }),
  );
  meshes.push(ground(engine, -0.05, 2000));

  // Lines on the relief: each route draped every 300 m, lifted clear of the ground.
  const drape = (line, lift = 0.25) => {
    const out = [];
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]],
        n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 300));
      for (let k = i === 1 ? 0 : 1; k <= n; k++)
        out.push(world([mix(a[0], b[0], k / n), mix(a[1], b[1], k / n)], lift));
    }
    return out;
  };
  const route = Object.fromEntries(data.routes.map((r) => [r.id, r]));
  const line = (id, color, width = 8) =>
    new DrawLine(s.lines, drape(route[id].line), { width, color, bias: 0.01, casing: 2.5 });
  const rigi = line('rigi', HOUSE.gold, 9);
  const rhb = ['landquart-davos', 'chur-thusis', 'albula', 'davos-filisur', 'bernina', 'engadine'].map((id) => [
    id,
    line(id, HOUSE.red),
  ]);
  const _RHB = Object.fromEntries(rhb);
  const gotthard = line('gotthard', HOUSE.slate, 9);
  const canton = new DrawLine(s.lines, drape(data.graubuenden, 0.15), {
    width: 3,
    color: HOUSE.gold,
    opacity: 0.95,
    casing: 1.5,
  });
  const place = Object.fromEntries(data.places.map((p) => [p.label, world(p.at, 0.2)]));
  const pin = (name, words = name, o = {}) => s.pin(place[name], words, o);
  const pins = {
    rigi: pin('Rigi', 'RIGI  ·  1871', { color: HOUSE.gold }),
    rack: pin('Rigi', "Europe's first rack railway", { leader: false, lift: 60 - 34, size: 22, font: s.type.regular }),
    landquart: pin('Landquart', 'LANDQUART'),
    davos: pin('Davos', 'DAVOS'),
    years: pin('Klosters', '1889–1890', { color: HOUSE.paper, size: 22, lift: 28 }),
    thusis: pin('Thusis', 'THUSIS'),
    filisur: pin('Filisur', 'FILISUR', { lift: 40, size: 22 }),
    moritz: pin('St. Moritz', 'ST. MORITZ'),
    scuol: pin('Scuol', 'SCUOL'),
    tirano: pin('Tirano', 'TIRANO'),
    erstfeld: pin('Erstfeld', 'ERSTFELD'),
    biasca: pin('Biasca', 'BIASCA'),
    gotthard: pin('Göschenen', 'GOTTHARD', { color: HOUSE.slate, lift: 80 }),
    zurich: pin('Zürich', 'ZÜRICH', { color: HOUSE.muted, size: 22 }),
    bern: pin('Bern', 'BERN', { color: HOUSE.muted, size: 22 }),
    luzern: pin('Luzern', 'LUZERN', { color: HOUSE.muted, size: 22, lift: 34 }),
  };
  const gr = s.caption('GRAUBÜNDEN', 34);
  const electric = s.caption('ELECTRIC', 34);
  const yearNote = s.caption('', 30, s.type.regular);
  const source = s.note(
    `Relief: swisstopo swissALTIRegio, heights x${EX.toFixed(1)}, 160 m grid smoothed  ·  Lines: Federal Office of Transport rail network`,
  );
  const camera = cameraKeys([
    [0, [0, 330, 160], [0, 0, -12], 38],
    [6, [-12, 250, 150], [-6, 0, -10], 38],
    [12, [30, 170, 170], [20, 0, -10], 38],
    [18, [130, 70, 70], [105, 0, -10], 38],
    [30, [140, 80, 95], [115, 0, 15], 38],
    [44, [150, 105, 120], [110, 0, 25], 38],
    [52, [50, 160, 170], [55, 0, 25], 38],
    [62, [60, 150, 165], [60, 0, 20], 38],
    [75, [120, 140, 150], [110, 0, 20], 38],
  ]);
  // When each RhB line draws (seconds): Landquart-Davos, then the network growing out of Landquart.
  const GROW = {
    'landquart-davos': [19, 27],
    'chur-thusis': [30, 33],
    albula: [33, 37],
    'davos-filisur': [36, 38],
    bernina: [38, 41],
    engadine: [40, 43],
  };
  // Electrification (sources: S1, S3, S6, S19): Bernina from the start (1910), Engadine 1913, Albula 1919, the rest by 1922.
  const LIT = {
    bernina: [64, 65.5],
    engadine: [66, 67.5],
    albula: [68, 70],
    'landquart-davos': [70.5, 72],
    'chur-thusis': [70.5, 72],
    'davos-filisur': [70.5, 72],
  };
  const glowHead =
    (len, f, unlit = HOUSE.red) =>
    (d) => {
      const lit = d <= f * len;
      const head = Math.exp(-(((d - f * len) / 4) ** 2));
      return lit ? add(linear(HOUSE.gold, 2.2), scale([1, 0.8, 0.5], 3 * head * (f < 1 ? 1 : 0))) : linear(unlit);
    };
  return {
    models: meshes,
    apply(t) {
      const view = camera(t),
        px = s.frame(view);
      rigi.reveal(ramp(t, 6.5, 9));
      canton.reveal(ramp(t, 12, 17), 1 - ramp(t, 28, 31));
      for (const [id, l] of rhb) {
        const [a, b] = GROW[id],
          [c, d] = LIT[id];
        if (t < c) l.reveal(ramp(t, a, b));
        else l.paint(glowHead(l.length, ramp(t, c, d)));
      }
      gotthard.reveal(ramp(t, 45, 50));
      if (t >= 55) gotthard.paint(glowHead(gotthard.length, ramp(t, 55, 60), HOUSE.slate));
      else gotthard.color = linear(HOUSE.slate);
      const show = (p, a, b, c = 999, d = 1000) => p.update(view, px, ramp(t, a, b) * (1 - ramp(t, c, d)));
      show(pins.zurich, 1, 3, 16, 18);
      show(pins.bern, 1.4, 3.4, 16, 18);
      show(pins.luzern, 1.8, 3.8, 16, 18);
      show(pins.rigi, 7, 8.5, 16, 18);
      show(pins.rack, 8, 9.5, 16, 18);
      show(pins.landquart, 19, 20);
      show(pins.davos, 25.5, 27);
      show(pins.years, 22, 24, 29, 30);
      show(pins.thusis, 32, 33.5);
      show(pins.filisur, 36, 37.5, 47, 48);
      show(pins.moritz, 37, 38.5);
      show(pins.scuol, 42, 43.5, 52, 53);
      show(pins.tirano, 40.5, 42);
      show(pins.erstfeld, 46, 47.5);
      show(pins.biasca, 49, 50.5);
      show(pins.gotthard, 47.5, 49);
      gr([80, 430], ramp(t, 13, 15) * (1 - ramp(t, 28, 30)));
      electric([80, 430], ramp(t, 55, 56) * (1 - ramp(t, 74, 75)));
      const year =
        t < 63
          ? 'The Gotthard, Erstfeld to Biasca, 1920'
          : t < 66
            ? 'Bernina line, electric from the start, 1910'
            : t < 68
              ? 'Engadine, 1913'
              : t < 70.5
                ? 'Albula line, 1919'
                : 'The whole Rhaetian network by 1922';
      setText(yearNote, year);
      yearNote([80, 386], ramp(t, 56, 57) * (1 - ramp(t, 74, 75)));
      source(0.9 * ramp(t, 0.5, 2));
      return view;
    },
  };
}
/** Change a caption's words (captions hold their Text as `.t`). */
function setText(caption, words) {
  if (caption.t && caption.t.text !== words) caption.t.set({ text: words });
}

// ---------------------------------------------------------------- the cut face of a section
/**
 * The geology painted on a section's cut face, as a texture over [x0, x1] x [0, top] (scene units): turf, soil, glacial
 * till, weathered rock, then tilted bedrock beds with joints, all measured down from `surface(x)`, so the layers follow the
 * valley's profile like a road cut. Value noise gives every layer grain, which also keeps the face from being a flat
 * area (the look checks' `flat`). Layer depths are exaggerated for the eye (the section's heights are x3 already).
 */
function strataTexture(surface, x0, x1, top, seed = 4107) {
  const W = 4096,
    H = 1024;
  const hash = (i, j) => {
    let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + seed;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const noise = (x, y) => {
    const i = Math.floor(x),
      j = Math.floor(y),
      a = x - i,
      b = y - j,
      u = a * a * (3 - 2 * a),
      v = b * b * (3 - 2 * b);
    return mix(mix(hash(i, j), hash(i + 1, j), u), mix(hash(i, j + 1), hash(i + 1, j + 1), u), v);
  };
  const fbm = (x, y) => 0.5 * noise(x, y) + 0.3 * noise(x * 2.1, y * 2.1) + 0.2 * noise(x * 4.3, y * 4.3);
  const rgb = (hex) => [16, 8, 0].map((sh) => (parseInt(hex.slice(1), 16) >> sh) & 255);
  const turf = rgb('#7d8752'),
    soil = rgb('#8c7459'),
    till = rgb('#d0bb97'),
    weathered = rgb('#b8ac92'),
    deep = rgb('#5d6165');
  const beds = ['#c9c2b1', '#b4afa1', '#d1cab7', '#bab4a4', '#c3bba8', '#aca79a'].map(rgb);
  const tilt = Math.tan((14 * Math.PI) / 180);
  const canvas = new OffscreenCanvas(W, H),
    g = canvas.getContext('2d'),
    image = g.createImageData(W, H);
  for (let py = 0; py < H; py++) {
    const y = top * (1 - (py + 0.5) / H);
    for (let px = 0; px < W; px++) {
      const x = x0 + ((px + 0.5) / W) * (x1 - x0),
        d = surface(x) - y;
      // The layer boundaries wander with the noise, so they read as ground, not as stripes.
      const depth = d * (1 + (fbm(x * 3, 7) - 0.5) * 0.4);
      let c;
      if (d < 0) c = deep;
      else if (depth < 0.12) c = turf;
      else if (depth < 0.7) c = soil;
      else if (depth < 2) c = till;
      else if (depth < 3.2) c = weathered;
      else {
        // Bedrock: beds dip 14 degrees across the valley, about 0.9 thick, a darker joint between beds.
        const q = (y + x * tilt) / 0.9 + (fbm(x * 1.4, y * 4) - 0.5) * 0.8,
          f = q - Math.floor(q),
          bed = Math.floor(q);
        c = beds[((bed % beds.length) + beds.length) % beds.length];
        if (f < 0.07 || f > 0.96) c = c.map((v) => v * 0.86);
      }
      // Grain: coarse mottling plus fine speckle; till carries pebbles. The face darkens toward the ink floor.
      let k = 0.92 + 0.3 * fbm(x * 60, y * 90) + (hash(px, py) - 0.5) * 0.12;
      if (depth > 0.7 && depth < 2 && hash(px >> 1, py >> 1) > 0.93) k *= 1.18;
      k *= 1 - 0.3 * (1 - clamp(y / top)) ** 2;
      const o = (py * W + px) * 4;
      image.data[o] = Math.min(255, c[0] * k);
      image.data[o + 1] = Math.min(255, c[1] * k);
      image.data[o + 2] = Math.min(255, c[2] * k);
      image.data[o + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  return new Texture(canvas, { colorSpace: 'srgb', anisotropy: 16 });
}

// ---------------------------------------------------------------- C1: the gradient section
async function gradientScene(engine, signal) {
  const s = await stage(engine, signal);
  const info = await (await fetch(valleyAsset('terrain/terrain.json'), { signal })).json();
  const track = await (await fetch(valleyAsset('track-centreline.json'), { signal })).json();
  const m = info.grids.mid;
  const raw = new Uint16Array(await (await fetch(valleyAsset('terrain/' + m.file), { signal })).arrayBuffer());
  const mid = (x, z) => {
    const fx = Math.min(Math.max((x - m.origin[0]) / m.spacing, 0), m.width - 1.001),
      fz = Math.min(Math.max((z - m.origin[1]) / m.spacing, 0), m.height - 1.001);
    const i = Math.floor(fx),
      j = Math.floor(fz),
      a = fx - i,
      b = fz - j,
      k = j * m.width + i,
      h = (q) => 500 + raw[q] / 16;
    return (h(k) * (1 - a) + h(k + 1) * a) * (1 - b) + (h(k + m.width) * (1 - a) + h(k + m.width + 1) * a) * b;
  };
  // The section: a straight line from the track's first point through its last and on up the valley, 8.5 km; at each
  // station the valley floor is the lowest ground within 400 m either side (swissALTI3D 2 m and swissALTIRegio, the
  // valley lane's 8 m grid).
  const c = track.centreline,
    A = [c[0][0], c[0][2]],
    B = [c.at(-1)[0], c.at(-1)[2]];
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]),
    d = [(B[0] - A[0]) / L, (B[1] - A[1]) / L],
    n = [-d[1], d[0]];
  const S0 = -500,
    S1 = 8000,
    STEP = 50;
  const floor = [];
  for (let st = S0; st <= S1; st += STEP) {
    let low = Infinity;
    for (let v = -400; v <= 400; v += 16)
      low = Math.min(low, mid(A[0] + d[0] * st + n[0] * v, A[1] + d[1] * st + n[1] * v));
    floor.push([st, low]);
  }
  // Smooth the floor over 250 m so rock steps and gravel fans read as the valley's trend.
  const smooth = floor.map(([st], i) => {
    let sum = 0,
      w = 0;
    for (let k = -2; k <= 2; k++) {
      const q = floor[Math.min(floor.length - 1, Math.max(0, i + k))];
      sum += q[1];
      w++;
    }
    return [st, sum / w];
  });
  // World: 1 unit = 100 m along the section and 33.3 m up (heights x3), the section's foot at y = 0.
  const BASE = 1100,
    X = (st) => (st - 3250) / 100,
    Y = (h) => ((h - BASE) * 3) / 100;
  const profile = smooth.map(([st, h]) => [X(st), Y(h)]);
  // The slab: the floor line extruded 3 units deep, a cast section standing on the ink.
  const outline = [[profile[0][0], 0], ...profile, [profile.at(-1)[0], 0]];
  const slabGeometry = { positions: [], normals: [], indices: [] };
  {
    const depth = 3,
      P = slabGeometry.positions,
      N = slabGeometry.normals,
      I = slabGeometry.indices;
    const quad = (a, b, c2, e, nn) => {
      const base = P.length / 3;
      P.push(...a, ...b, ...c2, ...e);
      for (let k = 0; k < 4; k++) N.push(...nn);
      I.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    // Front and back faces as vertical strips under each profile segment (the outline is a height field over x).
    for (let i = 1; i < profile.length; i++) {
      const [x0, y0] = profile[i - 1],
        [x1, y1] = profile[i];
      quad([x0, 0, 0], [x1, 0, 0], [x1, y1, 0], [x0, y0, 0], [0, 0, 1]);
      quad([x1, 0, -depth], [x0, 0, -depth], [x0, y0, -depth], [x1, y1, -depth], [0, 0, -1]);
      quad([x0, y0, 0], [x1, y1, 0], [x1, y1, -depth], [x0, y0, -depth], norm([y0 - y1, x1 - x0, 0]));
    }
    const [xa, ya] = profile[0],
      [xb, yb] = profile.at(-1);
    quad([xa, 0, -depth], [xa, 0, 0], [xa, ya, 0], [xa, ya, -depth], [-1, 0, 0]);
    quad([xb, 0, 0], [xb, 0, -depth], [xb, yb, -depth], [xb, yb, 0], [1, 0, 0]);
  }
  void outline;
  // The cut face carries the valley's geology (strataTexture), laid down from the profile.
  const top = Math.max(...profile.map(([, y]) => y)) + 0.5,
    xa = profile[0][0],
    xb = profile.at(-1)[0];
  const surface = (x) => {
    const f = Math.min(Math.max(((x - xa) / (xb - xa)) * (profile.length - 1), 0), profile.length - 1.001),
      i = Math.floor(f);
    return mix(profile[i][1], profile[i + 1][1], f - i);
  };
  slabGeometry.uvs = [];
  for (let i = 0; i < slabGeometry.positions.length; i += 3)
    slabGeometry.uvs.push((slabGeometry.positions[i] - xa) / (xb - xa), slabGeometry.positions[i + 1] / top);
  const slab = createMesh(
    engine,
    slabGeometry,
    new Material({ color: '#ffffff', map: strataTexture(surface, xa, xb, top), shading: 'basic', side: 'double' }),
  );
  // Behind it, the valley itself in relief, ghosted, so the section reads as a cut through real ground.
  const behind = fieldMeshes(
    engine,
    {
      columns: 171,
      rows: 31,
      point: (i, j) => {
        const st = S0 + i * 50,
          v = -1500 + j * 50;
        return [X(st), Y(mid(A[0] + d[0] * st + n[0] * v, A[1] + d[1] * st + n[1] * v)) * 0.999, -3.2 - j * 0.5];
      },
    },
    plaster('#d8d0bf'),
  );
  const floorAt = (st) => {
    const f = (st - S0) / STEP,
      i = Math.min(smooth.length - 2, Math.max(0, Math.floor(f)));
    return mix(smooth[i][1], smooth[i + 1][1], f - i);
  };
  // The wedge starts at the top station of the fictional line and runs 4 km up the valley at 35 per mille.
  const start = 3600,
    h0 = floorAt(start) + 10;
  const z = 0.06;
  const wedge = (grade, color, run = 4000) => {
    const a = [X(start), Y(h0), z],
      b = [X(start + run), Y(h0), z],
      top = [X(start + run), Y(h0 + grade * run), z];
    return {
      base: new DrawLine(s.lines, [a, b], { width: 4, color, opacity: 0.9, casing: 2.5 }),
      slope: new DrawLine(s.lines, [a, top], { width: 8, color, casing: 3 }),
      rise: new DrawLine(s.lines, [b, top], { width: 3, color, dashed: true, dash: 0.15 }),
      top,
    };
  };
  const albula = wedge(0.035, HOUSE.gold),
    gotthard = wedge(0.027, HOUSE.slate);
  const valleyEnd = 7600,
    valleyTop = floorAt(valleyEnd);
  const shortfall = Math.round((valleyTop - (h0 + 0.035 * (valleyEnd - start))) / 10) * 10;
  const ahead = new DrawLine(
    s.lines,
    profile.filter(([x]) => x >= X(start) && x <= X(valleyEnd)).map(([x, y]) => [x, y + 0.04, z]),
    { width: 9, color: HOUSE.red, glow: 1.6, casing: 3 },
  );
  const dotted = new DrawLine(
    s.lines,
    [
      [X(start), Y(h0), z],
      [X(valleyEnd), Y(h0 + 0.035 * (valleyEnd - start)), z],
    ],
    { width: 3, color: HOUSE.gold, dashed: true, dash: 0.12 },
  );
  const gap = new DrawLine(
    s.lines,
    [
      [X(valleyEnd) + 0.4, Y(h0 + 0.035 * (valleyEnd - start)), z],
      [X(valleyEnd) + 0.4, Y(valleyTop), z],
    ],
    { width: 3, color: HOUSE.red },
  );
  const label = (point, words, o) => s.pin(point, words, { leader: false, lift: 18, ...o });
  const l35 = label([X(start + 2000), Y(h0 + 70), z], '35 m UP FOR EVERY 1,000 m', { color: HOUSE.gold });
  const lAlbula = label([X(start + 2000), Y(h0 + 70), z], 'Albula line: steepest 35 per mille', {
    lift: 92,
    size: 26,
    font: s.type.regular,
  });
  const l27 = label([X(start + 3200), Y(h0 + 0.027 * 3200), z], 'Gotthard: about 27 per mille', {
    color: HOUSE.slate,
    lift: -64,
    size: 28,
  });
  const lValley = label([X(6600), Y(floorAt(6600)), z], 'THE VALLEY AHEAD', { color: HOUSE.red, lift: 30 });
  const lShort = label(
    [X(valleyEnd) + 0.4, Y((h0 + 0.035 * (valleyEnd - start) + valleyTop) / 2), z],
    `about ${shortfall} m short`,
    { color: HOUSE.red, lift: 0, size: 28 },
  );
  const lFloor = label([X(1500), Y(floorAt(1500)), z], 'Valley floor along the line', {
    lift: 26,
    size: 22,
    font: s.type.regular,
    color: HOUSE.muted,
  });
  const note = s.note(
    'Valley floor: swisstopo swissALTI3D and swissALTIRegio, lowest ground 400 m either side  ·  heights x3  ·  Gotthard about 27 per mille at its steepest (Gotthard railway)',
  );
  const camera = cameraKeys([
    [0, [-4, 30, 70], [8, 12, 0], 40],
    [8, [14, 16, 44], [20, 9, 0], 40],
    [20, [20, 15, 42], [23, 9, 0], 40],
    [28, [24, 26, 66], [24, 16, 0], 40],
    [40, [28, 27, 64], [26, 17, 0], 40],
  ]);
  return {
    models: [slab, ...behind, ground(engine, -0.02, 400, '#262e34')],
    apply(t) {
      const view = camera(t),
        px = s.frame(view);
      for (const [w, a] of [
        [albula, 4],
        [gotthard, 20],
      ]) {
        w.base.reveal(ramp(t, a, a + 2));
        w.slope.reveal(ramp(t, a + 1, a + 4));
        w.rise.reveal(ramp(t, a + 3, a + 5));
      }
      l35.update(view, px, ramp(t, 6, 7.5));
      lAlbula.update(view, px, ramp(t, 7, 8.5));
      l27.update(view, px, ramp(t, 23, 24.5));
      lFloor.update(view, px, ramp(t, 1, 3) * (1 - ramp(t, 27, 28)));
      ahead.reveal(ramp(t, 28, 32));
      lValley.update(view, px, ramp(t, 30, 31.5));
      dotted.reveal(ramp(t, 31, 34));
      gap.reveal(ramp(t, 34, 35.5));
      lShort.update(view, px, ramp(t, 35, 36.5));
      note(0.9 * ramp(t, 0.5, 2));
      return view;
    },
    numbers: { shortfall, start, h0, valleyTop },
  };
}

// ---------------------------------------------------------------- C2: gauge and curve radii
async function gaugeScene(engine, signal) {
  const s = await stage(engine, signal);
  // Part one: two track sections, metre gauge left and standard gauge right, 1 unit = 1 m, the track along z.
  const steel = new Material({ color: '#8e9296', roughness: 0.45, metalness: 0.9 });
  const sleeper = plaster('#9b8064');
  const ballast = plaster('#a39e95');
  const parts = [];
  const track = (x0, gauge, sleeperLength) => {
    const rails = [],
      ties = [];
    for (const side of [-1, 1]) {
      // A flat-bottom rail: the inner face of each head at half the gauge.
      const cx = x0 + side * (gauge / 2 + 0.0325);
      rails.push(
        box([0.065, 0.045, 0.9], [cx, 0.3125, 0]),
        box([0.016, 0.09, 0.9], [cx, 0.245, 0]),
        box([0.125, 0.02, 0.9], [cx, 0.19, 0]),
      );
    }
    // A section 0.9 m long through one sleeper, cut square like a museum model.
    ties.push(box([sleeperLength, 0.15, 0.26], [x0, 0.105, 0]));
    parts.push(createMesh(engine, mergeGeometries(rails), steel), createMesh(engine, mergeGeometries(ties), sleeper));
    parts.push(
      createMesh(
        engine,
        prism(
          [
            [x0 - sleeperLength / 2 - 0.5, -0.0],
            [x0 + sleeperLength / 2 + 0.5, 0],
            [x0 + sleeperLength / 2 + 0.1, 0.13],
            [x0 - sleeperLength / 2 - 0.1, 0.13],
          ],
          0.9,
        ),
        ballast,
      ),
    );
  };
  track(-1.6, 1.0, 1.8);
  track(1.7, 1.435, 2.6);
  const dimension = (x0, gauge, color) => {
    const y = 0.48,
      a = [x0 - gauge / 2, y, 0.46],
      b = [x0 + gauge / 2, y, 0.46];
    return [
      new DrawLine(s.lines, [a, b], { width: 2.5, color }),
      new DrawLine(
        s.lines,
        [
          [a[0], 0.33, 0.46],
          [a[0], 0.55, 0.46],
        ],
        { width: 2, color },
      ),
      new DrawLine(
        s.lines,
        [
          [b[0], 0.33, 0.46],
          [b[0], 0.55, 0.46],
        ],
        { width: 2, color },
      ),
    ];
  };
  const dimMetre = dimension(-1.6, 1.0, HOUSE.red),
    dimStandard = dimension(1.7, 1.435, HOUSE.slate);
  const pMetre = s.pin([-1.6, 0.5, 0.46], '1,000 mm', { leader: false, lift: 6, color: HOUSE.red, size: 34 });
  const pStandard = s.pin([1.7, 0.5, 0.46], '1,435 mm', { leader: false, lift: 6, color: HOUSE.slate, size: 34 });
  const nMetre = s.pin([-1.6, 0.0, 0.6], 'METRE GAUGE  ·  RHAETIAN RAILWAY', { leader: false, lift: -40, size: 22 });
  const nStandard = s.pin([1.7, 0.0, 0.6], 'STANDARD GAUGE  ·  GOTTHARD', { leader: false, lift: -40, size: 22 });

  // Part two, 200 m away: the valley floor at the film's station, 1 unit = 1 m, radii drawn on the ground.
  const info = await (await fetch(valleyAsset('terrain/terrain.json'), { signal })).json();
  const track2 = await (await fetch(valleyAsset('track-centreline.json'), { signal })).json();
  const g = info.grids.near;
  const raw = new Uint16Array(await (await fetch(valleyAsset('terrain/' + g.natural), { signal })).arrayBuffer());
  const near = (x, z) => {
    const fx = Math.min(Math.max((x - g.origin[0]) / g.spacing, 0), g.width - 1.001),
      fz = Math.min(Math.max((z - g.origin[1]) / g.spacing, 0), g.height - 1.001);
    const i = Math.floor(fx),
      j = Math.floor(fz),
      a = fx - i,
      b = fz - j,
      k = j * g.width + i,
      h = (q) => 500 + raw[q] / 16;
    return (h(k) * (1 - a) + h(k + 1) * a) * (1 - b) + (h(k + g.width) * (1 - a) + h(k + g.width + 1) * a) * b;
  };
  const stop = track2.station.stop.position;
  const OFF = [2000, 0, 0]; // the valley model sits 2 km east of the sections
  const C = [stop[0], stop[2]],
    H0 = near(...C);
  const P = (x, z, lift = 0) => [x - C[0] + OFF[0], near(x, z) - H0 + lift, z - C[1] + OFF[2]];
  const valley = fieldMeshes(
    engine,
    { columns: 301, rows: 301, point: (i, j) => P(C[0] - 600 + i * 4, C[1] - 600 + j * 4) },
    plaster(),
  );
  const circle = (r, color, width) => {
    const pts = [];
    for (let k = 0; k <= 180; k++) {
      const a = (k / 180) * 2 * Math.PI;
      pts.push(P(C[0] + r * Math.cos(a), C[1] + r * Math.sin(a), 1.5));
    }
    return new DrawLine(s.lines, pts, { width, color, bias: 0.001 });
  };
  const r120 = circle(120, HOUSE.gold, 4),
    r100 = circle(100, HOUSE.gold, 2.5),
    r45 = circle(45, HOUSE.red, 4);
  const centre = P(C[0], C[1], 2);
  const radius = (r, angle, color) =>
    new DrawLine(s.lines, [centre, P(C[0] + r * Math.cos(angle), C[1] + r * Math.sin(angle), 2)], {
      width: 2,
      color,
      dashed: true,
      dash: 3,
    });
  const rad120 = radius(120, -0.5, HOUSE.gold),
    rad45 = radius(45, 2.4, HOUSE.red);
  const lAlbula = s.pin(P(C[0] + 120 * Math.cos(-0.5), C[1] + 120 * Math.sin(-0.5), 2), 'ALBULA: ABOUT 100–120 m', {
    color: HOUSE.gold,
  });
  const lBernina = s.pin(P(C[0] + 45 * Math.cos(2.4), C[1] + 45 * Math.sin(2.4), 2), 'BERNINA: 45 m', {
    color: HOUSE.red,
  });
  const note = s.note(
    'Curve radii drawn to scale on the film valley floor (swisstopo swissALTI3D)  ·  radii: ICOMOS 2008, Landwasser Viaduct 100 m',
  );
  const sections = cameraKeys([
    [0, [-0.5, 2.0, 4.7], [0.05, 0.2, 0], 40],
    [14, [0.5, 1.8, 4.4], [0.05, 0.2, 0], 40],
  ]);
  const floor = cameraKeys([
    [14, [OFF[0] - 140, 360, 330], [OFF[0], 0, 0], 40],
    [34, [OFF[0] + 120, 300, 300], [OFF[0], 0, 0], 40],
  ]);
  // A cut at 14 s from the sections to the valley floor; each part keeps moving on its own path.
  const camera = (t) => (t < 14 ? sections(t) : floor(t));
  return {
    // A lit bench under the sections and a soft backdrop behind them, so the frame is filled and the steel reads against it.
    models: [
      ...parts,
      ...valley,
      ground(engine, -0.002, 30, '#566068'),
      createMesh(engine, box([30, 8, 0.02], [0, 3.5, -1.1]), new Material({ color: '#3d474f', shading: 'basic' })),
    ],
    apply(t) {
      const view = camera(t),
        px = s.frame(view);
      dimMetre.forEach((l) => l.reveal(ramp(t, 2, 3.5)));
      dimStandard.forEach((l) => l.reveal(ramp(t, 4, 5.5)));
      const first = 1 - ramp(t, 13, 14);
      pMetre.update(view, px, ramp(t, 3, 4) * first);
      pStandard.update(view, px, ramp(t, 5, 6) * first);
      nMetre.update(view, px, ramp(t, 1, 2) * first);
      nStandard.update(view, px, ramp(t, 1.5, 2.5) * first);
      r120.reveal(ramp(t, 17, 20));
      r100.reveal(ramp(t, 18, 21), 0.7);
      rad120.reveal(ramp(t, 20, 21));
      lAlbula.update(view, px, ramp(t, 20.5, 22));
      r45.reveal(ramp(t, 24, 27));
      rad45.reveal(ramp(t, 26, 27));
      lBernina.update(view, px, ramp(t, 26.5, 28));
      note(0.9 * ramp(t, 15, 16.5));
      return view;
    },
  };
}

// ---------------------------------------------------------------- C6: the spiral line, Bergün to Preda
async function spiralScene(engine, signal) {
  const s = await stage(engine, signal);
  const data = await (await fetch(asset('albula.json'), { signal })).json();
  const grid = await loadGrid(data.grid, signal);
  const E0 = (data.berguen[0] + data.preda[0]) / 2,
    N0 = (data.berguen[1] + data.preda[1]) / 2,
    H0 = 1300;
  const K = 1 / 100; // 1 unit = 100 m, true scale
  const world = (e, n, h) => [(e - E0) * K, (h - H0) * K, -(n - N0) * K];
  // The ghosted step: 6 km x 7 km of 10 m survey round the line.
  const W0 = E0 - 3000,
    N1 = N0 + 3500;
  const cols = 601,
    rows = 701;
  const terrainMaterial = plaster('#c7bfae', { transparent: true, opacity: 1, depthWrite: true });
  const terrain = fieldMeshes(
    engine,
    { columns: cols, rows, point: (i, j) => world(W0 + i * 10, N1 - j * 10, heightAt(grid, W0 + i * 10, N1 - j * 10)) },
    terrainMaterial,
  );
  // The track in 3D: on the ground in the open and on bridges, straight between the portals inside each tunnel.
  const pieces = data.alignment;
  const flat = [];
  for (const w of pieces)
    for (const p of flat.length ? w.line.slice(1) : w.line) flat.push({ p, tunnel: w.tunnel, bridge: w.bridge });
  const chain = [0];
  for (let i = 1; i < flat.length; i++)
    chain.push(chain[i - 1] + Math.hypot(flat[i].p[0] - flat[i - 1].p[0], flat[i].p[1] - flat[i - 1].p[1]));
  const heights = flat.map((f) => (f.tunnel || f.bridge ? NaN : heightAt(grid, ...f.p)));
  heights[0] = heightAt(grid, ...flat[0].p);
  heights[heights.length - 1] = heightAt(grid, ...flat.at(-1).p);
  for (let i = 0; i < heights.length; i++)
    if (Number.isNaN(heights[i])) {
      let a = i - 1,
        b = i;
      while (Number.isNaN(heights[b])) b++;
      for (let k = i; k < b; k++)
        heights[k] = mix(heights[a], heights[b], (chain[k] - chain[a]) / (chain[b] - chain[a]));
      i = b;
    }
  // Even the grade out: a line never climbs faster than its ruling gradient, so smooth over 300 m.
  const graded = heights.map((_, i) => {
    let sum = 0,
      w = 0;
    for (let k = i; k >= 0 && chain[i] - chain[k] < 150; k--) (sum += heights[k]), w++;
    for (let k = i + 1; k < heights.length && chain[k] - chain[i] < 150; k++) (sum += heights[k]), w++;
    return sum / w;
  });
  const track = flat.map((f, i) => world(f.p[0], f.p[1], graded[i] + 4));
  const trackLength = chain.at(-1);
  const straight = Math.hypot(flat.at(-1).p[0] - flat[0].p[0], flat.at(-1).p[1] - flat[0].p[1]);
  const rise = graded.at(-1) - graded[0];
  // Runs: the open line drawn solid, tunnels dashed and seen through the ground.
  const runs = [];
  for (let i = 1, from = 0; i <= flat.length; i++)
    if (i === flat.length || flat[i].tunnel !== flat[from].tunnel) {
      runs.push({
        tunnel: flat[from].tunnel,
        from: chain[from],
        points: track.slice(Math.max(0, from - (from ? 1 : 0)), i),
      });
      from = i;
    }
  const drawn = runs.map((r) => ({
    ...r,
    line: new DrawLine(
      s.lines,
      r.points,
      r.tunnel
        ? { width: 4, color: HOUSE.gold, onTop: true, dashed: true, dash: 0.12, opacity: 0.85 }
        : { width: 5, color: HOUSE.gold, bias: 0.003, glow: 1.4 },
    ),
  }));
  const A = track[0],
    B = track.at(-1);
  const steep = new DrawLine(s.lines, [A, B], { width: 7, color: HOUSE.red, onTop: true, glow: 2.4 });
  const steepGrade = Math.round((rise / straight) * 1000);
  const pBerguen = s.pin(A, 'BERGÜN', { lift: 50 });
  const pPreda = s.pin(B, 'PREDA', { lift: 50 });
  const pSteep = s.pin(lerp3(A, B, 0.5), `${steepGrade} m UP PER km  ·  TOO STEEP`, {
    color: HOUSE.red,
    leader: false,
    lift: 18,
  });
  const pRise = s.pin(
    lerp3(A, B, 0.5),
    `${Math.round(rise / 10) * 10} m higher, ${(straight / 1000).toFixed(1)} km away`,
    { leader: false, lift: -10, size: 22, font: s.type.regular },
  );
  const counter = s.caption('', 34);
  const counterNote = s.caption('', 26, s.type.regular);
  // The train: a locomotive and two cars in house red, riding the line through the spiral.
  const red = plaster(HOUSE.red, { roughness: 0.6 });
  const cars = [0, 1, 2].map(() => createMesh(engine, box([0.13, 0.11, 0.42], [0, 0.07, 0]), red));
  // Which tunnel is a spiral: the one whose end lies above its start and whose path turns most.
  const tunnels = drawn.filter((r) => r.tunnel);
  const turn = (pts) => {
    let a = 0;
    for (let i = 2; i < pts.length; i++) {
      const u = sub(pts[i - 1], pts[i - 2]),
        v = sub(pts[i], pts[i - 1]);
      a += Math.atan2(u[0] * v[2] - u[2] * v[0], u[0] * v[0] + u[2] * v[2]);
    }
    return Math.abs(a);
  };
  const spiral = tunnels.reduce((best, r) => (turn(r.points) > turn(best.points) ? r : best), tunnels[0]);
  const sc = spiral.points.reduce((acc, p) => add(acc, scale(p, 1 / spiral.points.length)), [0, 0, 0]);
  const pSpiral = s.pin(add(sc, [0, 2.5, 0]), 'SPIRAL TUNNEL', { color: HOUSE.gold });
  const trackCum = lengths(track);
  const note = s.note(
    `Terrain: swisstopo swissALTIRegio 10 m  ·  line: © OpenStreetMap contributors (ODbL)  ·  ${(trackLength / 1000).toFixed(1)} km of track for ${(straight / 1000).toFixed(1)} km as the crow flies`,
  );
  const camera = cameraKeys([
    [0, [-34, 48, 52], [0, 0, 0], 40],
    [12, [-30, 40, 46], [0, 1, 0], 40],
    [28, [30, 38, 44], [2, 2, 0], 40],
    [33, add(sc, [-6, 4, 6]), sc, 40],
    [48, add(sc, [5, 3.4, 6.5]), add(sc, [0, 0.4, 0]), 40],
  ]);
  return {
    models: [...terrain, ...cars, ground(engine, (1000 - H0) * K, 400)],
    apply(t) {
      const view = camera(t),
        px = s.frame(view);
      steep.reveal(ramp(t, 5, 7.5), 1 - ramp(t, 15, 19));
      pBerguen.update(view, px, ramp(t, 1.5, 3) * (1 - ramp(t, 30, 31)));
      pPreda.update(view, px, ramp(t, 2.5, 4) * (1 - ramp(t, 30, 31)));
      pSteep.update(view, px, ramp(t, 7.5, 9) * (1 - ramp(t, 14, 15.5)));
      pRise.update(view, px, ramp(t, 8.5, 10) * (1 - ramp(t, 14, 15.5)));
      const drawnTo = ramp(t, 14, 28) * trackLength;
      for (const r of drawn) r.line.reveal((drawnTo - r.from) / Math.max(1, r.line.length * 100), r.tunnel ? 0.85 : 1);
      const km = (drawnTo / 1000).toFixed(1);
      setText(counter, `${km} km of track`);
      counter([80, 430], ramp(t, 14, 15) * (1 - ramp(t, 30, 31)));
      setText(counterNote, 'still climbing only 35 m per km');
      counterNote([80, 388], ramp(t, 16, 17) * (1 - ramp(t, 30, 31)));
      // The cutaway: the ground turns to glass and the train circles inside the mountain.
      const ghost = ramp(t, 30, 33);
      terrainMaterial.opacity = 1 - 0.78 * ghost;
      terrainMaterial.depthWrite = ghost < 0.5;
      pSpiral.update(view, px, ramp(t, 33, 34.5));
      const sTrain =
        mix(spiral.from - 300, spiral.from + spiral.line.length * 100 + 300, ramp(t, 33, 48)) / trackLength;
      cars.forEach((car, k) => {
        const along = clamp(sTrain) * trackCum.at(-1) - k * 0.45;
        const p = at(track, trackCum, along),
          q = at(track, trackCum, along + 0.05);
        car.root.setPosition(p);
        car.root.setRotation([0, Math.atan2(q[0] - p[0], q[2] - p[2]), 0]);
        car.root.visible = t > 32;
      });
      note(0.9 * ramp(t, 0.5, 2));
      return view;
    },
    numbers: { trackLength, straight, rise, steepGrade },
  };
}

// ---------------------------------------------------------------- C11: protective planting
async function plantingScene(engine, signal) {
  const s = await stage(engine, signal);
  const { generateConiferMesh, coniferForm } = await import('@margoengine/procedural/conifers');
  const data = await (await fetch(asset('albula.json'), { signal })).json();
  const grid = await loadGrid(data.grid, signal);
  // A bare slope above the Albula line: the steepest 400 m square within 1 km of Bergün, from the 10 m survey.
  const [e0, n0] = data.berguen;
  let best = null;
  for (let de = -1000; de <= 1000; de += 100)
    for (let dn = -1000; dn <= 1000; dn += 100) {
      const e = e0 + de,
        n = n0 + dn,
        rise =
          Math.abs(heightAt(grid, e + 200, n) - heightAt(grid, e - 200, n)) +
          Math.abs(heightAt(grid, e, n + 200) - heightAt(grid, e, n - 200));
      const slope = rise / 400;
      if (!best || Math.abs(slope - 0.6) < Math.abs(best.slope - 0.6)) best = { e, n, slope };
    }
  const H0 = heightAt(grid, best.e, best.n);
  const P = (e, n) => [e - best.e, heightAt(grid, e, n) - H0, -(n - best.n)];
  const slope = fieldMeshes(
    engine,
    { columns: 121, rows: 121, point: (i, j) => P(best.e - 120 + i * 2, best.n + 120 - j * 2) },
    plaster(),
  );
  const SPECIES = [
    ['western-white-pine', '#5f7b5d'], // standing in for Swiss stone pine
    ['grand-fir', '#4e6b50'], // for Norway spruce
    ['western-larch', '#8aa167'], // for European larch
  ];
  const AGES = [3, 5, 8, 12, 17, 24];
  const shapes = SPECIES.map(([species, color]) => ({
    canopy: plaster(color, { roughness: 0.85, side: 'double' }),
    trunk: plaster('#6f5d4c'),
    ages: AGES.map((age, k) => ({
      age,
      height: coniferForm(species, { age }).height,
      mesh: generateConiferMesh(species, { age, detail: 0, seed: 11 + k }),
    })),
  }));
  const random = rng(4417);
  const trees = [];
  for (let k = 0; k < 900; k++) {
    const x = (random() - 0.5) * 170,
      z = (random() - 0.5) * 170;
    const kind = shapes[k % 3];
    const ground = P(best.e + x, best.n - z);
    const planted = random() * 0.35;
    const canopy = createMesh(engine, kind.ages[0].mesh.canopy, kind.canopy),
      trunk = createMesh(engine, kind.ages[0].mesh.trunk, kind.trunk);
    for (const m of [canopy, trunk]) m.root.setPosition(ground).setRotation([0, random() * 6.28, 0]);
    trees.push({ kind, planted, canopy, trunk, stage: 0 });
  }
  const years = s.caption('', 34);
  const caption = s.caption('149,000 SEEDLINGS ALONG THE ALBULA LINE', 28);
  const species = s.caption('Swiss stone pine, spruce and larch (illustration)', 24, s.type.regular);
  const note = s.note('Slope: swisstopo swissALTIRegio near Bergün  ·  count: Rhaetian Railway history (S3)');
  const camera = cameraKeys([
    [0, [-95, 62, 120], [0, 4, 0], 38],
    [14, [-70, 52, 105], [0, 6, 0], 38],
  ]);
  return {
    models: [...slope, ...trees.flatMap((t) => [t.canopy, t.trunk])],
    apply(t) {
      const view = camera(t);
      s.frame(view);
      const year = 25 * ramp(t, 1, 13);
      for (const tree of trees) {
        const age = Math.max(0, year - tree.planted * 25 * 0.4);
        const visible = age > 0.5;
        tree.canopy.root.visible = tree.trunk.root.visible = visible;
        if (!visible) continue;
        let k = 0;
        while (k < AGES.length - 1 && AGES[k + 1] <= age) k++;
        const shape = tree.kind.ages[k];
        if (tree.stage !== k) {
          tree.canopy.setGeometry(shape.mesh.canopy);
          tree.trunk.setGeometry(shape.mesh.trunk);
          tree.stage = k;
        }
        const h = coniferForm(SPECIES[shapes.indexOf(tree.kind)][0], { age: Math.max(1, age) }).height;
        const f = Math.max(0.05, h / shape.height);
        tree.canopy.root.setScale([f, f, f]);
        tree.trunk.root.setScale([f, f, f]);
      }
      setText(years, `${Math.floor(year)} years after planting`);
      years([80, 430], ramp(t, 0.5, 1.5));
      caption([80, 386], ramp(t, 1, 2));
      species([80, 352], ramp(t, 1.5, 2.5));
      note(0.9 * ramp(t, 0.5, 2));
      return view;
    },
  };
}

// ---------------------------------------------------------------- C13: the coal chart
async function coalScene(engine, signal) {
  const s = await stage(engine, signal);
  // Only the sourced figures: imports 1915 = 100 and 1918 below two thirds of it (S18, "fell by more than a third");
  // price 1914 = 1 and 1920 = 10 times (S19, "rose tenfold"). No year between is drawn.
  const bars = [
    { x: -4.4, value: 1, color: HOUSE.plaster, year: '1915', group: 0 },
    { x: -2.6, value: 2 / 3, color: HOUSE.plaster, year: '1918', group: 0, open: true },
    { x: 2.6, value: 0.1, color: HOUSE.plaster, year: '1914', group: 1 },
    { x: 4.4, value: 1, color: HOUSE.red, year: '1920', group: 1 },
  ];
  const H = 4.2;
  const step = await (await fetch(asset('albula.json'), { signal })).json();
  const relief = await loadGrid(step.grid, signal);
  const backdrop = fieldMeshes(
    engine,
    {
      columns: 201,
      rows: 121,
      // 8 km x 4.8 km of the step at 40 m, 1 unit = 250 m, standing 6 to 25 units behind the bars.
      point: (i, j) => {
        const e = relief.west + i * 40,
          n = relief.north - 2000 - j * 40;
        return [(i - 100) * 0.16, (heightAt(relief, e, n) - 1350) / 250 - 1.5, -6 - (120 - j) * 0.16];
      },
    },
    plaster('#8e877b'),
  );
  const meshes = bars.map((b) => {
    const m = createMesh(engine, box([1.2, 1, 1.2], [0, 0.5, 0]), plaster(b.color));
    m.root.setPosition([b.x, 0, 0]);
    return m;
  });
  const top = new DrawLine(
    s.lines,
    [
      [-3.2, H * (2 / 3), 0.62],
      [-2.0, H * (2 / 3), 0.62],
    ],
    { width: 3, color: HOUSE.gold, dashed: true, dash: 0.1 },
  );
  const ref = new DrawLine(
    s.lines,
    [
      [-5.0, H, 0.62],
      [-2.0, H, 0.62],
    ],
    { width: 2, color: HOUSE.muted, dashed: true, dash: 0.1 },
  );
  const years = bars.map((b) =>
    s.pin([b.x, 0, 0.7], b.year, { leader: false, lift: -44, size: 28, font: s.type.regular }),
  );
  const heads = [
    s.pin([-3.5, H + 0.9, 0], 'COAL IMPORTS', { leader: false, lift: 0, size: 32 }),
    s.pin([3.5, H + 0.9, 0], 'PRICE OF COAL', { leader: false, lift: 0, size: 32 }),
  ];
  const third = s.pin([-2.6, H * (2 / 3), 0.6], 'down by more than a third', {
    leader: false,
    lift: 16,
    color: HOUSE.gold,
    size: 26,
  });
  const ten = s.pin([4.4, H, 0.6], 'ten times higher', { leader: false, lift: 16, color: HOUSE.red, size: 30 });
  const source = s.note(
    'Sources: 1914-1918-online, "Wartime and Post-war Economies (Switzerland)"  ·  Swiss National Museum, "Electrifying the SBB" (2020)',
    null,
    22,
  );
  const camera = cameraKeys([
    [0, [-2.5, 4.2, 15.5], [0, 2.3, 0], 40],
    [23, [2.5, 4.0, 15], [0, 2.4, 0], 40],
  ]);
  return {
    models: [...meshes, ...backdrop, ground(engine, 0, 60, '#0b0f12')],
    apply(t) {
      const view = camera(t),
        px = s.frame(view);
      const grow = [ramp(t, 1, 3), ramp(t, 3, 6), ramp(t, 9, 11), ramp(t, 11, 16)];
      bars.forEach((b, k) => {
        meshes[k].root.setScale([1, Math.max(0.001, b.value * H * grow[k]), 1]);
        meshes[k].root.visible = grow[k] > 0.002;
      });
      ref.reveal(ramp(t, 3, 4), 0.6);
      top.reveal(ramp(t, 5.5, 6.5));
      third.update(view, px, ramp(t, 6, 7));
      ten.update(view, px, ramp(t, 15.5, 16.5));
      years.forEach((y, k) => y.update(view, px, ramp(t, k < 2 ? 0.5 : 8.5, k < 2 ? 1.5 : 9.5)));
      heads[0].update(view, px, ramp(t, 0, 1));
      heads[1].update(view, px, ramp(t, 8, 9));
      source(0.9 * ramp(t, 1, 2));
      return view;
    },
  };
}

// ---------------------------------------------------------------- cards on their own: over contours of real terrain
async function cardScene(engine, signal, card) {
  const s = await stage(engine, signal);
  const data = await (await fetch(asset('albula.json'), { signal })).json();
  const grid = await loadGrid(data.grid, signal);
  const { contour2D } = await import('@margoengine/sciviz/contour2d');
  // Contours every 50 m of the Bergün-Preda step, drawn faint on the ink: the house background for cards.
  const N = 200,
    x = [],
    y = [],
    values = [];
  for (let i = 0; i < N; i++) x.push(i), y.push(i);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) values.push(heightAt(grid, grid.west + i * 40, grid.north - j * 40));
  const levels = [];
  for (let h = 1100; h < 3400; h += 50) levels.push(h);
  const contours = await contour2D({ x, y, values }, { levels, signal });
  for (const iso of contours.lines) {
    const major = iso.level % 250 === 0;
    if (iso.level % 100) continue;
    const line = s.lines.add(
      new Line({
        positions: iso.points.flatMap(([a, b]) => [a - N / 2, 0, b - N / 2]),
        width: major ? 1.4 : 0.8,
        opacity: major ? 0.1 : 0.045,
      }),
    );
    line.material.color.set(linear(HOUSE.paper));
  }
  const cards = await houseCards(
    engine,
    [{ card, from: 0.3, to: DURATION - 0.2, number: Number(params.get('chapter') ?? 1) }],
    { signal },
  );
  const camera = cameraKeys([
    [0, [-12, 95, 55], [0, 0, 0], 40],
    [GRAPHIC.seconds, [6, 90, 50], [6, 0, -3], 40],
  ]);
  return {
    models: [],
    apply(t) {
      const view = camera(t);
      cards.apply(view, t);
      return view;
    },
  };
}

const SCENES = {
  'c3-map': mapScene,
  'c1-gradient': gradientScene,
  'c2-gauge': gaugeScene,
  'c6-spiral': spiralScene,
  'c11-planting': plantingScene,
  'c13-coal': coalScene,
};

/** The film shell's `build` (film.js openFilm) for the graphic named by ?shot=. */
export async function buildGraphics(engine) {
  const controller = new AbortController();
  const scene = SCENES[GRAPHIC.name]
    ? await SCENES[GRAPHIC.name](engine, controller.signal)
    : await cardScene(engine, controller.signal, GRAPHIC.name);
  return {
    models: scene.models,
    cues: [],
    apply: (t) => scene.apply(Math.max(t, 0)),
    inspection: { graphic: GRAPHIC.name, graphics: GRAPHICS, numbers: scene.numbers ?? null },
    dispose: () => controller.abort(),
  };
}
