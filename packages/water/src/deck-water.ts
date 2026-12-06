// Green water drawn on a ship's deck (`@margoengine/water/deck-water`, SEA-11 J1 for the Fitzgerald film). It draws the
// physics solver's sheet and builds no solver of its own: the accepted depth grid of `HullSolver.deckSurface(row)`
// (`@margoengine/physics/seakeeping`, shallow water on the deck after Zhang and Reed, "Green water effect on ship motions
// and loads via dam breaking model", IWWWFB 39, 2024, with hatch coamings, a bulwark and freeing ports). Each frame is a
// pure function of that grid, so a still at any time is exact once the world is seeked there (the world's
// `takeSnapshot` / `restoreSnapshot` and `advance`).
// - The sheet: the free surface bed + depth at the cell centres, each triangle of the centre lattice clipped at the wet
//   front (depth = `wet`), so the edge of the water lies where the solver's depth crosses it and no dry cell is drawn.
//   UV1.x is the sheet's thickness (the optical depth `BreakingWaveMaterial` shades a thin sheet by), UV1.y its whitewater.
// - Whitewater where the flow breaks: at a front running over a dry deck (a dam-break front's tip is turbulent and
//   aerated; Buchner, Green Water on Ship-type Offshore Structures, PhD thesis, TU Delft, 2002, ch. 4, and the bore-like
//   fronts seen by Greco, Faltinsen and Landrini, "Shipping of water on a two-dimensional structure", J. Fluid Mech. 525,
//   2005, doi 10.1017/S0022112004002691), measured as the depth's fall over a cell against the depth there; and where the
//   water falls over a step in the deck (a coaming's or a hatch cover's edge), the step's height against the depth.
// - Runoff: where the sheet stands at a deck edge it leaves at the critical flow of its depth, the broad-crested weir's
//   sqrt(g) (2h/3)^1.5 a metre at sqrt(g 2h/3) (Henderson, Open Channel Flow, 1966), handed to the spray as sources.
import type { EngineKernel } from '@margoengine/core';
import { createMesh, type MaterialMesh } from '@margoengine/materials';
import { BreakingWaveMaterial, type BreakingWaveLook } from './breaking.js';

/** A deck's water as the physics gives it (`HullDeckSurface`): body-frame grid, x fastest; height NaN off the deck. */
export interface DeckWaterSurface {
  readonly nx: number;
  readonly nz: number;
  readonly x0: number;
  readonly z0: number;
  readonly dx: number;
  readonly dz: number;
  readonly height: ArrayLike<number>;
  readonly depth: ArrayLike<number>;
}

/** Options of {@link deckWaterSheet}. */
export interface DeckWaterSheetOptions {
  /** The depth the sheet's edge is drawn at, m (default 0.001). */
  readonly wet?: number;
  /** Whitewater at a front whose depth falls by all of itself over a cell (default 1). */
  readonly front?: number;
  /** Whitewater where water falls over a step as high as it is deep (default 1). */
  readonly step?: number;
}

/** The sheet's mesh in the hull's body frame. */
export interface DeckWaterSheet {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** UV0: body x and z (m), for the material's ripple maps. */
  readonly uvs: Float32Array;
  /** UV1: the sheet's thickness (m) and its whitewater (0 to 1). */
  readonly uvs1: Float32Array;
  readonly indices: Uint32Array;
}

function check(surface: DeckWaterSurface, wet: number): void {
  const { nx, nz, dx, dz, height, depth } = surface;
  if (!(Number.isInteger(nx) && Number.isInteger(nz) && nx > 0 && nz > 0 && dx > 0 && dz > 0))
    throw new RangeError('A deck water surface is a grid of whole cells of positive size; pass hull.deckSurface(row).');
  if (height.length !== nx * nz || depth.length !== nx * nz)
    throw new RangeError('A deck water surface holds one height and one depth a cell; pass hull.deckSurface(row).');
  if (!(wet > 0)) throw new RangeError(`The sheet's wet depth is positive metres (got ${wet}).`);
}

/** Each cell's whitewater: the front's fall and the step's drop, 0 to 1 (0 where dry). */
function whitewater(surface: DeckWaterSurface, wet: number, front: number, step: number): Float64Array {
  const { nx, nz, height, depth } = surface,
    out = new Float64Array(nx * nz);
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i,
        h = depth[c]!;
      if (!(h >= wet)) continue;
      let fall = 0,
        drop = 0;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const ii = i + di,
          jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
        const n = jj * nx + ii,
          b = height[n]!;
        if (Number.isNaN(b)) continue;
        const hn = Math.max(0, depth[n]!),
          // The surface's fall to the neighbour, where it is lower: a front over a dry or shallower deck.
          surfaceFall = height[c]! + h - (b + hn);
        if (surfaceFall > 0 && hn < h) fall = Math.max(fall, (h - hn) / h);
        // Water going over a step down: the bed falls by more than nothing, the water above the step's top.
        const below = height[c]! - b;
        if (below > 0 && surfaceFall > 0) drop = Math.max(drop, below / (below + h));
      }
      out[c] = Math.min(1, front * fall * fall + step * drop);
    }
  return out;
}

