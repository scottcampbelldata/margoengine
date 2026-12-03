/// <reference lib="esnext.disposable" preserve="true" />
import type { EngineKernel } from '@margoengine/core';
import type { Engine, EnginePlugin } from '@margoengine/core/extension';
import { fault } from '../../shared/errors.js';
import type { Water } from './index.js';
import { addSurfaceEffect } from './surface-effects.js';

declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number };
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number };

/** An accepted population in `BubbleSolver.parcelData()` layout. */
export interface SeaBubbleParcelSource {
  /** Rows of x, y, z, radius (metres), represented bubble count, age (s), air mass per bubble (kg). */
  parcelData(): Float64Array;
}

export interface SeaBubbleLightOptions {
  /** The attached water whose refracted view will sample the submerged air. */
  readonly surface: Water;
  /** A detached read of the latest accepted parcels. Advance or restore the source before drawing. */
  readonly source: SeaBubbleParcelSource;
  /** Low X, Y, Z of the bounded volume in the Water coordinates, metres. */
  readonly origin: readonly [number, number, number];
  /** Voxel counts along X, Y and Z, a total of at most 1,048,576 voxels. */
  readonly cells: readonly [number, number, number];
  /** Voxel edge length in metres. */
  readonly spacing: number;
  /** Current translation from source to Water coordinates, metres. Default zero. */
  readonly offset?: () => readonly [number, number, number];
}

const wordsPerParcel = 7;
const attached = new WeakSet<Water>();
const reflection = 'var color=mix(volume,skyColor(reflect(-v,n),rough),reflection)+glint*shade;';

