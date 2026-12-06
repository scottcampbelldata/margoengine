import { MargoError } from '@margoengine/math/errors';
import { resolveGirder, type GirderFiber, type GirderSample } from '../crush/girder.js';
import {
  resolvePanels,
  sectionMaterial,
  sectionProperties,
  shearCapacity,
  type HullSection,
  type HullSectionProperties,
} from './section.js';

export type { GirderSample } from '../crush/girder.js';

/** The collapse mode that governs an element in compression (IACS UR S11A Annex 3, 2.3). */
export type HullElementKind = 'hard-corner' | 'stiffener' | 'plate';

/** One Smith element: a stiffener with its attached plate, a plate strip or a hard corner. */
export interface HullElement {
  readonly kind: HullElementKind;
  /** Index of the resolved panel the element belongs to. */
  readonly panel: number;
  /** Area centroid, `[z, y]`, m. */
  readonly z: number;
  readonly y: number;
  /** Steel area, m^2, and its plate and stiffener parts. */
  readonly area: number;
  readonly plateArea: number;
  readonly stiffenerArea: number;
  /** Equivalent yield stress (area weighted), Pa, and yield strain. */
  readonly yield: number;
  readonly yieldStrain: number;
  /** Load-shortening and elongation curve, compression negative. */
  readonly curve: readonly GirderSample[];
}

/** Options for building the element curves. */
export interface HullCurveOptions {
  /** Width of the strips an unstiffened panel is cut into, m. Default: section depth / 40. */
  readonly stripWidth?: number;
  /**
   * Vertical and horizontal shear forces, N, carried while the section bends. Each plate's yield stress is reduced
   * by von Mises to sqrt(sigma_y^2 - 3 tau^2) for its share of the shear. Default none.
   */
  readonly shear?: { readonly vertical?: number; readonly horizontal?: number };
  /** Relative compressive strains (multiples of the element's yield strain) the curves are sampled at. */
  readonly samples?: readonly number[];
}

/** One point on a moment-curvature path. */
export interface HullCollapsePoint {
  /** Imposed curvature along the path direction, 1/m. */
  readonly curvature: number;
  /** Vertical moment, N m, positive in hogging (deck in tension). */
  readonly vertical: number;
  /** Horizontal moment, N m, positive with the port side (+z) in tension. */
  readonly horizontal: number;
  /** Moment along the path direction, N m. */
  readonly moment: number;
}

/** A Smith progressive-collapse path and its peak. */
export interface HullCollapse {
  /** Path direction in curvature space, rad: 0 hogging, pi sagging, pi/2 port side in tension. */
  readonly angle: number;
  readonly points: readonly HullCollapsePoint[];
  /** The peak of `moment` along the path: the ultimate moment for that direction. */
  readonly ultimate: HullCollapsePoint;
  /** False when the path ended (curvature cap) still rising, so `ultimate` is a lower bound. */
  readonly peaked: boolean;
}

/** Options for a collapse path. */
export interface HullCollapseOptions extends HullCurveOptions {
  /** Path direction, rad, or a named one. Default 'hogging'. */
  readonly direction?: number | 'hogging' | 'sagging' | 'port' | 'starboard';
  /** Curvature steps per first-yield curvature. Default 100. */
  readonly steps?: number;
  /** Largest curvature, as a multiple of the first-yield curvature. Default 20 (IACS asks for at least 3). */
  readonly limit?: number;
  /** Precomputed elements (from hullElements with the same shear), to reuse across directions. */
  readonly elements?: readonly HullElement[];
}

const DEFAULT_SAMPLES: readonly number[] = (() => {
  const out: number[] = [];
  for (let e = 0.05; e < 1.5 - 1e-9; e += 0.05) out.push(Math.round(e * 100) / 100);
  for (let e = 1.5; e < 3 - 1e-9; e += 0.1) out.push(Math.round(e * 100) / 100);
  for (let e = 3; e <= 8 + 1e-9; e += 0.25) out.push(Math.round(e * 100) / 100);
  return out;
})();

const edge = (relative: number) => Math.min(relative, 1);

