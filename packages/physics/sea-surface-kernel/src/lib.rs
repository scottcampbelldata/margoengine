// The native sea surface of SEA-02 (`SpectralSea.load` of `@margoengine/physics/sea`): the per-point sums of
// packages/physics/src/sea/surface.ts, step for step, so a native query gives the TypeScript query's bits. Each point is
// a sum over the sea's linear waves (their height, slope, surface velocity and a choppy sea's displacement Jacobian, the
// dynamic pressure at a depth, or the water's velocity below) and, at order 2, a sum over every pair of its bound waves
// (Sharma and Dean 1981 in J. F. Dalzell's 1999 form; the pair coefficients come from the TypeScript refresh). The pair
// sum runs two pairs to an f64x2 lane, each lane its own accumulator, with the scalar tail of a row in lane 0, and the
// lanes added at the end: the TypeScript sum keeps the same two accumulators. Threads split the points; a point's sums
// never depend on the part that evaluates it. Trigonometry and exponentials are kernel-common's pinned maths, the twins
// of `@margoengine/math/pinned`.
#![no_std]
#![cfg(target_arch = "wasm32")]

use core::arch::wasm32::{
    f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sub, v128, v128_load,
};
use margoengine_physics_kernel_common::pinned::{cos, exp, sin};

// This optional module uses only the regions its loader stages, despite linking the pinned math crate.
struct ArenaOnly;

unsafe impl core::alloc::GlobalAlloc for ArenaOnly {
    unsafe fn alloc(&self, _: core::alloc::Layout) -> *mut u8 {
        core::ptr::null_mut()
    }
    unsafe fn dealloc(&self, _: *mut u8, _: core::alloc::Layout) {}
}

#[global_allocator]
static NO_HEAP: ArenaOnly = ArenaOnly;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const TWO_PI: f64 = 6.283185307179586;
/// Newton steps of a choppy sea's label solve (surface.ts LABEL_STEPS).
const LABEL_STEPS: usize = 24;
/// Words a point's answer takes in `out`.
const OUT: usize = 14;
/// What a job asks for, per point.
const SURFACE: u32 = 0;
// 1: the height alone (and the bound height), handled by the branch that is neither the surface nor the water.
const PRESSURE: u32 = 2;
const WATER: u32 = 3;

#[repr(C)]
struct Job {
    time: f64,
    chop: f64,
    depth: f64,
    /// Eight rows of `count`: amplitude, kx, kz, k, omega, phase, coth(k D) and the pressure lift.
    waves: *const f64,
    /// The pair table: `bound (bound + 1) / 2` sum coefficients, then as many difference coefficients, rows i <= j.
    pairs: *const f64,
    /// Three numbers a point: x, z and y (y read by the pressure and water queries).
    points: *const f64,
    out: *mut f64,
    /// Per part, `2 bound` numbers: the bound waves' cos and sin at the point.
    scratch: *mut f64,
    work: *mut Work,
    count: u32,
    bound: u32,
    total: u32,
    mode: u32,
}

/// Work one part did: points, linear wave terms (label steps included), pair terms and the pair terms done in lanes.
#[repr(C)]
struct Work {
    points: f64,
    waves: f64,
    pairs: f64,
    lanes: f64,
}

const _: [(); 64] = [(); core::mem::size_of::<Job>()];
const _: [(); 32] = [(); core::mem::size_of::<Work>()];

/// Math.floor for the finite arguments a sea's phases reach (|x| far below 2^63); keeps -0 as JavaScript does.
fn floor(x: f64) -> f64 {
    let t = x as i64 as f64;
    if t == x {
        x
    } else if t > x {
        t - 1.0
    } else {
        t
    }
}

/// A phase brought into [0, 2 pi) (surface.ts `turn`).
fn turn(theta: f64) -> f64 {
    theta - TWO_PI * floor(theta / TWO_PI)
}

/// 1 - e^(-u), keeping its digits for small u (waves/spectral.ts `oneLessExp`).
fn one_less_exp(u: f64) -> f64 {
    if u < 0.0625 && u > -0.0625 {
        let mut s = 1.0;
        let mut n = 10;
        while n >= 2 {
            s = 1.0 - (u / n as f64) * s;
            n -= 1;
        }
        return u * s;
    }
    1.0 - exp(-u)
}

