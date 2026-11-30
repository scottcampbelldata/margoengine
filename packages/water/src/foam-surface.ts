/// <reference lib="esnext.disposable" preserve="true" />
import type { EngineKernel } from '@margoengine/core';
import type { Engine, EnginePlugin } from '@margoengine/core/extension';
import { fault } from '../../shared/errors.js';
import type { Water } from './index.js';
import { addSurfaceEffect } from './surface-effects.js';
export { SeaBubbleLight, type SeaBubbleLightOptions, type SeaBubbleParcelSource } from './sea-bubble-light.js';

declare const GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number };
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number };

/** The latest accepted coverage of a solver's X-fast, cell-centred surface grid. Coverage is a unitless area fraction. */
export interface SeaFoamGridSource {
  /** Number of cells along X and Z. */
  readonly cells: readonly [number, number];
  /** Outer low-X, low-Z corner in the Water mesh's coordinates, metres. */
  readonly origin: readonly [number, number];
  /** Cell width and depth, metres. */
  readonly spacing: number;
  /** Copies every cell's total foam fraction, in [0, 1], from the latest accepted publication. */
  copyCoverage(out: Float32Array): void;
  /** Copies the active part of those same fractions, from the same accepted publication. Default: no active layer. */
  copyActiveCoverage?(out: Float32Array): void;
  /**
   * Copies the surface flow under the foam, [x, z] m/s per cell (2 per cell, X fast), that stretches its residual foam
   * into streaks along it. Default: the streaks lie along the coverage's own contours, as a wake's lie along its track.
   */
  copyFlow?(out: Float32Array): void;
}

/** What `SeaFoamSurface` needs to light a Water surface with accepted foam. */
export interface SeaFoamSurfaceOptions {
  /** The Water surface on the same engine to light with the accepted foam. */
  readonly surface: Water;
  /** The latest published grid. Advance or restore its simulation before rendering. */
  readonly source: SeaFoamGridSource;
}

const show = 'var shown=foam;if(frame.foam.z>0.0){shown=pow(foam,1.0-0.4*frame.foam.z);}';
const shadow = 'if(foam>0.002||max(glint';
const attached = new WeakSet<Water>();