/** Johnson-Ostenfeld critical stress with the IACS edge function, Pa. */
function critical(euler: number, yieldStress: number, relative: number): number {
  return euler <= (yieldStress * relative) / 2
    ? euler / relative // float division
    : yieldStress * (1 - (edge(relative) * yieldStress * relative) / (4 * euler)); // float division
}

/** Effective breadth ratio of a plate in compression, 2.25 / beta - 1.25 / beta^2 above beta = 1.25. */
const breadth = (beta: number) => (beta > 1.25 ? 2.25 / beta - 1.25 / (beta * beta) : 1); // float division

/**
 * Plate field in compression (IACS UR S11A Annex 3, 2.3.4 and 2.3.7): `width` across the load, `length` along it.
 * A plate loaded on its short edges follows 2.25/beta - 1.25/beta^2; one loaded on its long edges (width > length)
 * follows the transversely stiffened form with s = length and l = width.
 */
export function plateStress(
  relative: number,
  thickness: number,
  width: number,
  length: number,
  yieldStress: number,
  young: number,
): number {
  if (width <= length) {
    const beta = (width / thickness) * Math.sqrt((relative * yieldStress) / young); // float division
    return edge(relative) * yieldStress * breadth(beta);
  }
  const s = length;
  const ratio = s / width; // float division
  const beta = (s / thickness) * Math.sqrt((relative * yieldStress) / young); // float division
  if (beta === 0) return 0;
  const term = ratio * breadth(beta) + 0.1 * (1 - ratio) * (1 + 1 / (beta * beta)) ** 2; // float division
  return edge(relative) * yieldStress * Math.min(1, term);
}

/** A stiffener with its attached plate, as the stiffener collapse modes read it. Lengths m, stresses Pa. */
export interface HullStiffenerProfile {
  readonly kind: 'flat' | 'angle' | 'tee';
  /** Attached plate thickness and stiffener spacing. */
  readonly t: number;
  readonly s: number;
  /** Web height and thickness, flange width and thickness (0 for a flat bar). */
  readonly hw: number;
  readonly tw: number;
  readonly bf: number;
  readonly tf: number;
  readonly plateYield: number;
  readonly stiffenerYield: number;
  /** Unsupported span between frames. */
  readonly span: number;
}

/** Second moment and centroid height of a stiffener with plate width b, measured from the plate mid-plane. */
function stiffenerSection(p: HullStiffenerProfile, b: number): { area: number; centroid: number; inertia: number } {
  const parts = [
    { a: b * p.t, h: 0, i: (b * p.t ** 3) / 12 },
    { a: p.hw * p.tw, h: p.t / 2 + p.hw / 2, i: (p.tw * p.hw ** 3) / 12 },
    { a: p.bf * p.tf, h: p.t / 2 + p.hw + p.tf / 2, i: (p.bf * p.tf ** 3) / 12 },
  ];
  const area = parts.reduce((s, q) => s + q.a, 0);
  const centroid = parts.reduce((s, q) => s + q.a * q.h, 0) / area; // float division
  const inertia = parts.reduce((s, q) => s + q.i + q.a * (q.h - centroid) ** 2, 0);
  return { area, centroid, inertia };
}

/** Torsional buckling reference stress sigma_ET (IACS UR S11A Annex 2, 4.4.4), Pa, with degree of fixation 1. */
export function trippingStress(p: HullStiffenerProfile, young: number): number {
  const aw = p.hw * p.tw;
  const af = p.bf * p.tf;
  let polar: number;
  let torsion: number;
  let warping: number;
  if (p.kind === 'flat') {
    polar = (p.hw ** 3 * p.tw) / 3;
    torsion = ((p.hw * p.tw ** 3) / 3) * (1 - (0.63 * p.tw) / p.hw); // float division
    warping = (p.hw ** 3 * p.tw ** 3) / 36;
  } else {
    const ef = p.hw + p.tf / 2;
    const web = ef - 0.5 * p.tf;
    polar = (aw * web * web) / 3 + af * ef * ef;
    torsion =
      ((web * p.tw ** 3) / 3) * (1 - (0.63 * p.tw) / web) + ((p.bf * p.tf ** 3) / 3) * (1 - (0.63 * p.tf) / p.bf); // float division
    warping =
      p.kind === 'tee'
        ? (p.bf ** 3 * p.tf * ef * ef) / 12
        : ((af * ef * ef * p.bf * p.bf) / 12) * ((af + 2.6 * aw) / (af + aw)); // float division
  }
  return (young / polar) * ((Math.PI * Math.PI * warping) / (p.span * p.span) + 0.385 * torsion); // float division
}

