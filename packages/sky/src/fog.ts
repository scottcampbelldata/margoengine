import { finiteVector } from '@margoengine/math/validate';
import type { SkyFeatures } from './base.js';
import { DECK_ABOVE, overcastLightWgsl } from './clouds.js';
import { deckStubsWgsl } from './aureole.js';
import { compatTier } from '../../shared/compat.js';
import { perSample, sceneTarget } from '../../shared/msaa.js';
import { applyView } from '../../shared/view-rect.js';
import { checkFireSpots, fireTrackWgsl, writeFireSpots } from './fire-spots.js';
declare const GPUBufferUsage: { UNIFORM: number; COPY_DST: number };
declare const GPUTextureUsage: { TEXTURE_BINDING: number };
// Exponential and EXP2 distance fog beyond `start` as the OpenGL fog equations; the height boost
// (1 + max(-y, 0) h) is Margo's. Under a cloud cover the haze takes the light of the cloud's underside by the cover's
// share (cloudHaze), not the clear sky behind the cloud: a low sun under an overcast no longer tints it gold.
// The haze's sky colour before the exposure, and the same seen through a look's low layer (KB-SKY-NIGHTRIDGE1).
const PLAIN_HAZE = ' color=color*exp2(frame.settings.y);}',
  LAYER_HAZE = ' color=hazeLayer(color,ray)*exp2(frame.settings.y);}';
// A fully hazed ray has one atmospheric boundary, whether it ends on depth or in bare fill. At that boundary take
// the visible cloud sheet in the ray's direction, filtered across its grazing footprint (KB-SKY-BARECLOUD1). Fade
// the near haze's cloud-underside source with the same integrated optical weighting as the aerosol source.
// A look's low layer is hazeLayer's, so under one the sheet is taken from above it (cloudSkyAbove).
const CLEAR_FILL = 'color=skyRadiance(normalize(vec3f(ray.x,max(0.0001,ray.y),ray.z)),0.0);',
  CLOUD_SOURCE = 'color=mix(color,under,clamp(frame.clouds.x,0.0,1.0));',
  /** The fog fragment of a sky with a cloud sheet, whose cloud function is `sheet`. */
  cloudedFill = (code: string, sheet: string) =>
    code
      .replace(
        CLEAR_FILL,
        `${CLEAR_FILL}
 let skyRay=normalize(vec3f(ray.x,max(0.0001,ray.y),ray.z));
 let clearBoundary=color;`,
      )
      .replace(
        CLOUD_SOURCE,
        `let local=mix(color,under,clamp(frame.clouds.x,0.0,1.0));
 let boundary=${sheet}(clearBoundary,clearBoundary,skyRay,0.002);
 color=mix(boundary,local,localHazeShare(x));`,
      );
