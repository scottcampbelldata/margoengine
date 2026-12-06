/// <reference lib="esnext.disposable" preserve="true" />
import { resolveMSAA, sceneTarget } from '../../shared/msaa.js';
import type { EngineKernel } from '@margoengine/core';
import {
  engineRuntime,
  type Engine,
  type EnginePlugin,
  type FrameGraph,
  type PassContext,
} from '@margoengine/core/extension';
import { acquireDepth, group } from '../../shared/gpu.js';
import { CoastalFlow, NO_FILL, waterFrame, oceanWaves } from './coastal.js';
import { WATER_FLOW_TICKS_PER_FRAME } from './film.js';
import { coastSurf, surfWaves } from './surf.js';
import { Spray } from './spray.js';
import { displayShader } from '../../shared/display.js';
import { margoError, fault } from '../../shared/errors.js';
import { MargoError } from '@margoengine/math/errors';
import { checkFog, FOG_BYTES, fogWgsl, writeFog, type FogLike } from '../../shared/fog.js';
export type { FogLike } from '../../shared/fog.js';
import { breakerDepth, contourSegments, type TerrainHeights } from './breaker.js';
import {
  farGridMesh,
  farGridSettings,
  farReach,
  farRings,
  farWedge,
  type FarGridSettings,
  type WaterFarGridOptions,
} from './far-grid.js';
export { farGridSettings, farReach, farRing, farRings, farWedge, horizonDistance, type FarGridSettings, type FarRings, type FarWedge, type WaterFarGridOptions } from './far-grid.js';
export { BREAKER_GAMMA, breakerDepth, contourSegments, type BreakerWave, type TerrainHeights } from './breaker.js';
import { applyView, ViewStates } from '../../shared/view-rect.js';
import { ggxDenominatorOf } from '../../shared/light-terms.js';
import { queryStates, riverKernels, surfacePasses, waterSolvers, type QueryState, type WaterSolver } from './query-state.js';
import { surfaceEffects, surfaceExclusions } from './surface-effects.js';
import { unitLight } from '../../shared/unit-light.js';
import { linearHdr } from '../../shared/hdr-format.js';
import { seaState, streakCoverage, whitecapCoverage, windSea, type WindSea } from './sea-state.js';
import { FOAM_NOISE, SEA_FOAM_DECAY, SEA_ROLLER_TIME, WHITECAP_MOST_COVER as MOST_COVER, thresholdScore } from './whitewater.js';
export {
  SEA_FOAM_DECAY,
  SEA_ROLLER_TIME,
  WHITECAP_MOST_COVER,
  seaFoamState,
  whitecapThreshold,
  type SeaFoamState,
} from './whitewater.js';
import { surfaceContact } from './contact-foam.js';
import { publishSurfaceDepth } from '../../shared/surface-depth.js';
import { publishReactiveMask } from '../../shared/reactive-mask.js';
import { unjitteredCamera } from '../../shared/temporal-camera.js';
import { ssrWater } from '../../shared/ssr-surface.js';
import {
  skyCoordinates,
  skyTexture,
  validWaterSky,
  writeSkySampling,
  type WaterSkyEnvironment,
} from './sky-radiance.js';
export type { WaterSkyEnvironment } from './sky-radiance.js';
declare const GPUBufferUsage: {
  VERTEX: number;
  INDEX: number;
  UNIFORM: number;
  COPY_SRC: number;
  COPY_DST: number;
  STORAGE: number;
};
declare const GPUTextureUsage: {
  COPY_SRC: number;
  COPY_DST: number;
  RENDER_ATTACHMENT: number;
  TEXTURE_BINDING: number;
};
type Context = Extract<PassContext, { backend: 'webgpu' }>;
/** Wind over open water: the sea it raises goes into the swell trains (see `@margoengine/water/sea-state`). */
export interface WaterWind {
  /** Speed at 10 m, m/s, 0 to 100. */
  speed: number;
  /** Fetch in metres, 1 to 1e7. Default 100,000. */
  fetch?: number;
  /** Direction the waves travel, XZ, nonzero. Default [1, 0.3]. */
  direction?: readonly [number, number];
}
/** A film clock Water steps on (`WaterOptions.clock`): `FilmClock` of `@margoengine/math/clock` is one. */
export interface WaterClock {
  /** Whole ticks of `rate` a second up to the clock's time. */
  ticks(rate: number): number;
  /** The clock's time, seconds. */
  readonly time: number;
}
/**
 * A sea Water draws (`WaterOptions.sea`): its linear waves at time `t` seconds, written into `out` four numbers a wave
 * (kx, kz in rad/m, amplitude in m, phase in rad at `t`, so a wave's height at (x, z) is amplitude cos(kx x + kz z +
 * phase)); returns how many. `SpectralSea` of `@margoengine/physics/sea` is one.
 */
export interface WaterSea {
  waveComponents(t: number, out: Float32Array): number;
  /**
   * How far the sea's surface particles move with their orbits, 0 to 1 (Tessendorf's choppiness lambda; `SpectralSea`
   * `choppiness`). Water draws it unless `WaterOptions.choppiness` is given. Default 0.
   */
  readonly choppiness?: number;
  /** The still water's depth, metres (`SpectralSea` `stillDepth`): each wave's orbit is coth(k D) times its height. Default deep. */
  readonly stillDepth?: number;
}
/**
 * Synchronous CPU sample of the analytical Water surface (Gerstner swell trains, `options.sea`, and incoming far-field
 * profile) at world `(x, z)` and wave-clock time `time`. Units are metres and seconds.
 */
export interface WaterSample {
  /** World-space Y height of the water surface in metres. */
  height: number;
  /** Unit macro surface normal pointing up; excludes shading-only micro ripples. */
  normal: [number, number, number];
  /** Surface-particle velocity in m/s. */
  velocity: [number, number, number];
  /** Evaluation time in seconds on the wave clock. */
  time: number;
}
/** One swell train: three Gerstner components around this direction and wavelength. Invalid values throw MargoError `'unsupported'` (errors#ocean). */
export interface Wave {
  /** Travel direction in the XZ plane (any nonzero length). */
  direction: readonly [number, number];
  /** Height in world units, 0-100. */
  amplitude: number;
  /** Crest spacing in world units, 0-100,000 (exclusive of 0). */
  wavelength: number;
  /** Gerstner crest sharpness, 0..1; rejected (coded failed) when it would fold the surface. Default 0.5. */
  steepness?: number;
  /** Phase offset in radians. Default 0. */
  phase?: number;
}
/** The most cells a Water terrain may have per side: every WebGPU device can make a 2D texture this wide. */
const WATER_TERRAIN_MAX = 8192;
/** Terrain coupling: a borrowed heightmap the shallow-water flow, foam and spray run on. */
export interface WaterTerrain {
  /**
   * World-space Y heights in a sampleable `r32float` 2D texture, 2 cells per side up to the device's
   * `maxTextureDimension2D` (8,192 on every WebGPU device), within its storage-buffer binding limit; read every frame.
   */
  heightmap: () => GPUTexture | undefined;
  /** World XZ of the heightmap's first texel corner. */
  origin: readonly [number, number];
  /** World XZ extent the heightmap covers, each 0-100,000 (exclusive of 0). */
  size: readonly [number, number];
  /**
   * The same heights on the CPU (`data` row by row along z, `width` x `height` texels, the size of the heightmap), for
   * {@link Water.breakerLine}. Omitted: the breaker line is empty. Read when the line is asked for.
   */
  heights?: TerrainHeights;
}
/** A directional light record for glints and foam, such as an entry of `sky.lights`. */
export interface WaterLight {
  /** XYZ towards the light (nonzero, normalised here) plus intensity (>= 0) in the fourth element. */
  direction: ArrayLike<number>;
  /** Linear RGB radiance, each >= 0. */
  radiance: ArrayLike<number>;
}
/** What Water reads from `Shadows` (@margoengine/shadows): its sampling WGSL for a bind group, and that group's entries. */
export interface WaterShadowSource {
  pbr(group: number): { readonly declarations: string };
  bindings(): GPUBindGroupEntry[];
}
/** What `setCapture` takes: `@margoengine/post` SSR's material capture hook (its `SSRCapture`), declared here so water
 * does not import post. */
export interface WaterCapture {
  /** Module-scope WGSL for the water shader `code`: `struct MargoSSR` (specular to replace + roughness, weight + coverage,
   * normal) among the rest. */
  declarations(code: string): string;
  /** Colour targets of the capture pass, in `MargoSSR` location order. */
  readonly targets: readonly GPUColorTargetState[];
  /** This frame's capture pass: these targets and a depth attachment of the context's format; ended by the owner. */
  begin(): GPURenderPassEncoder;
}
/** At most this many samples in a {@link WaterFarField} profile. */
export const WATER_FAR_SAMPLES = 64;
const FAR_FLOATS = 8 + WATER_FAR_SAMPLES;
// The far field's first value in the frame uniform: after the viewport row (140..143).
const FAR_AT = 144;
// The sea's waves in the frame uniform (`WaterOptions.sea`): a header row (the count) after the far field, then one row
// (kx, kz, amplitude, phase at the frame's time) per wave. 896 rows keep the whole uniform under the 16 KiB a uniform
// block may hold on WebGL2 (GL_MAX_UNIFORM_BLOCK_SIZE is at least 16,384 bytes) and hold every bin of the wave solver's
// default 34 x 24 spectrum.
// frame.streak: x the share of the sea under wind-blown foam streaks (streakCoverage), y the wind speed they drift with,
// z the sea's choppiness lambda (WaterOptions.choppiness), w its still depth in metres (0 deep).
const STREAK_AT = FAR_AT + FAR_FLOATS;
// The far grid of a horizon sea (far-grid.ts), three rows: frame.farGrid (wedge middle, width, columns, rings; rings 0
// when the view draws none), frame.farRing (inner radius, knee radius, ln growth, knee ring), frame.farShape (linear
// step, outer radius, 1 / (2 R) of the earth's curve, unused).
const FAR_GRID_AT = STREAK_AT + 4;
const SEA_AT = FAR_GRID_AT + 12;
const SEA_BLEND_AT = SEA_AT + 1;
// frame.sea.z: always 0. The surface shader adds it to loop bounds (waterLoops) so no compiler unrolls those loops
// (KB-WATER-GL2LINK1); never write anything else here.
const SEA_ZERO_AT = SEA_AT + 2;
// frame.sea.w is the accepted shoreline history interval for this view. -1 starts with an empty history.
const FOAM_HISTORY_DT_AT = SEA_AT + 3;
/** The most waves a {@link WaterSea} may give Water to draw. */
export const WATER_SEA_WAVES = 896;
export { WATER_FLOW_TICKS_PER_FRAME };
// One tick's slice of the frame uniform: everything before the sea's rows, which the flow and the spray read.
const TICK_FLOATS = SEA_AT + 4;
const TICK_BYTES = TICK_FLOATS * 4;
/** The flow's tick rate for `substeps` substeps a frame: the dyadic rate 60 * 2^k Hz at or above 60 * substeps. */
const flowRate = (substeps: number): number => {
  let rate = 60;
  for (let s = 1; s < substeps; s *= 2) rate *= 2;
  return rate;
};
/**
 * The open sea past a flood's 'sea' sides (`Water.setFarField`; `water/flood` sets it every frame): a long wave
 * travelling on to the map from outside it, and the sim's own edge level carried out from the coastal grid.
 */
export interface WaterFarField {
  /** The sides of the coastal grid (the `terrain` rectangle) the sea lies beyond. */
  sides: { west?: boolean; east?: boolean; south?: boolean; north?: boolean };
  /**
   * The incoming wave's rise over the sea level, metres, at evenly spaced distances 0..`range` past the sea sides (2 to
   * 64 samples; the first is the edge, usually 0). Past `range` the last sample holds.
   */
  profile: ArrayLike<number>;
  /** Metres past the sea sides that `profile` covers, above 0 to 1e7. */
  range: number;
  /**
   * The length L in metres the sim's edge level spreads from: its difference from the sea level falls as 1 / sqrt(1 + r / L)
   * r metres out (a long wave leaving an edge of length L). Above 0 to 1e7; default the coastal grid's longer side.
   */
  spread?: number;
}
/** Water settings, read at construction unless noted. Invalid values throw MargoError `'unsupported'` (errors#ocean). */
export interface WaterOptions {
  /** Grid extent in world units (X, Z), each 0-100,000 (exclusive of 0). Default [100, 100]. */
  size?: readonly [number, number];
  /** Grid cells per side, an integer 1-512. Default 128. */
  segments?: number;
  /** Mean sea level, world Y. Default 0. Live through `setSeaLevel`. */
  height?: number;
  /**
   * 1-8 swell trains. Default the eight trains of the sea of `wind`, which is 6 m/s when neither is given (they drive the
   * coast; the open sea draws that wind's `windSea`, see `sea`). Passing
   * `waves` keeps exactly those trains (the old default was two trains along [1, 0.3] and [1, 0.6], amplitudes 0.3 and
   * 0.15: pass them to get that sea back) and `setWind` then throws.
   */
  waves?: readonly Wave[];
  /**
   * Wind at 10 m (m/s, or `{ speed, fetch, direction }`): the swell trains become the fetch-limited JONSWAP sea of that
   * wind on eight fixed wavelengths, so `setWind` changes only their amplitudes, directions and steepness. Ignored when
   * `waves` is given. Default 6 m/s (a gentle breeze: 0.17% of the sea under foam, no whitecaps option needed).
   */
  wind?: number | WaterWind;
  /** Deep-water colour, linear RGB 0..1. Default [0.01, 0.18, 0.25]. */
  color?: readonly [number, number, number];
  /** Shoreline foam width in world units, 0-100 (exclusive of 0). Default 1. */
  foamDistance?: number;
  /**
   * Open-water contact foam against opaque geometry. 'depth' (default) uses vertical depth below the water.
   * 'surface' measures along the water tangent to a nearby opaque surface, so a grazing camera does not stretch
   * the band under a hull. Resolved coastal bathymetry still sets its own shoreline foam.
   */
  contactFoam?: 'depth' | 'surface';
  /** Scene depth provider; pass `() => effect.depthTexture` when Bloom, SSAO or DOF owns the capture. Default: Water's own. */
  depth?: () => GPUTexture | undefined;
  /**
   * The sea to draw (`SpectralSea` of `@margoengine/physics/sea`, `windSea` of `@margoengine/water/sea-state`, or anything
   * with `waveComponents`): its waves replace the swell trains on the open surface, as the linear waves the sea's own
   * query sums, at Water's time, so a hull floats on the waves the camera sees, and the whitecaps break on its crests.
   * The wind still drives the ripples, glints and foam patterns. With `sea` alone Water holds no trains; with `waves` as
   * well, those trains are not drawn on the open sea but still drive the coast (`terrain`): its surf, run-up, spray and
   * flow. Default: with no `waves`, the `windSea` of `wind` (896 waves of its JONSWAP spectrum, so the far sea has no
   * rows of crests) and the wind's eight trains for the coast; with `waves`, those trains everywhere.
   */
  sea?: WaterSea;
  /**
   * How far the drawn sea's surface particles move with their orbits, 0 to 1 (Tessendorf 2001's choppiness lambda): each
   * particle sits at its still place moved lambda A coth(k D) sin(theta) against each wave's travel, so crests stand
   * sharp and troughs broad as linear theory's own particles (the Gerstner wave, Fournier and Reeves 1986; in deep water
   * one wave's second harmonic is Stokes's, kA^2 / 2). `sample` answers for the particle over (x, z) by Newton's method.
   * Applies to `sea` (and Water's own wind sea). Default the sea's own `choppiness`, else 0 (heights alone).
   */
  choppiness?: number;
  /**
   * A film clock (`FilmClock` of `@margoengine/math/clock`). With one, the wave clock is the film clock's time, and the
   * coastal or river flow and its spray step in fixed ticks of 60 * 2^k Hz (240 for the coast's three substeps, 480 for a
   * river's eight), as many as the clock owes since the last frame and at most `WATER_FLOW_TICKS_PER_FRAME` a frame
   * (`settle()` runs the rest): the same shot at 24, 30 or 60 fps flows the same water at the times it shares, a slow frame
   * loses no time, and a seek is setting the clock (back too: the flow starts again and replays). Each tick's wave time
   * and step are worked out on the CPU and reach the GPU in a ring of frame-uniform slices. Default none: the flow steps
   * by the frame's delta, as before.
   */
  clock?: WaterClock;
  /** Shallow-water coupling with a terrain heightmap. Omitted: open water only. */
  terrain?: WaterTerrain;
  /**
   * Standing water over `terrain`, read once per heightmap texel when the flow starts: the water surface height at world
   * `(x, z)`, or undefined for none (a non-finite result counts as none). Cells below it fill up to it; a cell whose ground
   * stands above it stays dry and holds that height for the mesh around it. Needs `terrain`.
   */
  fill?: (x: number, z: number) => number | undefined;
  /**
   * The water stands: no flow passes after the first frame, the surface stays at `fill` (a sloped one included) and at
   * sea level, and costs nothing but the draw. Needs `terrain`, not `spray`. Default false.
   */
  still?: boolean;
  /** Borrowed sky texture (sampleable `rgba16float`), e.g. `() => sky.reflectionTexture`. Omitted: a sky gradient. */
  reflection?: () => GPUTexture | undefined;
  /** Borrowed HDR Environment with live rotation and radiance scale. Takes precedence over reflection. */
  reflectionEnvironment?: WaterSkyEnvironment;
  /**
   * Borrowed viewport-sized `rgba16float` scene colour with COPY_SRC, for refraction. Omitted: open water over a drawn
   * surface shows the frame under it straight through, by its Beer-Lambert transmittance (blended); coastal water and
   * water over nothing drawn take an approximate seabed.
   */
  sceneColor?: () => GPUTexture | undefined;
  /**
   * Fraction of each viewport axis for fading refraction to its fallback, 0..0.5. With a positive value, an
   * off-screen ray with no depth hit is a miss. Open horizon water can fall back to the visible unbent bed.
   * Default 0 preserves border-texel extension for shallow beds.
   */
  refractionEdgeFade?: number;
  /** Up to two directional lights for glints, e.g. `sky.lights`; read every frame. Default: the engine light. */
  lights?: readonly WaterLight[];
  /** A GPU spray pool of `sprayCount` droplets; needs `terrain`. Default false. */
  spray?: boolean;
  /** Droplets in the spray pool, a multiple of 64 from 64 to 65,536 (32 B each). Default 4,096. Read at construction. */
  sprayCount?: number;
  /** Open ocean: regular rows follow the camera, outer rows widen to 10 km, the last one to the horizon. Default false. */
  horizon?: boolean;
  /**
   * With `horizon`: the far grid, a polar grid round the camera over the view's wedge only, with rings fine enough out
   * to twice the horizon's distance that the sea's long waves keep their heights there, so far crests stand against the
   * sky; the sea bends away with the earth's curve (refraction k 0.13), so the horizon dips below eye level (0.07
   * degrees from 5 m) and near crests can cut it. It replaces the widening outer rows wherever the camera's far plane
   * reaches past it. `true` (the default), `false` for the rows alone, or `{ columns: 512, rings: 1024,
   * earthRadius: 6371000, refraction: 0.13 }`. Read at construction.
   */
  far?: boolean | WaterFarGridOptions;
  /**
   * The engine light's shadow map: `Shadows` from @margoengine/shadows, attached to the same engine. Glints and foam
   * lose that light where it is blocked; without it they are lit everywhere.
   */
  shadows?: WaterShadowSource;
  /**
   * Breaking whitecaps, 0-1: steep crests break white in patches, with long foam streaks down-wind toward 1 (a storm).
   * The amount is the share of the most whitecap cover measured at sea, 7.6% (Callaghan et al. 2008 at 23 m/s,
   * `WHITECAP_MOST_COVER`), rollers and residual foam together: 0.3 is about a near gale (Beaufort 7), 0.5 a gale (8), 0.8 a strong gale (9),
   * 1 a storm sea of 23 m/s and more (Beaufort 9 to 11). Whitecaps never cover more, however strong the wind;
   * with `terrain`, foam lines ring the land and the breakers, and with `spray` the spray, grow with it; foam takes the
   * sky's light too. 0 (the default) keeps the gentle crest foam only. Live through `setWhitecaps`.
   * With `wind` and no `whitecaps`, the wind sets automatic foam using the coverage model of Callaghan et al. (2008).
   * Coverage starts at 3.7 m/s and holds beyond the model's 23.09 m/s range. Passing `whitecaps` sets the foam by hand.
   */
  whitecaps?: number;
  /**
   * Wind-blown foam streaks, the share of the sea they cover, 0-1: past the whitecaps' saturation a storm's wind lays the
   * foam in long, dense white streaks along the wind until the whole sea turns white (WMO Beaufort 9 to 12). By default
   * they follow `wind` through `streakCoverage` of `@margoengine/water/sea-state` (Holthuijsen, Powell and Pietrzak 2012):
   * none below about 20.6 m/s, about 6% at 24 m/s, 18% at 28 (force 10), 27% at 30 (force 11) and 90% at 50; 0 without
   * `wind`. They take the sky's light as the whitecaps do. Live through `setStreaks`.
   */
  streaks?: number;
  /**
   * Wind chop on the swell, 0-1: stronger ripples, a short wind-sea layer and the gravity-capillary waves of a 16 x chop
   * m/s wind (Elfouhaily et al. 1997) in the normals. Default 0. Live through `setChop`.
   */
  chop?: number;
}
const FOAM_MIN_WIND = 3;
// The mean square slope of Water's ripple layers at chop 0, measured on the noise they are made of.
const GLINT_RIPPLES = 0.003;
// GGX's lobe falls to half at 0.64 alpha, a Gaussian slope density at sigma sqrt(2 ln 2); with alpha squared the mean
// square slope 2 sigma squared that is a lobe 1.69 times too narrow in alpha squared. The sun's glint also falls with the
// geometry terms across the lobe, which narrows it further: 2.6 puts its half width on Cox and Munk's at U 2 and 12
// (test/glitter.browser.mjs).
const GLINT_LOBE = 2.6;
const SWELL_COMPONENTS = [
  [0.4, 1],
  [0.35, 0.84],
  [0.25, 1.18],
] as const;
// Exact CPU twin of swellComponent() in swell-wgsl.ts: (cos(turn), sin(turn), kScale, sqrt(kScale), ampShare, phase).
const CPU_SWELL = [
  [Math.cos(0), Math.sin(0), 1, 1, 0.4, 0],
  [Math.cos(-0.64), Math.sin(-0.64), 0.84, Math.sqrt(0.84), 0.35, 2.17],
  [Math.cos(0.81), Math.sin(0.81), 1.18, Math.sqrt(1.18), 0.25, 4.91],
] as const;
function cpuSwellFilter(k: number, sampleWidth: number): number {
  const t = Math.max(0, Math.min(1, (6.2831853 / (k * 1.114) / Math.max(0.0001, sampleWidth) - 2) * 0.5));
  return t * t * (3 - 2 * t);
}
/** The wind of a Water given neither `waves` nor `wind`, m/s at 10 m. */
const DEFAULT_WIND = 6;
const windOf = (wind: number | WaterWind): WaterWind => (typeof wind === 'number' ? { speed: wind } : wind);
const seaOf = (wind: number | WaterWind) => {
  const w = windOf(wind);
  return seaState(w.speed, { fetch: w.fetch, direction: w.direction });
};
// Sources: Gerstner waves (Fournier & Reeves 1986; Tessendorf 2001 sec. 3); Schlick 1994 Fresnel with F0 0.02 =
// ((1.33 - 1) / (1.33 + 1))^2; sun glint GGX D (Walter et al. 2007) with the Schlick-GGX k = (r + 1)^2 / 8 of Karis
// 2013; roughness from normal variance after Toksvig 2005 and LEAN (Olano & Baker 2010); Lambert / pi foam; display
// Khronos PBR Neutral then sRGB (IEC 61966-2-1). Absorption (0.38, 0.10, 0.045) /m is Margo art of the order of
// pure-water absorption (Pope & Fry 1997); seabed, foam and scatter colours, the sky blur, the roughness constants and
// the ripple layers are Margo tuning.
// Refraction follows the Snell-bent ray in the opaque depth image, with attenuation over the same path as the sample.
// See docs/clean-room.md (above-water refraction) for the depth intersection and the optical fallback.
// Whitecaps (frame.grid.z, 0 draws none; whitecap()): a crest breaks where its components' summed slope a*k*sin, read a
// little ahead of the crest where spilling foam runs down the face, passes a threshold that falls as the amount rises;
// the optical crest keeps short waves the mesh cannot displace and filters them by the pixel footprint instead.
// gradient noise breaks it into patches, densest and whitest where the crest stands furthest past the threshold and
// thinning softly into the water away from it, broken by down-wind streaks (long along the wind, thin across) and holed
// into bubbly foam by two finer octaves (until 2026-11-13 a 0.04 edge and white through, so near the camera caps drew
// as flat grey patches with hard edges; before that soft-edged and at most 0.6 of foam at a distance, so they read as
// grey blotches), and toward a gale long streaks lie down-wind (Beaufort 8 and up). Thresholds and noise scales are
// Margo tuning. Foam lines that the backwash carries out from the shore, wider than the shoreline band, follow
// landNearby(): how much land lies round a point of the coastal grid, ground at or above the sea in 18 taps on three
// rings of 1.2, 2.4 and 3.6 foam distances, nearer rings weighing more (0 in open water, about 0.5 beside a straight
// cliff). Wind chop (frame.grid.w): the ripple layers grow and a short wind-sea layer joins them, turned -5 degrees.
// Foam of every kind (whitecaps, surf, shoreline, wakes) takes the light of the sky above it: a diffuse surface under a
// sky of radiance L returns about the cosine-weighted mean of L over the sky (irradiance over pi). foamSky() takes that
// mean over the whole upper sky in eight directions: two rings of four, 30 and 60 degrees up, turned 45 degrees from each
// other (cosine-weighted quadrature with equal weights: the sines of the elevations are the square roots of 1/4 and 3/4).
// The zenith alone, or the sky behind the viewer, misses the bright horizon band of an overcast deck lit from one side
// and leaves foam darker than the water that reflects it. Before KB-WATER-WHITEWATERLIGHT1 only whitecaps took it, so surf
// and shoreline foam on a sea without whitecaps had the scene's ambient alone.
// foamLight(): foam is a layer of bubbles that scatters light many times and absorbs little in the visible, so a deep
// layer reflects most of it, about evenly in every direction and a little less toward the red (Kokhanovsky 2004, Frouin
// et al. 1996). Measured whitecap reflectance is lower, 0.4 to 0.55 for fresh foam (Whitlock et al. 1982, Koepke 1984,
// Dierssen 2019), because a whitecap is a thin layer over dark water and thins as it ages (Koepke's area-averaged
// effective value is 0.22). The fragment blends foam over the water by its amount (the cover), and the layer itself
// thins with it: a two-stream (Kubelka-Munk) layer over a black substrate, R = Rinf (1 - e) / (1 - Rinf^2 e),
// e = exp(-FOAM_DEPTH foam), Rinf FOAM_ALBEDO, so dense roller foam is near white and sparse lace a little greyer. The
// bore's lumps (two octaves of drifting gradient noise, 0.5 and 0.2 m, up to about a quarter of slope) turn the layer's
// normal, so lumps facing the sky and the sun are brighter than their flanks, and hollows between them see less of the
// sky (FOAM_OPEN on average, down to 0.75). The relief fades out where a pixel covers more than a lump, to its average.
// Margo tuning, held to whitecaps.browser.mjs's look and whitecap-coverage's count: the lump sizes and slopes,
// FOAM_DEPTH and FOAM_OPEN.
const surfaceFragment = '@fragment fn fragment(i:Output)->Result{';
const surfaceComposition = 'var color=mix(volume,skyColor(reflect(-v,n),rough),reflection)+glint*shade;';
const surfaceOutput =
  'return Result(vec4f(color,1.0-through),vec4f(foam,0,0,1),vec4f(reactive,0,0,1),vec4f(1,0,0,1));';
