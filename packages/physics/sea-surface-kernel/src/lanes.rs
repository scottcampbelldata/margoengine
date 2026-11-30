// Two waves at a time: kernel-common's pinned `cos` and `exp` and surface.ts `turn`, step for step, in the two f64 lanes of
// a Wasm SIMD register. Every lane runs the scalar function's own operations in its order (the same reduction, the same
// Taylor coefficients built the same way, the same Horner steps; Wasm has no fused multiply-add), so each lane holds the
// bits the scalar function gives for its argument. Where a lane leaves the range those operations cover (exp's scaling
// past 2^-1022 or 2^1023, which exp's arguments beyond 700 may need; cos past 2^20 radians; a NaN) both lanes are
// handed to the scalar functions instead.
// `cos` picks per lane between the cosine and the sine series of its quadrant by giving each lane its own coefficients
// in one Horner run: the sine's has one term fewer, so its lanes start on a 0 coefficient (0 z + 0 = 0, the scalar sum's
// start) and end multiplied by r, the cosine's by 1.
use core::arch::wasm32::{
    f64x2, f64x2_abs, f64x2_add, f64x2_div, f64x2_eq, f64x2_extract_lane, f64x2_gt, f64x2_lt, f64x2_mul, f64x2_neg,
    f64x2_splat, f64x2_sub, f64x2_trunc, i32x4_extract_lane, i32x4_trunc_sat_f64x2_zero, i64x2_add, i64x2_all_true,
    i64x2_extend_low_i32x4, i64x2_shl, i64x2_splat, v128, v128_bitselect,
};
use margoengine_physics_kernel_common::pinned::{cos, exp};

const TWO_PI: f64 = 6.283185307179586;
// kernel-common pinned.rs's constants, digit for digit.
const LN2_HI: f64 = 0.693_147_180_559_890_3;
const LN2_LO: f64 = 5.497_923_018_708_371e-14;
const INV_LN2: f64 = 1.442_695_040_888_963_4;
const PIO2_1: f64 = 1.570_796_326_734_125_6;
const PIO2_2: f64 = 6.077_100_506_303_966e-11;
const PIO2_3: f64 = 2.022_266_248_711_166_5e-21;
const PIO2_3T: f64 = 8.478_427_660_368_9e-32;
const TWO_OVER_PI: f64 = 6.366_197_723_675_814e-1;

#[inline(always)]
fn lane0(v: v128) -> f64 {
    f64x2_extract_lane::<0>(v)
}

#[inline(always)]
fn lane1(v: v128) -> f64 {
    f64x2_extract_lane::<1>(v)
}

/// Each lane's Math.floor as the kernel's scalar `floor` takes it: x itself when whole, else its truncation, less 1 below 0.
#[inline(always)]
fn floor2(x: v128) -> v128 {
    let t = f64x2_trunc(x);
    let less = f64x2_sub(t, f64x2_splat(1.0));
    // t > x: x negative and not whole; t == x: x whole (and -0 stays -0, as x is returned).
    let below = v128_bitselect(less, t, f64x2_gt(t, x));
    v128_bitselect(x, below, f64x2_eq(t, x))
}

/// surface.ts `turn` in each lane: theta less its whole turns, in [0, 2 pi).
#[inline(always)]
pub fn turn2(theta: v128) -> v128 {
    let two_pi = f64x2_splat(TWO_PI);
    f64x2_sub(theta, f64x2_mul(two_pi, floor2(f64x2_div(theta, two_pi))))
}

/// 1 / n! for n = 1..=15 as pinned `exp` builds them (a running product of 2..n), and 1 / 16! as it writes it.
struct ExpTerms {
    inverse: [f64; 16],
}

#[inline(always)]
fn exp_terms() -> ExpTerms {
    let mut inverse = [0.0f64; 16];
    inverse[0] = 1.0 / 20_922_789_888_000.0;
    let mut n = 15;
    while n >= 1 {
        let mut fact = 1.0f64;
        let mut m = 1;
        while m < n {
            m += 1;
            fact *= m as f64;
        }
        inverse[16 - n] = 1.0 / fact;
        n -= 1;
    }
    ExpTerms { inverse }
}

