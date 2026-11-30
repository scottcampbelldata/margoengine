// The native sea surface of SEA-02 (`SpectralSea.load` of `@margoengine/physics/sea`): the per-point sums of
// packages/physics/src/sea/surface.ts, step for step, so a native query gives the TypeScript query's bits. Each point is
// a sum over the sea's linear waves (their height, slope, surface velocity and a choppy sea's displacement Jacobian, the
// dynamic pressure at a depth, or the water's velocity below) and, at order 2, a sum over every pair of its bound waves
// (Sharma and Dean 1981 in J. F. Dalzell's 1999 form; the pair coefficients come from the TypeScript refresh), and below
// the surface their bound potential's velocity and -d phi2 / dt, a depth factor (one exponential) a pair. The pair
// sum runs two pairs to an f64x2 lane, each lane its own accumulator, with the scalar tail of a row in lane 0, and the
// lanes added at the end: the TypeScript sum keeps the same two accumulators. Threads split the points; a point's sums
// never depend on the part that evaluates it. Trigonometry and exponentials are kernel-common's pinned maths, the twins
// of `@margoengine/math/pinned`. At order 1 a height or pressure point's linear waves run two to a lane pair (lanes.rs:
// the pinned cos and exp lane by lane, each lane the scalar function's bits, the terms added to the sums in wave order),
// and each wave's 1 + e^(-2 k D) is staged once (`sea_surface_stage`) rather than summed again at every point.
#![no_std]
#![cfg(target_arch = "wasm32")]

use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_div, f64x2_extract_lane, f64x2_mul, f64x2_neg, f64x2_replace_lane, f64x2_splat, f64x2_sqrt,
    f64x2_sub, v128, v128_load,
};
use margoengine_physics_kernel_common::pinned::{cos, exp, sin};

mod lanes;
use lanes::{cos2, exp2, turn2};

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
const OUT: usize = 20;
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
    /// Nine rows of `count`: amplitude, kx, kz, k, omega, phase, coth(k D), the pressure lift and the depth factor's
    /// denominator 1 + e^(-2 k D) (`sea_surface_stage` writes it; unused in deep water).
    waves: *const f64,
    /// The pair table, six rows of `bound (bound + 1) / 2` (pairs i <= j): the sum and difference height coefficients,
    /// their potentials P / (1 + E) and their bottom images E = e^(-2 kappa D).
    pairs: *const f64,
    /// Three numbers a point: x, z and y (y read by the pressure and water queries).
    points: *const f64,
    out: *mut f64,
    /// Per part, `2 bound` numbers: the bound waves' cos and sin at the point; with a grid then `4 count`: the
    /// place's amplitudes, their shares of the waves' and their x and z slopes (over a varying current too); riding a
    /// uniform current then `count`: the waves' phases at the job's time; over a varying current then `7 count`: the
    /// place's kx, kz, k, sigma, coth, lift and phases.
    scratch: *mut f64,
    work: *mut Work,
    count: u32,
    bound: u32,
    total: u32,
    mode: u32,
    /// A sea's `across` grid or null: nx, nz, x0, z0, dx, dz, then each node's amplitude of each wave over the wave's
    /// (node-major, `count` a node).
    grid: *const f64,
    /// A sea riding a current (surface.ts `ride`) or null, its kind first: 1 a uniform current, then each wave's
    /// Doppler shift k . U, rad/s (`count` numbers); 2 a current varying along one direction, surface.ts `rideTables`'s
    /// block.
    ride: *const f64,
}

/// Work one part did: points, linear wave terms (label steps included), pair terms and the pair terms done in lanes.
#[repr(C)]
struct Work {
    points: f64,
    waves: f64,
    pairs: f64,
    lanes: f64,
}

const _: [(); 72] = [(); core::mem::size_of::<Job>()];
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

#[derive(Clone, Copy)]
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
    /// Each staged wave's 1 + e^(-2 k D), or None where the place's wavenumbers are its own (a varying current).
    bottom: Option<Row>,
    plus: Row,
    minus: Row,
    sum_potential: Row,
    difference_potential: Row,
    sum_image: Row,
    difference_image: Row,
    /// With `across`: the waves' own amplitudes (`amp` is then the place's), the place's shares and slopes.
    grid: bool,
    base: Row,
    share: Row,
    gx: Row,
    gz: Row,
}