// The WebGL2 layer's route over 4x depth (KB-COMPAT-FOGDEPTH1). The layer has no per-sample shading (sample_index reads
// 0) and resolves a multisampled depth to its sample 0, so the fog runs once a pixel on the depth of sample 0, which
// lies at (0.375, 0.125) in the pixel, not its centre (the WebGPU specification's standard 4-sample pattern, Direct3D
// 11's D3D11_STANDARD_MULTISAMPLE_PATTERN). Over ground seen at a grazing angle that point is hundreds of metres past the
// pixel's own: the fog ran 7.8 percent long at 27 km where native WebGPU, shading each sample on its own depth and
// averaging, meets the pixel's mean. Depth (z / w) is affine in screen space across a plane (P. Heckbert and H. Moreton,
// "Interpolation for polygon texture mapping and shading", 1991; M. Olano and T. Greer, "Triangle scan conversion using 2D
// homogeneous coordinates", HWWS 1997), so the depth at the centre is sample 0's less its offset times the depth's
// slope across pixels, which the neighbours' sample-0 depths give. Each slope is the minmod of its two one-sided
// differences (A. Harten, "High resolution schemes for hyperbolic conservation laws", J. Comput. Phys. 49, 1983): the
// smaller when both agree in sign, else none, so a silhouette, a crease or a bare neighbour adds no step; at the frame's
// edge the two nearest differences on its inner side.
const LAYER_DEPTH_READ = 'let d=textureLoad(sceneDepth,vec2i(i.position.xy),0);',
  LAYER_CENTRE_DEPTH = `let q=vec2i(i.position.xy);let d=centreDepth(q,textureLoad(sceneDepth,q,0));`,
  LAYER_CENTRE_FN = `fn fogMinmod(a:f32,b:f32)->f32 {return select(0.0,select(b,a,abs(a)<abs(b)),a*b>0.0);}
fn fogSlope(q:vec2i,step:vec2i,d0:f32,at:i32,last:i32)->f32 {
 if(at<=0){let a=textureLoad(sceneDepth,q+step,0);return fogMinmod(a-d0,textureLoad(sceneDepth,q+2*step,0)-a);}
 if(at>=last){let b=textureLoad(sceneDepth,q-step,0);return fogMinmod(d0-b,b-textureLoad(sceneDepth,q-2*step,0));}
 return fogMinmod(textureLoad(sceneDepth,q+step,0)-d0,d0-textureLoad(sceneDepth,q-step,0));
}
fn centreDepth(q:vec2i,d0:f32)->f32 {
 let last=vec2i(textureDimensions(sceneDepth))-1;
 if(d0<=0.0||any(last<vec2i(2))){return d0;}
 return d0+0.125*fogSlope(q,vec2i(1,0),d0,q.x,last.x)+0.375*fogSlope(q,vec2i(0,1),d0,q.y,last.y);
}
`;
const fragment = `
@group(0) @binding(3) var sceneDepth:texture_depth_2d;
@group(0) @binding(4) var<uniform> fog:array<vec4f,21>;
// The aerosol's own light (fog[20], KB-FILMS-TREELINESTILLS1): g, D (1 - albedo ambient), D albedo zenithSun and the
// air's green Rayleigh per density. A share m of the haze is aerosol, whose source is the sky's ambient share plus the
// sun times its Cornette-Shanks phase; the source rises linearly in optical depth to the value that makes an unblocked
// ray the horizon sky, so the haze colour is L - m w max(L - S, 0), w = x e^-x / (1 - e^-x): exactly L at full opacity.
fn localHazeShare(x:f32)->f32 {
 if(x<1e-3){return 1.0-0.5*x;}
 if(x>80.0){return 0.0;}
 let t=exp(-x);return x*t/(1.0-t);
}
fn hazeOwn(c:vec3f,ray:vec3f,x:f32)->vec3f {
 let h=fog[20];let g=h.x;let nu=dot(ray,frame.sun.xyz);let q=max(1.0+g*g-2.0*g*nu,0.01);
 let own=c*(1.0-h.y)+h.z*frame.sunlight.rgb*(0.1193662*(1.0-g*g)*(1.0+nu*nu)/((2.0+g*g)*q*sqrt(q)));
 return c-(1.0-clamp(h.w*exp(-max(frame.eye.y,0.0)/8000.0),0.0,1.0))*localHazeShare(x)*max(c-own,vec3f(0.0));
}
// The haze's light below the eye (fog.lightDecay in fog[19].xyz, KB-SKY-HAZEBELOW1): a ray going down at sine down
// meets haze lit less than the haze at the eye, by e^(-k tau) at a vertical optical depth tau under it (the two-stream
// diffusion mode). In a layer the same in every horizontal direction the vertical optical depth to a point is down
// times the ray's optical depth to it, whatever the density's height profile, so the in-scatter of a ray of optical
// depth x is the eye's haze colour times (1 - e^(-x (1 + c))) / (1 + c) with c = k down, over the opacity 1 - e^(-x):
// 1 for a short ray, 1 / (1 + c) for a long one (in-scatter along the actual ray to the ground, as in Hillaire 2020 and
// Bruneton and Neyret 2008, not the horizon's for every ray below it).
fn fogBelowLight(down:f32,x:f32)->vec3f {
 let c=fog[19].xyz*down;
 if(x<1e-3){return vec3f(1.0)-0.5*c*x;}
 return (vec3f(1.0)-exp(-x*(vec3f(1.0)+c)))/((vec3f(1.0)+c)*(1.0-exp(-x)));
}
// The fires' colour on the haze (fog.fireSpots), two vec4 a spot from fog[3]: rgb and the reach R squared, then x, an
// unused height and z. Each spot adds its colour times the mean of (R^2 / (R^2 + r^2))^1.5 along the path from start to end,
// seen from above, in closed form: with u along the path from the closest approach to the spot and a^2 = R^2 + d^2, the
// integral is R^3 u / (a^2 sqrt(a^2 + u^2)). The caller ends the path 2 / density from the eye: the haze's light comes
// from there (airlight weighted by e^(-density t) has its mean at 1 / density).
${fireTrackWgsl('fireHaze', (part) => `fog[${part ? 4 : 3}u+2u*i]`)}@fragment fn fogFragment(i:Vertex)->@location(0) vec4f {
 let d=textureLoad(sceneDepth,vec2i(i.position.xy),0);let bare=d<=0.0;
 let p=frame.inverse*vec4f(i.uv*vec2f(2,-2)+vec2f(-1,1),select(d,1e-6,bare),1);let world=p.xyz/p.w;let offset=world-frame.eye.xyz;
 // Nothing drawn: above the horizon the sky stays; below it the ray meets ground past the scene's end, hazed fully.
 if(bare&&offset.y>=0.0){discard;}
 let distance=length(offset);let fogDistance=max(0.0,distance-fog[0].y);
 var optical=fogDistance*fog[0].x*(1.0+max(-world.y,0.0)*fog[0].w);
 if(bare){optical=1e4;}
 else if(optical>0.0&&fog[2].x>0.0){
  let startY=frame.eye.y+offset.y*(fog[0].y/distance);
  let k=abs(offset.y)*(fogDistance/distance)/fog[2].x;
  var mean=1.0-0.5*k;
  if(k>=1e-3){mean=(1.0-exp(-k))/k;}
  optical*=exp((fog[2].y-min(startY,world.y))/fog[2].x)*mean;
 }
 if(optical<=0.0){discard;}
 let x=select(optical*optical,optical,fog[0].z>0.5);let opacity=1.0-exp(-x);
 // shortcut: homogeneous distance haze, use volumetric scattering for local weather and light shafts.
 // A zero footprint takes the sky's gradient without the stylized night's stars and moon.
 let ray=offset/max(distance,0.0001);var color=fog[1].rgb;if(fog[1].w<0.5){color=skyRadiance(normalize(vec3f(ray.x,max(0.0001,ray.y),ray.z)),0.0);
 if(fog[20].y+fog[20].z>0.0){color=hazeOwn(color,ray,x);}
 if(frame.moonColor.w>0.0&&frame.clouds.x>0.0){let under=(overcastLight(1.0)*(${(9 / 7).toFixed(6)}*(1.0+2.0*max(ray.y,0.0))/3.0)+vec3f(0.006,0.01,0.02)*frame.twilight.w*frame.moonColor.w)*(1.0-clamp(frame.sun.w,0.0,1.0));color=mix(color,under,clamp(frame.clouds.x,0.0,1.0));}

 // The clear air's blue-weighted share of the haze (fog.rayleigh, KB-SKY-HAZETINT1): per channel the in-scatter of
 // optical depth x k over the haze's one opacity; the green channel's k is 1.
 if(any(fog[2].zw!=vec2f(0.0))){let k=clamp(vec3f(1.0)+vec3f(fog[2].z,0.0,fog[2].w)*exp(-max(frame.eye.y,0.0)/8000.0),vec3f(0.05),vec3f(20.0));
 color*=select((vec3f(1.0)-exp(-x*k))/(1.0-exp(-x)),k,x<1e-4);}
 color=color*exp2(frame.settings.y);}
 if(ray.y<0.0){color*=fogBelowLight(-ray.y,x);}
 if(fog[3].w>0.0&&!bare){color+=fireHaze(frame.eye.xz,mix(frame.eye.xz,world.xz,min(1.0,2.0/max(fog[0].x*distance,1e-6))));}
 if(frame.settings.w<0.5&&frame.sunlight.w<0.5){color=toDisplay(color);}return vec4f(color,opacity);
}`;
/**
 * The sky fog's colour under a cloud cover, as the fog shader draws it (before the sky's exposure): the clear sky's
 * radiance `clear` toward the ray mixed by the cover `coverage` (0 to 1) toward the light under the cloud, the CIE
 * overcast gradation of the two-stream light through a deck of transmission `T` (in the sky model's units, as the sky
 * sets it: `units` / (1 + 0.075 depth)) of the sun `sunlight` at sine of elevation `sunUp` and the clear sky's own E / pi
 * `above` (`clearSkyLevel`, in the model's units), seen at sine of elevation `up` (`overcastDeck`). `T` 0 (no `clouds`
 * option) keeps `clear`. Sources: CIE S 011/E:2003 overcast sky; the two-stream deck of clouds.ts. Fauld recut
 * (2026-11-24): a 2 to 4 degree November sun under an overcast washed the whole valley gold through the haze, first
 * through the clear sky behind the cloud, then (KB-SKY-OVERCAST2) through the deck lit in the sun's colour alone.
 * @example cloudHaze([0.8, 0.5, 0.2], [1, 0.9, 0.8], 0.1, 0, 1, 0.3, [0.2, 0.25, 0.35]); // the deck's grey, not gold
 */
