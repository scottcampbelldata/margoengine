// Temperate broadleaf meshes (`@margoengine/procedural/broadleaves`): English oak, European beech and black alder at
// any age, leafed or bare, each at three detail levels plus an imposter (a billboard cloud: 16 clusters of leaf cards
// on three crossed boards each, every board with its own baked view) for the far ring. Sizes and crowns come from `@margoengine/procedural/broadleaf-species` (Hemery's crown width
// line, a Chapman-Richards height curve); the sources are listed there and in docs/clean-room.md.
//
// How the tree is built (our own construction, from the published growth descriptions only):
// - Scaffold: the trunk forks into 4 to 7 limbs (an oak; fewer for a leader-bearing alder), each a kinked path that
//   restarts growth every 0.5 to 1.5 m, flat low in the crown and steeper high, flattening and drooping toward its tip
//   (Eaton et al. 2016; Buck-Sorlin and Bell 2000; Barthelemy and Caraglio 2007). Each limb owns 2 to 4 flattened
//   foliage masses inside the crown envelope; the spaces between masses are the sky gaps.
// - Twigs: space colonisation (Runions, Lane and Prusinkiewicz 2007, "Modeling trees with a space colonization
//   algorithm", Eurographics Workshop on Natural Phenomena) from the limbs toward attraction points placed in the
//   masses, with an upward tropism term; a spatial hash finds each point's nearest node, and the number of distance
//   tests is returned as the work count.
// - Radii: the pipe model (Shinozaki, Yoda, Hozumi and Kira 1964, "A quantitative analysis of plant form", Japanese
//   Journal of Ecology 14): r^n at a fork is the sum of its children's r^n, n 2.4, scaled so breast height has the
//   stem's diameter; the wood is meshed with `@margoengine/procedural/tree-mesh`.
// - Light and shedding: the shadow-propagation field of Palubicki, Horel, Longay, Runions, Lane, Mech and Prusinkiewicz
//   2009, "Self-organizing tree models for image synthesis", ACM TOG 28(3): every tip shades a pyramid of voxels under
//   it; tips in deep shade are cut off with their dead branches, so the inside of the crown shows bare limbs and the
//   leaves sit in an outer shell.
// - Foliage: alpha-cut spray cards (a code-drawn leaf atlas: lobed oak leaves on twigs, in four variants and three
//   light levels), tilted 40 to 65 degrees from flat (broadleaf leaves are planophile to plagiophile; Pisek et al.
//   2013) with steep cross cards between; the card count follows the leaf area index. Normals blend each card's own
//   normal with the direction out of its own foliage mass, not the whole crown's centre.
// - Levels: the middle level keeps trunk and limbs and about one card in five, chosen by visibility: cards are counted
//   by the pixels they win in 12 low views of the near tree, each foliage mass keeps cards in proportion to what it
//   shows, its cards are split into cells of equal visibility and one card a cell is drawn with odds equal to its
//   visibility (stratified pruning, Cook and Halstead 2006, and Cook, Halstead, Planck and Ryu 2007, "Stochastic
//   simplification of aggregate detail", ACM TOG 26(3); pruning by occlusion, Neubert, Pirk, Deussen and Dachsbacher
//   2011). A kept card takes its cell's area (Remolar et al. 2002), grown about its centre, and each mass's cards are
//   then scaled until the mass shows as much inside the near outline as the near tree does (Gasch et al. 2018). Random
//   every-k-th cards at one width cannot match both: they sample all cards, not the visible ones, so they come out
//   darker. The far level is
//   a billboard cloud (Decoret, Durand, Sillion and Dorsey 2003, "Billboard clouds for extreme model simplification",
//   ACM TOG 22(3); Behrendt, Colditz, Franzke, Kopf and Deussen 2005, "Realistic real-time rendering of landscapes
//   using billboard clouds", Computer Graphics Forum 24(3); Fuhrmann, Umlauf and Mantler 2005): the near cards in 16
//   clusters (farthest-point seeds, Gonzalez 1985, then Lloyd 1982), three crossed boards through each centroid on a
//   fixed spread of frames (golden angle, Vogel 1979; R2 sequence, Roberts 2018), each board an orthographic albedo
//   bake of its cluster's cards and nearby limbs with a coverage-matched alpha cut (Castano 2010), all boards scaled by
//   one size solved so boards and stem cover what the near tree covers. The stem is the far ring's own wood.
import { geometryData, type GeometryData } from '@margoengine/geometry/utils';
import {
  BROADLEAF_SPECIES,
  broadleafForm,
  type BroadleafForm,
  type BroadleafFormOptions,
  type BroadleafSpecies,
  type BroadleafSpeciesData,
} from './broadleaf-species.js';
import { meshTree, type TreeMeshSkeleton } from './tree-mesh.js';

export * from './broadleaf-species.js';

/** What stands: a leafed tree or a bare (winter or dead) one. */
export type BroadleafCondition = 'live' | 'bare';

/** Options of {@link generateBroadleafMesh}. */
export interface BroadleafMeshOptions extends BroadleafFormOptions {
  /** 2 near (all wood, all cards), 1 middle (trunk and limbs, about one card in five chosen by visibility, grown to keep the near coverage), 0 far (stem only). Default 2. */
  readonly detail?: 0 | 1 | 2;
  /** Leafed or bare. Default 'live'. */
  readonly condition?: BroadleafCondition;
  /** Unsigned 32-bit seed for the limbs, masses, twigs and cards. Default 1. */
  readonly seed?: number;
  /** Side of the leaf atlas image in pixels, a power of two from 128 to 1024. Default 512. */
  readonly atlasSize?: number;
}

/** An RGBA8 image, rows top to bottom. */
export interface BroadleafImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/** A broadleaf mesh in metres, standing on y = 0 at the origin. */
export interface BroadleafMesh {
  /** Stem, limbs and twigs (what the detail level keeps). */
  readonly trunk: GeometryData;
  /** Leaf cards, uvs into `atlas`; empty on a bare tree. */
  readonly canopy: GeometryData;
  /** The size and crown it was built from. */
  readonly form: BroadleafForm;
  /** The limbs the trunk forks into. */
  readonly limbs: number;
  /** Foliage masses (flattened ellipsoids) across the crown. */
  readonly masses: number;
  /** Leaf area in square metres: the cards' area times the leaf atlas' alpha cover. */
  readonly leafArea: number;
  /** The crown's envelope and the sun's extinction in it (see {@link BroadleafCrownLight}); undefined on a bare tree. */
  readonly crown?: BroadleafCrownLight;
  /** Point to node distance tests the growth made (a work count). */
  readonly distanceTests: number;
  /** The grown skeleton, every node (metres, parent first), with its pipe-model radii and branch orders. */
  readonly skeleton: Required<TreeMeshSkeleton>;
  /**
   * The leaf atlas: leaf tiles in the top half (4 variants by 3 light rows, which the cards pick by their light in the
   * crown and which hold the same colours: the leaves' measured albedo); the bottom half is empty.
   */
  readonly atlas: BroadleafImage;
}

const BREAST = 1.37,
  PIPE = 2.4,
  TILE_COLS = 4,
  TILE_ROWS = 3,
  // A spray tile is drawn to cover this share of itself with leaves, with at most this many shoots.
  SPRAY_COVER = 0.5,
  SPRAY_MAX_SHOOTS = 40,
  POINTS = 2200,
  NODE_CAP = 9000,
  // The middle level: at most MIDDLE_CARDS cards and MIDDLE_TRIANGLES with its wood, a card budgeted at four triangles
  // (it draws two since KB-PROCEDURAL-WINDING1; the budget kept the middle ring's cards as they were),
  // judged from MIDDLE_VIEWS directions (0 to 37 degrees up) at MIDDLE_CELLS pixels to a card's side, its sizes solved
  // in at most MIDDLE_PASSES passes. Its cards are at most half the near ones, and its wood at most MIDDLE_WOOD
  // triangles (the thinnest first-order limb ends go first), so a tree of many limbs keeps cards to cover its crown.
  MIDDLE_CARDS = 800,
  MIDDLE_TRIANGLES = 4000,
  MIDDLE_WOOD = 1500,
  MIDDLE_VIEWS = 12,
  MIDDLE_CELLS = 5,
  MIDDLE_PASSES = 6,
  // How far, in mass radii, a sampled spot may lie outside every foliage mass before a fill mass goes there.
  FILL_GAP = 1;

function random(seed: number): () => number {
  let s = (Math.imul(seed >>> 0, 2654435761) + 97) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t,
  clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x)),
  smooth = (a: number, b: number, x: number) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  },
  toSrgb = (c: number) => {
    const v = clamp(c, 0, 1);
    return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  },
  toLinear = (b: number) => {
    const v = b / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };

// ---------------------------------------------------------------------------------------------------------------
// The leaf atlas.

// The share of a spray tile its leaf outlines cover, on a 48 by 48 mask: the leaf body of drawLeaves, without lobes.
function maskCover(leaves: readonly { x: number; y: number; a: number; len: number }[], lw: number, t: number): number {
  const N = 48,
    k = t / N,
    hit = new Uint8Array(N * N);
  for (const lf of leaves) {
    const ca = Math.cos(lf.a),
      sa = Math.sin(lf.a),
      reach = lf.len + lw;
    for (let gy = Math.max(0, Math.floor((lf.y - reach) / k)); gy <= Math.min(N - 1, (lf.y + reach) / k); gy++)
      for (let gx = Math.max(0, Math.floor((lf.x - reach) / k)); gx <= Math.min(N - 1, (lf.x + reach) / k); gx++) {
        const dx = (gx + 0.5) * k - lf.x,
          dy = (gy + 0.5) * k - lf.y,
          along = (dx * ca + dy * sa) / lf.len,
          across = (-dx * sa + dy * ca) / (lw / 2);
        if (along >= 0 && along <= 1 && Math.abs(across) <= Math.sin(Math.PI * along ** 0.85) ** 0.8)
          hit[gy * N + gx] = 1;
      }
  }
  return hit.reduce((a, b) => a + b, 0) / (N * N);
}

function drawLeaves(sp: BroadleafSpeciesData, size: number): { image: BroadleafImage; cover: Float64Array } {
  const t = size / 4,
    width = size,
    height = size * 2,
    data = new Uint8Array(width * height * 4),
    cover = new Float64Array(TILE_COLS * TILE_ROWS);
  const ll = Math.max(3, (t * sp.leaf[0]) / sp.spray),
    lw = ll * (sp.leaf[1] / sp.leaf[0]),
    lobes = sp.leaf[2];
  for (let v = 0; v < TILE_COLS; v++) {
    const rand = random(1000 + v * 7);
    // The spray: a twig up the tile's middle with shoots off it on alternate sides, each shoot's leaves on its
    // outer `shoot[1]` share, alternate, one at the tip (oak leaves crowd at the shoot's end, Buck-Sorlin and Bell
    // 2000). Leaves are their measured size on a tile `spray` metres across, and the tile takes as many shoots as
    // fill about half of it (KB-PROCEDURAL-OAKBLOB1: a fixed 30 per cent leaf on a card sized from the crown drew
    // oak leaves 3.5 times their length).
    const [perShoot, span, reach] = sp.shoot,
      shootLen = ll * reach,
      bend = (rand() - 0.5) * 0.3,
      main = { x: t * 0.5, y: t * 0.97, a: bend, len: t * 0.8 },
      jitter = Array.from({ length: 4 * SPRAY_MAX_SHOOTS + perShoot * 3 * SPRAY_MAX_SHOOTS }, () => rand());
    // Two side twigs off the main one, as on a real spray; the shoots sit along all three, stratified by length.
    const axes: { x: number; y: number; a: number; len: number }[] = [main];
    for (const [at, turn] of [
      [0.25, -0.75],
      [0.45, 0.75],
    ] as const)
      axes.push({
        x: main.x + Math.sin(main.a) * main.len * at,
        y: main.y - Math.cos(main.a) * main.len * at,
        a: main.a + turn + (rand() - 0.5) * 0.3,
        len: t * (0.45 + 0.1 * rand()),
      });
    const axisTotal = axes.reduce((sum, ax) => sum + ax.len, 0),
      inside = (x: number, y: number) => x > 1 && y > 1 && x < t - 1 && y < t - 1;
    const spray = (shoots: number) => {
      let r = 0;
      const next = () => jitter[r++ % jitter.length],
        twigs = axes.slice(),
        leaves: { x: number; y: number; a: number; k: number; len: number }[] = [];
      for (let i = 0; i < shoots; i++) {
        // Where along the three twigs, by length; the main twig's tip ends in a shoot of its own.
        let d = i === shoots - 1 ? main.len : ((i + 0.3 + 0.4 * next()) / shoots) * axisTotal,
          ax = axes[0];
        for (const c of axes) {
          ax = c;
          if (d <= c.len) break;
          d -= c.len;
        }
        d = Math.min(d, ax.len);
        const tipShoot = i === shoots - 1,
          side = i % 2 ? 1 : -1,
          x = ax.x + Math.sin(ax.a) * d,
          y = ax.y - Math.cos(ax.a) * d,
          // Shoots leave at 35 to 75 degrees.
          a = tipShoot ? ax.a : ax.a + side * (0.6 + 0.7 * next());
        // As long as the species' shoot, shortened until its tip leaf stays inside the tile.
        let len = shootLen * (0.7 + 0.5 * next());
        while (len > 1 && !inside(x + Math.sin(a) * (len + ll), y - Math.cos(a) * (len + ll))) len *= 0.8;
        twigs.push({ x, y, a, len });
      }
      for (const tw of twigs.slice(axes.length))
        for (let j = 0; j < perShoot; j++) {
          const tip = j === perShoot - 1,
            s = tip ? 1 : 1 - span + span * (j / (perShoot - 1)) + 0.03 * next(),
            side = j % 2 ? 1 : -1,
            x = tw.x + Math.sin(tw.a) * tw.len * s,
            y = tw.y - Math.cos(tw.a) * tw.len * s,
            // Leaves come off the shoot at 50 to 85 degrees; the tip leaf points straight on.
            a = tip ? tw.a - Math.PI / 2 : tw.a - Math.PI / 2 + side * (0.9 + 0.6 * next()),
            len = ll * (0.85 + 0.3 * next());
          // A leaf that would cross the tile's edge is left off: its cut-out would end in a straight line.
          if (inside(x + Math.cos(a) * len, y + Math.sin(a) * len))
            leaves.push({ x, y, a, k: 0.85 + 0.3 * next(), len });
        }
      return { twigs, leaves };
    };
    // As many shoots as cover SPRAY_COVER of the tile, found on a coarse mask of the leaf outlines (leaves overlap
    // where they crowd at the shoot tips, so their summed area overstates the cover).
    let shoots = Math.max(1, Math.round((SPRAY_COVER * t * t) / (perShoot * 0.6 * ll * lw))),
      built = spray(shoots);
    for (let pass = 0; pass < 6; pass++) {
      const got = maskCover(built.leaves, lw, t);
      if (got >= SPRAY_COVER || shoots >= SPRAY_MAX_SHOOTS) break;
      shoots = Math.min(SPRAY_MAX_SHOOTS, Math.ceil(shoots * Math.min(3, (SPRAY_COVER / Math.max(got, 1e-3)) ** 1.3)));
      built = spray(shoots);
    }
    const { twigs, leaves } = built;
    // The spray is drawn once and written to every light row with the same colours: a leaf's albedo is its species'
    // measured one whatever light it stands in, and the renderer gives it that light (the sun's shadows, the crown's
    // sky occlusion and its sunlight through the leaves). The rows used to scale it by 1, 0.7 and 0.45 for the
    // sunlit, half-shaded and inner sprays (KB-PROCEDURAL-OAKBLOB1 (2)): an overhead light baked into the albedo and
    // lit again, so a crown's sunlit side, whose sprays sit under its top, drew at half its leaves' reflectance.
    const cov = new Float32Array(t * t),
      col = new Float32Array(t * t * 3),
      // How much of a texel's colour is twig, so the leaves alone can be held to the species' albedo.
      wood = new Float32Array(t * t),
      twig = [sp.bark[0] * 1.6, sp.bark[1] * 1.6, sp.bark[2] * 1.6] as const;
    const paint = (px: number, py: number, a: number, r: number, g: number, b: number, bark: boolean) => {
      const o = py * t + px;
      col[o * 3] = col[o * 3] * (1 - a) + r * a;
      col[o * 3 + 1] = col[o * 3 + 1] * (1 - a) + g * a;
      col[o * 3 + 2] = col[o * 3 + 2] * (1 - a) + b * a;
      cov[o] = cov[o] + a * (1 - cov[o]);
      wood[o] = wood[o] * (1 - a) + (bark ? a : 0);
    };
    // Twigs.
    for (const tw of twigs) {
      const tx1 = tw.x + Math.sin(tw.a) * tw.len,
        ty1 = tw.y - Math.cos(tw.a) * tw.len,
        dx = tx1 - tw.x,
        dy = ty1 - tw.y;
      for (let py = 0; py < t; py++)
        for (let px = 0; px < t; px++) {
          const u = clamp(((px + 0.5 - tw.x) * dx + (py + 0.5 - tw.y) * dy) / (dx * dx + dy * dy), 0, 1),
            d = Math.hypot(px + 0.5 - (tw.x + dx * u), py + 0.5 - (tw.y + dy * u));
          if (d < Math.max(0.8, t / 90)) paint(px, py, 1, twig[0], twig[1], twig[2], true);
        }
    }
    for (const lf of leaves) {
      const ca = Math.cos(lf.a),
        sa = Math.sin(lf.a),
        reach = lf.len + lw,
        x0 = Math.max(0, Math.floor(lf.x - reach)),
        x1 = Math.min(t - 1, Math.ceil(lf.x + reach)),
        y0 = Math.max(0, Math.floor(lf.y - reach)),
        y1 = Math.min(t - 1, Math.ceil(lf.y + reach)),
        shade = lf.k;
      for (let py = y0; py <= y1; py++)
        for (let px = x0; px <= x1; px++) {
          let inside = 0,
            vein = 0;
          for (let sy = 0; sy < 2; sy++)
            for (let sx = 0; sx < 2; sx++) {
              const dx = px + 0.25 + sx * 0.5 - lf.x,
                dy = py + 0.25 + sy * 0.5 - lf.y,
                along = (dx * ca + dy * sa) / lf.len,
                across = (-dx * sa + dy * ca) / (lw / 2);
              if (along < 0 || along > 1) continue;
              const body = Math.sin(Math.PI * along ** 0.85) ** 0.8,
                wave =
                  lobes > 0 ? 1 + 0.3 * Math.cos(2 * Math.PI * lobes * along - 0.5) : 1 + 0.06 * Math.cos(along * 25),
                edge = Math.min(1, body * wave);
              if (Math.abs(across) <= edge) {
                inside++;
                if (
                  Math.abs(across) < 0.07 ||
                  Math.abs(Math.abs(across) - 0.55 * Math.abs(Math.sin(along * 14))) < 0.04
                )
                  vein++;
              }
            }
          if (!inside) continue;
          const a = inside / 4,
            lift = vein > inside / 2 ? 1.35 : 1;
          paint(
            px,
            py,
            a,
            sp.leaves[0] * shade * lift,
            sp.leaves[1] * shade * lift,
            sp.leaves[2] * shade * lift,
            false,
          );
        }
    }
    // The leaves' own share of the tile, scaled so their coverage-weighted mean is the species' albedo: each leaf's
    // own shade and its paler veins vary about it, and no more.
    let want = 0,
      got = 0;
    for (let i = 0; i < t * t; i++) {
      const leaf = cov[i] - wood[i];
      if (leaf <= 0) continue;
      want += leaf * (sp.leaves[0] + sp.leaves[1] + sp.leaves[2]);
      got += col[i * 3] + col[i * 3 + 1] + col[i * 3 + 2] - wood[i] * (twig[0] + twig[1] + twig[2]);
    }
    const scale = got > 0 ? want / got : 1; // float division: got > 0
    for (let i = 0; i < t * t; i++)
      for (let c = 0; c < 3; c++) col[i * 3 + c] = wood[i] * twig[c] + (col[i * 3 + c] - wood[i] * twig[c]) * scale;
    let n = 0,
      cr = 0,
      cg = 0,
      cb = 0,
      total = 0;
    for (let i = 0; i < t * t; i++)
      if (cov[i] > 0) {
        n++;
        total += cov[i];
        cr += col[i * 3];
        cg += col[i * 3 + 1];
        cb += col[i * 3 + 2];
      }
    const mr = n ? cr / n : sp.leaves[0],
      mg = n ? cg / n : sp.leaves[1],
      mb = n ? cb / n : sp.leaves[2];
    for (let l = 0; l < TILE_ROWS; l++) {
      const ox = v * t,
        oy = l * t;
      cover[l * TILE_COLS + v] = total / (t * t);
      for (let py = 0; py < t; py++)
        for (let px = 0; px < t; px++) {
          const i = py * t + px,
            o = ((oy + py) * width + ox + px) * 4,
            a = cov[i];
          // Empty texels take the tile's mean colour, so mip levels blend no dark fringe into the cut-out's edge.
          const r = a > 0 ? col[i * 3] / a : mr,
            g = a > 0 ? col[i * 3 + 1] / a : mg,
            b = a > 0 ? col[i * 3 + 2] / a : mb;
          data[o] = toSrgb(a > 0 ? r : mr * 0.8);
          data[o + 1] = toSrgb(a > 0 ? g : mg * 0.8);
          data[o + 2] = toSrgb(a > 0 ? b : mb * 0.8);
          data[o + 3] = Math.round(255 * Math.min(1, a));
        }
    }
  }
  return { image: { width, height, data }, cover };
}

