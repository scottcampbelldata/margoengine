/// <reference lib="esnext.disposable" preserve="true" />
import type { EngineKernel } from '@margoengine/core';
import { engineRuntime, type Engine, type EnginePlugin } from '@margoengine/core/extension';
import { composeMatrix } from '@margoengine/math/mat4';
import { fault } from '../../shared/errors.js';
import type { Water } from './index.js';
import type { QueryState } from './query-state.js';
import { addSurfaceEffect, surfaceExclusions } from './surface-effects.js';

declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number };
type Vec3 = readonly [number, number, number];
type Rotation = readonly [number, number, number, number];

/** Local half-space nx*x + ny*y + nz*z <= offset. The origin remains strictly inside. */
export type WaterExclusionPlane = readonly [number, number, number, number];

/** A bounded local box, optionally trimmed by planes and then moved as one rigid volume. */
export interface WaterExclusionVolume {
  /** Box half-extents in XYZ metres. Each is positive and at most 100,000 m. */
  halfSize: Vec3;
  /** Up to twelve local cutting planes. The default is an untrimmed box. */
  planes?: readonly WaterExclusionPlane[];
  /** Centre in world metres, within ±10,000,000 on each axis. Default [0, 0, 0]. */
  position?: Vec3;
  /** XYZW quaternion, normalized on input. Default [0, 0, 0, 1]. */
  rotation?: Rotation;
}

export interface WaterExclusionOptions {
  /** Water on the same engine and scene as this effect. */
  surface: Water;
  /** One to eight volumes. Geometry is copied and setPose moves individual volumes. */
  volumes: readonly WaterExclusionVolume[];
}

const maxVolumes = 8;
const maxPlanes = 12;
const rows = 4 + maxPlanes;
const zero: Vec3 = [0, 0, 0];
const identity: Rotation = [0, 0, 0, 1];
const unit: Vec3 = [1, 1, 1];
const finite = (value: number) => typeof value === 'number' && Number.isFinite(Math.fround(value));
const words = (value: readonly number[] | undefined, count: number) =>
  Array.isArray(value) && value.length === count && Array.from(value).every(finite);
const viewAnchor = 'let v=normalize(frame.eye.xyz-i.world);';

const shader = (group: number, binding: number) => /* wgsl */ `
@group(${group}) @binding(${binding}) var<uniform> waterDryVolumes:array<vec4f,${1 + maxVolumes * rows}>;
fn waterExcluded(world:vec3f)->bool {
 for(var i=0u;i<u32(waterDryVolumes[0].x);i++){
  let k=1u+i*${rows}u;let origin=waterDryVolumes[k];let p=world-origin.xyz;
  let x=waterDryVolumes[k+1u];let y=waterDryVolumes[k+2u];let z=waterDryVolumes[k+3u];
  let local=vec3f(dot(p,x.xyz),dot(p,y.xyz),dot(p,z.xyz));
  if(any(abs(local)>vec3f(x.w,y.w,z.w))){continue;}
  var inside=true;
  for(var j=0u;j<u32(origin.w);j++){
   let plane=waterDryVolumes[k+4u+j];
   if(dot(local,plane.xyz)>plane.w){inside=false;break;}
  }
  if(inside){return true;}
 }
 return false;
}
`;

const volumeOffset = (index: number) => (1 + index * rows) * 4;

function packVolume(values: Float32Array, offset: number, volume: WaterExclusionVolume): void {
  const size = volume?.halfSize;
  if (!words(size, 3) || !size.every((v) => Math.fround(v) > 0 && v <= 100_000))
    throw fault(
      'unsupported',
      'Invalid water exclusion size; give three positive half-extents up to 100,000 m.',
      'ocean',
    );
  const planes = volume.planes;
  if (planes !== undefined && (!Array.isArray(planes) || planes.length > maxPlanes))
    throw fault('unsupported', 'Invalid water exclusion planes; use up to twelve local cutting planes.', 'ocean');
  values[offset + 3] = planes?.length ?? 0;
  for (let i = 0; i < 3; i++) values[offset + 7 + i * 4] = size[i];
  for (let i = 0; i < (planes?.length ?? 0); i++) {
    const plane = planes![i];
    if (!words(plane, 4))
      throw fault(
        'unsupported',
        'Invalid water exclusion plane; supply three finite normal components and an offset.',
        'ocean',
      );
    const length = Math.hypot(plane[0], plane[1], plane[2]);
    const distance = Math.fround(plane[3] / length);
    if (!(distance > 0 && Number.isFinite(distance)))
      throw fault(
        'unsupported',
        'Give each exclusion plane a nonzero normal and a positive offset around its local centre.',
        'ocean',
      );
    values.set([plane[0] / length, plane[1] / length, plane[2] / length, distance], offset + 16 + 4 * i);
  }
}

