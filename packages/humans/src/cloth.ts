/// <reference lib="esnext.disposable" preserve="true" />
// @margoengine/humans/cloth: a person's garments worn as simulated cloth. Each garment's own mesh (a Character Creator
// coat, trousers ...) is its rest shape. A coarse cloth is sampled on it (a geodesic cover of the welded mesh and the
// dual of its Voronoi regions, so two sheets that lie close, a lapel on a chest, never merge), tied to the skeleton by
// max-distance skin constraints (pinned where the garment is worn, free at a skirt's hem), and stepped by the CPU cloth of
// @margoengine/physics/soft with self contact between all the layers and kinematic capsules on the legs. The full mesh
// rides the cloth (each vertex at the closest point of a cloth triangle, with its offset along the interpolated normal,
// after Mueller and Chentanez 2010's attached wrinkle meshes), so the garment keeps every detail it was modelled with.
// A coat skirt's target is the pelvis, not Character Creator's even skirt weights, so at bent hips it hangs over the
// thighs instead of swinging round as a ring (KB-SKIN-SKIRT1). Elsewhere the targets turn about centres of rotation
// (Le and Hodgins 2016), as `addPerson` draws the person, so the cloth meets the garments that are drawn.
//
// `GarmentCloth` is the CPU half (no engine): give it the garments, the bones and each frame's skin matrices. `clothPerson`
// wears it on a person from `addPerson`: it finds the garments by material name, hides their skinned meshes and draws the
// cloth in their place with their own materials.
import { encodeDualQuaternions } from '@margoengine/animation/dqs';
import { rotationCentres, skinCenterOfRotation } from '@margoengine/animation/cor';
import type { Engine } from '@margoengine/core';
import type { Engine as EngineKernel, EnginePlugin } from '@margoengine/core/extension';
import { GLTFAsset, PBRModel } from '@margoengine/gltf/pbr-model';
import { MargoError } from '@margoengine/math/errors';
import type { Physics, PhysicsBody } from '@margoengine/physics';
import { FABRICS, type Fabric, SoftBodies, SoftBodyDesc, type SoftBody } from '@margoengine/physics/soft';
import { detectSkeleton, humanoidBones } from '@margoengine/rigging/retarget';
import type { RiggedBone } from './fit.js';

/**
 * How a garment hangs: `close` rides the skin within a little give (shirts, trousers as cloth); `skirt` hangs free below
 * the hips (coats, skirts, aprons); `skin` rides its skin exactly and is only met, a moving surface the layers over it
 * lie on (trousers under a coat), drawn by its own skin.
 */
export type GarmentFit = 'close' | 'skirt' | 'skin';

/** One garment for {@link GarmentCloth}: its mesh in its rest (bind) pose and its skin. */
export interface GarmentSource {
  /** A name to find it by (the material name for {@link clothPerson}). */
  readonly name: string;
  /** Rest positions, 3 numbers a vertex, in the skin's space (the space the bones' binds are in). */
  readonly positions: ArrayLike<number>;
  /** Triangles, 3 vertex indices each. Vertices at the same place (UV seams, unindexed meshes) are welded. */
  readonly indices: ArrayLike<number>;
  /** Four bone indices a vertex, into the bones given to {@link GarmentCloth}. */
  readonly joints: ArrayLike<number>;
  /** Four weights a vertex. */
  readonly weights: ArrayLike<number>;
  /**
   * How it hangs. Default `skirt` for a name with coat (not waistcoat), jacket, cloak, skirt, dress, apron or frieze in
   * it, `skin` for trousers, pants or breeches, else `close`.
   */
  readonly fit?: GarmentFit;
  /** Its layer, 0 next to the body. Default: `close` garments 0, `skirt` garments 1. Capsules on the legs meet layer 1 and up. */
  readonly layer?: number;
  /** The woven fabric it is made of (`FABRICS` of @margoengine/physics/soft). Default wool gabardine. */
  readonly fabric?: Fabric;
  /** Its weight per area, kg/m^2. Default the fabric's; a heavy overcoat frieze is about 0.5. */
  readonly arealDensity?: number;
  /**
   * How far each cloth particle may stray from where the skin carries it, metres, from its rest place and its share of
   * the arm bones: overrides the fit's profile. `drop` is how far below the hip joints the point hangs (negative above).
   */
  readonly maxDistance?: (point: {
    readonly position: readonly number[];
    readonly drop: number;
    readonly arm: number;
  }) => number;
}

/** Options of {@link GarmentCloth.create}. */
export interface GarmentClothOptions {
  /** Distance between cloth particles along the garment, metres. Default 0.035. */
  readonly spacing?: number;
  /** The cloth's thickness: particles of different layers and folds keep this far apart, metres. Default 0.004. */
  readonly thickness?: number;
  /** Coulomb friction between touching cloth and between cloth and the capsules. Default 0.5 (wool on wool). */
  readonly friction?: number;
  /** Kinematic capsules on the thighs and shins that the outer layers meet. Default true. */
  readonly legs?: boolean;
  /**
   * Points under the clothes (the body's skin, or the layer under), 3 numbers a point in the skin's space, that size the
   * leg capsules: each capsule's radius is the distance nine tenths of the points nearest its bone lie within, plus the thickness.
   * Default the vertices of the garments of layer 0.
   */
  readonly under?: ArrayLike<number>;
  /** The skin space to model space (y up, metres), 16 numbers column-major. Default identity. */
  readonly toModel?: ArrayLike<number>;
  /**
   * A body under the clothes for the outer layers (layer 1 and up) to rest on: capsules on the trunk, the collar bones,
   * the upper arms and the forearms, sized from the ANSUR II means (Gordon et al. 2014) scaled by the skeleton's own
   * height from ankle to neck, each kept inside the garment's cloth at rest. Character Creator deletes the body hidden
   * under clothes on export, so without it a coat has nothing to rest on and keeps the air it was modelled with. With it
   * the worn cloth round the arms and collar bones within 8 cm of the body may fall as far as the air of its ring of the
   * body (plus 1 cm), and no further behind its skin than the body (its backstop), so sleeves hang onto the arms; the
   * trunk's cloth keeps riding its skin. The body is met only through the backstop, so it never squeezes the cloth. `padding` is the clothes under the garment the
   * export left out (a shirt, a waistcoat), metres. `false` turns it off. Default `{ sex: 'male', padding: 0.01 }`.
   */
  readonly body?: boolean | { readonly sex?: 'female' | 'male'; readonly padding?: number };
}

/** A garment as {@link GarmentCloth} wears it. */
export interface WornGarment {
  readonly name: string;
  readonly fit: GarmentFit;
  readonly layer: number;
  /** The cloth that drives it. */
  readonly body: SoftBody;
  /** Cloth particles. */
  readonly particles: number;
  /** The garment's vertices where the cloth has them, 3 numbers a vertex, after {@link GarmentCloth.sync}. */
  readonly positions: Float32Array;
  /** Unit normals of `positions` (area weighted over the welded mesh), after {@link GarmentCloth.sync}. */
  readonly normals: Float32Array;
  /**
   * The triangles to draw, 3 indices of the garment's vertices each: the garment's own less any cap that shuts a limb's
   * opening (a coat's hem closed at the knees), which is neither simulated nor drawn.
   */
  readonly indices: Uint32Array;
}

const TINY = 1e-12;
/** The share of its speed a particle keeps each step of a settle: damped to rest in about a second, without the swing. */
const KEEP = 0.8;
/**
 * The speed under which a settled cloth is at rest, m/s: 2 mm/s, a fifteenth of a millimetre a frame at 30 fps. A settle
 * keeps damping past its seconds until no particle moves faster (KB-CLOTH-SETTLEREST1).
 */
const SETTLE_REST_SPEED = 0.002;
/** The most a settle damps past its seconds while the cloth is still moving, seconds. */
const SETTLE_EXTRA = 2;

/** Welds vertices at the same place (to 10 micrometres): each vertex's welded id and the welded positions. */
function weld(positions: ArrayLike<number>): { id: Uint32Array; points: Float64Array } {
  const n = positions.length / 3,
    id = new Uint32Array(n),
    seen = new Map<string, number>(),
    points: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = positions[3 * i]!,
      y = positions[3 * i + 1]!,
      z = positions[3 * i + 2]!,
      key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    let w = seen.get(key);
    if (w === undefined) {
      w = points.length / 3;
      seen.set(key, w);
      points.push(x, y, z);
    }
    id[i] = w;
  }
  return { id, points: Float64Array.from(points) };
}

/** A binary min-heap of (distance, vertex) for Dijkstra. */
class Heap {
  private d: number[] = [];
  private v: number[] = [];
  get size(): number {
    return this.d.length;
  }
  push(d: number, v: number): void {
    const { d: ds, v: vs } = this;
    let i = ds.length;
    ds.push(d);
    vs.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (ds[p]! <= d) break;
      ds[i] = ds[p]!;
      vs[i] = vs[p]!;
      i = p;
    }
    ds[i] = d;
    vs[i] = v;
  }
  pop(): [number, number] {
    const { d: ds, v: vs } = this,
      top: [number, number] = [ds[0]!, vs[0]!],
      d = ds.pop()!,
      v = vs.pop()!;
    if (ds.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i,
          md = d;
        if (l < ds.length && ds[l]! < md) {
          m = l;
          md = ds[l]!;
        }
        if (r < ds.length && ds[r]! < md) m = r;
        if (m === i) break;
        ds[i] = ds[m]!;
        vs[i] = vs[m]!;
        i = m;
      }
      ds[i] = d;
      vs[i] = v;
    }
    return top;
  }
}

/** Edge adjacency of the welded mesh (compressed rows) with edge lengths. */
function adjacency(
  points: Float64Array,
  tris: Uint32Array,
): { start: Uint32Array; to: Uint32Array; len: Float64Array } {
  const n = points.length / 3,
    pairs = new Set<number>(),
    list: number[] = [];
  for (let t = 0; t < tris.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = tris[t + k]!,
        b = tris[t + ((k + 1) % 3)]!;
      if (a === b) continue;
      const key = a < b ? a * n + b : b * n + a;
      if (pairs.has(key)) continue;
      pairs.add(key);
      list.push(a, b);
    }
  const count = new Uint32Array(n + 1);
  for (let e = 0; e < list.length; e++) count[list[e]! + 1]!++;
  for (let i = 0; i < n; i++) count[i + 1]! += count[i]!;
  const start = count.slice(),
    fill = count.slice(0, n),
    to = new Uint32Array(list.length),
    len = new Float64Array(list.length);
  for (let e = 0; e < list.length; e += 2) {
    const a = list[e]!,
      b = list[e + 1]!,
      l = Math.hypot(
        points[3 * a]! - points[3 * b]!,
        points[3 * a + 1]! - points[3 * b + 1]!,
        points[3 * a + 2]! - points[3 * b + 2]!,
      );
    to[fill[a]!] = b;
    len[fill[a]!++] = l;
    to[fill[b]!] = a;
    len[fill[b]!++] = l;
  }
  return { start, to, len };
}

/**
 * The cloth's particles on a welded mesh: a geodesic cover (each vertex in vertex order farther than `spacing` along the
 * mesh from every seed so far becomes one), then each vertex labelled by its nearest seed along the mesh (a geodesic
 * Voronoi partition, after Peyre and Cohen 2006), and the cloth's triangles the dual of the partition: every mesh triangle
 * whose three corners lie in three regions. Distances run along the mesh's edges, so sheets that touch but are not
 * joined stay apart.
 */
function sample(
  points: Float64Array,
  tris: Uint32Array,
  spacing: number,
): { seeds: Uint32Array; label: Uint32Array; triangles: Uint32Array } {
  const n = points.length / 3,
    { start, to, len } = adjacency(points, tris),
    cover = new Float64Array(n).fill(Infinity),
    seeds: number[] = [],
    heap = new Heap();
  for (let v = 0; v < n; v++) {
    if (cover[v]! <= spacing) continue;
    seeds.push(v);
    cover[v] = 0;
    heap.push(0, v);
    while (heap.size) {
      const [d, u] = heap.pop();
      if (d > cover[u]!) continue;
      for (let e = start[u]!; e < start[u + 1]!; e++) {
        const w = to[e]!,
          nd = d + len[e]!;
        if (nd < cover[w]! && nd <= spacing) {
          cover[w] = nd;
          heap.push(nd, w);
        }
      }
    }
  }
  const dist = new Float64Array(n).fill(Infinity),
    label = new Uint32Array(n);
  seeds.forEach((s, i) => {
    dist[s] = 0;
    label[s] = i;
    heap.push(0, s);
  });
  while (heap.size) {
    const [d, u] = heap.pop();
    if (d > dist[u]!) continue;
    for (let e = start[u]!; e < start[u + 1]!; e++) {
      const w = to[e]!,
        nd = d + len[e]!;
      if (nd < dist[w]! || (nd === dist[w]! && label[u]! < label[w]!)) {
        dist[w] = nd;
        label[w] = label[u]!;
        heap.push(nd, w);
      }
    }
  }
  const seen = new Set<string>(),
    out: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const a = label[tris[t]!]!,
      b = label[tris[t + 1]!]!,
      c = label[tris[t + 2]!]!;
    if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((p, q) => p - q).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a, b, c);
  }
  // A seed no triangle reaches (a region narrower than the spacing) is dropped: its vertices ride a neighbour's triangles.
  const used = new Int32Array(seeds.length).fill(-1),
    kept: number[] = [];
  for (const s of out) if (used[s]! < 0) used[s] = 0;
  seeds.forEach((s, i) => {
    if (used[i]! < 0) return;
    used[i] = kept.length;
    kept.push(s);
  });
  for (let k = 0; k < out.length; k++) out[k] = used[out[k]!]!;
  for (let v = 0; v < n; v++) label[v] = used[label[v]!]! < 0 ? 0xffffffff : used[label[v]!]!;
  return { seeds: Uint32Array.from(kept), label, triangles: Uint32Array.from(out) };
}

/**
 * The cloth less every piece of it that holds on to nothing (KB-CLOTH-CAP1): a piece joined to no seed for which `held`
 * is true (a skirt's fringe joined to the rest only by a cap, a flap modelled apart) would fall as far as its reach lets
 * it, half a metre at a coat's hem. Its seeds and triangles are dropped, so its vertices ride the cloth's nearest triangle
 * as a dropped region's do.
 */
