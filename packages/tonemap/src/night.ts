// Night vision for Tonemap: what a viewer adapted to a dark scene sees, on scene-linear colour after exposure, white
// balance and local exposure and before the display curve. From:
// - H. W. Jensen, S. Premoze, P. Shirley, W. B. Thompson, J. A. Ferwerda and M. M. Stark, "Night Rendering", University
//   of Utah tech. report UUCS-00-016, 2000 (https://users.cs.utah.edu/docs/techreports/2000/pdf/UUCS-00-016.pdf),
//   section 3.1, and its journal form W. B. Thompson, P. Shirley and J. A. Ferwerda, "A Spatial Post-Processing
//   Algorithm for Images of Night Scenes", Journal of Graphics Tools 7(1):1-12, 2002: the rod saturation
//   s = 3 t^2 - 2 t^3, t = (log10 Y + 2) / 2.6 clamped to 0..1 (Y in cd/m2: fully scotopic below 0.01, fully photopic
//   above 10^0.6, about 4), the chromaticity moved toward a blue (xb, yb) = (0.25, 0.25) by 1 - s, and the luminance
//   Y' = k (1 - s) V + s Y, V the scotopic luminance and k the ratio of Y to V for a white field.
// - G. W. Larson, H. Rushmeier and C. Piatko, "A Visibility Matching Tone Reproduction Operator for High Dynamic Range
//   Scenes", IEEE TVCG 3(4):291-306, 1997 (https://graphics.cs.yale.edu/sites/default/files/1997tvcg_hdr_tonemapping.pdf):
//   eq. 13, V = Y (1.33 (1 + (Y + Z) / X) - 1.68), their least-squares fit to the Macbeth chart, and eq. 15, Shaler's
//   foveal acuity R(La) = 17.25 atan(1.4 log10 La + 0.35) + 25.72 cycles per degree. With eq. 13, D65 white has
//   V / Y = 2.5727, so k = 1 / 2.5727 = 0.38869 keeps a white field's luminance (Jensen et al.'s 0.4468 is the ratio for
//   the true scotopic V of their white, which eq. 13 does not reproduce).
// - Adaptation: Jensen et al. take s per pixel. A viewer adapted to daylight does not see a dark shadow with rods, so
//   here s is the larger of the pixel's and the adaptation's: the luminance the picture shows as middle grey, 0.18
//   2^-exposure in scene units (the exposure sets the eye's adaptation, as Ferwerda, Pattanaik, Shirley and Greenberg,
//   "A Model of Visual Adaptation for Realistic Image Synthesis", SIGGRAPH 1996, key their operator to it). A day
//   picture (adaptation above 10^0.6 cd/m2) is returned unchanged; at night a lamp bright enough for cones keeps its
//   colour while the dark around it goes to rod vision.
// - Loss of detail (Thompson et al. 2002 section 3.2): a Gaussian blur of standard deviation
//   sigma = sigma0 (g_strong - g) / g_strong, g the gradient of the local luminance (here of log10 Y, per pixel), so
//   strong edges stay sharp and texture goes; sigma0 makes the finest grating the eye resolves at that luminance
//   (Shaler's R) barely visible: a Gaussian's response exp(-2 pi^2 sigma^2 f^2) falls to 5% at f = R when
//   sigma0 = sqrt(ln 20 / 2) / (pi R) = 0.3894 / R degrees. The blur is taken on 17 taps, the centre and two rings of
//   eight at sigma and 2 sigma weighted by the Gaussian times the ring's radius (Margo quadrature).
//   Each tap is also weighted by its likeness to the centre, exp(-(log10 Y_tap - log10 Y)^2 / (2 g_strong^2)): the
//   range kernel of a bilateral filter (C. Tomasi and R. Manduchi, "Bilateral Filtering for Gray and Color Images",
//   ICCV 1998, https://doi.org/10.1109/ICCV.1998.710815), in log luminance as F. Durand and J. Dorsey take it to keep a
//   tone operator's blur from making halos ("Fast Bilateral Filtering for the Display of High-Dynamic-Range Images",
//   SIGGRAPH 2002, https://doi.org/10.1145/566654.566574). Without it the pixels beside a strong edge blurred across it
//   while the edge's own pixels stayed sharp, so every edge drew a one-pixel rim (KB-TONEMAP-NIGHTHALO1: the
//   Fitzgerald's whitecaps outlined in bright lines). g_strong is the range's sigma: a step of a strong edge's size
//   between the centre and a tap is a step across an edge.
// Margo choices: `edge` (g_strong) defaults to 0.1 decades per pixel, as Thompson et al. set theirs by eye; the
// neighbours of the blur are read from the scene texture with exposure but without local exposure. At or above the
// photopic limit (s = 1) a pixel is returned unchanged, so day frames are exactly as without the extension. The film
// grain of Thompson et al. 2002 is left to Tonemap's `grain`.
import { rangeError, typeError } from '../../shared/errors.js';
import type { TonemapExtension } from './index.js';