// ---------------------------------------------------------------------------------------------------------------
// The grown tree.

interface Mass {
  x: number;
  y: number;
  z: number;
  rh: number;
  rv: number;
}
interface Card {
  b: [number, number, number];
  f: [number, number, number];
  u: [number, number, number];
  size: number;
  tile: number;
  m: [number, number, number];
  /** Index of the foliage mass the card belongs to. */
  k: number;
}
interface Tree {
  form: BroadleafForm;
  pos: number[];
  parent: number[];
  level: number[];
  radii: number[];
  limbs: number;
  masses: Mass[];
  lit: number[];
  light: number[];
  kids: number[];
  cardSize: number;
  distanceTests: number;
  seed: number;
}

// The pipe-model radii of nodes (parent first): leaves 1, r^n summed at forks, then scaled so breast height has the
// stem's radius, with the butt flare below it.
function pipeRadii(pos: number[], parent: number[], dbh: number, tipFloor: number): number[] {
  const n = parent.length,
    pw = new Float64Array(n);
  const children = new Int32Array(n);
  for (let i = 1; i < n; i++) children[parent[i]]++;
  for (let i = n - 1; i >= 0; i--) {
    if (children[i] === 0) pw[i] = 1;
    else pw[i] += 0.012;
    if (i > 0) pw[parent[i]] += pw[i];
  }
  // The trunk node at breast height.
  let ref = 0;
  for (let i = 0; i < n && (i === 0 || parent[i] === i - 1); i++) {
    if (Math.abs(pos[i * 3 + 1] - BREAST) < 1e-6) ref = i;
    if (pos[i * 3 + 1] > BREAST + 1e-6) break;
  }
  const scale = dbh / 2 / pw[ref] ** (1 / PIPE),
    r = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const y = pos[i * 3 + 1],
      flare = i === 0 || parent[i] === i - 1 ? 1 + 0.7 * Math.max(0, Math.exp(-y / 0.5) - Math.exp(-BREAST / 0.5)) : 1;
    r[i] = Math.max(tipFloor, pw[i] ** (1 / PIPE) * scale * (y < BREAST ? flare : 1));
  }
  return r;
}

function grow(species: BroadleafSpecies, form: BroadleafForm, seed: number): Tree {
  const s = BROADLEAF_SPECIES[species],
    rand = random(seed),
    gauss = () => (rand() + rand() + rand() - 1.5) * 2,
    H = form.height,
    W = form.crownWidth,
    Rc = W / 2,
    zb = form.crownBase,
    CL = form.crownLength,
    D = Math.max(0.02, W / 32),
    env = (z: number) => {
      const t = (z - zb) / CL;
      if (t < -0.05 || t >= 1) return 0;
      const tt = Math.max(0, t),
        d = (tt - 0.35) / (tt < 0.35 ? 0.8 : 0.65);
      return 0.86 * Rc * Math.max(0, 1 - Math.abs(d) ** 2.4) ** (1 / 2.4);
    };
  const pos: number[] = [],
    parent: number[] = [],
    level: number[] = [],
    active: boolean[] = [],
    childCount: number[] = [];
  const node = (x: number, y: number, z: number, p: number, lv: number, act: boolean) => {
    pos.push(x, y, z);
    parent.push(p);
    level.push(lv);
    active.push(act);
    childCount.push(0);
    if (p >= 0) childCount[p]++;
    return parent.length - 1;
  };
  // Trunk.
  const zf = zb + s.fork * CL,
    ds = clamp(H / 36, 0.15, 0.6),
    wob = 0.01 * H,
    ph = rand() * 6.28;
  const zs = [0];
  while (zs[zs.length - 1] + ds < zf - ds * 0.5) zs.push(zs[zs.length - 1] + ds);
  if (zf > BREAST + 0.05) {
    const k = zs.findIndex((z) => z >= BREAST - 1e-9);
    if (k >= 0 && Math.abs(zs[k] - BREAST) > 1e-6) {
      if (k > 0 && zs[k] - BREAST < ds * 0.3) zs[k] = BREAST;
      else zs.splice(k, 0, BREAST);
    }
  }
  zs.push(zf);
  const trunk: number[] = [];
  for (const z of zs) {
    const f = z / H;
    trunk.push(
      node(
        wob * f * Math.sin(z * 0.5 + ph),
        z,
        wob * f * Math.cos(z * 0.43 + ph),
        trunk.length ? trunk[trunk.length - 1] : -1,
        0,
        false,
      ),
    );
  }
  // Limbs: each steers toward a target on the crown's dome (low limbs near the equator, high ones steep, the leader to
  // the top), kinking every 0.5 to 1.5 m, flattening and drooping a little toward its end.
  const n = s.limbs[0] + Math.floor(rand() * (s.limbs[1] - s.limbs[0] + 1)),
    ku = W / 13,
    nodeStep = D * 1.6,
    theta0 = rand() * 6.28,
    zc = zb + 0.42 * CL,
    masses: Mass[] = [];
  for (let i = 0; i < n; i++) {
    const lead = i === 0 && s.leader,
      frac = lead ? 1 : (i - (s.leader ? 1 : 0) + 0.3 + 0.6 * rand()) / Math.max(1, n - (s.leader ? 1 : 0)),
      zAttach = lead ? zf : zb + (zf - zb) * (0.05 + 0.9 * Math.min(1, frac)),
      theta = theta0 + i * 2.39996 + (rand() - 0.5) * 0.5,
      phi = ((lerp(s.limbPitch[0], s.limbPitch[1], Math.min(1, frac)) + 4 * gauss()) * Math.PI) / 180;
    // The target: along the dome direction until the envelope ends, then 12 percent short of it.
    let tx = 0,
      ty = H * 0.96,
      tz = 0;
    if (!lead) {
      const dx = Math.cos(phi) * Math.cos(theta),
        dy = Math.sin(phi),
        dz = Math.cos(phi) * Math.sin(theta);
      let r = 0;
      while (r < 4 * Rc && Math.hypot(dx * (r + 0.1), dz * (r + 0.1)) < env(zc + dy * (r + 0.1))) r += 0.1;
      // High limbs reach nearly to the envelope: the crown's top is the tree's height.
      const reach = lerp(0.88, 0.99, smooth(0.3, 0.9, dy));
      tx = dx * r * reach;
      ty = zc + dy * r * reach;
      tz = dz * r * reach;
    }
    let ti = trunk[0];
    for (const k of trunk) if (Math.abs(pos[k * 3 + 1] - zAttach) < Math.abs(pos[ti * 3 + 1] - zAttach)) ti = k;
    let x = pos[ti * 3],
      y = pos[ti * 3 + 1],
      z = pos[ti * 3 + 2],
      dirx = Math.cos(theta) * 0.8,
      diry = 0.25,
      dirz = Math.sin(theta) * 0.8,
      last = ti,
      total = 0;
    const path: [number, number, number, number][] = [[x, y, z, 0]],
      reach = Math.hypot(tx - x, ty - y, tz - z);
    for (let kink = 0; kink < 80; kink++) {
      const len = Math.max(nodeStep * 1.2, (0.5 + rand()) * ku),
        gx = tx - x,
        gy = ty - y,
        gz = tz - z,
        gl = Math.hypot(gx, gy, gz) || 1,
        near = smooth(0.5, 0.05, gl / reach);
      let nx = dirx * 0.45 + (gx / gl) * 0.55 + gauss() * 0.3,
        ny = diry * 0.45 + (gy / gl) * 0.55 + gauss() * 0.22 - 0.18 * near * (lead ? 0 : 1),
        nz = dirz * 0.45 + (gz / gl) * 0.55 + gauss() * 0.3;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      dirx = nx;
      diry = ny;
      dirz = nz;
      const segs = Math.max(1, Math.round(len / nodeStep));
      for (let j = 0; j < segs; j++) {
        x += (nx * len) / segs;
        y += (ny * len) / segs;
        z += (nz * len) / segs;
        last = node(x, y, z, last, 1, true);
        total += len / segs;
        path.push([x, y, z, total]);
      }
      if (gl < 1.2 * ku || y > H * 0.995) break;
    }
    // Foliage masses along the outer part of the limb, a little above it.
    const nm = 3 + Math.floor(rand() * 2),
      totalLen = path[path.length - 1][3];
    for (let m = 0; m < nm; m++) {
      const tm = (0.3 + (0.7 * (m + 0.3 + 0.4 * rand())) / nm) * totalLen;
      let k = 1;
      while (k < path.length - 1 && path[k][3] < tm) k++;
      const rh = Math.max(D * 3, W * s.massSize * (0.7 + 0.6 * rand())),
        rv = rh * 0.6,
        a = rand() * 6.2832,
        side = (rand() * 2 - 1) * 0.35 * rh;
      let cx = path[k][0] + Math.cos(a) * side,
        cz = path[k][2] + Math.sin(a) * side;
      const cy = path[k][1] + rv * (0.3 + 0.4 * rand()),
        rho = Math.hypot(cx, cz),
        limit = Math.max(0, env(cy) - 0.5 * rh);
      if (rho > limit && rho > 0) {
        cx *= limit / rho;
        cz *= limit / rho;
      }
      if (cy + rv < H) masses.push({ x: cx, y: cy, z: cz, rh, rv });
    }
  }
  // Fill masses: where the limbs' own masses leave the dome empty, a mass goes at the sampled spot farthest from the
  // others that a limb node can still reach, until no sampled spot lies more than a mass's radius outside every mass.
  // (A volume sum counts overlaps, so it reads full while one side of the crown is still bare.)
  for (let extra = 0; extra < 48; extra++) {
    let best: Mass | undefined,
      bestScore = -1;
    for (let tryk = 0; tryk < 40; tryk++) {
      const y = zb + CL * (0.05 + 0.9 * rand()),
        a = rand() * 6.2832,
        r = Math.sqrt(rand()) * env(y) * 0.8,
        x = Math.cos(a) * r,
        z = Math.sin(a) * r;
      let reachable = false;
      for (let i = 0; i < parent.length && !reachable; i++)
        if (active[i] && (pos[i * 3] - x) ** 2 + (pos[i * 3 + 1] - y) ** 2 + (pos[i * 3 + 2] - z) ** 2 < (8 * D) ** 2)
          reachable = true;
      if (!reachable) continue;
      let score = Infinity;
      for (const m of masses) score = Math.min(score, Math.hypot(m.x - x, (m.y - y) * 1.5, m.z - z) / m.rh);
      if (score > bestScore) {
        bestScore = score;
        const rh = Math.max(D * 3, W * s.massSize * (0.8 + 0.3 * rand()));
        best = { x, y, z, rh, rv: rh * 0.6 };
      }
    }
    if (!best || bestScore < FILL_GAP) break;
    masses.push(best);
  }
  // Attraction points in the masses, denser toward each mass's shell.
  const volume = masses.reduce((sum, m) => sum + m.rh * m.rh * m.rv, 0),
    pts: number[] = [];
  for (const m of masses) {
    const count = Math.round((POINTS * m.rh * m.rh * m.rv) / volume);
    for (let k = 0; k < count; k++) {
      const u = rand() * 2 - 1,
        a = rand() * 6.2832,
        q = Math.sqrt(1 - u * u),
        r = 0.35 + 0.65 * rand() ** 0.6,
        px = m.x + Math.cos(a) * q * r * m.rh,
        py = m.y + u * r * m.rv,
        pz = m.z + Math.sin(a) * q * r * m.rh;
      if (Math.hypot(px, pz) <= env(py)) pts.push(px, py, pz);
    }
  }
  // Space colonisation.
  const dI = 7 * D,
    kD = 2 * D,
    cell = dI,
    grid = new Map<number, number[]>(),
    keyOf = (x: number, y: number, z: number) =>
      (Math.floor(x / cell) + 2048) * 16777216 + (Math.floor(y / cell) + 2048) * 4096 + (Math.floor(z / cell) + 2048),
    insert = (i: number) => {
      const k = keyOf(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]),
        list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    };
  // Inside the crown the limbs stay bare: only nodes outside a cone about the trunk (narrowing to the top) sprout side
  // shoots; a tip anywhere keeps growing.
  const sprouts = (x: number, y: number, z: number) =>
    Math.hypot(x, z) >= 0.45 * Rc * (1 - clamp((y - zb) / CL, 0, 1) ** 2);
  const sprout: boolean[] = [];
  for (let i = 0; i < parent.length; i++) {
    sprout[i] = sprouts(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    insert(i);
  }
  let tests = 0,
    alive = pts.length / 3;
  const dead = new Uint8Array(alive),
    tropism = 0.14;
  for (let iter = 0; iter < 400 && alive > 0 && parent.length < NODE_CAP; iter++) {
    const sums = new Map<number, [number, number, number]>();
    for (let k = 0; k < dead.length; k++) {
      if (dead[k]) continue;
      const px = pts[k * 3],
        py = pts[k * 3 + 1],
        pz = pts[k * 3 + 2],
        cx = Math.floor(px / cell),
        cy = Math.floor(py / cell),
        cz = Math.floor(pz / cell);
      let best = -1,
        bd = dI * dI,
        covered = false;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let c = -1; c <= 1; c++) {
            const list = grid.get((cx + a + 2048) * 16777216 + (cy + b + 2048) * 4096 + (cz + c + 2048));
            if (!list) continue;
            for (const i of list) {
              tests++;
              const dx = px - pos[i * 3],
                dy = py - pos[i * 3 + 1],
                dz = pz - pos[i * 3 + 2],
                d = dx * dx + dy * dy + dz * dz;
              if (d < kD * kD) covered = true;
              else if (d < bd && active[i] && (sprout[i] || childCount[i] === 0)) {
                bd = d;
                best = i;
              }
            }
          }
      if (covered) {
        dead[k] = 1;
        alive--;
        continue;
      }
      if (best < 0) continue;
      const d = Math.sqrt(bd),
        sum = sums.get(best) ?? [0, 0, 0];
      sum[0] += (px - pos[best * 3]) / d;
      sum[1] += (py - pos[best * 3 + 1]) / d;
      sum[2] += (pz - pos[best * 3 + 2]) / d;
      sums.set(best, sum);
    }
    if (!sums.size) break;
    let grown = 0;
    for (const i of [...sums.keys()].sort((a, b) => a - b)) {
      const sum = sums.get(i)!;
      let dx = sum[0],
        dy = sum[1] + tropism * Math.hypot(sum[0], sum[1], sum[2]),
        dz = sum[2];
      const l = Math.hypot(dx, dy, dz) || 1;
      dx /= l;
      dy /= l;
      dz /= l;
      const x = pos[i * 3] + dx * D,
        y = pos[i * 3 + 1] + dy * D,
        z = pos[i * 3 + 2] + dz * D;
      if (Math.hypot(x, z) > env(y) * 1.02) continue;
      const c = node(x, y, z, i, childCount[i] === 0 ? level[i] : Math.min(4, level[i] + 1), true);
      sprout[c] = sprouts(x, y, z);
      insert(c);
      grown++;
    }
    if (grown <= 1 && iter > 40) break;
  }
  // Light: every tip shades a pyramid of voxels under it (Palubicki 2009); shaded tips are pruned with their branches.
  const total = parent.length,
    removed = new Uint8Array(total),
    light = new Float64Array(total).fill(1),
    tips: number[] = [];
  for (let i = 1; i < total; i++) if (childCount[i] === 0 && active[i]) tips.push(i);
  const vs = Math.max(0.1, W / 14);
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const i of tips) {
    minX = Math.min(minX, pos[i * 3]);
    maxX = Math.max(maxX, pos[i * 3]);
    minY = Math.min(minY, pos[i * 3 + 1]);
    maxY = Math.max(maxY, pos[i * 3 + 1]);
    minZ = Math.min(minZ, pos[i * 3 + 2]);
    maxZ = Math.max(maxZ, pos[i * 3 + 2]);
  }
  if (tips.length) {
    const nx = Math.ceil((maxX - minX) / vs) + 1,
      ny = Math.ceil((maxY - minY) / vs) + 1,
      nz = Math.ceil((maxZ - minZ) / vs) + 1,
      shadow = new Float32Array(nx * ny * nz),
      at = (i: number): [number, number, number] => [
        Math.floor((pos[i * 3] - minX) / vs),
        Math.floor((pos[i * 3 + 1] - minY) / vs),
        Math.floor((pos[i * 3 + 2] - minZ) / vs),
      ];
    for (const i of tips) {
      const [ix, iy, iz] = at(i);
      for (let q = 1; q <= 5; q++) {
        const yy = iy - q;
        if (yy < 0) break;
        const w = 1.5 ** -q;
        for (let a = -q; a <= q; a++)
          for (let b = -q; b <= q; b++) {
            const xx = ix + a,
              zz = iz + b;
            if (xx >= 0 && xx < nx && zz >= 0 && zz < nz) shadow[(yy * nz + zz) * nx + xx] += w;
          }
      }
    }
    // Shade is measured against the crown's own tips: the top tenth of shadow values count as no light at all.
    const own = tips.map((i) => {
        const [ix, iy, iz] = at(i);
        return shadow[(iy * nz + iz) * nx + ix];
      }),
      sorted = own.slice().sort((a, b) => a - b),
      full = Math.max(1e-6, sorted[Math.floor(sorted.length * 0.9)] * 1.15);
    tips.forEach((i, k) => {
      light[i] = clamp(1 - own[k] / full, 0, 1);
    });
  }
  for (const i of tips) if (light[i] < 0.1) removed[i] = 1;
  // Branches with no live tip left die back to the scaffold.
  const alivekids = new Int32Array(total);
  for (let i = total - 1; i > 0; i--) {
    if (!removed[i]) alivekids[parent[i]]++;
    else continue;
  }
  for (let i = total - 1; i > 0; i--)
    if (!removed[i] && active[i] && level[i] >= 2 && alivekids[i] === 0 && childCount[i] > 0) {
      removed[i] = 1;
      alivekids[parent[i]]--;
    }
  // Compact (parent first order is kept).
  const remap = new Int32Array(total).fill(-1),
    cpos: number[] = [],
    cparent: number[] = [],
    clevel: number[] = [],
    clight: number[] = [];
  for (let i = 0; i < total; i++) {
    if (removed[i]) continue;
    remap[i] = cparent.length;
    cpos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    cparent.push(i === 0 ? -1 : remap[parent[i]]);
    clevel.push(level[i]);
    clight.push(light[i]);
  }
  const m = cparent.length,
    kids = new Int32Array(m);
  for (let i = 1; i < m; i++) kids[cparent[i]]++;
  // Pipe-model radii (a tip is meshed as a 5 mm twig, so its last section tapers from the radius the model gives it).
  const radii = pipeRadii(cpos, cparent, form.dbh, 0.002);
  // Lit twig nodes: each lit tip and the thin nodes just behind it carry the cards.
  const lit: number[] = [],
    seen = new Uint8Array(cparent.length);
  for (let i = 1; i < m; i++) {
    if (kids[i] !== 0 || clight[i] < 0.3 || clevel[i] < 1) continue;
    for (let a = i, hops = 0; a > 0 && hops < 3; a = cparent[a], hops++) {
      if (seen[a] || clevel[a] < 1 || (hops > 0 && radii[a] > 0.03)) break;
      seen[a] = 1;
      lit.push(a);
    }
  }
  return {
    form,
    pos: cpos,
    parent: cparent,
    level: clevel,
    radii,
    limbs: n,
    masses,
    lit,
    light: clight,
    kids: Array.from(kids),
    // The species spray, or a tenth of the crown width in a crown under ten sprays across (a sapling, whose leaves
    // then draw under their measured size: docs/limits.md).
    cardSize: Math.min(BROADLEAF_SPECIES[species].spray, 0.1 * W),
    distanceTests: tests,
    seed,
  };
}