/// Pinned `exp` in each lane.
#[inline(always)]
pub fn exp2(x: v128) -> v128 {
    // Lanes within 700 of 0 (so not NaN, inside pinned exp's range and with 2^k a normal number) take its plain path.
    if !all_true(f64x2_lt(f64x2_abs(x), f64x2_splat(700.0))) {
        return scalar_exp(x);
    }
    let half = v128_bitselect(f64x2_splat(-0.5), f64x2_splat(0.5), f64x2_lt(x, f64x2_splat(0.0)));
    let kf = f64x2_trunc(f64x2_add(f64x2_mul(x, f64x2_splat(INV_LN2)), half));
    let r = f64x2_sub(f64x2_sub(x, f64x2_mul(kf, f64x2_splat(LN2_HI))), f64x2_mul(kf, f64x2_splat(LN2_LO)));
    let terms = exp_terms();
    let mut sum = f64x2_splat(terms.inverse[0]);
    for c in &terms.inverse[1..] {
        sum = f64x2_add(f64x2_mul(sum, r), f64x2_splat(*c));
    }
    let e = f64x2_add(f64x2_mul(sum, r), f64x2_splat(1.0));
    // 2^k by its bits: (k + 1023) << 52.
    let k = i64x2_extend_low_i32x4(i32x4_trunc_sat_f64x2_zero(kf));
    let scale = i64x2_shl(i64x2_add(k, i64x2_splat(1023)), 52);
    f64x2_mul(e, scale)
}

#[inline(always)]
fn all_true(mask: v128) -> bool {
    i64x2_all_true(mask)
}

#[inline(never)]
fn scalar_exp(x: v128) -> v128 {
    f64x2(exp(lane0(x)), exp(lane1(x)))
}

#[inline(never)]
fn scalar_cos(x: v128) -> v128 {
    f64x2(cos(lane0(x)), cos(lane1(x)))
}

/// The coefficients pinned `cos_kernel` (15, 1 / (2n)!) and `sin_kernel` (14, 1 / (2n + 1)!) build, with their signs.
struct TrigTerms {
    cos: [f64; 15],
    sin: [f64; 14],
}

#[inline(always)]
fn trig_terms() -> TrigTerms {
    let mut cos = [0.0f64; 15];
    let mut fact = 1.0f64;
    for (n, c) in cos.iter_mut().enumerate() {
        if n > 0 {
            fact *= ((2 * n - 1) * (2 * n)) as f64;
        }
        *c = 1.0 / fact;
    }
    let mut sin = [0.0f64; 14];
    fact = 1.0;
    for (n, c) in sin.iter_mut().enumerate() {
        if n > 0 {
            fact *= ((2 * n) * (2 * n + 1)) as f64;
        }
        *c = 1.0 / fact;
    }
    for n in 0..15 {
        if n % 2 == 1 {
            cos[n] = -cos[n];
        }
    }
    for n in 0..14 {
        if n % 2 == 1 {
            sin[n] = -sin[n];
        }
    }
    TrigTerms { cos, sin }
}

/// Pinned `cos` in each lane.
#[inline(always)]
pub fn cos2(x: v128) -> v128 {
    if !all_true(f64x2_lt(f64x2_abs(x), f64x2_splat(1_048_576.0))) {
        return scalar_cos(x);
    }
    // reduce: x = k pi / 2 + r.
    let half = v128_bitselect(f64x2_splat(-0.5), f64x2_splat(0.5), f64x2_lt(x, f64x2_splat(0.0)));
    let kf = f64x2_trunc(f64x2_add(f64x2_mul(x, f64x2_splat(TWO_OVER_PI)), half));
    let mut r = f64x2_sub(x, f64x2_mul(kf, f64x2_splat(PIO2_1)));
    r = f64x2_sub(r, f64x2_mul(kf, f64x2_splat(PIO2_2)));
    r = f64x2_sub(r, f64x2_mul(kf, f64x2_splat(PIO2_3)));
    r = f64x2_sub(r, f64x2_mul(kf, f64x2_splat(PIO2_3T)));
    let k = i32x4_trunc_sat_f64x2_zero(kf);
    let (q0, q1) = (i32x4_extract_lane::<0>(k) & 3, i32x4_extract_lane::<1>(k) & 3);
    // Quadrants 0 and 2 take the cosine series, 1 and 3 the sine's; 1 and 2 are negated.
    let (s0, s1) = (q0 & 1 == 1, q1 & 1 == 1);
    let z = f64x2_mul(r, r);
    let terms = trig_terms();
    let pick = |n: usize| {
        let sine = |on: bool| if !on { terms.cos[n] } else if n < 14 { terms.sin[n] } else { 0.0 };
        f64x2(sine(s0), sine(s1))
    };
    let mut sum = f64x2_splat(0.0);
    for n in (0..15).rev() {
        sum = f64x2_add(f64x2_mul(sum, z), pick(n));
    }
    let tail = f64x2(if s0 { lane0(r) } else { 1.0 }, if s1 { lane1(r) } else { 1.0 });
    let value = f64x2_mul(tail, sum);
    let negate = f64x2(if q0 == 1 || q0 == 2 { -1.0 } else { 1.0 }, if q1 == 1 || q1 == 2 { -1.0 } else { 1.0 });
    v128_bitselect(f64x2_neg(value), value, f64x2_lt(negate, f64x2_splat(0.0)))
}
