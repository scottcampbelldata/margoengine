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
import type { CraterEvent, CratersEvent, SlideEvent, StrataLayer } from '@margoengine/terrain/ground-change';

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
 * underground, the Tutbury Gypsum among them ("gypsum-stone and mudstone", BGS Lexicon of Named Rock Units, TUT). The
 * green-grey comes as "small patches, streaks and occasional bands" in the red, and the gypsum at outcrop "in nodules,
 * nodular bands and veins", the nodules "commonly about 30 cm across" (BGS Earthwise, "Mercia Mudstone Group,
 * Permo-Triassic, Bristol and Gloucester region", after G. W. Green 1992, read). So the gypsum bed is the red mudstone
 * spotted with pale gypsum nodules, a pale band rather than a white line. The layers' depths, the colours (the nodules' a
 * stained pale grey-pink), the nodules' share (0.3) and the wanders are a model choice: no measured section of the Fauld workings was found in
 * open sources.
 */
export const FAULD_STRATA: readonly StrataLayer[] = Object.freeze([
  // The cover's base: soil and till over the beds, following the ground, its thickness steady.
  { depth: 1.5, color: [0.36, 0.2, 0.14], wander: 0.4 },
  // The green-grey band and its base wander 4 m, so the 1 m band pinches out into lenses and streaks.
  { depth: 12, color: [0.3, 0.31, 0.27], wander: 4 },
  { depth: 13, color: [0.36, 0.2, 0.14], wander: 4 },
  // Gypsum nodules in the red mudstone, iron-stained and smeared with the wet mud of the cut: pale, not white.
  { depth: 28, color: [0.36, 0.2, 0.14], nodules: { color: [0.52, 0.45, 0.4], share: 0.3 } },
  { depth: 34, color: [0.36, 0.2, 0.14] },
] as const);

/**
 * How the Fauld beds lie (GroundChange's `bedDip`, `bedToward`, `bedWander` and `noduleSize`): a gentle dip to the
 * south (the Mercia Mudstones' "gentle southerly-inclined dip slopes" north of Fauld, J. I. Chisholm, T. J. Charsley and
 * N. Aitkenhead, "Geology of the country around Ashbourne and Cheadle", Mem. Br. Geol. Surv. sheet 124, 1988, read:
 * no angle given, 2 degrees a model choice), each bed's top wandering 2 m along a face (the green-grey band's 4 m,
 * FAULD_STRATA), and the gypsum's nodules about 30 cm across (BGS, as FAULD_STRATA). The soil and till over the beds
 * follow the ground. Their datum is the crater's centre.
 */
export const FAULD_BEDS = Object.freeze({ bedDip: 2, bedToward: 0, bedWander: 2, noduleSize: 0.3 });

/** Slumps round the crater's walls (a model choice: the scallops of the rim the 1944 photographs show). */
const FAULD_SLUMPS = 6;

/**
 * The slumps' scars on the crater's walls, as terrain `slide` events: the fresh crater's walls failed at once in the
 * wet mudstone and the bowl widened from the fresh radius (the lip's crest over 1.25, DNA-EM-1 as `craterSize` takes
 * it) to its slumped one (CRATER_GROUNDS.wetSoftRock's `slump`). Six slumps break that ring: each crowned at the rim,
 * twice the ring's width across and along, a quarter of it deep, its lobe running out to the floor's edge, bulked as
 * the ground (1.09). The count, the sizes and the places (seeded round the rim) are a model choice.
 */
