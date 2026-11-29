// Drag laws for projectiles (BREAK-04): a drag coefficient against Mach number, on the projectile's frontal area
// (pi d^2 / 4), read by linear interpolation in a table and held at its ends.
//
// Sources (docs/clean-room.md, "Ballistics"):
// - R. T. Carter, P. S. Jandir and M. E. Kress, "Constraining the drag coefficients of meteors in dark flight", NASA
//   NTRS 20110016614 (2011), Eq. 2: a sphere's drag against Mach number, fitted to ballistic-range firings of spheres
//   (Charters and Thomas 1945, Hansche and Rinehart 1952, Hodges 1957). It is the curve FIRE-05's fragments use
//   (explosive/drag.ts); `SPHERE_DRAG` is that curve tabulated at every 1/32 of a Mach number to Mach 8.
// - F. Bashforth, "A Revised Account of the Experiments Made with the Bashforth Chronograph", Cambridge, 1890
//   (archive.org revisedaccountof00bashuoft): the resistance of the air to 3 to 9 in. spherical shot, measured by
//   chronograph screens at Shoeburyness, 1866 to 1868. `ROUND_SHOT` is his table.
// - R. L. McCoy, "Modern Exterior Ballistics", Schiffer, 1999, ch. 4 and 5: a projectile's retardation is
//   rho v^2 Cd(M) A / (2 m), and a projectile like a standard one in shape flies as the standard's table times a form
//   factor i (the ratio of the two coefficients, taken as one number over the flight).
// - The standard drag functions G1, G2, G5, G7, GI, GS and RA4: the drag coefficients of the standard projectiles of
//   the US Army Ballistic Research Laboratory (Aberdeen Proving Ground), as E. D. Lowry, "Exterior Ballistics of Small
//   Arms Projectiles", Winchester-Western, 1965, published them for small arms and web calculators ship them. Lowry's
//   tables were not found; they are taken as the data/ files of the ballistics-engine crate (0.32.0, docs.rs) publish
//   them, public domain, a US Government work (THIRD-PARTY-NOTICES.md). A shot's ballistic coefficient against one is
//   its mass over its form factor times its diameter squared, in pounds and inches (McCoy ch. 4).
import { sphereDrag } from '../explosive/drag.js';
import { ballisticsError } from './errors.js';

/** A drag law: the drag coefficient on the frontal area at each Mach number of a rising list, linear between. */
export interface DragLaw {
  /** The law's name, for messages. */
  readonly name: string;
  /** Mach numbers, rising from 0. */
  readonly mach: Float64Array;
  /** The drag coefficient at each, above 0. */
  readonly cd: Float64Array;
}

/**
 * A drag law from a table of Mach numbers (rising, the first 0) and drag coefficients (above 0, on the frontal area).
 * Beyond the last Mach number the coefficient is held.
 */
export function dragLaw(name: string, mach: ArrayLike<number>, cd: ArrayLike<number>): DragLaw {
  return table(name, mach, cd, 0, 10, 'a drag coefficient above 0 and up to 10');
}

/**
 * Any aerodynamic coefficient against Mach number (a lift, moment or damping slope, per radian), read like a drag law:
 * linear between rows, held beyond the last. Coefficients may be negative, from -100 to 100.
 */
export function machTable(name: string, mach: ArrayLike<number>, values: ArrayLike<number>): DragLaw {
  return table(name, mach, values, -100, 100, 'a coefficient from -100 to 100');
}

function table(
  name: string,
  mach: ArrayLike<number>,
  cd: ArrayLike<number>,
  lo: number,
  hi: number,
  fix: string,
): DragLaw {
  const n = mach.length;
  if (n < 1 || cd.length !== n)
    throw ballisticsError(
      `Drag law ${name} has ${n} Mach numbers and ${cd.length} coefficients; pass one coefficient per Mach number, at least one.`,
    );
  if (n > 4096) throw ballisticsError(`Drag law ${name} has ${n} rows; pass 4096 or fewer.`);
  for (let i = 0; i < n; i++) {
    const m = mach[i]!,
      c = cd[i]!;
    if (!(Number.isFinite(m) && (i === 0 ? m === 0 : m > mach[i - 1]!)))
      throw ballisticsError(`Drag law ${name}: Mach number ${m} at row ${i} is out of order; start at 0 and rise.`);
    if (!(Number.isFinite(c) && (lo === 0 ? c > 0 : c >= lo) && c <= hi))
      throw ballisticsError(`Drag law ${name}: coefficient ${c} at row ${i}; pass ${fix}.`);
  }
  return { name, mach: Float64Array.from(mach), cd: Float64Array.from(cd) };
}

