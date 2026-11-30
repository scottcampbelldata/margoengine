// Scene presets: a day preset's sky and light with the fog and the post effects that suit it, attached in one call.
// The sky is `Sky` from @margoengine/sky with the day preset's options and sky fog; the post is a `PostStack` of
// `Bloom` and `Tonemap`, whose depth the fog reads. Every value lives on the parts' own options, so a scene can be
// fine-tuned after it is attached, and `set` switches all of it at once.
import type { EngineKernel } from '@margoengine/core';
import { MargoError } from '@margoengine/math/errors';
import { Bloom } from '@margoengine/post/bloom';
import { PostStack } from '@margoengine/post/stack';
import { Sky } from './index.js';
import { Tonemap, type TonemapCurve } from '@margoengine/tonemap';
import { NightVision } from '@margoengine/tonemap/night';
import { SUN_ILLUMINANCE } from './twilight.js';
import { DAY_PRESETS, applyDayPreset, dayPreset, dayPresetNames, type DayPreset } from './day-presets.js';

/** The scene preset names, the day preset names: `noon`, `goldenHour`, `overcast` and `dawn`. */
export const scenePresetNames = dayPresetNames;
/** One of {@link scenePresetNames}. */
export type ScenePresetName = (typeof scenePresetNames)[number];

/** What a scene preset holds: a day preset, fog, bloom and a display grade. */
export interface ScenePreset {
  /** Sky, sun and sky light (`@margoengine/sky/day-presets`). */
  readonly day: DayPreset;
  /** Sky fog over the scene depth, exponential (`1 - exp(-density x distance)`): density per metre, 0 for none. */
  readonly fog: number;
  /** Bloom strength (0 to 4) and the HDR level it starts from. */
  readonly bloom: { readonly strength: number; readonly threshold: number };
  /**
   * Display grade (`Tonemap` options): exposure in stops, contrast, white balance in Kelvin and vignette, and the display
   * curve (the presets give `'agx'`; left out, Tonemap's own default, `'neutral'`).
   */
  readonly tonemap: {
    readonly curve?: TonemapCurve;
    readonly exposure: number;
    readonly contrast: number;
    readonly temperature: number;
    readonly vignette: number;
  };
  /**
   * Present: the scene meters its own light every frame (as `PresetScene.attach`'s `meter: true`) and sets the exposure
   * `compensation` stops (-16 to 16) from the reading, a negative value under it; `tonemap.exposure` is then only the
   * first frames' exposure, before the first reading. `sunScene` gives its nights `{ compensation: -2 }`.
   */
  readonly meter?: { readonly compensation: number };
}

// Margo design values. Fog density from the visibility it gives (Koschmieder 1924: an object fades to 2% contrast at
// 3.912 / density metres): noon's clear air about 20 km, golden hour's haze 10 km, overcast 2 km, dawn's mist 600 m.
// Exposure is metered, as an incident-light meter sets a camera: the light falling on level open ground (the sun's beam
// and the sky's diffuse light, as the scene is shaded with them) is read, and the exposure set so that an 18% grey
// card under it lands on 0.18, the middle grey AgX's log encoding is centred on (Sobotka et al. 2023; it draws sRGB
// 118). ISO 2720:1974 (photographic exposure meters, the incident calibration constant C about 250 against the
// reflected meter's K = 12.5) gives the reflectance an incident reading places at the reflected meter's middle grey as
// pi K / C, about 0.16, near the 18% card; the sunny-16 rule (EV 15 at ISO 100 for about 100 klux) is the same reading
// of horizontal daylight. The values below are `meter()` at each preset's own sun on a real GPU (night-check scenes,
// NVIDIA Ampere: level ground of albedo 1 at luminance 1.753 at noon, 0.0898 golden hour, 0.2817 overcast, 0.0422
// dawn; read 2026-11-30 after KB-SKY-LOWSUNLEVEL1 made the low sun's sky light fall as USNO's measured sky does, dawn's
// again once its diffuse floor no longer stood above that light (KB-SKY-DAWNFLOOR1, 4.17 to 4.25), and all four again
// once every turbidity drew the one measured sky light (KB-SKY-TURBIDLEVEL1: noon -0.83 to -0.81, golden hour 2.95 to
// 3.48, overcast 1.42 to 1.83, dawn 4.25 to 4.57; level ground before it 1.78, 0.129, 0.374 and 0.0525); the
// 2026-11-29 readings, 0.245, 0.43 and 0.19, put the golden hour ground 0.72 of noon's on screen and dawn's 0.55,
// KB-SCENES-METERSTALE1), so a grey card reads the same on screen in every preset and the frame keeps its colour:
// overcast's former +2.3, set on Neutral by eye, put sand 1.1 stops over its reading, where AgX runs bright warm colour
// toward white (KB-SKY-AGXSAND1). A scene that moves the sun (a date and hour) attaches with `meter: true`. Golden hour is warmed a little more and dawn cooled a little (white balance), and both
// get a soft vignette and more bloom around the low sun. Every preset draws on AgX (T. J. Sobotka et al., AgX, the
// Blender 4.0 default view transform, 2023), not Tonemap's default Khronos PBR Neutral (Khronos Group, "PBR Neutral
// Tone Mapping", 2024): Neutral subtracts a toe offset from each channel below 0.08, so under warm sun, fire or a warm
// white balance the smallest channel goes to 0 (55.9 percent of non-dark pixels on a fire-lit Timber Valley frame, 0.03
// under AgX; KB-SCENES-NEUTRALCLIP1), and a film that mixes preset and AgX shots would switch curve between them.
const METERED = { noon: -0.81, goldenHour: 3.48, overcast: 1.83, dawn: 4.57 } as const;
// The card an incident reading is taken for and the value it lands on: 18% grey on AgX's middle grey 0.18.
const METER_GREY = 0.18,
  METER_CARD = 0.18;