function foamShader(code: string, binding: number): string {
  if (!code.includes(show) || !code.includes(shadow))
    throw fault('failed', 'SeaFoamSurface needs the matching Water foam shader. Build both from the same package.');
  const map = `
struct SeaFoamGrid { origin:vec2f, spacing:f32, flow:f32 }
@group(0) @binding(${binding}) var<uniform> seaFoamGrid:SeaFoamGrid;
@group(0) @binding(${binding + 1}) var seaFoamMap:texture_2d<f32>;
fn seaFoamCell(i:vec2i,n:vec2i)->vec4f {
 if(any(i<vec2i(0))||any(i>=n)){return vec4f(0);}
 return textureLoad(seaFoamMap,i,0);
}
// A positive, unit-area cubic basis reconstructs the cell averages without ringing, axis-aligned corners or slope
// jumps at texel centres. Zero extension gives the same integrated fraction even at the map boundary.
fn seaFoamWeights(t:f32)->vec4f {
 let u=1.0-t;
 return vec4f(u*u*u,4.0-t*t*(6.0-3.0*t),4.0-u*u*(6.0-3.0*u),t*t*t)/6.0;
}
// The standard normal's distribution (Abramowitz and Stegun 7.1.26 for erf) and its inverse (Acklam's rational
// approximation, central and tail pieces).
fn seaFoamPhi(x:f32)->f32 {
 let z=abs(x)*0.70710678;let t=1.0/(1.0+0.3275911*z);
 let e=1.0-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*exp(-z*z);
 return 0.5*(1.0+sign(x)*e);
}
fn seaFoamProbit(p:f32)->f32 {
 let q=clamp(p,1e-6,1.0-1e-6);
 if(q<0.02425||q>0.97575){
  let r=sqrt(-2.0*log(min(q,1.0-q)));
  let v=(((((-7.784894002e-3*r-3.223964580e-1)*r-2.400758277)*r-2.549732539)*r+4.374664141)*r+2.938163982)/((((7.784695709e-3*r+3.224671290e-1)*r+2.445134137)*r+3.754408661)*r+1.0);
  return select(-v,v,q<0.5);
 }
 let c=q-0.5;let r=c*c;
 return (((((-3.969683028e1*r+2.209460984e2)*r-2.759285104e2)*r+1.383577518e2)*r-3.066479806e1)*r+2.506628277)*c/(((((-5.447609880e1*r+1.615858368e2)*r-1.556989798e2)*r+6.680131188e1)*r-1.328068155e1)*r+1.0);
}
// Residual foam broken into patches and streaks by a threshold on a random field (J. Dupuy and E. Bruneton 2012, eq. 6):
// foam lies where a unit-variance field of five octaves (9, 3.1, 1.07, 0.369 and 0.127 m) is below probit(coverage), so
// the area it covers is the coverage; over a pixel the resolved octaves give the field's mean and the unresolved ones its
// spread, and the pixel's share is Phi((probit(c) - mean) / spread), the cell's coverage again at any distance. The two
// fine octaves fall by 2.9^-0.75 each, a Hurst exponent of 0.75, so a close view's foam edge has a fractal dimension
// near 2 - 0.75 = 1.25, as measured on foam streaks from the air, about 1.23 (V. Raizer, V. Novikov and T. Bocharova
// 1994, doi:10.1007/s00585-994-1229-3); with three octaves a near edge was a smooth contour and full foam a flat sheet
// (KB-FILMS-WAKESTERN1). The octaves are stretched along the flow, or along the coverage's contours, into streaks up to
// four times as long as wide.
fn seaFoamBreakup(xz:vec2f,cover:f32,along:vec2f,stretch:f32,footprint:f32)->f32 {
 if(cover<=0.0){return 0.0;}
 if(cover>=1.0){return 1.0;}
 let across=vec2f(-along.y,along.x);
 let q=vec2f(dot(xz,along)/stretch,dot(xz,across));
 const waves=array<f32,5>(9.0,3.1,1.07,0.369,0.127);
 const weights=array<f32,5>(1.0,0.6,0.35,0.1575,0.0709);
 var mean=0.0;var unresolved=0.0;
 for(var k=0u;k<waterLoops(5u);k++){
  let w=1.0-smoothstep(0.35*waves[k],1.4*waves[k],footprint);
  let weight=weights[k]/(0.2159*1.22977);
  let n=noise(q/waves[k]+vec2f(f32(k)*17.3,f32(k)*5.9)).x*weight;
  mean+=w*n;
  unresolved+=(1.0-w*w)*weight*weight*0.04661;
 }
 let spread=sqrt(unresolved+0.0025);
 return seaFoamPhi((seaFoamProbit(cover)-mean)/spread);
}
fn acceptedSeaFoam(xz:vec2f,footprint:f32)->f32 {
 let n=vec2i(textureDimensions(seaFoamMap));
 let p=(xz-seaFoamGrid.origin)/seaFoamGrid.spacing-0.5;
 if(any(p<=vec2f(-2))||any(p>=vec2f(n)+1.0)){return 0.0;}
 let a=floor(p);let t=p-a;let base=vec2i(a)-1;
 let wx=seaFoamWeights(t.x);let wz=seaFoamWeights(t.y);
 var cover=vec4f(0);
 for(var z=0u;z<waterLoops(4u);z++){
  for(var x=0u;x<waterLoops(4u);x++){
   cover+=wx[x]*wz[z]*seaFoamCell(base+vec2i(i32(x),i32(z)),n);
  }
 }
 if(cover.x<=0.0){return 0.0;}
 let roller=cover.y;
 let trail=max(cover.x-roller,0.0);
 let lace=foamLace(xz,footprint);
 // The streaks' direction: the flow where the grid has one, else along the coverage's contours (across its gradient).
 let c=vec2i(round(p));
 let gradient=vec2f(seaFoamCell(c+vec2i(1,0),n).x-seaFoamCell(c-vec2i(1,0),n).x,seaFoamCell(c+vec2i(0,1),n).x-seaFoamCell(c-vec2i(0,1),n).x);
 let flowing=seaFoamGrid.flow>0.5&&length(cover.zw)>1e-3;
 let along=select(select(vec2f(1,0),normalize(vec2f(-gradient.y,gradient.x)),length(gradient)>1e-4),normalize(cover.zw),flowing);
 let stretch=select(1.0+3.0*smoothstep(0.02,0.3,length(gradient)),1.0+3.0*smoothstep(0.05,0.5,length(cover.zw)),flowing);
 // Active froth keeps its lace; the residual film breaks into patches and streaks that keep its coverage.
 let leading=foamLaceCoverage(roller,lace,0.32);
 let residual=seaFoamBreakup(xz,trail,along,stretch,footprint)*(1.0-leading);
 return clamp(leading+residual,0.0,1.0);
}
`;
  // The solver owns foam history. Only the optical fraction and its shadow test need the latest solve.
  return code
    .replace('struct Result', map + '\nstruct Result')
    .replace(show, show + 'shown=max(shown,acceptedSeaFoam(i.world.xz,footprint));')
    .replace(shadow, 'if(shown>0.002||max(glint');
}

