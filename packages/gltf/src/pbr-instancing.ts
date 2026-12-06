import type { GLTFInstancing } from '../../shared/gltf.js';
/// <reference lib="esnext.disposable" preserve="true" />
// @margoengine/gltf/pbr-instancing: PBRInstances, its vertex-stage patch and the EXT_mesh_gpu_instancing reader. The root
// entry only draws what a primitive's `instances` hands it, so apps that never instance do not load this module.
import type { EngineKernel, Mesh } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { composeMatrix } from '@margoengine/math/mat4';
import { meshWorldMatrix } from '@margoengine/math/mesh';
import { instanceLayout, instanceMatrix } from '../../shared/instances.js';
import { baseDevice } from '../../shared/base-device.js';
import { instancedShader } from './instanced-shader.js';
import type { TextureTransform } from './pbr.js';
import type { GLTFAsset } from './asset.js';
declare const GPUBufferUsage: { VERTEX: number; COPY_DST: number; STORAGE: number; COPY_SRC: number };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0];
/**
 * Per-instance data for gltf/pbr primitives (a matrix, a tint and a UV transform per instance):
 * assign one to `primitive.instances` and that primitive draws `count` instances in one instanced draw. Matrices are in the
 * primitive's node space (world = node matrix x instance matrix, as glTF EXT_mesh_gpu_instancing). Each instance also has
 * an RGBA tint (multiplies base colour, like vertex colour) and a UV scale + offset applied to both UV sets before the
 * material's own texture transforms (an atlas region per instance). Setters mark the rows for upload; after writing `data`
 * directly set `needsUpdate = true`. Primitives (also of other models) may share one PBRInstances.
 */