/**
 * The exposure in stops an incident-light meter gives for the light on level ground: `level` is that ground's radiance
 * per unit albedo (irradiance over pi, linear RGB, in the engine light's units), and the result puts an 18% grey card
 * under it on 0.18, AgX's middle grey. `PresetScene.meter()` reads `level` from the sky and the engine's sun.
 * @throws RangeError for a `level` that is not three finite numbers >= 0 with some light.
 * @example
 * meteredExposure([1.69, 1.78, 1.98]); // about -0.83: clear noon
 */
export function meteredExposure(level: readonly [number, number, number]): number {
  if (!Array.isArray(level) || level.length !== 3 || level.some((v) => !(Number.isFinite(v) && v >= 0)))
    throw new RangeError('meteredExposure needs the level ground light as three finite numbers >= 0');
  // Rec. 709 luminance: the engine lights in linear Rec. 709.
  const y = 0.2126 * level[0] + 0.7152 * level[1] + 0.0722 * level[2];
  if (!(y > 0)) throw new RangeError('meteredExposure needs some light on the ground (all three values are 0)');
  return Math.log2(METER_GREY / (METER_CARD * y));
}
const scene = (p: ScenePreset): ScenePreset =>
  Object.freeze({ ...p, bloom: Object.freeze({ ...p.bloom }), tonemap: Object.freeze({ ...p.tonemap }) });
// The luminance one scene-linear unit stands for, cd/m2, for night vision: a white Lambertian surface under E engine
// units reads E / pi, its luminance E_lux / pi, so a unit is SUN_ILLUMINANCE / intensity cd/m2 (1 on the lux scale).
const unitLuminance = (intensity: number) => SUN_ILLUMINANCE / Math.max(intensity, 1e-6);
/** The four scene presets. Frozen; copy one with `{...SCENE_PRESETS.noon, fog: 0.001}` to make another. */
export const SCENE_PRESETS: Readonly<Record<ScenePresetName, ScenePreset>> = Object.freeze({
  noon: scene({
    day: DAY_PRESETS.noon,
    fog: 3.912 / 20000,
    bloom: { strength: 0.03, threshold: 1.5 },
    tonemap: { curve: 'agx', exposure: METERED.noon, contrast: 1, temperature: 6500, vignette: 0 },
  }),
  goldenHour: scene({
    day: DAY_PRESETS.goldenHour,
    fog: 3.912 / 10000,
    bloom: { strength: 0.08, threshold: 1 },
    tonemap: { curve: 'agx', exposure: METERED.goldenHour, contrast: 1.05, temperature: 7200, vignette: 0.15 },
  }),
  overcast: scene({
    day: DAY_PRESETS.overcast,
    fog: 3.912 / 2000,
    bloom: { strength: 0.02, threshold: 1.5 },
    tonemap: { curve: 'agx', exposure: METERED.overcast, contrast: 0.95, temperature: 6500, vignette: 0 },
  }),
  dawn: scene({
    day: DAY_PRESETS.dawn,
    fog: 3.912 / 600,
    bloom: { strength: 0.06, threshold: 1 },
    tonemap: { curve: 'agx', exposure: METERED.dawn, contrast: 1, temperature: 6000, vignette: 0.15 },
  }),
});