// Leaf cards on the lit nodes: the count is the leaf area (LAI x crown ground area) over a card's leaf area, shared
// out in a seeded order; two cards in three are sprays tilted 40 to 65 degrees from flat, the rest steep crosses.
// A card's mean area over cardSize^2: its side is cardSize times 0.8 to 1.2 (uniform), and every third card, the steep
// one, 0.85 of that. The card count divides by it, or the crown's leaf area falls 8 percent under the species' LAI.
const CARD_AREA = ((0.8 * 0.8 + 0.8 * 0.4 + (0.4 * 0.4) / 3) * (2 + 0.85 * 0.85)) / 3;
function makeCards(tree: Tree, cover: Float64Array, species: BroadleafSpecies): { cards: Card[]; leafArea: number } {
  const s = BROADLEAF_SPECIES[species],
    rand = random(tree.seed * 31 + 7),
    { pos, parent, masses, lit, light, cardSize } = tree,
    ground = Math.PI * (tree.form.crownWidth / 2) ** 2,
    meanCover = cover.reduce((a, b) => a + b, 0) / cover.length,
    wanted =
      lit.length && masses.length ? Math.round((s.lai * ground) / (cardSize * cardSize * meanCover * CARD_AREA)) : 0,
    order = lit.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  // Each lit node belongs to its nearest mass; a mass takes cards in proportion to its volume, spread over its nodes.
  const owner = new Map<number, number[]>();
  for (const i of order) {
    let best = 0,
      bd = Infinity;
    for (let k = 0; k < masses.length; k++) {
      const d =
        (masses[k].x - pos[i * 3]) ** 2 +
        ((masses[k].y - pos[i * 3 + 1]) * 1.6) ** 2 +
        (masses[k].z - pos[i * 3 + 2]) ** 2;
      if (d / (masses[k].rh * masses[k].rh) < bd) {
        bd = d / (masses[k].rh * masses[k].rh);
        best = k;
      }
    }
    (owner.get(best) ?? owner.set(best, []).get(best)!).push(i);
  }
  const volOf = (k: number) => masses[k].rh * masses[k].rh * masses[k].rv,
    total = [...owner.keys()].reduce((sum, k) => sum + volOf(k), 0),
    plan: [number, number][] = [];
  for (const [k, nodes] of owner)
    for (let c = 0, n = Math.round((wanted * volOf(k)) / total); c < n; c++) plan.push([k, nodes[c % nodes.length]]);
  const cards: Card[] = [];
  let area = 0;
  for (const [best, i] of plan) {
    const c = cards.length,
      x = pos[i * 3],
      y = pos[i * 3 + 1],
      z = pos[i * 3 + 2];
    const mc = masses[best];
    // Out of the node's own mass centre, and along the twig's growth.
    let ox = x - mc.x,
      oz = z - mc.z;
    const p = parent[i],
      gx = x - pos[p * 3],
      gz = z - pos[p * 3 + 2];
    ox = ox * 0.6 + gx * 0.4 * (Math.hypot(ox, oz) / (Math.hypot(gx, gz) || 1));
    oz = oz * 0.6 + gz * 0.4 * (Math.hypot(ox, oz) / (Math.hypot(gx, gz) || 1));
    const yaw0 = Math.atan2(oz, ox) + (rand() - 0.5) * 2.2,
      cross = c % 3 === 2,
      row = light[i] > 0.7 ? 0 : light[i] > 0.45 ? 1 : 2,
      tile = row * TILE_COLS + Math.floor(rand() * TILE_COLS),
      size = cardSize * (0.8 + 0.4 * rand()) * (cross ? 0.85 : 1),
      cy = Math.cos(yaw0),
      sy = Math.sin(yaw0);
    let f: [number, number, number], u: [number, number, number];
    if (cross) {
      // Steep: the width runs up the card, its normal lies near horizontal.
      f = [cy, 0.35 * (rand() - 0.5), sy];
      u = [0, 1, 0];
    } else {
      const tilt = (40 + 25 * rand()) * (Math.PI / 180) * (rand() < 0.7 ? 1 : -1);
      f = [cy * Math.cos(tilt), Math.sin(tilt), sy * Math.cos(tilt)];
      u = [-sy, 0, cy];
    }
    // A node carries several cards, spread about it so they cover the gaps between twigs: the gaps between lit nodes
    // grow with the crown, not with the spray.
    const spread = clamp(0.065 * tree.form.crownWidth, 0.12, 1),
      jx = (rand() - 0.5) * 2.6 * spread,
      jy = (rand() - 0.5) * 1.4 * spread,
      jz = (rand() - 0.5) * 2.6 * spread;
    cards.push({ b: [x + jx, y + jy, z + jz], f, u, size, tile, m: [mc.x, mc.y, mc.z], k: best });
    area += size * size * cover[tile];
  }
  return { cards, leafArea: area };
}

// ---------------------------------------------------------------------------------------------------------------
// The sun's beam through a crown's own leaves.

/**
 * A leafed crown's envelope, an ellipsoid about the tree's axis, and how fast the sun's beam dies in it: the shape
 * `ScatterOptions.crownLight` of `@margoengine/scatter` takes. Metres at the mesh's own size.
 */
export interface BroadleafCrownLight {
  /** Height of the envelope's centre above the tree's foot. */
  readonly height: number;
  /** Horizontal and vertical semi-axes of the envelope. */
  readonly radius: readonly [number, number];
  /** Extinction per metre of path inside the envelope: G x clumping x leaf area density. */
  readonly extinction: number;
  /**
   * Optical depth of a foliage mass along its diameter: G x the leaf area density inside the masses x the diameter of
   * a mass of mean chord (the cards' normals blend their face with the way out of their mass, which Scatter reads).
   */
  readonly mass: number;
  /** A foliage mass's diameter, the sphere of its volume weighted by its surface: the size of the crown's sunflecks. */
  readonly clump: number;
}

// The mean projection of a leaf over all directions is one half for leaves of any orientation (J. Ross, The Radiation
// Regime and Architecture of Plant Stands, Junk, 1981, ch. 2), so the beam's G takes 0.5 at every sun.
const CROWN_G = 0.5,
  // Lattice points a side for the volume the foliage masses fill.
  CROWN_GRID = 32;

/**
 * The crown's envelope and extinction, from the drawn tree itself: no fitted strength. A beam through a crown dies by
 * Beer-Lambert's law, exp(-G clumping u s) over the path s inside it, u the leaf area density (the turbid-medium
 * crowns of J. M. Norman and J. M. Welles, "Radiative transfer in an array of canopies", Agronomy Journal 75(3), 1983,
 * 481-488, https://doi.org/10.2134/agronj1983.00021962007500030016x, and A. Cescatti, "Modelling the radiative
 * transfer in discontinuous canopies of asymmetric crowns. I. Model structure and algorithms", Ecological Modelling
 * 101(2-3), 1997, 263-274, https://doi.org/10.1016/S0304-3800(97)00050-1). u is the cards' leaf area over the
 * envelope's volume. The leaves sit in foliage masses with gaps between, so the beam meets them in clumps: by T. Nilson,
 * "A theoretical analysis of the frequency of gaps in plant stands", Agricultural Meteorology 8, 1971, 25-38,
 * https://doi.org/10.1016/0002-1571(71)90092-6, a path through Poisson-placed clumps of optical depth t along their
 * mean chord keeps exp(-G u s (1 - exp(-t)) / t), so the clumping is (1 - exp(-t)) / t, t being G times the leaf
 * density inside the masses (leaf area over the masses' joined volume) times their mean chord (4 V / S by Cauchy's
 * formula; a mass counts as the sphere of its volume). The envelope's path averages the masses out; a leaf on the far
 * side of its own mass from the sun also loses the beam inside that mass, over the chord from its shell, which
 * `mass` gives along a whole diameter (1.5 mean chords of a sphere).
 */