export function cloudHaze(
  clear: readonly number[],
  sunlight: readonly number[],
  sunUp: number,
  up: number,
  coverage: number,
  T: number,
  above: readonly number[] = [0, 0, 0],
  units = 1,
): [number, number, number] {
  if (!(T > 0)) return [clear[0], clear[1], clear[2]];
  const grade = (9 / 7) * ((1 + 2 * Math.max(up, 0)) / 3),
    k = DECK_ABOVE * Math.max(sunUp, 0) * T,
    floor = [0.006, 0.01, 0.02],
    c = Math.min(1, Math.max(0, coverage));
  return [0, 1, 2].map(
    (i) => clear[i] * (1 - c) + ((sunlight[i] * k + (above[i] * T) / units) * grade + floor[i] * T) * c,
  ) as [number, number, number];
}

/**
 * The fog's optical depth along a ray of `distance` metres from an eye at height `eyeY` to a point at `pointY`, as the fog
 * shader computes it (exp falloff, before the squaring of exp2): `density` times the distance past `start`, times the
 * below-zero boost, times the exponential density averaged over the segment from `start` to the surface when
 * `scaleHeight` is positive. At the lower endpoint the relative density is exp((base - lowerY) / H). Over a vertical
 * span of k scale heights its mean falls by (1 - exp(-k)) / k. Anchoring at the lower endpoint avoids multiplying an
 * underflow by an overflow on a long descending ray (Wenzel, "Real-time Atmospheric Effects in Games Revisited",
 * GDC 2007; Hillaire, "A Scalable and Production Ready Sky and Atmosphere Rendering Technique", EGSR 2020,
 * https://doi.org/10.1111/cgf.14050).
 * @example fogOpticalDepth({ density: 0.0005, start: 0, scaleHeight: 400, base: 80 }, 800, 600, 80); // under 0.4, the haze is thin above the layer
 */
