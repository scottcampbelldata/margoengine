/// <reference lib="esnext.disposable" preserve="true" />
// The Fauld explosion of 27 November 1944, 11:11, as a scene on film time: the countryside of ./fauld-world.ts (the real
// OS Terrain 50 hills, the hedged farm quilt, an overcast late morning) with the blast drawn into it by the engine's
// packages. Two releases a breath apart rise as one merging mushroom cloud (`BlastCloud` of @margoengine/weather/eruption,
// drawn into `Clouds` of @margoengine/vfx/clouds, lit by the scene's own sun, the fire inside it in a second, unlit
// `Clouds`, its heat, fireball and entrainment FIRE-05's and FIRE-03's); the store's rock flies and lands as physics
// (./fauld-explosion.ts: FIRE-05's ejecta on the terrain bed, drawn as instances of a library rock), the air blast it sends
// out shakes the cameras and is the film's sound (FIRE-04's pressure), and the column's physics is FIRE-03's plume; the
// incendiary dump burns on the surface (`Fire` of
// @margoengine/vfx/fire); the ground heaves and the crater opens, its size, formation time, ejecta and launch speed by
// the crater physics (./fauld-dig.ts: EARTH-06's scaling for soft rock, drawn by the terrain's GroundChange); and with
// `mud` the burst reservoir's mud pours down the slope to Ford's works (./fauld-mud.ts:
// the reservoir's breach, HYDRO-05, and its mud as a granular flow, EARTH-02, drawn by Water's shallow-surface renderer).
// Every part is a function of the film time: `seek(t)` shows the same frame from any order, the mud included, and each
// engine frame moves the film on by its delta.
// History (channel-films Docs/fauld-reference-bible.md): about 3,700 tonnes of bombs went up in two explosions seconds
// apart; the column rose about 3 km and was seen 30 km away; the reservoir above Ford's plaster works burst and its water,
// about six million gallons, swept down onto the works with the blast's debris (./fauld-mud.ts gives the sources).
import type { EngineKernel, Vec3 } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { BlastCloud, type BlastSource } from '@margoengine/weather/eruption';
import { Clouds } from '@margoengine/vfx/clouds';
import { Fire } from '@margoengine/vfx/fire';
import { type BurningBed, burningBed, INCENDIARY_4LB } from '@margoengine/vfx/flame';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { PBRInstances } from '@margoengine/gltf/pbr-instancing';
import type { GroundChange } from '@margoengine/terrain/ground-change';
import { Water } from '@margoengine/water';
import { ShallowWaterSurface } from '@margoengine/water/shallow-surface';
import { FAULD_BLASTS, FAULD_STORE, FAULD_WIND, type FauldDig, fauldDig, fauldGypsum } from './fauld-dig.js';
import { type FauldExplosionFlow, type FauldSound, fauldExplosion } from './fauld-explosion.js';
import { type FauldMudFlow, fauldMud } from './fauld-mud.js';
import { type FauldSurgeFlow, fauldSurge, fauldSurgeDust } from './fauld-surge.js';

export {
  FAULD_SURGE,
  type FauldSurgeBlast,
  type FauldSurgeFlow,
  type FauldSurgeSample,
  fauldSurge,
  fauldSurgeDust,
} from './fauld-surge.js';
import {
  attachFauldWorld,
  FAULD_PLACES,
  FAULD_ROCK_MODELS,
  FAULD_THROWN_SOIL,
  type FauldWorld,
  type FauldWorldSettings,
} from './fauld-world.js';

export {
  FAULD_BEDS,
  FAULD_BLASTS,
  FAULD_LOAD_GRID,
  FAULD_STORE,
  FAULD_STRATA,
  FAULD_WIND,
  type FauldDig,
  type FauldDigOptions,
  fauldDig,
  fauldFelledPoses,
  fauldGroundLoad,
  fauldGypsum,
  fauldSlumps,
  fauldTreeFate,
} from './fauld-dig.js';

export {
  FAULD_CAMERA,
  FAULD_MICROPHONE,
  FAULD_ROCK,
  type FauldSound,
  type FauldExplosionBlast,
  type FauldExplosionFlow,
  type FauldRock,
  fauldExplosion,
} from './fauld-explosion.js';