function crownLightOf(
  masses: readonly Mass[],
  leafArea: number,
  cards: readonly Card[],
): BroadleafCrownLight | undefined {
  if (!masses.length || !(leafArea > 0)) return undefined;
  let R = 0,
    bottom = Infinity,
    top = -Infinity,
    cubes = 0,
    squares = 0;
  for (const m of masses) {
    R = Math.max(R, Math.hypot(m.x, m.z) + m.rh);
    bottom = Math.min(bottom, m.y - m.rv);
    top = Math.max(top, m.y + m.rv);
    const r = Math.cbrt(m.rh * m.rh * m.rv);
    cubes += r * r * r;
    squares += r * r;
  }
  // The envelope holds the cards too: a young crown's sprays, jittered about their nodes, reach past its masses.
  for (const c of cards)
    for (const s of [-0.5, 0.5])
      R = Math.max(
        R,
        Math.hypot(c.b[0] + c.f[0] * c.size + c.u[0] * s * c.size, c.b[2] + c.f[2] * c.size + c.u[2] * s * c.size),
      );
  const V = (top - bottom) / 2,
    envelope = (4 / 3) * Math.PI * R * R * V;
  // The masses' joined volume, counted on a lattice over their bounds.
  let inside = 0;
  for (let i = 0; i < CROWN_GRID; i++)
    for (let j = 0; j < CROWN_GRID; j++)
      for (let k = 0; k < CROWN_GRID; k++) {
        const x = R * ((2 * i + 1) / CROWN_GRID - 1),
          y = bottom + (top - bottom) * ((j + 0.5) / CROWN_GRID),
          z = R * ((2 * k + 1) / CROWN_GRID - 1);
        for (const m of masses)
          if (((x - m.x) ** 2 + (z - m.z) ** 2) / (m.rh * m.rh) + (y - m.y) ** 2 / (m.rv * m.rv) <= 1) {
            inside++;
            break;
          }
      }
  const filled = (inside / CROWN_GRID ** 3) * 4 * R * R * (top - bottom),
    clump = CROWN_G * (leafArea / filled) * (4 / 3) * (cubes / squares),
    clumping = (1 - Math.exp(-clump)) / clump;
  return {
    height: (bottom + top) / 2,
    radius: [R, V],
    extinction: (CROWN_G * clumping * leafArea) / envelope,
    mass: 1.5 * clump,
    clump: (2 * cubes) / squares,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Meshes.

interface Prepared {
  form: BroadleafForm;
  tree: Tree;
  cards: Card[];
  leafArea: number;
  atlas: BroadleafImage;
  live: boolean;
  crown?: BroadleafCrownLight;
}

function prepare(species: BroadleafSpecies, options: BroadleafMeshOptions): Prepared {
  if (!Object.hasOwn(BROADLEAF_SPECIES, species))
    throw new RangeError(`Unknown broadleaf species '${String(species)}'; pass one of BROADLEAF_SPECIES_IDS.`);
  const condition = options.condition ?? 'live',
    seed = options.seed ?? 1,
    size = options.atlasSize ?? 512;
  if (condition !== 'live' && condition !== 'bare') throw new RangeError("condition must be 'live' or 'bare'.");
  if (!(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff))
    throw new RangeError('seed must be an unsigned 32-bit integer.');
  if (!(Number.isInteger(Math.log2(size)) && size >= 128 && size <= 1024))
    throw new RangeError('atlasSize must be a power of two from 128 to 1024.');
  const form = broadleafForm(species, options),
    tree = grow(species, form, seed),
    drawn = drawLeaves(BROADLEAF_SPECIES[species], size),
    live = condition === 'live',
    made = live ? makeCards(tree, drawn.cover, species) : { cards: [], leafArea: 0 };
  const crown = live ? crownLightOf(tree.masses, made.leafArea, made.cards) : undefined;
  return {
    form,
    tree,
    cards: made.cards,
    leafArea: made.leafArea,
    atlas: drawn.image,
    live,
    ...(crown ? { crown } : {}),
  };
}

// A sub-skeleton of the nodes `keep` accepts (their parents are kept too: orders never fall toward the leaves).
function skeletonOf(tree: Tree, keep: (i: number) => boolean, taper = true): Required<TreeMeshSkeleton> {
  const n = tree.parent.length,
    remap = new Int32Array(n).fill(-1),
    positions: number[] = [],
    parents: number[] = [],
    radii: number[] = [],
    levels: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!keep(i)) continue;
    remap[i] = parents.length;
    positions.push(tree.pos[i * 3], tree.pos[i * 3 + 1], tree.pos[i * 3 + 2]);
    parents.push(i === 0 ? -1 : remap[tree.parent[i]]);
    radii.push(tree.radii[i]);
    levels.push(tree.level[i]);
  }
  const kept = new Int32Array(parents.length);
  for (let i = 1; i < parents.length; i++) kept[parents[i]]++;
  if (taper) for (let i = 1; i < parents.length; i++) if (kept[i] === 0) radii[i] = Math.min(radii[i], 0.005);
  return {
    positions: Float64Array.from(positions),
    parents: Int32Array.from(parents),
    radii: Float64Array.from(radii),
    levels: Uint8Array.from(levels),
  };
}

function wood(
  p: Prepared,
  detail: 0 | 1 | 2,
  seed: number,
): { trunk: GeometryData; skeleton: Required<TreeMeshSkeleton> } {
  const tree = p.tree,
    segments =
      detail === 2
        ? { 0: 10, 1: 7, 2: 4, 3: 3, 4: 3 }
        : detail === 1
          ? { 0: 8, 1: 5, 2: 3, 3: 3, 4: 3 }
          : { 0: 5, 1: 3, 2: 3, 3: 3, 4: 3 },
    build = (keep: (i: number) => boolean) => {
      const skeleton = skeletonOf(tree, keep),
        mesh = meshTree(skeleton, {
          seed,
          bark: { type: 'oak' },
          leaves: { count: 0 },
          branch: { segments },
          detail: { sectionStride: detail === 2 ? 1 : detail === 1 ? 2 : 3 },
        });
      return { trunk: mesh.bark, skeleton };
    };
  if (detail === 2) return build((i) => tree.level[i] <= 2 || (tree.level[i] === 3 && tree.kids[i] > 0));
  if (detail === 0 && p.live) return build((i) => tree.level[i] === 0);
  const out = build((i) => tree.level[i] <= 1);
  if (detail === 0 || out.trunk.indices.length / 3 <= MIDDLE_WOOD) return out;
  // Over the middle wood budget: keep first-order wood at least `cut` thick (a parent before its child, so what is
  // kept stays joined), the cut found by bisection on the sorted first-order radii.
  const n = tree.parent.length,
    radii = [
      ...new Set(
        Array.from({ length: n }, (_, i) => i)
          .filter((i) => tree.level[i] === 1)
          .map((i) => tree.radii[i]),
      ),
    ].sort((a, b) => a - b),
    keepAt = (cut: number) => {
      const keep = new Uint8Array(n);
      for (let i = 0; i < n; i++)
        keep[i] = tree.level[i] === 0 ? 1 : tree.level[i] === 1 && tree.radii[i] >= cut && keep[tree.parent[i]] ? 1 : 0;
      return (i: number) => keep[i] === 1;
    };
  let lo = 0,
    hi = radii.length,
    best = build(keepAt(Infinity));
  while (lo < hi) {
    const mid = (lo + hi) >> 1,
      got = build(keepAt(radii[mid]));
    if (got.trunk.indices.length / 3 <= MIDDLE_WOOD) (best = got), (hi = mid);
    else lo = mid + 1;
  }
  return best;
}

const norm = (v: [number, number, number]): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

// Cards as indexed quads, one winding a card: the one whose front faces the card's normal. Scatter draws them
// double-sided and flips a back face's normal, so a card reads its normal from the side it faces and the flipped
// normal from behind. Both windings on the same vertices tied on depth, and the later, flipped one won from the
// side the normal faces, which darkened the card's lit side (KB-PROCEDURAL-WINDING1). `every` thins them, `scale`
// grows each card's side.
function canopyOf(cards: readonly Card[], every: number, scale: number, atlasSize: number): GeometryData {
  const p: number[] = [],
    nrm: number[] = [],
    uv: number[] = [],
    idx: number[] = [],
    inset = 1 / atlasSize;
  for (let c = 0; c < cards.length; c += every) {
    const { b, f, u, tile, m } = cards[c],
      size = cards[c].size * scale,
      col = tile % TILE_COLS,
      row = Math.floor(tile / TILE_COLS),
      u0 = col / TILE_COLS + inset,
      u1 = (col + 1) / TILE_COLS - inset,
      v0 = row / (2 * TILE_COLS) + inset,
      v1 = (row + 1) / (2 * TILE_COLS) - inset,
      face = norm([u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]]),
      centre: [number, number, number] = [b[0] + f[0] * size * 0.5, b[1] + f[1] * size * 0.5, b[2] + f[2] * size * 0.5],
      out = norm([centre[0] - m[0], centre[1] - m[1], centre[2] - m[2]]),
      // Sprays face the sky; steep cards face away from their mass.
      sign = Math.abs(face[1]) > 0.5 ? (face[1] < 0 ? -1 : 1) : face[0] * out[0] + face[2] * out[2] < 0 ? -1 : 1,
      n = norm([
        face[0] * sign * 0.5 + out[0] * 0.5,
        face[1] * sign * 0.5 + out[1] * 0.5,
        face[2] * sign * 0.5 + out[2] * 0.5,
      ]),
      first = p.length / 3;
    for (const [s, t] of [
      [-1, 0],
      [1, 0],
      [1, 1],
      [-1, 1],
    ]) {
      p.push(
        b[0] + u[0] * s * size * 0.5 + f[0] * t * size,
        b[1] + u[1] * s * size * 0.5 + f[1] * t * size,
        b[2] + u[2] * s * size * 0.5 + f[2] * t * size,
      );
      nrm.push(n[0], n[1], n[2]);
      uv.push(s < 0 ? u0 : u1, t ? v0 : v1);
    }
    // (first, first + 1, first + 2) has its front along u x f, the card's face.
    if (n[0] * face[0] + n[1] * face[1] + n[2] * face[2] >= 0)
      idx.push(first, first + 1, first + 2, first, first + 2, first + 3);
    else idx.push(first, first + 2, first + 1, first, first + 3, first + 2);
  }
  return geometryData(p, nrm, uv, idx);
}

// ---------------------------------------------------------------------------------------------------------------
// The middle level (KB-PROCEDURAL-OAKIMPOSTER1): visibility-driven stratified pruning with solved sizes.

interface Drawn {
  c: [number, number, number];
  f: [number, number, number];
  u: [number, number, number];
  size: number;
  tile: number;
  m: [number, number, number];
  k: number;
}

interface MiddleView {
  R: number;
  cell: number;
  cy: number;
  dirs: readonly [number, number, number][];
}

// Orthographic z-buffer views of cards (alpha-cut by the atlas) and wood about the tree's mid height. Counts the pixels
// each card wins and the wood pixels each mass owns (`owner`: one mass a wood triangle). Without `spans` it also
// returns each view's row spans of covered pixels; with them, only pixels inside the spans count.
function visibility(
  cards: readonly Drawn[],
  atlas: BroadleafImage,
  wood: GeometryData,
  owner: Int32Array,
  masses: number,
  view: MiddleView,
  spans?: Int32Array[],
): { vis: Float64Array; woodPx: Float64Array; spans: Int32Array[] } {
  const { R, cell, cy, dirs } = view,
    vis = new Float64Array(cards.length),
    woodPx = new Float64Array(masses),
    item = new Int32Array(R * R),
    depth = new Float32Array(R * R),
    out: Int32Array[] = [],
    P = wood.positions,
    I = wood.indices,
    aw = atlas.width,
    ah = atlas.height,
    ad = atlas.data,
    half = R / 2;
  for (let di = 0; di < dirs.length; di++) {
    const d = dirs[di],
      u = norm([d[2], 0, -d[0]]),
      v0 = d[1] * u[2] - d[2] * u[1],
      v1 = d[2] * u[0] - d[0] * u[2],
      v2 = d[0] * u[1] - d[1] * u[0],
      sx = (x: number, y: number, z: number) => half + (x * u[0] + y * u[1] + z * u[2]) / cell,
      sy = (x: number, y: number, z: number) => half - (x * v0 + (y - cy) * v1 + z * v2) / cell,
      sz = (x: number, y: number, z: number) => x * d[0] + y * d[1] + z * d[2];
    item.fill(-1);
    depth.fill(-Infinity);
    for (let ci = 0; ci < cards.length; ci++) {
      const { c, f, size, tile } = cards[ci],
        cu = cards[ci].u,
        col = tile % TILE_COLS,
        row = Math.floor(tile / TILE_COLS),
        // The card's corner (s, t) = (0, 0) and its two edges on screen.
        x0 = c[0] - (cu[0] + f[0]) * size * 0.5,
        y0 = c[1] - (cu[1] + f[1]) * size * 0.5,
        z0 = c[2] - (cu[2] + f[2]) * size * 0.5,
        ox = sx(x0, y0, z0),
        oy = sy(x0, y0, z0),
        oz = sz(x0, y0, z0),
        ux = cu[0] * size,
        uy = cu[1] * size,
        uz = cu[2] * size,
        fx = f[0] * size,
        fy = f[1] * size,
        fz = f[2] * size,
        ex0 = sx(x0 + ux, y0 + uy, z0 + uz) - ox,
        ex1 = sy(x0 + ux, y0 + uy, z0 + uz) - oy,
        exz = sz(x0 + ux, y0 + uy, z0 + uz) - oz,
        ey0 = sx(x0 + fx, y0 + fy, z0 + fz) - ox,
        ey1 = sy(x0 + fx, y0 + fy, z0 + fz) - oy,
        eyz = sz(x0 + fx, y0 + fy, z0 + fz) - oz,
        det = ex0 * ey1 - ex1 * ey0;
      if (Math.abs(det) < 1e-9) continue;
      const xa = Math.max(0, Math.floor(Math.min(ox, ox + ex0, ox + ey0, ox + ex0 + ey0))),
        xb = Math.min(R - 1, Math.ceil(Math.max(ox, ox + ex0, ox + ey0, ox + ex0 + ey0))),
        ya = Math.max(0, Math.floor(Math.min(oy, oy + ex1, oy + ey1, oy + ex1 + ey1))),
        yb = Math.min(R - 1, Math.ceil(Math.max(oy, oy + ex1, oy + ey1, oy + ex1 + ey1)));
      for (let y = ya; y <= yb; y++)
        for (let x = xa; x <= xb; x++) {
          const dx = x + 0.5 - ox,
            dy = y + 0.5 - oy,
            s = (dx * ey1 - dy * ey0) / det,
            t = (ex0 * dy - ex1 * dx) / det;
          if (s < 0 || s > 1 || t < 0 || t > 1) continue;
          const z = oz + s * exz + t * eyz,
            i = y * R + x;
          if (z <= depth[i]) continue;
          const tx = Math.min(aw - 1, Math.floor(((col + s) / TILE_COLS) * aw)),
            ty = Math.min(ah - 1, Math.floor(((row + 1 - t) / (2 * TILE_COLS)) * ah));
          if (ad[(ty * aw + tx) * 4 + 3] < 128) continue;
          depth[i] = z;
          item[i] = ci;
        }
    }
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3,
        b = I[t + 1] * 3,
        e = I[t + 2] * 3,
        ax = sx(P[a], P[a + 1], P[a + 2]),
        ay = sy(P[a], P[a + 1], P[a + 2]),
        az = sz(P[a], P[a + 1], P[a + 2]),
        bx = sx(P[b], P[b + 1], P[b + 2]),
        by = sy(P[b], P[b + 1], P[b + 2]),
        bz = sz(P[b], P[b + 1], P[b + 2]),
        ex = sx(P[e], P[e + 1], P[e + 2]),
        ey = sy(P[e], P[e + 1], P[e + 2]),
        ez = sz(P[e], P[e + 1], P[e + 2]),
        area = (bx - ax) * (ey - ay) - (by - ay) * (ex - ax);
      if (!area) continue;
      const xa = Math.max(0, Math.floor(Math.min(ax, bx, ex))),
        xb = Math.min(R - 1, Math.ceil(Math.max(ax, bx, ex))),
        ya = Math.max(0, Math.floor(Math.min(ay, by, ey))),
        yb = Math.min(R - 1, Math.ceil(Math.max(ay, by, ey))),
        mark = -2 - owner[t / 3];
      for (let y = ya; y <= yb; y++)
        for (let x = xa; x <= xb; x++) {
          const px = x + 0.5,
            py = y + 0.5,
            w0 = ((bx - px) * (ey - py) - (by - py) * (ex - px)) / area,
            w1 = ((ex - px) * (ay - py) - (ey - py) * (ax - px)) / area,
            w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = w0 * az + w1 * bz + w2 * ez,
            i = y * R + x;
          if (z <= depth[i]) continue;
          depth[i] = z;
          item[i] = mark;
        }
    }
    let sp = spans?.[di];
    if (!sp) {
      sp = new Int32Array(R * 2).fill(-1);
      for (let y = 0; y < R; y++)
        for (let x = 0; x < R; x++)
          if (item[y * R + x] !== -1) {
            if (sp[y * 2] < 0) sp[y * 2] = x;
            sp[y * 2 + 1] = x;
          }
      out.push(sp);
    }
    for (let y = 0; y < R; y++) {
      const lo = sp[y * 2],
        hi = sp[y * 2 + 1];
      if (lo < 0) continue;
      for (let x = lo; x <= hi; x++) {
        const k = item[y * R + x];
        if (k >= 0) vis[k]++;
        else if (k < -1) woodPx[-2 - k]++;
      }
    }
  }
  return { vis, woodPx, spans: spans ?? out };
}

