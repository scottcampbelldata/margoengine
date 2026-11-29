# @margoengine/splines

Import `margoengine/splines` from the `margoengine` package, or `@margoengine/splines` from this package alone; the two are the same module. Neither is on npm yet: the [Install](../../README.md#install) section lists the two routes that work today (run in a clone, or install local tarballs).

Piecewise 3D Catmull-Rom, cubic Bezier, cubic Hermite, uniform B-spline and Kochanek-Bartels curves, with a cached arc-length lookup, closest point, stable frames, knot editing, mesh placement and bending, and curve fitting.

```ts
import {Spline} from 'margoengine/splines';
const curve = new Spline([[0,0,0], [5,1,5], [10,0,10]]);
const point = new Float64Array(3);
curve.atDistance(curve.length / 2, point);
curve.tangent(0.5, point);
const sample = curve.at(0.5); // Always a typed array, including when output is omitted.
console.log(sample[0]);
```

`Spline` and `CubicSpline` can be passed directly to `PathControls` from
`@margoengine/controls/presentation`; their sample methods always return an array.

Bezier curves require 3n+1 points and are open. Hermite requires one tangent per point; Catmull-Rom and Hermite can be closed. at uses t in 0..1; atDistance uses world units. Returned default output is reused, so provide an output buffer to retain multiple results. After editing points, call updateArcLengths. Arc lengths are numerical approximations controlled by divisions. Tangents use finite differences that wrap across a closed seam; the two endpoint tangents are identical. Closed-loop frames join their reference normals after twist correction, so mesh placement and deformation use the same endpoint frame.

## More curve types

`kind: 'bspline'` is the uniform cubic B-spline: smoother than Catmull-Rom (continuous curvature) but it only pulls toward interior points, so it does not pass through them; open curves start and end exactly at the first and last point. `kind: 'kochanek-bartels'` passes through every point and adds `tension`, `continuity` and `bias`, each -1 to 1 and 0 by default (all zero is Catmull-Rom).

```ts
const waypoints: [number, number, number][] = [[0, 2, 0], [5, 3, 5], [10, 2, 10], [15, 4, 5]];
const camera = new Spline(waypoints, {kind: 'kochanek-bartels', tension: 0.3, bias: -0.2});
const smooth = new Spline(waypoints, {kind: 'bspline', closed: true});
```

## Centripetal Catmull-Rom, closed cubics and exact derivatives (`@margoengine/splines/kinds`)

`catmullRomSpline(points, options)` builds a Catmull-Rom curve through every point with its spacing measured from the points, converted exactly into a `CubicSpline`: a cubic Bezier path with analytic tangents that may be closed. `splineDerivative`, `splineCurvature` and `splineTorsion` read any `Spline` exactly.

```ts
import {CubicSpline, catmullRomSpline, splineCurvature, splineDerivative, splineTorsion} from 'margoengine/splines/kinds';
// Unevenly spaced points: two close together, one far away.
const points = [[0, 0, 0], [1, 0, 0], [1.1, 0, 0.1], [4, 0, 3]];
const road = catmullRomSpline(points); // centripetal by default
const chord = catmullRomSpline(points, {parameterization: 'chordal'});
console.log(road.kind, road.points.length / 3); // bezier 10: three pieces, 3n+1 controls
console.log(road.at(1 / 3).map((v) => +v.toFixed(6))); // the second point, exactly
const ring = catmullRomSpline([[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]], {closed: true});
console.log(ring.closed, ring.at(1).join() === ring.at(0).join()); // true true
const v = splineDerivative(ring, 0.25); // d/dt over the whole curve, at a joint the right-hand piece
console.log(Math.hypot(...v).toFixed(3)); // 4.000: four pieces, so 4 times the piece's own speed
const k = 0.5523; // the usual quarter-circle handle
const arc = new CubicSpline([[1, 0, 0], [1, 0, k], [k, 0, 1], [0, 0, 1]]);
console.log(splineCurvature(arc, 0).toFixed(2), splineCurvature(arc, 0.5).toFixed(2)); // 0.98 0.99: about 1 over the radius
const helix = new CubicSpline([[1, 0, 0], [1, 0.5, 0.55], [0.55, 1, 1], [0, 1, 1.5]]);
console.log(splineTorsion(helix, 0.5).toFixed(3)); // nonzero: it leaves its plane
const flat = catmullRomSpline([[0, 0, 0], [1, 0, 0], [2, 0, 0]]);
console.log(splineCurvature(flat, 0.5), splineTorsion(flat, 0.5)); // 0 NaN: a line has no osculating plane
const stop = catmullRomSpline([[0, 0, 0], [1, 0, 0], [1, 0, 0], [2, 0, 0]]); // a repeated point
console.log(splineCurvature(stop, 0.5)); // NaN: the repeated point's piece does not move
const loop = new CubicSpline([[0, 0, 0], [1, 0, 1], [2, 0, -1], [0, 0, 0]], {closed: true});
console.log(loop.at(1).join() === loop.at(0).join()); // true
```

- **Parameterization.** `parameterization: 'centripetal'` (default) spaces the knots by the square root of the
  distance between points, so no piece forms a cusp or crosses itself, and the curve stays close to its points where
  they bunch up (Yuksel, Schaefer and Keyser, "Parameterization and applications of Catmull-Rom curves",
  Computer-Aided Design 43(7), 2011, https://doi.org/10.1016/j.cad.2010.08.008). `'chordal'` spaces by the distance
  itself; `'uniform'` gives every piece one step and draws the same curve as `new Spline(points)`. Each piece is
  converted to Bezier form exactly, so the curve runs through every point, and each piece takes an equal share of
  `t`: point `i` of an open curve sits at `t = i / (points.length - 1)`.
- **Ends and closure.** An open curve has `points.length - 1` pieces, with a point mirrored past each end, so it starts
  and ends at the first and last point. `closed: true` adds the piece back to the start and wraps the neighbours, so
  the loop is smooth across the seam. It takes 2 to 1,000,000 finite 3D points and a known parameterization;
  otherwise `RangeError`. `divisions` sets the arc-length table as on `Spline`.
- **`CubicSpline`** takes Bezier controls directly: 3n+1 points, each piece's end the next one's start. `closed: true`
  needs the last point equal to the first (`RangeError` otherwise) and then wraps `t = 1` to the start, for `at`,
  `tangent` and the derivatives. `tangent(t)` is the normalised exact derivative, `[0, 0, 0]` where the curve stops.
  It is a `Spline`, so closest point, frames, mesh placement, bounds and offsets all take it.
- **Derivatives.** `splineDerivative(spline, t, order, output)` gives the first, second or third derivative with
  respect to the whole curve's `t` (0 to 1), so order k carries the piece count to the power k. At a joint it is the
  right-hand piece's value; at `t = 1` an open curve gives its last piece's end and a closed curve its first piece's
  start. It works for every kind: other kinds are rebuilt exactly as cubics from four points per piece. A `t` outside
  0 to 1, an order other than 1, 2 or 3, or an output not of length three throws `RangeError`.
- **Curvature and torsion.** `splineCurvature` is `|r' x r''| / |r'|^3` and `splineTorsion` is
  `det(r', r'', r''') / |r' x r''|^2`; neither depends on how `t` runs. Where the curve stops (`r' = 0`) curvature is
  `NaN`; where it has no osculating plane (`r' x r'' = 0`, as on a straight piece or a stop) torsion is `NaN`. Test
  with `Number.isNaN`.
- **Repeated points.** Two equal points in a row make a piece that does not move: its controls all sit on that point,
  its derivatives are zero, its tangent is `[0, 0, 0]` and its curvature `NaN`, and arc-length lookups cross it in no
  distance. The pieces beside it still run to and from the point, so the path is continuous but halts there; a zero
  spacing beside a piece is taken as that piece's own spacing. Drop repeated points first for a path that never halts.

## Closest point (`@margoengine/splines/closest`)

```ts
import {Spline} from 'margoengine/splines';
import {closestPointOnSpline} from 'margoengine/splines/closest';
const curve = new Spline([[0, 0, 0], [5, 1, 5], [10, 0, 10]]);
const hit = closestPointOnSpline(curve, [3, 1, 4]);
// hit.t (0..1), hit.arc (world units along the curve), hit.point, hit.distance
```

The answer is exact for every curve kind, however many pieces the curve has and however close it passes to itself: each cubic piece whose control-point box could hold a nearer point has the stationary points of its squared distance (the roots of a quintic) isolated on its Bernstein form and refined by bisection (`iterations`, default 52). `samples` (default the spline's `divisions`) only seeds the search. It used to be a sample-then-bisect search that could miss the nearest pass when a curve had about as many pieces as samples. `distanceAt(spline, t)` and `parameterAt(spline, distance)` convert between `t` and arc length.

## Stable frames and roll (`@margoengine/splines/frames`)

```ts
import {Spline} from 'margoengine/splines';
import {SplineFrames} from 'margoengine/splines/frames';
const curve = new Spline([[0, 0, 0], [5, 1, 5], [10, 0, 10]]);
const frames = new SplineFrames(curve, {up: [0, 1, 0], roll: (t) => t * 0.5});
const frame = frames.frameAt(curve.length * 0.25);
// frame.position, frame.tangent, frame.normal, frame.binormal (binormal = tangent x normal)
```

Frames are carried along the curve by double reflection (rotation-minimising), so they do not flip where a fixed up vector would (a curve passing through the up direction). `roll` is radians about the tangent: a function of `t`, or one value per knot (`knotCount(curve)`, blended linearly). A closed curve's twist is spread over its length so the last frame meets the first (`closeLoop: false` turns that off). Frames are sampled at `samples` (default 256) steps and blended in between.

## Knot editing (`@margoengine/splines/knots`)

```ts
import {KnotPath} from 'margoengine/splines/knots';
const path = new KnotPath([
  {position: [0, 0, 0], data: [1]},
  {position: [4, 3, 0], data: [2]},
  {position: [8, 0, 0], mode: 'linear', data: [4]},
]);
path.insertAt(0, 0.5);                 // split the first segment; the curve does not move
path.setMode(1, 'broken', {tangentOut: [0, 2, 0]});
const spline = path.toSpline();        // a Bezier Spline
const width = path.dataAt(0.7)[0];     // per-knot numbers blended along the curve
const [a, b] = path.split(2);          // two paths sharing knot 2
```

Modes: `auto` (smooth through the knot), `linear` (handles point at the neighbors; a segment between two linear knots is straight) and `broken` (the stored `tangentIn` and `tangentOut`, so a corner can point any way). `insertAt` keeps the shape by turning the new knot and its two neighbors `broken`; pass `false` as the third argument to insert an `auto` knot and let the curve reshape. A closed path builds an open Bezier whose last point is its first.

## Place and deform along a spline (`@margoengine/splines/mesh`)

```ts
import {boxGeometry} from 'margoengine/geometry';
import {Spline} from 'margoengine/splines';
import {placeAlongSpline, deformAlongSpline} from 'margoengine/splines/mesh';
const curve = new Spline([[0, 0, 0], [5, 1, 5], [10, 0, 10]]);
const posts = placeAlongSpline(curve, {spacing: 2.5, fit: true, forward: 'z'});
// posts.matrices: count column-major 4x4 matrices, ready for an instance buffer
const {positions, normals} = boxGeometry(0.2, 0.2, 1, 1, 1, 16);
const pipe = deformAlongSpline(curve, positions, {axis: 'z', normals, fit: 'stretch'});
// pipe.positions, pipe.normals
```

`frameBasis(frame, forward)` gives that same turn for one frame. `placeAlongSpline` puts the mesh's `forward` axis along the tangent with its up axis on the frame normal (`frames` takes `SplineFrames` options or a ready instance; `align: false` keeps every instance upright). `deformAlongSpline` turns each vertex's coordinate along `axis` into a distance along the curve and its other two coordinates into offsets in the frame there; `fit: 'stretch'` scales the mesh to the curve's length and `overflow` chooses between continuing straight past the ends or holding the end frame. A mesh bends in straight chords between its vertices, so subdivide long pieces first. Normals are rotated with the frame, not re-derived.

## Fit a spline to points (`@margoengine/splines/fit`)

```ts
import {fitSpline} from 'margoengine/splines/fit';
const gpsTrack: [number, number, number][] = [[0, 0, 0], [3, 0, 1], [6, 0, 1.5], [9, 0, 1], [12, 0, 0]];
const {spline, points, pieces, maxError} = fitSpline(gpsTrack, {tolerance: 0.5});
```

Every input point ends up within `tolerance` of the returned cubic Bezier curve (`maxError` is the measured worst, at most `tolerance`). Pieces are cut at the worst point where one cubic misses; repeated points are dropped. The result is a `kind: 'bezier'` spline of `3 * pieces + 1` control points.

## Bounds and intersections (`@margoengine/splines/query`)

```ts
import {Spline} from '@margoengine/splines';
import {intersectSplines, splineBounds} from '@margoengine/splines/query';
const road = new Spline([[0, 0, 0], [1, 0.3, 0], [2, -0.2, 0], [3, 0.1, 0]]);
const rail = new Spline([[0, 0.2, 0], [1, -0.3, 0], [2, 0.3, 0], [3, -0.1, 0]]);
const crossings = intersectSplines(road, rail);
console.log(crossings.points.length, crossings.overlaps.length); // 3 0
console.log(splineBounds(road).max[1] > 0.3); // true: the analytic peak lies between samples
```

`splineBounds` and `splineExtrema` solve each piece's derivative exactly. `intersectSplinePlane` and `intersectSplineRay` find roots per piece; `intersectSplines` subdivides piece pairs by their control boxes and polishes each hit with Newton steps. Identical or reversed pieces come back as `overlaps`, not as endless points. Each curve's pieces are rebuilt as exact cubics once per call (four `at` evaluations per piece for non-Bezier kinds), not once per pair. `maxWork` (default 200000) bounds the subdivision nodes.

Apache-2.0. Optional, tree-shakable package; core peer: ^0.1.0 || ^1.0.0.

Build and unit tests: npm test --workspace @margoengine/splines

