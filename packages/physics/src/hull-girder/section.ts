import { MargoError } from '@margoengine/math/errors';

/**
 * Where a section value came from. `measured` is scaled from a drawing or survey, `stated` is printed in a
 * source document, `derived` is arithmetic on stated values, `proxy` is a stand-in (for example a class-rule
 * minimum) used because the ship's own value is not known. A proxy is never reported as measured.
 */
export type HullSourceKind = 'measured' | 'stated' | 'derived' | 'proxy';

/** The provenance of one panel or of the whole section, kept so real data can replace proxies later. */
export interface HullSource {
  readonly kind: HullSourceKind;
  /** Where the value comes from, for example "ABS Great Lakes rules 2017, 3-1-2/Table 1 col. 4". */
  readonly note: string;
}

/** A longitudinal stiffener welded to a panel, sized in metres. */
export interface HullStiffener {
  /** Profile type. Default 'flat'. */
  readonly kind?: 'flat' | 'angle' | 'tee';
  /** Web height from the plate surface, m. */
  readonly webHeight: number;
  /** Web thickness, m. */
  readonly webThickness: number;
  /** Flange breadth, m (angle and tee only). */
  readonly flangeWidth?: number;
  /** Flange thickness, m (angle and tee only). */
  readonly flangeThickness?: number;
  /** Stiffener yield stress, Pa. Default: the panel's yield. */
  readonly yield?: number;
}

/**
 * One straight strake of plating in the cross section, in section coordinates: `z` transverse (m, positive to
 * port) and `y` vertical (m, positive up). Points are `[z, y]` on the plate's mid-thickness line.
 */
export interface HullPanel {
  readonly name: string;
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
  /** Plate thickness, m. */
  readonly thickness: number;
  /** Plate yield stress, Pa. Default: the section's yield. */
  readonly yield?: number;
  /** Framing of the plate. Default 'longitudinal' when stiffened, else 'transverse'. */
  readonly framing?: 'longitudinal' | 'transverse';
  /** Longitudinal stiffener fitted along the panel at `spacing`. */
  readonly stiffener?: HullStiffener;
  /** Nominal stiffener spacing, m. Stiffeners are spread evenly: round(length / spacing) - 1 of them. */
  readonly spacing?: number;
  /** Side the stiffeners stand on: 1 = left of start to end (rotate the direction +90 degrees), -1 = right. Default 1. */
  readonly stiffenerSide?: 1 | -1;
  /** Hard corners (IACS: plates meeting at an angle) at the panel ends. Default both true. */
  readonly corners?: { readonly start?: boolean; readonly end?: boolean };
  readonly source: HullSource;
}

/** A hull cross section between two transverse frames. */
export interface HullSection {
  readonly panels: readonly HullPanel[];
  /** Young's modulus, Pa. Default 206e9 (IACS). */
  readonly young?: number;
  /** Poisson ratio. Default 0.3. */
  readonly poisson?: number;
  /** Default yield stress, Pa. Default 235e6 (ordinary strength hull steel). */
  readonly yield?: number;
  /** Span of the longitudinals between transverse frames or webs, m. */
  readonly frameSpacing: number;
  /**
   * Height of the strength deck at side, m, where the deck section modulus is taken (class rules measure it there,
   * below any hatch coaming). Default: the highest fibre.
   */
  readonly deck?: number;
  /** When true, panels describe the port half (z >= 0) and are mirrored to starboard. Default false. */
  readonly mirror?: boolean;
  readonly source?: HullSource;
}

/** A thin rectangle of steel: a plate strip, a web or a flange. */
export interface HullSegment {
  readonly panel: number;
  readonly role: 'plate' | 'web' | 'flange';
  /** Mid-line end points `[z, y]`, m. */
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
  readonly thickness: number;
  readonly yield: number;
}

