#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sub, unreachable,
};
use core::ops::Range;

const INVALID: i32 = 1;
const OVERFLOW: i32 = 2;
// Keep the near-subnormal mean normal as long as possible. Both constants are exact powers of two.
const SCALE_UP: f64 = (1_u64 << 54) as f64;
const SCALE_DOWN: f64 = 1.0 / SCALE_UP;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

fn nonnegative(value: f64) -> bool {
    value >= 0.0 && value.is_finite()
}

fn crossing_mean(hot: f64, cold: f64) -> f64 {
    // Fraction of the step over the reference. The scaled ratios avoid
    // both an unnecessary hot+cold overflow and squaring the hot excess.
    let fraction = if hot >= cold {
        1.0 / (1.0 + cold / hot)
    } else {
        let ratio = hot / cold;
        ratio / (1.0 + ratio)
    };
    0.5 * fraction
}

// a and b are finite endpoint excesses, and midpoint was computed by halving
// before adding, so it never overflows. Swap direction without changing area.
fn integrated(a: f64, b: f64, midpoint: f64, dt: f64) -> f64 {
    let hot = a.max(b);
    let other = a.min(b);
    if hot <= 0.0 {
        return 0.0;
    }
    if other >= 0.0 {
        if hot >= 2.0 * f64::MIN_POSITIVE {
            return midpoint * dt;
        }
        return (((a * SCALE_UP) * 0.5 + (b * SCALE_UP) * 0.5) * dt) * SCALE_DOWN;
    }
    // The linear excess forms a triangle whose height is the hotter endpoint.
    let weight = crossing_mean(hot, -other);
    let mean = hot * weight;
    if mean >= f64::MIN_POSITIVE {
        mean * dt
    } else {
        (((hot * SCALE_UP) * weight) * dt) * SCALE_DOWN
    }
}

fn update_cell(current: f64, previous: f64, accumulated: f64, reference: f64, dt: f64) -> f64 {
    let a = previous - reference;
    let b = current - reference;
    accumulated + integrated(a, b, a * 0.5 + b * 0.5, dt)
}

fn update_pair(
    current: &[f64; 2],
    previous: &[f64; 2],
    accumulated: &[f64; 2],
    reference: f64,
    dt: f64,
) -> [f64; 2] {
    #[cfg(target_arch = "wasm32")]
    {
        let threshold = f64x2_splat(reference);
        let a = f64x2_sub(f64x2(previous[0], previous[1]), threshold);
        let b = f64x2_sub(f64x2(current[0], current[1]), threshold);
        let half = f64x2_splat(0.5);
        let midpoint = f64x2_add(f64x2_mul(a, half), f64x2_mul(b, half));
        [
            accumulated[0]
                + integrated(
                    f64x2_extract_lane::<0>(a),
                    f64x2_extract_lane::<0>(b),
                    f64x2_extract_lane::<0>(midpoint),
                    dt,
                ),
            accumulated[1]
                + integrated(
                    f64x2_extract_lane::<1>(a),
                    f64x2_extract_lane::<1>(b),
                    f64x2_extract_lane::<1>(midpoint),
                    dt,
                ),
        ]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        core::array::from_fn(|i| {
            update_cell(current[i], previous[i], accumulated[i], reference, dt)
        })
    }
}

fn fill_trial(
    current: &[f64],
    previous: &[f64],
    exposure: &[f64],
    trial: &mut [f64],
    reference: f64,
    dt: f64,
) -> Result<(), i32> {
    let (current_pairs, last_current) = current.as_chunks::<2>();
    let (previous_pairs, last_previous) = previous.as_chunks::<2>();
    let (exposure_pairs, last_exposure) = exposure.as_chunks::<2>();
    let (trial_pairs, last_trial) = trial.as_chunks_mut::<2>();
    for (((new, old), before), candidate) in current_pairs
        .iter()
        .zip(previous_pairs)
        .zip(exposure_pairs)
        .zip(trial_pairs)
    {
        if !new
            .iter()
            .chain(old)
            .chain(before)
            .copied()
            .all(nonnegative)
        {
            return Err(INVALID);
        }
        let result = update_pair(new, old, before, reference, dt);
        if !result.into_iter().all(f64::is_finite) {
            return Err(OVERFLOW);
        }
        *candidate = result;
    }
    if let ([new], [old], [before], [candidate]) =
        (last_current, last_previous, last_exposure, last_trial)
    {
        if ![*new, *old, *before].into_iter().all(nonnegative) {
            return Err(INVALID);
        }
        let result = update_cell(*new, *old, *before, reference, dt);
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

// The host owns nonoverlapping planes and a dedicated arena stack. Scratch
// may be written on refusal. Both accepted planes stay intact until success.
#[unsafe(no_mangle)]
unsafe extern "C" fn solid_exposure_step(
    temperature: *const f64,
    previous: *mut f64,
    exposure: *mut f64,
    trial: *mut f64,
    count: usize,
    reference: f64,
    dt: f64,
) -> i32 {
    if !nonnegative(reference) || !dt.is_finite() || dt <= 0.0 {
        return INVALID;
    }
    if count == 0 {
        return 0;
    }
    let [Some(a), Some(b), Some(c), Some(d)] = [
        range(temperature, count),
        range(previous, count),
        range(exposure, count),
        range(trial, count),
    ] else {
        return INVALID;
    };
    if !disjoint([a, b, c, d]) {
        return INVALID;
    }
    let temperature = unsafe { core::slice::from_raw_parts(temperature, count) };
    let previous = unsafe { core::slice::from_raw_parts_mut(previous, count) };
    let exposure = unsafe { core::slice::from_raw_parts_mut(exposure, count) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial, count) };
    if let Err(status) = fill_trial(temperature, previous, exposure, trial, reference, dt) {
        return status;
    }
    previous.copy_from_slice(temperature);
    exposure.copy_from_slice(trial);
    0
}

#[cfg(test)]
mod tests;
