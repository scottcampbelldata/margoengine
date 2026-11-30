// The Fauld crater opening on film time, sized by physics: the scene's two releases (./fauld-blast.ts, FAULD_BLASTS)
// as one charge in the bomb store, about 35 m down in the gypsum-bearing mudstone (A. Fielder and G. Guest 1968 and
// P. Waltham 2001, as the crater test cites them), dug by Holsapple and Housen's explosion scaling for soft rock
// (`craterSize` of @margoengine/physics/crater, EARTH-06). Its apparent radius and depth, the time it takes to form, the
// share of the bowl thrown out (bulked) and the ejecta's launch speed at the rim set the terrain's crater event
// (`GroundChange` of @margoengine/terrain/ground-change: the heave dome, then the bowl, lip and ejecta blanket) and the
// thrown earth's and gypsum's launch (`Debris` of @margoengine/vfx/debris). Given the ground, the crater's blocks fly
// too (EARTH-06's `ejectaBlocks`: Lee et al.'s largest, Gault, Shoemaker and Moore's sizes, the point-source launch, and
// of them the coherent missiles Sedan's secondaries fit, within its reach), land on it (`blockLanding`) and dig the
// secondary craters (`lowSpeedCrater` into wet clay, Uehara et al.'s low-speed law). Fielder and Guest counted a few
// thousand round Fauld, many dug by live bombs thrown out, which no model here makes; the missiles dig about a hundred
// over 5 m. The blanket's rays follow the mass every fragment landed with.
import type { SpoilField } from '@margoengine/physics/crater';
import type { CraterEvent, CratersEvent } from '@margoengine/terrain/ground-change';

/**
 * The two releases: 3,700 tonnes of bombs, a share of it high explosive, given as 4,000 t of TNT equivalent split
 * 55 / 45 between two explosions 1.6 s apart (a model choice from the two shocks the witnesses heard), the second
 * 95 m east of the first along the crater's long axis.
 */
export const FAULD_BLASTS = Object.freeze([
  { at: 0, at_: [-40, 10] as const, tnt: 2.2e6 },
  { at: 1.6, at_: [55, -15] as const, tnt: 1.8e6 },
]);

/**
 * The surface wind at 11:11 on 27 November 1944, from the Met Office Daily Weather Reports (Air Ministry, London, Nos. 30,321
 * and 30,322, the observations of 27 November at 06h and 12h GMT, read from the scans in the Met Office digital archive;
 * 11:11 local was 10:11 GMT under the winter's British Summer Time). A ridge of high pressure was crossing the Midlands and
 * the night's northerly was dying: Honiley NNW force 2 at 06h and N 1 at 12h, Cranfield NW 2 then N 2, Cranwell NNW 2 then
 * WNW 2, and Ashbourne, 19 km north of Fauld on its hill, WSW 1 then calm. Taken between them for 10:11: from 345 degrees
 * (north by west), 1.5 m/s (force 1 to 2), so the column drifts slowly south-south-east. `toward` is in the scene's
 * convention, 0 toward +Z (south) and 90 toward +X (east): 180 - 165 = 15.
 */
export const FAULD_WIND = Object.freeze({ speed: 1.5, from: 345, toward: 15 });

/** The bomb store's depth below the ground, m, and the ground it lay in (waterlogged Mercia Mudstone: wet soft rock, whose walls slump). */
export const FAULD_STORE = Object.freeze({ depth: 35, ground: 'wetSoftRock' as const });

/**
 * The ground the store lay in, top down, as a crater's cut faces show it (GroundChange's `strata`): each layer's top, m
 * below the 1944 surface, and its colour, linear RGB. Under the soil and till (to 1.5 m) the red-brown Mercia Mudstone,
 * with a band of its green-grey mudstone, then the gypsum beds the mine worked, the store about 35 m down in them
 * (Waltham 2001; Fielder and Guest 1968), and red-brown mudstone under them. The British Geological Survey describes
 * the group as "mainly red and, less commonly, green and grey mudstone and siltstone" with gypsum seams mined
 * underground, the Tutbury Gypsum among them ("gypsum-stone and mudstone", BGS Lexicon). The layers' depths and the
 * colours are a model choice: no measured section of the Fauld workings was found in open sources.
 */
export const FAULD_STRATA: readonly { readonly depth: number; readonly color: readonly [number, number, number] }[] =
  Object.freeze([
    { depth: 1.5, color: [0.36, 0.2, 0.14] },
    { depth: 12, color: [0.3, 0.31, 0.27] },
    { depth: 13, color: [0.36, 0.2, 0.14] },
    { depth: 28, color: [0.78, 0.76, 0.72] },
    { depth: 34, color: [0.36, 0.2, 0.14] },
  ] as const);

/**
 * Whether the thrown block `index` (of the blast's rock, or of fauldDig's landed blocks) is the store's white gypsum: one in
 * five, the rest the red-brown mudstone of the beds round it (a model choice: the gypsum's share of the thrown rock was not
 * measured).
 */