// Margo design values for the night (KB-SCENES-NIGHTSUN1, KB-SKY-NIGHTGAIN1). A night is lit on the lux scale, one
// engine unit a lux (`intensity: SUN_ILLUMINANCE`), so the moon's measured 0.27 lux and a fire's or lamp's real light
// meet on one scale and moonlit ground (about 0.1 a unit) stays far inside half-float range (at the day presets'
// intensity 5 it is about 4e-6 a unit, a subnormal). Its exposure is metered from the light actually there, as the
// day presets' are (ISO 2720:1974, photographic exposure meters: the reflected-light equation N^2 / t = L S / K with
// K = 12.5 and the incident one N^2 / t = E S / C with C about 250 read the same 18% card; see the day presets above),
// and set two stops under the reading, the usual day-for-night practice: a night exterior is shot or graded 1.5 to 2.5
// stops under the normal exposure, so it reads dark and keeps its shapes (American Cinematographer Manual, 10th ed.,
// ASC Press 2013, "Day-for-Night"; B. Brown, "Cinematography: Theory and Practice", 3rd ed., Routledge 2016, on night
// exteriors: underexposed against the meter, not lit to day levels). A moonlit scene is about 17 stops under a sunlit
// one (a full moon gives about 0.3 lux against about 100,000 for the sun; the exposure-value tables, Kodak Professional
// Photoguide, put a moonlit landscape near EV -3 against EV 15 in sun), more than a picture can show and still be read,
// so the meter brings it up and the compensation takes it back down. The stored exposure is the reading for a clear
// full moon at the zenith (0.2675 lux on the ground, Krisciunas and Schaefer 1991, eq. 20) less the two stops, kept
// only until the first reading. Film shows night darker and bluer than day but legible (H. W. Jensen, S. Premoze,
// P. Shirley, W. B. Thompson, J. A. Ferwerda and M. M. Stark, "Night Rendering", University of Utah UUCS-00-016, 2000;
// W. B. Thompson, P. Shirley and J. A. Ferwerda, "A Spatial Post-Processing Algorithm for Images of Night Scenes",
// JGT 7(1), 2002: a night picture is darker, bluer and less saturated, and keeps its contrast): a night scene adds
// `NightVision` (`@margoengine/tonemap/night`) keyed to the scene's real luminance, and the white balance stays cool
// (5,600 K, as the snowNight kit) so moonlight reads blue and firelight orange, with the golden hour's vignette and
// more bloom round the moon and any fire.
/** Stops from the meter a `sunScene` night is exposed by default: two under, the day-for-night practice. */
export const NIGHT_COMPENSATION = -2;
const MOON_ZENITH_LUX = 0.2675;
const nightGrade = (compensation: number) =>
  Object.freeze({
    curve: 'agx' as const,
    exposure:
      meteredExposure([MOON_ZENITH_LUX / Math.PI, MOON_ZENITH_LUX / Math.PI, MOON_ZENITH_LUX / Math.PI]) + compensation,
    contrast: 1.05,
    temperature: 5600,
    vignette: 0.2,
  });
const NIGHT_BLOOM = Object.freeze({ strength: 0.08, threshold: 1 });

