// Routes laid by the engine (entry `@margoengine/terrain/route-lay`, vehicle-library "Places" list): a rough line becomes a
// rail line on the terrain inside a design standard's limits, with clothoid transition curves, the cant for a design speed,
// its cuttings, embankments, viaducts, bridges and tunnels named as `RailTrack` structures, the graded ground under it and
// an earthwork account (volumes, mass-haul, cost); and a rough line becomes a sea lane through charted water, with depth
// from the place's data. Output is plain data that `RailTrack` and `seaLane` read; this module imports neither (the
// terrain package does not depend on physics).
//
// Primary sources, each opened and read on the page named (2026-12-06). The pages are the U.S. eCFR text as mirrored by
// Cornell LII (eCFR itself redirected to an interstitial host and was not read; the Cornell pages print the section text
// and its amendment line):
// - 49 CFR 213.57 "Curves; elevation and speed limitations" (https://www.law.cornell.edu/cfr/text/49/213.57, 78 FR 16101,
//   Mar. 13, 2013): outside-rail elevation at most 8 inches on Classes 1 and 2 and 7 inches on Classes 3 through 5;
//   Vmax = (Ea + Eu) / (0.0007 D) mph with Ea the elevation (inches), Eu the qualified cant deficiency (inches) and D the
//   degree of curvature; a vehicle is qualified for Eu up to 3 inches, over 3 inches needs FRA approval, over 3 up to 5
//   inches for any segment, over 5 only for identified segments. This module uses the formula as printed and its limits
//   (7 inches and 3 inches by default).
// - 49 CFR 213.9 "Classes of track: operating speed limits" (https://www.law.cornell.edu/cfr/text/49/213.9, 63 FR 34029,
//   June 22, 1998, as amended 85 FR 63388, Oct. 7, 2020): maximum passenger speeds Class 3 60 mph, Class 4 80, Class 5 90;
//   and 49 CFR 213.307 (https://www.law.cornell.edu/cfr/text/49/213.307): Class 6 110 mph, Class 7 125, Class 8 160, Class 9
//   220. 213.307 prints no cant limit; 213.329 (Class 6 and over elevation) could not be read, so no Class 6+ standard is
//   offered.
// Not read, so not claimed: the EU TSI INF (Regulation (EU) 1299/2014: EUR-Lex returned an empty body to every URL tried),
// EN 13803, UK Network Rail standards, AREMA. The FRA text read sets no minimum radius, no maximum grade and no transition
// length, cant gradient or rate-of-change limit; those are NOT from a primary source:
// - Radii and grades in `RAIL_STANDARDS` (the non-FRA ones, and the FRA ones' grade) are from Wikipedia ("Minimum railway
//   curve radius", https://en.wikipedia.org/wiki/Minimum_railway_curve_radius, "Ruling gradient", "Grade (slope)"; the
//   radius text there cites Ziegler 2005, "Results of railway history", The Shasta Route, p. 13, not opened, and the pages
//   are tagged as needing citations): 125 m general service, 160 m preferred on freight main lines, 4,000 m at 300 km/h,
//   2.2 percent (the 1850s Standard Grade, Vance 1995, not opened), 1.25 percent for a secondary main line, 2.5 percent on
//   LGV, 0.04 percent per degree of curve, HS1's 10,000 m vertical radius. Each standard's `source` says "secondary".
// - Transition limits (`comfort`): the cant ramp (1 in 400) and the rates of change of cant and of cant deficiency (50 mm/s
//   each) are authored defaults of typical practice with no source read; a standard sets its own. The clothoid (curvature
//   linear in distance, so cant and curvature rise together) is the Euler spiral: Wikipedia "Track transition curve"
//   (https://en.wikipedia.org/wiki/Track_transition_curve, read: "the superelevation and horizontal curvature both vary
//   linearly with distance along the track"; it prints no length formula). Our length is the longest of Ea / gradient,
//   Ea v / cant rate and Eu v / deficiency rate. The spiral's offset and tangent extension come from numerical
//   integration of the heading l^2 / (2 R L).
// - The degree of curve is the arc definition (100 feet of arc), D = 1746.38 m / R (the page's 10 degrees at 573.7 feet);
//   with it 213.57's 0.0007 constant implies a 60 inch (1.524 m) base, so `base` defaults to 1.524 m.
// - Under-keel clearance: Port Authority of NSW, Port of Eden, https://www.portauthoritynsw.com.au/port-of-eden/pilotage-navigation/navigation/:
//   "the under-keel clearance is not less than 10% of the vessel's deepest draft" (other ports set other figures, so
//   `underKeel` sets it).
// - The profile is `lower + w (upper - lower)` of the lower and upper grade-limited envelopes of the ground (each the exact
//   least or greatest curve of slope at most G under or over the ground, by two sweeps), within the grade limit by
//   construction; w is 0.5, or found by golden-section search (and the ends) to minimise the earthwork cost.
// - Earthwork: sections by average end area (a standard civil-engineering method; the mass-haul diagram is the running sum
//   of cut less fill). The haul is the integral of |M(s) - c| over the line with c the length-weighted median of the mass
//   ordinate, the least total haul when the ends take any surplus or deficit; borrow and waste are the net volume at the
//   ends. Free-haul distance and overhaul pricing are not modelled; the haul rate is per cubic metre-metre. The section
//   area is for level cross ground: a side-hill section is not integrated.
// - Authored defaults, not cited: formation width 8 m, side slope 1 vertical to 1.5 horizontal, cutting and embankment from
//   1 m, viaduct from 10 m, tunnel from 20 m of cutting, structures shorter than 20 m dropped, ballast 0.5 m.
const bad = (message: string) => new RangeError(`${message}; see https://margoengine.com/errors#route-lay`);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const G = 9.80665, INCH = 0.0254, MPH = 0.44704;

