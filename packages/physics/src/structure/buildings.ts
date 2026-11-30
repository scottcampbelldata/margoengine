// Builders for StructureSolver: walls in courses of masonry units, and a pre-war British brick house of such walls, bonded
// at its corners, with timber floors and a pitched plain-tile roof on rafters, purlins, king-post trusses and brick gables.
// Each returns elements (boxes with their materials) that the solver joins across every face they share, so a wall's bond,
// its openings and the floors and roof bearing on it carry load the way they would; the house's members that meet at an
// angle (a rafter on its wall plate, purlin and ridge, a truss's joints) are joined by `brickHouseConnections`.
import type { Quat, Vec3 } from '../math.js';
import { invalidStructure } from './errors.js';
import {
  STRUCTURAL_MATERIALS,
  type StructuralConnection,
  type StructuralElement,
  type StructuralMaterial,
  type StructuralSection,
  type StructureEnclosure,
  type StructureVent,
} from './index.js';

/** An opening in a wall (a window or a door): from and to along the wall from its start, its sill and head over the base, m. */
export interface WallOpening {
  readonly from: number;
  readonly to: number;
  readonly bottom: number;
  readonly top: number;
}

/**
 * A wall's toothed ends, so two walls meeting at a corner bond through it (toothed quoins): on every other course (`'even'`:
 * the first, third and on; `'odd'`: the second, fourth and on) the wall reaches `start` m back past its start and `end` m on
 * past its end. Give the two walls of a corner opposite courses.
 */
export interface WallToothing {
  readonly start?: number;
  readonly end?: number;
  readonly courses: 'even' | 'odd';
}

/** A wall of masonry units: where it starts, which way it runs, and its size, units, bond and openings. */
export interface MasonryWallOptions {
  /** The wall's start at its base, on its centre line, [x, y, z] m. */
  readonly start: Vec3;
  /** It runs along +x or +z. */
  readonly along: 'x' | 'z';
  readonly length: number;
  readonly height: number;
  readonly thickness: number;
  /** A unit's length and course height, m (default [0.45, 0.3]: an element of about two bricks by four courses). */
  readonly unit?: readonly [number, number];
  /**
   * 'running' (default: each course offset by half a unit) or 'stack'. A toothed wall's units are laid from both of each
   * course's ends in, its cut unit in the middle, so its courses break joint by the toothing itself (by `start`, half a unit
   * when it is the wall's thickness and the unit two thicknesses long).
   */
  readonly bond?: 'running' | 'stack';
  readonly openings?: readonly WallOpening[];
  /** Toothed ends that bond into the walls it meets (default none: straight ends). */
  readonly toothing?: WallToothing;
  /**
   * Spans along the wall, [from, to] m from its start, that every course keeps within one unit (no joint inside them),
   * where a wall or member butts against its face, so it meets whole units and no sliver of one (default none).
   */
  readonly whole?: readonly (readonly [number, number])[];
  /** Default brick in lime mortar. */
  readonly material?: StructuralMaterial;
}

/**
 * The span and joints of one course of a wall, along it from its start: where the course begins and ends (past the start
 * and end on a toothed course) and the joints between its units, each opening's sides not included.
 */
function courseJoints(
  length: number,
  unit: number,
  course: number,
  running: boolean,
  toothing: WallToothing | undefined,
  whole: readonly (readonly [number, number])[] = [],
): { from: number; to: number; joints: number[] } {
  const keep = (j: number) => !whole.some(([a, b]) => j > a - 1e-9 && j < b + 1e-9);
  const toothed = toothing !== undefined && course % 2 === (toothing.courses === 'even' ? 0 : 1),
    from = toothed ? -(toothing.start ?? 0) : 0,
    to = toothed ? length + (toothing.end ?? 0) : length,
    offset = toothing ? 0 : running && course % 2 === 1 ? unit / 2 : 0,
    joints: number[] = [];
  if (toothing) {
    // Laid from both quoins in, as a bricklayer does, each corner a whole unit lapping the wall it bonds into, the cut unit
    // in the middle (no closer than a quarter unit: a shorter one goes into its neighbour).
    const middle = (from + to) / 2;
    for (let s = from + unit; s <= middle + 1e-9; s += unit) joints.push(s);
    const right: number[] = [];
    for (let s = to - unit; s > middle + 1e-9; s -= unit) right.unshift(s);
    if (joints.length && right.length && right[0]! - joints.at(-1)! < unit / 4 - 1e-9) joints.pop();
    joints.push(...right);
    return { from, to, joints: joints.filter((s) => s > from + 1e-9 && s < to - 1e-9 && keep(s)) };
  }
  for (let s = from + offset + unit; s < to - 1e-9; s += unit) if (s > from + 1e-9) joints.push(s);
  if (offset > 1e-9 && from + offset < to - 1e-9) joints.unshift(from + offset);
  return { from, to, joints: joints.filter(keep) };
}

/** The elements of a masonry wall: its courses of units, cut short at its ends and around its openings. */
export function masonryWall(options: MasonryWallOptions): StructuralElement[] {
  const { start, along, length, height, thickness } = options,
    [unit, course] = options.unit ?? [0.45, 0.3],
    material = options.material ?? STRUCTURAL_MATERIALS.brickLime,
    running = (options.bond ?? 'running') === 'running',
    toothing = options.toothing;
  if (!start || start.length !== 3 || !start.every(Number.isFinite))
    throw invalidStructure('A wall starts at [x, y, z], three finite metres.');
  if (along !== 'x' && along !== 'z') throw invalidStructure("A wall runs along 'x' or 'z'.");
  for (const [v, label] of [
    [length, 'length'],
    [height, 'height'],
    [thickness, 'thickness'],
    [unit, 'unit length'],
    [course, 'course height'],
  ] as const)
    if (!(v! > 0 && Number.isFinite(v))) throw invalidStructure(`A wall's ${label} is above 0 m (got ${v}).`);
  if (
    toothing &&
    (!(toothing.courses === 'even' || toothing.courses === 'odd') ||
      ![toothing.start ?? 0, toothing.end ?? 0].every((v) => v >= 0 && Number.isFinite(v)))
  )
    throw invalidStructure("A wall's toothing reaches 0 m or more at each end, on 'even' or 'odd' courses.");
  const openings = options.openings ?? [];
  for (const o of openings)
    if (!(o.from < o.to && o.bottom < o.top && o.from >= 0 && o.to <= length && o.bottom >= 0 && o.top <= height))
      throw invalidStructure(
        'An opening lies inside its wall: from < to within the length, bottom < top within the height.',
      );
  const courses = Math.max(1, Math.round(height / course)),
    h = height / courses,
    out: StructuralElement[] = [];
  for (let c = 0; c < courses; c++) {
    const y0 = c * h,
      y1 = y0 + h,
      { from, to, joints } = courseJoints(length, unit, c, running, toothing, options.whole),
      // The joints of this course: every unit's, and each opening's sides.
      sides = openings.filter((o) => o.bottom < y1 - 1e-9 && o.top > y0 + 1e-9).flatMap((o) => [o.from, o.to]),
      // No unit shorter than a quarter of one beside an opening or at the wall's ends: a joint that near goes, the closer
      // joining its neighbour (it left 24 mm slivers beside a doorway).
      ends = [from, to, ...sides],
      cuts = new Set<number>([
        from,
        to,
        ...sides,
        ...joints.filter((j) => ends.every((e) => Math.abs(j - e) >= unit / 4 - 1e-9)),
      ]);
    const edges = [...cuts].sort((a, b) => a - b);
    for (let k = 0; k + 1 < edges.length; k++) {
      const a = edges[k]!,
        b = edges[k + 1]!;
      if (b - a < 1e-6) continue;
      const mid = (a + b) / 2;
      // Left out where an opening is.
      if (openings.some((o) => mid > o.from && mid < o.to && (y0 + y1) / 2 > o.bottom && (y0 + y1) / 2 < o.top))
        continue;
      const centre: Vec3 =
        along === 'x'
          ? [start[0] + mid, start[1] + (y0 + y1) / 2, start[2]]
          : [start[0], start[1] + (y0 + y1) / 2, start[2] + mid];
      out.push({
        position: centre,
        halfExtents: along === 'x' ? [(b - a) / 2, h / 2, thickness / 2] : [thickness / 2, h / 2, (b - a) / 2],
        material,
      });
    }
  }
  return out;
}