/**
 * The deck water's surface mesh from the physics' accepted grid (body frame): wet triangles only, clipped where the depth
 * crosses `wet`, with the sheet's thickness and whitewater in UV1. Undefined when the deck is dry.
 * @throws RangeError for a grid that is not one or a wet depth that is not positive.
 */
export function deckWaterSheet(
  surface: DeckWaterSurface,
  options: DeckWaterSheetOptions = {},
): DeckWaterSheet | undefined {
  const { wet = 0.001, front = 1, step = 1 } = options;
  check(surface, wet);
  const { nx, nz, x0, z0, dx, dz, height, depth } = surface,
    foam = whitewater(surface, wet, front, step),
    positions: number[] = [],
    uvs1: number[] = [],
    indices: number[] = [];
  const sample = (c: number): [number, number, number, number, number] => [
    x0 + ((c % nx) + 0.5) * dx,
    height[c]!,
    z0 + (Math.floor(c / nx) + 0.5) * dz,
    Math.max(0, depth[c]!),
    foam[c]!,
  ];
  const face = (a: number, b: number, c: number) => {
    if (![a, b, c].every((k) => Number.isFinite(height[k]!))) return;
    const corners = [a, b, c].map(sample),
      kept: [number, number, number, number, number][] = [];
    for (let s = 0; s < 3; s++) {
      const p = corners[s]!,
        q = corners[(s + 1) % 3]!;
      if (p[3] >= wet) kept.push(p);
      if (p[3] >= wet === q[3] >= wet) continue;
      const t = (wet - p[3]) / (q[3] - p[3]);
      kept.push(p.map((v, k) => v + (q[k]! - v) * t) as [number, number, number, number, number]);
    }
    if (kept.length < 3) return;
    const first = positions.length / 3;
    for (const [x, y, z, h, w] of kept) {
      positions.push(x, y + h, z);
      uvs1.push(h, w);
    }
    for (let k = 1; k + 1 < kept.length; k++) indices.push(first, first + k, first + k + 1);
  };
  for (let j = 0; j + 1 < nz; j++)
    for (let i = 0; i + 1 < nx; i++) {
      const a = j * nx + i;
      face(a, a + nx, a + 1);
      face(a + 1, a + nx, a + nx + 1);
    }
  if (!indices.length) return undefined;
  // Face normals summed at each vertex (the clipped fronts share no vertices, so each polygon is lit flat at its edge).
  const normals = new Float32Array(positions.length);
  for (let k = 0; k < indices.length; k += 3) {
    const [a, b, c] = [3 * indices[k]!, 3 * indices[k + 1]!, 3 * indices[k + 2]!],
      ux = positions[b]! - positions[a]!,
      uy = positions[b + 1]! - positions[a + 1]!,
      uz = positions[b + 2]! - positions[a + 2]!,
      vx = positions[c]! - positions[a]!,
      vy = positions[c + 1]! - positions[a + 1]!,
      vz = positions[c + 2]! - positions[a + 2]!;
    let nxv = uy * vz - uz * vy,
      nyv = uz * vx - ux * vz,
      nzv = ux * vy - uy * vx;
    // The lattice winds (+x, +z) down; the sheet faces up.
    if (nyv < 0) [nxv, nyv, nzv] = [-nxv, -nyv, -nzv];
    for (const v of [a, b, c]) {
      normals[v]! += nxv;
      normals[v + 1]! += nyv;
      normals[v + 2]! += nzv;
    }
  }
  for (let v = 0; v < normals.length; v += 3) {
    const l = Math.hypot(normals[v]!, normals[v + 1]!, normals[v + 2]!) || 1;
    normals[v]! /= l;
    normals[v + 1]! /= l;
    normals[v + 2]! /= l;
  }
  // Wind every triangle up (counter-clockwise seen from above).
  for (let k = 0; k < indices.length; k += 3) {
    const [a, b, c] = [3 * indices[k]!, 3 * indices[k + 1]!, 3 * indices[k + 2]!],
      cross =
        (positions[c]! - positions[a]!) * (positions[b + 2]! - positions[a + 2]!) -
        (positions[b]! - positions[a]!) * (positions[c + 2]! - positions[a + 2]!);
    if (cross < 0) [indices[k + 1], indices[k + 2]] = [indices[k + 2]!, indices[k + 1]!];
  }
  const uvs = new Float32Array((positions.length / 3) * 2);
  for (let v = 0; v < positions.length / 3; v++) {
    uvs[2 * v] = positions[3 * v]!;
    uvs[2 * v + 1] = positions[3 * v + 2]!;
  }
  return {
    positions: Float32Array.from(positions),
    normals,
    uvs,
    uvs1: Float32Array.from(uvs1),
    indices: Uint32Array.from(indices),
  };
}

