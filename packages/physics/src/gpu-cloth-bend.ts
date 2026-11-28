// Measured bending of `@margoengine/physics/gpu-cloth`: the CPU cloth's per-triangle curvature elements (soft-kernel/src/
// bend.rs) built once for the GPU and its CPU twin. Bergou, Wardetzky, Harmon, Zorin and Grinspun's hinge vectors ("A
// quadratic bending model for inextensible surfaces", SGP 2006) gathered into each triangle's curvature tensor, as Cohen-
// Steiner and Morvan's normal-cycle tensor gathers dihedral angles (SoCG 2003): a plate of bending rigidity B (KES-FB2's B per
// width) and no Poisson coupling storing B/2 (k11^2 + 2 k12^2 + k22^2) per area. Each triangle and component is a vector
// constraint C = R x of compliance 1 / (B_c A_T w_c), linear in the positions, solved as XPBD (Macklin, Mueller and Chentanez
// 2016) element colour by element colour, or as a term of each particle's vertex block. Sources: docs/clean-room.md, "GPU
// cloth".
import { MargoError } from '@margoengine/math/errors';

/**
 * Words of one packed element: six particles (u32, `BEND_NONE` for none), three components' six coefficients (f32, m^-2,
 * less their mean), three compliances (f32, 1 / (N m^3)), five spare.
 */
export const GPU_CLOTH_BEND_WORDS = 32;
/** No particle in an element's slot. */
export const BEND_NONE = 0xffffffff;
/** KES-FB2's gf cm^2/cm in N m. */
const GF_CM2_PER_CM = (9.80665e-3 * 1e-4) / 0.01;
/** Weights of k11, k12, k22 in the squared norm of the curvature tensor. */
const WEIGHT = [1, 2, 1];
/** soft.ts: the kind of a warp thread in `edgeKinds`. */
const THREAD_WARP = 1;
/** Most element colours (two u32 masks a particle). */
const MAX_BEND_COLORS = 64;

/** The measured bending of a cloth: KES-FB2 B along the warp and the weft, gf cm^2/cm (`FABRICS.*.bending`). */
export interface GPUClothBending {
  readonly warp: number;
  readonly weft: number;
}

/** Packed elements, grouped by colour (no two elements of a colour share a particle), each colour padded. */
export interface ClothBends {
  /** `GPU_CLOTH_BEND_WORDS` words an element (read as u32 and as f32). */
  words: Uint32Array;
  /** First element and element count (padded) of each colour. */
  colors: [start: number, count: number][];
  /** Real elements. */
  count: number;
}

/** A triangle's area from its squared sides (Heron). */
function area(a: number, b: number, c: number): number {
  const sixteen = 2 * (a * b + b * c + c * a) - (a * a + b * b + c * c);
  return sixteen > 0 ? Math.sqrt(sixteen) / 4 : 0;
}

/** Bergou's K for a hinge from the squared rest lengths of x0x1, x0x2, x1x2, x0x3, x1x3; null for a degenerate pair. */
function hinge(l01: number, l02: number, l12: number, l03: number, l13: number): number[] | null {
  const a0 = area(l01, l02, l12),
    a1 = area(l01, l03, l13);
  if (!(a0 > 0 && a1 > 0)) return null;
  const c01 = (l01 + l02 - l12) / (4 * a0),
    c03 = (l01 + l12 - l02) / (4 * a0),
    c02 = (l01 + l03 - l13) / (4 * a1),
    c04 = (l01 + l13 - l03) / (4 * a1);
  return [c03 + c04, c01 + c02, -c01 - c03, -c02 - c04];
}

/**
 * The elements of a cloth of rest positions `rest` and triangles `tris`: one a triangle, the far corner across each of its
 * sides that another triangle shares. `kindOf(a, b)` gives the edge kind of a side (soft.ts `edgeKinds`; -1 for none): the
 * first warp side is the triangle's u axis; a cloth with no kinds bends alike every way, at the mean of the two rigidities.
 */
