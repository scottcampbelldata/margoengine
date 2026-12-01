// KB-PROCEDURAL-ALPSCROWN1: the near fronds' column solve grew a class that could not meet its gap while doubling its key
// closed 1 percent of its cells, but its key is set to the fewest fronds within 1 percent of the last build's full
// gap, so the test always passed: an old Norway spruce's outer fronds grew every pass for 0.003 of its crown. A class
// now grows only while the cells the last build's extra fronds closed exceed the gap's standard error over its views.
import test from "node:test";
import assert from "node:assert/strict";
import { columnKeys } from "../src/conifer-column.ts";

// One band of `views` side views, `cells` a view, no column cells: each view leaves `never[a]` cells open whatever is
// built, and its other cells are covered by the outer fronds of key at most `cover(k)`, k the cell's rank (0 to 1).
function crown(cells, never, cover, beer) {
  const views = never.length,
    outer = new Float64Array(views * cells);
  for (let a = 0; a < views; a++)
    for (let c = 0; c < cells; c++)
      outer[a * cells + c] =
        c < never[a] ? Infinity : cover((c - never[a]) / (cells - never[a]));
  return {
    beer,
    azimuths: views,
    split: [
      {
        outer,
        inner: new Float64Array(views * cells).fill(Infinity),
        column: new Uint8Array(views * cells),
        beer,
        columnBeer: beer,
      },
    ],
  };
}

test("a class that cannot meet its gap stops growing once its real marginal gain is under the gap measurement resolution", () => {
  const never = [100, 105, 110, 115],
    // Every cell the fronds reach is covered by key 1.02: the doubled build (key 2) closes nothing the key-1 build
    // missed past 1 percent of the crown, the saturation the last pass measured.
    gap = crown(1000, never, (k) => 1.02 * k, 0.05),
    saturated = never.reduce((s, n) => s + n, 0),
    open = (x) => gap.split[0].outer.reduce((s, k) => s + (k > x ? 1 : 0), 0);
  // The old test, f(1) - f(most) at least 1 percent of the crown, passes here: it would grow again.
  assert.ok(
    open(1) - open(2) >= 0.01 * 4000,
    `fixture: ${open(1) - open(2)} cells`,
  );
  const held = columnKeys(gap, 2, false, { outer: saturated + 3, inner: [0] });
  assert.equal(
    held.growing,
    false,
    "a 3-cell gain against a 4-view spread of 100 to 115 cells is not resolved",
  );
  assert.ok(
    held.outer <= 1,
    `outer key ${held.outer}: kept at most what it has`,
  );
  assert.equal(held.saturation.outer, saturated);
  // A gain well past the spread still grows: the last build left 200 cells more open than this one.
  const grows = columnKeys(gap, 2, false, {
    outer: saturated + 200,
    inner: [0],
  });
  assert.equal(grows.growing, true);
  assert.ok(grows.outer > 1, `outer key ${grows.outer}`);
});

test("the column solve stops after one pass when its saturation no longer moves", () => {
  // Passes as fitColumn runs them: each rebuild scales the class's key and the next pass is handed the last saturation.
  // The fronds' cover saturates at key 1.5 of the first build, so after one doubling every pass holds.
  let scale = 1,
    previous,
    passes = 0;
  for (let pass = 0; pass < 5; pass++) {
    const gap = crown(
        1000,
        [100, 104, 108, 112],
        (k) => (1.5 * k) / scale,
        0.05,
      ),
      fit = columnKeys(gap, 2, pass === 4, previous);
    previous = fit.saturation;
    if (fit.growing) passes++;
    scale *= fit.outer;
  }
  assert.ok(passes <= 1, `grew ${passes} passes`);
});