export class PBRInstances {
  /** 24 floats per instance: matrix (column-major), tint, UV scale x/y and offset x/y. */
  readonly data: Float32Array;
  private drawn: number;
  private low = 0;
  private high: number;
  private stale = true;
  private revision = 0;
  private source?: PBRInstances;
  private gpu?: GPUBuffer;
  private device?: GPUDevice;
  // 1 per mirrored row (negative determinant) and how many drawn rows are mirrored, kept per setMatrixAt; a full scan
  // runs only after `count` changes or direct `data` writes (stale).
  private flips?: Uint8Array;
  private flipCount = 0;
  readonly capacity: number;
  constructor(capacity: number) {
    this.capacity = capacity;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1_000_000)
      throw new RangeError('Invalid instance capacity; pass a whole number from 0 up to the capacity');
    this.data = new Float32Array(capacity * 24);
    for (let i = 0; i < capacity; i++) this.data.set(identity, i * 24);
    this.drawn = this.high = capacity;
  }
  /** Instances drawn, the first `count` rows (default and maximum: `capacity`). */
  get count(): number {
    return this.source?.count ?? this.drawn;
  }
  set count(n: number) {
    if (this.source) {
      this.source.count = n;
      return;
    }
    if (!Number.isInteger(n) || n < 0 || n > this.capacity)
      throw new RangeError('Invalid instance count; pass a whole number from 0 up to the capacity');
    this.drawn = n;
    this.stale = true;
  }
  /**
   * Bumped by every row write and by `needsUpdate = true` (shared by projections): a reader of `data`, such as shadows'
   * cascade fit, reads the rows again only when it changes. `count` changes leave it as is.
   */
  get version(): number {
    return this.source ? this.source.revision : this.revision;
  }
  /** Set true after writing `data` directly: every row is uploaded before the next draw. */
  get needsUpdate(): boolean {
    return this.source ? !this.gpu || this.revision !== this.source.revision : this.high > this.low;
  }
  set needsUpdate(v: boolean) {
    if (this.source) {
      this.source.needsUpdate = v;
      return;
    }
    if (v) {
      this.low = 0;
      this.high = this.capacity;
      this.stale = true;
      this.revision++;
    }
  }
  private index(i: number): number {
    if (!Number.isInteger(i) || i < 0 || i >= this.capacity)
      throw new RangeError('Instance index out of range; use an index below the instance count');
    return i * 24;
  }
  private row(i: number, at: number, values: ArrayLike<number>, n: number, min = -Infinity): this {
    if (this.source) {
      this.source.row(i, at, values, n, min);
      return this;
    }
    const o = this.index(i) + at;
    // One test for the row: a NaN or infinite float32 value makes the sum non-finite, and n finite float32 values cannot
    // overflow a double. Values that are not numbers (strings) are rejected for plain arrays; typed arrays hold numbers.
    let sum = 0;
    for (let k = 0; k < n; k++) sum += Math.fround(values[k]);
    if (!Number.isFinite(sum)) throw new RangeError('Invalid instance value: pass finite float32 numbers');
    if (min > -Infinity || !ArrayBuffer.isView(values))
      for (let k = 0; k < n; k++)
        if (typeof values[k] !== 'number' || values[k] < min)
          throw new RangeError('Invalid instance value: pass finite float32 numbers (tints 0 or more)');
    for (let k = 0; k < n; k++) this.data[o + k] = values[k];
    if (i < this.low) this.low = i;
    if (i >= this.high) this.high = i + 1;
    if (at === 0 && !this.stale) {
      const flip = +(this.determinant(o) < 0),
        flips = this.flips!;
      if (i < this.drawn) this.flipCount += flip - flips[i];
      flips[i] = flip;
    }
    this.revision++;
    return this;
  }
  private determinant(o: number): number {
    const d = this.data;
    return (
      d[o] * (d[o + 5] * d[o + 10] - d[o + 6] * d[o + 9]) -
      d[o + 4] * (d[o + 1] * d[o + 10] - d[o + 2] * d[o + 9]) +
      d[o + 8] * (d[o + 1] * d[o + 6] - d[o + 2] * d[o + 5])
    );
  }
  /** Column-major 4x4 (`Matrix4.elements` from @margoengine/math, `camera.matrix` layout); the last row must be 0, 0, 0, 1. */
  setMatrixAt(i: number, m: ArrayLike<number>): this {
    if (m?.length !== 16 || m[3] || m[7] || m[11] || m[15] !== 1)
      throw new TypeError('Invalid instance matrix; pass 16 finite numbers, column-major');
    return this.row(i, 0, m, 16);
  }
  /**
   * Writes `matrices.length / 16` instance matrices (column-major, each with last row 0, 0, 0, 1) from row `start`: the
   * bulk form of `setMatrixAt` for many moving instances, one range check and one upload range for all of them.
   */
  setMatrices(start: number, matrices: ArrayLike<number>): this {
    if (this.source) {
      this.source.setMatrices(start, matrices);
      return this;
    }
    const n = matrices?.length;
    if (!Number.isInteger(n) || n % 16) throw new TypeError('Instance matrices: pass 16 numbers per instance');
    const count = n / 16;
    if (!Number.isInteger(start) || start < 0 || start + count > this.capacity)
      throw new RangeError('Instance index out of range; write rows from 0 to capacity - 1');
    if (!count) return this;
    // One finiteness test for every value, as setMatrixAt does per row; plain arrays are also checked for non-numbers.
    let sum = 0;
    for (let k = 0; k < n; k++) sum += Math.fround(matrices[k]);
    if (!Number.isFinite(sum)) throw new RangeError('Invalid instance value: pass finite float32 numbers');
    const plain = !ArrayBuffer.isView(matrices);
    for (let r = 0; r < count; r++) {
      const m = r * 16;
      if (matrices[m + 3] || matrices[m + 7] || matrices[m + 11] || matrices[m + 15] !== 1)
        throw new TypeError('Invalid instance matrix: pass column-major affine matrices (last row 0, 0, 0, 1)');
      if (plain)
        for (let k = 0; k < 16; k++)
          if (typeof matrices[m + k] !== 'number')
            throw new TypeError('Invalid instance matrix: pass column-major affine matrices (last row 0, 0, 0, 1)');
    }
    const data = this.data,
      flips = this.stale ? undefined : this.flips!;
    for (let r = 0; r < count; r++) {
      const i = start + r,
        o = i * 24,
        m = r * 16;
      for (let k = 0; k < 16; k++) data[o + k] = matrices[m + k];
      if (flips) {
        const flip = +(this.determinant(o) < 0);
        if (i < this.drawn) this.flipCount += flip - flips[i];
        flips[i] = flip;
      }
    }
    if (start < this.low) this.low = start;
    if (start + count > this.high) this.high = start + count;
    this.revision++;
    return this;
  }
  getMatrixAt<T extends { [k: number]: number } = Float32Array>(
    i: number,
    out: T = new Float32Array(16) as unknown as T,
  ): T {
    const o = this.index(i);
    for (let k = 0; k < 16; k++) out[k] = this.data[o + k];
    return out;
  }
  /** Linear RGB or RGBA (0 or more; 1 = unchanged), multiplied into the base colour like a vertex colour. */
  setColorAt(i: number, color: ArrayLike<number>): this {
    if (color?.length !== 3 && color?.length !== 4)
      throw new TypeError('Invalid instance color; pass finite RGB or RGBA numbers');
    return this.row(i, 16, color.length === 3 ? [color[0], color[1], color[2], 1] : color, 4, 0);
  }
  /** UV offset and scale (an `packAtlas` region); rotation is not supported per instance. `null` restores the identity. */
  setUVTransformAt(i: number, t: TextureTransform | null): this {
    const offset = t?.offset ?? [0, 0],
      scale = t?.scale ?? [1, 1];
    if (t?.rotation || offset.length !== 2 || scale.length !== 2)
      throw new TypeError('Invalid instance UV transform; pass finite offset and scale numbers');
    return this.row(i, 20, [scale[0], scale[1], offset[0], offset[1]], 4);
  }
  /** True when some drawn instance has a negative determinant (mirrored); such primitives draw without face culling. */
  get mirrored(): boolean {
    if (this.source) return this.source.mirrored;
    this.scan();
    return this.flipCount > 0;
  }
  /** @internal The vertex buffer for `device` with pending rows uploaded (gltf\/pbr, shadows and staging call it before drawing). */
  upload(device: GPUDevice): GPUBuffer {
    if (this.source && this.revision !== this.source.revision) {
      this.low = 0;
      this.high = this.capacity;
    }
    // Keyed by the base device: a light probe capture draws through a stand-in of the same device, and a new buffer
    // there destroyed the one the frame's encoded draws still use ("used in submit while destroyed").
    const base = baseDevice(device);
    if (this.device !== base || !this.gpu) {
      this.gpu?.destroy();
      this.gpu = device.createBuffer({
        size: this.data.byteLength,
        // Storage: a GPU culler reads the rows (@margoengine/culling/models). Copy source: TAA keeps last frame's rows
        // for instance motion vectors (@margoengine/taa).
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      this.device = base;
      this.low = 0;
      this.high = this.capacity;
    }
    if (this.high > this.low) {
      device.queue.writeBuffer(
        this.gpu,
        this.low * 96,
        this.data as Float32Array<ArrayBuffer>,
        this.low * 24,
        (this.high - this.low) * 24,
      );
      this.low = this.capacity;
      this.high = 0;
      if (this.source) this.revision = this.source.revision;
    }
    if (!this.source) this.scan();
    return this.gpu;
  }
  /** @internal Shares live CPU rows and draw state, but owns an independently disposable GPU buffer. */
  createProjection(): PBRInstances {
    const source = this.source ?? this;
    return Object.assign(Object.create(PBRInstances.prototype) as PBRInstances, {
      data: source.data,
      capacity: source.capacity,
      source,
      revision: -1,
      low: 0,
      high: source.capacity,
    });
  }
  private scan(): void {
    if (!this.stale) return;
    const flips = (this.flips ??= new Uint8Array(this.capacity));
    this.stale = false;
    this.flipCount = 0;
    for (let i = 0; i < this.capacity; i++) {
      flips[i] = +(this.determinant(i * 24) < 0);
      if (i < this.drawn) this.flipCount += flips[i];
    }
  }
  /** Frees the GPU buffer; the next draw uploads everything again. */
  dispose(): void {
    this.gpu?.destroy();
    this.gpu = this.device = undefined;
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
  /** @internal gltf\/pbr's instance vertex buffer layout (slot 1). */
  get layout(): GPUVertexBufferLayout {
    return instanceLayout as GPUVertexBufferLayout;
  }
  /** @internal gltf\/pbr's PBR shader with the instanced vertex stage. */
  shader(code: string): string {
    return instancedShader(code);
  }
  /** @internal Grows `out` (min xyz, max xyz) by the box of `vertices` (80-byte PBR) under each drawn instance's world matrix. */
  bounds(node: ArrayLike<number>, vertices: Float32Array, out: Float32Array): void {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity],
      m = new Float32Array(16);
    for (let i = 0; i < vertices.length; i += 20)
      for (let r = 0; r < 3; r++) {
        box[r] = Math.min(box[r], vertices[i + r]);
        box[r + 3] = Math.max(box[r + 3], vertices[i + r]);
      }
    // The eight corners of the local box under each instance's world matrix.
    for (let k = 0; k < this.count; k++) {
      instanceMatrix(node, this.data, k, m);
      for (let c = 0; c < 8; c++)
        for (let r = 0; r < 3; r++) {
          const v =
            m[r] * box[c & 1 ? 3 : 0] + m[4 + r] * box[c & 2 ? 4 : 1] + m[8 + r] * box[c & 4 ? 5 : 2] + m[12 + r];
          out[r] = Math.min(out[r], v);
          out[r + 3] = Math.max(out[r + 3], v);
        }
    }
  }
}
/**
 * The EXT_mesh_gpu_instancing reader: pass it as `decoders: {instancing}` to loadGLTF, parseGLTFAsync, parseGLTF or the
 * worker loaders, and each node carrying the extension draws its mesh once per instance through a PBRInstances. Without it
 * a glTF that requires the extension is rejected and one that only uses it draws each mesh once at its node (the spec's
 * fallback).
 */
export const instancing = {
  /** TRANSLATION/ROTATION/SCALE accessors as node-space instance matrices (T*R*S). */
  read(asset: GLTFAsset, ext: GLTFInstancing): PBRInstances {
    const a = ext?.attributes ?? {},
      read = (key: string, type: string) => (a[key] === undefined ? null : asset.accessor(a[key], type));
    const t = read('TRANSLATION', 'VEC3'),
      r = read('ROTATION', 'VEC4'),
      s = read('SCALE', 'VEC3'),
      n = t ? t.length / 3 : r ? r.length / 4 : s ? s.length / 3 : 0;
    if (!n || (t && t.length !== n * 3) || (r && r.length !== n * 4) || (s && s.length !== n * 3))
      throw new TypeError(
        'Invalid EXT_mesh_gpu_instancing attributes; the file is not valid glTF 2.0, re-export it and check it with the glTF Validator',
      );
    // 96 bytes per instance (per node) count toward the decoded budget (4x maxDownloadBytes) before allocating: a
    // 12-byte TRANSLATION per instance would otherwise expand 8x past it, once for every node that uses the accessors.
    asset.reserveDecodedBytes(n * 96);
    const out = new PBRInstances(n),
      q = [0, 0, 0, 1];
    for (let i = 0; i < n; i++) {
      if (r) {
        const l = Math.hypot(r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]);
        if (!l) throw new RangeError('Zero instance rotation; use a unit quaternion, not [0, 0, 0, 0]');
        for (let k = 0; k < 4; k++) q[k] = r[i * 4 + k] / l;
      }
      composeMatrix(
        t?.subarray(i * 3) ?? [0, 0, 0],
        q,
        s?.subarray(i * 3) ?? [1, 1, 1],
        out.data.subarray(i * 24, i * 24 + 16),
      );
    }
    return out;
  },
};
export { instancedShader };