/// A staged row of numbers, read without bounds checks (the loader stages every row the job names to its length).
#[derive(Clone, Copy)]
struct Row(*mut f64);

impl core::ops::Index<usize> for Row {
    type Output = f64;
    fn index(&self, i: usize) -> &f64 {
        unsafe { &*self.0.add(i) }
    }
}

impl core::ops::IndexMut<usize> for Row {
    fn index_mut(&mut self, i: usize) -> &mut f64 {
        unsafe { &mut *self.0.add(i) }
    }
}

struct Sea {
    t: f64,
    chop: f64,
    depth: f64,
    deep: bool,
    n: usize,
    b: usize,
    amp: Row,
    kx: Row,
    kz: Row,
    k: Row,
    omega: Row,
    phase: Row,
    coth: Row,
    lift: Row,
    plus: Row,
    minus: Row,
}

impl Sea {
    fn theta(&self, i: usize, x: f64, z: f64) -> f64 {
        turn(self.kx[i] * x + self.kz[i] * z - self.omega[i] * self.t + self.phase[i])
    }

    /// The still position of the surface particle over (x, z) (surface.ts `label`), and the wave terms it summed.
    fn label(&self, x: f64, z: f64) -> (f64, f64, f64) {
        let (mut px, mut pz) = (x, z);
        let l = self.chop;
        let tolerance = 1e-9 + 4e-16 * (x.abs() + z.abs());
        let mut terms = 0.0;
        let mut step = 0;
        while l > 0.0 && step < LABEL_STEPS {
            let (mut sx, mut sz, mut jxx, mut jxz, mut jzz) = (0.0, 0.0, 0.0, 0.0, 0.0);
            for i in 0..self.n {
                let (kx, kz) = (self.kx[i], self.kz[i]);
                let theta = self.theta(i, px, pz);
                let f = (self.amp[i] * self.coth[i]) / self.k[i];
                let s = sin(theta);
                let c = cos(theta);
                sx -= f * kx * s;
                sz -= f * kz * s;
                jxx -= f * kx * kx * c;
                jxz -= f * kx * kz * c;
                jzz -= f * kz * kz * c;
            }
            terms += self.n as f64;
            let rx = px + l * sx - x;
            let rz = pz + l * sz - z;
            if rx * rx + rz * rz <= tolerance * tolerance {
                break;
            }
            let axx = 1.0 + l * jxx;
            let axz = l * jxz;
            let azz = 1.0 + l * jzz;
            let det = axx * azz - axz * axz;
            if det > 0.1 {
                px -= (azz * rx - axz * rz) / det;
                pz -= (axx * rz - axz * rx) / det;
            } else {
                px -= 0.5 * rx;
                pz -= 0.5 * rz;
            }
            step += 1;
        }
        (px, pz, terms)
    }

