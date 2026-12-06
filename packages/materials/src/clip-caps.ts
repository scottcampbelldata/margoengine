/// <reference lib="esnext.disposable" preserve="true" />
// Clean room: capping a clipped solid with the stencil buffer, as T. McReynolds and D. Blythe describe it in "Advanced
// Graphics Programming Using OpenGL" (Morgan Kaufmann, 2005, the capping section): draw the clipped solid's front and
// back faces with colour and depth writes off and the depth test off, inverting a stencil bit for each, so a pixel whose
// ray meets the clip plane inside the solid holds an odd count; then draw a polygon on the plane that tests the bit.
// The parity argument: a line through a point p of the plane, from an eye outside the kept solid, crosses the closed
// boundary (the cut surface plus the cap) an even number of times, so it crosses the cut surface an odd number of times
// exactly when it crosses the cap, that is when p lies in the cross-section. The stencil state is the WebGPU
// specification's (https://www.w3.org/TR/webgpu/#depth-stencil-state: 'invert' with a write mask flips one bit). The
// cross-section area is Green's theorem over the cut's oriented segments (each cut triangle's segment runs along
// n x m, n the plane's normal and m the face's outward normal, so outer loops turn one way and holes the other).
import type { EngineKernel } from '@margoengine/core';
import { engineRuntime, type Engine, type EnginePlugin } from '@margoengine/core/extension';
import { MargoError } from '@margoengine/math/errors';
import { Material, createMesh, type MaterialMesh, type MeshGeometry } from './built-material.js';
import { StencilBuffer } from './stencil-buffer.js';

const HELP = '; see https://margoengine.com/errors#materials-clip-caps';
type Mesh = MaterialMesh<Material>;
/** A world-space plane `[a, b, c, d]`: points with `a x + b y + c z + d < 0` are cut away (Material `clippingPlanes`). */
export type ClipPlane = readonly [number, number, number, number];

/** One cut solid to cap. */
export interface ClipCapOptions {
  /**
   * The solid's mesh (`createMesh`). Its material gets `plane` and `clip` added to its `clippingPlanes` while the cap
   * lives, and the counting mesh follows its transform. Leave it out to cap a solid that is not drawn (a flooded
   * compartment's water).
   */
  mesh?: Mesh;
  /** The solid's geometry, in its mesh's (or `parent`'s) frame: closed and consistently wound (several shells are fine). */
  geometry: MeshGeometry;
  /** The node the solid's geometry moves with, when there is no `mesh`. Default none: the geometry is in world space. */
  parent?: Mesh['root'];
  /** The cut, world space; the cap faces the side it cuts away. Normalised on add; live as `cap.plane`. */
  plane: ClipPlane;
  /**
   * Other world planes that cut the solid and its cap (a cut-away section), up to 7. Default none; live as `cap.clip`.
   * The count is exact while the camera stands outside the cut solid.
   */
  clip?: readonly ClipPlane[];
  /**
   * What the cut face shows. Default a new steel `Material` (`#8b8e91`, metalness 1, roughness 0.42). The cap edits its
   * stencil state and side while the cap lives and restores them on `remove`; give each cap its own material.
   */
  material?: Material;
  /** Half the side of the square drawn on the plane, metres. Default the camera's `far`, so the cap is never cut short. */
  extent?: number;
}

/** `ClipCaps` settings. */
export interface ClipCapsOptions {
  /** The stencil bit every cap counts with, one of 1, 2, 4 ... 128. Default 128. Caps clear it behind themselves. */
  bit?: number;
  /** First render order the caps draw at (three orders a cap), after the scene's opaque meshes. Default 2000. */
  order?: number;
}

function unitPlane(plane: ClipPlane): [number, number, number, number] {
  const ok =
    Array.isArray(plane) && plane.length === 4 && plane.every((v) => typeof v === 'number' && Number.isFinite(v));
  const length = ok ? Math.hypot(plane[0], plane[1], plane[2]) : 0;
  if (!(length > 0))
    throw new RangeError('Invalid clip cap plane; pass four finite numbers [a, b, c, d] with a nonzero normal' + HELP);
  return [plane[0] / length, plane[1] / length, plane[2] / length, plane[3] / length];
}