const shader =
  waterFrame +
  oceanWaves +
  surfWaves +
  `
const HORIZON=false;
const FAR_INNER=vec2f(0);
const STILL=false;
// Whether the colour target blends (32-bit float formats need a feature to): only then is the frame under the water seen.
const BLEND_UNDER=true;
const COAST_SURF=true;
// The most the shoreline term alone makes foam, before the grain.
const SHORE_FOAM=0.35;
const REFRACTION_EDGE_FADE=0.0;
// Foam (foamLight): the reflectance of a deep layer, its optical depth at full foam and the sky its hollows still see
// on average.
const FOAM_ALBEDO=vec3f(0.84,0.86,0.87);
const FOAM_DEPTH=8.0;
// A whitecap layer's optical depth per unit of patch depth (seaFoamLayer): a full roller's mean patch depth of about 2
// gives tau 0.42 and a reflectance near 0.55 over black, fresh whitecap foam's measured 0.4 to 0.55 (Whitlock, Bartlett
// and Gurganus 1982; Koepke 1984), its cores up to about 0.65 and its edges see-through.
const WHITECAP_TAU=0.21;
const FOAM_OPEN=0.95;
@group(0) @binding(1) var depth:texture_depth_2d;
@group(0) @binding(2) var history:texture_2d<f32>;
@group(0) @binding(3) var coast:texture_2d<f32>;
@group(0) @binding(4) var environment:texture_2d<f32>;
@group(0) @binding(5) var skySampler:sampler;
@group(0) @binding(6) var opaque:texture_2d<f32>;
@group(0) @binding(7) var<storage,read> connected:array<u32>;
fn inCoast(xz:vec2f)->bool {let uv=(xz-frame.coast.xy)/frame.coast.zw;return frame.flow.w>0.5&&all(uv>=vec2f(0))&&all(uv<=vec2f(1));}
// Match offshore displacement, normals and optics across the finite simulation boundary.
fn coastBlend(xz:vec2f)->vec3f {
 let distances=vec4f(xz-frame.coast.xy,frame.coast.xy+frame.coast.zw-xz);
 let mask=vec4u(u32(frame.sea.y))&vec4u(1u,2u,4u,8u);
 let edges=select(vec4f(1e20),distances,mask!=vec4u(0u));
 let distance=min(min(edges.x,edges.y),min(edges.z,edges.w));
 let width=min(max(4.0,4.0*max(frame.flow.y,frame.flow.z)),min(frame.coast.z,frame.coast.w)*0.25);let t=clamp(distance/width,0.0,1.0);let slope=6.0*t*(1.0-t)/width;
 var gradient=vec2f(0);if(distance==edges.x){gradient.x=slope;}else if(distance==edges.y){gradient.y=slope;}else if(distance==edges.z){gradient.x=-slope;}else{gradient.y=-slope;}
 return vec3f(gradient,t*t*(3.0-2.0*t));
}
struct CoastalSample {water:vec4f,normal:vec3f,surface:f32,blend:vec3f,ocean:f32,edge:f32,wet:f32}
fn coastal(xz:vec2f)->CoastalSample {
 let size=vec2i(textureDimensions(coast));let uv=(xz-frame.coast.xy)/frame.coast.zw;
 let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let lo=vec2i(floor(pixel));let hi=min(lo+1,size-1);let t=fract(pixel);
 let a=textureLoad(coast,lo,0);let b=textureLoad(coast,vec2i(hi.x,lo.y),0);let c=textureLoad(coast,vec2i(lo.x,hi.y),0);let d=textureLoad(coast,hi,0);
 let standing=vec4f(a.x,b.x,c.x,d.x);var levels=vec4f(a.x+a.y,b.x+b.y,c.x+c.y,d.x+d.y);var has=standing;var signed=standing;
 // A still surface: a dry cell keeps its fill's level, so the mesh beside a narrow channel is not pulled down to the sea,
 // and its negative depth puts the waterline between texels, where a clamped 0 would stair it along them.
 if(STILL){let fill=vec4f(a.w,b.w,c.w,d.w);levels=select(fill,levels,standing>vec4f(0.003));has=select(standing,vec4f(1),fill>vec4f(-1e29));signed=select(select(vec4f(-1),fill-vec4f(a.y,b.y,c.y,d.y),fill>vec4f(-1e29)),standing,standing>vec4f(0.003));}
 let weights=vec4f((1.0-t.x)*(1.0-t.y),t.x*(1.0-t.y),(1.0-t.x)*t.y,t.x*t.y)*step(vec4f(0.003),has);
 let total=dot(weights,vec4f(1));let surface=select(frame.settings.y,dot(weights,levels)/max(0.0001,total),total>0.0001);
 // A flowing surface (KB-WATER-SHORESAW1): a dry texel's signed depth is the wet texels' level over its ground, so the
 // waterline is where the water's level meets the bed between texels. Its depth clamped to 0 put the line on the dry
 // texels' centres, a staircase of whole cells (0.78 by 3.9 m on the dune coast) where a front reaches further up the
 // beach in one row than the next. All four texels dry draws no water.
 if(!STILL){signed=select(select(vec4f(-1),vec4f(surface)-vec4f(a.y,b.y,c.y,d.y),total>0.0001),standing,standing>vec4f(0.003))-vec4f(0.003);}
 let h=select(vec4f(surface),levels,has>vec4f(0.003));
 let dx=mix(h.y-h.x,h.w-h.z,t.y)/max(0.0001,frame.flow.y);let dz=mix(h.z-h.x,h.w-h.y,t.x)/max(0.0001,frame.flow.z);
 let depths=max(vec4f(0),vec4f(frame.settings.y)-vec4f(a.y,b.y,c.y,d.y));
 let indices=vec4u(u32(lo.y*size.x+lo.x),u32(lo.y*size.x+hi.x),u32(hi.y*size.x+lo.x),u32(hi.y*size.x+hi.x))+1u;
 // With the surf field the analytic surf runs into SURF_SWASH and the flow carries the inner surf and swash (surfSea).
 let band=select(vec2f(0.65,2.4),SURF_SWASH,surfReady(u32(size.x*size.y)));
 let sea=smoothstep(vec4f(band.x),vec4f(band.y),depths)*vec4f(select(0.0,1.0,connected[indices.x]==0u),select(0.0,1.0,connected[indices.y]==0u),select(0.0,1.0,connected[indices.z]==0u),select(0.0,1.0,connected[indices.w]==0u));
 let ocean=mix(mix(sea.x,sea.y,t.x),mix(sea.z,sea.w,t.x),t.y);let gradient=vec2f(mix(sea.y-sea.x,sea.w-sea.z,t.y)/frame.flow.y,mix(sea.z-sea.x,sea.w-sea.y,t.x)/frame.flow.z);let edge=coastBlend(xz);
 let blend=vec3f(edge.xy*(1.0-ocean)-edge.z*gradient,edge.z*(1.0-ocean));
 return CoastalSample(mix(mix(a,b,t.x),mix(c,d,t.x),t.y),normalize(vec3f(-dx,1,-dz)),surface,blend,ocean,mix(mix(signed.x,signed.y,t.x),mix(signed.z,signed.w,t.x),t.y),total);
}
// The level of the wet cell of the coastal grid nearest xz within reach (x), and whether there is one (y), else the
// sea's (KB-WATER-SHORESAW1). A mesh vertex whose four texels are all dry took the sea's level, so the triangle from
// the last wet vertex up the beach dived under the sand within one mesh cell, and where it dived stepped with the mesh
// (2.34 m on the dune coast): the waterline drew teeth. Holding the run-up's level out to the next vertex keeps the
// surface flat across the front, so it meets the sand where the bed rises to the water's level, the waterline of a
// moving shore (the free surface's intersection with the bed: S. C. Medeiros and S. C. Hagen, "Review of wetting and
// drying algorithms for numerical tidal flow models", International Journal for Numerical Methods in Fluids 71(4),
// 2013, https://doi.org/10.1002/fld.3668; P. D. Bates and J.-M. Hervouet, "A new method for moving-boundary
// hydrodynamic problems in shallow water", Proceedings of the Royal Society A 455, 1999,
// https://doi.org/10.1098/rspa.1999.0442). Fragments still end the water within a texel of the wet cells (edge).
fn coastalReach(xz:vec2f,reach:f32)->vec2f {
 let size=vec2i(textureDimensions(coast));let cell=frame.coast.zw/vec2f(size);
 // reach plus a texel's diagonal: a vertex beside one standing in the water finds that water's texel.
 let far=reach+length(cell);let centre=vec2i(floor((xz-frame.coast.xy)/cell));let r=min(vec2i(ceil(vec2f(far)/cell)),vec2i(8));
 var best=1e30;var level=frame.settings.y;
 for(var z=-r.y;z<=r.y;z++){
  for(var x=-r.x;x<=r.x;x++){
   let p=centre+vec2i(x,z);if(any(p<vec2i(0))||any(p>=size)){continue;}
   let texel=textureLoad(coast,p,0);let away=length(frame.coast.xy+(vec2f(p)+0.5)*cell-xz);
   if(texel.x>0.003&&away<=far&&away<best){best=away;level=texel.x+texel.y;}
  }
 }
 return vec2f(level,select(0.0,1.0,best<1e29));
}
struct SurfHere {surf:Surf,weight:f32}
// The surf at a point of the coastal grid and how much of it shows (0 off the field and toward the grid's edge).
fn surfHere(xz:vec2f,sampleWidth:f32,foam:bool)->SurfHere {
 let size=vec2i(textureDimensions(coast));let field=surfField(xz,size);
 if(STILL||field.weight<=0.0){return SurfHere(Surf(vec3f(0),vec3f(0),vec3f(0),0.0,0.0,vec2f(0),0.0,vec2f(0),0.0,vec4f(0),0.0),0.0);}
 let uv=(xz-frame.coast.xy)/frame.coast.zw;let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let lo=vec2i(floor(pixel));let hi=min(lo+1,size-1);let t=fract(pixel);
 let ground=mix(mix(textureLoad(coast,lo,0).y,textureLoad(coast,vec2i(hi.x,lo.y),0).y,t.x),mix(textureLoad(coast,vec2i(lo.x,hi.y),0).y,textureLoad(coast,hi,0).y,t.x),t.y);
 return SurfHere(surfSample(xz,sampleWidth,frame.settings.y-ground,field,foam),field.weight*coastBlend(xz).z);
}
// The open sea past a flood's 'sea' sides (setFarField; frame.far[0] the sea sides west, east, south, north as 1 or 0,
// frame.far[1] the range, the sample count, the spreading length and 1 when on, frame.far[2..17] the samples). Outside
// the coastal grid the long wave travels on to and from the map (Blayo and Debreu 2005): the incoming part is the
// sampled rise over the edge's level at r metres out, r the distance past the sea sides; the outgoing part is the
// sim's own edge level less the sea level, read at the nearest point of the grid where water stands there and spread
// as 1 / sqrt(1 + r / L) (a long wave from an edge of length L, Lamb 1932 sec. 191), so the open sea meets the sim's
// edge with no step, whatever the side lets in (FG-06).
fn farSample(i:u32)->f32 {return frame.far[2u+i/4u][i%4u];}
fn farSea(xz:vec2f)->f32 {
 let on=frame.far[1];if(on.w<0.5){return 0.0;}
 let lo=frame.coast.xy;let hi=lo+frame.coast.zw;let sides=frame.far[0];
 let beyond=vec4f(lo.x-xz.x,xz.x-hi.x,lo.y-xz.y,xz.y-hi.y);
 let r=max(0.0,max(max(beyond.x*sides.x,beyond.y*sides.y),max(beyond.z*sides.z,beyond.w*sides.w)));
 let count=u32(on.y);let s=clamp(r/max(on.x,0.001),0.0,1.0)*f32(count-1u);let i=min(u32(floor(s)),count-1u);let j=min(i+1u,count-1u);
 let incoming=mix(farSample(i),farSample(j),s-f32(i));
 let m=max(max(beyond.x,beyond.y),max(beyond.z,beyond.w));
 let nearest=select(select(select(sides.w,sides.z,beyond.z==m),sides.y,beyond.y==m),sides.x,beyond.x==m);
 if(nearest<0.5||frame.flow.w<0.5){return incoming;}
 let size=vec2i(textureDimensions(coast));let uv=(clamp(xz,lo,hi)-lo)/frame.coast.zw;
 let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let a0=vec2i(floor(pixel));let a1=min(a0+1,size-1);let t=fract(pixel);
 let a=textureLoad(coast,a0,0);let b=textureLoad(coast,vec2i(a1.x,a0.y),0);let c=textureLoad(coast,vec2i(a0.x,a1.y),0);let d=textureLoad(coast,a1,0);
 let w=vec4f((1.0-t.x)*(1.0-t.y),t.x*(1.0-t.y),(1.0-t.x)*t.y,t.x*t.y);let depth=vec4f(a.x,b.x,c.x,d.x);
 let wet=w*smoothstep(vec4f(0.0),vec4f(0.5),depth);let total=dot(wet,vec4f(1));
 if(total<0.0001){return incoming;}
 let level=dot(wet,depth+vec4f(a.y,b.y,c.y,d.y))/total;
 return incoming+(level-frame.settings.y)*min(1.0,total/dot(w,vec4f(1)))/sqrt(1.0+r/max(on.z,1.0));
}
// coth(k D) of the drawn sea's still depth (frame.streak.w; 0 is deep water, coth 1).
fn seaCoth(k:f32)->f32 {let d=frame.streak.w;if(d<=0.0){return 1.0;}let e=exp(-2.0*min(k*d,20.0));return (1.0+e)/max(1.0-e,1e-6);}
struct Surface {position:vec3f,normal:vec3f,crest:f32}
fn surface(xz:vec2f,sampleWidth:f32)->Surface {
 let far=farSea(xz);var p=vec3f(xz.x,frame.settings.y+far,xz.y);var tangent=vec3f(1,0,0);var binormal=vec3f(0,0,1);var crest=0.0;
 // The far sea's slope, by forward differences half a metre long (it varies over hundreds of metres).
 if(frame.far[1].w>0.5){tangent.y=(farSea(xz+vec2f(0.5,0))-far)*2.0;binormal.y=(farSea(xz+vec2f(0,0.5))-far)*2.0;}
 // While a sea's rows are drawn the trains are not (they drive only the coast: Water's own wind sea, or a sea passed with waves).
 for(var j=0u;j<select(u32(frame.settings.w),0u,frame.sea.x>0.0);j++){
  let w=frame.waves[j];
  for(var component=0u;component<3u;component++){
   let wave=swell(w,xz,component,sampleWidth);let d=wave.direction;let a=wave.amplitude;
   // The bend's maximum gradient needs this margin to retain the existing nonfolding bound.
   let q=w.shape.x*0.9;let s=sin(wave.phase);let c=cos(wave.phase);
   p+=vec3f(q*a*d.x*c,a*s,q*a*d.y*c);
   let derivative=vec3f(-q*a*d.x*s,a*c,-q*a*d.y*s);
   tangent+=derivative*wave.gradient.x;binormal+=derivative*wave.gradient.y;
   crest=max(crest,smoothstep(0.75,0.98,s)*smoothstep(0.14,0.32,a*length(wave.gradient)));
  }
 }
 // The physics sea's linear waves (WaterOptions.sea), as its own query sums them: height a cos(theta) with no sideways
 // displacement, theta brought into [-pi, pi] where WGSL bounds sin and cos to 2^-11, each faded out where the mesh
 // samples it fewer than twice a wavelength (the swell's filter).
 for(var n=0u;n<u32(frame.sea.x);n++){
  let w=frame.seaWaves[n];let theta=w.x*xz.x+w.y*xz.y+w.w;let r=theta-6.2831853*round(theta*0.15915494);
  let k=length(w.xy);let a=w.z*swellFilter(k,sampleWidth);let s=sin(r);let c=cos(r);
  p.y+=a*c;tangent.y-=a*w.x*s;binormal.y-=a*w.y*s;
  // The particle's orbit along the wave (WaterOptions.choppiness): -lambda A coth(k D) k/|k| sin(theta).
  let h=frame.streak.z*a*seaCoth(k)/max(k,1e-6);
  p.x-=h*w.x*s;p.z-=h*w.y*s;
  tangent.x-=h*w.x*w.x*c;tangent.z-=h*w.y*w.x*c;binormal.x-=h*w.x*w.y*c;binormal.z-=h*w.y*w.y*c;
 }
 if(inCoast(xz)){
  if(COAST_SURF){
   // p = mix(p, base + offset, w) = p (1 - w) + w base + A with A = w offset. The surf's offset and weight both change
   // with depth, so their derivatives come from forward differences of A and w (1 cm) rather than the flat-bed ones.
   // One loop over the three points keeps a single copy of the surf in the compiled shader (water/caustics and the
   // capture recompile this function).
   let e=0.01;let steps=array<vec2f,3>(vec2f(0),vec2f(e,0),vec2f(0,e));
   var weights:array<f32,3>;var shifted:array<vec3f,3>;var offset=vec3f(0);var surfCrest=0.0;
   for(var k=0u;k<3u;k++){
    let here=surfHere(xz+steps[k],sampleWidth,false);weights[k]=here.weight;shifted[k]=here.surf.offset*here.weight;
    if(k==0u){if(here.weight<=0.0){break;}offset=here.surf.offset;surfCrest=here.surf.crest;}
   }
   let w=weights[0];
   if(w>0.0){
    let base=vec3f(xz.x,frame.settings.y,xz.y);
    let wx=(weights[1]-w)/e;let wz=(weights[2]-w)/e;let ax=(shifted[1]-shifted[0])/e;let az=(shifted[2]-shifted[0])/e;
    tangent=tangent*(1.0-w)+vec3f(w,0,0)+(base-p)*wx+ax;binormal=binormal*(1.0-w)+vec3f(0,0,w)+(base-p)*wz+az;
    p=mix(p,base+offset,w);crest=mix(crest,surfCrest,w);
   }
  }
  let v=coastal(xz);let blend=v.blend;var level=v.surface;if(!STILL&&v.wet<=0.0001){level=coastalReach(xz,sampleWidth).x;}
  let shore=vec3f(xz.x,level,xz.y);let delta=shore-p;
  tangent=mix(tangent,vec3f(1,-v.normal.x/max(0.0001,v.normal.y),0),blend.z)+delta*blend.x;
  binormal=mix(binormal,vec3f(0,-v.normal.z/max(0.0001,v.normal.y),1),blend.z)+delta*blend.y;
  p=mix(p,shore,blend.z);
 }
 return Surface(p,normalize(cross(binormal,tangent)),crest);
}
// One compiled copy of each repeated term (KB-WATER-GL2LINK1). A shader compiler inlines every call (HLSL has no real
// calls), and Direct3D's compiler unrolls a loop whose bound it can count, so the ripple layers, capillary octaves,
// whitecap, surf and foam noise and the sky taps, written as separate calls, compiled as 24 copies of noise() and 26 of
// skyTap(): the WebGL2 layer's program took 4.5 to 8.8 s to link on ANGLE over Direct3D 11 (ANGLE compiles the HLSL
// with D3DCompile inside the link). Each repeated call now sits once in a loop over an array of its arguments, every
// argument written out as before, and the loop's bound comes from waterLoops(), which reads the frame uniform, so no
// compiler can count it and the loop stays one copy. The sums around the calls are the ones written out before, in the
// same order, so every value is the same.
// Sources: Microsoft, "for statement (HLSL)" ([unroll] and [loop]: without either the compiler chooses),
// https://learn.microsoft.com/windows/win32/direct3dhlsl/dx-graphics-hlsl-for; ANGLE, UnrollFlatten_test.cpp (ANGLE
// marks [loop] only on loops holding a gradient operation), https://chromium.googlesource.com/angle/angle.git/+/HEAD/src/tests/compiler_tests/UnrollFlatten_test.cpp;
// ANGLE, "Solving slow compilation of long loops with texture sampling" (FXC unrolling dominates long compiles),
// https://groups.google.com/g/angleproject/c/0zfeMdGzzyQ; Dawn, "HLSL: force FXC to never unroll loops" and its revert
// (a blanket [loop] miscompiles some loops, so the bound is made opaque per loop instead),
// https://dawn.googlesource.com/tint/+/11d09f2fe7c006b78f7319e876e4ced43f0c1a60. The link times were measured here.
// n, as a bound no shader compiler can count: frame.sea.z is a lane of the frame uniform Water always leaves 0 (SEA_ZERO_AT).
// It sits above the Output struct, where WaveQuery cuts the surface code for its probes, since seaDetail calls it
// (KB-WATER-QUERYLOOPS1).
fn waterLoops(n:u32)->u32 {return n+u32(frame.sea.z);}
// The sea's waves the mesh is too coarse to carry (their swellFilter at the vertex's sample width, i.width), as a
// height gradient in the pixel's normal (KB-WATER-SEALOD1): a wave fades out of the mesh at 2 to 4 samples a
// wavelength, and without this its slope, half the sea's slope variance near a low camera and all of it past about a
// kilometre on a horizon grid, went with it. Each wave is filtered again by the pixel's own footprint along its
// direction (the same filter), so what the pixel cannot resolve is not drawn (no aliasing). Linear heights, as the mesh.
fn seaDetail(xz:vec2f,meshWidth:f32,pixelX:vec2f,pixelY:vec2f)->vec2f {
 var g=vec2f(0);
 if(frame.sea.x<=0.0||meshWidth<=0.0){return g;}
 for(var n=0u;n<waterLoops(u32(frame.sea.x));n++){
  let w=frame.seaWaves[n];let k=length(w.xy);if(k<=0.0){continue;}
  let lost=1.0-swellFilter(k,meshWidth);if(lost<=0.0){continue;}
  let along=max(abs(dot(w.xy,pixelX)),abs(dot(w.xy,pixelY)))/k;
  let weight=lost*swellFilter(k,along);if(weight<=0.0){continue;}
  let theta=w.x*xz.x+w.y*xz.y+w.w;let r=theta-6.2831853*round(theta*0.15915494);
  g-=w.z*weight*w.xy*sin(r);
 }
 return g;
}
// A horizon grid follows the camera in whole cells (frame.grid.xy), so every term still reads fixed world positions.
// The earth's curve (frame.farShape.z = 1 / (2 R), 0 without a far grid): the sea d metres from the eye drops d^2 / (2 R).
fn bend(p:vec3f)->vec3f {let d=p.xz-frame.eye.xz;return vec3f(p.x,p.y-dot(d,d)*frame.farShape.z,p.z);}
struct Output {@builtin(position) clip:vec4f,@location(0) normal:vec3f,@location(1) world:vec3f,@location(2) crest:f32,@location(3) xz:vec2f,@location(4) width:f32}
// The far grid's vertex (far-grid.ts): column fraction g.x across the view's wedge, ring fraction g.y; geometric rings
// to the knee, then even ones. Its sample width (the larger of its ring spacing and its column's width there) filters
// the waves it cannot carry, as the regular grid's; it goes out as -2 - width so the fragment knows the far grid.
fn farVertex(g:vec2f)->Output {
 if(frame.farGrid.w<=0.0){return Output(vec4f(0,0,-1,1),vec3f(0,1,0),vec3f(0),0.0,vec2f(0),-1.0);}
 let a=frame.farGrid.x+(g.x-0.5)*frame.farGrid.y;let s=g.y*frame.farGrid.w;var r=0.0;var dr=0.0;
 if(s<=frame.farRing.w){r=frame.farRing.x*exp(s*frame.farRing.z);dr=r*(exp(frame.farRing.z)-1.0);}
 else{r=min(frame.farShape.y,frame.farRing.y+(s-frame.farRing.w)*frame.farShape.x);dr=frame.farShape.x;}
 let w=max(dr,r*frame.farGrid.y/frame.farGrid.z);let xz=frame.grid.xy+r*vec2f(cos(a),sin(a));
 let v=surface(xz,w);let at=bend(v.position);
 return Output(frame.camera*vec4f(at,1),v.normal,at,v.crest,xz,-2.0-w);
}
// Where a view draws a far grid, the regular grid keeps its central square (FAR_INNER, its half extents) and the far grid
// draws the rest; the flat quad past the far plane is not needed.
fn farCut(xz:vec2f,width:f32)->bool {
 if(!HORIZON||frame.farGrid.w<=0.0){return false;}
 let inside=all(abs(xz-frame.grid.xy)<=FAR_INNER);
 return select(!inside,inside,width<-1.5);
}
fn meshWidth(width:f32)->f32 {return select(width,-2.0-width,width<-1.5);}
// A horizon grid follows the camera in whole cells (frame.grid.xy), so every term still reads fixed world positions.
@vertex fn vertex(@location(0) grid:vec2f,@location(1) sampleWidth:f32)->Output {
 if(HORIZON&&sampleWidth<-1.5){return farVertex(grid);}
 var xz=grid;if(HORIZON){xz+=frame.grid.xy;}
 let v=surface(xz,sampleWidth);let at=bend(v.position);var clip=frame.camera*vec4f(at,1);if(HORIZON){clip.z=max(clip.z,0.000001*clip.w);}return Output(clip,v.normal,at,v.crest,xz,sampleWidth);
}
fn linear(d:f32)->f32 {return frame.cameraData.x*frame.cameraData.y/(frame.cameraData.x+d*(frame.cameraData.y-frame.cameraData.x));}
fn refractionPixel(clip:vec4f)->vec2i {
 if(clip.w<=0.000001||any(abs(clip.xy)>=vec2f(clip.w))){return vec2i(-1);}
 let p=vec2i(frame.viewport.xy+(clip.xy/clip.w*vec2f(0.5,-0.5)+0.5)*frame.viewport.zw);
 if(any(p>=vec2i(frame.viewport.xy+frame.viewport.zw))){return vec2i(-1);}
 return p;
}
// Intersect the bent ray with the view-depth plane of a sampled texel. Reproject the intersection and only accept
// the sample if it belongs to that texel. Keep the search bounded at depth discontinuities and off-screen edges.
fn refractedScene(a:vec4f,b:vec4f,initial:f32)->vec4f {
 var p=refractionPixel(a+b*initial);
 for(var step=0;step<5;step++){
  if(p.x<0){break;}
  let d=textureLoad(depth,p,0);let denominator=b.z-d*b.w;
  if(d<=0.0||abs(denominator)<0.00000001){break;}
  let distance=(d*a.w-a.z)/denominator;
  if(distance<=0.0||distance>50.0){break;}
  let next=refractionPixel(a+b*distance);
  if(all(next==p)){return vec4f(textureLoad(opaque,p,0).rgb,distance);}
  p=next;
 }
 return vec4f(0,0,0,-1);
}
fn refractionBehind(clip:vec4f,p:vec2i)->bool {
 if(p.x<0){return false;}
 return textureLoad(depth,p,0)>clip.z/clip.w;
}
// The hit between a point of the bent ray in front of the scene (lower) and one behind it (upper), or w = -1.
fn refractionBisect(a:vec4f,b:vec4f,lower:f32,upper:f32)->vec4f {
 var lo=lower;var hi=upper;
 for(var j=0;j<10;j++){
  let t=(lo+hi)*0.5;let at=a+b*t;
  if(refractionBehind(at,refractionPixel(at))){hi=t;}else{lo=t;}
 }
 // A sign change at a silhouette is not a hit. The hit still needs a depth-checked texel on the refracted ray.
 let hit=refractedScene(a,b,hi);
 if(hit.w>=lower&&hit.w<=upper){return hit;}
 // The bisected crossing is itself the hit where the surface is continuous there: the scene's view depth at its
 // texel lies within the ray's own (McGuire and Mara 2014's thickness test). On a seabed seen at a grazing angle the
 // texel reprojection above does not settle (its view-depth plane crosses the bed at a shallow angle, so each guess
 // overshoots the last), and every such pixel drew the flat fallback bottom: a contour maze of hits and misses
 // (KB-WATER-SEABEDMAZE1). At a silhouette the occluder's depth sits metres in front of the ray and is refused.
 let at=a+b*hi;let q=refractionPixel(at);
 if(q.x>=0){let ray=linear(at.z/at.w);if(abs(linear(textureLoad(depth,q,0))-ray)<=max(0.05,0.02*ray)){return vec4f(textureLoad(opaque,q,0).rgb,hi);}}
 return vec4f(0,0,0,-1);
}
fn refractionCrossing(a:vec4f,b:vec4f)->vec4f {
 var lower=0.0;var upper=0.08;var wasBehind=false;
 for(var step=0;step<8;step++){
  let clip=a+b*upper;let p=refractionPixel(clip);
  // One refractionBisect call site (KB-WATER-GL2LINK1): the bent ray's crossing found either at the frame's edge or
  // where it first passes behind the scene.
  var bisect=false;var last=false;var span=vec2f(0);var behind=false;
  if(p.x<0){
   // Clip the search to the viewport (McGuire and Mara 2014, section 3). In fade mode, an unoccluded exit
   // is a miss. The legacy mode continues the last pixel for a shallow, visually uniform bed.
   if(wasBehind){break;}
   var lo=lower;var hi=upper;
   for(var j=0;j<10;j++){let t=(lo+hi)*0.5;if(refractionPixel(a+b*t).x<0){hi=t;}else{lo=t;}}
   let at=a+b*lo;let q=refractionPixel(at);
   if(q.x<0){break;}
   if(!refractionBehind(at,q)){
    if(REFRACTION_EDGE_FADE==0.0&&textureLoad(depth,q,0)>0.0){return vec4f(textureLoad(opaque,q,0).rgb,lo);}
    break;
   }
   // Bisected to the frame's edge, its crossing is the hit or nothing (the bisection below returns either way).
   bisect=true;last=true;span=vec2f(lower,lo);
  }else{
   behind=refractionBehind(clip,p);
   if(behind&&!wasBehind){bisect=true;span=vec2f(lower,upper);}
  }
  if(bisect){
   let hit=refractionBisect(a,b,span.x,span.y);
   if(last||hit.w>=0.0){return hit;}
  }
  if(upper>=50.0){break;}
  wasBehind=behind;lower=upper;upper=min(50.0,upper*2.8);
 }
 return vec4f(0,0,0,-1);
}
// Ripple noise: 2D gradient noise (K. Perlin, "Improving Noise", SIGGRAPH 2002). Every lattice corner holds a random
// unit gradient whose angle is the PCG hash (Jarzynski and Olano, JCGT 9(3), 2020) of the corner's cell, so the field
// has no axis bias and works for negative and far cells alike.
fn ripplePcg(v:u32)->u32 {let s=v*747796405u+2891336453u;let w=((s>>((s>>28u)+4u))^s)*277803737u;return (w>>22u)^w;}
fn rippleGradient(cell:vec2i)->vec2f {
 let c=bitcast<vec2u>(cell);let angle=f32(ripplePcg(c.x+ripplePcg(c.y))>>8u)*3.7450703e-7;return vec2f(cos(angle),sin(angle));
}
// (value, d/dx, d/dy). Corner ramps dot(g, p - corner) are blended along x, then y, with the quintic fade
// q(t) = 10t^3 - 15t^4 + 6t^5; by the product rule each blend's gradient is the blend of the ramp gradients plus
// q'(t) = 30t^2(1-t)^2 times the difference of the two blended values along that blend's axis.
fn noise(p:vec2f)->vec3f {
 let base=floor(p);let cell=vec2i(base);let f=p-base;
 let g00=rippleGradient(cell);let g10=rippleGradient(cell+vec2i(1,0));let g01=rippleGradient(cell+vec2i(0,1));let g11=rippleGradient(cell+vec2i(1,1));
 let r00=dot(g00,f);let r10=dot(g10,f-vec2f(1,0));let r01=dot(g01,f-vec2f(0,1));let r11=dot(g11,f-vec2f(1,1));
 let q=f*f*f*(10.0+f*(6.0*f-15.0));let dq=30.0*f*f*(1.0-f)*(1.0-f);
 let low=mix(r00,r10,q.x);let high=mix(r01,r11,q.x);
 let dlow=mix(g00,g10,q.x)+vec2f(dq.x*(r10-r00),0.0);let dhigh=mix(g01,g11,q.x)+vec2f(dq.x*(r11-r01),0.0);
 return vec3f(mix(low,high,q.y),mix(dlow,dhigh,q.y)+vec2f(0.0,dq.y*(high-low)));
}
// A sparse connected web and open holes where the draining surface film has broken up. Two incommensurate world-space
// scales remove a shore/grid axis and the projected footprint filters them back to the unresolved mixture. Optical
// reconstruction of the active/residual shapes of Callaghan et al. 2024, doi:10.1029/2023JC020193, not new foam.
fn foamLace(xz:vec2f,footprint:f32)->f32 {
 let fine=1.0-smoothstep(0.19,0.57,footprint);
 let detail=1.0-smoothstep(0.45,1.35,footprint);
 if(detail<=0.0){return 0.0;}
 let t=frame.settings.x;let q=xz+vec2f(-0.13,0.09)*t;
 let at=array<vec2f,2>(q*0.74,vec2f(dot(q,vec2f(0.8,-0.6)),dot(q,vec2f(0.6,0.8)))*2.3+vec2f(3.1,7.3));
 var layers:array<f32,2>;
 for(var k=0u;k<waterLoops(2u);k++){layers[k]=noise(at[k]).x;}
 return clamp(0.87-5.4*abs(layers[0]+layers[1]*0.45*fine),-1.0,1.0)*detail;
}
fn foamLaceCoverage(coverage:f32,lace:f32,contrast:f32)->f32 {
 let c=clamp(coverage,0.0,1.0);
 return c+min(c,1.0-c)*lace*contrast;
}
fn shorelineFilm(near:f32,lace:f32)->f32 {
 return foamLaceCoverage(0.5*smoothstep(0.04,0.3,near),lace,1.0);
}
// Integral of a unit-period release footprint. It rises from .13 to .39, holds to .61 and falls to zero at .87.
// The trapezoid keeps the former unresolved .48 mean and leaves finite gaps even where the surf profile saturates.
fn surfReleaseArea(at:f32)->f32 {
 let x=fract(at);
 let lo=clamp(x-0.13,0.0,0.26);let hi=clamp(x-0.61,0.0,0.26);
 return floor(at)*0.48+(lo*lo-hi*hi)/0.52+max(x-0.39,0.0)-max(x-0.87,0.0);
}
fn surfRelease(at:f32,width:f32)->f32 {
 if(width>=1.0){return 0.48;}
 if(width<0.001){return clamp((0.37-abs(fract(at)-0.5))/0.26,0.0,1.0);}
 let begin=fract(at-0.5*width);
 return clamp((surfReleaseArea(begin+width)-surfReleaseArea(begin))/width,0.0,1.0);
}
// The roller has its own optical pattern. Residual release needs finite crest ends: a smooth noise threshold can
// join adjacent positive regions into one thin strip on a resolved grazing view (KB-WATER-FOAMSTREAK1). Anchor the
// finite footprints to the directional-spread crest scale (Baker et al. 2023, doi:10.1016/j.coastaleng.2023.104327).
// Warp edges smoothly with crest phase and filter release only along its projected coordinate (Heckbert 1986).
fn surfSpots(xz:vec2f,heading:vec2f,section:vec4f,pixelX:vec2f,pixelY:vec2f)->vec2f {
 let alongRate=3.5*section.xy;let phaseRate=heading*(section.w*0.35);
 let dx=vec2f(dot(pixelX,alongRate),dot(pixelX,phaseRate));
 let dy=vec2f(dot(pixelY,alongRate),dot(pixelY,phaseRate));
 let footprint=abs(dx)+abs(dy);let detail=1.0-smoothstep(0.3,1.0,length(footprint));
 let coordinates=vec2f(dot(xz,alongRate),section.z*0.35);
 var roller=0.66;
 if(detail>0.0){roller=mix(roller,smoothstep(-0.4,0.1,surfNoise(coordinates)),detail);}
 let warp=0.18*surfNoise(coordinates*vec2f(0.55,1.0)+vec2f(4.8,2.3));
 // Value noise's coordinate slope is bounded by 3 (hash endpoints differ by at most 2, smoothstep slope at most 1.5).
 let travel=surfRelease(coordinates.x+warp,1.297*footprint.x+0.54*footprint.y);
 return vec2f(roller,travel);
}
// In rectified beach photographs, residual foam behind a spilling wave fans out from its release point and the
// trailing distance falls to zero toward the sides (Turner and Turner 2011, J. Mar. Res. 69(4)). Use the local release
// as both optical coverage and width of that taper. The longest trail still reaches the existing half-wavelength
// envelope. This is an optical footprint within the wave profile, with no change to the roller or swash physics.
fn surfTrail(progress:f32,release:f32,width:f32)->f32 {
 let edge=max(0.015,0.5*width);
 return release*(1.0-smoothstep(release-edge,release+edge,progress));
}
// One ripple layer's world-space slope. Each layer turns the wind frame by its own angle (cos, sin) and scales it by
// non-integer ratios, so no two layers share a lattice axis or spacing.
// A ripple layer in two halves around its noise (KB-WATER-GL2LINK1): rippleLayerAt places the layer, rippleLayerSlope turns its
// noise into slope. Each half is called with the layer's own literal arguments, as the one function was, so every value
// is the one it computed; only the noise call moves into the loop below.
struct NoiseLayer {basis:mat2x2f,scale:vec2f,at:vec2f,detail:f32}
fn rippleLayerAt(xz:vec2f,turn:vec2f,scale:vec2f,drift:vec2f,offset:vec2f,pixelX:vec2f,pixelY:vec2f)->NoiseLayer {
 let w=frame.waves[0].wave.xy;let along=vec2f(w.x*turn.x-w.y*turn.y,w.x*turn.y+w.y*turn.x);let across=vec2f(-along.y,along.x);
 let basis=mat2x2f(along,across);let local=transpose(basis);
 let width=max(length((local*pixelX)*scale),length((local*pixelY)*scale));
 let detail=1.0-smoothstep(0.25,1.0,width);
 return NoiseLayer(basis,scale,(local*xz)*scale+frame.settings.x*drift+offset,detail);
}
fn rippleLayerSlope(o:NoiseLayer,noise:vec2f)->vec2f {
 if(o.detail<=0.0){return vec2f(0);}
 let n=noise*o.scale;
 return (o.basis*n)*o.detail;
}
// A short gravity wave lives in the shading normal. Its phase warp bends and breaks the visible crest.
fn shortWaveSlope(p:vec2f,pixelX:vec2f,pixelY:vec2f,k:vec2f,height:f32,warp:vec3f)->vec2f {
 let gradient=k+warp.yz;
 let width=max(abs(dot(gradient,pixelX)),abs(dot(gradient,pixelY)));
 let keep=1.0-smoothstep(0.9,3.14159265,width);
 let phase=dot(k,p)-sqrt(9.81*length(k))*frame.settings.x+warp.x;
 return gradient*(height*cos(phase)*keep);
}
// Gravity-capillary waves (KB-WATER-NEARDETAIL1): five octaves of short-crested wind waves from 25 cm down to 1.8 cm
// (k = 25 to 340 rad/m), the scales where a near camera resolves the sea's slope. Each octave carries the slope variance
// of Elfouhaily, Chapron, Katsaros and Vandemark's short-wave saturation spectrum (1997, eq. 41-44) over its band,
// B ln 2, at the friction velocity of the chop's wind (Wu 1982 drag), so the near sea shows the fine relief a real one
// has at that wind, and travels at each octave's phase speed with capillarity (Lamb 1932, sec. 267). An octave fades
// out as a pixel's footprint covers its cells, like the ripple layers; the variance it keeps resolved leaves the glint
// lobe's unresolved share (resolvedShort, seaGlint), so the total slope stays Cox and Munk's at every distance.
var<private> resolvedShort:f32;
fn shortWind(chop:f32)->f32 {let u=16.0*chop;return u*sqrt((0.8+0.065*u)*1e-3);}
fn shortSaturation(k:f32,friction:f32)->f32 {
 let c=sqrt(9.81/k+7.4e-5*k);let m=0.01*(1.0+select(1.0,3.0,friction>0.23)*log(max(friction,1e-4)/0.23));
 let r=k/370.0-1.0;return 0.5*max(m,0.0)*(0.23/c)*exp(-0.25*r*r);
}
// A capillary octave in two halves around its noise, as a ripple layer (KB-WATER-GL2LINK1). Each half is called with
// its octave's literal wavenumber, so a compiler folds the same constants: with k read from a table, k/3.77 and 9.81/k
// were divided at run time instead of folded, and 84 of 307,200 bytes of a sea frame came out 1/255 apart on WebGPU.
fn shortOctaveAt(xz:vec2f,turn:vec2f,k:f32,offset:vec2f,pixelX:vec2f,pixelY:vec2f)->NoiseLayer {
 let w=frame.waves[0].wave.xy;let along=vec2f(w.x*turn.x-w.y*turn.y,w.x*turn.y+w.y*turn.x);let across=vec2f(-along.y,along.x);
 let basis=mat2x2f(along,across);let local=transpose(basis);
 // Gradient noise peaks near 0.6 cycles a cell, so a cell is 2 pi 0.6 / k metres; crests 1.8 times their spacing long.
 let s=k/3.77;let scale=vec2f(s,0.55*s);
 let width=max(length((local*pixelX)*scale),length((local*pixelY)*scale));
 let detail=1.0-smoothstep(0.25,1.0,width);
 let c=sqrt(9.81/k+7.4e-5*k);
 return NoiseLayer(basis,scale,(local*xz)*scale+frame.settings.x*vec2f(-c,0.12*c)*scale+offset,detail);
}
fn shortOctaveSlope(o:NoiseLayer,k:f32,friction:f32,noise:vec2f)->vec3f {
 if(o.detail<=0.0){return vec3f(0);}
 let variance=shortSaturation(k,friction)*0.6931472;
 // The noise's slope is 0.62 RMS per axis in cells: (0.62 h s)^2 (1 + 0.55^2) is the octave's mean square slope.
 let s=k/3.77;let h=sqrt(variance/1.3025)/(0.62*s);
 let n=noise*o.scale;
 return vec3f((o.basis*n)*(h*o.detail),variance*o.detail*o.detail);
}
fn fresnel(cosine:f32)->f32 {return 0.02+0.98*pow(1.0-clamp(cosine,0.0,1.0),5.0);}
fn landNearby(xz:vec2f)->f32 {
 let size=vec2f(textureDimensions(coast));var land=0.0;
 for(var r=1;r<=3;r++){
  for(var a=0;a<6;a++){
   let angle=f32(a)*1.0471976+f32(r)*0.52;let p=xz+vec2f(cos(angle),sin(angle))*f32(r)*1.2*frame.settings.z;
   let uv=(p-frame.coast.xy)/frame.coast.zw;
   if(all(uv>=vec2f(0))&&all(uv<vec2f(1))&&textureLoad(coast,vec2i(uv*size),0).y>frame.settings.y-0.3){land+=1.0/f32(r);}
  }
 }
 return land/11.0;
}
fn seaFoamPhi(x:f32)->f32 {
 let z=abs(x)*0.70710678;let t=1.0/(1.0+0.3275911*z);
 let e=1.0-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*exp(-z*z);
 return 0.5*(1.0+sign(x)*e);
}
fn seaFoamProbit(p:f32)->f32 {
 let q=clamp(p,1e-6,1.0-1e-6);
 if(q<0.02425||q>0.97575){
  let r=sqrt(-2.0*log(min(q,1.0-q)));
  let v=(((((-7.784894002e-3*r-3.223964580e-1)*r-2.400758277)*r-2.549732539)*r+4.374664141)*r+2.938163982)/((((7.784695709e-3*r+3.224671290e-1)*r+2.445134137)*r+3.754408661)*r+1.0);
  return select(-v,v,q<0.5);
 }
 let c=q-0.5;let r=c*c;
 return (((((-3.969683028e1*r+2.209460984e2)*r-2.759285104e2)*r+1.383577518e2)*r-3.066479806e1)*r+2.506628277)*c/(((((-5.447609880e1*r+1.615858368e2)*r-1.556989798e2)*r+6.680131188e1)*r-1.328068155e1)*r+1.0);
}
// Residual foam broken into patches and streaks by a threshold on a random field (J. Dupuy and E. Bruneton 2012, eq. 6):
// foam lies where a unit-variance field of five octaves (9, 3.1, 1.07, 0.369 and 0.127 m) is below probit(coverage), so
// the area it covers is the coverage; over a pixel the resolved octaves give the field's mean and the unresolved ones its
// spread, and the pixel's share is Phi((probit(c) - mean) / spread), the cell's coverage again at any distance. The two
// fine octaves fall by 2.9^-0.75 each, a Hurst exponent of 0.75, so a close view's foam edge has a fractal dimension
// near 2 - 0.75 = 1.25, as measured on foam streaks from the air, about 1.23 (V. Raizer, V. Novikov and T. Bocharova
// 1994, doi:10.1007/s00585-994-1229-3); with three octaves a near edge was a smooth contour and full foam a flat sheet
// (KB-FILMS-WAKESTERN1). The octaves are stretched along the flow, or along the coverage's contours, into streaks up to
// four times as long as wide. Shared by whitecap() and SeaFoamSurface (@margoengine/water/foam-surface).
// seaFoamLayer() also gives the layer's thickness: the field's depth under the threshold, T - X, is how far a point lies
// inside its patch (0 at the edge, most at the core), so taking it as the foam layer's local thickness makes patches
// thick at their cores and thin, see-through lace at their edges. Over the pixel the mean depth where foam lies is
// E[T - X | X < T] = (T - mean) + spread phi(d) / Phi(d), d = (T - mean) / spread (the truncated normal's mean).
fn seaFoamLayer(xz:vec2f,cover:f32,along:vec2f,stretch:f32,footprint:f32)->vec2f {
 if(cover<=0.0){return vec2f(0.0);}
 let c=cover;
 let across=vec2f(-along.y,along.x);
 let q=vec2f(dot(xz,along)/stretch,dot(xz,across));
 const waves=array<f32,5>(9.0,3.1,1.07,0.369,0.127);
 const weights=array<f32,5>(1.0,0.6,0.35,0.1575,0.0709);
 var mean=0.0;var unresolved=0.0;
 for(var k=0u;k<waterLoops(5u);k++){
  let w=1.0-smoothstep(0.35*waves[k],1.4*waves[k],footprint);
  let weight=weights[k]/(0.2159*1.22977);
  let n=noise(q/waves[k]+vec2f(f32(k)*17.3,f32(k)*5.9)).x*weight;
  mean+=w*n;
  unresolved+=(1.0-w*w)*weight*weight*0.04661;
 }
 let spread=sqrt(unresolved+0.0025);
 let d=(seaFoamProbit(c)-mean)/spread;let share=seaFoamPhi(d);
 let depth=spread*d+spread*0.39894228*exp(-0.5*d*d)/max(share,1e-4);
 return vec2f(share,max(depth,0.0));
}
fn seaFoamBreakup(xz:vec2f,cover:f32,along:vec2f,stretch:f32,footprint:f32)->f32 {
 if(cover>=1.0){return 1.0;}
 return seaFoamLayer(xz,cover,along,stretch,footprint).x;
}
// Breaking-crest whitewater (SEA-13, KB-SEA13-CRESTBAND1), every term a function of the wave clock alone, so a still at
// any time is exact and no frame history is kept; src/whitewater.ts is the float64 twin of its physics.
// - Stage A, the roller: the first SEA_ROLLER_TIME of a breaking crest's foam (a band on the forward face, KB-SEA13-SLABS1;
//   the breaking test is Water's, which Spindrift shares through whitecapThreshold), torn and aerated by the Dupuy and
//   Bruneton threshold on a random field with the crest's breaking strength as the cover, so its leading edge breaks
//   into tongues, lace and holes of dark water. The tongues are 1.6 times as long down the wind (the waves' way) as across.
// - Stage B, residual foam (Monahan 1971): the crest sum C = crest + i trail; arg C is how far the last crest has run
//   past this point and its rate of turn the local frequency, so their ratio is the foam's age. The sea is summed again
//   at that past instant (seaCrestThen): only a crest that passed the threshold then left foam, with the strength it had
//   then (its patch noise read at that time too). The foam decays as e^{-age/tau}, tau ${SEA_FOAM_DECAY} s (Callaghan et
//   al. 2012, 1.4 to 4.8 s measured), breaks up by the same threshold on a field stretched eight times down the wind
//   (a gale's foam lies in dense streaks along the wind, WMO Beaufort 8 to 10),
//   and its layer is as thick as the patch is deep (seaFoamLayer), so as it ages and its patches shrink it thins to lace
//   reflecting about 0.2 (Koepke 1984 measured an effective reflectance of 0.22 against fresh foam's 0.4 to 0.55),
//   with the water showing through it, and reads as greying streaks, not a band.
// - The foam rides the waves' surface Stokes drift, sum omega a^2 k: the pattern moves down-sea as material.
// The sea's crest sum since seconds ago, each row turned back by its deep-water frequency sqrt(g k).
fn seaCrestThen(xz:vec2f,footprint:f32,since:f32)->f32 {
 var crest=0.0;
 if(frame.settings.w>0.0){
  let rows=u32(frame.sea.x);let used=min(rows,64u);let weight=sqrt(f32(rows)/f32(used));
  for(var n=0u;n<waterLoops(used);n++){
   let w=frame.seaWaves[n];let k=length(w.xy);let theta=w.x*xz.x+w.y*xz.y+w.w-0.4+sqrt(9.81*k)*since;
   let r=theta-6.2831853*round(theta*0.15915494);
   crest+=w.z*k*weight*swellFilter(k,max(footprint*2.0,0.05))*cos(r);
  }
 }
 for(var n=0u;n<waterLoops(u32(frame.sea.x));n++){
  let sw=frame.seaWaves[n];let k=length(sw.xy);let theta=sw.x*xz.x+sw.y*xz.y+sw.w-0.4+sqrt(9.81*k)*since;
  let r=theta-6.2831853*round(theta*0.15915494);
  crest+=sw.z*k*swellFilter(k,max(footprint*2.0,0.05))*cos(r);
 }
 return crest;
}
// The breaking patches' edges (KB-WATER-FOAMDISCS1). The breaking test is a smooth contour of the summed slope, which
// turns from no foam to full cover within about 0.09 of slope, 0.2 m on a gale sea's short waves, so up close a patch
// whose cover saturates drew as a flat disc with a hard, smooth rim: the Dupuy and Bruneton field tears a patch only
// where its cover is under 1. Foam edges measured from the air are fractal at every scale seen, dimension about 1.23
// (Raizer, Novikov and Bocharova 1994, doi:10.1007/s00585-994-1229-3). The test is read at a point displaced by a
// fractional Brownian field of Hurst exponent FOAM_WARP_HURST, whose graph has dimension 2 - H (B. B. Mandelbrot, The
// Fractal Geometry of Nature, 1982, ch. 27-28; displacement of a coordinate as K. Perlin's 1985 turbulence, SIGGRAPH 19(3)
// 287-296): FOAM_WARP_OCTAVES from FOAM_WARP_SCALE m down, each FOAM_WARP_RATIO smaller, the coarsest displacing about
// FOAM_WARP_REACH m (standard deviation per axis). The field is stationary and blind to the sea, so the chance a point lies
// under foam, the coverage the thresholds were measured for, is unchanged. Octaves under the pixel's footprint fade out
// as seaFoamLayer's do. Margo tuning: the reach and the scale, against the fz008 close sea (lumps of 1 to 3 m).
const FOAM_WARP_SCALE=2.0;
const FOAM_WARP_RATIO=2.5;
const FOAM_WARP_REACH=0.35;
const FOAM_WARP_HURST=0.77;
const FOAM_WARP_OCTAVES=4u;
fn foamWarp(xz:vec2f,footprint:f32)->vec2f {
 var shift=vec2f(0);var wave=FOAM_WARP_SCALE;var reach=FOAM_WARP_REACH;
 for(var k=0u;k<waterLoops(FOAM_WARP_OCTAVES);k++){
  let w=1.0-smoothstep(0.35*wave,1.4*wave,footprint);
  if(w<=0.0){break;}
  let p=xz/wave+vec2f(f32(k)*13.7+41.0,f32(k)*7.3+19.0);
  shift+=w*reach/0.2159*vec2f(noise(p).x,noise(p+vec2f(57.3,-23.1)).x);
  wave/=FOAM_WARP_RATIO;reach*=pow(1.0/FOAM_WARP_RATIO,FOAM_WARP_HURST);
 }
 return shift;
}
fn whitecap(point:vec2f,footprint:f32)->vec2f {
 let amount=frame.grid.z;if(amount<=0.0){return vec2f(0.0);}
 let xz=point+foamWarp(point,footprint);
 var crest=0.0;
 var trail=0.0;
 var variance=${FOAM_NOISE * FOAM_NOISE};
 // The slope variance and slope-weighted frequency of the crests (the foam's clock), the crest sum's rate of change
 // (turn: sum omega s sin r, sum omega s cos r) and the surface Stokes drift.
 var power=0.0;var spin=0.0;var turn=vec2f(0);var drift=vec2f(0);
 // A drawn sea with trains kept for the coast (Water's own wind sea, or a sea passed with waves): the crests are the sea's.
 // Its first 64 rows (two of each frequency bin of a windSea) stand for all of them, each weighted by sqrt(rows / 64)
 // so their slope variance is the whole sea's; heights a cos(theta), so a train's sin(phase) is cos(theta).
 if(frame.sea.x>0.0&&frame.settings.w>0.0){
  let rows=u32(frame.sea.x);let used=min(rows,64u);let weight=sqrt(f32(rows)/f32(used));
  for(var n=0u;n<waterLoops(used);n++){
   let w=frame.seaWaves[n];let k=length(w.xy);let theta=w.x*xz.x+w.y*xz.y+w.w-0.4;let r=theta-6.2831853*round(theta*0.15915494);
   let steep=w.z*k*weight*swellFilter(k,max(footprint*2.0,0.05));
   crest+=steep*cos(r);trail-=steep*sin(r);variance+=0.5*steep*steep;
   let om=sqrt(9.81*k);power+=steep*steep;spin+=steep*steep*om;turn+=om*steep*vec2f(sin(r),cos(r));
   drift+=w.xy*(om*w.z*w.z*weight*weight);
  }
 }
 for(var j=0u;j<select(u32(frame.settings.w),0u,frame.sea.x>0.0);j++){
  // Optical breakers sample the analytic wave at the pixel. The mesh's fade only protects vertex displacement.
  var wave=frame.waves[j];wave.shape.w=1.0;
  for(var c=0u;c<3u;c++){
   let s=swell(wave,xz,c,max(footprint*2.0,0.05));let steep=s.amplitude*length(s.gradient);
   crest+=steep*sin(s.phase-0.4);trail+=steep*cos(s.phase-0.4);
   let slope=s.amplitude*wave.wave.w*swellComponent(c).y;
   variance+=0.56*slope*slope;
   let k=length(s.gradient);let om=sqrt(9.81*k);power+=steep*steep;spin+=steep*steep*om;
   turn+=om*steep*vec2f(-cos(s.phase-0.4),sin(s.phase-0.4));drift+=s.gradient*(om*s.amplitude*s.amplitude);
  }
 }
 // The physics sea's waves (WaterOptions.sea) break as the swell's do: height a cos(theta) is a sin at theta + pi/2, so
 // the crest term a k sin(phase - 0.4) is a k cos(theta - 0.4) and the trail a k cos(phase - 0.4) is -a k sin(theta -
 // 0.4), each filtered by the pixel footprint as surface() filters them (KB-WATER-SEACAPS1: before, a sea drew no caps).
 for(var n=0u;n<u32(frame.sea.x);n++){
  let sw=frame.seaWaves[n];let k=length(sw.xy);let theta=sw.x*xz.x+sw.y*xz.y+sw.w;
  let r=theta-0.4-6.2831853*round((theta-0.4)*0.15915494);
  let steep=sw.z*k*swellFilter(k,max(footprint*2.0,0.05));
  crest+=steep*cos(r);trail-=steep*sin(r);variance+=0.56*steep*steep;
  let om=sqrt(9.81*k);power+=steep*steep;spin+=steep*steep*om;turn+=om*steep*vec2f(sin(r),cos(r));
  drift+=sw.xy*(om*sw.z*sw.z);
 }
 let w=frame.waves[0].wave.xy;let q=vec2f(dot(xz,w),dot(xz,vec2f(-w.y,w.x)));let t=frame.settings.x;
 // The foam's age: seconds since the last crest's breaking read passed this point. arg C turns at the local frequency
 // Im(conj(C) dC/dt) / |C|^2, held to half and twice the slope-weighted mean where the groups' nodes make it wild.
 let mean=select(spin/power,1.0,power<=0.0);let size=crest*crest+trail*trail;
 let local=select((crest*turn.y-trail*turn.x)/size,mean,size<=1e-12);let omega=clamp(local,0.5*mean,2.0*mean);
 let lag=atan2(trail,crest);let phaseAge=select(lag,lag+6.2831853,lag<0.0);let since=phaseAge/omega;let then=t-since;
 // The crest then: summed again at that instant on a sea, the envelope |C| for the narrow-band swell trains.
 let crestThen=select(sqrt(size),seaCrestThen(xz,footprint,since),frame.sea.x>0.0);
 let detail=1.0-smoothstep(0.3,1.5,footprint);
 let at=array<vec2f,8>(q*vec2f(0.32,0.7)+vec2f(-t*0.35,0),q*vec2f(1.3,2.9)+vec2f(-t*0.8,5.1),q*vec2f(0.75,1.3)+vec2f(-t*0.6,2.3),
  q*vec2f(2.1,2.7)+vec2f(-t*0.9,7.7),q*vec2f(0.16,2.2)+vec2f(-t*0.45,3.7),q*vec2f(0.06,1.4)+vec2f(-t*0.5,0),
  q*vec2f(0.32,0.7)+vec2f(-then*0.35,0),q*vec2f(1.3,2.9)+vec2f(-then*0.8,5.1));
 var layers:array<f32,8>;
 for(var k=0u;k<waterLoops(8u);k++){layers[k]=noise(at[k]).x;}
 let patches=layers[0]+layers[1]*0.5*detail;
 let threshold=select(mix(0.42,0.16,amount),sqrt(variance)*frame.foam.x,frame.foam.x>0.0);
 // How strongly this point's last crest broke as it passed. Smoothstep grows quadratically from onset; its 5/4 power
 // gives a 5/2-power onset for foam production, using Romero et al. (2012) breaking-strength scaling as an optical
 // approximation.
 let broke=pow(smoothstep(-0.02,0.07,crestThen+(layers[6]+layers[7]*0.5*detail)*0.08-threshold),1.25);
 // Stage A, the roller: the first ${SEA_ROLLER_TIME.toFixed(2)} s of a breaking crest's foam, a band riding the forward
 // face from the breaking read to the crest top (Duncan 1981), not every point where the slope sum passes the threshold
 // (KB-SEA13-SLABS1: that window widens with the crest's excess, to whole wave faces on a steep sea). Stage B, residual
 // foam, follows it and decays with its age.
 let toe=smoothstep(0.5*${SEA_ROLLER_TIME},1.5*${SEA_ROLLER_TIME},since);
 let core=broke*(1.0-toe);
 let decay=exp(-since/${SEA_FOAM_DECAY});
 let residual=broke*toe*decay;
 let carried=xz-drift*t;let along=w/max(1e-6,length(w));
 let roller=seaFoamLayer(carried,core,along,1.6,footprint);
 let left=seaFoamLayer(carried+vec2f(37.1,11.9),residual,along,8.0,footprint);
 // The layers' optical depths: the patch depth times WHITECAP_TAU. Aged foam thins by itself: as its cover falls the
 // patches shrink to the field's deepest hollows and their mean depth with them (0.8 at half cover, 0.4 at 2%), so an
 // old streak reflects about 0.2, Koepke's (1984) effective whitecap reflectance. An authored thinning on top of that
 // made the visible foam decay at 2.1 s, not the 3.1 s set and measured (Callaghan et al. 2012 counted foam above a
 // brightness threshold, so their decay time already holds the thinning).
 let tauA=roller.y*WHITECAP_TAU;let tauB=left.y*WHITECAP_TAU;
 let share=roller.x+(1.0-roller.x)*left.x;
 return vec2f(share,(roller.x*tauA+(1.0-roller.x)*left.x*tauB)/max(share,1e-4));
}
// Wind-blown foam streaks (frame.streak.x, KB-WATER-STORMFOAM1). Past about 24 m/s the breaking crests' share of the sea
// holds near its most (whitecap(): Callaghan et al. 2008, 7.6%) while the white of a storm sea keeps growing: foam and
// spume blown off the crests lie in long streaks along the wind, a second regime whose cover rises to a white sea near
// 50 m/s (L. H. Holthuijsen, M. D. Powell and J. D. Pietrzak, "Wind and waves in extreme hurricanes", J. Geophys. Res.
// 117, C09003, 2012; the WMO Beaufort scale's force 9 to 12). Their cover, streakCoverage() of sea-state.ts, is drawn by
// the same Dupuy and Bruneton threshold on a random field as the residual foam (seaFoamLayer), so the share of the sea
// under streaks is the cover at any distance: up close dense streaks STREAK_STRETCH times as long as wide, the field's
// coarsest octave STREAK_WIDTH m across (the streaks of the NWS force 10 photographs, a few metres apart and tens of
// metres long), its finer octaves veining them into the marbled sea of force 10 and 11; far off an even white share.
// Unlike the residual foam, which thins as it ages and its patches shrink, a streak is fed fresh foam all the time it
// lies on the sea, so a sparse streak is as dense as a broad one: its layer is as thick as the patch is deep relative to
// the field's mean depth under that cover, m(c) = probit(c) + phi(probit(c)) / c, scaled so the mean optical depth is
// STREAK_TAU, fresh foam's (reflectance near 0.55 over dark water, Whitlock, Bartlett and Gurganus 1982; Koepke 1984).
// White at their cores and thin lace at their edges at any cover, lit by the sky as every foam is. They drift down-wind at STREAK_DRIFT of the wind speed, the sea surface's
// wind and wave drift together (J. Wu, "Sea-surface drift currents induced by wind and waves", J. Phys. Oceanogr. 13,
// 1983: about 3%).
const STREAK_WIDTH=3.0;
const STREAK_STRETCH=6.0;
const STREAK_WANDER=2.5;
const STREAK_DRIFT=0.03;
const STREAK_TAU=0.42;
fn streakFoam(xz:vec2f,footprint:f32)->vec2f {
 let cover=frame.streak.x;if(cover<=0.0){return vec2f(0.0);}
 let w=frame.waves[0].wave.xy;let along=w/max(1e-6,length(w));
 var carried=xz-along*(STREAK_DRIFT*frame.streak.y*frame.settings.x);
 // Streaks are not ruled lines: the wind's gusts and the waves' orbital motion bend them, so they wander across the wind
 // by about a streak's width over a few streak lengths (STREAK_WANDER m, a field six streak lengths long).
 let across=vec2f(-along.y,along.x);
 carried+=across*(STREAK_WANDER*noise(vec2f(dot(carried,along)/(6.0*STREAK_WIDTH*STREAK_STRETCH),dot(carried,across)/(4.0*STREAK_WIDTH))).x);
 // seaFoamLayer's coarsest octave is 9 m: scale the plane so it is STREAK_WIDTH m, and the footprint with it.
 let scale=9.0/STREAK_WIDTH;
 let layer=seaFoamLayer(carried*scale+vec2f(71.3,-23.9),cover,along,STREAK_STRETCH,footprint*scale);
 let c=clamp(cover,1e-4,1.0-1e-4);let p=seaFoamProbit(c);let meanDepth=p+0.39894228*exp(-0.5*p*p)/c;
 return vec2f(layer.x,layer.y/meanDepth*STREAK_TAU);
}
// The sea's glint lobe for light arriving from unit direction l: GGX D with alpha = rough^2 widened by the waves' unresolved
// slope variance (frame.foam.y), Schlick-Smith G and Fresnel, as radiance per unit irradiance normal to l. The sun, the
// moon and ships' lamps (ships.ts) all reflect through this one lobe.
fn seaGlint(n:vec3f,v:vec3f,l:vec3f,rough:f32)->f32 {
 let nl=clamp(dot(n,l),0.0,1.0);let nv=clamp(dot(n,v),0.001,1.0);
 let h=(v+l)/max(0.0001,length(v+l));let nh=clamp(dot(n,h),0.0,1.0);let vh=clamp(dot(v,h),0.0,1.0);
 let alpha=rough*rough;let a2=alpha*alpha+max(0.0,frame.foam.y-${GLINT_LOBE}*resolvedShort);let denominator=${/* @__PURE__ */ ggxDenominatorOf('n', 'h')};let d=a2/(3.14159265*denominator*denominator);let k=(rough+1.0)*(rough+1.0)*0.125;
 let g=nv/(nv*(1.0-k)+k)*nl/max(0.001,nl*(1.0-k)+k);
 return d*g*fresnel(vh)/max(0.004,4.0*nv);
}
fn directionalGlint(light:Light,n:vec3f,v:vec3f,rough:f32)->vec3f {
 if(light.direction.w<=0.0){return vec3f(0);}
 return light.radiance.rgb*light.direction.w*seaGlint(n,v,light.direction.xyz,rough);
}
// Resolve the reflected lobe over a solid angle for a detailed photographic sky. Raw Sky textures keep their
// established azimuthal sampling. Below-horizon rays see the horizon instead of the HDRI's photographed ground.
${skyCoordinates}
// A tap at or just above the horizon reads the map's rows above it alone: the bilinear filter at v 0.5 took half of the
// first row below, which holds what the environment has under its horizon (its ground, or a clear horizon without the
// cloud deck above it), and drew it as a band along the sea's far edge (KB-WATER-HORIZONBAND1).
fn aboveHorizon(uv:vec2f)->vec2f {return vec2f(uv.x,min(uv.y,0.5-0.5/f32(textureDimensions(environment).y)));}
fn skyTap(direction:vec3f,horizon:f32,turn:f32)->vec3f {
 let d=normalize(vec3f(direction.x,max(horizon,direction.y),direction.z));
 return textureSampleLevel(environment,skySampler,aboveHorizon(seaSkyUv(d,turn)),0.0).rgb;
}
fn skyLobe(direction:vec3f,rough:f32,horizon:f32,turn:f32)->vec3f {
 let r=normalize(vec3f(direction.x,max(max(1e-6,horizon),direction.y),direction.z));
 let across=normalize(cross(select(vec3f(0,1,0),vec3f(1,0,0),r.y>0.999),r));
 let up=cross(r,across);
 let width=rough*rough*1.41421356;
 let at=array<vec3f,5>(r,r+across*width,r-across*width,r+up*width,r-up*width);
 var taps:array<vec3f,5>;
 for(var k=0u;k<waterLoops(5u);k++){taps[k]=skyTap(at[k],horizon,turn);}
 return taps[0]*0.5+(taps[1]+taps[2]+taps[3]+taps[4])*0.125;
}
fn reflectionRay(r:vec3f)->vec3f {return normalize(vec3f(r.x,max(0.02,r.y),r.z));}
fn incidentSky(direction:vec3f,rough:f32)->vec3f {
 if(frame.color.w>0.5&&hdrSkyScale()>0.0){return skyLobe(direction,rough,0.0,hdrSkyTurn())*hdrSkyScale();}
 let r=reflectionRay(direction);
 if(frame.color.w>0.5){let uv=aboveHorizon(seaSkyUv(r,0.0));let spread=vec2f(rough*0.035,0);return textureSampleLevel(environment,skySampler,uv,0).rgb*0.5+(textureSampleLevel(environment,skySampler,uv-spread,0).rgb+textureSampleLevel(environment,skySampler,uv+spread,0).rgb)*0.25;}
 return mix(vec3f(0.18,0.27,0.32),vec3f(0.035,0.10,0.20),sqrt(max(0.0,r.y)))*frame.radiance.rgb*(0.015+min(1.0,frame.sun.w*0.15));
}
// How much of a clear day's sky light the sky above the sea gives, 0 to 1: the luminance of the sky in two directions
// (30 and 60 degrees up) over 0.02, what the default gradient gives them under a sun of intensity 1 and white light 1.
// The sea's body is lit by this light, so a night sky, however its ambient is set, lights it only as much as it lights
// the sky the sea reflects (a sea that glowed above the sky it mirrors was the night-sea bug).
fn skyAmbient()->f32 {
 let at=array<vec3f,2>(vec3f(0.866,0.5,0),vec3f(0.5,0.866,0));
 var sky:array<vec3f,2>;
 for(var k=0u;k<waterLoops(2u);k++){sky[k]=incidentSky(at[k],0.4);}
 let a=sky[0];let b=sky[1];
 return clamp(dot((a+b)*0.5,vec3f(0.2126,0.7152,0.0722))/0.02,0.0,1.0);
}
fn foamSky()->vec3f {
 var sum=vec3f(0);
 for(var k=0u;k<8u;k++){let a=f32(k)*0.78539816;let up=select(0.5,0.8660254,(k&1u)==1u);let side=sqrt(1.0-up*up);sum+=incidentSky(vec3f(cos(a)*side,up,sin(a)*side),0.4);}
 return sum*0.125;
}
// The Kubelka-Munk layer of optical depth tau (e = exp(-tau)) over Rinf: transmittance (1 - Rinf^2) sqrt(e) / (1 - Rinf^2 e),
// the twin of foamLight()'s reflectance Rinf (1 - e) / (1 - Rinf^2 e) (Kubelka 1948, J. Opt. Soc. Am. 38(5):448-457).
fn foamTransmit(deep:vec3f,tau:f32)->vec3f {
 let e=exp(-tau);return (vec3f(1.0)-deep*deep)*sqrt(e)/(vec3f(1.0)-deep*deep*e);
}
fn foamLight(deep:vec3f,n:vec3f,xz:vec2f,amount:f32,tau:f32,footprint:f32,fine:f32,sky:vec3f,sun:vec3f,toward:vec3f)->vec3f {
 let t=frame.settings.x;
 let at=array<vec2f,2>(xz*1.9+vec2f(t*0.07,-t*0.05),xz*4.7+vec2f(-t*0.11,3.3));
 var layers:array<vec3f,2>;
 for(var k=0u;k<waterLoops(2u);k++){layers[k]=noise(at[k]);}
 let a=layers[0];let b=layers[1];
 let detail=(1.0-smoothstep(0.15,0.6,footprint))*min(1.0,amount*1.5);
 let slope=(a.yz*(1.9*0.08)+b.yz*(4.7*0.03*fine))*detail;
 let lump=normalize(n-vec3f(slope.x,0.0,slope.y));
 let seen=mix(FOAM_OPEN,clamp(FOAM_OPEN+(a.x*0.6+b.x*0.4*fine)*0.45,0.75,1.0),detail);
 let layer=exp(-tau);let albedo=deep*(1.0-layer)/(vec3f(1.0)-deep*deep*layer);
 return albedo*(sky*(0.5+0.5*lump.y)*seen+sun*max(dot(lump,toward),0.0)/3.14159265);
}
// Eight equally weighted samples in the cosine-weighted hemisphere, stratified in squared radius and azimuth.
fn hdrDiffuse()->vec3f {
 var sum=vec3f(0);
 for(var k=0u;k<8u;k++){
  // The squared radius goes through a let: Firefox writes sqrt of a select of constants as a 64-bit sqrt that DXC
  // refuses (KB-FF-SELECTF64).
  let upSquared=select(0.25,0.75,(k&1u)==1u);let up=sqrt(upSquared);let side=sqrt(1.0-up*up);let a=f32(k)*0.78539816;
  sum+=skyTap(vec3f(cos(a)*side,up,sin(a)*side),0.0,hdrSkyTurn());
 }
 return sum*(0.125*hdrSkyScale());
}
fn skyColorBase(direction:vec3f,rough:f32)->vec3f {
 if(frame.color.w>0.5&&hdrSkyScale()<=0.0){return skyLobe(direction,rough,0.02,0.0);}
 return incidentSky(direction,rough);
}
fn skyColor(direction:vec3f,rough:f32)->vec3f {return skyColorBase(direction,rough);}
struct Result {@location(0) color:vec4f,@location(1) foam:vec4f,@location(2) reactive:vec4f,@location(3) surface:vec4f}
${displayShader}
${surfaceFragment}
 if(farCut(i.xz,i.width)){discard;}
 let pixel=vec2i(i.clip.xy);let waterDistance=linear(i.clip.z);let sceneDepth=textureLoad(depth,pixel,0);
 var gap=50.0;if(sceneDepth>0){gap=max(0.0,linear(sceneDepth)-waterDistance)*abs(frame.eye.y-i.world.y)/max(0.0001,waterDistance);}
 var movement=i.crest;let isCoast=inCoast(i.xz);var refraction=1.0;var dry=false;var river=false;var open=1.0;
 if(frame.flow.w>0.5){
  let sample=coastal(i.xz);let v=sample.water;refraction=coastBlend(i.xz).z;
  // shortcut: uncharted seabed deepens at 0.35 m/m; supply a larger heightmap for distant shoals.
  let outside=max(max(frame.coast.xy-i.xz,i.xz-frame.coast.xy-frame.coast.zw),vec2f(0));let bed=max(0.0,i.world.y-v.y)+length(outside)*0.35;
  gap=mix(gap,min(gap,bed),select(sample.ocean,1.0,isCoast));
  if(isCoast){dry=sample.edge<=0.0;gap=mix(gap,v.x,sample.blend.z);movement=mix(movement,v.z,sample.blend.z);river=STILL&&v.y>frame.settings.y;open=1.0-sample.blend.z;}
 }
 let pixelX=dpdx(i.world.xz);let pixelY=dpdy(i.world.xz);
 let surfDx=dpdx(i.xz);let surfDy=dpdy(i.xz);
 let footprint=max(length(pixelX),length(pixelY));
 // A depth discontinuity outside the contact band is not a shoreline.
 let contactRadius=max(0.03,frame.settings.z);
 let contactGap=gap;
 let edge=clamp(fwidth(min(contactGap,contactRadius))*1.5,0.015,contactRadius*0.5);
 let normalWidth=length(fwidth(i.normal));
 let grainDetail=1.0-smoothstep(0.25,1.0,footprint*2.4);var grain=0.5;
 // Gradient noise is centred on zero with the same 0.21 spread as the former 0..1 value noise.
 if(grainDetail>0){grain=0.5+noise(i.world.xz*2.4+vec2f(frame.settings.x*0.22,0)).x*grainDetail;}
 // Breaking surf (surf.ts): rollers on the fronts and the lace they leave, a web of foam (ridges of drifting gradient
 // noise) torn into patches. The breaking churns sand into the water (murk), and the surf's foam replaces the depth-only
 // shoreline band, which on a gentle beach would whiten the whole surf zone. Whether a place is surf zone is the steady
 // share of waves breaking there (surfZone), not the swell breaking this instant: a wave group's lull breaks nothing
 // for a moment, and the shoreline band and foam lines filled it with a flat, hard-edged pale patch
 // (KB-WATER-FOAMPATCH-KH1).
 var surfing=0.0;var surfZone=0.0;var surfFoam=0.0;var murk=0.0;var coastalLace=0.0;
 if(isCoast&&!river){coastalLace=foamLace(i.world.xz,footprint);}
 if(COAST_SURF&&isCoast&&!river){
  let here=surfHere(i.xz,footprint,true);surfing=here.weight*here.surf.breaking;surfZone=here.weight*here.surf.zone;
  if(surfing>0.0){
   let spots=surfSpots(i.xz,here.surf.heading,here.surf.foamSection,surfDx,surfDy);
   let roller=foamLaceCoverage(here.surf.foam.x*spots.x,coastalLace,0.42);
   let across=here.surf.heading*(2.0*here.surf.foamSection.w);
   let width=abs(dot(surfDx,across))+abs(dot(surfDy,across));
   let taper=surfTrail(here.surf.trailProgress,spots.y,width);
   let trail=foamLaceCoverage(0.72*here.surf.foam.y*taper,coastalLace,1.0);
   surfFoam=(roller+trail*(1.0-roller))*here.weight;
  }
  murk=here.weight*max(here.surf.breaking,here.surf.stir);
 }
 let outsideSurf=1.0-smoothstep(0.0,0.3,surfZone);
 var shore=(1.0-smoothstep(0.0,max(frame.settings.z*0.5,edge*2.0),max(0.0,contactGap+(grain-0.5)*0.08)))*outsideSurf;
 if(isCoast){shore=foamLaceCoverage(shore*0.78,coastalLace,1.0);}
 let pattern=mix(mix(0.45,1.0,frame.foam.z),1.0,grain);let caps=frame.grid.z;
 let fresh=clamp((select(shore,0.0,river)*SHORE_FOAM+movement*(0.9+0.9*caps))*pattern,0.0,1.0);
 var foam=max(fresh,surfFoam);var capDepth=-1.0;if(frame.flow.w<0.5&&frame.sea.w>=0.0){foam=max(foam,textureLoad(history,pixel,0).r*exp(-frame.sea.w*3.0)*shore);}
 if(caps>0.0&&!river){
  var lines=0.0;
  // Land provides the envelope outside the breaking zone. Putting a sine on that envelope made evenly spaced,
  // shore-parallel lines with no holes (KB-WATER-FOAMSTREAK1). Break the residual film into absorbing water and lace.
  if(isCoast){lines=shorelineFilm(landNearby(i.world.xz),coastalLace)*outsideSurf;}
  foam=max(foam,lines*caps);
  let cap=whitecap(i.world.xz,footprint);
  if(cap.x*open>foam){foam=cap.x*open;capDepth=cap.y;}
 }
 // The wind's foam streaks lie over every other foam: the shares combine as independent covers, and where both lie the
 // layers stack, their optical depths adding, so the mean depth under the combined cover is (f d_f + s d_s) / (f + s - f s).
 // Before KB-WATER-FOAMDISCS1 the overlap took the other foam's depth alone, so a whitecap patch hid the streak under it
 // and drew as a flat disc darker than the streak foam round it, its edge as hard as the patch's.
 let streak=streakFoam(i.world.xz,footprint);
 if(streak.x>0.0&&!river){
  let s=streak.x*open;let under=select(FOAM_DEPTH*foam,capDepth,capDepth>=0.0);let sum=foam+(1.0-foam)*s;
  capDepth=(foam*under+s*streak.y)/max(sum,1e-4);foam=sum;
 }
 var shown=foam;if(frame.foam.z>0.0){shown=pow(foam,1.0-0.4*frame.foam.z);}
 // The foam layer's optical depth: a whitecap's own (whitecap()), any other foam's FOAM_DEPTH times its amount.
 let foamDepth=select(FOAM_DEPTH*shown,capDepth,capDepth>=0.0);
 var ripple=vec3f(0);
 // The coarsest layer is at least 0.075 cycles/m in any direction. Past this point all five filters are zero.
 if(footprint<13.334){
 // Agitation, chop and two micro layers turned 11, -21, 30 and -41 degrees from the wind. Weights keep the former
 // value-noise slope (RMS 0.39 per axis against gradient noise's 0.62).
 let p=i.world.xz;
 let ripples=array<NoiseLayer,5>(rippleLayerAt(p,vec2f(0.98200,0.18886),vec2f(0.22,0.16),vec2f(-0.09,0.03),vec2f(0),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.93233,-0.36162),vec2f(0.57,0.42),vec2f(-0.17,-0.06),vec2f(3.17,9.23),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.86281,0.50553),vec2f(1.8,0.65),vec2f(-0.5,0.12),vec2f(0),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.75836,-0.65183),vec2f(3.4,1.9),vec2f(-0.7,0.2),vec2f(7.13,3.71),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.99619,-0.08716),vec2f(0.11,0.075),vec2f(-0.3,0.05),vec2f(1.9,6.4),pixelX,pixelY));
 var rippleNoise:array<vec2f,5>;
 for(var k=0u;k<waterLoops(5u);k++){rippleNoise[k]=vec2f(0);if(ripples[k].detail>0.0){rippleNoise[k]=noise(ripples[k].at).yz;}}
 let slope=rippleLayerSlope(ripples[0],rippleNoise[0])*0.186
  +rippleLayerSlope(ripples[1],rippleNoise[1])*0.062
  +rippleLayerSlope(ripples[2],rippleNoise[2])*0.0112
  +rippleLayerSlope(ripples[3],rippleNoise[3])*0.0037;
 let chop=frame.grid.w;
 let windSea=rippleLayerSlope(ripples[4],rippleNoise[4])*0.5;
 let w=frame.waves[0].wave.xy;let basis=mat2x2f(w,vec2f(-w.y,w.x));let local=transpose(basis);let q=local*p;
 // A broad, advecting wind patch varies the short-wave slope. Long-wave displacement stays in the authored trains.
 var shortWaves=vec2f(0);var gain=1.0;
 if(chop>0.0){
  let scale=vec3f(1.0,0.041,0.073);
  let windPatch=noise(q*scale.yz-vec2f(frame.settings.x*0.095,0))*scale;
  let gust=smoothstep(-0.48,0.48,windPatch.x);
  gain=mix(1.0,mix(0.4,1.6,gust),sqrt(chop));
  let dx=local*pixelX;let dy=local*pixelY;
  let a=shortWaveSlope(q,dx,dy,vec2f(1.48,0.81),0.060,windPatch*4.1);
  let b=shortWaveSlope(q,dx,dy,vec2f(1.63,-2.21),0.029,vec3f(2.1,0,0)-windPatch*3.4);
  shortWaves=(basis*(a+b))*(chop*gain*(1.0-smoothstep(7.0,13.333334,footprint)));
 }
 var capillary=vec2f(0);
 if(chop>0.0&&footprint<0.16){
  let u=shortWind(chop);
  let octaves=array<NoiseLayer,5>(shortOctaveAt(p,vec2f(0.99255,0.12187),25.0,vec2f(0.37,5.1),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.95630,-0.29237),48.0,vec2f(8.3,1.9),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.89879,0.43837),92.0,vec2f(2.6,7.7),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.78801,-0.61566),177.0,vec2f(6.1,3.3),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.68200,0.73135),340.0,vec2f(4.4,9.6),pixelX,pixelY));
  var n:array<vec2f,5>;
  for(var k=0u;k<waterLoops(5u);k++){n[k]=vec2f(0);if(octaves[k].detail>0.0){n[k]=noise(octaves[k].at).yz;}}
  let o=shortOctaveSlope(octaves[0],25.0,u,n[0])+shortOctaveSlope(octaves[1],48.0,u,n[1])
   +shortOctaveSlope(octaves[2],92.0,u,n[2])+shortOctaveSlope(octaves[3],177.0,u,n[3])
   +shortOctaveSlope(octaves[4],340.0,u,n[4]);
  capillary=o.xy;resolvedShort=o.z*gain*gain;
 }
 let agitated=(slope*(1.0+3.0*chop)+windSea*chop)*gain+shortWaves+capillary*gain;
 ripple=vec3f(-agitated.x,0,-agitated.y)*(1.0-shown);
 }
 let detail=seaDetail(i.xz,meshWidth(i.width),surfDx,surfDy)*(1.0-shown);
 let n=normalize(i.normal+ripple-vec3f(detail.x,0.0,detail.y));
 // A box pixel over a locally linear normal field has variance (dx^2 + dy^2)/12.
 // Fold it into the squared microfacet width so the sky and SSR share the same filtered lobe.
 let normalDx=dpdx(n);let normalDy=dpdy(n);
 let variance=(dot(normalDx,normalDx)+dot(normalDy,normalDy))/12.0;
 // Keep all quad lanes alive until the derivatives of both the shoreline and water normal have been read.
 if(dry){discard;}
 let v=normalize(frame.eye.xyz-i.world);let nv=clamp(dot(n,v),0.001,1.0);
 // Sand the swell lifts off the bed hangs in the water: a grey, nearly flat extinction of up to 1.4 per metre over
 // clear water's (murk, from surf.ts), so a surf zone reads as turbid green-grey water, not a clear lagoon over sand.
 var optical=min(50.0,gap/max(0.15,abs(v.y)));var opticalGap=gap;
 let unbentPath=optical;
 let hdr=hdrSkyScale()>0.0;
 var irradiance=vec3f(0);
 var ambient=frame.eye.w;
 if(hdr){irradiance=hdrDiffuse();ambient*=clamp(dot(irradiance,vec3f(0.2126,0.7152,0.0722))/0.02,0.0,1.0);}
 else{ambient*=skyAmbient();}
 // HDR water body and seabed use the sky's RGB irradiance relative to an 18% grey reference exposure.
 let diffuse=select(vec3f(ambient),irradiance*(frame.eye.w/0.18),hdr);
 let approximateBed=vec3f(0.28,0.25,0.17)*(diffuse+frame.radiance.rgb*frame.sun.w*0.12);
 var bottom=approximateBed;
 var openRefractionWeight=1.0;
 // Without a scene colour (KB-WATER-UNDERGREY1) open water over a drawn surface lets the frame already drawn under it
 // show through by its Beer-Lambert transmittance (blended, "through" below) in place of the approximate seabed, which
 // painted a floating hull's submerged part and the water round it one flat sand grey. Straight through: refraction
 // needs sceneColor. Coastal water keeps the approximate bed, which its heightmap may hold where nothing is drawn.
 let seeThrough=BLEND_UNDER&&frame.radiance.w<=0.5&&frame.flow.w<0.5&&sceneDepth>0.0;
 if(seeThrough){bottom=vec3f(0);}
 if(frame.radiance.w>0.5&&refraction>0.0){
  let bent=refract(-v,n,0.75187970);
  let a=frame.camera*vec4f(i.world,1);let b=frame.camera*vec4f(bent,0);
  var hit=refractedScene(a,b,min(50.0,gap/max(0.05,-bent.y)));
  if(hit.w<0.0){hit=refractionCrossing(a,b);}
  if(hit.w>0.0){
   // Fade valid hits only near the boundary so the miss colour does not form a hard band at the edge.
   if(REFRACTION_EDGE_FADE>0.0){
    let at=a+b*hit.w;
    let ndc=abs(at.xy/at.w);
    // Shader validation checks constant intervals even in the disabled branch.
    let width=max(2.0*REFRACTION_EDGE_FADE,1e-7);
    let confidence=smoothstep(0.0,width,1.0-max(ndc.x,ndc.y));
    if(frame.flow.w<0.5){openRefractionWeight=confidence;}else{refraction*=confidence;}
   }
   bottom=mix(bottom,hit.rgb,refraction);
   optical=mix(optical,hit.w,refraction);opticalGap=mix(gap,max(0.0,-bent.y*hit.w),refraction);
  }else if(frame.flow.w<0.5){
   // In uncharted water the straight ray's depth says nothing about a missing bent ray's bottom.
   optical=50.0;opticalGap=50.0;
   if(HORIZON&&REFRACTION_EDGE_FADE>0.0){openRefractionWeight=0.0;}
  }
 }
 let extinction=vec3f(0.38,0.10,0.045)+vec3f(1.4,1.3,1.5)*murk;
 let transmission=exp(-extinction*optical);
 let nl=clamp(dot(n,frame.sun.xyz),0.0,1.0);
 let baseRough=clamp(max(frame.foam.w,0.12+normalWidth*0.6+footprint*0.025),frame.foam.w,max(0.4,frame.foam.w));
 let alpha=baseRough*baseRough;
 let rough=min(sqrt(sqrt(alpha*alpha+2.0*variance)),max(0.55,frame.foam.w));
 // A down-going reflection on an open wave is partly blocked by neighbouring water. A broad transition
 // with residual skylight approximates the light returned by other facets without tracing secondary rays.
 let reflectedY=reflect(-v,n).y;
 let skyVisible=1.0-0.34*smoothstep(0.0,0.18+1.41421356*rough*rough,-reflectedY);
 let reflection=fresnel(nv)*mix(1.0,skyVisible,open);
 let glint=directionalGlint(frame.lights[0],n,v,rough)+directionalGlint(frame.lights[1],n,v,rough);
 // Glints and foam lose the direct light in its shadow; the map is read only where either shows.
 var shade=1.0;if(foam>0.002||max(glint.x,max(glint.y,glint.z))>0.002){shade=waterShadow(i.world);}
 let shallowBand=select(0.0,1.0-smoothstep(0.0,frame.shallow.w,opticalGap),frame.shallow.w>0.0);
 let bodyLight=diffuse+frame.radiance.rgb*nl*frame.sun.w*0.12;
 let body=bottom*transmission+frame.color.rgb*(vec3f(1)-transmission)*bodyLight+(frame.shallow.rgb-frame.color.rgb)*shallowBand*(vec3f(1)-transmission)*bodyLight;
 var volume=body;
 if(REFRACTION_EDGE_FADE>0.0&&openRefractionWeight<1.0){
  var fallbackPath=50.0;var fallbackGap=50.0;var fallbackBottom=approximateBed;
  // The undistorted pixel has a valid visible bed behind the rendered surface even when its refracted ray exits the
  // view. Use that sample with its own path length, like the depth-attenuated blended path. Fading a shallow pixel to
  // fifty metres of water instead puts a dark border on the image, independent of the bed's actual geometry.
  if(HORIZON&&sceneDepth>0.0&&linear(sceneDepth)>waterDistance){
   fallbackPath=unbentPath;fallbackGap=gap;fallbackBottom=textureLoad(opaque,pixel,0).rgb;
  }
  let fallbackTransmission=exp(-extinction*fallbackPath);
  let fallbackBand=select(0.0,1.0-smoothstep(0.0,frame.shallow.w,fallbackGap),frame.shallow.w>0.0);
  let fallback=fallbackBottom*fallbackTransmission+mix(frame.color.rgb,frame.shallow.rgb,fallbackBand)*(vec3f(1)-fallbackTransmission)*bodyLight;
  volume=mix(fallback,body,openRefractionWeight);
 }
 // Foam (KB-WATER-WHITEWATERLIGHT1): a layer of bubbles that scatters light many times, lit from above by the sky and
 // the sun (foamLight, under the shader head's notes), with the lumps and hollows of a broken bore.
 // Surface effects tint the deep layer's reflectance here (flood-silt.ts mud, ships.ts wake tint).
 let foamAlbedo=FOAM_ALBEDO;
 var foamColor=vec3f(0);
 if(shown>0.002){
  var skyLight=vec3f(ambient);if(hdr){skyLight=max(irradiance,skyLight);}else{skyLight=max(foamSky(),skyLight);}
  foamColor=foamLight(foamAlbedo,n,i.world.xz,shown,foamDepth,footprint,grainDetail,skyLight,frame.radiance.rgb*frame.sun.w*shade,frame.sun.xyz);
 }
 ${surfaceComposition}
 // The water under the layer still shows through it by the layer's two-way transmittance T^2 (Kubelka-Munk over a
 // substrate, the water's own reflectance too small for the interreflection term): thin lace is grey-green, not grey.
 let foamThrough=foamTransmit(foamAlbedo,foamDepth);
 color=mix(color,foamColor+foamThrough*foamThrough*color,shown);
 // The share of the frame under the water that reaches the eye: through the body (its luminance-weighted transmittance)
 // and past the reflection and the foam. A display target holds encoded values, so the share is encoded too (power
 // 1 / 2.2, the sRGB curve's mean exponent): the blend scales the display value as the light scales the linear one.
 var through=0.0;
 if(seeThrough){through=(1.0-reflection)*(1.0-shown)*dot(transmission,vec3f(0.2126,0.7152,0.0722));
  if(frame.cameraData.w<0.5){through=pow(through,1.0/2.2);}}
 if(frame.cameraData.w<0.5){color=toDisplay(color);}
 // TAA's reactive mask (Water.reactiveTexture, KB-WATER-TAASMEAR1): the waves move the surface's shading with no motion
 // vector to follow it, so history is distrusted where the fastest train's crests travel more than a quarter pixel
 // a frame (full by one pixel); far off, where a frame's travel is under that, TAA keeps its history.
 var travel=0.6;
 for(var j=0u;j<u32(frame.settings.w);j++){travel=max(travel,sqrt(9.81/max(frame.waves[j].wave.w,1e-4)));}
 let reactive=smoothstep(0.25,1.0,travel*frame.cameraData.z/max(footprint,1e-6));
 // Water.surfaceTexture: 1 wherever the water is the surface drawn (KB-LOOK-TV-CREEKWATER1).
 ${surfaceOutput}
}`;
// With a shadow source its own filtered visibility (bind group 1) shades the surface; without one the light is unblocked.
// SSR capture (`setCapture`): the same fragment, ending in what screen-space reflections replace: the sky reflection the
// water added (times the Fresnel weight and the foam's share) and that weight, with the rippled normal and roughness.
// Water's colour over what is drawn under it: src + dst (1 - alpha), the fragment's alpha 1 - `through`.
const SEE_THROUGH: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
// Leave the bounded Water shader intact. The ocean drops the vertex depth clamp on its real grid and adds a flat
// quad distinguished by negative sample width. Its depth is the sky's and it fills only beyond the original far clip.
function horizonDepthShader(code: string): string {
  const vertex =
    'let v=surface(xz,sampleWidth);let at=bend(v.position);var clip=frame.camera*vec4f(at,1);if(HORIZON){clip.z=max(clip.z,0.000001*clip.w);}return Output(clip,v.normal,at,v.crest,xz,sampleWidth);';
  const discard = 'if(dry){discard;}';
  if (!code.includes(vertex) || !code.includes(discard))
    throw margoError(
      'unsupported',
      'Water horizon depth needs the unclipped surface and dry-fragment anchors; update its shader edit',
    );
  return code
    .replace(
      vertex,
      `if(sampleWidth<0.0){
        let p=vec3f(xz.x,frame.settings.y,xz.y);let clip=frame.camera*vec4f(p,1);
        return Output(vec4f(clip.xy,0.0,clip.w),vec3f(0,1,0),p,0.0,xz,sampleWidth);
       }
       let v=surface(xz,sampleWidth);let at=bend(v.position);
       return Output(frame.camera*vec4f(at,1),v.normal,at,v.crest,xz,sampleWidth);`,
    )
    .replace(discard, `if(i.clip.z==0.0&&(frame.camera*vec4f(i.world,1)).z>0.0){discard;}\n ${discard}`);
}
// SSR's own outputs (post ssr.ts): only for it does the water write the sky reflection SSR replaces.
const ssrOutputs =
  /struct MargoSSR \{\s*@location\(0\) specular:vec4f,\s*@location\(1\) weight:vec4f,\s*@location\(2\) normal:vec4f\s*\}/;
