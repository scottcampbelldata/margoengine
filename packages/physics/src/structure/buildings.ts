// Builders for StructureSolver: walls in courses of masonry units, and a brick house of such walls with timber floors and a
// flat timber roof deck. Each returns elements (boxes with their materials) that the solver joins across every face they
// share, so a wall's bond, its openings and the floors bearing on it carry load the way they would.
import type { Vec3 } from '../math.js';
import { invalidStructure } from './errors.js';
import {
  STRUCTURAL_MATERIALS,
  type StructuralElement,
  type StructuralMaterial,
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
  /** 'running' (default: each course offset by half a unit) or 'stack'. */
  readonly bond?: 'running' | 'stack';
  readonly openings?: readonly WallOpening[];
  /** Default brick in lime mortar. */
  readonly material?: StructuralMaterial;
}

/** The elements of a masonry wall: its courses of units, cut short at its ends and around its openings. */
export function masonryWall(options: MasonryWallOptions): StructuralElement[] {
  const { start, along, length, height, thickness } = options,
    [unit, course] = options.unit ?? [0.45, 0.3],
    material = options.material ?? STRUCTURAL_MATERIALS.brickLime,
    running = (options.bond ?? 'running') === 'running';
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
      // The joints of this course: every unit, offset half a unit on odd courses, and each opening's sides.
      cuts = new Set<number>([0, length]);
    const offset = running && c % 2 === 1 ? unit / 2 : 0;
    for (let s = offset; s < length - 1e-9; s += unit) if (s > 1e-9) cuts.add(s);
    for (const o of openings)
      if (o.bottom < y1 - 1e-9 && o.top > y0 + 1e-9) {
        cuts.add(o.from);
        cuts.add(o.to);
      }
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

/** A brick house: its footprint, storeys and walls, with timber floor joists and a flat timber roof deck. */
export interface BrickHouseOptions {
  /** The middle of its footprint at ground level, [x, y, z] m. */
  readonly centre: Vec3;
  /** Outside sizes along x and z, m (default 8 and 6). */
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
  readonly timber?: StructuralMaterial;
  /** The length of the pieces the floors' and roof's joists and boards are cut into along their span, m (default 1). */
  readonly segment?: number;
}

/** The elements of a brick house: four walls, a timber floor between each storey tied into the long walls, and a roof deck. */
export function brickHouse(options: BrickHouseOptions): StructuralElement[] {
  const { centre } = options,
    width = options.width ?? 8,
    depth = options.depth ?? 6,
    storeys = options.storeys ?? 2,
    storeyHeight = options.storeyHeight ?? 2.7,
    t = options.thickness ?? 0.225,
    masonry = options.masonry ?? STRUCTURAL_MATERIALS.brickLime,
    timber = options.timber ?? STRUCTURAL_MATERIALS.timberC24,
    unit = options.unit ?? [0.45, 0.3],
    segment = options.segment ?? 1;
  if (!(segment > 0 && Number.isFinite(segment)))
    throw invalidStructure(`A roof segment is above 0 m (got ${segment}).`);
  if (!centre || centre.length !== 3 || !centre.every(Number.isFinite))
    throw invalidStructure('A house stands at [x, y, z], three finite metres.');
  if (!(width > 4 * t && depth > 4 * t))
    throw invalidStructure('A house is wider and deeper than four wall thicknesses.');
  if (!(Number.isInteger(storeys) && storeys >= 1 && storeys <= 6))
    throw invalidStructure('A house has 1 to 6 storeys.');
  const height = storeys * storeyHeight,
    x0 = centre[0] - width / 2,
    z0 = centre[2] - depth / 2,
    y0 = centre[1],
    out: StructuralElement[] = [];
  // The long walls (along x) run the full width; the end walls (along z) fit between them.
  const glass = options.glazing === false ? undefined : (options.glazing ?? STRUCTURAL_MATERIALS.glassAnnealed);
  const windows = (length: number): WallOpening[] => {
    if (options.openings === false) return [];
    const list: WallOpening[] = [];
    for (let s = 0; s < storeys; s++) {
      const sill = s * storeyHeight + 0.9,
        head = s * storeyHeight + 2.1;
      for (const at of [0.25, 0.75])
        list.push({ from: at * length - 0.6, to: at * length + 0.6, bottom: sill, top: head });
    }
    return list;
  };
  const courses = Math.max(1, Math.round(height / unit[1])),
    courseHeight = height / courses,
    lintels: WallOpening[] = windows(width).flatMap((o) => {
      const course = Math.round(o.top / courseHeight),
        offset = course % 2 === 1 ? unit[0] / 2 : 0,
        joints: number[] = [0, width];
      if (course >= courses) return [];
      for (let c = offset; c < width - 1e-9; c += unit[0]) if (c > 1e-9) joints.push(c);
      const from = Math.max(0, ...joints.filter((j) => j <= o.from - 0.1 + 1e-9)),
        to = Math.min(width, ...joints.filter((j) => j >= o.to + 0.1 - 1e-9));
      return [{ from, to, bottom: course * courseHeight, top: (course + 1) * courseHeight }];
    });
  out.push(
    ...masonryWall({
      start: [x0, y0, z0 + t / 2],
      along: 'x',
      length: width,
      height,
      thickness: t,
      unit,
      material: masonry,
      openings: [...windows(width), ...lintels],
    }),
  );
  out.push(
    ...masonryWall({
      start: [x0, y0, z0 + depth - t / 2],
      along: 'x',
      length: width,
      height,
      thickness: t,
      unit,
      material: masonry,
      openings: [...windows(width), ...lintels],
    }),
  );
  // A lintel over each window, timber, filling the course above its head out to that course's joints 0.1 m or more past its
  // sides, so it bears on whole units. (Without one a single unit bridged the opening on a few centimetres of the jamb and
  // cracked under the wall above.)
  for (const z of [z0 + t / 2, z0 + depth - t / 2])
    for (const l of lintels)
      out.push({
        position: [x0 + (l.from + l.to) / 2, y0 + (l.bottom + l.top) / 2, z],
        halfExtents: [(l.to - l.from) / 2, (l.top - l.bottom) / 2, t / 2],
        material: timber,
      });
  // A pane in each window, at the wall's middle, its edges against the opening's sides.
  if (glass)
    for (const z of [z0 + t / 2, z0 + depth - t / 2])
      for (const o of windows(width))
        out.push({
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
      }),
    );
  // The roof: joists 0.05 by 0.2 m at 0.6 m, bearing on the long walls' tops, spanning z, and a deck over them. Each member
  // is cut along its span into pieces of about `segment` m, joined face to face, so it bends and breaks where its moment
  // passes its strength (the applied element method's members), rather than spanning whole and unbreakable.
  const joist = [0.05, 0.2] as const,
    span = depth,
    pieces = Math.max(2, Math.round(span / segment)),
    piece = span / pieces,
    top = y0 + storeys * storeyHeight + WALL_PLATE;
  // The floors between storeys: joists 0.05 by 0.2 m at 0.4 m, their tops at the floor, each end bearing on a timber wall
  // plate (a ledger 0.075 m deep, fixed along the long wall's inner face: one length for each unit of the course it is in,
  // its height that course's below the joists, at most 0.15 m, so each length is fixed across one unit's whole face), boards
  // over them; joists and
  // boards are cut the same way and stop `GAP` short of the walls, as a floor's boards leave an expansion gap under the
  // skirting. The floor's weight passes down into the plates and across their whole faces into the walls, and the joists
  // tie the walls through the plates. (Joists and boards glued end on to the walls' faces had to hold the floor's end
  // moment in the mortar's tension over a 0.05 by 0.2 m or 0.025 m edge, and cracked under the floor's own weight.)
  const inner = depth - 2 * t - 2 * GAP,
    floorPieces = Math.max(2, Math.round(inner / segment)),
    floorPiece = inner / floorPieces,
    plateDepth = 0.075;
  for (let s = 1; s < storeys; s++) {
    const floor = y0 + s * storeyHeight,
      plateTop = s * storeyHeight - joist[1],
      course = Math.floor(plateTop / courseHeight - 1e-9),
      plateHeight = Math.min(0.15, plateTop - course * courseHeight),
      // The course's joints along the wall, as masonryWall cuts it (running bond: odd courses offset half a unit).
      offset = course % 2 === 1 ? unit[0] / 2 : 0,
      cuts = [t, width - t];
    for (let c = offset; c < width - t - 1e-9; c += unit[0]) if (c > t + 1e-9) cuts.push(c);
    cuts.sort((a, b) => a - b);
    for (const [face, inward] of [
      [z0 + t, 1],
      [z0 + depth - t, -1],
    ] as const)
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k]!,
          b = cuts[k + 1]!;
        if (b - a < 1e-6) continue;
        out.push({
          position: [x0 + (a + b) / 2, y0 + plateTop - plateHeight / 2, face + (inward * plateDepth) / 2],
          halfExtents: [(b - a) / 2, plateHeight / 2, plateDepth / 2],
          material: timber,
        });
      }
    for (let k = 0; k < floorPieces; k++) {
      const z = z0 + t + GAP + (k + 0.5) * floorPiece;
      for (let x = x0 + t + 0.3; x < x0 + width - t - 0.2; x += 0.4)
        out.push({
          position: [x, floor - joist[1] / 2, z],
          halfExtents: [joist[0] / 2, joist[1] / 2, floorPiece / 2],
          material: timber,
        });
      for (let x = x0 + t + GAP; x < x0 + width - t - GAP - 1e-9; x += 1) {
        const w = Math.min(1, x0 + width - t - GAP - x);
        out.push({
          position: [x + w / 2, floor + 0.0125, z],
          halfExtents: [w / 2, 0.0125, floorPiece / 2],
          material: timber,
        });
      }
    }
  }
  // The roof's wall plates: timber bedded along the long walls' tops, one length over each unit of the top course, the
  // roof's joists bearing on them. (Joists bearing straight on the bricks held the roof's end moments over a 0.05 by 0.225 m
  // face in the mortar's tension and cracked under the roof's own weight.)
  {
    const course = courses - 1,
      offset = course % 2 === 1 ? unit[0] / 2 : 0,
      cuts = [0, width];
    for (let c = offset; c < width - 1e-9; c += unit[0]) if (c > 1e-9) cuts.push(c);
    cuts.sort((a, b) => a - b);
    for (const z of [z0 + t / 2, z0 + depth - t / 2])
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k]!,
          b = cuts[k + 1]!;
        if (b - a < 1e-6) continue;
        out.push({
          position: [x0 + (a + b) / 2, y0 + height + WALL_PLATE / 2, z],
          halfExtents: [(b - a) / 2, WALL_PLATE / 2, t / 2],
          material: timber,
        });
      }
  }
  for (let k = 0; k < pieces; k++) {
    const z = z0 + (k + 0.5) * piece;
    for (let x = x0 + 0.4; x < x0 + width - 0.3; x += 0.6)
      out.push({
        position: [x, top + joist[1] / 2, z],
        halfExtents: [joist[0] / 2, joist[1] / 2, piece / 2],
        material: timber,
      });
    // The deck: boards over the joists, 0.025 m thick, in strips 1 m wide along x.
    for (let x = x0; x < x0 + width - 1e-9; x += 1) {
      const w = Math.min(1, x0 + width - x);
      out.push({
        position: [x + w / 2, top + joist[1] + 0.0125, z],
        halfExtents: [w / 2, 0.0125, piece / 2],
        material: timber,
      });
    }
  }
  return out;
}

/** The height of the timber wall plate a roof bears on, m. */
const WALL_PLATE = 0.075;

/** The gap a floor's joists and boards stop short of the walls by, m. */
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