/** A brick house: its footprint, storeys, walls and roof. */
export interface BrickHouseOptions {
  /** The middle of its footprint at ground level, [x, y, z] m. */
  readonly centre: Vec3;
  /** Outside sizes along x and z, m (default 8 and 6). The roof spans the depth, its ridge along x: 9.14 m (30 ft) at most. */
  readonly width?: number;
  readonly depth?: number;
  /** Storeys and their height, m (default 2 of 2.7). */
  readonly storeys?: number;
  readonly storeyHeight?: number;
  /** Wall thickness, m (default 0.225: one brick, solid, as pre-war British houses). */
  readonly thickness?: number;
  /** Two windows a storey on each long wall, 1.2 by 1.2 m (default true). */
  readonly openings?: boolean;
  /** Glaze the windows with panes that break at their breaking pressure (default `STRUCTURAL_MATERIALS.glassAnnealed`); false leaves them open. */
  readonly glazing?: StructuralMaterial | false;
  readonly unit?: readonly [number, number];
  readonly masonry?: StructuralMaterial;
  /** The carcassing timber (default `STRUCTURAL_MATERIALS.timberBaltic`, the ungraded Baltic timber of the period). */
  readonly timber?: StructuralMaterial;
  /** The roof's pitch, degrees (default 40: plain tiles, steeper than their 33 degree 40 minute minimum). */
  readonly pitch?: number;
  /**
   * The roof's covering, a layer 0.05 m thick on the rafters: its density times 0.05 m is its weight a square metre (default
   * plain tiles on laths, 94 kg/m^2), its strengths those of the nails that hold it.
   */
  readonly covering?: StructuralMaterial;
  /** The length of the pieces the floors' joists and boards and the roof's ties, purlins and ridge are cut into, m (default 1). */
  readonly segment?: number;
  /**
   * The pieces each span of a member continuous over its supports is cut into: a rafter's span from eaves to purlin and
   * purlin to ridge, a purlin's from gable to truss and truss to truss (default 12). Such a member reads its moment over a
   * support low by its pieces' coarseness, converging at first order: a rafter under Jarrett's Ca roof pulse reads 42, 62
   * and 81 percent of its closed form over its purlin at 3, 6 and 12 pieces a span. A member spanning once between its
   * bearings (a floor or ceiling joist), its greatest moment at mid-span and set by statics alone, is cut by `segment`.
   */
  readonly memberPieces?: number;
}

/** One inch, m: the period's scantlings are in inches. */
const IN = 0.0254;

/**
 * A plain-tile covering on laths, as a layer 0.05 m thick: plain tiles 16 to 20 lb a square foot (Middleton, Hurst's table),
 * 18 taken, 87.9 kg/m^2, and fir laths 2 by 1 in at a 3.5 in gauge (a 10.5 in tile on a 3.5 in lap, Middleton's gauge rule),
 * 6.5 kg/m^2 of 450 kg/m^3 wood: 94.4 kg/m^2, 1,888 kg/m^3 over the layer. It holds by its nails: the nailed connection's
 * strengths. A model choice: the tiles and laths are one layer, its weight theirs, its stiffness the wood's.
 */
const plainTiles = (): StructuralMaterial => ({
  ...STRUCTURAL_MATERIALS.timberJoint,
  name: 'plain tiles on laths',
  density: 1888,
  source:
    'G. A. T. Middleton, Modern Buildings, Their Planning, Construction and Equipment, vol. 1 (Caxton, c. 1906), ch. XX (Hurst: plain tiles 16 to 20 lb/sq ft) and ch. XXII (tile 10.5 by 6.5 in, lap 3 to 4 in, gauge = (length - lap) / 2, laths 2 by 1 in); nails EN 1995-1-1 8.3',
});

/**
 * The house's members, in m, from the period's tables (Baltic fir, a 20 ft span, king-post trusses 10 ft apart):
 * - Floor joists 2 by 8 in at 12 in, Tredgold's single joists for a 10 ft bearing (F. Rivington's Notes on Building
 *   Construction, part 3 vol. 1, Fidler's edition, Longmans, Green: "Sizes for floor timbers"): the spine wall halves the
 *   house's 18 ft span.
 * - Ceiling joists 2 by 4.5 in, one beside each rafter pair: half the bearing in feet (9 ft over the spine wall) gives the
 *   depth in inches (same).
 * - Hurst's table for a 20 ft king-post roof (Middleton, Modern Buildings, ch. XX): tie beam 9.5 by 4 in, king post 4 by 3,
 *   principal rafters 4 by 4. It is for slate at 27 degrees; plain tiles weigh twice slate and the pitch is steeper, so the
 *   common rafters (2 by 3.5 in), braces (2 by 3.5) and purlins (4.75 by 8) are deepened by 1 in, Fidler's addition for a
 *   45 degree pitch (Notes on Building Construction, "Scantlings for wooden roofs"), and the purlins to 5 in broad: rafters
 *   2 by 4.5, braces 2 by 4.5, purlins 5 by 9 (model choices within the sources).
 * - Common rafters 15 in apart, Middleton's widest (ch. XX, "not greater than 15 inches apart").
 * - Trusses at most 10 ft apart, Middleton's purlin bearing ("should never be spaced at greater intervals than 10 feet").
 * - The ridge board 1.25 by 7 in: a model choice, as neither source gives its size.
 */
const FLOOR_JOIST = [2 * IN, 8 * IN, 12 * IN] as const;
const CEILING_JOIST = [2 * IN, 4.5 * IN] as const;
/** A half-brick partition's thickness, m (4.5 in, Middleton). */
const PARTITION = 4.5 * IN;
const RAFTER = [2 * IN, 4.5 * IN, 15 * IN] as const;
const PURLIN = [5 * IN, 9 * IN] as const;
const TIE_BEAM = [4 * IN, 9.5 * IN] as const;
const KING_POST = [4 * IN, 3 * IN] as const;
const PRINCIPAL = [4 * IN, 4 * IN] as const;
const BRACE = [2 * IN, 4.5 * IN] as const;
const RIDGE = [1.25 * IN, 7 * IN] as const;
const TRUSS_BAYS = 10 * 12 * IN;
const KING_POST_SPAN = 30 * 12 * IN;
/** The covering layer's thickness, m. */
const COVERING = 0.05;

