//! SEA-12 hydrostatics of many bodies: the displaced volume and its moments of a closed mesh under a horizontal water
//! plane, of an ellipsoid and of a capsule. Each row is one body and rows are independent, so any split of the rows
//! over threads gives the same bits. Every operation is in the order of the TypeScript path it replaces
//! (seakeeping/wetted.ts `wettedLoads` with a level sea, loads/buoyancy.ts `ellipsoidHydrostatics`, loads/capsule.ts
//! `capsuleHydrostatics`): no fused multiply-add, no reassociation, and `f64::sqrt` is the correctly rounded
//! `Math.sqrt`. Constants are immediates: the module has no data segment.

use core::arch::wasm32::{f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sub};

/// f64 words of an input row: the kind, then the kind's own words (see `hydrostatics_row`).
pub const HYDRO_INPUT_WORDS: usize = 16;
/// f64 words of an output row.
pub const HYDRO_OUTPUT_WORDS: usize = 8;

const PI: f64 = 3.141592653589793;

type V3 = [f64; 3];

/// `Math.sqrt`: one correctly rounded instruction on wasm32 (no libm in this crate).
#[inline(always)]
pub(crate) fn sqrt(x: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane as lane, f64x2_sqrt};
    lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}

#[inline(always)]
pub(crate) fn abs(x: f64) -> f64 {
    if x < 0.0 {
        -x
    } else if x == 0.0 {
        0.0
    } else {
        x
    }
}

/// wetted.ts `rotate`: v + w t + q x t with t = 2 q x v. The three t's and the three sums run two lanes at a time.
#[inline]
pub(crate) fn rotate(q: &[f64; 4], v: V3) -> V3 {
    let (x, y, z, w) = (q[0], q[1], q[2], q[3]);
    let left = f64x2_mul(f64x2(y, z), f64x2(v[2], v[0]));
    let right = f64x2_mul(f64x2(z, x), f64x2(v[1], v[2]));
    let pair = f64x2_mul(f64x2_splat(2.0), f64x2_sub(left, right));
    let tx = f64x2_extract_lane::<0>(pair);
    let ty = f64x2_extract_lane::<1>(pair);
    let tz = 2.0 * (x * v[1] - y * v[0]);
    let cross = f64x2_sub(
        f64x2_mul(f64x2(y, z), f64x2(tz, tx)),
        f64x2_mul(f64x2(z, x), f64x2(ty, tz)),
    );
    let sum = f64x2_add(
        f64x2_add(f64x2(v[0], v[1]), f64x2_mul(f64x2_splat(w), f64x2(tx, ty))),
        cross,
    );
    [
        f64x2_extract_lane::<0>(sum),
        f64x2_extract_lane::<1>(sum),
        v[2] + w * tz + (x * ty - y * tx),
    ]
}

struct Wrench {
    force: V3,
    torque: V3,
    area: f64,
}

/// One Dunavant point of `integrate`: the pressure of the level sea at the point, pushed into the hull.
#[inline(always)]
fn point(
    out: &mut Wrench,
    p: &[V3; 3],
    n: V3,
    about: V3,
    depth: f64,
    u: f64,
    v: f64,
    w: f64,
    weight: f64,
) {
    let x = u * p[0][0] + v * p[1][0] + w * p[2][0];
    let y = u * p[0][1] + v * p[1][1] + w * p[2][1];
    let z = u * p[0][2] + v * p[1][2] + w * p[2][2];
    let below = depth - y;
    let pressure = if below > 0.0 { below } else { 0.0 };
    let k = (-weight * pressure) / 2.0;
    let (fx, fy, fz) = (k * n[0], k * n[1], k * n[2]);
    let (rx, ry, rz) = (x - about[0], y - about[1], z - about[2]);
    out.force[0] += fx;
    out.force[1] += fy;
    out.force[2] += fz;
    out.torque[0] += ry * fz - rz * fy;
    out.torque[1] += rz * fx - rx * fz;
    out.torque[2] += rx * fy - ry * fx;
}