export {
  FAULD_MUD,
  FAULD_RESERVOIR,
  type FauldMudFlow,
  type FauldMudGrid,
  type FauldMudSurface,
  fauldMud,
} from './fauld-mud.js';

export {
  FAULD_CENTRE,
  FAULD_CLOUD_DECK,
  FAULD_PLACES,
  FAULD_SIZE,
  FAULD_SLOTS,
  type FauldEra,
  type FauldSky,
} from './fauld-world.js';

/** Settings of {@link attach}: the shared Fauld settings plus the film time and the mud. */
export interface FauldBlastSettings extends FauldWorldSettings {
  /** Film seconds since the first explosion at attach, 0 to 3,600. Default 0. */
  readonly time?: number;
  /** Whether the burst reservoir's mud flows (the breach and its mud as physics, drawn by Water). Default false (it costs a solver). */
  readonly mud?: boolean;
  /**
   * Whether the blast's base surge runs (the store's charge, its column falling back over the crater and pouring out as
   * a dusty gravity current over the ground, laying its dust; EARTH-03). Default false (it costs a solver). Its physics is
   * on the film clock and in `surge`, drawn as dust puffs in the smoke.
   */
  readonly surge?: boolean;
  /**
   * Whether each engine frame moves the film on by its delta. Default true; false leaves the film where `seek` puts it
   * (a shot tool that seeks every frame from its own clock).
   */
  readonly clock?: boolean;
  /** Puffs of each cap and each stem (`BlastCloud.draw`). Default 2,040 and 1,020. */
  readonly puffs?: { readonly cap?: number; readonly stem?: number };
  /** Pieces of thrown rock flown and drawn (FIRE-05's ejecta). Default 600. */
  readonly rocks?: number;
  /** Whether the blast shakes the camera (a film camera on its tripod, `FAULD_CAMERA`). Default true. */
  readonly shake?: boolean;
}

/** The scene handle: the world plus the blast's parts and its film clock. */
export interface FauldBlast extends FauldWorld {
  readonly blast: BlastCloud;
  readonly smoke: Clouds;
  readonly fire: Clouds;
  /** The explosion's physics: its charges and thrown rock, the air blast (sound and shake) and the column's thermal. */
  readonly explosion: FauldExplosionFlow;
  /** The crater the releases dig (EARTH-06's size, formation time, ejecta and launch speed) and the terrain drawing it. */
  readonly dig: FauldDig;
  readonly crater: GroundChange;
  /** The reservoir's breach and its mud with `mud: true`: their world, solvers and film time. */
  readonly mud: FauldMudFlow | undefined;
  /** The base surge with `surge: true`: its world, solvers, film time and views. */
  readonly surge: FauldSurgeFlow | undefined;
  /** Film seconds since the first explosion. */
  readonly time: number;
  /** Sets the film time; every part shows that moment. */
  seek(t: number): void;
  /**
   * The blast's sound where the camera stands (as `look` put it, or `at`), from film second `start` for `seconds`: a mono
   * recording for the film's audio track, ready for a cutscene's `sounds`.
   */
  soundtrack(start: number, seconds: number, at?: Vec3): FauldSound;
}

/**
 * What the column carries, for its colour (FIRE-03's `plumeAlbedo`): the share of the crater's mass lofted as dust, and
 * that dust's free iron oxide, mass percent. Neither was measured at Fauld. The dust is physics/plume's `burstDust` of
 * the store's 4,000 t (NRC 1985's 0.3 kg a kg of yield, from surface bursts): 1,200 t, 0.04 percent of the crater's
 * 3.3e9 kg. With all the TNT's soot (772 t) the column is near black (albedo 0.10, 0.09, 0.09), as the witnesses saw it;
 * the 1 percent taken before (a model choice, 33,000 t) drew it grey-brown (0.39, 0.32, 0.30; KB-SCENES-FAULDSTILLS1).
 * The iron oxide is that of a red-brown mudstone with minor disseminated haematite (BGS RR/01/02, section 3), taken at 3
 * percent, about the mean of Di Biagio et al.'s 19 dusts. All the TNT's soot is kept (a charge 35 m down vents into
 * little air; Ornellas's yield before any afterburn).
 */
export const FAULD_LOAD = Object.freeze({ dust: 0.0004, ironOxide: 3 });

