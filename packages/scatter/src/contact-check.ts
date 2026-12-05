// @margoengine/scatter/contact-check: every instance a GPU `Scatter` drew, checked against the drawn ground on every
// kept frame (docs/architecture/film-contact-coverage.md, section 5). A scatter draws as an engine plugin, not a scene
// mesh, so the scene-mesh check never sees it; this entry binds each scatter of an engine, reads back what its cull
// drew (`@margoengine/scatter/read`, the transforms the vertex stage placed, every LOD ring) and meets each instance's
// ground ring with the engine's contact terrain (`@margoengine/terrain/contact`), never with a film's own sampler:
//
// - a mesh scatter's ring is its ring mesh's lowest level at scale 1 (up to 8 points round its outline there); a grass
//   clump's ring is one root per blade (`grassBladeRoots`, the vertex stage's own hash);
// - the instance must stand upright (its up column +y within 1e-4; a scatter with `alignToGround` tilts it as declared,
//   and its ring is posed by that tilt) and the drawn ground must stand 0 to
//   `GROUND_EMBED_MAX` (0.5 m) above each ring point: a cast from GROUND_EMBED_MAX above the point, down as far, meets
//   the terrain from above (Ericson, Real-Time Collision Detection, 2004, ch. 5: segment against heightfield). A floating,
//   buried or tilted instance fails;
// - a scatter bound `on` a grounded stem scatter (a crown drawn with the trunk's seed and reach) passes an instance only
//   where the stem drew one with the same transform that passed, with every vertex inside the stem's bounds (at or
//   above the stem's ground line, and no farther from the root than `CROWN_REACH` times the farthest vertex of the
//   stem's own read-back rings, never the hung part's, capped by the declared `reach`, so an option can narrow the
//   bound but never widen it); `attachToScatter` does the same for a scene mesh hung on a one-instance stem scatter
//   (a hero tree's twigs and needles);
// - an attached scatter, a drawn scatter with no binding, no contact terrain, or zero instances checked while the
//   draw commands drew some, all fail. The verifier is fixed on globalThis at load (`@margoengine/math/registry`) and
//   the frame check (tools/shot/physical-frame.mjs) calls only its own import of it.
import type { EngineKernel, Geometry } from '@margoengine/core';
import { engineFunction, engineRecord, engineRegistry, isEngineRecord } from '@margoengine/math/registry';
import { Scatter } from '@margoengine/scatter';
import { GrassScatter, grassBladeRoots } from '@margoengine/scatter/grass';
import { readScatter, type ScatterReadRing } from '@margoengine/scatter/read';
import { GROUND_EMBED_MAX } from '../../shared/ground-claim.js';

interface Binding {
  readonly engine: object;
  readonly on?: Scatter;
}
interface Attachment {
  readonly scatter: Scatter;
}
interface Terrain {
  witness(origin: ArrayLike<number>, direction: ArrayLike<number>, distance: number): boolean;
}
type SceneMesh = { id: number; name?: string; geometry?: Geometry; matrix: ArrayLike<number> };

// Fixed on globalThis when this module loads, before any film code runs.
const bindings = engineRegistry<Readonly<Binding>>(Symbol.for('margoengine.scatter-contacts.v1'));
const attachments = engineRegistry<Readonly<Attachment>>(Symbol.for('margoengine.scatter-attachments.v1'));
const terrains = engineRegistry<Terrain>(Symbol.for('margoengine.scene-terrain-contacts.v1'));

/** Options of {@link bindScatterContacts}. */
export interface ScatterContactOptions {
  /**
   * A grounded scatter whose instances this one hangs on (default none: this scatter stands on the ground). Both must
   * place the same instances (the same placement options, seed and `reach`), as a stand's crown and its trunks do.
   */
  readonly on?: Scatter;
}

/**
 * Puts `scatter` (a `Scatter` or `GrassScatter` attached to `engine`) under the per-frame contact check: every instance
 * it draws must stand in the drawn contact terrain, or, with `on`, hang on a drawn grounded instance of that scatter.
 * Every scatter an engine draws needs a binding; the check fails on one without. Bind again to replace a binding.
 * @throws TypeError for a scatter that is not a `Scatter`, or an `on` scatter that is not itself bound to the ground of
 * this engine.
 * @example
 * import { bindTerrainContacts } from '@margoengine/terrain/contact';
 * import { bindScatterContacts } from '@margoengine/scatter/contact-check';
 * bindTerrainContacts(engine, stream); // the drawn ground every instance is met against
 * bindScatterContacts(engine, trunks);
 * bindScatterContacts(engine, crowns, { on: trunks });
 */