    /// The bound waves at the point whose cos and sin are in `c` / `s` (surface.ts `boundAt`): height and slopes, and
    /// the pair terms done in lanes.
    unsafe fn bound_at<const SLOPES: bool>(&self, c: Row, s: Row) -> ([f64; 3], f64) {
        let b = self.b;
        let zero = f64x2_splat(0.0);
        let (mut h, mut dx, mut dz) = (zero, zero, zero);
        let mut lanes = 0.0;
        let mut p = 0;
        let load = |row: Row, at: usize| -> v128 { unsafe { v128_load(row.0.add(at).cast()) } };
        for i in 0..b {
            let (ci, si, kxi, kzi) = (c[i], s[i], self.kx[i], self.kz[i]);
            let (vci, vsi, vkxi, vkzi) = (f64x2_splat(ci), f64x2_splat(si), f64x2_splat(kxi), f64x2_splat(kzi));
            let mut j = i;
            while j + 1 < b {
                let (plus, minus, cj, sj) = (load(self.plus, p), load(self.minus, p), load(c, j), load(s, j));
                let cc = f64x2_mul(vci, cj);
                let ss = f64x2_mul(vsi, sj);
                // cos(a + b) = cc - ss and cos(a - b) = cc + ss.
                h = f64x2_add(h, f64x2_add(f64x2_mul(plus, f64x2_sub(cc, ss)), f64x2_mul(minus, f64x2_add(cc, ss))));
                if SLOPES {
                    let sc = f64x2_mul(vsi, cj);
                    let cs = f64x2_mul(vci, sj);
                    let sum = f64x2_mul(plus, f64x2_add(sc, cs));
                    let difference = f64x2_mul(minus, f64x2_sub(sc, cs));
                    let (kxj, kzj) = (load(self.kx, j), load(self.kz, j));
                    dx = f64x2_sub(
                        dx,
                        f64x2_add(
                            f64x2_mul(sum, f64x2_add(vkxi, kxj)),
                            f64x2_mul(difference, f64x2_sub(vkxi, kxj)),
                        ),
                    );
                    dz = f64x2_sub(
                        dz,
                        f64x2_add(
                            f64x2_mul(sum, f64x2_add(vkzi, kzj)),
                            f64x2_mul(difference, f64x2_sub(vkzi, kzj)),
                        ),
                    );
                }
                lanes += 2.0;
                j += 2;
                p += 2;
            }
            if j < b {
                // An odd row's last pair goes into lane 0, as one more lane-0 step (the TypeScript does the same).
                let (plus, minus, cj, sj) = (self.plus[p], self.minus[p], c[j], s[j]);
                let cc = ci * cj;
                let ss = si * sj;
                let h0 = f64x2_extract_lane::<0>(h) + (plus * (cc - ss) + minus * (cc + ss));
                h = core::arch::wasm32::f64x2_replace_lane::<0>(h, h0);
                if SLOPES {
                    let sc = si * cj;
                    let cs = ci * sj;
                    let sum = plus * (sc + cs);
                    let difference = minus * (sc - cs);
                    let x0 = f64x2_extract_lane::<0>(dx) - (sum * (kxi + self.kx[j]) + difference * (kxi - self.kx[j]));
                    let z0 = f64x2_extract_lane::<0>(dz) - (sum * (kzi + self.kz[j]) + difference * (kzi - self.kz[j]));
                    dx = core::arch::wasm32::f64x2_replace_lane::<0>(dx, x0);
                    dz = core::arch::wasm32::f64x2_replace_lane::<0>(dz, z0);
                }
                p += 1;
            }
        }
        let sum = |v: v128| f64x2_extract_lane::<0>(v) + f64x2_extract_lane::<1>(v);
        ([sum(h), sum(dx), sum(dz)], lanes)
    }

