// Twilight: the light the sky still gives after the sun has set, from the U.S. Naval Observatory's measured
// illuminance against the sun's altitude and the colour of sunlight scattered down from the air above the shadow.
import { cloudTransmittance, moonlightColor } from './moonlight.js';
import { sunlight } from './atmosphere.js';

/**
 * The sun's illuminance in lux on a surface facing it, the sun at the zenith under a clear sky: 133,775 lux above the
 * air times e^-0.21 through it, 108,437 lux (Janiczek and DeYoung, USNO Circular 171, 1987). The sky's sun light is 1
 * at noon times `lighting.intensity`; give `intensity: SUN_ILLUMINANCE` for a scene lit in lux, as the moon is.
 */
export const SUN_ILLUMINANCE = 133775 * Math.exp(-0.21);

/**
 * Horizontal illuminance in lux from the twilight sky under a clear sky, for the sun `elevation` radians above the
 * horizon (negative below), with no direct sunlight: the sky term of P. M. Janiczek and J. A. DeYoung, "Computer
 * programs for sun and moon illuminance with contingent tables and diagrams", U.S. Naval Observatory Circular 171,
 * 1987. With X = 753.66156, U = sin h, S = asin(X cos h / (X + 1)) and M = X (cos S - U) + cos S, it is
 * 133,775 x 0.0289 e^(-0.042 M) (1 + (h + 90) U / 57.29578), h in degrees: 756 lux at sunset, 2.99 lux at the end of
 * civil twilight (-6 degrees), 0.0043 at the end of nautical twilight (-12), 7e-6 at astronomical (-18).
 * @throws RangeError for a non-finite elevation.
 * @example twilightIlluminance((-6 * Math.PI) / 180); // 2.99 lux
 */
export function twilightIlluminance(elevation: number): number {
  if (!Number.isFinite(elevation)) throw new RangeError('Invalid sun elevation; give finite radians.');
  const h = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, elevation)),
    u = Math.sin(h),
    x = 753.66156,
    c = Math.cos(Math.asin((x * Math.cos(h)) / (x + 1))),
    m = x * (c - u) + c;
  return 133775 * 0.0289 * Math.exp(-0.042 * m) * (1 + (((h * 180) / Math.PI + 90) * u) / 57.29578);
}

/**
 * How far a sky's sun and a scene's lamps disagree on light units, in powers of ten, or 0 when they agree within a
 * factor of 100. The sky's `lighting.intensity` is the zenith sun on level ground in the scene's units, so
 * `skyIntensity / SUN_ILLUMINANCE` is that scene's units per lux; lamps in photometric units (`@margoengine/clustered`
 * point and spot lights in candela) are drawn at `lampScale` (`Clustered.intensityScale`) units per candela. A sky at
 * the default intensity 1 with lamps at scale 1 is 5 powers of ten apart: each lamp stands 100,000 times too strong
 * against the daylight (KB-FITZ-LUXUNITS1). `Sky` warns once when it lights a scene whose Clustered lamps disagree.
 * @throws RangeError for a sky intensity or lamp scale that is not a finite number of 0 or more.
 * @example
 * lightUnitsMismatch(1, 1); // 5: a unitless sun against lamps in candela
 * lightUnitsMismatch(SUN_ILLUMINANCE, 1); // 0: both in lux and candela
 */
export function lightUnitsMismatch(skyIntensity: number, lampScale: number): number {
  if (![skyIntensity, lampScale].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0))
    throw new RangeError(
      'Invalid light units check; give a sky intensity and a lamp scale of finite numbers 0 or more.',
    );
  if (skyIntensity === 0 || lampScale === 0) return 0;
  const apart = Math.log10(skyIntensity / SUN_ILLUMINANCE / lampScale);
  return Math.abs(apart) > 2 ? Math.round(apart) : 0;
}

