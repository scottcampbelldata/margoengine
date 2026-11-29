#![no_std]
#![cfg(target_arch = "wasm32")]
//! Fragment flight for the explosive source (FIRE-05): every fragment and shot in one call, under gravity and quadratic air
//! drag that rises with Mach number, landing where its path over the step first goes below a flat ground or the terrain
//! bed (swept, so a thin ridge stops it). The TypeScript twin in `explosive/flight.ts` does the same operations in the
//! same order, so the two give the same bits.

use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_floor, f64x2_mul, f64x2_splat, f64x2_sqrt,
};

/// The IEEE square root and floor (wasm's f64x2 forms, lane 0), as Math.sqrt and Math.floor round.
fn sqrt(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}
fn floor(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_floor(f64x2_splat(x)))
}

#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const WORDS: usize = 8;
/// Words of a fragment's first ground contact: time, x, y, z, kinetic energy (a negative time before it lands).
const LANDING_WORDS: usize = 5;
const WAITING: f64 = 0.0;
const FLYING: f64 = 1.0;
const LANDED: f64 = 2.0;
/// Words of a fragment's drag row (k0, a, b) and the drag-rise table's entries (explosive/drag.ts).
const DRAG_WORDS: usize = 3;
const MACH_ENTRIES: f64 = 257.0;

/// The bed's elevation at (x, z) on the triangles the physics kernel cuts its grid into (BedSurface.sample), the grid
/// clamped so the bed continues at its border's elevation. Not inlined: the sweep calls it in three places.
#[inline(never)]
unsafe fn bed_height(
    bed: *const f32,
    columns: usize,
    rows: usize,
    width: f64,
    depth: f64,
    cx: f64,
    cz: f64,
    x: f64,
    z: f64,
) -> f64 {
    let cf = columns as f64;
    let rf = rows as f64;
    let u = f64::min(cf, f64::max(0.0, ((x - cx) / width + 0.5) * cf));
    let v = f64::min(rf, f64::max(0.0, ((z - cz) / depth + 0.5) * rf));
    let c = f64::min(cf - 1.0, floor(u));
    let r = f64::min(rf - 1.0, floor(v));
    let s = u - c;
    let t = v - r;
    let ci = c as usize;
    let ri = r as usize;
    let stride = rows + 1;
    unsafe {
        let a = *bed.add(ri + stride * ci) as f64;
        let b = *bed.add(ri + 1 + stride * ci) as f64;
        let d = *bed.add(ri + stride * (ci + 1)) as f64;
        let e = *bed.add(ri + 1 + stride * (ci + 1)) as f64;
        if s + t <= 1.0 {
            a + s * (d - a) + t * (b - a)
        } else {
            e + (1.0 - s) * (b - e) + (1.0 - t) * (d - e)
        }
    }
}

/// Rock's rebound (explosive/flight.ts `BOUNCE`, Wang et al. 2018): Rn = k / (sin a + s0), Rt = c + d sin a, and the
/// rebound height below which the fragment comes to rest.
const BOUNCE_K: f64 = 0.3893;
const BOUNCE_S0: f64 = 0.115;
const BOUNCE_C: f64 = 0.4789;
const BOUNCE_D: f64 = 0.4803;
const BOUNCE_REST: f64 = 0.01;
const BOUNCE_SOIL: f64 = 0.315;
const BOUNCE_SOIL_T: f64 = 0.712;