/** A panel after defaults and mirroring. */
export interface ResolvedPanel {
  readonly index: number;
  readonly name: string;
  readonly start: readonly [number, number];
  readonly end: readonly [number, number];
  readonly length: number;
  readonly thickness: number;
  readonly yield: number;
  readonly framing: 'longitudinal' | 'transverse';
  readonly stiffener?: Required<Omit<HullStiffener, 'yield'>> & { readonly yield: number };
  /** Number of stiffeners and their actual spacing, m. */
  readonly count: number;
  readonly pitch: number;
  readonly side: 1 | -1;
  readonly corners: { readonly start: boolean; readonly end: boolean };
  readonly source: HullSource;
  readonly mirrored: boolean;
}

/** Elastic, plastic and shear properties of a section. Vertical bending is about a horizontal axis. */
export interface HullSectionProperties {
  /** Steel area, m^2. */
  readonly area: number;
  /** Elastic neutral axis height (y), m, and its transverse position (z), m. */
  readonly neutralAxis: number;
  readonly centreline: number;
  /** Second moments about the elastic axes, m^4. `vertical` resists vertical bending, `horizontal` horizontal bending. */
  readonly inertia: { readonly vertical: number; readonly horizontal: number };
  /** Elastic section moduli, m^3: deck (at `deck`, default the top fibre), bottom (lowest fibre) and side (outermost z). */
  readonly modulus: { readonly deck: number; readonly bottom: number; readonly side: number };
  /** Extreme fibres used for the moduli, m: `deck` is the height the deck modulus is taken at. */
  readonly extremes: { readonly top: number; readonly deck: number; readonly bottom: number; readonly side: number };
  /** First-yield moments, N m: the elastic moment at which the most strained fibre reaches its own yield stress. */
  readonly yieldMoment: { readonly vertical: number; readonly horizontal: number };
  /** Full plastic moments, N m, and the plastic neutral axes, m. */
  readonly plasticMoment: { readonly vertical: number; readonly horizontal: number };
  readonly plasticAxis: { readonly vertical: number; readonly horizontal: number };
  /** Ultimate shear forces, N, of the plating by vertical and horizontal projection (see shearCapacity). */
  readonly shear: HullShearCapacity;
}

/** Per-panel and total shear strength of the section. */
export interface HullShearCapacity {
  readonly vertical: number;
  readonly horizontal: number;
  /** Ultimate shear stress of each resolved panel, Pa, in the order of `resolvePanels`. */
  readonly panels: readonly number[];
}

const finite = (value: number, name: string, minimum = Number.MIN_VALUE): number => {
  if (!(Number.isFinite(value) && value >= minimum))
    throw new MargoError('state', `Choose hull section ${name} as a finite value of at least ${minimum}.`);
  return value;
};

const point = (p: readonly [number, number], name: string): readonly [number, number] => {
  if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
    throw new MargoError('state', `Give hull panel ${name} as a finite [z, y] pair in metres.`);
  return [p[0], p[1]];
};

/** Section defaults, checked. */
export function sectionMaterial(section: HullSection): { young: number; poisson: number; yield: number } {
  const young = finite(section.young ?? 206e9, 'young');
  const poisson = section.poisson ?? 0.3;
  if (!(poisson >= 0 && poisson < 0.5)) throw new MargoError('state', 'Choose a hull Poisson ratio in [0, 0.5).');
  return { young, poisson, yield: finite(section.yield ?? 235e6, 'yield') };
}

