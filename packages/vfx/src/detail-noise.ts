// The band-limited noise that moves a soft puff's edge (vfx/clouds `detail`, vfx/detail): Perlin's sum of octaves of
// smoothed value noise, each octave kept only while a pixel spans under a quarter of its cycle (K. Perlin, "An image
// synthesizer", SIGGRAPH 1985; D. S. Ebert, F. K. Musgrave, D. Peachey, K. Perlin and S. Worley, Texturing and
// Modeling: A Procedural Approach, 3rd ed., Morgan Kaufmann, 2003, ch. 2), with a CPU twin and its WGSL.
/** Octaves of {@link puffDetail}: the first's cycles across the quad, the count, the first's amplitude. */
const DETAIL_FIRST = 8,
  DETAIL_OCTAVES = 6;
const detailHash = (x: number, y: number, seed: number): number => {
  let h = (Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ Math.imul(seed, 0xcb1ab31f)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h >>> 8) / 16777216;
};
const detailNoise = (x: number, y: number, seed: number): number => {
  const cx = Math.floor(x),
    cy = Math.floor(y),
    fx = x - cx,
    fy = y - cy,
    wx = fx * fx * (3 - 2 * fx),
    wy = fy * fy * (3 - 2 * fy),
    a = detailHash(cx, cy, seed) + (detailHash(cx + 1, cy, seed) - detailHash(cx, cy, seed)) * wx,
    b = detailHash(cx, cy + 1, seed) + (detailHash(cx + 1, cy + 1, seed) - detailHash(cx, cy + 1, seed)) * wx;
  return (a + (b - a) * wy) * 2 - 1;
};

/**
 * The noise `detail` moves a puff's edge by, at quad coordinates (u, v) in 0..1 with `footprint` quad widths a pixel and
 * the puff's `seed` (the CPU twin of the shader's): Perlin's sum of octaves of smoothed value noise in -1..1, from 8
 * cycles across the quad, amplitudes 0.5, 0.25, ..., each kept in full under a quarter cycle a pixel and faded to nothing
 * at half (Ebert et al. 2003, ch. 2). A puff drawn under 2 pixels across (footprint 0.5 or more) gets none.
 */
export function puffDetail(u: number, v: number, footprint: number, seed: number): number {
  let sum = 0;
  for (let k = 0, f = DETAIL_FIRST, amp = 0.5; k < DETAIL_OCTAVES; k++, f *= 2, amp /= 2) {
    const keep = Math.min(Math.max(2 - 4 * f * footprint, 0), 1);
    if (keep > 0) sum += amp * keep * detailNoise(u * f, v * f, (seed + Math.imul(k, 0x9e3779b9)) >>> 0);
  }
  return sum;
}

// puffDetail in WGSL: u32 arithmetic wraps as Math.imul does.
export const DETAIL_WGSL = `fn detailHash(x:i32,y:i32,s:u32)->f32 {
  var h=(bitcast<u32>(x)*0x8da6b343u)^(bitcast<u32>(y)*0xd8163841u)^(s*0xcb1ab31fu);
  h=(h^(h>>16u))*0x7feb352du;h=(h^(h>>15u))*0x846ca68bu;h=h^(h>>16u);
  return f32(h>>8u)*(1.0/16777216.0);
}
fn detailNoise(p:vec2f,s:u32)->f32 {
  let c=floor(p);let f=p-c;let w=f*f*(3.0-2.0*f);let x=i32(c.x);let y=i32(c.y);
  let a=mix(detailHash(x,y,s),detailHash(x+1,y,s),w.x);
  let b=mix(detailHash(x,y+1,s),detailHash(x+1,y+1,s),w.x);
  return mix(a,b,w.y)*2.0-1.0;
}
fn puffDetail(uv:vec2f,footprint:f32,s:u32)->f32 {
  var sum=0.0;var f=${DETAIL_FIRST}.0;var amp=0.5;
  for (var k=0u;k<${DETAIL_OCTAVES}u;k++) {
    let keep=clamp(2.0-4.0*f*footprint,0.0,1.0);
    if (keep>0.0) {sum+=amp*keep*detailNoise(uv*f,s+k*0x9e3779b9u);}
    f*=2.0;amp*=0.5;
  }
  return sum;
}`;