/** A design standard: the limits a line is laid within. */
export interface RailStandard {
  /** Smallest curve radius, metres. */
  readonly minRadius: number;
  /** Steepest grade, rise over run (0.022 is 2.2 percent). */
  readonly maxGrade: number;
  /** Grade reduced by this much per degree of curve (the arc definition) so a sharp curve is eased: 0.0004 is 0.04 percent. Default 0. */
  readonly gradeCompensation?: number;
  /** Smallest vertical curve radius, metres: the profile is smoothed until none is sharper. Default none. */
  readonly verticalRadius?: number;
  /** Design speed, m/s. With it the curves are canted and given transitions; a radius too small for it is refused. */
  readonly designSpeed?: number;
  /** Largest cant (outside rail raised), metres. Default 0.1778 (7 inches, 49 CFR 213.57 for Classes 3 to 5). */
  readonly maxCant?: number;
  /** Largest cant deficiency, metres. Default 0.0762 (3 inches, the qualified value of 213.57(c)). */
  readonly maxDeficiency?: number;
  /** Base across the rails, metres, for cant and its speed. Default 1.524 (what the 0.0007 constant of 213.57 implies). */
  readonly base?: number;
  /** Transition limits: the cant ramp as rise over run, and the rates of change of cant and of cant deficiency, metres per second. Defaults 1/400, 0.05, 0.05 (authored). */
  readonly comfort?: { readonly cantGradient?: number; readonly cantRate?: number; readonly deficiencyRate?: number };
  /** Where the numbers come from: primary (read in the text) or secondary. */
  readonly source?: string;
}

/** The FRA standard of a class: its passenger speed (49 CFR 213.9) with 213.57's 7 inch cant and 3 inch qualified deficiency. */
const fra = (mph: number, cls: number): RailStandard => {
  const v = mph * MPH, base = 1.524, maxCant = 7 * INCH, def = 3 * INCH;
  return Object.freeze({
    // The smallest radius whose cant plus deficiency limits carry the class speed: R = base v^2 / (g (Ea + Eu)).
    minRadius: (base * v * v) / (G * (maxCant + def)), maxGrade: 0.022, gradeCompensation: 0.0004, designSpeed: v, maxCant, maxDeficiency: def, base,
    source: `primary: 49 CFR 213.9 Class ${cls} passenger ${mph} mph, 213.57 7 inch cant and 3 inch qualified deficiency, minRadius derived from them; secondary: grade 2.2 percent and 0.04 percent per degree from Wikipedia (the FRA text sets no grade)`,
  });
};

/** Named standards. `source` says which numbers were read in primary text and which are secondary. */
export const RAIL_STANDARDS: Readonly<Record<string, RailStandard>> = Object.freeze({
  'fra-class-3': fra(60, 3),
  'fra-class-4': fra(80, 4),
  'fra-class-5': fra(90, 5),
  'na-general': Object.freeze({ minRadius: 125, maxGrade: 0.022, gradeCompensation: 0.0004, source: 'secondary: Wikipedia, North America 125 m minimum radius for general service; 2.2% Standard Grade; 0.04% per degree of curve' }),
  'na-freight-main': Object.freeze({ minRadius: 160, maxGrade: 0.022, gradeCompensation: 0.0004, source: 'secondary: Wikipedia, 160 m preferred minimum on freight main lines; grade as na-general' }),
  'secondary-main': Object.freeze({ minRadius: 160, maxGrade: 0.0125, gradeCompensation: 0.0004, source: 'secondary: Wikipedia, 1.25% ruling grade of a secondary main line; radius as na-freight-main' }),
  'high-speed-300': Object.freeze({ minRadius: 4000, maxGrade: 0.025, verticalRadius: 10000, source: 'secondary: Wikipedia, 4,000 m at 300 km/h (Chinese network), 2.5% LGV, 10,000 m vertical radius HS1' }),
});

/** Earthwork options: what the cut and fill cost, and whether the profile is moved to make it cheaper. */
export interface EarthworkOptions {
  /** Volume of fill placed per volume of cut dug (compaction: below 1 needs more cut). Default 1. */
  readonly fillFactor?: number;
  /** Search for the profile (between the lower and upper envelopes) of least cost. Default false (the middle, 0.5). */
  readonly optimise?: boolean;
  /** Prices per cubic metre of cut, of fill placed, of borrow and of waste, and per cubic metre-metre hauled. Default haul 1 and the rest 0 (least haul). */
  readonly rates?: { readonly cut?: number; readonly fill?: number; readonly haul?: number; readonly borrow?: number; readonly waste?: number };
}

/** Options of {@link layRail}. */
export interface LayRailOptions {
  /** The rough line, world `[x, z]` points, two or more. Its corners are rounded; its straights are kept. */
  readonly line: readonly (readonly [number, number])[];
  /** The ground height at world (x, z), metres. */
  readonly ground: (x: number, z: number) => number;
  /** A standard or the name of one in {@link RAIL_STANDARDS}. */
  readonly standard: RailStandard | keyof typeof RAIL_STANDARDS;
  /** Curve radius used at the corners, metres, at least the standard's minimum. Default the minimum. */
  readonly radius?: number;
  /** Distance between points along the track, metres, 1 to 100. Default 10. */
  readonly spacing?: number;
  /** The water surface height at world (x, z), or null where there is none: ground under water with the track above it is a bridge. */
  readonly water?: (x: number, z: number) => number | null;
  /** The structure name for a high structure over ground: `'viaduct'` (default) or `'trestle'` (timber, early eras). */
  readonly high?: 'viaduct' | 'trestle';
  /** Formation (the graded top) width, metres. Default 8 (authored). */
  readonly formationWidth?: number;
  /** Side slope, horizontal metres per vertical metre. Default 1.5 (authored). */
  readonly sideSlope?: number;
  /** Cutting deeper than this, metres, is a tunnel. Default 20 (authored). */
  readonly tunnelDepth?: number;
  /** Track higher than this above the ground, metres, is a viaduct or trestle. Default 10 (authored). */
  readonly viaductHeight?: number;
  /** Structures shorter than this, metres, are dropped. Default 20 (authored). */
  readonly minStructure?: number;
  /** Earthwork options. The account is always reported. */
  readonly earthwork?: EarthworkOptions;
  /** Use plain arcs, no transition and no cant, even when the standard has a design speed. Default false. */
  readonly noTransition?: boolean;
}

