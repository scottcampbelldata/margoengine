// The Edmund Fitzgerald film's exposure: how the page sets sky/scenes ExposureMeter for dusk and night. The page
// (main.js) takes its meter options from here, and tests/fitzgerald-page.test.js calls this, so the test checks what
// the page meters with, not how main.js is formatted.

/** Stops under the incident reading at dusk, unless the address gives `duskStops` (KB-FITZ-DUSKWHITE1, round 15). */
export const DUSK_STOPS = -2;

/**
 * The film's dusk stops: the address's `duskStops`, or DUSK_STOPS.
 * @param {URLSearchParams} q The page's address query.
 */
export const duskStops = (q) => Number(q.get('duskStops') ?? DUSK_STOPS);

/**
 * ExposureMeter's options for the shot. Night: `nightCompensation` (sky/scenes NIGHT_COMPENSATION, two stops) under the
 * light under the deck, with the page's NightVision unless the address holds the nits (`nits`), when night vision keeps
 * the luminance it was given. Dusk: `dusk` stops under the incident reading, and no night vision. Both are metered from
 * the drawn light, never from a daylight table or a hand-set exposure (KB-FITZ-DUSKEV1, KB-SKY-NIGHTGAIN1).
 * @param {{ isNight: boolean, nightCompensation: number, nightVision: object, nits: boolean, dusk: number }} options
 */
export function meterOptions({ isNight, nightCompensation, nightVision, nits, dusk }) {
  return isNight
    ? { compensation: nightCompensation, nightVision: nits ? undefined : nightVision }
    : { compensation: dusk };
}