/// wetted.ts `integrate`: Dunavant's degree-four rule over one wet piece.
fn integrate(out: &mut Wrench, p: [V3; 3], about: V3, depth: f64) {
    let e1 = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]];
    let e2 = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]];
    let n = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
    ];
    let length = sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    if !(length > 0.0) {
        return;
    }
    out.area += length / 2.0;
    const A1: f64 = 0.445948490915965;
    const B1: f64 = 0.10810301816807;
    const W1: f64 = 0.223381589678011;
    const A2: f64 = 0.091576213509771;
    const B2: f64 = 0.816847572980459;
    const W2: f64 = 0.109951743655322;
    point(out, &p, n, about, depth, B1, A1, A1, W1);
    point(out, &p, n, about, depth, A1, B1, A1, W1);
    point(out, &p, n, about, depth, A1, A1, B1, W1);
    point(out, &p, n, about, depth, B2, A2, A2, W2);
    point(out, &p, n, about, depth, A2, B2, A2, W2);
    point(out, &p, n, about, depth, A2, A2, B2, W2);
}

/// wetted.ts `cut`: where the level crosses the edge from wet `a` (ha < 0) to dry `b` (hb >= 0), the linear guess
/// and its two secant steps.
fn cut(a: V3, ha: f64, b: V3, hb: f64, depth: f64) -> V3 {
    let (mut lo, mut flo, mut hi, mut fhi) = (0.0, ha, 1.0, hb);
    let mut s = ha / (ha - hb);
    for _ in 0..2 {
        let y = a[1] + s * (b[1] - a[1]);
        let f = y - depth;
        if f < 0.0 {
            lo = s;
            flo = f;
        } else {
            hi = s;
            fhi = f;
        }
        if !(fhi - flo > 0.0) {
            break;
        }
        s = lo - (flo * (hi - lo)) / (fhi - flo);
    }
    [
        a[0] + s * (b[0] - a[0]),
        a[1] + s * (b[1] - a[1]),
        a[2] + s * (b[2] - a[2]),
    ]
}

/// The unit-weight hydrostatic wrench of a closed mesh turned by `q` about its origin under the level y = depth,
/// about `about`: buoyancy.ts `meshHydrostatics`. Returns the triangles read, or `None` for an index out of range.
unsafe fn mesh(
    vertices: *const f64,
    vertex_count: usize,
    indices: *const u32,
    index_count: usize,
    q: &[f64; 4],
    depth: f64,
    about: V3,
    out: &mut Wrench,
) -> Option<()> {
    let corner = |index: u32| -> Option<V3> {
        let i = index as usize;
        if i >= vertex_count {
            return None;
        }
        let v = unsafe {
            [
                *vertices.add(3 * i),
                *vertices.add(3 * i + 1),
                *vertices.add(3 * i + 2),
            ]
        };
        let r = rotate(q, v);
        // The pose's position is the origin: the TypeScript adds its zeros.
        Some([r[0] + 0.0, r[1] + 0.0, r[2] + 0.0])
    };
    let mut k = 0;
    while k + 2 < index_count {
        let p = unsafe {
            [
                corner(*indices.add(k))?,
                corner(*indices.add(k + 1))?,
                corner(*indices.add(k + 2))?,
            ]
        };
        k += 3;
        let h = [p[0][1] - depth, p[1][1] - depth, p[2][1] - depth];
        let wet = (h[0] < 0.0) as u32 + (h[1] < 0.0) as u32 + (h[2] < 0.0) as u32;
        if wet == 0 {
            continue;
        }
        if wet == 3 {
            integrate(out, p, about, depth);
            continue;
        }
        // The odd corner out comes first, the order round the triangle kept.
        let mut first = 0;
        for c in 0..3 {
            if (h[c] < 0.0) == (wet == 1) {
                first = c;
            }
        }
        let (a, b, c) = (p[first], p[(first + 1) % 3], p[(first + 2) % 3]);
        let (ha, hb, hc) = (h[first], h[(first + 1) % 3], h[(first + 2) % 3]);
        if wet == 1 {
            let ab = cut(a, ha, b, hb, depth);
            let ac = cut(a, ha, c, hc, depth);
            integrate(out, [a, ab, ac], about, depth);
        } else {
            let ab = cut(b, hb, a, ha, depth);
            let ca = cut(c, hc, a, ha, depth);
            integrate(out, [ab, b, c], about, depth);
            integrate(out, [ab, c, ca], about, depth);
        }
    }
    Some(())
}

/// buoyancy.ts `ellipsoidHydrostatics`: the displaced share and the centroid's offset of an ellipsoid of half axes
/// `axes` along the rows of `frame`, cut by the level `depth` over its centre; `half` is its half-height.
fn ellipsoid(axes: V3, frame: &[V3; 3], half: f64, depth: f64) -> [f64; 4] {
    if depth <= -half {
        return [0.0; 4];
    }
    if depth >= half {
        return [1.0, 0.0, 0.0, 0.0];
    }
    let cap = 1.0 + depth / half;
    let dry = 2.0 - cap;
    let unit = (-3.0 * dry * dry) / (4.0 * (3.0 - cap));
    let mut offset = [0.0; 3];
    for axis in 0..3 {
        let row = frame[axis];
        let projection = (axes[axis] * row[1]) / half;
        let component = unit * projection * axes[axis];
        offset[0] += component * row[0];
        offset[1] += component * row[1];
        offset[2] += component * row[2];
    }
    [
        (cap * cap * (3.0 - cap)) / 4.0,
        offset[0],
        offset[1],
        offset[2],
    ]
}