/** The elements of a pre-war brick house: four walls bonded at their corners, timber floors, a pitched roof and its gables. */
export function brickHouse(options: BrickHouseOptions): StructuralElement[] {
  return house(options).elements;
}

/**
 * The connections of a `brickHouse` of the same options: its members that meet at an angle and share no face, each a nailed
 * (or strapped) joint of the nailed connection's strength: a rafter's foot on its wall plate, its seat on the purlin, its
 * head against the ridge and its foot nailed to the ceiling joist beside it (the tie that holds its thrust); a truss's
 * principal rafters on the tie beam and against the king post, its braces, and the purlins cleated to the principals. Pass
 * them as the structure's `connections`: without them the roof has nothing but contact to stand on.
 */
export function brickHouseConnections(options: BrickHouseOptions): StructuralConnection[] {
  return house(options).connections;
}

/**
 * A nailed joint for a `StructuralConnection` (spread it in: `{ a, b, point, normal, size, ...nailedJoint(4, 0.05) }`): `n`
 * round wire nails 3.1 mm across and 75 mm long, their lateral and withdrawal strengths from Eurocode 5
 * (EN 1995-1-1:2004, 8.3.1.1 and 8.3.2) in timber of the house's mean density, 450 kg/m^3: embedment f_h = 0.082 rho
 * d^-0.3 = 26.3 MPa, the nail's yield moment M_y = 0.3 f_u d^2.6 = 3.4 N m (f_u 600 MPa), a nail's lateral strength
 * 1.15 sqrt(2 M_y f_h d) plus its rope effect (a quarter of its withdrawal, at most 15 percent) = 0.98 kN, its withdrawal
 * f_ax d t = 20e-6 rho^2 d t = 0.50 kN over a 40 mm point. Its load-slip curve is Eurocode 5's pair taken bilinear: it slips
 * at its nails' slip modulus K_ser = rho_m^1.5 d^0.8 / 30 = 787 N/mm a nail (Table 7.1) up to their strength, then holds that
 * strength as the nails bend and the wood yields under them, and parts at the 15 mm of slip at which EN 26891's tests take a
 * joint's strength when it has not failed before (ISO 6891). Turning, it holds its nails' lateral strength times their
 * `lever` about the joint's middle (m), at their slip modulus times the lever squared, and breaks once turned so far its
 * nails have slipped 15 mm (15 mm / lever). The bilinear curve is the model choice: tests' curves round the knee.
 */
export function nailedJoint(n: number, lever: number): { material: StructuralMaterial; section: StructuralSection } {
  if (!(Number.isInteger(n) && n >= 1 && lever > 0 && Number.isFinite(lever)))
    throw invalidStructure(
      `A nailed joint has a whole number of nails, 1 or more, at a lever above 0 m (got ${n}, ${lever}).`,
    );
  const area = n * NAIL_AREA,
    shear = 983 / NAIL_AREA;
  return {
    material: {
      name: `nailed joint, ${n} nails`,
      density: 7850,
      youngs: 210e9,
      tensile: 502 / NAIL_AREA,
      cohesion: shear,
      friction: 0.5,
      compressive: shear,
      yield: shear,
      rotationCapacity: 0.015 / lever,
      slip: 0.015,
      slipModulus: NAIL_SLIP_MODULUS / NAIL_AREA,
      damping: 0.05,
      source:
        'EN 1995-1-1:2004 8.3.1.1 (8.6, 8.14 to 8.16) and 8.3.2 (8.23, 8.25), 3.1 mm round wire nails, rho 450 kg/m^3; slip EN 26891:1991',
    },
    section: {
      area,
      inertia: [area * lever * lever, area * lever * lever],
      elastic: [area * lever, area * lever],
      plastic: [area * lever, area * lever],
      torsion: area * lever,
    },
  };
}

/**
 * A 3.1 mm nail's slip modulus in timber of 450 kg/m^3, N/m: Eurocode 5's K_ser = rho_m^1.5 d^0.8 / 30 N/mm for nails
 * driven without pre-drilling (EN 1995-1-1:2004, Table 7.1), 787 N/mm a nail and shear plane.
 */
const NAIL_SLIP_MODULUS = (450 ** 1.5 * 3.1 ** 0.8 * 1000) / 30;

/** A 3.1 mm nail's cross-section, m^2. */
const NAIL_AREA = (Math.PI * 0.0031 * 0.0031) / 4;

const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A rotation about x by `angle` radians. */
const aboutX = (angle: number): Quat => [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];