/**
 * A mesh with each of its instances' copies as one triangle list in the instances' space: positions xyz through each
 * column-major 4 x 4 of `instances` (16 floats an instance, as EXT_mesh_gpu_instancing reads them and modelLightmapMeshes
 * gives them), indices offset by a copy's vertices. Without instances, the mesh's own arrays copied. For what needs a
 * model's triangles on the CPU: a walker's floors and walls, a light bake's occluders, a camera check.
 * @throws RangeError when the positions, indices or instances are not whole vectors, triangles and matrices.
 * @example
 * const { positions, indices } = expandInstances([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1]);
 * console.log(positions[0], indices.length); // 5 3
 */
export function expandInstances(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  instances?: ArrayLike<number> | null,
): { positions: Float32Array; indices: Uint32Array } {
  if (positions.length % 3 || indices.length % 3 || (instances && instances.length % 16))
    throw new RangeError('expandInstances needs xyz positions, whole triangles and 16 floats an instance');
  if (!instances || !instances.length)
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  const count = instances.length / 16,
    n = positions.length / 3,
    out = new Float32Array(positions.length * count),
    tris = new Uint32Array(indices.length * count);
  for (let k = 0; k < count; k++) {
    const m = k * 16;
    for (let v = 0; v < positions.length; v += 3) {
      const x = positions[v],
        y = positions[v + 1],
        z = positions[v + 2],
        o = k * positions.length + v;
      for (let r = 0; r < 3; r++)
        out[o + r] = instances[m + r] * x + instances[m + 4 + r] * y + instances[m + 8 + r] * z + instances[m + 12 + r];
    }
    for (let t = 0; t < indices.length; t++) tris[k * indices.length + t] = indices[t] + k * n;
  }
  return { positions: out, indices: tris };
}

