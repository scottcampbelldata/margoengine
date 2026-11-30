// One call that applies a look family by name through each package's own apply function. The families are plain values
// of each package's settings rows, kept in each package's LOOKS table (`SKY_LOOKS.natural`, `SKY_LOOKS.animatedFeature`,
// `WATER_LOOKS.animatedFeature` and so on, and the ground-material multipliers `BIOME_LOOKS` of biomes); this entry only
// picks the entry by name and hands it to the package's apply function, for each part of the scene the caller gives. It
// adds no look values of its own.
import { SKY_LOOKS, applySkySettings } from '@margoengine/sky/settings';
import { WATER_LOOKS, applyWaterSettings } from '@margoengine/water/settings';
import { TERRAIN_LOOKS, applyTerrainSettings } from '@margoengine/terrain/settings';
import { WEATHER_LOOKS, applyWeatherSettings } from '@margoengine/weather/settings';
import { ENVIRONMENT_LOOKS, applyEnvironmentSettings } from '@margoengine/environment/settings';
import {
  FLAME_LOOKS,
  SAND_LOOKS,
  SMOKE_LOOKS,
  applyFlameSettings,
  applySandSettings,
  applySmokeSettings,
} from '@margoengine/vfx/settings';
import { TONEMAP_LOOKS, applyTonemapSettings } from '@margoengine/tonemap/settings';
import { POST_LOOKS, applyPostSettings } from '@margoengine/post/settings';
import { biomeMaterials, type MaterialLook } from '@margoengine/biomes/settings';

/** The look families: `natural` is every package's own defaults, `animatedFeature` the animated-feature picture style. */
export const LOOK_FAMILIES = ['natural', 'animatedFeature'] as const;
/** The name of a look family in {@link LOOK_FAMILIES}. */
export type LookFamilyName = (typeof LOOK_FAMILIES)[number];

/** The parts of a scene a family can look after; each one given is written through its package's apply function. */
export interface LookFamilyTargets {
  /** For `applySkySettings`: the sky, and optionally its tonemap, grade and volumetric clouds. */
  readonly sky?: Parameters<typeof applySkySettings>[0];
  readonly water?: Parameters<typeof applyWaterSettings>[0];
  readonly terrain?: Parameters<typeof applyTerrainSettings>[0];
  readonly weather?: Parameters<typeof applyWeatherSettings>[0];
  readonly environment?: Parameters<typeof applyEnvironmentSettings>[0];
  /** A `BlownSand` (or any target of `applySandSettings`). */
  readonly sand?: Parameters<typeof applySandSettings>[0];
  /** A `Smoke`, or a `FireFront` for its smoke columns (any target of `applySmokeSettings`). */
  readonly smoke?: Parameters<typeof applySmokeSettings>[0];
  /** A `Fire` (or any target of `applyFlameSettings`): its flames and embers. */
  readonly fire?: Parameters<typeof applyFlameSettings>[0];
  readonly tonemap?: Parameters<typeof applyTonemapSettings>[0];
  readonly post?: Parameters<typeof applyPostSettings>[0];
  /**
   * The options of a `BiomeView` before `BiomeView.attach` (the ground materials are read when the view is built): its
   * `materials` becomes `biomeMaterials(name)`, the built-in `MATERIALS` with the family's multipliers.
   */
  readonly biomes?: { materials?: Readonly<Record<string, MaterialLook>> };
}

const FAMILY_NAMES: readonly string[] = LOOK_FAMILIES;
// The sky rows and options that place the sun: the scene's, never a family's.
const TIME_ROWS = ['hours', 'timeScale', 'sun.mode', 'sun.azimuth', 'sun.elevation'] as const,
  TIME_KEYS = ['hours', 'timeScale', 'sunDirection'] as const;
// The cloud layer a scene placed: its type, cover and heights are weather and ground, never a family's.
const CLOUD_KEYS = ['type', 'coverage', 'bottom', 'top', 'density'] as const;

type SkyTarget = Parameters<typeof applySkySettings>[0];
const checkFamily = (name: LookFamilyName) => {
  if (!FAMILY_NAMES.includes(name))
    throw new RangeError(`Unknown look family ${String(name)}; use one of ${LOOK_FAMILIES.join(', ')}.`);
};
// The family's sky rows with `rows` over them, through applySkySettings. A family is a picture style, not a time of day:
// the sky keeps the scene's clock and sun (KB-SCENES-NIGHTSUN1; the sky rows write every value, so the family's sun at
// 42 degrees, or the clock's noon under `natural`, lit every hour of a scene as day). The family's sun rows are left
// out and the scene's own clock and sun direction put back, unless `rows` name a clock or sun row themselves.
function skyPart(name: LookFamilyName, target: SkyTarget, rows: Readonly<Record<string, unknown>>): void {
  const o = target.sky.options as Record<string, unknown>,
    family = { ...(SKY_LOOKS as Record<string, Record<string, unknown>>)[name] };
  for (const row of TIME_ROWS) delete family[row];
  const values = { ...family, ...rows },
    kept = TIME_ROWS.some((row) => row in rows) ? [] : TIME_KEYS.map((key) => [key, o[key]] as const);
  const c = target.clouds?.options as Record<string, unknown> | undefined,
    // A row the family or the caller sets is theirs; every other keeps what the scene gave (KB-SKY-CLOUDBLOB1).
    layer = c ? CLOUD_KEYS.filter((key) => !(`volumetric.${key}` in values) && c[key] !== undefined) : [],
    placed = layer.map((key) => [key, c![key]] as const);
  applySkySettings(target, values as never);
  for (const [key, value] of placed) c![key] = value;
  for (const [key, value] of kept)
    if (value === undefined) delete o[key];
    else o[key] = Array.isArray(value) ? [...value] : value;
}
// The exposure of each display before `write`, put back after it unless `sets` (KB-SCENES-FAMILYEXPOSURE1).
function keepingExposure(displays: readonly unknown[], sets: boolean, write: () => void): void {
  const own = displays.filter(
      (t): t is { options: { exposure?: unknown } } =>
        typeof (t as { options?: unknown })?.options === 'object' && (t as { options: unknown }).options !== null,
    ),
    exposures = own.map((t) => [t.options, t.options.exposure] as const);
  write();
  if (sets) return;
  for (const [o, exposure] of exposures)
    if (exposure === undefined) delete o.exposure;
    else o.exposure = exposure;
}
const familySets = (name: LookFamilyName, row: string) =>
  row in (SKY_LOOKS as Record<string, object>)[name] || row in (TONEMAP_LOOKS as Record<string, object>)[name];