function heldOnly(
  sampled: { seeds: Uint32Array; label: Uint32Array; triangles: Uint32Array },
  held: (vertex: number) => boolean,
): { seeds: Uint32Array; label: Uint32Array; triangles: Uint32Array } {
  const { seeds, label, triangles } = sampled,
    root = Int32Array.from(seeds, (_, i) => i),
    find = (x: number): number => {
      while (root[x] !== x) x = root[x] = root[root[x]!]!;
      return x;
    };
  for (let t = 0; t < triangles.length; t += 3) {
    root[find(triangles[t]!)] = find(triangles[t + 1]!);
    root[find(triangles[t + 1]!)] = find(triangles[t + 2]!);
  }
  const holds = new Uint8Array(seeds.length);
  seeds.forEach((w, i) => {
    if (held(w)) holds[find(i)] = 1;
  });
  const used = new Int32Array(seeds.length).fill(-1),
    kept: number[] = [];
  seeds.forEach((w, i) => {
    if (!holds[find(i)]) return;
    used[i] = kept.length;
    kept.push(w);
  });
  if (kept.length === seeds.length) return sampled;
  const out: number[] = [];
  for (let t = 0; t < triangles.length; t += 3)
    if (used[triangles[t]!]! >= 0) out.push(used[triangles[t]!]!, used[triangles[t + 1]!]!, used[triangles[t + 2]!]!);
  return {
    seeds: Uint32Array.from(kept),
    label: label.map((r) => (r < seeds.length && used[r]! >= 0 ? used[r]! : 0xffffffff)),
    triangles: Uint32Array.from(out),
  };
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * A garment's skin weights with each limb's weight kept only on the cloth round that limb (KB-CLOTH-WAIST1). Skin
 * weights transferred to a garment by proximity bleed: Character Creator's overcoat carries up to 43 percent forearm
 * weight on its sides at the hips, 25 to 40 cm from the arm's bones, so a swinging arm tore the coat's waist open. After
 * Abdrashitov et al. 2023, weights that fail a reliability test are taken out and filled from the rest: a limb's cloth
 * lies within its sleeve or leg's radius of the limb's bones (the 99th percentile distance of the vertices the limb holds
 * at least half of), and the limb's weight fades from that radius to 1.5 times it, the rest of a vertex's weights then
 * holding it. A limb holding no part of the garment (a waistcoat's arms) keeps its weights.
 * `points` are the rest vertices in model space, `limbOf` each bone's limb (0 to 3, or -1) and `chains` each limb's
 * joints from its root, model space.
 */
function limbWeights(
  points: Float64Array,
  joints: ArrayLike<number>,
  weights: ArrayLike<number>,
  limbOf: Int8Array,
  chains: readonly number[][],
): Float32Array {
  const n = points.length / 3,
    out = Float32Array.from(weights, (w) => Math.max(0, w)),
    distance = new Float64Array(4 * n).fill(Infinity),
    dominant: number[][] = chains.map(() => []);
  for (let i = 0; i < n; i++) {
    const share = [0, 0, 0, 0];
    let total = 0;
    for (let k = 0; k < 4; k++) {
      const limb = limbOf[joints[4 * i + k]!]!;
      total += out[4 * i + k]!;
      if (limb >= 0) share[limb]! += out[4 * i + k]!;
    }
    for (let limb = 0; limb < chains.length; limb++) {
      const c = chains[limb]!;
      if (!(share[limb]! > 0) || c.length < 3) continue;
      let d =
        c.length === 3
          ? Math.hypot(points[3 * i]! - c[0]!, points[3 * i + 1]! - c[1]!, points[3 * i + 2]! - c[2]!)
          : Infinity;
      for (let j = 3; j + 2 < c.length; j += 3)
        d = Math.min(
          d,
          segmentClosest(
            c.slice(j - 3, j),
            c.slice(j, j + 3),
            points[3 * i]!,
            points[3 * i + 1]!,
            points[3 * i + 2]!,
          )[1],
        );
      distance[4 * i + limb] = d;
      if (share[limb]! >= 0.5 * total) dominant[limb]!.push(d);
    }
  }
  const radius = dominant.map((list) =>
    list.length < 8 ? Infinity : list.sort((a, b) => a - b)[Math.floor(0.99 * (list.length - 1))]!,
  );
  for (let i = 0; i < n; i++) {
    let before = 0,
      after = 0;
    const kept = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const limb = limbOf[joints[4 * i + k]!]!,
        r = limb >= 0 ? radius[limb]! : Infinity;
      kept[k] = out[4 * i + k]! * (r < Infinity ? 1 - smoothstep(r, 1.5 * r, distance[4 * i + limb]!) : 1);
      before += out[4 * i + k]!;
      after += kept[k]!;
    }
    if (after > TINY && after < before) for (let k = 0; k < 4; k++) out[4 * i + k] = (kept[k]! * before) / after;
  }
  return out;
}

/** Applies a column-major 4x4 to a point. */
function transformPoint(
  m: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
  out: number[] | Float64Array,
  at = 0,
): void {
  out[at] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
  out[at + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
  out[at + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
}

/**
 * Skins rest points (3 a point, in the skin's space) with four joints a point into `out` as the engine draws a person
 * (`@margoengine/animation/cor`, Le and Hodgins 2016): each point turns about its centre of rotation (3 a point; a point's
 * own place gives the linear blend). `slots` are the skin matrices encoded by `encodeDualQuaternions`.
 */
function skinPoints(
  rest: Float64Array,
  centres: Float64Array,
  joints: Uint32Array,
  weights: Float32Array,
  slots: Float32Array,
  out: Float64Array,
): void {
  const n = rest.length / 3;
  for (let i = 0; i < n; i++) {
    const p = skinCenterOfRotation(
      slots,
      joints.subarray(4 * i, 4 * i + 4),
      weights.subarray(4 * i, 4 * i + 4),
      rest.subarray(3 * i, 3 * i + 3),
      undefined,
      centres.subarray(3 * i, 3 * i + 3),
    ).position;
    out[3 * i] = p[0]!;
    out[3 * i + 1] = p[1]!;
    out[3 * i + 2] = p[2]!;
  }
}

/**
 * The faces of a garment that shut its opening round the legs (KB-CLOTH-CAP1): a Character Creator coat comes with its
 * hem closed by a disc of faces at the knees, which a stride tears in two. A leg's bone (`segments`, its upper end then its
 * lower end, 6 numbers each) passes through no coat or skirt, so a face it pierces is a cap; the cap is that face and
 * every face joined to it whose normal turns along the bone (within 60 degrees, the seed's side; a cap curving up into
 * the opening, as the coat's does at its front, keeps to that). Returns a flag a triangle.
 */
function capFaces(points: Float64Array, tris: Uint32Array, segments: readonly number[]): Uint8Array {
  const nt = tris.length / 3,
    normal = new Float64Array(3 * nt),
    cap = new Uint8Array(nt),
    stack: number[] = [],
    dirs: number[][] = [];
  for (let s = 0; s < segments.length; s += 6) {
    const d = [
        segments[s + 3]! - segments[s]!,
        segments[s + 4]! - segments[s + 1]!,
        segments[s + 5]! - segments[s + 2]!,
      ],
      l = Math.hypot(d[0]!, d[1]!, d[2]!);
    dirs.push(l > TINY ? d.map((x) => x / l) : [0, 0, 0]);
  }
  const along = new Int32Array(nt).fill(-1),
    sign = new Int8Array(nt);
  for (let t = 0; t < nt; t++) {
    const a = 3 * tris[3 * t]!,
      b = 3 * tris[3 * t + 1]!,
      c = 3 * tris[3 * t + 2]!,
      u = [points[b]! - points[a]!, points[b + 1]! - points[a + 1]!, points[b + 2]! - points[a + 2]!],
      v = [points[c]! - points[a]!, points[c + 1]! - points[a + 1]!, points[c + 2]! - points[a + 2]!],
      n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!],
      l = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (!(l > TINY)) continue;
    for (let k = 0; k < 3; k++) normal[3 * t + k] = n[k]! / l;
    // Moller and Trumbore 1997: where the segment crosses the triangle's plane, inside all three sides.
    for (let s = 0; s < segments.length; s += 6) {
      const o = [segments[s]! - points[a]!, segments[s + 1]! - points[a + 1]!, segments[s + 2]! - points[a + 2]!],
        d = [segments[s + 3]! - segments[s]!, segments[s + 4]! - segments[s + 1]!, segments[s + 5]! - segments[s + 2]!],
        p = [d[1]! * v[2]! - d[2]! * v[1]!, d[2]! * v[0]! - d[0]! * v[2]!, d[0]! * v[1]! - d[1]! * v[0]!],
        det = u[0]! * p[0]! + u[1]! * p[1]! + u[2]! * p[2]!;
      if (Math.abs(det) < TINY) continue;
      const bu = (o[0]! * p[0]! + o[1]! * p[1]! + o[2]! * p[2]!) / det;
      if (bu < 0 || bu > 1) continue;
      const q = [o[1]! * u[2]! - o[2]! * u[1]!, o[2]! * u[0]! - o[0]! * u[2]!, o[0]! * u[1]! - o[1]! * u[0]!],
        bv = (d[0]! * q[0]! + d[1]! * q[1]! + d[2]! * q[2]!) / det,
        at = (v[0]! * q[0]! + v[1]! * q[1]! + v[2]! * q[2]!) / det;
      if (bv < 0 || bu + bv > 1 || at < 0 || at > 1) continue;
      const dir = dirs[s / 6]!,
        cos = normal[3 * t]! * dir[0]! + normal[3 * t + 1]! * dir[1]! + normal[3 * t + 2]! * dir[2]! || 1;
      cap[t] = 1;
      along[t] = s / 6;
      sign[t] = cos > 0 ? 1 : -1;
      stack.push(t);
      break;
    }
  }
  if (!stack.length) return cap;
  // Faces by their welded sides, then the flood.
  const sides = new Map<number, number[]>(),
    nv = points.length / 3,
    side = (a: number, b: number): number => Math.min(a, b) * nv + Math.max(a, b);
  for (let t = 0; t < nt; t++)
    for (let k = 0; k < 3; k++) {
      const e = side(tris[3 * t + k]!, tris[3 * t + ((k + 1) % 3)]!),
        list = sides.get(e);
      if (list) list.push(t);
      else sides.set(e, [t]);
    }
  while (stack.length) {
    const t = stack.pop()!,
      dir = dirs[along[t]!]!;
    for (let k = 0; k < 3; k++)
      for (const f of sides.get(side(tris[3 * t + k]!, tris[3 * t + ((k + 1) % 3)]!))!) {
        if (cap[f]) continue;
        const cos = normal[3 * f]! * dir[0]! + normal[3 * f + 1]! * dir[1]! + normal[3 * f + 2]! * dir[2]!;
        if (sign[t]! * cos < 0.5) continue;
        cap[f] = 1;
        along[f] = along[t]!;
        sign[f] = sign[t]!;
        stack.push(f);
      }
  }
  return cap;
}

/** Area-weighted vertex normals of triangles over points (3 a point) into `out` (unit length; zero where no triangle). */
function vertexNormals(points: ArrayLike<number>, tris: Uint32Array, out: Float64Array | Float32Array): void {
  out.fill(0);
  for (let t = 0; t < tris.length; t += 3) {
    const a = 3 * tris[t]!,
      b = 3 * tris[t + 1]!,
      c = 3 * tris[t + 2]!,
      ux = points[b]! - points[a]!,
      uy = points[b + 1]! - points[a + 1]!,
      uz = points[b + 2]! - points[a + 2]!,
      vx = points[c]! - points[a]!,
      vy = points[c + 1]! - points[a + 1]!,
      vz = points[c + 2]! - points[a + 2]!,
      nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      out[v] = out[v]! + nx;
      out[v + 1] = out[v + 1]! + ny;
      out[v + 2] = out[v + 2]! + nz;
    }
  }
  for (let v = 0; v < out.length; v += 3) {
    const l = Math.hypot(out[v]!, out[v + 1]!, out[v + 2]!);
    if (l > TINY) {
      out[v] = out[v]! / l;
      out[v + 1] = out[v + 1]! / l;
      out[v + 2] = out[v + 2]! / l;
    }
  }
}

/** A triangle's frame: unit first edge, unit normal and their cross, 9 numbers (e, b, n) into `out` at `at`. */
function frame(p: ArrayLike<number>, a: number, b: number, c: number, out: Float64Array, at: number): boolean {
  const ex = p[3 * b]! - p[3 * a]!,
    ey = p[3 * b + 1]! - p[3 * a + 1]!,
    ez = p[3 * b + 2]! - p[3 * a + 2]!,
    fx = p[3 * c]! - p[3 * a]!,
    fy = p[3 * c + 1]! - p[3 * a + 1]!,
    fz = p[3 * c + 2]! - p[3 * a + 2]!;
  let nx = ey * fz - ez * fy,
    ny = ez * fx - ex * fz,
    nz = ex * fy - ey * fx;
  const el = Math.hypot(ex, ey, ez),
    nl = Math.hypot(nx, ny, nz);
  if (el < TINY || nl < TINY) return false;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  const x = ex / el,
    y = ey / el,
    z = ez / el;
  out[at] = x;
  out[at + 1] = y;
  out[at + 2] = z;
  out[at + 3] = ny * z - nz * y;
  out[at + 4] = nz * x - nx * z;
  out[at + 5] = nx * y - ny * x;
  out[at + 6] = nx;
  out[at + 7] = ny;
  out[at + 8] = nz;
  return true;
}

/** The closest point of triangle abc to p as barycentric weights (Ericson 2005, 5.1.5). */
function closestBarycentric(
  p: readonly number[],
  q: Float64Array,
  a: number,
  b: number,
  c: number,
): [number, number, number] {
  const ax = q[3 * a]!,
    ay = q[3 * a + 1]!,
    az = q[3 * a + 2]!,
    abx = q[3 * b]! - ax,
    aby = q[3 * b + 1]! - ay,
    abz = q[3 * b + 2]! - az,
    acx = q[3 * c]! - ax,
    acy = q[3 * c + 1]! - ay,
    acz = q[3 * c + 2]! - az,
    apx = p[0]! - ax,
    apy = p[1]! - ay,
    apz = p[2]! - az,
    d1 = abx * apx + aby * apy + abz * apz,
    d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bpx = p[0]! - q[3 * b]!,
    bpy = p[1]! - q[3 * b + 1]!,
    bpz = p[2]! - q[3 * b + 2]!,
    d3 = abx * bpx + aby * bpy + abz * bpz,
    d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [1 - v, v, 0];
  }
  const cpx = p[0]! - q[3 * c]!,
    cpy = p[1]! - q[3 * c + 1]!,
    cpz = p[2]! - q[3 * c + 2]!,
    d5 = abx * cpx + aby * cpy + abz * cpz,
    d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [1 - w, 0, w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - w, w];
  }
  const denom = 1 / (va + vb + vc),
    v = vb * denom,
    w = vc * denom;
  return [1 - v - w, v, w];
}

