/// <reference lib="esnext.disposable" preserve="true" />
// Clean room: the water in a flooded compartment has a level free surface square to gravity (hydrostatics), at the
// height the flooding solver accepts for it (`Flooding.levelOf` of `@margoengine/physics/seakeeping`) or, from a
// volume, the height whose permeable volume below it equals that volume. The surface drawn is exactly the cross-section
// of the compartment's closed mesh at that height: a stencil cap (`@margoengine/materials/clip-caps`, after McReynolds
// and Blythe 2005) of the compartment cut by the plane y = level, so any shape of hold shows its true water outline with
// no triangulation. A cut-away section of the hull cuts the water too: the free surface is clipped by the section planes
// and the water's own face on each section plane is a second cap, so a flooded hold seen through a cutaway shows its
// water as a body. The volume below a height is the divergence theorem with the field (0, y - h, 0): its divergence is
// 1 and it is 0 on the cap, so the volume is the sum over the wet part of each face of (centroid y - h) times its area
// vector's y component, exact for a closed triangle mesh.
import type { EngineKernel } from '@margoengine/core';
import { Material, type MaterialOptions } from '@margoengine/materials';
import { ClipCaps, type ClipCap, type ClipPlane } from '@margoengine/materials/clip-caps';
import { fault, rangeError } from '../../shared/errors.js';

/** A compartment's space: a closed mesh in the hull's frame, wound outward (the physics `Compartment.mesh`). */
export interface CompartmentMesh {
  readonly vertices: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}
/** A hull pose: world position and unit quaternion [x, y, z, w]. */
export interface CompartmentPose {
  readonly position: readonly [number, number, number] | readonly number[];
  readonly rotation: readonly [number, number, number, number] | readonly number[];
}

function rotate(q: readonly number[], v: readonly number[]): [number, number, number] {
  const [x, y, z, w] = q as [number, number, number, number],
    tx = 2 * (y * v[2]! - z * v[1]!),
    ty = 2 * (z * v[0]! - x * v[2]!),
    tz = 2 * (x * v[1]! - y * v[0]!);
  return [v[0]! + w * tx + (y * tz - z * ty), v[1]! + w * ty + (z * tx - x * tz), v[2]! + w * tz + (x * ty - y * tx)];
}

function checkMesh(mesh: CompartmentMesh): void {
  const v = mesh?.vertices,
    i = mesh?.indices;
  if (
    !v ||
    !i ||
    v.length < 9 ||
    v.length % 3 ||
    i.length < 3 ||
    i.length % 3 ||
    !Array.from(v).every(Number.isFinite) ||
    !Array.from(i).every((k) => Number.isInteger(k) && k >= 0 && k < v.length / 3)
  )
    throw rangeError(
      'Invalid compartment mesh; pass finite vertices, three numbers a vertex, and whole triangles of indices within them',
      'ocean',
    );
}

/**
 * The compartment's closed mesh as a stencil counter's geometry: each triangle its own three vertices with the
 * triangle's unit face normal. A mesh geometry needs a non-zero normal at every vertex (`@margoengine/materials`
 * refuses zeros), and the counter, drawn with colour and depth writes off, never shades with them; zeros made every
 * CompartmentWater fail at attach (KB-WATER-COMPNORMALS1). A triangle of zero area has no normal and covers no
 * fragment, so leaving it out changes no stencil count. ClipCaps welds equal positions before its closure check, so
 * the unwelded triangles are the same closed solid.
 */
function counterGeometry(mesh: CompartmentMesh): {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
} {
  const v = mesh.vertices,
    i = mesh.indices,
    positions: number[] = [],
    normals: number[] = [];
  for (let t = 0; t < i.length; t += 3) {
    const a = i[t]! * 3,
      b = i[t + 1]! * 3,
      c = i[t + 2]! * 3,
      ux = v[b]! - v[a]!,
      uy = v[b + 1]! - v[a + 1]!,
      uz = v[b + 2]! - v[a + 2]!,
      wx = v[c]! - v[a]!,
      wy = v[c + 1]! - v[a + 1]!,
      wz = v[c + 2]! - v[a + 2]!,
      nx = uy * wz - uz * wy,
      ny = uz * wx - ux * wz,
      nz = ux * wy - uy * wx,
      length = Math.hypot(nx, ny, nz);
    if (!(length > 0)) continue;
    for (const k of [a, b, c]) {
      positions.push(v[k]!, v[k + 1]!, v[k + 2]!);
      normals.push(nx / length, ny / length, nz / length);
    }
  }
  if (!positions.length)
    throw rangeError('A compartment mesh has no triangle of any area; pass the closed mesh of its space', 'ocean');
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, k) => k),
  };
}