/** Stiffener element stress in compression at a relative strain (IACS UR S11A Annex 3, 2.3.3 to 2.3.6), Pa. */
export function stiffenerStress(p: HullStiffenerProfile, relative: number, young: number): number {
  const ap = p.s * p.t;
  const as = p.hw * p.tw + p.bf * p.tf;
  const phi = edge(relative);
  const beta = (p.s / p.t) * Math.sqrt((relative * p.plateYield) / young); // float division
  const bE1 = beta > 1 ? p.s / beta : p.s; // float division
  const bE = p.s * breadth(beta);
  // 2.3.3 beam-column buckling.
  const e = stiffenerSection(p, bE1);
  const euler = (Math.PI * Math.PI * young * e.inertia) / (e.area * p.span * p.span); // float division
  const lp = e.centroid + p.t / 2;
  const ls = p.t / 2 + p.hw + p.tf - e.centroid;
  const ape1 = bE1 * p.t;
  const yieldB = (p.plateYield * ape1 * lp + p.stiffenerYield * as * ls) / (ape1 * lp + as * ls); // float division
  const beam = (phi * critical(euler, yieldB, relative) * (as + bE * p.t)) / (as + ap); // float division
  // 2.3.4 flexural-torsional buckling.
  const cp = p.plateYield * breadth(beta);
  const torsional = (phi * (as * critical(trippingStress(p, young), p.stiffenerYield, relative) + ap * cp)) / (as + ap); // float division
  // 2.3.5 / 2.3.6 web local buckling.
  let web: number;
  if (p.kind === 'flat') {
    const local = 160000e6 * (young / 206e9) * (p.tw / p.hw) ** 2; // float division: 160 000 N/mm^2 at E = 206 GPa
    web = (phi * (ap * cp + as * critical(local, p.stiffenerYield, relative))) / (ap + as); // float division
  } else {
    const betaW = (p.hw / p.tw) * Math.sqrt((relative * p.stiffenerYield) / young); // float division
    const hwe = betaW >= 1.25 ? p.hw * breadth(betaW) : p.hw;
    web =
      (phi * (bE * p.t * p.plateYield + (hwe * p.tw + p.bf * p.tf) * p.stiffenerYield)) /
      (p.s * p.t + p.hw * p.tw + p.bf * p.tf); // float division
  }
  return Math.min(beam, torsional, web);
}

function curveOf(
  yieldStress: number,
  young: number,
  samples: readonly number[],
  stress: (relative: number) => number,
): GirderSample[] {
  const yieldStrain = yieldStress / young; // float division
  const compression: GirderSample[] = [];
  for (let i = samples.length - 1; i >= 0; i--) {
    const relative = samples[i]!;
    const value = stress(relative);
    if (!(Number.isFinite(value) && value > 0))
      throw new MargoError('state', 'Choose hull scantlings that give a positive finite collapse stress.');
    compression.push({ strain: -relative * yieldStrain, stress: -value });
  }
  return [...compression, { strain: 0, stress: 0 }, { strain: yieldStrain, stress: yieldStress }];
}

function reduced(yieldStress: number, tau: number): number {
  const left = yieldStress * yieldStress - 3 * tau * tau;
  if (!(left > 0))
    throw new MargoError('state', 'The shear passes the section shear capacity: check shear before bending.');
  return Math.sqrt(left);
}

/**
 * Splits a section into IACS Smith elements and builds each one's load-shortening curve: hard corners
 * (elasto-plastic), stiffeners with attached plate (lowest of beam-column, torsional and web buckling) and plate
 * strips (plate buckling). Tension is elasto-plastic for all.
 */
