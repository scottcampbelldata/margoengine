// The Fauld crater opening on film time, sized by physics: the scene's two releases (./fauld-blast.ts, FAULD_BLASTS)
// as one charge in the bomb store, about 35 m down in the gypsum-bearing mudstone (A. Fielder and G. Guest 1968 and
// P. Waltham 2001, as the crater test cites them), dug by Holsapple and Housen's explosion scaling for soft rock
// (`craterSize` of @margoengine/physics/crater, EARTH-06). Its apparent radius and depth, the time it takes to form, the
// share of the bowl thrown out (bulked) and the ejecta's launch speed at the rim set the terrain's crater event
// (`GroundChange` of @margoengine/terrain/ground-change: the heave dome, then the bowl, lip and ejecta blanket) and the
// thrown earth's and gypsum's launch (`Debris` of @margoengine/vfx/debris).
import type { CraterEvent } from '@margoengine/terrain/ground-change';

/** The bomb store's depth below the ground, m, and the ground it lay in (waterlogged Mercia Mudstone: wet soft rock, whose walls slump). */
export const FAULD_STORE = Object.freeze({ depth: 35, ground: 'wetSoftRock' as const });

/** The crater a set of releases digs, as the terrain's event and the ejecta's launch. */
export interface FauldDig {
  /** The terrain's crater event (`GroundChange`), centred on the releases' energy-weighted centre. */
  readonly event: CraterEvent;
  /** The ejecta's launch speed at the rim, m/s: the crater law's `launch` sqrt(g R). */
  readonly launch: number;
  /** The apparent crater's radius and depth, m, and its volume, m^3. */
  readonly radius: number;
  readonly depth: number;
  readonly volume: number;
  /** The lip's crest radius, m: where the crater is measured across its rim. */
  readonly lip: number;
}

/**
 * The crater the releases dig: one charge of their summed TNT (kg) at their energy-weighted centre, starting with the
 * first. Loads the physics crater entry on first use.
 * @example
 * const dig = await fauldDig(FAULD_BLASTS);
 * GroundChange.attach(engine, view.terrain, { events: [dig.event] });
 */
export async function fauldDig(
  releases: readonly { readonly at: number; readonly at_: readonly [number, number]; readonly tnt: number }[],
  gravity = 9.80665,
): Promise<FauldDig> {
  if (!(releases.length > 0 && releases.every((r) => r.tnt > 0 && r.at >= 0)))
    throw new RangeError(
      'fauld dig: pass one or more releases, each with TNT above 0 kg and a film time of 0 or more.',
    );
  const { craterSize, CRATER_GROUNDS } = await import('@margoengine/physics/crater');
  const ground = CRATER_GROUNDS[FAULD_STORE.ground],
    tnt = releases.reduce((s, r) => s + r.tnt, 0),
    centre: [number, number] = [
      releases.reduce((s, r) => s + r.at_[0] * r.tnt, 0) / tnt,
      releases.reduce((s, r) => s + r.at_[1] * r.tnt, 0) / tnt,
    ],
    size = craterSize(tnt * 4.184e6, FAULD_STORE.depth, ground, gravity),
    // What lands beyond the rim over the bowl's volume: the share thrown out, bulked as it falls.
    ejecta = (ground.ejected ?? 0.6) * (ground.bulking ?? 1);
  return Object.freeze({
    event: Object.freeze({
      kind: 'crater',
      center: centre,
      start: Math.min(...releases.map((r) => r.at)),
      duration: size.formation,
      radius: size.radius,
      depth: size.depth,
      ejecta,
      seed: 1944,
    }) as CraterEvent,
    launch: (ground.launch ?? 0.78) * Math.sqrt(gravity * size.radius),
    radius: size.radius,
    depth: size.depth,
    volume: size.volume,
    lip: size.lip,
  });
}