/** Solves [c0 c1 c2] x = r for 3-vectors stored at columns of `m` (9 numbers: c0, c1, c2). Null when singular. */
/**
 * Where a point projects onto triangle (i0, i1, i2) along the triangle's interpolated vertex normals: barycentric
 * coordinates b and a distance d with p = sum b_k x_k + d * normalize(sum b_k n_k), found by Newton's method from `start`
 * (the closest point's coordinates), as an attached mesh is placed on a smooth normal field (Mueller and Chentanez 2010).
 * Null where it does not converge, lands off the triangle (past 1 percent of its coordinates) or where the normal there
 * leans 78 degrees or more off the face's `faceNormal`.
 */
function projectAlong(
  p: readonly number[],
  x: ArrayLike<number>,
  n: ArrayLike<number>,
  i0: number,
  i1: number,
  i2: number,
  start: readonly number[],
  faceNormal: ArrayLike<number>,
): [number, number, number, number] | null {
  const e1 = [0, 1, 2].map((a) => x[3 * i1 + a]! - x[3 * i0 + a]!),
    e2 = [0, 1, 2].map((a) => x[3 * i2 + a]! - x[3 * i0 + a]!),
    m1 = [0, 1, 2].map((a) => n[3 * i1 + a]! - n[3 * i0 + a]!),
    m2 = [0, 1, 2].map((a) => n[3 * i2 + a]! - n[3 * i0 + a]!),
    normalAt = (u: number, w: number): number[] => [0, 1, 2].map((a) => n[3 * i0 + a]! + u * m1[a]! + w * m2[a]!);
  let u = start[1]!,
    w = start[2]!,
    m = normalAt(u, w),
    d =
      [0, 1, 2].reduce((sum, a) => sum + (p[a]! - x[3 * i0 + a]! - u * e1[a]! - w * e2[a]!) * m[a]!, 0) /
      Math.max(TINY, m[0]! ** 2 + m[1]! ** 2 + m[2]! ** 2);
  // Unknowns u, w and d with the normal left unnormalized: F = x0 + u e1 + w e2 + d m(u, w) - p.
  const jac = new Float64Array(9);
  for (let iter = 0; iter < 12; iter++) {
    m = normalAt(u, w);
    const r = [0, 1, 2].map((a) => x[3 * i0 + a]! + u * e1[a]! + w * e2[a]! + d * m[a]! - p[a]!);
    if (Math.hypot(r[0]!, r[1]!, r[2]!) < 1e-9) break;
    for (let a = 0; a < 3; a++) {
      jac[a] = e1[a]! + d * m1[a]!;
      jac[3 + a] = e2[a]! + d * m2[a]!;
      jac[6 + a] = m[a]!;
    }
    const step = solve3(jac, r[0]!, r[1]!, r[2]!);
    if (!step) return null;
    u -= step[0];
    w -= step[1];
    d -= step[2];
  }
  m = normalAt(u, w);
  const ml = Math.hypot(m[0]!, m[1]!, m[2]!),
    miss = Math.hypot(...[0, 1, 2].map((a) => x[3 * i0 + a]! + u * e1[a]! + w * e2[a]! + d * m[a]! - p[a]!));
  if (!(ml > TINY) || !(miss < 1e-6) || u < -0.01 || w < -0.01 || u + w > 1.01) return null;
  if ((m[0]! * faceNormal[0]! + m[1]! * faceNormal[1]! + m[2]! * faceNormal[2]!) / ml <= 0.2) return null;
  return [1 - u - w, u, w, d * ml];
}

function solve3(m: ArrayLike<number>, rx: number, ry: number, rz: number): [number, number, number] | null {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[3]!, m[6]!, m[1]!, m[4]!, m[7]!, m[2]!, m[5]!, m[8]!],
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-9) return null;
  return [
    (rx * (e * i - f * h) - b * (ry * i - f * rz) + c * (ry * h - e * rz)) / det,
    (a * (ry * i - f * rz) - rx * (d * i - f * g) + c * (d * rz - ry * g)) / det,
    (a * (e * rz - ry * h) - b * (d * rz - ry * g) + rx * (d * h - e * g)) / det,
  ];
}

/** Garments that hang free below the hips, by name; a waistcoat is cut at the waist and is not one. */
const SKIRT_NAMES = /(?<!waist)coat|jacket|cloak|skirt|dress|apron|frieze|cape|gown|smock/i;
/** Garments that are met rather than simulated by default (`skin`): what a coat lies on. */
const UNDER_NAMES = /trouser|pant|breeches/i;
/** How much further out than the cloth's thickness a `skin` layer is met, metres. */
const SKIN_MARGIN = 0.01;
const COLLIDER_GROUP = 15;
/**
 * Where a thigh's capsule starts down the bone: its top cap then stays below the hip joint, so the thigh's swing pushes
 * the skirt and not the waist of a coat that is held to the skin there.
 */
const THIGH_START = 0.3;
/**
 * The share of the layer under a capsule holds within its radius (plus the cloth's thickness): a baggy trouser leg is
 * not round, and the coat must clear its front as the thigh swings forward through a stride.
 */
const UNDER_SHARE = 0.9;
/**
 * ANSUR II means, centimetres, [female, male]: Gordon CC and others, "2012 Anthropometric Survey of U.S. Army
 * Personnel: Methods and Summary Statistics", NATICK/TR-15/007 (2014), the rows `@margoengine/rigging` holds in
 * anatomy-data-ansur2.ts (credited in THIRD-PARTY-NOTICES.md). The body under the clothes is sized from them.
 */
const ANSUR = {
  cervicale: [139.57, 151.73],
  malleolus: [6.27, 7.29],
  biceps: [30.56, 35.81],
  forearm: [26.41, 31.01],
  wrist: [15.48, 17.59],
  chestDepth: [24.74, 25.38],
  chestBreadth: [26.93, 28.94],
  waistDepth: [21.3, 23.78],
  waistBreadth: [29.99, 32.64],
  hipBreadth: [35.38, 34.57],
} as const;
/** Over this far from the body under the clothes (metres) the worn part of a coat keeps riding its skin. */
const BODY_REACH = 0.08;
/** The first group of the body's arm capsules (the trunk's segments come before). */
const ARM_GROUP = 16;
/** Rings a body capsule (or a trunk pair) is cut into along its length: the cloth round each falls as one. */
const BODY_RINGS = 6;
/** Give past the air between the worn cloth and the body under it, metres: room to move as the whole garment settles. */
const BODY_GIVE = 0.01;

/** One garment's state inside {@link GarmentCloth}. */
interface Worn extends WornGarment {
  readonly welded: Uint32Array;
  readonly weldedCount: number;
  readonly renderTris: Uint32Array;
  readonly simTris: Uint32Array;
  readonly restSim: Float64Array;
  /** Each particle's rest place in the skin's space and its centre of rotation there (see `skinPoints`). */
  readonly restSkin: Float64Array;
  readonly centres: Float64Array;
  readonly simJoints: Uint32Array;
  readonly simWeights: Float32Array;
  readonly embedTri: Int32Array;
  readonly embedBary: Float32Array;
  readonly embedOffset: Float32Array;
  /**
   * 1 where a vertex's offset is held along the cloth's smooth normal, 0 along its triangle's: chosen at rest and kept, as
   * the offset is solved in that basis (KB-CLOTH-RIDEFLIP1).
   */
  readonly embedSmooth: Uint8Array;
  readonly restFrames: Float64Array;
  readonly target: Float64Array;
  readonly targetNormals: Float64Array;
  readonly sim: Float32Array;
  readonly simNormals: Float64Array;
  readonly frames: Float64Array;
  readonly weldedNormals: Float32Array;
  /** Each welded vertex's normal of the cloth it rides, for one in no drawn triangle (a cap's). */
  readonly rideNormals: Float32Array;
}

/** A leg capsule: the bones at its ends (bind positions in model space) and its radius. */
interface Leg {
  readonly from: number;
  readonly to: number;
  readonly radius: number;
  /** Where along the bone the capsule starts (0 at `from`): a thigh's starts below the hip, clear of the waist. */
  readonly start: number;
  readonly body: PhysicsBody;
}

/** A capsule of the body under the clothes: its ends (bind pose, model space) and its radius. */
interface BodyPart {
  readonly a: Float64Array;
  readonly b: Float64Array;
  radius: number;
  /** The capsules of one trunk segment (its left and right) share a group; each other capsule is its own. */
  readonly group: number;
}

/**
 * Garments worn as simulated cloth on a skinned character (see the module comment): build it with
 * {@link GarmentCloth.create}, then each frame hand it the skin matrices with {@link GarmentCloth.pose}, step the physics
 * world, and read the garments' vertices after {@link GarmentCloth.sync}. Call {@link GarmentCloth.settle} once before the
 * first frame (and at a cut) so the cloth starts hanging at rest, with no drop on the first frame.
 */
export class GarmentCloth {
  /** The garments, in the order given. */
  readonly garments: readonly WornGarment[];
  /** The kinematic capsules on the legs (thigh and shin each side), empty without `legs`. */
  readonly colliders: readonly PhysicsBody[];
  /** Each capsule's radius, metres, in the order of `colliders`. */
  readonly colliderRadii: readonly number[];
  /**
   * The speed of the fastest particle at the end of the last {@link GarmentCloth.settle}, m/s (0 before one). At most
   * 0.002 (2 mm/s) when the cloth came to rest; above it, the settle reached its cap (2 s past its seconds) with the cloth
   * still moving.
   */
  settleSpeed = 0;
  private readonly worn: Worn[];
  private readonly legs: Leg[];
  private readonly bindPoints: Float64Array;
  private readonly toModel: Float64Array;
  private readonly hips: number;
  private readonly legBones: Uint8Array;
  private disposed = false;

  private constructor(
    readonly physics: Physics,
    readonly soft: SoftBodies,
    worn: Worn[],
    legs: Leg[],
    bindPoints: Float64Array,
    toModel: Float64Array,
    hips: number,
    legBones: Uint8Array,
  ) {
    this.worn = worn;
    this.garments = worn;
    this.legs = legs;
    this.colliders = legs.map((l) => l.body);
    this.colliderRadii = legs.map((l) => l.radius);
    this.bindPoints = bindPoints;
    this.toModel = toModel;
    this.hips = hips;
    this.legBones = legBones;
  }

