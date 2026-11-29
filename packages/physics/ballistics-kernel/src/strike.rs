//! Terminal ballistics (BREAK-05 point 6): the strike laws of `@margoengine/physics/ballistics` for a list of strikes,
//! operation for operation, so a strike worked here has the bits it has in TypeScript. The laws and their sources are
//! penetration.ts's (Didion's Metz law, Forrestal et al.'s concrete and crater), plate.ts's (thin-layer cavity
//! expansion through a metal plate) and ricochet.ts's (the glance of a ball off water, ground or a plank); see their
//! comments. Every row is independent, so the list is cut in contiguous ranges, one a participant. Tables are built on
//! the stack, never in a data segment: the kernel stays stateless.
use crate::sqrt;
use core::f64::consts::PI;
use margoengine_physics_kernel_common::pinned::{cos, exp, ln, sin};

/// f64 words of a strike's row in, and of its result out (kernel.ts writes and reads them).
pub const IN_WORDS: usize = 24;
pub const OUT_WORDS: usize = 8;
/// The laws, in kernel.ts's order: penetration, residualSpeed, passageTime, ballisticLimit, plateResidualSpeed,
/// plateBallisticLimit, ricochet, passage.
pub const LAWS: usize = 8;

#[repr(C)]
pub struct StrikeJob {
    input: *const [f64; IN_WORDS],
    output: *mut [f64; OUT_WORDS],
    work: *mut [f64; 2 * LAWS],
    count: u32,
}

const ROOT3: f64 = 1.732_050_807_568_877_2;
const PIO2_1: f64 = 1.570_796_326_734_125_6;
const PIO2_2: f64 = 6.077_100_506_303_966e-11;

// JavaScript's Math.min and Math.max: NaN wins, and -0 is below +0.
fn jmin(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == b && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

fn jmax(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == b && a.is_sign_positive()) {
        a
    } else {
        b
    }
}

// @margoengine/math/pinned atan: two halvings to |t| <= 0.2 and 13 odd terms of the series there.
fn atan(x: f64) -> f64 {
    if x.is_nan() {
        return x;
    }
    let a = if x < 0.0 { -x } else { x };
    if a == f64::INFINITY {
        return if x < 0.0 { -(PIO2_1 + PIO2_2) } else { PIO2_1 + PIO2_2 };
    }
    let inverted = a > 1.0;
    let t0 = if inverted { 1.0 / a } else { a };
    let t1 = t0 / (1.0 + sqrt(1.0 + t0 * t0));
    let t = t1 / (1.0 + sqrt(1.0 + t1 * t1));
    let t2 = t * t;
    let mut s = 1.0 / 25.0;
    for k in (0..=11).rev() {
        s = 1.0 / (2 * k + 1) as f64 - t2 * s;
    }
    let core = 4.0 * (t * s);
    let r = if inverted { PIO2_1 - core + PIO2_2 } else { core };
    if x < 0.0 { -r } else { r }
}

fn atan2(y: f64, x: f64) -> f64 {
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    let pi = 2.0 * (PIO2_1 + PIO2_2);
    if x == 0.0 {
        return if y > 0.0 {
            PIO2_1 + PIO2_2
        } else if y < 0.0 {
            -(PIO2_1 + PIO2_2)
        } else {
            y
        };
    }
    let r = atan(y / x);
    if x > 0.0 {
        r
    } else if y < 0.0 {
        r - pi
    } else {
        r + pi
    }
}

/// A row's target: a medium's two constants and crater, and a plate's cavity law when it is one.
struct Target {
    strength: f64,
    inertia: f64,
    crater: f64,
    plate: bool,
    statical: f64,
    front: f64,
    wave: f64,
    plastic: f64,
    elastic: f64,
    density: f64,
    rated: bool,
    stress: f64,
    exponent: f64,
    reference: f64,
}

/// A row's shot: its mass, diameter and calibre-radius-head, if it has one.
struct Shot {
    mass: f64,
    diameter: f64,
    crh: Option<f64>,
}

/// What a strike asks: penetration.ts's law with its shot, its speed and up to three more arguments.
struct Ask {
    target: Target,
    shot: Shot,
    args: [f64; 4],
}