export function bindScatterContacts(engine: EngineKernel, scatter: Scatter, { on }: ScatterContactOptions = {}): void {
  if (!engine || typeof engine !== 'object' || !(scatter instanceof Scatter))
    throw new TypeError('bindScatterContacts takes an engine and a Scatter or GrassScatter');
  if (on !== undefined) {
    const stem = bindings.get(on);
    if (!(on instanceof Scatter) || on === scatter || !stem || stem.engine !== engine || stem.on)
      throw new TypeError('bindScatterContacts on must be another scatter of this engine bound to the ground');
  }
  bindings.set(scatter, engineRecord({ engine, ...(on ? { on } : {}) }));
}

/**
 * Hangs scene mesh `mesh` on the one instance of `scatter` (a grounded, bound, one-instance stem scatter): the check
 * passes the mesh while that instance is drawn and passed its ground check, the mesh's matrix equals the instance's
 * transform and the mesh's lowest point lies inside the stem's bounds. A mesh wholly outside the camera's view while
 * the stem's instance is culled is not in the picture, and is skipped.
 * @throws TypeError for a mesh without geometry or a scatter that is not a `Scatter`.
 */
export function attachToScatter(mesh: { readonly geometry?: Geometry | null }, scatter: Scatter): void {
  if (!mesh?.geometry || !(scatter instanceof Scatter))
    throw new TypeError('attachToScatter takes a scene mesh with geometry and the Scatter it hangs on');
  attachments.set(mesh, engineRecord({ scatter }));
}

const levels = new WeakMap<object, { ring: Float64Array; box: Float64Array; far: number; sum: string; run: number }>();
/** The verifier call that last confirmed a cache entry's content: each geometry is summed once per frame check. */
let run = 0;
/** Two 32-bit FNV-1a style sums (different primes) over the vertex floats' bits, with the length: a content key. */
function contentSum(v: Float32Array): string {
  const bits = new Uint32Array(v.buffer, v.byteOffset, v.length);
  let a = 0x811c9dc5,
    b = 0x9e3779b9;
  for (let i = 0; i < bits.length; i++) (a = Math.imul(a ^ bits[i], 0x01000193)), (b = Math.imul(b ^ bits[i], 0x85ebca6b));
  return bits.length + ':' + (a >>> 0) + ':' + (b >>> 0);
}
/**
 * A ring mesh's lowest level (vertices within 1e-5 of the box's size of its lowest y) as a ground ring: the farthest
 * point from the level's centre in each of 8 sectors round it, else its one point; with the mesh's box and its farthest
 * vertex from the root, cached by content (core's Geometry has no revision counter): vertices replaced or changed in
 * place are measured again.
 */
function level(geometry: Geometry) {
  const v = geometry.vertices;
  if (!v?.length) throw Error('A scatter ring mesh has no vertices');
  let found = levels.get(v);
  if (found?.run === run) return found;
  const sum = contentSum(v);
  if (found?.sum === sum) return ((found.run = run), found);
  const box = Float64Array.of(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity);
  let far = 0;
  for (let i = 0; i < v.length; i += 6) {
    for (let a = 0; a < 3; a++) (box[a] = Math.min(box[a], v[i + a])), (box[a + 3] = Math.max(box[a + 3], v[i + a]));
    far = Math.max(far, Math.hypot(v[i], v[i + 1], v[i + 2]));
  }
  const top = box[1] + 1e-5 * Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2], 1e-6),
    low: number[] = [];
  for (let i = 0; i < v.length; i += 6) if (v[i + 1] <= top) low.push(v[i], v[i + 1], v[i + 2]);
  let cx = 0,
    cz = 0;
  for (let i = 0; i < low.length; i += 3) (cx += low[i]), (cz += low[i + 2]);
  cx /= low.length / 3;
  cz /= low.length / 3;
  const best: number[][] = [];
  for (let i = 0; i < low.length; i += 3) {
    const dx = low[i] - cx,
      dz = low[i + 2] - cz,
      d = Math.hypot(dx, dz),
      s = Math.min(7, Math.floor(((Math.atan2(dz, dx) + Math.PI) / (2 * Math.PI)) * 8));
    if (!best[s] || d > best[s][3]) best[s] = [low[i], low[i + 1], low[i + 2], d];
  }
  found = { ring: Float64Array.from(best.filter(Boolean).flatMap((p) => p.slice(0, 3))), box, far, sum, run };
  levels.set(v, found);
  return found;
}

const same = (a: ArrayLike<number>, b: ArrayLike<number>, o = 0) => {
  for (let i = 0; i < 16; i++) if (!(Math.abs(a[i] - b[o + i]) <= 1e-4 + 1e-6 * Math.abs(b[o + i]))) return false;
  return true;
};