function bubbleShader(code: string, binding: number): string {
  if (!code.includes(reflection))
    throw fault('failed', 'SeaBubbleLight needs the matching Water body shader. Build both from the same package.');
  return code
    .replace(
      'struct Result',
      /* wgsl */ `
struct BubbleGrid { origin:vec3f, spacing:f32, live:vec4f }
@group(0) @binding(${binding}) var<uniform> bubbleGrid:BubbleGrid;
@group(0) @binding(${binding + 1}) var bubbleExtinction:texture_3d<f32>;

// Zhang et al. 2002 use beta(theta)=integral Q(theta,r)*pi*r^2*n(r) dr. In the resolved
// backward angular range the clean geometric reflection term is dSigma/dOmega=r^2 R_F/4.
// Qext=2 includes diffraction, so the normalized phase of this term is R_F/(8*pi).
fn bubbleFresnel(c:f32,relative:f32)->f32 {
 let cos2=1.0-(1.0-c*c)/(relative*relative);
 if(cos2<=0.0){return 1.0;}
 let t=sqrt(cos2);
 let s=(c-relative*t)/max(c+relative*t,1e-6);
 let p=(relative*c-t)/max(relative*c+t,1e-6);
 return 0.5*(s*s+p*p);
}
fn bubblePhase(cosTheta:f32)->f32 {
 return bubbleFresnel(sqrt(clamp(0.5*(1.0-cosTheta),0.0,1.0)),0.75187970)*0.03978873577;
}
fn bubbleVoxel(p:vec3f)->f32 {
 let size=vec3i(textureDimensions(bubbleExtinction));
 let q=clamp((p-bubbleGrid.origin)/bubbleGrid.spacing-0.5,vec3f(0),vec3f(size-1));
 let lo=vec3i(floor(q));let hi=min(lo+1,size-1);let w=fract(q);
 let a=mix(textureLoad(bubbleExtinction,lo,0).x,textureLoad(bubbleExtinction,vec3i(hi.x,lo.y,lo.z),0).x,w.x);
 let b=mix(textureLoad(bubbleExtinction,vec3i(lo.x,hi.y,lo.z),0).x,textureLoad(bubbleExtinction,vec3i(hi.xy,lo.z),0).x,w.x);
 let c=mix(textureLoad(bubbleExtinction,vec3i(lo.xy,hi.z),0).x,textureLoad(bubbleExtinction,vec3i(hi.x,lo.y,hi.z),0).x,w.x);
 let d=mix(textureLoad(bubbleExtinction,vec3i(lo.x,hi.yz),0).x,textureLoad(bubbleExtinction,hi,0).x,w.x);
 return mix(mix(a,b,w.y),mix(c,d,w.y),w.z);
}
fn bubbleRaySpan(p:vec3f,d:vec3f,limit:f32)->vec2f {
 let lo=bubbleGrid.origin;let hi=lo+vec3f(textureDimensions(bubbleExtinction))*bubbleGrid.spacing;
 let parallel=abs(d)<vec3f(1e-7);
 let outside=vec3<bool>(p.x<lo.x||p.x>=hi.x,p.y<lo.y||p.y>=hi.y,p.z<lo.z||p.z>=hi.z);
 if(any(select(vec3<bool>(false),outside,parallel))){return vec2f(0);}
 let rd=1.0/select(d,vec3f(1),parallel);
 let a=(lo-p)*rd;let b=(hi-p)*rd;
 let near=select(min(a,b),vec3f(-1e20),parallel);let far=select(max(a,b),vec3f(1e20),parallel);
 return vec2f(max(0.0,max(near.x,max(near.y,near.z))),min(limit,min(far.x,min(far.y,far.z))));
}
fn bubbleOptics(p:vec3f,n:vec3f,v:vec3f,limit:f32,waterLoss:vec3f,sky:vec3f,sun:vec3f,lightDir:vec3f)->vec4f {
 if(bubbleGrid.live.x==0.0||dot(v,n)<=0.0){return vec4f(0,0,0,1);}
 let viewRay=refract(-v,n,0.75187970);
 if(viewRay.y>=-1e-5){return vec4f(0,0,0,1);}
 let span=bubbleRaySpan(p,viewRay,limit);
 if(span.y<=span.x){return vec4f(0,0,0,1);}
 let lit=lightDir.y>0.0&&dot(lightDir,n)>0.0;
 let down=refract(-lightDir,n,0.75187970);
 let sunT=1.0-bubbleFresnel(clamp(dot(lightDir,n),0.0,1.0),1.33);
 var direct=vec3f(0);
 if(lit){direct=sun*(sunT*bubblePhase(dot(-viewRay,down))*waterShadow(p));}
 // The diffuse irradiance is supplied by Water's sky. The vertical ray represents the refracted sky hemisphere.
 let ambient=sky*bubblePhase(viewRay.y);
 let count=u32(clamp(ceil((span.y-span.x)*2.0/bubbleGrid.spacing),1.0,48.0));
 let ds=(span.y-span.x)/f32(count);
 var opticalDepth=0.0;
 var rad=vec3f(0);
 for(var j=0u;j<waterLoops(count);j++){
  let t=span.x+(f32(j)+0.5)*ds;
  let q=p+t*viewRay;let b=bubbleVoxel(q);
  let tau=min(80.0,b*ds);
  // Exact homogeneous-voxel single scattering on the view path. Sun and sky paths use water absorption;
  // dense plume self-shadow, organic coatings and higher scattering orders are outside this thin-cloud closure.
  let loss=waterLoss*ds+vec3f(tau);
  let source=tau*(ambient*exp(-waterLoss*(p.y-q.y))+direct*exp(-waterLoss*((p.y-q.y)/max(-down.y,0.05))));
  let integral=select(vec3f(1),(vec3f(1)-exp(-loss))/max(loss,vec3f(1e-6)),loss>vec3f(1e-4));
  rad+=source*integral*exp(-waterLoss*(t-0.5*ds)-vec3f(opticalDepth));
  opticalDepth+=tau;
  if(opticalDepth>=80.0){break;}
 }
 return vec4f(rad,exp(-opticalDepth));
}
struct Result`,
    )
    .replace(
      reflection,
      `let bubble=bubbleOptics(i.world,n,v,optical,vec3f(0.38,0.10,0.045)+vec3f(1.4,1.3,1.5)*murk,diffuse,frame.radiance.rgb*frame.sun.w,frame.sun.xyz);
 _=bubble;
 ${reflection}
 color+=(body*(bubble.a-1.0)+bubble.rgb)*(1.0-reflection);`,
    );
}