/** Options of {@link NightVision}; the object is kept and read every frame. */
export interface NightVisionOptions {
  /**
   * The scene's photometric scale: the luminance in cd/m2 of a scene-linear value of 1 before exposure, 1e-9 to 1e9.
   * Default 1e4 (a sunlit scene in Margo's relative units, sky about 0.1 to 1, reads 1,000 to 10,000 cd/m2: middle grey
   * at exposure 0 is 1,800 cd/m2, photopic, so nothing changes). Set it from the scene's real light: a moonlit overcast whose sky is 0.008 in scene units and 3e-4 cd/m2
   * in the world takes 0.04.
   */
  luminance?: number;
  /** The CIE 1931 xy chromaticity a fully scotopic pixel takes, each 0.01 to 0.6. Default [0.25, 0.25] (Jensen et al. 2000). */
  blue?: readonly [number, number];
  /** Loss of detail at low light (Shaler's acuity), true or false. Default true. */
  acuity?: boolean;
  /** The view's vertical field of view in degrees, 1 to 179, which sets the blur in pixels. Default 45. A function is read every frame. */
  fov?: number | (() => number);
  /** The gradient of log10 luminance per pixel at which an edge stays sharp, 0.001 to 10. Default 0.1. */
  edge?: number;
}

/** CIE XYZ (D65) of linear Rec.709 / sRGB (IEC 61966-2-1). */
const TO_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];
/** Linear Rec.709 / sRGB of CIE XYZ (D65), the inverse of TO_XYZ. */
const TO_RGB = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252];
/** Ratio of Y to Larson et al.'s V for D65 white (V / Y = 1.33 (1 + (1 + 1.08883) / 0.95047) - 1.68). */
export const SCOTOPIC_WHITE = 1 / (1.33 * (1 + (1 + 1.08883) / 0.95047) - 1.68);

/** Scotopic luminance of CIE XYZ (Larson, Rushmeier and Piatko 1997, eq. 13), 0 where X is 0. */
export function scotopicLuminance(x: number, y: number, z: number): number {
  return x > 0 ? Math.max(0, y * (1.33 * (1 + (y + z) / x) - 1.68)) : 0;
}

/** Rod saturation s at luminance `y` cd/m2: 0 fully scotopic (below 0.01), 1 fully photopic (above 10^0.6). */
export function mesopicWeight(y: number): number {
  const t = Math.min(1, Math.max(0, (Math.log10(Math.max(y, 1e-30)) + 2) / 2.6));
  return t * t * (3 - 2 * t);
}

/** Shaler's foveal acuity at adaptation luminance `y` cd/m2, cycles per degree (Larson et al. 1997, eq. 15). */
export function acuity(y: number): number {
  return 17.25 * Math.atan(1.4 * Math.log10(Math.max(y, 1e-30)) + 0.35) + 25.72;
}

/**
 * The colour a viewer sees for scene-linear Rec.709 `rgb` (before exposure) whose value 1 is `luminance` cd/m2, under
 * `exposure` stops: the CPU twin of the shader's per-pixel step (without the blur). Unchanged when the adaptation,
 * 0.18 2^-exposure luminance, or the pixel itself is at or above the photopic limit.
 */