impl Sea {
    /// `across` (surface.ts `localize`): the waves' amplitudes at (x, z) into `amp`, their shares of `base` and their
    /// x and z slopes, the bilinear blend of the four nodes around the place (the nearest edge's beyond the grid).
    fn localize(&self, x: f64, z: f64, grid: Row) {
        let (nx, nz) = (grid[0] as usize, grid[1] as usize);
        let (x0, z0, dx, dz) = (grid[2], grid[3], grid[4], grid[5]);
        let u = (x - x0) / dx;
        let v = (z - z0) / dz;
        let (mut ix, mut fx, mut sx) = (0usize, 0.0, 0.0);
        let (mut iz, mut fz, mut sz) = (0usize, 0.0, 0.0);
        if u >= (nx - 1) as f64 {
            ix = nx - 2;
            fx = 1.0;
        } else if u > 0.0 {
            let f = floor(u);
            ix = f as usize;
            fx = u - f;
            sx = 1.0 / dx;
        }
        if v >= (nz - 1) as f64 {
            iz = nz - 2;
            fz = 1.0;
        } else if v > 0.0 {
            let f = floor(v);
            iz = f as usize;
            fz = v - f;
            sz = 1.0 / dz;
        }
        let n = self.n;
        let r = Row(unsafe { grid.0.add(6) });
        let a0 = (iz * nx + ix) * n;
        let b0 = a0 + n;
        let c0 = a0 + nx * n;
        let d0 = c0 + n;
        let (mut amp, mut share, mut gx, mut gz) = (self.amp, self.share, self.gx, self.gz);
        for i in 0..n {
            let (a, b, c, d) = (r[a0 + i], r[b0 + i], r[c0 + i], r[d0 + i]);
            let e0 = a + fz * (c - a);
            let e1 = b + fz * (d - b);
            let m = e0 + fx * (e1 - e0);
            share[i] = m;
            amp[i] = self.base[i] * m;
            gx[i] = self.base[i] * ((e1 - e0) * sx);
            gz[i] = self.base[i] * ((c - a + fx * (d - b - (c - a))) * sz);
        }
    }