function triangles(geometry: MeshGeometry): { p: ArrayLike<number>; index: (i: number) => number; count: number } {
  const p = geometry?.positions,
    indices = geometry?.indices,
    vertices = p ? p.length / 3 : 0;
  if (!p || !Number.isInteger(vertices) || vertices < 3)
    throw new RangeError('Clip cap geometry needs positions, three numbers a vertex' + HELP);
  const count = (indices ? indices.length : vertices) / 3;
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError('Clip cap geometry needs whole triangles; give a multiple of three indices' + HELP);
  const index = indices ? (i: number) => indices[i]! : (i: number) => i;
  for (let i = 0; i < count * 3; i++) {
    const v = index(i);
    if (!Number.isInteger(v) || v < 0 || v >= vertices)
      throw new RangeError(`Clip cap geometry index ${v} is outside its ${vertices} vertices; fix the indices` + HELP);
  }
  return { p, index, count };
}

/**
 * Checks that `geometry` is closed: after welding equal positions, every directed edge of a triangle meets exactly one
 * triangle running it the other way. A cap needs a closed solid; an open one has no inside to fill.
 * @throws MargoError `'state'` naming how many edges border one face, or run the same way twice.
 */
export function checkClosed(geometry: MeshGeometry): void {
  const { p, index, count } = triangles(geometry);
  const ids = new Map<string, number>(),
    weld = (v: number) => {
      const key = p[3 * v] + ',' + p[3 * v + 1] + ',' + p[3 * v + 2];
      let id = ids.get(key);
      if (id === undefined) ids.set(key, (id = ids.size));
      return id;
    };
  const edges = new Map<string, number>();
  for (let t = 0; t < count; t++) {
    const a = weld(index(3 * t)),
      b = weld(index(3 * t + 1)),
      c = weld(index(3 * t + 2));
    if (a === b || b === c || c === a) continue;
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const)
      edges.set(u + '>' + v, (edges.get(u + '>' + v) ?? 0) + 1);
  }
  let open = 0,
    doubled = 0;
  for (const [key, n] of edges) {
    if (n > 1) doubled++;
    const [u, v] = key.split('>');
    if ((edges.get(v + '>' + u) ?? 0) !== n) open++;
  }
  if (open || doubled)
    throw new MargoError(
      'state',
      `Clip cap mesh is not a closed solid: ${open} edges border one face and ${doubled} run the same way twice; close the mesh and wind its faces consistently` +
        HELP,
    );
}

/**
 * The area, m^2, of the cross-section `plane` cuts through a closed mesh in world space (`matrix`, column-major 4x4,
 * default identity): the area its cap covers. Holes count negative, so a pipe's section is its ring.
 */
export function sectionArea(geometry: MeshGeometry, plane: ClipPlane, matrix?: ArrayLike<number>): number {
  const [nx, ny, nz, d] = unitPlane(plane),
    { p, index, count } = triangles(geometry),
    m = matrix ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  if (m.length !== 16 || !Array.from(m).every(Number.isFinite))
    throw new RangeError('Invalid clip cap matrix; pass 16 finite numbers, column-major' + HELP);
  const world = (v: number) => {
    const x = p[3 * v]!,
      y = p[3 * v + 1]!,
      z = p[3 * v + 2]!;
    return [
      m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
      m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
      m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
    ];
  };
  let area = 0;
  const cut: number[][] = [];
  for (let t = 0; t < count; t++) {
    const v = [world(index(3 * t)), world(index(3 * t + 1)), world(index(3 * t + 2))],
      s = v.map((q) => nx * q[0]! + ny * q[1]! + nz * q[2]! + d);
    cut.length = 0;
    for (let e = 0; e < 3; e++) {
      const a = s[e]!,
        b = s[(e + 1) % 3]!;
      if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) {
        const k = a / (a - b),
          q = v[e]!,
          r = v[(e + 1) % 3]!;
        cut.push([q[0]! + k * (r[0]! - q[0]!), q[1]! + k * (r[1]! - q[1]!), q[2]! + k * (r[2]! - q[2]!)]);
      }
    }
    if (cut.length !== 2) continue;
    const [a, b] = cut as [number[], number[]],
      // The face's outward normal m; its segment runs along n x m.
      e1 = [v[1]![0]! - v[0]![0]!, v[1]![1]! - v[0]![1]!, v[1]![2]! - v[0]![2]!],
      e2 = [v[2]![0]! - v[0]![0]!, v[2]![1]! - v[0]![1]!, v[2]![2]! - v[0]![2]!],
      mx = e1[1]! * e2[2]! - e1[2]! * e2[1]!,
      my = e1[2]! * e2[0]! - e1[0]! * e2[2]!,
      mz = e1[0]! * e2[1]! - e1[1]! * e2[0]!,
      tx = ny * mz - nz * my,
      ty = nz * mx - nx * mz,
      tz = nx * my - ny * mx,
      forward = (b[0]! - a[0]!) * tx + (b[1]! - a[1]!) * ty + (b[2]! - a[2]!) * tz >= 0,
      [u, w] = forward ? [a, b] : [b, a];
    // Green's theorem on the plane: half of n . (u x w), summed over the oriented boundary.
    area +=
      0.5 *
      (nx * (u[1]! * w[2]! - u[2]! * w[1]!) +
        ny * (u[2]! * w[0]! - u[0]! * w[2]!) +
        nz * (u[0]! * w[1]! - u[1]! * w[0]!));
  }
  return Math.abs(area);
}