export function nightColor(
  rgb: readonly [number, number, number],
  luminance: number,
  exposure = 0,
  blue: readonly [number, number] = [0.25, 0.25],
): [number, number, number] {
  if (mesopicWeight(0.18 * 2 ** -exposure * luminance) >= 1) return [rgb[0], rgb[1], rgb[2]];
  const [r, g, b] = rgb.map((v) => Math.max(0, v)) as [number, number, number];
  const X = TO_XYZ[0] * r + TO_XYZ[1] * g + TO_XYZ[2] * b,
    Y = TO_XYZ[3] * r + TO_XYZ[4] * g + TO_XYZ[5] * b,
    Z = TO_XYZ[6] * r + TO_XYZ[7] * g + TO_XYZ[8] * b,
    s = Math.max(mesopicWeight(Y * luminance), mesopicWeight(0.18 * 2 ** -exposure * luminance));
  if (s >= 1) return [rgb[0], rgb[1], rgb[2]];
  const w = X + Y + Z;
  if (!(w > 0)) return [0, 0, 0];
  const x = (1 - s) * blue[0] + (s * X) / w,
    yc = (1 - s) * blue[1] + (s * Y) / w,
    Yn = SCOTOPIC_WHITE * (1 - s) * scotopicLuminance(X, Y, Z) + s * Y,
    Xn = (x * Yn) / yc,
    Zn = ((1 - x - yc) * Yn) / yc;
  return [0, 1, 2].map((i) => Math.max(0, TO_RGB[3 * i] * Xn + TO_RGB[3 * i + 1] * Yn + TO_RGB[3 * i + 2] * Zn)) as [
    number,
    number,
    number,
  ];
}

const m3 = (m: number[]) =>
  `mat3x3f(${[0, 1, 2].map((c) => [0, 1, 2].map((r) => m[3 * r + c].toFixed(7)).join(',')).join(',')})`;

const code = (b: number) => `
struct NightVision${b} {a:vec4f,b:vec4f}
@group(0) @binding(${b}) var<uniform> night${b}:NightVision${b};
fn nightTap${b}(at:vec2i)->vec3f {
 let size=vec2i(textureDimensions(scene));var c=clean(textureLoad(scene,clamp(at,vec2i(0),size-1),0).rgb);
 if(p.settings.x==1.0){c=acescgToSRGB(c);}
 return max(c,vec3f(0))*exp2(p.grade.x);
}
fn nightLog${b}(c:vec3f,scale:f32)->f32 {return log10(max(dot(c,vec3f(${TO_XYZ.slice(3, 6).join(',')}))*scale,1e-12));}
fn log10(x:f32)->f32 {return log2(x)*0.30102999566;}
fn nightVision${b}(input:vec3f,at:vec2i)->vec3f {
 let n=night${b};let scale=n.a.x*exp2(-p.grade.x);
 var c=max(input,vec3f(0));
 let toXYZ=${m3(TO_XYZ)};let toRGB=${m3(TO_RGB)};
 let adapt=clamp((log10(0.18*n.a.x*exp2(-p.grade.x))+2.0)/2.6,0.0,1.0);
 let la=nightLog${b}(c,scale);
 if(adapt>=1.0||la>=0.6){return input;}
 if(n.a.w>0.0){
  // Shaler's acuity at this luminance and the blur that hides finer detail (0.3894 / R degrees), less at strong edges.
  let r=max(17.25*atan(1.4*la+0.35)+25.72,0.5);
  let ppd=f32(textureDimensions(scene).y)/n.b.x;
  let gx=nightLog${b}(nightTap${b}(at+vec2i(1,0)),scale)-nightLog${b}(nightTap${b}(at-vec2i(1,0)),scale);
  let gy=nightLog${b}(nightTap${b}(at+vec2i(0,1)),scale)-nightLog${b}(nightTap${b}(at-vec2i(0,1)),scale);
  let g=0.5*length(vec2f(gx,gy));
  let sigma=0.3894/r*ppd*max(0.0,(n.b.y-g)/n.b.y);
  if(sigma>0.5){
   // Taps across a strong edge are left out (a range weight on log luminance, sigma_r = edge): the edge's own pixels
   // stay sharp, so a neighbour that averaged across it drew a bright or dark one-pixel rim beside it (KB-TONEMAP-NIGHTHALO1).
   var sum=c;var weight=1.0;let range=-0.5/(n.b.y*n.b.y);
   for(var k=0;k<8;k++){
    let a=f32(k)*0.78539816;let d=vec2f(cos(a),sin(a));
    let near=nightTap${b}(at+vec2i(round(d*sigma)));let far=nightTap${b}(at+vec2i(round(d*2.0*sigma)));
    let dn=nightLog${b}(near,scale)-la;let df=nightLog${b}(far,scale)-la;
    let wn=0.60653066*exp(range*dn*dn);let wf=0.27067057*exp(range*df*df);
    sum+=near*wn+far*wf;weight+=wn+wf;
   }
   c=sum/weight;
  }
 }
 let xyz=toXYZ*c;let y=max(xyz.y,0.0);
 let t=max(adapt,clamp((log10(max(y*scale,1e-12))+2.0)/2.6,0.0,1.0));let s=t*t*(3.0-2.0*t);
 let w=xyz.x+xyz.y+xyz.z;if(w<=0.0){return vec3f(0);}
 var v=0.0;if(xyz.x>0.0){v=max(0.0,y*(1.33*(1.0+(y+xyz.z)/xyz.x)-1.68));}
 let x=mix(n.a.y,xyz.x/w,s);let yc=mix(n.a.z,y/w,s);
 let lum=${SCOTOPIC_WHITE.toFixed(7)}*(1.0-s)*v+s*y;
 return max(toRGB*vec3f(x*lum/yc,lum,(1.0-x-yc)*lum/yc),vec3f(0));
}`;