function house(options: BrickHouseOptions): { elements: StructuralElement[]; connections: StructuralConnection[] } {
  const { centre } = options,
    width = options.width ?? 8,
    depth = options.depth ?? 6,
    storeys = options.storeys ?? 2,
    storeyHeight = options.storeyHeight ?? 2.7,
    t = options.thickness ?? 0.225,
    masonry = options.masonry ?? STRUCTURAL_MATERIALS.brickLime,
    timber = options.timber ?? STRUCTURAL_MATERIALS.timberBaltic,
    covering = options.covering ?? plainTiles(),
    unit = options.unit ?? [0.45, 0.3],
    segment = options.segment ?? 1,
    pitch = ((options.pitch ?? 40) * Math.PI) / 180,
    memberPieces = options.memberPieces ?? 12;
  if (!(Number.isInteger(memberPieces) && memberPieces >= 2 && memberPieces <= 64))
    throw invalidStructure(`A member's span is cut into 2 to 64 pieces (got ${memberPieces}).`);
  if (!(segment > 0 && Number.isFinite(segment)))
    throw invalidStructure(`A roof segment is above 0 m (got ${segment}).`);
  if (!centre || centre.length !== 3 || !centre.every(Number.isFinite))
    throw invalidStructure('A house stands at [x, y, z], three finite metres.');
  if (!(width > 4 * t && depth > 4 * t))
    throw invalidStructure('A house is wider and deeper than four wall thicknesses.');
  if (!(depth <= KING_POST_SPAN + 1e-9))
    throw invalidStructure(`A house's king-post roof spans 9.14 m (30 ft) at most (got a depth of ${depth} m).`);
  if (!(Number.isInteger(storeys) && storeys >= 1 && storeys <= 6))
    throw invalidStructure('A house has 1 to 6 storeys.');
  if (!(pitch >= (20 * Math.PI) / 180 && pitch <= (60 * Math.PI) / 180))
    throw invalidStructure(`A roof's pitch is 20 to 60 degrees (got ${options.pitch}).`);
  const height = storeys * storeyHeight,
    x0 = centre[0] - width / 2,
    z0 = centre[2] - depth / 2,
    y0 = centre[1],
    out: StructuralElement[] = [],
    connections: StructuralConnection[] = [],
    push = (e: StructuralElement): number => out.push(e) - 1;
  // The long walls (along x) and the end walls (along z) meet in toothed quoins: on even courses the long walls run through
  // the corners, on odd courses the end walls do, so each corner unit is bonded into both walls.
  // Where the spine wall between the front and back rooms butts against the end walls, along them from their start (z0 + t),
  // 10 mm clear each side.
  const spineSpan = [depth / 2 - t - PARTITION / 2 - 0.01, depth / 2 - t + PARTITION / 2 + 0.01] as const;
  const longToothing: WallToothing = { start: t, end: t, courses: 'even' },
    endToothing: WallToothing = { start: t, end: t, courses: 'odd' },
    longLength = width - 2 * t,
    glass = options.glazing === false ? undefined : (options.glazing ?? STRUCTURAL_MATERIALS.glassAnnealed);
  /** The windows along a long wall, from the house's west face (x0). */
  const windows = (): WallOpening[] => {
    if (options.openings === false) return [];
    const list: WallOpening[] = [];
    for (let s = 0; s < storeys; s++) {
      const sill = s * storeyHeight + 0.9,
        head = s * storeyHeight + 2.1;
      for (const at of [0.25, 0.75])
        list.push({ from: at * width - 0.6, to: at * width + 0.6, bottom: sill, top: head });
    }
    return list;
  };
  const courses = Math.max(1, Math.round(height / unit[1])),
    courseHeight = height / courses,
    /** A long wall's course joints, from the house's west face. */
    longJoints = (course: number) => {
      const j = courseJoints(longLength, unit[0], course, true, longToothing);
      return { from: j.from + t, to: j.to + t, joints: j.joints.map((s) => s + t) };
    },
    lintels: WallOpening[] = windows().flatMap((o) => {
      const course = Math.round(o.top / courseHeight);
      if (course >= courses) return [];
      const { from: a, to: b, joints } = longJoints(course),
        edges = [Math.max(a, t), Math.min(b, width - t), ...joints],
        from = Math.max(...edges.filter((j) => j <= o.from - 0.1 + 1e-9)),
        to = Math.min(...edges.filter((j) => j >= o.to + 0.1 - 1e-9));
      return [{ from, to, bottom: course * courseHeight, top: (course + 1) * courseHeight }];
    }),
    shift = (o: WallOpening): WallOpening => ({ ...o, from: o.from - t, to: o.to - t });
  for (const z of [z0 + t / 2, z0 + depth - t / 2])
    out.push(
      ...masonryWall({
        start: [x0 + t, y0, z],
        along: 'x',
        length: longLength,
        height,
        thickness: t,
        unit,
        material: masonry,
        openings: [...windows(), ...lintels].map(shift),
        toothing: longToothing,
      }),
    );
  // A lintel over each window, timber, filling the course above its head out to that course's joints 0.1 m or more past its
  // sides, so it bears on whole units. (Without one a single unit bridged the opening on a few centimetres of the jamb and
  // cracked under the wall above.)
  for (const z of [z0 + t / 2, z0 + depth - t / 2])
    for (const l of lintels)
      push({
        position: [x0 + (l.from + l.to) / 2, y0 + (l.bottom + l.top) / 2, z],
        halfExtents: [(l.to - l.from) / 2, (l.top - l.bottom) / 2, t / 2],
        material: timber,
      });
  // A pane in each window, at the wall's middle, its edges against the opening's sides.
  if (glass)
    for (const z of [z0 + t / 2, z0 + depth - t / 2])
      for (const o of windows())
        push({
          position: [x0 + (o.from + o.to) / 2, y0 + (o.bottom + o.top) / 2, z],
          halfExtents: [(o.to - o.from) / 2, (o.top - o.bottom) / 2, PANE / 2],
          material: glass,
        });
  for (const x of [x0 + t / 2, x0 + width - t / 2])
    out.push(
      ...masonryWall({
        start: [x, y0, z0 + t],
        along: 'z',
        length: depth - 2 * t,
        height,
        thickness: t,
        unit,
        material: masonry,
        toothing: endToothing,
        whole: [spineSpan],
      }),
    );
  // The floors between storeys: joists 2 by 12 in at 12 in, their tops at the floor, each end bearing on a timber wall plate
  // (a ledger 0.075 m deep fixed along the long wall's inner face: one length for each unit of the course it is in, its
  // height that course's below the joists, at most 0.15 m, so each length is fixed across one unit's whole face), boards
  // 1 in thick over them; joists and boards are cut into pieces and stop `GAP` short of the walls, as a floor's boards leave
  // an expansion gap under the skirting. The floor's weight passes down into the plates and across their whole faces into
  // the walls, and the joists tie the walls through the plates. (Joists and boards glued end on to the walls' faces had to
  // hold the floor's end moment in the mortar's tension, and cracked under the floor's own weight.)
  const inner = depth - 2 * t - 2 * GAP,
    // An odd count, so a whole piece of each joist lies under the spine wall (a joint under it left slivers of faces).
    floorPieces = Math.max(3, 2 * Math.round((inner / segment - 1) / 2) + 1),
    floorPiece = inner / floorPieces,
    plateDepth = 0.075,
    [joistBreadth, joistDepth, joistSpacing] = FLOOR_JOIST;
  for (let s = 1; s < storeys; s++) {
    const floor = y0 + s * storeyHeight,
      plateTop = s * storeyHeight - joistDepth,
      course = Math.floor(plateTop / courseHeight - 1e-9),
      plateHeight = Math.min(0.15, plateTop - course * courseHeight),
      { joints } = longJoints(course),
      cuts = [t, width - t, ...joints.filter((j) => j > t + 1e-9 && j < width - t - 1e-9)].sort((a, b) => a - b);
    for (const [face, inward] of [
      [z0 + t, 1],
      [z0 + depth - t, -1],
    ] as const)
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k]!,
          b = cuts[k + 1]!;
        if (b - a < 1e-6) continue;
        push({
          position: [x0 + (a + b) / 2, y0 + plateTop - plateHeight / 2, face + (inward * plateDepth) / 2],
          halfExtents: [(b - a) / 2, plateHeight / 2, plateDepth / 2],
          material: timber,
        });
      }
    for (let k = 0; k < floorPieces; k++) {
      const z = z0 + t + GAP + (k + 0.5) * floorPiece;
      for (let x = x0 + t + joistSpacing / 2; x < x0 + width - t - joistSpacing / 2 + 1e-9; x += joistSpacing)
        push({
          position: [x, floor - joistDepth / 2, z],
          halfExtents: [joistBreadth / 2, joistDepth / 2, floorPiece / 2],
          material: timber,
        });
      // The boards stop `GAP` short of the spine wall, which stands on the joists across them.
      const za = z - floorPiece / 2,
        zb = z + floorPiece / 2,
        sole = [z0 + depth / 2 - PARTITION / 2 - GAP, z0 + depth / 2 + PARTITION / 2 + GAP] as const,
        spans = (
          za < sole[1] && zb > sole[0]
            ? [
                [za, sole[0]],
                [sole[1], zb],
              ]
            : [[za, zb]]
        ).filter(([a, b]) => b - a > 1e-6);
      for (let x = x0 + t + GAP; x < x0 + width - t - GAP - 1e-9; x += 1) {
        const w = Math.min(1, x0 + width - t - GAP - x);
        for (const [a, b] of spans)
          push({
            position: [x + w / 2, floor + IN / 2, (a! + b!) / 2],
            halfExtents: [w / 2, IN / 2, (b! - a!) / 2],
            material: timber,
          });
      }
    }
  }
  // Trusses at most 10 ft apart between the gables, and the common rafters 15 in apart between them, clear of the
  // trusses, each with its ceiling joist beside it.
  const clear = width - 2 * t,
    bays = Math.max(1, Math.ceil(clear / TRUSS_BAYS - 1e-9)),
    trusses = Array.from({ length: bays - 1 }, (_, k) => x0 + t + ((k + 1) * clear) / bays),
    [rafterBreadth, rafterDepth, rafterSpacing] = RAFTER,
    lap = rafterBreadth / 2 + 0.002 + CEILING_JOIST[0] / 2,
    rafters: number[] = [],
    // Set out from the middle, so the end pairs stand alike off the two gables.
    first = x0 + t + rafterBreadth / 2 + 0.01,
    last = x0 + width - t - 0.01 - lap - CEILING_JOIST[0] / 2,
    pairs = Math.floor((last - first) / rafterSpacing) + 1,
    start = first + (last - first - (pairs - 1) * rafterSpacing) / 2;
  for (let k = 0; k < pairs; k++) {
    const x = start + k * rafterSpacing;
    if (trusses.every((xt) => Math.abs(x - xt) > 0.1 && Math.abs(x + lap - xt) > 0.1)) rafters.push(x);
  }
  // The roof's wall plates: timber bedded along the long walls' tops, the rafters, ties and ceiling joists bearing on them,
  // in lengths jointed over the top course's joints (so each length bears on whole units), run on over a joint a member
  // bears across (cut there, a ceiling joist bore on a sliver of one length and slid off it; cut between bearings instead,
  // each length bore on slivers of the bricks and cracked off them).
  const wallTop = y0 + height,
    plateTop = wallTop + WALL_PLATE,
    plates: { side: number; from: number; to: number; index: number }[] = [];
  {
    const bearings = [
        ...rafters.map((x) => [x - rafterBreadth / 2, x + lap + CEILING_JOIST[0] / 2] as const),
        ...trusses.map((x) => [x - TIE_BEAM[0] / 2, x + TIE_BEAM[0] / 2] as const),
      ].sort((a, b) => a[0] - b[0]),
      { from, to, joints } = longJoints(courses - 1),
      cuts = [...new Set([0, width, from, to, ...joints].map((v) => Math.round(v * 1e9) / 1e9))]
        .filter((c) => !bearings.some(([a, b]) => x0 + c > a - 0.005 && x0 + c < b + 0.005))
        .sort((a, b) => a - b);
    for (const [side, z] of [
      [0, z0 + t / 2],
      [1, z0 + depth - t / 2],
    ] as const)
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k]!,
          b = cuts[k + 1]!;
        if (b - a < 1e-6) continue;
        plates.push({
          side,
          from: x0 + a,
          to: x0 + b,
          index: push({
            position: [x0 + (a + b) / 2, wallTop + WALL_PLATE / 2, z],
            halfExtents: [(b - a) / 2, WALL_PLATE / 2, t / 2],
            material: timber,
          }),
        });
      }
  }
  // The spine wall between the front and back rooms, a storey at a time: a half-brick partition (Middleton: brickwork 4.5 in
  // thick partitions rooms where it has solid support along its whole length, and no thin brick partition rises over 10 ft),
  // the upper storey's on the floor's joists over the lower's (the boards stop at it), each with a doorway in its middle
  // bay under a timber lintel, and a timber plate on top (Middleton: joists rest on wall plates; this one deep enough to
  // bring the floor's joists level) that the floor's joists and, at the top, the ceiling joists and tie beams bear on. Its
  // courses keep the walls' height, so its ends butt against the end walls' inner faces course for course, held by their
  // mortar: Fidler bonds alternate courses of a junction with closers, not modelled (a model choice).
  {
    const spine = z0 + depth / 2,
      length = width - 2 * t,
      door = { from: length / 2 - 0.45, to: length / 2 + 0.45 },
      joistSpans = Array.from({ length: 64 }, (_, k) => x0 + t + joistSpacing / 2 + k * joistSpacing)
        .filter((x) => x < x0 + width - t - joistSpacing / 2 + 1e-9)
        .map((x) => [x - joistBreadth / 2, x + joistBreadth / 2] as const);
    for (let s = 0; s < storeys; s++) {
      const bottom = s * storeyHeight,
        // Its plate's top: under the next floor's joists, or level with the wall plates at the roof.
        plate = s + 1 < storeys ? (s + 1) * storeyHeight - joistDepth : height + WALL_PLATE,
        // Its last whole course at least a plate's depth under that.
        top =
          s + 1 < storeys
            ? bottom + Math.floor((plate - WALL_PLATE - bottom) / courseHeight + 1e-9) * courseHeight
            : height,
        tall = top - bottom,
        rows = Math.max(1, Math.round(tall / unit[1])),
        h = tall / rows,
        head = Math.min(rows - 1, Math.round(2 / h)),
        // Above the ground it stands on the joists: each bears on a whole unit.
        whole = s > 0 ? joistSpans.map(([a, b]) => [a - x0 - t - 0.005, b - x0 - t + 0.005] as const) : [],
        course = courseJoints(length, unit[0], head, true, undefined, whole),
        edges = [0, length, ...course.joints],
        lintel = {
          from: Math.max(...edges.filter((j) => j <= door.from - 0.1 + 1e-9)),
          to: Math.min(...edges.filter((j) => j >= door.to + 0.1 - 1e-9)),
          bottom: head * h,
          top: (head + 1) * h,
        },
        opening = { from: door.from, to: door.to, bottom: 0, top: head * h };
      out.push(
        ...masonryWall({
          start: [x0 + t, y0 + bottom, spine],
          along: 'x',
          length,
          height: tall,
          thickness: PARTITION,
          unit,
          material: masonry,
          openings: [opening, lintel],
          whole,
        }),
      );
      push({
        position: [x0 + t + (lintel.from + lintel.to) / 2, y0 + bottom + (lintel.bottom + lintel.top) / 2, spine],
        halfExtents: [(lintel.to - lintel.from) / 2, h / 2, PARTITION / 2],
        material: timber,
      });
      // Its plate, in lengths over the top course's joints, run on over a joint a member bears across.
      const bearings =
          s + 1 < storeys
            ? Array.from({ length: 64 }, (_, k) => x0 + t + joistSpacing / 2 + k * joistSpacing)
                .filter((x) => x < x0 + width - t - joistSpacing / 2 + 1e-9)
                .map((x) => [x - joistBreadth / 2, x + joistBreadth / 2] as const)
            : [
                ...rafters.map((x) => [x + lap - CEILING_JOIST[0] / 2, x + lap + CEILING_JOIST[0] / 2] as const),
                ...trusses.map((x) => [x - TIE_BEAM[0] / 2, x + TIE_BEAM[0] / 2] as const),
              ],
        topJoints = courseJoints(length, unit[0], rows - 1, true, undefined, whole).joints,
        cuts = [0, length, ...topJoints]
          .filter((c) => !bearings.some(([a, b]) => x0 + t + c > a - 0.005 && x0 + t + c < b + 0.005))
          .sort((a, b) => a - b);
      for (let k = 0; k + 1 < cuts.length; k++)
        push({
          position: [x0 + t + (cuts[k]! + cuts[k + 1]!) / 2, y0 + (top + plate) / 2, spine],
          halfExtents: [(cuts[k + 1]! - cuts[k]!) / 2, (plate - top) / 2, PARTITION / 2],
          material: timber,
        });
    }
  }
  // The roof. Its rafters' undersides lie on a line from the wall plates' tops over the walls' centre lines up to the ridge
  // board at the middle: `slope` distance along it from the eaves. Each side is the other mirrored about the ridge (side 0
  // rises from the south wall, z0, toward +z; side 1 from the north wall toward -z).
  const zc = z0 + depth / 2,
    tan = Math.tan(pitch),
    cos = Math.cos(pitch),
    sin = Math.sin(pitch),
    run = depth / 2 - t / 2 - RIDGE[0] / 2,
    rafterLength = run / cos,
    rafterUnder = (horizontal: number) => plateTop + horizontal * tan,
    eaves = (side: number) => (side === 0 ? z0 + t / 2 : z0 + depth - t / 2),
    toward = (side: number) => (side === 0 ? 1 : -1),
    rotation = (side: number) => aboutX(side === 0 ? -pitch : pitch),
    /** Up out of the roof's face, square to it. */
    upward = (side: number): Vec3 => [0, cos, -toward(side) * sin],
    /** A member lying along the roof's slope on `side`: its underside `lift` m (square to the slope) over the line through (eaves, baseY), from `a` to `b` m along it. */
    sloped = (
      side: number,
      x: number,
      breadth: number,
      thick: number,
      baseY: number,
      lift: number,
      a: number,
      b: number,
      material: StructuralMaterial,
    ): number => {
      const along = (a + b) / 2,
        up = lift + thick / 2,
        n = upward(side);
      return push({
        position: [x, baseY + along * sin + up * n[1], eaves(side) + toward(side) * along * cos + up * n[2]],
        halfExtents: [breadth / 2, thick / 2, (b - a) / 2],
        rotation: rotation(side),
        material,
      });
    };
  // Purlins: one a side under the middle of the rafters, standing upright, the rafters on its upper outer edge (their
  // underside line meets its top there), spanning gable to truss to gable; the principal rafters under them.
  const perSpan = memberPieces,
    rafterPieces = 2 * perSpan,
    piece = rafterLength / rafterPieces,
    seat = (rafterLength / 2) * cos,
    [purlinBreadth, purlinDepth] = PURLIN,
    purlinTop = rafterUnder(seat),
    purlinBottom = purlinTop - purlinDepth,
    purlinZ = (side: number) => eaves(side) + toward(side) * (seat + purlinBreadth / 2),
    xPieces = (from: number, to: number) => {
      const n = Math.max(1, Math.round((to - from) / segment)),
        cuts = Array.from({ length: n + 1 }, (_, k) => from + ((to - from) * k) / n);
      for (const xt of trusses) if (xt > from && xt < to && !cuts.some((c) => Math.abs(c - xt) < 0.15)) cuts.push(xt);
      return cuts.sort((a, b) => a - b);
    },
    // A purlin's cuts: its bearing through each gable a piece, and each bay between its supports (gable, trusses, gable)
    // `memberPieces` pieces.
    supports = [x0 + t, ...trusses, x0 + width - t],
    purlinCuts = [
      x0,
      ...supports
        .slice(0, -1)
        .flatMap((a, k) =>
          Array.from({ length: memberPieces }, (_, j) => a + ((supports[k + 1]! - a) * j) / memberPieces),
        ),
      x0 + width - t,
      x0 + width,
    ],
    alongX = (
      y: number,
      z: number,
      breadth: number,
      thick: number,
      material: StructuralMaterial,
      cuts = xPieces(x0, x0 + width),
    ) => {
      const pieces: { from: number; to: number; index: number }[] = [];
      for (let k = 0; k + 1 < cuts.length; k++)
        pieces.push({
          from: cuts[k]!,
          to: cuts[k + 1]!,
          index: push({
            position: [(cuts[k]! + cuts[k + 1]!) / 2, y, z],
            halfExtents: [(cuts[k + 1]! - cuts[k]!) / 2, thick / 2, breadth / 2],
            material,
          }),
        });
      return (x: number) => pieces.find((p) => x >= p.from - 1e-9 && x < p.to + 1e-9)!.index;
    },
    purlins = [0, 1].map((side) =>
      alongX((purlinTop + purlinBottom) / 2, purlinZ(side), purlinBreadth, purlinDepth, timber, purlinCuts),
    ),
    ridgeBottom = rafterUnder(run) - 0.03,
    ridge = alongX(ridgeBottom + RIDGE[1] / 2, zc, RIDGE[0], RIDGE[1], timber);
  // The gables: the end walls carried up under the roof, course by course, each course as wide as the rafters' underside
  // line clears its top, the purlins and ridge bearing through them on padstones of brick (the course below them cut to
  // their undersides) with the gable built round them.
  {
    // Each pocket stands `POCKET` clear of what bears in it, so the purlin or ridge rests on its padstone and against its
    // sides by contact, free to turn as it bends, as a timber in a pocket does, and is not bonded into the gable.
    const pockets = [
      ...[0, 1].map((side) => ({
        from: purlinZ(side) - purlinBreadth / 2 - POCKET,
        to: purlinZ(side) + purlinBreadth / 2 + POCKET,
        bottom: purlinBottom - POCKET,
        top: purlinTop,
      })),
      {
        from: zc - RIDGE[0] / 2 - 0.1,
        to: zc + RIDGE[0] / 2 + 0.1,
        bottom: ridgeBottom - POCKET,
        top: ridgeBottom + RIDGE[1],
      },
    ];
    for (let c = courses; ; c++) {
      const yb = y0 + c * courseHeight,
        yt = yb + courseHeight,
        inset = (yt - plateTop) / tan;
      if (inset >= run - 1e-9) {
        // Above the last whole course: the padstones under what bears higher (the ridge).
        for (const p of pockets)
          if (p.bottom > yb + 1e-6 && p.bottom < yt)
            for (const x of [x0 + t / 2, x0 + width - t / 2])
              push({
                position: [x, (yb + p.bottom) / 2, (p.from + p.to) / 2],
                halfExtents: [t / 2, (p.bottom - yb) / 2, (p.to - p.from) / 2],
                material: masonry,
              });
        break;
      }
      const from = z0 + t / 2 + Math.max(0, inset),
        to = z0 + depth - t / 2 - Math.max(0, inset),
        // The end walls' joints carried up (laid from both quoins in), so each course breaks joint with the one below.
        cuts = new Set<number>([from, to]);
      for (const j of courseJoints(depth - 2 * t, unit[0], c, true, endToothing, [spineSpan]).joints)
        if (z0 + t + j > from + 1e-9 && z0 + t + j < to - 1e-9) cuts.add(z0 + t + j);
      // A pocket's bottom in this course: a template (a stone pad a unit long) under it, cut to its underside, as a beam's
      // end is bedded to spread its load. Above that, the pocket is left open round what bears in it.
      const templates = pockets
          .filter((p) => p.bottom > yb + 1e-6 && p.bottom < yt - 1e-9)
          .map((p) => ({
            ...p,
            from: Math.max(from, (p.from + p.to) / 2 - unit[0] / 2),
            to: Math.min(to, (p.from + p.to) / 2 + unit[0] / 2),
          })),
        cutting = pockets.filter((p) => p.bottom <= yb + 1e-6 && p.top > yb + 1e-9);
      for (const p of [...templates, ...cutting]) {
        for (const edge of [p.from, p.to]) if (edge > from + 1e-9 && edge < to - 1e-9) cuts.add(edge);
        for (const j of [...cuts]) if (j > p.from + 1e-9 && j < p.to - 1e-9) cuts.delete(j);
      }
      const edges = [...cuts].sort((a, b) => a - b);
      for (let k = 0; k + 1 < edges.length; k++) {
        const a = edges[k]!,
          b = edges[k + 1]!,
          mid = (a + b) / 2;
        if (b - a < 1e-6 || cutting.some((p) => mid > p.from && mid < p.to)) continue;
        const template = templates.find((p) => mid > p.from && mid < p.to),
          top = template ? template.bottom : yt;
        for (const x of [x0 + t / 2, x0 + width - t / 2])
          push({
            position: [x, (yb + top) / 2, mid],
            halfExtents: [t / 2, (top - yb) / 2, (b - a) / 2],
            material: masonry,
          });
      }
    }
  }
  // The trusses: a tie beam on the wall plates, a king post from it to the ridge, principal rafters from its ends to the
  // king post under the purlins, and a brace from the king post's foot to each principal under its purlin.
  const tieTop = plateTop + TIE_BEAM[1],
    [principalBreadth, principalDepth] = PRINCIPAL,
    // The principals' top line passes through the purlins' upper inner corners, at the slope's pitch.
    principalBase = purlinBottom - (seat + purlinBreadth) * tan - principalDepth / cos,
    principalFoot = (tieTop - principalBase) / sin,
    principalHead = (zc - KING_POST[1] / 2 - z0 - t / 2) / cos,
    principalPieces = 3;
  for (const xt of trusses) {
    const tie = alongZ(xt, TIE_BEAM[0], TIE_BEAM[1]),
      postHeight = ridgeBottom - tieTop,
      post = [0, 1].map((k) =>
        push({
          position: [xt, tieTop + ((k + 0.5) * postHeight) / 2, zc],
          halfExtents: [KING_POST[0] / 2, postHeight / 4, KING_POST[1] / 2],
          material: timber,
        }),
      );
    for (const side of [0, 1]) {
      const principals = Array.from({ length: principalPieces }, (_, k) => {
          const a = principalFoot + ((principalHead - principalFoot) * k) / principalPieces,
            b = principalFoot + ((principalHead - principalFoot) * (k + 1)) / principalPieces;
          return { a, b, index: sloped(side, xt, principalBreadth, principalDepth, principalBase, 0, a, b, timber) };
        }),
        principalAt = (s: number) => principals.find((p) => s >= p.a - 1e-9 && s <= p.b + 1e-9)!.index,
        footZ = eaves(side) + toward(side) * principalFoot * cos,
        n = upward(side);
      // The principal's foot on the tie beam, its head against the king post.
      connections.push(
        {
          a: tie(footZ),
          b: principals[0]!.index,
          point: [xt, tieTop, footZ],
          normal: [0, 1, 0],
          size: [principalBreadth, principalDepth],
          ...nailedJoint(4, 0.05),
        },
        {
          a: post[1]!,
          b: principals.at(-1)!.index,
          point: [xt, principalBase + principalHead * sin, zc - (toward(side) * KING_POST[1]) / 2],
          normal: [0, 0, -toward(side)],
          size: [principalDepth, principalBreadth],
          ...nailedJoint(4, 0.05),
        },
      );
      // The purlin cleated to the principal at its upper inner corner.
      const corner = seat + purlinBreadth,
        cornerSlope = corner / cos;
      connections.push({
        a: principalAt(cornerSlope),
        b: purlins[side]!(xt),
        point: [xt, purlinBottom, eaves(side) + toward(side) * corner],
        normal: n,
        size: [principalBreadth, 0.05],
        ...nailedJoint(4, 0.05),
      });
      // The brace: from the king post's side above the tie to the principal's underside below the purlin.
      const p2: Vec3 = [xt, principalBase + cornerSlope * sin, eaves(side) + toward(side) * corner],
        p1: Vec3 = [xt, tieTop + 0.1, zc - (toward(side) * KING_POST[1]) / 2],
        dy = p2[1] - p1[1],
        dz = p2[2] - p1[2],
        length = Math.hypot(dy, dz),
        axis: Vec3 = [0, dy / length, dz / length],
        across: Vec3 = [0, -axis[2], axis[1]],
        // Each square-cut end stands back from the face it meets far enough that its corners clear it by 5 mm.
        back = (face: Vec3, out: Vec3) =>
          ((BRACE[1] / 2) * Math.abs(dot3(across, face)) + 0.005) / Math.max(0.1, dot3(out, face)),
        startBack = back([0, 0, -toward(side)], axis),
        endBack = back([0, -n[1], -n[2]], [0, -axis[1], -axis[2]]),
        middle = (startBack + (length - endBack)) / 2;
      const brace = push({
        position: [xt, p1[1] + middle * axis[1], p1[2] + middle * axis[2]],
        halfExtents: [BRACE[0] / 2, BRACE[1] / 2, (length - startBack - endBack) / 2],
        rotation: aboutX(-Math.atan2(dy, dz)),
        material: timber,
      });
      connections.push(
        { a: post[0]!, b: brace, point: p1, normal: axis, size: [BRACE[1], BRACE[0]], ...nailedJoint(2, 0.025) },
        {
          a: principalAt(cornerSlope - 0.05),
          b: brace,
          point: p2,
          normal: [0, -axis[1], -axis[2]],
          size: [BRACE[1], BRACE[0]],
          ...nailedJoint(2, 0.025),
        },
      );
    }
  }
  // The common rafters, each pair with its ceiling joist beside it on the wall plates, tying their feet; the covering on them.
  const rafterRows: { x: number; side: number; pieces: number[] }[] = [];
  for (const x of rafters) {
    const ceiling = alongZ(x + lap, CEILING_JOIST[0], CEILING_JOIST[1], segment);
    for (const side of [0, 1]) {
      const pieces = Array.from({ length: rafterPieces }, (_, k) =>
          sloped(side, x, rafterBreadth, rafterDepth, plateTop, 0, k * piece, (k + 1) * piece, timber),
        ),
        foot = eaves(side),
        n = upward(side),
        // The ceiling joist's sprocketed end, as deep as the covering clears over the wall: the lap's middle where it and
        // the rafter's foot overlap side by side.
        sprocket = rafterDepth / cos - (t / 2) * tan - 0.005,
        lapAt = sprocket / 2 / tan;
      rafterRows.push({ x, side, pieces });
      connections.push(
        // Its foot is birdsmouthed onto the wall plate, bearing on it (contact) and nailed to its ceiling joist over the
        // plate, so the pair is a closed couple: its thrust closes in the joist, not through the wall's head. (Skew nailed to
        // the plate too, it pushed some 650 N of thrust a rafter into the walls' heads, which spread and cracked their
        // quoins under the roof's own weight.) The tie:
        {
          a: ceiling(foot + toward(side) * lapAt),
          // The rafter's piece the lap's middle lies in.
          b: pieces[Math.min(rafterPieces - 1, Math.floor(lapAt / cos / piece))]!,
          point: [
            x + rafterBreadth / 2 + 0.001,
            (rafterUnder(lapAt) + plateTop + sprocket) / 2,
            foot + toward(side) * lapAt,
          ],
          normal: [-1, 0, 0],
          size: [sprocket / 2, 2 * lapAt],
          ...nailedJoint(4, 0.05),
        },
        // On the purlin's upper outer edge.
        {
          a: purlins[side]!(x),
          b: pieces[perSpan - 1]!,
          point: [x, purlinTop, foot + toward(side) * seat],
          normal: n,
          size: [rafterBreadth, 0.05],
          ...nailedJoint(2, 0.025),
        },
        // Its head against the ridge board.
        {
          a: ridge(x),
          b: pieces[rafterPieces - 1]!,
          point: [x, rafterUnder(run), zc - (toward(side) * RIDGE[0]) / 2],
          normal: [0, 0, -toward(side)],
          size: [0.05, rafterBreadth],
          ...nailedJoint(3, 0.025),
        },
      );
    }
  }
  // The covering: strips a sixth of the slope long, each across three pairs of rafters (cut midway between pairs, the end
  // strips out to the gables' faces), a gap between them, lying `POCKET` clear of the rafters and nailed to each rafter
  // they cross by their laths (one nail a lath at the 3.5 in gauge, Middleton's rule): it loads the rafters with its weight
  // and the blast's push through its nails, and stiffens them no more than laths do. (Cut every metre, a strip beside a
  // truss lay on one rafter, turned on its nails and sank.)
  const rows = 6,
    row = rafterLength / rows,
    gauge = 3.5 * IN,
    laths = Math.max(1, Math.round(row / gauge)),
    across = 3,
    edges = [
      x0,
      ...rafters
        .slice(0, -1)
        .map((x, k) => ((k + 1) % across === 0 && k + 1 < rafters.length - 1 ? (x + rafters[k + 1]!) / 2 : NaN))
        .filter((x) => !Number.isNaN(x)),
      x0 + width,
    ];
  for (const side of [0, 1])
    for (let k = 0; k < rows; k++)
      for (let e = 0; e + 1 < edges.length; e++) {
        const x = edges[e]!,
          w = edges[e + 1]! - x,
          a = k * row + GAP / 2,
          b = (k + 1) * row - GAP / 2,
          strip = sloped(side, x + w / 2, w - GAP, COVERING, plateTop, rafterDepth + POCKET, a, b, covering),
          middle = (a + b) / 2,
          n = upward(side);
        for (const r of rafterRows)
          if (r.side === side && r.x > x + GAP / 2 && r.x < x + w - GAP / 2) {
            // On the rafter's top at the strip's middle, the rafter's piece there.
            const top = [
              r.x,
              plateTop + middle * sin + rafterDepth * n[1],
              eaves(side) + toward(side) * middle * cos + rafterDepth * n[2],
            ] as Vec3;
            connections.push({
              a: r.pieces[Math.min(rafterPieces - 1, Math.floor(middle / piece))]!,
              b: strip,
              point: top,
              normal: n,
              size: [rafterBreadth, b - a],
              ...nailedJoint(laths, (b - a) / 4),
            });
          }
      }
  return { elements: out, connections };

  /** A member spanning z from wall face to wall face on the wall plates at `x`, in pieces; the piece at a z. */
  /**
   * A member spanning z from wall face to wall face on the wall plates at `x`, its underside on them, in pieces; the piece
   * at a z. Its ends are cut down to the roof's slope over the eaves (sprocketed), as the covering passes over them there:
   * each end a shallow piece on the plate out to where its full depth clears the covering's underside.
   */
  function alongZ(x: number, breadth: number, thick: number, endLength = 0): (z: number) => number {
    const under = rafterDepth / cos,
      clearAt = Math.max(0, (thick - under) / tan) + 0.005,
      endThick = Math.min(thick, under - (t / 2) * tan - 0.005),
      // Cut down where the covering passes lower than its top over the wall's outer face; the end piece bears on the whole
      // wall plate, so the deep piece past it does not touch the plate's edge.
      reach = thick > endThick + 1e-9 ? Math.max(t / 2 + clearAt, t, endLength) : 0,
      inner = depth - 2 * reach,
      n = Math.max(2, Math.round(inner / segment)),
      cuts = [
        ...(reach > 0 ? [0] : []),
        ...Array.from({ length: n + 1 }, (_, k) => reach + (inner * k) / n),
        ...(reach > 0 ? [depth] : []),
      ];
    if (reach > 0 && !(endThick > 0.02))
      throw invalidStructure('The roof is too shallow over its walls for the ceiling and tie beams to bear under it.');
    const pieces = cuts.slice(0, -1).map((a, k) => {
      const b = cuts[k + 1]!,
        end = reach > 0 && (k === 0 || k === cuts.length - 2),
        h = end ? endThick : thick;
      return {
        from: z0 + a,
        to: z0 + b,
        index: push({
          position: [x, plateTop + h / 2, z0 + (a + b) / 2],
          halfExtents: [breadth / 2, h / 2, (b - a) / 2],
          material: timber,
        }),
      };
    });
    return (z: number) => pieces.find((p) => z >= p.from - 1e-9 && z < p.to + 1e-9)!.index;
  }
}