export function fogOpticalDepth(
  fog: { density?: number; start?: number; height?: number; scaleHeight?: number; base?: number },
  distance: number,
  eyeY: number,
  pointY: number,
): number {
  const start = fog.start ?? 40;
  const fogDistance = Math.max(0, distance - start);
  const optical = fogDistance * (fog.density ?? 0.01) * (1 + Math.max(-pointY, 0) * (fog.height ?? 0));
  if (optical === 0 || !fog.scaleHeight) return optical;
  const dy = pointY - eyeY;
  const startY = eyeY + dy * (start / distance);
  const k = (Math.abs(dy) * (fogDistance / distance)) / fog.scaleHeight;
  const mean = k < 1e-3 ? 1 - 0.5 * k : (1 - Math.exp(-k)) / k;
  return optical * (Math.exp(((fog.base ?? 0) - Math.min(startY, pointY)) / fog.scaleHeight) * mean);
}

/**
 * The share of the fog's colour the haze along a ray going below the horizon takes, red, green and blue, as the fog
 * shader computes it (KB-SKY-HAZEBELOW1): with `decay` k (`fog.lightDecay`, the haze's light falling as e^(-k tau) with
 * the vertical optical depth tau below the eye), a ray at sine of elevation `rayY` under 0 and of optical depth `optical`
 * (the fog's exponent: {@link fogOpticalDepth}, squared for 'exp2') takes (1 - e^(-x (1 + c))) / ((1 + c) (1 - e^(-x)))
 * with c = k (-rayY): 1 for a short ray, 1 / (1 + c) for a long one. Rays at or above the horizon take 1. The in-scatter
 * is integrated along the actual ray to the ground, as aerial perspective is (S. Hillaire, "A Scalable and Production
 * Ready Sky and Atmosphere Rendering Technique", EGSR 2020, https://doi.org/10.1111/cgf.14050; E. Bruneton and
 * F. Neyret, "Precomputed Atmospheric Scattering", EGSR 2008, https://doi.org/10.1111/j.1467-8659.2008.01245.x; A. J.
 * Preetham, P. Shirley and B. Smits, "A Practical Analytic Model for Daylight", SIGGRAPH 1999,
 * https://doi.org/10.1145/311535.311545), in place of the horizon's colour for every ray below it, which drew a fully
 * hazed far ground as one flat colour.
 * @example fogBelowLight([0.4, 0.45, 0.5], -0.37, 20); // about 0.87, 0.86 and 0.84: the far ground 22 degrees down is darker
 */
export function fogBelowLight(decay: readonly number[], rayY: number, optical: number): [number, number, number] {
  return [0, 1, 2].map((i) => {
    if (!(rayY < 0)) return 1;
    const c = (decay[i] ?? 0) * -rayY;
    if (optical < 1e-3) return 1 - 0.5 * c * optical;
    return (1 - Math.exp(-optical * (1 + c))) / ((1 + c) * (1 - Math.exp(-optical)));
  }) as [number, number, number];
}

/** Hillaire 2020 Table 1: Earth's Rayleigh scattering at sea level, per metre, red, green and blue. */
export const FOG_RAYLEIGH: readonly [number, number, number] = [5.802e-6, 1.3558e-5, 3.31e-5];

