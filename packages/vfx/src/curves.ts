import { MargoError } from '@margoengine/math/errors';
import type { VFXCurves, VFXFeatures } from './base.js';

declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number };

/** Most samples in a size or alpha curve (`curves.size`, `curves.alpha`). */
export const MAX_CURVE_SAMPLES = 32;
/** Most stops in a colour gradient (`curves.color`). */
export const MAX_GRADIENT_STOPS = 8;

const declarations = /* wgsl */ `
struct Curves {counts:vec4u,values:array<vec4f,33>}
@group(0) @binding(7) var<uniform> curves:Curves;
fn sampleCurve(base:u32,n:u32,t:f32)->f32 {
  if(n<2u){return 1.0;}
  let w=curves.values[32u].x;let x=pow(clamp(t,0.0,1.0),1.0/select(1.0,w,w>0.0))*f32(n-1u);let i=min(u32(x),n-2u);let j=i+1u;
  return mix(curves.values[base+i/4u][i%4u],curves.values[base+j/4u][j%4u],x-f32(i));
}
fn sampleGradient(n:u32,t:f32)->vec3f {
  if(n<2u){return vec3f(1);}
  var c=curves.values[16u].rgb;
  for(var k=1u;k<n;k++){let a=curves.values[15u+k];let b=curves.values[16u+k];if(t>=a.w){c=mix(a.rgb,b.rgb,clamp((t-a.w)/max(b.w-a.w,1e-6),0.0,1.0));}}
  return c;
}
`;

const size = 'let p=Particle(particles[at],particles[at+1],particles[cold],particles[cold+1]);',
  output = 'o.color=vec4f(p.color.rgb,p.color.a*clamp(p.positionLife.w/p.rotation.z,0.0,1.0)/(grow*grow));';

function once(code: string, from: string, to: string): string {
  if (code.split(from).length !== 2)
    throw new MargoError(
      'unsupported',
      'VFX curves need the billboard shader they were written for; update the curve edits',
    );
  return code.replace(from, to);
}

// `sizeRange`: sizes of a turbulent plume's billows. Its edge is a fractal surface of dimension D = 2.36 (K. R.
// Sreenivasan and C. Meneveau, "The fractal facets of turbulence", J. Fluid Mech. 173, 1986), so the puffs' sizes s on
// [a, 1] are drawn by count as s^(2 - D): s = (a^e + u (1 - a^e))^(1 / e), e = 3 - D = 0.64 (1 / e = 1.5625), u a turn
// of the puff's own random number (13 turns of its birth angle; `survive` reads 7). They are scaled by 1 / sqrt(<s^2>)
// so the mean puff area, and with the count the column's cover, stays what one size gave, and a puff's optical depth
// goes as its size (one soot density in every puff, the light crossing a puff is its depth) over <s^3> of the scaled
// sizes, so the column's mean optical depth over its cover stays too. Written to curves.values[32].yzw: a^e, the scale
// and the depth factor; a = 1 writes 1, 1, 1, which the shader skips.
const SPREAD_E = 0.64;
/** [a^e, 1 / sqrt(<s^2>), 1 / <s'^3>] for smallest size `a`, the moments of the count law on [a, 1]. */
export function sizeSpread(a: number): [number, number, number] {
  if (a >= 1) return [1, 1, 1];
  const ae = a ** SPREAD_E,
    moment = (k: number) => ((SPREAD_E / (k + SPREAD_E)) * (1 - a ** (k + SPREAD_E))) / (1 - ae),
    scale = 1 / Math.sqrt(moment(2));
  return [ae, scale, 1 / (scale ** 3 * moment(3))];
}

const range = (value: unknown, name: string, min: number, max: number): void => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new RangeError(`VFX curves ${name} must be a number from ${min} to ${max}; pass a finite value in range`);
};

/** A curve: 2 to 32 numbers from 0 to 1, evenly spaced over the particle's life. */
function checkCurve(curve: unknown, name: string): void {
  if (!Array.isArray(curve) || curve.length < 2 || curve.length > MAX_CURVE_SAMPLES)
    throw new TypeError(`VFX curves ${name} needs 2 to ${MAX_CURVE_SAMPLES} samples; pass an array like [0, 1, 0.5]`);
  curve.forEach((v, i) => range(v, `${name}[${i}]`, 0, 1));
}

/**
 * The `curves` feature: size, opacity, colour and the share still drawn (`survive`) over each particle's life. Pass it as `{curves}` to `VFX` from
 * `@margoengine/vfx/base`; the root `VFX` has it. Which of the four curves are set is read at attach; their values
 * can change every frame.
 */