export function fauldSlumps(dig: FauldDig): SlideEvent[] {
  const c = dig.event.center,
    R = dig.radius,
    ring = Math.max(0, R - dig.lip / 1.25),
    start = (dig.event.start ?? 0) + (dig.event.duration ?? 0);
  if (!(ring > 0)) return [];
  return Array.from({ length: FAULD_SLUMPS }, (_, k) => {
    // Seeded round the rim: equal sectors, each slump somewhere in its own (a fixed hash, not a random stream).
    const jitter = (((Math.sin((k + 1) * 12.9898) * 43758.5453) % 1) + 1) % 1,
      angle = (2 * Math.PI * (k + 0.2 + 0.6 * jitter)) / FAULD_SLUMPS,
      dx = Math.cos(angle),
      dz = Math.sin(angle);
    return {
      kind: 'slide' as const,
      from: [c[0] + R * dx, c[1] + R * dz] as [number, number],
      to: [c[0] + 0.35 * R * dx, c[1] + 0.35 * R * dz] as [number, number],
      width: 2 * ring,
      length: 2 * ring,
      depth: ring / 4,
      bulking: 1.09,
      start,
      seed: 1944 + k,
    };
  });
}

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
 * The blast over the ground round Fauld (FIRE-04's `groundLoad`, open field): the two releases (FAULD_BLASTS), each at
 * its place and time in the store FAULD_STORE.depth m down, blasting the air with Ford et al.'s airborne share of its
 * energy (`airborneFraction` of its scaled depth), on `grid` over the ground `height(x, z)`. GROUND_LOAD_WORDS numbers a
 * cell: peak overpressure, peak dynamic pressure, its impulse, arrival and duration.
 */
export async function fauldGroundLoad(
  height: (x: number, z: number) => number,
  grid: {
    readonly origin: readonly [number, number];
    readonly cell: number;
    readonly columns: number;
    readonly rows: number;
  },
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
export const FAULD_LOAD_GRID = Object.freeze({
  origin: Object.freeze([-1500, -1500] as const),
  cell: 25,
  columns: 120,
  rows: 120,
});

/**
 * What the 1944 blast did to each Fauld tree (`@margoengine/biomes` `blastFate` on {@link fauldGroundLoad}'s peak dynamic
 * pressure, bilinear between cell centres, 0 off the grid): oak by its stem breaking, ash by its root plate or its stem,
 * whichever first; every other species stands (no open strength data, docs/limits.md). A felled tree falls `toward` the
 * way the strongest wave's wind blew over it (radians from +X toward +Z), away from its charge. Species ids name the
 * plant, a biome prefix (`farm-wood/oak`) and a hedgerow one (`hedge-ash`) allowed. The result is a biomes view's
 * `setBlastFate`.
 */
export async function fauldTreeFate(
  height: (x: number, z: number) => number,
  grid: {
    readonly origin: readonly [number, number];
    readonly cell: number;
    readonly columns: number;
    readonly rows: number;
  } = FAULD_LOAD_GRID,
): Promise<
  (
    x: number,
    z: number,
    species: string,
    scale: number,
  ) => {
    fate: 'standing' | 'broken' | 'uprooted';
    toward: number;
    dbh: number;
    settle?: { height: number; dbh: number; mor: number; impulse: number };
  }
> {
  const [load, { BLAST_TREES, blastFate, criticalBlast }, { GROUND_LOAD_WORDS }, { excessImpulse }] = await Promise.all(
      [
        fauldGroundLoad(height, grid),
        import('@margoengine/biomes/view'),
        import('@margoengine/physics/explosive'),
        import('@margoengine/biomes/felled'),
      ],
    ),
    { origin, cell, columns, rows } = grid,
    // Word w of the field at (x, z), bilinear between cell centres, 0 off the grid.
    at = (x: number, z: number, w: number): number => {
      const fx = Math.min(columns - 1, Math.max(0, (x - origin[0]) / cell - 0.5)),
        fz = Math.min(rows - 1, Math.max(0, (z - origin[1]) / cell - 0.5));
      if (x < origin[0] || z < origin[1] || x > origin[0] + columns * cell || z > origin[1] + rows * cell) return 0;
      const c = Math.min(Math.max(0, columns - 2), Math.floor(fx)),
        r = Math.min(Math.max(0, rows - 2), Math.floor(fz)),
        c1 = Math.min(columns - 1, c + 1),
        r1 = Math.min(rows - 1, r + 1),
        tx = fx - c,
        tz = fz - r,
        q = (i: number, j: number) => load[(i + j * columns) * GROUND_LOAD_WORDS + w]!;
      return (q(c, r) * (1 - tx) + q(c1, r) * tx) * (1 - tz) + (q(c, r1) * (1 - tx) + q(c1, r1) * tx) * tz;
    };
  return (x, z, species, scale) => {
    const id = species.slice(species.lastIndexOf('/') + 1),
      tree = /(^|-)oak$/.test(id) ? BLAST_TREES.oak : /(^|-)ash$/.test(id) ? BLAST_TREES.ash : undefined;
    // It falls the way the strongest wave's wind blew there, away from its charge (the field's words 5 and 6).
    const fate = blastFate(tree, at(x, z, 1), scale);
    return {
      fate,
      toward: Math.atan2(at(x, z, 6), at(x, z, 5)),
      // The tree's stem diameter, m (its species' reference at its scale; 0 for a species with no data).
      dbh: tree ? tree.dbh * scale : 0,
      // A felled tree's fall through the physics: its size at its scale, its wood, and the drag it did not resist.
      ...(tree && fate !== 'standing'
        ? {
            settle: {
              height: tree.height * scale,
              dbh: tree.dbh * scale,
              mor: tree.mor,
              impulse: excessImpulse(at(x, z, 2), at(x, z, 1), criticalBlast(tree, scale).pressure),
            },
          }
        : {}),
    };
  };
}

/**
 * Bytes a baked felled tree takes (`FAULD_FELLED`, little endian): its foot's offset from where it stood along x and z
 * (int16 cm, to 327 m), its height (uint16 cm, to 655 m), and its turn (four int16 over 32,767).
 */
export const FELLED_RECORD = 14;

/**
 * The baked felled trees (`FAULD_FELLED`, tools/shot/fauld-felled.mjs) as `BiomeView.setBlastFate`'s `settle.baked`: each
 * record's key and its stem foot and turn.
 */
export function fauldFelledPoses(data: { readonly keys: string; readonly poses: string }): {
  key: string;
  position: [number, number, number];
  rotation: [number, number, number, number];
}[] {
  if (!data.keys) return [];
  const keys = data.keys.split(';'),
    bytes = Uint8Array.from(atob(data.poses), (c) => c.charCodeAt(0)),
    view = new DataView(bytes.buffer);
  if (bytes.length !== keys.length * FELLED_RECORD)
    throw new RangeError(`FAULD_FELLED: ${FELLED_RECORD} bytes a key; bake it again.`);
  return keys.map((key, i) => {
    const o = i * FELLED_RECORD,
      [x, z] = key.split(',').map(Number) as [number, number];
    return {
      key,
      // The foot: its offset from where it stood and its height, cm.
      position: [
        x + view.getInt16(o, true) / 100,
        view.getUint16(o + 4, true) / 100,
        z + view.getInt16(o + 2, true) / 100,
      ],
      rotation: [0, 1, 2, 3].map((k) => view.getInt16(o + 6 + 2 * k, true) / 32767) as [number, number, number, number],
    };
  });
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
  } = await import('@margoengine/physics/crater');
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