/**
 * How far past its stem a hung part may reach, as a multiple of the stem rings' farthest vertex from the root. An
 * engine bound, not botany: it catches a part in the wrong frame or scale (a crown authored in world units, a hero mesh
 * at the wrong scale), never a real crown. Measured on Margo's own conifer generator (`@margoengine/procedural/conifers`
 * `coniferLevels`, seed 1, all 11 species): the crown rings' farthest vertex is 1.002 to 1.46 times the trunk's, the
 * most for mountain pine, a shrub whose crown spreads wider than its stems stand. No published allometry gives a
 * crown-to-stem extent: crown-width models are fitted to stem diameter and height (Pretzsch et al. 2015, Urban Forestry
 * & Urban Greening 14(3):466-479, doi:10.1016/j.ufug.2015.04.006; Usoltsev et al., crown to stem diameter of 23
 * Eurasian forest species), so 2 leaves room over the measured 1.46 without admitting a wrong-frame part.
 */
export const CROWN_REACH = 2;

/** The farthest vertex from the root of any ring mesh of `rings`, as drawn (read back, never from options). */
const extentOf = (rings: readonly ScatterReadRing[]) => rings.reduce((r, ring) => Math.max(r, level(ring.geometry).far), 0);

/**
 * Whether every vertex of `geometry` lies within stem `stem`'s bounds in its ring mesh `stemMesh`: at or above the
 * stem's ground line, and no farther from the root than `CROWN_REACH` times `extent` (the stem's own rings, which the
 * verifier read; never the hung part's), capped by the declared reach. A `reach` option only narrows the bound.
 */
function within(stem: Scatter, stemMesh: Geometry, geometry: Geometry, extent: number): boolean {
  const { box: own, far: reaches } = level(geometry),
    { box, far } = level(stemMesh),
    bound = Math.min(CROWN_REACH * extent, (stem.options as { reach?: number }).reach ?? Infinity);
  return own[1] >= box[1] - 1e-5 * Math.max(far, 1e-6) && reaches <= bound * (1 + 1e-6);
}

/**
 * The per-frame check of every scatter `engine` draws (see the module notes): resolves to the instances (and attached
 * meshes) it met. Render a frame first. The frame check calls it as `margoengine.verify-scatter-contacts.v1`.
 * @throws Error naming the scatter, instance and ring point that failed; MargoError `'state'` from `readScatter` when a
 * scatter has not drawn on a WebGPU device.
 */