    /// A current varying along one direction (surface.ts `rideAt`): each wave's wavenumber, intrinsic frequency, coth,
    /// lift, amplitude (and its slope) and phase at (x, z) from its station tables in `block`, after the grid's blend
    /// when `grid`; `kx0`, `kz0` and `phase0` are the waves' own rows.
    fn ride_at(&self, x: f64, z: f64, block: Row, kx0: Row, kz0: Row, phase0: Row, grid: bool) {
        let m = block[1] as usize;
        let (nx, nz, ax, az, g, capillarity) = (block[2], block[3], block[4], block[5], block[6], block[7]);
        let n = self.n;
        let st = Row(unsafe { block.0.add(8) });
        let cu = Row(unsafe { block.0.add(8 + m) });
        let w = Row(unsafe { block.0.add(8 + 3 * m) });
        let tb = Row(unsafe { block.0.add(8 + 3 * m + 3 * n) });
        let s = (x - ax) * nx + (z - az) * nz;
        let d = self.depth;
        let (mut j, mut u, mut h, mut inside) = (0usize, 0.0, 0.0, false);
        if s >= st[m - 1] {
            j = m - 1;
        } else if s > st[0] {
            let mut hi = m - 1;
            while hi - j > 1 {
                let mid = (j + hi) >> 1;
                if st[mid] <= s {
                    j = mid;
                } else {
                    hi = mid;
                }
            }
            h = st[j + 1] - st[j];
            u = (s - st[j]) / h;
            inside = true;
        }
        let ux = if inside { cu[2 * j] + u * (cu[2 * j + 2] - cu[2 * j]) } else { cu[2 * j] };
        let uz = if inside { cu[2 * j + 1] + u * (cu[2 * j + 3] - cu[2 * j + 1]) } else { cu[2 * j + 1] };
        let u2 = u * u;
        let u3 = u2 * u;
        // The cubic Hermite basis and its derivatives (per unit u).
        let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
        let h10 = u3 - 2.0 * u2 + u;
        let h01 = 3.0 * u2 - 2.0 * u3;
        let h11 = u3 - u2;
        let d00 = 6.0 * u2 - 6.0 * u;
        let d10 = 3.0 * u2 - 4.0 * u + 1.0;
        let d11 = 3.0 * u2 - 2.0 * u;
        let from = s - st[j];
        let (mut kxs, mut kzs, mut ks, mut om, mut coth, mut lift) =
            (self.kx, self.kz, self.k, self.omega, self.coth, self.lift);
        let (mut amp, mut gx, mut gz, mut phase) = (self.amp, self.gx, self.gz, self.phase);
        for i in 0..n {
            let row = 3 * m * i;
            let k0n = w[3 * i];
            let kt = w[3 * i + 1];
            let omega = w[3 * i + 2];
            let m0 = tb[row + j] - k0n;
            let p0 = tb[row + m + j];
            let r0 = tb[row + 2 * m + j];
            let (mut psi, mut slope, mut r, mut dr) = (p0 + m0 * from, m0, r0, 0.0);
            if inside {
                let m1 = tb[row + j + 1] - k0n;
                let p1 = tb[row + m + j + 1];
                let r1 = tb[row + 2 * m + j + 1];
                psi = h00 * p0 + h01 * p1 + h * (h10 * m0 + h11 * m1);
                slope = (d00 * (p0 - p1)) / h + d10 * m0 + d11 * m1;
                r = r0 + u * (r1 - r0);
                dr = (r1 - r0) / h;
            }
            let kn = k0n + slope;
            let kx = kn * nx - kt * nz;
            let kz = kn * nz + kt * nx;
            let k = f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(kx * kx + kz * kz)));
            let sigma = omega - (kx * ux + kz * uz);
            let a = if grid { amp[i] } else { self.base[i] };
            kxs[i] = kx;
            kzs[i] = kz;
            ks[i] = k;
            om[i] = sigma;
            coth[i] = if d < f64::INFINITY { (1.0 + exp(-2.0 * k * d)) / one_less_exp(2.0 * k * d) } else { 1.0 };
            lift[i] = 1.0 + (capillarity * k * k) / g;
            amp[i] = a * r;
            gx[i] = (if grid { gx[i] * r } else { 0.0 }) + a * dr * nx;
            gz[i] = (if grid { gz[i] * r } else { 0.0 }) + a * dr * nz;
            phase[i] = phase0[i] + psi - ((kx - kx0[i]) * x + (kz - kz0[i]) * z) - (omega - sigma) * self.t;
        }
    }

    /// With `across`, the paired waves' cos and sin carry their shares (the pair table's a_i a_j become the place's).
    fn share_pairs(&self, mut c: Row, mut s: Row) {
        if self.grid {
            for i in 0..self.b {
                c[i] *= self.share[i];
                s[i] *= self.share[i];
            }
        }
    }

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

    /// Wave i's orbital velocity (x, z, up) at the level (0 or below) for its cos and sin there (surface.ts `orbit`).
    fn orbit(&self, i: usize, cv: f64, sn: f64, level: f64) -> (f64, f64, f64) {
        let (a, k, om) = (self.amp[i], self.k[i], self.omega[i]);
        let rise = exp(k * level);
        let (mut ch, mut sh) = (rise, rise);
        if !self.deep {
            let fall = exp(-k * (level + 2.0 * self.depth));
            let denominator = one_less_exp(2.0 * k * self.depth);
            ch = (rise + fall) / denominator;
            sh = (rise * one_less_exp(2.0 * k * (level + self.depth))) / denominator;
        }
        let horizontal = (a * om * ch * cv) / k;
        (horizontal * self.kx[i], horizontal * self.kz[i], a * om * sh * sn)
    }

    /// The bound potential at `level` (0 or below) at the point whose paired waves' cos and sin are in `c` / `s`
    /// (surface.ts `boundFlow`): its velocity (x, z, up) and -d phi2 / dt, and the pair terms done in lanes. The depth
    /// factors' exponentials are scalar, a lane each; the rest runs two pairs to an f64x2 lane.
    unsafe fn flow_at(&self, c: Row, s: Row, level: f64) -> ([f64; 4], f64) {
        let b = self.b;
        let zero = f64x2_splat(0.0);
        let (mut ux, mut uz, mut w, mut q) = (zero, zero, zero, zero);
        let mut lanes = 0.0;
        let mut p = 0;
        let load = |row: Row, at: usize| -> v128 { unsafe { v128_load(row.0.add(at).cast()) } };
        // rise = e^(kappa y) (1 at the still level) and its bottom image E / rise (0 where E is).
        let factor = |k: f64, e: f64| -> (f64, f64) {
            let rise = if level == 0.0 { 1.0 } else { exp(k * level) };
            (rise, if e > 0.0 { e / rise } else { 0.0 })
        };
        let first = |v: v128| f64x2_extract_lane::<0>(v);
        let second = |v: v128| f64x2_extract_lane::<1>(v);
        let two = |a: v128, b: v128| f64x2_add(a, b);
        for i in 0..b {
            let (ci, si, kxi, kzi, wi) = (c[i], s[i], self.kx[i], self.kz[i], self.omega[i]);
            let (vci, vsi, vkxi, vkzi, vwi) =
                (f64x2_splat(ci), f64x2_splat(si), f64x2_splat(kxi), f64x2_splat(kzi), f64x2_splat(wi));
            let mut j = i;
            while j + 1 < b {
                let (cj, sj) = (load(c, j), load(s, j));
                let (kxj, kzj, wj) = (load(self.kx, j), load(self.kz, j), load(self.omega, j));
                let cc = f64x2_mul(vci, cj);
                let ss = f64x2_mul(vsi, sj);
                let sc = f64x2_mul(vsi, cj);
                let cs = f64x2_mul(vci, sj);
                let (sx, sz) = (f64x2_add(vkxi, kxj), f64x2_add(vkzi, kzj));
                let (dx, dz) = (f64x2_sub(vkxi, kxj), f64x2_sub(vkzi, kzj));
                let sk = f64x2_sqrt(f64x2_add(f64x2_mul(sx, sx), f64x2_mul(sz, sz)));
                let dk = f64x2_sqrt(f64x2_add(f64x2_mul(dx, dx), f64x2_mul(dz, dz)));
                let (se, de) = (load(self.sum_image, p), load(self.difference_image, p));
                let (s0, s1) = (factor(first(sk), first(se)), factor(second(sk), second(se)));
                let (d0, d1) = (factor(first(dk), first(de)), factor(second(dk), second(de)));
                let (s_rise, s_fall) = (f64x2(s0.0, s1.0), f64x2(s0.1, s1.1));
                let (d_rise, d_fall) = (f64x2(d0.0, d1.0), f64x2(d0.1, d1.1));
                let (sp, dp) = (load(self.sum_potential, p), load(self.difference_potential, p));
                let sf = f64x2_mul(sp, f64x2_add(s_rise, s_fall));
                let df = f64x2_mul(dp, f64x2_add(d_rise, d_fall));
                let sv = f64x2_mul(f64x2_mul(sp, sk), f64x2_sub(s_rise, s_fall));
                let dv = f64x2_mul(f64x2_mul(dp, dk), f64x2_sub(d_rise, d_fall));
                let s_cos = f64x2_sub(cc, ss);
                let d_cos = f64x2_add(cc, ss);
                ux = two(ux, two(f64x2_mul(f64x2_mul(sf, sx), s_cos), f64x2_mul(f64x2_mul(df, dx), d_cos)));
                uz = two(uz, two(f64x2_mul(f64x2_mul(sf, sz), s_cos), f64x2_mul(f64x2_mul(df, dz), d_cos)));
                w = two(w, two(f64x2_mul(sv, f64x2_add(sc, cs)), f64x2_mul(dv, f64x2_sub(sc, cs))));
                q = two(
                    q,
                    two(
                        f64x2_mul(f64x2_mul(sf, f64x2_add(vwi, wj)), s_cos),
                        f64x2_mul(f64x2_mul(df, f64x2_sub(vwi, wj)), d_cos),
                    ),
                );
                lanes += 2.0;
                j += 2;
                p += 2;
            }
            if j < b {
                // An odd row's last pair goes into lane 0, as one more lane-0 step (the TypeScript does the same).
                let (cj, sj, kxj, kzj, wj) = (c[j], s[j], self.kx[j], self.kz[j], self.omega[j]);
                let (cc, ss, sc, cs) = (ci * cj, si * sj, si * cj, ci * sj);
                let (sx, sz, dx, dz) = (kxi + kxj, kzi + kzj, kxi - kxj, kzi - kzj);
                let sk = first(f64x2_sqrt(f64x2_splat(sx * sx + sz * sz)));
                let dk = first(f64x2_sqrt(f64x2_splat(dx * dx + dz * dz)));
                let (s_rise, s_fall) = factor(sk, self.sum_image[p]);
                let (d_rise, d_fall) = factor(dk, self.difference_image[p]);
                let (sp, dp) = (self.sum_potential[p], self.difference_potential[p]);
                let (sf, df) = (sp * (s_rise + s_fall), dp * (d_rise + d_fall));
                let (sv, dv) = (sp * sk * (s_rise - s_fall), dp * dk * (d_rise - d_fall));
                let (s_cos, d_cos) = (cc - ss, cc + ss);
                let u0 = first(ux) + (sf * sx * s_cos + df * dx * d_cos);
                let v0 = first(uz) + (sf * sz * s_cos + df * dz * d_cos);
                let w0 = first(w) + (sv * (sc + cs) + dv * (sc - cs));
                let q0 = first(q) + (sf * (wi + wj) * s_cos + df * (wi - wj) * d_cos);
                ux = f64x2_replace_lane::<0>(ux, u0);
                uz = f64x2_replace_lane::<0>(uz, v0);
                w = f64x2_replace_lane::<0>(w, w0);
                q = f64x2_replace_lane::<0>(q, q0);
                p += 1;
            }
        }
        let sum = |v: v128| first(v) + second(v);
        ([sum(ux), sum(uz), sum(w), sum(q)], lanes)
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
            // surface.ts `below`: the water's velocity at depth, at the unmoved place; at order 2 the bound potential's
            // and the first-order velocity's d/dy (its Taylor term above the still water).
            let level = if y < 0.0 { y } else { 0.0 };
            let (mut ux, mut uz, mut w) = (0.0, 0.0, 0.0);
            let (mut zx, mut zz, mut zw) = (0.0, 0.0, 0.0);
            for i in 0..self.n {
                let theta = self.theta(i, x, z);
                let cv = cos(theta);
                let sn = sin(theta);
                let (u, v, up) = self.orbit(i, cv, sn, level);
                ux += u;
                uz += v;
                w += up;
                if self.b > 0 {
                    let rate = self.amp[i] * self.omega[i];
                    zx += rate * self.kx[i] * cv;
                    zz += rate * self.kz[i] * cv;
                    zw += rate * self.k[i] * self.coth[i] * sn;
                    if i < self.b {
                        c[i] = cv;
                        s[i] = sn;
                    }
                }
            }
            work.waves += self.n as f64;
            out[0] = ux;
            out[1] = uz;
            out[2] = w;
            if self.b > 0 {
                self.share_pairs(c, s);
                let ([fx, fz, fw, _], lanes) = unsafe { self.flow_at(c, s, level) };
                work.pairs += (self.b * (self.b + 1) / 2) as f64;
                work.lanes += lanes;
                out[3] = fx;
                out[4] = fz;
                out[5] = fw;
                out[6] = zx;
                out[7] = zz;
                out[8] = zw;
            }
            return;
        }
        let (px, pz, terms) = self.label(x, z);
        work.waves += terms + self.n as f64;
        // The bound waves read the unmoved place; a sea with them is never choppy, so (px, pz) is (x, z) there.
        let shared = self.chop == 0.0;
        let (mut zx, mut zz, mut zw) = (0.0, 0.0, 0.0);
        let pressure = mode == PRESSURE;
        let level = if y < 0.0 { if self.deep || y > -self.depth { y } else { -self.depth } } else { 0.0 };
        let (mut fx, mut fz, mut fw, mut tilt) = (0.0, 0.0, 0.0, 0.0);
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
                if self.grid {
                    v[1] += self.gx[i] * cv;
                    v[2] += self.gz[i] * cv;
                }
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
                if self.b > 0 {
                    let rate = a * om;
                    zx += rate * kx * cv;
                    zz += rate * kz * cv;
                    zw += rate * k * q * sn;
                }
            }
            out[0] = px;
            out[1] = pz;
            for (at, value) in v.into_iter().enumerate() {
                out[2 + at] = value;
            }
        } else {
            let (mut h, mut dynamic) = (0.0, 0.0);
            let mut from = 0;
            if self.b == 0 {
                // Two waves to a pair of lanes (lanes.rs): each lane holds the scalar loop's term for its wave, added
                // to the sums in wave order. The bound waves' loop below takes the rest (an odd last wave).
                let at = |row: Row, i: usize| unsafe { v128_load(row.0.add(i) as *const v128) };
                let (xv, zv, tv, lv) = (f64x2_splat(px), f64x2_splat(pz), f64x2_splat(self.t), f64x2_splat(level));
                let below = f64x2_splat(level + 2.0 * self.depth);
                while from + 1 < self.n {
                    let i = from;
                    let theta = turn2(f64x2_add(
                        f64x2_sub(
                            f64x2_add(f64x2_mul(at(self.kx, i), xv), f64x2_mul(at(self.kz, i), zv)),
                            f64x2_mul(at(self.omega, i), tv),
                        ),
                        at(self.phase, i),
                    ));
                    let cv = cos2(theta);
                    let amp = at(self.amp, i);
                    let rise = f64x2_mul(amp, cv);
                    if pressure {
                        let k = at(self.k, i);
                        let factor = if self.deep {
                            exp2(f64x2_mul(k, lv))
                        } else {
                            let bottom = match self.bottom {
                                Some(row) => at(row, i),
                                None => f64x2_add(
                                    f64x2_splat(1.0),
                                    exp2(f64x2_mul(f64x2_mul(f64x2_splat(-2.0), k), f64x2_splat(self.depth))),
                                ),
                            };
                            f64x2_div(f64x2_add(exp2(f64x2_mul(k, lv)), exp2(f64x2_mul(f64x2_neg(k), below))), bottom)
                        };
                        let term = f64x2_mul(f64x2_mul(f64x2_mul(amp, at(self.lift, i)), factor), cv);
                        h += f64x2_extract_lane::<0>(rise);
                        dynamic += f64x2_extract_lane::<0>(term);
                        h += f64x2_extract_lane::<1>(rise);
                        dynamic += f64x2_extract_lane::<1>(term);
                    } else {
                        h += f64x2_extract_lane::<0>(rise);
                        h += f64x2_extract_lane::<1>(rise);
                    }
                    from += 2;
                }
            }
            for i in from..self.n {
                let theta = self.theta(i, px, pz);
                let cv = cos(theta);
                h += self.amp[i] * cv;
                if pressure {
                    let k = self.k[i];
                    let factor = if self.deep {
                        exp(k * level)
                    } else {
                        let bottom = match self.bottom {
                            Some(row) => row[i],
                            None => 1.0 + exp(-2.0 * k * self.depth),
                        };
                        (exp(k * level) + exp(-k * (level + 2.0 * self.depth))) / bottom
                    };
                    dynamic += self.amp[i] * self.lift[i] * factor * cv;
                }
                if i < self.b && shared {
                    c[i] = cv;
                    s[i] = sin(theta);
                }
                if pressure && i < self.b {
                    // The paired waves' first-order velocity at the level (Bernoulli's |grad phi1|^2) and the pressure's
                    // d/dy at 0.
                    let (u, v, up) = self.orbit(i, cv, sin(theta), level);
                    fx += u;
                    fz += v;
                    fw += up;
                    tilt += ((self.amp[i] * self.lift[i] * self.k[i]) / self.coth[i]) * cv;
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
        self.share_pairs(c, s);
        let pairs = (self.b * (self.b + 1) / 2) as f64;
        let ([h2, dx2, dz2], lanes) =
            unsafe { if mode == SURFACE { self.bound_at::<true>(c, s) } else { self.bound_at::<false>(c, s) } };
        work.pairs += pairs;
        work.lanes += lanes;
        out[11] = h2;
        out[12] = if mode == SURFACE { dx2 } else { 0.0 };
        out[13] = if mode == SURFACE { dz2 } else { 0.0 };
        if mode == SURFACE || pressure {
            let ([ux2, uz2, w2, rate], more) = unsafe { self.flow_at(c, s, if pressure { level } else { 0.0 }) };
            work.pairs += pairs;
            work.lanes += more;
            if pressure {
                out[14] = rate;
                out[15] = fx;
                out[16] = fz;
                out[17] = fw;
                out[18] = tilt;
            } else {
                out[14] = ux2;
                out[15] = uz2;
                out[16] = w2;
                out[17] = zx;
                out[18] = zz;
                out[19] = zw;
            }
        }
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
    let grid = !job.grid.is_null();
    let block = Row(job.ride as *mut f64);
    let kind = if job.ride.is_null() { 0.0 } else { block[0] };
    let (uniform, varying) = (kind == 1.0, kind == 2.0);
    if !(kind == 0.0 || uniform || (varying && block[1] >= 2.0)) {
        return 1;
    }
    let blend = grid || varying;
    let stride = 2 * b + if blend { 4 * n } else { 0 } + if uniform { n } else if varying { 7 * n } else { 0 };
    let c = Row(unsafe { job.scratch.add(stride * part) });
    let s = Row(unsafe { c.0.add(b) });
    let local = Row(unsafe { c.0.add(2 * b) });
    let phases = Row(unsafe { local.0.add(if blend { 4 * n } else { 0 }) });
    // Over a varying current, the place's rows: kx, kz, k, sigma, coth, lift and the phases.
    let place = |at: usize| Row(unsafe { phases.0.add(at * n) });
    if uniform {
        // surface.ts `localize`: each wave's phase at the job's time, its seeded phase less its Doppler shift's turn.
        let (base, shift, mut into) = (row(5), Row(unsafe { block.0.add(1) }), phases);
        for i in 0..n {
            into[i] = base[i] - shift[i] * job.time;
        }
    }
    let sea = Sea {
        t: job.time,
        chop: job.chop,
        depth: job.depth,
        deep: !(job.depth < f64::INFINITY),
        n,
        b,
        amp: if blend { local } else { row(0) },
        kx: if varying { place(0) } else { row(1) },
        kz: if varying { place(1) } else { row(2) },
        k: if varying { place(2) } else { row(3) },
        omega: if varying { place(3) } else { row(4) },
        phase: if uniform { phases } else if varying { place(6) } else { row(5) },
        coth: if varying { place(4) } else { row(6) },
        lift: if varying { place(5) } else { row(7) },
        bottom: if varying { None } else { Some(row(8)) },
        plus,
        minus: Row(unsafe { plus.0.add(size) }),
        sum_potential: Row(unsafe { plus.0.add(2 * size) }),
        difference_potential: Row(unsafe { plus.0.add(3 * size) }),
        sum_image: Row(unsafe { plus.0.add(4 * size) }),
        difference_image: Row(unsafe { plus.0.add(5 * size) }),
        grid: blend,
        base: row(0),
        share: Row(unsafe { local.0.add(n) }),
        gx: Row(unsafe { local.0.add(2 * n) }),
        gz: Row(unsafe { local.0.add(3 * n) }),
    };
    let work = unsafe { &mut *job.work.add(part) };
    let nodes = Row(job.grid as *mut f64);
    if grid && !(nodes[0] >= 2.0 && nodes[1] >= 2.0 && nodes[4] > 0.0 && nodes[5] > 0.0) {
        return 1;
    }
    for at in lo..hi {
        let point = Row(unsafe { job.points.add(3 * at) } as *mut f64);
        let out = Row(unsafe { job.out.add(OUT * at) });
        if grid {
            sea.localize(point[0], point[1], nodes);
        }
        if varying {
            sea.ride_at(point[0], point[1], block, row(1), row(2), row(5), grid);
        }
        unsafe { sea.point(job.mode, point[0], point[1], point[2], c, s, out, work) };
    }
    0
}

/// Writes the staged waves' ninth row, each wave's 1 + e^(-2 k D) (the denominator of its depth factor, the same
/// expression the pressure sums wrote a point), once a staging instead of once a point. Safety: the loader stages the
/// nine rows the job names.
#[unsafe(no_mangle)]
unsafe extern "C" fn sea_surface_stage(job: &Job) -> u32 {
    let n = job.count as usize;
    if !(job.depth >= 0.0) {
        return 1;
    }
    let k = Row(unsafe { job.waves.add(3 * n) } as *mut f64);
    let mut bottom = Row(unsafe { job.waves.add(8 * n) } as *mut f64);
    for i in 0..n {
        bottom[i] = if job.depth < f64::INFINITY { 1.0 + exp(-2.0 * k[i] * job.depth) } else { 2.0 };
    }
    0
}