/**
 * The scene preset for a sun at `azimuth` and `elevation` (degrees, as `@margoengine/sky/sun`'s `sunPath` gives them),
 * with the sun where it is: `noon`'s look with the sun 20 degrees up or more, `goldenHour`'s below that, and with the sun
 * below the horizon a moonlit night: the sky draws its stars and moon and the moon lights the scene (`dayPreset` turns
 * both on for a sun below the horizon), lit on the lux scale (`intensity: SUN_ILLUMINANCE`) and metered every frame,
 * `nightCompensation` stops from the reading (default {@link NIGHT_COMPENSATION}, two under, as day for night), under
 * a cooler grade with night vision. A fresh frozen preset each call.
 * @throws RangeError for an azimuth outside -360 to 360, an elevation outside -90 to 90 or a `nightCompensation`
 * outside -16 to 16.
 * @example
 * const { azimuth, elevation } = sunPath({ latitude: degrees(47.5), dayOfYear: 232, hour: 22 });
 * PresetScene.attach(engine, sunScene(azimuth.degrees, elevation.degrees));
 */
export function sunScene(
  azimuth: number,
  elevation: number,
  { nightCompensation = NIGHT_COMPENSATION }: { nightCompensation?: number } = {},
): ScenePreset {
  if (!(azimuth >= -360 && azimuth <= 360) || !(elevation >= -90 && elevation <= 90))
    throw new RangeError(
      'Invalid sunScene sun; give an azimuth from -360 to 360 and an elevation from -90 to 90 degrees.',
    );
  if (!(typeof nightCompensation === 'number' && nightCompensation >= -16 && nightCompensation <= 16))
    throw new RangeError('Invalid sunScene nightCompensation; give stops from -16 to 16 (default -2, two under).');
  const base = elevation >= 20 ? SCENE_PRESETS.noon : SCENE_PRESETS.goldenHour;
  if (elevation >= 0) return scene({ ...base, day: Object.freeze({ ...base.day, azimuth, elevation }) });
  return scene({
    ...SCENE_PRESETS.noon,
    day: Object.freeze({ ...DAY_PRESETS.noon, intensity: SUN_ILLUMINANCE, azimuth, elevation }),
    bloom: NIGHT_BLOOM,
    tonemap: nightGrade(nightCompensation),
    meter: Object.freeze({ compensation: nightCompensation }),
  });
}

/** A preset name or a {@link ScenePreset}. */
export type ScenePresetInput = ScenePresetName | ScenePreset;

const CURVES: readonly unknown[] = ['agx', 'acescg', 'neutral', 'reinhard', 'cineon', 'linear'];
const resolve = (input: ScenePresetInput): ScenePreset => {
  if (typeof input === 'string') {
    if (!Object.hasOwn(SCENE_PRESETS, input))
      throw new RangeError(`Unknown scene preset "${input}"; use one of ${scenePresetNames.join(', ')}.`);
    return SCENE_PRESETS[input];
  }
  const p = input,
    ok = (v: unknown, low: number, high: number) => typeof v === 'number' && v >= low && v <= high;
  if (
    typeof p !== 'object' ||
    p === null ||
    typeof p.day !== 'object' ||
    !ok(p.fog, 0, 1) ||
    !ok(p.bloom?.strength, 0, 4) ||
    !ok(p.bloom?.threshold, 0, 1e6) ||
    !ok(p.tonemap?.exposure, -16, 16) ||
    !ok(p.tonemap?.contrast, 0, 4) ||
    !ok(p.tonemap?.temperature, 1667, 25000) ||
    !ok(p.tonemap?.vignette, 0, 1) ||
    (p.tonemap.curve !== undefined && !CURVES.includes(p.tonemap.curve)) ||
    (p.meter !== undefined && (typeof p.meter !== 'object' || p.meter === null || !ok(p.meter.compensation, -16, 16)))
  )
    throw new RangeError(
      'Invalid scene preset; give a day preset, fog 0..1, bloom strength 0..4 and threshold >= 0, and tonemap exposure -16..16, contrast 0..4, temperature 1667..25000, vignette 0..1, a curve of agx, acescg, neutral, reinhard, cineon or linear (or none), and a meter compensation of -16..16 if any.',
    );
  return p;
};

let meters = 0;

/** Options of {@link ExposureMeter}. */
export interface ExposureMeterOptions {
  /** Stops from the reading, -16 to 16, a negative value under it (default 0; a night is {@link NIGHT_COMPENSATION}). */
  compensation?: number;
  /**
   * Stops added at night, -16 to 16, by the sky's day/night blend (`Sky.nightFactor`: none by day, all of it at night),
   * so a sky that moves through day and night is exposed under at night without a step at dusk (default 0; the
   * day-for-night practice is {@link NIGHT_COMPENSATION}).
   */
  night?: number;
  /**
   * Night vision to key to the luminance a scene unit stands for, `SUN_ILLUMINANCE / Sky.intensity` cd/m2 (1 on the
   * lux scale), before each reading. Optional; the meter does not add it to the tonemap's extensions.
   */
  nightVision?: NightVision;
}