/** Options of {@link groundIlluminance}. */
export interface GroundIlluminanceOptions {
  /** Fraction of the sky the cloud hides, 0 clear to 1 overcast (Kasten and Czeplak's N/8). Default 0. */
  readonly cloudCover?: number;
  /** Haze of the air the sun's beam crosses, as the sky's `turbidity`. Default 2. */
  readonly turbidity?: number;
  /** Height of the ground above sea level in km, as {@link sunlight} takes it. Default 0.001 (1 m). */
  readonly altitude?: number;
}
const beam = new Float32Array(3);
/**
 * Horizontal illuminance in lux on level open ground for the sun `elevation` radians above the horizon (negative
 * below): what an incident-light meter laid flat reads, to expose a scene lit in lux (`lighting.intensity:
 * SUN_ILLUMINANCE`; `ev100FromIlluminance` of `@margoengine/clustered/units` turns it into a camera exposure). The
 * clear sky's light is the USNO measurement ({@link twilightIlluminance}), the sun's beam is {@link SUN_ILLUMINANCE}
 * times the largest channel the air passes ({@link sunlight}) on the ground's cosine, and under cloud the sum is
 * scaled by Kasten and Czeplak's global share ({@link cloudTransmittance}: a quarter under 8 oktas; F. Kasten and
 * G. Czeplak, Solar Energy 24(2):177-189, 1980). An overcast dusk with the sun 2.1 degrees up reads about 480 lux.
 * @throws RangeError for a non-finite elevation, turbidity or altitude, or a cloud cover outside 0 to 1.
 * @example
 * groundIlluminance((2.1 * Math.PI) / 180, { cloudCover: 1 }); // about 480 lux
 */
export function groundIlluminance(elevation: number, options: GroundIlluminanceOptions = {}): number {
  const { cloudCover = 0, turbidity = 2, altitude = 0.001 } = options;
  if (!Number.isFinite(turbidity) || !Number.isFinite(altitude))
    throw new RangeError('Invalid ground illuminance options; give a finite turbidity and altitude (km).');
  const up = Math.max(0, Math.sin(Math.max(-Math.PI / 2, Math.min(Math.PI / 2, elevation)))),
    sky = twilightIlluminance(elevation),
    sun = SUN_ILLUMINANCE * Math.max(...sunlight(up, altitude, turbidity, beam)) * up;
  return cloudTransmittance(cloudCover) * (sky + sun);
}

// The sun's height where the sky's night blend starts (Sky.nightFactor 0: the sun's y 0.08, 4.59 degrees up), and the
// clear level-ground light there, the level `autoIntensity` holds through the dusk.
const AUTO_EDGE = Math.asin(0.08);
let edgeLux = NaN;
/**
 * The sun strength (`lighting.intensity`) a sky lit `'auto'` takes for the sun `elevation` radians above the horizon:
 * `day` while the sun is 4.59 degrees up or higher, where the sky's night blend starts (its `nightFactor` 0),
 * then rising as the light on level ground falls, so the scene's level stays at the dusk's own, until it reaches the
 * lux scale ({@link SUN_ILLUMINANCE}: one unit a lux), where it stays all night. The light on level ground is
 * {@link groundIlluminance} under a clear sky: the sun's beam and the U.S. Naval Observatory's measured sky illuminance
 * (P. M. Janiczek and J. A. DeYoung, U.S. Naval Observatory Circular 171, 1987), so the scale follows the measured
 * twilight curve, continuous and without a step. It keeps every light the sky gives inside half-float range: the sun
 * in the day's units, the moon (0.27 lux full, 2.5e-6 of the noon sun) on the lux scale, far above the half-float
 * subnormal floor (6.1e-5) it fell under at intensity 1 to 6, when the night dome drew black. With `day` 1 it reaches
 * the lux scale with 0.04 lux on the ground, the sun 9.97 degrees down (756 lux and 5.76 at sunset).
 * @throws RangeError for a non-finite elevation, or a `day` that is not a finite number above 0.
 * @example
 * autoIntensity(Math.PI / 2); // 1: noon in the day's units
 * autoIntensity((-20 * Math.PI) / 180); // SUN_ILLUMINANCE: night on the lux scale
 */
export function autoIntensity(elevation: number, day = 1): number {
  if (!Number.isFinite(elevation)) throw new RangeError('Invalid sun elevation; give finite radians.');
  if (!(typeof day === 'number' && Number.isFinite(day) && day > 0))
    throw new RangeError('Invalid day intensity; give a finite number above 0.');
  if (Number.isNaN(edgeLux)) edgeLux = groundIlluminance(AUTO_EDGE);
  return Math.max(day, Math.min(SUN_ILLUMINANCE, (day * edgeLux) / groundIlluminance(elevation)));
}