/**
 * The factor on the sky-coloured haze's colour, red, green and blue, as the fog shader computes it (KB-SKY-HAZETINT1):
 * with `rayleigh` the clear air's scattering per metre at sea level (`fog.rayleigh`), the haze's `density` per metre, an
 * eye `eyeY` metres up (the air thins by e every 8 km) and the fog's exponent `optical` x (opacity 1 - e^(-x)), each
 * channel takes (1 - e^(-x k)) / (1 - e^(-x)) with k = 1 + (rayleigh - rayleigh green) / density, held to 0.05 to 20:
 * k for a thin haze, 1 for one that hides fully. Green is always 1.
 * @example fogAirLight(FOG_RAYLEIGH, 4e-5, 3500, 0.6); // about [0.92, 1, 1.18]: the haze over far mountains is bluer
 */
export function fogAirLight(
  rayleigh: readonly number[],
  density: number,
  eyeY: number,
  optical: number,
): [number, number, number] {
  const thin = Math.exp(-Math.max(eyeY, 0) / 8000); // float division: the air's scale height
  return [0, 1, 2].map((i) => {
    const k = Math.min(20, Math.max(0.05, 1 + ((rayleigh[i] - rayleigh[1]) / density) * thin)); // float division
    return optical < 1e-4 ? k : (1 - Math.exp(-optical * k)) / (1 - Math.exp(-optical)); // float division
  }) as [number, number, number];
}

const HAZE_RANGES = [
  ['asymmetry', -0.99, 0.99],
  ['albedo', 0, 1],
  ['ambient', 0, 1],
] as const;
/** The scale height, metres, of the haze's light path when the fog has no `scaleHeight`: the sky's own haze layer. */
const HAZE_HEIGHT = 1200;

/** The aerosol options of a sky-coloured fog (`SkyFogOptions`). */
interface FogHazeOptions {
  asymmetry?: number;
  albedo?: number;
  ambient?: number;
  airlight?: 'haze' | 'horizon';
}

/**
 * The air mass of the sun's beam at sine of elevation `sunUp`: F. Kasten and A. T. Young, "Revised optical air mass
 * tables and approximation formula", Applied Optics 28, 1989, https://doi.org/10.1364/AO.28.004735, m = 1 / (sin h +
 * 0.50572 (h + 6.07995)^-1.6364) with h in degrees; 1 overhead, about 2.8 at 21 degrees and 37.92 at the horizon, where it is held for a sun below it (the formula fits
 * h >= 0 only; the sky's own zenith sun takes the light away below the horizon).
 */
function airMass(sunUp: number): number {
  const h = Math.max((Math.asin(Math.min(1, Math.max(-1, sunUp))) * 180) / Math.PI, 0);
  return 1 / (Math.sin((h * Math.PI) / 180) + 0.50572 * (h + 6.07995) ** -1.6364);
}
/** The diffusivity factor: diffuse light crosses a layer of vertical optical depth tau as e^(-1.66 tau). */
const DIFFUSIVITY = 1.66;

/**
 * The fog uniform's aerosol row (fog[20]) for `fog`, the zenith sun `zenithSun` in sky units (`Sky.zenithSun`) and the
 * sun at sine of elevation `sunUp`: the asymmetry g, Td (1 - albedo ambient), Ts albedo zenithSun and the air's green
 * Rayleigh scattering per unit density. The haze above the eye has vertical optical depth tau = density H (exact for an
 * exponential layer of scale height H, the `scaleHeight` or 1,200 m). The sun's beam crosses it on a slant, Ts =
 * e^(-tau m) (Beer-Lambert, m the Kasten-Young air mass); the sky's and the ground's diffuse light as Td = e^(-1.66 tau)
 * (the diffusivity factor: W. M. Elsasser, "Heat transfer by infrared radiation in the atmosphere", Harvard
 * Meteorological Studies 6, 1942; K. N. Liou, "An Introduction to Atmospheric Radiation", 2002, section 4.6). What
 * either loses becomes the thick fog's diffused light, the horizon's. All 0 for a fixed `color` or `airlight:
 * 'horizon'`, which draw the horizon's colour as before.
 */
function fogHazeUniform(
  fog: { density?: number; scaleHeight?: number; color?: unknown; rayleigh?: readonly number[] } & FogHazeOptions,
  zenithSun: number,
  sunUp = 1,
): [number, number, number, number] {
  if (fog.color || fog.airlight === 'horizon') return [0, 0, 0, 0];
  const density = fog.density ?? 0.01,
    tau = density * (fog.scaleHeight || HAZE_HEIGHT),
    albedo = fog.albedo ?? 0.9;
  return [
    fog.asymmetry ?? 0.8,
    Math.exp(-DIFFUSIVITY * tau) * (1 - albedo * (fog.ambient ?? 0.45)),
    Math.exp(-tau * airMass(sunUp)) * albedo * zenithSun,
    (fog.rayleigh ?? FOG_RAYLEIGH)[1] / Math.max(density, 1e-9), // float division: per unit of the haze's density
  ];
}

