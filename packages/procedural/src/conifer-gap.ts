// The side gap of a conifer crown as a ring of sprays draws it, against the gap its needles give (KB-PROCEDURAL-CROWNGAP1).
// The crown is the cone of its `ConiferCrownLight`; seen level from 4 azimuths over half a turn in square cells, a cell inside the cone is
// open where no spray covers its centre. Beer-Lambert through the same cone with the crown's extinction (STAR x the needle
// area density) gives the gap the needles leave when the shoots lie at random (Nilson 1971, "A theoretical analysis of the
// frequency of gaps in plant stands", Agricultural Meteorology 8, 25-38; Oker-Blom and Kellomaki 1983 for the shoot as
// the unit). One raster records, per cell, the least shoot density at which a spray covers it, so the gap at every
// density is a count, and the density that meets the needles' gap is a quantile.
import type { GeometryData } from '@margoengine/geometry/utils';
import { SPRAY_TILE, sprayAcross, sprayOutline, sprayTexelThresholds } from './conifer-cutout.js';

/** The cone a crown's gap is measured in: `ConiferCrownLight`'s fields. */
export interface GapCone {
  readonly height: number;
  readonly radius: readonly [number, number];
  readonly tip: number;
  readonly extinction: number;
}

/** A ring's side gap at every shoot density and the needles' own gap through the same cone (or one band of it). */
export interface BandGap {
  /** Beer-Lambert's gap through the cone: the mean of exp(-extinction x chord) over its cells. */
  readonly beer: number;
  /** The gap with every spray drawn whole. */
  readonly solid: number;
  /** The cells it is measured over. */
  readonly cells: number;
  /** The gap at a shoot density (`sprayThreshold`). */
  at(density: number): number;
  /** The least density whose gap is at most `gap`, Infinity when even whole sprays leave more open. */
  densityFor(gap: number): number;
}

/**
 * A ring's {@link BandGap} over the whole cone, and over each of {@link GAP_BANDS} equal bands of its height, top first
 * (KB-PROCEDURAL-ALPSCROWN1: the near fronds are solved band by band).
 */
export interface CrownGap extends BandGap {
  readonly bands: readonly BandGap[];
  /** With `split`, each band's cells by the class of the fronds that cover them (KB-PROCEDURAL-ALPSCROWN1). */
  readonly split?: readonly SplitBand[];
  /** The side views the gap is the mean of: each split band's cells run view after view, the same count each. */
  readonly azimuths?: number;
}

/**
 * One band's cells, each with the least key of the outer fronds that cover it and of the inner ones (Infinity for
 * none), and whether it lies in the column round the stem: within `split.half` of the axis, outside the stem.
 */
export interface SplitBand {
  readonly outer: Float64Array;
  readonly inner: Float64Array;
  readonly column: Uint8Array;
  /** Beer-Lambert's gap over the band's cells and over its column's. */
  readonly beer: number;
  readonly columnBeer: number;
}

/** The equal height bands of the cone a {@link CrownGap} reports, top first. */
export const GAP_BANDS = 6;

// A gap from the least key (or density) of each covered cell, the cells, Beer-Lambert's sum over them and the open ones.
function bandGap(found: readonly number[], cells: number, beer: number, open: number): BandGap {
  const sorted = Float64Array.from(found).sort(),
    n = Math.max(1, cells);
  return {
    beer: beer / n,
    solid: open / n,
    cells,
    at(density: number) {
      let lo = 0,
        hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] <= density) lo = mid + 1;
        else hi = mid;
      }
      return 1 - lo / n;
    },
    densityFor(gap: number) {
      const need = Math.ceil((1 - gap) * n);
      if (need <= 0) return 0;
      return need <= sorted.length ? sorted[need - 1] : Infinity;
    },
  };
}

/** Cells along the crown's height (at least 5 cm a cell): about 160,000 point samples a ring whatever its size. */
const CELLS = 300;
// Azimuths over half a turn: a view and its opposite see one silhouette, mirrored.
const AZIMUTHS = 4;

/**
 * The side gap of `canopy` (a `generateConiferMesh` canopy, its uvs along and across each spray) in `cone`. With
 * `rows` and `width`, the size of the spray cut-out, each covered cell takes the density at which the cut-out's texel
 * under it is drawn; without, every spray is whole. With `keys` (one a triangle) a cell instead takes the least key of
 * the triangles that cover it, the cut-out's texels counted only where drawn at `density`: then `at` and `densityFor`
 * read keys, the gap with every triangle of key at most k drawn (KB-PROCEDURAL-SHOOTSCALE1, the near ring's fronds).
 * With `tiles` (`uv` two a vertex, across and along in copies of the cut-out's `SPRAY_TILE`, `copies` of it over the
 * whole cut-out) a texel is held where the tile is drawn at their fraction and the cut-out's outline at `density`
 * (`sprayOutline`) at their place over `copies`, as scatter's `textures.repeat` with `textures.outline` draws a grown
 * bough (KB-PROCEDURAL-SHOOTSCALE3).
 */