// A unit square in the XZ plane facing +Y; each cap scales it and turns +Y onto the cap's outward normal.
const SQUARE: MeshGeometry = {
  positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1],
  normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  uvs: [0, 0, 1, 0, 1, 1, 0, 1],
  indices: [0, 2, 1, 0, 3, 2],
};
const CAP_FIELDS = [
  'stencilWrite',
  'stencilRef',
  'stencilReadMask',
  'stencilWriteMask',
  'stencilFunc',
  'side',
  'clippingPlanes',
] as const;
type Node = Mesh['root'];
const same = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-7);

function planes(value: readonly ClipPlane[] | undefined): number[][] {
  if (value !== undefined && !Array.isArray(value))
    throw new TypeError('Clip cap clip must be an array of [a, b, c, d] planes' + HELP);
  const out = (value ?? []).map((p) => unitPlane(p) as number[]);
  if (out.length > 7) throw new RangeError('Clip cap clip holds at most 7 planes; pass fewer' + HELP);
  return out;
}

/** One capped cut. Remove it to restore the materials it edited. */
export class ClipCap {
  /** The stencil bit this cap counts with. */
  readonly bit: number;
  /** The mesh that counts the cut (no colour, no depth), in the solid's frame. */
  readonly counter: Mesh;
  /** The square on the plane that shows the cap material where the count is odd. */
  readonly cap: Mesh;
  /** The same square again, clearing the bit for the next cap. */
  readonly clear: Mesh;
  /** Half the side of the cap square, metres; undefined follows the camera's `far`. Live. */
  extent?: number;
  private cut: [number, number, number, number];
  private others: number[][];
  private readonly saved: Partial<Record<(typeof CAP_FIELDS)[number], unknown>>;
  private readonly savedPlanes?: number[][];
  private shown = true;
  private removed = false;
  constructor(
    private readonly owner: ClipCaps,
    engine: EngineKernel,
    bit: number,
    order: number,
    readonly mesh: Mesh | undefined,
    readonly material: Material,
    plane: [number, number, number, number],
    clip: number[][],
    geometry: MeshGeometry,
    parent: Node | undefined,
    extent: number | undefined,
  ) {
    this.bit = bit;
    this.cut = plane;
    this.others = clip;
    this.extent = extent;
    if (mesh) this.savedPlanes = mesh.material.clippingPlanes;
    const hidden = {
      shading: 'basic',
      side: 'double',
      colorWrite: false,
      depthWrite: false,
      depthTest: false,
    } as const;
    // The counter: both faces, the depth test off, each fragment inverting the bit.
    this.counter = createMesh(
      engine,
      geometry,
      new Material({
        ...hidden,
        stencilWrite: true,
        stencilRef: bit,
        stencilReadMask: bit,
        stencilWriteMask: bit,
        stencilFunc: 'always',
        stencilFail: 'invert',
        stencilZFail: 'invert',
        stencilZPass: 'invert',
      }),
      { renderOrder: order },
    );
    if (parent) this.counter.root.setParent(parent);
    this.saved = Object.fromEntries(CAP_FIELDS.map((k) => [k, material[k]]));
    Object.assign(material, {
      stencilWrite: true,
      stencilRef: bit,
      stencilReadMask: bit,
      stencilWriteMask: 0,
      stencilFunc: 'equal',
      side: 'double',
    });
    this.cap = createMesh(engine, SQUARE, material, { renderOrder: order + 1 });
    // The clear: the same square, depth test off, zeroing the bit wherever the counter left it set.
    this.clear = createMesh(
      engine,
      SQUARE,
      new Material({
        ...hidden,
        stencilWrite: true,
        stencilRef: 0,
        stencilReadMask: bit,
        stencilWriteMask: bit,
        stencilFunc: 'always',
        stencilFail: 'zero',
        stencilZFail: 'zero',
        stencilZPass: 'zero',
      }),
      { renderOrder: order + 2 },
    );
    this.apply();
  }
  /** The cut, normalised. Assign a new one to move it (live: a flood level rising). */
  get plane(): readonly [number, number, number, number] {
    return this.cut;
  }
  set plane(value: ClipPlane) {
    this.cut = unitPlane(value);
    this.apply();
  }
  /** The other planes that cut the solid and its cap, normalised copies. Live. */
  get clip(): number[][] {
    return this.others.map((p) => [...p]);
  }
  set clip(value: readonly ClipPlane[]) {
    this.others = planes(value);
    this.apply();
  }
  /** Draw the cap (and count it). Live; default true. */
  get visible(): boolean {
    return this.shown;
  }
  set visible(v: boolean) {
    if (typeof v !== 'boolean') throw new TypeError('Clip cap visible must be a boolean' + HELP);
    this.shown = v;
    for (const m of [this.counter, this.cap, this.clear]) m.root.visible = v;
  }
  private apply(): void {
    const plane = this.cut,
      all = [[...plane], ...this.others];
    if (this.mesh) {
      const own = this.savedPlanes!;
      this.mesh.material.clippingPlanes = [...own, ...all.filter((q) => !own.some((o) => same(o, q)))];
    }
    this.counter.material.clippingPlanes = all;
    this.material.clippingPlanes = this.others;
    // +Y of the square onto -n, the side the cut faces (the removed half, where a viewer of the cut stands): the
    // shortest rotation from (0, 1, 0) to (-nx, -ny, -nz), half way round about x when they are opposite.
    const [nx, ny, nz] = plane,
      w = 1 - ny,
      q = w > 1e-9 ? [-nz, 0, nx, w] : [1, 0, 0, 0],
      l = Math.hypot(...q);
    for (const m of [this.cap, this.clear]) m.root.setQuaternion(q.map((v) => v / l));
  }
  /** @internal Puts the squares under the eye's foot on the plane, `extent` (or the camera's far) on a side. */
  place(eye: readonly number[], far: number): void {
    const [nx, ny, nz, d] = this.cut,
      s = nx * eye[0]! + ny * eye[1]! + nz * eye[2]! + d,
      size = this.extent ?? far,
      at: [number, number, number] = [eye[0]! - s * nx, eye[1]! - s * ny, eye[2]! - s * nz];
    for (const m of [this.cap, this.clear]) m.root.setPosition(at).setScale([size, size, size]);
  }
  /** Restore the materials it edited and delete its meshes. Safe to repeat. */
  remove(): void {
    if (this.removed) return;
    this.removed = true;
    if (this.mesh) this.mesh.material.clippingPlanes = this.savedPlanes!;
    Object.assign(this.material, this.saved);
    for (const m of [this.counter, this.clear]) {
      m.destroy();
      m.material.dispose();
    }
    this.cap.destroy();
    this.owner['release'](this);
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.remove();
  }
}