// The mass each wood triangle belongs to: the card-carrying mass nearest its centroid (the makeCards metric).
function woodOwners(wood: GeometryData, masses: readonly Mass[], carrying: readonly number[]): Int32Array {
  const P = wood.positions,
    I = wood.indices,
    owner = new Int32Array(I.length / 3);
  for (let t = 0; t < I.length; t += 3) {
    const x = (P[I[t] * 3] + P[I[t + 1] * 3] + P[I[t + 2] * 3]) / 3,
      y = (P[I[t] * 3 + 1] + P[I[t + 1] * 3 + 1] + P[I[t + 2] * 3 + 1]) / 3,
      z = (P[I[t] * 3 + 2] + P[I[t + 1] * 3 + 2] + P[I[t + 2] * 3 + 2]) / 3;
    let best = carrying[0] ?? 0,
      bd = Infinity;
    for (const k of carrying) {
      const m = masses[k],
        dd = ((m.x - x) ** 2 + ((m.y - y) * 1.6) ** 2 + (m.z - z) ** 2) / (m.rh * m.rh);
      if (dd < bd) {
        bd = dd;
        best = k;
      }
    }
    owner[t / 3] = best;
  }
  return owner;
}

// The middle level's cards. Each mass keeps cards in proportion to the pixels it shows (its cards and the wood it
// owns) over MIDDLE_VIEWS views of the near tree; its cards are split into cells of equal visibility (a k-d split on
// the longest axis of their centres) and each cell keeps one card, drawn with odds equal to its visibility, taking the
// cell's area about its own centre. Each mass's cards are then scaled until the mass, with the middle wood, shows as
// many pixels inside the near outline as the near mass does.
function middleCards(p: Prepared, nearWood: GeometryData, middleWood: GeometryData): Card[] {
  const tree = p.tree,
    f = p.form,
    extent = 1.2 * Math.max(f.height / 2, f.crownWidth / 2),
    R = clamp(Math.ceil((2 * extent * MIDDLE_CELLS) / tree.cardSize), 64, 512),
    dirs: [number, number, number][] = [];
  for (let k = 0; k < MIDDLE_VIEWS; k++) {
    const up = 0.6 * ((k + 0.5) / MIDDLE_VIEWS),
      az = k * 2.39996323,
      flat = Math.sqrt(1 - up * up);
    dirs.push([flat * Math.sin(az), up, flat * Math.cos(az)]);
  }
  const view: MiddleView = { R, cell: (2 * extent) / R, cy: f.height / 2, dirs },
    near: Drawn[] = p.cards.map((k) => ({
      c: [k.b[0] + k.f[0] * k.size * 0.5, k.b[1] + k.f[1] * k.size * 0.5, k.b[2] + k.f[2] * k.size * 0.5],
      f: k.f,
      u: k.u,
      size: k.size,
      tile: k.tile,
      m: k.m,
      k: k.k,
    })),
    M = tree.masses.length,
    groups: number[][] = Array.from({ length: M }, () => []);
  near.forEach((k, i) => groups[k.k].push(i));
  const carrying = groups.flatMap((g, k) => (g.length ? [k] : [])),
    nv = visibility(near, p.atlas, nearWood, woodOwners(nearWood, tree.masses, carrying), M, view),
    vis = nv.vis,
    target = groups.map((ids, k) => ids.reduce((a, i) => a + vis[i], 0) + nv.woodPx[k]),
    total = target.reduce((a, b) => a + b, 0),
    budget = Math.min(
      MIDDLE_CARDS,
      Math.floor((MIDDLE_TRIANGLES - middleWood.indices.length / 3) / 4) - 4,
      Math.ceil(near.length / 2),
    ),
    rand = random(tree.seed * 131 + 5),
    kept: Drawn[] = [];
  if (!(total > 0) || budget < 1) return [];
  const split = (set: number[], n: number, cells: number[][]): void => {
    if (n <= 1 || set.length <= 1) {
      cells.push(set);
      return;
    }
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    for (const i of set)
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], near[i].c[a]);
        hi[a] = Math.max(hi[a], near[i].c[a]);
      }
    const ax =
      hi[0] - lo[0] > hi[1] - lo[1] ? (hi[0] - lo[0] > hi[2] - lo[2] ? 0 : 2) : hi[1] - lo[1] > hi[2] - lo[2] ? 1 : 2;
    set.sort((a, b) => near[a].c[ax] - near[b].c[ax] || a - b);
    const nl = Math.floor(n / 2),
      W = set.reduce((a, i) => a + vis[i], 0),
      seen = [0];
    let acc = 0,
      j = 0;
    while (j < set.length - 1 && acc + vis[set[j]] <= (W * nl) / n) acc += vis[set[j++]];
    // Each side keeps at least as many visible cards as it has cells, so every cell can draw one: a heavy card near the
    // cut once left a side more cells than cards, and black alder seed 3 kept 719 of its 739 cards.
    for (const i of set) seen.push(seen[seen.length - 1] + (vis[i] > 0 ? 1 : 0));
    while (j > 1 && seen[set.length] - seen[j] < n - nl) j--;
    while (j < set.length - 1 && seen[j] < nl) j++;
    j = Math.max(1, j);
    split(set.slice(0, j), nl, cells);
    split(set.slice(j), n - nl, cells);
  };
  // The budget is shared in proportion to what each mass shows by largest remainder (Hamilton's method; Balinski and
  // Young 2001, "Fair Representation", 2nd ed., Brookings), so the shares sum to the budget, and no mass takes more
  // cards than it shows, its surplus going to the others. Rounding each share alone kept 801 cards on a mature oak, over
  // the 800 cap, and 799 on the next seed.
  const shown = groups.map((ids) => ids.reduce((a, i) => a + (vis[i] > 0 ? 1 : 0), 0)),
    share = new Array<number>(M).fill(0),
    open = new Set(carrying.filter((k) => shown[k] > 0 && target[k] > 0));
  let left = Math.min(
    budget,
    [...open].reduce((a, k) => a + shown[k], 0),
  );
  for (;;) {
    const weight = [...open].reduce((a, k) => a + target[k], 0),
      full = [...open].filter((k) => (left * target[k]) / weight >= shown[k]);
    if (!full.length) break;
    for (const k of full) (share[k] = shown[k]), (left -= shown[k]), open.delete(k);
  }
  const weight = [...open].reduce((a, k) => a + target[k], 0),
    quota = [...open].map((k) => [k, (left * target[k]) / weight] as const);
  for (const [k, q] of quota) (share[k] = Math.floor(q)), (left -= share[k]);
  quota.sort((a, b) => b[1] - Math.floor(b[1]) - (a[1] - Math.floor(a[1])) || a[0] - b[0]);
  for (let i = 0; i < left; i++) share[quota[i][0]]++;
  for (const k of carrying) {
    const n = share[k],
      cells: number[][] = [];
    if (n < 1) continue;
    split(groups[k].slice(), n, cells);
    // Each cell keeps one card with odds equal to its visibility, its cards taken brightest row first and the cells'
    // chances drawn as a Latin hypercube (McKay, Beckman and Conover 1979, Technometrics 21(2), 239-245): one draw in
    // each of n equal strata, the strata dealt to the cells at random. Each cell's odds stay its cards' visibility and
    // the mass's share of sunlit, half-shaded and inner cards no longer swings with independent draws.
    const strata = cells.map((_, c) => c);
    for (let c = strata.length - 1; c > 0; c--) {
      const d = Math.floor(rand() * (c + 1));
      [strata[c], strata[d]] = [strata[d], strata[c]];
    }
    cells.forEach((cell, c) => {
      const V = cell.reduce((a, i) => a + vis[i], 0);
      if (!(V > 0)) return;
      const order = cell.slice().sort((a, b) => near[a].tile - near[b].tile || a - b);
      let j = order[0],
        r = ((strata[c] + rand()) / cells.length) * V;
      for (const i of order) {
        r -= vis[i];
        j = i;
        if (r <= 0 && vis[i] > 0) break;
      }
      // Of the drawn card's row, the card whose face turns to the middle views as the cell's cards do together: the
      // cell's projected area over the views, each card's area times |n . d|, against one card's |n . d| times theirs.
      const row = Math.floor(near[j].tile / TILE_COLS),
        S = cell.reduce((a, i) => a + near[i].size ** 2, 0),
        face = (i: number) => {
          const { f: a, u: b } = near[i];
          return [b[1] * a[2] - b[2] * a[1], b[2] * a[0] - b[0] * a[2], b[0] * a[1] - b[1] * a[0]];
        },
        want = dirs.map((d) => cell.reduce((a, i) => a + near[i].size ** 2 * Math.abs(dot3(face(i), d)), 0) / S);
      let miss = Infinity;
      for (const i of cell) {
        if (!(vis[i] > 0) || Math.floor(near[i].tile / TILE_COLS) !== row) continue;
        const n = face(i),
          e = dirs.reduce((a, d, v) => a + (Math.abs(dot3(n, d)) - want[v]) ** 2, 0);
        if (e < miss) (miss = e), (j = i);
      }
      // It stands where the row's cards are seen, their centres weighted by visibility: where a card drawn by
      // visibility stands on average.
      const at: [number, number, number] = [0, 0, 0];
      let w = 0;
      for (const i of cell)
        if (Math.floor(near[i].tile / TILE_COLS) === row) {
          w += vis[i];
          for (let a = 0; a < 3; a++) at[a] += vis[i] * near[i].c[a];
        }
      kept.push({ ...near[j], c: [at[0] / w, at[1] / w, at[2] / w], size: Math.sqrt(S) });
    });
  }
  // Each mass's scale: a secant step in log space on how its visible pixels grow with the card side.
  const owner = woodOwners(middleWood, tree.masses, carrying),
    base = kept.map((k) => k.size),
    scale = new Float64Array(M).fill(1),
    prevS = new Float64Array(M),
    prevG = new Float64Array(M);
  for (let pass = 0; pass < MIDDLE_PASSES; pass++) {
    const mv = visibility(kept, p.atlas, middleWood, owner, M, view, nv.spans),
      got = Float64Array.from(mv.woodPx);
    mv.vis.forEach((x, i) => (got[kept[i].k] += x));
    if (Math.abs(got.reduce((a, b) => a + b, 0) / total - 1) < 0.003) break;
    for (let k = 0; k < M; k++) {
      if (!(got[k] > 0 && target[k] > 0)) continue;
      let e = 1;
      if (prevS[k] && Math.abs(Math.log(scale[k] / prevS[k])) > 1e-3)
        e = clamp(Math.log(got[k] / prevG[k]) / (2 * Math.log(scale[k] / prevS[k])), 0.15, 1);
      prevS[k] = scale[k];
      prevG[k] = got[k];
      scale[k] *= clamp((target[k] / got[k]) ** (1 / (2 * e)), 0.6, 1.5);
    }
    kept.forEach((k, i) => (k.size = base[i] * scale[k.k]));
  }
  return kept.map(({ c, f: d, u, size, tile, m, k }) => ({
    b: [c[0] - d[0] * size * 0.5, c[1] - d[1] * size * 0.5, c[2] - d[2] * size * 0.5],
    f: d,
    u,
    size,
    tile,
    m,
    k,
  }));
}

/**
 * A broadleaf at an age or height: trunk forking into limbs with pipe-model radii and twigs grown by space
 * colonisation, shaded inner branches shed, leaf cards cut from a code-drawn atlas, or the bare wood in winter.
 * @throws RangeError for an unknown species or an option out of range.
 * @example
 * const oak = generateBroadleafMesh('english-oak', { age: 'mature' });
 * oak.limbs; // 4 to 7
 */
export function generateBroadleafMesh(species: BroadleafSpecies, options: BroadleafMeshOptions = {}): BroadleafMesh {
  const detail = options.detail ?? 2;
  if (detail !== 0 && detail !== 1 && detail !== 2) throw new RangeError('detail must be 0, 1 or 2.');
  const p = prepare(species, options),
    seed = (options.seed ?? 1) >>> 0,
    w = wood(p, detail, seed),
    canopy =
      !p.live || detail === 0
        ? geometryData([], [], [], [])
        : detail === 2
          ? canopyOf(p.cards, 1, 1, p.atlas.width)
          : canopyOf(middleCards(p, wood(p, 2, seed).trunk, w.trunk), 1, 1, p.atlas.width);
  return {
    trunk: w.trunk,
    canopy,
    form: p.form,
    limbs: p.tree.limbs,
    masses: p.tree.masses.length,
    leafArea: p.leafArea,
    ...(p.crown ? { crown: p.crown } : {}),
    distanceTests: p.tree.distanceTests,
    skeleton: skeletonOf(p.tree, () => true, false),
    atlas: p.atlas,
  };
}

/** Options of {@link generateBroadleafImposter}. */
export interface BroadleafImposterOptions {
  /** Leaf clusters, 4 to 32, each drawn on three crossed boards with their own baked views. Default 16. */
  readonly clusters?: number;
  /**
   * Bake a normal per texel into `normal` (the shading normal of the card or limb each texel shows, in the board's
   * tangent frame, its length the mean resultant length of the texel's samples: 1 where they agree, shorter as the
   * leaves under it spread, read by Scatter `textures.bakedNormals`) and give every board its plane's normal. Off, the
   * boards take one normal a corner, out from the crown centre. Default true.
   */
  readonly normals?: boolean;
  /**
   * Bake each board texel's alpha as the share of its 4 by 4 samples the cluster covers (soft alpha), so a gap smaller
   * than a texel keeps its share of light: draw the boards with alpha to coverage or a hashed alpha test (Scatter
   * `textures.alphaCoverage`), faded edge-on with `normals` (Scatter `textures.edgeFade`): the board size is solved
   * on the coverage drawn that way. Off, each texel is on or off, the most covered kept until they sum to the soft
   * coverage (a coverage-matched cut of 2 by 2 samples, for an alpha cut at 0.5). Default true.
   */
  readonly softAlpha?: boolean;
}

/** The far level of a broadleaf: a billboard cloud of crossed boards, their uvs and the image they sample. */
export interface BroadleafImposter {
  /** The boards, one winding on four vertices: two triangles a board, 96 for 16 clusters. */
  readonly geometry: GeometryData;
  /** The leaf atlas (top half) with each board's baked view packed into the bottom half: sRGB albedo, alpha coverage. */
  readonly image: BroadleafImage;
  /** Share of the baked tiles' texels the tree covers (the mean alpha with `softAlpha`). */
  readonly coverage: number;
  /** The one size every board was scaled by about its own centre, so boards and stem cover what the near tree covers. */
  readonly scale: number;
  /** Texels a metre of the baked tiles. */
  readonly density: number;
  /**
   * With `normals` (the default): a tangent-space normal map the size of `image` (glTF normalTexture, as Scatter reads
   * it: x along the texture's u, y up the image (against its v), z along the board's normal), flat over the leaf atlas
   * half. Its alpha over the boards is each texel's edge-fade keep threshold (Scatter `textures.edgeFade`): one value
   * a card (or wood triangle), the one most of the texel's samples show, spread evenly by a hash, so a faded board
   * keeps or drops each card whole and the three boards of a cluster drop a card together.
   */
  readonly normal?: BroadleafImage;
}

const IMPOSTER_SAMPLES = 2,
  IMPOSTER_SOFT_SAMPLES = 4,
  IMPOSTER_PAD = 1,
  IMPOSTER_LLOYD = 12,
  IMPOSTER_REACH = 0.8,
  IMPOSTER_VIEWS = 12,
  // The soft far ring's size a cluster: solved over this many views, in at most this many steps.
  FAR_VIEWS = 32,
  FAR_STEPS = 2,
  IMPOSTER_GRID = 400;

