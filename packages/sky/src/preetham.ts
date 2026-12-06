import type { SkyFeatures } from './base.js';
// Perez distribution, its turbidity coefficients and the zenith luminance and chromaticity polynomials: Preetham,
// Shirley & Smits 1999, Appendix A.2; XYZ to linear sRGB matrix: IEC 61966-2-1. The 0.05 luminance scale, the
// horizon fade smoothstep(-0.2, 0.05, sun.y) and the 0.01 / 0.001 clamps are Margo tuning.
// The fitted y distribution brightens less than x toward the horizon, so near it (and below a sun some 45 degrees up)
// the model's chromaticity falls up to 0.019 below the CIE daylight locus y = -3x^2 + 2.87x - 0.275 (CIE 15,
// daylight) and the horizon draws pink (noon, turbidity 2: linear RGB 0.83, 0.785, 0.994). Measured daylight, which
// that locus fits, does not fall on its pink side, so y is kept at or above it; where the fit already is, nothing changes.
// Below a turbidity of about 1.65 the luminance distribution's normaliser (1 + A e^B at the zenith) turns negative and the
// sky draws black, and just above it the horizon blows out (turbidity 1.7: 3.0 at the horizon, 0.76 at 2), so the
// model reads turbidity below 2 as 2, where the fit is smooth again. Bruneton uses the value as given.
import { twilightIlluminance } from './twilight.js';

const perez = (theta: number, gamma: number, a: number, b: number, c: number, d: number, e: number): number =>
  (1 + a * Math.exp(b / Math.max(0.01, Math.cos(theta)))) * (1 + c * Math.exp(d * gamma) + e * Math.cos(gamma) ** 2);
// The fit's horizontal illuminance in its own units for the sun `z` radians from the zenith: the luminance of the WGSL
// below (without the 0.05 scale and the level) integrated over the sky on a 24 x 48 grid.
function fitIlluminance(z: number, t: number): number {
  const yz = Math.max(
      0.001,
      (4.0453 * t - 4.971) * Math.tan((4 / 9 - t / 120) * (Math.PI - 2 * z)) - 0.2155 * t + 2.4192,
    ),
    a = [
      0.1787 * t - 1.463,
      -0.3554 * t + 0.4275,
      -0.0227 * t + 5.3251,
      0.1206 * t - 2.5771,
      -0.067 * t + 0.3703,
    ] as const,
    zero = perez(0, z, ...a),
    sz = Math.sin(z),
    cz = Math.cos(z),
    rows = 24,
    cols = 48;
  let e = 0;
  for (let i = 0; i < rows; i++) {
    const theta = ((i + 0.5) / rows) * (Math.PI / 2),
      st = Math.sin(theta),
      ct = Math.cos(theta);
    for (let j = 0; j < cols; j++) {
      const phi = ((j + 0.5) / cols) * 2 * Math.PI,
        gamma = Math.acos(Math.max(-1, Math.min(1, st * Math.cos(phi) * sz + ct * cz)));
      e += ((yz * perez(theta, gamma, ...a)) / zero) * ct * st;
    }
  }
  return e * (Math.PI / 2 / rows) * ((2 * Math.PI) / cols);
}
let levelKey = '',
  levelValue = 1;
/**
 * The level the Preetham sky's luminance takes for a sun `elevation` radians up, so the clear sky's light on level ground
 * falls with the sun as measured (KB-SKY-LOWSUNLEVEL1): 1 at the zenith sun and turbidity 2, where the sky is calibrated
 * to its noon share (Erbs, Klein and Duffie 1982), and below it the measured sky illuminance's fall from the zenith sun (the sky term
 * of P. M. Janiczek and J. A. DeYoung, U.S. Naval Observatory Circular 171, 1987, `twilightIlluminance`) over the fit's
 * own fall. Preetham's zenith luminance and its Perez distribution hold the sky's light nearly level as the sun sinks:
 * at turbidity 2 the fit's sky gives 58 percent of its zenith-sun light with the sun 2 degrees up, the measured sky 11
 * percent, so a low-sun scene was lit about five times too bright (A. J. Preetham, P. Shirley and B. Smits, "A practical
 * analytic model for daylight", SIGGRAPH 1999; G. Zotti, A. Wilkie and W. Purgathofer, "A critical review of the
 * Preetham skylight model", WSCG 2007, who found its luminance off most for low suns; J. T. Kider et al., "A framework
 * for the experimental comparison of solar and skydome illumination", ACM TOG 33(6), 2014). The distribution and colour
 * stay the fit's. Every turbidity is held to that one measured light (KB-SKY-TURBIDLEVEL1): a turbidity above 2 draws
 * its own distribution and colour at the clear sky's level-ground light, so the level is under 1 even at the zenith sun
 * (about 0.23 at turbidity 8). The sun under 0.57 degrees takes the level at 0.57, where the fit's own horizon fade takes over.
 * @throws RangeError for a non-finite elevation or turbidity.
 * @example preethamLevel((2 * Math.PI) / 180); // about 0.19
 */