fn ask(row: &[f64; IN_WORDS]) -> Ask {
    Ask {
        target: Target {
            strength: row[1],
            inertia: row[2],
            crater: row[3],
            plate: row[12] != 0.0,
            statical: row[13],
            front: row[14],
            wave: row[15],
            plastic: row[16],
            elastic: row[17],
            density: row[18],
            rated: row[19] != 0.0,
            stress: row[20],
            exponent: row[21],
            reference: row[22],
        },
        shot: Shot { mass: row[4], diameter: row[5], crh: if row[11] != 0.0 { Some(row[6]) } else { None } },
        args: [row[7], row[8], row[9], row[10]],
    }
}

// penetration.ts reach: the shot's cross-section over its mass, None where TypeScript refuses it.
fn reach(shot: &Shot, speed: f64) -> Option<f64> {
    let (m, d) = (shot.mass, shot.diameter);
    if !(m > 0.0 && m <= 1e6) || !(d > 0.0 && d <= 10.0) || !(speed >= 0.0 && speed <= 1000.0) {
        return None;
    }
    Some((PI * d * d) / (4.0 * m))
}

fn nose_factor(crh: f64) -> f64 {
    let r = 2.0 * jmax(crh, 1.0);
    2.0 * r * r * ln(r / (r - 1.0)) - 2.0 * r - 1.0
}

fn nose(shot: &Shot, target: &Target) -> Option<f64> {
    if let Some(psi) = shot.crh
        && !(psi >= 0.5 && psi <= 20.0)
    {
        return None;
    }
    if target.plate {
        return Some(2.0 * nose_factor(shot.crh.unwrap_or(1.0)));
    }
    let Some(psi) = shot.crh else {
        return Some(1.0);
    };
    Some((8.0 * psi - 1.0) / (12.0 * psi * psi))
}

/// penetration.ts law: k, a, b, z, w2, v1.
struct Law {
    k: f64,
    a: f64,
    b: f64,
    z: f64,
    w2: f64,
    v1: f64,
}

fn law(t: &Target, shot: &Shot, speed: f64) -> Option<Law> {
    let k = reach(shot, speed)?;
    let (a, b, z) = (t.strength, t.inertia * nose(shot, t)?, t.crater * shot.diameter);
    if !(z > 0.0) {
        return Some(Law { k, a, b, z: 0.0, w2: 0.0, v1: speed });
    }
    let v12 = (speed * speed - z * k * a) / (1.0 + z * k * b);
    let v1 = if v12 > 0.0 { sqrt(v12) } else { 0.0 };
    Some(Law { k, a, b, z, w2: (k * (a + b * v1 * v1)) / z, v1 })
}

fn passage_time(t: &Target, shot: &Shot, speed: f64, left: f64) -> Option<f64> {
    let Law { k, a, b, z, w2, v1 } = law(t, shot, speed)?;
    if !(left > 0.0 && left <= speed) {
        return None;
    }
    let (mut time, mut v) = (0.0, speed);
    if z > 0.0 {
        let w = sqrt(w2);
        if left >= v1 {
            return Some(atan2(sqrt(speed * speed - left * left), left) / w);
        }
        time = atan2(z * w, v1) / w;
        v = v1;
    }
    if !(a > 0.0) {
        return Some(time + (1.0 / left - 1.0 / v) / (k * b));
    }
    let s = sqrt(b / a);
    Some(time + (atan(v * s) - atan(left * s)) / (k * sqrt(a * b)))
}

fn penetration(t: &Target, shot: &Shot, speed: f64) -> Option<(f64, f64)> {
    let Law { k, a, b, z, w2, v1 } = law(t, shot, speed)?;
    if !(a > 0.0) {
        return Some(if speed > 0.0 { (f64::INFINITY, f64::INFINITY) } else { (0.0, 0.0) });
    }
    if !(speed > 0.0) {
        return Some((0.0, 0.0));
    }
    let w = sqrt(w2);
    if z > 0.0 && !(v1 > 0.0) {
        return Some((speed / w, PI / (2.0 * w)));
    }
    let crater = if z > 0.0 { atan2(z * w, v1) / w } else { 0.0 };
    Some((z + ln(1.0 + (b * v1 * v1) / a) / (2.0 * b * k), crater + atan(v1 * sqrt(b / a)) / (k * sqrt(a * b))))
}