/// The bed's upward unit normal at (x, z) on the triangle `bed_height` samples there, flat beyond the grid (`bedNormal`).
#[inline(never)]
unsafe fn bed_normal(
    bed: *const f32,
    columns: usize,
    rows: usize,
    width: f64,
    depth: f64,
    cx: f64,
    cz: f64,
    x: f64,
    z: f64,
) -> (f64, f64, f64) {
    let cf = columns as f64;
    let rf = rows as f64;
    let ru = ((x - cx) / width + 0.5) * cf;
    let rv = ((z - cz) / depth + 0.5) * rf;
    let u = f64::min(cf, f64::max(0.0, ru));
    let v = f64::min(rf, f64::max(0.0, rv));
    let c = f64::min(cf - 1.0, floor(u));
    let r = f64::min(rf - 1.0, floor(v));
    let s = u - c;
    let t = v - r;
    let ci = c as usize;
    let ri = r as usize;
    let stride = rows + 1;
    unsafe {
        let a = *bed.add(ri + stride * ci) as f64;
        let b = *bed.add(ri + 1 + stride * ci) as f64;
        let d = *bed.add(ri + stride * (ci + 1)) as f64;
        let e = *bed.add(ri + 1 + stride * (ci + 1)) as f64;
        let mut du = if s + t <= 1.0 { d - a } else { e - b };
        let mut dv = if s + t <= 1.0 { b - a } else { e - d };
        if ru < 0.0 || ru > cf {
            du = 0.0;
        }
        if rv < 0.0 || rv > rf {
            dv = 0.0;
        }
        let hx = (du * cf) / width;
        let hz = (dv * rf) / depth;
        let n = sqrt(hx * hx + 1.0 + hz * hz);
        (-hx / n, 1.0 / n, -hz / n)
    }
}

/// Bed geometry for the sweep and the height lookup.
struct Bed {
    bed: *const f32,
    columns: usize,
    rows: usize,
    width: f64,
    depth: f64,
    cx: f64,
    cz: f64,
}

impl Bed {
    unsafe fn height(&self, x: f64, z: f64) -> f64 {
        unsafe { bed_height(self.bed, self.columns, self.rows, self.width, self.depth, self.cx, self.cz, x, z) }
    }
}

/// The first grid line k from lo to hi that p0 + t dp crosses for t > 0 (dp not 0), or a k past the range.
fn first_line(p0: f64, dp: f64, lo: f64, hi: f64) -> f64 {
    if dp > 0.0 { f64::max(lo, floor(p0) + 1.0) } else { f64::min(hi, -floor(-p0) - 1.0) }
}

/// Where along the path the line k is crossed; infinity once k leaves lo to hi or dp is 0.
fn line_at(k: f64, p0: f64, dp: f64, lo: f64, hi: f64) -> f64 {
    if dp == 0.0 || k < lo || k > hi { f64::INFINITY } else { (k - p0) / dp }
}

/// The first point along the path, as a share from 0 to 1, where it goes from on or above the bed to below it; 1 when it
/// starts and ends below without coming up; -1 when it does not go below (`sweepBed` in flight.ts).
unsafe fn sweep_bed(b: &Bed, x0: f64, y0: f64, z0: f64, x1: f64, y1: f64, z1: f64) -> f64 {
    let cf = b.columns as f64;
    let rf = b.rows as f64;
    let u0 = ((x0 - b.cx) / b.width + 0.5) * cf;
    let u1 = ((x1 - b.cx) / b.width + 0.5) * cf;
    let v0 = ((z0 - b.cz) / b.depth + 0.5) * rf;
    let v1 = ((z1 - b.cz) / b.depth + 0.5) * rf;
    let du = u1 - u0;
    let dv = v1 - v0;
    let w0 = u0 + v0;
    let dw = du + dv;
    let diagonals = cf + rf;
    let su = if du > 0.0 { 1.0 } else { -1.0 };
    let sv = if dv > 0.0 { 1.0 } else { -1.0 };
    let sw = if dw > 0.0 { 1.0 } else { -1.0 };
    let mut ku = first_line(u0, du, 0.0, cf);
    let mut kv = first_line(v0, dv, 0.0, rf);
    let mut kw = first_line(w0, dw, 0.0, diagonals);
    let mut tu = line_at(ku, u0, du, 0.0, cf);
    let mut tv = line_at(kv, v0, dv, 0.0, rf);
    let mut tw = line_at(kw, w0, dw, 0.0, diagonals);
    let mut ta = 0.0;
    let mut fa = y0 - unsafe { b.height(x0, z0) };
    loop {
        let tb = f64::min(1.0, f64::min(tu, f64::min(tv, tw)));
        let fb = y0 + tb * (y1 - y0) - unsafe { b.height(x0 + tb * (x1 - x0), z0 + tb * (z1 - z0)) };
        if fb < 0.0 && fa >= 0.0 {
            return ta + (tb - ta) * (fa / (fa - fb));
        }
        if !(tb < 1.0) {
            return if fb < 0.0 { 1.0 } else { -1.0 };
        }
        if tu == tb {
            ku += su;
            tu = line_at(ku, u0, du, 0.0, cf);
        }
        if tv == tb {
            kv += sv;
            tv = line_at(kv, v0, dv, 0.0, rf);
        }
        if tw == tb {
            kw += sw;
            tw = line_at(kw, w0, dw, 0.0, diagonals);
        }
        ta = tb;
        fa = fb;
    }
}

