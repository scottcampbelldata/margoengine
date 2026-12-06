// The pupil's light reflex. How wide a pupil settles for a given light is Watson and Yellott's unified formula ("A
// unified formula for light-adapted pupil size", Journal of Vision 12(10):12, 2012), which combines the earlier fits by
// the light's corneal flux density F = L a M, luminance in cd/m^2 times the adapting field's area in deg^2 times 1 for
// two eyes (0.1 for one), into Stanley and Davies's diameter (Stanley and Davies, "The effect of field of view size on
// steady-state pupil diameter", Ophthalmic and Physiological Optics 15(6), 1995):
//   D_SD = 7.75 - 5.75 (F / 846)^0.41 / ((F / 846)^0.41 + 2)  mm,
// and corrects it for age, which shrinks the pupil less in the dark as people grow older:
//   D = D_SD + (y - 28.58) (0.02132 - 0.009562 D_SD)  mm, y the age in years (their fit holds from 20 to 83).
// The reflex starts after a latency of about 0.2 s, shorter for brighter flashes (Bergamin and Kardon, "Latency of the
// pupil light reflex: sample rate, stimulus intensity, and variation in normal subjects", Investigative Ophthalmology
// and Visual Science 44(4), 2003: 0.21 to 0.29 s). The pupil then constricts fast, most of the way in about 0.3 to 0.5 s,
// and dilates again slowly over seconds, since the sphincter's contraction is quick and the dilator's pull weak (Ellis,
// "The pupillary light reflex in normal subjects", British Journal of Ophthalmology 65(11), 1981; Loewenfeld, The Pupil,
// 1999). The follower is first order with its own time constant each way, from the light seen a latency ago. At rest the
// pupil drifts by a few tenths of a millimetre, the hippus, slowest under 1 Hz; it is a sum of seeded slow waves here,
// so a pupil looks the same at the same time on every run.

/** Options of {@link pupilDiameter}. */
export interface PupilSizeOptions {
  /** Age in years, 1 to 100 (the fit holds from 20 to 83). Default 28.58, where the age term is zero. */
  age?: number;
  /** Diameter of the bright field the eye sees, degrees, above 0 and at most 180. Default 60. */
  field?: number;
  /** Eyes that see the light, 1 or 2. Default 2. */
  eyes?: 1 | 2;
}
/** Options of {@link pupil}. */
export interface PupilOptions extends PupilSizeOptions {
  /** Luminance the eye sees, cd/m^2, above 0. Live. Default 100 (a lit room). */
  luminance?: number;
  /** Seconds before the reflex starts, 0 to 1. Default 0.22 (Bergamin and Kardon 2003). */
  latency?: number;
  /** Time constant of constriction, seconds, above 0. Default 0.12 (most of the way in about 0.35 s after the latency). */
  constrict?: number;
  /** Time constant of dilation, seconds, above 0. Default 1.1 (it takes seconds). */
  dilate?: number;
  /** Hippus, the resting drift's amplitude in mm, 0 to 1. Live. Default 0.12. */
  hippus?: number;
  /** Seed of the hippus, an integer. Default 1. */
  seed?: number;
}
/** What {@link pupil} returns: a pupil that follows its light. */
export interface Pupil {
  /** Luminance the eye sees, cd/m^2, above 0. Setting it starts the reflex. */
  luminance: number;
  /** The hippus amplitude, mm. */
  hippus: number;
  /** The diameter now, mm. */
  readonly diameter: number;
  /** The diameter the pupil is heading for at the luminance it has seen, mm. */
  readonly target: number;
  /** Seconds on the pupil's clock. */
  readonly time: number;
  /** Advances by `delta` seconds (0 to 10) and returns the diameter, mm. */
  update(delta: number): number;
  /** The diameter as a share of an iris `irisDiameter` mm wide (default 11.6), for `@margoengine/materials/eye`'s `pupil`. */
  share(irisDiameter?: number): number;
}

const check = (ok: boolean, message: string) => {
  if (!ok) throw new RangeError(message);
};
const sizeOptions = ({ age = 28.58, field = 60, eyes = 2 }: PupilSizeOptions) => {
  check(Number.isFinite(age) && age >= 1 && age <= 100, 'pupil age must be 1 to 100 years');
  check(Number.isFinite(field) && field > 0 && field <= 180, 'pupil field must be above 0 and at most 180 degrees');
  check(eyes === 1 || eyes === 2, 'pupil eyes must be 1 or 2');
  return { age, area: (Math.PI * field * field) / 4, both: eyes === 2 ? 1 : 0.1 };
};
const unified = (luminance: number, age: number, area: number, both: number) => {
  const f = ((luminance * area * both) / 846) ** 0.41,
    stanley = 7.75 - (5.75 * f) / (f + 2);
  return stanley + (age - 28.58) * (0.02132 - 0.009562 * stanley);
};