  /**
   * Wears `garments` on a skeleton of `bones` (each with its bind matrix in the skin's space) in `physics`'s soft bodies.
   * The cloth starts at the rest pose; call {@link GarmentCloth.settle} with the first frame's skin.
   * @throws TypeError for garments whose arrays do not match, RangeError for an option out of range, MargoError
   *   ('unsupported') when the bones name no humanoid hips.
   */
  static create(
    physics: Physics,
    soft: SoftBodies,
    garments: readonly GarmentSource[],
    bones: readonly RiggedBone[],
    options: GarmentClothOptions = {},
  ): GarmentCloth {
    const {
      spacing = 0.035,
      thickness = 0.004,
      friction = 0.5,
      legs: wantLegs = !garments.some((g) => g.fit === 'skin' || (g.fit === undefined && UNDER_NAMES.test(g.name))),
      toModel: givenToModel,
    } = options;
    if (!(spacing >= 0.005 && spacing <= 0.5))
      throw new RangeError('GarmentCloth spacing must be from 0.005 to 0.5 metres; pass about 0.035');
    if (!(thickness > 0 && thickness <= 0.05))
      throw new RangeError('GarmentCloth thickness must be above 0 and at most 0.05 metres; pass about 0.004');
    if (!(friction >= 0 && Number.isFinite(friction)))
      throw new RangeError('GarmentCloth friction must be a finite number of 0 or more; pass about 0.5');
    const bodyOption = options.body ?? true,
      bodySex = typeof bodyOption === 'object' ? (bodyOption.sex ?? 'male') : 'male',
      padding = typeof bodyOption === 'object' ? (bodyOption.padding ?? 0.01) : 0.01;
    if (bodySex !== 'male' && bodySex !== 'female')
      throw new RangeError("GarmentCloth body sex must be 'male' or 'female'");
    if (!(padding >= 0 && padding <= 0.1))
      throw new RangeError('GarmentCloth body padding must be from 0 to 0.1 metres; pass about 0.01');
    if (!Array.isArray(garments) || garments.length === 0)
      throw new TypeError('GarmentCloth needs at least one garment; pass the garments to wear');
    if (!Array.isArray(bones) || bones.length === 0)
      throw new TypeError('GarmentCloth needs the skeleton; pass the bones with their bind matrices');
    const toModel = Float64Array.from(givenToModel ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    if (toModel.length !== 16 || !toModel.every(Number.isFinite))
      throw new TypeError('GarmentCloth toModel must be 16 finite numbers, a column-major matrix');
    const names = bones.map((b) => b.name),
      match = detectSkeleton(names);
    if (!match)
      throw new MargoError(
        'unsupported',
        `GarmentCloth needs a humanoid skeleton (Character Creator, Mixamo, humanoid names ...); bones ${names.slice(0, 6).join(', ')} ... name no hips; rename them or wear the garments with their skin`,
      );
    const human = humanoidBones(names, match.preset),
      hips = human.get('hips')!,
      // Bind positions of the bones in model space.
      bindPoints = new Float64Array(bones.length * 3);
    bones.forEach((b, i) => {
      const m = b.bind;
      transformPoint(toModel, m[12]!, m[13]!, m[14]!, bindPoints, 3 * i);
    });
    // Each bone's part: arm, leg or trunk, from the first humanoid bone at or above it.
    const role = new Map<number, string>();
    for (const [name, index] of human) role.set(index, name);
    const isArm = new Uint8Array(bones.length),
      isLeg = new Uint8Array(bones.length),
      // Each bone's limb (left arm, right arm, left leg, right leg) and each limb's joints from its root (limbWeights).
      limbOf = new Int8Array(bones.length).fill(-1),
      chains = [
        ['leftUpperArm', 'leftLowerArm', 'leftHand'],
        ['rightUpperArm', 'rightLowerArm', 'rightHand'],
        ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes'],
        ['rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'],
      ].map((chain) =>
        chain.flatMap((r) => {
          const i = human.get(r as 'hips');
          return i === undefined ? [] : [...bindPoints.subarray(3 * i, 3 * i + 3)];
        }),
      );
    bones.forEach((_, i) => {
      for (let at = i, guard = 0; at >= 0 && guard < 512; at = bones[at]!.parent, guard++) {
        const r = role.get(at);
        if (r === undefined) continue;
        isArm[i] = /Shoulder|Arm|Hand|Thumb|Index|Middle|Ring|Little/.test(r) ? 1 : 0;
        isLeg[i] = /Leg|Foot|Toes/.test(r) ? 1 : 0;
        const side = r.startsWith('left') ? 0 : r.startsWith('right') ? 1 : -1;
        if (side >= 0 && (isLeg[i] || !/Shoulder/.test(r))) limbOf[i] = side + 2 * isLeg[i]!;
        break;
      }
    });
    const hipLine = ['leftUpperLeg', 'rightUpperLeg']
      .map((r) => human.get(r as 'leftUpperLeg'))
      .filter((i): i is number => i !== undefined)
      .map((i) => bindPoints[3 * i + 1]!);
    const hipY = hipLine.length ? hipLine.reduce((a, b) => a + b, 0) / hipLine.length : bindPoints[3 * hips + 1]!;
    // The legs' bones, hip to knee and knee to ankle: no coat or skirt crosses them (capFaces). Not the arms: a sleeve
    // ends at the wrist joint and, modelled lying on the hand, crosses the forearm's bone there (the old man's coat does).
    const limbs: number[] = [];
    for (const side of ['left', 'right'] as const)
      for (const [from, to] of [
        ['UpperLeg', 'LowerLeg'],
        ['LowerLeg', 'Foot'],
      ] as const) {
        const i = human.get(`${side}${from}`),
          j = human.get(`${side}${to}`);
        if (i !== undefined && j !== undefined)
          limbs.push(...bindPoints.subarray(3 * i, 3 * i + 3), ...bindPoints.subarray(3 * j, 3 * j + 3));
      }
    const parts = bodyOption === false ? [] : bodyUnder(human, bindPoints, bodySex, padding);
    let bodyParts = parts;
    // Each capsule stays inside the outer garments' cloth at rest, clear of every particle by the cloth's thickness, so
    // no particle starts inside the body (a mesh vertex may: it only rides the cloth).
    const fitBody = (sim: Float64Array): void => {
        for (const part of parts)
          for (let i = 0; i < sim.length; i += 3)
            part.radius = Math.min(
              part.radius,
              segmentClosest(part.a, part.b, sim[i]!, sim[i + 1]!, sim[i + 2]!)[1] - 2 * thickness,
            );
        bodyParts = parts.filter((part) => part.radius >= 0.01);
      },
      // How far a point lies outside the body, and the ring of the body it lies round.
      bodyGap = (x: number, y: number, z: number): [gap: number, ring: number] => {
        let gap = Infinity,
          ring = -1;
        for (const part of bodyParts) {
          const [t, d] = segmentClosest(part.a, part.b, x, y, z);
          if (d - part.radius < gap) {
            gap = d - part.radius;
            ring = part.group * BODY_RINGS + Math.min(BODY_RINGS - 1, Math.floor(t * BODY_RINGS));
          }
        }
        return [gap, ring];
      };

    const worn: Worn[] = [];
    let under: number[] = [];
    for (const g of garments) {
      const n = g.positions.length / 3;
      if (!Number.isInteger(n) || n < 3) throw new TypeError(`Garment ${g.name}: positions must be 3 numbers a vertex`);
      if (g.joints.length !== 4 * n || g.weights.length !== 4 * n)
        throw new TypeError(
          `Garment ${g.name}: joints and weights must be 4 a vertex; pass the skin's JOINTS_0 and WEIGHTS_0`,
        );
      if (g.indices.length % 3 !== 0 || g.indices.length === 0)
        throw new TypeError(`Garment ${g.name}: indices must be triangles, 3 a triangle`);
      for (let k = 0; k < g.indices.length; k++)
        if (!(g.indices[k]! >= 0 && g.indices[k]! < n && Number.isInteger(g.indices[k])))
          throw new RangeError(`Garment ${g.name}: index ${g.indices[k]} is not a vertex (0 to ${n - 1})`);
      for (let k = 0; k < g.joints.length; k++)
        if (!(g.joints[k]! >= 0 && g.joints[k]! < bones.length))
          throw new RangeError(`Garment ${g.name}: joint ${g.joints[k]} is not a bone (0 to ${bones.length - 1})`);
      const fit: GarmentFit =
          g.fit ?? (SKIRT_NAMES.test(g.name) ? 'skirt' : UNDER_NAMES.test(g.name) ? 'skin' : 'close'),
        layer = g.layer ?? (fit === 'skirt' ? 1 : 0);
      // Rest shape in model space, welded.
      const model = new Float64Array(3 * n);
      for (let i = 0; i < n; i++)
        transformPoint(toModel, g.positions[3 * i]!, g.positions[3 * i + 1]!, g.positions[3 * i + 2]!, model, 3 * i);
      // Skin weights with each limb's kept to the cloth round it; a `skin` layer keeps its own, as the engine draws it.
      const weights = fit === 'skin' ? g.weights : limbWeights(model, g.joints, g.weights, limbOf, chains);
      const { id: welded, points } = weld(model),
        allTris = new Uint32Array(g.indices.length);
      for (let k = 0; k < g.indices.length; k++) allTris[k] = welded[g.indices[k]!]!;
      // A cap shutting a limb's opening is neither simulated nor drawn: the opening stays open, as the garment is sewn.
      const cap = fit === 'skin' ? new Uint8Array(allTris.length / 3) : capFaces(points, allTris, limbs),
        kept: number[] = [];
      for (let t = 0; t < cap.length; t++) if (!cap[t]) kept.push(3 * t);
      if (!kept.length)
        throw new RangeError(`Garment ${g.name} is all a cap across a limb's bone; pass the garment, not a cap`);
      const weldedTris = new Uint32Array(3 * kept.length),
        indices = new Uint32Array(3 * kept.length);
      kept.forEach((o, t) => {
        for (let k = 0; k < 3; k++) {
          weldedTris[3 * t + k] = allTris[o + k]!;
          indices[3 * t + k] = g.indices[o + k]!;
        }
      });
      const firstOf = new Int32Array(points.length / 3).fill(-1);
      for (let i = 0; i < n; i++) if (firstOf[welded[i]!]! < 0) firstOf[welded[i]!] = i;
      // A skirt's cloth is held where it is worn (`free` below 0.02, as its reach is set below); a piece of it worn
      // nowhere is dropped (heldOnly).
      const sampled = sample(points, weldedTris, spacing),
        { seeds, label, triangles } =
          fit === 'skirt' && !g.maxDistance
            ? heldOnly(sampled, (w) => {
                const src = firstOf[w]!;
                let arm = 0,
                  total = 0;
                for (let k = 0; k < 4; k++) {
                  const wt = Math.max(0, weights[4 * src + k]!);
                  total += wt;
                  if (isArm[g.joints[4 * src + k]!]) arm += wt;
                }
                const skirt = 1 - smoothstep(0.3, 0.7, total > TINY ? arm / total : 0);
                return skirt * smoothstep(0, 0.1, hipY - points[3 * w + 1]!) < 0.02;
              })
            : sampled,
        count = seeds.length,
        restSim = new Float64Array(3 * count),
        restSkin = new Float64Array(3 * count),
        centres = new Float64Array(3 * count),
        // The engine draws a person turning each vertex about its centre of rotation, the centres taken from the whole
        // mesh at rest; the cloth's targets follow the same skin, so a layer met as the trousers stands where the
        // trousers are drawn (KB-CLOTH-TROUSERSHOW1: a linear blend sat centimetres inside them at a swung thigh).
        rotation = rotationCentres([
          { positions: g.positions, triangles: indices, joints: g.joints, weights, influences: 4 },
        ])[0]!,
        simJoints = new Uint32Array(4 * count),
        simWeights = new Float32Array(4 * count),
        maxDistance = new Float32Array(count),
        backstop = new Float32Array(count),
        bodyGaps = new Float64Array(count).fill(Infinity),
        bodyRings = new Int32Array(count);
      for (let s = 0; s < count; s++) {
        const w = seeds[s]!,
          src = firstOf[w]!;
        restSim.set(points.subarray(3 * w, 3 * w + 3), 3 * s);
        let arm = 0,
          leg = false,
          total = 0;
        for (let k = 0; k < 4; k++) {
          const wt = Math.max(0, weights[4 * src + k]!);
          simJoints[4 * s + k] = g.joints[4 * src + k]!;
          simWeights[4 * s + k] = wt;
          total += wt;
          if (isArm[g.joints[4 * src + k]!]) arm += wt;
          if (wt > 0 && isLeg[g.joints[4 * src + k]!]) leg = true;
        }
        if (total > TINY) for (let k = 0; k < 4; k++) simWeights[4 * s + k] = simWeights[4 * s + k]! / total;
        else {
          // A vertex with no weight rides the hips (a skin would leave it at the origin).
          simJoints.set([hips, hips, hips, hips], 4 * s);
          simWeights.set([1, 0, 0, 0], 4 * s);
        }
        for (let a = 0; a < 3; a++) restSkin[3 * s + a] = g.positions[3 * src + a]!;
        // Its centre, or its own place (the linear blend) where it has none or where its weights are blended below.
        for (let a = 0; a < 3; a++)
          centres[3 * s + a] =
            rotation[4 * src + 3] === 1 && total > TINY ? rotation[4 * src + a]! : restSkin[3 * s + a]!;
        arm = total > TINY ? arm / total : 0;
        const y = points[3 * w + 1]!,
          drop = hipY - y,
          skirt = fit === 'skirt' ? 1 - smoothstep(0.3, 0.7, arm) : 0,
          free = skirt * smoothstep(0, 0.1, drop),
          pelvis = skirt * smoothstep(0.05, 0.35, drop);
        // A skirt's target on the legs only guides a skirt that hangs from the pelvis (KB-SKIN-SKIRT1): it keeps the
        // linear blend (a centre at its own place); turned about centres the thighs swing it round with them.
        if (skirt > 0 && leg) centres.set(restSkin.subarray(3 * s, 3 * s + 3), 3 * s);
        // A skirt's target hangs from the pelvis toward its hem: Character Creator's even weights across both thighs swing
        // the whole hem round as a ring at bent hips (KB-SKIN-SKIRT1). Near its top it keeps the garment's own weights,
        // which follow the thighs, so a stride's thigh meets the cloth where the cloth already is; the cloth and the leg
        // capsules give the rest of the legs' push.
        if (pelvis > 0) {
          const blend = new Map<number, number>([[hips, pelvis]]);
          for (let k = 0; k < 4; k++) {
            const j = simJoints[4 * s + k]!;
            blend.set(j, (blend.get(j) ?? 0) + simWeights[4 * s + k]! * (1 - pelvis));
          }
          const top = [...blend].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4),
            sum = top.reduce((a, [, v]) => a + v, 0);
          for (let k = 0; k < 4; k++) {
            simJoints[4 * s + k] = top[k]?.[0] ?? hips;
            simWeights[4 * s + k] = (top[k]?.[1] ?? 0) / sum;
          }
        }
        const given = g.maxDistance?.({ position: [points[3 * w]!, y, points[3 * w + 2]!], drop, arm });
        if (given !== undefined && !(given >= 0))
          throw new RangeError(`Garment ${g.name}: maxDistance must return 0 or more metres`);
        // Where a skirt is worn (shoulders, chest, sleeves, waist) the cloth rides its skin exactly: a give there fought
        // the self contact of flaps the garment was modelled lying within a thickness of each other (a double-breasted
        // front, a pocket), and the fight threw the cloth off. Below the hip joints it hangs free, its reach growing with
        // the drop so the hem can swing over a thigh raised 90 degrees. The reach ramps from 0 at the hip joints with the
        // skirt's freedom, 10 cm down, as a painted max-distance map does (Kim et al. 2012; Unreal's Chaos Cloth max
        // distance): a step from 0 to 2 cm there let the row under the worn band sag and swing 2 cm against a row that
        // could not move, and the walk's thighs tore the coat at its hip line (KB-CLOTH-WAIST1). It stays 0 where the
        // freedom is under 2 percent (2 mm of reach and less): a particle given a hair of reach is no longer held, and on the
        // old man's walk his coat's cloth flew apart (77,379 drawn edges grew more than 2 cm). A close garment gives 1 cm
        // about its skin and never sinks 2 mm into it.
        maxDistance[s] =
          given ??
          (fit === 'skirt' ? (free < 0.02 ? 0 : free * (0.1 + 1.2 * Math.max(0, drop))) : fit === 'skin' ? 0 : 0.01);
        backstop[s] = free > 0.5 ? Infinity : 0.002;
        if (layer >= 1 && fit !== 'skin' && given === undefined) bodyRings[s] = 1;
      }
      if (parts.length && layer >= 1 && fit !== 'skin') fitBody(restSim);
      for (let s = 0; s < count; s++)
        if (bodyParts.length && bodyRings[s])
          [bodyGaps[s], bodyRings[s]] = bodyGap(restSim[3 * s]!, restSim[3 * s + 1]!, restSim[3 * s + 2]!);
      // Over the body under the clothes the cloth may fall as far as the air between the body and the cloth round it
      // (the most of any particle in its ring), plus a give so the whole garment can settle as one, and no further behind
      // its skin than the body (its backstop): a sleeve modelled round its own air swings onto its arm about the armhole and
      // rests on its shoulder (KB-CLOTH-PUFF1). Only the arms' rings: the trunk is there so the cloth over it is
      // not taken for a sleeve, but that cloth keeps riding its skin (let fall, the old man's coat front crumpled into
      // horizontal folds over the chest on the walk's frames). The body is met through the skin's backstop, not as moving
      // colliders: a kinematic arm swung against the side of a coat held to its skin squeezed the cloth between them, and
      // the fight threw it off. Further out (a collar) the cloth keeps riding its skin, eased over the last 2 cm.
      const ringAir = new Map<number, number>();
      for (let s = 0; s < count; s++)
        if (bodyGaps[s]! <= BODY_REACH)
          ringAir.set(bodyRings[s]!, Math.max(ringAir.get(bodyRings[s]!) ?? 0, bodyGaps[s]!));
      for (let s = 0; s < count; s++) {
        const gap = bodyGaps[s]!;
        if (!(gap <= BODY_REACH) || bodyRings[s]! < ARM_GROUP * BODY_RINGS) continue;
        const air = Math.max(gap, ringAir.get(bodyRings[s]!)!),
          loose = (air - thickness + BODY_GIVE) * smoothstep(BODY_REACH, BODY_REACH - 0.02, gap);
        if (loose > maxDistance[s]!) {
          maxDistance[s] = loose;
          backstop[s] = gap - thickness;
        }
      }
      if (layer === 0) for (let i = 0; i < points.length; i++) under.push(points[i]!);
      const fabric = g.fabric ?? FABRICS.woolGabardine,
        density = g.arealDensity ?? fabric.arealDensity;
      if (!(density > 0 && Number.isFinite(density)))
        throw new RangeError(`Garment ${g.name}: arealDensity must be above 0 kg/m^2; pass about 0.2 to 0.6`);
      if (triangles.length === 0)
        throw new RangeError(
          `Garment ${g.name} is smaller than one cloth spacing (${spacing} m); pass a smaller spacing or leave it out to keep its skin`,
        );
      const desc = SoftBodyDesc.trimesh(Float32Array.from(restSim), triangles)
        .setShapeMatching(false)
        .setFabric({ ...fabric, arealDensity: density })
        // Threads as stiff springs (240 Hz, critically damped: under 1 percent stretch hanging 0.85 m) swept with the rest,
        // not held inextensible by the exact solve, whose Newton and conjugate gradient passes cost twenty times as much on
        // a hanging garment (KB-SOFT-PINSLOW1).
        .setSoftness(240, 1)
        .setParticleRadius(thickness)
        .setSelfContacts(true, { friction })
        .setCollisionGroups(layer >= 1 ? 0xffffffff : ((0xffff << 16) | (0xffff & ~(1 << COLLIDER_GROUP))) >>> 0)
        .setSkinConstraints(maxDistance, backstop);
      const body = soft.create(desc);
      // The embedding: each welded vertex at the closest point of a cloth triangle around its region.
      const restFrames = new Float64Array((triangles.length / 3) * 9);
      const valid = new Uint8Array(triangles.length / 3);
      for (let t = 0; t < triangles.length / 3; t++)
        valid[t] = frame(restSim, triangles[3 * t]!, triangles[3 * t + 1]!, triangles[3 * t + 2]!, restFrames, 9 * t)
          ? 1
          : 0;
      const restNormals = new Float64Array(3 * count);
      vertexNormals(restSim, triangles, restNormals);
      const around: number[][] = Array.from({ length: count }, () => []);
      for (let t = 0; t < triangles.length / 3; t++)
        if (valid[t]) for (let k = 0; k < 3; k++) around[triangles[3 * t + k]!]!.push(t);
      const { start, to } = adjacency(points, weldedTris),
        wn = points.length / 3,
        embedTri = new Int32Array(wn).fill(-1),
        embedBary = new Float32Array(3 * wn),
        embedOffset = new Float32Array(3 * wn),
        embedSmooth = new Uint8Array(wn);
      const basis = new Float64Array(9);
      const closest = (p: number[], candidates: Iterable<number>): [number, number, [number, number, number]] => {
        let best = -1,
          bestD = Infinity,
          bestB: [number, number, number] = [1, 0, 0];
        for (const t of candidates) {
          const bary = closestBarycentric(p, restSim, triangles[3 * t]!, triangles[3 * t + 1]!, triangles[3 * t + 2]!);
          let d = 0;
          for (let a = 0; a < 3; a++) {
            const q =
              bary[0] * restSim[3 * triangles[3 * t]! + a]! +
              bary[1] * restSim[3 * triangles[3 * t + 1]! + a]! +
              bary[2] * restSim[3 * triangles[3 * t + 2]! + a]!;
            d += (p[a]! - q) ** 2;
          }
          if (d < bestD) {
            bestD = d;
            best = t;
            bestB = bary;
          }
        }
        return [best, bestD, bestB];
      };
      const bind = (v: number, candidates: Iterable<number>): void => {
        const p = [points[3 * v]!, points[3 * v + 1]!, points[3 * v + 2]!],
          [best, bestD, bestB] = closest(p, candidates);
        if (best < 0) return;
        embedTri[v] = best;
        embedBary.set(bestB, 3 * v);
        const [i0, i1, i2] = [triangles[3 * best]!, triangles[3 * best + 1]!, triangles[3 * best + 2]!];
        // Projected along the cloth's interpolated normal field (KB-CLOTH-WAIST1): the place on the triangle whose smooth
        // normal passes through the vertex, so the vertex rides at a distance along that normal alone. Its offset solved
        // instead from the closest point, in a basis whose smooth normal leans up to 78 degrees off the triangle, has
        // in-plane parts of several centimetres that cancel only at rest, and a bending cloth threw it 4 to 10 cm.
        // Where the normal field through the vertex leaves the closest triangle, it is sought on the others around the
        // vertex's region within 3 times its distance (and 1 cm), the one nearest along its normal kept.
        const reach = 3 * Math.sqrt(bestD) + 0.01;
        let along = projectAlong(
          p,
          restSim,
          restNormals,
          i0,
          i1,
          i2,
          bestB,
          restFrames.subarray(9 * best + 6, 9 * best + 9),
        );
        if (!along)
          for (const t of new Set(candidates)) {
            if (t === best) continue;
            const a = triangles[3 * t]!,
              b = triangles[3 * t + 1]!,
              c = triangles[3 * t + 2]!,
              start = closestBarycentric(p, restSim, a, b, c);
            let gap = 0;
            for (let k = 0; k < 3; k++)
              gap +=
                (p[k]! -
                  start[0] * restSim[3 * a + k]! -
                  start[1] * restSim[3 * b + k]! -
                  start[2] * restSim[3 * c + k]!) **
                2;
            if (gap > reach * reach) continue;
            const found = projectAlong(
              p,
              restSim,
              restNormals,
              a,
              b,
              c,
              start,
              restFrames.subarray(9 * t + 6, 9 * t + 9),
            );
            if (found && (!along || Math.abs(found[3]) < Math.abs(along[3]))) {
              along = found;
              embedTri[v] = t;
            }
          }
        if (along) {
          embedBary.set(along.slice(0, 3), 3 * v);
          embedOffset.set([0, 0, along[3]], 3 * v);
          embedSmooth[v] = 1;
          return;
        }
        let nx = 0,
          ny = 0,
          nz = 0;
        const off = [0, 0, 0];
        for (let a = 0; a < 3; a++)
          off[a] =
            p[a]! -
            (bestB[0] * restSim[3 * i0 + a]! + bestB[1] * restSim[3 * i1 + a]! + bestB[2] * restSim[3 * i2 + a]!);
        for (const [k, i] of [i0, i1, i2].entries()) {
          nx += bestB[k]! * restNormals[3 * i]!;
          ny += bestB[k]! * restNormals[3 * i + 1]!;
          nz += bestB[k]! * restNormals[3 * i + 2]!;
        }
        const nl = Math.hypot(nx, ny, nz),
          f = restFrames.subarray(9 * best, 9 * best + 9),
          useSmooth = nl > TINY && (nx * f[6]! + ny * f[7]! + nz * f[8]!) / nl > 0.2;
        basis.set(f.subarray(0, 6));
        if (useSmooth) basis.set([nx / nl, ny / nl, nz / nl], 6);
        else basis.set(f.subarray(6, 9), 6);
        const x = solve3(basis, off[0]!, off[1]!, off[2]!) ?? [0, 0, 0];
        embedOffset.set(x, 3 * v);
        embedSmooth[v] = useSmooth ? 1 : 0;
      };
      // A garment that only rides its skin is drawn by its skin: it needs no embedding.
      const loose: number[] = [];
      for (let v = 0; v < (fit === 'skin' ? 0 : wn); v++) {
        const regions = new Set<number>([label[v]!]);
        for (let e = start[v]!; e < start[v + 1]!; e++) regions.add(label[to[e]!]!);
        const candidates: number[] = [];
        for (const r of regions) if (r < count) candidates.push(...around[r]!);
        if (candidates.length) bind(v, candidates);
        else loose.push(v);
      }
      // A vertex with no cloth of its own around (a dropped region's, a piece heldOnly dropped) rides the cloth its mesh
      // reaches: the triangles round the one a bound neighbour rides, so no drawn edge joins two places the cloth does not
      // (KB-CLOTH-FACING1: a coat's facing strip, 2 cm from both front panels, rode each where it was closer and tore 20 cm
      // between them in a stride). A piece reaching no bound vertex starts at its vertex closest to the cloth.
      const near = (t: number): Set<number> => {
          const out = new Set<number>([t]);
          for (let k = 0; k < 3; k++) for (const u of around[triangles[3 * t + k]!]!) out.add(u);
          return out;
        },
        every = Array.from({ length: triangles.length / 3 }, (_, t) => t).filter((t) => valid[t]),
        queue: number[] = [],
        walk = (): void => {
          for (let q = 0; q < queue.length; q++) {
            const u = queue[q]!;
            for (let e = start[u]!; e < start[u + 1]!; e++) {
              const v = to[e]!;
              if (embedTri[v]! >= 0) continue;
              bind(v, near(embedTri[u]!));
              if (embedTri[v]! >= 0) queue.push(v);
            }
          }
          queue.length = 0;
        };
      for (const v of loose)
        for (let e = start[v]!; e < start[v + 1]!; e++)
          if (embedTri[to[e]!]! >= 0) {
            queue.push(to[e]!);
            break;
          }
      walk();
      const rest = loose
        .filter((v) => embedTri[v]! < 0)
        .map((v) => [closest([points[3 * v]!, points[3 * v + 1]!, points[3 * v + 2]!], every)[1], v] as const)
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      for (const [, v] of rest) {
        if (embedTri[v]! >= 0) continue;
        bind(v, every);
        if (embedTri[v]! < 0) continue;
        queue.push(v);
        walk();
      }
      worn.push({
        name: g.name,
        fit,
        layer,
        body,
        particles: count,
        positions: new Float32Array(fit === 'skin' ? 0 : 3 * n),
        normals: new Float32Array(fit === 'skin' ? 0 : 3 * n),
        welded,
        weldedCount: wn,
        renderTris: weldedTris,
        indices,
        simTris: triangles,
        restSim,
        restSkin,
        centres,
        simJoints,
        simWeights,
        embedTri,
        embedBary,
        embedOffset,
        embedSmooth,
        restFrames,
        target: new Float64Array(3 * count),
        targetNormals: new Float64Array(3 * count),
        sim: new Float32Array(3 * count),
        simNormals: new Float64Array(3 * count),
        frames: new Float64Array(restFrames.length),
        weldedNormals: new Float32Array(3 * wn),
        rideNormals: new Float32Array(3 * wn),
      });
    }
    // Capsules on the thighs and shins, sized by the points under the outer layers.
    if (options.under) {
      const given = options.under,
        point = [0, 0, 0];
      under = [];
      for (let i = 0; i + 2 < given.length; i += 3) {
        transformPoint(toModel, given[i]!, given[i + 1]!, given[i + 2]!, point);
        under.push(point[0]!, point[1]!, point[2]!);
      }
    }
    // Capsules on the thighs and shins, sized by the points under the outer layers.
    const legs: Leg[] = [];
    if (wantLegs && worn.some((w) => w.layer >= 1)) {
      const segments: [number, number, number][] = [];
      for (const side of ['left', 'right'] as const) {
        const hip = human.get(`${side}UpperLeg`),
          knee = human.get(`${side}LowerLeg`),
          ankle = human.get(`${side}Foot`);
        if (hip !== undefined && knee !== undefined) segments.push([hip, knee, THIGH_START]);
        if (knee !== undefined && ankle !== undefined) segments.push([knee, ankle, 0]);
      }
      const near: number[][] = segments.map(() => []);
      for (let i = 0; i < under.length; i += 3) {
        let best = -1,
          bestD = Infinity,
          bestT = 0;
        segments.forEach(([a, b], k) => {
          const ax = bindPoints[3 * a]!,
            ay = bindPoints[3 * a + 1]!,
            az = bindPoints[3 * a + 2]!,
            dx = bindPoints[3 * b]! - ax,
            dy = bindPoints[3 * b + 1]! - ay,
            dz = bindPoints[3 * b + 2]! - az,
            l2 = dx * dx + dy * dy + dz * dz,
            t = Math.min(
              1,
              Math.max(0, ((under[i]! - ax) * dx + (under[i + 1]! - ay) * dy + (under[i + 2]! - az) * dz) / l2),
            ),
            d = Math.hypot(under[i]! - ax - t * dx, under[i + 1]! - ay - t * dy, under[i + 2]! - az - t * dz);
          if (d < bestD) {
            bestD = d;
            best = k;
            bestT = t;
          }
        });
        if (best >= 0 && bestT > 0.15 && bestT < 0.85) near[best]!.push(bestD);
      }
      segments.forEach(([a, b, start], k) => {
        const list = near[k]!.sort((p, q) => p - q);
        if (list.length < 8) return;
        const radius = list[Math.floor(list.length * UNDER_SHARE)]! + thickness;
        if (!(radius > 0.01)) return;
        const length = Math.hypot(
          bindPoints[3 * b]! - bindPoints[3 * a]!,
          bindPoints[3 * b + 1]! - bindPoints[3 * a + 1]!,
          bindPoints[3 * b + 2]! - bindPoints[3 * a + 2]!,
        );
        const body = physics.addBody(null, {
          type: 'kinematicPosition',
          position: [0, -1000 - k, 0],
          colliders: {
            shape: 'capsule',
            halfHeight: Math.max(0.01, ((1 - start) * length) / 2 - radius * 0.5),
            radius,
            friction,
            collisionGroups: (((1 << COLLIDER_GROUP) << 16) | 0xffff) >>> 0,
          },
        });
        legs.push({ from: a, to: b, radius, start, body });
      });
    }
    return new GarmentCloth(physics, soft, worn, legs, bindPoints, toModel, hips, isLeg);
  }