/** Applies defaults, mirrors the port half when asked and spreads the stiffeners. */
export function resolvePanels(section: HullSection): ResolvedPanel[] {
  const material = sectionMaterial(section);
  finite(section.frameSpacing, 'frame spacing');
  if (!section.panels?.length) throw new MargoError('state', 'Give a hull section at least one panel.');
  const out: ResolvedPanel[] = [];
  const add = (
    panel: HullPanel,
    start: readonly [number, number],
    end: readonly [number, number],
    mirrored: boolean,
  ) => {
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    finite(length, `${panel.name} length`);
    const thickness = finite(panel.thickness, `${panel.name} thickness`);
    const plateYield = finite(panel.yield ?? material.yield, `${panel.name} yield`);
    if (!panel.source || !panel.source.kind || !panel.source.note)
      throw new MargoError('state', `Give hull panel ${panel.name} a source kind and note.`);
    let stiffener: ResolvedPanel['stiffener'];
    let count = 0;
    let pitch = length;
    if (panel.stiffener) {
      const s = panel.stiffener;
      const kind = s.kind ?? 'flat';
      stiffener = {
        kind,
        webHeight: finite(s.webHeight, `${panel.name} web height`),
        webThickness: finite(s.webThickness, `${panel.name} web thickness`),
        flangeWidth: kind === 'flat' ? 0 : finite(s.flangeWidth ?? Number.NaN, `${panel.name} flange width`),
        flangeThickness:
          kind === 'flat' ? 0 : finite(s.flangeThickness ?? Number.NaN, `${panel.name} flange thickness`),
        yield: finite(s.yield ?? plateYield, `${panel.name} stiffener yield`),
      };
      const spacing = finite(panel.spacing ?? Number.NaN, `${panel.name} stiffener spacing`);
      count = Math.max(0, Math.round(length / spacing) - 1);
      pitch = length / (count + 1); // float division: even spread
    }
    const side = (panel.stiffenerSide ?? 1) * (mirrored ? -1 : 1);
    out.push({
      index: out.length,
      name: mirrored ? `${panel.name} (starboard)` : panel.name,
      start,
      end,
      length,
      thickness,
      yield: plateYield,
      framing: panel.framing ?? (count > 0 ? 'longitudinal' : 'transverse'),
      stiffener: count > 0 ? stiffener : undefined,
      count,
      pitch,
      side: side as 1 | -1,
      corners: { start: panel.corners?.start ?? true, end: panel.corners?.end ?? true },
      source: panel.source,
      mirrored,
    });
  };
  for (const panel of section.panels) {
    const start = point(panel.start, `${panel.name} start`);
    const end = point(panel.end, `${panel.name} end`);
    if (section.mirror && (start[0] < 0 || end[0] < 0))
      throw new MargoError('state', `Give mirrored hull panel ${panel.name} on the port half, z >= 0.`);
    add(panel, start, end, false);
    if (section.mirror && !(start[0] === 0 && end[0] === 0)) add(panel, [-start[0], start[1]], [-end[0], end[1]], true);
  }
  return out;
}

/** Splits each panel into plate, web and flange rectangles. */
export function sectionSegments(panels: readonly ResolvedPanel[]): HullSegment[] {
  const segments: HullSegment[] = [];
  for (const p of panels) {
    segments.push({ panel: p.index, role: 'plate', a: p.start, b: p.end, thickness: p.thickness, yield: p.yield });
    const s = p.stiffener;
    if (!s) continue;
    const dz = (p.end[0] - p.start[0]) / p.length; // float division: unit direction
    const dy = (p.end[1] - p.start[1]) / p.length; // float division
    const nz = -dy * p.side;
    const ny = dz * p.side;
    for (let k = 1; k <= p.count; k++) {
      const at = k * p.pitch;
      const z = p.start[0] + dz * at;
      const y = p.start[1] + dy * at;
      const foot = p.thickness / 2;
      const top = foot + s.webHeight;
      segments.push({
        panel: p.index,
        role: 'web',
        a: [z + nz * foot, y + ny * foot],
        b: [z + nz * top, y + ny * top],
        thickness: s.webThickness,
        yield: s.yield,
      });
      if (s.kind === 'flat') continue;
      const lift = top + s.flangeThickness / 2;
      const cz = z + nz * lift;
      const cy = y + ny * lift;
      const from = s.kind === 'tee' ? -s.flangeWidth / 2 : -s.webThickness / 2;
      const to = from + s.flangeWidth;
      segments.push({
        panel: p.index,
        role: 'flange',
        a: [cz + dz * from, cy + dy * from],
        b: [cz + dz * to, cy + dy * to],
        thickness: s.flangeThickness,
        yield: s.yield,
      });
    }
  }
  return segments;
}