// One orthographic z-buffer: `kind` 1 for a leaf pixel, 2 for wood; `color` (linear albedo) when a bake needs it, and
// `normal` (the shading normal, unnormalised) seen from `toward`, the unit direction to the viewer.
interface Ortho {
  W: number;
  H: number;
  depth: Float32Array;
  kind: Uint8Array;
  color?: Float32Array;
  normal?: Float32Array;
  toward?: readonly number[];
  // With soft alpha: each pixel's share of samples showing sky, the least (1 - alpha) of the boards over it whatever
  // their depth, each board's alpha read once a pixel as Scatter reads it (`ringAlpha`): Scatter draws the far ring
  // with the GPU's alpha to coverage, whose sample mask follows the alpha alone, so boards stacked in a pixel cover the
  // same samples and the pixel shows the largest alpha, not their union as independent layers (a product of
  // (1 - alpha)) would. The product solved the board size 2 to 4 percent short of the near coverage on finely leaved
  // crowns, and so did the alpha point-sampled at full resolution (KB-PROCEDURAL-OAKBLOB1). Wood makes it 0.
  clear?: Float32Array;
  // With soft alpha, when asked: the first index of the triangle that set each pixel's clear share, -1 for none or wood.
  owner?: Int32Array;
  // With soft alpha and `keep`, the view direction: a leaf triangle's texels are kept as Scatter's `textures.edgeFade`
  // draws them, where (t + 0.5) / 256 is under min(1, sqrt(3) |n . d|), n its face normal, t the texel's threshold.
  fade?: readonly number[];
  // With a bake's normal map: the card (or wood triangle) each pixel shows, `part` for the triangles drawn now.
  card?: Int32Array;
  part?: number;
  // With `fade`: the atlas' normal map, its alpha each leaf texel's edge-fade keep threshold (see `edgeKeepOf`).
  keep?: Uint8Array;
}
const ortho = (W: number, H: number, color: boolean): Ortho => ({
  W,
  H,
  depth: new Float32Array(W * H).fill(-Infinity),
  kind: new Uint8Array(W * H),
  ...(color ? { color: new Float32Array(W * H * 3) } : {}),
});

// The edge-fade keep threshold of a card (or any other id) as an 8-bit value: Scatter's `textures.edgeFade` keeps a
// texel whose threshold t has (t + 0.5) / 256 under the fade. An integer hash (the pcg output mix: Jarzynski and Olano,
// "Hash Functions for GPU Rendering", JCGT 9(3), 2020).
function edgeKeepOf(id: number): number {
  let h = (Math.imul(id >>> 0, 747796405) + 2891336453) >>> 0;
  h = Math.imul((h >>> ((h >>> 28) + 4)) ^ h, 277803737) >>> 0;
  return ((h >>> 22) ^ h) >>> 24;
}

// pcg2d (Jarzynski and Olano, "Hash Functions for GPU Rendering", JCGT 9(3), 2020) of the cell (x, y), its first word
// as a chance in [0, 1): Scatter's `scatterPcg`.
function pcg2(x: number, y: number): number {
  let a = x >>> 0,
    b = y >>> 0;
  a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
  b = (Math.imul(b, 1664525) + 1013904223) >>> 0;
  a = (a + Math.imul(b, 1664525)) >>> 0;
  b = (b + Math.imul(a, 1664525)) >>> 0;
  a = (a ^ (a >>> 16)) >>> 0;
  b = (b ^ (b >>> 16)) >>> 0;
  a = (a + Math.imul(b, 1664525)) >>> 0;
  return ((a ^ (a >>> 16)) >>> 8) / 16777216;
}

// An atlas' alpha as box mips, level 0 its own and each level the mean of the 2 by 2 texels under it, kept an atlas.
interface AlphaMip {
  w: number;
  h: number;
  a: Float32Array;
}
const alphaMips = new WeakMap<BroadleafImage, AlphaMip[]>();
function alphaMip(atlas: BroadleafImage, level: number): AlphaMip {
  let list = alphaMips.get(atlas);
  if (!list) {
    const a = new Float32Array(atlas.width * atlas.height);
    for (let i = 0; i < a.length; i++) a[i] = atlas.data[i * 4 + 3];
    alphaMips.set(atlas, (list = [{ w: atlas.width, h: atlas.height, a }]));
  }
  while (list.length <= level) {
    const p = list[list.length - 1],
      w = Math.max(1, p.w >> 1),
      h = Math.max(1, p.h >> 1),
      a = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) s += p.a[Math.min(p.h - 1, y * 2 + dy) * p.w + Math.min(p.w - 1, x * 2 + dx)];
        a[y * w + x] = s / 4;
      }
    list.push({ w, h, a });
  }
  return list[level];
}

// A coverage ring's alpha (0 to 255) at (u, v) as Scatter's fragment stage reads it once a pixel (`sharpShader`):
// minified (`rate` texels a pixel above 1), `scatterSpan` on level floor(log2 rate), each axis its own texel or the
// pair under its next level's texel; magnified, bilinear on level 0, drawn binary where a texel spans more than a pixel
// with the chance 1 - min(1, (ru + rv) / 2) (`scatterSharp`). Point-sampling level 0 instead read the boards' fine
// holes as the minified boards never show them and solved the far ring short (KB-PROCEDURAL-OAKBLOB1).
function ringAlpha(atlas: BroadleafImage, u: number, v: number, rate: number, ru: number, rv: number): number {
  if (rate > 1) {
    const level = Math.min(Math.floor(Math.log2(rate)), Math.floor(Math.log2(Math.max(atlas.width, atlas.height)))),
      m = alphaMip(atlas, level),
      x = Math.max(0, Math.min(m.w - 1, Math.floor(u * m.w))),
      y = Math.max(0, Math.min(m.h - 1, Math.floor(v * m.h))),
      bx = x & ~1,
      by = y & ~1,
      s = 2 ** level,
      pu = Math.min(1, Math.max(0, 2 - ru / s)),
      pv = Math.min(1, Math.max(0, 2 - rv / s)),
      oneX = pcg2(((bx >>> 1) + 0x51ed27) >>> 0, ((by >>> 1) ^ Math.imul(level, 0x9e3779b9)) >>> 0) < pu,
      oneY = pcg2(((bx >>> 1) + 0x3c6ef3) >>> 0, ((by >>> 1) ^ Math.imul(level + 64, 0x9e3779b9)) >>> 0) < pv,
      x0 = oneX ? x : bx,
      x1 = oneX ? x : Math.min(m.w - 1, bx + 1),
      y0 = oneY ? y : by,
      y1 = oneY ? y : Math.min(m.h - 1, by + 1);
    return Math.round((m.a[y0 * m.w + x0] + m.a[y0 * m.w + x1] + m.a[y1 * m.w + x0] + m.a[y1 * m.w + x1]) / 4);
  }
  const m = alphaMip(atlas, 0),
    fx = u * m.w - 0.5,
    fy = v * m.h - 0.5,
    x0 = Math.floor(fx),
    y0 = Math.floor(fy),
    ax = fx - x0,
    ay = fy - y0,
    g = (X: number, Y: number) => m.a[Math.max(0, Math.min(m.h - 1, Y)) * m.w + Math.max(0, Math.min(m.w - 1, X))];
  let a = Math.round(
    (1 - ay) * ((1 - ax) * g(x0, y0) + ax * g(x0 + 1, y0)) + ay * ((1 - ax) * g(x0, y0 + 1) + ax * g(x0 + 1, y0 + 1)),
  );
  if (rate < 1 && a > 0 && a < 255) {
    const lu = Math.ceil(Math.log2(Math.max(ru, 1e-20))),
      lv = Math.ceil(Math.log2(Math.max(rv, 1e-20))),
      kk = -lu * 32 - lv,
      cx = Math.floor(u * atlas.width * 2 ** -lu) >>> 0,
      cy = Math.floor(v * atlas.height * 2 ** -lv) >>> 0;
    if (pcg2((cx + Math.imul(kk * 2 + 1, 0x9e3779b9)) >>> 0, cy) < 1 - Math.min(1, (ru + rv) / 2))
      a = pcg2((cx + Math.imul(kk * 2, 0x9e3779b9)) >>> 0, cy) < a / 255 ? 255 : 0;
  }
  return a;
}

// Draws triangle `t` (its first index) of `g` into `o`. `q` holds each vertex's pixel x, y and its z toward the viewer;
// a leaf triangle (with `atlas`) is cut where the atlas alpha is under 128 and takes its texel's colour, wood takes
// `bark`. `eps` is the inside test's slack: 0 for the views of the size solve, 1e-6 for the bakes.
function drawTriangle(
  o: Ortho,
  q: Float64Array,
  g: GeometryData,
  t: number,
  atlas: BroadleafImage | null,
  bark: readonly number[],
  eps: number,
): void {
  const I = g.indices,
    UV = g.uvs,
    a = I[t],
    b = I[t + 1],
    c = I[t + 2],
    ax = q[a * 3],
    ay = q[a * 3 + 1],
    bx = q[b * 3],
    by = q[b * 3 + 1],
    cx = q[c * 3],
    cy = q[c * 3 + 1],
    area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (eps ? Math.abs(area) < 1e-12 : !area) return;
  const { W, H, depth, kind, color, normal, toward } = o,
    N = g.normals;
  // Seen from `toward`, wood seen from behind shades with its normal flipped, as a double-sided draw does: its front is
  // where cross(b - a, c - a) points (counter-clockwise on screen). A leaf card shades as Scatter's crownLight shows it
  // from either side (`scatterCrownSide`): its stored normal is the even blend of its face and the way out of its mass,
  // and the card shades with the face it shows blended with that way out, the stored normal mirrored about the face.
  // Flipping the stored normal leaned a card seen from behind into its mass (KB-PROCEDURAL-BAKEBACK1).
  let facing = 1;
  let seen: number[] | null = null;
  if (normal && toward) {
    const P = g.positions,
      e = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]],
      f = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]],
      x = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    facing = dot3(x, toward) < 0 ? -1 : 1;
    const l = Math.hypot(x[0], x[1], x[2]);
    if (atlas && l > 0) seen = [(facing * x[0]) / l, (facing * x[1]) / l, (facing * x[2]) / l];
  }
  // Scatter's edge fade of a coverage ring (`Ortho.fade`): the face normal against the view.
  let fade = 1;
  if (o.clear && o.fade && o.keep && atlas) {
    const P = g.positions,
      e = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]],
      f = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]],
      n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    fade = Math.min(1, (Math.sqrt(3) * Math.abs(dot3(n, o.fade))) / (Math.hypot(n[0], n[1], n[2]) || 1));
  }
  // A coverage ring's screen rates in texels a pixel: the larger (rate), and along u and v (ru, rv), and the keep
  // threshold's level, the one whose texels are at least a pixel.
  let rate = 1,
    ru = 1,
    rv = 1,
    lod = 0;
  if (o.clear && atlas) {
    const du1 = (UV[b * 2] - UV[a * 2]) * atlas.width,
      dv1 = (UV[b * 2 + 1] - UV[a * 2 + 1]) * atlas.height,
      du2 = (UV[c * 2] - UV[a * 2]) * atlas.width,
      dv2 = (UV[c * 2 + 1] - UV[a * 2 + 1]) * atlas.height,
      dudx = (du1 * (cy - ay) - du2 * (by - ay)) / area,
      dudy = (du2 * (bx - ax) - du1 * (cx - ax)) / area,
      dvdx = (dv1 * (cy - ay) - dv2 * (by - ay)) / area,
      dvdy = (dv2 * (bx - ax) - dv1 * (cx - ax)) / area;
    rate = Math.max(Math.hypot(dudx, dvdx), Math.hypot(dudy, dvdy));
    ru = Math.max(Math.abs(dudx), Math.abs(dudy));
    rv = Math.max(Math.abs(dvdx), Math.abs(dvdy));
    lod = Math.min(Math.max(0, Math.ceil(Math.log2(rate))), Math.floor(Math.log2(Math.max(atlas.width, atlas.height))));
  }
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))),
    x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx))),
    y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))),
    y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5,
        py = y + 0.5,
        w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area,
        w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area,
        w2 = 1 - w0 - w1;
      if (w0 < -eps || w1 < -eps || w2 < -eps) continue;
      const z = w0 * q[a * 3 + 2] + w1 * q[b * 3 + 2] + w2 * q[c * 3 + 2],
        i = y * W + x;
      if (z <= depth[i]) continue;
      let k = 0;
      if (atlas) {
        const tu = w0 * UV[a * 2] + w1 * UV[b * 2] + w2 * UV[c * 2],
          tv = w0 * UV[a * 2 + 1] + w1 * UV[b * 2 + 1] + w2 * UV[c * 2 + 1],
          tx = Math.min(atlas.width - 1, Math.floor(tu * atlas.width)),
          ty = Math.min(atlas.height - 1, Math.floor(tv * atlas.height));
        k = (ty * atlas.width + tx) * 4;
        if (o.clear) {
          let keep = true;
          if (o.keep && fade < 1) {
            const s = 2 ** lod,
              kx = Math.max(0, Math.min(atlas.width - 1, Math.floor((tu * atlas.width) / s) * s)),
              ky = Math.max(0, Math.min(atlas.height - 1, Math.floor((tv * atlas.height) / s) * s));
            keep = (o.keep[(ky * atlas.width + kx) * 4 + 3] + 0.5) / 256 < fade;
          }
          const sky = keep ? 1 - ringAlpha(atlas, tu, tv, rate, ru, rv) / 255 : 1;
          if (sky < o.clear[i]) {
            o.clear[i] = sky;
            if (o.owner) o.owner[i] = t;
          }
          continue;
        }
        if (atlas.data[k + 3] < 128) continue;
      } else if (o.clear) {
        o.clear[i] = 0;
        if (o.owner) o.owner[i] = -1;
        continue;
      }
      depth[i] = z;
      kind[i] = atlas ? 1 : 2;
      if (o.card) o.card[i] = o.part ?? -1;
      if (color) {
        color[i * 3] = atlas ? toLinear(atlas.data[k]) : bark[0];
        color[i * 3 + 1] = atlas ? toLinear(atlas.data[k + 1]) : bark[1];
        color[i * 3 + 2] = atlas ? toLinear(atlas.data[k + 2]) : bark[2];
      }
      if (normal && seen) {
        const m = [0, 1, 2].map((j) => w0 * N[a * 3 + j] + w1 * N[b * 3 + j] + w2 * N[c * 3 + j]),
          ml = Math.hypot(m[0], m[1], m[2]) || 1,
          side = dot3(seen, m) >= 0 ? 1 : -1,
          d = (2 * side * dot3(m, seen)) / (ml * ml),
          v = [0, 1, 2].map((j) => seen[j] + d * m[j] - side * seen[j]),
          vl = Math.hypot(v[0], v[1], v[2]);
        for (let j = 0; j < 3; j++) normal[i * 3 + j] = vl > 1e-3 ? v[j] / vl : seen[j];
      } else if (normal)
        for (let j = 0; j < 3; j++)
          normal[i * 3 + j] = facing * (w0 * N[a * 3 + j] + w1 * N[b * 3 + j] + w2 * N[c * 3 + j]);
    }
}

// The tree seen orthographically from azimuth `az` and elevation `el` on a 400 by 400 grid about (0, cy, 0), `extent`
// metres from the centre to the edge (the crown view of test/fixtures/crown-view.js): wood, then leaves cut by the
// atlas, or with `soft` each pixel's expected cover in `clear` (see `Ortho`), with `keep` (the normal map) each leaf
// face's texels kept as Scatter's `textures.edgeFade` draws them.
function crownView(
  parts: readonly (readonly [GeometryData, BroadleafImage | null])[],
  az: number,
  el: number,
  extent: number,
  cy: number,
  soft = false,
  keep?: Uint8Array,
  owner = false,
): Ortho {
  const d = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)],
    l = Math.hypot(Math.cos(az), 0, -Math.sin(az)) || 1,
    u = [Math.cos(az) / l, 0 / l, -Math.sin(az) / l],
    v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]],
    cell = extent / (IMPOSTER_GRID / 2),
    W = IMPOSTER_GRID,
    o = ortho(W, W, false);
  if (soft) o.clear = new Float32Array(W * W).fill(1);
  if (soft && keep) (o.fade = d), (o.keep = keep);
  if (soft && owner) o.owner = new Int32Array(W * W).fill(-1);
  for (const [g, atlas] of parts) {
    const P = g.positions,
      n = P.length / 3,
      q = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x = P[i * 3],
        y = P[i * 3 + 1],
        z = P[i * 3 + 2];
      q[i * 3] = W / 2 + (x * u[0] + y * u[1] + z * u[2]) / cell;
      q[i * 3 + 1] = W / 2 - (x * v[0] + (y - cy) * v[1] + z * v[2]) / cell;
      q[i * 3 + 2] = x * d[0] + y * d[1] + z * d[2];
    }
    for (let t = 0; t < g.indices.length; t += 3) drawTriangle(o, q, g, t, atlas, [0, 0, 0], 0);
  }
  return o;
}

const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross3 = (a: readonly number[], b: readonly number[]): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];

