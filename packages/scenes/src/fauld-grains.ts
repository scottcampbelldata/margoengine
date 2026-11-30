// The Fauld column's grains: the crater ground's sand and silt classes that ./fauld-explosion.ts carries up the column
// and down onto the ground. Data only.

/**
 * The lofted ground's sand that falls back within the film: the median grading of the Mercia Mudstone (BGS RR/01/02,
 * Fig. 7.1, read off at 0.002 to 20 mm: 20, 30, 48, 64, 76, 87, 93, 97 and 100 % passing) from 0.06 mm (64 %) to fine gravel
 * at 4 mm (95.5 %), in four classes of equal mass, each its sieve sizes' geometric mean as a sphere of 0.9 of it (Malcolm
 * and Raupach 1991). The 64 % finer stays aloft for hours (the cloud's colour, `FAULD_LOAD.dust` of the crater's mass);
 * the share of the crater's lofted mass in each class follows from it: 1 / 0.64 of that share, times 0.315 / 4.
 */
export const FAULD_SAND = Object.freeze({
  diameters: Object.freeze([0.9 * 0.089e-3, 0.9 * 0.196e-3, 0.9 * 0.444e-3, 0.9 * 1.65e-3]),
  /** The lofted fines' share of the crater's mass (FAULD_LOAD.dust, burstDust's 1,200 t) and the sand classes' share of what is lofted. */
  fines: 0.0004,
  share: 0.315 / 0.64 / 4,
  /** Sources a class enters by, round the fireball. */
  ring: 8,
});

/**
 * The lofted silt that falls back over hours: the same grading's 0.006 to 0.06 mm (30 to 64 % passing), in two classes of
 * equal mass split at 0.019 mm (47 %), each its sieve sizes' geometric mean (0.0107 and 0.0338 mm; silt is its own
 * equivalent sphere). The 30 % finer, clay and fine silt, falls under 3 mm/s and stays aloft for days: not carried. Each
 * class's share of the crater's mass is the lofted fines' (FAULD_SAND.fines) times 0.17 / 0.64.
 */
export const FAULD_FINES = Object.freeze({
  diameters: Object.freeze([0.0107e-3, 0.0338e-3]),
  fines: FAULD_SAND.fines,
  share: 0.17 / 0.64,
  ring: FAULD_SAND.ring,
});