/**
 * An incident-light meter for any sky and grade: reads the light the last drawn frame was shaded with on level open
 * ground (the sky's diffuse light, `sky.irradiance()`, plus the engine sun's or moon's beam at its height) and sets
 * `tonemap.options.exposure` to {@link meteredExposure} of it plus `compensation`, as `PresetScene` meters its presets.
 * `start()` meters before every frame (one reading at a time, so the exposure follows from the frame after a reading),
 * `meter()` once. A page with its own sky and post stack exposes a night as the presets do, from the light there, not
 * by a figure set by eye (KB-SKY-NIGHTGAIN1). When the sky's scale moves (an `'auto'` lighting intensity at dusk and
 * dawn), the running meter moves the exposure with it before every frame, by log2 of the old intensity over the new,
 * so the picture does not step while a reading is on its way, and a reading taken at one scale is applied at the next.
 * @throws RangeError for a `compensation` or `night` outside -16 to 16.
 * @example
 * const meter = ExposureMeter.attach(engine, sky, tonemap, { compensation: NIGHT_COMPENSATION });
 * // ... later
 * meter.dispose();
 */
export class ExposureMeter implements Disposable {
  /** Live options; `compensation` may be changed between frames. */
  readonly options: { compensation: number; night: number; nightVision?: NightVision };
  private plugin?: string;
  // The sky intensity the tonemap's exposure was last set for: the meter moves the exposure with the sky's scale.
  private scale = NaN;
  private reading?: Promise<unknown>;
  private disposed = false;

  constructor(
    private readonly engine: EngineKernel,
    private readonly sky: Sky,
    private readonly tonemap: Tonemap,
    { compensation = 0, night = 0, nightVision }: ExposureMeterOptions = {},
  ) {
    for (const stops of [compensation, night])
      if (!(typeof stops === 'number' && stops >= -16 && stops <= 16))
        throw new RangeError('Invalid ExposureMeter compensation or night; give stops from -16 to 16 (default 0).');
    this.options = { compensation, night, nightVision };
  }

  /** A meter that meters before every frame from now on: `new ExposureMeter(...).start()`. */
  static attach(engine: EngineKernel, sky: Sky, tonemap: Tonemap, options: ExposureMeterOptions = {}): ExposureMeter {
    return new ExposureMeter(engine, sky, tonemap, options).start();
  }

  /** True while it meters before every frame. */
  get running(): boolean {
    return this.plugin !== undefined;
  }

  /**
   * Meters before every frame until `stop()` or `dispose()`; a frame drawn while a reading is read keeps the exposure
   * it has.
   * @throws MargoError `'disposed'` after `dispose()`.
   */
  start(): this {
    if (this.disposed) throw new MargoError('disposed', 'This ExposureMeter was disposed; attach a new one.');
    if (this.plugin) return this;
    const name = `exposure-meter-${++meters}`;
    this.engine.use({
      name,
      setup() {},
      onPreUpdate: () => {
        if (this.disposed) return;
        this.key();
        this.follow();
        if (this.reading) return;
        this.reading = this.meter()
          .catch((error: unknown) => this.engine.onError(error))
          .finally(() => (this.reading = undefined));
      },
    });
    this.plugin = name;
    return this;
  }

  /** Stops metering before every frame; the exposure stays at the last reading. */
  stop(): this {
    if (this.plugin) this.engine.removePlugin(this.plugin);
    this.plugin = undefined;
    return this;
  }

  // Keys night vision to the luminance one scene unit stands for at the sky's lighting intensity.
  private key(): void {
    const v = this.options.nightVision;
    if (v) v.options.luminance = unitLuminance(this.sky.intensity);
  }

  // Moves the exposure with the sky's scale since it was set: a picture lit at `now` instead of `scale` draws now /
  // scale as bright, so the exposure takes log2(scale / now) and the picture holds.
  private follow(): void {
    const now = this.sky.intensity,
      t = this.tonemap.options,
      e = t.exposure ?? 0;
    if (this.scale > 0 && now > 0 && now !== this.scale && Number.isFinite(e))
      t.exposure = Math.max(-16, Math.min(16, e + Math.log2(this.scale / now)));
    this.scale = now;
  }