function captureShader(code: string, declarations: string): string {
  // Any other effect (SceneTargets, MeshBlend, LightBounce) declares its own MargoSSR and `margoSSR(n, v, base, metal,
  // rough)`: the water hands it its surface (normal, body colour with the foam it shows, roughness, not metal).
  const tail = ssrOutputs.test(declarations)
    ? `let keep=reflection*(1.0-shown);_=body;_=glint*shade;return MargoSSR(vec4f(skyColor(reflect(-v,n),rough)*keep,rough),vec4f(vec3f(keep),1),vec4f(n*0.5+0.5,${ssrWater}));`
    : `_=body;_=glint*shade;_=reflection;${declarations.includes('var<private> margoPosition') ? 'margoPosition=i.world;' : ''}return margoSSR(n,v,mix(frame.color.rgb,foamColor,shown),0.0,rough);`;
  // The surface emits these boundaries. The material pass shares the normal and volume above them while
  // refraction, foam, fog and colour mapping remain free to change the beauty output.
  const fragment = code.indexOf(surfaceFragment);
  const start = fragment + surfaceFragment.length;
  const compose = code.indexOf(surfaceComposition, start);
  const output = code.indexOf(surfaceOutput, compose + surfaceComposition.length);
  if (fragment < 0 || compose < 0 || output < 0)
    throw margoError('unsupported', 'Water capture needs the water fragment output boundaries');
  return (
    declarations +
    code.slice(0, fragment) +
    '@fragment fn fragment(i:Output)->MargoSSR{' +
    code.slice(start, compose) +
    tail +
    code.slice(output + surfaceOutput.length)
  );
}
// Scene fog (`setFog`): the same place environment's Fog mixes on meshes, after the display tone mapping and before the
// sRGB encoding on an 8-bit target, in linear radiance on an HDR one. The SSR capture replaces this tail, so it is unfogged.
const fogFrom = 'if(frame.cameraData.w<0.5){color=toDisplay(color);}',
  fogTo =
    'let fogA=fogAmount(i.world);if(frame.cameraData.w<0.5){let mapped=mix(pbrNeutral(max(color,vec3f(0))),margoFog.color.rgb,fogA);color=select(mapped*12.92,1.055*pow(mapped,vec3f(1.0/2.4))-0.055,mapped>=vec3f(0.0031308));}else{color=mix(color,margoFog.color.rgb,fogA);}';