  private check(): void {
    if (this.disposed)
      throw new MargoError('disposed', 'GarmentCloth is disposed; create it again with GarmentCloth.create');
  }

  /**
   * Hands the cloth this frame's skin matrices (16 numbers a bone, column-major: each bone's world matrix times its
   * inverse bind, so they carry a rest vertex of the skin's space to the world) before the physics step: each particle's
   * skinned target and the leg capsules move there over the step. With `teleport` they jump (a cut).
   */
  pose(skin: ArrayLike<number>, { teleport = false }: { teleport?: boolean } = {}): this {
    this.check();
    const bones = this.bindPoints.length / 3;
    if (skin.length !== 16 * bones)
      throw new RangeError(`GarmentCloth.pose needs 16 numbers a bone (${16 * bones}); got ${skin.length}`);
    for (let i = 0; i < skin.length; i++)
      if (!Number.isFinite(skin[i]!)) throw new RangeError('GarmentCloth.pose needs finite skin matrices');
    // The skin carries rest points of the skin's space; the cloth's rest is in model space.
    const fromModel = invert4(this.toModel),
      skinModel = new Float64Array(skin.length);
    for (let b = 0; b < bones; b++) mul4(skin, 16 * b, fromModel, skinModel, 16 * b);
    const slots = encodeDualQuaternions(Float32Array.from(skin));
    for (const w of this.worn) {
      skinPoints(w.restSkin, w.centres, w.simJoints, w.simWeights, slots, w.target);
      vertexNormals(w.target, w.simTris, w.targetNormals);
      // A layer that only rides its skin stands for the garment drawn by its skin, whose folds stand out of the cloth's
      // chords and whose skinning (centres of rotation) is not this linear blend: it is met a centimetre further out.
      if (w.fit === 'skin')
        for (let i = 0; i < w.target.length; i++) w.target[i] = w.target[i]! + SKIN_MARGIN * w.targetNormals[i]!;
      w.body.setSkinnedPositions(w.target, w.targetNormals, { teleport });
    }
    const p = [0, 0, 0],
      q = [0, 0, 0];
    for (const leg of this.legs) {
      transformPoint(
        skinModel.subarray(16 * leg.from, 16 * leg.from + 16),
        this.bindPoints[3 * leg.from]!,
        this.bindPoints[3 * leg.from + 1]!,
        this.bindPoints[3 * leg.from + 2]!,
        p,
      );
      transformPoint(
        skinModel.subarray(16 * leg.to, 16 * leg.to + 16),
        this.bindPoints[3 * leg.to]!,
        this.bindPoints[3 * leg.to + 1]!,
        this.bindPoints[3 * leg.to + 2]!,
        q,
      );
      const c = leg.start + (1 - leg.start) / 2,
        mid: [number, number, number] = [
          p[0]! + c * (q[0]! - p[0]!),
          p[1]! + c * (q[1]! - p[1]!),
          p[2]! + c * (q[2]! - p[2]!),
        ],
        rot = fromUp(q[0]! - p[0]!, q[1]! - p[1]!, q[2]! - p[2]!);
      if (teleport) leg.body.setPosition(mid).setRotation(rot);
      else leg.body.setNextPosition(mid).setNextRotation(rot);
    }
    return this;
  }

