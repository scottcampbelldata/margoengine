#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_div, f64x2_extract_lane, f64x2_max, f64x2_mul, f64x2_splat, unreachable,
};
use core::ops::Range;

const INVALID: i32 = 1;
const OVERFLOW: i32 = 2;
const SIGMA_OVER_PI: f64 = 5.670_374_419e-8 / core::f64::consts::PI;
const EXPONENT_BIAS: i32 = 1023;
const EXPONENT_SHIFT: u32 = 52;
const FRACTION_MASK: u64 = (1 << EXPONENT_SHIFT) - 1;
const SUBNORMAL_SHIFT: i32 = 54;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

fn normal_power(exponent: i32) -> f64 {
    f64::from_bits(((exponent + EXPONENT_BIAS) as u64) << EXPONENT_SHIFT)
}

fn with_exponent(significand: f64, exponent: i32) -> f64 {
    f64::from_bits((significand.to_bits() & FRACTION_MASK) | normal_power(exponent).to_bits())
}

#[derive(Clone, Copy)]
struct Product {
    significand: f64,
    exponent: i32,
}

impl Product {
    // Split a strictly positive finite factor into a significand in [1, 2)
    // and its base-two exponent. Scaling a subnormal by 2^54 is exact.
    fn split(value: f64) -> Self {
        let subnormal = value < f64::MIN_POSITIVE;
        let scaled = if subnormal {
            value * normal_power(SUBNORMAL_SHIFT)
        } else {
            value
        };
        let exponent = (scaled.to_bits() >> EXPONENT_SHIFT) as i32 - EXPONENT_BIAS;
        Self {
            significand: with_exponent(scaled, 0),
            exponent: exponent - if subnormal { SUBNORMAL_SHIFT } else { 0 },
        }
    }

    fn times(self, other: Self) -> Self {
        Self {
            significand: self.significand * other.significand,
            exponent: self.exponent + other.exponent,
        }
    }

    fn value(self) -> f64 {
        // Products of significands and the normalized shape stay small.
        // Only the final rescaling can overflow or round to a subnormal.
        let normalized = Self::split(self.significand);
        let exponent = self.exponent + normalized.exponent;
        match exponent {
            1024.. => f64::INFINITY,
            -1022..=1023 => with_exponent(normalized.significand, exponent),
            -1075..=-1023 => {
                (normalized.significand * normal_power(exponent + 1022)) * f64::MIN_POSITIVE
            }
            _ => 0.0,
        }
    }
}

struct Optics {
    reference: f64,
    gain: Option<Product>,
}

impl Optics {
    fn new(reference: f64, mass_absorption: f64) -> Self {
        let gain = (mass_absorption > 0.0)
            .then(|| Product::split(SIGMA_OVER_PI).times(Product::split(mass_absorption)));
        Self { reference, gain }
    }

    fn valid_inputs(&self, density: f64, anomaly: f64) -> bool {
        density >= 0.0 && density.is_finite() && anomaly >= -self.reference && anomaly.is_finite()
    }

    // The excess fourth power is d * M^3 * (t+r) * (t^2+r^2), with
    // M = max(T_ref, d), r = T_ref / M and t = r + d / M. Keeping d
    // separate preserves emission when T_ref + d rounds to T_ref.
    fn lit(&self, gain: Product, rho: f64, d: f64, scale: f64, shape: f64) -> f64 {
        let m = Product::split(scale);
        gain.times(Product::split(rho))
            .times(Product::split(d))
            .times(m)
            .times(m)
            .times(m)
            .times(Product {
                significand: shape,
                exponent: 0,
            })
            .value()
    }

    fn cell(&self, density: f64, anomaly: f64) -> f64 {
        let Some(gain) = self.gain else {
            return 0.0;
        };
        if density == 0.0 || anomaly <= 0.0 {
            return 0.0;
        }
        let scale = self.reference.max(anomaly);
        let r = self.reference / scale;
        let t = r + anomaly / scale;
        self.lit(gain, density, anomaly, scale, (t + r) * (t * t + r * r))
    }