/** The law's drag coefficient at Mach number `mach` (0 or more). */
export function dragCoefficient(law: DragLaw, mach: number): number {
  const m = law.mach,
    c = law.cd,
    last = m.length - 1;
  if (!(mach > 0)) return c[0]!;
  if (mach >= m[last]!) return c[last]!;
  // The last row at or below `mach`, by halving: at most 12 turns for 4096 rows.
  let lo = 0,
    hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (m[mid]! <= mach) lo = mid;
    else hi = mid;
  }
  return c[lo]! + ((c[hi]! - c[lo]!) * (mach - m[lo]!)) / (m[hi]! - m[lo]!);
}

const SPHERE_ROWS = 8 * 32 + 1;

/** A sphere (round shot, ball, shrapnel ball): Carter et al.'s fit to ballistic-range firings, Mach 0 to 8. */
export const SPHERE_DRAG: DragLaw = /* @__PURE__ */ dragLaw(
  'sphere',
  /* @__PURE__ */ Float64Array.from({ length: SPHERE_ROWS }, (_, j) => j / 32),
  /* @__PURE__ */ Float64Array.from({ length: SPHERE_ROWS }, (_, j) => sphereDrag(j / 32)),
);

// Bashforth's coefficients for spherical shot, as speed (ft/s) and the Newtonian coefficient k: the retardation is
// k (d^2 / w) (v / 1000)^2 ft/s^2 for d inches and w pounds, in air of 534.22 grains to the cubic foot (62 F, 30 in).
// From 840 ft/s up, his Table I (1890, p. 157). Below it, his experimental mean cubic coefficients K (p. 75, times
// v / 1000), which he set aside for a constant: they fall by a third between 880 and 760 ft/s, the drag crisis of a
// sphere at a Reynolds number of two million. The 800 ft/s row is left out (its print is unclear in the scan).
// biome-ignore format: a table
const BASHFORTH = [
  720, 85.82, 740, 83.77, 760, 80.94, 780, 83.3, 820, 105.12, 840, 118.3, 880, 123.9, 920, 129.5, 960, 135.2,
  1000, 142.0, 1040, 153.3, 1080, 164.9, 1120, 173.7, 1160, 181.0, 1200, 186.6, 1240, 190.2, 1280, 192.6,
  1320, 194.3, 1360, 196.8, 1400, 198.9, 1440, 200.9, 1480, 202.3, 1520, 203.5, 1560, 204.5, 1600, 205.3,
  1680, 206.1, 1760, 206.1, 1840, 205.9, 1920, 207.6, 2000, 209.8, 2080, 210.3, 2160, 208.4, 2280, 206.1,
];
// Sound in his standard air, 1,119.6 ft/s; and k to a drag coefficient on the frontal area:
// 2 * 576 / (1e6 pi * 534.22 / 7000).
const BASHFORTH_SOUND = 1119.612,
  BASHFORTH_CD = 4.804857e-3;

/**
 * Round shot (a cast-iron cannon ball, 3 in. across or more): Bashforth's chronograph firings of 3 to 9 in.
 * spherical shot, Mach 0.64 to 2.04, held at its ends. Below Mach 0.8 it is lower than `SPHERE_DRAG`, which is from
 * small spheres: a cannon ball flies past the drag crisis. Use `SPHERE_DRAG` for musket balls, shrapnel and fragments.
 */
export const ROUND_SHOT: DragLaw = /* @__PURE__ */ dragLaw(
  'round shot',
  /* @__PURE__ */ Float64Array.from({ length: BASHFORTH.length / 2 + 1 }, (_, j) =>
    j === 0 ? 0 : BASHFORTH[2 * j - 2]! / BASHFORTH_SOUND,
  ),
  /* @__PURE__ */ Float64Array.from(
    { length: BASHFORTH.length / 2 + 1 },
    (_, j) => BASHFORTH[2 * Math.max(j, 1) - 1]! * BASHFORTH_CD,
  ),
);