  /**
   * Starts the cloth hanging at rest in the pose `skin`: it jumps there, steps the physics world `seconds` (default 1)
   * with the pose held, and drops the speed it gathered, so the first frame shows no drop. It goes on past `seconds`
   * until no particle moves faster than 2 mm/s, for at most 2 s more; {@link GarmentCloth.settleSpeed} reports the speed it
   * ended at. `seconds` 0 only poses the cloth. Call it before the first frame and at a cut. Every body in the world steps
   * with it.
   */
  settle(skin: ArrayLike<number>, seconds = 1): this {
    this.check();
    if (!(seconds >= 0 && seconds <= 30))
      throw new RangeError('GarmentCloth.settle seconds must be from 0 to 30; pass about 1');
    const bones = this.bindPoints.length / 3;
    if (skin.length !== 16 * bones)
      throw new RangeError(`GarmentCloth.settle needs 16 numbers a bone (${16 * bones}); got ${skin.length}`);
    // The legs start as modelled, in the bind pose carried along by the hips, and walk into the pose over the first half
    // of the settle, so the cloth goes round a raised thigh instead of starting inside it: self contact keeps the cloth
    // on the side it starts on, and a coat jumped straight into a stride stayed caught behind the trousers it should
    // hang over (KB-CLOTH-TROUSERSHOW1). The rest of the body starts in the pose: arms swept down from the bind pose
    // through a free skirt crumple it.
    const rest = Array.from(skin).slice(16 * this.hips, 16 * this.hips + 16),
      now = new Float64Array(skin.length),
      steps = Math.ceil(seconds / this.physics.fixedTimestep),
      walk = Math.ceil(steps / 2),
      fromModel = invert4(this.toModel),
      pivot = [0, 0, 0],
      at = (t: number): Float64Array => {
        for (let b = 0; b < bones; b++) {
          if (!this.legBones[b]) {
            for (let k = 0; k < 16; k++) now[16 * b + k] = skin[16 * b + k]!;
            continue;
          }
          transformPoint(
            fromModel,
            this.bindPoints[3 * b]!,
            this.bindPoints[3 * b + 1]!,
            this.bindPoints[3 * b + 2]!,
            pivot,
          );
          blendRigid(rest, skin, 16 * b, t, pivot, now, 16 * b);
        }
        return now;
      };
    this.pose(steps ? at(0) : skin, { teleport: true });
    // Damped, not played: each step keeps 0.8 of its speed, so the cloth comes to where it hangs at rest in about a second
    // without swinging about it (a swing a settle leaves shows as a drop on the first frames; held still at every step a
    // flared skirt only creeps toward hanging, g dt^2 a step). The seconds are the least the settle damps: it goes on
    // until no particle moves faster than SETTLE_REST_SPEED, for at most SETTLE_EXTRA seconds more, and reports the speed
    // it ended at (settleSpeed). How fast the cloth comes to rest depends on how far each step's passes take it, which
    // depends on the solve and the mesh's order; a settle of a fixed second left a coat 6 mm/s short of rest, 2 mm of drop
    // on its first frames, once the edges were swept in symmetric pairs (KB-CLOTH-SETTLEREST1).
    const cap = steps ? steps + Math.ceil(SETTLE_EXTRA / this.physics.fixedTimestep) : 0;
    this.settleSpeed = 0;
    for (let i = 0; i < cap; i++) {
      this.pose(i < walk ? at(smoothstep(0, 1, (i + 1) / walk)) : skin);
      this.physics.step();
      let fastest = 0;
      for (const w of this.worn)
        for (let k = 0; k < w.particles; k++) {
          const v = w.body.particleVelocity(k);
          fastest = Math.max(fastest, Math.hypot(v[0], v[1], v[2]));
          w.body.setParticleVelocity(k, [v[0] * KEEP, v[1] * KEEP, v[2] * KEEP]);
        }
      this.settleSpeed = fastest;
      if (i + 1 >= steps && fastest <= SETTLE_REST_SPEED) break;
    }
    return this.sync();
  }

  /**
   * Moves every garment's vertices to where the cloth is now (`positions`, `normals` of each garment), in the world.
   * `alpha` (0..1, default the world's `physics.alpha`) draws between the last two steps.
   */
  sync(alpha?: number): this {
    this.check();
    for (const w of this.worn) {
      if (w.fit === 'skin') continue;
      const sim = w.sim;
      sim.set(alpha === undefined ? w.body.interpolatedPositions() : w.body.interpolatedPositions(alpha));
      vertexNormals(sim, w.simTris, w.simNormals);
      const tris = w.simTris;
      for (let t = 0; t < tris.length / 3; t++)
        frame(sim, tris[3 * t]!, tris[3 * t + 1]!, tris[3 * t + 2]!, w.frames, 9 * t);
      const out = new Float64Array(3 * w.weldedCount);
      for (let v = 0; v < w.weldedCount; v++) {
        const t = w.embedTri[v]!;
        if (t < 0) continue;
        const i0 = tris[3 * t]!,
          i1 = tris[3 * t + 1]!,
          i2 = tris[3 * t + 2]!,
          b0 = w.embedBary[3 * v]!,
          b1 = w.embedBary[3 * v + 1]!,
          b2 = w.embedBary[3 * v + 2]!,
          f = w.frames,
          at = 9 * t;
        let nx = b0 * w.simNormals[3 * i0]! + b1 * w.simNormals[3 * i1]! + b2 * w.simNormals[3 * i2]!,
          ny = b0 * w.simNormals[3 * i0 + 1]! + b1 * w.simNormals[3 * i1 + 1]! + b2 * w.simNormals[3 * i2 + 1]!,
          nz = b0 * w.simNormals[3 * i0 + 2]! + b1 * w.simNormals[3 * i1 + 2]! + b2 * w.simNormals[3 * i2 + 2]!;
        const nl = Math.hypot(nx, ny, nz);
        // The basis the offset was solved in at rest (KB-CLOTH-RIDEFLIP1): deciding it again from the moved cloth swapped a
        // smooth normal 78 degrees off its triangle's for the triangle's at a crease, and the offset, solved with large
        // parts that cancel only in its own basis, threw the vertex 9 cm. A smooth normal turned past the triangle's plane
        // (none at rest is) falls back to the triangle's.
        if (w.embedSmooth[v] && nl > TINY && nx * f[at + 6]! + ny * f[at + 7]! + nz * f[at + 8]! > 0) {
          nx /= nl;
          ny /= nl;
          nz /= nl;
        } else {
          nx = f[at + 6]!;
          ny = f[at + 7]!;
          nz = f[at + 8]!;
        }
        w.rideNormals[3 * v] = nx;
        w.rideNormals[3 * v + 1] = ny;
        w.rideNormals[3 * v + 2] = nz;
        const oe = w.embedOffset[3 * v]!,
          ob = w.embedOffset[3 * v + 1]!,
          on = w.embedOffset[3 * v + 2]!;
        for (let a = 0; a < 3; a++)
          out[3 * v + a] =
            b0 * sim[3 * i0 + a]! +
            b1 * sim[3 * i1 + a]! +
            b2 * sim[3 * i2 + a]! +
            oe * f[at + a]! +
            ob * f[at + 3 + a]! +
            on * (a === 0 ? nx : a === 1 ? ny : nz);
      }
      vertexNormals(out, w.renderTris, w.weldedNormals);
      // A vertex in no drawn triangle (a cap's, KB-CLOTH-CAP1) is not seen, but its normal must be a unit one to be drawn
      // with the rest: the normal of the cloth it rides.
      for (let v = 0; v < w.weldedCount; v++)
        if (w.weldedNormals[3 * v] === 0 && w.weldedNormals[3 * v + 1] === 0 && w.weldedNormals[3 * v + 2] === 0)
          w.weldedNormals.set(w.rideNormals.subarray(3 * v, 3 * v + 3), 3 * v);
      const pos = w.positions as Float32Array,
        nor = w.normals as Float32Array;
      for (let i = 0; i < w.welded.length; i++) {
        const v = w.welded[i]!;
        pos[3 * i] = out[3 * v]!;
        pos[3 * i + 1] = out[3 * v + 1]!;
        pos[3 * i + 2] = out[3 * v + 2]!;
        nor[3 * i] = w.weldedNormals[3 * v]!;
        nor[3 * i + 1] = w.weldedNormals[3 * v + 1]!;
        nor[3 * i + 2] = w.weldedNormals[3 * v + 2]!;
      }
    }
    return this;
  }

  /** The garment named `name`, or undefined. */
  garment(name: string): WornGarment | undefined {
    return this.worn.find((w) => w.name === name);
  }

