import { MargoError } from '@margoengine/math/errors';
import type { VFXExtension } from './base.js';

/** Piecewise-linear samples over normalized life; omitted channels keep the stock behaviour. */
export interface VFXOverLife {
  /** Additional angular velocity in radians/second, 2..32 samples, each -1000..1000. */
  spin?: readonly number[];
  /** Multiplier of the birth velocity, 2..32 samples, each 0..1000. Forces remain additive. */
  speed?: readonly number[];
  /** Multiplier of the birth size, 2..32 samples, each 0..1000. May grow beyond 1. */
  size?: readonly number[];
  /** Maximum world speed, 0..1,000,000 units/second, or 2..32 samples in that range. Default no limit. */
  velocityLimit?: number | readonly number[];
  /**
   * Births spread from the emitter as they grow: a particle born `o` from the emitter's position is carried a further
   * `o x (size(age) - size(0))` with the `size` curve, so a cloud born over `emissionExtent` widens with its particles
   * (a plume's cross-section, whose eddies and width grow together). It is a displacement, not a velocity, so wind,
   * drag and forces leave it whole. Needs `size`. Read at attach. Default false.
   */
  expand?: boolean;
  /**
   * Per second, 0..1000: the velocity's component along the birth velocity relaxes toward the speed curve's (birth
   * velocity x `speed(age)`) at this rate, so forces and noise along the launch leave a bounded wobble about the curve
   * instead of adding up over the life; across the launch they act freely (wind, drag). For a rising smoke puff it keeps
   * the curl churn from walking it hundreds of metres above or below the plume's rise (KB-VFX-SMOKEROD1). Needs
   * `speed`. Read at attach. Default 0 (off).
   */
  follow?: number;
}

/** The CPU twin of one step of `follow`: `velocity` (changed in place) after `dt` seconds toward `birth x speedNow`. */
export function followStep(
  velocity: [number, number, number],
  birth: readonly [number, number, number],
  speedNow: number,
  rate: number,
  dt: number,
): [number, number, number] {
  const length = Math.hypot(birth[0], birth[1], birth[2]);
  if (!(length > 0) || !(rate > 0)) return velocity;
  const k = 1 - Math.exp(-rate * dt),
    a = [birth[0] / length, birth[1] / length, birth[2] / length],
    off =
      (velocity[0] - birth[0] * speedNow) * a[0]! +
      (velocity[1] - birth[1] * speedNow) * a[1]! +
      (velocity[2] - birth[2] * speedNow) * a[2]!;
  for (let i = 0; i < 3; i++) velocity[i] -= a[i]! * off * k;
  return velocity;
}
/** The draw stages' binding of the curves uniform. */
const SPIN_BINDING = 27;
/** The kernel's load of a particle slot, with or without its cold half. */
const SLOT_LOAD = /var p=Particle\(particles\[at\],particles\[at\+1\],[^;]*\);/;
const once = (code: string, from: string, to: string): string => {
  if (code.split(from).length !== 2)
    throw new MargoError('unsupported', 'VFX over-life needs its simulation shader; update the lifetime edits');
  return code.replace(from, to);
};
/** The curves uniform at `binding` and the piecewise-linear sample of a channel at normalized life t. */
const curves = (binding: number) => `struct OverLife {counts:vec4u,values:array<vec4f,32>}
@group(0) @binding(${binding}) var<uniform> lifeCurves:OverLife;
fn lifeValue(channel:u32,t:f32)->f32 {
 let n=lifeCurves.counts[channel];if(n==0u){return select(1.0,0.0,channel==0u);}
 let x=clamp(t,0.0,1.0)*f32(n-1u);let k=min(u32(x),n-2u);let base=channel*8u;
 let a=lifeCurves.values[base+k/4u][k%4u];let j=k+1u;let b=lifeCurves.values[base+j/4u][j%4u];return mix(a,b,x-f32(k));
}
`;
const declarations = `@group(0) @binding(26) var<storage,read_write> lifeBirth:array<vec4f>;
${curves(27)}`;
/** A WGSL float literal of a finite number. */
const wgslFloat = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));
/** With `expand` each slot keeps two vec4s: its birth velocity and size, then its birth offset from the emitter. */
const BIRTH = 'lifeBirth[i]',
  BIRTH_EXPAND = 'lifeBirth[2u*i]';