// The near cards grouped by centre into `K` clusters: the card nearest the mean centre first, then farthest-point
// seeds (Gonzalez 1985), then IMPOSTER_LLOYD passes of Lloyd's (1982) k-means.
function cardClusters(cc: Float64Array, K: number): { groups: number[][]; cen: number[][] } {
  const n = cc.length / 3,
    mid = [0, 0, 0],
    P = (j: number) => [cc[j * 3], cc[j * 3 + 1], cc[j * 3 + 2]];
  for (let j = 0; j < n; j++) for (let a = 0; a < 3; a++) mid[a] += cc[j * 3 + a] / n;
  let first = 0,
    bd = Infinity;
  for (let j = 0; j < n; j++) {
    const d = Math.hypot(cc[j * 3] - mid[0], cc[j * 3 + 1] - mid[1], cc[j * 3 + 2] - mid[2]);
    if (d < bd) (bd = d), (first = j);
  }
  const cen = [P(first)],
    dist = new Float64Array(n).fill(Infinity);
  while (cen.length < K) {
    const last = cen[cen.length - 1];
    let far = 0,
      fd = -1;
    for (let j = 0; j < n; j++) {
      dist[j] = Math.min(dist[j], Math.hypot(cc[j * 3] - last[0], cc[j * 3 + 1] - last[1], cc[j * 3 + 2] - last[2]));
      if (dist[j] > fd) (fd = dist[j]), (far = j);
    }
    cen.push(P(far));
  }
  const own = new Int32Array(n);
  for (let it = 0; it < IMPOSTER_LLOYD; it++) {
    for (let j = 0; j < n; j++) {
      let b = 0,
        d0 = Infinity;
      for (let k = 0; k < K; k++) {
        const d = (cc[j * 3] - cen[k][0]) ** 2 + (cc[j * 3 + 1] - cen[k][1]) ** 2 + (cc[j * 3 + 2] - cen[k][2]) ** 2;
        if (d < d0) (d0 = d), (b = k);
      }
      own[j] = b;
    }
    const sum = cen.map(() => [0, 0, 0, 0]);
    for (let j = 0; j < n; j++) {
      const s = sum[own[j]];
      s[0] += cc[j * 3];
      s[1] += cc[j * 3 + 1];
      s[2] += cc[j * 3 + 2];
      s[3]++;
    }
    sum.forEach((s, k) => {
      if (s[3]) cen[k] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    });
  }
  const groups: number[][] = cen.map(() => []);
  for (let j = 0; j < n; j++) groups[own[j]].push(j);
  return { groups, cen };
}

interface Board {
  n: number[];
  u: number[];
  v: number[];
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  off: number;
  cards: readonly number[];
  wood: readonly number[];
}

/**
 * Bakes a broadleaf mesh into a billboard cloud (Decoret, Durand, Sillion and Dorsey 2003; Behrendt et al. 2005): the
 * near cards are grouped into `clusters` by centre, and each cluster is drawn on three crossed boards through its
 * centroid, their frame turned by a fixed spread (golden angle and the R2 sequence), each board holding its own
 * orthographic view of the cluster's cards and of the limb wood within reach (albedo, coverage-matched alpha). The
 * boards are then scaled by one size so boards and `stem` cover as much inside the near outline as the near tree,
 * summed over 12 views, and with soft alpha each cluster by its own size so each of 32 views covers as much as the
 * near tree there. Pass the near mesh (canopy as quads of 6 indices, one winding, as `generateBroadleafMesh` makes it) and,
 * when the far ring draws one, its stem: stem wood is left out of the boards.
 * @throws RangeError for a bad cluster count, a mesh with no leaf cards or an atlas that is not twice as tall as wide.
 */