  /** Removes the cloth and the capsules from their world. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const w of this.worn) if (w.body.valid) this.soft.remove(w.body);
    for (const l of this.legs) this.physics.removeBody(l.body);
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}

/**
 * out[at..] = the rigid motion (with uniform scale) a fraction `t` of the way from `a` (16 numbers) to b[bo..], turning
 * about `pivot` (a bone's joint): the rotation by the shorter arc, the scale and the pivot's place in a line, so a limb
 * swings about its joint rather than about the origin. Reads only the rotation, uniform scale and shift of each.
 */
function blendRigid(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  bo: number,
  t: number,
  pivot: ArrayLike<number>,
  out: Float64Array,
  at: number,
): void {
  const parts = (m: ArrayLike<number>, o: number): [number, number[]] => {
    const s = Math.cbrt(
      m[o]! * (m[o + 5]! * m[o + 10]! - m[o + 9]! * m[o + 6]!) -
        m[o + 4]! * (m[o + 1]! * m[o + 10]! - m[o + 9]! * m[o + 2]!) +
        m[o + 8]! * (m[o + 1]! * m[o + 6]! - m[o + 5]! * m[o + 2]!),
    );
    // Shepperd's method on the rotation (the 3x3 over its scale), column-major r[col][row] = m[4 col + row].
    const r = (c: number, w: number): number => m[o + 4 * c + w]! / s,
      tr = r(0, 0) + r(1, 1) + r(2, 2);
    let q: number[];
    if (tr > 0) {
      const k = 0.5 / Math.sqrt(tr + 1);
      q = [(r(1, 2) - r(2, 1)) * k, (r(2, 0) - r(0, 2)) * k, (r(0, 1) - r(1, 0)) * k, 0.25 / k];
    } else if (r(0, 0) > r(1, 1) && r(0, 0) > r(2, 2)) {
      const k = 2 * Math.sqrt(1 + r(0, 0) - r(1, 1) - r(2, 2));
      q = [0.25 * k, (r(1, 0) + r(0, 1)) / k, (r(2, 0) + r(0, 2)) / k, (r(1, 2) - r(2, 1)) / k];
    } else if (r(1, 1) > r(2, 2)) {
      const k = 2 * Math.sqrt(1 + r(1, 1) - r(0, 0) - r(2, 2));
      q = [(r(1, 0) + r(0, 1)) / k, 0.25 * k, (r(2, 1) + r(1, 2)) / k, (r(2, 0) - r(0, 2)) / k];
    } else {
      const k = 2 * Math.sqrt(1 + r(2, 2) - r(0, 0) - r(1, 1));
      q = [(r(2, 0) + r(0, 2)) / k, (r(2, 1) + r(1, 2)) / k, 0.25 * k, (r(0, 1) - r(1, 0)) / k];
    }
    return [s, q];
  };
  const [sa, qa] = parts(a, 0),
    [sb, qb] = parts(b, bo),
    sign = qa[0]! * qb[0]! + qa[1]! * qb[1]! + qa[2]! * qb[2]! + qa[3]! * qb[3]! < 0 ? -1 : 1;
  // Normalised linear blend of the quaternions: the settle needs a path round, not constant speed along it.
  const q = qa.map((v, i) => (1 - t) * v + t * sign * qb[i]!),
    l = Math.hypot(...q),
    [x, y, z, w] = q.map((v) => v / l) as [number, number, number, number],
    s = (1 - t) * sa + t * sb,
    m = [
      (1 - 2 * (y * y + z * z)) * s,
      2 * (x * y + z * w) * s,
      2 * (x * z - y * w) * s,
      2 * (x * y - z * w) * s,
      (1 - 2 * (x * x + z * z)) * s,
      2 * (y * z + x * w) * s,
      2 * (x * z + y * w) * s,
      2 * (y * z - x * w) * s,
      (1 - 2 * (x * x + y * y)) * s,
    ],
    [cx, cy, cz] = [pivot[0]!, pivot[1]!, pivot[2]!],
    place = (n: ArrayLike<number>, o: number, k: number): number =>
      n[o + k]! * cx + n[o + 4 + k]! * cy + n[o + 8 + k]! * cz + n[o + 12 + k]!,
    shift = [0, 1, 2].map(
      (k) => (1 - t) * place(a, 0, k) + t * place(b, bo, k) - (m[k]! * cx + m[3 + k]! * cy + m[6 + k]! * cz),
    );
  out.set(
    [
      (1 - 2 * (y * y + z * z)) * s,
      2 * (x * y + z * w) * s,
      2 * (x * z - y * w) * s,
      0,
      2 * (x * y - z * w) * s,
      (1 - 2 * (x * x + z * z)) * s,
      2 * (y * z + x * w) * s,
      0,
      2 * (x * z + y * w) * s,
      2 * (y * z - x * w) * s,
      (1 - 2 * (x * x + y * y)) * s,
      0,
      shift[0]!,
      shift[1]!,
      shift[2]!,
      1,
    ],
    at,
  );
}

/** out[at..] = a[ao..] * b, column-major 4x4. */
function mul4(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, out: Float64Array, at: number): void {
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[ao + k * 4 + r]! * b[c * 4 + k]!;
      out[at + c * 4 + r] = s;
    }
}

/** The inverse of a column-major 4x4 (cofactors); throws for a singular one. */
function invert4(m: ArrayLike<number>): Float64Array {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = Array.from(m) as number[],
    b00 = a00! * a11! - a01! * a10!,
    b01 = a00! * a12! - a02! * a10!,
    b02 = a00! * a13! - a03! * a10!,
    b03 = a01! * a12! - a02! * a11!,
    b04 = a01! * a13! - a03! * a11!,
    b05 = a02! * a13! - a03! * a12!,
    b06 = a20! * a31! - a21! * a30!,
    b07 = a20! * a32! - a22! * a30!,
    b08 = a20! * a33! - a23! * a30!,
    b09 = a21! * a32! - a22! * a31!,
    b10 = a21! * a33! - a23! * a31!,
    b11 = a22! * a33! - a23! * a32!,
    det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!Math.abs(det)) throw new RangeError('GarmentCloth toModel must be invertible');
  const d = 1 / det;
  return Float64Array.from([
    (a11! * b11 - a12! * b10 + a13! * b09) * d,
    (a02! * b10 - a01! * b11 - a03! * b09) * d,
    (a31! * b05 - a32! * b04 + a33! * b03) * d,
    (a22! * b04 - a21! * b05 - a23! * b03) * d,
    (a12! * b08 - a10! * b11 - a13! * b07) * d,
    (a00! * b11 - a02! * b08 + a03! * b07) * d,
    (a32! * b02 - a30! * b05 - a33! * b01) * d,
    (a20! * b05 - a22! * b02 + a23! * b01) * d,
    (a10! * b10 - a11! * b08 + a13! * b06) * d,
    (a01! * b08 - a00! * b10 - a03! * b06) * d,
    (a30! * b04 - a31! * b02 + a33! * b00) * d,
    (a21! * b02 - a20! * b04 - a23! * b00) * d,
    (a11! * b07 - a10! * b09 - a12! * b06) * d,
    (a00! * b09 - a01! * b07 + a02! * b06) * d,
    (a31! * b01 - a30! * b03 - a32! * b00) * d,
    (a20! * b03 - a21! * b01 + a22! * b00) * d,
  ]);
}

/**
 * A garment's glTF material with its textures renumbered to its own images, decoded from the person's file (a browser
 * decodes them; without `createImageBitmap` the cloth is drawn with the material's factors alone).
 */
async function garmentMaterial(
  model: PBRModel,
  id: number | undefined,
): Promise<{ material: Record<string, unknown>; images: ImageBitmap[] }> {
  const doc = model.asset.doc as unknown as {
      materials?: Record<string, unknown>[];
      textures?: { source?: number; extensions?: Record<string, { source?: number }> }[];
      images?: { bufferView?: number; mimeType?: string }[];
    },
    material = structuredClone(id === undefined ? {} : (doc.materials?.[id] ?? {})) as Record<string, unknown>,
    images: ImageBitmap[] = [],
    renumber = new Map<number, number>(),
    decode = typeof createImageBitmap === 'function',
    walk = async (o: unknown, key: string): Promise<boolean> => {
      if (!o || typeof o !== 'object') return true;
      const record = o as Record<string, unknown>;
      if (/Texture$/.test(key) && typeof record.index === 'number') {
        const texture = doc.textures?.[record.index],
          source = texture?.source ?? Object.values(texture?.extensions ?? {})[0]?.source,
          image = source === undefined ? undefined : doc.images?.[source];
        if (!decode || source === undefined || image?.bufferView === undefined) return false;
        let at = renumber.get(source);
        if (at === undefined) {
          const bytes = model.asset.view(image.bufferView);
          images.push(
            await createImageBitmap(new Blob([bytes.slice()], { type: image.mimeType ?? 'image/png' }), {
              colorSpaceConversion: 'none',
              premultiplyAlpha: 'none',
            }),
          );
          at = images.length - 1;
          renumber.set(source, at);
        }
        record.index = at;
        return true;
      }
      for (const [k, v] of Object.entries(record)) if (!(await walk(v, k))) delete record[k];
      return true;
    };
  await walk(material, '');
  material.doubleSided = material.doubleSided ?? true;
  return { material, images };
}

/**
 * A skinned primitive's rest mesh and skin: its packed vertices' positions and triangles, its four joints and weights a
 * vertex (through the primitive's vertex map when the loader split it), and its skin's bones with their bind matrices
 * (the inverses of the inverse binds) and their parents among the skin's joints.
 */
function garmentRig(
  model: PBRModel,
  p: PBRModel['primitives'][number],
): { positions: Float32Array; indices: Uint32Array; joints: Uint32Array; weights: Float32Array; bones: RiggedBone[] } {
  const doc = model.asset.doc as unknown as {
      nodes: (GLTFNode & { skin?: number })[];
      skins: { joints: number[]; inverseBindMatrices?: number }[];
    },
    skin = doc.skins[doc.nodes[p.nodeIndex]!.skin!]!,
    inverse = skin.inverseBindMatrices === undefined ? null : model.asset.accessor(skin.inverseBindMatrices, 'MAT4'),
    parent = new Map<number, number>(),
    slot = new Map(skin.joints.map((node, i) => [node, i]));
  doc.nodes.forEach((n, i) => n.children?.forEach((c) => parent.set(c, i)));
  const bones: RiggedBone[] = skin.joints.map((node, i) => {
    let up = parent.get(node);
    while (up !== undefined && !slot.has(up)) up = parent.get(up);
    const ibm = inverse ? inverse.subarray(16 * i, 16 * i + 16) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    return {
      name: doc.nodes[node]?.name ?? `bone${i}`,
      parent: up === undefined ? -1 : slot.get(up)!,
      bind: invert4(ibm),
    };
  });
  const a = p.definition.attributes as Record<string, number | undefined>;
  if (a.JOINTS_0 === undefined || a.WEIGHTS_0 === undefined)
    throw new MargoError(
      'unsupported',
      `clothPerson: garment ${p.material.name ?? ''} has no JOINTS_0 and WEIGHTS_0; export it skinned`,
    );
  const ids = model.asset.accessor(a.JOINTS_0, 'VEC4'),
    ws = model.asset.accessor(a.WEIGHTS_0, 'VEC4'),
    map = p.part?.vertexMap,
    count = p.vertices.length / PRIMITIVE_STRIDE,
    positions = new Float32Array(3 * count),
    joints = new Uint32Array(4 * count),
    weights = new Float32Array(4 * count);
  for (let k = 0; k < count; k++) {
    const o = k * PRIMITIVE_STRIDE,
      at = (map ? map[k]! : k) * 4;
    positions[3 * k] = p.vertices[o]!;
    positions[3 * k + 1] = p.vertices[o + 1]!;
    positions[3 * k + 2] = p.vertices[o + 2]!;
    for (let i = 0; i < 4; i++) {
      joints[4 * k + i] = ids[at + i]!;
      weights[4 * k + i] = ws[at + i]!;
    }
  }
  return { positions, indices: Uint32Array.from(p.indices), joints, weights, bones };
}

/** A glTF node's local matrix, column-major, from its matrix or its translation, rotation and scale. */
function localMatrix(node: GLTFNode): Float64Array {
  if (node.matrix) return Float64Array.from(node.matrix);
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1],
    [sx, sy, sz] = node.scale ?? [1, 1, 1],
    [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return Float64Array.from([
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
  ]);
}
type GLTFNode = {
  name?: string;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
};
/**
 * The skin's space to the model's at rest: a bone's rest world matrix (its nodes' local transforms up to the scene) times
 * its inverse bind. A skinned mesh is carried by its joints alone (glTF 2.0, 3.7.3.3), so its own node's transform (a
 * Character Creator export's 0.01 armature scale over vertices already in metres) does not say where it is.
 */
function skinToModel(doc: { nodes: GLTFNode[] }, bones: readonly RiggedBone[]): Float64Array {
  const node = doc.nodes.findIndex((n) => n.name === bones[0]!.name),
    parent = new Map<number, number>();
  doc.nodes.forEach((n, i) => n.children?.forEach((c) => parent.set(c, i)));
  let world = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  for (
    let at: number | undefined = node, guard = 0;
    at !== undefined && at >= 0 && guard < 1024;
    at = parent.get(at), guard++
  ) {
    const next = new Float64Array(16);
    mul4(localMatrix(doc.nodes[at]!), 0, world, next, 0);
    world = next;
  }
  const out = new Float64Array(16);
  mul4(world, 0, invert4(bones[0]!.bind), out, 0);
  return out;
}

/** The quaternion that turns +y onto (x, y, z). */
/** Where along the segment a-b (0 to 1) a point is closest, and its distance there. */
function segmentClosest(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
): [t: number, distance: number] {
  const dx = b[0]! - a[0]!,
    dy = b[1]! - a[1]!,
    dz = b[2]! - a[2]!,
    l2 = dx * dx + dy * dy + dz * dz,
    t = l2 > TINY ? Math.min(1, Math.max(0, ((x - a[0]!) * dx + (y - a[1]!) * dy + (z - a[2]!) * dz) / l2)) : 0;
  return [t, Math.hypot(x - a[0]! - t * dx, y - a[1]! - t * dy, z - a[2]! - t * dz)];
}

/**
 * The body under the clothes as capsules on the skeleton (bind pose, model space, y up): the trunk from the hips to the
 * neck as a pair of upright capsules a segment (a stadium of the trunk's measured breadth and depth, so it is wider than
 * deep), the collar bones and the upper arms of the biceps girth, the forearms of the forearm girth tapering toward the
 * wrist's. Girths are ANSUR II means (circumference / 2 pi) scaled by the skeleton's height from ankle to neck against
 * the survey's cervicale height less its lateral malleolus height, plus `padding` for the clothes under the garment.
 */
