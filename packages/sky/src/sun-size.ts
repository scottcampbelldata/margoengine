/**
 * The sun's mean angular radius, radians: 0.2666 degrees, about 16 arcminutes (the solar semidiameter at one
 * astronomical unit, 15 arcminutes 59.6 arcseconds; Auwers 1891, the value the Astronomical Almanac tabulates). The sky
 * draws its disc this size. A shadow's penumbra from the sun is this angle wide on each side of the umbra's edge, so
 * `@margoengine/shadows` takes its tangent as the default `lightSize` (`SUN_LIGHT_SIZE`).
 */
export const SUN_ANGULAR_RADIUS = 0.004653;

/**
 * The radius the sky's stylised sun disc is drawn at when `look.sunDiscSize` is 1, radians (`SUN_RADIUS` in the
 * celestial shader), about 3 times the real sun so a small frame shows it. `look.sunDiscSize` is a multiple of this.
 */
export const DRAWN_SUN_RADIUS = 0.014;
