//! SEA-12 windage of many compact bodies: the silhouette each shows above the water to the relative wind, and the
//! wind's drag on it. The wind is a JavaScript field, so the work goes in rounds: a round takes each open row's
//! silhouette for its current wind direction and stops for the air at the silhouette's centroid; the caller samples
//! the air there; the next round either closes the row with its force or turns the silhouette to the new relative
//! wind (four silhouettes at most, as in TypeScript). Rows are independent, so any split of the rows over threads
//! gives the same bits. Every operation is in the order of the TypeScript path it replaces (loads/compact-drag.ts
//! `compactWindLoad`, loads/compact-silhouette.ts, loads/capsule.ts `capsuleSilhouette`): no fused multiply-add, no
//! reassociation, and the sorts are stable, as `Array.prototype.sort` is.

use crate::drag::{Geometry, drag_area};
use crate::hydrostatics::{abs, atan2, clipped_sections, rotate, sqrt};

/// f64 words of a row (see `wind_row`).
pub const WIND_WORDS: usize = 64;

/// The row waits for its silhouette.
pub const OPEN: f64 = 0.0;
/// The row has a silhouette and waits for the air at its centroid.
pub const SAMPLE: f64 = 1.0;
/// The row is closed with a force.
pub const LOADED: f64 = 2.0;
/// The row is closed with no force.
pub const CALM: f64 = 3.0;
/// The row is left to the TypeScript path: its scratch ran out, or that path throws.
pub const LEFT: f64 = 4.0;

const PI: f64 = 3.141592653589793;

type V3 = [f64; 3];
/// The horizontal coordinate in the projection plane, then the height.
type Point = [f64; 2];
/// Area, horizontal first moment, vertical first moment.
type Moments = [f64; 3];

#[derive(Clone, Copy)]
struct Edge {
    low: Point,
    high: Point,
}

#[derive(Clone, Copy)]
struct Interval {
    left: u32,
    right: u32,
    u: f64,
    end: f64,
}

/// A run of values in a thread's scratch. Reads and writes are unchecked (a bounds check would bring its panic's
/// text into the module, which has no data segment): every index below is under the length the run was cut with.
#[derive(Clone, Copy)]
struct Run<T> {
    pointer: *mut T,
}

impl<T: Copy> Run<T> {
    #[inline(always)]
    fn get(self, index: usize) -> T {
        unsafe { *self.pointer.add(index) }
    }

    #[inline(always)]
    fn set(self, index: usize, value: T) {
        unsafe { *self.pointer.add(index) = value }
    }
}

/// A thread's scratch: runs cut from it in order, none returned.
struct Scratch {
    at: usize,
    end: usize,
}

impl Scratch {
    /// A run of `count` values, 8-byte aligned, or `None` where the scratch has run out.
    fn take<T: Copy>(&mut self, count: usize) -> Option<Run<T>> {
        let bytes = count.checked_mul(core::mem::size_of::<T>())?;
        let bytes = bytes.checked_add(7)? & !7;
        if bytes > self.end - self.at {
            return None;
        }
        let pointer = self.at as *mut T;
        self.at += bytes;
        Some(Run { pointer })
    }

    fn left<T>(&self) -> usize {
        (self.end - self.at) / core::mem::size_of::<T>()
    }
}

/// A stable merge sort of the first `n` of `data` with a `spare` as long: `after(a, b)` is the comparator's positive
/// sign.
fn sort<T: Copy>(data: Run<T>, spare: Run<T>, n: usize, after: impl Fn(T, T) -> bool) {
    let mut width = 1;
    let (mut from, mut to) = (data, spare);
    let mut flipped = false;
    while width < n {
        let mut start = 0;
        while start < n {
            let mid = if start + width < n { start + width } else { n };
            let end = if start + 2 * width < n {
                start + 2 * width
            } else {
                n
            };
            let (mut i, mut j, mut k) = (start, mid, start);
            while i < mid && j < end {
                // The left one stays ahead unless the comparator puts it after: stable.
                if after(from.get(i), from.get(j)) {
                    to.set(k, from.get(j));
                    j += 1;
                } else {
                    to.set(k, from.get(i));
                    i += 1;
                }
                k += 1;
            }
            while i < mid {
                to.set(k, from.get(i));
                i += 1;
                k += 1;
            }
            while j < end {
                to.set(k, from.get(j));
                j += 1;
                k += 1;
            }
            start += 2 * width;
        }
        (from, to) = (to, from);
        flipped = !flipped;
        width *= 2;
    }
    if flipped {
        for i in 0..n {
            data.set(i, spare.get(i));
        }
    }
}