export function generateBroadleafImposter(
  mesh: {
    readonly trunk: GeometryData;
    readonly canopy: GeometryData;
    readonly form?: BroadleafForm;
    readonly atlas: BroadleafImage;
    readonly stem?: GeometryData;
  },
  options: BroadleafImposterOptions = {},
): BroadleafImposter {
  const K0 = options.clusters ?? 16,
    normals = options.normals ?? true,
    soft = options.softAlpha ?? true,
    atlas = mesh.atlas,
    S = atlas.width,
    can = mesh.canopy,
    wd = mesh.trunk,
    stem = mesh.stem;
  if (!(Number.isInteger(K0) && K0 >= 4 && K0 <= 32)) throw new RangeError('clusters must be 4 to 32.');
  if (atlas.height !== 2 * S) throw new RangeError('The atlas must be twice as tall as it is wide.');
  const nc = can.indices.length / 6;
  if (!(nc >= 1 && Number.isInteger(nc))) throw new RangeError('The imposter needs leaf cards (quads of 6 indices).');
  const sp = BROADLEAF_SPECIES[mesh.form?.species ?? 'english-oak'],
    bark = sp.bark,
    leaves = sp.leaves;
  let R = 0,
    top = 0;
  for (const g of [wd, can])
    for (let k = 0; k < g.positions.length; k += 3) {
      R = Math.max(R, Math.hypot(g.positions[k], g.positions[k + 2]));
      top = Math.max(top, g.positions[k + 1]);
    }
  // Card centres (four vertices a card) and wood triangle centres.
  const cc = new Float64Array(nc * 3),
    nw = wd.indices.length / 3,
    wc = new Float64Array(nw * 3);
  for (let j = 0; j < nc; j++) {
    const seen = [...new Set(Array.from({ length: 6 }, (_, k) => can.indices[j * 6 + k]))];
    for (const i of seen) for (let a = 0; a < 3; a++) cc[j * 3 + a] += can.positions[i * 3 + a] / seen.length;
  }
  for (let t = 0; t < nw; t++)
    for (let k = 0; k < 3; k++)
      for (let a = 0; a < 3; a++) wc[t * 3 + a] += wd.positions[wd.indices[t * 3 + k] * 3 + a] / 3;
  const K = Math.min(K0, nc),
    { groups, cen } = cardClusters(cc, K);
  // Limb wood: triangles not beside the stem (0.4 m in height and 0.3 m across from every stem vertex). Each goes to
  // the nearest cluster centroid within IMPOSTER_REACH of that cluster's reach.
  const reach = groups.map((g, k) => {
      let r = 0;
      for (const j of g)
        r = Math.max(r, Math.hypot(cc[j * 3] - cen[k][0], cc[j * 3 + 1] - cen[k][1], cc[j * 3 + 2] - cen[k][2]));
      return r;
    }),
    woodOf: number[][] = groups.map(() => []),
    sv = stem?.positions ?? new Float32Array(0);
  for (let t = 0; t < nw; t++) {
    const p = [wc[t * 3], wc[t * 3 + 1], wc[t * 3 + 2]];
    let beside = false;
    for (let k = 0; k < sv.length && !beside; k += 3)
      if (Math.abs(sv[k + 1] - p[1]) < 0.4 && Math.hypot(sv[k] - p[0], sv[k + 2] - p[2]) < 0.3) beside = true;
    if (beside) continue;
    let b = -1,
      d0 = Infinity;
    for (let k = 0; k < cen.length; k++) {
      const d = Math.hypot(p[0] - cen[k][0], p[1] - cen[k][1], p[2] - cen[k][2]);
      if (d < d0 && d < reach[k] * IMPOSTER_REACH) (d0 = d), (b = k);
    }
    if (b >= 0) woodOf[b].push(t);
  }
  // Three boards a cluster: normals a0, a1 and up of a frame from a fixed spread (no random draw).
  const boards: Board[] = [];
  groups.forEach((g, j) => {
    if (!g.length) return;
    const yaw = j * 2.39996323,
      tilt = Math.acos(1 - ((j * 0.7548776662) % 1)),
      roll = ((j * 0.569840291) % 1) * 2 * Math.PI,
      up = [Math.sin(tilt) * Math.cos(roll), Math.cos(tilt), Math.sin(tilt) * Math.sin(roll)],
      a0 = norm(cross3(up, [Math.sin(yaw), 0, Math.cos(yaw)])),
      a1 = cross3(up, a0);
    for (const axis of [a0, a1, up]) {
      const n = norm(axis as [number, number, number]),
        w = Math.abs(n[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0],
        dw = dot3(w, n),
        v = norm([w[0] - dw * n[0], w[1] - dw * n[1], w[2] - dw * n[2]]),
        u = cross3(v, n);
      let u0 = Infinity,
        u1 = -Infinity,
        v0 = Infinity,
        v1 = -Infinity;
      const eat = (P: ArrayLike<number>, i: number) => {
        const p = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]],
          pu = dot3(p, u),
          pv = dot3(p, v);
        u0 = Math.min(u0, pu);
        u1 = Math.max(u1, pu);
        v0 = Math.min(v0, pv);
        v1 = Math.max(v1, pv);
      };
      for (const c of g) for (let k = 0; k < 6; k++) eat(can.positions, can.indices[c * 6 + k]);
      for (const t of woodOf[j]) for (let k = 0; k < 3; k++) eat(wd.positions, wd.indices[t * 3 + k]);
      boards.push({ n, u, v, u0, u1, v0, v1, off: dot3(cen[j], n), cards: g, wood: woodOf[j] });
    }
  });
  // One texel density for every tile, shelf-packed into the lower S by S half, found by bisection.
  const packAt = (dens: number) => {
    const tiles = boards.map((p, i) => ({
      i,
      w: Math.max(2, Math.ceil((p.u1 - p.u0) * dens)),
      h: Math.max(2, Math.ceil((p.v1 - p.v0) * dens)),
      x: 0,
      y: 0,
    }));
    tiles.sort((a, b) => b.h - a.h);
    let x = 0,
      y = 0,
      rowH = 0;
    for (const t of tiles) {
      if (t.w + IMPOSTER_PAD > S) return null;
      if (x + t.w + IMPOSTER_PAD > S) (x = 0), (y += rowH + IMPOSTER_PAD), (rowH = 0);
      t.x = x;
      t.y = y;
      x += t.w + IMPOSTER_PAD;
      rowH = Math.max(rowH, t.h);
    }
    return y + rowH <= S ? tiles : null;
  };
  let dLo = 0.5,
    dHi = 200,
    tiles: ReturnType<typeof packAt> = null;
  for (let it = 0; it < 30; it++) {
    const m = (dLo + dHi) / 2,
      t = packAt(m);
    if (t) (tiles = t), (dLo = m);
    else dHi = m;
  }
  if (!tiles) throw new RangeError('The atlas is too small for the imposter tiles.');
  const data = new Uint8Array(atlas.data),
    ss = soft ? IMPOSTER_SOFT_SAMPLES : IMPOSTER_SAMPLES,
    pos: number[] = [],
    uvs: number[] = [],
    idx: number[] = [],
    qc = new Float64Array(can.positions.length),
    qw = new Float64Array(wd.positions.length),
    boardNormals: (readonly number[])[] = [],
    // The normal map: flat (0, 0, 1) wherever no board texel is.
    nd = normals ? new Uint8Array(data.length).fill(255) : undefined;
  if (nd) for (let q = 0; q < nd.length; q += 4) (nd[q] = 128), (nd[q + 1] = 128);
  data.fill(0, S * S * 4);
  let texels = 0,
    covered = 0;
  for (const t of tiles) {
    const p = boards[t.i],
      W = t.w * ss,
      H = t.h * ss,
      o = ortho(W, H, true),
      sx = W / (p.u1 - p.u0),
      sy = H / (p.v1 - p.v0),
      project = (P: ArrayLike<number>, q: Float64Array, i: number) => {
        const pp = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
        q[i * 3] = (dot3(pp, p.u) - p.u0) * sx;
        q[i * 3 + 1] = (p.v1 - dot3(pp, p.v)) * sy;
        q[i * 3 + 2] = dot3(pp, p.n);
      };
    if (nd) (o.normal = new Float32Array(W * H * 3)), (o.toward = p.n), (o.card = new Int32Array(W * H).fill(-1));
    for (const c of p.cards) for (let k = 0; k < 6; k++) project(can.positions, qc, can.indices[c * 6 + k]);
    for (const c of p.cards)
      for (let k = 0; k < 6; k += 3) (o.part = c), drawTriangle(o, qc, can, c * 6 + k, atlas, bark, 1e-6);
    for (const w of p.wood) for (let k = 0; k < 3; k++) project(wd.positions, qw, wd.indices[w * 3 + k]);
    for (const w of p.wood) (o.part = nc + w), drawTriangle(o, qw, wd, w * 3, null, bark, 1e-6);
    // Down to texels: soft coverage, mean colour; the tile's mean colour for the empty texels.
    const n = t.w * t.h,
      hits = new Uint8Array(n),
      cl = new Float32Array(n * 3),
      col = o.color as Float32Array;
    let sumA = 0,
      mr = 0,
      mg = 0,
      mb = 0,
      mn = 0;
    for (let y = 0; y < t.h; y++)
      for (let x = 0; x < t.w; x++) {
        let h = 0,
          r = 0,
          g = 0,
          b = 0;
        for (let dy = 0; dy < ss; dy++)
          for (let dx = 0; dx < ss; dx++) {
            const i = (y * ss + dy) * W + x * ss + dx;
            if (o.kind[i]) h++, (r += col[i * 3]), (g += col[i * 3 + 1]), (b += col[i * 3 + 2]);
          }
        const k = y * t.w + x;
        hits[k] = h;
        sumA += Math.fround(h / (ss * ss));
        if (h)
          (cl[k * 3] = r / h),
            (cl[k * 3 + 1] = g / h),
            (cl[k * 3 + 2] = b / h),
            (mr += r),
            (mg += g),
            (mb += b),
            (mn += h);
      }
    // Coverage-matched cut (Castano 2010): alpha on as many texels as the soft coverage sums to, the most covered first.
    // With soft alpha every texel keeps its own share instead (below).
    const keep = Math.min(n, Math.round(sumA)),
      on = new Uint8Array(n);
    let kept = 0;
    for (let h = ss * ss; h > 0 && kept < keep; h--)
      for (let k = 0; k < n && kept < keep; k++) if (hits[k] === h) (on[k] = 1), kept++;
    texels += n;
    covered += soft ? sumA : kept;
    const fill = mn
      ? [(mr / mn) * 0.7, (mg / mn) * 0.7, (mb / mn) * 0.7]
      : [leaves[0] * 0.7, leaves[1] * 0.7, leaves[2] * 0.7];
    for (let y = 0; y < t.h; y++)
      for (let x = 0; x < t.w; x++) {
        const k = y * t.w + x,
          q = ((S + t.y + y) * S + t.x + x) * 4,
          has = hits[k] > 0;
        data[q] = toSrgb(has ? cl[k * 3] : fill[0]);
        data[q + 1] = toSrgb(has ? cl[k * 3 + 1] : fill[1]);
        data[q + 2] = toSrgb(has ? cl[k * 3 + 2] : fill[2]);
        data[q + 3] = soft ? Math.round((255 * hits[k]) / (ss * ss)) : on[k] ? 255 : 0;
      }
    // Each texel's normal: the mean shading normal of its samples as the near tree shows them from the board's side
    // (Max and Ohsaki 1995; Cignoni et al. 1998), in the frame Scatter's cotangent frame decodes on the board: x along
    // the texture's u (the board's u), y along its v (against the board's v, as the tile's rows run down), z along the
    // board's normal. A texel with no sample takes the tile's mean, so mip levels blend no foreign normal in.
    // The stored vector's length is the samples' mean resultant length r (the mean of their unit normals, 1 when they
    // agree), so the spread a texel averages away reaches the draw as roughness (Scatter `textures.bakedNormals`;
    // Toksvig, "Mipmapping Normal Maps", JGT 2005). A unit normal a texel took the alder's boards' sky reflection to
    // 1.19 times the near crown's: their reflections bunched where the near cards' leaves spread them
    // (KB-PROCEDURAL-BOARDSPEC1).
    if (nd && o.normal) {
      const sn = o.normal,
        tn = new Float32Array(n * 3),
        mean = [0, 0, 0];
      let all = 0;
      for (let y = 0; y < t.h; y++)
        for (let x = 0; x < t.w; x++) {
          const k = y * t.w + x;
          for (let dy = 0; dy < ss; dy++)
            for (let dx = 0; dx < ss; dx++) {
              const i = (y * ss + dy) * W + x * ss + dx,
                l = Math.hypot(sn[i * 3], sn[i * 3 + 1], sn[i * 3 + 2]);
              if (o.kind[i] && l > 0) for (let j = 0; j < 3; j++) tn[k * 3 + j] += sn[i * 3 + j] / l;
            }
          for (let j = 0; j < 3; j++) mean[j] += tn[k * 3 + j];
          all += hits[k];
        }
      for (let k = 0; k < n; k++) {
        const w = hits[k] ? [tn[k * 3], tn[k * 3 + 1], tn[k * 3 + 2]] : mean,
          r = Math.min(1, Math.hypot(w[0], w[1], w[2]) / Math.max(1, hits[k] || all));
        let nx = dot3(w, p.u),
          ny = dot3(w, p.v),
          nz = Math.max(0, dot3(w, p.n));
        const l = Math.hypot(nx, ny, nz);
        if (l > 0) (nx *= r / l), (ny *= r / l), (nz *= r / l);
        else (nx = 0), (ny = 0), (nz = 1);
        const q = ((S + t.y + Math.floor(k / t.w)) * S + t.x + (k % t.w)) * 4;
        nd[q] = Math.round((nx * 0.5 + 0.5) * 255);
        nd[q + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        nd[q + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        // The edge-fade keep: the card (or wood triangle) most of the texel's samples show, so every board of a
        // cluster keeps or drops a card whole and together; an empty texel takes its own place's.
        const ty = Math.floor(k / t.w),
          tx = k % t.w,
          seen = new Map<number, number>();
        let best = -1,
          most = 0;
        for (let dy = 0; dy < ss; dy++)
          for (let dx = 0; dx < ss; dx++) {
            const id = (o.card as Int32Array)[(ty * ss + dy) * W + tx * ss + dx];
            if (id < 0) continue;
            const m = (seen.get(id) ?? 0) + 1;
            seen.set(id, m);
            if (m > most) (most = m), (best = id);
          }
        nd[q + 3] = edgeKeepOf(best >= 0 ? best : 0x40000000 + (S + t.y + ty) * S + t.x + tx);
      }
    }
    // The board on its four vertices; its winding is picked once its normals are known.
    const first = pos.length / 3,
      mu = (p.u0 + p.u1) / 2,
      mv = (p.v0 + p.v1) / 2;
    for (const [cu, cv] of [
      [p.u0, p.v0],
      [p.u1, p.v0],
      [p.u1, p.v1],
      [p.u0, p.v1],
    ]) {
      const pu = mu + (cu - mu) * 1,
        pv = mv + (cv - mv) * 1;
      pos.push(
        p.u[0] * pu + p.v[0] * pv + p.n[0] * p.off,
        p.u[1] * pu + p.v[1] * pv + p.n[1] * p.off,
        p.u[2] * pu + p.v[2] * pv + p.n[2] * p.off,
      );
      uvs.push(
        (t.x + ((cu - p.u0) / (p.u1 - p.u0)) * t.w) / S,
        (S + t.y + ((p.v1 - cv) / (p.v1 - p.v0)) * t.h) / atlas.height,
      );
    }
    // With a normal map the board's front is the baked side, +n: (first, first + 1, first + 2) faces u x v.
    const uv = [
      p.u[1] * p.v[2] - p.u[2] * p.v[1],
      p.u[2] * p.v[0] - p.u[0] * p.v[2],
      p.u[0] * p.v[1] - p.u[1] * p.v[0],
    ];
    if (nd && dot3(uv, p.n) < 0) idx.push(first, first + 2, first + 1, first, first + 3, first + 2);
    else idx.push(first, first + 1, first + 2, first, first + 2, first + 3);
    if (nd) boardNormals.push(p.n);
  }
  const geometry = geometryData(pos, new Array<number>(pos.length).fill(0), uvs, idx),
    image = { width: S, height: atlas.height, data };
  // One size for the tree (secant on the scale): boards and stem cover as many pixels inside the near outline's row
  // spans as the near tree, summed over IMPOSTER_VIEWS views from 0 to 37 degrees up.
  const height = mesh.form?.height ?? top,
    radius = mesh.form ? (mesh.form.crownWidth / 2) * 1.1 : R * 1.1,
    extent = Math.max(height / 2, radius) * 1.05,
    cy = height / 2,
    dirs = Array.from({ length: IMPOSTER_VIEWS }, (_, k) => [
      k * 2.39996323,
      Math.asin(0.6 * ((k + 0.5) / IMPOSTER_VIEWS)),
    ]),
    spans = dirs.map(([az, el]) => {
      const v = crownView(
          [
            [wd, null],
            [can, atlas],
          ],
          az,
          el,
          extent,
          cy,
        ),
        lo = new Int32Array(v.H).fill(-1),
        hi = new Int32Array(v.H).fill(-1);
      let all = 0;
      for (let y = 0; y < v.H; y++)
        for (let x = 0; x < v.W; x++)
          if (v.kind[y * v.W + x]) {
            all++;
            if (lo[y] < 0) lo[y] = x;
            hi[y] = x;
          }
      return { lo, hi, all };
    }),
    spanOf = ([az, el]: number[]) => {
      const v = crownView(
          [
            [wd, null],
            [can, atlas],
          ],
          az,
          el,
          extent,
          cy,
        ),
        lo = new Int32Array(v.H).fill(-1),
        hi = new Int32Array(v.H).fill(-1);
      let all = 0;
      for (let y = 0; y < v.H; y++)
        for (let x = 0; x < v.W; x++)
          if (v.kind[y * v.W + x]) {
            all++;
            if (lo[y] < 0) lo[y] = x;
            hi[y] = x;
          }
      return { lo, hi, all };
    },
    fine = Array.from({ length: FAR_VIEWS }, (_, k) => [k * 2.39996323, Math.asin(0.6 * ((k + 0.5) / FAR_VIEWS))]),
    fineSpans = fine.map(spanOf),
    total = spans.reduce((s, v) => s + v.all, 0),
    base = Float32Array.from(geometry.positions),
    P = geometry.positions,
    nClusters = boards.length / 3,
    each = new Float64Array(nClusters).fill(1),
    apply = (s: number) => {
      for (let f = 0; f < base.length; f += 12) {
        const m = [0, 0, 0],
          t = s * each[Math.floor(f / 36)];
        for (let i = 0; i < 4; i++) for (let a = 0; a < 3; a++) m[a] += base[f + i * 3 + a] / 4;
        for (let i = 0; i < 4; i++)
          for (let a = 0; a < 3; a++) P[f + i * 3 + a] = m[a] + (base[f + i * 3 + a] - m[a]) * t;
      }
    },
    perView = (s: number) => {
      apply(s);
      const won = Array.from({ length: nClusters }, () => new Float64Array(fine.length)),
        e = fine.map(([az, el], d) => {
          const v = crownView(
              [...(stem ? [[stem, null] as const] : []), [geometry, image]],
              az,
              el,
              extent,
              cy,
              soft,
              nd,
              true,
            ),
            { lo, hi, all: near } = fineSpans[d],
            clear = v.clear,
            owner = v.owner;
          let all = 0;
          for (let y = 0; y < v.H; y++)
            for (let x = lo[y]; lo[y] >= 0 && x <= hi[y]; x++) {
              const i = y * v.W + x,
                c = clear ? 1 - clear[i] : v.kind[i] ? 1 : 0;
              all += c;
              if (owner && owner[i] >= 0) won[Math.floor(owner[i] / 18)][d] += c / near;
            }
          return all / near - 1;
        });
      return { e, won };
    },
    error = (s: number) => {
      apply(s);
      let all = 0;
      dirs.forEach(([az, el], d) => {
        const v = crownView(
            [...(stem ? [[stem, null] as const] : []), [geometry, image]],
            az,
            el,
            extent,
            cy,
            soft,
            nd,
          ),
          { lo, hi } = spans[d],
          clear = v.clear;
        for (let y = 0; y < v.H; y++)
          for (let x = lo[y]; lo[y] >= 0 && x <= hi[y]; x++)
            all += clear ? 1 - clear[y * v.W + x] : v.kind[y * v.W + x] ? 1 : 0;
      });
      return all / total - 1;
    };
  let s0 = 1,
    e0 = error(s0),
    s1 = 1.04,
    e1 = error(s1);
  for (let it = 0; it < 3 && Math.abs(e1) > 0.002; it++) {
    const s2 = Math.min(1.5, Math.max(0.7, s1 - (e1 * (s1 - s0)) / (e1 - e0 || 1e-9)));
    s0 = s1;
    e0 = e1;
    s1 = s2;
    e1 = error(s1);
  }
  // Then a size a cluster, so each of FAR_VIEWS views from 0 to 37 degrees up covers as much as the near tree there, not
  // only their sum: damped Gauss-Newton steps on the clusters' log sizes (Levenberg 1944; Marquardt 1963, SIAM J. Appl.
  // Math. 11(2), 431-441), the damping the Jacobian's mean diagonal. A cluster's column is twice the share of each view
  // it covers (its boards' area grows as the square of their size), read from one render a view that keeps which board
  // set each pixel; a step is kept only if the views' summed squared error falls.
  if (soft) {
    const sq = (e: readonly number[]) => e.reduce((a, b) => a + b * b, 0);
    let { e, won } = perView(s1),
      cost = sq(e);
    for (let it = 0; it < FAR_STEPS; it++) {
      const n = nClusters,
        A = Array.from({ length: n }, (_, a) =>
          Array.from({ length: n }, (_, b) => 4 * won[a].reduce((t, x, v) => t + x * won[b][v], 0)),
        ),
        g = Array.from({ length: n }, (_, a) => -2 * won[a].reduce((t, x, v) => t + x * e[v], 0)),
        lam = A.reduce((t, r, a) => t + r[a], 0) / n || 1e-9;
      for (let a = 0; a < n; a++) A[a][a] += lam;
      for (let a = 0; a < n; a++) {
        let piv = a;
        for (let b = a + 1; b < n; b++) if (Math.abs(A[b][a]) > Math.abs(A[piv][a])) piv = b;
        [A[a], A[piv]] = [A[piv], A[a]];
        [g[a], g[piv]] = [g[piv], g[a]];
        for (let b = a + 1; b < n; b++) {
          const f = A[b][a] / A[a][a];
          for (let k = a; k < n; k++) A[b][k] -= f * A[a][k];
          g[b] -= f * g[a];
        }
      }
      const dx = new Array<number>(n).fill(0);
      for (let a = n - 1; a >= 0; a--) {
        let t = g[a];
        for (let k = a + 1; k < n; k++) t -= A[a][k] * dx[k];
        dx[a] = Math.max(-0.2, Math.min(0.2, t / A[a][a]));
      }
      const before = Float64Array.from(each);
      for (let c = 0; c < n; c++) each[c] *= Math.exp(dx[c]);
      const next = perView(s1);
      if (!(sq(next.e) < cost)) {
        each.set(before);
        break;
      }
      ({ e, won } = next);
      cost = sq(e);
    }
    apply(s1);
  }
  if (nd) {
    // With the normal map each board carries its plane's normal, toward its baked side; the texels carry the rest.
    for (let k = 0; k < P.length; k += 3)
      for (let j = 0; j < 3; j++) geometry.normals[k + j] = boardNormals[Math.floor(k / 12)][j];
    return {
      geometry,
      image,
      coverage: covered / texels,
      scale: s1,
      density: dLo,
      normal: { width: S, height: atlas.height, data: nd },
    };
  }
  // Board normals: out from the crown centre and a little up, so a board lights as the crown does.
  for (let k = 0; k < P.length; k += 3) {
    const x = P[k],
      y = P[k + 1] - cy,
      z = P[k + 2],
      l = Math.hypot(x, y + 0.45 * R, z) || 1;
    geometry.normals[k] = x / l;
    geometry.normals[k + 1] = (y + 0.45 * R) / l;
    geometry.normals[k + 2] = z / l;
  }
  // One winding a board, its front on the side its four normals lean to (KB-PROCEDURAL-WINDING1).
  const N = geometry.normals,
    I = geometry.indices;
  for (let f = 0; f < I.length; f += 6) {
    const a = I[f] * 3,
      e = [P[a + 3] - P[a], P[a + 4] - P[a + 1], P[a + 5] - P[a + 2]],
      g = [P[a + 6] - P[a], P[a + 7] - P[a + 1], P[a + 8] - P[a + 2]];
    let lean = 0;
    for (let i = 0; i < 4; i++)
      lean +=
        (e[1] * g[2] - e[2] * g[1]) * N[a + i * 3] +
        (e[2] * g[0] - e[0] * g[2]) * N[a + i * 3 + 1] +
        (e[0] * g[1] - e[1] * g[0]) * N[a + i * 3 + 2];
    if (lean < 0) [I[f + 1], I[f + 2], I[f + 4], I[f + 5]] = [I[f + 2], I[f + 1], I[f + 5], I[f + 4]];
  }
  return { geometry, image, coverage: covered / texels, scale: s1, density: dLo };
}

/** Options of {@link broadleafLevels}. */
export interface BroadleafLevelsOptions extends Omit<BroadleafMeshOptions, 'detail' | 'atlasSize'> {
  /** Atlas image side; the imposter's tiles pack into the lower half. Default 512. */
  readonly imposterSize?: number;
  /** Bake the far boards' normal map (see {@link BroadleafImposterOptions.normals}). Default true. */
  readonly normals?: boolean;
  /**
   * Bake the far boards' alpha soft (see {@link BroadleafImposterOptions.softAlpha}); `textures.alphaCoverage` then
   * asks Scatter to draw the far ring's alpha as coverage. Default true.
   */
  readonly softAlpha?: boolean;
}

/** The three LOD rings of a broadleaf for scatter: near and middle meshes and the imposter (leafed trees). */
export interface BroadleafLevels {
  readonly form: BroadleafForm;
  /** Wood per ring: near, middle, far (the stem alone for a leafed tree; its limbs are baked into the boards). */
  readonly trunk: readonly [GeometryData, GeometryData, GeometryData];
  /** Cards per ring: near, middle, imposter boards (192 triangles); empty on a bare tree. */
  readonly canopy: readonly [GeometryData, GeometryData, GeometryData];
  /** Scatter `crownLight` of the canopy rings (see {@link BroadleafCrownLight}); undefined on a bare tree. */
  readonly crown?: BroadleafCrownLight;
  /** Scatter `textures` of the canopy rings: uvs per ring and the shared atlas (undefined on a bare tree). */
  readonly textures?: {
    readonly uvs: readonly [Float32Array, Float32Array, Float32Array];
    readonly baseColor: BroadleafImage;
    /** The far boards' normal map (`normals`, default on): flat over the leaf atlas half. */
    readonly normal?: BroadleafImage;
    readonly alphaCutoff: number;
    /** With `softAlpha` (the default): [false, false, true], the far ring's soft board alpha drawn as coverage (Scatter). */
    readonly alphaCoverage?: readonly [boolean, boolean, boolean];
    /**
     * With `softAlpha` and `normals` (the defaults): true, the far boards fade as they turn edge-on (Scatter
     * `textures.edgeFade`), each board texel's keep threshold in the normal map's alpha.
     */
    readonly edgeFade?: boolean;
    /**
     * With `normals` (the default): [false, false, true], the far boards' normal map holds the crown's shading normals
     * baked about each board's plane (Scatter `textures.bakedNormals`), so with the crown light they bend the face as
     * drawn, not the near cards' crown blend (KB-PROCEDURAL-BOARDSPEC1).
     */
    readonly bakedNormals?: readonly [boolean, boolean, boolean];
  };
}

/**
 * A broadleaf's three scatter LOD rings: near (detail 2), middle (detail 1) and, for a leafed tree, the imposter of
 * the near mesh beside its stem, all drawing one atlas image (draw the canopy white: its colour is in the image). A bare tree draws
 * its wood at three coarseness levels. The tree is grown once for all rings.
 */
export function broadleafLevels(species: BroadleafSpecies, options: BroadleafLevelsOptions = {}): BroadleafLevels {
  const { imposterSize, normals, softAlpha, ...rest } = options,
    p = prepare(species, { ...rest, ...(imposterSize === undefined ? {} : { atlasSize: imposterSize }) }),
    seed = (options.seed ?? 1) >>> 0,
    near = wood(p, 2, seed),
    middle = wood(p, 1, seed);
  if (!p.live) {
    const far = wood(p, 0, seed),
      none = geometryData([], [], [], []);
    return { form: p.form, trunk: [near.trunk, middle.trunk, far.trunk], canopy: [none, none, none] };
  }
  const nearCanopy = canopyOf(p.cards, 1, 1, p.atlas.width),
    middleCanopy = canopyOf(middleCards(p, near.trunk, middle.trunk), 1, 1, p.atlas.width),
    stem = wood(p, 0, seed).trunk,
    imp = generateBroadleafImposter(
      { trunk: near.trunk, canopy: nearCanopy, form: p.form, atlas: p.atlas, stem },
      { ...(normals === undefined ? {} : { normals }), ...(softAlpha === undefined ? {} : { softAlpha }) },
    );
  return {
    form: p.form,
    trunk: [near.trunk, middle.trunk, stem],
    canopy: [nearCanopy, middleCanopy, imp.geometry],
    ...(p.crown ? { crown: p.crown } : {}),
    textures: {
      uvs: [nearCanopy.uvs, middleCanopy.uvs, imp.geometry.uvs],
      baseColor: imp.image,
      ...(imp.normal ? { normal: imp.normal } : {}),
      alphaCutoff: 0.5,
      ...((softAlpha ?? true) ? { alphaCoverage: [false, false, true] as const } : {}),
      ...((softAlpha ?? true) && imp.normal ? { edgeFade: true } : {}),
      ...(imp.normal ? { bakedNormals: [false, false, true] as const } : {}),
    },
  };
}