  /**
   * Meters once from the light the last drawn frame was shaded with and sets `tonemap.options.exposure` to the reading
   * plus `compensation`, held within Tonemap's -16 to 16 (16 with no light at all, as a meter at the end of its range,
   * instead of throwing every frame). Resolves the exposure in stops, or undefined (exposure unchanged) before the
   * sky's first lit frame.
   * @throws MargoError `'disposed'` after `dispose()`; the signal's reason when aborted.
   */
  async meter({ signal }: { signal?: AbortSignal } = {}): Promise<number | undefined> {
    if (this.disposed) throw new MargoError('disposed', 'This ExposureMeter was disposed; attach a new one.');
    this.key();
    const at = this.sky.intensity,
      sky = await this.sky.irradiance([0, 1, 0], { signal });
    if (!sky || this.disposed) return undefined;
    // The sky's light was read at the scale of the frame it was asked of, the engine's beam is this frame's: both are
    // taken to this frame's scale, which the exposure is then set for.
    const now = this.sky.intensity,
      k = at > 0 && now > 0 ? now / at : 1,
      { direction: d, radiance: c } = this.engine.lighting,
      length = Math.hypot(d[0], d[1], d[2]),
      beam = length > 0 ? (d[3] * Math.max(0, d[1] / length)) / Math.PI : 0,
      level = [k * sky[0] + beam * c[0], k * sky[1] + beam * c[1], k * sky[2] + beam * c[2]] as [
        number,
        number,
        number,
      ],
      y = 0.2126 * level[0] + 0.7152 * level[1] + 0.0722 * level[2],
      o = this.options,
      exposure = Math.max(
        -16,
        Math.min(
          16,
          (y > 0 ? meteredExposure(level) : Infinity) + o.compensation + (o.night ? o.night * this.sky.nightFactor : 0),
        ),
      );
    this.tonemap.options.exposure = exposure;
    this.scale = now;
    return exposure;
  }

  /** Stops metering. Safe to call twice. */
  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/**
 * A whole look in one call: sky, sun and sky light, fog, bloom and a display grade. `PresetScene.attach(engine, name)`
 * adds a `Sky` (`sky`), and a `PostStack` (`post`) of `Bloom` (`bloom`) and `Tonemap` (`tonemap`); the sky's fog reads
 * the stack's depth. Change the parts' `options` to fine-tune, `set` to switch the whole scene, `dispose` (or `using`)
 * to remove all of it. WebGPU only, as the post stack.
 * @example
 * const scene = PresetScene.attach(engine, 'goldenHour');
 * scene.set('overcast');
 */
export class PresetScene implements Disposable {
  readonly sky: Sky;
  readonly bloom: Bloom;
  readonly tonemap: Tonemap;
  readonly post: PostStack;
  /**
   * Night vision (`@margoengine/tonemap/night`), keyed every frame to the luminance a scene unit stands for (the sky's
   * `lighting.intensity`). In `tonemap.options.extensions`, first, while the preset's sun is below the horizon; keep it
   * there when adding extensions of your own (`[...extensions, grade]`).
   */
  readonly nightVision: NightVision;
  private disposed = false;
  private meterAlways = false;
  private exposureMeter!: ExposureMeter;

  /**
   * Attaches the scene's sky and post stack to `engine`. With `meter: true` the scene meters its own light before
   * every frame (see {@link PresetScene.meter}): the exposure follows a sun or weather the scene moves, from the frame
   * after the reading. Default off: the preset's stored exposure, which is that reading at the preset's own sun; a
   * preset with `meter` (a `sunScene` night) meters every frame either way, with its compensation.
   * @throws RangeError for an unknown name or invalid preset, or a `meter` that is not a boolean.
   */
  static attach(engine: EngineKernel, input: ScenePresetInput, options: { meter?: boolean } = {}): PresetScene {
    if (options.meter !== undefined && typeof options.meter !== 'boolean')
      throw new RangeError('PresetScene meter must be true or false');
    const scene = new PresetScene(engine, resolve(input));
    scene.meterAlways = options.meter === true;
    scene.metering0();
    return scene;
  }

