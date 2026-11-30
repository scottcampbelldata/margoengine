// Earth, kilometer units. Coarse four-dimensional tables keep this optional pass lightweight.
// Sources: radii 6360 / 6460 km and scale heights 8 / 1.2 km from Bruneton & Neyret 2008 sec. 2; Rayleigh
// (5.802, 13.558, 33.1)e-6 /m and Mie 3.996e-6 /m scattering from Hillaire 2020 Table 1; Mie extinction = scattering /
// 0.9 from Bruneton & Neyret 2008. Haze from turbidity: see hazeScattering below. The sun-disc fade is Margo's.
// The header is split so a sky without Bruneton omits its phase functions and table lookups; with Bruneton the
// pieces join back into the exact original text (see bruneton.ts).
export const head = `
const R=6360.0;const TOP=6460.0;const BETA_R=vec3f(0.005802,0.013558,0.033100);
// sunlight: rgb is the sun's colour through the atmosphere relative to noon (CPU sunlight()); w is 1 with a stylized night.
struct Frame {inverse:mat4x4f,eye:vec4f,sun:vec4f,settings:vec4f,moon:vec4f,moonColor:vec4f,clouds:vec4f,nightZenith:vec4f,nightHorizon:vec4f,nightMoon:vec4f,nightMoonColor:vec4f,nightParams:vec4f,sunlight:vec4f,twilight:vec4f,twilightShape:vec4f}
@group(0) @binding(0) var<uniform> frame:Frame;
fn mie()->f32{return max(0.000999,(frame.settings.z-1.0)*0.081);}
fn densities(r:f32)->vec2f{return exp(-max(0.0,r-R)/vec2f(8.0,1.2));}
fn extinction(r:f32)->vec3f{let d=densities(r);return BETA_R*d.x+vec3f(mie()/0.9*d.y);}
`;
export const mid = `fn ground(r:f32,mu:f32)->bool{return mu<0.0&&r*r*(mu*mu-1.0)+R*R>=0.0;}
fn boundary(r:f32,mu:f32)->f32{if(ground(r,mu)){return max(0.0,-r*mu-sqrt(max(0.0,r*r*(mu*mu-1.0)+R*R)));}return max(0.0,-r*mu+sqrt(max(0.0,r*r*(mu*mu-1.0)+TOP*TOP)));}
fn trans(t:texture_2d<f32>,r:f32,mu:f32)->vec3f {
 if(ground(r,mu)){return vec3f(0);}let uv=vec2f((sign(mu)*sqrt(abs(mu))+1.0)*0.5,sqrt(clamp((r-R)/100.0,0.0,1.0)));
 let p=uv*vec2f(127,31);let a=vec2i(floor(p));let f=fract(p);let b=min(a+1,vec2i(127,31));
 return mix(mix(textureLoad(t,a,0).rgb,textureLoad(t,vec2i(b.x,a.y),0).rgb,f.x),mix(textureLoad(t,vec2i(a.x,b.y),0).rgb,textureLoad(t,b,0).rgb,f.x),f.y);
}
`;
export const transmittance = `
@group(0) @binding(1) var output:texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 if(any(id.xy>=vec2u(128,32))){return;}let u=f32(id.x)/127.0*2.0-1.0;let mu=u*abs(u);let r=R+100.0*pow(f32(id.y)/31.0,2.0)+0.001;
 var result=vec3f(0);if(!ground(r,mu)){let step=boundary(r,mu)/256.0;var optical=vec3f(0);for(var i=0u;i<256u;i++){let d=(f32(i)+0.5)*step;optical+=extinction(sqrt(r*r+d*d+2.0*r*mu*d))*step;}result=exp(-optical);}
 textureStore(output,vec2i(id.xy),vec4f(result,1));
}`;
/**
 * Mie (haze) scattering per km at the ground for a turbidity `turbidity`, the one mapping the sky's dome, its sun
 * colour ({@link sunlight}) and AerialPerspective share. Turbidity is Linke's factor as Preetham, Shirley and Smits
 * (1999, sec. 3.1) define it at 550 nm: T = (t_m + t_h) / t_m, the vertical optical depth of molecules and haze over
 * that of molecules alone. So the haze's optical depth at 550 nm is AOD550 = (T - 1) x 0.108, with t_m = 0.013558 /km
 * x 8 km, the model's own Rayleigh depth. The haze is grey (Angstrom alpha 0: the same depth in red, green and blue,
 * as the model's one Mie number), spread over its 1.2 km scale height (extinction (T - 1) x 0.09 /km at the ground)
 * and scatters 0.9 of what it removes (Bruneton and Neyret 2008): (T - 1) x 0.081 /km. Navvab, Karayel, Ne'eman and
 * Selkowitz (1984), from four years of measured direct normal illuminance in San Francisco, give the visible-light
 * turbidity T = 1 + 21.6 beta (Angstrom alpha 1.3 at 0.5527 um), AOD550 = (T - 1) x 0.1008: within 7 percent of this.
 * The floor 0.000999 /km (a quarter of Bruneton's 0.003996, reached at T 1.0123) keeps the clearest air as before.
 */