/** One instance of an instanced glTF node, as {@link hideInstances} asks about it. */
export interface InstanceSite {
  /** The node's name, `''` when it has none. */
  readonly node: string;
  /** The instance's row in its node's `PBRInstances`. */
  readonly index: number;
  /** Where the instance's origin stands in world space: the node's world matrix times the instance's translation. */
  readonly position: readonly [number, number, number];
}
/** A world-space box: instances whose origin lies inside it (bounds included). */
export interface InstanceRegion {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}
/** What {@link hideInstances} hid; `restore()` shows them again. */
export interface HiddenInstances {
  /** Instances hidden. */
  readonly count: number;
  /** Puts every hidden instance's own matrix back. Repeatable. */
  restore(): void;
  [Symbol.dispose](): void;
}

/**
 * Hides single instances of a loaded model's instanced nodes (EXT_mesh_gpu_instancing, read with `instancing`): every
 * instance `hide` picks, a predicate of its node, row and world position or a world-space box round its origin, keeps its
 * row and index but draws, shadows and bounds as a point at its origin (its matrix scaled to zero), so a gallery's roof can
 * stand where some of a line's masts were. The other instances, and the model's draw calls, are untouched. Read at the
 * call: move the model first. `restore()` writes the instances' matrices back.
 * @throws TypeError when `hide` is neither a function nor a box.
 * @example
 * const masts = hideInstances(engine, line, ({ node, position }) => /mast/.test(node) && position[2] > 100 && position[2] < 160);
 * console.log(masts.count); // instances hidden
 * masts.restore();
 */