/**
 * The column's light (vfx Clouds' `ambient` and `lightColor`): the overcast sky's and the weak sun's through the deck, in
 * the Clouds' own units, scaled so a white puff's top renders at the overcast sky's radiance at the horizon (no matte
 * surface under an even sky reflects more). The scene's Clouds had 0.75 and 0.55, a gain of about 3.7 on a puff's
 * colour against the sky's 0.73 (linear): a fifth of each.
 */
const CLOUD_LIGHT = Object.freeze({ sky: 0.15, sun: 0.11 });

/** Seconds a landing's dust puff shows, and the most puffs drawn at once (the latest). */
const PUFF_LIFE = 12,
  PUFF_LIMIT = 400;

/** The scene's wind: the day's, from the Met Office's Daily Weather Report ({@link FAULD_WIND}). */
const WIND = FAULD_WIND;
/** Film second a mud without the blast has its bank cut (`fauldMud`'s `at`); the scene's own bank is broken by the blast. */
export const FAULD_MUD_AT = 20;
/** Film second the incendiary dump on the surface catches. */
export const FAULD_FIRE_AT = 3;
/** Seconds the blast's fireball burns in the column (BlastCloud `fireDuration`, a model choice). */
export const FAULD_FIREBALL_SECONDS = 6;
/**
 * The incendiary dump on the surface, [x, z] metres from the crater: a model choice. The record places it nowhere: the
 * commanding officer, Group Captain Storrar, reported "an open dump of incendiary bombs" that caught fire and "was allowed
 * to burn itself out without damage or casualties" (as quoted in Wikipedia's RAF Fauld explosion and Country Images
 * magazine's "The World's Greatest Accidental Explosion", which says only "nearby"); McCamley's history and the RAF
 * inquiry's published summary give no place either. A dump that burned itself out was not smothered by the crater's
 * thrown earth, so it stands where the ejecta blanket (`fauldDig`) is under 0.3 m deep: 442 m west of the crater's centre
 * (0.21 m there), clear of fr064's landing. At its first place, 181 m out, 3.7 m of earth fell on it (fr057).
 */
export const FAULD_DUMP = Object.freeze([-440, 0] as const);

/**
 * The smallest smoke puff of the Fauld fires over the largest (`Smoke` `sizeRange` of @margoengine/vfx/smoke): a fire
 * plume's billows span sizes from its large eddies down to where its edge's fine turbulence takes over, by the count law
 * of its fractal edge (D 2.36, K. R. Sreenivasan and C. Meneveau, "The fractal facets of turbulence", J. Fluid Mech.
 * 173:357-386, 1986). An eighth runs the puffs from 0.22 to 1.75 times the eddy, keeping the column's cover and
 * darkness; a model choice for where the edge noise takes over (KB-VFX-PUFFSIZES1: with one size the dump's column
 * read as a pile of equal lumps in fr057 and fr060).
 */
export const FAULD_SMOKE_SIZES = 1 / 8;

/**
 * The burning dump's `Fire` options at film second `t` (FAULD_FIRE_AT or later) on ground `height`: its flames and
 * smoke under the day's wind (FAULD_WIND, a light northerly), so the column bends over and widens as Briggs' 2/3 law
 * has it (`@margoengine/vfx/smoke`); without it the column stood straight up the frame as a rod (KB-SCENES-FAULDSTILLS1).
 * Its smoke has grown since the dump caught (not a full column at once), soot black, churned as a large fire's is.
 */
export function fauldDumpFire(t: number, height: (x: number, z: number) => number, soot: readonly number[]) {
  const [x, z] = FAULD_DUMP,
    toward = (WIND.toward * Math.PI) / 180;
  return {
    position: [x, height(x, z), z] as Vec3,
    flameLength: 14,
    width: 60,
    wind: [WIND.speed * Math.sin(toward), WIND.speed * Math.cos(toward)] as [number, number],
    smoke: {
      prewarm: Math.max(0, t - FAULD_FIRE_AT),
      color: [soot[0]!, soot[1]!, soot[2]!] as Vec3,
      sizeRange: FAULD_SMOKE_SIZES,
    },
  };
}