interface Moments {
  area: number;
  z: number;
  y: number;
  yy: number;
  zz: number;
}

function moments(segments: readonly HullSegment[]): Moments {
  let area = 0;
  let firstY = 0;
  let firstZ = 0;
  for (const s of segments) {
    const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    const a = length * s.thickness;
    area += a;
    firstZ += a * (s.a[0] + s.b[0]) * 0.5;
    firstY += a * (s.a[1] + s.b[1]) * 0.5;
  }
  const y = firstY / area; // float division: centroid
  const z = firstZ / area; // float division: centroid
  let yy = 0;
  let zz = 0;
  for (const s of segments) {
    const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    const a = length * s.thickness;
    const ez = length > 0 ? (s.b[0] - s.a[0]) / length : 1; // float division: unit direction
    const ey = length > 0 ? (s.b[1] - s.a[1]) / length : 0; // float division
    const cy = (s.a[1] + s.b[1]) * 0.5 - y;
    const cz = (s.a[0] + s.b[0]) * 0.5 - z;
    // A thin rectangle's own second moments: (A / 12) (L^2 e^2 + t^2 n^2) along each axis.
    yy += a * cy * cy + (a / 12) * (length * length * ey * ey + s.thickness * s.thickness * ez * ez);
    zz += a * cz * cz + (a / 12) * (length * length * ez * ez + s.thickness * s.thickness * ey * ey);
  }
  return { area, z, y, yy, zz };
}

/** Yield-weighted area of a segment on the side of `c` given by `above`, along coordinate `axis` (0 z, 1 y). */
function force(s: HullSegment, axis: 0 | 1, c: number, above: boolean): number {
  const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
  const u = s.a[axis] - c;
  const v = s.b[axis] - c;
  let fraction: number;
  if (u === v) fraction = above ? (u > 0 ? 1 : 0) : u < 0 ? 1 : 0;
  else {
    const lo = Math.min(u, v);
    const hi = Math.max(u, v);
    const share = Math.max(0, Math.min(1, hi / (hi - lo))); // float division: part above zero
    fraction = above ? share : 1 - share;
  }
  return fraction * length * s.thickness * s.yield;
}

/** Integral of yield x |coordinate - c| over a segment's mid-line, N m. */
function plasticTerm(s: HullSegment, axis: 0 | 1, c: number): number {
  const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
  const u = s.a[axis] - c;
  const v = s.b[axis] - c;
  const mean = u * v >= 0 ? Math.abs(u + v) / 2 : (u * u + v * v) / (2 * Math.abs(v - u)); // float division: |x| averaged over a line through zero
  return mean * length * s.thickness * s.yield;
}

function plasticAxis(segments: readonly HullSegment[], axis: 0 | 1): { axis: number; moment: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of segments) {
    lo = Math.min(lo, s.a[axis], s.b[axis]);
    hi = Math.max(hi, s.a[axis], s.b[axis]);
  }
  const imbalance = (c: number) =>
    segments.reduce((sum, s) => sum + force(s, axis, c, true) - force(s, axis, c, false), 0);
  let a = lo;
  let b = hi;
  for (let i = 0; i < 200 && b - a > 1e-12 * Math.max(1, Math.abs(hi - lo)); i++) {
    const m = (a + b) / 2;
    if (imbalance(m) > 0) a = m;
    else b = m;
  }
  const c = (a + b) / 2;
  return { axis: c, moment: segments.reduce((sum, s) => sum + plasticTerm(s, axis, c), 0) };
}

/**
 * Elastic shear buckling stress of a plate field, Pa: k pi^2 E / (12 (1 - nu^2)) (t / b)^2 with
 * k = 5.34 + 4 (b / a)^2, b the shorter side; Johnson-Ostenfeld plasticity correction above half the shear yield
 * stress sigma_y / sqrt(3).
 */