interface FoamBinding {
  device: GPUDevice;
  columns: number;
  rows: number;
  uniform: GPUBuffer;
  texture: GPUTexture;
  resources: GPUBindingResource[];
}

/** Lights Water with the last accepted foam fractions, independently of Water's own foam history. */
export class SeaFoamSurface implements EnginePlugin {
  readonly name: string;
  private engine?: Engine;
  private binding?: FoamBinding;
  private coverage = new Float32Array(0);
  private active = new Float32Array(0);
  private upload = new Float32Array(0);
  private flow = new Float32Array(0);
  private readonly extent = new Float32Array(4);
  private releaseEffect?: () => void;
  private releaseWater?: () => void;
  private disposed = false;

  constructor(readonly options: SeaFoamSurfaceOptions) {
    if (typeof options?.surface?.onDispose !== 'function' || typeof options?.source?.copyCoverage !== 'function')
      throw fault('state', 'SeaFoamSurface needs an attached Water surface and a grid with copyCoverage. Pass both.');
    this.name = options.surface.name + ':sea-foam-surface';
  }

  static attach(engine: EngineKernel, options: SeaFoamSurfaceOptions): SeaFoamSurface {
    const surface = new SeaFoamSurface(options);
    engine.use(surface);
    return surface;
  }

  setup(engine: Engine): void {
    const { surface } = this.options;
    if (this.disposed) throw fault('disposed', 'SeaFoamSurface is disposed. Attach a new foam surface.');
    if (attached.has(surface))
      throw fault('attached', 'This Water already has resolved foam. Dispose the previous SeaFoamSurface first.');
    if (!engine.gpu || !engine.hasPlugin(surface.name))
      throw fault('state', 'SeaFoamSurface needs Water on the same engine. Attach Water before the foam surface.');
    attached.add(surface);
    this.engine = engine;
    this.releaseWater = surface.onDispose(() => this.dispose());
    this.releaseEffect = addSurfaceEffect(surface, {
      key: 'accepted-sea-foam',
      vertex: false,
      count: 2,
      shader: foamShader,
      prepare: ({ device }) => this.prepare(device),
    });
  }