fn residual_speed(t: &Target, shot: &Shot, speed: f64, thickness: f64) -> Option<f64> {
    let Law { k, a, b, z, w2, v1 } = law(t, shot, speed)?;
    if !(thickness >= 0.0) {
        return None;
    }
    if z > 0.0 && thickness <= z {
        let v2 = speed * speed - w2 * thickness * thickness;
        return Some(if v2 > 0.0 { sqrt(v2) } else { 0.0 });
    }
    let q = a / b;
    let v2 = (v1 * v1 + q) * exp(-2.0 * b * k * (thickness - z)) - q;
    Some(if v2 > 0.0 { sqrt(v2) } else { 0.0 })
}

fn ballistic_limit(t: &Target, shot: &Shot, thickness: f64) -> Option<f64> {
    let Law { k, a, b, z, .. } = law(t, shot, 0.0)?;
    if !(thickness >= 0.0 && thickness <= 1e4) {
        return None;
    }
    if !(a > 0.0) {
        return Some(0.0);
    }
    if thickness <= z {
        return Some(thickness * sqrt((k * a) / z));
    }
    let v12 = (a / b) * (exp(2.0 * b * k * (thickness - z)) - 1.0);
    Some(sqrt(v12 * (1.0 + z * k * b) + z * k * a))
}

// plate.ts cavityStress.
fn cavity_stress(t: &Target, speed: f64, radius: f64) -> f64 {
    if !(speed > 0.0) {
        return t.statical;
    }
    let q = (t.front * speed) / t.wave;
    let d = if q < 1.0 {
        let s = sqrt(1.0 - q * q);
        if s > 1e-6 { ln((1.0 + s) / q) / s } else { 1.0 }
    } else {
        let s = sqrt(q * q - 1.0);
        if s > 1e-6 { atan(s) / s } else { 1.0 }
    };
    let mut sigma = t.statical + t.density * speed * speed * (t.plastic + t.elastic * d);
    if t.rated && t.stress > 0.0 {
        let (b, xc) = (t.exponent, 1.0 / (t.front * t.front));
        sigma += ((t.stress / ROOT3)
            * exp(b * ln((2.0 * speed) / (ROOT3 * radius * t.reference)))
            * (1.0 - exp(b * ln(xc))))
            / b;
    }
    sigma
}

/// A plate strike's cavity-stress evaluations, the plate law's work count.
struct Plate<'a> {
    target: &'a Target,
    crh: f64,
    radius: f64,
    per_area: f64,
    evaluations: f64,
}

impl Plate<'_> {
    // plate.ts noseStress: 8-point Gauss-Legendre on each half of [0, 1], the points written out in its order.
    fn nose_stress(&mut self, v: f64) -> f64 {
        let r = 2.0 * jmax(self.crh, 1.0);
        let mut f = 0.0;
        for half in 0..2 {
            let mut add = |g: f64, weight: f64| {
                let x = 0.25 * (g + 1.0) + 0.5 * half as f64;
                let w = x + r - 1.0;
                let s = sqrt(jmax((r * r) / (w * w) - 1.0, 0.0));
                f += 0.25 * weight * 2.0 * x * cavity_stress(self.target, v * s, self.radius);
            };
            add(-0.960289856497536, 0.1012285362903763);
            add(-0.7966664774136267, 0.2223810344533745);
            add(-0.525532409916329, 0.3137066458778873);
            add(-0.1834346424956498, 0.362683783378362);
            add(0.1834346424956498, 0.362683783378362);
            add(0.525532409916329, 0.3137066458778873);
            add(0.7966664774136267, 0.2223810344533745);
            add(0.960289856497536, 0.1012285362903763);
        }
        self.evaluations += 16.0;
        f
    }

    // plate.ts crossing: Simpson over 64 panels of (m / A) u du / sigma(u), or with `time` of (m / A) du / sigma(u).
    fn crossing(&mut self, v1: f64, v0: f64, time: bool) -> f64 {
        let h = (v0 - v1) / 64.0;
        let mut d = 0.0;
        for i in 0..=64u32 {
            let u = v1 + i as f64 * h;
            let weight = if i == 0 || i == 64 {
                1.0
            } else if i % 2 == 1 {
                4.0
            } else {
                2.0
            };
            d += (weight * if time { 1.0 } else { u }) / self.nose_stress(u);
        }
        (self.per_area * d * h) / 3.0
    }
}