/** A structure on a laid line, by chainage (the plan distance from the start): `RailTrack`'s `structures`. */
export interface LaidStructure {
  readonly type: 'cutting' | 'embankment' | 'viaduct' | 'trestle' | 'bridge' | 'tunnel';
  readonly from: number;
  readonly to: number;
}

/** The earthwork of a laid line. Volumes in cubic metres, the haul in cubic metre-metres. */
export interface Earthwork {
  /** Cut dug and fill placed, in the ground's own volume. */
  readonly cut: number;
  readonly fill: number;
  /** Fill needing material from outside (borrow) and cut left over (waste), at the ends. */
  readonly borrow: number;
  readonly waste: number;
  /** The mass-haul ordinate at each point (running cut less fill times the factor) and the balance ordinate of least haul. */
  readonly mass: number[];
  readonly balance: number;
  /** Total haul, cubic metre-metres, and the mean distance each cubic metre of cut moved to fill (0 with no cut). */
  readonly haul: number;
  readonly meanHaul: number;
  /** The cost under the rates, and the profile mix used (0 the lower envelope, 1 the upper). */
  readonly cost: number;
  readonly mix: number;
}

/** A line laid on the terrain. `track` is what `RailTrack` takes. */
export interface LaidRail {
  /** `new RailTrack(laid.track)`: top of rail `[x, y, z]`, the plan distance as chainage, the cant (radians, positive raising the left rail) and the structures. */
  readonly track: { readonly points: [number, number, number][]; readonly chainage: number[]; readonly cant: number[]; readonly structures: LaidStructure[] };
  /** Plan length, metres. */
  readonly length: number;
  /** Each point's plan radius, metres (Infinity on a straight), and its signed curvature, 1/m (positive turning right). */
  readonly radius: number[];
  readonly curvature: number[];
  /** Each point's cant (metres of outside rail raised) and cant deficiency (metres) at the design speed; 0 with no design speed. */
  readonly elevation: number[];
  readonly deficiency: number[];
  /** Each corner: its line point, turn (radians, positive right), radius, transition length (0 with none), cant, deficiency and tangent length. */
  readonly corners: { readonly point: number; readonly turn: number; readonly radius: number; readonly transition: number; readonly cant: number; readonly deficiency: number; readonly tangent: number }[];
  /** The profile's grade at each point, rise over run. */
  readonly grade: number[];
  /** The ground height under each point and the formation's height above it (positive on fill, negative in cut; the rail is the ballast depth, 0.5 m, above the formation). */
  readonly ground: number[];
  readonly height: number[];
  /** The grade limit used at each point (eased on a sharp curve). */
  readonly gradeLimit: number[];
  readonly standard: RailStandard;
  readonly earthwork: Earthwork;
  /** The graded ground: the natural ground, cut or filled to the formation and its side slopes along the line. */
  graded(x: number, z: number): number;
  /** For `corridorBand`: the plan centreline and a half-width that covers the formation and a 2 m shoulder. */
  band(): { readonly centreline: [number, number][]; readonly halfWidth: number };
}

const DEG_OF_CURVE = 1746.38; // metres of radius at one degree of curve (100 ft of arc)

/** A clothoid of length `L` and end radius `R`: the point at distance `l` in the spiral's frame (x along the start tangent, y toward the turn), heading l^2 / (2 R L), by Simpson's rule. */
function clothoid(l: number, R: number, L: number): [number, number] {
  const m = Math.max(8, Math.ceil(l / 0.25) * 2), h = l / m;
  const c = (t: number) => Math.cos((t * t) / (2 * R * L)), s = (t: number) => Math.sin((t * t) / (2 * R * L));
  let x = c(0) + c(l), y = s(0) + s(l);
  for (let i = 1; i < m; i++) { x += c(i * h) * (i % 2 ? 4 : 2); y += s(i * h) * (i % 2 ? 4 : 2); }
  return [(x * h) / 3, (y * h) / 3];
}

/**
 * Lays a rough line on the terrain: corners rounded by clothoid transitions and arcs of the standard's radius (refused where
 * the legs are too short to hold them, or the radius too small for the design speed), the cant for the design speed within
 * the cant and deficiency limits, a profile no steeper than the grade (eased on sharp curves) that follows the ground, the
 * structures the cut and fill call for, the graded ground and the earthwork account.
 * @example
 * const laid = layRail({ line: [[0, 0], [4000, 0], [4000, 3000]], ground: (x) => 100 + 0.002 * x, standard: 'fra-class-4', radius: 1500 });
 * laid.corners[0].transition; // metres of clothoid at the corner
 * @throws RangeError for a line of fewer than two distinct points, a radius under the standard's, a radius that cannot carry the design speed, legs too short for a corner's transitions and arc, a non-finite ground height, or a profile that cannot keep the limits.
 */
