// Fine detail on soft billboards: band-limited noise that moves each particle's soft edge, so a puff drawn large has
// small lumps in its outline and over its face instead of one smooth disc (KB-VFX-SMOKEROD1: smoke columns of plain
// soft discs had no fine structure at an 8 px blur). The method is the clouds' `detail` (vfx/clouds), from:
// - K. Perlin, "An image synthesizer", SIGGRAPH 1985, Computer Graphics 19(3), 287-296,
//   https://doi.org/10.1145/325165.325247: a sum of noise octaves, each half the size and amplitude of the last.
// - D. S. Ebert, F. K. Musgrave, D. Peachey, K. Perlin and S. Worley, Texturing and Modeling: A Procedural Approach,
//   3rd ed., Morgan Kaufmann, 2003, ch. 2: band-limiting an octave that a pixel cannot show, so nothing shimmers.
// - A. Schneider, "The real-time volumetric cloudscapes of Horizon Zero Dawn", SIGGRAPH 2015 Advances in Real-Time
//   Rendering: a cloud's base shape eroded at its edges by finer noise, never in its opaque core.
// The noise moves the coverage a by `detail` x noise x 4 a (1 - a): an opaque centre and a clear rim stay as they are.
import { MargoError } from '@margoengine/math/errors';
import type { VFXExtension } from './base.js';
import { DETAIL_WGSL } from './detail-noise.js';

export { puffDetail } from './detail-noise.js';

const once = (code: string, from: string, to: string): string => {
  if (code.split(from).length !== 2)
    throw new MargoError('unsupported', 'VFX detail needs the billboard shader it was written for; update its edits');
  return code.replace(from, to);
};

/**
 * The `detail` feature: `VFXOptions.detail` (0..1, read at attach; 0 draws as before) moves each
 * billboard's soft edge by band-limited value-noise octaves from 8 to 256 cycles across the particle, each kept only
 * while a pixel spans under a quarter of its cycle, seeded by the particle's birth angle so every particle has its own
 * pattern and keeps it over its life. Billboards only (not `mesh`). Pass it as `{detail}` to `VFX`.
 */
export const detail: VFXExtension<number> = {
  validate(value, options) {
    if (typeof value !== 'number' || !(value >= 0 && value <= 1))
      throw new RangeError('VFX detail must be 0..1; pass 0.6 for a puff edge with fine lumps');
    if (options.mesh) throw new TypeError('VFX detail moves the edge of a soft billboard; drop mesh or detail');
  },
  create({ options }, value) {
    return {
      write() {
        if (options.detail !== value)
          throw new TypeError(
            'VFX detail is fixed at attach (it is compiled into the shader); attach a new VFX to change it',
          );
      },
    };
  },
  billboard(code, value) {
    if (!(value > 0)) return code;
    code = once(
      code,
      '@location(0) uv:vec2f,',
      '@location(0) uv:vec2f,@location(14) @interpolate(flat) detailSeed:u32,',
    );
    code = once(
      code,
      'o.clip=f.camera*vec4f(position,1);',
      'o.clip=f.camera*vec4f(position,1);o.detailSeed=bitcast<u32>(p.rotation.x);',
    );
    code = once(
      code,
      '@fragment fn fragment(i:Out)->@location(0) vec4f {',
      `@fragment fn fragment(i:Out)->@location(0) vec4f {let q=i.uv*0.5+0.5;let footprint=max(length(dpdx(q)),length(dpdy(q)));return detailed(i,undetailed(i),footprint);}
fn undetailed(i:Out)->vec4f {`,
    );
    const amount = Number.isInteger(value) ? value.toFixed(1) : String(value);
    return (
      code +
      `${DETAIL_WGSL}
// The shape's own coverage here (the disc's (1 - r^2)^2, or a sprite's alpha): the colour's alpha over the particle's,
// moved by the noise as the clouds' is, so the particle's fade and its far-size alpha scale the result as before.
fn detailed(i:Out,c:vec4f,footprint:f32)->vec4f {
  let a=clamp(c.a/max(i.color.a,1e-6),0.0,1.0);
  let moved=clamp(a+${amount}*puffDetail(i.uv*0.5+0.5,footprint,i.detailSeed)*4.0*a*(1.0-a),0.0,1.0);
  return vec4f(c.rgb,select(c.a*moved/a,0.0,a<=0.0));
}
`
    );
  },
};