/**
 * The sky fog's colour along a ray, red, green and blue in sky units before the exposure, as the fog shader computes it
 * before its cloud, tint and below-the-eye factors (KB-FILMS-TREELINESTILLS1): `horizon` is the sky's colour toward the
 * ray at the horizon (`skyRadiance`), `sun` the sun in sky units (the sky's sunlight times `Sky.zenithSun`), `nu` the
 * cosine from the ray to the sun, `eyeY` the eye's height, `x` the fog's exponent (opacity 1 - e^(-x)) and `sunUp` the
 * sine of the sun's elevation (default 1, overhead).
 *
 * The haze's extinction is `density`; the clear air's green Rayleigh scattering at the eye's height is its share a and
 * keeps the horizon's light, as Koschmieder's law has it (H. Koschmieder, "Theorie der horizontalen Sichtweite", 1924).
 * The rest, m = 1 - a, is aerosol, whose light is its own source (S. Q. Duntley, "The reduction of apparent contrast by
 * the atmosphere", JOSA 1948, https://doi.org/10.1364/JOSA.38.000179): the sun times albedo times the Cornette-Shanks
 * phase at `asymmetry` (W. M. Cornette and J. G. Shanks, Applied Optics 1992, https://doi.org/10.1364/AO.31.003152), as
 * N. Hoffman and A. J. Preetham's in-scatter takes it ("Rendering Outdoor Light Scattering in Real Time", GDC 2002; A. J.
 * Preetham, P. Shirley and B. Smits, SIGGRAPH 1999, https://doi.org/10.1145/311535.311545), plus the sky's light
 * scattered more than once, `ambient` times albedo of the horizon's (the isotropic multiple-scattering term of S.
 * Hillaire, EGSR 2020, https://doi.org/10.1111/cgf.14050). For a level ray every phase function symmetric about it
 * takes half its ambient light from the sky above and half from the ground below; the sky's half is the mean of the
 * CIE clear sky's gradation over its hemisphere relative to the horizon, 1 - (e^(-b) - b E1(b)) = 0.5485 for type 12
 * (b = 0.32, CIE S 011/E:2003), and the ground's, 0.35 of the horizon, is judged on frames: so the default `ambient`
 * 0.45. The haze above the eye (vertical optical depth density H, H the `scaleHeight` or 1,200 m) dims the sun's beam
 * on its slant path and the diffuse light by the diffusivity factor (see fogHazeUniform); what they lose is the thick
 * fog's diffused light, the horizon's. Along the ray the source rises linearly in optical depth to the value at which an
 * unblocked ray is the horizon sky (E. Bruneton and F. Neyret's boundary, EGSR 2008,
 * https://doi.org/10.1111/j.1467-8659.2008.01245.x). Physics alone keeps the source constant along a level ray in a
 * level layer, which is the horizon's law; the rise is the closure that lets fully hazed ground meet the unhazed sky
 * above the horizon, judged on frames. So the haze colour is horizon - m w max(horizon - S, 0) with
 * w = x e^(-x) / (1 - e^(-x)): the local source for a short ray, the horizon exactly at full opacity, and never brighter
 * than the horizon. A fixed `color` or `airlight: 'horizon'` returns `horizon`.
 * @example fogHazeLight({ density: 6e-5 }, [0.45, 0.8, 1.1], [3, 3, 2.8], -0.93, 3870, 0.46); // darker than the horizon away from the sun
 */
export function fogHazeLight(
  fog: { density?: number; scaleHeight?: number; color?: unknown; rayleigh?: readonly number[] } & FogHazeOptions,
  horizon: readonly number[],
  sun: readonly number[],
  nu: number,
  eyeY: number,
  x: number,
  sunUp = 1,
): [number, number, number] {
  const [g, keep, lit, air] = fogHazeUniform(fog, 1, sunUp);
  if (!(keep + lit > 0)) return [horizon[0], horizon[1], horizon[2]];
  const q = Math.max(1 + g * g - 2 * g * nu, 0.01),
    phase = ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + nu * nu)) / ((2 + g * g) * q * Math.sqrt(q)),
    w = x < 1e-3 ? 1 - 0.5 * x : (x * Math.exp(-x)) / (1 - Math.exp(-x)), // float division
    m = 1 - Math.min(1, Math.max(0, air * Math.exp(-Math.max(eyeY, 0) / 8000))); // float division: the air's scale height
  return [0, 1, 2].map((i) => {
    const own = horizon[i] * (1 - keep) + lit * sun[i] * phase;
    return horizon[i] - m * w * Math.max(horizon[i] - own, 0);
  }) as [number, number, number];
}