interface BubbleBinding {
  device: GPUDevice;
  uniform: GPUBuffer;
  texture: GPUTexture;
  cells: readonly [number, number, number];
  resources: readonly GPUBindingResource[];
}

/** Single-scattered light from accepted subsurface air along Water's refracted view rays. */
export class SeaBubbleLight implements EnginePlugin {
  readonly name: string;
  private engine?: Engine;
  private binding?: BubbleBinding;
  private accumulation = new Float64Array(0);
  private upload = new Float32Array(0);
  private readonly uniform = new Float32Array(8);
  private releaseEffect?: () => void;
  private releaseWater?: () => void;
  private disposed = false;

  constructor(readonly options: SeaBubbleLightOptions) {
    if (typeof options?.surface?.onDispose !== 'function' || typeof options?.source?.parcelData !== 'function')
      throw fault('state', 'SeaBubbleLight needs an attached Water and a source with parcelData(). Pass both.');
    if (options.offset !== undefined && typeof options.offset !== 'function')
      throw fault('state', 'SeaBubbleLight needs offset to return a translation in metres. Pass a function.');
    this.name = options.surface.name + ':sea-bubble-light';
  }

  static attach(engine: EngineKernel, options: SeaBubbleLightOptions): SeaBubbleLight {
    const light = new SeaBubbleLight(options);
    engine.use(light);
    return light;
  }

  setup(engine: Engine): void {
    const { surface } = this.options;
    if (this.disposed) throw fault('disposed', 'SeaBubbleLight is disposed. Attach a new light.');
    if (attached.has(surface))
      throw fault('attached', 'This Water already has bubble light. Dispose the previous light first.');
    if (!engine.gpu || !engine.hasPlugin(surface.name))
      throw fault('state', 'SeaBubbleLight needs Water on the same engine. Attach Water first.');
    attached.add(surface);
    this.engine = engine;
    this.releaseWater = surface.onDispose(() => this.dispose());
    this.releaseEffect = addSurfaceEffect(surface, {
      key: 'sea-bubble-light',
      vertex: false,
      count: 2,
      shader: bubbleShader,
      prepare: ({ device }) => this.prepare(device),
    });
  }