function number(value: unknown, name: string, lo: number, hi: number): number {
  if (typeof value !== 'number' || !(value >= lo && value <= hi))
    throw rangeError(
      `NightVision ${name} must be a number from ${lo} to ${hi}, not ${String(value)}; pass a value in that range`,
      'arguments',
    );
  return value;
}

/**
 * Night vision for {@link Tonemap}: rod vision's loss of colour, its blue shift and Purkinje shift (blues stay bright,
 * reds go dark) and its loss of fine detail, keyed to the scene's real luminance through `luminance` (cd/m2 per scene
 * unit). Pixels the eye sees in daylight (above about 4 cd/m2) are left exactly as they are; mesopic ones (0.01 to 4)
 * take part of it; scotopic ones (below 0.01) all of it. Give it to Tonemap's `extensions`; change `night.options`
 * any time (read every frame, no recompile). One uniform buffer, which the Tonemap owns.
 * @throws RangeError or TypeError for an option out of range or of the wrong shape (checked now and every frame).
 */
export class NightVision implements TonemapExtension {
  readonly key = 'night';
  private readonly buffer = new Float32Array(8);
  constructor(readonly options: NightVisionOptions = {}) {
    this.values();
  }
  patch(shader: string, binding: number): string {
    const output = shader.includes('if(p.settings.z==1.0){'),
      at = output ? 'if(p.settings.z==1.0){' : 'var color:vec3f;';
    if (!shader.includes(at))
      throw rangeError(
        'NightVision found no display curve to run before; use it only in Tonemap extensions',
        'arguments',
      );
    const call = `hdr=nightVision${binding}(hdr,vec2i(pos.xy));`;
    // One log10 helper for every NightVision in the shader.
    const body = shader.includes('fn log10(')
      ? code(binding).replace(/\nfn log10\(x:f32\)->f32 \{[^\n]*\}/, '')
      : code(binding);
    return shader.replace(at, `${call}\n  ${at}`) + body;
  }
  values(): Float32Array {
    const o = this.options;
    if (typeof o !== 'object' || o === null)
      throw typeError('NightVision options must be an object; pass {} for the defaults', 'arguments');
    const blue = o.blue ?? [0.25, 0.25];
    if (!Array.isArray(blue) || blue.length !== 2)
      throw typeError('NightVision blue must be an [x, y] chromaticity', 'arguments');
    const fov = typeof o.fov === 'function' ? o.fov() : (o.fov ?? 45),
      v = this.buffer;
    v[0] = number(o.luminance ?? 1e4, 'luminance', 1e-9, 1e9);
    v[1] = number(blue[0], 'blue x', 0.01, 0.6);
    v[2] = number(blue[1], 'blue y', 0.01, 0.6);
    if (o.acuity !== undefined && typeof o.acuity !== 'boolean')
      throw typeError('NightVision acuity must be true or false', 'arguments');
    v[3] = o.acuity === false ? 0 : 1;
    v[4] = number(fov, 'fov', 1, 179);
    v[5] = number(o.edge ?? 0.1, 'edge', 0.001, 10);
    return v;
  }
}