/** Words a runoff source: body-frame x, y, z, its velocity x, y, z (m/s), and its flow (m^3/s). */
export const DECK_RUNOFF_WORDS = 7;

/**
 * Where the deck water leaves over the deck's edge (body frame): one source an edge face of a wet cell with no deck
 * beyond, at the face's middle on the surface, leaving outward at sqrt(g 2h/3) with the weir's flow
 * sqrt(g) (2h/3)^1.5 times the face's length. For the spray (`ShipSplash`, `VFX`); seven words a source.
 */
export function deckRunoff(
  surface: DeckWaterSurface,
  options: { readonly wet?: number; readonly gravity?: number } = {},
): Float32Array {
  const { wet = 0.001, gravity = 9.81 } = options;
  check(surface, wet);
  const { nx, nz, x0, z0, dx, dz, height, depth } = surface,
    out: number[] = [];
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i,
        h = depth[c]!;
      if (!(h >= wet) || Number.isNaN(height[c]!)) continue;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const ii = i + di,
          jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < nx && jj < nz && !Number.isNaN(height[jj * nx + ii]!)) continue;
        const critical = (2 * h) / 3,
          speed = Math.sqrt(gravity * critical),
          length = di !== 0 ? dz : dx;
        out.push(
          x0 + (i + 0.5 + di / 2) * dx,
          height[c]! + critical,
          z0 + (j + 0.5 + dj / 2) * dz,
          di * speed,
          0,
          dj * speed,
          critical * speed * length,
        );
      }
    }
  return Float32Array.from(out);
}

/** Options of a {@link DeckWater}. */
export interface DeckWaterOptions extends DeckWaterSheetOptions {
  /** The sheet's look (`BreakingWaveMaterial`, the thin-sheet water shading); default a cold grey-green sea. */
  readonly look?: Partial<BreakingWaveLook>;
}

/** The look a deck sheet starts with: Lake Superior's cold green water (scatter green, a thin sheet half clear). */
const DECK_LOOK: Partial<BreakingWaveLook> = { scatter: [0.07, 0.3, 0.23], transmission: 0.75, forward: 0.48 };

/**
 * The deck water drawn on a hull: call `update` with the hull's accepted deck surface and pose each frame (after the
 * world has advanced or been seeked to the frame's time). It holds one mesh in the hull's frame.
 */
export class DeckWater {
  /** The sheet's material; change its look with `material.setLook`. */
  readonly material: BreakingWaveMaterial;
  private mesh: MaterialMesh<BreakingWaveMaterial> | null = null;
  private readonly sheet: DeckWaterSheetOptions;

  private constructor(
    private readonly engine: EngineKernel,
    options: DeckWaterOptions,
  ) {
    const { look, ...sheet } = options;
    this.sheet = sheet;
    this.material = new BreakingWaveMaterial({ look: { ...DECK_LOOK, ...look } });
  }

  /** A deck water for `engine`. */
  static attach(engine: EngineKernel, options: DeckWaterOptions = {}): DeckWater {
    return new DeckWater(engine, options);
  }

  /**
   * Draws `surface` (or nothing, when it is undefined or dry) on the hull at `pose` (world position and rotation
   * quaternion [x, y, z, w]). Returns the sheet it drew.
   */
  update(
    surface: DeckWaterSurface | undefined,
    pose: {
      readonly position: readonly [number, number, number];
      readonly rotation: readonly [number, number, number, number];
    },
  ): DeckWaterSheet | undefined {
    const sheet = surface ? deckWaterSheet(surface, this.sheet) : undefined;
    if (!sheet) {
      if (this.mesh) this.mesh.root.visible = false;
      return undefined;
    }
    if (!this.mesh) this.mesh = createMesh(this.engine, sheet, this.material);
    else this.mesh.setGeometry(sheet);
    this.mesh.root.setPosition([...pose.position]).setQuaternion([...pose.rotation]).visible = true;
    return sheet;
  }

  /** Removes the sheet from the scene. */
  dispose(): void {
    this.mesh?.dispose();
    this.mesh = null;
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}