/**
 * Writes a shot's sky rows over the look family `name`: the family's sky values with `rows` on top, through
 * `applySkySettings`, so rows left out keep the family's value (its warm key, saturation and air), not the row default.
 * As in {@link applyLookFamily} the sky keeps the scene's clock and sun unless `rows` name a clock or sun row, the clouds
 * keep the layer the scene placed unless `rows` name it, and the display keeps the scene's exposure unless `rows` give
 * `tonemap.exposure`. Until 2026-11-29 a scene wrote shot rows over the row defaults, so one row moved the sun to the
 * clock's noon and undid the family (KB-SCENES-SHOTROWS1).
 * @throws RangeError for a family not in {@link LOOK_FAMILIES}; whatever `applySkySettings` throws for the rows.
 * @example applyFamilySky('animatedFeature', { sky, clouds, tonemap, grade }, { 'tonemap.curve': 'linear' });
 */
export function applyFamilySky(
  name: LookFamilyName,
  target: SkyTarget,
  rows: Readonly<Record<string, unknown>> = {},
): void {
  checkFamily(name);
  keepingExposure([target.tonemap], 'tonemap.exposure' in rows || familySets(name, 'tonemap.exposure'), () =>
    skyPart(name, target, rows),
  );
}

/**
 * Applies the look family `name` to every part of the scene in `targets`: each part gets that family's entry of its own
 * package's LOOKS table (`natural` is every row at its default, so the part draws as it does with no settings), through
 * that package's apply function. A part left out is left alone. The sky keeps the scene's time of day: its clock
 * (`hours`, `timeScale`) and sun direction stay as the scene set them, so a family never moves the sun, the display keeps
 * the scene's exposure (a family that sets `tonemap.exposure` itself excepted), and the
 * `clouds` keep the layer's `type`, `coverage`, `bottom`, `top` and `density`. The weather part writes the family's state onto the
 * weather target, so give it only when nothing else (a recorded storm, a drive) owns the weather.
 * @throws RangeError for a family not in {@link LOOK_FAMILIES}; whatever an apply function throws for a part that cannot
 * take the family's values (a post look that turns GTAO on needs a GTAO in `post`).
 * @example applyLookFamily('animatedFeature', { sky: { sky }, water, terrain: colors });
 */
export function applyLookFamily(name: LookFamilyName, targets: LookFamilyTargets): void {
  checkFamily(name);
  // A family is a picture style, not an exposure: the display keeps the exposure the scene gave it (a sky preset opens
  // golden hour 1.5 stops and the night 2 to bring the lit ground back near noon's), unless the family sets one itself.
  // The sky and tonemap rows write every value, so until 2026-11-29 any family put a low sun's or the night's frame
  // back at exposure 0 (KB-SCENES-FAMILYEXPOSURE1).
  keepingExposure([targets.sky?.tonemap, targets.tonemap?.tonemap], familySets(name, 'tonemap.exposure'), () =>
    applyParts(name, targets),
  );
}

function applyParts(name: LookFamilyName, targets: LookFamilyTargets): void {
  // One family's values from a package's LOOKS table (every table holds both families), typed as the apply function's own values.
  const pick = <V>(table: object): V => (table as Record<string, V>)[name] as V;
  if (targets.sky) skyPart(name, targets.sky, {});
  if (targets.water) applyWaterSettings(targets.water, pick(WATER_LOOKS));
  if (targets.terrain) applyTerrainSettings(targets.terrain, pick(TERRAIN_LOOKS));
  if (targets.weather) applyWeatherSettings(targets.weather, pick(WEATHER_LOOKS));
  if (targets.environment) applyEnvironmentSettings(targets.environment, pick(ENVIRONMENT_LOOKS));
  if (targets.sand) applySandSettings(targets.sand, pick(SAND_LOOKS));
  if (targets.smoke) applySmokeSettings(targets.smoke, pick(SMOKE_LOOKS));
  if (targets.fire) applyFlameSettings(targets.fire, pick(FLAME_LOOKS));
  if (targets.tonemap) applyTonemapSettings(targets.tonemap, pick(TONEMAP_LOOKS));
  if (targets.post) applyPostSettings(targets.post, pick(POST_LOOKS));
  if (targets.biomes) targets.biomes.materials = biomeMaterials(name);
}