export function layRail(options: LayRailOptions): LaidRail {
  if (!options || typeof options !== 'object') throw bad('layRail needs options');
  const standard = typeof options.standard === 'string' ? RAIL_STANDARDS[options.standard] : options.standard;
  if (!standard) throw bad(`unknown standard ${JSON.stringify(options.standard)}; use one of ${Object.keys(RAIL_STANDARDS).join(', ')} or give { minRadius, maxGrade }`);
  if (!(finite(standard.minRadius) && standard.minRadius > 0) || !(finite(standard.maxGrade) && standard.maxGrade > 0 && standard.maxGrade < 0.2))
    throw bad('a standard needs minRadius above 0 and maxGrade from 0 to 0.2');
  const comp = standard.gradeCompensation ?? 0;
  if (!(finite(comp) && comp >= 0)) throw bad('gradeCompensation is 0 or more');
  if (typeof options.ground !== 'function') throw bad('ground is a function (x, z) => height');
  const R = options.radius ?? standard.minRadius;
  if (!(finite(R) && R >= standard.minRadius - 1e-9)) throw bad(`radius ${String(R)} m is under the standard's minimum ${standard.minRadius} m`);
  const spacing = options.spacing ?? 10;
  if (!(finite(spacing) && spacing >= 1 && spacing <= 100)) throw bad('spacing is 1 to 100 metres');
  const line = options.line;
  if (!Array.isArray(line) || line.length < 2 || !line.every((p) => Array.isArray(p) && p.length === 2 && p.every(finite))) throw bad('line is two or more finite [x, z] points');
  const pts = line.filter((p, i) => i === 0 || Math.hypot(p[0] - line[i - 1]![0], p[1] - line[i - 1]![1]) > 1e-9) as [number, number][];
  if (pts.length < 2) throw bad('line needs two distinct points');
  const v = options.noTransition ? undefined : standard.designSpeed;
  if (v !== undefined && !(finite(v) && v > 0)) throw bad('designSpeed is above 0 m/s');
  const base = standard.base ?? 1.524, maxCant = standard.maxCant ?? 7 * INCH, maxDef = standard.maxDeficiency ?? 3 * INCH;
  if (!(finite(base) && base > 0 && finite(maxCant) && maxCant >= 0 && finite(maxDef) && maxDef >= 0)) throw bad('base, maxCant and maxDeficiency are metres, base above 0');
  const cg = standard.comfort?.cantGradient ?? 1 / 400, cr = standard.comfort?.cantRate ?? 0.05, dr = standard.comfort?.deficiencyRate ?? 0.05;
  if (!(finite(cg) && cg > 0 && finite(cr) && cr > 0 && finite(dr) && dr > 0)) throw bad('comfort limits are above 0');

  // Corners: a clothoid in, an arc, a clothoid out; the cant and transition length from the design speed.
  const dir = pts.slice(1).map((p, i) => Math.atan2(p[1] - pts[i]![1], p[0] - pts[i]![0]));
  const len = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1]));
  const turn = (k: number) => { let d = dir[k]! - dir[k - 1]!; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); return d; };
  interface Corner { delta: number; sign: number; L: number; Ea: number; Eu: number; theta: number; Ts: number; arc: number; Xs: number; Ys: number }
  const corner: (Corner | null)[] = pts.map((_, k) => {
    if (k === 0 || k === pts.length - 1) return null;
    const t = turn(k), delta = Math.abs(t), sign = Math.sign(t);
    if (delta < 1e-6) return { delta: 0, sign: 0, L: 0, Ea: 0, Eu: 0, theta: 0, Ts: 0, arc: 0, Xs: 0, Ys: 0 };
    let Ea = 0, Eu = 0, L = 0;
    if (v !== undefined) {
      const Eq = (base * v * v) / (G * R);
      Ea = Math.min(maxCant, Math.max(0, Eq - maxDef)); Eu = Eq - Ea;
      if (Eu > maxDef + 1e-9)
        throw bad(`a ${R} m curve at ${(v / MPH).toFixed(0)} mph needs ${(Eq / INCH).toFixed(1)} inches of cant plus deficiency; the limits give ${((maxCant + maxDef) / INCH).toFixed(1)} inches; the radius must be at least ${((base * v * v) / (G * (maxCant + maxDef))).toFixed(0)} m or the speed at most ${(Math.sqrt((G * R * (maxCant + maxDef)) / base) / MPH).toFixed(0)} mph`);
      L = Math.max(Ea / cg, (Ea * v) / cr, (Eu * v) / dr);
    }
    const theta = L / (2 * R), [Xs, Ys] = L > 0 ? clothoid(L, R, L) : [0, 0];
    const p = L > 0 ? Ys - R * (1 - Math.cos(theta)) : 0, q = L > 0 ? Xs - R * Math.sin(theta) : 0;
    const Ts = (R + p) * Math.tan(delta / 2) + q, arc = delta - 2 * theta;
    if (arc < 0) throw bad(`the corner at line point ${k} turns ${((delta * 180) / Math.PI).toFixed(1)} degrees, less than the ${((2 * theta * 180) / Math.PI).toFixed(1)} degrees its two ${L.toFixed(0)} m transitions use at ${R} m; use a larger radius, a lower speed or a bigger turn`);
    return { delta, sign, L, Ea, Eu, theta, Ts, arc, Xs, Ys };
  });
  const Tsk = (k: number) => corner[k]?.Ts ?? 0;
  for (let k = 1; k < pts.length - 1; k++) {
    const t = Tsk(k), after = len[k]! - (k + 1 < pts.length - 1 ? Tsk(k + 1) : 0), before = len[k - 1]! - (k - 1 >= 1 ? Tsk(k - 1) : 0);
    if (t > before + 1e-9 || t > after + 1e-9)
      throw bad(`the corner at line point ${k} turns ${((corner[k]!.delta * 180) / Math.PI).toFixed(1)} degrees and its ${R} m curve with transitions needs ${t.toFixed(0)} m of straight each side, but the legs leave ${Math.min(before, after).toFixed(0)} m; lengthen the legs or lower the radius`);
  }
  interface P { x: number; z: number; k: number; Ea: number }
  const plan: P[] = [];
  const push = (x: number, z: number, k: number, Ea: number) => {
    const last = plan[plan.length - 1];
    if (last && Math.hypot(last.x - x, last.z - z) < 1e-6) return; // a corner's end meeting the next straight's start
    plan.push({ x, z, k, Ea });
  };
  const straight = (x0: number, z0: number, x1: number, z1: number) => {
    const l = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(l / spacing));
    for (let i = 1; i <= n; i++) push(x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n, 0, 0);
  };
  const nrm = (h: number) => [-Math.sin(h), Math.cos(h)] as const;
  // A point in a frame at (ox, oz) heading h: x along it, y toward the side sg (+1 the side heading turns toward).
  const place = (x: number, y: number, ox: number, oz: number, h: number, sg: number) => {
    const n = nrm(h);
    return [ox + x * Math.cos(h) + sg * y * n[0], oz + x * Math.sin(h) + sg * y * n[1]] as const;
  };
  push(pts[0]![0], pts[0]![1], 0, 0);
  let cx = pts[0]![0], cz = pts[0]![1];
  for (let k = 1; k < pts.length; k++) {
    const c = k < pts.length - 1 ? corner[k]! : null, phi = dir[k - 1]!;
    const T = c ? c.Ts : 0, ex = pts[k]![0] - Math.cos(phi) * T, ez = pts[k]![1] - Math.sin(phi) * T;
    straight(cx, cz, ex, ez);
    cx = ex; cz = ez;
    if (!c || c.delta === 0) continue;
    const sg = c.sign, kap = 1 / R;
    let sx = cx, sz = cz;
    if (c.L > 0) {
      const m = Math.max(2, Math.ceil(c.L / spacing));
      for (let i = 1; i <= m; i++) {
        const l = (c.L * i) / m, [xx, yy] = clothoid(l, R, c.L), [wx, wz] = place(xx, yy, cx, cz, phi, sg);
        push(wx, wz, (sg * l * kap) / c.L, (sg * c.Ea * l) / c.L);
      }
      [sx, sz] = place(c.Xs, c.Ys, cx, cz, phi, sg);
    }
    const h1 = phi + sg * c.theta, m = Math.max(2, Math.ceil((R * c.arc) / spacing));
    const centre = [sx + sg * nrm(h1)[0] * R, sz + sg * nrm(h1)[1] * R] as const;
    for (let i = 1; i <= m; i++) {
      const hh = h1 + sg * ((c.arc * i) / m);
      push(centre[0] - sg * nrm(hh)[0] * R, centre[1] - sg * nrm(hh)[1] * R, sg * kap, sg * c.Ea);
    }
    const phi2 = phi + sg * c.delta, P1x = pts[k]![0] + Math.cos(phi2) * c.Ts, P1z = pts[k]![1] + Math.sin(phi2) * c.Ts;
    if (c.L > 0) {
      // The exit spiral is the entry spiral run backward from the exit tangent point, turning the other way.
      const mm = Math.max(2, Math.ceil(c.L / spacing)), back: P[] = [];
      for (let i = 0; i < mm; i++) {
        const l = (c.L * i) / mm, [xx, yy] = clothoid(l, R, c.L), [wx, wz] = place(xx, yy, P1x, P1z, phi2 + Math.PI, -sg);
        back.push({ x: wx, z: wz, k: (sg * l * kap) / c.L, Ea: (sg * c.Ea * l) / c.L });
      }
      for (let i = mm - 1; i >= 1; i--) push(back[i]!.x, back[i]!.z, back[i]!.k, back[i]!.Ea);
    }
    push(P1x, P1z, 0, 0);
    cx = P1x; cz = P1z;
  }
  const n = plan.length, s: number[] = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1]! + Math.hypot(plan[i]!.x - plan[i - 1]!.x, plan[i]!.z - plan[i - 1]!.z));
  const radius = plan.map((p) => (p.k === 0 ? Infinity : 1 / Math.abs(p.k)));
  const g = plan.map((p, i) => {
    const h = options.ground(p.x, p.z);
    if (!finite(h)) throw bad(`the ground height at plan point ${i} (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) is not finite`);
    return h;
  });
  // Grade limit per point, eased on a sharp curve; the limit between two points is the lesser of theirs.
  const limit = plan.map((_, i) => Math.max(0, standard.maxGrade - (Number.isFinite(radius[i]!) ? (comp * DEG_OF_CURVE) / radius[i]! : 0)));
  if (limit.some((l) => !(l > 0))) throw bad(`the grade compensation leaves no grade on a ${R} m curve (${comp * 100} percent per degree of curve against ${standard.maxGrade * 100} percent); give a smaller gradeCompensation or a larger radius`);
  const seg = (i: number) => Math.min(limit[i]!, limit[i + 1]!) * (s[i + 1]! - s[i]!);
  const lower = (h: number[]) => { const o = h.slice(); for (let i = 1; i < n; i++) o[i] = Math.min(o[i]!, o[i - 1]! + seg(i - 1)); for (let i = n - 2; i >= 0; i--) o[i] = Math.min(o[i]!, o[i + 1]! + seg(i)); return o; };
  const upper = (h: number[]) => { const o = h.slice(); for (let i = 1; i < n; i++) o[i] = Math.max(o[i]!, o[i - 1]! - seg(i - 1)); for (let i = n - 2; i >= 0; i--) o[i] = Math.max(o[i]!, o[i + 1]! - seg(i)); return o; };
  const lo = lower(g), up = upper(g);
  const mix = (w: number) => lo.map((a, i) => a + w * (up[i]! - a));

  // Earthwork: section areas by the level-ground trapezoid d (b + s d); average end area; mass-haul with the least-haul balance.
  const form = options.formationWidth ?? 8, slope = options.sideSlope ?? 1.5;
  if (!(finite(form) && form > 0) || !(finite(slope) && slope > 0)) throw bad('formationWidth and sideSlope are above 0');
  const ballast = 0.5, ew = options.earthwork ?? {}, ff = ew.fillFactor ?? 1;
  if (!(finite(ff) && ff > 0)) throw bad('fillFactor is above 0');
  const rates = { cut: 0, fill: 0, haul: 1, borrow: 0, waste: 0, ...(ew.rates ?? {}) };
  if (!Object.values(rates).every((r) => finite(r) && r >= 0)) throw bad('earthwork rates are 0 or more');
  const account = (y: number[]) => {
    const cutA: number[] = [], fillA: number[] = [];
    for (let i = 0; i < n; i++) {
      const d = g[i]! - y[i]!;
      cutA.push(d > 0 ? d * (form + slope * d) : 0); fillA.push(d < 0 ? -d * (form - slope * d) : 0);
    }
    let cut = 0, fill = 0;
    const mass = [0], dm: number[] = [];
    for (let i = 0; i < n - 1; i++) {
      const ds = s[i + 1]! - s[i]!, vc = ((cutA[i]! + cutA[i + 1]!) / 2) * ds, vf = ((fillA[i]! + fillA[i + 1]!) / 2) * ds;
      cut += vc; fill += vf; dm.push(ds); mass.push(mass[i]! + vc - ff * vf);
    }
    // Least haul: c is the median of the mass ordinate weighted by interval length (the L1 minimiser).
    const ord = dm.map((ds, i) => ({ m: (mass[i]! + mass[i + 1]!) / 2, ds })).sort((a, b) => a.m - b.m);
    const half = dm.reduce((a, b) => a + b, 0) / 2;
    let acc = 0, balance = ord[0]!.m;
    for (const o of ord) { acc += o.ds; balance = o.m; if (acc >= half) break; }
    let haul = 0;
    for (let i = 0; i < dm.length; i++) haul += Math.abs((mass[i]! + mass[i + 1]!) / 2 - balance) * dm[i]!;
    const net = mass[n - 1]!, waste = Math.max(0, net), borrow = Math.max(0, -net);
    const cost = cut * rates.cut + fill * rates.fill + haul * rates.haul + borrow * rates.borrow + waste * rates.waste;
    return { cut, fill, mass, balance, haul, borrow, waste, cost };
  };
  let w = 0.5;
  if (ew.optimise) {
    const phi = (Math.sqrt(5) - 1) / 2;
    let a = 0, b = 1, c1 = b - phi * (b - a), c2 = a + phi * (b - a), f1 = account(mix(c1)).cost, f2 = account(mix(c2)).cost;
    for (let it = 0; it < 40; it++) {
      if (f1 < f2) { b = c2; c2 = c1; f2 = f1; c1 = b - phi * (b - a); f1 = account(mix(c1)).cost; }
      else { a = c1; c1 = c2; f1 = f2; c2 = a + phi * (b - a); f2 = account(mix(c2)).cost; }
    }
    w = (a + b) / 2;
    // The cost need not be unimodal in w, so the ends and the middle are tried too.
    for (const t of [0, 0.5, 1]) if (account(mix(t)).cost < account(mix(w)).cost) w = t;
  }
  let y = mix(w);
  // Smooth until the vertical radius holds (the second difference of the grade over the run), re-imposing the grade each pass.
  if (standard.verticalRadius !== undefined) {
    const Rv = standard.verticalRadius;
    if (!(finite(Rv) && Rv > 0)) throw bad('verticalRadius is above 0');
    const sharpest = (h: number[]) => { let worst = 0; for (let i = 1; i < n - 1; i++) { const d0 = s[i]! - s[i - 1]!, d1 = s[i + 1]! - s[i]!; const k = Math.abs((h[i + 1]! - h[i]!) / d1 - (h[i]! - h[i - 1]!) / d0) / ((d0 + d1) / 2); worst = Math.max(worst, k); } return worst; };
    let passes = 0;
    while (sharpest(y) > 1 / Rv && passes < 4000) {
      const o = y.slice();
      for (let i = 1; i < n - 1; i++) o[i] = (y[i - 1]! + 2 * y[i]! + y[i + 1]!) / 4;
      const l2 = lower(o), u2 = upper(o);
      y = l2.map((a, i) => (a + u2[i]!) / 2);
      passes++;
    }
    if (sharpest(y) > (1 / Rv) * 1.0001) throw bad(`the profile cannot be smoothed to a ${Rv} m vertical radius in ${passes} passes; lengthen the line or spacing`);
  }
  const grade = y.map((h, i) => (i === 0 ? (y[1]! - h) / (s[1]! - s[0]!) : (h - y[i - 1]!) / (s[i]! - s[i - 1]!)));
  for (let i = 1; i < n; i++)
    if (Math.abs(grade[i]!) > Math.min(limit[i - 1]!, limit[i]!) * (1 + 1e-9) + 1e-12) throw bad(`the profile is ${(Math.abs(grade[i]!) * 100).toFixed(2)} percent at point ${i}, over the ${(Math.min(limit[i - 1]!, limit[i]!) * 100).toFixed(2)} percent limit`);
  const height = y.map((h, i) => h - g[i]!);
  const final = account(y);

  // Structures.
  const tunnelDepth = options.tunnelDepth ?? 20, viaduct = options.viaductHeight ?? 10, minLen = options.minStructure ?? 20;
  const typeAt = (i: number): LaidStructure['type'] | null => {
    const d = height[i]!, wl = options.water?.(plan[i]!.x, plan[i]!.z);
    if (wl !== null && wl !== undefined && wl > g[i]! + 0.3 && y[i]! + ballast > wl) return 'bridge';
    if (d <= -tunnelDepth) return 'tunnel';
    if (d <= -1) return 'cutting';
    if (d >= viaduct) return options.high ?? 'viaduct';
    if (d >= 1) return 'embankment';
    return null;
  };
  const structures: LaidStructure[] = [];
  for (let i = 0; i < n; ) {
    const t = typeAt(i);
    let j = i;
    while (j + 1 < n && typeAt(j + 1) === t) j++;
    if (t && s[j]! - s[i]! >= minLen) structures.push({ type: t, from: s[i]!, to: s[j]! });
    i = j + 1;
  }
  const graded = (x: number, z: number): number => {
    let best = Infinity, at = 0, frac = 0;
    for (let i = 0; i < n - 1; i++) {
      const ax = plan[i]!.x, az = plan[i]!.z, dx = plan[i + 1]!.x - ax, dz = plan[i + 1]!.z - az, l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
      if (d < best) (best = d), (at = i), (frac = t);
    }
    const natural = options.ground(x, z), top = y[at]! + (y[at + 1]! - y[at]!) * frac;
    const centreCut = (g[at]! + (g[at + 1]! - g[at]!) * frac) > top;
    const off = Math.max(0, best - form / 2);
    if (centreCut) return Math.min(natural, top + off / slope);
    return Math.max(natural, top - off / slope);
  };
  const elevation = plan.map((p) => Math.abs(p.Ea));
  const deficiency = plan.map((p, i) => (v !== undefined && p.k !== 0 ? Math.max(0, (base * v * v * Math.abs(p.k)) / G - elevation[i]!) : 0));
  const corners = corner.flatMap((c, k) => (c && c.delta > 0 ? [{ point: k, turn: c.sign * c.delta, radius: R, transition: c.L, cant: c.Ea, deficiency: c.Eu, tangent: c.Ts }] : []));
  const moved = Math.min(final.cut, final.fill * ff);
  return {
    track: { points: plan.map((p, i) => [p.x, y[i]! + ballast, p.z] as [number, number, number]), chainage: s, cant: plan.map((p) => Math.atan(p.Ea / base)), structures },
    length: s[n - 1]!, radius, curvature: plan.map((p) => p.k), elevation, deficiency, corners,
    grade, ground: g, height, gradeLimit: limit, standard,
    earthwork: Object.freeze({ cut: final.cut, fill: final.fill, borrow: final.borrow, waste: final.waste, mass: final.mass, balance: final.balance, haul: final.haul, meanHaul: moved > 0 ? final.haul / moved : 0, cost: final.cost, mix: w }),
    graded, band: () => ({ centreline: plan.map((p) => [p.x, p.z] as [number, number]), halfWidth: form / 2 + 2 }),
  };
}