export function buildClothBends(
  rest: Float32Array,
  tris: ArrayLike<number>,
  bending: GPUClothBending,
  kindOf: ((a: number, b: number) => number) | null,
  alignment = 16,
): ClothBends {
  const count = rest.length / 3,
    key = (a: number, b: number): number => Math.min(a, b) * count + Math.max(a, b),
    sharing = new Map<number, number[]>();
  for (let t = 0; t < tris.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = tris[t + k]!,
        b = tris[t + ((k + 1) % 3)]!,
        far = tris[t + ((k + 2) % 3)]!,
        seen = sharing.get(key(a, b));
      if (seen) seen.push(far);
      else sharing.set(key(a, b), [far]);
    }
  const sq = (a: number, b: number): number =>
    (rest[a * 3]! - rest[b * 3]!) ** 2 +
    (rest[a * 3 + 1]! - rest[b * 3 + 1]!) ** 2 +
    (rest[a * 3 + 2]! - rest[b * 3 + 2]!) ** 2;
  const along = bending.warp * GF_CM2_PER_CM,
    across = bending.weft * GF_CM2_PER_CM,
    isotropic = kindOf === null;
  const elements: { p: number[]; r: number[]; alpha: number[] }[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const corner = [tris[t]!, tris[t + 1]!, tris[t + 2]!],
      s = [0, 1, 2].map((k) => sq(corner[k]!, corner[(k + 1) % 3]!)),
      at = area(s[0]!, s[1]!, s[2]!);
    if (!(at > 0)) continue;
    const far = [BEND_NONE, BEND_NONE, BEND_NONE];
    let warp = 3;
    for (let k = 0; k < 3; k++) {
      const a = corner[k]!,
        b = corner[(k + 1) % 3]!;
      if (warp === 3 && kindOf?.(a, b) === THREAD_WARP) warp = k;
      const share = sharing.get(key(a, b))!;
      if (share.length !== 2) continue;
      far[k] = share[0] === corner[(k + 2) % 3] ? share[1]! : share[0]!;
    }
    // The rest triangle in its plane: corner 0 at the origin, corner 1 on the x axis.
    const l01 = Math.sqrt(s[0]!),
      x2 = (s[0]! + s[2]! - s[1]!) / (2 * l01),
      y2 = (2 * at) / l01,
      pts = [
        [0, 0],
        [l01, 0],
        [x2, y2],
      ],
      w = warp < 3 ? warp : 0,
      pa = pts[w]!,
      pb = pts[(w + 1) % 3]!,
      lw = Math.hypot(pb[0]! - pa[0]!, pb[1]! - pa[1]!),
      u = [(pb[0]! - pa[0]!) / lw, (pb[1]! - pa[1]!) / lw];
    const row = [0, 1, 2].map(() => [0, 0, 0, 0, 0, 0]);
    // A side's squared rest length by its corners (k to k + 1 is side k).
    const side = (i: number, j: number): number => s[(i + 1) % 3 === j ? i : j]!;
    for (let k = 0; k < 3; k++) {
      if (far[k] === BEND_NONE) continue;
      const i0 = k,
        i1 = (k + 1) % 3,
        i2 = (k + 2) % 3,
        kv = hinge(s[i0]!, side(i0, i2), side(i1, i2), sq(corner[i0]!, far[k]!), sq(corner[i1]!, far[k]!));
      if (!kv) {
        far[k] = BEND_NONE;
        continue;
      }
      const p = pts[i0]!,
        q = pts[i1]!,
        le = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!),
        n = [-(q[1]! - p[1]!) / le, (q[0]! - p[0]!) / le],
        nu = n[0]! * u[0]! + n[1]! * u[1]!,
        nv = -n[0]! * u[1]! + n[1]! * u[0]!,
        nn = [nu * nu, nu * nv, nv * nv],
        slots = [i0, i1, i2, 3 + k];
      for (let c = 0; c < 3; c++) for (let j = 0; j < 4; j++) row[c]![slots[j]!]! += (nn[c]! * kv[j]!) / (2 * at);
    }
    const parts = [...corner, ...far],
      rigidity = isotropic
        ? [0.5 * (along + across), 0.5 * (along + across), 0.5 * (along + across)]
        : [along, 0.5 * (along + across), across];
    // Each component's coefficients less their mean over the particles it has: they sum to zero, so a move keeps momentum.
    for (const r of row) {
      let sum = 0,
        n = 0;
      for (let j = 0; j < 6; j++)
        if (parts[j] !== BEND_NONE) {
          sum += r[j]!;
          n++;
        }
      for (let j = 0; j < 6; j++) r[j] = parts[j] === BEND_NONE ? 0 : r[j]! - sum / n;
    }
    elements.push({ p: parts, r: row.flat(), alpha: [0, 1, 2].map((c) => 1 / (rigidity[c]! * at * WEIGHT[c]!)) });
  }
  // Greedy colouring in element order (deterministic): an element takes the lowest colour none of its particles has yet.
  const used = new Uint32Array(count * 2),
    color = new Uint8Array(elements.length);
  let colors = 0;
  elements.forEach((el, e) => {
    let lo = 0,
      hi = 0;
    for (const p of el.p)
      if (p !== BEND_NONE) {
        lo |= used[2 * p]!;
        hi |= used[2 * p + 1]!;
      }
    const freeLo = ~lo >>> 0,
      freeHi = ~hi >>> 0;
    const c = freeLo !== 0 ? 31 - Math.clz32(freeLo & -freeLo) : freeHi !== 0 ? 63 - Math.clz32(freeHi & -freeHi) : -1;
    if (c < 0 || c >= MAX_BEND_COLORS)
      throw new MargoError(
        'unsupported',
        `GPUCloth's bending needs more than ${MAX_BEND_COLORS} colours at triangle ${e}: use a mesh with fewer triangles at a particle, or bending: null. See https://margoengine.com/errors#gpu-cloth`,
      );
    color[e] = c;
    for (const p of el.p)
      if (p !== BEND_NONE) {
        if (c < 32) used[2 * p] = used[2 * p]! | (1 << c);
        else used[2 * p + 1] = used[2 * p + 1]! | (1 << (c - 32));
      }
    colors = Math.max(colors, c + 1);
  });
  const per = new Array<number>(colors).fill(0);
  for (let e = 0; e < elements.length; e++) per[color[e]!]!++;
  const ranges: [number, number][] = [];
  let total = 0;
  for (let c = 0; c < colors; c++) {
    const padded = Math.ceil(per[c]! / alignment) * alignment;
    ranges.push([total, padded]);
    total += padded;
  }
  const words = new Uint32Array(Math.max(1, total) * GPU_CLOTH_BEND_WORDS),
    floats = new Float32Array(words.buffer);
  for (let e = 0; e < total; e++) words[e * GPU_CLOTH_BEND_WORDS] = BEND_NONE;
  const next = ranges.map(([start]) => start);
  elements.forEach((el, e) => {
    const o = next[color[e]!]!++ * GPU_CLOTH_BEND_WORDS;
    for (let j = 0; j < 6; j++) words[o + j] = el.p[j]!;
    for (let j = 0; j < 18; j++) floats[o + 6 + j] = el.r[j]!;
    for (let c = 0; c < 3; c++) floats[o + 24 + c] = el.alpha[c]!;
  });
  return { words, colors: ranges, count: elements.length };
}

