// The Edmund Fitzgerald film: the storm sea and the Fitzgerald's physics ride, shared by the page (main.js) and the
// ride baker (bake-ride.mjs), so the bake the baker files and the ride the page makes have one set of inputs and so
// one key (@margoengine/physics/ship-ride rideBakeKey). Engine packages are passed in, so Node and the browser each
// bring their own build.
import { FITZ, forward, hindcastAt, shipAngle, shipAt } from './course.js';

/** Seconds of ride before a shot starts: she rides the sea from her course and speed that long before frame 0. */
export const RUN_UP = 40;
/** The wave clock runs an hour ahead of film time, so a ride's run-up never reads before the clock's zero. */
export const SEA0 = 3600;
/** The film's frame rate. */
export const RATE = { num: 24, den: 1 };

/**
 * The storm sea at a UTC time: a short-crested JONSWAP sea (Hasselmann et al. 1973) of the hindcast's significant height
 * for that hour along her track (course.js HINDCAST: Hultquist, Dutter and Schwab 2006), with the period Toba's 3/2 law
 * gives for that height and wind, running the hindcast's way and spread about it by Donelan, Hamilton and Hui (1985), in
 * fresh water 200 m deep. The Water draws it and the ships ride it. At 0010 UTC (the night shots) that is 7.1 m and
 * about 10.6 s, running toward the east.
 */
export function lakeSea({ SpectralSea, jonswap, tobaPeriod }, when) {
  const { height, wind, toward: bearing } = hindcastAt(when),
    toward = forward(bearing);
  const spectrum = {
    frequencies: Float64Array.from({ length: 34 }, (_, i) => 0.04 * 25 ** (i / 33)),
    directions: Float64Array.from({ length: 24 }, (_, j) => (2 * Math.PI * j) / 24),
    energy: new Float64Array(34 * 24),
    depth: 200,
    density: 1000,
  };
  jonswap(
    { height, period: tobaPeriod(height, wind), direction: Math.atan2(toward[2], toward[0]), spread: 'donelan' },
    spectrum,
  );
  return new SpectralSea({ waves: spectrum, seed: 1975 });
}

/**
 * Her 21 hatch coamings in the ride's body frame (x forward of amidships, z to starboard, m), from the ship data
 * (channel-films Docs/fitzgerald-ship-data.md): H1, 21 hatches numbered from forward on 24 ft (7.315 m) centres; H3,
 * each cover 11 ft 7 in x 54 ft (3.53 m x 16.46 m), landing on the coaming 3 ft outboard of the 11 x 48 ft opening (M5),
 * so the coaming's plan is the cover's; M4, the coaming stands 24 in (0.61 m) over the spar deck. The covers are
 * closed (dogged) in the storm, so the coaming and cover stand as one block. Hatch 1's centre is read off the model
 * (its "Hatch 01" node's extent along the hull) and put in the body frame by the hull's origin.
 * @param {number} hatchOne Hatch 1's centre along the model's x (the bow is -x).
 * @param {[number, number, number]} origin The hull's origin in the model frame (readHull's `origin`).
 */
export function coamings(hatchOne, origin) {
  const first = -hatchOne + origin[0];
  return Array.from({ length: 21 }, (_, k) => {
    const x = first - 7.315 * k;
    return { x: [x - 3.53 / 2, x + 3.53 / 2], z: [-16.46 / 2, 16.46 / 2], height: 0.61 };
  });
}

/** Hatch 1's centre along a model's x: the middle of the "Hatch 01" node's vertices (loadGLTF primitives). */
export function hatchOneX(model) {
  let lo = Infinity,
    hi = -Infinity;
  for (const p of model.primitives) {
    if (!/^Hatch 01\b/.test(p.node.name ?? '')) continue;
    const s = p.stride ?? 20,
      m = p.node.matrix;
    for (let i = 0; i < p.vertices.length; i += s) {
      const x = m ? m[0] * p.vertices[i] + m[4] * p.vertices[i + 1] + m[8] * p.vertices[i + 2] + m[12] : p.vertices[i];
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
  }
  if (!(hi >= lo)) throw new Error('The Fitzgerald model has no "Hatch 01" node to place the coamings by.');
  return (lo + hi) / 2;
}

/**
 * The model's parts the ride reads her hull from: the plan-faired steel shell alone. Read from every part, her bow
 * steering pole and ensign staff set the hull's length (227.8 m, not her 222.2) and origin, her hatch covers and
 * fittings its breadths, and every cosmetic re-export of a fitting (anchors, lettering, a flag) changed the ride's key
 * and threw away its bakes (KB-RIDE-FITTINGKEY1). The shell is her whole displacement body, keel to spar deck.
 */
export const HULL_PARTS = /^Hull 301\b/;

/**
 * The ride of a shot: the Fitzgerald read off her model at her 8.2 m draught, on her course at her speed from RUN_UP
 * seconds before the shot, on the storm sea, with her coamings on deck for the green water.
 * @param {{ Physics: any, readHull: Function }} engine
 */
export function rideOptions({ Physics, readHull }, { sea, model, shot }) {
  const start = shot.start - RUN_UP,
    at = shipAt(FITZ, start),
    hull = readHull(model, { forward: [-1, 0, 0], draft: FITZ.hull.draft, parts: HULL_PARTS });
  return {
    physics: new Physics(null, { fixedTimestep: 1 / 60 }),
    sea,
    ships: [
      {
        model,
        forward: [-1, 0, 0],
        draft: FITZ.hull.draft,
        parts: HULL_PARTS,
        heading: shipAngle(FITZ.heading),
        speed: FITZ.speed,
        position: [at[0], at[2]],
        hull: { deck: { coamings: coamings(hatchOneX(model), hull.origin) } },
      },
    ],
    start,
    seaOffset: SEA0,
  };
}

/** The bake settings of a shot: every film frame from its ride's start to just past its end, with the deck water. */
export const bakeOptions = (shot) => ({ rate: RATE, frames: Math.ceil((shot.length + RUN_UP) * 24) + 2, deck: true });

/** Where a shot's bake is filed in the asset library, by its key. */
export const bakePath = (key) => `edmund-fitzgerald/bakes/ride-${key}.mrb`;

/**
 * A baked ride's ship for `@margoengine/water/ships` ShipWakes on the sea's own clock (`clock: 'surface'`): the wakes
 * read the wave clock, film time plus SEA0, and the bake is written on film time, so her path and heading are read
 * SEA0 back (KB-FITZ-WAKECLOCK1). Her heading is the ride's, not her track's: in a gale she crabs off her course over
 * the ground, and the wake's hull outline and waterline foam follow her hull (KB-WATER-WAKECRAB1).
 * @param {object} hull The ship's hull (course.js FITZ.hull).
 * @param {{ path(index: number): (t: number) => number[], hullAt(index: number, t: number): { heading: number } }} bake
 */
export function wakeShip(hull, bake) {
  const track = bake.path(0);
  return { hull, path: (t) => track(t - SEA0), heading: (t) => bake.hullAt(0, t - SEA0).heading };
}