function worldHeights(mesh: CompartmentMesh, pose: CompartmentPose): Float64Array {
  const { position: p, rotation: q } = pose ?? ({} as CompartmentPose);
  if (
    !Array.isArray(p) ||
    p.length !== 3 ||
    !Array.isArray(q) ||
    q.length !== 4 ||
    ![...p, ...q].every(Number.isFinite) ||
    Math.abs(Math.hypot(...q) - 1) > 1e-6
  )
    throw rangeError('Invalid compartment pose; pass a finite position and a unit quaternion [x, y, z, w]', 'ocean');
  const v = mesh.vertices,
    out = new Float64Array(v.length);
  for (let k = 0; k < v.length; k += 3) {
    const w = rotate(q, [v[k]!, v[k + 1]!, v[k + 2]!]);
    out[k] = w[0] + p[0]!;
    out[k + 1] = w[1] + p[1]!;
    out[k + 2] = w[2] + p[2]!;
  }
  return out;
}

/** The volume of a closed world mesh below the height `h`, m^3. */
function volumeBelow(world: Float64Array, indices: ArrayLike<number>, h: number): number {
  let volume = 0;
  const poly: number[][] = [];
  for (let t = 0; t < indices.length; t += 3) {
    poly.length = 0;
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e]! * 3,
        b = indices[t + ((e + 1) % 3)]! * 3,
        ya = world[a + 1]! - h,
        yb = world[b + 1]! - h;
      if (ya <= 0) poly.push([world[a]!, world[a + 1]!, world[a + 2]!]);
      if ((ya < 0 && yb > 0) || (ya > 0 && yb < 0)) {
        const k = ya / (ya - yb);
        poly.push([0, 1, 2].map((c) => world[a + c]! + k * (world[b + c]! - world[a + c]!)));
      }
    }
    for (let k = 1; k + 1 < poly.length; k++) {
      const p0 = poly[0]!,
        p1 = poly[k]!,
        p2 = poly[k + 1]!,
        // Half the y component of (p1 - p0) x (p2 - p0): the area vector's y.
        ay = 0.5 * ((p1[2]! - p0[2]!) * (p2[0]! - p0[0]!) - (p1[0]! - p0[0]!) * (p2[2]! - p0[2]!));
      volume += ay * ((p0[1]! + p1[1]! + p2[1]!) / 3 - h);
    }
  }
  return volume;
}

/**
 * The world height of the water in a compartment holding `volume` m^3 of water, the hull at `pose`: the level whose
 * free space below it, `permeability` times the mesh volume below, equals `volume` (bisection on the exact volume).
 * An empty compartment gives its lowest point; a full one its highest.
 * @throws RangeError for a bad mesh, pose, volume or permeability.
 */
