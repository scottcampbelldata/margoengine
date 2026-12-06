// What a blast does to the trees it reaches: the blast's wind as a wind load on stem and crown, against what breaks the
// stem and what tears the root plate out, by the forest wind-risk model's turning-moment-coefficient method (civil
// forestry data only):
// - The load: S. E. Hale, B. Gardiner, A. Peace, B. Nicoll, P. Taylor and S. Pizzirani, "Comparison and validation of three
//   versions of a forest wind risk model", Environmental Modelling & Software 68, 27-41, 2015 (read), eqs 9 to 12: the
//   largest turning moment at the stem base under a mean wind u at the canopy top is TC u^2 with TC = 111.7 dbh^2 h (kg;
//   dbh and h in m), times 1.136 for the crown's weight carried over as the stem bends. The blast's dynamic pressure q =
//   rho u^2 / 2 behind its shock (the ground load, @margoengine/physics/explosive `groundLoad`) is that wind, u^2 = 2 q /
//   rho, rho 1.2226 kg/m^3; its peak taken as steady (quasi-static), an upper bound on the load for a pulse shorter than
//   the tree's sway.
// - Breaking: (pi / 32) MOR f_knot dbh^3 (Hale et al. 2015, eq 6), f_knot 0.8 to 1 (their range; 0.9 by default), MOR the
//   green wood's modulus of rupture: English oak 61.6 MPa (Quercus robur, green, three-point bending: P. Nop, V. Cristini,
//   J. Zlamal, M. Hassan Vand, V. Seda and J. Tippner, "Determination of the static bending properties of green beech
//   and oak wood by the frequency resonance technique", Forests 15, 150, 2024, read); European ash 64.5 MPa, derived, not
//   measured: its 103.6 MPa at 12 % moisture (Designing Buildings Wiki, "Ash wood", read, a secondary source giving no
//   test) times white ash's green to 12 % ratio, 66,000 / 106,000 kPa (USDA Forest Products
//   Laboratory, Wood Handbook, FPL-GTR-190, 2010, Table 5-3a, read), the same genus, as the Handbook's eq 5-3 relates a
//   property at any moisture to its green and 12 % values.
// - Uprooting: European ash's measured anchorage, Ma = y0 (1 - exp(-a dbh^2 h)) with y0 600 kNm and a 0.054 m^-3, read
//   from A. Detter, S. Rust and O. Krisans, "Experimental test of non-destructive methods to assess the anchorage of
//   trees", Forests 14, 533, 2023, Fig. 1 (read; 48 ash winched out, dbh^2 h 0.5 to 7.3 m^3, to about 10 %). No oak,
//   hawthorn or blackthorn anchorage was found in open sources: oak takes breaking alone, and the three oaks Detter et
//   al. pulled are reported only as their mean size, so they cannot check it.
// A tree falls by whichever of the two its moment reaches first. Species with no data stand (docs/limits.md).

import { rangeError } from '../../shared/errors.js';

/** Air density, kg/m^3, the wind risk model's (Hale et al. 2015). */
const AIR = 1.2226;
/** Hale et al.'s turning moment coefficient's constant, kg m^-3, and the crown-weight factor. */
const TMC = 111.7;
const OVERHANG = 1.136;

/** A tree's strength against a blast's wind: its green wood's modulus of rupture and, where measured, its anchorage. */
export interface TreeStrength {
  /** Green wood's modulus of rupture, Pa. */
  readonly mor: number;
  /** Anchorage strength Ma = y0 (1 - exp(-a dbh^2 h)), y0 in N m and a in m^-3; none where it was not measured. */
  readonly anchorage?: { readonly y0: number; readonly a: number };
  /** The tree a scale of 1 stands for: its dbh and height, m (the measured trees' mean). */
  readonly dbh: number;
  readonly height: number;
}

/**
 * The trees with open data. `oak` (Quercus robur): green MOR 61.6 MPa, no anchorage found, sized as Detter et al.'s
 * three oaks (dbh 0.54 m, 19 m). `ash` (Fraxinus excelsior): green MOR 64.5 MPa (derived), anchorage from Detter et al.'s
 * 48, sized as their mean (dbh 0.34 m, 25 m). Every other species stands (no open data).
 */
export const BLAST_TREES: Readonly<Record<'oak' | 'ash', TreeStrength>> = Object.freeze({
  oak: Object.freeze({ mor: 61.6e6, dbh: 0.54, height: 19 }),
  ash: Object.freeze({
    mor: (103.6e6 * 66000) / 106000,
    anchorage: Object.freeze({ y0: 600e3, a: 0.054 }),
    dbh: 0.34,
    height: 25,
  }),
});

/** The turning moment, N m, a steady wind of dynamic pressure `q` Pa puts at the base of a tree `dbh` m thick and `height` m tall. */
export function blastTurningMoment(dbh: number, height: number, q: number): number {
  check(dbh, height);
  if (!(q >= 0 && Number.isFinite(q)))
    throw rangeError(`A blast's dynamic pressure is 0 or more Pa; got ${q}.`, 'biomes');
  return OVERHANG * TMC * dbh * dbh * height * ((2 * q) / AIR);
}