/**
 * The spin curve's angle, added where the angle is drawn: the curve integrated over the life lived, times the initial
 * life (the curve is over normalized life, its samples radians per second). The particle's `rotation.x` stays its birth
 * angle, which ribbons (the record stamp), random atlas frames and mesh tumble axes key on.
 */
const drawnSpin = `${curves(SPIN_BINDING)}fn spinIntegral(t:f32)->f32 {
 let n=lifeCurves.counts.x;if(n<2u){return 0.0;}let end=clamp(t,0.0,1.0);var sum=0.0;
 for(var k=0u;k+1u<n;k++){let a=f32(k)/f32(n-1u);let b=min(end,f32(k+1u)/f32(n-1u));if(b>a){sum+=(lifeValue(0u,a)+lifeValue(0u,b))*(b-a)*0.5;}}
 return sum;
}
fn drawnSpin(life:f32,left:f32)->f32 {return select(0.0,life*spinIntegral(1-left/life),life>0);}
`;
const BILLBOARD_ANGLE = 'let angle=p.rotation.x+p.rotation.y*(p.rotation.z-p.positionLife.w);';
/** GPU spin/speed/growth curves and velocity limiting, shared by billboard, mesh and ribbon consumers. */
export const overLife: VFXExtension<VFXOverLife> = {
  validate(value) {
    if (
      !value ||
      typeof value !== 'object' ||
      !Object.keys(value).some((k) => ['spin', 'speed', 'size', 'velocityLimit'].includes(k))
    )
      throw new TypeError('VFX overLife needs a curve or velocityLimit; pass {size: [1, 2]}');
    if (value.expand !== undefined && typeof value.expand !== 'boolean')
      throw new TypeError('VFX overLife expand must be true or false');
    if (value.expand && !value.size) throw new TypeError('VFX overLife expand needs a size curve; pass {size, expand}');
    if (value.follow !== undefined) {
      if (typeof value.follow !== 'number' || !(value.follow >= 0 && value.follow <= 1000))
        throw new RangeError('VFX overLife follow must be 0..1000 per second');
      if (value.follow > 0 && !value.speed)
        throw new TypeError('VFX overLife follow needs a speed curve; pass {speed, follow}');
    }
    for (const key of ['spin', 'speed', 'size', 'velocityLimit'] as const) {
      const v = value[key];
      if (v === undefined) continue;
      const min = key === 'spin' ? -1000 : 0,
        max = key === 'velocityLimit' ? 1e6 : 1000;
      const list = key === 'velocityLimit' && typeof v === 'number' ? [v, v] : v;
      if (!Array.isArray(list) || list.length < 2 || list.length > 32)
        throw new TypeError(`VFX overLife ${key} needs 2..32 samples; pass a sampled curve`);
      if (!list.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max))
        throw new RangeError(`VFX overLife ${key} samples must be ${min}..${max}; pass finite values in range`);
    }
  },
  simulation(code, value) {
    const follow = value.follow ?? 0,
      expand = value.expand === true,
      at = expand ? BIRTH_EXPAND : BIRTH;
    // The slot's stored life and birth velocity are read once, before this slot stores anything: a kernel that reads a
    // buffer back after storing to it runs on the WebGL2 layer's CPU tier, 95 s over the embers of one FireFront
    // (KB-VFX-EMBERCPU1). The locals follow the stores below, so the values are the ones the read-back gave.
    // `nodes` loads the particle's cold half in the same statement when its graph reads it, before or after this
    // patch, so the locals follow the statement whatever it loads (KB-VFX-NODESLIFE1).
    const load = SLOT_LOAD.exec(code)?.[0] ?? '';
    code = once(
      code,
      load,
      load + `var coldLife=particles[cold+1].z;var birthNow=${at};` + (expand ? 'var birthOffset=lifeBirth[2u*i+1u];' : ''),
    );
    if (code.includes('var<uniform> space:Space;'))
      code = once(
        code,
        '  p.positionLife.w-=dt;',
        `  if(p.positionLife.w>0 && space.births.w>0){birthNow=vec4f((space.delta*vec4f(birthNow.xyz,0)).xyz,birthNow.w);${at}=birthNow;${
          expand ? 'birthOffset=vec4f((space.delta*vec4f(birthOffset.xyz,0)).xyz,0);lifeBirth[2u*i+1u]=birthOffset;' : ''
        }}
  p.positionLife.w-=dt;`,
      );
    code = code.replace('fn update(', declarations + 'fn update(');
    code = once(
      code,
      '    particles[cold]=p.color;particles[cold+1]=p.rotation;',
      `    ${at}=p.velocitySize;birthNow=p.velocitySize;coldLife=p.rotation.z;${
        expand
          ? 'birthOffset=vec4f(p.positionLife.xyz-f.emitterTime.xyz,0);lifeBirth[2u*i+1u]=birthOffset;'
          : ''
      }
    p.velocitySize=vec4f(p.velocitySize.xyz*lifeValue(1u,0.0),p.velocitySize.w);
    particles[cold]=p.color;particles[cold+1]=p.rotation;`,
    );
    return once(
      code,
      '  p.positionLife=vec4f(p.positionLife.xyz+p.velocitySize.xyz*dt,p.positionLife.w);',
      `  let totalLife=coldLife;let age=clamp(1-p.positionLife.w/totalLife,0.0,1.0);
  let previousAge=max(0.0,age-dt/totalLife);let birth=birthNow;
  var velocity=p.velocitySize.xyz+birth.xyz*(lifeValue(1u,age)-lifeValue(1u,previousAge));${
    follow > 0
      ? `
  let launch=length(birth.xyz);if(launch>0.0){let along=birth.xyz/launch;velocity-=along*dot(velocity-birth.xyz*lifeValue(1u,age),along)*(1.0-exp(-${wgslFloat(follow)}*dt));}`
      : ''
  }
  let cap=lifeValue(3u,age);let speed=length(velocity);
  if(lifeCurves.counts.w>0u && speed>cap){velocity*=cap/max(speed,1e-20);}
  p.velocitySize=vec4f(velocity,birth.w*lifeValue(2u,age));
  p.positionLife=vec4f(p.positionLife.xyz+p.velocitySize.xyz*dt${
    expand ? '+birthOffset.xyz*(lifeValue(2u,age)-lifeValue(2u,previousAge))' : ''
  },p.positionLife.w);`,
    );
  },
  billboard(code) {
    if (code.split(BILLBOARD_ANGLE).length !== 2)
      throw new MargoError('unsupported', 'VFX over-life spin needs the billboard angle; update the spin edit');
    return code
      .replace(BILLBOARD_ANGLE, BILLBOARD_ANGLE.replace(';', '+drawnSpin(p.rotation.z,p.positionLife.w);'))
      .replace('@vertex fn vertex(', drawnSpin + '@vertex fn vertex(');
  },
  create(state, value, owned) {
    const birth = state.device.createBuffer({ size: state.capacity * (value.expand ? 32 : 16), usage: 0x88 });
    owned.push(birth);
    const buffer = state.device.createBuffer({ size: 528, usage: 0x48 });
    owned.push(buffer);
    const values = new Float32Array(132),
      counts = new Uint32Array(values.buffer, 0, 4);
    const entry = { binding: SPIN_BINDING, resource: { buffer } };
    state.spin = { code: drawnSpin, entry };
    return {
      render: [entry],
      compute: [
        { binding: 26, resource: { buffer: birth } },
        { binding: 27, resource: { buffer } },
      ],
      write(c) {
        const v = state.options.overLife ?? {};
        values.fill(0);
        for (const [i, key] of (['spin', 'speed', 'size', 'velocityLimit'] as const).entries()) {
          const value = v[key],
            list = typeof value === 'number' ? [value, value] : value;
          if (list) {
            counts[i] = list.length;
            values.set(list, 4 + i * 32);
          }
        }
        c.device.queue.writeBuffer(buffer, 0, values);
      },
    };
  },
};