export function hazeScattering(turbidity: number): number {
  return Math.max(0.000999, (turbidity - 1) * 0.081);
}
// CPU twin of the transmittance table above: same radii, densities, coefficients and 256-step midpoint integration.
// 256 steps, not 64: a step is then at most a third of the haze's 1.2 km scale height in height, so the midpoint rule
// counts the haze within 0.5 percent (64 steps undercounted it by 6.7 percent, unseen while turbidity gave a fortieth of
// this haze; KB-SKY-BRUNETONAEROSOL1).
const RAYLEIGH = [0.005802, 0.013558, 0.0331];
const optical = new Float64Array(6);
/**
 * Rayleigh and Mie optical lengths (km of sea-level air) from radius `r` along cosine `mu` to the top, at `at`; with
 * `ozone`, the ozone tent's (km at its peak, 25 km up and 15 km wide) at index 4 (from the eye) or 5 (from the ground).
 */
function opticalLengths(r: number, mu: number, at: number, ozone = false): void {
  const step = (-r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + 6460 * 6460))) / 256;
  let rayleigh = 0,
    mie = 0,
    tent = 0;
  for (let i = 0; i < 256; i++) {
    const d = (i + 0.5) * step,
      h = Math.max(0, Math.sqrt(r * r + d * d + 2 * r * mu * d) - 6360);
    rayleigh += Math.exp(-h / 8) * step;
    mie += Math.exp(-h / 1.2) * step;
    if (ozone) tent += Math.max(0, 1 - Math.abs(h - 25) / 15) * step;
  }
  optical[at] = rayleigh;
  optical[at + 1] = mie;
  if (ozone) optical[4 + at / 2] = tent;
}
const OZONE = [0.00065, 0.001881, 0.000085];
/**
 * The sun's linear RGB colour through the atmosphere, relative to the sun at the zenith: the transmittance
 * (Bruneton and Neyret 2008, the sky's own table) from an eye `altitude` km up toward a sun of elevation cosine `mu`,
 * divided by the zenith transmittance, so it is 1 at noon overhead. It fades over the sun's disc (0.014 rad) as the
 * disc crosses the horizon and is 0 once it has set. Writes the three channels into `out` and returns it. `air`, the
 * sky's `atmosphere` option as the look feature packs it (Rayleigh per km RGB, ozone scale, Mie scattering RGB,
 * asymmetry, Mie amount), puts the sun through that air instead of Earth's: still relative to the zenith through it.
 */
export function sunlight(
  mu: number,
  altitude: number,
  turbidity: number,
  out = new Float32Array(3),
  air?: Readonly<ArrayLike<number>>,
): Float32Array {
  if (!Number.isFinite(mu) || !Number.isFinite(altitude) || !Number.isFinite(turbidity) || out.length !== 3)
    throw new RangeError('Invalid sunlight: pass finite mu, altitude and turbidity and a 3-element output');
  if (air) return sunlightThrough(mu, altitude, turbidity, out, air);
  const r = 6360 + Math.min(99.9, Math.max(0.001, altitude)),
    horizon = -Math.sqrt(Math.max(0, 1 - (6360 / r) ** 2)),
    x = Math.max(0, Math.min(1, (mu - horizon + 0.014) / 0.028)),
    disc = x * x * (3 - 2 * x),
    mie = hazeScattering(turbidity) / 0.9;
  opticalLengths(r, Math.min(1, Math.max(mu, horizon + 1e-4)), 0);
  opticalLengths(r, 1, 2);
  for (let i = 0; i < 3; i++)
    out[i] = disc ? disc * Math.exp(-(RAYLEIGH[i] * (optical[0] - optical[2]) + mie * (optical[1] - optical[3]))) : 0;
  return out;
}
function sunlightThrough(
  mu: number,
  altitude: number,
  turbidity: number,
  out: Float32Array,
  air: Readonly<ArrayLike<number>>,
): Float32Array {
  const r = 6360 + Math.min(99.9, Math.max(0.001, altitude)),
    horizon = -Math.sqrt(Math.max(0, 1 - (6360 / r) ** 2)),
    x = Math.max(0, Math.min(1, (mu - horizon + 0.014) / 0.028)),
    disc = x * x * (3 - 2 * x),
    mie = hazeScattering(turbidity) / 0.9;
  opticalLengths(r, Math.min(1, Math.max(mu, horizon + 1e-4)), 0, true);
  opticalLengths(r, 1, 2, true);
  for (let i = 0; i < 3; i++)
    out[i] = disc
      ? disc *
        Math.exp(
          -(
            air[i] * (optical[0] - optical[2]) +
            mie * air[8] * (optical[1] - optical[3]) +
            OZONE[i] * air[3] * (optical[4] - optical[5])
          ),
        )
      : 0;
  return out;
}
/**
 * The luminance of the transmittance straight up from an eye `altitude` km high through the sky's air (Earth's, or
 * `air` as {@link sunlight} reads it): the share of the sun above the air that reaches that eye with the sun at the
 * zenith. The Bruneton sky's sun is 20 sky units above the air, so its zenith sun on the ground is 20 times this.
 */
export function zenithTransmittance(altitude: number, turbidity: number, air?: Readonly<ArrayLike<number>>): number {
  const r = 6360 + Math.min(99.9, Math.max(0.001, altitude)),
    mie = hazeScattering(turbidity) / 0.9,
    weights = [0.2126, 0.7152, 0.0722];
  opticalLengths(r, 1, 2, !!air);
  let sum = 0;
  for (let i = 0; i < 3; i++)
    sum +=
      weights[i] *
      Math.exp(
        -(air
          ? air[i] * optical[2] + mie * air[8] * optical[3] + OZONE[i] * air[3] * optical[5]
          : RAYLEIGH[i] * optical[2] + mie * optical[3]),
      );
  return sum;
}