export const fauldGypsum = (index: number): boolean => index % 5 === 0;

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
  /** The secondary craters the blocks dig, as one terrain event (with the ground given; else null). */
  readonly secondaries: CratersEvent | null;
  /** How many blocks were thrown (with the ground given; else 0). */
  readonly blocks: number;
  /** Where each block came to rest: [x, z], the ground's height there and its size, m (with the ground given; else empty). */
  readonly landed: readonly {
    readonly at: readonly [number, number];
    readonly height: number;
    readonly diameter: number;
  }[];
  /**
   * The broken ejecta's spoil on a grid round the crater (EARTH-06's `ejectaSpoil`: the fragments from 0.25 m up that
   * no missile took, landed on the ground), with the ground given; else null. Draw it with `drawSpoil` of
   * @margoengine/vfx/debris.
   */
  readonly spoil: SpoilField | null;
}

/** Options for {@link fauldDig}. */
export interface FauldDigOptions {
  /** The ground's height at (x, z), m: given, the blocks fly and land on it and dig the secondaries. */
  readonly height?: (x: number, z: number) => number;
  /** The smallest fragment counted into the blanket's rays, m. Default 2. The missiles count from 0.25 m. */
  readonly smallest?: number;
}

/** Sectors the blanket's rays are counted in. */
const RAY_SECTORS = 32;
/** The smallest secondary kept as ground, its bowl radius in m (a smaller one falls between the terrain's texels). */
const SMALLEST_PIT = 0.75;

/**
 * The crater the releases dig: one charge of their summed TNT (kg) at their energy-weighted centre, starting with the
 * first. Loads the physics crater entry on first use.
 * @example
 * const dig = await fauldDig(FAULD_BLASTS);
 * GroundChange.attach(engine, view.terrain, { events: [dig.event] });
 */
/**
 * The blast over the ground round Fauld (FIRE-04's `groundLoad`, open field): the two releases (FAULD_BLASTS), each at
 * its place and time in the store FAULD_STORE.depth m down, blasting the air with Ford et al.'s airborne share of its
 * energy (`airborneFraction` of its scaled depth), on `grid` over the ground `height(x, z)`. GROUND_LOAD_WORDS numbers a
 * cell: peak overpressure, peak dynamic pressure, its impulse, arrival and duration.
 */
export async function fauldGroundLoad(
  height: (x: number, z: number) => number,
  grid: { readonly origin: readonly [number, number]; readonly cell: number; readonly columns: number; readonly rows: number },
): Promise<Float64Array> {
  const { airborneFraction, groundLoad, scaledDepth } = await import('@margoengine/physics/explosive');
  return groundLoad(
    FAULD_BLASTS.map((b) => {
      const energy = b.tnt * 4.184e6,
        air = energy * airborneFraction(scaledDepth(FAULD_STORE.depth, energy));
      return {
        position: [b.at_[0], height(b.at_[0], b.at_[1]) - FAULD_STORE.depth, b.at_[1]] as const,
        time: b.at,
        air,
        ground: energy - air,
      };
    }),
    grid,
    height,
  );
}

/** The cells the Fauld ground load is gathered on by default: 3 km square round the dump, 25 m cells. */
export const FAULD_LOAD_GRID = Object.freeze({ origin: Object.freeze([-1500, -1500] as const), cell: 25, columns: 120, rows: 120 });

/**
 * What the 1944 blast did to each Fauld tree (`@margoengine/biomes` `blastFate` on {@link fauldGroundLoad}'s peak dynamic
 * pressure, bilinear between cell centres, 0 off the grid): oak by its stem breaking, ash by its root plate or its stem,
 * whichever first; every other species stands (no open strength data, docs/limits.md). Species ids name the plant, a
 * biome prefix (`farm-wood/oak`) and a hedgerow one (`hedge-ash`) allowed. The result is a biomes view's `setBlastFate`.
 */
export async function fauldTreeFate(
  height: (x: number, z: number) => number,
  grid: { readonly origin: readonly [number, number]; readonly cell: number; readonly columns: number; readonly rows: number } = FAULD_LOAD_GRID,
): Promise<(x: number, z: number, species: string, scale: number) => 'standing' | 'broken' | 'uprooted'> {
  const [load, { BLAST_TREES, blastFate }, { GROUND_LOAD_WORDS }] = await Promise.all([
      fauldGroundLoad(height, grid),
      import('@margoengine/biomes/view'),
      import('@margoengine/physics/explosive'),
    ]),
    { origin, cell, columns, rows } = grid,
    dynamic = (x: number, z: number): number => {
      const fx = Math.min(columns - 1, Math.max(0, (x - origin[0]) / cell - 0.5)),
        fz = Math.min(rows - 1, Math.max(0, (z - origin[1]) / cell - 0.5));
      if (x < origin[0] || z < origin[1] || x > origin[0] + columns * cell || z > origin[1] + rows * cell) return 0;
      const c = Math.min(Math.max(0, columns - 2), Math.floor(fx)),
        r = Math.min(Math.max(0, rows - 2), Math.floor(fz)),
        c1 = Math.min(columns - 1, c + 1),
        r1 = Math.min(rows - 1, r + 1),
        tx = fx - c,
        tz = fz - r,
        q = (i: number, j: number) => load[(i + j * columns) * GROUND_LOAD_WORDS + 1]!;
      return (q(c, r) * (1 - tx) + q(c1, r) * tx) * (1 - tz) + (q(c, r1) * (1 - tx) + q(c1, r1) * tx) * tz;
    };
  return (x, z, species, scale) => {
    const id = species.slice(species.lastIndexOf('/') + 1),
      tree = /(^|-)oak$/.test(id) ? BLAST_TREES.oak : /(^|-)ash$/.test(id) ? BLAST_TREES.ash : undefined;
    return blastFate(tree, dynamic(x, z), scale);
  };
}