export const curves: NonNullable<VFXFeatures['curves']> = {
  validate(c: VFXCurves): void {
    if (!c || typeof c !== 'object')
      throw new TypeError('VFX curves must be an object with size, alpha or color; pass e.g. {size: [0, 1, 0]}');
    if (c.size !== undefined) checkCurve(c.size, 'size');
    if (c.alpha !== undefined) checkCurve(c.alpha, 'alpha');
    if (c.survive !== undefined) checkCurve(c.survive, 'survive');
    if (c.spacing !== undefined) range(c.spacing, 'spacing', 1, 8);
    if (c.sizeRange !== undefined) range(c.sizeRange, 'sizeRange', 1 / 64, 1);
    if (c.color !== undefined) {
      if (!Array.isArray(c.color) || c.color.length < 2 || c.color.length > MAX_GRADIENT_STOPS)
        throw new TypeError(
          `VFX curves color needs 2 to ${MAX_GRADIENT_STOPS} stops; pass [{at: 0, color: [1, 1, 1]}, {at: 1, color: [1, 0, 0]}]`,
        );
      let last = -1;
      c.color.forEach((stop, i) => {
        if (!stop || !Array.isArray(stop.color) || stop.color.length !== 3)
          throw new TypeError(`VFX curves color[${i}] needs {at, color: [r, g, b]}; pass three linear channels`);
        range(stop.at, `color[${i}].at`, 0, 1);
        (stop.color as readonly number[]).forEach((v, k) => range(v, `color[${i}].color[${k}]`, 0, 16));
        if (stop.at < last)
          throw new RangeError(`VFX curves color stops must ascend by "at"; move color[${i}] after color[${i - 1}]`);
        last = stop.at;
      });
    }
  },
  patch(billboard: string, c: VFXCurves): string {
    let code = billboard.replace('struct Out', declarations + 'struct Out');
    code = once(
      code,
      size,
      /* wgsl */ `let raw=Particle(particles[at],particles[at+1],particles[cold],particles[cold+1]);
  let age=1.0-clamp(raw.positionLife.w/raw.rotation.z,0.0,1.0);var p=raw;${c.size ? 'p.velocitySize.w=raw.velocitySize.w*sampleCurve(0u,curves.counts.x,age);' : ''}${
        c.sizeRange !== undefined
          ? 'var depth=1.0;let spread=curves.values[32u];if(spread.y<1.0){let s=pow(spread.y+fract(raw.rotation.x*2.0690142)*(1.0-spread.y),1.5625)*spread.z;p.velocitySize.w*=s;depth=s*spread.w;}'
          : ''
      }`,
    );
    // `survive`: the particle's own random number, from its birth angle (uniform over 0..2 pi, so seven turns of it are
    // uniform over 0..1 and not the angle drawn), against the share still drawn at its age; a retired particle's
    // triangle collapses to a point, so it costs no fragments.
    return once(
      code,
      output,
      `o.color=vec4f(p.color.rgb${c.color ? '*sampleGradient(curves.counts.z,age)' : ''},p.color.a*${
        c.alpha ? 'sampleCurve(8u,curves.counts.y,age)' : 'clamp(p.positionLife.w/p.rotation.z,0.0,1.0)'
      }/(grow*grow));${c.sizeRange !== undefined ? 'if(depth!=1.0){o.color.a=1.0-pow(max(1.0-o.color.a,0.0),depth);}' : ''}${
        c.survive
          ? 'let share=sampleCurve(24u,curves.counts.w,age);let keep=clamp((share-fract(raw.rotation.x*1.1140846))*50.0/max(share,1e-6),0.0,1.0);o.color.a*=keep;if(keep<=0.0){o.clip=vec4f(0.0,0.0,0.0,1.0);}'
          : ''
      }`,
    );
  },
  create(device, owned) {
    const buffer = device.createBuffer({
      size: 16 + 33 * 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    owned.push(buffer);
    const values = new Float32Array(4 + 132),
      counts = new Uint32Array(values.buffer, 0, 4);
    return {
      entries: [{ binding: 7, resource: { buffer } }],
      write(queue, c) {
        counts.fill(0);
        values.fill(0, 4);
        for (const [slot, curve] of [
          [0, c.size],
          [8, c.alpha],
          [24, c.survive],
        ] as const)
          if (curve) {
            counts[slot === 24 ? 3 : slot / 8] = curve.length;
            values.set(curve, 4 + slot * 4);
          }
        // Unset leaves 0, which the shader reads as 1 (even).
        if (c.spacing !== undefined) values[4 + 128] = c.spacing;
        values.set(sizeSpread(c.sizeRange ?? 1), 4 + 129);
        if (c.color) {
          counts[2] = c.color.length;
          c.color.forEach((s, i) => values.set([s.color[0], s.color[1], s.color[2], s.at], 4 + (16 + i) * 4));
        }
        queue.writeBuffer(buffer, 0, values as Float32Array<ArrayBuffer>);
      },
    };
  },
};