export function compartmentLevel(
  mesh: CompartmentMesh,
  pose: CompartmentPose,
  volume: number,
  permeability = 0.95,
): number {
  checkMesh(mesh);
  if (!(Number.isFinite(volume) && volume >= 0) || !(permeability > 0 && permeability <= 1))
    throw rangeError('Invalid compartment volume or permeability; pass m^3 >= 0 and a share in (0, 1]', 'ocean');
  const world = worldHeights(mesh, pose);
  let lo = Infinity,
    hi = -Infinity;
  for (let k = 1; k < world.length; k += 3) {
    lo = Math.min(lo, world[k]!);
    hi = Math.max(hi, world[k]!);
  }
  if (volume <= 0) return lo;
  if (permeability * volumeBelow(world, mesh.indices, hi) <= volume) return hi;
  for (let n = 0; n < 80 && hi - lo > 1e-12 * Math.max(1, Math.abs(hi)); n++) {
    const mid = (lo + hi) / 2;
    if (permeability * volumeBelow(world, mesh.indices, mid) < volume) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The clip plane whose kept side is the water below `level`: y <= level. */
export function waterPlane(level: number): [number, number, number, number] {
  if (!Number.isFinite(level)) throw rangeError('Invalid water level; pass a finite world height in metres', 'ocean');
  return [0, -1, 0, level];
}

/** `CompartmentWater` options. */
export interface CompartmentWaterOptions {
  /** The hull's node (a core or material mesh root): the compartments' meshes are in its frame. */
  hull: Parameters<ClipCaps['add']>[0]['parent'];
  /** The compartments' closed meshes, in the hull's frame (the physics `Compartment.mesh` of each). */
  compartments: readonly CompartmentMesh[];
  /**
   * The hull's cut-away planes, world space, `[a, b, c, d]` keeping `a x + b y + c z + d >= 0` (the planes its
   * `ClipCaps` cap the steel with). Up to 6. Default none: the water shows only where the hull lets it be seen.
   */
  sections?: readonly ClipPlane[];
  /** The water's look. Default deep green water: `#1f4e50`, roughness 0.06, metalness 0. */
  look?: MaterialOptions;
  /** Caps to draw with (shared with the hull's steel caps). Default a `ClipCaps` of its own. */
  caps?: ClipCaps;
}

/**
 * The water standing in a hull's flooded compartments: each compartment's free surface at its level, cut to the
 * compartment's own outline and to the hull's cutaway, and the water's face on each cutaway plane.
 */
export class CompartmentWater {
  /** The caps: per compartment, its free surface then one face per section plane. */
  readonly caps: readonly (readonly ClipCap[])[];
  private readonly sections: ClipPlane[];
  private readonly owned?: ClipCaps;
  private readonly heights: number[];
  private disposed = false;
  private constructor(engine: EngineKernel, options: CompartmentWaterOptions) {
    const { compartments, sections = [], look = { color: '#1f4e50', roughness: 0.06, metalness: 0 } } = options ?? {};
    if (!Array.isArray(compartments) || !compartments.length)
      throw rangeError('CompartmentWater needs at least one compartment mesh', 'ocean');
    if (!Array.isArray(sections) || sections.length > 6)
      throw rangeError('CompartmentWater takes up to 6 section planes; pass fewer', 'ocean');
    compartments.forEach(checkMesh);
    const caps = options.caps ?? (this.owned = ClipCaps.attach(engine));
    this.sections = sections.map((s) => [s[0], s[1], s[2], s[3]] as const);
    this.heights = compartments.map(() => NaN);
    const start = waterPlane(0);
    this.caps = compartments.map((mesh) => {
      const geometry = counterGeometry(mesh);
      const list = [
        caps.add({ geometry, parent: options.hull, plane: start, clip: sections, material: new Material(look) }),
        ...sections.map((section, i) =>
          caps.add({
            geometry,
            parent: options.hull,
            plane: section,
            clip: [start, ...sections.filter((_, k) => k !== i)],
            material: new Material(look),
          }),
        ),
      ];
      for (const cap of list) cap.visible = false;
      return list;
    });
  }
  /** Draw water in `options.hull`'s compartments from the next frame; nothing shows until `setLevels`. */
  static attach(engine: EngineKernel, options: CompartmentWaterOptions): CompartmentWater {
    return new CompartmentWater(engine, options);
  }
  /** Each compartment's water height, world metres, as last set (NaN where none). */
  get levels(): readonly number[] {
    return [...this.heights];
  }
  /**
   * Set each compartment's water height in world metres (the flooding solver's `levelOf(i, volume)`); a non-finite
   * height, or `undefined`, hides that compartment's water.
   */
  setLevels(levels: ArrayLike<number | undefined>): void {
    if (this.disposed) throw fault('disposed', 'CompartmentWater is disposed; attach another', 'ocean');
    if (levels?.length !== this.caps.length)
      throw rangeError(`CompartmentWater needs ${this.caps.length} levels, one a compartment`, 'ocean');
    this.caps.forEach((list, i) => {
      const level = levels[i],
        shown = typeof level === 'number' && Number.isFinite(level);
      this.heights[i] = shown ? level : NaN;
      for (const cap of list) cap.visible = shown;
      if (!shown) return;
      const plane = waterPlane(level);
      list[0]!.plane = plane;
      list.slice(1).forEach((cap, s) => (cap.clip = [plane, ...this.sections.filter((_, k) => k !== s)]));
    });
  }
  /**
   * Set each compartment's water from its volume (m^3, `HullSolver.floodedCompartments(row)[i].waterVolume`) with the
   * hull at `pose`, through {@link compartmentLevel}; 0 hides it.
   */
  setVolumes(
    meshes: readonly CompartmentMesh[],
    volumes: ArrayLike<number>,
    pose: CompartmentPose,
    permeability: number | ArrayLike<number> = 0.95,
  ): void {
    if (volumes?.length !== this.caps.length || meshes?.length !== this.caps.length)
      throw rangeError(`CompartmentWater needs ${this.caps.length} meshes and volumes, one a compartment`, 'ocean');
    this.setLevels(
      Array.from(volumes, (v, i) =>
        v > 0
          ? compartmentLevel(meshes[i]!, pose, v, typeof permeability === 'number' ? permeability : permeability[i]!)
          : undefined,
      ),
    );
  }
  /** Remove the water (and the caps this attached). Safe to repeat. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const list of this.caps) for (const cap of list) cap.remove();
    this.owned?.dispose();
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