/**
 * Solid caps for clipped meshes: each `add` cuts a closed mesh with a plane and fills the cut with a material, so a
 * cut-away hull shows steel at the cut instead of its hollow inside. Caps draw one after another with one stencil bit,
 * each clearing it behind itself, so any number can be live.
 */
export class ClipCaps implements EnginePlugin {
  readonly name = 'materials:clip-caps';
  /** Caps for `engine`, attaching a `StencilBuffer` to its scene when none is there. */
  static attach(engine: EngineKernel, options: ClipCapsOptions = {}): ClipCaps {
    const caps = new ClipCaps(engine, options);
    engineRuntime(engine).use(caps);
    return caps;
  }
  /** The live caps, in the order added. */
  readonly caps: ClipCap[] = [];
  /** The stencil bit every cap counts with. */
  readonly bit: number;
  private readonly order: number;
  private next = 0;
  private readonly materials = new Set<Material>();
  private stencil?: StencilBuffer;
  private runtime?: Engine;
  private disposed = false;
  constructor(
    private readonly engine: EngineKernel,
    options: ClipCapsOptions = {},
  ) {
    const { bit = 0x80, order = 2000 } = options;
    if (![1, 2, 4, 8, 16, 32, 64, 128].includes(bit))
      throw new RangeError('Invalid clip cap bit; pass one stencil bit, 1, 2, 4 ... 128' + HELP);
    if (!Number.isFinite(order)) throw new RangeError('Invalid clip cap order; pass a finite render order' + HELP);
    this.bit = bit;
    this.order = order;
  }
  /** Binds to the engine; called by engine.use. */
  setup(engine: Engine): void {
    if (this.disposed) throw new MargoError('disposed', 'ClipCaps are disposed; create new ClipCaps' + HELP);
    this.runtime = engine;
  }
  /** Keeps each cap square under the camera before the frame's transforms are read. */
  onPreUpdate(): void {
    const camera = this.engine.camera;
    for (const cap of this.caps) cap.place(camera.position, camera.far);
  }
  /**
   * Cap one cut solid.
   * @throws MargoError `'state'` for an open mesh, a material already in use, or a mesh already capped; RangeError for
   * a bad plane or extent.
   */
  add(options: ClipCapOptions): ClipCap {
    if (this.disposed) throw new MargoError('disposed', 'ClipCaps are disposed; create new ClipCaps' + HELP);
    const { mesh, geometry, extent } = options ?? ({} as ClipCapOptions);
    if (
      (mesh !== undefined && !(mesh?.material instanceof Material)) ||
      (options.material !== undefined && !(options.material instanceof Material))
    )
      throw new TypeError('Clip cap mesh must be a material mesh (createMesh) and material a Material' + HELP);
    const plane = unitPlane(options.plane),
      clip = planes(options.clip);
    if (extent !== undefined && !(Number.isFinite(extent) && extent > 0))
      throw new RangeError('Invalid clip cap extent; pass metres above 0 or leave it out' + HELP);
    checkClosed(geometry);
    const material = options.material ?? new Material({ color: '#8b8e91', metalness: 1, roughness: 0.42 });
    if (this.materials.has(material) || material === mesh?.material)
      throw new MargoError(
        'state',
        'Clip cap material already shows another cap or is the solid’s own; give each cap its own material' + HELP,
      );
    if (mesh && this.caps.some((c) => c.mesh === mesh))
      throw new MargoError('state', 'This mesh already has a cap; give its cap more clip planes instead' + HELP);
    this.ensureStencil();
    const order = this.order + 3 * this.next++,
      parent = options.parent ?? mesh?.root,
      cap = new ClipCap(this, this.engine, this.bit, order, mesh, material, plane, clip, geometry, parent, extent);
    cap.place(this.engine.camera.position, this.engine.camera.far);
    this.materials.add(material);
    this.caps.push(cap);
    return cap;
  }
  private ensureStencil(): void {
    if (engineRuntime(this.engine).plugins.has('materials:stencil-buffer')) return;
    this.stencil = StencilBuffer.attach(this.engine);
  }
  private release(cap: ClipCap): void {
    const i = this.caps.indexOf(cap);
    if (i >= 0) this.caps.splice(i, 1);
    this.materials.delete(cap.material);
  }
  /** Remove every cap and the stencil buffer this attached. Safe to repeat. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cap of [...this.caps]) cap.remove();
    this.stencil?.dispose();
    this.stencil = undefined;
    this.runtime?.sceneOf(this)?.removePlugin(this.name);
    this.runtime = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