function containsPoint(values: Float32Array, point: ArrayLike<number>): boolean {
  for (let i = 0; i < values[0]; i++) {
    const k = volumeOffset(i);
    const x = Math.fround(point[0]) - values[k];
    const y = Math.fround(point[1]) - values[k + 1];
    const z = Math.fround(point[2]) - values[k + 2];
    const a = x * values[k + 4] + y * values[k + 5] + z * values[k + 6];
    const b = x * values[k + 8] + y * values[k + 9] + z * values[k + 10];
    const c = x * values[k + 12] + y * values[k + 13] + z * values[k + 14];
    if (Math.abs(a) > values[k + 7] || Math.abs(b) > values[k + 11] || Math.abs(c) > values[k + 15]) continue;
    let inside = true;
    for (let j = 0; j < values[k + 3]; j++) {
      const p = k + 16 + j * 4;
      if (a * values[p] + b * values[p + 1] + c * values[p + 2] > values[p + 3]) {
        inside = false;
        break;
      }
    }
    if (inside) return true;
  }
  return false;
}

/** Keeps authored dry cavities in the drawn water, including when the object translates and rolls. */
export class WaterExclusions implements EnginePlugin {
  readonly name: string;
  private readonly surface: Water;
  private readonly values = new Float32Array((1 + maxVolumes * rows) * 4);
  private readonly matrix = new Float32Array(16);
  private engine?: Engine;
  private releaseEffect?: () => void;
  private releaseSurface?: () => void;
  private binding?: { device: GPUDevice; resource: GPUBufferBinding };
  private submitted?: QueryState['excludes'];
  private dirty = true;
  private disposed = false;

  constructor(options: WaterExclusionOptions) {
    if (typeof options?.surface?.onDispose !== 'function')
      throw fault('state', 'WaterExclusions needs a Water surface; pass the Water to keep dry volumes in.');
    if (!Array.isArray(options.volumes) || options.volumes.length < 1 || options.volumes.length > maxVolumes)
      throw fault('unsupported', 'Give WaterExclusions one to eight bounded interior volumes.', 'ocean');
    this.surface = options.surface;
    this.name = this.surface.name + ':exclusions';
    this.values[0] = options.volumes.length;
    for (let i = 0; i < options.volumes.length; i++) {
      const volume = options.volumes[i];
      packVolume(this.values, volumeOffset(i), volume);
      this.setPose(i, volume.position ?? zero, volume.rotation ?? identity);
    }
  }

  static attach(engine: Engine | EngineKernel, options: WaterExclusionOptions): WaterExclusions {
    const effect = new WaterExclusions(options);
    const runtime = engineRuntime(engine);
    const scene = runtime.sceneOf(effect.surface);
    if (!scene) throw fault('state', 'WaterExclusions needs Water on the same engine; attach Water first.');
    runtime.use(effect, scene);
    return effect;
  }