export function hullElements(section: HullSection, options: HullCurveOptions = {}): HullElement[] {
  const { young } = sectionMaterial(section);
  const panels = resolvePanels(section);
  const samples = options.samples ?? DEFAULT_SAMPLES;
  if (!samples.length || samples.some((s, i) => !(s > 0) || (i > 0 && s <= samples[i - 1]!)))
    throw new MargoError('state', 'Give hull curve samples as increasing positive relative strains.');
  let top = -Infinity;
  let bottom = Infinity;
  for (const p of panels)
    for (const q of [p.start, p.end]) {
      top = Math.max(top, q[1]);
      bottom = Math.min(bottom, q[1]);
    }
  const strip = options.stripWidth ?? (top - bottom) / 40; // float division
  if (!(strip > 0)) throw new MargoError('state', 'Choose a positive hull strip width.');
  const shear = shearCapacity(section, panels);
  const vertical = Math.abs(options.shear?.vertical ?? 0);
  const horizontal = Math.abs(options.shear?.horizontal ?? 0);
  if (vertical > shear.vertical || horizontal > shear.horizontal)
    throw new MargoError('state', 'The shear passes the section shear capacity: check shear before bending.');
  const span = section.frameSpacing;
  const out: HullElement[] = [];
  for (const p of panels) {
    const dz = (p.end[0] - p.start[0]) / p.length; // float division
    const dy = (p.end[1] - p.start[1]) / p.length; // float division
    const share =
      (shear.vertical > 0 ? (vertical / shear.vertical) * Math.abs(dy) : 0) +
      (shear.horizontal > 0 ? (horizontal / shear.horizontal) * Math.abs(dz) : 0); // float division
    const plateYield = share > 0 ? reduced(p.yield, Math.min(1, share) * shear.panels[p.index]!) : p.yield;
    const at = (s: number): [number, number] => [p.start[0] + dz * s, p.start[1] + dy * s];
    const corner = (from: number, to: number) => {
      const [z, y] = at((from + to) / 2);
      const area = (to - from) * p.thickness;
      out.push({
        kind: 'hard-corner',
        panel: p.index,
        z,
        y,
        area,
        plateArea: area,
        stiffenerArea: 0,
        yield: plateYield,
        yieldStrain: plateYield / young, // float division
        curve: curveOf(plateYield, young, samples, (r) => edge(r) * plateYield),
      });
    };
    const plate = (from: number, to: number, width: number) => {
      const count = Math.max(1, Math.ceil((to - from) / strip - 1e-9)); // float division
      const step = (to - from) / count; // float division
      for (let k = 0; k < count; k++) {
        const [z, y] = at(from + (k + 0.5) * step);
        const area = step * p.thickness;
        out.push({
          kind: 'plate',
          panel: p.index,
          z,
          y,
          area,
          plateArea: area,
          stiffenerArea: 0,
          yield: plateYield,
          yieldStrain: plateYield / young, // float division
          curve: curveOf(plateYield, young, samples, (r) =>
            plateStress(r, p.thickness, width, span, plateYield, young),
          ),
        });
      }
    };
    if (p.stiffener) {
      const half = p.pitch / 2;
      if (p.corners.start) corner(0, half);
      else plate(0, half, p.pitch);
      if (p.corners.end) corner(p.length - half, p.length);
      else plate(p.length - half, p.length, p.pitch);
      const s = p.stiffener;
      const profile: HullStiffenerProfile = {
        kind: s.kind,
        t: p.thickness,
        s: p.pitch,
        hw: s.webHeight,
        tw: s.webThickness,
        bf: s.flangeWidth,
        tf: s.flangeThickness,
        plateYield,
        stiffenerYield: s.yield,
        span,
      };
      const as = s.webHeight * s.webThickness + s.flangeWidth * s.flangeThickness;
      const ap = p.pitch * p.thickness;
      const nz = -dy * p.side;
      const ny = dz * p.side;
      const local = stiffenerSection(profile, p.pitch).centroid;
      const equivalent = (plateYield * ap + s.yield * as) / (ap + as); // float division
      for (let k = 1; k <= p.count; k++) {
        const [z, y] = at(k * p.pitch);
        out.push({
          kind: 'stiffener',
          panel: p.index,
          z: z + nz * local,
          y: y + ny * local,
          area: ap + as,
          plateArea: ap,
          stiffenerArea: as,
          yield: equivalent,
          yieldStrain: equivalent / young, // float division
          curve: curveOf(equivalent, young, samples, (r) => stiffenerStress(profile, r, young)),
        });
      }
    } else {
      const hard = Math.min(20 * p.thickness, p.length / 4); // float division: IACS 20 t
      const from = p.corners.start ? hard : 0;
      const to = p.corners.end ? p.length - hard : p.length;
      if (p.corners.start) corner(0, hard);
      if (p.corners.end) corner(p.length - hard, p.length);
      plate(from, to, p.length);
    }
  }
  return out;
}