/** The moment, N m, that breaks a stem `dbh` m thick of green modulus of rupture `mor` Pa: (pi / 32) MOR f_knot dbh^3. */
export function breakingMoment(mor: number, dbh: number, knot = 0.9): number {
  if (!(mor > 0) || !(knot >= 0.8 && knot <= 1) || !(dbh > 0))
    throw rangeError(
      'A breaking moment needs a modulus of rupture above 0, a dbh above 0 and f_knot 0.8 to 1.',
      'biomes',
    );
  return (Math.PI / 32) * mor * knot * dbh * dbh * dbh;
}

/** The moment, N m, that tears out a root plate of anchorage `y0` N m and `a` m^-3 under a tree `dbh` by `height` m. */
export function anchorageMoment(
  anchorage: { readonly y0: number; readonly a: number },
  dbh: number,
  height: number,
): number {
  check(dbh, height);
  return anchorage.y0 * (1 - Math.exp(-anchorage.a * dbh * dbh * height));
}

/** What a blast leaves of a tree: standing, its stem broken (a snag) or uprooted. */
export type BlastFate = 'standing' | 'broken' | 'uprooted';

/**
 * The dynamic pressure, Pa, that fells a tree of `strength` at `scale` times its reference size (dbh and height alike):
 * the lower of the pressures that bring its turning moment to its breaking moment and to its anchorage, and how it falls.
 */
export function criticalBlast(
  strength: TreeStrength,
  scale = 1,
  knot = 0.9,
): { readonly pressure: number; readonly fate: Exclude<BlastFate, 'standing'> } {
  if (!(scale > 0 && Number.isFinite(scale))) throw rangeError(`A tree's scale is above 0; got ${scale}.`, 'biomes');
  const dbh = strength.dbh * scale,
    height = strength.height * scale,
    perPascal = blastTurningMoment(dbh, height, 1),
    breaking = breakingMoment(strength.mor, dbh, knot) / perPascal,
    uprooting = strength.anchorage ? anchorageMoment(strength.anchorage, dbh, height) / perPascal : Infinity;
  return uprooting < breaking ? { pressure: uprooting, fate: 'uprooted' } : { pressure: breaking, fate: 'broken' };
}

/** What a blast of peak dynamic pressure `q` Pa does to a tree of `strength` at `scale`; a tree with none given stands. */
export function blastFate(strength: TreeStrength | undefined, q: number, scale = 1, knot = 0.9): BlastFate {
  if (!strength) return 'standing';
  const critical = criticalBlast(strength, scale, knot);
  return q >= critical.pressure ? critical.fate : 'standing';
}

function check(dbh: number, height: number): void {
  if (!(dbh > 0 && Number.isFinite(dbh)) || !(height > 0 && Number.isFinite(height)))
    throw rangeError(`A tree needs a dbh and a height above 0 m; got ${dbh} and ${height}.`, 'biomes');
}

/** The ground an uprooted tree stood in, for its root plate: waterlogged (a high water table) or well drained. */
export type RootSoil = 'waterlogged' | 'well-drained';

/**
 * The root plate a tree of `dbh` m tears out when uprooted, from P. Štofko, "Relationships between the parameters of
 * aboveground parts and the parameters of root plates in Norway spruce with respect to soil drainage", Journal of
 * Forest Science 56 (8), 353-360, 2010 (read), Table 5, 133 windthrown Norway spruce:
 * - `radius`, m: half the plate's average width, AWrp = 208.291 + 5.016 dbh (cm, well drained; R^2 0.23). The one
 *   fit on dbh alone; the two sites' mean widths were within 3 % (409 and 421 cm).
 * - `thickness`, m: the plate's depth, which the soil sets (a water table stops the roots): waterlogged Trp = 27.212 +
 *   0.232 dbh - 0.797 CW, its crown width CW at the site's mean, 5.13 m (mean 31 cm); well drained Trp = 83.939 +
 *   0.908 dbh (mean 122 cm). Both cm.
 * Fitted to spruce of dbh about 15 to 60 cm (the sites' means 32 and 42 cm, sd 8); no broadleaf fit was found, so oak
 * and ash take it as it stands (docs/limits.md).
 * @example rootPlateSize(0.54, 'waterlogged'); // { radius: 2.40, thickness: 0.36 }: a 54 cm oak on wet clay
 */
export function rootPlateSize(dbh: number, soil: RootSoil = 'well-drained'): { radius: number; thickness: number } {
  if (!(dbh > 0 && Number.isFinite(dbh))) throw new RangeError(`A root plate needs a dbh above 0 m; got ${dbh}.`);
  if (soil !== 'waterlogged' && soil !== 'well-drained')
    throw new RangeError(`A root plate's soil is 'waterlogged' or 'well-drained'; got ${String(soil)}.`);
  const d = dbh * 100;
  return {
    radius: (208.291 + 5.016 * d) / 200,
    thickness: (soil === 'waterlogged' ? 27.212 + 0.232 * d - 0.797 * 5.13 : 83.939 + 0.908 * d) / 100,
  };
}
