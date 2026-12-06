// The Edmund Fitzgerald film, storm lake place: the course, the ships and the cold open's shots (fz001 to fz008 of
// channel-films Docs/fitzgerald-shot-list.csv). Plain numbers and the sky's compass functions only (no GPU): the page
// (main.js) and the shot file writer (shots.mjs) both read it, so a camera key and the ship it frames come from one place.
//
// World frame: metres, Y up, +X east, -Z north, +Z south: the right-handed frame of @margoengine/sky/astro's sun and
// moon directions. The compass conversions are @margoengine/sky/sun's: a compass heading h (from north, clockwise)
// points along compassDirection(h), [sin h, 0, -cos h], her starboard side along compassRight(h), and the engine's ship
// angle (ShipRide and Floater `heading`, 0 toward +Z, 90 toward +X, measured from south) is compassToAzimuth(h), 180 - h.
// Until round 14 this file took +Z as north, a mirrored frame: the sun stood in the wrong quarter, the seas came at her
// port side, and every camera placed "to starboard" filmed her port side and its red sidelight (KB-FITZ-HANDED1).
// Film time T is the shot list's start_s plus the time into the shot.

import { compassDirection, compassRight, compassToAzimuth } from '@margoengine/sky/sun';

/** The night of 10 November 1975 off Whitefish Bay (about 47.0 N, 85.1 W), in UTC. */
export const PLACE = { latitude: 47.0, longitude: -85.1 };
export const STATES = {
  // About 4:55 pm EST, the sun 2 degrees up in the WSW behind the overcast: the last grey light of the storm day.
  dusk: { date: '1975-11-10T21:55:00Z', snow: 0.75, visibility: 1800 },
  // About 7:10 pm EST, the time of the sinking: the sun 20 degrees down, a half moon behind the overcast.
  night: { date: '1975-11-11T00:10:00Z', snow: 0.55, visibility: 2600 },
};

// The storm: NW gale of about 50 knots (the Anderson logged NW 43 to 52 knots that afternoon; NWS Marquette, "The
// Edmund Fitzgerald Storm"), over a fetch of about 300 km of open lake from the NW shore. `speed` drives the blowing
// snow, the bow spray and the fog's drift; the sea and the spray off its crests follow HINDCAST below.
export const WIND = { speed: 24, fetch: 300000, toward: 135 };

// The sea along her track by the hour, from the published hindcast: T. R. Hultquist, M. R. Dutter and D. J. Schwab,
// "Reexamination of the 9-10 November 1975 'Edmund Fitzgerald' storm using today's technology", Bull. Amer. Meteor.
// Soc. 87(5), 607-622, 2006 (NOAA NWS and GLERL; https://www.glerl.noaa.gov/pubs/fulltext/2006/20060016.pdf), the
// GLERL-Donelan wave model driven by RAMS winds, read in southeast Lake Superior where she ran (pp. 616-617):
//   1800 UTC 10 Nov: waves building, approaching 4 m; northwest winds 25 to 30 kt (12.5 to 15 m/s) near the ships.
//   2100 UTC: approaching 6 m; northwest cores over 45 kt (22.5 m/s) spreading into the area she was heading for.
//   0000 UTC 11 Nov: over 7 m, waves running essentially west to east; the model's wind at the Anderson about 47 kt
//   (23.5 m/s; she logged northwest 50 kt).
//   0100 UTC: over 7.5 m (7.8 m the most in the raw output); no wind given at the ships for this hour.
// `height` is the significant wave height (m), `wind` the 10 m wind (m/s), `toward` the compass bearing the waves run
// toward. Each figure is the paper's bound ("approaching", "over"), not a value raised for a look. The paper gives no
// period: the sea's period is Toba's 3/2 law for that height and wind (@margoengine/physics/waves tobaPeriod). Between
// hours the values run linearly; past the last hour the last holds.
export const HINDCAST = [
  { at: '1975-11-10T18:00:00Z', height: 4.0, wind: 13.75, toward: 135 },
  { at: '1975-11-10T21:00:00Z', height: 6.0, wind: 22.5, toward: 135 },
  { at: '1975-11-11T00:00:00Z', height: 7.0, wind: 23.5, toward: 90 },
  { at: '1975-11-11T01:00:00Z', height: 7.5, wind: 23.5, toward: 90 },
];
/** The hindcast's sea at a UTC time (ISO string or Date): {height, wind, toward}, linear between its hours. */
export function hindcastAt(when) {
  const t = +new Date(when),
    rows = HINDCAST.map((r) => ({ ...r, t: +new Date(r.at) }));
  if (t <= rows[0].t) return { height: rows[0].height, wind: rows[0].wind, toward: rows[0].toward };
  for (let i = 1; i < rows.length; i++)
    if (t <= rows[i].t) {
      const a = rows[i - 1],
        b = rows[i],
        u = (t - a.t) / (b.t - a.t),
        mix = (k) => a[k] + (b[k] - a[k]) * u;
      return { height: mix('height'), wind: mix('wind'), toward: mix('toward') };
    }
  const z = rows[rows.length - 1];
  return { height: z.height, wind: z.wind, toward: z.toward };
}