function foggedShader(code: string): string {
  if (code.split(fogFrom).length !== 2)
    throw margoError('unsupported', 'Water fog needs the water fragment it was written for; update its fog edit');
  return code.replace(fogFrom, fogTo) + fogWgsl(0, 8);
}
const unshadowed = '\nfn waterShadow(p:vec3f)->f32 {return 1.0;}';
const shadowed = '\nfn waterShadow(p:vec3f)->f32 {return shadowVisibility(p,vec3f(0,1,0));}';
const depthCopy = `
@group(0) @binding(0) var sceneDepth:texture_depth_2d;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
 let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);
}
@fragment fn fragment(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {return textureLoad(sceneDepth,vec2i(p.xy),0);}
`;
let instances = 0;
function unit(value: number, name: string): number {
  if (typeof value !== 'number' || !(value >= 0 && value <= 1))
    throw fault('unsupported', `Invalid water ${name}; use a number from 0 to 1`, 'ocean');
  return value;
}
// How far the horizon grid's last row lies from the camera, in metres: atan(10 km / 10,000 km) is 0.06 degrees.
const HORIZON_REACH = 10_000_000;
/** One view's foam history and the bind groups that read it. */
interface WaterView {
  foam: GPUTexture[];
  foamViews: GPUTextureView[];
  // TAA's reactive mask of this view's last frame (Water.reactiveTexture).
  reactive?: GPUTexture;
  reactiveView?: GPUTextureView;
  // Where this view's last frame drew the water (Water.surfaceTexture).
  surface?: GPUTexture;
  surfaceView?: GPUTextureView;
  current: number;
  foamTime?: number;
  foamInterval: number;
  groups: GPUBindGroup[];
  // Resources of each group (the capture pipeline has its own auto layout) and which group this view drew with.
  resources: GPUBindingResource[][];
  drawn: number;
  excludes?: QueryState['excludes'];
  built: number;
  // Capture groups per capture pipeline (each effect that captures this water has its own).
  captureGroups: Map<GPURenderPipeline, GPUBindGroup[]>;
}
/**
 * An opaque, Y-up water surface: up to eight Gerstner swell trains with analytic normals, Fresnel reflection, glints,
 * absorption and shoreline foam, with optional terrain-coupled shallow-water flow and spray. `Water.attach(engine,
 * options)`; WebGPU only.
 * @throws MargoError `'unsupported'` (errors#ocean) for invalid options; `'failed'` for a folding wave steepness.
 * @throws MargoError `'unsupported'` on a WebGL engine, `'disposed'` after `dispose()`, `'state'` during a frame when a
 * borrowed texture (depth, reflection, scene colour, terrain heightmap) does not have the required size or format.
 */