  private rasterize(): void {
    const {
      cells: [nx, ny, nz],
      origin,
      spacing,
      source,
    } = this.options;
    const offset = this.options.offset?.() ?? [0, 0, 0];
    if (!Array.isArray(offset) || offset.length !== 3 || !offset.every(Number.isFinite))
      throw fault('state', 'Invalid bubble light translation. Return three finite values in metres from offset().');
    const rows = source.parcelData();
    if (!(rows instanceof Float64Array) || rows.length % wordsPerParcel !== 0)
      throw fault('state', 'Invalid bubble light source. Return BubbleSolver parcelData() rows in a Float64Array.');
    const grid = this.accumulation;
    grid.fill(0);
    const coefficient = (2 * Math.PI) / (spacing * spacing * spacing);
    for (let i = 0; i < rows.length; i += wordsPerParcel) {
      const x = (rows[i]! + offset[0]! - origin[0]) / spacing;
      const y = (rows[i + 1]! + offset[1]! - origin[1]) / spacing;
      const z = (rows[i + 2]! + offset[2]! - origin[2]) / spacing;
      const r = rows[i + 3]!;
      const n = rows[i + 4]!;
      if (!Number.isFinite(x + y + z) || !Number.isFinite(r) || r <= 0 || !Number.isFinite(n) || n < 0)
        throw fault('state', 'Invalid bubble parcel. Use finite positions, positive radii and nonnegative counts.');
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz || n === 0) continue;
      // At the box wall the outside member of the linear kernel collapses to the edge voxel. The eight weights still
      // sum to one, so the integral of the uploaded extinction equals the accepted optical area inside the volume.
      const px = Math.max(0, Math.min(nx - 1, x - 0.5));
      const py = Math.max(0, Math.min(ny - 1, y - 0.5));
      const pz = Math.max(0, Math.min(nz - 1, z - 0.5));
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      const iz = Math.floor(pz);
      const scatter = n * r * r * coefficient;
      for (let dz = 0; dz < 2; dz++)
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const w = (1 - Math.abs(px - ix - dx)) * (1 - Math.abs(py - iy - dy)) * (1 - Math.abs(pz - iz - dz));
            if (w === 0) continue;
            const j = ((iz + dz) * ny + iy + dy) * nx + ix + dx;
            grid[j] = grid[j]! + w * scatter;
          }
    }
    this.upload.set(grid);
    if (this.upload.some((value) => !Number.isFinite(value)))
      throw fault('state', 'Bubble extinction exceeds float32. Increase spacing or reduce the parcel counts.');
    this.uniform.set([...origin, spacing, this.upload.some((value) => value > 0) ? 1 : 0]);
  }

  private prepare(device: GPUDevice): readonly GPUBindingResource[] {
    const { cells, origin, spacing } = this.options;
    const n = cells?.[0] * cells?.[1] * cells?.[2];
    if (
      !Array.isArray(cells) ||
      cells.length !== 3 ||
      !Array.isArray(origin) ||
      origin.length !== 3 ||
      !cells.every((size) => Number.isSafeInteger(size) && size >= 1 && size <= device.limits.maxTextureDimension3D) ||
      n > 1048576 ||
      8 * n > device.limits.maxBufferSize ||
      !(Number.isFinite(spacing) && Math.fround(spacing) > 0 && Number.isFinite(Math.fround(spacing))) ||
      !origin.every((value, axis) => {
        const lo = Math.fround(value);
        const hi = Math.fround(value + cells[axis]! * spacing);
        return Number.isFinite(value) && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
      })
    )
      throw fault(
        'state',
        'Invalid bubble light volume. Pass positive counts and spacing with finite float32 bounds within the device limits.',
      );
    if (this.upload.length !== n) {
      this.upload = new Float32Array(n);
      this.accumulation = new Float64Array(n);
    }
    this.rasterize();
    const previous = this.binding;
    const changed = !previous || previous.device !== device || cells.some((size, i) => size !== previous.cells[i]);
    const binding = changed ? this.allocate(device) : previous;
    try {
      device.queue.writeTexture(
        { texture: binding.texture },
        this.upload,
        { bytesPerRow: cells[0] * Float32Array.BYTES_PER_ELEMENT, rowsPerImage: cells[1] },
        [...cells],
      );
      device.queue.writeBuffer(binding.uniform, 0, this.uniform);
    } catch (error) {
      if (changed) {
        binding.texture.destroy();
        binding.uniform.destroy();
      }
      throw error;
    }
    if (changed) {
      previous?.texture.destroy();
      previous?.uniform.destroy();
      this.binding = binding;
    }
    return binding.resources;
  }

  private allocate(device: GPUDevice): BubbleBinding {
    const cells = this.options.cells;
    const uniform = device.createBuffer({
      size: this.uniform.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    let texture: GPUTexture | undefined;
    try {
      texture = device.createTexture({
        size: [...cells],
        dimension: '3d',
        format: 'r32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      return { device, uniform, texture, cells: [...cells], resources: [{ buffer: uniform }, texture.createView()] };
    } catch (error) {
      texture?.destroy();
      uniform.destroy();
      throw error;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.releaseEffect) attached.delete(this.options.surface);
    this.releaseEffect?.();
    this.releaseWater?.();
    this.releaseEffect = this.releaseWater = undefined;
    this.binding?.texture.destroy();
    this.binding?.uniform.destroy();
    this.binding = undefined;
    this.accumulation = new Float64Array(0);
    this.upload = new Float32Array(0);
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.engine = undefined;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