/// space/angles.ts `atan2`.
pub(crate) fn atan2(y: f64, x: f64) -> f64 {
    let (ay, ax) = (abs(y), abs(x));
    if ax == 0.0 && ay == 0.0 {
        return 0.0;
    }
    let steep = ay > ax;
    let ratio = if steep { ax / ay } else { ay / ax };
    let h = ratio / (1.0 + sqrt(1.0 + ratio * ratio));
    let h2 = h * h;
    let mut p = 0.0;
    let mut n = 19i32;
    while n >= 0 {
        let sign = if n % 2 == 0 { 1.0 } else { -1.0 };
        p = sign / (2 * n + 1) as f64 + h2 * p;
        n -= 1;
    }
    let a = 2.0 * h * p;
    let first = if steep { PI / 2.0 - a } else { a };
    let angle = if x < 0.0 { PI - first } else { first };
    if y < 0.0 { -angle } else { angle }
}

/// capsule.ts `diskBelow`.
fn disk_below(cutoff: f64, chord: f64) -> f64 {
    let angle = atan2(chord, -cutoff);
    let square = angle * angle;
    if angle < 0.01 {
        (2.0 / 3.0) * angle * square * (1.0 + square * (-1.0 / 5.0 + (2.0 / 105.0) * square))
    } else {
        angle + cutoff * chord
    }
}

/// One piece of a capsule's section between two tangencies: capsule.ts `partial`'s captured values.
struct Piece {
    start: f64,
    width: f64,
    rounded: bool,
    planar: bool,
    radius: f64,
    centre_depth: f64,
    rise: f64,
    scale: f64,
    across: f64,
    centre: f64,
}

impl Piece {
    fn sample(&self, u: f64, weight: f64, moments: &mut V3) {
        let t = self.start + self.width * u * u * (3.0 - 2.0 * u);
        let disk_radius = if self.rounded {
            let inside = (1.0 - t) * (1.0 + t);
            // Math.max(0, inside)
            self.radius * sqrt(if inside > 0.0 { inside } else { 0.0 })
        } else {
            self.radius
        };
        let plane = self.centre_depth - self.rise * self.scale * t;
        let section_weight = 6.0 * weight * self.scale * self.width * u * (1.0 - u) * disk_radius;
        let disk_support = self.across * disk_radius;
        if plane <= -disk_support {
            return;
        }
        let axial = self.centre + self.scale * t;
        if plane >= disk_support {
            let measure = section_weight * (if self.planar { 2.0 } else { PI * disk_radius });
            moments[0] += measure;
            moments[1] += measure * axial;
            return;
        }
        let cutoff = plane / disk_support;
        let chord_squared = (1.0 - cutoff) * (1.0 + cutoff);
        if self.planar {
            let area = section_weight * (1.0 + cutoff);
            moments[0] += area;
            moments[1] += area * axial;
            moments[2] -= (section_weight * disk_radius * chord_squared) / 2.0;
            return;
        }
        let chord = sqrt(chord_squared);
        let disk_weight = section_weight * disk_radius;
        let volume = disk_weight * disk_below(cutoff, chord);
        moments[0] += volume;
        moments[1] += volume * axial;
        moments[2] -= (2.0 / 3.0) * disk_weight * disk_radius * chord_squared * chord;
    }

    /// capsule.ts `integrate`: the 16-point Gauss rule, NIST DLMF 3.5(v).
    fn gauss(&self, lo: f64, hi: f64) -> V3 {
        let mid = (lo + hi) / 2.0;
        let half = (hi - lo) / 2.0;
        let mut integral = [0.0; 3];
        let mut pair = |node: f64, weight: f64| {
            self.sample(mid - half * node, half * weight, &mut integral);
            self.sample(mid + half * node, half * weight, &mut integral);
        };
        pair(0.09501250983763744, 0.1894506104550685);
        pair(0.2816035507792589, 0.1826034150449236);
        pair(0.4580167776572274, 0.1691565193950025);
        pair(0.6178762444026438, 0.1495959888165767);
        pair(0.755404408355003, 0.1246289712555339);
        pair(0.8656312023878318, 0.0951585116824928);
        pair(0.9445750230732326, 0.06225352393864789);
        pair(0.9894009349916499, 0.02715245941175409);
        integral
    }