/**
 * The store's incendiaries burning on in the crater after the blast, one bed at each release (FAULD_BLASTS). Witnesses saw
 * "a blaze at the foot of the column" (21 MU / Andricks leaflet, MI-AB-0050), and rescuers fought flames in the broken
 * tunnels that day; the burst's own fire lasts seconds. The record gives no size or duration, so each bed is a model
 * choice: `bombs` 4 lb magnesium incendiaries (`INCENDIARY_4LB` of @margoengine/vfx/flame, ten minutes each, War
 * Department TM 3-330, 1942) over `area` m^2 of crater floor, lit by the blast's own fire and so catching evenly over its
 * `spread` ({@link FAULD_FIREBALL_SECONDS}) from the moment the crater has formed. 20,000 bombs (11 t of magnesium) over
 * 700 m^2: about 470 MW and 13 m flames while every bomb burns, ten minutes in all, under the bombs' own white MgO smoke.
 */
export const FAULD_CRATER_FIRE = Object.freeze({ bombs: 20000, area: 700, spread: FAULD_FIREBALL_SECONDS });

/**
 * The film second the crater has formed, when its fires' beds begin: its dome risen (the event's default, 0.4 of the
 * depth) and its bowl opened.
 */
export function fauldCraterFormed(dig: FauldDig): number {
  // fauldDig sets the event's start and duration.
  return (dig.event.start ?? 0) + Math.sqrt((2 * 0.4 * dig.depth) / 9.80665) + (dig.event.duration ?? 0);
}

/** One crater fire's bed: the heat release and flame length over its burn ({@link FAULD_CRATER_FIRE}). */
export function fauldCraterBed(): BurningBed {
  return burningBed({
    ...INCENDIARY_4LB,
    fuel: FAULD_CRATER_FIRE.bombs * INCENDIARY_4LB.itemMass,
    area: FAULD_CRATER_FIRE.area,
    spread: FAULD_CRATER_FIRE.spread,
  });
}

/**
 * A crater fire's `Fire` options at `position` (on the crater floor), `since` seconds after its bed began to catch: the
 * bed's flames that second over its diameter, leaning in the day's wind, and the white MgO smoke grown since it caught.
 * Undefined while the bed has no flame above it (before enough bombs have caught, and once they are out).
 */
export function fauldCraterFire(position: Vec3, since: number, bed: BurningBed = fauldCraterBed()) {
  const flameLength = bed.flameLength(since);
  if (!(flameLength >= 0.05)) return undefined;
  const toward = (WIND.toward * Math.PI) / 180;
  return {
    position: [...position] as Vec3,
    flameLength,
    width: bed.diameter,
    breadth: bed.diameter,
    wind: [WIND.speed * Math.sin(toward), WIND.speed * Math.cos(toward)] as [number, number],
    smoke: { prewarm: since, color: [...INCENDIARY_4LB.smoke] as Vec3, sizeRange: FAULD_SMOKE_SIZES },
  };
}

/** What {@link fauldFireStep} needs of a fire. */
export interface FauldFireLike {
  setLength(length: number): unknown;
  setPosition(position: Vec3): unknown;
  dispose(): void;
}
/**
 * Keeps one fire in step with the film second: `options` are what should burn then (undefined for nothing). The fire is
 * made when they first come, sized to their `flameLength` and stood at their `position` (the ground's surface that second)
 * while they last and put out when they go, so a seek in any order (back before the fire caught included) shows the fire
 * that second has, on the ground that second has. Returns the fire now burning.
 */
export function fauldFireStep<F extends FauldFireLike, O extends { flameLength: number; position: Vec3 }>(
  fire: F | undefined,
  options: O | undefined,
  make: (options: O) => F,
): F | undefined {
  if (!options) {
    fire?.dispose();
    return undefined;
  }
  if (!fire) return make(options);
  fire.setLength(options.flameLength);
  fire.setPosition(options.position);
  return fire;
}

/** The mud's ground: a patch from the reservoir down to the works, 5 m cells. */
const MUD = { origin: [-200, -1000] as const, size: [800, 800] as const, cells: 160 };

/**
 * Builds the countryside with the explosion into `engine`, at film time `settings.time`.
 * @example
 * const scene = await attach(engine, { sky: 'overcast', time: 30 });
 * scene.look([-1800, 150, 900], [0, 900, 0], 30);
 * scene.seek(60); // the column a minute after the first explosion
 */
