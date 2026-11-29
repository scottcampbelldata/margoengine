//! Exterior ballistics (BREAK-04): the flight step of `@margoengine/physics/ballistics` (flight.ts `stepFlight`) for a
//! list of shots, operation for operation, so a shot flown here has the bits it has in TypeScript. The point mass and
//! the modified point mass (Lieske and Reiter 1966, BRL Report 1314; McCoy, "Modern Exterior Ballistics", 1999, ch. 5,
//! 8 and 9), the standard atmosphere and its station weather (ISO 2533; CIPM-2007) and the drag laws are flight.ts's,
//! air.ts's and drag.ts's; see their comments for the sources. Shots go two to a f64x2 pair: each lane is one shot, so
//! the Runge-Kutta stages and their sums are the scalar operations lane by lane. Stateless: every byte it reads or
//! writes is in the caller's regions. Stage 1 works a list of strikes instead (strike.rs, BREAK-05 point 6).
#![no_std]

mod strike;

use core::arch::wasm32::*;
use core::f64::consts::PI;
use core::num::NonZeroU64;
use margoengine_physics_kernel_common::atmosphere::{DRY_AIR_GAS_CONSTANT, air_density, standard_atmosphere};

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
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

const GAMMA: f64 = 1.4;
const MOST_PARTS: f64 = 1024.0;
/// CIPM-2007's molar gas constant and molar masses of dry air and water (air.ts).
const R: f64 = 8.314472;
const MA: f64 = 28.96546e-3;
const MV: f64 = 18.01528e-3;
const VAPOUR_LIGHTNESS: f64 = 1.0 - MV / MA;
/// Status of a job the caller laid out wrongly; a shot that cannot be stepped returns its index plus one instead.
const INVALID_JOB: u32 = u32::MAX;

/// A drag or slope table: its word offset in the tables region (Mach numbers, then the coefficients) and its rows; no
/// rows is no table.
#[repr(C)]
#[derive(Copy, Clone)]
struct Table {
    at: f64,
    rows: f64,
}

/// A `FlightModel` as the kernel reads it, 36 words (kernel.ts writes them).
#[repr(C)]
struct Model {
    k: f64,
    altitude: f64,
    sea_level: f64,
    gravity: [f64; 3],
    omega: [f64; 3],
    wind: [f64; 3],
    station: f64,
    warmer: f64,
    pressure: f64,
    vapour: f64,
    gas: f64,
    law: Table,
    bands: Table,
    spin: f64,
    q: f64,
    diameter: f64,
    axial_inertia: f64,
    lift: Table,
    overturning: Table,
    spin_damping: Table,
    magnus: Table,
    yaw_drag: Table,
    /// 1: the wind is the job's grid, read where the shot is; 0: the steady `wind`.
    grid: f64,
}

/// A wind grid (solver.ts `windAt`): `cells` samples of 5 words (velocity first) from `origin`, `spacing` apart, read
/// at a point plus `shift` (the grid's frame less the shots', m).
#[repr(C)]
pub struct Grid {
    samples: *const f64,
    _pad: u32,
    cells: [f64; 3],
    origin: [f64; 3],
    spacing: [f64; 3],
    shift: [f64; 3],
}

#[repr(C)]
pub struct Job {
    models: *const Model,
    tables: *const f64,
    shot_model: *const u32,
    states: *mut [f64; 8],
    steps: *mut u32,
    work: *mut [f64; 4],
    count: u32,
    grid: *const Grid,
    dt: f64,
}

const _: [(); 288] = [(); core::mem::size_of::<Model>()];
const _: [(); 40] = [(); core::mem::size_of::<Job>()];
const _: [(); 104] = [(); core::mem::size_of::<Grid>()];

#[inline]
pub(crate) fn sqrt(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}

#[inline]
fn ceil(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_ceil(f64x2_splat(x)))
}

#[inline]
fn floor(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_floor(f64x2_splat(x)))
}