    /// capsule.ts `integratePartial`: halve until the halves agree, eight levels at most.
    fn adaptive(
        &self,
        lo: f64,
        hi: f64,
        coarse: V3,
        tolerance: f64,
        length: f64,
        radius: f64,
        remaining: u32,
    ) -> V3 {
        let mid = (lo + hi) / 2.0;
        let left = self.gauss(lo, mid);
        let right = self.gauss(mid, hi);
        let fine = [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
        if remaining == 0
            || (abs(fine[0] - coarse[0]) <= tolerance
                && abs(fine[1] - coarse[1]) <= tolerance * length
                && abs(fine[2] - coarse[2]) <= tolerance * radius)
        {
            return fine;
        }
        let first = self.adaptive(
            lo,
            mid,
            left,
            tolerance / 2.0,
            length,
            radius,
            remaining - 1,
        );
        let second = self.adaptive(
            mid,
            hi,
            right,
            tolerance / 2.0,
            length,
            radius,
            remaining - 1,
        );
        [
            first[0] + second[0],
            first[1] + second[1],
            first[2] + second[2],
        ]
    }
}

/// capsule.ts `clippedSections`: the measure, axial and radial moments of the solid's disk sections, or (`planar`)
/// of the line sections of its stadium projection.
pub(crate) fn clipped_sections(
    radius: f64,
    half_height: f64,
    rise: f64,
    across: f64,
    depth: f64,
    full: f64,
    planar: bool,
) -> V3 {
    let extent = radius + half_height * rise;
    if depth <= -extent {
        return [0.0; 3];
    }
    if depth >= extent {
        return [full, 0.0, 0.0];
    }
    let mut result = [0.0; 3];
    let mut section = |centre: f64, scale: f64, lo: f64, hi: f64, rounded: bool| {
        if scale == 0.0 {
            return;
        }
        let centre_depth = depth - rise * centre;
        // The ends and up to two tangencies inside them, in rising order (Array.prototype.sort is stable).
        let mut events = [lo, hi, 0.0, 0.0];
        let mut count = 2;
        let mut split = |t: f64| {
            if t > lo && t < hi {
                events[count] = t;
                count += 1;
            }
        };
        if rounded {
            let normalized = centre_depth / radius;
            if abs(normalized) < 1.0 {
                let mean = rise * normalized;
                let span = across * sqrt((1.0 - normalized) * (1.0 + normalized));
                split(mean - span);
                split(mean + span);
            }
        } else if rise > 0.0 {
            split((centre_depth - across * radius) / rise / scale);
            split((centre_depth + across * radius) / rise / scale);
        }
        for i in 1..count {
            let mut j = i;
            while j > 0 && events[j - 1] > events[j] {
                events.swap(j - 1, j);
                j -= 1;
            }
        }
        for i in 1..count {
            let start = events[i - 1];
            let end = events[i];
            let width = end - start;
            if width == 0.0 {
                continue;
            }
            let middle = (start + end) / 2.0;
            let ring = if rounded {
                sqrt((1.0 - middle) * (1.0 + middle))
            } else {
                1.0
            };
            let height = centre_depth - rise * scale * middle;
            let support = across * radius * ring;
            if height <= -support {
                continue;
            }
            if height >= support && (!planar || !rounded) {
                let factor = (if planar {
                    2.0 * radius
                } else {
                    PI * radius * radius
                }) * scale
                    * width;
                let variance = (width * width) / 12.0;
                let volume = if rounded {
                    factor * ((1.0 - middle) * (1.0 + middle) - variance)
                } else {
                    factor
                };
                result[0] += volume;
                result[1] += (centre + scale * middle) * volume
                    - (if rounded {
                        2.0 * middle * variance * scale * factor
                    } else {
                        0.0
                    });
                continue;
            }
            let piece = Piece {
                start,
                width,
                rounded,
                planar,
                radius,
                centre_depth,
                rise,
                scale,
                across,
                centre,
            };
            let coarse = piece.gauss(0.0, 1.0);
            let a = coarse[0] * 2e-12;
            let b = full * 1e-14;
            let tolerance = if a > b { a } else { b };
            let integral =
                piece.adaptive(0.0, 1.0, coarse, tolerance, half_height + radius, radius, 8);
            result[0] += integral[0];
            result[1] += integral[1];
            result[2] += integral[2];
        }
    };
    section(-half_height, radius, -1.0, 0.0, true);
    section(0.0, half_height, -1.0, 1.0, false);
    section(half_height, radius, 0.0, 1.0, true);
    result
}

/// capsule.ts `capsuleHydrostatics`: the submerged volume and its centroid's offset.
fn capsule(radius: f64, half_height: f64, axis: V3, depth: f64, full: f64) -> [f64; 4] {
    let sign = if axis[1] < 0.0 { -1.0 } else { 1.0 };
    let up = abs(axis[1]);
    let rise = if up > 1.0 { 1.0 } else { up };
    let across = sqrt(axis[0] * axis[0] + axis[2] * axis[2] + 0.0 * 0.0);
    let [volume, axial_moment, radial_moment] =
        clipped_sections(radius, half_height, rise, across, depth, full, false);
    let mut offset = [0.0; 3];
    if volume > 0.0 {
        let axial = axial_moment / volume;
        let radial = radial_moment / volume;
        let radial_up = radial * rise;
        offset[0] = axial * sign * axis[0]
            - (if across > 0.0 {
                radial_up * ((sign * axis[0]) / across)
            } else {
                0.0
            });
        offset[1] = axial * rise + radial * across;
        offset[2] = axial * sign * axis[2]
            - (if across > 0.0 {
                radial_up * ((sign * axis[2]) / across)
            } else {
                0.0
            });
    }
    [
        if full < volume { full } else { volume },
        offset[0],
        offset[1],
        offset[2],
    ]
}

/// One row. Input words by kind (word 0):
/// 0 mesh: vertices address, vertex count, indices address (u32 each), index count, rotation xyzw, depth, about xyz;
///   output force xyz, torque xyz, wet area.
/// 1 ellipsoid: half axes xyz, frame rows (9), half-height, depth; output share, offset xyz.
/// 2 capsule: radius, half height, axis xyz, depth, full volume; output volume, offset xyz.
/// Returns `false` for an unknown kind, an address outside the arena or an index outside its vertices.
pub unsafe fn hydrostatics_row(
    input: &[f64; HYDRO_INPUT_WORDS],
    output: &mut [f64; HYDRO_OUTPUT_WORDS],
    arena_bytes: u64,
) -> bool {
    let kind = input[0];
    if kind == 0.0 {
        let (vertices, vertex_count, indices, index_count) =
            (input[1], input[2], input[3], input[4]);
        let whole =
            |value: f64| value >= 0.0 && value <= 4_294_967_295.0 && value == (value as u32) as f64;
        if !(whole(vertices) && whole(vertex_count) && whole(indices) && whole(index_count)) {
            return false;
        }
        let (va, vc, ia, ic) = (
            vertices as u64,
            vertex_count as u64,
            indices as u64,
            index_count as u64,
        );
        if va == 0
            || va % 8 != 0
            || va + vc * 24 > arena_bytes
            || ia == 0
            || ia % 4 != 0
            || ia + ic * 4 > arena_bytes
        {
            return false;
        }
        let mut wrench = Wrench {
            force: [0.0; 3],
            torque: [0.0; 3],
            area: 0.0,
        };
        let q = [input[5], input[6], input[7], input[8]];
        let done = unsafe {
            mesh(
                va as usize as *const f64,
                vc as usize,
                ia as usize as *const u32,
                ic as usize,
                &q,
                input[9],
                [input[10], input[11], input[12]],
                &mut wrench,
            )
        };
        if done.is_none() {
            return false;
        }
        *output = [
            wrench.force[0],
            wrench.force[1],
            wrench.force[2],
            wrench.torque[0],
            wrench.torque[1],
            wrench.torque[2],
            wrench.area,
            0.0,
        ];
        return true;
    }
    if kind == 1.0 {
        let frame = [
            [input[4], input[5], input[6]],
            [input[7], input[8], input[9]],
            [input[10], input[11], input[12]],
        ];
        let [share, x, y, z] =
            ellipsoid([input[1], input[2], input[3]], &frame, input[13], input[14]);
        *output = [share, x, y, z, 0.0, 0.0, 0.0, 0.0];
        return true;
    }
    if kind == 2.0 {
        let [volume, x, y, z] = capsule(
            input[1],
            input[2],
            [input[3], input[4], input[5]],
            input[6],
            input[7],
        );
        *output = [volume, x, y, z, 0.0, 0.0, 0.0, 0.0];
        return true;
    }
    false
}