export async function fauldDig(
  releases: readonly { readonly at: number; readonly at_: readonly [number, number]; readonly tnt: number }[],
  gravity = 9.80665,
  options: FauldDigOptions = {},
): Promise<FauldDig> {
  if (!(releases.length > 0 && releases.every((r) => r.tnt > 0 && r.at >= 0)))
    throw new RangeError(
      'fauld dig: pass one or more releases, each with TNT above 0 kg and a film time of 0 or more.',
    );
  const {
    craterSize,
    CRATER_GROUNDS,
    EJECTA_LAUNCH,
    ejectaBlocks,
    ejectaSpoil,
    blockLanding,
    lowSpeedCrater,
    LOW_SPEED_GROUNDS,
  } =
    await import('@margoengine/physics/crater');
  const ground = CRATER_GROUNDS[FAULD_STORE.ground],
    tnt = releases.reduce((s, r) => s + r.tnt, 0),
    centre: [number, number] = [
      releases.reduce((s, r) => s + r.at_[0] * r.tnt, 0) / tnt,
      releases.reduce((s, r) => s + r.at_[1] * r.tnt, 0) / tnt,
    ],
    size = craterSize(tnt * 4.184e6, FAULD_STORE.depth, ground, gravity),
    // What lands beyond the rim over the bowl's volume: the share thrown out, bulked as it falls.
    ejecta = (ground.ejected ?? 0.6) * (ground.bulking ?? 1);
  const start = Math.min(...releases.map((r) => r.at));
  // The blocks leave as the dome vents (the crater event's default dome, 0.4 of the depth, at sqrt(2 H / g)), land on the
  // ground and dig their pits; the blanket's rays are the mass landed in each sector round the centre.
  let secondaries: CratersEvent | null = null,
    landed: FauldDig['landed'] = [],
    spoil: SpoilField | null = null,
    rays: number[] | undefined,
    thrown = 0;
  if (options.height) {
    const height = options.height,
      vent = start + Math.sqrt((2 * 0.4 * size.depth) / gravity),
      // Every fragment for the rays; the coherent missiles for the secondaries and the blocks left lying.
      fragments = ejectaBlocks(size, ground, {
        smallest: options.smallest ?? 2,
        seed: 1944,
        gravity,
        coherent: 1,
        coherentExponent: 0,
      }),
      blocks = ejectaBlocks(size, ground, { smallest: 0.25, seed: 1944, gravity }),
      mass = new Array<number>(RAY_SECTORS).fill(0),
      pits: CratersEvent['craters'][number][] = [],
      rest: { at: readonly [number, number]; height: number; diameter: number }[] = [];
    thrown = blocks.length;
    for (const fragment of fragments) {
      const land = blockLanding(fragment, centre, height, gravity),
        turn = Math.atan2(land.at[1] - centre[1], land.at[0] - centre[0]) / (2 * Math.PI);
      mass[((Math.round(turn * RAY_SECTORS) % RAY_SECTORS) + RAY_SECTORS) % RAY_SECTORS]! += fragment.mass;
    }
    for (const block of blocks) {
      const land = blockLanding(block, centre, height, gravity),
        pit = lowSpeedCrater(
          block.diameter,
          ground.density,
          land.speed,
          land.angle,
          LOW_SPEED_GROUNDS.wetClay,
          gravity,
        );
      rest.push({ at: land.at, height: land.height, diameter: block.diameter });
      if (pit.radius >= SMALLEST_PIT)
        pits.push({
          center: land.at,
          start: vent + land.time,
          radius: pit.radius,
          depth: pit.depth,
          duration: Math.max(pit.formation, 0.05),
        });
    }
    rays = mass;
    landed = rest;
    spoil = ejectaSpoil(size, ground, { smallest: 0.25, seed: 1944, gravity, centre, height });
    if (pits.length) secondaries = Object.freeze({ kind: 'craters', craters: pits, seed: 1944 }) as CratersEvent;
  }
  return Object.freeze({
    event: Object.freeze({
      kind: 'crater',
      center: centre,
      start,
      duration: size.formation,
      radius: size.radius,
      depth: size.depth,
      ejecta,
      seed: 1944,
      ...(rays ? { rays, pits: false, blocks: false } : {}),
    }) as CraterEvent,
    secondaries,
    blocks: thrown,
    landed,
    spoil,
    launch: (ground.launch ?? EJECTA_LAUNCH) * Math.sqrt(gravity * size.radius),
    radius: size.radius,
    depth: size.depth,
    volume: size.volume,
    lip: size.lip,
  });
}