const NAMED = { hogging: 0, sagging: Math.PI, port: Math.PI / 2, starboard: -Math.PI / 2 } as const;

/**
 * Smith progressive collapse (IACS UR S11A Annex 3 incremental-iterative method): imposes curvature in steps along
 * one direction, balances the axial force on every element with `resolveGirder` and records the moments. The peak
 * of the path moment is the ultimate moment for that direction.
 */
export function hullCollapse(section: HullSection, options: HullCollapseOptions = {}): HullCollapse {
  const direction = options.direction ?? 'hogging';
  const angle = typeof direction === 'number' ? direction : NAMED[direction];
  if (!Number.isFinite(angle)) throw new MargoError('state', 'Choose a finite hull collapse direction.');
  const elements = options.elements ?? hullElements(section, options);
  const steps = options.steps ?? 100;
  const limit = options.limit ?? 20;
  if (!(steps >= 4 && limit >= 3))
    throw new MargoError('state', 'Use at least 4 hull collapse steps and a limit of at least 3 yield curvatures.');
  const area = elements.reduce((s, e) => s + e.area, 0);
  const cy = elements.reduce((s, e) => s + e.area * e.y, 0) / area; // float division
  const cz = elements.reduce((s, e) => s + e.area * e.z, 0) / area; // float division
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const fibers: GirderFiber[] = elements.map((e) => ({
    offset: (e.y - cy) * c + (e.z - cz) * s,
    area: e.area,
    curve: e.curve,
  }));
  const reach = fibers.reduce((m, f) => Math.max(m, Math.abs(f.offset)), 0);
  const yieldStrain = elements.reduce((m, e) => Math.min(m, e.yieldStrain), Infinity);
  const first = yieldStrain / reach; // float division: first-yield curvature
  const step = first / steps; // float division
  const points: HullCollapsePoint[] = [{ curvature: 0, vertical: 0, horizontal: 0, moment: 0 }];
  let best = points[0]!;
  let previous = 0;
  let peaked = false;
  for (let k = 1; k <= steps * limit; k++) {
    const curvature = k * step;
    const response = resolveGirder(fibers, curvature, { previousStrain: previous });
    if (!response) {
      peaked = best.moment > 0;
      break;
    }
    previous = response.referenceStrain;
    let vertical = 0;
    let horizontal = 0;
    for (let i = 0; i < elements.length; i++) {
      const load = elements[i]!.area * response.fibers[i]!.stress;
      vertical += load * (elements[i]!.y - cy);
      horizontal += load * (elements[i]!.z - cz);
    }
    const point = { curvature, vertical, horizontal, moment: vertical * c + horizontal * s };
    points.push(point);
    if (point.moment > best.moment) best = point;
    if (curvature >= 3 * first && point.moment < 0.9 * best.moment) {
      peaked = true;
      break;
    }
  }
  if (!peaked) {
    // A path that only levels off (no buckling) is not a peak: allow round-off in the plateau.
    const last = points.at(-1)!;
    peaked = last.moment < best.moment * (1 - 1e-9);
  }
  return { angle, points, ultimate: best, peaked };
}

/** Ultimate moments of a section, N m, in the four principal directions. */
export interface HullUltimate {
  readonly hogging: number;
  readonly sagging: number;
  readonly port: number;
  readonly starboard: number;
  readonly properties: HullSectionProperties;
}