/// The drag rise at speed s: 1 + a (sphere's rise - 1) + b (cube's rise - sphere's), read from the table (`machDragRise`).
unsafe fn mach_rise(table: *const f64, s: f64, scale: f64, a: f64, b: f64) -> f64 {
    let q = f64::min(s * scale, MACH_ENTRIES - 1.0);
    let j = f64::min(MACH_ENTRIES - 2.0, floor(q));
    let w = q - j;
    let i = 2 * (j as usize);
    unsafe {
        let rs = *table.add(i) + w * (*table.add(i + 2) - *table.add(i));
        let rc = *table.add(i + 1) + w * (*table.add(i + 3) - *table.add(i + 1));
        1.0 + a * (rs - 1.0) + b * (rc - rs)
    }
}

/// Steps `count` fragment rows (x, y, z, vx, vy, vz, mass, state) by `dt` to world time `end`: a waiting fragment whose
/// `launch` time is before `end` starts flying; a flying one loses speed s to s / (1 + k s dt) along its velocity, k its
/// drag row's k0 times the drag rise at its Mach number (`mach` the table, `scale` its steps per m/s), gains gravity,
/// moves, and lands where its path first goes below the ground (`bed` null: the height `ground`) or the bed, whose highest
/// vertex is `top`. Writes the fragments still flying and the fragment steps taken to `counts`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fly(
    fragments: *mut f64,
    drag: *const f64,
    launch: *const f64,
    count: usize,
    dt: f64,
    end: f64,
    gx: f64,
    gy: f64,
    gz: f64,
    ground: f64,
    bed: *const f32,
    columns: usize,
    rows: usize,
    width: f64,
    depth: f64,
    cx: f64,
    cz: f64,
    top: f64,
    mach: *const f64,
    scale: f64,
    soil: f64,
    counts: *mut f64,
    landings: *mut f64,
) {
    let mut flying = 0.0;
    let mut steps = 0.0;
    let step = f64x2_splat(dt);
    let gravity = f64x2_mul(f64x2(gx, gy), step);
    let gzdt = gz * dt;
    let b = Bed { bed, columns, rows, width, depth, cx, cz };
    let top = if bed.is_null() { ground } else { top };
    let still = sqrt(2.0 * sqrt(gx * gx + gy * gy + gz * gz) * BOUNCE_REST);
    unsafe {
        for i in 0..count {
            let f = fragments.add(i * WORDS);
            let mut state = *f.add(7);
            if state == WAITING && *launch.add(i) < end {
                state = FLYING;
            }
            if state != FLYING {
                *f.add(7) = state;
                continue;
            }
            let vx = *f.add(3);
            let vy = *f.add(4);
            let vz = *f.add(5);
            let s = sqrt(vx * vx + vy * vy + vz * vz);
            let d = drag.add(i * DRAG_WORDS);
            let k = *d * mach_rise(mach, s, scale, *d.add(1), *d.add(2));
            let keep = 1.0 / (1.0 + k * s * dt);
            let n = f64x2_add(f64x2_mul(f64x2(vx, vy), f64x2_splat(keep)), gravity);
            let nz = vz * keep + gzdt;
            let x0 = *f;
            let y0 = *f.add(1);
            let z0 = *f.add(2);
            let p = f64x2_add(f64x2(x0, y0), f64x2_mul(n, step));
            let x = f64x2_extract_lane::<0>(p);
            let y = f64x2_extract_lane::<1>(p);
            let z = z0 + nz * dt;
            steps += 1.0;
            let mut at = -1.0;
            if f64::min(y0, y) < top {
                if !bed.is_null() {
                    at = sweep_bed(&b, x0, y0, z0, x, y, z);
                } else if y < ground {
                    at = if y0 >= ground { (y0 - ground) / (y0 - y) } else { 1.0 };
                }
            }
            if at >= 0.0 {
                let lx = x0 + at * (x - x0);
                let lz = z0 + at * (z - z0);
                *f = lx;
                *f.add(1) = if bed.is_null() { ground } else { b.height(lx, lz) };
                *f.add(2) = lz;
                let nx = f64x2_extract_lane::<0>(n);
                let ny = f64x2_extract_lane::<1>(n);
                // The first ground contact: when within the step, where, and the kinetic energy it came down with.
                if !landings.is_null() {
                    let l = landings.add(i * LANDING_WORDS);
                    if *l < 0.0 {
                        *l = end - dt + at * dt;
                        *l.add(1) = lx;
                        *l.add(2) = *f.add(1);
                        *l.add(3) = lz;
                        *l.add(4) = 0.5 * *f.add(6) * (nx * nx + ny * ny + nz * nz);
                    }
                }
                let (ax, ay, az) = if bed.is_null() {
                    (0.0, 1.0, 0.0)
                } else {
                    bed_normal(bed, columns, rows, width, depth, cx, cz, lx, lz)
                };
                let vn = nx * ax + ny * ay + nz * az;
                let speed = sqrt(nx * nx + ny * ny + nz * nz);
                let sine = if vn < 0.0 && speed > 0.0 { -vn / speed } else { 0.0 };
                let up = if soil == 1.0 { BOUNCE_SOIL * -vn } else { (BOUNCE_K * -vn) / (sine + BOUNCE_S0) };
                if !(up > still) {
                    *f.add(3) = 0.0;
                    *f.add(4) = 0.0;
                    *f.add(5) = 0.0;
                    *f.add(7) = LANDED;
                } else {
                    let rt = if soil == 1.0 { BOUNCE_SOIL_T } else { BOUNCE_C + BOUNCE_D * sine };
                    let mut rx = (nx - vn * ax) * rt + up * ax;
                    let mut ry = (ny - vn * ay) * rt + up * ay;
                    let mut rz = (nz - vn * az) * rt + up * az;
                    let out = rx * rx + ry * ry + rz * rz;
                    if out > speed * speed {
                        let cut = speed / sqrt(out);
                        rx *= cut;
                        ry *= cut;
                        rz *= cut;
                    }
                    *f.add(3) = rx;
                    *f.add(4) = ry;
                    *f.add(5) = rz;
                    *f.add(7) = FLYING;
                    flying += 1.0;
                }
            } else {
                *f = x;
                *f.add(1) = y;
                *f.add(2) = z;
                *f.add(3) = f64x2_extract_lane::<0>(n);
                *f.add(4) = f64x2_extract_lane::<1>(n);
                *f.add(5) = nz;
                *f.add(7) = FLYING;
                flying += 1.0;
            }
        }
        *counts = flying;
        *counts.add(1) = steps;
    }
}