#[inline]
fn pair(a: f64, b: f64) -> v128 {
    f64x2_replace_lane::<1>(f64x2_splat(a), b)
}

#[inline]
fn lane(v: v128, one: bool) -> f64 {
    if one { f64x2_extract_lane::<1>(v) } else { f64x2_extract_lane::<0>(v) }
}

// drag.ts dragCoefficient: linear between the rows either side of `mach`, held at the ends.
unsafe fn coefficient(tables: *const f64, t: Table, mach: f64) -> f64 {
    let (at, n) = (t.at as usize, t.rows as usize);
    let (m, c) = unsafe { (tables.add(at), tables.add(at + n)) };
    let last = n - 1;
    unsafe {
        if !(mach > 0.0) {
            return *c;
        }
        if mach >= *m.add(last) {
            return *c.add(last);
        }
        let (mut lo, mut hi) = (0usize, last);
        while hi - lo > 1 {
            let mid = (lo + hi) >> 1;
            if *m.add(mid) <= mach {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        *c.add(lo) + ((*c.add(hi) - *c.add(lo)) * (mach - *m.add(lo))) / (*m.add(hi) - *m.add(lo))
    }
}

// air.ts moistAirDensity: CIPM-2007 with its compressibility factor.
fn moist_air_density(p: f64, temperature: f64, x: f64) -> f64 {
    let t = temperature - 273.15;
    let z = 1.0
        - (p / temperature)
            * (1.58123e-6 - 2.9331e-8 * t + 1.1043e-10 * t * t + (5.707e-6 - 2.051e-8 * t) * x
                + (1.9898e-4 - 2.376e-6 * t) * x * x)
        + ((p * p) / (temperature * temperature)) * (1.83e-11 - 0.765e-8 * x * x);
    ((p * MA) / (z * R * temperature)) * (1.0 - x * VAPOUR_LIGHTNESS)
}

// solver.ts windAt: trilinear between the samples, the nearest face's outside the grid, the operations in its order
// (a coordinate that is not a number gives a wind that is not one, as there).
unsafe fn grid_wind(g: &Grid, x: f64, y: f64, z: f64) -> [f64; 3] {
    let (p, mut i0, mut fr) = ([x, y, z], [0.0; 3], [0.0; 3]);
    for a in 0..3 {
        let n = g.cells[a];
        let v = (p[a] + g.shift[a] - g.origin[a]) / g.spacing[a];
        if v.is_nan() {
            return [f64::NAN; 3];
        }
        let v = if v > 0.0 { v } else { 0.0 };
        let u = if v < n - 1.0 { v } else { n - 1.0 };
        let top = if n - 2.0 > 0.0 { n - 2.0 } else { 0.0 };
        let base = floor(u);
        let i = if base < top { base } else { top };
        i0[a] = i;
        fr[a] = if n > 1.0 { u - i } else { 0.0 };
    }
    let (nx, ny) = (g.cells[0], g.cells[1]);
    let mut out = [0.0; 3];
    for c in 0..8u32 {
        let (dx, dy, dz) = (c & 1, (c >> 1) & 1, c >> 2);
        let pick = |d: u32, f: f64| if d != 0 { f } else { 1.0 - f };
        let weight = pick(dx, fr[0]) * pick(dy, fr[1]) * pick(dz, fr[2]);
        if weight == 0.0 {
            continue;
        }
        let o = ((i0[0] + dx as f64 + nx * (i0[1] + dy as f64 + ny * (i0[2] + dz as f64))) * 5.0) as usize;
        for (k, word) in out.iter_mut().enumerate() {
            *word += weight * unsafe { *g.samples.add(o + k) };
        }
    }
    out
}

// flight.ts rate: d(position, velocity, spin)/dt into `out`; returns the drag's rate, 1/s.
#[allow(clippy::too_many_arguments)]
unsafe fn rate(
    f: &Model,
    tables: *const f64,
    grid: *const Grid,
    at: [f64; 3],
    vx: f64,
    vy: f64,
    vz: f64,
    p: f64,
    out: &mut [f64; 7],
) -> f64 {
    let w = if f.grid != 0.0 { unsafe { grid_wind(&*grid, at[0], at[1], at[2]) } } else { f.wind };
    let y = at[1];
    let (rx, ry, rz) = (vx - w[0], vy - w[1], vz - w[2]);
    let speed = sqrt(rx * rx + ry * ry + rz * rz);
    let (mut temperature, mut pressure) = standard_atmosphere(f.altitude + y, f.sea_level, 11000.0);
    let (mach, rho);
    if f.station != 0.0 {
        temperature += f.warmer;
        pressure *= f.pressure;
        mach = speed / sqrt(GAMMA * f.gas * temperature);
        rho = moist_air_density(pressure, temperature, f.vapour);
    } else {
        mach = speed / sqrt(GAMMA * DRY_AIR_GAS_CONSTANT * temperature);
        rho = air_density(temperature, pressure);
    }
    let mut k = f.k;
    if f.bands.rows > 0.0 {
        let (b, len) = (unsafe { tables.add(f.bands.at as usize) }, 2 * f.bands.rows as usize);
        let mut i = 0;
        while i + 2 < len && speed < unsafe { *b.add(i) } {
            i += 2;
        }
        k = unsafe { *b.add(i + 1) };
    }
    let mut drag = k * rho * unsafe { coefficient(tables, f.law, mach) } * speed;
    let (o, g) = (&f.omega, &f.gravity);
    let ax = g[0] - 2.0 * (o[1] * vz - o[2] * vy);
    let ay = g[1] - 2.0 * (o[2] * vx - o[0] * vz);
    let az = g[2] - 2.0 * (o[0] * vy - o[1] * vx);
    let (mut lx, mut ly, mut lz, mut dp) = (0.0, 0.0, 0.0, 0.0);
    if f.spin != 0.0 && p != 0.0 && speed > 0.0 {
        let d = f.diameter;
        let v2 = speed * speed;
        let q = f.q * rho;
        let area = (PI / 4.0) * d * d;
        let c = (-2.0 * f.axial_inertia * p)
            / (rho * area * d * v2 * v2 * unsafe { coefficient(tables, f.overturning, mach) });
        let yx = c * (ry * az - rz * ay);
        let yy = c * (rz * ax - rx * az);
        let yz = c * (rx * ay - ry * ax);
        let yaw2 = yx * yx + yy * yy + yz * yz;
        let lift = q * unsafe { coefficient(tables, f.lift, mach) } * v2;
        lx = lift * yx;
        ly = lift * yy;
        lz = lift * yz;
        if f.magnus.rows > 0.0 {
            let m = -q * d * p * unsafe { coefficient(tables, f.magnus, mach) };
            lx += m * (yy * rz - yz * ry);
            ly += m * (yz * rx - yx * rz);
            lz += m * (yx * ry - yy * rx);
        }
        if f.yaw_drag.rows > 0.0 {
            drag += q * unsafe { coefficient(tables, f.yaw_drag, mach) } * yaw2 * speed;
        }
        if f.spin_damping.rows > 0.0 {
            dp = (rho * area * d * d * speed * unsafe { coefficient(tables, f.spin_damping, mach) } * p)
                / (2.0 * f.axial_inertia);
        }
    }
    out[0] = vx;
    out[1] = vy;
    out[2] = vz;
    out[3] = g[0] - drag * rx - 2.0 * (o[1] * vz - o[2] * vy) + lx;
    out[4] = g[1] - drag * ry - 2.0 * (o[2] * vx - o[0] * vz) + ly;
    out[5] = g[2] - drag * rz - 2.0 * (o[0] * vy - o[1] * vx) + lz;
    out[6] = dp;
    drag
}

/// One or two shots in the lanes of a pair (`two` false: lane 1 repeats lane 0).
struct Lanes<'a> {
    models: [&'a Model; 2],
    tables: *const f64,
    grid: *const Grid,
    two: bool,
}

impl Lanes<'_> {
    // The rate at the lanes' state `s` (x, y, z, vx, vy, vz, t, p), into `k`.
    unsafe fn rate(&self, s: &[v128; 8], k: &mut [v128; 7]) {
        let mut out = [[0.0; 7]; 2];
        for one in [false, true] {
            if one && !self.two {
                out[1] = out[0];
                break;
            }
            let at = |w: usize| lane(s[w], one);
            unsafe {
                let place = [at(0), at(1), at(2)];
                let (m, k) = (self.models[one as usize], &mut out[one as usize]);
                rate(m, self.tables, self.grid, place, at(3), at(4), at(5), at(7), k)
            };
        }
        for w in 0..7 {
            k[w] = pair(out[0][w], out[1][w]);
        }
    }

    // flight.ts advance: one Runge-Kutta step of `dt` for both lanes, the rate at the start already in `k1`.
    unsafe fn advance(&self, s: &mut [v128; 8], k1: &[v128; 7], dt: f64) {
        let offset = |k: &[v128; 7], h: v128| -> [v128; 8] {
            let mut stage = [f64x2_splat(0.0); 8];
            for w in 0..6 {
                stage[w] = f64x2_add(s[w], f64x2_mul(h, k[w]));
            }
            stage[6] = f64x2_add(s[6], h);
            stage[7] = f64x2_add(s[7], f64x2_mul(h, k[6]));
            stage
        };
        let (half, whole) = (f64x2_splat(dt / 2.0), f64x2_splat(dt));
        let (mut k2, mut k3, mut k4) = ([f64x2_splat(0.0); 7], [f64x2_splat(0.0); 7], [f64x2_splat(0.0); 7]);
        unsafe {
            self.rate(&offset(k1, half), &mut k2);
            self.rate(&offset(&k2, half), &mut k3);
            self.rate(&offset(&k3, whole), &mut k4);
        }
        let (sixth, two) = (f64x2_splat(dt / 6.0), f64x2_splat(2.0));
        let sum = |w: usize| {
            let a = f64x2_add(f64x2_add(f64x2_add(k1[w], f64x2_mul(two, k2[w])), f64x2_mul(two, k3[w])), k4[w]);
            f64x2_mul(sixth, a)
        };
        let p = s[7];
        for w in 0..6 {
            s[w] = f64x2_add(s[w], sum(w));
        }
        s[6] = f64x2_add(s[6], whole);
        // A point mass keeps its eighth word as it was.
        let spun = f64x2_add(p, sum(6));
        let keep = |one: bool| if self.models[one as usize].spin != 0.0 { lane(spun, one) } else { lane(p, one) };
        s[7] = pair(keep(false), keep(true));
    }
}

/// What one participant did: shots stepped, Runge-Kutta steps, rate evaluations, steps run two shots to a pair.
#[derive(Default)]
struct Work {
    shots: f64,
    steps: f64,
    rates: f64,
    paired: f64,
}

impl Job {
    unsafe fn model(&self, shot: usize) -> &Model {
        unsafe { &*self.models.add(*self.shot_model.add(shot) as usize) }
    }

    // stepFlight's first rate and the parts the step is cut into, or None where it cannot follow the drag.
    unsafe fn parts(&self, f: &Model, s: &[f64; 8], k1: &mut [f64; 7]) -> Option<f64> {
        let p = if f.spin != 0.0 { s[7] } else { 0.0 };
        let r = unsafe { rate(f, self.tables, self.grid, [s[0], s[1], s[2]], s[3], s[4], s[5], p, k1) };
        let c = ceil(r * self.dt);
        if c.is_nan() {
            return None;
        }
        let parts = if c > 1.0 { c } else { 1.0 };
        if parts <= MOST_PARTS { Some(parts) } else { None }
    }

    // stepFlight for the shots in `lanes`: `parts` Runge-Kutta steps of dt / parts, then the clock set to its end.
    unsafe fn fly(&self, lanes: &Lanes<'_>, shots: [usize; 2], first: [[f64; 7]; 2], parts: f64) {
        let state = |one: bool| unsafe { *self.states.add(shots[one as usize]) };
        let (a, b) = (state(false), state(true));
        let mut s = [f64x2_splat(0.0); 8];
        for w in 0..8 {
            s[w] = pair(a[w], b[w]);
        }
        let end = f64x2_add(s[6], f64x2_splat(self.dt));
        let mut k1 = [f64x2_splat(0.0); 7];
        for w in 0..7 {
            k1[w] = pair(first[0][w], first[1][w]);
        }
        let h = self.dt / parts;
        for i in 0..parts as u32 {
            if i > 0 {
                unsafe { lanes.rate(&s, &mut k1) };
            }
            unsafe { lanes.advance(&mut s, &k1, h) };
        }
        s[6] = end;
        for one in [false, true] {
            if one && !lanes.two {
                break;
            }
            let mut out = [0.0; 8];
            for (w, word) in out.iter_mut().enumerate() {
                *word = lane(s[w], one);
            }
            unsafe {
                *self.states.add(shots[one as usize]) = out;
                *self.steps.add(shots[one as usize]) = parts as u32;
            }
        }
    }

    // Steps shots first..end, two at a time where both are cut into the same parts; 0, or a failed shot plus one.
    unsafe fn run(&self, first: usize, end: usize, part: usize) -> u32 {
        let mut work = Work { shots: (end - first) as f64, ..Work::default() };
        let mut i = first;
        while i < end {
            let a = unsafe { self.model(i) };
            let mut ka = [0.0; 7];
            let Some(pa) = (unsafe { self.parts(a, &*self.states.add(i), &mut ka) }) else {
                return i as u32 + 1;
            };
            if i + 1 < end {
                let b = unsafe { self.model(i + 1) };
                let mut kb = [0.0; 7];
                let Some(pb) = (unsafe { self.parts(b, &*self.states.add(i + 1), &mut kb) }) else {
                    return i as u32 + 2;
                };
                if pa == pb {
                    let lanes = Lanes { models: [a, b], tables: self.tables, grid: self.grid, two: true };
                    unsafe { self.fly(&lanes, [i, i + 1], [ka, kb], pa) };
                    work.steps += 2.0 * pa;
                    work.paired += pa;
                    i += 2;
                    continue;
                }
            }
            let lanes = Lanes { models: [a, a], tables: self.tables, grid: self.grid, two: false };
            unsafe { self.fly(&lanes, [i, i], [ka, ka], pa) };
            work.steps += pa;
            i += 1;
        }
        work.rates = 4.0 * work.steps;
        if !self.work.is_null() {
            unsafe { *self.work.add(part) = [work.shots, work.steps, work.rates, work.paired] };
        }
        0
    }
}

const _: [(); 16] = [(); core::mem::size_of::<strike::StrikeJob>()];

/// Stage 0 steps this participant's share of the shots, stage 1 works its share of the strikes (job a `StrikeJob`), the
/// list cut in `parts` contiguous ranges in order: 0 after a complete share, a shot or strike that cannot be worked
/// plus one, or `INVALID_JOB`.
///
/// # Safety
/// `job` and every region it names are the caller's, laid out as kernel.ts writes them; the parts write disjoint rows.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ballistics_thread_phase(job: &Job, stage: u32, part: u32, parts: u32) -> u32 {
    let Some(divisor) = NonZeroU64::new(u64::from(parts)) else {
        return INVALID_JOB;
    };
    if stage == 1 && part < parts {
        return unsafe { strike::run(&*(job as *const Job as *const strike::StrikeJob), part, parts) };
    }
    if stage != 0 || part >= parts || !(job.dt > 0.0 && job.dt.is_finite()) {
        return INVALID_JOB;
    }
    let count = u64::from(job.count);
    let first = (count * u64::from(part) / divisor) as usize;
    let end = (count * u64::from(part + 1) / divisor) as usize;
    unsafe { job.run(first, end, part as usize) }
}