/** Options of {@link layLane}. */
export interface LayLaneOptions {
  /** The rough route, world `[x, z]` points, two or more: the start, any points to pass near, the goal. */
  readonly waypoints: readonly (readonly [number, number])[];
  /** The charted water depth at world (x, z), metres: 0 or less on land. */
  readonly depth: (x: number, z: number) => number;
  /** The ship's deepest draught, metres, above 0. */
  readonly draught: number;
  /** The ship's beam, metres, above 0. The lane is kept 2 beams clear each side unless `width` says otherwise. */
  readonly beam: number;
  /** Least clearance under the keel, metres. Default 10 percent of the draught (Port Authority of NSW, Eden). */
  readonly underKeel?: number;
  /** Turning radius at the corners, metres. Default 0 (the ship's own autopilot rounds them). */
  readonly turnRadius?: number;
  /** The lane's width, metres. Default 4 beams. */
  readonly width?: number;
  /** Grid cell, metres. Default one eighth of the beam's lane width rounded up to a whole metre, at least 1. */
  readonly cell?: number;
  /** Margin round the waypoints' box that the search may use, metres. Default 20 percent of the box's longer side. */
  readonly margin?: number;
}

/** A lane laid through charted water: spread into `seaLane`. */
export interface LaidLane {
  readonly waypoints: [number, number][];
  readonly width: number;
  /** The least depth on each leg, metres. */
  readonly legs: { readonly width: number; readonly depth: number }[];
  /** The least depth along the whole lane, metres, and the depth the ship needs (draught plus under-keel). */
  readonly depth: number;
  readonly needed: number;
  readonly radius: number;
}