/** SS Edmund Fitzgerald, 1975 as built and loaded: 729 ft long, 75 ft beam, about 27 ft draft with taconite. */
export const FITZ = {
  hull: { length: 222, beam: 22.9, draft: 8.2, entrance: 30 },
  heading: 141, // down the lake toward Whitefish Point, the seas on her starboard quarter
  speed: 6.2, // about 12 knots through the water
  start: [0, 0, 0],
};
/** The Arthur M. Anderson standing in, lights only (her model comes later): 767 ft, same course, astern. */
export const ANDERSON = {
  hull: { length: 234, beam: 21.9, draft: 8.0, entrance: 32 },
  heading: 141,
  speed: 6.2,
  // About 6 km astern and a little to starboard. The record has her 10 to 17 miles back by the evening; the cold open
  // keeps her closer so fz005's 85 mm frame can hold the Fitzgerald's stern lights. A choice for Scott.
  astern: 6000,
  starboard: 400,
};

/** The unit vector of a compass heading, degrees from north clockwise. */
export const forward = compassDirection;
/** Her right hand looking along a compass heading: a quarter turn clockwise, forward x up in a right-handed frame. */
export const starboard = compassRight;
/** A compass heading as the engine's ship angle (ShipRide, Floater: 0 toward +Z, south; 90 toward +X, east). */
export const shipAngle = compassToAzimuth;

/** Where a ship's waterline amidships is at film time T (before the sea lifts it). */
export function shipAt(ship, T) {
  const f = forward(ship.heading),
    s = starboard(ship.heading);
  const base =
    ship === ANDERSON
      ? [-f[0] * ANDERSON.astern + s[0] * ANDERSON.starboard, 0, -f[2] * ANDERSON.astern + s[2] * ANDERSON.starboard]
      : FITZ.start;
  return [base[0] + f[0] * ship.speed * T, 0, base[2] + f[2] * ship.speed * T];
}

/** A point in a ship's frame (along: metres forward of amidships, right: to starboard, up) at film time T. */
export function inShip(ship, T, along, right, up) {
  const p = shipAt(ship, T),
    f = forward(ship.heading),
    s = starboard(ship.heading);
  return [p[0] + f[0] * along + s[0] * right, up, p[2] + f[2] * along + s[2] * right];
}

/** Vertical field of view of a lens on the pipeline's 24.89 x 14.0 mm filmback. */
export const fov = (mm) => +((2 * Math.atan(7 / mm) * 180) / Math.PI).toFixed(2);

/**
 * The cold open. Each shot's camera at u seconds into the shot (T = start + u): position and target. `ride` keeps the
 * camera on the ship (it heaves, pitches and rolls with her), for the deck shot. `fitz: false` leaves her out (after the
 * sinking).
 */