#[inline(always)]
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// `@margoengine/math/pinned` `hypot`: the squares summed in order.
#[inline(always)]
fn hypot(x: f64, y: f64, z: f64) -> f64 {
    sqrt(x * x + y * y + z * z)
}

/// `Math.min`.
#[inline(always)]
fn min(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else if b < a {
        b
    } else if a.is_nan() || (a == 0.0 && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

#[inline(always)]
fn turn(a: Point, b: Point, c: Point) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

/// compact-silhouette.ts `polygonMoments` of the first `n` points.
fn polygon_moments(points: Run<Point>, n: usize) -> Moments {
    let (mut area, mut u, mut y) = (0.0, 0.0, 0.0);
    if n == 0 {
        return [0.0; 3];
    }
    let anchor = points.get(0);
    let mut i = 1;
    while i + 1 < n {
        let (a, b) = (points.get(i), points.get(i + 1));
        let triangle = turn(anchor, a, b) / 2.0;
        area += triangle;
        u += (triangle * (anchor[0] + a[0] + b[0])) / 3.0;
        y += (triangle * (anchor[1] + a[1] + b[1])) / 3.0;
        i += 1;
    }
    [area, u, y]
}

#[inline(always)]
fn u_at(edge: Edge, y: f64) -> f64 {
    edge.low[0] + ((y - edge.low[1]) / (edge.high[1] - edge.low[1])) * (edge.high[0] - edge.low[0])
}

/// compact-silhouette.ts `convexHull`, `clip` and `polygonMoments` of a box's `n` projected corners: the full area
/// and the emerged moments. `None` where the scratch runs out or the hull is empty (TypeScript's own failure).
fn hull_moments(
    points: Run<Point>,
    n: usize,
    level: f64,
    scratch: &mut Scratch,
) -> Option<(f64, Moments)> {
    let spare = scratch.take::<Point>(n)?;
    sort(points, spare, n, |a, b| {
        let first = a[0] - b[0];
        (if first != 0.0 { first } else { a[1] - b[1] }) > 0.0
    });
    let hull = scratch.take::<Point>(2 * n)?;
    let mut count = 0;
    for pass in 0..2 {
        let base = count;
        for step in 0..n {
            let point = points.get(if pass == 0 { step } else { n - 1 - step });
            while count - base > 1 && turn(hull.get(count - 2), hull.get(count - 1), point) <= 0.0 {
                count -= 1;
            }
            hull.set(count, point);
            count += 1;
        }
        if count > base {
            count -= 1;
        }
    }
    if count == 0 {
        return None;
    }
    let cut = scratch.take::<Point>(2 * count)?;
    let mut kept = 0;
    let mut from = hull.get(count - 1);
    for index in 0..count {
        let to = hull.get(index);
        if (from[1] >= level) != (to[1] >= level) {
            let fraction = (level - from[1]) / (to[1] - from[1]);
            cut.set(kept, [from[0] + fraction * (to[0] - from[0]), level]);
            kept += 1;
        }
        if to[1] >= level {
            cut.set(kept, to);
            kept += 1;
        }
        from = to;
    }
    Some((polygon_moments(hull, count)[0], polygon_moments(cut, kept)))
}

/// compact-silhouette.ts `unionMoments` of a mesh's projected triangles. `None` where the scratch runs out. The
/// caller has checked every index against the points.
fn union_moments(
    points: Run<Point>,
    indices: *const u32,
    index_count: usize,
    level: f64,
    scratch: &mut Scratch,
) -> Option<(f64, Moments, usize)> {
    let triangles = index_count / 3;
    // Each group's edges (three at most) and how many it has.
    let edges = scratch.take::<Edge>(3 * triangles)?;
    let counts = scratch.take::<u32>(triangles)?;
    let order = scratch.take::<u32>(3 * triangles)?;
    let order_spare = scratch.take::<u32>(3 * triangles)?;
    let intervals = scratch.take::<Interval>(triangles)?;
    let intervals_spare = scratch.take::<Interval>(triangles)?;
    // The heights and their sort's spare share what is left.
    let room = scratch.left::<f64>() / 2;
    if room == 0 {
        return None;
    }
    let heights = scratch.take::<f64>(room)?;
    let heights_spare = scratch.take::<f64>(room)?;
    heights.set(0, level);
    let mut height_count = 1;
    let mut groups = 0;
    for triangle in 0..triangles {
        let corner = |k: usize| points.get(unsafe { *indices.add(3 * triangle + k) } as usize);
        let (p0, p1, p2) = (corner(0), corner(1), corner(2));
        if turn(p0, p1, p2) == 0.0 {
            continue;
        }
        let mut count = 0;
        for (a, b) in [(p0, p1), (p1, p2), (p2, p0)] {
            if a[1] != b[1] {
                edges.set(
                    3 * groups + count,
                    if a[1] < b[1] {
                        Edge { low: a, high: b }
                    } else {
                        Edge { low: b, high: a }
                    },
                );
                count += 1;
            }
            if height_count == room {
                return None;
            }
            heights.set(height_count, a[1]);
            height_count += 1;
        }
        counts.set(groups, count as u32);
        groups += 1;
    }
    // groups.flat(), sorted by the low end's height.
    let mut edge_count = 0;
    for group in 0..groups {
        for k in 0..counts.get(group) as usize {
            order.set(edge_count, (3 * group + k) as u32);
            edge_count += 1;
        }
    }
    sort(order, order_spare, edge_count, |a, b| {
        edges.get(a as usize).low[1] - edges.get(b as usize).low[1] > 0.0
    });
    for i in 0..edge_count {
        let a = edges.get(order.get(i) as usize);
        let mut j = i + 1;
        while j < edge_count {
            let b = edges.get(order.get(j) as usize);
            if !(b.low[1] < a.high[1]) {
                break;
            }
            let low = b.low[1];
            let high = min(a.high[1], b.high[1]);
            let first = u_at(a, low) - b.low[0];
            let last = u_at(a, high) - u_at(b, high);
            if (first < 0.0 && last > 0.0) || (first > 0.0 && last < 0.0) {
                if height_count == room {
                    return None;
                }
                heights.set(height_count, low + (high - low) * (first / (first - last)));
                height_count += 1;
            }
            j += 1;
        }
    }
    sort(heights, heights_spare, height_count, |a, b| a - b > 0.0);
    let mut full_area = 0.0;
    let mut emerged = [0.0; 3];
    for i in 1..height_count {
        let (low, high) = (heights.get(i - 1), heights.get(i));
        let span = high - low;
        let mid = low + span / 2.0;
        if !(low < mid && mid < high) {
            continue;
        }
        let mut found = 0;
        for group in 0..groups {
            let (mut left, mut right) = (u32::MAX, u32::MAX);
            let (mut u, mut end) = (f64::INFINITY, f64::NEG_INFINITY);
            for k in 0..counts.get(group) as usize {
                let index = 3 * group + k;
                let edge = edges.get(index);
                if edge.low[1] > mid || edge.high[1] < mid {
                    continue;
                }
                let x = u_at(edge, mid);
                if x < u {
                    u = x;
                    left = index as u32;
                }
                if x > end {
                    end = x;
                    right = index as u32;
                }
            }
            if left != u32::MAX && right != u32::MAX && u < end {
                intervals.set(
                    found,
                    Interval {
                        left,
                        right,
                        u,
                        end,
                    },
                );
                found += 1;
            }
        }
        sort(intervals, intervals_spare, found, |a, b| {
            let first = a.u - b.u;
            (if first != 0.0 { first } else { a.end - b.end }) > 0.0
        });
        let mut k = 0;
        while k < found {
            let left = edges.get(intervals.get(k).left as usize);
            let mut right = intervals.get(k).right;
            let mut end = intervals.get(k).end;
            while k + 1 < found && intervals.get(k + 1).u <= end {
                k += 1;
                let next = intervals.get(k);
                if next.end > end {
                    right = next.right;
                    end = next.end;
                }
            }
            k += 1;
            let right = edges.get(right as usize);
            let (left_low, right_low) = (u_at(left, low), u_at(right, low));
            let (left_high, right_high) = (u_at(left, high), u_at(right, high));
            // Math.max(0, value)
            let positive = |value: f64| {
                if value > 0.0 || value.is_nan() {
                    value
                } else {
                    0.0
                }
            };
            let (len_low, len_high) = (
                positive(right_low - left_low),
                positive(right_high - left_high),
            );
            let area = (span * (len_low + len_high)) / 2.0;
            full_area += area;
            if low < level {
                continue;
            }
            let (left_mid, right_mid) = (u_at(left, mid), u_at(right, mid));
            emerged[0] += area;
            emerged[1] += (span
                * (len_low * (left_low + right_low)
                    + 4.0 * (right_mid - left_mid) * (left_mid + right_mid)
                    + len_high * (left_high + right_high)))
                / 12.0;
            emerged[2] += area * low + (span * span * (len_low + 2.0 * len_high)) / 6.0;
        }
    }
    Some((full_area, emerged, height_count))
}

/// compact-silhouette.ts `ellipseSegment`.
fn ellipse_segment(axes: V3, frame: &[V3; 3], right: V3, level: f64) -> (f64, Moments) {
    let u = [
        axes[0] * dot(frame[0], right),
        axes[1] * dot(frame[1], right),
        axes[2] * dot(frame[2], right),
    ];
    let y = [
        axes[0] * frame[0][1],
        axes[1] * frame[1][1],
        axes[2] * frame[2][1],
    ];
    let half = hypot(y[0], y[1], y[2]);
    let jacobian = hypot(
        u[1] * y[2] - u[2] * y[1],
        u[2] * y[0] - u[0] * y[2],
        u[0] * y[1] - u[1] * y[0],
    );
    let full_area = PI * jacobian;
    if level >= half {
        return (full_area, [0.0; 3]);
    }
    if level <= -half {
        return (full_area, [full_area, 0.0, 0.0]);
    }
    let cutoff = level / half;
    let radius = sqrt((1.0 - cutoff) * (1.0 + cutoff));
    let angle = atan2(radius, cutoff);
    let angle2 = angle * angle;
    let segment = if angle < 0.01 {
        (2.0 / 3.0) * angle * angle2 * (1.0 + angle2 * (-1.0 / 5.0 + (2.0 / 105.0) * angle2))
    } else {
        angle - cutoff * radius
    };
    let moment = (2.0 / 3.0) * jacobian * radius * radius * radius;
    (
        full_area,
        [
            jacobian * segment,
            (dot(u, y) / half) * moment,
            half * moment,
        ],
    )
}

/// capsule.ts `capsuleSilhouette`.
fn capsule_silhouette(radius: f64, axis_x: f64, axis_y: f64, level: f64) -> (f64, Moments) {
    let half_height = hypot(axis_x, axis_y, 0.0);
    let full_area = PI * radius * radius + 4.0 * radius * half_height;
    let sign = if axis_y < 0.0 { -1.0 } else { 1.0 };
    let rise = if half_height > 0.0 {
        (sign * axis_y) / half_height
    } else {
        1.0
    };
    let along = if half_height > 0.0 {
        (sign * axis_x) / half_height
    } else {
        0.0
    };
    let across = abs(along);
    let [area, axial, radial] =
        clipped_sections(radius, half_height, rise, across, -level, full_area, true);
    // Math.sign
    let signum = if along > 0.0 {
        1.0
    } else if along < 0.0 {
        -1.0
    } else {
        along
    };
    (
        full_area,
        [
            min(full_area, area),
            -along * axial + signum * rise * radial,
            -rise * axial - across * radial,
        ],
    )
}

/// compact-silhouette.ts `projectedAboveWater`, written to the row's cut: its area, its full area and the offset of
/// its centroid. `None` where the scratch runs out or a mesh address is out of the arena.
unsafe fn silhouette(
    row: &mut [f64; WIND_WORDS],
    scratch: &mut Scratch,
    arena_bytes: u64,
) -> Option<()> {
    let direction = [row[46], row[47]];
    let length = hypot(direction[0], direction[1], 0.0);
    let right: V3 = if length > 0.0 {
        [-direction[1] / length, 0.0, direction[0] / length]
    } else {
        [0.0, 0.0, 1.0]
    };
    let level = row[24];
    let frame = [
        [row[11], row[12], row[13]],
        [row[14], row[15], row[16]],
        [row[17], row[18], row[19]],
    ];
    let kind = row[3];
    let (full_area, [area, u, y]) = if kind <= 1.0 {
        let whole =
            |value: f64| value >= 0.0 && value <= 4_294_967_295.0 && value == (value as u32) as f64;
        if !(whole(row[4]) && whole(row[5]) && whole(row[6]) && whole(row[7])) {
            return None;
        }
        let (va, vc, ia, ic) = (row[4] as u64, row[5] as u64, row[6] as u64, row[7] as u64);
        if va == 0
            || va % 8 != 0
            || va + vc * 24 > arena_bytes
            || ia == 0
            || ia % 4 != 0
            || ia + ic * 4 > arena_bytes
        {
            return None;
        }
        let vertices = va as usize as *const f64;
        let indices = ia as usize as *const u32;
        let q = [row[20], row[21], row[22], row[23]];
        let points = scratch.take::<Point>(vc as usize)?;
        for i in 0..vc as usize {
            let p = rotate(&q, unsafe {
                [
                    *vertices.add(3 * i),
                    *vertices.add(3 * i + 1),
                    *vertices.add(3 * i + 2),
                ]
            });
            points.set(i, [dot(p, right), dot(p, [0.0, 1.0, 0.0])]);
        }
        if kind == 1.0 {
            let (full, emerged) = hull_moments(points, vc as usize, level, scratch)?;
            (full, emerged)
        } else {
            for k in 0..ic as usize {
                if u64::from(unsafe { *indices.add(k) }) >= vc {
                    return None;
                }
            }
            let (full, emerged, heights) =
                union_moments(points, indices, ic as usize, level, scratch)?;
            row[61] += heights as f64;
            (full, emerged)
        }
    } else if kind == 2.0 {
        capsule_silhouette(
            row[44],
            row[45] * dot(frame[1], right),
            row[45] * frame[1][1],
            level,
        )
    } else {
        ellipse_segment([row[8], row[9], row[10]], &frame, right, level)
    };
    row[48] = area;
    row[49] = full_area;
    if area > 0.0 {
        row[50] = (right[0] * u) / area;
        row[51] = y / area;
        row[52] = (right[2] * u) / area;
    } else {
        row[50] = 0.0;
        row[51] = 0.0;
        row[52] = 0.0;
    }
    Some(())
}

/// One round of one body's windage (compact-drag.ts `compactWindLoad`). The row, f64 words:
/// 0 state (`OPEN`, `SAMPLE`, `LOADED`, `CALM`, `LEFT`); 1 the silhouette's turn (0 to 3); 2 silhouettes taken;
/// 3 kind (0 mesh, 1 box mesh, 2 capsule, 3 ellipsoid); 4-7 a mesh's vertices address and count, indices address and
/// count; 8-10 semi-axes; 11-19 the principal axes in world axes; 20-23 rotation; 24 the water's level from the
/// centre; 25-27 velocity; 28-30 angular velocity; 31-33 the centre from the centre of mass; 34 the given windage
/// (NaN: follow the Reynolds number); 35 sphere; 36 diameter; 37-39 projected areas; 40 surface area; 41 equivalent
/// area; 42 sphericity; 43 pressure coefficient; 44-45 a capsule's radius and half height; 46-47 the relative
/// wind's direction, x and z; 48-49 the silhouette's emerged and full areas; 50-52 its centroid's offset; 53-55 the
/// air's velocity there; 56 its density; 57 its temperature; 58-59 the force, x and z; 60 box; 61 the heights a
/// mesh's silhouettes were cut at (the work of the union of its triangles).
pub unsafe fn wind_row(
    row: &mut [f64; WIND_WORDS],
    scratch: usize,
    scratch_bytes: usize,
    arena_bytes: u64,
) {
    if row[0] == SAMPLE {
        let density = row[56];
        if density == 0.0 {
            row[0] = CALM;
            return;
        }
        let (rx, ry, rz) = (row[31] + row[50], row[32] + row[51], row[33] + row[52]);
        let x = row[53] - (row[25] + row[29] * rz - row[30] * ry);
        let z = row[55] - (row[27] + row[28] * ry - row[29] * rx);
        let speed = hypot(x, z, 0.0);
        if speed == 0.0 {
            row[0] = CALM;
            return;
        }
        let prior = hypot(row[46], row[47], 0.0);
        let transverse = if prior > 0.0 {
            abs((row[46] * z - row[47] * x) / (prior * speed))
        } else {
            abs(z / speed)
        };
        if transverse <= 1e-8 || row[1] == 3.0 {
            let temperature = row[57];
            if !(temperature.is_finite() && temperature > 0.0) {
                row[0] = LEFT;
                return;
            }
            // US Standard Atmosphere (1976), eq. 51, Sutherland dynamic viscosity divided by density.
            let viscosity =
                (1.458e-6 * temperature * sqrt(temperature)) / ((temperature + 110.4) * density);
            let along = |first: f64, third: f64| (x * first + z * third) / speed;
            let local = [
                along(row[11], row[13]),
                along(row[14], row[16]),
                along(row[17], row[19]),
            ];
            let g = Geometry {
                sphere: row[35] == 1.0,
                cuboid: row[60] == 1.0,
                diameter: row[36],
                areas: [row[37], row[38], row[39]],
                surface_area: row[40],
                equivalent_area: row[41],
                sphericity: row[42],
                pressure_coefficient: row[43],
                spin_resistance: [0.0; 3],
                spin_radius_squared: [0.0; 3],
            };
            // Math.max(0, 1 - d d)
            let lee = |d: f64| {
                let inside = 1.0 - d * d;
                sqrt(if inside > 0.0 || inside.is_nan() {
                    inside
                } else {
                    0.0
                })
            };
            let longitudinal = if g.cuboid {
                (2.0 / PI)
                    * (g.areas[0] * lee(local[0])
                        + g.areas[1] * lee(local[1])
                        + g.areas[2] * lee(local[2]))
            } else {
                g.surface_area / 4.0
            };
            let Some(area) = drag_area(&g, speed, viscosity, row[49], row[34], longitudinal) else {
                row[0] = LEFT;
                return;
            };
            let factor = 0.5 * density * area * (row[48] / row[49]) * speed;
            row[58] = factor * x;
            row[59] = factor * z;
            row[0] = LOADED;
            return;
        }
        row[46] = x;
        row[47] = z;
        row[1] += 1.0;
        row[0] = OPEN;
    }
    if row[0] != OPEN {
        return;
    }
    let mut scratch = Scratch {
        at: scratch,
        end: scratch + scratch_bytes,
    };
    if unsafe { silhouette(row, &mut scratch, arena_bytes) }.is_none() {
        row[0] = LEFT;
        return;
    }
    row[2] += 1.0;
    row[0] = if row[48] == 0.0 { CALM } else { SAMPLE };
}