// biome-ignore format: a table
const G1_ROWS = [
  0, 0.2629, 0.05, 0.2558, 0.1, 0.2487, 0.15, 0.2413, 0.2, 0.2344, 0.25, 0.2278, 0.3, 0.2214, 0.35, 0.2155, 0.4,
  0.2104, 0.45, 0.2061, 0.5, 0.2032, 0.55, 0.202, 0.6, 0.2034, 0.7, 0.2165, 0.725, 0.223, 0.75, 0.2313, 0.775, 0.2417,
  0.8, 0.2546, 0.825, 0.2706, 0.85, 0.2901, 0.875, 0.3136, 0.9, 0.3415, 0.925, 0.3734, 0.95, 0.4084, 0.975, 0.4448, 1,
  0.4805, 1.025, 0.5136, 1.05, 0.5427, 1.075, 0.5677, 1.1, 0.5883, 1.125, 0.6053, 1.15, 0.6191, 1.2, 0.6393, 1.25,
  0.6518, 1.3, 0.6589, 1.35, 0.6621, 1.4, 0.6625, 1.45, 0.6607, 1.5, 0.6573, 1.55, 0.6528, 1.6, 0.6474, 1.65, 0.6413,
  1.7, 0.6347, 1.75, 0.628, 1.8, 0.621, 1.85, 0.6141, 1.9, 0.6072, 1.95, 0.6003, 2, 0.5934, 2.05, 0.5867, 2.1, 0.5804,
  2.15, 0.5743, 2.2, 0.5685, 2.25, 0.563, 2.3, 0.5577, 2.35, 0.5527, 2.4, 0.5481, 2.45, 0.5438, 2.5, 0.5397, 2.6,
  0.5325, 2.7, 0.5264, 2.8, 0.5211, 2.9, 0.5168, 3, 0.5133, 3.1, 0.5105, 3.2, 0.5084, 3.3, 0.5067, 3.4, 0.5054, 3.5,
  0.504, 3.6, 0.503, 3.7, 0.5022, 3.8, 0.5016, 3.9, 0.501, 4, 0.5006, 4.2, 0.4998, 4.4, 0.4995, 4.6, 0.4992, 4.8,
  0.499, 5, 0.4988,
];
// biome-ignore format: a table
const G2_ROWS = [
  0, 0.2303, 0.05, 0.2298, 0.1, 0.2287, 0.15, 0.2271, 0.2, 0.2251, 0.25, 0.2227, 0.3, 0.2196, 0.35, 0.2156, 0.4,
  0.2107, 0.45, 0.2048, 0.5, 0.198, 0.55, 0.1905, 0.6, 0.1828, 0.65, 0.1758, 0.7, 0.1702, 0.75, 0.1669, 0.775, 0.1664,
  0.8, 0.1667, 0.825, 0.1682, 0.85, 0.1711, 0.875, 0.1761, 0.9, 0.1831, 0.925, 0.2004, 0.95, 0.2589, 0.975, 0.3492, 1,
  0.3983, 1.025, 0.4075, 1.05, 0.4103, 1.075, 0.4114, 1.1, 0.4106, 1.125, 0.4089, 1.15, 0.4068, 1.175, 0.4046, 1.2,
  0.4021, 1.25, 0.3966, 1.3, 0.3904, 1.35, 0.3835, 1.4, 0.3759, 1.45, 0.3678, 1.5, 0.3594, 1.55, 0.3512, 1.6, 0.3432,
  1.65, 0.3356, 1.7, 0.3282, 1.75, 0.3213, 1.8, 0.3149, 1.85, 0.3089, 1.9, 0.3033, 1.95, 0.2982, 2, 0.2933, 2.05,
  0.2889, 2.1, 0.2846, 2.15, 0.2806, 2.2, 0.2768, 2.25, 0.2731, 2.3, 0.2696, 2.35, 0.2663, 2.4, 0.2632, 2.45, 0.2602,
  2.5, 0.2572, 2.55, 0.2543, 2.6, 0.2515, 2.65, 0.2487, 2.7, 0.246, 2.75, 0.2433, 2.8, 0.2408, 2.85, 0.2382, 2.9,
  0.2357, 2.95, 0.2333, 3, 0.2309, 3.1, 0.2262, 3.2, 0.2217, 3.3, 0.2173, 3.4, 0.2132, 3.5, 0.2091, 3.6, 0.2052, 3.7,
  0.2014, 3.8, 0.1978, 3.9, 0.1944, 4, 0.1912, 4.2, 0.1851, 4.4, 0.1794, 4.6, 0.1741, 4.8, 0.1693, 5, 0.1648,
];
// biome-ignore format: a table
const G5_ROWS = [
  0, 0.171, 0.05, 0.1719, 0.1, 0.1727, 0.15, 0.1732, 0.2, 0.1734, 0.25, 0.173, 0.3, 0.1718, 0.35, 0.1696, 0.4, 0.1668,
  0.45, 0.1637, 0.5, 0.1603, 0.55, 0.1566, 0.6, 0.1529, 0.65, 0.1497, 0.7, 0.1473, 0.75, 0.1463, 0.8, 0.1489, 0.85,
  0.1583, 0.875, 0.1672, 0.9, 0.1815, 0.925, 0.2051, 0.95, 0.2413, 0.975, 0.2884, 1, 0.3379, 1.025, 0.3785, 1.05,
  0.4032, 1.075, 0.4147, 1.1, 0.4201, 1.15, 0.4278, 1.2, 0.4338, 1.25, 0.4373, 1.3, 0.4392, 1.35, 0.4403, 1.4, 0.4406,
  1.45, 0.4401, 1.5, 0.4386, 1.55, 0.4362, 1.6, 0.4328, 1.65, 0.4286, 1.7, 0.4237, 1.75, 0.4182, 1.8, 0.4121, 1.85,
  0.4057, 1.9, 0.3991, 1.95, 0.3926, 2, 0.3861, 2.05, 0.38, 2.1, 0.3741, 2.15, 0.3684, 2.2, 0.363, 2.25, 0.3578, 2.3,
  0.3529, 2.35, 0.3481, 2.4, 0.3435, 2.45, 0.3391, 2.5, 0.3349, 2.6, 0.3269, 2.7, 0.3194, 2.8, 0.3125, 2.9, 0.306, 3,
  0.2999, 3.1, 0.2942, 3.2, 0.2889, 3.3, 0.2838, 3.4, 0.279, 3.5, 0.2745, 3.6, 0.2703, 3.7, 0.2662, 3.8, 0.2624, 3.9,
  0.2588, 4, 0.2553, 4.2, 0.2488, 4.4, 0.2429, 4.6, 0.2376, 4.8, 0.2326, 5, 0.228,
];
// biome-ignore format: a table
const G7_ROWS = [
  0, 0.1198, 0.05, 0.1197, 0.1, 0.1196, 0.15, 0.1194, 0.2, 0.1193, 0.25, 0.1194, 0.3, 0.1194, 0.35, 0.1194, 0.4,
  0.1193, 0.45, 0.1193, 0.5, 0.1194, 0.55, 0.1193, 0.6, 0.1194, 0.65, 0.1197, 0.7, 0.1202, 0.725, 0.1207, 0.75,
  0.1215, 0.775, 0.1226, 0.8, 0.1242, 0.825, 0.1266, 0.85, 0.1306, 0.875, 0.1368, 0.9, 0.1464, 0.925, 0.166, 0.95,
  0.2054, 0.975, 0.2993, 1, 0.3803, 1.025, 0.4015, 1.05, 0.4043, 1.075, 0.4034, 1.1, 0.4014, 1.125, 0.3987, 1.15,
  0.3955, 1.2, 0.3884, 1.25, 0.381, 1.3, 0.3732, 1.35, 0.3657, 1.4, 0.358, 1.5, 0.344, 1.55, 0.3376, 1.6, 0.3315,
  1.65, 0.326, 1.7, 0.3209, 1.75, 0.316, 1.8, 0.3117, 1.85, 0.3078, 1.9, 0.3042, 1.95, 0.301, 2, 0.298, 2.05, 0.2951,
  2.1, 0.2922, 2.15, 0.2892, 2.2, 0.2864, 2.25, 0.2835, 2.3, 0.2807, 2.35, 0.2779, 2.4, 0.2752, 2.45, 0.2725, 2.5,
  0.2697, 2.55, 0.267, 2.6, 0.2643, 2.65, 0.2615, 2.7, 0.2588, 2.75, 0.2561, 2.8, 0.2533, 2.85, 0.2506, 2.9, 0.2479,
  2.95, 0.2451, 3, 0.2424, 3.1, 0.2368, 3.2, 0.2313, 3.3, 0.2258, 3.4, 0.2205, 3.5, 0.2154, 3.6, 0.2106, 3.7, 0.206,
  3.8, 0.2017, 3.9, 0.1975, 4, 0.1935, 4.2, 0.1861, 4.4, 0.1793, 4.6, 0.173, 4.8, 0.1672, 5, 0.1618,
];
// biome-ignore format: a table
const GI_ROWS = [
  0, 0.2282, 0.05, 0.2282, 0.1, 0.2282, 0.15, 0.2282, 0.2, 0.2282, 0.25, 0.2282, 0.3, 0.2282, 0.35, 0.2282, 0.4,
  0.2282, 0.45, 0.2282, 0.5, 0.2282, 0.55, 0.2282, 0.6, 0.2282, 0.65, 0.2282, 0.7, 0.2282, 0.725, 0.2353, 0.75,
  0.2434, 0.775, 0.2515, 0.8, 0.2596, 0.825, 0.2677, 0.85, 0.2759, 0.875, 0.2913, 0.9, 0.317, 0.925, 0.3442, 0.95,
  0.3728, 1, 0.4349, 1.05, 0.5034, 1.075, 0.5402, 1.1, 0.5756, 1.125, 0.5887, 1.15, 0.6018, 1.175, 0.6149, 1.2,
  0.6279, 1.225, 0.6418, 1.25, 0.6423, 1.3, 0.6423, 1.35, 0.6423, 1.4, 0.6423, 1.45, 0.6423, 1.5, 0.6423, 1.55,
  0.6423, 1.6, 0.6423, 1.625, 0.6407, 1.65, 0.6378, 1.7, 0.6321, 1.75, 0.6266, 1.8, 0.6213, 1.85, 0.6163, 1.9, 0.6113,
  1.95, 0.6066, 2, 0.602, 2.05, 0.5976, 2.1, 0.5933, 2.15, 0.5891, 2.2, 0.585, 2.25, 0.5811, 2.3, 0.5773, 2.35,
  0.5733, 2.4, 0.5679, 2.45, 0.5626, 2.5, 0.5576, 2.6, 0.5478, 2.7, 0.5386, 2.8, 0.5298, 2.9, 0.5215, 3, 0.5136, 3.1,
  0.5061, 3.2, 0.4989, 3.3, 0.4921, 3.4, 0.4855, 3.5, 0.4792, 3.6, 0.4732, 3.7, 0.4674, 3.8, 0.4618, 3.9, 0.4564, 4,
  0.4513, 4.2, 0.4415, 4.4, 0.4323, 4.6, 0.4238, 4.8, 0.4157, 5, 0.4082,
];
// biome-ignore format: a table
const GS_ROWS = [
  0, 0.4662, 0.05, 0.4689, 0.1, 0.4717, 0.15, 0.4745, 0.2, 0.4772, 0.25, 0.48, 0.3, 0.4827, 0.35, 0.4852, 0.4, 0.4882,
  0.45, 0.492, 0.5, 0.497, 0.55, 0.508, 0.6, 0.526, 0.65, 0.559, 0.7, 0.592, 0.75, 0.6258, 0.8, 0.661, 0.85, 0.6985,
  0.9, 0.737, 0.95, 0.7757, 1, 0.814, 1.05, 0.8512, 1.1, 0.887, 1.15, 0.921, 1.2, 0.951, 1.25, 0.974, 1.3, 0.991,
  1.35, 0.999, 1.4, 1.003, 1.45, 1.006, 1.5, 1.008, 1.55, 1.009, 1.6, 1.009, 1.65, 1.009, 1.7, 1.009, 1.75, 1.008,
  1.8, 1.007, 1.85, 1.006, 1.9, 1.004, 1.95, 1.0025, 2, 1.001, 2.05, 0.999, 2.1, 0.997, 2.15, 0.9956, 2.2, 0.994,
  2.25, 0.9916, 2.3, 0.989, 2.35, 0.9869, 2.4, 0.985, 2.45, 0.983, 2.5, 0.981, 2.55, 0.979, 2.6, 0.977, 2.65, 0.975,
  2.7, 0.973, 2.75, 0.971, 2.8, 0.969, 2.85, 0.967, 2.9, 0.965, 2.95, 0.963, 3, 0.961, 3.05, 0.9589, 3.1, 0.957, 3.15,
  0.9555, 3.2, 0.954, 3.25, 0.952, 3.3, 0.95, 3.35, 0.9485, 3.4, 0.947, 3.45, 0.945, 3.5, 0.943, 3.55, 0.9414, 3.6,
  0.94, 3.65, 0.9385, 3.7, 0.937, 3.75, 0.9355, 3.8, 0.934, 3.85, 0.9325, 3.9, 0.931, 3.95, 0.9295, 4, 0.928,
];
// biome-ignore format: a table
const RA4_ROWS = [
  0, 0.2283, 0.05, 0.2283, 0.1, 0.2282, 0.15, 0.2281, 0.2, 0.2281, 0.25, 0.2281, 0.3, 0.2281, 0.35, 0.2281, 0.4,
  0.2281, 0.45, 0.2281, 0.5, 0.2281, 0.55, 0.2281, 0.6, 0.2281, 0.65, 0.2281, 0.7, 0.2288, 0.725, 0.2296, 0.75,
  0.2307, 0.775, 0.232, 0.8, 0.2334, 0.825, 0.2359, 0.85, 0.2389, 0.875, 0.248, 0.9, 0.2604, 0.925, 0.2819, 0.95,
  0.3111, 0.975, 0.3496, 1, 0.3975, 1.025, 0.453, 1.05, 0.501, 1.075, 0.5476, 1.1, 0.5719, 1.125, 0.5895, 1.15,
  0.5943, 1.175, 0.5933, 1.2, 0.5881, 1.225, 0.581, 1.25, 0.5736, 1.275, 0.569, 1.3, 0.5651, 1.325, 0.5629, 1.35,
  0.5609, 1.375, 0.5591, 1.4, 0.5575, 1.425, 0.5558, 1.45, 0.5543, 1.475, 0.5527, 1.5, 0.5513, 1.525, 0.5499, 1.55,
  0.5485, 1.575, 0.5472, 1.6, 0.546, 1.625, 0.5449, 1.65, 0.5438, 1.675, 0.5428, 1.7, 0.5419, 1.725, 0.541, 1.75,
  0.5401, 1.775, 0.5393, 1.8, 0.5385, 1.825, 0.5377, 1.85, 0.5369, 1.875, 0.5361, 1.9, 0.5354, 1.925, 0.5346, 1.95,
  0.5338, 2, 0.5323, 2.1, 0.5294, 2.2, 0.5267, 2.3, 0.524, 2.4, 0.5216, 2.5, 0.5193, 2.6, 0.517, 2.65, 0.516, 2.7,
  0.5149, 2.8, 0.5129, 2.9, 0.5109, 3, 0.5091, 3.1, 0.5074, 3.2, 0.5058, 3.3, 0.5043, 3.4, 0.5029, 3.5, 0.5017, 3.6,
  0.5006, 3.7, 0.4995, 3.8, 0.4986, 3.9, 0.4977, 4, 0.4969,
];