export class Water implements EnginePlugin {
  private readonly attachment: GPURenderPassColorAttachment = { view: undefined!, loadOp: 'load', storeOp: 'store' };
  private readonly foamAttachment: GPURenderPassColorAttachment = {
    view: undefined!,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
  };
  private readonly depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined!,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
    stencilReadOnly: true,
  };
  private readonly reactiveAttachment: GPURenderPassColorAttachment = {
    view: undefined!,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
  };
  private readonly surfaceAttachment: GPURenderPassColorAttachment = {
    view: undefined!,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
  };
  private readonly presentation: GPURenderPassDescriptor = {
    colorAttachments: [this.attachment, this.foamAttachment, this.reactiveAttachment, this.surfaceAttachment],
    depthStencilAttachment: this.depthAttachment,
  };
  private readonly copiedDepth: GPURenderPassDepthStencilAttachment = {
    view: undefined!,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
    stencilReadOnly: true,
  };
  private readonly depthPresentation: GPURenderPassDescriptor = {
    colorAttachments: [],
    depthStencilAttachment: this.copiedDepth,
  };
  private foamMSAA?: GPUTexture;
  private foamMSAAView?: GPUTextureView;
  private reactiveMSAA?: GPUTexture;
  private reactiveMSAAView?: GPUTextureView;
  private surfaceMSAA?: GPUTexture;
  private surfaceMSAAView?: GPUTextureView;
  private surfaceDepth?: GPUTexture;
  private surfaceView?: GPUTextureView;
  private copyPipeline?: GPURenderPipeline;
  private copyKey = '';
  private copyGroup?: GPUBindGroup;
  private copyBuilt = -1;
  private depthView?: GPUTextureView;
  private reflected?: GPUTexture;
  private captured?: GPUTexture;
  private capturedView?: GPUTextureView;
  private skySampler?: GPUSampler;
  private spray?: Spray;
  private readonly colorSource: GPUTexelCopyTextureInfo = { texture: undefined! };
  private readonly colorTarget: GPUTexelCopyTextureInfo = { texture: undefined! };
  private readonly colorSize: GPUExtent3DDict = { width: 1, height: 1, depthOrArrayLayers: 1 };
  // Foam history and its bind groups per engine view (the plain frame is one too), released when a view is not drawn
  // for a frame. `built` bumps when a binding all views share changes, so each view rebuilds its groups once.
  private readonly views = new ViewStates<WaterView>(
    () => ({
      foam: [],
      foamViews: [],
      current: 0,
      foamInterval: -1,
      groups: [],
      resources: [],
      drawn: 0,
      built: -1,
      captureGroups: new Map(),
    }),
    (view) => {
      for (const texture of view.foam) texture.destroy();
      view.reactive?.destroy();
      view.surface?.destroy();
      if (view === this.drawnView) this.drawnView = undefined;
    },
  );
  // `view` is this frame's view, cleared at the start of each frame so the SSR capture draw only uses a view drawn this
  // frame. `drawnView` is the view drawn last, which WaveQuery reads: it lives until a newer draw or its release, so a
  // capture from a plugin's onPreUpdate (after this one's) still reads the frame on screen.
  private view?: WaterView;
  private drawnView?: WaterView;
  private built = 0;
  private shaderCode = '';
  private effectBindings: GPUBindGroupEntry[] = [];
  private vertexBindings: GPUBindGroupEntry[] = [];
  private capture?: WaterCapture;
  // Capture pipelines keyed by the shader, the effect's declarations, targets and pass format: one water captured by
  // two effects keeps both, each with that effect's own MargoSSR outputs.
  private readonly captures = new Map<
    string,
    { pipeline: GPURenderPipeline; shadow?: GPUBindGroup; shadowEntries?: GPUBindGroupEntry[] }
  >();
  private readonly disposers = new Set<() => void>();
  private shadowGroup?: GPUBindGroup;
  private shadowEntries?: GPUBindGroupEntry[];
  private sampledDepth?: GPUTexture;
  private coastal?: WaterSolver;
  /** What the flow was built with: water/rivers' kernels and a `water/flood` solver factory. */
  private coastalSource?: readonly [unknown, unknown];
  readonly name = 'water:' + ++instances;
  private engine?: Engine;
  private source?: () => GPUTexture | undefined;
  private shared?: ReturnType<typeof acquireDepth>;
  private uniform?: GPUBuffer;
  // The capture's own frame values: the surface's, from the capture's unjittered camera (KB-WATER-CAPTURECAM1).
  private captureUniform?: GPUBuffer;
  private captureValues?: Float32Array;
  private vertices?: GPUBuffer;
  private indices?: GPUBuffer;
  private count = 0;
  private pipeline?: GPURenderPipeline;
  private format = '';
  private seconds = 0;
  private readonly values = new Float32Array(SEA_AT + 4 + WATER_SEA_WAVES * 4);
  /** Flow ticks run since the flow was built, with a film clock. */
  private flowTicks = 0;
  /** The ring of per-tick frame-uniform slices, with a film clock (made on first use). */
  private ring?: GPUBuffer;
  private ringData?: Float32Array;
  private tickSlice?: Float32Array;
  /** The sea's rows of the frame uniform, a view made once (a frame makes no typed-array views). */
  private readonly seaRows = this.values.subarray(SEA_AT + 4);
  private fogSource: FogLike | null = null;
  private fogBuffer?: GPUBuffer;
  private readonly fogData = new Float32Array(12);
  private readonly waveHeights = new Float32Array(8);
  private maxWaveHeight = 0;
  /** The wind the swell trains follow (set with `options.wind`). */
  private windSea?: { speed: number; fetch?: number; direction?: readonly [number, number] };
  /** True while the foam follows the wind (`wind` set, `whitecaps` omitted or not yet set by hand). */
  private foamFollowsWind = false;
  /** True while the streaks follow the wind (`streaks` omitted or handed back with `setStreaks(null)`). */
  private streaksFollowWind = true;
  private disposed = false;
  private readonly positions: Float32Array;
  private readonly triangles: Uint32Array;
  private readonly horizon: boolean;
  // The far grid of a horizon sea (WaterOptions.far), the regular grid's central half extents it starts from, and the
  // first index of its vertices in the mesh.
  private readonly far: FarGridSettings | null;
  private farInner: [number, number] = [0, 0];
  private farRingCache?: { key: string; rings: ReturnType<typeof farRings> };
  private readonly contactFromSurface: boolean;
  // Regular cell width and depth: the step a horizon grid follows the camera in.
  private readonly cell: readonly [number, number];
  private readonly sampleWidth: number;
  // Retained CPU cache for `options.sea` synchronous sampling (allocated lazily on first `sample()` call).
  private cpuSeaTime = NaN;
  private cpuSeaCount = 0;
  private cpuSeaWaves?: Float32Array;
  private cpuSeaNext?: Float32Array;
  private cpuSeaRates?: Float32Array;
  /** The sea of the wind Water draws when given neither `waves` nor `sea` (rebuilt by `setWind`). */
  private ownSea?: WindSea;
  /** The sea drawn on the open surface: `options.sea`, else Water's own wind sea, else none (the trains). */
  private drawnSea?: WaterSea;
  constructor(readonly options: WaterOptions = {}) {
    const {
      size = [100, 100],
      segments = 128,
      height = 0,
      color = [0.01, 0.18, 0.25],
      foamDistance = 1,
      // The calm real default: the sea of a 6 m/s wind (a gentle breeze, Beaufort 4), not two hand-set trains.
      waves = seaOf(options.wind ?? DEFAULT_WIND).waves,
    } = options;
    if (!options.waves) {
      const w = windOf(options.wind ?? DEFAULT_WIND);
      this.windSea = { speed: w.speed, fetch: w.fetch, direction: w.direction };
    }
    if (
      size.length !== 2 ||
      size.some((v) => !Number.isFinite(Math.fround(v)) || v <= 0 || v > 100000) ||
      !Number.isInteger(segments) ||
      segments < 1 ||
      segments > 512 ||
      !Number.isFinite(Math.fround(height)) ||
      !Number.isFinite(foamDistance) ||
      foamDistance <= 0 ||
      foamDistance > 100 ||
      color.length !== 3 ||
      color.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
      waves.length < 1 ||
      waves.length > 8 ||
      (options.depth !== undefined && typeof options.depth !== 'function')
    )
      throw fault(
        'unsupported',
        'Invalid water options; use size and segments above 0, finite color and height, 1 to 8 waves and a depth function',
        'ocean',
      );
    if (options.sea !== undefined && typeof options.sea?.waveComponents !== 'function')
      throw fault(
        'unsupported',
        'Water sea needs waveComponents(t, out); pass a SpectralSea from @margoengine/physics/sea',
        'ocean',
      );
    if (options.contactFoam !== undefined && options.contactFoam !== 'depth' && options.contactFoam !== 'surface')
      throw fault('unsupported', "Invalid water contactFoam; use 'depth' or 'surface'", 'ocean');
    this.contactFromSurface = options.contactFoam === 'surface';
    // A sea's own waves replace the swell trains on the open surface. A sea passed alone leaves no trains (their count is
    // 0; the rows keep the wind's direction for the ripples and foam patterns that read it). Water's own wind sea, or a
    // sea passed with `waves`, keeps the trains for the coast, its surf, spray and flow: the surface skips them while sea
    // rows are drawn (frame.sea.x > 0).
    if (!options.sea && !options.waves && this.windSea) this.ownSea = windSea(this.windSea.speed, this.windSea);
    this.drawnSea = options.sea ?? this.ownSea;
    this.setChoppiness(options.choppiness ?? null);
    this.values.set([0, height, foamDistance, options.sea && !options.waves ? 0 : waves.length], 20);
    this.values[SEA_ZERO_AT] = 0;
    this.values.set(color, 24);
    this.values[135] = 0.12;
    this.values.set([0, 0.28, 0.3], 136);
    this.values.set([0.6, 0.8, 0, 3, 1, 0.9, 0.75, 0], 104);
    this.setWhitecaps(options.whitecaps ?? 0).setChop(options.chop ?? 0);
    this.foamFollowsWind = options.whitecaps === undefined && !!this.windSea;
    this.setStreaks(options.streaks ?? null);
    if (
      (options.reflection !== undefined && typeof options.reflection !== 'function') ||
      (options.reflectionEnvironment !== undefined && !validWaterSky(options.reflectionEnvironment))
    )
      throw fault(
        'unsupported',
        'Invalid water optics; pass a Sky texture callback as reflection or an HDR Environment as reflectionEnvironment',
        'ocean',
      );
    if (
      (options.sceneColor !== undefined && typeof options.sceneColor !== 'function') ||
      (options.spray !== undefined && typeof options.spray !== 'boolean') ||
      (options.spray && !options.terrain) ||
      (options.sprayCount !== undefined &&
        (!Number.isInteger(options.sprayCount) ||
          options.sprayCount < 64 ||
          options.sprayCount > 65536 ||
          options.sprayCount % 64 !== 0)) ||
      (options.horizon !== undefined && typeof options.horizon !== 'boolean')
    )
      throw fault(
        'unsupported',
        'Invalid water optics or spray options; sceneColor takes a function and horizon takes a boolean, spray needs options.terrain, and sprayCount is a multiple of 64 from 64 to 65536',
        'ocean',
      );
    const edgeFade = options.refractionEdgeFade;
    if (edgeFade !== undefined && (!Number.isFinite(edgeFade) || edgeFade < 0 || edgeFade > 0.5))
      throw fault('unsupported', 'Water refractionEdgeFade must be a viewport fraction from 0 to 0.5', 'ocean');
    if (
      options.shadows !== undefined &&
      (typeof options.shadows?.pbr !== 'function' || typeof options.shadows?.bindings !== 'function')
    )
      throw fault(
        'unsupported',
        'Water shadows need pbr() and bindings(); pass a Shadows from @margoengine/shadows',
        'ocean',
      );
    if (
      (options.fill !== undefined && (typeof options.fill !== 'function' || !options.terrain)) ||
      (options.still !== undefined && (typeof options.still !== 'boolean' || !options.terrain || options.spray))
    )
      throw fault(
        'unsupported',
        'Invalid water fill or still; fill takes a function, still a boolean, both need options.terrain and still does not take spray',
        'ocean',
      );
    this.validateLights();
    this.horizon = options.horizon ?? false;
    this.far = this.horizon
      ? farGridSettings(options.far, (what) => {
          throw fault('unsupported', `Invalid water far grid; ${what}`, 'ocean');
        })
      : null;
    this.cell = [size[0] / segments, size[1] / segments];
    this.sampleWidth = Math.hypot(this.cell[0], this.cell[1]);
    this.values[98] = this.values[99] = 1;
    const terrain = options.terrain;
    if (terrain) {
      if (
        typeof terrain.heightmap !== 'function' ||
        terrain.origin.length !== 2 ||
        terrain.origin.some((v) => !Number.isFinite(Math.fround(v))) ||
        terrain.size.length !== 2 ||
        terrain.size.some((v) => !Number.isFinite(Math.fround(v)) || v <= 0 || v > 100000) ||
        (terrain.heights !== undefined &&
          (typeof terrain.heights !== 'object' ||
            terrain.heights === null ||
            !Number.isInteger(terrain.heights.width) ||
            !Number.isInteger(terrain.heights.height) ||
            terrain.heights.width < 2 ||
            terrain.heights.height < 2 ||
            terrain.heights.width > WATER_TERRAIN_MAX ||
            terrain.heights.height > WATER_TERRAIN_MAX ||
            terrain.heights.data?.length !== terrain.heights.width * terrain.heights.height))
      )
        throw fault(
          'unsupported',
          'Invalid water terrain; pass a heightmap function, a finite origin [x, z], a size [x, z] from 0 to 100000 and heights of width x height values (2 to 8192 a side)',
          'ocean',
        );
      this.values.set(terrain.origin, 96);
      this.values.set(terrain.size, 98);
      this.values[103] = 1;
    }
    const edge = Math.hypot(size[0] / segments, size[1] / segments);
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i],
        length = Math.hypot(...w.direction),
        q = w.steepness ?? 0.5;
      if (
        w.direction.length !== 2 ||
        w.direction.some((v) => !Number.isFinite(v)) ||
        !length ||
        !Number.isFinite(w.amplitude) ||
        w.amplitude < 0 ||
        w.amplitude > 100 ||
        !Number.isFinite(w.wavelength) ||
        w.wavelength <= 0 ||
        w.wavelength > 100000 ||
        !Number.isFinite(q) ||
        q < 0 ||
        q > 1 ||
        !Number.isFinite(w.phase ?? 0)
      )
        throw fault(
          'unsupported',
          'Invalid Gerstner wave; use a non-zero [x, z] direction, amplitude 0-100, wavelength above 0 up to 100000, steepness 0-1',
          'ocean',
        );
      const k = (2 * Math.PI) / w.wavelength;
      if (q * w.amplitude * k > 1 / waves.length)
        throw fault(
          'failed',
          'Wave steepness would fold the surface; lower the amplitude or steepness, or lengthen the wavelength',
          'geometry',
        );
      // Fade waves shorter than four triangle edges to prevent mesh sampling artifacts.
      const t = Math.max(0, Math.min(1, (w.wavelength / edge - 2) / 2));
      this.values.set(
        [
          w.direction[0] / length,
          w.direction[1] / length,
          w.amplitude,
          k,
          q,
          // Deep-water dispersion omega = sqrt(g k) (Tessendorf 2001).
          Math.sqrt(9.81 * k),
          w.phase ?? 0,
          t * t * (3 - 2 * t),
        ],
        32 + i * 8,
      );
      this.waveHeights[i] = w.amplitude;
      this.maxWaveHeight = Math.max(this.maxWaveHeight, w.amplitude);
    }
    this.followWind();
    const vertices = (segments + 1) ** 2,
      indices = segments ** 2 * 6,
      farMesh = this.far ? farGridMesh(this.far.columns, this.far.rings, vertices + 4) : null;
    this.positions = new Float32Array((vertices + (this.horizon ? 4 : 0)) * 3 + (farMesh?.positions.length ?? 0));
    this.triangles = new Uint32Array(indices + (this.horizon ? 6 : 0) + (farMesh?.triangles.length ?? 0));
    // Horizon rows: the central 75% of each axis keeps its regular cells and follows the camera (drawSurface); each
    // outer row but the last is `ratio` times wider than the one inside it, reaching 10 km past the grid's edge, so
    // waves fade over many rows instead of one. The last row lies HORIZON_REACH out, where a camera 10 km up sees the
    // sea's edge within a pixel of the true horizon (a 10 km square edge showed 14 degrees below it from 3 km).
    const inner = Math.max(0, Math.floor(segments * 0.875) - segments / 2),
      grown = segments / 2 - inner - 1,
      ratios = (this.horizon && grown > 0 ? size : []).map((s) => {
        const cell = s / segments,
          target = (s / 2 + 10000 - inner * cell) / cell,
          reach = (r: number) => (r * (r ** grown - 1)) / (r - 1);
        let low = 1,
          high = 2;
        while (reach(high) < target) high *= 2;
        for (let i = 0; i < 200; i++) {
          const mid = (low + high) / 2;
          if (reach(mid) < target) low = mid;
          else high = mid;
        }
        return high;
      });
    const coordinate = (i: number, axis: number) => {
      const u = i / segments - 0.5,
        d = Math.abs(i - segments / 2);
      if (!this.horizon || d <= inner) return u * size[axis];
      if (d >= segments / 2) return Math.sign(u) * HORIZON_REACH;
      const cell = size[axis] / segments,
        r = ratios[axis];
      return Math.sign(u) * (inner * cell + (cell * r * (r ** (d - inner) - 1)) / (r - 1));
    };
    const step = (i: number, axis: number) =>
      Math.max(
        coordinate(Math.min(segments, i + 1), axis) - coordinate(i, axis),
        coordinate(i, axis) - coordinate(Math.max(0, i - 1), axis),
      );
    for (let z = 0; z <= segments; z++)
      for (let x = 0; x <= segments; x++) {
        const o = (z * (segments + 1) + x) * 3;
        this.positions[o] = coordinate(x, 0);
        this.positions[o + 1] = coordinate(z, 1);
        this.positions[o + 2] = Math.hypot(step(x, 0), step(z, 1));
        if (x < segments && z < segments) {
          const a = o / 3,
            b = a + segments + 1;
          this.triangles.set([a, b, a + 1, a + 1, b, b + 1], (z * segments + x) * 6);
        }
      }
    if (this.horizon) {
      // Keep the real far clip for the displaced mesh. Clamping its shared vertices advances the depth of triangles
      // that cross the far plane and can draw over distant land. A separate flat quad at depth zero fills the sky there.
      const reach = HORIZON_REACH;
      this.positions.set([-reach, -reach, -1, reach, -reach, -1, -reach, reach, -1, reach, reach, -1], vertices * 3);
      this.triangles.set([vertices, vertices + 2, vertices + 1, vertices + 1, vertices + 2, vertices + 3], indices);
    }
    if (farMesh) {
      // The far grid takes over at the regular grid's central square (its `inner` cells each side of the middle).
      this.farInner = [inner * (size[0] / segments), inner * (size[1] / segments)];
      this.positions.set(farMesh.positions, (vertices + 4) * 3);
      this.triangles.set(farMesh.triangles, indices + 6);
    }
    this.count = this.triangles.length;
    queryStates.set(this, () =>
      this.disposed || !this.engine?.gpu || !this.uniform || !this.drawnView?.groups.length
        ? undefined
        : {
            kind: 'water',
            device: this.engine.gpu,
            token: this.uniform,
            values: this.values,
            time: this.values[20],
            shader: this.shaderCode.slice(0, this.shaderCode.indexOf('struct Output')),
            segments,
            positions: this.positions,
            regularHalfSize: this.values[FAR_GRID_AT + 3] > 0 ? this.farInner : undefined,
            resources: this.drawnView.resources[this.drawnView.drawn],
            coast: this.coastal,
            extraBindings: this.vertexBindings,
            extraVelocity: (surfaceEffects.get(this) ?? []).map((e) => e.velocity).filter((v): v is string => !!v),
            excludes: this.drawnView.excludes,
            still: this.shaderCode.includes('const STILL=true;'),
          },
    );
  }
  // The far grid's rows of the frame uniform for one view (FAR_GRID_AT): its wedge of azimuths, its rings out to twice
  // the horizon from the view's eye, and the earth's curve; rings 0 (none drawn) where the view's far plane falls short.
  private writeFarGrid(
    values: Float32Array,
    camera: { readonly matrix: ArrayLike<number>; readonly position: ArrayLike<number>; readonly far: number },
  ): void {
    values.fill(0, FAR_GRID_AT, FAR_GRID_AT + 12);
    const far = this.far;
    if (!far) return;
    const cell = Math.max(this.cell[0], this.cell[1]),
      inner = Math.max(cell, Math.min(this.farInner[0], this.farInner[1]) - cell),
      height = Math.max(0.5, camera.position[1]! - values[21]!),
      outer = farReach(height, inner, far.radius, camera.far);
    if (outer === null) return;
    const key = `${inner}:${outer}:${cell}:${far.rings}`;
    if (this.farRingCache?.key !== key) this.farRingCache = { key, rings: farRings(inner, outer, cell, far.rings) };
    const rings = this.farRingCache.rings,
      // a column of margin each side, so the wedge's straight edges never come inside the view
      wedge = farWedge(camera.matrix, (4 * Math.PI) / far.columns, far.columns);
    values.set([wedge.middle, wedge.width, far.columns, far.rings], FAR_GRID_AT);
    values.set([rings.inner, rings.knee, rings.growth, rings.kneeRing], FAR_GRID_AT + 4);
    values.set([rings.step, rings.outer, Number.isFinite(far.radius) ? 1 / (2 * far.radius) : 0, 0], FAR_GRID_AT + 8);
  }
  static attach(engine: EngineKernel, options: WaterOptions = {}): Water {
    const effect = new Water(options);
    engineRuntime(engine).use(effect);
    return effect;
  }
  /**
   * TAA's reactive mask for the water, which `@margoengine/taa` reads by itself each frame (nothing to wire; several
   * waters are combined by their maximum): red is how far to distrust history, 1 where the waves move the surface's look by a pixel or
   * more a frame and 0 where nothing moves or no water is drawn (`r8unorm`, the frame's size). The waves carry the
   * shading along with no motion vector that follows it, so without the mask TAA averages ten frames of moving
   * reflections and ripples into a sideways smear (KB-WATER-TAASMEAR1). Borrowed: the last drawn view's, replaced on
   * resize; undefined before the first frame.
   */
  get reactiveTexture(): GPUTexture | undefined {
    return this.drawnView?.reactive;
  }
  /**
   * Where the water is the surface drawn (`r8unorm`, the frame's size): red 1 where the water drew a pixel and 0
   * elsewhere, its share at a 4x MSAA edge, so a check or effect can treat the water itself and never what is drawn over
   * it (fire, smoke) as water. `@margoengine/headless/look` `shimmerMoving` fits a local gain under it, the view-angle
   * change of the water's reflection (KB-LOOK-TV-CREEKWATER1). Borrowed: the last drawn view's, replaced on resize;
   * undefined before the first frame.
   */
  get surfaceTexture(): GPUTexture | undefined {
    return this.drawnView?.surface;
  }
  /**
   * The foam mask the last draw wrote (`r8unorm`, the frame's size): red is the foam cover of each water pixel, shoreline,
   * whitecap, surf and ship foam together, 0 where no water or no foam is drawn. Water keeps two masks a view and
   * swaps them when its clock moves (a draw reads one as history and writes the other), so a mask picked by index is
   * the history the draw read, not what it drew; this is always the one just drawn (KB-WATER-FOAMREAD1). Borrowed: the
   * last drawn view's, replaced on resize; undefined before the first frame.
   */
  get foamTexture(): GPUTexture | undefined {
    const view = this.drawnView;
    return view?.foam[1 - view.current];
  }
  /** Borrowed coastal state; R is water depth in meters. Undefined before simulation or after restoration. */
  get coastalDepthTexture(): GPUTexture | undefined {
    return this.coastal?.states[this.coastal.current];
  }
  /** Borrowed scene depth including the water surface; changes on resize/restoration. */
  get depthTexture(): GPUTexture | undefined {
    return this.surfaceDepth;
  }
  /** The fog the water is drawn in (see `setFog`), or null. */
  get fog(): FogLike | null {
    return this.fogSource;
  }
  /**
   * Fogs the surface and its spray: `fog` is `@margoengine/environment`'s `Fog` or any object with its fields, read every
   * frame, with Fog's maths (linear near/far, exp2 density, height falloff) and mixed where Fog mixes on meshes (after
   * the display tone mapping on the canvas, in linear radiance on an HDR target), so fogged water matches fogged
   * terrain and a fully fogged surface shows the fog colour. `null` (the default) draws exactly as without fog. Setting
   * or clearing it recompiles the surface shader once; changing the fog or its `enabled` flag never does.
   * @throws TypeError when `fog` is neither an object nor null; RangeError or TypeError for an invalid field (the fog
   * check every fogged entry shares).
   */
  setFog(fog: FogLike | null): this {
    this.fogSource = checkFog(fog);
    return this;
  }
  /**
   * Sets the breaking whitecaps, 0-1 (see `WaterOptions.whitecaps`); read every frame. `null` hands the foam back to the
   * wind (a Water without `waves`) or turns it off (with `waves`), as a Water made without the option has it.
   * Throws MargoError `'unsupported'` outside 0-1.
   */
  setWhitecaps(amount: number | null): this {
    if (amount === null) {
      this.values[130] = this.values[132] = 0;
      this.foamFollowsWind = !!this.windSea;
      this.followWind();
      return this;
    }
    this.values[130] = unit(amount, 'whitecaps');
    // An amount is a share of the most whitecap cover measured at sea (followWind sets amount = cover / MOST_COVER), so
    // a hand amount covers what the calibrated tables say, rollers and residual foam together (KB-SEA13-CRESTBAND1), and
    // 1 is the heaviest storm sea, never more (KB-SEA13-SLABS1: amount 1 covered 25% of the sea, 3.3 times the most).
    this.values[132] = amount > 0 ? thresholdScore(amount * MOST_COVER) : 0;
    this.foamFollowsWind = false;
    return this;
  }
  /**
   * Sets the wind-blown foam streaks' cover, 0-1 (see `WaterOptions.streaks`); read every frame. `null` hands them back to
   * the wind (`streakCoverage` of its speed; none without a wind). Throws MargoError `'unsupported'` outside 0-1.
   */
  setStreaks(cover: number | null): this {
    this.streaksFollowWind = cover === null;
    if (cover === null) {
      this.values[STREAK_AT] = this.windSea ? streakCoverage(this.windSea.speed) : 0;
    } else this.values[STREAK_AT] = unit(cover, 'streaks');
    this.values[STREAK_AT + 1] = this.windSea?.speed ?? 0;
    return this;
  }
  /**
   * Sets the drawn sea's choppiness, 0-1 (see `WaterOptions.choppiness`); `null` takes the sea's own (`choppiness`, else
   * 0). Throws MargoError `'unsupported'` outside 0-1.
   */
  setChoppiness(lambda: number | null): this {
    const sea = this.drawnSea;
    this.values[STREAK_AT + 2] = lambda === null ? unit(sea?.choppiness ?? 0, 'sea choppiness') : unit(lambda, 'choppiness');
    const depth = sea?.stillDepth;
    this.values[STREAK_AT + 3] = typeof depth === 'number' && depth > 0 && depth < Infinity ? depth : 0;
    this.cpuSeaTime = NaN;
    return this;
  }
  /** The drawn sea's choppiness lambda, 0-1 (`WaterOptions.choppiness`). */
  get choppiness(): number {
    return this.values[STREAK_AT + 2]!;
  }
  /** The wind of the sea (`speed` m/s, `fetch` m, `direction` XZ), or undefined with `options.waves`. A copy. */
  get wind(): Readonly<WaterWind> | undefined {
    const w = this.windSea;
    return w && { speed: w.speed, fetch: w.fetch, direction: w.direction && [w.direction[0], w.direction[1]] };
  }
  /** Sets the deep-water colour, linear RGB 0-1 (see `WaterOptions.color`); read every frame. Throws MargoError `'unsupported'` otherwise. */
  setColor(color: readonly [number, number, number]): this {
    if (color.length !== 3 || color.some((v) => !Number.isFinite(v) || v < 0 || v > 1))
      throw fault('unsupported', 'Invalid water color; use three numbers from 0 to 1', 'ocean');
    this.values.set(color, 24);
    return this;
  }
  /**
   * Moves the mean sea level to world Y `y` (see `WaterOptions.height`), from -100,000 to 100,000; read every frame. With
   * `terrain`, the flow's map edge and its open-sea cells follow it, so a slow rise floods the land below it and a fall
   * drains it again (a storm surge or a tide); the open sea, the surf and the queries ride on it.
   * @throws MargoError `'unsupported'` outside that range; `'disposed'` after `dispose()`.
   */
  setSeaLevel(y: number): this {
    if (this.disposed) throw new MargoError('disposed', 'Water disposed; create a new Water');
    if (typeof y !== 'number' || !Number.isFinite(Math.fround(y)) || Math.abs(y) > 100000)
      throw fault('unsupported', 'Invalid water sea level; use a finite world Y from -100000 to 100000', 'ocean');
    this.values[21] = y;
    return this;
  }
  /**
   * Sets the open sea past the coastal grid's sea sides, or null (the default) for one flat sea level everywhere:
   * outside the grid the surface carries `profile`, the long wave travelling on to it, and near and past a sea side it
   * starts from the flow's own edge level where water stands there, so the open sea and the simulated edge meet with
   * no step. Needs `terrain`. Read every frame; `water/flood` sets it from its tsunamis and surge.
   * @throws MargoError `'unsupported'` for a profile of other than 2 to 64 finite samples, or a range or spread outside (0, 1e7].
   */
  setFarField(field: WaterFarField | null): this {
    const v = this.values;
    if (field === null) {
      v.fill(0, FAR_AT, FAR_AT + FAR_FLOATS);
      return this;
    }
    const profile = field?.profile,
      n = profile?.length ?? 0;
    if (!field || typeof field !== 'object' || n < 2 || n > WATER_FAR_SAMPLES)
      throw fault(
        'unsupported',
        `Invalid water far field; use { sides, profile, range } with 2 to ${WATER_FAR_SAMPLES} samples`,
        'ocean',
      );
    for (let i = 0; i < n; i++)
      if (!Number.isFinite(profile[i]) || Math.abs(profile[i]) > 1e5)
        throw fault(
          'unsupported',
          'Invalid water far field profile; use finite metres from -100000 to 100000',
          'ocean',
        );
    const span = (x: number | undefined, name: string, fallback: number) => {
      const y = x ?? fallback;
      if (!Number.isFinite(y) || y <= 0 || y > 1e7)
        throw fault('unsupported', `Invalid water far field ${name}; use metres above 0 and up to 10000000`, 'ocean');
      return y;
    };
    const t = this.options.terrain,
      range = span(field.range, 'range', 1),
      spread = span(field.spread, 'spread', t ? Math.max(t.size[0], t.size[1]) : 1),
      sides = field.sides ?? {};
    v.set([+!!sides.west, +!!sides.east, +!!sides.south, +!!sides.north, range, n, spread, 1], FAR_AT);
    for (let i = 0; i < WATER_FAR_SAMPLES; i++) v[FAR_AT + 8 + i] = profile[Math.min(i, n - 1)];
    return this;
  }
  /** The mean sea level, world Y (`WaterOptions.height`, or the last `setSeaLevel`). */
  get seaLevel(): number {
    return this.values[21];
  }
  /**
   * Sets the lowest roughness of the sun's glitter, 0.02 to 0.6 (0.12, the default, is the sea's own floor); a higher
   * floor widens and smooths the glints, as an animated feature draws them. Read every frame; MargoError outside.
   */
  setGlitterRoughness(roughness: number): this {
    if (!Number.isFinite(roughness) || roughness < 0.02 || roughness > 0.6)
      throw fault('unsupported', 'Invalid water glitterRoughness; use a number from 0.02 to 0.6', 'ocean');
    this.values[135] = roughness;
    return this;
  }
  /**
   * Sets how soft the foam's edges are, 0 (the physical foam) to 1: the foam's small-scale pattern fades and its edge
   * widens into larger, softer shapes. Read every frame; MargoError outside 0-1.
   */
  setFoamSoftness(amount: number): this {
    this.values[134] = unit(amount, 'foamSoftness');
    return this;
  }
  /**
   * Sets the shallow-water colour band: water over a bed less than `depth` metres below the surface takes `color`
   * (linear RGB 0-1) instead of the deep colour, fading to it at `depth`; a depth of 0 turns the band off. Read every
   * frame; MargoError for a colour outside 0-1 or a depth outside 0-100.
   */
  setShallow(color: readonly [number, number, number], depth: number): this {
    if (
      color.length !== 3 ||
      color.some((v) => !Number.isFinite(v) || v < 0 || v > 1) ||
      !Number.isFinite(depth) ||
      depth < 0 ||
      depth > 100
    )
      throw fault(
        'unsupported',
        'Invalid water shallow band; use a colour of three numbers from 0 to 1 and a depth from 0 to 100',
        'ocean',
      );
    this.values.set(color, 136);
    this.values[139] = depth;
    return this;
  }
  /** Sets the shoreline foam width, above 0 to 100 world units (see `WaterOptions.foamDistance`); read every frame. */
  setFoamDistance(distance: number): this {
    if (!Number.isFinite(distance) || distance <= 0 || distance > 100)
      throw fault('unsupported', 'Invalid water foamDistance; use a number above 0 and up to 100', 'ocean');
    this.values[22] = distance;
    return this;
  }
  /** Sets the wind chop, 0-1 (see `WaterOptions.chop`); read every frame. Throws MargoError outside 0-1. */
  setChop(amount: number): this {
    this.values[131] = unit(amount, 'chop');
    return this;
  }
  /**
   * Where this sea's swell starts breaking on its coast: the contour of `terrain.heights` at the sea level less
   * {@link breakerDepth} of the current trains (after `setWind` and `setWaveHeight`), as [x, z] segments, the line the
   * surf shader's breakers sit on in the mean. Empty without `terrain.heights`, without waves, or where no ground is that
   * deep. A `WeatherDrive` reads it to thicken the spray near the breakers. Kept until the depth or the sea level changes.
   */
  breakerLine(): [number, number][][] {
    const terrain = this.options.terrain;
    if (!terrain?.heights) return [];
    const waves = [];
    for (let i = 0; i < this.values[23]!; i++)
      waves.push({ amplitude: this.values[34 + i * 8]!, wavenumber: this.values[35 + i * 8]! });
    const depth = breakerDepth(waves),
      level = this.values[21]! - depth,
      held = this.breakers;
    if (held && held.level === level && held.data === terrain.heights.data) return held.lines;
    const lines = depth > 0 ? contourSegments(terrain.heights, terrain.origin, terrain.size, level) : [];
    this.breakers = { level, data: terrain.heights.data, lines };
    return lines;
  }
  private breakers?: { level: number; data: ArrayLike<number>; lines: [number, number][][] };
  /**
   * Sets the wind, a speed in m/s at 10 m or `{ speed, fetch, direction }`, and retunes the eight swell trains to its sea
   * (amplitudes, directions and steepness; the wavelengths stay). Read every frame; no fold at any speed.
   * @throws MargoError `'unsupported'` with `options.waves` (the trains are then fixed) or outside 0-100 m/s; `'disposed'`
   * after `dispose()`.
   */
  setWind(wind: number | WaterWind): this {
    if (this.disposed) throw new MargoError('disposed', 'Water disposed; create a new Water');
    if (!this.windSea)
      throw fault(
        'unsupported',
        'setWind needs a Water without options.waves; the trains you passed stay as they are',
        'ocean',
      );
    // A fetch or direction left out, or given as undefined, keeps the held one: the sea is built from the merged wind, so
    // it is the sea the Water then reports (a spread of `undefined` over the held values would build it from defaults).
    const next = windOf(wind),
      held = this.windSea;
    this.windSea = {
      speed: next.speed,
      fetch: next.fetch ?? held.fetch,
      direction: next.direction ?? held.direction,
    };
    const sea = seaOf(this.windSea);
    if (this.ownSea) {
      // The drawn sea follows the wind too (its amplitudes back to the wind's own, as the trains' are).
      this.drawnSea = this.ownSea = windSea(this.windSea.speed, this.windSea);
      this.cpuSeaTime = NaN;
    }
    this.maxWaveHeight = 0;
    sea.waves.forEach((w, i) => {
      const o = 32 + i * 8,
        length = Math.hypot(w.direction[0], w.direction[1]);
      this.values[o] = w.direction[0] / length;
      this.values[o + 1] = w.direction[1] / length;
      this.values[o + 2] = w.amplitude;
      this.values[o + 4] = w.steepness ?? 0.5;
      this.waveHeights[i] = w.amplitude;
      this.maxWaveHeight = Math.max(this.maxWaveHeight, w.amplitude);
    });
    this.followWind();
    return this;
  }
  /**
   * Sets the foam from the wind (see `WaterOptions.whitecaps`). A crest breaks where the swell's slope term of `whitecap()`
   * (a sum of sines of known amplitudes) passes a threshold. With a Gaussian crest of standard deviation sigma, the
   * threshold that a share p of the sea passes is sigma x z(p) (z from Abramowitz and Stegun 26.2.23). The fragment
   * obtains sigma from the waves resolved at its pixel. The foam that
   * reaches half white is thinner than the crest that passes (FOAM_Y, FOAM_Z, measured). Nothing but the waves' own numbers is
   * read, so the threshold follows the wind, the fetch and `setWaveHeight`, and the chop does not change it.
   */
  /**
   * Runs the flow ticks the film clock owes, at most `limit`, into `encoder`: each tick's slice of the frame uniform (its
   * start time on the wave clock, its step) worked out here in doubles, written once to the ring, copied into the frame
   * uniform before the tick's flow substep and spray step; the frame's own values copied back after the last. Returns how
   * many ran.
   */
  private tickFlow(
    device: GPUDevice,
    encoder: GPUCommandEncoder,
    clock: WaterClock,
    limit = WATER_FLOW_TICKS_PER_FRAME,
  ): number {
    const coastal = this.coastal as CoastalFlow,
      substeps = coastal.substeps,
      rate = flowRate(substeps),
      target = clock.ticks(rate);
    if (!Number.isSafeInteger(target) || target < 0)
      throw fault('unsupported', `A Water clock gives whole ticks from 0; got ${target}. Pass a FilmClock`, 'ocean');
    if (!coastal.isSetUp) {
      // The set-up (the surf's spin-up reads the wave clock) runs at the time of the flow's first tick, as a continuous
      // run from that time sets it up, whatever frame builds it: the tick's slice goes into the frame uniform before the
      // set-up's submissions and the frame's values back after them.
      const slice = (this.tickSlice ??= new Float32Array(TICK_FLOATS));
      for (let j = 0; j < TICK_FLOATS; j++) slice[j] = this.values[j]!;
      slice[20] = this.flowTicks / rate;
      slice[100] = substeps / (3 * rate);
      slice[30] = 1 / rate;
      device.queue.writeBuffer(this.uniform!, 0, slice as Float32Array<ArrayBuffer>);
      coastal.ready();
      device.queue.writeBuffer(this.uniform!, 0, this.values as Float32Array<ArrayBuffer>, 0, TICK_FLOATS);
    }
    const owed = Math.min(limit, target - this.flowTicks);
    if (!(owed > 0)) return 0;
    this.ring ??= device.createBuffer({
      size: (WATER_FLOW_TICKS_PER_FRAME + 1) * TICK_BYTES,
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const ring = (this.ringData ??= new Float32Array((WATER_FLOW_TICKS_PER_FRAME + 1) * TICK_FLOATS)),
      values = this.values;
    for (let i = 0; i <= owed; i++) {
      const o = i * TICK_FLOATS;
      for (let j = 0; j < TICK_FLOATS; j++) ring[o + j] = values[j]!;
      if (i === owed) break; // the frame's own values, put back after the ticks
      ring[o + 20] = (this.flowTicks + i) / rate;
      ring[o + 100] = substeps / (3 * rate);
      ring[o + 30] = 1 / rate;
    }
    device.queue.writeBuffer(this.ring, 0, ring as Float32Array<ArrayBuffer>, 0, (owed + 1) * TICK_FLOATS);
    coastal.writeSources();
    for (let i = 0; i < owed; i++) {
      encoder.copyBufferToBuffer(this.ring, i * TICK_BYTES, this.uniform!, 0, TICK_BYTES);
      coastal.tick(encoder);
      this.spray?.step(encoder);
    }
    encoder.copyBufferToBuffer(this.ring, owed * TICK_BYTES, this.uniform!, 0, TICK_BYTES);
    this.flowTicks += owed;
    return owed;
  }
  /**
   * Runs every flow tick the film clock owes now, `WATER_FLOW_TICKS_PER_FRAME` to a submission, and resolves when the GPU
   * has finished them: after a seek far ahead the flow then holds what a continuous run holds. Nothing to do before the
   * flow is built (the first frame with a terrain builds it) or without one.
   * @throws MargoError `state` without `options.clock`.
   */
  async settle(): Promise<void> {
    const clock = this.options.clock;
    if (!clock) throw new MargoError('state', 'Water.settle needs a film clock; pass options.clock (a FilmClock).');
    const device = this.engine?.gpu;
    if (!(this.coastal instanceof CoastalFlow) || !this.uniform || !device) return;
    for (;;) {
      const encoder = device.createCommandEncoder(),
        ran = this.tickFlow(device, encoder, clock);
      device.queue.submit([encoder.finish()]);
      if (ran < WATER_FLOW_TICKS_PER_FRAME) break;
    }
    await device.queue.onSubmittedWorkDone();
  }
  /** The sea's waves at Water's time into the frame uniform: computed by the sea in doubles, rounded once to f32. */
  private writeSea(sea: WaterSea): void {
    const count = sea.waveComponents(this.seconds, this.seaRows);
    if (!Number.isInteger(count) || count < 0 || count > WATER_SEA_WAVES)
      throw fault(
        'unsupported',
        `Water draws 0 to ${WATER_SEA_WAVES} sea waves; the sea gave ${count}. Give the wave spectrum fewer frequencies or directions`,
        'ocean',
      );
    this.values[SEA_AT] = count;
  }
  private followWind(): void {
    if (!this.windSea) return;
    // The resolved waves' mean square slope: Water's own sea's when it draws one, else the trains'.
    let slopes = this.ownSea ? this.ownSea.meanSquareSlope * this.ownSea.scale ** 2 : 0;
    for (let i = 0; !this.ownSea && i < this.values[23]; i++) {
      const o = 32 + i * 8,
        slope = this.values[o + 2] * this.values[o + 3] * this.values[o + 7];
      for (const [share, scale] of SWELL_COMPONENTS) slopes += 0.5 * 1.12 * (slope * share * scale) ** 2;
    }
    // Glitter: the sea's mean square slope is Cox and Munk's 0.003 + 0.00512 U (1954). The swell and the ripple layers
    // (about 0.003) give some of it; the sun's glint lobe takes the rest as extra width (added to GGX's alpha squared).
    this.values[133] = GLINT_LOBE * Math.max(0, 0.003 + 0.00512 * this.windSea.speed - slopes - GLINT_RIPPLES);
    this.values[STREAK_AT + 1] = this.windSea.speed;
    if (this.streaksFollowWind) this.values[STREAK_AT] = streakCoverage(this.windSea.speed);
    if (!this.foamFollowsWind) return;
    const cover = whitecapCoverage(this.windSea.speed);
    if (this.windSea.speed < FOAM_MIN_WIND || cover <= 0) {
      this.values[130] = this.values[132] = 0;
      return;
    }
    this.values[130] = Math.min(1, cover / MOST_COVER);
    this.values[132] = thresholdScore(cover);
  }
  /**
   * Scales the wave spectrum so its largest configured train has this amplitude in meters; `null` gives the trains back
   * their own amplitudes (the wind's sea, or the `waves` you passed).
   */
  setWaveHeight(height: number | null): this {
    if (height === null) height = this.maxWaveHeight;
    if (this.disposed) throw new MargoError('disposed', 'Water disposed; create a new Water');
    if (!Number.isFinite(height) || height < 0 || height > 100 || (!this.maxWaveHeight && height > 0))
      throw fault(
        'unsupported',
        'Invalid water wave height; use 0 to 100 meters, and a wave train with an amplitude above 0 to scale',
        'ocean',
      );
    for (let i = 0; i < this.values[23]; i++) {
      const o = 32 + i * 8,
        amplitude = this.maxWaveHeight ? (height * this.waveHeights[i]) / this.maxWaveHeight : 0;
      if (this.values[o + 4] * amplitude * this.values[o + 3] > 1 / this.values[23])
        throw fault(
          'failed',
          'Wave steepness would fold the surface; lower the amplitude or steepness, or lengthen the wavelength',
          'geometry',
        );
    }
    for (let i = 0; i < this.values[23]; i++)
      this.values[34 + i * 8] = this.maxWaveHeight ? (height * this.waveHeights[i]) / this.maxWaveHeight : 0;
    // Water's own sea scales with its trains (linear waves never fold).
    if (this.ownSea) {
      this.ownSea.scale = this.maxWaveHeight ? height / this.maxWaveHeight : 0;
      this.cpuSeaTime = NaN;
    }
    this.followWind();
    return this;
  }
  setup(engine: Engine): void {
    if (this.disposed || !engine.gpu)
      throw new MargoError(
        this.disposed ? 'disposed' : 'unsupported',
        'Water requires WebGPU; attach a new Water to a WebGPU engine; see https://margoengine.com/errors#webgpu',
      );
    this.engine = engine;
    // Kept across a device restore: the shared capture rebuilds its own textures, and releasing it there would replace
    // its registration in the scene.
    if (!this.options.depth) this.shared ??= acquireDepth(engine);
    this.source = this.options.depth ?? this.shared!.texture;
    // The uniform supplies the unused connectivity binding when there is no terrain.
    this.uniform = engine.gpu.createBuffer({
      size: this.values.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.skySampler = engine.gpu.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
      minFilter: 'linear',
      magFilter: 'linear',
    });
    this.vertices = engine.gpu.createBuffer({
      size: this.positions.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    engine.gpu.queue.writeBuffer(this.vertices, 0, this.positions as Float32Array<ArrayBuffer>);
    this.indices = engine.gpu.createBuffer({
      size: this.triangles.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    engine.gpu.queue.writeBuffer(this.indices, 0, this.triangles as Uint32Array<ArrayBuffer>);
  }
  registerPasses(graph: FrameGraph): void {
    graph.add({
      name: this.name + ':draw',
      order: 4,
      execute: (c) => {
        if (c.backend === 'webgpu') this.drawSurface(c);
      },
    });
  }
  private validateLights(): void {
    const lights = this.options.lights;
    if (lights === undefined) return;
    if (!Array.isArray(lights) || lights.length > 2)
      throw fault(
        'unsupported',
        'Water accepts up to two directional lights; pass options.lights with at most two entries',
        'ocean',
      );
    for (const light of lights) {
      if (!light || light.direction?.length !== 4 || light.radiance?.length !== 3)
        throw fault(
          'unsupported',
          'Invalid water light; use a finite direction [x, y, z, w >= 0] that is not zero and a finite radiance [r, g, b] of 0 or more',
          'ocean',
        );
      for (let i = 0; i < 4; i++)
        if (
          !Number.isFinite(Math.fround(light.direction[i])) ||
          (i < 3 && (!Number.isFinite(Math.fround(light.radiance[i])) || light.radiance[i] < 0))
        )
          throw fault(
            'unsupported',
            'Invalid water light; use a finite direction [x, y, z, w >= 0] that is not zero and a finite radiance [r, g, b] of 0 or more',
            'ocean',
          );
      if (
        light.direction[3] < 0 ||
        !Math.hypot(Math.fround(light.direction[0]), Math.fround(light.direction[1]), Math.fround(light.direction[2]))
      )
        throw fault(
          'unsupported',
          'Invalid water light; use a finite direction [x, y, z, w >= 0] that is not zero and a finite radiance [r, g, b] of 0 or more',
          'ocean',
        );
    }
  }
  // The fill surface per heightmap texel centre, or undefined with no fill and no still.
  private fillCells(terrain: GPUTexture): Float32Array | undefined {
    const { fill, still, terrain: place } = this.options;
    if (!fill && !still) return undefined;
    const { width, height } = terrain,
      cells = new Float32Array(width * height).fill(NO_FILL);
    if (fill)
      for (let j = 0; j < height; j++)
        for (let i = 0; i < width; i++) {
          const level = fill(
            place!.origin[0] + ((i + 0.5) * place!.size[0]) / width, // float division: metres
            place!.origin[1] + ((j + 0.5) * place!.size[1]) / height, // float division: metres
          );
          if (level !== undefined && Number.isFinite(level)) cells[j * width + i] = level;
        }
    return cells;
  }
  private drawSurface(c: Context): void {
    resolveMSAA(c);
    const samples = c.descriptor.multisample?.count ?? 1;
    const depth = this.source!();
    if (
      !depth ||
      depth.width !== c.width ||
      depth.height !== c.height ||
      !depth.format.startsWith('depth') ||
      !(depth.usage & GPUTextureUsage.TEXTURE_BINDING)
    )
      throw new MargoError('state', 'Water needs viewport-sized sampleable scene depth; return one from options.depth');
    const source = this.options.reflectionEnvironment ?? this.options.reflection;
    const reflection = skyTexture(source);
    if (
      source &&
      (!reflection ||
        reflection.dimension !== '2d' ||
        reflection.sampleCount !== 1 ||
        reflection.depthOrArrayLayers > 1 ||
        reflection.format !== 'rgba16float' ||
        !(reflection.usage & GPUTextureUsage.TEXTURE_BINDING))
    )
      throw new MargoError(
        'state',
        'Water reflection needs a sampleable rgba16float sky texture from Sky or Environment',
      );
    if (this.reflected !== reflection) {
      this.reflected = reflection;
      this.built++;
    }
    this.values[27] = +!!reflection;
    const scene = this.options.sceneColor?.();
    this.values[111] = +!!scene;
    if (this.options.sceneColor) {
      if (
        !scene ||
        scene.dimension !== '2d' ||
        scene.sampleCount !== 1 ||
        scene.depthOrArrayLayers > 1 ||
        scene.width !== c.width ||
        scene.height !== c.height ||
        scene.format !== 'rgba16float' ||
        scene.format !== c.format ||
        !(scene.usage & GPUTextureUsage.COPY_SRC)
      )
        throw new MargoError(
          'state',
          'Water scene color needs a viewport-sized copyable HDR color texture; return an rgba16float one from options.sceneColor',
        );
      const target = sceneTarget(c);
      // The 1x opaque resolve is separate from our 4x color attachment and stays unchanged during this pass.
      if (
        samples === 4 &&
        target?.samples === 4 &&
        scene === target.resolvedColor &&
        scene.usage & GPUTextureUsage.TEXTURE_BINDING
      ) {
        if (this.colorSource.texture !== scene || !this.capturedView || this.captured) {
          this.captured?.destroy();
          this.captured = undefined;
          this.capturedView = scene.createView();
          this.built++;
        }
        this.colorSource.texture = scene;
      } else {
        if (
          this.captured?.width !== c.width ||
          this.captured?.height !== c.height ||
          this.captured?.format !== c.format
        ) {
          this.captured?.destroy();
          this.captured = c.device.createTexture({
            size: [c.width, c.height],
            format: c.format,
            usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
          });
          this.capturedView = this.captured.createView();
          this.colorTarget.texture = this.captured;
          this.colorSize.width = c.width;
          this.colorSize.height = c.height;
          this.built++;
        }
        this.colorSource.texture = scene;
        c.encoder.copyTextureToTexture(this.colorSource, this.colorTarget, this.colorSize);
      }
    }
    if (
      this.surfaceDepth?.width !== c.width ||
      this.surfaceDepth?.height !== c.height ||
      this.surfaceDepth?.format !== depth.format ||
      this.surfaceDepth?.sampleCount !== samples
    ) {
      this.surfaceDepth?.destroy();
      this.surfaceDepth = c.device.createTexture({
        size: [c.width, c.height],
        format: depth.format,
        sampleCount: samples,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.surfaceView = this.surfaceDepth.createView();
      this.copiedDepth.view = this.surfaceView;
      this.built++;
    }
    // Keyed apart from the surface depth texture, and set only once the pipeline exists: a create that throws (a warm-up
    // frame stopped at it, @margoengine/quality/warm) is made again on the next frame instead of leaving no pipeline.
    const copyKey = `${depth.format}:${samples}`;
    if (this.copyKey !== copyKey) {
      const module = c.device.createShaderModule({ code: depthCopy });
      this.copyPipeline = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [] },
        depthStencil: { format: depth.format, depthWriteEnabled: true, depthCompare: 'always' },
        multisample: { count: samples },
      });
      this.copyKey = copyKey;
      this.built++;
      this.format = '';
    }
    if (
      (samples === 4 &&
        (this.foamMSAA?.width !== c.width || this.foamMSAA.height !== c.height || !this.foamMSAAView)) ||
      (samples === 1 && this.foamMSAA)
    ) {
      this.foamMSAA?.destroy();
      this.foamMSAA = undefined;
      this.foamMSAAView = undefined;
      this.reactiveMSAA?.destroy();
      this.reactiveMSAA = undefined;
      this.reactiveMSAAView = undefined;
      this.surfaceMSAA?.destroy();
      this.surfaceMSAA = undefined;
      this.surfaceMSAAView = undefined;
      if (samples === 4) {
        const multisampled = () =>
          c.device.createTexture({
            size: [c.width, c.height],
            format: 'r8unorm',
            sampleCount: 4,
            usage: GPUTextureUsage.RENDER_ATTACHMENT,
          });
        this.foamMSAA = multisampled();
        this.foamMSAAView = this.foamMSAA.createView();
        this.reactiveMSAA = multisampled();
        this.reactiveMSAAView = this.reactiveMSAA.createView();
        this.surfaceMSAA = multisampled();
        this.surfaceMSAAView = this.surfaceMSAA.createView();
      }
    }
    const view = (this.view = this.drawnView = this.views.get(c));
    if (view.foam[0]?.width !== c.width || view.foam[0]?.height !== c.height) {
      for (const texture of view.foam) texture.destroy();
      view.foam = [];
      for (let i = 0; i < 2; i++)
        view.foam.push(
          c.device.createTexture({
            size: [c.width, c.height],
            format: 'r8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
          }),
        );
      view.foamViews = view.foam.map((texture) => texture.createView());
      view.reactive?.destroy();
      view.reactive = c.device.createTexture({
        size: [c.width, c.height],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      view.reactiveView = view.reactive.createView();
      view.surface?.destroy();
      view.surface = c.device.createTexture({
        size: [c.width, c.height],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      view.surfaceView = view.surface.createView();
      view.built = -1;
      view.current = 0;
      view.foamTime = undefined;
    }
    if (view.foamTime !== this.seconds) {
      const previous = view.foamTime;
      if (previous !== undefined) view.current = 1 - view.current;
      view.foamInterval = previous === undefined || this.seconds < previous ? -1 : this.seconds - previous;
      view.foamTime = this.seconds;
    }
    this.values[FOAM_HISTORY_DT_AT] = view.foamInterval;
    const shadows = this.options.shadows,
      fog = this.fogSource;
    if (fog) {
      writeFog(fog, c.camera.position, this.fogData);
      this.fogBuffer ??= c.device.createBuffer({
        size: FOG_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      c.device.queue.writeBuffer(this.fogBuffer, 0, this.fogData);
    }
    const effects = surfaceEffects.get(this) ?? [];
    const extra: GPUBindGroupEntry[] = [];
    const vertexExtra: GPUBindGroupEntry[] = [];
    let effectBinding = 9;
    for (const effect of effects) {
      for (const resource of effect.prepare(c)) {
        const entry = { binding: effectBinding++, resource };
        extra.push(entry);
        if (effect.vertex) vertexExtra.push(entry);
      }
    }
    if (
      extra.length !== this.effectBindings.length ||
      extra.some((e, i) => e.resource !== this.effectBindings[i].resource)
    )
      this.built++;
    this.effectBindings = extra;
    this.vertexBindings = vertexExtra;
    const effectKey = effects.map((e) => e.key).join(',');
    // Only Water's own coastal flow allocates the ray field that the breaking surf samples.
    const river = riverKernels.get(this),
      solver = waterSolvers.get(this),
      showSurf = !!this.options.terrain && !this.options.still && !river && !solver;
    // HDR refraction already accounts for the opaque picture and writes alpha 1. A redundant over blend can make
    // overlapping Water fragments on NVIDIA's multisampled path differ between otherwise identical submissions.
    const opaqueRefraction = samples === 4 && !!scene;
    const format = `${effectKey}:${c.format}:${samples}:${depth.format}:${!!shadows}${fog ? ':fog' : ''}${showSurf ? ':surf' : ''}${opaqueRefraction ? ':opaque' : ''}`;
    if (this.format !== format) {
      const blends = !opaqueRefraction && !c.format.endsWith('32float');
      // Shadow sampling goes after the surface functions, which GPU probes compile on their own.
      let code =
        shader
          .replace('const HORIZON=false;', `const HORIZON=${this.horizon};`)
          .replace('const FAR_INNER=vec2f(0);', `const FAR_INNER=vec2f(${this.farInner[0]},${this.farInner[1]});`)
          .replace('const STILL=false;', `const STILL=${!!this.options.still};`)
          .replace('const BLEND_UNDER=true;', `const BLEND_UNDER=${blends};`)
          .replace('const REFRACTION_EDGE_FADE=0.0;', `const REFRACTION_EDGE_FADE=f32(${this.options.refractionEdgeFade ?? 0});`)
          .replace('const COAST_SURF=true;', `const COAST_SURF=${showSurf};`) +
        (shadows ? '\n' + shadows.pbr(1).declarations + shadowed : unshadowed);
      if (this.contactFromSurface)
        code = code
          .replace(surfaceFragment, () => surfaceContact + surfaceFragment)
          .replace(
            'let contactGap=gap;',
            'let contactGap=select(surfaceContactGap(i,waterDistance,sceneDepth,contactRadius),gap,isCoast);',
          );
      if (this.horizon) code = horizonDepthShader(code);
      let binding = 9;
      for (const effect of effects) {
        code = effect.shader(code, binding);
        binding += effect.count;
      }
      this.shaderCode = fog ? foggedShader(code) : code;
      const module = c.device.createShaderModule({ code: this.shaderCode });
      this.pipeline = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module,
          entryPoint: 'vertex',
          buffers: [
            {
              arrayStride: 12,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x2' },
                { shaderLocation: 1, offset: 8, format: 'float32' },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: 'fragment',
          // Premultiplied over: alpha 1 (a scene colour, deep water) writes the colour alone, as before. The three
          // masks take the same blend, since the compatibility level allows one for every target (KB-WATER-COMPATBLEND1);
          // their alpha is always 1, so it writes them as they are.
          targets: [c.format, 'r8unorm' as const, 'r8unorm' as const, 'r8unorm' as const].map((format) => ({
            format,
            blend: blends ? SEE_THROUGH : undefined,
          })),
        },
        primitive: { cullMode: 'none' },
        depthStencil: { format: depth.format, depthCompare: 'greater-equal', depthWriteEnabled: true },
        multisample: { count: samples },
      });
      this.format = format;
      this.built++;
      this.shadowEntries = undefined;
    }
    this.values.set(c.camera.matrix);
    this.values.set(c.camera.position, 16);
    if (this.horizon) {
      const [x, z] = this.cell;
      this.values[128] = Math.round(c.camera.position[0] / x) * x;
      this.values[129] = Math.round(c.camera.position[2] / z) * z;
      this.writeFarGrid(this.values, c.camera);
    }
    this.values[20] = this.seconds;
    const drawn = this.drawnSea;
    if (drawn) this.writeSea(drawn);
    this.values[28] = c.camera.near;
    this.values[29] = c.camera.far;
    this.values[30] = c.delta;
    this.values[31] = +linearHdr(c.format);
    this.values.set(c.view?.viewport ?? [0, 0, c.width, c.height], 140);
    const lighting = this.engine!.lighting;
    this.values[19] = lighting?.radiance[3] ?? 0.15;
    if (lighting) {
      unitLight(this.values, 104, lighting.direction);
      this.values[108] = lighting.radiance[0];
      this.values[109] = lighting.radiance[1];
      this.values[110] = lighting.radiance[2];
    }
    this.validateLights();
    this.values.fill(0, 112, 128);
    if (this.options.lights) {
      for (let i = 0; i < this.options.lights.length; i++) {
        const light = this.options.lights[i],
          length = Math.hypot(light.direction[0], light.direction[1], light.direction[2]);
        for (let j = 0; j < 3; j++) this.values[112 + i * 8 + j] = light.direction[j] / length;
        this.values[115 + i * 8] = light.direction[3];
        this.values.set(light.radiance, 116 + i * 8);
      }
    } else {
      this.values.copyWithin(112, 104, 108);
      this.values.copyWithin(116, 108, 111);
    }
    // A film clock behind the flow (a seek back): the flow starts again and replays its ticks.
    if (
      this.options.clock &&
      this.coastal instanceof CoastalFlow &&
      this.options.clock.ticks(flowRate(this.coastal.substeps)) < this.flowTicks
    )
      this.coastalSource = undefined;
    if (this.options.terrain) {
      const terrain = this.options.terrain.heightmap();
      if (
        !terrain ||
        terrain.dimension !== '2d' ||
        terrain.sampleCount !== 1 ||
        terrain.depthOrArrayLayers > 1 ||
        terrain.width < 2 ||
        terrain.height < 2 ||
        terrain.format !== 'r32float' ||
        !(terrain.usage & GPUTextureUsage.TEXTURE_BINDING)
      )
        throw new MargoError(
          'state',
          'Water terrain needs a sampleable 2D r32float heightmap of at least 2 cells per side; return one from options.terrain.heightmap',
        );
      // The flow keeps one connectivity word a cell in a storage binding, and the open-sea surf nine (surf.ts).
      const cells = terrain.width * terrain.height,
        bytes = (solver || river || this.options.still ? cells + 1 : coastSurf.words(cells)) * 4,
        room = Math.min(c.device.limits.maxStorageBufferBindingSize, c.device.limits.maxBufferSize);
      if (bytes > room)
        throw new MargoError(
          'state',
          `Water terrain of ${terrain.width} x ${terrain.height} cells needs ${bytes} B in one storage binding, over this device's ${room} B; use larger cells`,
        );
      // No recorded source (a new Water, resetTime, a seek back on the film clock) always builds a fresh flow: with no river
      // and no solver, an unset record compared equal to the current pair and the old flow stayed.
      if (
        !this.coastalSource ||
        this.coastal?.terrain !== terrain ||
        this.coastalSource[0] !== river ||
        this.coastalSource[1] !== solver
      ) {
        this.spray?.dispose();
        this.spray = undefined;
        this.coastal?.dispose();
        this.coastal = undefined;
        this.flowTicks = 0;
        this.coastal = solver
          ? solver({ device: c.device, uniform: this.uniform!, terrain, fill: this.fillCells(terrain) })
          : new CoastalFlow(
              c.device,
              this.uniform!,
              terrain,
              this.fillCells(terrain),
              this.options.still,
              river,
              coastSurf,
            );
        this.coastalSource = [river, solver];
        if (this.options.spray)
          this.spray = new Spray(c.device, this.uniform!, this.coastal, this.options.sprayCount ?? 4096);
        this.values[101] = this.values[98] / terrain.width;
        this.values[102] = this.values[99] / terrain.height;
        this.built++;
      }
      this.values[100] = Math.min(Math.max(c.delta, 0), 1 / 15) / 3;
    }
    this.values[SEA_BLEND_AT] = this.coastal?.seaBlendEdges ?? 15;
    writeSkySampling(source, this.values, 119, 127, 0);
    // Up to the sea's last row: the header row always (a count of 0 without a sea), the rows only as many as it gave.
    c.device.queue.writeBuffer(
      this.uniform!,
      0,
      this.values as Float32Array<ArrayBuffer>,
      0,
      SEA_AT + 4 + 4 * this.values[SEA_AT]!,
    );
    // A film clock steps Water's own flow in ticks; a solver on the bridge (water/flood) keeps its own clock.
    if (this.options.clock && this.coastal instanceof CoastalFlow)
      this.tickFlow(c.device, c.encoder, this.options.clock);
    else {
      this.coastal?.step(c.encoder);
      this.spray?.step(c.encoder);
    }
    this.bindDepth(c, view, depth);
    // The shadow source owns its entries; a new array (resize, restoration) rebuilds group 1.
    const shadowEntries = shadows?.bindings();
    if (shadowEntries && this.shadowEntries !== shadowEntries) {
      this.shadowGroup = c.device.createBindGroup({
        layout: this.pipeline!.getBindGroupLayout(1),
        entries: shadowEntries,
      });
      this.shadowEntries = shadowEntries;
    }
    const target = sceneTarget(c);
    // In the surface depth's own format: a capture's depth (e.g. TAA's, the canvas's depth32float-stencil8) can differ
    // from the source depth this surface copies its format from, and a mismatched copy pipeline fails the whole frame.
    if (target && samples === 4) target.copyDepth(c.encoder, this.surfaceView!, 4, this.surfaceDepth!.format);
    else {
      const copy = c.encoder.beginRenderPass(this.depthPresentation);
      copy.setPipeline(this.copyPipeline!);
      copy.setBindGroup(0, this.copyGroup!);
      applyView(copy, c);
      copy.draw(3);
      copy.end();
    }
    view.drawn = view.current * (this.coastal ? 2 : 1) + (this.coastal?.current ?? 0);
    let changedColor = false;
    const readyPasses = surfacePasses.get(this);
    if (readyPasses) for (const entry of readyPasses) changedColor = !!entry.draw(c) || changedColor;
    // A source-ready lighting pass updates the opaque target before refraction.
    // The single-sample route owns a copy rather than the target's live view.
    if (changedColor && this.captured && this.colorSource.texture === target?.resolvedColor)
      c.encoder.copyTextureToTexture(this.colorSource, this.colorTarget, this.colorSize);
    const bind = view.groups[view.drawn];
    // Draws at the same accepted time keep reading the same input. The following time reads their output.
    const foamOutput = view.foamViews[1 - view.current]!;
    this.attachment.view = c.color;
    this.foamAttachment.view = samples === 4 ? this.foamMSAAView! : foamOutput;
    this.foamAttachment.resolveTarget = samples === 4 ? foamOutput : undefined;
    this.foamAttachment.storeOp = samples === 4 ? 'discard' : 'store';
    this.reactiveAttachment.view = samples === 4 ? this.reactiveMSAAView! : view.reactiveView!;
    this.reactiveAttachment.resolveTarget = samples === 4 ? view.reactiveView : undefined;
    this.reactiveAttachment.storeOp = samples === 4 ? 'discard' : 'store';
    this.surfaceAttachment.view = samples === 4 ? this.surfaceMSAAView! : view.surfaceView!;
    this.surfaceAttachment.resolveTarget = samples === 4 ? view.surfaceView : undefined;
    this.surfaceAttachment.storeOp = samples === 4 ? 'discard' : 'store';
    this.depthAttachment.view = this.surfaceView!;
    const pass = c.encoder.beginRenderPass(this.presentation);
    applyView(pass, c);
    pass.setPipeline(this.pipeline!);
    pass.setBindGroup(0, bind);
    if (shadowEntries) pass.setBindGroup(1, this.shadowGroup!);
    pass.setVertexBuffer(0, this.vertices!);
    pass.setIndexBuffer(this.indices!, 'uint32');
    pass.drawIndexed(this.count);
    pass.end();
    view.excludes = surfaceExclusions.get(this)?.submitted();
    // The capture's depth holds no water: a later pass that needs the sea's depth (VolumetricFog) reads this one.
    publishSurfaceDepth(c, this.surfaceDepth!);
    // TAA reads the sea's reactive mask from the pass context by itself, so no scene wires it (KB-WATER-TAASMEAR1).
    publishReactiveMask(c, view.reactive!);
    this.spray?.draw(
      c,
      this.surfaceDepth!,
      this.surfaceView!,
      reflection,
      this.skySampler!,
      fog ? this.fogBuffer : undefined,
    );
  }
  /**
   * Lets a capture hook (`@margoengine/post` SSR: `ssr.add(water)`) draw the water surface with `draw(c, 'capture', ...)`
   * into its targets: the sky reflection the water added (so SSR replaces it where its ray hits instead of adding to it),
   * the Fresnel weight, the rippled normal and roughness. Depth tested (greater-equal) and written, so SSR also traces
   * against the water. Returns a remover. Without a hook the water draws exactly as before.
   */
  setCapture(hook: WaterCapture): () => void {
    if (
      this.disposed ||
      !hook ||
      typeof hook.declarations !== 'function' ||
      typeof hook.begin !== 'function' ||
      !Array.isArray(hook.targets)
    )
      throw fault(
        'unsupported',
        'Invalid water capture hook; pass an object with a targets array and the callbacks it documents',
        'ocean',
      );
    this.capture = hook;
    return () => {
      if (this.capture === hook) this.capture = undefined;
    };
  }
  /**
   * The bind groups that read the scene depth (`depth`): made again when the depth texture changes. The surface draw
   * calls it each frame; a capture that runs before it in a frame (SceneTargets, order -4.5) calls it too, so after
   * the post stack that owns the depth is replaced it never binds the destroyed texture of the stack before.
   */
  private bindDepth(c: Context, view: WaterView, depth: GPUTexture): void {
    if (this.sampledDepth !== depth) {
      this.sampledDepth = depth;
      this.built++;
    }
    if (this.copyBuilt !== this.built) {
      this.depthView = depth.createView({ aspect: 'depth-only' });
      this.copyGroup = group(c.device, this.copyPipeline!, [this.depthView]);
      this.copyBuilt = this.built;
    }
    if (view.built !== this.built) {
      view.groups = [];
      view.resources = [];
      view.captureGroups.clear();
      for (let i = 0; i < 2; i++)
        for (let j = 0; j < (this.coastal ? 2 : 1); j++) {
          const resources: GPUBindingResource[] = [
            { buffer: this.uniform! },
            this.depthView!,
            view.foamViews[i],
            this.coastal?.views[j] ?? view.foamViews[i],
            this.reflected?.createView() ?? view.foamViews[i],
            this.skySampler!,
            this.capturedView ?? view.foamViews[i],
            { buffer: this.coastal?.connected ?? this.uniform! },
          ];
          if (this.fogSource) resources.push({ buffer: this.fogBuffer! });
          view.groups.push(
            c.device.createBindGroup({
              layout: this.pipeline!.getBindGroupLayout(0),
              entries: [...resources.map((resource, binding) => ({ binding, resource })), ...this.effectBindings],
            }),
          );
          view.resources.push(resources);
        }
      view.built = this.built;
    }
  }
  /** Calls `callback` once when the water is disposed; returns a remover. */
  onDispose(callback: () => void): () => void {
    if (typeof callback !== 'function')
      throw fault('unsupported', 'Water onDispose needs a function; pass the callback to run on dispose', 'ocean');
    this.disposers.add(callback);
    return () => this.disposers.delete(callback);
  }
  /** `mode` 'capture': draws the surface into the capture hook's pass (`setCapture`) from the context's unjittered
   * camera; `color` and `depth` are unused (the hook's pass has its own). A capture before this frame's surface draw
   * (SceneTargets, ahead of the main pass) draws the surface last drawn, at this frame's time. Does nothing before the
   * water's first draw, without a hook or after disposal. */
  draw(
    c: Extract<PassContext, { backend: 'webgpu' }>,
    mode: 'capture',
    color?: GPUTextureView,
    depth?: GPUTextureView,
  ): void {
    const hook = this.capture;
    // SceneTargets draws ahead of the main pass, so no view is drawn yet this frame: the last one drawn stands in
    // (KB-WATER-CAPTURECAM1; it drew nothing there before).
    const view = this.view ?? this.drawnView;
    if (mode !== 'capture' || !hook || this.disposed || !view?.groups.length || !this.shaderCode) return;
    void color;
    void depth;
    // This frame's scene depth, when it changed since the surface last drew (a replaced post stack): rebind it first.
    const scene = this.source!();
    if (scene && scene !== this.sampledDepth) this.bindDepth(c, view, scene);
    const shadows = this.options.shadows,
      declarations = hook.declarations(this.shaderCode),
      key =
        hook.targets.map((t) => t.format).join(',') +
        ':' +
        c.descriptor.multisample?.count +
        ':' +
        c.descriptor.depthStencil!.format +
        '\0' +
        declarations +
        '\0' +
        this.shaderCode;
    let capture = this.captures.get(key);
    if (!capture) {
      const module = c.device.createShaderModule({ code: captureShader(this.shaderCode, declarations) });
      const pipeline = c.device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module,
          entryPoint: 'vertex',
          buffers: [
            {
              arrayStride: 12,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x2' },
                { shaderLocation: 1, offset: 8, format: 'float32' },
              ],
            },
          ],
        },
        fragment: { module, entryPoint: 'fragment', targets: hook.targets as GPUColorTargetState[] },
        primitive: { cullMode: 'none' },
        depthStencil: {
          format: c.descriptor.depthStencil!.format,
          depthCompare: 'greater-equal',
          depthWriteEnabled: true,
        },
        multisample: c.descriptor.multisample,
      });
      if (this.captures.size >= 8) {
        this.captures.clear();
        for (const state of this.views.values()) state.captureGroups.clear();
      }
      this.captures.set(key, (capture = { pipeline }));
    }
    const pipeline = capture.pipeline;
    // The surface's frame values from the capture's own camera: the colour draw's carry TAA's jittered matrix, and a
    // capture ahead of this frame's draw would read the last frame's camera (KB-WATER-CAPTURECAM1).
    const camera = unjitteredCamera(c.camera),
      values = (this.captureValues ??= new Float32Array(this.values.length));
    values.set(this.values);
    values.set(camera.matrix);
    values.set(camera.position, 16);
    if (this.horizon) {
      const [x, z] = this.cell;
      values[128] = Math.round(camera.position[0] / x) * x;
      values[129] = Math.round(camera.position[2] / z) * z;
      this.writeFarGrid(values, { ...camera, far: c.camera.far });
    }
    values[20] = this.seconds;
    values[28] = camera.near;
    values[29] = camera.far;
    if (this.captureUniform?.size !== this.uniform!.size) {
      this.captureUniform?.destroy();
      this.captureUniform = c.device.createBuffer({
        size: this.uniform!.size,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      for (const state of this.views.values()) state.captureGroups.clear();
    }
    c.device.queue.writeBuffer(
      this.captureUniform,
      0,
      values as Float32Array<ArrayBuffer>,
      0,
      SEA_AT + 4 + 4 * values[SEA_AT]!,
    );
    // The capture fragment ends before the fog mix, so its layout has no fog binding (resource 8).
    let groups = view.captureGroups.get(pipeline);
    if (!groups)
      view.captureGroups.set(
        pipeline,
        (groups = view.resources.map((resources) =>
          c.device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              ...resources.slice(0, 8).map((resource, binding) => ({
                binding,
                resource: binding === 0 ? { buffer: this.captureUniform! } : resource,
              })),
              ...this.effectBindings,
            ],
          }),
        )),
      );
    const entries = shadows?.bindings();
    if (entries && capture.shadowEntries !== entries) {
      capture.shadowEntries = entries;
      capture.shadow = c.device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries });
    }
    const pass = hook.begin();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, groups[view.drawn]);
    if (entries) pass.setBindGroup(1, capture.shadow!);
    pass.setVertexBuffer(0, this.vertices!);
    pass.setIndexBuffer(this.indices!, 'uint32');
    pass.drawIndexed(this.count);
  }
  private release(): void {
    this.captures.clear();
    for (const state of this.views.values()) state.captureGroups.clear();
    this.shaderCode = '';
    this.foamMSAA?.destroy();
    this.foamMSAA = undefined;
    this.foamMSAAView = undefined;
    this.reactiveMSAA?.destroy();
    this.reactiveMSAA = undefined;
    this.reactiveMSAAView = undefined;
    this.surfaceMSAA?.destroy();
    this.surfaceMSAA = undefined;
    this.surfaceMSAAView = undefined;
    this.shared?.release();
    this.shared = undefined;
    this.spray?.dispose();
    this.spray = undefined;
    this.coastal?.dispose();
    this.coastal = undefined;
    this.coastalSource = undefined;
    this.surfaceDepth?.destroy();
    this.surfaceDepth = undefined;
    this.surfaceView = undefined;
    this.copyPipeline = undefined;
    this.copyKey = '';
    this.copyGroup = this.depthView = undefined;
    this.captured?.destroy();
    this.captured = undefined;
    this.capturedView = undefined;
    this.reflected = undefined;
    this.skySampler = undefined;
    this.uniform?.destroy();
    this.captureUniform?.destroy();
    this.captureUniform = undefined;
    this.vertices?.destroy();
    this.indices?.destroy();
    this.fogBuffer?.destroy();
    this.fogBuffer = undefined;
    this.ring?.destroy();
    this.ring = undefined;
    this.views.clear();
    this.view = this.drawnView = undefined;
    this.built++;
    this.shadowGroup = this.shadowEntries = undefined;
    this.sampledDepth = undefined;
    this.uniform = this.vertices = this.indices = undefined;
    this.pipeline = undefined;
    this.format = '';
  }
  onDeviceRestored(engine: Engine): void {
    const shared = this.shared;
    this.shared = undefined;
    this.release();
    this.shared = shared;
    this.setup(engine);
  }
  /** Seconds on the wave clock: the sum of the frame deltas given to `advanceTime` (each frame update runs it). */
  get time(): number {
    return this.seconds;
  }
  /**
   * Puts the wave clock back to 0 and drops what the surface keeps from earlier frames (each view's foam history, the
   * coastal flow or its solver, the spray), so the next frame builds them as a fresh water does, so a later `seek`
   * (`resetClocks` from `@margoengine/cutscene/seek` calls it on every clock) gives what a fresh world seeked there
   * gives (GAP-FILM-RESET).
   */
  resetTime(): void {
    this.seconds = 0;
    this.views.clear();
    this.view = undefined;
    // The next frame sees no flow built and builds it again, with its solver (water/flood) and spray.
    this.coastalSource = undefined;
    this.flowTicks = 0;
  }
  /**
   * Moves the wave clock by `delta` seconds without drawing (a delta of 0 or less moves nothing). Each frame update
   * runs it, so a seek from `@margoengine/cutscene/seek` replays the waves exactly. Until 2026-11-16 the draw pass
   * moved the clock: hidden water stood still and two views in a frame moved it twice; now it keeps time either way.
   */
  advanceTime(delta: number): void {
    // A film clock owns the time: the wave clock is its time, whatever the frame's delta.
    if (this.options.clock) this.seconds = this.options.clock.time;
    else if (delta > 0) this.seconds += delta;
  }
  /**
   * Sets the wave clock to `seconds` outright (0 to 1e9), as `FFTOcean.setTime` does; the next frame draws the waves
   * there. Throws MargoError `'unsupported'` for any other value.
   */
  setTime(seconds: number): this {
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 1e9)
      throw fault('unsupported', 'Invalid water time; pass seconds from 0 to 1e9', 'ocean');
    this.seconds = seconds;
    return this;
  }
  private farIncoming(x: number, z: number): number {
    const v = this.values;
    if (v[FAR_AT + 7]! < 0.5) return 0;
    const loX = v[96]!,
      loZ = v[97]!,
      hiX = loX + v[98]!,
      hiZ = loZ + v[99]!;
    const r = Math.max(
      0,
      (loX - x) * v[FAR_AT]!,
      (x - hiX) * v[FAR_AT + 1]!,
      (loZ - z) * v[FAR_AT + 2]!,
      (z - hiZ) * v[FAR_AT + 3]!,
    );
    const count = v[FAR_AT + 5]!;
    const s = Math.max(0, Math.min(1, r / Math.max(v[FAR_AT + 4]!, 0.001))) * (count - 1);
    const i = Math.min(Math.floor(s), count - 1),
      j = Math.min(i + 1, count - 1);
    const a = v[FAR_AT + 8 + i]!,
      b = v[FAR_AT + 8 + j]!;
    return a + (b - a) * (s - i);
  }
  private syncCpuSea(t: number): void {
    const sea = this.drawnSea!;
    if (this.cpuSeaTime === t) return;
    const waves = (this.cpuSeaWaves ??= new Float32Array(WATER_SEA_WAVES * 4));
    const next = (this.cpuSeaNext ??= new Float32Array(WATER_SEA_WAVES * 4));
    const rates = (this.cpuSeaRates ??= new Float32Array(WATER_SEA_WAVES));
    const count = sea.waveComponents(t, waves);
    if (!Number.isInteger(count) || count < 0 || count > WATER_SEA_WAVES)
      throw fault(
        'unsupported',
        `Water draws 0 to ${WATER_SEA_WAVES} sea waves; the sea gave ${count}. Give the wave spectrum fewer frequencies or directions`,
        'ocean',
      );
    const dt = 1e-3;
    const nextCount = sea.waveComponents(t + dt, next);
    const tau = 2 * Math.PI;
    for (let n = 0; n < count; n++) {
      if (n < nextCount) {
        let dp = next[n * 4 + 3]! - waves[n * 4 + 3]!;
        dp -= tau * Math.round(dp / tau);
        rates[n] = dp / dt;
      } else {
        rates[n] = -Math.sqrt(9.81 * Math.hypot(waves[n * 4]!, waves[n * 4 + 1]!));
      }
    }
    this.cpuSeaCount = count;
    this.cpuSeaTime = t;
  }
  /**
   * Synchronously evaluates the analytical water surface (Gerstner swell trains, wind sea, `options.sea`, and incoming
   * far-field profile) at world `(x, z)` and wave-clock time `time` (default `water.time`), with zero GPU readback.
   * Horizontal Gerstner displacement is inverted by 2D Newton-Raphson so the returned height, unit normal and
   * surface-particle velocity match the displaced mesh at world `(x, z)`.
   * @throws MargoError `'unsupported'` (errors#ocean) for non-finite coordinates or a time outside 0..1e9; `'disposed'` after `dispose()`.
   */
  sample(x: number, z: number, time?: number): WaterSample {
    if (this.disposed) throw new MargoError('disposed', 'Water disposed; create a new Water');
    if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z))
      throw fault('unsupported', 'Invalid water sample coordinates; pass finite world XZ metres', 'ocean');
    const t = time ?? this.seconds;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > 1e9)
      throw fault('unsupported', 'Invalid water sample time; pass finite seconds from 0 to 1e9', 'ocean');
    const vals = this.values,
      // The trains are drawn only when no sea is (the surface skips them while sea rows are drawn).
      waveCount = this.drawnSea ? 0 : vals[23]!,
      width = this.sampleWidth;
    // Invert (u, v) + D_h(u, v) = (x, z) via Newton-Raphson using the exact horizontal Jacobian (non-folding guarantees det > 0).
    let u = x,
      v = z;
    if (waveCount > 0) {
      for (let iter = 0; iter < 6; iter++) {
        let px = u,
          pz = v,
          tx = 1,
          tz = 0,
          bx = 0,
          bz = 1;
        for (let j = 0; j < waveCount; j++) {
          const o = 32 + j * 8,
            wx = vals[o]!,
            wz = vals[o + 1]!,
            amp = vals[o + 2]!,
            kw = vals[o + 3]!,
            q = vals[o + 4]! * 0.9,
            speed0 = vals[o + 5]!,
            phase0 = vals[o + 6]!,
            wFilter = vals[o + 7]!;
          if (amp === 0 || q === 0) continue;
          for (let c = 0; c < 3; c++) {
            const comp = CPU_SWELL[c]!,
              dx = wx * comp[0] - wz * comp[1],
              dz = wx * comp[1] + wz * comp[0],
              ax = -dz,
              az = dx,
              k = kw * comp[2],
              speed = speed0 * comp[3],
              a = amp * comp[4] * Math.min(wFilter, cpuSwellFilter(k, width));
            if (a === 0) continue;
            const bend = k * 0.35 * (ax * u + az * v) - speed * t * 0.12 + phase0 + comp[5],
              cosB = Math.cos(bend),
              gx = k * (dx + ax * 0.49 * cosB),
              gz = k * (dz + az * 0.49 * cosB),
              phase = k * (dx * u + dz * v) - speed * t + phase0 + comp[5] + 1.4 * Math.sin(bend),
              s = Math.sin(phase),
              co = Math.cos(phase);
            px += q * a * dx * co;
            pz += q * a * dz * co;
            const dpx = -q * a * dx * s,
              dpz = -q * a * dz * s;
            tx += dpx * gx;
            tz += dpz * gx;
            bx += dpx * gz;
            bz += dpz * gz;
          }
        }
        const rx = px - x,
          rz = pz - z;
        if (rx * rx + rz * rz <= 1e-16) break;
        const det = tx * bz - bx * tz;
        if (Math.abs(det) < 1e-9) break;
        u -= (bz * rx - bx * rz) / det;
        v -= (-tz * rx + tx * rz) / det;
      }
    }
    // The drawn sea's choppiness: invert (u, v) + D_sea(u, v) = (x, z) the same way (the trains, if any, are not drawn
    // with a sea, so the two never stack).
    const lambda = this.drawnSea ? vals[STREAK_AT + 2]! : 0,
      seaDepth = vals[STREAK_AT + 3]!;
    const coth = (k: number) => (seaDepth > 0 ? 1 / Math.tanh(Math.min(k * seaDepth, 20)) : 1);
    if (lambda > 0) {
      this.syncCpuSea(t);
      const seaWaves = this.cpuSeaWaves!;
      for (let iter = 0; iter < 12; iter++) {
        let px = u,
          pz = v,
          jxx = 1,
          jxz = 0,
          jzx = 0,
          jzz = 1;
        for (let n = 0; n < this.cpuSeaCount; n++) {
          const o = n * 4,
            kx = seaWaves[o]!,
            kz = seaWaves[o + 1]!,
            k = Math.hypot(kx, kz),
            a = seaWaves[o + 2]! * cpuSwellFilter(k, width);
          if (a === 0 || k === 0) continue;
          const theta = kx * u + kz * v + seaWaves[o + 3]!,
            h = (lambda * a * coth(k)) / k,
            sn = Math.sin(theta),
            cs = Math.cos(theta);
          px -= h * kx * sn;
          pz -= h * kz * sn;
          jxx -= h * kx * kx * cs;
          jxz -= h * kx * kz * cs;
          jzx -= h * kz * kx * cs;
          jzz -= h * kz * kz * cs;
        }
        const rx = px - x,
          rz = pz - z;
        if (rx * rx + rz * rz <= 1e-16) break;
        const det = jxx * jzz - jxz * jzx;
        if (Math.abs(det) < 1e-9) break;
        u -= (jzz * rx - jxz * rz) / det;
        v -= (-jzx * rx + jxx * rz) / det;
      }
    }
    const far = this.farIncoming(u, v);
    let py = vals[21]! + far,
      tx = 1,
      ty = 0,
      tz = 0,
      bx = 0,
      by = 0,
      bz = 1,
      vx = 0,
      vy = 0,
      vz = 0;
    if (vals[FAR_AT + 7]! > 0.5) {
      ty = (this.farIncoming(u + 0.5, v) - far) * 2;
      by = (this.farIncoming(u, v + 0.5) - far) * 2;
    }
    for (let j = 0; j < waveCount; j++) {
      const o = 32 + j * 8,
        wx = vals[o]!,
        wz = vals[o + 1]!,
        amp = vals[o + 2]!,
        kw = vals[o + 3]!,
        q = vals[o + 4]! * 0.9,
        speed0 = vals[o + 5]!,
        phase0 = vals[o + 6]!,
        wFilter = vals[o + 7]!;
      if (amp === 0) continue;
      for (let c = 0; c < 3; c++) {
        const comp = CPU_SWELL[c]!,
          dx = wx * comp[0] - wz * comp[1],
          dz = wx * comp[1] + wz * comp[0],
          ax = -dz,
          az = dx,
          k = kw * comp[2],
          speed = speed0 * comp[3],
          a = amp * comp[4] * Math.min(wFilter, cpuSwellFilter(k, width));
        if (a === 0) continue;
        const bend = k * 0.35 * (ax * u + az * v) - speed * t * 0.12 + phase0 + comp[5],
          cosB = Math.cos(bend),
          gx = k * (dx + ax * 0.49 * cosB),
          gz = k * (dz + az * 0.49 * cosB),
          phase = k * (dx * u + dz * v) - speed * t + phase0 + comp[5] + 1.4 * Math.sin(bend),
          s = Math.sin(phase),
          co = Math.cos(phase);
        py += a * s;
        const dpx = -q * a * dx * s,
          dpy = a * co,
          dpz = -q * a * dz * s;
        tx += dpx * gx;
        ty += dpy * gx;
        tz += dpz * gx;
        bx += dpx * gz;
        by += dpy * gz;
        bz += dpz * gz;
        const rate = -speed * (1 + 0.168 * cosB);
        vx += -q * dx * s * a * rate;
        vy += co * a * rate;
        vz += -q * dz * s * a * rate;
      }
    }
    if (this.drawnSea) {
      this.syncCpuSea(t);
      const seaWaves = this.cpuSeaWaves!,
        rates = this.cpuSeaRates!;
      for (let n = 0; n < this.cpuSeaCount; n++) {
        const o = n * 4,
          kx = seaWaves[o]!,
          kz = seaWaves[o + 1]!,
          amp = seaWaves[o + 2]!,
          ph = seaWaves[o + 3]!;
        const a = amp * cpuSwellFilter(Math.hypot(kx, kz), width);
        if (a === 0) continue;
        const theta = kx * u + kz * v + ph,
          s = Math.sin(theta),
          co = Math.cos(theta);
        py += a * co;
        ty -= a * kx * s;
        by -= a * kz * s;
        vy -= a * s * rates[n]!;
        if (lambda > 0) {
          const k = Math.hypot(kx, kz),
            h = (lambda * a * coth(k)) / k;
          tx -= h * kx * kx * co;
          tz -= h * kz * kx * co;
          bx -= h * kx * kz * co;
          bz -= h * kz * kz * co;
          vx -= h * kx * co * rates[n]!;
          vz -= h * kz * co * rates[n]!;
        }
      }
    }
    const nx = by * tz - bz * ty,
      ny = bz * tx - bx * tz,
      nz = bx * ty - by * tx,
      nLen = Math.hypot(nx, ny, nz);
    return {
      height: py,
      normal: nLen > 0 ? [nx / nLen, ny / nLen, nz / nLen] : [0, 1, 0],
      velocity: [vx, vy, vz],
      time: t,
    };
  }
  /**
   * Convenience synchronous CPU height query at world `(x, z)` and wave-clock time `time` (default `water.time`).
   * Equivalent to `water.sample(x, z, time).height`, with zero GPU readback.
   */
  sampleHeight(x: number, z: number, time?: number): number {
    return this.sample(x, z, time).height;
  }
  /**
   * Releases the foam of engine views that were not drawn in the last frame (once per frame, not on picks). The view
   * drawn last stays readable for WaveQuery until the next draw.
   */
  onPreUpdate(delta: number): void {
    this.advanceTime(delta);
    if (!(delta > 0)) return;
    this.views.prune();
    this.view = undefined;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.engine?.sceneOf(this)?.removePlugin(this.name);
    this.release();
    this.cpuSeaWaves = this.cpuSeaNext = this.cpuSeaRates = undefined;
    this.cpuSeaTime = NaN;
    this.cpuSeaCount = 0;
    this.capture = undefined;
    this.engine = undefined;
    const disposers = [...this.disposers];
    this.disposers.clear();
    for (const callback of disposers) callback();
  }
  declare [Symbol.dispose]: () => void;
  [(Symbol.dispose ?? Symbol()) as symbol](): void {
    this.dispose();
  }
}