export function plateShearStrength(
  thickness: number,
  short: number,
  long: number,
  yieldStress: number,
  young: number,
  poisson: number,
): number {
  const b = Math.min(short, long);
  const a = Math.max(short, long);
  const k = 5.34 + 4 * (b / a) ** 2; // float division
  const elastic = ((k * Math.PI * Math.PI * young) / (12 * (1 - poisson * poisson))) * (thickness / b) ** 2; // float division
  const shearYield = yieldStress / Math.sqrt(3); // float division
  return elastic <= shearYield / 2 ? elastic : shearYield * (1 - shearYield / (4 * elastic)); // float division
}

/**
 * Ultimate shear force of the plating: each panel carries its ultimate shear stress over its projected depth,
 * summed (the plastic shear-flow limit, every web at capacity together). Vertical shear uses the vertical
 * projection |dy| x t, horizontal shear the transverse projection |dz| x t.
 */
export function shearCapacity(section: HullSection, panels = resolvePanels(section)): HullShearCapacity {
  const { young, poisson } = sectionMaterial(section);
  let vertical = 0;
  let horizontal = 0;
  const stresses = panels.map((p) => {
    const field = p.count > 0 ? p.pitch : p.length;
    const tau = plateShearStrength(p.thickness, field, section.frameSpacing, p.yield, young, poisson);
    vertical += tau * p.thickness * Math.abs(p.end[1] - p.start[1]);
    horizontal += tau * p.thickness * Math.abs(p.end[0] - p.start[0]);
    return tau;
  });
  return { vertical, horizontal, panels: stresses };
}

/** Elastic, plastic and shear properties of a hull section, computed exactly over its thin rectangles. */
export function sectionProperties(section: HullSection): HullSectionProperties {
  const panels = resolvePanels(section);
  const segments = sectionSegments(panels);
  const m = moments(segments);
  let top = -Infinity;
  let bottom = Infinity;
  let side = 0;
  for (const s of segments)
    for (const p of [s.a, s.b]) {
      top = Math.max(top, p[1]);
      bottom = Math.min(bottom, p[1]);
      side = Math.max(side, Math.abs(p[0] - m.z));
    }
  const deck = section.deck ?? top;
  if (!(Number.isFinite(deck) && deck > m.y && deck <= top))
    throw new MargoError('state', 'Choose a hull deck height above the neutral axis and within the section.');
  const modulus = {
    deck: m.yy / (deck - m.y), // float division
    bottom: m.yy / (m.y - bottom), // float division
    side: m.zz / side, // float division
  };
  // First yield: the elastic moment at which the most strained fibre of any segment reaches its own yield stress.
  let yieldVertical = Infinity;
  let yieldHorizontal = Infinity;
  for (const s of segments)
    for (const p of [s.a, s.b]) {
      const dy = Math.abs(p[1] - m.y);
      const dz = Math.abs(p[0] - m.z);
      if (dy > 0) yieldVertical = Math.min(yieldVertical, (s.yield * m.yy) / dy); // float division
      if (dz > 0) yieldHorizontal = Math.min(yieldHorizontal, (s.yield * m.zz) / dz); // float division
    }
  const vertical = plasticAxis(segments, 1);
  const horizontal = plasticAxis(segments, 0);
  return {
    area: m.area,
    neutralAxis: m.y,
    centreline: m.z,
    inertia: { vertical: m.yy, horizontal: m.zz },
    modulus,
    extremes: { top, deck, bottom, side },
    yieldMoment: { vertical: yieldVertical, horizontal: yieldHorizontal },
    plasticMoment: { vertical: vertical.moment, horizontal: horizontal.moment },
    plasticAxis: { vertical: vertical.axis, horizontal: horizontal.axis },
    shear: shearCapacity(section, panels),
  };
}