function bodyUnder(
  human: ReadonlyMap<string, number>,
  bindPoints: Float64Array,
  sex: 'female' | 'male',
  padding: number,
): BodyPart[] {
  const at = (role: string): number | undefined => human.get(role),
    point = (i: number): Float64Array => bindPoints.slice(3 * i, 3 * i + 3),
    s = sex === 'female' ? 0 : 1,
    neck = at('neck'),
    hips = at('hips'),
    feet = ['leftFoot', 'rightFoot'].map(at).filter((i): i is number => i !== undefined);
  if (neck === undefined || hips === undefined || !feet.length) return [];
  const y = (i: number): number => bindPoints[3 * i + 1]!,
    ankle = feet.reduce((sum, i) => sum + y(i), 0) / feet.length,
    scale = (y(neck) - ankle) / ((ANSUR.cervicale[s] - ANSUR.malleolus[s]) / 100);
  if (!(scale > 0.2 && scale < 5)) return [];
  const metres = (row: readonly number[]): number => (row[s]! / 100) * scale,
    girth = (row: readonly number[]): number => metres(row) / (2 * Math.PI) + padding,
    lerp = (p: ArrayLike<number>, q: ArrayLike<number>, t: number): Float64Array =>
      Float64Array.from([0, 1, 2], (k) => p[k]! + t * (q[k]! - p[k]!)),
    parts: BodyPart[] = [];
  // The trunk: breadth and depth from the hips (hip breadth) through the waist to the chest, by height up the spine.
  const left = at('leftUpperArm') ?? at('leftUpperLeg'),
    right = at('rightUpperArm') ?? at('rightUpperLeg'),
    side = Float64Array.from([1, 0, 0]);
  if (left !== undefined && right !== undefined) {
    const d = [0, 1, 2].map((k) => bindPoints[3 * left + k]! - bindPoints[3 * right + k]!),
      l = Math.hypot(d[0]!, d[1]!, d[2]!);
    if (l > TINY) side.set(d.map((v) => v / l));
  }
  const spine = ['hips', 'spine', 'chest', 'upperChest', 'neck'].map(at).filter((i): i is number => i !== undefined),
    height = y(neck) - y(hips);
  if (height > TINY)
    for (let k = 0; k + 1 < spine.length; k++) {
      const j0 = spine[k]!,
        j1 = spine[k + 1]!,
        u = ((y(j0) + y(j1)) / 2 - y(hips)) / height,
        w = smoothstep(0, 0.3, u),
        c = smoothstep(0.3, 0.6, u),
        breadth =
          (1 - c) * ((1 - w) * metres(ANSUR.hipBreadth) + w * metres(ANSUR.waistBreadth)) +
          c * metres(ANSUR.chestBreadth),
        depth = (1 - c) * metres(ANSUR.waistDepth) + c * metres(ANSUR.chestDepth),
        radius = depth / 2 + padding,
        off = Math.max(0, breadth / 2 - depth / 2),
        a = point(j0);
      let b = point(j1);
      // The top capsule's cap ends at the neck, not a radius above it.
      if (j1 === neck) {
        const l = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
        b = lerp(a, b, Math.max(0, 1 - radius / Math.max(l, TINY)));
      }
      for (const sign of off > 0.002 ? [1, -1] : [0])
        parts.push({
          a: a.map((v, i) => v + sign * off * side[i]!),
          b: b.map((v, i) => v + sign * off * side[i]!),
          radius,
          group: k,
        });
    }
  for (const sideName of ['left', 'right']) {
    const shoulder = at(`${sideName}Shoulder`),
      upper = at(`${sideName}UpperArm`),
      lower = at(`${sideName}LowerArm`),
      hand = at(`${sideName}Hand`),
      arm = girth(ANSUR.biceps),
      forearm = girth(ANSUR.forearm),
      wrist = girth(ANSUR.wrist);
    if (shoulder !== undefined && upper !== undefined)
      parts.push({
        a: lerp(point(shoulder), point(upper), 0.35),
        b: point(upper),
        radius: arm,
        group: ARM_GROUP + parts.length,
      });
    if (upper !== undefined && lower !== undefined)
      parts.push({
        a: point(upper),
        b: point(lower),
        radius: arm,
        group: ARM_GROUP + parts.length,
      });
    if (lower !== undefined && hand !== undefined) {
      const mid = lerp(point(lower), point(hand), 0.5);
      parts.push({
        a: point(lower),
        b: mid,
        radius: forearm,
        group: ARM_GROUP + parts.length,
      });
      parts.push({
        a: mid,
        b: point(hand),
        radius: (forearm + wrist) / 2,
        group: ARM_GROUP + parts.length,
      });
    }
  }
  return parts;
}

function fromUp(x: number, y: number, z: number): [number, number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  x /= l;
  y /= l;
  z /= l;
  if (y < -0.999999) return [1, 0, 0, 0];
  // Half-way vector between +y and d: q = (up x d, 1 + up.d) normalised.
  const qx = z,
    qy = 0,
    qz = -x,
    qw = 1 + y,
    n = Math.hypot(qx, qy, qz, qw);
  return [qx / n, qy / n, qz / n, qw / n];
}

// ---------------------------------------------------------------------------------------------------------------------
// On a person.
// ---------------------------------------------------------------------------------------------------------------------

/** Options of {@link clothPerson}. */
export interface ClothPersonOptions extends GarmentClothOptions {
  /**
   * Which garments become cloth, by material name, with their settings. Default every skinned primitive whose material
   * names a coat, jacket, cloak, skirt, dress, apron, cape or frieze (as `skirt`): what swings free. Garments not named
   * (trousers, shirts, waistcoats) keep their skin, and with the body they size the leg capsules the cloth meets.
   */
  readonly garments?: readonly (Omit<GarmentSource, 'positions' | 'indices' | 'joints' | 'weights' | 'name'> & {
    readonly material: string;
  })[];
  /** The physics world the cloth steps in. Default a world of its own, stepped by the person's frames. */
  readonly physics?: Physics;
  /** Seconds the cloth settles before the first frame. Default 1. */
  readonly settle?: number;
}

/** A person from `addPerson` wearing cloth: {@link clothPerson}. */
export interface ClothedPerson {
  readonly cloth: GarmentCloth;
  /** The meshes drawn in place of the garments' skinned meshes, one a garment. */
  readonly models: readonly PBRModel[];
  /** Steps the cloth on with the person's pose now, by `delta` seconds (the engine's frames do this). */
  update(delta: number): void;
  /** Starts the cloth hanging at rest in the person's pose now (at a cut or a seek). */
  settle(seconds?: number): void;
  /** Draws the garments' skinned meshes again and removes the cloth. */
  dispose(): void;
  [Symbol.dispose](): void;
}

const DEFAULT_CLOTHES = SKIRT_NAMES;
const PRIMITIVE_STRIDE = 20;
let clothSerial = 0;

/**
 * Wears a person's garments as cloth (see the module comment). `person` is what `addPerson` returned (its `model`), the
 * cloth steps in the engine's frames after the person's animation, and each garment's skinned mesh is hidden and drawn as
 * the cloth with its own material. Physics must be loaded (`await Physics.load()`).
 * @example
 * const person = await addPerson(engine, await loadGLTF(engine, 'man.glb'));
 * const clothed = await clothPerson(engine, person.model);
 * person.play('walk');
 */
export async function clothPerson(
  engine: Engine | EngineKernel,
  model: PBRModel,
  options: ClothPersonOptions = {},
): Promise<ClothedPerson> {
  const kernel = engine as unknown as EngineKernel,
    doc = model.asset.doc as unknown as {
      nodes: (GLTFNode & { mesh?: number; skin?: number })[];
      meshes?: { name?: string }[];
      materials?: { name?: string }[];
    },
    picked = model.primitives.filter((p) => {
      const name = (p.material as { name?: string } | undefined)?.name ?? '';
      if (doc.nodes[p.nodeIndex]?.skin === undefined || p.topology) return false;
      return options.garments
        ? options.garments.some((g) => g.material === name)
        : DEFAULT_CLOTHES.test(name) || UNDER_NAMES.test(name);
    });
  if (!picked.length)
    throw new MargoError(
      'unsupported',
      'clothPerson found no skinned garment by material name (coat, trousers, skirt ...); pass garments: [{material}] naming them',
    );
  const { Physics: PhysicsClass } = await import('@margoengine/physics');
  const physics = options.physics ?? new PhysicsClass(null),
    soft = await SoftBodies.attach(physics);
  const sources: GarmentSource[] = [],
    bodies = picked.map((p) => {
      const name = (p.material as { name?: string }).name!;
      return { p, name, rig: garmentRig(model, p) };
    });
  // One skeleton: the first garment's (every garment of a Character Creator person shares the skin's joints by name).
  const bones = bodies[0]!.rig.bones,
    byName = new Map(bones.map((b, i) => [b.name, i]));
  for (const { name, rig } of bodies) {
    const remap = rig.bones.map((b) => byName.get(b.name) ?? -1);
    if (remap.some((i) => i < 0))
      throw new MargoError(
        'unsupported',
        `clothPerson: garment ${name} is skinned to bones the others lack; skin every garment to one skeleton`,
      );
    const settings = options.garments?.find((g) => g.material === name);
    sources.push({
      ...settings,
      name,
      positions: rig.positions,
      indices: rig.indices,
      joints: Uint32Array.from(rig.joints, (j) => remap[j]!),
      weights: rig.weights,
    });
  }
  // What lies under the cloth: every other skinned primitive (the body, trousers, boots), in the garments' space.
  const under: number[] = [];
  for (const p of model.primitives) {
    if (picked.includes(p) || doc.nodes[p.nodeIndex]?.skin === undefined || p.topology) continue;
    for (let k = 0; k < p.vertices.length; k += PRIMITIVE_STRIDE)
      under.push(p.vertices[k]!, p.vertices[k + 1]!, p.vertices[k + 2]!);
  }
  const cloth = GarmentCloth.create(physics, soft, sources, bones, {
    ...(under.length ? { under } : {}),
    ...options,
    toModel: skinToModel(doc, bones),
  });
  // Bone nodes by name, for the skin matrices each frame.
  const nodeOf = bones.map((b) => model.nodes[doc.nodes.findIndex((n) => n.name === b.name)]);
  const inverseBinds = bones.map((b) => invert4(b.bind)),
    skin = new Float64Array(bones.length * 16),
    store = (kernel as unknown as { store: { tick(culling?: boolean): void } }).store;
  // A skin is carried by its bones' world matrices alone (glTF 2.0, 3.7.3.3): the skinned node's own transform is unused.
  const skinNow = (): Float64Array => {
    store.tick(false);
    bones.forEach((_, i) => {
      const node = nodeOf[i];
      if (node) mul4(node.matrix, 0, inverseBinds[i]!, skin, 16 * i);
      else skin.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 16 * i);
    });
    return skin;
  };
  // Draw each garment as its own model with the garment's own material and textures.
  const models: PBRModel[] = [],
    drawn: number[] = [];
  for (const [k, { p }] of bodies.entries()) {
    // A garment that only rides its skin (trousers under a coat) is drawn by its skin.
    if (cloth.garments[k]!.fit === 'skin') continue;
    const { material, images } = await garmentMaterial(model, p.definition.material),
      // The garment's vertex attributes (colour, texture coordinates) without its skin: the cloth places the vertices.
      attributes = Object.fromEntries(
        Object.keys(p.definition.attributes ?? { POSITION: 0 })
          .filter((k) => !/^(JOINTS|WEIGHTS)_/.test(k))
          .map((k) => [k, 0]),
      ),
      sheet = new PBRModel(
        kernel,
        new GLTFAsset(
          {
            asset: { version: '2.0' },
            materials: [material],
            ...(images.length
              ? { textures: images.map((_, source) => ({ source })), images: images.map(() => ({})) }
              : {}),
            meshes: [{ primitives: [{ attributes, material: 0 }] }],
            nodes: [{ mesh: 0 }],
          } as unknown as ConstructorParameters<typeof GLTFAsset>[0],
          [],
        ),
        images,
        [[{ vertices: p.vertices.slice(), indices: cloth.garments[k]!.indices.slice() }]],
      );
    kernel.use(sheet);
    p.node.visible = false;
    models.push(sheet);
    drawn.push(k);
  }
  const held = models.map((m) => m.primitives[0]!.vertices.slice()),
    spare = models.map((m) => m.primitives[0]!.vertices.slice());
  const write = (): void => {
    drawn.forEach((index, k) => {
      const g = cloth.garments[index]!;
      const next = spare[k]!,
        pos = g.positions,
        nor = g.normals;
      for (let i = 0; i < pos.length / 3; i++) {
        const o = i * PRIMITIVE_STRIDE;
        next[o] = pos[3 * i]!;
        next[o + 1] = pos[3 * i + 1]!;
        next[o + 2] = pos[3 * i + 2]!;
        next[o + 4] = nor[3 * i]!;
        next[o + 5] = nor[3 * i + 1]!;
        next[o + 6] = nor[3 * i + 2]!;
        // Tangent kept at right angles to the new normal (Gram-Schmidt).
        const tx = next[o + 8]!,
          ty = next[o + 9]!,
          tz = next[o + 10]!,
          d = tx * nor[3 * i]! + ty * nor[3 * i + 1]! + tz * nor[3 * i + 2]!,
          ux = tx - d * nor[3 * i]!,
          uy = ty - d * nor[3 * i + 1]!,
          uz = tz - d * nor[3 * i + 2]!,
          l = Math.hypot(ux, uy, uz);
        if (l > 1e-6) {
          next[o + 8] = ux / l;
          next[o + 9] = uy / l;
          next[o + 10] = uz / l;
        }
      }
      models[k]!.writeGeometry([{ vertices: next, indices: models[k]!.primitives[0]!.indices }], {
        start: 0,
        count: pos.length / 3,
      });
      spare[k] = held[k]!;
      held[k] = next;
    });
  };
  const ownWorld = !options.physics;
  let disposed = false;
  const clothed: ClothedPerson = {
    cloth,
    models,
    update(delta: number) {
      if (disposed) throw new MargoError('disposed', 'ClothedPerson is disposed; call clothPerson again');
      if (!(delta >= 0 && Number.isFinite(delta)))
        throw new RangeError('ClothedPerson.update delta must be 0 or more seconds');
      // The pose this frame is where the skin is at the end of the steps due; a world of its own steps here, a shared one
      // in its own plugin.
      cloth.pose(skinNow());
      if (ownWorld) physics.update(delta);
      cloth.sync();
      write();
    },
    settle(seconds = options.settle ?? 1) {
      if (disposed) throw new MargoError('disposed', 'ClothedPerson is disposed; call clothPerson again');
      cloth.settle(skinNow(), seconds);
      write();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      kernel.removePlugin?.(plugin.name);
      for (const m of models) m.dispose();
      for (const k of drawn) bodies[k]!.p.node.visible = true;
      cloth.dispose();
      if (ownWorld) physics.dispose();
    },
    [Symbol.dispose]() {
      clothed.dispose();
    },
  };
  const plugin: EnginePlugin = {
    name: `humans-cloth:${clothSerial++}`,
    late: true,
    setup() {},
    onPreUpdate(delta: number) {
      if (!disposed) clothed.update(delta);
    },
  };
  clothed.settle();
  kernel.use(plugin);
  return clothed;
}
