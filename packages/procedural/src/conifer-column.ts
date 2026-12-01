// The near fronds' keys solved against the crown's gap band by band (KB-PROCEDURAL-ALPSCROWN1): the outer fronds' one
// key for the whole cone and each band's inner key for its column. Type imports only, so the tests load it as source.
import type { CrownGap } from "./conifer-gap.js";

/** The passes `fitColumn` (conifers.ts) solves the keys in. */
export const COLUMN_PASSES = 5;

/**
 * What each class's fronds leave open with every one built: open cells at the full build (`most`), the outer's over
 * the crown and each band's inner over its column. A pass hands its own to the next (`columnKeys`).
 */
export interface ColumnSaturation {
  readonly outer: number;
  readonly inner: readonly number[];
}

/**
 * The outer fronds' key for the whole crown and the inner fronds' key band by band (`FrondPlan.bands`), each in its
 * class's units and at most `most`: the outer key leaves the whole cone its Beer-Lambert gap, each band's inner key
 * leaves its column its own, each solved with the others held, four times over. A class that cannot meet its gap keeps
 * the fewest fronds within 1 percent of its cells of what it has, and grows (the next pass builds `most` times its key)
 * only while its fronds' real marginal gain is resolved: the cells the last build's extra fronds closed (`previous`,
 * that build's saturation, less this one's) above the standard error of the gap over the views it is measured from (the
 * crown gap is the mean of `gap.azimuths` side views, so a smaller change is not told from the view to view spread).
 * The test it replaces compared this build's full gap with its key's, and the key is set within 1 percent of the last
 * build's full gap, so a 1 percent test always passed: an old Norway spruce's outer grew 1.23, 1.13, 1.07, 1.04 and 1.04
 * times a pass for 0.003 of its crown each, until the passes ran out (KB-PROCEDURAL-ALPSCROWN1).
 */
export function columnKeys(
  gap: CrownGap,
  most: number,
  last = false,
  previous?: ColumnSaturation,
): {
  outer: number;
  inner: number[];
  saturation: ColumnSaturation;
  growing: boolean;
} {
  const bands = gap.split!,
    views = Math.max(1, gap.azimuths ?? 1),
    crown = bands.reduce((s, b) => s + b.outer.length, 0),
    columns = bands.map((b) => b.column.reduce((s, c) => s + c, 0)),
    inner = bands.map(() => 1),
    full = { outer: 0, inner: bands.map(() => 0) };
  let outer = 1,
    // Whether the last class solved could not meet its gap and still grows.
    growing = false;
  // Open cells of band b (its column's only) with the outer fronds of key at most xo and its inner at most xi drawn,
  // view by view: a band's cells run view after view, the same count each.
  const open = (
      b: number,
      xo: number,
      xi: number,
      only: boolean,
      by: number[],
    ) => {
      const { outer: o, inner: i, column: c } = bands[b],
        each = o.length / views;
      let n = 0;
      for (let k = 0; k < o.length; k++)
        if ((!only || c[k]) && o[k] > xo && i[k] > xi) {
          n++;
          by[Math.min(views - 1, Math.floor(k / each))]++;
        }
      return n;
    },
    // The standard error of a total over the views: sqrt(views) times their sample deviation.
    error = (by: number[]) => {
      if (views < 2) return 0;
      const m = by.reduce((s, c) => s + c, 0) / views;
      return Math.sqrt(
        (views * by.reduce((s, c) => s + (c - m) ** 2, 0)) / (views - 1),
      );
    },
    solve = (
      f: (x: number, by?: number[]) => number,
      want: number,
      cells: number,
      before: number | undefined,
    ) => {
      let hi = most;
      growing = false;
      const by = new Array<number>(views).fill(0),
        sat = f(most, by);
      if (sat > want) {
        // Before any build of its own the class's key stands at its last solve's, so its gain is what doubling it closes.
        const gain = (before ?? f(1)) - sat;
        if (gain > error(by)) growing = true;
        else hi = 1;
        want = f(hi) + 0.01 * cells;
      }
      let lo = 0;
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (f(mid) <= want) hi = mid;
        else lo = mid;
      }
      return { key: hi, sat };
    };
  const all = (xo: number, by = new Array<number>(views).fill(0)) =>
      bands.reduce((s, _, b) => s + open(b, xo, inner[b], false, by), 0),
    fit = (mu: number) => {
      for (let it = 0; it < 4; it++) {
        bands.forEach((band, b) => {
          if (!columns[b]) return;
          const r = solve(
            (x, by = new Array<number>(views).fill(0)) =>
              open(b, outer, x, true, by),
            band.columnBeer ** mu * columns[b],
            columns[b],
            previous?.inner[b],
          );
          inner[b] = r.key;
          full.inner[b] = r.sat;
        });
        const r = solve(all, gap.beer * crown, crown, previous?.outer);
        outer = r.key;
        full.outer = r.sat;
      }
      return all(outer) <= gap.beer * crown + 0.5;
    };
  // Where the outer fronds cannot leave the whole cone its gap with the column at its own (the cone reaches past the
  // outlines: an old Swiss stone pine's blunt top), the columns close by the least power mu of their gaps that does;
  // while the outer fronds still grow, the next pass builds more of them first.
  let grows = false;
  if (!fit(1)) {
    grows = growing;
    if (!growing || last) {
      let lo = 1,
        hi = 4;
      if (fit(hi))
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2;
          if (fit(mid)) hi = mid;
          else lo = mid;
        }
      fit(hi);
    }
  }
  return { outer, inner, saturation: full, growing: grows };
}
