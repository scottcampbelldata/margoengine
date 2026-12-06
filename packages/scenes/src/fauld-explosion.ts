// The Fauld explosion as physics on film time: the bomb store's releases (./fauld-dig.ts, FAULD_BLASTS) as buried charges
// `FAULD_STORE.depth` down in the waterlogged Mercia Mudstone, run by `@margoengine/physics/detonation` (FIRE-05's charges
// and their thrown rock, FIRE-04's blast for the film's sound and its cameras' shake, FIRE-03's column, ATMO-06's sand).
// This file holds Fauld's numbers and the call; the event itself is the engine's.
// The rock: unweathered Mercia Mudstone, bulk density 2,480 kg/m^3 and Young's modulus 250 MPa (Chandler and Davis 1973,
// as Hobbs et al., BGS RR/01/02, 2002, Table 4.3, give them), its mudstones "blocky" (section 3), bedded flat; its joint
// spacing is not recorded, so the middle rating (a model choice).
import type { Vec3 } from '@margoengine/core';
import type {
  Detonation,
  DetonationDustfall,
  DetonationRock,
  DetonationSound,
  RockMass,
} from '@margoengine/physics/detonation';
import { FAULD_STORE } from './fauld-dig.js';
import { FAULD_FINES, FAULD_SAND } from './fauld-grains.js';

export { FAULD_FINES, FAULD_SAND } from './fauld-grains.js';

/** The store's rock for its ejecta's sizes: unweathered Mercia Mudstone (BGS RR/01/02, Table 4.3 and section 3). */
export const FAULD_ROCK: RockMass = Object.freeze({
  mass: 'blocky',
  jointSpacing: 'intermediate',
  jointOrientation: 'horizontal',
  density: 2480,
  modulus: 250e6,
});

/** The film's cameras on their tripods: a 10 kg cine camera on a fluid head (the engine's `TRIPOD_CAMERA`). */
export const FAULD_CAMERA = Object.freeze({ mass: 10, area: 0.05, frequency: 8, damping: 0.05 });

/** The film's microphone: 632 Pa (150 dB SPL) at full scale (the engine's `STUDIO_MICROPHONE`). */
export const FAULD_MICROPHONE = Object.freeze({ fullScale: 632 });

/** A recording for the film's audio (`@margoengine/cutscene`'s `MixSound`). */
export type FauldSound = DetonationSound;

/** A release of the store: its film second, its place [x, z] m from the crater and its TNT equivalent, kg. */
export interface FauldExplosionBlast {
  readonly at: number;
  readonly at_: readonly [number, number];
  readonly tnt: number;
}

/** A piece of thrown rock. */
export type FauldRock = DetonationRock;

/** What the column lays on the ground. */
export type FauldDustfall = DetonationDustfall;

/** The explosion in the scene: the engine's detonation. */
export type FauldExplosionFlow = Detonation;

/**
 * Builds the store's explosion over the ground `height(x, z)` from its releases `blasts`, flying `pieces` pieces of rock
 * in all (default 600, shared by TNT), in a wind `wind` (m/s, default still) for the column.
 * @example
 * const boom = await fauldExplosion({ height: (x) => 90 - 0.02 * x, blasts: FAULD_BLASTS });
 * boom.seek(60);
 * boom.column()[0].top; // the column's top a minute after the first release, m
 */
export async function fauldExplosion({
  height,
  blasts,
  pieces = 600,
  wind = [0, 0, 0],
  dust = false,
}: {
  readonly height: (x: number, z: number) => number;
  readonly blasts: readonly FauldExplosionBlast[];
  readonly pieces?: number;
  readonly wind?: Vec3;
  /**
   * Carry the crater's lofted sand ({@link FAULD_SAND}, or with 'fines' the silt {@link FAULD_FINES}) up the column and
   * down onto the bed. Default false (it is the slowest part: a 240 Hz solver).
   */
  readonly dust?: boolean | 'sand' | 'fines';
}): Promise<FauldExplosionFlow> {
  // The physics loads with the explosion, so a scene without it pays nothing for it.
  const { CRATER_GROUNDS, detonation } = await import('@margoengine/physics/detonation');
  return detonation({
    height,
    charges: blasts.map((b) => ({ time: b.at, at: b.at_, tnt: b.tnt })),
    depth: FAULD_STORE.depth,
    ground: CRATER_GROUNDS[FAULD_STORE.ground],
    rock: 'limestone',
    rockMass: FAULD_ROCK,
    pieces,
    wind,
    ...(dust ? { dust: dust === 'fines' ? FAULD_FINES : FAULD_SAND } : {}),
    // The solvers keep the ids they had in the scene (fauldStore, fauldBlast, fauldColumn, fauldSand).
    name: 'fauld',
  });
}