/** The clearance of a gable's pocket round the purlin or ridge that bears in it, m: past the faces' 1 mm tolerance. */
const POCKET = 0.0015;

/** The height of the timber wall plate a roof bears on, m. */
const WALL_PLATE = 0.075;

/** The gap a floor's joists and boards stop short of the walls by, and the covering's strips leave between them, m. */
const GAP = 0.01;

/** A house's pane thickness, m (4 mm float glass). */
const PANE = 0.004;

/**
 * The room a `brickHouse` of the same options encloses, for a blast to fill through its windows (UFC 3-340-02's leakage): the
 * box inside its walls from the ground to the walls' top (one room, its floors' boards no partition), its volume, and its
 * windows as vents on the walls' outer faces, each glazed by the pane `brickHouse` puts in it unless `glazing` is false.
 */
export function brickHouseEnclosure(options: BrickHouseOptions): StructureEnclosure {
  const { centre } = options,
    width = options.width ?? 8,
    depth = options.depth ?? 6,
    storeys = options.storeys ?? 2,
    storeyHeight = options.storeyHeight ?? 2.7,
    t = options.thickness ?? 0.225,
    x0 = centre[0] - width / 2,
    z0 = centre[2] - depth / 2,
    y0 = centre[1],
    height = storeys * storeyHeight,
    vents: StructureVent[] = [];
  if (options.openings !== false)
    for (const [z, nz] of [
      [z0, -1],
      [z0 + depth, 1],
    ] as const)
      for (let s = 0; s < storeys; s++)
        for (const at of [0.25, 0.75])
          vents.push({
            centre: [x0 + at * width, y0 + s * storeyHeight + 1.5, z],
            normal: [0, 0, nz],
            width: 1.2,
            height: 1.2,
          });
  return {
    interior: { min: [x0 + t, y0, z0 + t], max: [x0 + width - t, y0 + height, z0 + depth - t] },
    volume: (width - 2 * t) * (depth - 2 * t) * height,
    vents,
  };
}
