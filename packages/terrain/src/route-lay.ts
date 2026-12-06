// Routes laid by the engine (entry `@margoengine/terrain/route-lay`, vehicle-library "Places" list): a rough line becomes a
// rail line on the terrain inside a design standard's curve and grade limits, with its cuttings, embankments, viaducts,
// bridges and tunnels named as `RailTrack` structures and the graded ground under it; and a rough line becomes a sea lane
// through charted water, with depth from the place's data. Output is plain data that `railTrack` and `seaLane` read; this
// module imports neither (the terrain package does not depend on physics).
//
// Sources, each read on the page named (2026-12-06; a number with no source here is an authored default and says so):
// - Minimum radii: Wikipedia, "Minimum railway curve radius", https://en.wikipedia.org/wiki/Minimum_railway_curve_radius:
//   North American rail network 160 m "preferred minimum on freight main lines", 125 m "minimum radius for general
//   service", 87.8 m absolute minimum; the Chinese high-speed network 4,000 m at 300 km/h. Its tables are tagged there as
//   needing citations; the NA text cites Ziegler (2005), "Results of railway history", The Shasta Route, p. 13.
// - Grades: Wikipedia, "Ruling gradient", https://en.wikipedia.org/wiki/Ruling_gradient: the Standard Grade of the 1850s,
//   116 feet per mile or 2.2 percent (Vance, J. E. Jr. 1995); curve compensation "0.04 per cent per degree of curve"
//   (a US measure, a 10-degree curve of radius 573.7 feet needing 0.4 percent less); Wikipedia, "Grade (slope)",
//   https://en.wikipedia.org/wiki/Grade_(slope): 2.5 percent on LGV Atlantique and LGV Nord, 1.25 percent for a secondary
//   main line (Wellington Bank), 1 percent on the Settle and Carlisle line. The degree of curve here is the arc
//   definition, 100 feet of arc: D = 5729.578 ft / R = 1746.38 m / R, which gives the page's 10 degrees at about 573 ft.
// - Vertical curves: High Speed 1's minimum vertical curve radius 10,000 m (HS1 Ltd register, Harvey and Schofield 2009,
//   p. 19, as printed in "Minimum railway curve radius").
// - Under-keel clearance: Port Authority of NSW, Port of Eden, "Drafts and Underkeel Clearance",
//   https://www.portauthoritynsw.com.au/port-of-eden/pilotage-navigation/navigation/: "the under-keel clearance is not
//   less than 10% of the vessel's deepest draft" in the navigational channels (other ports set other figures: 15 percent
//   at Hong Kong Kwai Chung, per a search result not opened here, so the 10 percent is a default and `underKeel` sets it).
// - The profile is the mean of the lower and upper grade-limited envelopes of the ground (each the exact least or greatest
//   curve of slope at most G that stays under or over the ground, Lipschitz envelopes, computed by two sweeps), so it is
//   within the grade limit by construction and balances cut against fill. Our own method; the cut and fill balance is not
//   an earthwork optimisation (no haul cost is minimised).
// - Not modelled, and said so: transition curves (the plan is straight and circular arcs), the speed's cant and transition
//   length, an exact vertical-curve length (the profile is smoothed until `verticalRadius`, if given, holds), drainage.
// - Authored defaults, not cited: formation width 8 m, side slope 1 vertical to 1.5 horizontal, cutting and embankment from
//   1 m, viaduct from 10 m, tunnel from 20 m of cutting, structures shorter than 20 m dropped, ballast 0.5 m.
const bad = (message: string) => new RangeError(`${message}; see https://margoengine.com/errors#route-lay`);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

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
  /** Where the numbers come from. */
  readonly source?: string;
}