const standard = (name: string, rows: readonly number[]): DragLaw =>
  dragLaw(
    name,
    Float64Array.from({ length: rows.length / 2 }, (_, j) => rows[2 * j]!),
    Float64Array.from({ length: rows.length / 2 }, (_, j) => rows[2 * j + 1]!),
  );

/** The G1 standard projectile (flat base, short blunt ogive; Ingalls's shape): Mach 0 to 5, 79 rows. Most published bullet ballistic coefficients are G1's. */
export const G1: DragLaw = /* @__PURE__ */ standard('G1', G1_ROWS);
/** The G2 standard projectile (Aberdeen J: conical nose, boat tail): Mach 0 to 5, 85 rows. */
export const G2: DragLaw = /* @__PURE__ */ standard('G2', G2_ROWS);
/** The G5 standard projectile (short boat tail, long tangent ogive): Mach 0 to 5, 76 rows. */
export const G5: DragLaw = /* @__PURE__ */ standard('G5', G5_ROWS);
/** The G7 standard projectile (long boat tail, long tangent ogive): Mach 0 to 5, 84 rows; the law for modern long-range boat-tail bullets. */
export const G7: DragLaw = /* @__PURE__ */ standard('G7', G7_ROWS);
/** Ingalls's table as the calculators carry it (GI): Mach 0 to 5, 81 rows. */
export const GI: DragLaw = /* @__PURE__ */ standard('GI', GI_ROWS);
/** The GS standard sphere: Mach 0 to 4, 81 rows. `SPHERE_DRAG` is the measured sphere this engine defaults to. */
export const GS: DragLaw = /* @__PURE__ */ standard('GS', GS_ROWS);
/** RA4, the .22 long rifle standard: Mach 0 to 4, 87 rows. */
export const RA4: DragLaw = /* @__PURE__ */ standard('RA4', RA4_ROWS);