/**
 * Lays a sea lane: a path between the waypoints through water deep enough for `draught` plus its under-keel clearance,
 * kept clear of shoals by half the lane's width, by A* on a grid, pulled straight where the water allows; every leg's least
 * depth is reported.
 * @example
 * const lane = layLane({ waypoints: [[0, 0], [4000, 0]], depth: (x, z) => (Math.abs(z) < 300 ? 12 : 2), draught: 6, beam: 18 });
 * // seaLane({ waypoints: lane.waypoints, width: lane.width, depth: lane.depth })
 * @throws RangeError for bad inputs, a waypoint on water too shallow for the ship, or no path through deep enough water.
 */
export function layLane(options: LayLaneOptions): LaidLane {
  if (!options || typeof options !== 'object') throw bad('layLane needs options');
  const { waypoints, depth, draught, beam } = options;
  if (!Array.isArray(waypoints) || waypoints.length < 2 || !waypoints.every((p) => Array.isArray(p) && p.length === 2 && p.every(finite))) throw bad('waypoints are two or more finite [x, z] points');
  if (typeof depth !== 'function') throw bad('depth is a function (x, z) => metres');
  if (!(finite(draught) && draught > 0) || !(finite(beam) && beam > 0)) throw bad('draught and beam are metres above 0');
  const keel = options.underKeel ?? 0.1 * draught;
  if (!(finite(keel) && keel >= 0)) throw bad('underKeel is 0 or more metres');
  const need = draught + keel, width = options.width ?? 4 * beam, turn = options.turnRadius ?? 0;
  if (!(finite(width) && width > 0) || !(finite(turn) && turn >= 0)) throw bad('width is above 0 and turnRadius 0 or more');
  const half = width / 2;
  const ok = (x: number, z: number) => {
    if (!(depth(x, z) >= need)) return false;
    for (let k = 0; k < 8; k++) if (!(depth(x + half * Math.cos((k * Math.PI) / 4), z + half * Math.sin((k * Math.PI) / 4)) >= need)) return false;
    return true;
  };
  waypoints.forEach((p, i) => { if (!ok(p[0], p[1])) throw bad(`waypoint ${i} (${p[0]}, ${p[1]}) is not on water of ${need.toFixed(1)} m (draught ${draught} m plus ${keel.toFixed(1)} m under the keel) with ${half.toFixed(0)} m clear each side; move it or give the ship less draught`); });
  const xs = waypoints.map((p) => p[0]), zs = waypoints.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const margin = options.margin ?? 0.2 * Math.max(x1 - x0, z1 - z0, 100);
  const cell = options.cell ?? Math.max(1, Math.ceil(width / 8));
  const bx = x0 - margin, bz = z0 - margin, W = Math.ceil((x1 - x0 + 2 * margin) / cell) + 1, H = Math.ceil((z1 - z0 + 2 * margin) / cell) + 1;
  if (W * H > 4e6) throw bad(`the search grid would be ${W} by ${H} cells; give a larger cell or a smaller margin`);
  const passable = new Int8Array(W * H).fill(-1);
  const can = (i: number, j: number) => { const k = j * W + i; if (passable[k]! < 0) passable[k] = ok(bx + i * cell, bz + j * cell) ? 1 : 0; return passable[k] === 1; };
  const cellOf = (p: readonly [number, number]): [number, number] => [Math.round((p[0] - bx) / cell), Math.round((p[1] - bz) / cell)];
  const clear = (a: readonly [number, number], b: readonly [number, number]) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.ceil(l / (cell / 2)));
    for (let i = 0; i <= m; i++) if (!ok(a[0] + ((b[0] - a[0]) * i) / m, a[1] + ((b[1] - a[1]) * i) / m)) return false;
    return true;
  };
  const route: [number, number][] = [[waypoints[0]![0], waypoints[0]![1]]];
  for (let w = 1; w < waypoints.length; w++) {
    const from = route[route.length - 1]!, to = waypoints[w]!;
    let path: [number, number][];
    if (clear(from, to)) path = [[to[0], to[1]]];
    else path = search(from, to);
    route.push(...path);
  }
  function search(a: readonly [number, number], b: readonly [number, number]): [number, number][] {
    const [ai, aj] = cellOf(a), [bi, bj] = cellOf(b);
    const g = new Float64Array(W * H).fill(Infinity), came = new Int32Array(W * H).fill(-1), done = new Uint8Array(W * H);
    const heap: [number, number][] = [];
    const up = (k: number) => { while (k > 0) { const p = (k - 1) >> 1; if (heap[p]![0] <= heap[k]![0]) break; [heap[p], heap[k]] = [heap[k]!, heap[p]!]; k = p; } };
    const down = (k: number) => { for (;;) { let m = k; for (const c of [2 * k + 1, 2 * k + 2]) if (c < heap.length && heap[c]![0] < heap[m]![0]) m = c; if (m === k) break; [heap[m], heap[k]] = [heap[k]!, heap[m]!]; k = m; } };
    const h = (i: number, j: number) => Math.hypot(i - bi, j - bj) * cell;
    const start = aj * W + ai; g[start] = 0; heap.push([h(ai, aj), start]);
    while (heap.length) {
      const [, k] = heap[0]!; const last = heap.pop()!; if (heap.length) { heap[0] = last; down(0); }
      if (done[k]) continue; done[k] = 1;
      const i = k % W, j = (k / W) | 0;
      if (i === bi && j === bj) break;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue;
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H || !can(ni, nj)) continue;
        const nk = nj * W + ni, c = g[k]! + Math.hypot(di, dj) * cell;
        if (c < g[nk]!) { g[nk] = c; came[nk] = k; heap.push([c + h(ni, nj), nk]); up(heap.length - 1); }
      }
    }
    const goal = bj * W + bi;
    if (came[goal]! < 0 && goal !== start) throw bad(`no way through water of ${need.toFixed(1)} m from (${a[0]}, ${a[1]}) to (${b[0]}, ${b[1]}); a shoal or the land closes it, or the margin ${margin.toFixed(0)} m is too small`);
    const cells: [number, number][] = [];
    for (let k = goal; k >= 0; k = came[k]!) { cells.push([bx + (k % W) * cell, bz + ((k / W) | 0) * cell]); if (k === start) break; }
    cells.reverse();
    cells[0] = [a[0], a[1]]; cells[cells.length - 1] = [b[0], b[1]];
    // Pull straight: from each kept point, the farthest later point it can see.
    const out: [number, number][] = [];
    let at = 0;
    while (at < cells.length - 1) {
      let far = at + 1;
      for (let k = cells.length - 1; k > at + 1; k--) if (clear(cells[at]!, cells[k]!)) { far = k; break; }
      out.push(cells[far]!);
      at = far;
    }
    return out;
  }
  // The same corner twice, or a point on the line of its neighbours, is dropped.
  const lane = route.filter((p, i) => i === 0 || Math.hypot(p[0] - route[i - 1]![0], p[1] - route[i - 1]![1]) > 1e-9);
  if (turn > 0) {
    for (let i = 1; i < lane.length - 1; i++) {
      const a = lane[i - 1]!, b = lane[i]!, c = lane[i + 1]!;
      const d1 = Math.atan2(b[1] - a[1], b[0] - a[0]), d2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
      let t = d2 - d1; t -= 2 * Math.PI * Math.round(t / (2 * Math.PI));
      const tang = turn * Math.tan(Math.abs(t) / 2);
      if (tang > 0 && (tang > Math.hypot(b[0] - a[0], b[1] - a[1]) || tang > Math.hypot(c[0] - b[0], c[1] - b[1])))
        throw bad(`the corner at lane point ${i} needs ${tang.toFixed(0)} m of straight each side for a ${turn} m turning radius; the water allows less. Give a smaller turnRadius or widen the channel`);
      // The rounded corner cuts inside the water the corner's sides use: its mid-point must still be deep enough.
      const mx = b[0] + ((a[0] - b[0]) / Math.hypot(a[0] - b[0], a[1] - b[1]) + (c[0] - b[0]) / Math.hypot(c[0] - b[0], c[1] - b[1])) * (turn / Math.cos(Math.abs(t) / 2) - turn) * 0.5;
      const mz = b[1] + ((a[1] - b[1]) / Math.hypot(a[0] - b[0], a[1] - b[1]) + (c[1] - b[1]) / Math.hypot(c[0] - b[0], c[1] - b[1])) * (turn / Math.cos(Math.abs(t) / 2) - turn) * 0.5;
      if (!ok(mx, mz)) throw bad(`the ${turn} m turn at lane point ${i} leaves the deep water; give a smaller turnRadius`);
    }
  }
  const legs = lane.slice(1).map((p, i) => {
    const a = lane[i]!, l = Math.hypot(p[0] - a[0], p[1] - a[1]), m = Math.max(1, Math.ceil(l / (cell / 2)));
    let least = Infinity;
    for (let k = 0; k <= m; k++) least = Math.min(least, depth(a[0] + ((p[0] - a[0]) * k) / m, a[1] + ((p[1] - a[1]) * k) / m));
    return { width, depth: least };
  });
  return { waypoints: lane, width, legs, depth: Math.min(...legs.map((l) => l.depth)), needed: need, radius: turn };
}