/** Named standards, each number read on the page its `source` names. */
export const RAIL_STANDARDS: Readonly<Record<string, RailStandard>> = Object.freeze({
  'na-general': Object.freeze({ minRadius: 125, maxGrade: 0.022, gradeCompensation: 0.0004, source: 'North America: 125 m minimum radius for general service (Minimum railway curve radius); 2.2% Standard Grade of the 1850s and 0.04% per degree of curve (Ruling gradient)' }),
  'na-freight-main': Object.freeze({ minRadius: 160, maxGrade: 0.022, gradeCompensation: 0.0004, source: 'North America: 160 m preferred minimum on freight main lines (Minimum railway curve radius); grade as na-general' }),
  'secondary-main': Object.freeze({ minRadius: 160, maxGrade: 0.0125, gradeCompensation: 0.0004, source: '1.25% ruling grade of a secondary main line (Grade (slope)); radius as na-freight-main' }),
  'high-speed-300': Object.freeze({ minRadius: 4000, maxGrade: 0.025, verticalRadius: 10000, source: '4,000 m at 300 km/h (Chinese network, Minimum railway curve radius); 2.5% LGV (Grade (slope)); 10,000 m vertical radius, HS1' }),
});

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
}

/** A structure on a laid line, by chainage (the plan distance from the start): `RailTrack`'s `structures`. */
export interface LaidStructure {
  readonly type: 'cutting' | 'embankment' | 'viaduct' | 'trestle' | 'bridge' | 'tunnel';
  readonly from: number;
  readonly to: number;
}

/** A line laid on the terrain. `track` is what `railTrack` takes. */
export interface LaidRail {
  /** `railTrack(laid.track)`: top of rail `[x, y, z]`, the plan distance as chainage, and the structures. */
  readonly track: { readonly points: [number, number, number][]; readonly chainage: number[]; readonly structures: LaidStructure[] };
  /** Plan length, metres. */
  readonly length: number;
  /** The radius of each point's plan curve, metres (Infinity on a straight). */
  readonly radius: number[];
  /** The profile's grade at each point, rise over run. */
  readonly grade: number[];
  /** The ground height under each point and the track's height above it (positive on fill, negative in cut). */
  readonly ground: number[];
  readonly height: number[];
  /** The grade limit used at each point (eased on a sharp curve). */
  readonly gradeLimit: number[];
  readonly standard: RailStandard;
  /** The graded ground: the natural ground, cut or filled to the formation and its side slopes along the line. */
  graded(x: number, z: number): number;
  /** For `corridorBand`: the plan centreline and a half-width that covers the formation and a 2 m shoulder. */
  band(): { readonly centreline: [number, number][]; readonly halfWidth: number };
}

const DEG_OF_CURVE = 1746.38; // metres of radius at one degree of curve (100 ft of arc)