    fn pair(&self, density: [f64; 2], anomaly: [f64; 2]) -> [f64; 2] {
        #[cfg(target_arch = "wasm32")]
        if let Some(gain) = self.gain
            && density.into_iter().chain(anomaly).all(|value| value > 0.0)
        {
            let reference = f64x2_splat(self.reference);
            let hot = f64x2(anomaly[0], anomaly[1]);
            let scale = f64x2_max(reference, hot);
            let r = f64x2_div(reference, scale);
            let t = f64x2_add(r, f64x2_div(hot, scale));
            let shape = f64x2_mul(f64x2_add(t, r), f64x2_add(f64x2_mul(t, t), f64x2_mul(r, r)));
            return [
                self.lit(
                    gain,
                    density[0],
                    anomaly[0],
                    f64x2_extract_lane::<0>(scale),
                    f64x2_extract_lane::<0>(shape),
                ),
                self.lit(
                    gain,
                    density[1],
                    anomaly[1],
                    f64x2_extract_lane::<1>(scale),
                    f64x2_extract_lane::<1>(shape),
                ),
            ];
        }
        [
            self.cell(density[0], anomaly[0]),
            self.cell(density[1], anomaly[1]),
        ]
    }
}

fn fill_trial(
    density: &[f64],
    anomaly: &[f64],
    trial: &mut [f64],
    optics: &Optics,
) -> Result<(), i32> {
    let (density, last_density) = density.as_chunks::<2>();
    let (anomaly, last_anomaly) = anomaly.as_chunks::<2>();
    let (trial, last_trial) = trial.as_chunks_mut::<2>();
    for ((&rho, &delta), candidate) in density.iter().zip(anomaly).zip(trial) {
        if !rho
            .into_iter()
            .zip(delta)
            .all(|(rho, delta)| optics.valid_inputs(rho, delta))
        {
            return Err(INVALID);
        }
        let result = optics.pair(rho, delta);
        if !result.into_iter().all(f64::is_finite) {
            return Err(OVERFLOW);
        }
        *candidate = result;
    }
    if let ([rho], [delta], [candidate]) = (last_density, last_anomaly, last_trial) {
        if !optics.valid_inputs(*rho, *delta) {
            return Err(INVALID);
        }
        let result = optics.cell(*rho, *delta);
        if !result.is_finite() {
            return Err(OVERFLOW);
        }
        *candidate = result;
    }
    Ok(())
}

fn range(address: *const f64, words: usize) -> Option<Range<usize>> {
    let start = address as usize;
    let bytes = words.checked_mul(size_of::<f64>())?;
    let end = start.checked_add(bytes)?;
    if start == 0 || !start.is_multiple_of(align_of::<f64>()) || bytes > isize::MAX as usize {
        return None;
    }
    #[cfg(target_arch = "wasm32")]
    if (end as u64) > (core::arch::wasm32::memory_size(0) as u64) * 65_536 {
        return None;
    }
    Some(start..end)
}

fn disjoint(ranges: [Range<usize>; 4]) -> bool {
    for (i, a) in ranges.iter().enumerate() {
        for b in ranges.iter().skip(i + 1) {
            if a.start < b.end && b.start < a.end {
                return false;
            }
        }
    }
    true
}

// The host supplies disjoint float64 planes and a dedicated arena stack.
// Only the scratch bank can be changed on refusal.
#[unsafe(no_mangle)]
unsafe extern "C" fn flame_emission_step(
    density: *const f64,
    anomaly: *const f64,
    accepted: *mut f64,
    trial: *mut f64,
    count: usize,
    reference: f64,
    mass_absorption: f64,
) -> i32 {
    if !reference.is_finite()
        || reference < 0.0
        || !mass_absorption.is_finite()
        || mass_absorption < 0.0
    {
        return INVALID;
    }
    if count == 0 {
        return 0;
    }
    let [Some(a), Some(b), Some(c), Some(d)] = [
        range(density, count),
        range(anomaly, count),
        range(accepted, count),
        range(trial, count),
    ] else {
        return INVALID;
    };
    if !disjoint([a, b, c, d]) {
        return INVALID;
    }
    let density = unsafe { core::slice::from_raw_parts(density, count) };
    let anomaly = unsafe { core::slice::from_raw_parts(anomaly, count) };
    let accepted = unsafe { core::slice::from_raw_parts_mut(accepted, count) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial, count) };
    if let Err(status) = fill_trial(
        density,
        anomaly,
        trial,
        &Optics::new(reference, mass_absorption),
    ) {
        return status;
    }
    accepted.copy_from_slice(trial);
    0
}

#[cfg(test)]
mod tests;