    /// One point: writes its answer into `out` and adds its work.
    unsafe fn point(&self, mode: u32, x: f64, z: f64, y: f64, mut c: Row, mut s: Row, mut out: Row, work: &mut Work) {
        work.points += 1.0;
        if mode == WATER {
            // surface.ts `below`: the water's velocity at depth, at the unmoved place.
            let level = if y < 0.0 { y } else { 0.0 };
            let (mut ux, mut uz, mut w) = (0.0, 0.0, 0.0);
            for i in 0..self.n {
                let (a, kx, kz, k, om) = (self.amp[i], self.kx[i], self.kz[i], self.k[i], self.omega[i]);
                let theta = self.theta(i, x, z);
                let rise = exp(k * level);
                let (mut ch, mut sh) = (rise, rise);
                if !self.deep {
                    let fall = exp(-k * (level + 2.0 * self.depth));
                    let denominator = one_less_exp(2.0 * k * self.depth);
                    ch = (rise + fall) / denominator;
                    sh = (rise * one_less_exp(2.0 * k * (level + self.depth))) / denominator;
                }
                let horizontal = (a * om * ch * cos(theta)) / k;
                ux += horizontal * kx;
                uz += horizontal * kz;
                w += a * om * sh * sin(theta);
            }
            work.waves += self.n as f64;
            out[0] = ux;
            out[1] = uz;
            out[2] = w;
            return;
        }
        let (px, pz, terms) = self.label(x, z);
        work.waves += terms + self.n as f64;
        // The bound waves read the unmoved place; a sea with them is never choppy, so (px, pz) is (x, z) there.
        let shared = self.chop == 0.0;
        if mode == SURFACE {
            let mut v = [0.0f64; 9];
            for i in 0..self.n {
                let (a, kx, kz, k, om) = (self.amp[i], self.kx[i], self.kz[i], self.k[i], self.omega[i]);
                let theta = self.theta(i, px, pz);
                let cv = cos(theta);
                let sn = sin(theta);
                let q = self.coth[i];
                let horizontal = (a * om * q * cv) / k;
                v[0] += a * cv;
                v[1] -= a * kx * sn;
                v[2] -= a * kz * sn;
                v[3] += horizontal * kx;
                v[4] += horizontal * kz;
                v[5] += a * om * sn;
                if self.chop > 0.0 {
                    let f = (a * q * cv) / k;
                    v[6] -= f * kx * kx;
                    v[7] -= f * kx * kz;
                    v[8] -= f * kz * kz;
                }
                if i < self.b && shared {
                    c[i] = cv;
                    s[i] = sn;
                }
            }
            out[0] = px;
            out[1] = pz;
            for (at, value) in v.into_iter().enumerate() {
                out[2 + at] = value;
            }
        } else {
            let pressure = mode == PRESSURE;
            let level = if y < 0.0 { if self.deep || y > -self.depth { y } else { -self.depth } } else { 0.0 };
            let (mut h, mut dynamic) = (0.0, 0.0);
            for i in 0..self.n {
                let theta = self.theta(i, px, pz);
                let cv = cos(theta);
                h += self.amp[i] * cv;
                if pressure {
                    let k = self.k[i];
                    let factor = if self.deep {
                        exp(k * level)
                    } else {
                        (exp(k * level) + exp(-k * (level + 2.0 * self.depth))) / (1.0 + exp(-2.0 * k * self.depth))
                    };
                    dynamic += self.amp[i] * self.lift[i] * factor * cv;
                }
                if i < self.b && shared {
                    c[i] = cv;
                    s[i] = sin(theta);
                }
            }
            out[0] = px;
            out[1] = pz;
            out[2] = h;
            out[3] = dynamic;
        }
        if self.b == 0 {
            out[11] = 0.0;
            out[12] = 0.0;
            out[13] = 0.0;
            return;
        }
        if !shared {
            for i in 0..self.b {
                let theta = self.theta(i, x, z);
                c[i] = cos(theta);
                s[i] = sin(theta);
            }
            work.waves += self.b as f64;
        }
        let pairs = (self.b * (self.b + 1) / 2) as f64;
        let ([h2, dx2, dz2], lanes) =
            unsafe { if mode == SURFACE { self.bound_at::<true>(c, s) } else { self.bound_at::<false>(c, s) } };
        work.pairs += pairs;
        work.lanes += lanes;
        out[11] = h2;
        out[12] = if mode == SURFACE { dx2 } else { 0.0 };
        out[13] = if mode == SURFACE { dz2 } else { 0.0 };
    }
}

/// Evaluates this part's share of the job's points. Safety: the private loader stages every range the job names, and
/// each part owns disjoint points, its own scratch and its own work record.
#[unsafe(no_mangle)]
unsafe extern "C" fn sea_surface_thread_phase(job: &Job, stage: u32, part: usize, parts: usize) -> u32 {
    let (n, b, total) = (job.count as usize, job.bound as usize, job.total as usize);
    if stage != 0 || !matches!(parts, 1 | 2 | 4) || part >= parts || job.mode > WATER || b > n || total == 0 {
        return 1;
    }
    if !(job.chop >= 0.0 && job.chop <= 1.0) || (b > 0 && job.chop != 0.0) || !(job.depth >= 0.0) {
        return 1;
    }
    let lo = total * part / parts;
    let hi = total * (part + 1) / parts;
    let size = b * (b + 1) / 2;
    let row = |at: usize| Row(unsafe { job.waves.add(at * n) } as *mut f64);
    let plus = Row(job.pairs as *mut f64);
    let sea = Sea {
        t: job.time,
        chop: job.chop,
        depth: job.depth,
        deep: !(job.depth < f64::INFINITY),
        n,
        b,
        amp: row(0),
        kx: row(1),
        kz: row(2),
        k: row(3),
        omega: row(4),
        phase: row(5),
        coth: row(6),
        lift: row(7),
        plus,
        minus: Row(unsafe { plus.0.add(size) }),
    };
    let c = Row(unsafe { job.scratch.add(2 * b * part) });
    let s = Row(unsafe { c.0.add(b) });
    let work = unsafe { &mut *job.work.add(part) };
    for at in lo..hi {
        let point = Row(unsafe { job.points.add(3 * at) } as *mut f64);
        let out = Row(unsafe { job.out.add(OUT * at) });
        unsafe { sea.point(job.mode, point[0], point[1], point[2], c, s, out, work) };
    }
    0
}