/** Hogging, sagging and horizontal ultimate moments (magnitudes, N m) with the section properties. */
export function ultimateMoments(
  section: HullSection,
  options: HullCurveOptions & { steps?: number } = {},
): HullUltimate {
  const elements = hullElements(section, options);
  const run = (direction: HullCollapseOptions['direction']) =>
    hullCollapse(section, { ...options, elements, direction }).ultimate.moment;
  return {
    hogging: run('hogging'),
    sagging: run('sagging'),
    port: run('port'),
    starboard: run('starboard'),
    properties: sectionProperties(section),
  };
}

/** The ultimate vertical and horizontal moment pairs around the full circle of curvature directions. */
export interface HullEnvelope {
  /** Points ordered by the angle of the moment vector, N m. */
  readonly points: readonly { readonly vertical: number; readonly horizontal: number }[];
}

/**
 * Builds the vertical and horizontal bending interaction envelope by running a Smith path in `count` curvature
 * directions and keeping each path's peak (the computed counterpart of the interaction formulas fitted by Paik et
 * al. 1996 and Gordo and Guedes Soares 1997).
 */
export function interactionEnvelope(
  section: HullSection,
  options: HullCurveOptions & { readonly count?: number; readonly steps?: number } = {},
): HullEnvelope {
  const count = options.count ?? 24;
  if (!(count >= 4)) throw new MargoError('state', 'Use at least 4 directions for a hull interaction envelope.');
  const elements = hullElements(section, options);
  const points: { vertical: number; horizontal: number }[] = [];
  for (let i = 0; i < count; i++) {
    const u = hullCollapse(section, { ...options, elements, direction: (2 * Math.PI * i) / count }).ultimate; // float division
    points.push({ vertical: u.vertical, horizontal: u.horizontal });
  }
  points.sort((a, b) => Math.atan2(a.horizontal, a.vertical) - Math.atan2(b.horizontal, b.vertical));
  return { points };
}

/** Bending utilisation of a moment pair against an envelope: 1 at the envelope, below 1 inside it. */
export function bendingUtilisation(envelope: HullEnvelope, vertical: number, horizontal: number): number {
  const size = Math.hypot(vertical, horizontal);
  if (size === 0) return 0;
  const ux = vertical / size; // float division
  const uy = horizontal / size; // float division
  const pts = envelope.points;
  let reach = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    // Ray t (ux, uy) against segment a + s (b - a).
    const ex = b.vertical - a.vertical;
    const ey = b.horizontal - a.horizontal;
    const det = ux * -ey - uy * -ex;
    if (det === 0) continue;
    const t = (a.vertical * -ey - a.horizontal * -ex) / det; // float division
    const s = (ux * a.horizontal - uy * a.vertical) / det; // float division
    if (t > 0 && s >= -1e-12 && s <= 1 + 1e-12) reach = Math.min(reach, t);
  }
  if (!Number.isFinite(reach)) throw new MargoError('state', 'The hull envelope does not enclose the origin.');
  return size / reach; // float division
}

/** Utilisations of one section under a moment and shear demand. */
export interface HullCheck {
  readonly bending: number;
  readonly shear: number;
  readonly governing: 'bending' | 'shear';
  readonly utilisation: number;
}

/**
 * Checks a demand against a section: bending against the envelope (compute it with the same shear to include the
 * shear and bending interaction), shear against the plating's ultimate shear force in each direction.
 */
export function checkSection(
  envelope: HullEnvelope,
  capacity: { readonly vertical: number; readonly horizontal: number },
  demand: {
    readonly vertical: number;
    readonly horizontal?: number;
    readonly shearVertical?: number;
    readonly shearHorizontal?: number;
  },
): HullCheck {
  const bending = bendingUtilisation(envelope, demand.vertical, demand.horizontal ?? 0);
  const shear = Math.max(
    Math.abs(demand.shearVertical ?? 0) / capacity.vertical, // float division
    capacity.horizontal > 0 ? Math.abs(demand.shearHorizontal ?? 0) / capacity.horizontal : 0, // float division
  );
  return bending >= shear
    ? { bending, shear, governing: 'bending', utilisation: bending }
    : { bending, shear, governing: 'shear', utilisation: shear };
}