/**
 * Lays a rough line on the terrain: corners rounded by arcs of the standard's radius (refused where the legs are too short
 * to hold them), a profile at most as steep as the standard's grade (eased on sharp curves) that follows the ground, and
 * the structures the cut and fill call for.
 * @example
 * const laid = layRail({ line: [[0, 0], [2000, 0], [2000, 1500]], ground: (x, z) => 50 + 0.002 * x, standard: 'na-general' });
 * laid.track.structures; // cuttings, embankments... by chainage
 * @throws RangeError for a line of fewer than two distinct points, a radius under the standard's, legs too short for their
 * corner's arc, a non-finite ground height, a standard no grade can be laid in, or a profile that cannot keep the limits.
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
  if (!(finite(R) && R >= standard.minRadius)) throw bad(`radius ${String(R)} m is under the standard's minimum ${standard.minRadius} m`);
  const spacing = options.spacing ?? 10;
  if (!(finite(spacing) && spacing >= 1 && spacing <= 100)) throw bad('spacing is 1 to 100 metres');
  const line = options.line;
  if (!Array.isArray(line) || line.length < 2 || !line.every((p) => Array.isArray(p) && p.length === 2 && p.every(finite))) throw bad('line is two or more finite [x, z] points');
  const pts = line.filter((p, i) => i === 0 || Math.hypot(p[0] - line[i - 1]![0], p[1] - line[i - 1]![1]) > 1e-9) as [number, number][];
  if (pts.length < 2) throw bad('line needs two distinct points');

  // Plan: straights joined by tangent arcs of radius R.
  const dir = pts.slice(1).map((p, i) => Math.atan2(p[1] - pts[i]![1], p[0] - pts[i]![0]));
  const len = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1]));
  const turn = (k: number) => { let d = dir[k]! - dir[k - 1]!; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI)); return d; };
  const tangent = (k: number) => (Math.abs(turn(k)) < 1e-6 ? 0 : R * Math.tan(Math.abs(turn(k)) / 2));
  for (let k = 1; k < pts.length - 1; k++) {
    const t = tangent(k), after = len[k]! - (k + 1 < pts.length - 1 ? tangent(k + 1) : 0);
    const before = len[k - 1]! - (k - 1 >= 1 ? tangent(k - 1) : 0);
    if (t > before + 1e-9 || t > after + 1e-9)
      throw bad(`the corner at line point ${k} turns ${(Math.abs(turn(k)) / Math.PI * 180).toFixed(1)} degrees and a ${R} m arc needs ${t.toFixed(0)} m of straight each side, but the legs leave ${Math.min(before, after).toFixed(0)} m; lengthen the legs or lower the radius`);
  }
  const plan: { x: number; z: number; r: number }[] = [];
  const push = (x: number, z: number, r: number) => plan.push({ x, z, r });
  const straight = (x0: number, z0: number, x1: number, z1: number) => {
    const l = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(l / spacing));
    for (let i = 1; i <= n; i++) push(x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n, Infinity);
  };
  push(pts[0]![0], pts[0]![1], Infinity);
  let cx = pts[0]![0], cz = pts[0]![1];
  for (let k = 1; k < pts.length; k++) {
    const t1 = k < pts.length - 1 ? tangent(k) : 0;
    const b = pts[k]!, ux = Math.cos(dir[k - 1]!), uz = Math.sin(dir[k - 1]!);
    const ex = b[0] - ux * t1, ez = b[1] - uz * t1; // to this corner's arc start
    straight(cx, cz, ex, ez);
    cx = ex; cz = ez;
    if (k < pts.length - 1 && t1 > 0) {
      const d = turn(k), sign = Math.sign(d), n = Math.max(2, Math.ceil((R * Math.abs(d)) / spacing));
      // Arc centre is R to the turning side of the arc start.
      const ccx = ex - sign * Math.sin(dir[k - 1]!) * R, ccz = ez + sign * Math.cos(dir[k - 1]!) * R;
      for (let i = 1; i <= n; i++) {
        const ang = dir[k - 1]! + (d * i) / n;
        push(ccx + sign * Math.sin(ang) * R, ccz - sign * Math.cos(ang) * R, R);
      }
      cx = plan[plan.length - 1]!.x; cz = plan[plan.length - 1]!.z;
    }
  }
  const n = plan.length, s: number[] = [0];
  for (let i = 1; i < n; i++) s.push(s[i - 1]! + Math.hypot(plan[i]!.x - plan[i - 1]!.x, plan[i]!.z - plan[i - 1]!.z));
  const g = plan.map((p, i) => {
    const h = options.ground(p.x, p.z);
    if (!finite(h)) throw bad(`the ground height at plan point ${i} (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) is not finite`);
    return h;
  });
  // Grade limit per point, eased on a sharp curve; the limit between two points is the lesser of theirs.
  const limit = plan.map((p) => Math.max(0, standard.maxGrade - (Number.isFinite(p.r) ? (comp * DEG_OF_CURVE) / p.r : 0)));
  if (limit.some((l) => !(l > 0))) throw bad(`the grade compensation leaves no grade on a ${R} m curve (${comp * 100} percent per degree of curve against ${standard.maxGrade * 100} percent); give a smaller gradeCompensation or a larger radius`);
  const seg = (i: number) => Math.min(limit[i]!, limit[i + 1]!) * (s[i + 1]! - s[i]!);
  const lower = (h: number[]) => { const o = h.slice(); for (let i = 1; i < n; i++) o[i] = Math.min(o[i]!, o[i - 1]! + seg(i - 1)); for (let i = n - 2; i >= 0; i--) o[i] = Math.min(o[i]!, o[i + 1]! + seg(i)); return o; };
  const upper = (h: number[]) => { const o = h.slice(); for (let i = 1; i < n; i++) o[i] = Math.max(o[i]!, o[i - 1]! - seg(i - 1)); for (let i = n - 2; i >= 0; i--) o[i] = Math.max(o[i]!, o[i + 1]! - seg(i)); return o; };
  const mean = (h: number[]) => { const lo = lower(h), up = upper(h); return lo.map((v, i) => (v + up[i]!) / 2); };
  let y = mean(g);
  // Smooth until the vertical radius holds (the second difference of the grade over the run), then re-impose the grade.
  if (standard.verticalRadius !== undefined) {
    const Rv = standard.verticalRadius;
    if (!(finite(Rv) && Rv > 0)) throw bad('verticalRadius is above 0');
    const sharpest = (h: number[]) => { let worst = 0; for (let i = 1; i < n - 1; i++) { const d0 = s[i]! - s[i - 1]!, d1 = s[i + 1]! - s[i]!; const k = Math.abs((h[i + 1]! - h[i]!) / d1 - (h[i]! - h[i - 1]!) / d0) / ((d0 + d1) / 2); worst = Math.max(worst, k); } return worst; };
    let passes = 0;
    while (sharpest(y) > 1 / Rv && passes < 4000) {
      const o = y.slice(); for (let i = 1; i < n - 1; i++) o[i] = (y[i - 1]! + 2 * y[i]! + y[i + 1]!) / 4; y = mean(o); passes++;
    }
    if (sharpest(y) > 1 / Rv * 1.0001) throw bad(`the profile cannot be smoothed to a ${Rv} m vertical radius in ${passes} passes; lengthen the line or spacing`);
  }
  const grade = y.map((h, i) => (i === 0 ? (y[1]! - h) / (s[1]! - s[0]!) : (h - y[i - 1]!) / (s[i]! - s[i - 1]!)));
  for (let i = 1; i < n; i++)
    if (Math.abs(grade[i]!) > Math.min(limit[i - 1]!, limit[i]!) * (1 + 1e-9) + 1e-12) throw bad(`the profile is ${(Math.abs(grade[i]!) * 100).toFixed(2)} percent at point ${i}, over the ${(Math.min(limit[i - 1]!, limit[i]!) * 100).toFixed(2)} percent limit`);
  const height = y.map((h, i) => h - g[i]!);

  // Structures.
  const tunnelDepth = options.tunnelDepth ?? 20, viaduct = options.viaductHeight ?? 10, minLen = options.minStructure ?? 20;
  const typeAt = (i: number): LaidStructure['type'] | null => {
    const d = height[i]!, wl = options.water?.(plan[i]!.x, plan[i]!.z);
    if (wl !== null && wl !== undefined && wl > g[i]! + 0.3 && y[i]! > wl) return 'bridge';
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
  const form = options.formationWidth ?? 8, slope = options.sideSlope ?? 1.5;
  if (!(finite(form) && form > 0) || !(finite(slope) && slope > 0)) throw bad('formationWidth and sideSlope are above 0');
  const ballast = 0.5;
  const graded = (x: number, z: number): number => {
    let best = Infinity, at = 0, frac = 0;
    for (let i = 0; i < n - 1; i++) {
      const ax = plan[i]!.x, az = plan[i]!.z, dx = plan[i + 1]!.x - ax, dz = plan[i + 1]!.z - az, l2 = dx * dx + dz * dz;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
      if (d < best) (best = d), (at = i), (frac = t);
    }
    const natural = options.ground(x, z), top = y[at]! + (y[at + 1]! - y[at]!) * frac - ballast;
    const centreCut = (g[at]! + (g[at + 1]! - g[at]!) * frac) > top;
    const off = Math.max(0, best - form / 2);
    if (centreCut) return Math.min(natural, top + off / slope);
    return Math.max(natural, top - off / slope);
  };
  const out: LaidRail = {
    track: { points: plan.map((p, i) => [p.x, y[i]!, p.z] as [number, number, number]), chainage: s, structures },
    length: s[n - 1]!, radius: plan.map((p) => p.r), grade, ground: g, height, gradeLimit: limit, standard, graded,
    band: () => ({ centreline: plan.map((p) => [p.x, p.z] as [number, number]), halfWidth: form / 2 + 2 }),
  };
  return out;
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