// plate.ts load: the plate's checks and the shot's mass over its base area.
fn load<'a>(t: &'a Target, shot: &Shot, speed: f64) -> Option<Plate<'a>> {
    let (m, d, crh) = (shot.mass, shot.diameter, shot.crh);
    if !t.plate
        || !(m > 0.0 && m <= 1e6)
        || !(d > 0.0 && d <= 10.0)
        || !(speed >= 0.0 && speed <= 2000.0)
        || crh.is_some_and(|c| !(c >= 0.5 && c <= 20.0))
    {
        return None;
    }
    let crh = crh.unwrap_or(0.5);
    Some(Plate { target: t, crh, radius: d / 2.0, per_area: m / ((PI * d * d) / 4.0), evaluations: 0.0 })
}

fn plate_residual_speed(t: &Target, shot: &Shot, speed: f64, thickness: f64) -> Option<(f64, f64)> {
    let mut p = load(t, shot, speed)?;
    if !(thickness >= 0.0 && thickness <= 10.0) {
        return None;
    }
    if !(speed > 0.0) {
        return Some((0.0, 0.0));
    }
    let total = p.crossing(0.0, speed, false);
    if total <= thickness {
        return Some((0.0, p.evaluations));
    }
    let (mut lo, mut hi, mut v) = (0.0, speed, speed * sqrt(1.0 - thickness / total));
    for _ in 0..40 {
        let miss = p.crossing(v, speed, false) - thickness;
        if miss > 0.0 {
            lo = v;
        } else {
            hi = v;
        }
        if miss.abs() <= 1e-12 * (thickness + 1e-9) || hi - lo <= 1e-12 * speed {
            break;
        }
        let next = v + miss / ((p.per_area * jmax(v, 1e-9)) / p.nose_stress(v));
        v = if next > lo && next < hi { next } else { 0.5 * (lo + hi) };
    }
    Some((v, p.evaluations))
}

fn plate_penetration(t: &Target, shot: &Shot, speed: f64) -> Option<(f64, f64, f64)> {
    let mut p = load(t, shot, speed)?;
    if !(speed > 0.0) {
        return Some((0.0, 0.0, 0.0));
    }
    let depth = p.crossing(0.0, speed, false);
    let time = p.crossing(0.0, speed, true);
    Some((depth, time, p.evaluations))
}

fn plate_passage_time(t: &Target, shot: &Shot, speed: f64, left: f64) -> Option<(f64, f64)> {
    let mut p = load(t, shot, speed)?;
    if !(left > 0.0 && left <= speed) {
        return None;
    }
    let time = p.crossing(left, speed, true);
    Some((time, p.evaluations))
}

