// The Edmund Fitzgerald film, storm lake place: the course, the ships and the cold open's shots (fz001 to fz008 of
// channel-films Docs/fitzgerald-shot-list.csv). Plain numbers only, no engine: the page (main.js) and the shot file
// writer (shots.mjs) both read it, so a camera key and the ship it frames come from one place.
//
// World frame: metres, Y up, +X east, +Z north (the frame of @margoengine/sky/astro's sun and moon directions), so a
// compass heading h points along [sin h, cos h]. Film time T is the shot list's start_s plus the time into the shot.

/** The night of 10 November 1975 off Whitefish Bay (about 47.0 N, 85.1 W), in UTC. */
export const PLACE = { latitude: 47.0, longitude: -85.1 };
export const STATES = {
  // About 4:55 pm EST, the sun 2 degrees up in the WSW behind the overcast: the last grey light of the storm day.
  dusk: { date: '1975-11-10T21:55:00Z', snow: 0.75, visibility: 1800 },
  // About 7:10 pm EST, the time of the sinking: the sun 20 degrees down, a half moon behind the overcast.
  night: { date: '1975-11-11T00:10:00Z', snow: 0.55, visibility: 2600 },
};

// The storm: NW gale of about 50 knots (the Anderson logged NW 43 to 52 knots that afternoon; NWS Marquette, "The
// Edmund Fitzgerald Storm"), over a fetch of about 300 km of open lake from the NW shore. The Water's JONSWAP sea for
// 24 m/s over 300 km is about 6.9 m significant height (about 23 ft), inside the 16 to 25 ft of the brief and the
// Anderson's reports of 12 to 25 ft seas.
export const WIND = { speed: 24, fetch: 300000, toward: 135 };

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

const rad = (d) => (d * Math.PI) / 180;
export const forward = (heading) => [Math.sin(rad(heading)), 0, Math.cos(rad(heading))];
export const starboard = (heading) => [Math.sin(rad(heading + 90)), 0, Math.cos(rad(heading + 90))];

/** Where a ship's waterline amidships is at film time T (before the sea lifts it). */
export function shipAt(ship, T) {
  const f = forward(ship.heading),
    s = starboard(ship.heading);
  const base = ship === ANDERSON ? [-f[0] * ANDERSON.astern + s[0] * ANDERSON.starboard, 0, -f[2] * ANDERSON.astern + s[2] * ANDERSON.starboard] : FITZ.start;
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
    id: 'fz001', start: 0.0, length: 5.4, state: 'dusk', mm: 24,
    about: 'Fitzgerald from astern, low over the water, a following sea lifting her stern; tracking at her speed, rise 3 to 8 m',
    camera: (T, u, n) => ({ position: inShip(FITZ, T, -175, 18, 3 + (5 * u) / n), target: inShip(FITZ, T, -20, 0, 9) }),
  },
  {
    id: 'fz002', start: 5.4, length: 5.4, state: 'dusk', mm: 35, ride: true,
    about: 'Green water sweeping her spar deck between the hatches; dolly forward along the starboard rail at 1 m/s',
    camera: (T, u) => ({ position: inShip(FITZ, T, -30 + u, 12.6, 10.2), target: inShip(FITZ, T, 10 + u, 2, 6.8) }),
  },
  {
    id: 'fz003', start: 10.8, length: 5.4, state: 'dusk', mm: 50,
    about: 'Her deck and cabin lights through blowing snow, the pilothouse dark, from abeam; slow pan 10 degrees with her',
    camera: (T, u, n) => ({ position: inShip(FITZ, 10.8 + n / 2, 0, 520, 7), target: inShip(FITZ, T, -25 + (90 * u) / n, 0, 8) }),
  },
  {
    id: 'fz004', start: 16.2, length: 4.1, state: 'dusk', mm: 35,
    about: 'The Arthur M. Anderson pitching into the seas, her masthead lights (lights only); crane up from wave level to deck level beside her',
    // From 420 m off her starboard beam the 35 mm frame holds her whole length (lights 100 m fore and aft of amidships,
    // 13 degrees either side of centre); at 150 m they fell outside the frame and it held only sea.
    focus: 420,
    camera: (T, u, n) => ({ position: inShip(ANDERSON, T, 0, 420, 3 + (9 * u) / n), target: inShip(ANDERSON, T, 0, 0, 12 + (3 * u) / n) }),
  },
  {
    id: 'fz005', start: 20.3, length: 4.1, state: 'dusk', mm: 85,
    about: "The Fitzgerald's stern lights small and far ahead through snow, from the Anderson's bow; slow push in",
    // A lull between squalls (the Anderson's crew saw the Fitzgerald's lights between the snow showers that afternoon):
    // 6 km of sight, so her stern lights carry over the 6 km between the ships. Focused on her.
    weather: { snow: 0.3, visibility: 9000 },
    focus: 6000,
    camera: (T, u) => ({ position: inShip(ANDERSON, T, 112 + 0.8 * u, 0, 13), target: inShip(FITZ, T, -60, 0, 14) }),
  },
  {
    id: 'fz006', start: 24.4, length: 4.1, state: 'dusk', mm: 28,
    about: 'The Fitzgerald close, a sea breaking over her bow, lights steady; tracking alongside 3 m above the water',
    camera: (T, u) => ({ position: inShip(FITZ, T, 30, 75, 3), target: inShip(FITZ, T, 95, 0, 7) }),
  },
  {
    id: 'fz007', start: 44.5, length: 5.3, state: 'night', mm: 35, fitz: false,
    about: "Snow curtain thinning over the dark lake, far ships' lights low on the horizon; slow dolly forward 1 m/s",
    camera: (T, u) => ({ position: inShip(FITZ, 44.5, -80 + u, 0, 5), target: inShip(FITZ, 44.5, 3000 + u, 400, 3) }),
  },
  {
    id: 'fz008', start: 49.8, length: 5.3, state: 'night', mm: 24, fitz: false,
    about: 'Empty heaving water where her lights had been; slow crane down toward the surface',
    camera: (T, u, n) => ({ position: inShip(FITZ, 49.8, -60, 20, 14 - (8 * u) / n), target: inShip(FITZ, 49.8, 120, 0, -2) }),
  },
];

/** Far ships' lights at night (fz007): the Anderson and the salties Avafors and Nanfri, miles off. World positions. */
export function farLights(T) {
  return [
    { position: inShip(FITZ, T, 11000, -2600, 14), color: [1, 0.93, 0.8], intensity: 3000 },
    { position: inShip(FITZ, T, 13500, 3200, 12), color: [1, 0.93, 0.8], intensity: 2500 },
    { position: inShip(ANDERSON, T, 0, 0, 22), color: [1, 0.95, 0.85], intensity: 2500 },
  ];
}