export const SHOTS = [
  {
    id: 'fz001',
    start: 0.0,
    length: 5.4,
    state: 'dusk',
    mm: 24,
    about:
      'Fitzgerald from astern, low over the water, a following sea lifting her stern; tracking at her speed, rise 3 to 8 m',
    camera: (T, u, n) => ({ position: inShip(FITZ, T, -175, 18, 3 + (5 * u) / n), target: inShip(FITZ, T, -20, 0, 9) }),
  },
  {
    id: 'fz002',
    start: 5.4,
    length: 5.4,
    state: 'dusk',
    mm: 35,
    ride: true,
    about: 'Green water sweeping her spar deck between the hatches; dolly forward along the starboard rail at 1 m/s',
    camera: (T, u) => ({ position: inShip(FITZ, T, -30 + u, 12.6, 10.2), target: inShip(FITZ, T, 10 + u, 2, 6.8) }),
  },
  {
    id: 'fz003',
    start: 10.8,
    length: 5.4,
    state: 'dusk',
    mm: 50,
    about:
      'Her deck and cabin lights through blowing snow, the pilothouse dark, from abeam; slow pan 10 degrees with her',
    camera: (T, u, n) => ({
      position: inShip(FITZ, 10.8 + n / 2, 0, 520, 7),
      target: inShip(FITZ, T, -25 + (90 * u) / n, 0, 8),
    }),
  },
  {
    id: 'fz004',
    start: 16.2,
    length: 4.1,
    state: 'dusk',
    mm: 35,
    about:
      'The Arthur M. Anderson pitching into the seas, her masthead lights (lights only); crane up from wave level to deck level beside her',
    // From 420 m off her starboard beam the 35 mm frame holds her whole length (lights 100 m fore and aft of amidships,
    // 13 degrees either side of centre); at 150 m they fell outside the frame and it held only sea.
    focus: 420,
    camera: (T, u, n) => ({
      position: inShip(ANDERSON, T, 0, 420, 3 + (9 * u) / n),
      target: inShip(ANDERSON, T, 0, 0, 12 + (3 * u) / n),
    }),
  },
  {
    id: 'fz005',
    start: 20.3,
    length: 4.1,
    state: 'dusk',
    mm: 85,
    about: "The Fitzgerald's stern lights small and far ahead through snow, from the Anderson's bow; slow push in",
    // A lull between squalls (the Anderson's crew saw the Fitzgerald's lights between the snow showers that afternoon):
    // 6 km of sight, so her stern lights carry over the 6 km between the ships. Focused on her.
    weather: { snow: 0.3, visibility: 9000 },
    focus: 6000,
    camera: (T, u) => ({ position: inShip(ANDERSON, T, 112 + 0.8 * u, 0, 13), target: inShip(FITZ, T, -60, 0, 14) }),
  },
  {
    id: 'fz006',
    start: 24.4,
    length: 4.1,
    state: 'dusk',
    mm: 28,
    about: 'The Fitzgerald close, a sea breaking over her bow, lights steady; tracking alongside 3 m above the water',
    camera: (T, u) => ({ position: inShip(FITZ, T, 30, 75, 3), target: inShip(FITZ, T, 95, 0, 7) }),
  },
  {
    id: 'fz007',
    start: 44.5,
    length: 5.3,
    state: 'night',
    mm: 35,
    fitz: false,
    // No far lights: at 7:10 pm the squall hid the lake, and the record puts no light in sight of a camera at wave level
    // looking down the lake. The Anderson was 10 to 17 miles astern, behind this view; the ship and shore lights her
    // crew saw after the snow cleared (NTSB MAR-78/03, p. 5) were about 19 miles off and more, below the horizon of a
    // 5 m eye (3.57 (sqrt 5 + sqrt 20) km is 24 km for a 20 m masthead).
    about: 'Snow curtain thinning over the dark lake; slow dolly forward 1 m/s',
    camera: (T, u) => ({ position: inShip(FITZ, 44.5, -80 + u, 0, 5), target: inShip(FITZ, 44.5, 3000 + u, 400, 3) }),
  },
  {
    id: 'fz008',
    start: 49.8,
    length: 5.3,
    state: 'night',
    mm: 24,
    fitz: false,
    about: 'Empty heaving water where her lights had been; slow crane down toward the surface',
    camera: (T, u, n) => ({
      position: inShip(FITZ, 49.8, -60, 20, 14 - (8 * u) / n),
      target: inShip(FITZ, 49.8, 120, 0, -2),
    }),
  },
];