export function hideInstances(
  engine: EngineKernel,
  model: { readonly primitives: readonly { readonly node: Mesh; readonly instances?: PBRInstances }[] },
  hide: ((site: InstanceSite) => boolean) | InstanceRegion,
): HiddenInstances {
  const test =
    typeof hide === 'function'
      ? hide
      : hide && Array.isArray(hide.min) && Array.isArray(hide.max) && hide.min.length === 3 && hide.max.length === 3
        ? ({ position: p }: InstanceSite) => p.every((v, k) => v >= hide.min[k] && v <= hide.max[k])
        : null;
  if (!test) throw new TypeError('hideInstances needs a predicate of an instance or a box { min, max } in world space');
  if (!model || !Array.isArray(model.primitives))
    throw new TypeError('hideInstances needs a model loaded by loadGLTF with decoders: { instancing }');
  // The transforms as they stand now (a model moved since the last frame).
  engineRuntime(engine).store.tick(false);
  const kept = new Map<PBRInstances, Map<number, Float32Array>>(),
    rows = new Set<Float32Array>(),
    world = new Float32Array(16);
  for (const primitive of model.primitives) {
    const instances = primitive.instances;
    // Primitives of one node, and projections, share their rows: each row is decided once.
    if (!(instances instanceof PBRInstances) || rows.has(instances.data)) continue;
    rows.add(instances.data);
    const node = meshWorldMatrix(engine, primitive.node);
    if (!node) continue; // a hidden node draws none of its instances anyway
    const name = (primitive.node as { name?: string }).name ?? '';
    for (let i = 0; i < instances.capacity; i++) {
      instanceMatrix(node, instances.data, i, world);
      if (!test({ node: name, index: i, position: [world[12], world[13], world[14]] })) continue;
      const own = instances.getMatrixAt(i);
      const point = new Float32Array(16);
      point.set(own.subarray(12, 16), 12);
      instances.setMatrixAt(i, point);
      let saved = kept.get(instances);
      if (!saved) kept.set(instances, (saved = new Map()));
      saved.set(i, own);
    }
  }
  let count = 0;
  for (const saved of kept.values()) count += saved.size;
  const restore = () => {
    for (const [instances, saved] of kept) for (const [i, own] of saved) instances.setMatrixAt(i, own);
    kept.clear();
  };
  return { count, restore, [Symbol.dispose]: restore };
}