export async function verifyScatterContacts(engine: EngineKernel, { signal }: { signal?: AbortSignal } = {}): Promise<number> {
  const scene = (engine as unknown as { scene?: { plugins?: ReadonlyMap<string, unknown>; meshes?: ReadonlyMap<number, SceneMesh> } })?.scene,
    store = (engine as unknown as { store?: { hidden: ArrayLike<boolean | number>; parents?: ArrayLike<number> } })?.store;
  if (!scene?.plugins || !scene.meshes || !store?.hidden) throw Error('No Margo scene for scatter contact verification');
  run++;
  const terrain = terrains.get(engine),
    drawn: [string, Scatter][] = [];
  for (const [name, plugin] of scene.plugins)
    if (plugin instanceof Scatter) {
      const bound = bindings.get(plugin);
      if (!isEngineRecord(bound) || bound!.engine !== engine) throw Error('A drawn scatter has no ground contact binding: ' + name);
      drawn.push([name, plugin]);
    }
  // Grounded scatters first, so an attached one finds its stem's passed instances.
  drawn.sort((a, b) => +!!bindings.get(a[1])!.on - +!!bindings.get(b[1])!.on);
  const passed = new Map<Scatter, { rings: readonly ScatterReadRing[]; roots: Map<string, { ring: ScatterReadRing; at: number }>; extent: number }>(),
    down = [0, -1, 0],
    origin = [0, 0, 0];
  let checked = 0;
  for (const [name, scatter] of drawn) {
    const { rings } = await readScatter(engine, scatter, { signal }),
      { on } = bindings.get(scatter)!;
    const tilts = ((scatter.options as { alignToGround?: number }).alignToGround ?? 0) > 0,
      stemOf = on && passed.get(on);
    let kept = 0,
      total = 0;
    for (const [r, { geometry, transforms: m, yaw, drawn: count }] of rings.entries()) {
      total += count;
      for (let o = 0; o < m.length; o += 16) {
        const at = name + ' ring ' + r + ' instance ' + o / 16;
        kept++;
        if (on) {
          const hit = stemOf ? stemOf.roots.get(m[o + 12] + ',' + m[o + 13] + ',' + m[o + 14]) : undefined;
          if (!hit || !same(m.subarray(o, o + 16), hit.ring.transforms, hit.at) || !within(on, hit.ring.geometry, geometry, stemOf!.extent))
            throw Error('An attached scatter instance does not hang inside a drawn grounded stem: ' + at);
          continue;
        }
        if (!terrain) throw Error('Unresolved ground contact for scatter ' + name + ': the scene has no contact terrain');
        // Upright unless the scatter lays its instances along the ground (alignToGround): the tilt it declares is in
        // the read-back transform, which poses the ring exactly.
        const scale = Math.hypot(m[o + 4], m[o + 5], m[o + 6]);
        if (!(scale > 0) || m[o + 5] <= 0 || (!tilts && (Math.abs(m[o + 4]) > 1e-4 * scale || Math.abs(m[o + 6]) > 1e-4 * scale)))
          throw Error('A scatter instance is not upright: ' + at);
        const ring = scatter instanceof GrassScatter ? grassBladeRoots(scatter.grass, yaw[o / 16]) : level(geometry).ring;
        for (let k = 0; k < ring.length; k += 3) {
          const x = ring[k], y = ring[k + 1], z = ring[k + 2];
          for (let a = 0; a < 3; a++) origin[a] = m[o + a] * x + m[o + 4 + a] * y + m[o + 8 + a] * z + m[o + 12 + a];
          origin[1] += GROUND_EMBED_MAX;
          if (!terrain.witness(origin, down, GROUND_EMBED_MAX))
            throw Error('Missing embedded contact with the terrain at scatter ' + at + ' ground point ' + k / 3);
        }
      }
    }
    if (total > 0 && !kept) throw Error('No instances checked while scatter ' + name + ' drew ' + total);
    checked += kept;
    if (!on) {
      // Its instances by root, for the scatters hung on it: one placement draws both, so the floats are the same.
      const roots = new Map<string, { ring: ScatterReadRing; at: number }>();
      for (const ring of rings)
        for (let at = 0; at < ring.transforms.length; at += 16)
          roots.set(ring.transforms[at + 12] + ',' + ring.transforms[at + 13] + ',' + ring.transforms[at + 14], { ring, at });
      passed.set(scatter, { rings, roots, extent: extentOf(rings) });
    }
  }
  // Scene meshes hung on a one-instance stem scatter.
  const planes = (engine as { camera?: { planes?: ArrayLike<number> } }).camera?.planes;
  for (const mesh of scene.meshes.values()) {
    const attached = attachments.get(mesh);
    if (!attached) continue;
    let index = mesh.id;
    while (index >= 0 && !store.hidden[index]) index = store.parents?.[index] ?? -1;
    if (index >= 0) continue;
    const label = mesh.name ?? 'mesh ' + mesh.id;
    if (!isEngineRecord(attached) || !mesh.geometry) throw Error('An attachment was not issued by its package: ' + label);
    const stem = passed.get(attached.scatter),
      found = stem?.rings.filter((r) => r.transforms.length);
    if (!stem) throw Error('An attached mesh names no drawn grounded scatter: ' + label);
    if (!found!.length) {
      // The stem's instance was culled: the mesh may only be out of the picture too (outside one of the six planes).
      if (!planes || planes.length < 24) throw Error('No camera frustum to place an attached mesh: ' + label);
      const { box } = level(mesh.geometry),
        m = mesh.matrix;
      const outside = [0, 1, 2, 3, 4, 5].some((p) => {
        for (let c = 0; c < 8; c++) {
          const x = box[c & 1 ? 3 : 0], y = box[c & 2 ? 4 : 1], z = box[c & 4 ? 5 : 2];
          let d = planes[p * 4 + 3];
          for (let a = 0; a < 3; a++) d += planes[p * 4 + a] * (m[a] * x + m[4 + a] * y + m[8 + a] * z + m[12 + a]);
          if (d >= 0) return false;
        }
        return true;
      });
      if (!outside) throw Error('An attached mesh is drawn without its stem instance: ' + label);
      continue;
    }
    if (found!.length !== 1 || found![0].transforms.length !== 16)
      throw Error('An attached mesh names a scatter of more than one drawn instance: ' + label);
    if (!same(mesh.matrix, found![0].transforms)) throw Error('An attached mesh does not stand at its stem instance: ' + label);
    if (!within(attached.scatter, found![0].geometry, mesh.geometry, stem.extent))
      throw Error('An attached mesh reaches outside its stem instance: ' + label);
    checked++;
  }
  return checked;
}
engineFunction(Symbol.for('margoengine.verify-scatter-contacts.v1'), verifyScatterContacts);