export function preethamLevel(elevation: number, turbidity = 2): number {
  if (!Number.isFinite(elevation) || !Number.isFinite(turbidity))
    throw new RangeError('Invalid sun elevation or turbidity; give finite numbers.');
  const t = Math.max(2, turbidity),
    h = Math.max(Math.asin(0.01), Math.min(Math.PI / 2, elevation)),
    key = `${h} ${t}`;
  if (key === levelKey) return levelValue;
  // One measured anchor for every turbidity (KB-SKY-TURBIDLEVEL1): the clear sky's zenith-sun light, turbidity 2's,
  // where the 0.05 scale is calibrated. Until 2026-11-30 each turbidity was anchored to its own zenith-sun light, and
  // the fit's zenith luminance with the sun overhead grows with turbidity (4.42 times at 8 against 2), so a hazy sky
  // kept the haze's overhead gain at every height: the Fitzgerald dusk (turbidity 8, sun 2.1 degrees up) lit level
  // ground about 4.4 times the measured sky. USNO Circular 171's sky illuminance is one measured curve against sun
  // height; turbidity shapes the drawn sky's distribution and colour, not its light on level ground.
  const measured = twilightIlluminance(h) / twilightIlluminance(Math.PI / 2),
    fit = fitIlluminance(Math.PI / 2 - h, t) / fitIlluminance(0, 2);
  levelKey = key;
  levelValue = measured / fit;
  return levelValue;
}

/** Preetham analytic day model (the default `model`); needs no precomputed tables. */
export const preetham: NonNullable<SkyFeatures['preetham']> = {
  level: preethamLevel,
  wgsl: `fn perez(theta:f32,gamma:f32,a:f32,b:f32,c:f32,d:f32,e:f32)->f32{return (1.0+a*exp(b/max(0.01,cos(theta))))*(1.0+c*exp(d*gamma)+e*cos(gamma)*cos(gamma));}
fn preetham(w:vec3f,s:vec3f)->vec3f {
 let t=max(2.0,frame.settings.z);let theta=acos(clamp(w.y,0.01,1.0));let gamma=acos(clamp(dot(w,s),-1.0,1.0));let z=acos(clamp(s.y,0.01,1.0));let z2=z*z;let z3=z2*z;
 let yz=max(0.001,(4.0453*t-4.9710)*tan((4.0/9.0-t/120.0)*(3.14159265-2.0*z))-0.2155*t+2.4192);
 let xz=(0.00166*z3-0.00375*z2+0.00209*z)*t*t+(-0.02903*z3+0.06377*z2-0.03202*z+0.00394)*t+0.11693*z3-0.21196*z2+0.06052*z+0.25886;
 let zz=(0.00275*z3-0.00610*z2+0.00317*z)*t*t+(-0.04214*z3+0.08970*z2-0.04153*z+0.00516)*t+0.15346*z3-0.26756*z2+0.06670*z+0.26688;
 let y=yz*perez(theta,gamma,0.1787*t-1.4630,-0.3554*t+0.4275,-0.0227*t+5.3251,0.1206*t-2.5771,-0.0670*t+0.3703)/perez(0.0,z,0.1787*t-1.4630,-0.3554*t+0.4275,-0.0227*t+5.3251,0.1206*t-2.5771,-0.0670*t+0.3703)*0.05*frame.clouds.w;
 let x=xz*perez(theta,gamma,-0.0193*t-0.2592,-0.0665*t+0.0008,-0.0004*t+0.2125,-0.0641*t-0.8989,-0.0033*t+0.0452)/perez(0.0,z,-0.0193*t-0.2592,-0.0665*t+0.0008,-0.0004*t+0.2125,-0.0641*t-0.8989,-0.0033*t+0.0452);
 let chroma=max(-3.0*x*x+2.87*x-0.275,zz*perez(theta,gamma,-0.0167*t-0.2608,-0.0950*t+0.0092,-0.0079*t+0.2102,-0.0441*t-1.6537,-0.0109*t+0.0529)/perez(0.0,z,-0.0167*t-0.2608,-0.0950*t+0.0092,-0.0079*t+0.2102,-0.0441*t-1.6537,-0.0109*t+0.0529));
 let xyz=vec3f(x*y/max(chroma,0.001),y,(1.0-x-chroma)*y/max(chroma,0.001));
 return max(vec3f(0),mat3x3f(vec3f(3.2406,-0.9689,0.0557),vec3f(-1.5372,1.8758,-0.2040),vec3f(-0.4986,0.0415,1.0570))*xyz)*smoothstep(-0.2,0.05,s.y);
}
`,
};