export async function attach(engine: EngineKernel, settings: FauldBlastSettings = {}): Promise<FauldBlast> {
  // Settings are checked before anything is built.
  const start = settings.time ?? 0;
  if (!(start >= 0 && start <= 3600))
    throw new RangeError(`fauld-blast time ${start} is outside 0 to 3,600 seconds; pass a film time in that range.`);
  // The blast digs the 1944 crater itself on the film clock, into the ground as it was before: a world of another era
  // would lay its own settled crater (and the hour's dustfall) under the opening one (KB-SCENES-MUDDOF1).
  if (settings.era !== undefined && settings.era !== 'before')
    throw new RangeError(
      `fauld-blast era '${settings.era}': the blast digs its own crater into the ground before it; leave era out or pass 'before'.`,
    );
  const world = await attachFauldWorld(engine, { sky: 'overcast', ...settings, era: 'before' }),
    disposers: (() => void)[] = [];
  try {
    const ground = (x: number, z: number) => world.height(x, z),
      base = ground(0, 0),
      lighting = (engine.scene as unknown as { lighting: { direction: Float32Array } }).lighting,
      sun: Vec3 = [lighting.direction[0]!, lighting.direction[1]!, lighting.direction[2]!];
    // The fire first, so the smoke draws over it.
    const fire = Clouds.attach(engine, { limit: 400, shading: 'unlit' });
    disposers.push(() => fire.dispose());
    // Overcast light: a weak, white sun through the deck and a strong sky light.
    // Lit so a puff's colour is its reflectance (the column's, from its soot and dust load, below): under an even overcast
    // sky a white matte surface reflects the sky's own radiance and no more, so the light is scaled until a white puff's
    // top matches the overcast sky at the horizon (CLOUD_LIGHT, calibrated on the rendered frames; the weak sun through
    // the deck keeps its fifth of it).
    const smoke = Clouds.attach(engine, {
      limit: 16000,
      relief: 1,
      lightDirection: sun,
      lightColor: [CLOUD_LIGHT.sun, CLOUD_LIGHT.sun, CLOUD_LIGHT.sun * 1.02],
      ambient: CLOUD_LIGHT.sky,
      density: 0.35,
    });
    disposers.push(() => smoke.dispose());
    // The explosion's physics: the store's charges, their thrown rock, the air blast and the column (./fauld-explosion.ts).
    const toward = (WIND.toward * Math.PI) / 180,
      explosion = await fauldExplosion({
        height: ground,
        blasts: FAULD_BLASTS,
        pieces: settings.rocks ?? 600,
        wind: [WIND.speed * Math.sin(toward), 0, WIND.speed * Math.cos(toward)],
      });
    // The drawn column takes FIRE-05's heat and fireball and FIRE-03's entrainment: the store's air share (Ford et al.'s
    // for a charge 35 m down), the fireball's radius at its 5,000 K, and the thermal's spread and added mass.
    const [
      { chargeEnergy, energyBudget, fireball, tntEquivalent, FIREBALL_TEMPERATURE },
      { burstDust, plumeAlbedo, TNT_SOOT_YIELD },
    ] = await Promise.all([import('@margoengine/physics/explosive'), import('@margoengine/physics/plume')]);
    // The column's colour from its load (FIRE-03's plumeAlbedo): all the TNT's soot and the dust the yield lofts
    // (burstDust, FAULD_LOAD's share of the crater's mass), red-brown.
    const tnt = FAULD_BLASTS.reduce((sum, b) => sum + b.tnt, 0),
      soot = plumeAlbedo({ soot: 1, dust: 0 }),
      tint = plumeAlbedo({
        soot: TNT_SOOT_YIELD * tnt,
        dust: burstDust(tnt),
        ironOxide: FAULD_LOAD.ironOxide,
      });
    const shares = FAULD_BLASTS.map((b) => {
      const energy = chargeEnergy(b.tnt),
        budget = energyBudget(energy, FAULD_STORE.depth);
      return { air: budget.air / energy, radius: fireball(tntEquivalent(budget.air)).radius };
    });
    const sources: BlastSource[] = FAULD_BLASTS.map((b, i) => ({
      at: b.at,
      tnt: b.tnt,
      radius: shares[i]!.radius,
      position: [b.at_[0], ground(b.at_[0], b.at_[1]), b.at_[1]],
      // The store lay 35 m under the hill: the ground domes up and holds the fire until it vents (KB-SCENES-FAULDSTILLS1).
      depth: FAULD_STORE.depth,
      // The dust its yield lofts (burstDust), which hides the fire inside the column.
      dust: burstDust(b.tnt),
    }));
    const blast = new BlastCloud({
      sources,
      altitude: base,
      heatShare: shares[0]!.air,
      fireTemperature: FIREBALL_TEMPERATURE,
      entrainment: 0.25,
      addedMass: 0.5,
      wind: WIND.speed,
      windDirection: WIND.toward,
      fireDuration: FAULD_FIREBALL_SECONDS,
      color: tint,
      stemColor: tint,
      seed: 1944,
    });
    disposers.push(() => blast.clear());
    // The crater the releases dig, opening on the film clock in the terrain's own heightmap.
    let film = -1;
    // The crater, its blocks' secondaries over the real ground and its blanket's rays from their landed mass.
    const [dig, { GroundChange }] = await Promise.all([
        fauldDig(FAULD_BLASTS, 9.80665, { height: ground }),
        import('@margoengine/terrain/ground-change'),
      ]),
      crater = GroundChange.attach(engine, world.view.terrain, {
        events: dig.secondaries ? [dig.event, dig.secondaries] : [dig.event],
        clock: () => Math.max(film, 0),
        shadows: world.shadows,
        // The thrown earth is the wet marl the fields are, not the terrain's default dry soil (fr064 read as sand).
        soil: FAULD_THROWN_SOIL,
      });
    disposers.push(() => crater.dispose());
    // The thrown rock, each piece an instance of a library rock (Poly Haven rock_07, CC0, about 0.25 m across, scaled to a
    // unit size and then to the piece's own), coloured as the mudstone and its gypsum beds.
    const model = await loadGLTF(
        engine,
        // The rough mudstone variant of rock_07 (examples/assets/blender-library/fauld/rough_rock.py): the scan alone is glossy.
        `${settings.library ?? '/asset-library/'}${FAULD_ROCK_MODELS.mudstone}`,
        settings.signal ? { signal: settings.signal } : {},
      ),
      pieces = settings.rocks ?? 600,
      rocks = new PBRInstances(pieces);
    for (const p of (model as unknown as { primitives: { instances?: PBRInstances }[] }).primitives)
      p.instances = rocks;
    disposers.push(() => (model as unknown as { dispose(): void }).dispose());
    const matrix = new Float32Array(16);
    const drawRocks = () => {
      const list = explosion.rocks();
      rocks.count = list.length;
      for (const [i, r] of list.entries()) {
        // A turn about a tilted axis, as the piece's index and the film time have it (the rock tumbles as it flies).
        const spin = r.landed ? i : i + 4 * film,
          c = Math.cos(spin),
          sn = Math.sin(spin),
          k = 4 * r.size;
        matrix.fill(0);
        matrix[0] = k * c;
        matrix[2] = -k * sn;
        matrix[5] = k;
        matrix[8] = k * sn;
        matrix[10] = k * c;
        matrix[12] = r.position[0];
        matrix[13] = r.position[1];
        matrix[14] = r.position[2];
        matrix[15] = 1;
        rocks.setMatrixAt(i, matrix);
        const gypsum = fauldGypsum(i);
        rocks.setColorAt(i, gypsum ? [0.78, 0.76, 0.7, 1] : [0.36, 0.2, 0.14, 1]);
      }
    };
    // The dust each landing throws up: a puff of the ejecta blanket's radius for its energy, at the spot, fading over
    // PUFF_LIFE seconds as it spreads, all in one cloud of the smoke.
    let puffCloud: { readonly options: object; readonly matrix: Float32Array } | null = null;
    const drawPuffs = (t: number) => {
      const list = explosion
        .landings()
        .filter((l) => l.puff > 0 && t - l.time <= PUFF_LIFE)
        .slice(-PUFF_LIMIT);
      if (!list.length) {
        if (puffCloud) smoke.remove(puffCloud as never);
        puffCloud = null;
        return;
      }
      const lo = [Infinity, Infinity, Infinity],
        hi = [-Infinity, -Infinity, -Infinity];
      let big = 0;
      const puffs = list.map((l) => {
        const age = Math.max(0, t - l.time),
          size = l.puff * (0.5 + 0.5 * Math.min(1, age / 2)),
          centre = [l.position[0], l.position[1] + size / 2, l.position[2]];
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k]!, centre[k]!);
          hi[k] = Math.max(hi[k]!, centre[k]!);
        }
        big = Math.max(big, size);
        return { centre, size, fade: 1 - age / PUFF_LIFE };
      });
      const mid = [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2),
        bounds = [0, 1, 2].map((k) => Math.max(hi[k]! - lo[k]!, 1e-3));
      const options = {
        seed: 27,
        segments: puffs.length,
        bounds,
        volume: big,
        color: [0.34, 0.3, 0.26],
        opacity: puffs.reduce((a, p) => a + p.fade, 0) / puffs.length,
        distribute: (i: number) => {
          const p = puffs[i]!;
          return {
            point: [0, 1, 2].map((k) => ((p.centre[k]! - mid[k]!) * 2) / bounds[k]!),
            volume: (p.size / big) * (0.4 + 0.6 * p.fade),
          };
        },
      };
      if (!puffCloud) puffCloud = smoke.add(options as never) as never;
      else Object.assign(puffCloud.options, options);
      const m = puffCloud!.matrix;
      m.fill(0);
      m[0] = m[5] = m[10] = m[15] = 1;
      m[12] = mid[0]!;
      m[13] = mid[1]!;
      m[14] = mid[2]!;
    };
    // The camera as the shot puts it, and the blast's shake on it.
    let pose: { position: Vec3; target: Vec3; fov: number } | null = null;
    // The incendiary dump burning on the surface, from FAULD_FIRE_AT on.
    let dump: Fire | undefined;
    disposers.push(() => dump?.dispose());
    // The incendiaries burning on the crater floor at each release once the crater has formed (FAULD_CRATER_FIRE).
    const formed = fauldCraterFormed(dig),
      bed = fauldCraterBed(),
      craterFires = FAULD_BLASTS.map((b) => ({ at: b.at_, fire: undefined as Fire | undefined })),
      // Every fire stands on the ground as it is that film second: the crater's heave, bowl and thrown earth change it
      // under them, and a fire placed on the ground before (the dump, on 3.7 m of new earth at its first place) burned
      // under it (KB-SCENES-FAULDSTILLS1, fr057).
      surface = (t: number) => (x: number, z: number) => crater.sample(x, z, Math.max(t, 0)).height;
    disposers.push(() => craterFires.forEach((c) => c.fire?.dispose()));
    // The mud: the reservoir's breach and the mud it lets down the slope to the works, as physics on the film clock.
    // The base surge: the store's charge pouring its column out over the ground as a dusty current, on the film clock.
    const surge = settings.surge ? await fauldSurge({ height: ground, blasts: FAULD_BLASTS }) : undefined,
      surgeDust = surge ? fauldSurgeDust(surge, ground) : undefined;
    if (surgeDust) disposers.push(() => surgeDust.clear());
    let mud: FauldMudFlow | undefined, water: Water | undefined;
    if (settings.mud) {
      const [rx, rz] = FAULD_PLACES.reservoir;
      mud = await fauldMud({
        height: ground,
        grid: MUD,
        outlet: [rx, rz - 40],
        toward: FAULD_PLACES.works,
        blasts: FAULD_BLASTS,
        pond: [rx, rz],
      });
      const n = MUD.cells,
        heights = new Float32Array(n * n);
      let low = Infinity;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const h = ground(
            MUD.origin[0] + ((i + 0.5) * MUD.size[0]) / n,
            MUD.origin[1] + ((j + 0.5) * MUD.size[1]) / n,
          );
          heights[j * n + i] = h;
          low = Math.min(low, h);
        }
      const made = new Map<GPUDevice, GPUTexture>();
      const heightmap = () => {
        const device = (engine as unknown as { gpu: GPUDevice }).gpu;
        if (!made.has(device)) {
          const t = device.createTexture({
            size: [n, n],
            format: 'r32float',
            usage: 0x04 | 0x02, // GPUTextureUsage TEXTURE_BINDING | COPY_DST (no WebGPU globals in the types)
          });
          device.queue.writeTexture({ texture: t }, heights, { bytesPerRow: n * 4 }, [n, n]);
          made.set(device, t);
        }
        return made.get(device);
      };
      water = Water.attach(
        engine as never,
        {
          height: low - 5,
          size: [2400, 2400],
          segments: 512,
          waves: [{ direction: [1, 0], amplitude: 0, wavelength: 10 }],
          color: [0.11, 0.075, 0.045],
          terrain: { heightmap, origin: MUD.origin, size: MUD.size, heights: { data: heights, width: n, height: n } },
        } as never,
      );
      disposers.push(() => water?.dispose());
      const drawn = ShallowWaterSurface.attach(
        engine as never,
        {
          surface: water,
          source: mud.surface,
          sediment: mud.sediment,
        } as never,
      );
      disposers.push(() => drawn.dispose());
      disposers.push(() => made.forEach((t) => t.destroy()));
    }
    const show = (t: number) => {
      blast.seek(t);
      blast.draw(smoke, fire, settings.puffs ?? {});
      explosion.seek(t);
      film = t;
      drawRocks();
      drawPuffs(t);
      if (pose && (settings.shake ?? true)) {
        const [dx, dy, dz] = explosion.shake(pose.position, t);
        engine.camera.position = [pose.position[0] + dx, pose.position[1] + dy, pose.position[2] + dz] as Vec3;
        engine.camera.target = [pose.target[0] + dx, pose.target[1] + dy, pose.target[2] + dz] as Vec3;
      }
      // The dump from FAULD_FIRE_AT on, its smoke soot black (FIRE-03's reflectance of soot alone); a seek back before it
      // caught puts it out.
      const light = (options: object) => Fire.attach(engine as never, options as never);
      const now = surface(t);
      dump = fauldFireStep(dump, t >= FAULD_FIRE_AT ? fauldDumpFire(t, now, soot) : undefined, light);
      // Each crater fire burns while its bed has flames: made when they rise, sized every frame, gone when they die.
      for (const c of craterFires) {
        const [x, z] = c.at;
        c.fire = fauldFireStep(c.fire, fauldCraterFire([x, now(x, z), z], t - formed, bed), light);
      }
      // The mud is physics on the film clock: any film second, in any order (snapshots every ten seconds).
      if (mud) mud.seek(t);
      if (surge) {
        surge.seek(t);
        surgeDust!.draw(smoke);
      }
      film = t;
    };
    show(start);
    // Each engine frame moves the film on by its delta.
    const runtime = engineRuntime(engine),
      clock = {
        name: 'fauld-blast-clock',
        onPreUpdate(delta: number) {
          if (delta > 0) show(film + delta);
        },
      };
    if (settings.clock ?? true) runtime.use(clock as never);
    const handle: FauldBlast = {
      ...world,
      blast,
      smoke,
      fire,
      explosion,
      dig,
      crater,
      get mud() {
        return mud;
      },
      surge,
      get time() {
        return film;
      },
      look(position: Vec3, target: Vec3, fov = 45) {
        pose = { position: [...position] as Vec3, target: [...target] as Vec3, fov };
        world.look(position, target, fov);
      },
      seek(t: number) {
        if (!(t >= 0)) throw new RangeError(`fauld-blast seek ${t}: pass film seconds of 0 or more.`);
        show(t);
      },
      soundtrack(start: number, seconds: number, at?: Vec3) {
        const where = at ?? pose?.position;
        if (!where)
          throw new RangeError('fauld-blast soundtrack: put the camera with look first, or pass where to listen.');
        return explosion.recording(where, start, seconds);
      },
      dispose() {
        (runtime as unknown as { sceneOf(p: object): { removePlugin(n: string): void } | undefined })
          .sceneOf(clock)
          ?.removePlugin(clock.name);
        for (const d of disposers.reverse()) d();
        disposers.length = 0;
        world.dispose();
      },
      [Symbol.dispose]() {
        this.dispose();
      },
    };
    return handle;
  } catch (error) {
    for (const d of disposers.reverse()) d();
    world.dispose();
    throw error;
  }
}
