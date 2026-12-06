// A ship's hatch cover as steel, not as a pressure head (BREAK-02, Fitzgerald structure plan J4): a stiffened plate laid on
// its coaming's bearing, loaded by the water on it, failing where its own steel fails. The cover is a grid of rigid plate
// elements (the applied element method of StructureSolver): `strips` across its width, each `segments` long across its
// span, the span joints carrying the true section of the strip's plate with its stiffeners (StructuralSection), the joints
// between strips the plate alone. It rests on the two bearings of its coaming by contact (simply supported, free to slide
// in), is pinned to them by its clamps where they are fastened, or is built in. Each step the solver turns the pressure
// field on the cover into forces on its elements, steps the structure, and writes one row a cover in the girderState
// layout the HullSolver reads, so a hold opening with `girderJoint: n` opens when cover n gives way.
//
// Closed forms it is checked against (plastic collapse of a beam under uniform load; Neal 1977, The Plastic Methods of
// Structural Analysis, ch. 2; Hughes and Paik 2010, Ship Structural Analysis and Design, ch. 16): a simply supported
// span collapses at q = 8 M_p / L^2, a built-in one at q = 16 M_p / L^2 (hinges at both ends and the middle).
import type { Physics } from '../physics.js';
import type { Vec3 } from '../math.js';
import {
  type FieldDescriptor,
  type Port,
  RATE_LEVELS,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import { GIRDER_SEAM_BROKEN_WORD, GIRDER_SEAM_LAYOUT, GIRDER_SEAM_QUANTITY, GIRDER_SEAM_WORDS } from '../crush/port.js';
import { invalidStructure } from './errors.js';
import {
  type StructuralConnection,
  type StructuralElement,
  type StructuralMaterial,
  type StructuralSection,
  StructureSolver,
} from './index.js';
import type { LateralPressure } from './pressure-loads.js';

/**
 * Hull steel for a 1958 hatch cover, a PROXY: the scantling plan of the Fitzgerald's covers (Great Lakes Engineering Works
 * hull 301) has not been read, and no source read names the grade. The values are today's ABS Grade A ordinary-strength
 * hull steel minimums (yield 235 MPa, tensile 400 MPa; ABS Rules for Materials and Welding, Part 2; SSAB's ABS A, B, D, E
 * data sheet), the shear strength 0.58 of the tensile (von Mises), and EN 1993-1-1's class 1 hinge rotation.
 */
export const HATCH_COVER_STEEL: StructuralMaterial = Object.freeze({
  name: 'ABS Grade A hull steel (proxy for the 1958 cover steel)',
  density: 7850,
  youngs: 210e9,
  tensile: 400e6,
  cohesion: 232e6,
  friction: 0.4,
  compressive: 400e6,
  yield: 235e6,
  rotationCapacity: 0.1,
  damping: 0.02,
  source:
    'PROXY: ABS Grade A minimums (yield 235 MPa, tensile 400 MPa), SSAB ABS steel data sheet; shear 0.58 f_u; EN 1993-1-1 class 1 rotation',
});

/** Flat-bar stiffeners welded under the plate, running across the span (x), on even centres across the width. */
export interface HatchCoverStiffener {
  /** The bar's depth below the plate, m. */
  readonly height: number;
  /** Its thickness, m. */
  readonly thickness: number;
  /** Centre to centre across the width, m. */
  readonly spacing: number;
}

/** A hatch cover and its coaming: sizes in metres, x across the span (between the bearings), z along the width. */
export interface HatchCoverOptions {
  /** The cover's length across its span, m. */
  readonly length: number;
  /** Its width, m. */
  readonly width: number;
  /** The plate's thickness, m. */
  readonly plate: number;
  /** The coaming's clear opening across the span, m (default the length less two bearings): its inner faces. */
  readonly opening?: number;
  /** The width of each bearing the cover lands on (the coaming's top flange), m (default 0.0762, a 3 in angle). */
  readonly bearing?: number;
  /** The coaming's height over the deck, m (default 0.6096, 24 in): a cover sunk that far below its bearings is open. */
  readonly coaming?: number;
  /**
   * The gasket's thickness under the cover's edge, m (default 0.0143, 9/16 in): an edge lifted that far off its bearing
   * no longer seals, and the cover is open.
   */
  readonly gasket?: number;
  /** Stiffeners (default none: a bare plate). */
  readonly stiffener?: HatchCoverStiffener;
  /** The cover's whole mass, kg (default its plate's and stiffeners' steel): the rest of its steel, smeared over it. */
  readonly mass?: number;
  /** Its steel (default {@link HATCH_COVER_STEEL}). */
  readonly material?: StructuralMaterial;
  /**
   * How its span ends are held: 'resting' on the bearings (simply supported, free to slide in), 'clamped' (resting, and
   * pinned to the bearings by its clamps), or 'fixed' (built in: the span section carries on into the support).
   * Default 'clamped'.
   */
  readonly edges?: 'resting' | 'clamped' | 'fixed';
  /** The clamps round its edge: how many in all and their bolts' diameter, m (default 68 of 0.019 m). */
  readonly clamps?: { readonly count: number; readonly diameter: number; readonly material?: StructuralMaterial };
  /**
   * Elements across the span (even, default 4: joints at the middle and the quarter points) and strips across the width
   * (default 7, or 1 for a bare plate). Longer elements keep more of the steel's stiffness under the rigid world's soft
   * step (the share grows as their length to the fourth): see StructuralInterface.stiffness.
   */
  readonly segments?: number;
  readonly strips?: number;
}

/**
 * The SS Edmund Fitzgerald's cargo hatch cover. SOURCED: one piece, 11 ft 7 in by 54 ft 0 in, of 5/16 in stiffened steel
 * plate, landing on a 3 x 3 in angle round the top of a 24 in coaming over an 11 by 48 ft opening (the longitudinal
 * coamings 3 ft outboard), held by 68 Kestner clamps on about 2 ft centres (USCG Marine Board report 16732/64216, 1977,
 * p. 4; NTSB MAR-78-3, "Vessel Information"); weighing about 14,000 lb (NTSB MAR-78-3, appendix on hatch cover handling).
 * PROXY, never read in a source: the stiffeners and the clamps' bolts. The stiffeners are the smallest flat bars that meet
 * the Great Lakes rule the report cites (46 CFR 45.145, current text: 250 lb/ft^2 on a cover in position 1, the steel's
 * ultimate strength 4.25 times the stress, deflection at most 0.0028 of the span, plate at least 1 percent of the
 * stiffener spacing), at the widest spacing the 5/16 in plate allows (31.25 in) and a 1/2 in bar: 195 x 12.7 mm, 21 bars,
 * 1.44 t, so plate and bars weigh 5.06 t of the cover's 6.35 t (the rest, its edge bars and skirt, is smeared over it).
 * The clamp bolt is IACS Recommendation 14's least rod for a hatch over 5 m^2, 19 mm. The steel is {@link HATCH_COVER_STEEL}.
 */
export const FITZGERALD_HATCH_COVER: HatchCoverOptions = Object.freeze({
  length: 3.5306,
  width: 16.4592,
  plate: 0.0079375,
  opening: 3.3528,
  bearing: 0.0762,
  coaming: 0.6096,
  gasket: 0.0143,
  stiffener: Object.freeze({ height: 0.195, thickness: 0.0127, spacing: 0.79375 }),
  mass: 6350,
  material: HATCH_COVER_STEEL,
  edges: 'clamped' as const,
  clamps: Object.freeze({ count: 68, diameter: 0.019 }),
});

/** A cover built for a StructureSolver: its elements, connections, and where its parts are in them. */
export interface HatchCoverModel {
  readonly elements: readonly StructuralElement[];
  readonly connections: readonly StructuralConnection[];
  /** The elements of each strip, across the span (strip-major: `strips[k][s]`). */
  readonly strips: readonly (readonly number[])[];
  /** The supports (fixed elements): the bearings, or the built-in ends. */
  readonly supports: readonly number[];
  /** Indices into `connections` of the span joints, and of the clamps. */
  readonly spanJoints: readonly number[];
  readonly clampJoints: readonly number[];
  /** The section of one strip's span joint, and the span the closed forms use (between bearings or built-in ends), m. */
  readonly section: StructuralSection;
  readonly span: number;
  /** The cover's centre (its underside's middle) and its sizes as built. */
  readonly centre: Vec3;
  readonly options: Required<Omit<HatchCoverOptions, 'stiffener' | 'mass'>> & {
    readonly stiffener?: HatchCoverStiffener;
    readonly mass: number;
  };
}

const GAP = 0.003;
const BEARING_DEPTH = 0.05;
const BEARING_DROP = 0.002;

function positive(x: unknown): x is number {
  return typeof x === 'number' && x > 0 && Number.isFinite(x);
}

function resolve(o: HatchCoverOptions): HatchCoverModel['options'] {
  if (!o || !positive(o.length) || !positive(o.width) || !positive(o.plate))
    throw invalidStructure('A hatch cover has a length, width and plate thickness, finite and above 0 m.');
  const bearing = o.bearing ?? 0.0762,
    opening = o.opening ?? o.length - 2 * bearing,
    edges = o.edges ?? 'clamped',
    stiffener = o.stiffener,
    segments = o.segments ?? 4,
    strips = o.strips ?? (stiffener ? 7 : 1),
    material = o.material ?? HATCH_COVER_STEEL,
    clamps = o.clamps ?? { count: 68, diameter: 0.019 };
  if (!positive(bearing) || !positive(opening) || opening >= o.length)
    throw invalidStructure('A hatch cover lands on bearings above 0 m wide over an opening shorter than the cover.');
  if (!['resting', 'clamped', 'fixed'].includes(edges))
    throw invalidStructure("A hatch cover's edges are 'resting', 'clamped' or 'fixed'.");
  if (stiffener && !(positive(stiffener.height) && positive(stiffener.thickness) && positive(stiffener.spacing)))
    throw invalidStructure("A stiffener's height, thickness and spacing are finite and above 0 m.");
  if (!(Number.isInteger(segments) && segments >= 2 && segments % 2 === 0))
    throw invalidStructure('A hatch cover has an even number of segments across its span, 2 or more.');
  if (!(Number.isInteger(strips) && strips >= 1)) throw invalidStructure('A hatch cover has one strip or more.');
  if (!(Number.isInteger(clamps.count) && clamps.count >= 0 && positive(clamps.diameter)))
    throw invalidStructure("A hatch cover's clamps are a whole count of 0 or more with a bolt diameter above 0 m.");
  if (o.coaming !== undefined && !positive(o.coaming)) throw invalidStructure("A coaming's height is above 0 m.");
  if (o.gasket !== undefined && !positive(o.gasket)) throw invalidStructure("A gasket's thickness is above 0 m.");
  const steel =
    o.length * o.width * o.plate +
    (stiffener ? stiffenerCount(o.width, stiffener) * o.length * stiffener.height * stiffener.thickness : 0);
  const mass = o.mass ?? steel * material.density;
  if (!positive(mass)) throw invalidStructure("A hatch cover's mass is above 0 kg.");
  return {
    length: o.length,
    width: o.width,
    plate: o.plate,
    opening,
    bearing,
    coaming: o.coaming ?? 0.6096,
    gasket: o.gasket ?? 0.0143,
    ...(stiffener ? { stiffener } : {}),
    mass,
    material,
    edges,
    clamps,
    segments,
    strips,
  };
}

function stiffenerCount(width: number, s: HatchCoverStiffener): number {
  return Math.max(1, Math.round(width / s.spacing));
}

/**
 * The section of a plate `b` wide and `t` thick with `n` flat bars `h` by `tw` under it at offsets `z` across it, about
 * the joint's axes (u up, v across: bending under a pressure turns it about v). Also its plastic neutral axis below the
 * plate's top, m.
 */
export function stiffenedSection(
  b: number,
  t: number,
  bars: { readonly height: number; readonly thickness: number; readonly offsets: readonly number[] } | undefined,
): StructuralSection & { readonly neutral: number; readonly plasticNeutral: number } {
  const n = bars ? bars.offsets.length : 0,
    h = bars?.height ?? 0,
    tw = bars?.thickness ?? 0,
    ap = b * t,
    ab = n * h * tw,
    area = ap + ab,
    // Elastic neutral axis below the top, and the second moment about the horizontal axis (bending about v).
    y = (ap * (t / 2) + ab * (t + h / 2)) / area,
    iv =
      (b * t * t * t) / 12 +
      ap * (y - t / 2) * (y - t / 2) +
      (n * tw * h * h * h) / 12 +
      ab * (t + h / 2 - y) * (t + h / 2 - y),
    sv = iv / Math.max(y, t + h - y);
  // Plastic neutral axis: half the area each side.
  let yp: number, zv: number;
  if (ap >= area / 2) {
    yp = area / 2 / b;
    zv = (b * yp * yp) / 2 + (b * (t - yp) * (t - yp)) / 2 + ab * (t + h / 2 - yp);
  } else {
    yp = t + (area / 2 - ap) / (n * tw);
    zv = ap * (yp - t / 2) + (n * tw * (yp - t) * (yp - t)) / 2 + (n * tw * (t + h - yp) * (t + h - yp)) / 2;
  }
  // About the vertical axis (in-plane bending): the plate and the bars at their offsets.
  let iu = (t * b * b * b) / 12,
    zu = (t * b * b) / 4,
    far = b / 2;
  for (const z of bars?.offsets ?? []) {
    iu += (h * tw * tw * tw) / 12 + h * tw * z * z;
    zu += h * tw * Math.abs(z);
    far = Math.max(far, Math.abs(z) + tw / 2);
  }
  return {
    area,
    inertia: [iu, iv],
    elastic: [iu / far, sv],
    plastic: [zu, zv],
    // The bars' webs and the plate's own depth carry the shear of a span joint.
    shearArea: n * h * tw + b * t,
    neutral: y,
    plasticNeutral: yp,
  };
}

/**
 * Builds a hatch cover as elements and connections for a StructureSolver: its underside's middle at `centre`, its span
 * along x and its width along z.
 * @throws StructureError (code 'invalid') for sizes that are not finite and above 0, an odd segment count, or edges that are
 * not one of the three.
 */
export function hatchCover(options: HatchCoverOptions, centre: Vec3 = [0, 0, 0]): HatchCoverModel {
  if (!(centre?.length === 3 && centre.every(Number.isFinite)))
    throw invalidStructure("A cover's centre is three finite metres.");
  const o = resolve(options),
    { length, width, plate: t, segments, strips, stiffener } = o,
    dx = length / segments,
    dz = width / strips,
    [cx, cy, cz] = centre,
    elements: StructuralElement[] = [],
    connections: StructuralConnection[] = [],
    stripElements: number[][] = [],
    spanJoints: number[] = [],
    clampJoints: number[] = [];
  // Stiffener centres across the width, and which strip each falls in.
  const bars = stiffener ? stiffenerCount(width, stiffener) : 0,
    barZ = Array.from({ length: bars }, (_, i) => ((i + 0.5) * width) / bars - width / 2);
  const sections = Array.from({ length: strips }, (_, k) => {
    const z0 = -width / 2 + k * dz,
      mid = z0 + dz / 2,
      offsets = barZ.filter((z) => z >= z0 && (z < z0 + dz || (k === strips - 1 && z <= z0 + dz))).map((z) => z - mid);
    return stiffenedSection(
      dz,
      t,
      stiffener && offsets.length ? { height: stiffener.height, thickness: stiffener.thickness, offsets } : undefined,
    );
  });
  // The steel built (plate boxes) carries the cover's whole mass: a smeared density.
  const halfX = dx / 2 - GAP / 2,
    volume = segments * strips * 2 * halfX * t * dz,
    material: StructuralMaterial = { ...o.material, density: o.mass / volume };
  for (let k = 0; k < strips; k++) {
    const row: number[] = [],
      z = cz - width / 2 + (k + 0.5) * dz;
    for (let s = 0; s < segments; s++) {
      row.push(elements.length);
      elements.push({
        position: [cx - length / 2 + (s + 0.5) * dx, cy + t / 2, z],
        halfExtents: [halfX, t / 2, dz / 2],
        material,
      });
    }
    stripElements.push(row);
  }
  // The span joints: each strip's true section, at its plastic neutral axis.
  const joint = (a: number, b: number, x: number, k: number) => {
    const section = sections[k]!;
    connections.push({
      a,
      b,
      point: [x, cy + t - section.plasticNeutral, cz - width / 2 + (k + 0.5) * dz],
      normal: [1, 0, 0],
      size: [t + (stiffener?.height ?? 0), dz],
      material: o.material,
      section,
    });
    spanJoints.push(connections.length - 1);
  };
  stripElements.forEach((row, k) => {
    for (let s = 0; s + 1 < segments; s++) joint(row[s]!, row[s + 1]!, cx - length / 2 + (s + 1) * dx, k);
  });
  const supports: number[] = [];
  let span: number;
  if (o.edges === 'fixed') {
    // Built in: a fixed support beyond each end, joined by the span section at the cover's ends.
    span = length;
    for (const side of [-1, 1]) {
      supports.push(elements.length);
      elements.push({
        position: [cx + side * (length / 2 + dx / 2), cy + t / 2, cz],
        halfExtents: [halfX, t / 2, width / 2],
        material: o.material,
        fixed: true,
      });
    }
    stripElements.forEach((row, k) => {
      joint(supports[0]!, row[0]!, cx - length / 2, k);
      joint(row[segments - 1]!, supports[1]!, cx + length / 2, k);
    });
  } else {
    // The bearings: the coaming's top flanges under the cover's ends.
    const at = o.opening / 2 + o.bearing / 2;
    span = o.opening + o.bearing;
    for (const side of [-1, 1]) {
      supports.push(elements.length);
      elements.push({
        // Its top a little under the cover's underside, past the interface tolerance: the cover rests on it by contact
        // (settling that far in its first steps), never glued to it as a face the structure would join.
        position: [cx + side * at, cy - BEARING_DROP - BEARING_DEPTH / 2, cz],
        halfExtents: [o.bearing / 2, BEARING_DEPTH / 2, width / 2],
        material: o.material,
        fixed: true,
      });
    }
    if (o.edges === 'clamped' && o.clamps.count > 0) {
      // The clamps on the two bearing edges, their share of the perimeter's count, shared out over the strips.
      const onEdge = Math.round((o.clamps.count * width) / (2 * (width + length))),
        d = o.clamps.diameter,
        bolt = (Math.PI * d * d) / 4;
      stripElements.forEach((row, k) => {
        const n = Math.round(((k + 1) * onEdge) / strips) - Math.round((k * onEdge) / strips);
        if (n === 0) return;
        const section: StructuralSection = {
          area: n * bolt,
          inertia: [(n * Math.PI * d * d * d * d) / 64, (n * Math.PI * d * d * d * d) / 64],
          elastic: [(n * Math.PI * d * d * d) / 32, (n * Math.PI * d * d * d) / 32],
          plastic: [(n * d * d * d) / 6, (n * d * d * d) / 6],
          shearArea: n * bolt,
          torsion: (n * Math.PI * d * d * d) / 16,
        };
        for (const [side, element] of [
          [0, row[0]!],
          [1, row[segments - 1]!],
        ] as const) {
          connections.push({
            a: supports[side]!,
            b: element,
            point: [cx + (side ? 1 : -1) * at, cy, cz - width / 2 + (k + 0.5) * dz],
            normal: [0, 1, 0],
            size: [d * Math.sqrt(n), d * Math.sqrt(n)],
            material: o.clamps.material ?? o.material,
            section,
          });
          clampJoints.push(connections.length - 1);
        }
      });
    }
  }
  return {
    elements,
    connections,
    strips: stripElements,
    supports,
    spanJoints,
    clampJoints,
    section: sections[0]!,
    span,
    centre: [cx, cy, cz],
    options: o,
  };
}

/** A cover's collapse pressures by the closed forms, Pa, and as heads of fresh water, m. */
export interface HatchCoverCapacity {
  /** The whole cover's plastic moment across its width, N m. */
  readonly plasticMoment: number;
  /** Its own weight as a pressure, Pa. */
  readonly weight: number;
  /** The mechanism pressures over its own weight, Pa: resting (8 M_p / L^2) and built in (16 M_p / L^2). */
  readonly resting: number;
  readonly builtIn: number;
  /** The plate between two stiffeners, held by the plate beyond them: 16 m_p / s^2, Pa (Infinity without stiffeners). */
  readonly panel: number;
  /** The same pressures as heads of fresh water, m. */
  readonly heads: { readonly resting: number; readonly builtIn: number; readonly panel: number };
}

/** The closed-form collapse pressures of a cover (Neal 1977; Hughes and Paik 2010): what its solver is tested against. */
export function hatchCoverCapacity(options: HatchCoverOptions, gravity = 9.80665, water = 1000): HatchCoverCapacity {
  const model = hatchCover(options),
    o = model.options,
    fy = o.material.yield;
  if (fy === undefined) throw invalidStructure("A hatch cover's steel has a yield stress.");
  const strips = model.strips.length,
    joints = model.spanJoints.slice(0, strips * (o.segments - 1)),
    plasticMoment = joints
      .filter((_, i) => i % (o.segments - 1) === 0)
      .reduce((sum, j) => sum + fy * Math.min(...model.connections[j]!.section!.plastic), 0),
    area = o.length * o.width,
    weight = (o.mass * gravity) / area,
    span = o.edges === 'fixed' ? o.length : o.opening + o.bearing,
    resting = (8 * plasticMoment) / (span * span * o.width) - weight,
    builtIn = (16 * plasticMoment) / (o.length * o.length * o.width) - weight,
    panel = o.stiffener ? (16 * fy * o.plate * o.plate) / 4 / (o.stiffener.spacing * o.stiffener.spacing) : Infinity,
    head = (p: number) => p / (water * gravity);
  return {
    plasticMoment,
    weight,
    resting,
    builtIn,
    panel,
    heads: { resting: head(resting), builtIn: head(builtIn), panel: head(panel) },
  };
}

/** Words of a cover's row in {@link HatchCoverSolver.coversField}: the girderState layout, broken flag last. */
export const HATCH_COVER_WORDS = GIRDER_SEAM_WORDS;

/** A cover placed in a world: what it is, where (its underside's middle), and the pressure on it. */
export interface HatchCoverPlacement {
  readonly cover: HatchCoverOptions;
  readonly centre: Vec3;
  /** The pressure on its top, in its own frame (x across its span and z along its width, from its centre). */
  readonly pressure: LateralPressure;
}

/** What a {@link HatchCoverSolver} is made from. */
export interface HatchCoverParams {
  /** The rigid world its elements live in (the Physics a RigidSolver steps). */
  readonly physics: Physics;
  readonly covers: readonly HatchCoverPlacement[];
  /** Seconds the covers take up their own weight before anything can fail (default 0.5). */
  readonly settle?: number;
  /** Its rate level (default 0). */
  readonly rate?: RateLevel;
}

/** One cover as it stands. */
export interface HatchCoverState {
  /** How far its middle has sunk below where it was built, m. */
  readonly sag: number;
  /** Its most loaded span joint's moment over its plastic moment. */
  readonly utilisation: number;
  /** Span joints yielding as plastic hinges (or torn). */
  readonly hinges: number;
  /** How far its ends have slid in off their bearings, m (the most of the two). */
  readonly slide: number;
  /** Clamps broken. */
  readonly clampsBroken: number;
  /**
   * Whether it has given way, and how: 'torn' (a joint of its own steel broke), 'dislodged' (an end slid in off its
   * bearing), 'sunk' (its middle sank its coaming's height), or 'lifted' (an edge rose off its bearing past its gasket).
   */
  readonly broken: boolean;
  readonly mode: 'intact' | 'torn' | 'dislodged' | 'sunk' | 'lifted';
}

const F64 = 8;
const MODES = ['intact', 'torn', 'dislodged', 'sunk', 'lifted'] as const;

/**
 * Hatch covers that fail through their own steel under the water on them (BREAK-02): a framework solver, added to the
 * world before the RigidSolver of its `physics`. It runs a StructureSolver of every cover's elements, pushes each element
 * by its cover's pressure field every step, and writes `coversField`: six f64 words a cover in the girderState layout
 * (sag m, utilisation, hinges, slide m, mode code, broken 0 or 1), which a HullSolver takes as its `girderSeams` so a
 * hatch opening with `girderJoint: n` floods the hold once cover n gives way.
 */
export class HatchCoverSolver implements Solver<HatchCoverParams> {
  /** The covers' rows, girderState layout: pass it to the HullSolver as its girder seams. */
  readonly coversField: FieldDescriptor;
  /** The structure the covers are built as (its interfaces, failures and bodies). */
  readonly structure: StructureSolver;
  private host?: SolverHost;
  private params?: HatchCoverParams;
  private rows?: Region;
  private clock?: Region;
  private rate: RateLevel = 0;
  private models: {
    model: HatchCoverModel;
    first: number;
    spanInterfaces: number[];
    clampInterfaces: number[];
    joints: number;
  }[] = [];

  constructor(readonly id = 'hatch-covers') {
    if (typeof id !== 'string' || !id.trim() || id !== id.trim())
      throw invalidStructure('Give the hatch covers an id: a nonempty name without outer whitespace.');
    this.structure = new StructureSolver(`${id}:structure`);
    this.coversField = {
      name: `${id}:covers`,
      kind: 'surfaceSampleSet',
      quantity: GIRDER_SEAM_QUANTITY,
      unit: 'm, 1, 1, m, 1, 1',
      centring: 'particle',
    };
  }

  describe(): SolverDescription {
    const inner = this.structure.describe();
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [...inner.fields, { field: this.coversField, access: 'write' }],
    };
  }

  init(host: SolverHost, params: HatchCoverParams): void {
    if (this.rows) throw invalidStructure('These hatch covers are already in a world; make a new HatchCoverSolver.');
    if (!params?.physics) throw invalidStructure('Give the hatch covers the Physics its RigidSolver steps.');
    if (!Array.isArray(params.covers) || params.covers.length === 0)
      throw invalidStructure('Give the hatch cover solver one cover or more.');
    const rate = params.rate ?? 0;
    if (!Number.isInteger(rate) || rate < 0 || rate >= RATE_LEVELS)
      throw invalidStructure(`Choose a rate level from 0 to ${RATE_LEVELS - 1}.`);
    const elements: StructuralElement[] = [],
      connections: StructuralConnection[] = [];
    const built = params.covers.map((placement, i) => {
      if (typeof placement?.pressure !== 'function')
        throw invalidStructure(`Give cover ${i} its pressure, a function of x, z and t.`);
      const model = hatchCover(placement.cover, placement.centre),
        first = elements.length,
        firstJoint = connections.length;
      elements.push(...model.elements);
      for (const c of model.connections) connections.push({ ...c, a: c.a + first, b: c.b + first });
      return { model, first, firstJoint };
    });
    this.structure.init(host, {
      physics: params.physics,
      elements,
      connections,
      settle: params.settle ?? 0.5,
      rate,
    });
    // Each connection's interface, found by the pair of elements it joins (a span joint and a clamp never share one).
    const interfaces = this.structure.interfaces,
      byPair = new Map<string, number>();
    interfaces.forEach((f, i) => byPair.set(`${f.a}:${f.b}`, i));
    this.models = built.map(({ model, first, firstJoint }) => ({
      model,
      first,
      joints: firstJoint,
      spanInterfaces: model.spanJoints.map(
        (j) => byPair.get(`${connections[firstJoint + j]!.a}:${connections[firstJoint + j]!.b}`)!,
      ),
      clampInterfaces: model.clampJoints.map(
        (j) => byPair.get(`${connections[firstJoint + j]!.a}:${connections[firstJoint + j]!.b}`)!,
      ),
    }));
    this.rows = host.allocate(
      `${this.id}:covers`,
      this.models.length * HATCH_COVER_WORDS * F64,
      'f64',
      GIRDER_SEAM_LAYOUT,
    );
    this.clock = host.allocate(`${this.id}:clock`, F64, 'f64', 1);
    this.host = host;
    this.params = params;
    this.rate = rate;
  }

  private words(): Float64Array {
    return new Float64Array(this.host!.memory.buffer, this.rows!.byteOffset, this.models.length * HATCH_COVER_WORDS);
  }

  private time(): Float64Array {
    return new Float64Array(this.host!.memory.buffer, this.clock!.byteOffset, 1);
  }

  step(context: StepContext, dt: number): void {
    if (!this.params) throw invalidStructure('Add the hatch covers to a PhysicsWorld before stepping them.');
    const clock = this.time(),
      t = clock[0]!,
      bodies = this.structure.bodies;
    // The pressure on each element's top, square to it as it turns, over its pitch of the cover's plan.
    this.models.forEach(({ model, first }, c) => {
      const pressure = this.params!.covers[c]!.pressure,
        o = model.options,
        [cx, , cz] = model.centre,
        area = (o.length / o.segments) * (o.width / o.strips);
      for (const row of model.strips)
        for (const e of row) {
          const body = bodies[first + e]!,
            base = model.elements[e]!.position,
            p = pressure(base[0] - cx, base[2] - cz, t),
            // A pressure that has not changed since the last step does not wake a cover at rest: asleep, its turn is the one
            // it fell asleep with, so its push is the one it already holds. Waking it each step would hand it gravity's
            // substep once more and the kinetic energy that the contacts leave in a waking body, energy no force made.
            changed = p !== pressure(base[0] - cx, base[2] - cz, t - dt),
            [x, y, z, w] = body.rotation,
            // The body's up: its rotation applied to [0, 1, 0].
            up: Vec3 = [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
          body
            .resetForces(changed)
            .addForce([-p * area * up[0], -p * area * up[1], -p * area * up[2]], undefined, changed);
        }
    });
    this.structure.step(context, dt);
    clock[0] = t + dt;
    this.measure();
  }

  private measure(): void {
    const w = this.words(),
      bodies = this.structure.bodies,
      interfaces = this.structure.interfaces;
    this.models.forEach(({ model, first, spanInterfaces }, c) => {
      const at = c * HATCH_COVER_WORDS,
        o = model.options,
        half = o.segments / 2;
      let sag = 0,
        lift = 0,
        slide = 0,
        utilisation = 0,
        hinges = 0,
        torn = false;
      for (const row of model.strips) {
        for (const e of [row[half - 1]!, row[half]!])
          sag = Math.max(sag, model.elements[e]!.position[1] - bodies[first + e]!.position[1]);
        if (o.edges !== 'fixed')
          for (const [e, side] of [
            [row[0]!, -1],
            [row[o.segments - 1]!, 1],
          ] as const) {
            // The outer edge's travel in toward the opening: its corner's x against where it was built.
            const body = bodies[first + e]!,
              hx = model.elements[e]!.halfExtents[0],
              // How far the edge's underside has risen: the centre's rise and its turn at the outer edge.
              [qx, qy, qz, qw] = body.rotation,
              rise = body.position[1] - model.elements[e]!.position[1] + side * hx * 2 * (qx * qy + qw * qz),
              [, y, z] = body.rotation,
              edge = body.position[0] + side * hx * (1 - 2 * (y * y + z * z)),
              built = model.elements[e]!.position[0] + side * hx;
            slide = Math.max(slide, side * (built - edge));
            lift = Math.max(lift, rise);
          }
      }
      for (const i of spanInterfaces) {
        const f = interfaces[i]!;
        if (f.plasticMoment > 0) utilisation = Math.max(utilisation, f.moment / f.plasticMoment);
        if (f.state === 'hinge' || f.state === 'broken') hinges++;
        if (f.state === 'broken' || f.state === 'cracked' || f.state === 'slid') torn = true;
      }
      const overlap = (o.length - o.opening) / 2,
        was = w[at + GIRDER_SEAM_BROKEN_WORD] === 1,
        mode = was
          ? w[at + 4]!
          : torn
            ? 1
            : o.edges !== 'fixed' && slide > overlap
              ? 2
              : sag > o.coaming
                ? 3
                : o.edges !== 'fixed' && lift > o.gasket
                  ? 4
                  : 0;
      w[at] = sag;
      w[at + 1] = utilisation;
      w[at + 2] = hinges;
      w[at + 3] = slide;
      w[at + 4] = mode;
      w[at + GIRDER_SEAM_BROKEN_WORD] = mode > 0 ? 1 : 0;
    });
  }

  /** Cover `index` as it stands. */
  read(index: number): HatchCoverState {
    if (!this.rows) throw invalidStructure('Add the hatch covers to a PhysicsWorld before reading them.');
    if (!(Number.isInteger(index) && index >= 0 && index < this.models.length))
      throw invalidStructure(`Read a cover from 0 to ${this.models.length - 1}.`);
    const w = this.words(),
      at = index * HATCH_COVER_WORDS,
      interfaces = this.structure.interfaces,
      { clampInterfaces } = this.models[index]!;
    let clampsBroken = 0;
    for (const i of clampInterfaces) {
      const s = interfaces[i]!.state;
      if (s !== 'intact' && s !== 'hinge') clampsBroken++;
    }
    return {
      sag: w[at]!,
      utilisation: w[at + 1]!,
      hinges: w[at + 2]!,
      slide: w[at + 3]!,
      clampsBroken,
      broken: w[at + GIRDER_SEAM_BROKEN_WORD] === 1,
      mode: MODES[w[at + 4]!]!,
    };
  }

  /** The covers as built (their element and joint layout). */
  get covers(): readonly HatchCoverModel[] {
    return this.models.map((m) => m.model);
  }

  /** The structure's interface index of each span joint and clamp of cover `index`. */
  joints(index: number): { readonly span: readonly number[]; readonly clamps: readonly number[] } {
    const m = this.models[index];
    if (!m) throw invalidStructure(`Read a cover from 0 to ${this.models.length - 1}.`);
    return { span: m.spanInterfaces, clamps: m.clampInterfaces };
  }

  exportPorts(tick: number): readonly Port[] {
    if (!this.rows) throw invalidStructure('Add the hatch covers to a PhysicsWorld before exporting them.');
    return [
      ...this.structure.exportPorts(tick),
      { field: this.coversField.name, region: this.rows, tick, cell: [0, 0, 0] },
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    if (!(this.rows && this.clock)) return [];
    return [...this.structure.stateRegions(), this.rows, this.clock];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