export function crownGap(
  canopy: GeometryData,
  cone: GapCone,
  width = 0,
  rows = 0,
  keys?: ArrayLike<number>,
  density = Infinity,
  tiles?: { readonly uv: ArrayLike<number>; readonly copies: readonly [number, number] },
  // The fronds' classes (1 inner, one a triangle), the column's half width and the tree's stem and limbs, whose cells
  // are not the column's.
  split?: { readonly inner: ArrayLike<number>; readonly half: number; readonly trunk: GeometryData },
): CrownGap {
  const P = canopy.positions,
    I = canopy.indices,
    U = canopy.uvs,
    texel = width > 0 ? sprayTexelThresholds(width, rows) : undefined,
    outline = tiles && width > 0 ? sprayOutline(width, rows, density) : undefined,
    y0 = cone.height - cone.radius[1],
    y1 = cone.height + cone.radius[1],
    rb = cone.radius[0],
    rad = (y: number) => rb + (rb * cone.tip - rb) * ((y - y0) / (y1 - y0)),
    CELL = Math.max(0.05, (y1 - y0) / CELLS),
    W = Math.ceil((2 * rb) / CELL) + 2,
    H = Math.ceil((y1 - y0) / CELL),
    least = new Float64Array(W * H),
    // With `split`, the least key of the inner fronds over each cell (`least` then the outer ones').
    leastIn = split ? new Float64Array(W * H) : least,
    wood = split ? new Uint8Array(W * H) : undefined,
    parts = split
      ? Array.from({ length: GAP_BANDS }, () => ({
          outer: [] as number[],
          inner: [] as number[],
          column: [] as number[],
          col: 0,
          colBeer: 0,
        }))
      : undefined,
    // Per band, top first: the covered cells' least keys, the cells, Beer-Lambert's sum and the open cells.
    found: number[][] = Array.from({ length: GAP_BANDS }, () => []),
    cells = new Array<number>(GAP_BANDS).fill(0),
    beer = new Array<number>(GAP_BANDS).fill(0),
    open = new Array<number>(GAP_BANDS).fill(0);
  for (let a = 0; a < AZIMUTHS; a++) {
    const c = Math.cos((a * Math.PI) / AZIMUTHS),
      s = Math.sin((a * Math.PI) / AZIMUTHS);
    least.fill(-1);
    leastIn.fill(-1);
    if (wood && split) {
      wood.fill(0);
      const Q = split.trunk.positions,
        J = split.trunk.indices;
      for (let t = 0; t < J.length; t += 3) {
        const v = [J[t], J[t + 1], J[t + 2]],
          x = v.map((i) => W / 2 + (Q[i * 3] * c + Q[i * 3 + 2] * s) / CELL),
          z = v.map((i) => (y1 - Q[i * 3 + 1]) / CELL),
          area = (x[1] - x[0]) * (z[2] - z[0]) - (x[2] - x[0]) * (z[1] - z[0]);
        if (Math.abs(area) < 1e-12) continue;
        for (let yy = Math.max(0, Math.floor(Math.min(...z))); yy <= Math.min(H - 1, Math.ceil(Math.max(...z))); yy++)
          for (
            let xx = Math.max(0, Math.floor(Math.min(...x)));
            xx <= Math.min(W - 1, Math.ceil(Math.max(...x)));
            xx++
          ) {
            const qx = xx + 0.5,
              qz = yy + 0.5,
              w1 = ((qx - x[0]) * (z[2] - z[0]) - (x[2] - x[0]) * (qz - z[0])) / area,
              w2 = ((x[1] - x[0]) * (qz - z[0]) - (qx - x[0]) * (z[1] - z[0])) / area;
            if (w1 >= 0 && w2 >= 0 && 1 - w1 - w2 >= 0) wood[yy * W + xx] = 1;
          }
      }
    }
    for (let t = 0; t < I.length; t += 3) {
      const i0 = I[t],
        i1 = I[t + 1],
        i2 = I[t + 2],
        x0 = W / 2 + (P[i0 * 3] * c + P[i0 * 3 + 2] * s) / CELL,
        x1 = W / 2 + (P[i1 * 3] * c + P[i1 * 3 + 2] * s) / CELL,
        x2 = W / 2 + (P[i2 * 3] * c + P[i2 * 3 + 2] * s) / CELL,
        z0 = (y1 - P[i0 * 3 + 1]) / CELL,
        z1 = (y1 - P[i1 * 3 + 1]) / CELL,
        z2 = (y1 - P[i2 * 3 + 1]) / CELL,
        area = (x1 - x0) * (z2 - z0) - (x2 - x0) * (z1 - z0);
      if (Math.abs(area) < 1e-12) continue;
      const ya = Math.max(0, Math.floor(Math.min(z0, z1, z2))),
        yb = Math.min(H - 1, Math.ceil(Math.max(z0, z1, z2))),
        xa = Math.max(0, Math.floor(Math.min(x0, x1, x2))),
        xb = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
      for (let yy = ya; yy <= yb; yy++)
        for (let xx = xa; xx <= xb; xx++) {
          const o = yy * W + xx,
            into = split?.inner[t / 3] ? leastIn : least;
          if (into[o] === 0) continue;
          const qx = xx + 0.5,
            qz = yy + 0.5,
            w1 = ((qx - x0) * (z2 - z0) - (x2 - x0) * (qz - z0)) / area,
            w2 = ((x1 - x0) * (qz - z0) - (qx - x0) * (z1 - z0)) / area,
            w0 = 1 - w1 - w2;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          let d = keys ? keys[t / 3] : 0;
          if (texel) {
            const T = tiles?.uv,
              tv = T && w0 * T[i0 * 2 + 1] + w1 * T[i1 * 2 + 1] + w2 * T[i2 * 2 + 1],
              tu = T && w0 * T[i0 * 2] + w1 * T[i1 * 2] + w2 * T[i2 * 2],
              // A copy's fraction in the tile's span of the cut-out.
              fold = (v: number, a: number, b: number) => a + (v - Math.floor(v)) * (b - a),
              along = T ? fold(tv!, SPRAY_TILE[1], SPRAY_TILE[3]) : w0 * U[i0 * 2] + w1 * U[i1 * 2] + w2 * U[i2 * 2],
              across = T
                ? fold(tu!, SPRAY_TILE[0], SPRAY_TILE[2])
                : w0 * sprayAcross(U[i0 * 2], U[i0 * 2 + 1]) +
                  w1 * sprayAcross(U[i1 * 2], U[i1 * 2 + 1]) +
                  w2 * sprayAcross(U[i2 * 2], U[i2 * 2 + 1]),
              sx = Math.round(Math.min(1, Math.max(0, across)) * (width - 1)),
              sy = Math.round(Math.min(1, Math.max(0, along)) * (rows - 1));
            let held = texel[sy * width + sx];
            // Outside the cut-out's outline read once over the copies, nothing is drawn.
            if (outline) {
              const ox = Math.round(Math.min(1, Math.max(0, tu! / tiles!.copies[0])) * (width - 1)),
                oy = Math.round(Math.min(1, Math.max(0, tv! / tiles!.copies[1])) * (rows - 1));
              if (!outline[oy * width + ox]) held = Infinity;
            }
            if (!keys) d = held;
            else if (held > density) continue;
          }
          if (into[o] < 0 || d < into[o]) into[o] = d;
        }
    }
    for (let yy = 0; yy < H; yy++) {
      const b = Math.min(GAP_BANDS - 1, Math.floor((yy * GAP_BANDS) / H));
      for (let xx = 0; xx < W; xx++) {
        const off = Math.abs((xx + 0.5 - W / 2) * CELL),
          r = rad(y1 - (yy + 0.5) * CELL);
        if (off >= r) continue;
        const g = Math.exp(-cone.extinction * 2 * Math.sqrt(r * r - off * off)),
          lo = least[yy * W + xx],
          li = leastIn[yy * W + xx],
          d = lo < 0 ? li : li < 0 ? lo : Math.min(lo, li);
        cells[b]++;
        beer[b] += g;
        if (d < 0) open[b]++;
        else found[b].push(d);
        if (parts && split) {
          const part = parts[b],
            inColumn = off < split.half && !wood![yy * W + xx] ? 1 : 0;
          part.outer.push(lo < 0 ? Infinity : lo);
          part.inner.push(li < 0 ? Infinity : li);
          part.column.push(inColumn);
          part.col += inColumn;
          part.colBeer += inColumn * g;
        }
      }
    }
  }
  const sum = (v: readonly number[]) => v.reduce((a, c) => a + c, 0);
  return {
    ...bandGap(found.flat(), sum(cells), sum(beer), sum(open)),
    azimuths: AZIMUTHS,
    bands: found.map((f, b) => bandGap(f, cells[b], beer[b], open[b])),
    ...(parts
      ? {
          split: parts.map((part, b) => ({
            outer: Float64Array.from(part.outer),
            inner: Float64Array.from(part.inner),
            column: Uint8Array.from(part.column),
            beer: beer[b] / Math.max(1, cells[b]),
            columnBeer: part.colBeer / Math.max(1, part.col),
          })),
        }
      : {}),
  };
}