fn plate_ballistic_limit(t: &Target, shot: &Shot, thickness: f64) -> Option<(f64, f64)> {
    let mut p = load(t, shot, 0.0)?;
    if !(thickness >= 0.0 && thickness <= 10.0) {
        return None;
    }
    if p.crossing(0.0, 2000.0, false) < thickness {
        return Some((f64::INFINITY, p.evaluations));
    }
    let (mut lo, mut hi) = (0.0, 2000.0);
    for _ in 0..48 {
        let mid = 0.5 * (lo + hi);
        if p.crossing(0.0, mid, false) < thickness {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Some((0.5 * (lo + hi), p.evaluations))
}

const RINGS: u32 = 16;
const SPOKES: usize = 16;
const MOST_STEPS: u32 = 200_000;
const DEPTH_STEP: f64 = 0.02;
const SPEED_STEP: f64 = 0.02;
const SWING_STEP: f64 = 0.3;

/// ricochet.ts's glance: the medium, the ball and the cosines round its rings.
struct Glance {
    a: f64,
    b2: f64,
    r: f64,
    per_mass: f64,
    t: f64,
    cosines: [f64; SPOKES],
    // The tier: ricochet.ts `ring` at fast, `push` at high.
    fast: bool,
}

impl Glance {
    // ricochet.ts push: the medium's force over the ball's mass, lowest point h above the surface, moving (vx, vy).
    fn push(&self, h: f64, vx: f64, vy: f64) -> (f64, f64) {
        if self.fast {
            return self.ring(h, vx, vy);
        }
        let (a, b2, r) = (self.a, self.b2, self.r);
        let wl = jmax(-(h + self.t) / r, 0.0);
        let wh = jmin(-h / r, 2.0);
        let (mut fx, mut fy) = (0.0, 0.0);
        if wl < wh {
            let dw = (wh - wl) / RINGS as f64;
            for i in 0..RINGS {
                let w = wl + (i as f64 + 0.5) * dw;
                let u = 1.0 - w;
                let s = sqrt(w * (2.0 - w));
                for c in self.cosines {
                    let into = vx * s * c - vy * u;
                    if into > 0.0 {
                        let p = a + b2 * into * into;
                        fx -= p * s * c;
                        fy += p * u;
                    }
                }
            }
            let area = ((2.0 * r * r * dw * PI) / SPOKES as f64) * self.per_mass;
            fx *= area;
            fy *= area;
        }
        (fx, fy)
    }

    // ricochet.ts ring: each ring in closed form round it, 8-point Gauss-Legendre on each half of the wetted band.
    fn ring(&self, h: f64, vx: f64, vy: f64) -> (f64, f64) {
        let (a, b2, r) = (self.a, self.b2, self.r);
        let wl = jmax(-(h + self.t) / r, 0.0);
        let wh = jmin(-h / r, 2.0);
        let (mut fx, mut fy) = (0.0, 0.0);
        if wl < wh {
            let q = 0.25 * (wh - wl);
            let side = if vx < 0.0 { -1.0 } else { 1.0 };
            let points = [
                (-0.960289856497536, 0.1012285362903763),
                (-0.7966664774136267, 0.2223810344533745),
                (-0.525532409916329, 0.3137066458778873),
                (-0.1834346424956498, 0.362683783378362),
                (0.1834346424956498, 0.362683783378362),
                (0.525532409916329, 0.3137066458778873),
                (0.7966664774136267, 0.2223810344533745),
                (0.960289856497536, 0.1012285362903763),
            ];
            for half in 0..2 {
                for (x, weight) in points {
                    let w = wl + q * (x + 1.0 + 2.0 * half as f64);
                    let u = 1.0 - w;
                    let s = sqrt(w * (2.0 - w));
                    let al = side * vx * s;
                    let be = vy * u;
                    if !(al > be) {
                        continue;
                    }
                    let c = if al > -be { be / al } else { -1.0 };
                    let sn = sqrt(1.0 - c * c);
                    let f0 = atan2(sn, c);
                    let j1 = 2.0 * sn;
                    let j2 = f0 + sn * c;
                    let j3 = j1 - (j1 * sn * sn) / 3.0;
                    fx -= weight * side * s * (a * j1 + b2 * (al * al * j3 - 2.0 * al * be * j2 + be * be * j1));
                    fy += weight * u * (2.0 * a * f0 + b2 * (al * al * j2 - 2.0 * al * be * j1 + 2.0 * be * be * f0));
                }
            }
            let area = r * r * q * self.per_mass;
            fx *= area;
            fy *= area;
        }
        (fx, fy)
    }

    // ricochet.ts level: the shallowest depth that holds the ball's weight moving level at vx; NaN where none does.
    fn level(&self, vx: f64, gravity: f64) -> f64 {
        let (mut lo, mut hi) = (f64::NAN, 0.0);
        for k in 1..=32u32 {
            let hk = (-2.0 * self.r * k as f64) / 32.0;
            if self.push(hk, vx, 0.0).1 >= gravity {
                lo = hk;
                break;
            }
            hi = hk;
        }
        if lo.is_nan() {
            return lo;
        }
        for _ in 0..48 {
            let m = 0.5 * (lo + hi);
            if self.push(m, vx, 0.0).1 >= gravity {
                lo = m;
            } else {
                hi = m;
            }
        }
        lo
    }
}

/// ricochet.ts glance: kind (0 ricochet, 1 buried, 2 through), speed, angle, depth, travel, time and steps.
#[allow(clippy::too_many_arguments)]
fn glance(
    surface: &Target,
    shot: &Shot,
    speed: f64,
    angle: f64,
    gravity: f64,
    thickness: f64,
    air: f64,
    fast: bool,
) -> Option<[f64; 7]> {
    let (mass, diameter) = (shot.mass, shot.diameter);
    if !(mass > 0.0 && mass <= 1e6)
        || !(diameter > 0.0 && diameter <= 10.0)
        || !(speed > 0.0 && speed <= 1000.0)
        || !(angle > 0.0 && angle <= PI / 2.0)
        || !(gravity >= 0.0 && gravity <= 100.0)
    {
        return None;
    }
    let mut cosines = [0.0; SPOKES];
    for (i, c) in cosines.iter_mut().enumerate() {
        *c = cos(((i as f64 + 0.5) * PI) / SPOKES as f64);
    }
    let r = diameter / 2.0;
    let g =
        Glance { a: surface.strength, b2: 2.0 * surface.inertia, r, per_mass: 1.0 / mass, t: thickness, cosines, fast };
    let (a, b2, per_mass) = (g.a, g.b2, g.per_mass);
    let rest = 1e-3 * jmax(speed, sqrt(gravity * r));
    let (mut x, mut h, mut vx, mut vy, mut t, mut low) = (0.0, 0.0, speed * cos(angle), -speed * sin(angle), 0.0, 0.0);
    let (mut kind, mut rolling, mut rose, mut held) = (1.0, false, false, gravity > 0.0);
    let mut steps = MOST_STEPS;
    for step in 0..MOST_STEPS {
        let v = sqrt(vx * vx + vy * vy);
        if h >= 0.0 && vy > 0.0 {
            if !held || vy * vy > -2.0 * gravity * low {
                kind = 0.0;
                steps = step;
                break;
            }
            rolling = true;
            vy = 0.0;
        }
        if h <= -thickness - 2.0 * r {
            kind = 2.0;
            steps = step;
            break;
        }
        if v < rest
            || (h <= -2.0 * r && vy <= 0.0 && thickness == f64::INFINITY && a * PI * r * r * per_mass <= gravity)
        {
            steps = step;
            break;
        }
        if rolling {
            let he = g.level(vx, gravity);
            if he.is_nan() {
                rolling = false;
                held = false;
                continue;
            }
            let ax = g.push(he, vx, 0.0).0 - air * vx * vx;
            let dt = (SPEED_STEP * vx) / -ax;
            let mx = vx + 0.5 * dt * ax;
            let hm = g.level(mx, gravity);
            if hm.is_nan() {
                rolling = false;
                held = false;
                continue;
            }
            let fx = g.push(hm, mx, 0.0).0;
            x += dt * mx;
            vx += dt * (fx - air * mx * mx);
            h = hm;
            t += dt;
            if h < low {
                low = h;
            }
            continue;
        }
        let (fx, fy) = g.push(h, vx, vy);
        let ax = fx - air * v * vx;
        let ay = fy - gravity - air * v * vy;
        let cuts = h > -2.0 * r || h + thickness < 0.0;
        let mut dt = (SPEED_STEP * v) / sqrt(ax * ax + ay * ay);
        let mut swing = 0.0;
        if cuts {
            swing = sqrt((a + b2 * v * v) * 2.0 * PI * r * per_mass);
            dt = jmin(
                jmin(jmin(dt, (DEPTH_STEP * r) / vy.abs()), sqrt((2.0 * DEPTH_STEP * r) / ay.abs())),
                SWING_STEP / swing,
            );
            if vy > 0.0 {
                rose = true;
            } else if rose && held && h < 0.0 {
                rolling = true;
                vy = 0.0;
                continue;
            }
        } else if vy < 0.0 {
            dt = jmin(dt, (h + thickness + DEPTH_STEP * r) / -vy);
        }
        let mx = vx + 0.5 * dt * ax;
        let my = vy + 0.5 * dt * ay;
        let mv = sqrt(mx * mx + my * my);
        let (fx, fy) = g.push(h + 0.5 * dt * vy, mx, my);
        let ex = fx - air * mv * mx;
        let ey = fy - gravity - air * mv * my;
        x += dt * mx;
        h += dt * my;
        vx += dt * ex;
        vy += dt * ey;
        t += dt;
        if h < low {
            low = h;
        }
        let (p, q) = (my / swing, ey / (swing * swing));
        if cuts && held && h < 0.0 && sqrt(p * p + q * q) < -1e-3 * low {
            rolling = true;
            vy = 0.0;
        }
    }
    if steps == MOST_STEPS {
        return None;
    }
    let v = sqrt(vx * vx + vy * vy);
    let stopped = kind == 1.0 && v < rest;
    Some([kind, if stopped { 0.0 } else { v }, if stopped { 0.0 } else { atan2(vy, vx) }, -low, x, t, steps as f64])
}

// One strike: its result and its law's work, or None where TypeScript refuses it (or the glance does not end).
fn work(row: &[f64; IN_WORDS], out: &mut [f64; OUT_WORDS]) -> Option<(usize, f64)> {
    let Ask { target: t, shot, args } = ask(row);
    let law = row[0];
    let law = if law >= 0.0 && law < LAWS as f64 && law == (law as u32) as f64 { law as usize } else { return None };
    *out = [0.0; OUT_WORDS];
    // The tier (penetration.ts `fine`): 0 high, 1 fast; at high a plate's four Metz-form laws take its cavity law.
    let fast = row[23];
    if fast != 0.0 && fast != 1.0 {
        return None;
    }
    let fine = fast == 0.0 && t.plate;
    let evaluations = match law {
        0 if fine => {
            let (depth, time, n) = plate_penetration(&t, &shot, args[0])?;
            out[0] = depth;
            out[1] = time;
            n
        }
        1 | 4 if fine || law == 4 => {
            let (v, n) = plate_residual_speed(&t, &shot, args[0], args[1])?;
            out[0] = v;
            n
        }
        2 if fine => {
            let (v, n) = plate_passage_time(&t, &shot, args[0], args[1])?;
            out[0] = v;
            n
        }
        3 | 5 if fine || law == 5 => {
            let (v, n) = plate_ballistic_limit(&t, &shot, args[0])?;
            out[0] = v;
            n
        }
        0 => {
            let (depth, time) = penetration(&t, &shot, args[0])?;
            out[0] = depth;
            out[1] = time;
            0.0
        }
        1 => {
            out[0] = residual_speed(&t, &shot, args[0], args[1])?;
            0.0
        }
        2 => {
            out[0] = passage_time(&t, &shot, args[0], args[1])?;
            0.0
        }
        3 => {
            out[0] = ballistic_limit(&t, &shot, args[0])?;
            0.0
        }
        _ => {
            // ricochet(speed, angle, gravity, air) or passage(speed, angle, thickness, gravity).
            let r = if law == 6 {
                if !(args[3] >= 0.0 && args[3] <= 100.0) {
                    return None;
                }
                glance(&t, &shot, args[0], args[1], args[2], f64::INFINITY, args[3], fast == 1.0)?
            } else {
                if !(args[2] > 0.0) {
                    return None;
                }
                glance(&t, &shot, args[0], args[1], args[3], args[2], 0.0, fast == 1.0)?
            };
            out[..7].copy_from_slice(&r);
            r[6]
        }
    };
    out[7] = evaluations;
    Some((law, evaluations))
}

/// Works this participant's share of the strikes: 0, or a strike that cannot be worked plus one.
///
/// # Safety
/// `job` and every region it names are the caller's, laid out as kernel.ts writes them; the parts write disjoint rows.
pub unsafe fn run(job: &StrikeJob, part: u32, parts: u32) -> u32 {
    let count = u64::from(job.count);
    let first = (count * u64::from(part) / u64::from(parts)) as usize;
    let end = (count * u64::from(part + 1) / u64::from(parts)) as usize;
    let mut tally = [0.0; 2 * LAWS];
    for i in first..end {
        let (row, out) = unsafe { (&*job.input.add(i), &mut *job.output.add(i)) };
        let Some((law, evaluations)) = work(row, out) else {
            return i as u32 + 1;
        };
        tally[2 * law] += 1.0;
        tally[2 * law + 1] += evaluations;
    }
    if !job.work.is_null() {
        unsafe { *job.work.add(part as usize) = tally };
    }
    0
}