/**
 * The pupil diameter in mm a steady light settles to (Watson and Yellott's unified formula, 2012).
 * @example
 * pupilDiameter(100); // about 2.9 mm in a lit room, 60 degrees of it
 * pupilDiameter(0.01, { age: 70 }); // smaller in the dark at 70 than at 28
 */
export function pupilDiameter(luminance: number, options: PupilSizeOptions = {}): number {
  check(Number.isFinite(luminance) && luminance > 0, 'pupil luminance must be above 0 cd/m^2');
  const { age, area, both } = sizeOptions(options);
  return unified(luminance, age, area, both);
}

/**
 * A pupil that follows its light: set `luminance` and call `update(delta)` each frame. It starts after a latency,
 * constricts fast and dilates slowly, and drifts with the hippus.
 * @example
 * const p = pupil({ luminance: 100 });
 * p.luminance = 5000; // a bright light
 * p.update(0.5); // about 0.4 s later the pupil is most of the way down
 * eyeFeature.pupil = p.share();
 */
export function pupil(options: PupilOptions = {}): Pupil {
  const { age, area, both } = sizeOptions(options),
    {
      luminance: start = 100,
      latency = 0.22,
      constrict = 0.12,
      dilate = 1.1,
      hippus: firstHippus = 0.12,
      seed = 1,
    } = options;
  check(Number.isFinite(start) && start > 0, 'pupil luminance must be above 0 cd/m^2');
  check(Number.isFinite(latency) && latency >= 0 && latency <= 1, 'pupil latency must be 0 to 1 s');
  check(Number.isFinite(constrict) && constrict > 0, 'pupil constrict must be above 0 s');
  check(Number.isFinite(dilate) && dilate > 0, 'pupil dilate must be above 0 s');
  check(Number.isInteger(seed), 'pupil seed must be an integer');
  const hippusCheck = (v: number) => check(Number.isFinite(v) && v >= 0 && v <= 1, 'pupil hippus must be 0 to 1 mm');
  hippusCheck(firstHippus);
  // Three slow waves under 1 Hz, phases from the seed.
  const wave = (k: number) => {
    const x = Math.sin((seed + 1) * 12.9898 + k * 78.233) * 43758.5453;
    return (x - Math.floor(x)) * Math.PI * 2;
  };
  const phases = [wave(1), wave(2), wave(3)];
  let luminance = start,
    hippus = firstHippus,
    time = 0,
    settled = unified(start, age, area, both),
    target = settled;
  // The luminances seen, each with the time it began, oldest first; the reflex reads the one a latency ago.
  const seen: { at: number; value: number }[] = [{ at: -Infinity, value: settled }];
  const drift = () =>
    hippus *
    (0.55 * Math.sin(time * 2 * Math.PI * 0.31 + phases[0]) +
      0.3 * Math.sin(time * 2 * Math.PI * 0.57 + phases[1]) +
      0.15 * Math.sin(time * 2 * Math.PI * 0.13 + phases[2]));
  const self: Pupil = {
    get luminance() {
      return luminance;
    },
    set luminance(v: number) {
      check(Number.isFinite(v) && v > 0, 'pupil luminance must be above 0 cd/m^2');
      luminance = v;
      seen.push({ at: time, value: unified(v, age, area, both) });
    },
    get hippus() {
      return hippus;
    },
    set hippus(v: number) {
      hippusCheck(v);
      hippus = v;
    },
    get diameter() {
      return settled + drift();
    },
    get target() {
      return seen[seen.length - 1].value;
    },
    get time() {
      return time;
    },
    update(delta: number) {
      check(Number.isFinite(delta) && delta >= 0 && delta <= 10, 'pupil update takes 0 to 10 s');
      // Step through each change of the light the reflex reaches inside this step, so a long step gives what short
      // ones would.
      const end = time + delta;
      while (time < end) {
        while (seen.length > 1 && seen[1].at + latency <= time) seen.shift();
        target = seen[0].value;
        const next = seen.length > 1 ? Math.min(end, seen[1].at + latency) : end,
          step = next - time,
          tau = target < settled ? constrict : dilate;
        settled = target + (settled - target) * Math.exp(-step / tau);
        time = next;
      }
      return self.diameter;
    },
    share(irisDiameter = 11.6) {
      check(Number.isFinite(irisDiameter) && irisDiameter > 0, 'pupil share needs an iris diameter above 0 mm');
      return Math.min(0.9, Math.max(0.05, self.diameter / irisDiameter));
    },
  };
  return self;
}