// The sky's air (Hillaire 2020 Table 1, the ozone tent of Bruneton 2017, as atmosphere-luts.ts): Rayleigh per km at sea
// level, 8 km scale height; ozone per km at its 25 km peak, falling to 0 15 km either side; Earth 6,360 km.
const RAYLEIGH = [0.005802, 0.013558, 0.0331],
  OZONE = [0.00065, 0.001881, 0.000085],
  R = 6360;
const ozone = (h: number) => Math.max(0, 1 - Math.abs(h - 25) / 15);
let cached = NaN;
const CIVIL = (6 * Math.PI) / 180;
const color: [number, number, number] = [0, 0, 0],
  sum = [0, 0, 0];
/**
 * The colour of the twilight sky's light (linear sRGB, largest channel 1) for the sun `depression` radians below the
 * horizon, before the eye's night shift: sunlight scattered once by the air over the observer. Each height
 * of the zenith column the sun still reaches scatters by Rayleigh's law the sunlight left after its grazing path
 * through the air and the ozone layer, which then crosses the column below. The ozone's Chappuis band takes the
 * orange out of the long grazing path, which is why the twilight sky is blue, not yellow (E. O. Hulburt,
 * "Explanation of the brightness and color of the sky, particularly the twilight sky", JOSA 43(2):113-118, 1953).
 * Past the end of civil twilight (6 degrees) the colour holds: the shadow then stands 35 km over the observer, the
 * single-scattered light comes from thin air reached only by grazing, reddened beams, and multiply scattered light
 * takes over, which single scattering cannot follow; there the light is dim enough that the eye's night shift
 * (twilightLightColor) makes it the night's blue, as measured: bluest in nautical twilight (M. Spitschan, G. K.
 * Aguirre, D. H. Brainard and A. M. Sweeney, "Variation of outdoor illumination as a function of solar elevation and
 * light pollution", Scientific Reports 6:26756, 2016). Recomputed only when the depression changes.
 * @throws RangeError for a non-finite depression.
 */
export function twilightColor(depression: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  if (!Number.isFinite(depression)) throw new RangeError('Invalid sun depression; give finite radians.');
  const d = Math.max(0, Math.min(CIVIL, depression));
  if (d !== cached) {
    const sin = Math.sin(d);
    sum.fill(0);
    let below = 0;
    for (let z = 0.5; z < 100; z++) {
      const r = R + z;
      below += ozone(z - 0.5);
      // The sunbeam to this height passes below the ground: the Earth's shadow.
      if (r * Math.cos(d) < R) continue;
      // Along the beam from the point toward the sun, down to its lowest point and out of the air, in 4 km steps.
      let air = 0,
        layer = 0;
      for (let s = 2; s < 2400; s += 4) {
        const h = Math.sqrt(r * r + s * s - 2 * r * s * sin) - R;
        if (h > 100) break;
        air += Math.exp(-h / 8) * 4;
        layer += ozone(h) * 4;
      }
      // Scattered at z and carried down the column below (8 (1 - e^(-z/8)) km of sea-level air).
      const down = 8 * (1 - Math.exp(-z / 8));
      for (let i = 0; i < 3; i++)
        sum[i] += RAYLEIGH[i] * Math.exp(-z / 8 - RAYLEIGH[i] * (air + down) - OZONE[i] * (layer + below));
    }
    const peak = Math.max(sum[0], sum[1], sum[2]) || 1;
    for (let i = 0; i < 3; i++) color[i] = sum[i] / peak;
    cached = d;
  }
  out[0] = color[0];
  out[1] = color[1];
  out[2] = color[2];
  return out;
}

/**
 * The colour of twilight as the eye sees it at `illuminance` lux: {@link twilightColor} shifted toward the night's
 * blue by the rule moonlight follows (Jensen et al. 2000, {@link moonlightColor}).
 */
export function twilightLightColor(
  depression: number,
  illuminance: number,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] {
  return moonlightColor(illuminance, out, twilightColor(depression, out));
}