  // Starts or stops the per-frame meter for the current preset.
  private metering0(): void {
    const on = this.meterAlways || this.preset.meter !== undefined;
    if (on && !this.exposureMeter.running) this.exposureMeter.start();
    else if (!on && this.exposureMeter.running) this.exposureMeter.stop();
  }

  private constructor(
    private readonly engine: EngineKernel,
    private preset: ScenePreset,
  ) {
    this.bloom = new Bloom({ strength: preset.bloom.strength, threshold: preset.bloom.threshold });
    this.tonemap = new Tonemap({ ...preset.tonemap });
    this.nightVision = new NightVision({
      luminance: unitLuminance(preset.day.intensity),
      fov: () => engine.camera.fov,
    });
    this.night(preset);
    this.post = PostStack.attach(engine, [this.bloom, this.tonemap]);
    this.sky = Sky.attach(engine, { ...dayPreset(preset.day), fog: this.fog(preset.fog) });
    this.exposureMeter = new ExposureMeter(engine, this.sky, this.tonemap, {
      compensation: preset.meter?.compensation ?? 0,
      nightVision: this.nightVision,
    });
  }

  // Night vision first in the extensions while the sun is below the horizon, out of them by day; others kept.
  private night(p: ScenePreset): void {
    const others = (this.tonemap.options.extensions ?? []).filter((x) => x !== this.nightVision);
    this.nightVision.options.luminance = unitLuminance(p.day.intensity);
    this.tonemap.options.extensions = p.day.elevation < 0 ? [this.nightVision, ...others] : others;
  }

  private fog(density: number) {
    return { depth: () => this.post.depthTexture, density, start: 0, falloff: 'exp' as const };
  }

  /**
   * Switches the whole scene to a preset: the sky, light and fog (other sky options kept), bloom and grade.
   * Nothing is re-created.
   * @throws RangeError for an unknown name or invalid preset; MargoError `'disposed'` after `dispose()`.
   */
  set(input: ScenePresetInput): this {
    if (this.disposed) throw new MargoError('disposed', 'This PresetScene was disposed; attach a new one.');
    const p = resolve(input);
    applyDayPreset(this.sky, p.day);
    this.sky.options.fog = this.fog(p.fog);
    Object.assign(this.bloom.options, p.bloom);
    Object.assign(this.tonemap.options, p.tonemap);
    // A preset without a curve takes Tonemap's own, not the last preset's.
    if (p.tonemap.curve === undefined) delete this.tonemap.options.curve;
    this.preset = p;
    this.exposureMeter.options.compensation = p.meter?.compensation ?? 0;
    this.night(p);
    this.metering0();
    return this;
  }

  /**
   * Meters the exposure from the light the last drawn frame was shaded with, as an incident-light meter on level open
   * ground: the sky's diffuse light there (`sky.irradiance()`) plus the engine sun's beam at its height, and sets
   * `tonemap.options.exposure` to it (see {@link meteredExposure}) plus the preset's `meter.compensation` (two stops
   * under at a `sunScene` night, 0 otherwise). Call it after the scene's sun is set and a frame is
   * drawn, and again when the sun or the weather moves, or attach with `meter: true`; the presets' own exposures are
   * this reading at their own sun. Resolves the exposure in stops, held within Tonemap's -16 to 16 (16 with no light
   * at all), or undefined (exposure unchanged) before the sky's first lit frame.
   * @throws MargoError `'disposed'` after `dispose()`; the signal's reason when aborted.
   * @example
   * const day = { ...DAY_PRESETS.overcast, elevation: 14 };
   * const scene = PresetScene.attach(engine, { ...SCENE_PRESETS.overcast, day });
   * engine.render({ delta: 0 });
   * await scene.meter(); // the exposure for a November sun 14 degrees up, about 2.95
   */
  async meter({ signal }: { signal?: AbortSignal } = {}): Promise<number | undefined> {
    if (this.disposed) throw new MargoError('disposed', 'This PresetScene was disposed; attach a new one.');
    return this.exposureMeter.meter({ signal });
  }

  /** Removes the sky and the post stack from the engine. Safe to call twice. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.exposureMeter.dispose();
    this.sky.dispose();
    this.post.dispose();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