  /** Replaces one pose in world space. Update it at the same time as the hull's render transform. */
  setPose(index: number, position: Vec3, rotation: Rotation = identity): this {
    this.alive();
    if (!Number.isInteger(index) || index < 0 || index >= this.values[0])
      throw fault(
        'unsupported',
        'Invalid water exclusion index; pass the zero-based index of an authored volume.',
        'ocean',
      );
    if (!words(position, 3) || position.some((v) => Math.abs(v) > 1e7))
      throw fault(
        'unsupported',
        'Invalid water exclusion centre; supply XYZ metres in the range −10,000,000 to 10,000,000.',
        'ocean',
      );
    if (!words(rotation, 4))
      throw fault('unsupported', 'Invalid water exclusion rotation; supply a finite XYZW quaternion.', 'ocean');
    const [x, y, z, w] = rotation;
    const length = Math.hypot(x, y, z, w);
    if (length === 0)
      throw fault('unsupported', 'Water exclusion rotation is zero; supply a nonzero XYZW quaternion.', 'ocean');
    const k = volumeOffset(index);
    const matrix = composeMatrix(position, [x / length, y / length, z / length, w / length], unit, this.matrix);
    this.values.set(matrix.subarray(12, 15), k);
    for (let axis = 0; axis < 3; axis++) {
      const start = axis * 4;
      this.values.set(matrix.subarray(start, start + 3), k + start + 4);
    }
    this.dirty = true;
    return this;
  }

  /** True inside the union of the authored volumes, including their boundary. */
  contains(point: ArrayLike<number>): boolean {
    this.alive();
    if (point?.length !== 3 || !finite(point[0]) || !finite(point[1]) || !finite(point[2]))
      throw fault(
        'unsupported',
        'Invalid water exclusion query; supply three finite world coordinates in metres.',
        'ocean',
      );
    return containsPoint(this.values, point);
  }

  setup(engine: Engine): void {
    this.alive();
    if (surfaceExclusions.has(this.surface))
      throw fault('attached', 'This Water already has exclusions; dispose the previous WaterExclusions first.');
    const scene = engine.sceneOf(this.surface);
    if (!engine.gpu || !scene || engine.sceneOf(this) !== scene)
      throw fault('state', 'WaterExclusions needs Water in the same scene; attach it to the Water surface’s engine.');
    this.engine = engine;
    surfaceExclusions.set(this.surface, {
      shader,
      resource: () => this.resource(),
      contains: (point) => this.contains(point),
      submitted: () => this.submitted,
    });
    this.releaseSurface = this.surface.onDispose(() => this.dispose());
    this.releaseEffect = addSurfaceEffect(this.surface, {
      key: 'dry-volumes',
      vertex: false,
      count: 1,
      shader: (code, binding) => {
        if (!code.includes(viewAnchor) || !code.includes('struct Result'))
          throw fault(
            'unsupported',
            'Water exclusions need the Water fragment view anchor; update the Water shader integration.',
            'ocean',
          );
        // This anchor follows the last derivative evaluation. The same fragment runs for colour and SSR captures.
        return code
          .replace('struct Result', () => shader(0, binding) + '\nstruct Result')
          .replace(viewAnchor, 'if(waterExcluded(i.world)){discard;}\n ' + viewAnchor);
      },
      prepare: ({ device }) => [this.prepare(device)],
    });
  }

  private prepare(device: GPUDevice): GPUBufferBinding {
    if (device !== this.engine?.gpu)
      throw fault('state', 'WaterExclusions must use the Water surface device; attach both to the same engine.');
    if (this.binding?.device !== device) {
      const buffer = device.createBuffer({
        size: this.values.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.binding?.resource.buffer.destroy();
      this.binding = { device, resource: { buffer } };
      this.dirty = true;
    }
    if (this.dirty) {
      // Capture the same values written to the buffer. Old WaveQuery snapshots keep their own committed poses.
      const values = this.values.slice();
      device.queue.writeBuffer(this.binding.resource.buffer, 0, values);
      this.submitted = (point) => containsPoint(values, point);
      this.dirty = false;
    }
    return this.binding.resource;
  }

  private resource(): GPUBufferBinding {
    if (!this.binding)
      throw fault('state', 'Water exclusions have no submitted buffer; render their Water before capturing it.');
    return this.binding.resource;
  }

  private alive(): void {
    if (this.disposed) throw fault('disposed', 'WaterExclusions is disposed; attach a new exclusion effect.');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.releaseEffect) surfaceExclusions.delete(this.surface);
    this.releaseEffect?.();
    this.releaseSurface?.();
    this.binding?.resource.buffer.destroy();
    this.binding = undefined;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.engine = undefined;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