/** Distance and height fog over the scene depth (`fog` option), in the sky's colour or a fixed one. */
export const fog: NonNullable<SkyFeatures['fog']> = {
  validate(fog) {
    if (fog?.color) finiteVector(fog.color, 3, 'Fog color');
    checkFireSpots(fog?.fireSpots, 'fog.fireSpots');
    if (fog?.rayleigh !== undefined) {
      finiteVector(fog.rayleigh, 3, 'Fog rayleigh');
      if (fog.rayleigh.some((k) => !(k >= 0) || !(k <= 1)))
        throw new RangeError('Invalid sky fog rayleigh; give three numbers from 0 to 1 per metre.');
    }
    if (fog?.lightDecay !== undefined) {
      finiteVector(fog.lightDecay, 3, 'Fog lightDecay');
      if (fog.lightDecay.some((k) => !(Math.fround(k) >= 0) || !Number.isFinite(Math.fround(k))))
        throw new RangeError('Invalid sky fog lightDecay; give three finite numbers of 0 or more.');
    }
    for (const [key, lo, hi] of HAZE_RANGES) {
      const v = fog?.[key];
      if (v !== undefined && !(typeof v === 'number' && v >= lo && v <= hi))
        throw new RangeError(`Invalid sky fog ${key}; give a number from ${lo} to ${hi}.`);
    }
    if (fog?.airlight !== undefined && fog.airlight !== 'haze' && fog.airlight !== 'horizon')
      throw new RangeError('Invalid sky fog airlight; give "haze" or "horizon".');
    if (
      typeof fog !== 'object' ||
      fog === null ||
      (fog.depth !== undefined && typeof fog.depth !== 'function') ||
      (fog.falloff !== undefined && fog.falloff !== 'exp' && fog.falloff !== 'exp2') ||
      !(Math.fround(fog.height ?? 0) >= 0) ||
      !Number.isFinite(Math.fround(fog.height ?? 0)) ||
      !Number.isFinite(Math.fround(fog.density ?? 0.01)) ||
      (fog.density ?? 0.01) < 0 ||
      (fog.density ?? 0.01) > 1 ||
      !Number.isFinite(Math.fround(fog.start ?? 40)) ||
      (fog.start ?? 40) < 0 ||
      !(Math.fround(fog.scaleHeight ?? 0) >= 0) ||
      !Number.isFinite(Math.fround(fog.scaleHeight ?? 0)) ||
      !Number.isFinite(Math.fround(fog.base ?? 0))
    )
      throw new RangeError(
        'Invalid sky fog; give an optional depth function, falloff "exp" or "exp2", height, start and scaleHeight of 0 or more, a finite base, and density from 0 to 1.',
      );
    if (fog.keepInput !== undefined && typeof fog.keepInput?.keep !== 'function')
      throw new RangeError('Invalid sky fog keepInput; give fogInputCapture() from @margoengine/sky/aov.');
  },
  create(code) {
    // The deck's light (clouds.ts overcastLight): the sky's own when it draws the clouds, else compiled in here.
    // A sky with a look sees its haze's colour through the low layer and its glow (look.ts hazeLayer,
    // KB-SKY-NIGHTRIDGE1); without one the fog's text is as it was.
    const hazed = code.includes('fn hazeLayer(') ? fragment.replace(PLAIN_HAZE, LAYER_HAZE) : fragment,
      shader =
        code +
        (code.includes('fn overcastLight(') ? '' : overcastLightWgsl) +
        (code.includes('fn deckAureole(') ? '' : deckStubsWgsl) +
        (code.includes('fn cloudSheet(')
          ? cloudedFill(hazed, code.includes('fn cloudSkyAbove(') ? 'cloudSkyAbove' : 'cloudSky')
          : hazed),
      values = new Float32Array(84),
      attachment: GPURenderPassColorAttachment = { view: undefined!, loadOp: 'load', storeOp: 'store' },
      descriptor: GPURenderPassDescriptor = { colorAttachments: [attachment] };
    let uniform: GPUBuffer | undefined,
      pipelines: GPURenderPipeline[] = [],
      binds: GPUBindGroup[] = [],
      bound: GPUTextureView | GPUTexture | undefined,
      key = '';
    return {
      draw(c, fog, entries, zenithSun = 0, sunUp = 1) {
        const target = sceneTarget(c);
        fog.keepInput?.keep(c);
        const depth = fog.depth ? fog.depth() : target?.resolvedDepth;
        if (!depth || (fog.density ?? 0.01) === 0) return;
        const samples = c.descriptor.multisample?.count ?? 1;
        if (
          !depth.format.startsWith('depth') ||
          depth.dimension !== '2d' ||
          depth.depthOrArrayLayers !== 1 ||
          depth.width !== c.width ||
          depth.height !== c.height ||
          !(depth.usage & GPUTextureUsage.TEXTURE_BINDING) ||
          (depth.sampleCount !== 1 && depth.sampleCount !== samples)
        )
          throw new RangeError('Sky fog requires matching sampleable scene depth');
        // A 4x capture resolves its 1x depth only when it presents, after this pass, so that texture still holds the last
        // frame: fog over it follows every silhouette a frame behind while the view turns. Read the capture's own samples.
        const live = target?.samples === 4 && target.resolvedDepth === depth ? target.depthSource : undefined,
          depthSamples = live ? 4 : depth.sampleCount,
          next = c.format + ':' + samples + ':' + depthSamples;
        uniform ??= c.device.createBuffer({ size: 336, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        if (key !== next) {
          // Per sample over multisampled depth: one draw reading sample_index, or at the compatibility level, which has
          // no sample_index, one masked draw per sample.
          const layer = depthSamples === 4 && compatTier(c.device) === 'webgl2';
          pipelines = (depthSamples === 1 ? [null] : perSample(c.device, samples)).map((sample) => {
            const source =
              depthSamples === 1
                ? shader
                : layer
                  ? shader
                      .replace('sceneDepth:texture_depth_2d', 'sceneDepth:texture_depth_multisampled_2d')
                      .replace('@fragment fn fogFragment', `${LAYER_CENTRE_FN}@fragment fn fogFragment`)
                      .replace(LAYER_DEPTH_READ, LAYER_CENTRE_DEPTH)
                  : sample !== null
                    ? shader
                        .replace('sceneDepth:texture_depth_2d', 'sceneDepth:texture_depth_multisampled_2d')
                        .replace('vec2i(i.position.xy),0', `vec2i(i.position.xy),${sample}`)
                    : shader
                        .replace('sceneDepth:texture_depth_2d', 'sceneDepth:texture_depth_multisampled_2d')
                        .replace('fogFragment(i:Vertex)', 'fogFragment(i:Vertex,@builtin(sample_index) sample:u32)')
                        .replace('vec2i(i.position.xy),0', 'vec2i(i.position.xy),i32(sample)');
            const module = c.device.createShaderModule({ code: source });
            return c.device.createRenderPipeline({
              layout: 'auto',
              vertex: { module, entryPoint: 'vertex' },
              fragment: {
                module,
                entryPoint: 'fogFragment',
                targets: [
                  {
                    format: c.format,
                    blend: {
                      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
                    },
                  },
                ],
              },
              multisample: sample === null ? c.descriptor.multisample : { count: samples, mask: 1 << sample },
            });
          });
          key = next;
          bound = undefined;
        }
        if (bound !== (live ?? depth)) {
          const view = live ?? depth.createView({ aspect: 'depth-only' });
          binds = pipelines.map((pipeline) =>
            c.device.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [...entries, { binding: 3, resource: view }, { binding: 4, resource: { buffer: uniform! } }],
            }),
          );
          bound = live ?? depth;
        }
        values[0] = fog.density ?? 0.01;
        values[1] = fog.start ?? 40;
        values[2] = +(fog.falloff === 'exp');
        values[3] = fog.height ?? 0;
        values.set(fog.color ?? [0, 0, 0], 4);
        values[7] = +!!fog.color;
        values[8] = fog.scaleHeight ?? 0;
        values[9] = fog.base ?? 0;
        // The air's blue-weighted share of a sky-coloured haze (KB-SKY-HAZETINT1): red and blue less green, per density.
        const air = fog.color ? [0, 0, 0] : (fog.rayleigh ?? FOG_RAYLEIGH),
          per = 1 / Math.max(values[0], 1e-9); // float division: per unit of the haze's density
        values[10] = (air[0] - air[1]) * per;
        values[11] = (air[2] - air[1]) * per;
        writeFireSpots(values, 12, fog.fireSpots);
        values.set(fog.lightDecay ?? [0, 0, 0], 76);
        values.set(fogHazeUniform(fog, zenithSun, sunUp), 80);
        c.device.queue.writeBuffer(uniform, 0, values as Float32Array<ArrayBuffer>);
        attachment.view = c.color;
        const pass = c.encoder.beginRenderPass(descriptor);
        applyView(pass, c);
        for (let i = 0; i < pipelines.length; i++) {
          pass.setPipeline(pipelines[i]);
          pass.setBindGroup(0, binds[i]);
          pass.draw(3);
        }
        pass.end();
      },
      release() {
        uniform?.destroy();
      },
    };
  },
};