/**
 * Each particle's lists for the vertex-block solve and the particles grouped by colour (no two particles of a colour share
 * an edge or a bending element, so a colour's blocks are solved at once). `lists` holds, in u32 words: at 0 the word where
 * the bending lists start; from 1, `count + 1` offsets into the edge indices (of `edges`, grouped by colour), then those
 * indices; from the word at 0, `count + 1` offsets into the bending slots (element x 8 + the particle's slot), then those.
 * `vertices` holds the particles colour by colour, each colour padded with `BEND_NONE` to `alignment`.
 */
export interface ClothBlocks {
  lists: Uint32Array;
  vertices: Uint32Array;
  colors: [start: number, count: number][];
}

/** Builds the vertex-block lists of a cloth of `count` particles with its edges (4 u32 each, i = BEND_NONE pads) and elements. */
export function buildClothBlocks(
  count: number,
  edges: Uint32Array,
  bends: ClothBends | null,
  alignment = 64,
): ClothBlocks {
  const edgeAt: number[][] = Array.from({ length: count }, () => []),
    bendAt: number[][] = Array.from({ length: count }, () => []),
    near: Set<number>[] = Array.from({ length: count }, () => new Set<number>());
  for (let e = 0; e < edges.length / 4; e++) {
    const i = edges[e * 4]!,
      j = edges[e * 4 + 1]!;
    if (i === BEND_NONE) continue;
    edgeAt[i]!.push(e);
    edgeAt[j]!.push(e);
    near[i]!.add(j);
    near[j]!.add(i);
  }
  if (bends)
    for (let e = 0; e < bends.words.length / GPU_CLOTH_BEND_WORDS; e++) {
      const o = e * GPU_CLOTH_BEND_WORDS;
      if (bends.words[o] === BEND_NONE) continue;
      const parts: number[] = [];
      for (let j = 0; j < 6; j++) {
        const p = bends.words[o + j]!;
        if (p === BEND_NONE) continue;
        bendAt[p]!.push(e * 8 + j);
        parts.push(p);
      }
      for (const a of parts) for (const b of parts) if (a !== b) near[a]!.add(b);
    }
  const edgeWords = edgeAt.reduce((n, l) => n + l.length, 0),
    bendStart = 1 + count + 1 + edgeWords,
    lists = new Uint32Array(bendStart + count + 1 + bendAt.reduce((n, l) => n + l.length, 0));
  lists[0] = bendStart;
  let at = 1 + count + 1;
  for (let i = 0; i < count; i++) {
    lists[1 + i] = at - (1 + count + 1);
    for (const e of edgeAt[i]!) lists[at++] = e;
  }
  lists[1 + count] = at - (1 + count + 1);
  at = bendStart + count + 1;
  for (let i = 0; i < count; i++) {
    lists[bendStart + i] = at - (bendStart + count + 1);
    for (const s of bendAt[i]!) lists[at++] = s;
  }
  lists[bendStart + count] = at - (bendStart + count + 1);
  // Greedy colouring in particle order (deterministic): the lowest colour no neighbour has.
  const color = new Int32Array(count).fill(-1);
  let colors = 0;
  for (let i = 0; i < count; i++) {
    const taken = new Set<number>();
    for (const j of near[i]!) if (color[j]! >= 0) taken.add(color[j]!);
    let c = 0;
    while (taken.has(c)) c++;
    color[i] = c;
    colors = Math.max(colors, c + 1);
  }
  const per = new Array<number>(colors).fill(0);
  for (let i = 0; i < count; i++) per[color[i]!]!++;
  const ranges: [number, number][] = [];
  let total = 0;
  for (let c = 0; c < colors; c++) {
    const padded = Math.ceil(per[c]! / alignment) * alignment;
    ranges.push([total, padded]);
    total += padded;
  }
  const vertices = new Uint32Array(Math.max(1, total)).fill(BEND_NONE),
    next = ranges.map(([start]) => start);
  for (let i = 0; i < count; i++) vertices[next[color[i]!]!++] = i;
  return { lists, vertices, colors: ranges };
}