  private prepare(device: GPUDevice): readonly GPUBindingResource[] {
    const { source } = this.options;
    const { cells, origin, spacing } = source;
    const copyActive = source.copyActiveCoverage;
    const copyFlow = source.copyFlow;
    if (copyFlow !== undefined && typeof copyFlow !== 'function')
      throw fault('state', 'SeaFoamSurface needs copyFlow to be a function. Omit it to streak along the coverage.');
    if (copyActive !== undefined && typeof copyActive !== 'function')
      throw fault('state', 'SeaFoamSurface needs copyActiveCoverage to be a function. Omit it for total-only foam.');
    const columns = cells?.[0];
    const rows = cells?.[1];
    if (
      !Array.isArray(cells) ||
      cells.length !== 2 ||
      !Array.isArray(origin) ||
      origin.length !== 2 ||
      !cells.every((n) => Number.isSafeInteger(n) && n >= 1 && n <= device.limits.maxTextureDimension2D) ||
      4 * columns * rows * Float32Array.BYTES_PER_ELEMENT > device.limits.maxBufferSize ||
      !(Math.fround(spacing) > 0 && Number.isFinite(Math.fround(spacing))) ||
      !origin.every((value, axis) => {
        const start = Math.fround(value);
        const end = Math.fround(value + cells[axis]! * spacing);
        return Number.isFinite(start) && Number.isFinite(end) && end > start;
      })
    )
      throw fault(
        'state',
        'Invalid sea foam grid. Pass positive cell counts and finite float32 bounds within device limits.',
      );
    const count = columns * rows;
    if (this.coverage.length !== count) {
      this.coverage = new Float32Array(count);
      this.active = new Float32Array(count);
      this.upload = new Float32Array(4 * count);
      this.flow = new Float32Array(2 * count);
    }
    this.coverage.fill(NaN);
    source.copyCoverage(this.coverage);
    this.active.fill(copyActive ? NaN : 0);
    copyActive?.call(source, this.active);
    this.flow.fill(copyFlow ? NaN : 0);
    copyFlow?.call(source, this.flow);
    for (let i = 0; i < count; i++) {
      const total = this.coverage[i]!;
      const active = this.active[i]!;
      if (!(total >= 0 && total <= 1))
        throw fault('state', 'Invalid sea foam coverage. Fill every cell with an accepted fraction from zero to one.');
      if (!(active >= 0 && active <= total))
        throw fault(
          'state',
          'Invalid active sea foam. Fill every cell with an active fraction at most its total from the same tick.',
        );
      const u = this.flow[2 * i]!,
        w = this.flow[2 * i + 1]!;
      if (!(Number.isFinite(u) && Number.isFinite(w)))
        throw fault('state', 'Invalid sea foam flow. Fill every cell with a finite [x, z] velocity in m/s.');
      this.upload[4 * i] = total;
      this.upload[4 * i + 1] = active;
      this.upload[4 * i + 2] = u;
      this.upload[4 * i + 3] = w;
    }
    this.extent.set([...origin, spacing, copyFlow ? 1 : 0]);

    const previous = this.binding;
    const resize = !previous || previous.device !== device || previous.columns !== columns || previous.rows !== rows;
    const binding = resize ? this.allocate(device, columns, rows) : previous;
    try {
      device.queue.writeTexture(
        { texture: binding.texture },
        this.upload,
        { bytesPerRow: 4 * columns * Float32Array.BYTES_PER_ELEMENT },
        [columns, rows],
      );
      device.queue.writeBuffer(binding.uniform, 0, this.extent);
    } catch (error) {
      if (resize) {
        binding.texture.destroy();
        binding.uniform.destroy();
      }
      throw error;
    }
    if (resize) {
      previous?.texture.destroy();
      previous?.uniform.destroy();
      this.binding = binding;
    }
    return binding.resources;
  }

  private allocate(device: GPUDevice, columns: number, rows: number): FoamBinding {
    const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    let texture: GPUTexture | undefined;
    try {
      texture = device.createTexture({
        size: [columns, rows],
        format: 'rgba32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      return { device, columns, rows, uniform, texture, resources: [{ buffer: uniform }, texture.createView()] };
    } catch (error) {
      uniform.destroy();
      texture?.destroy();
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
    this.coverage = new Float32Array(0);
    this.active = new Float32Array(0);
    this.upload = new Float32Array(0);
    this.flow = new Float32Array(0);
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.engine = undefined;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
