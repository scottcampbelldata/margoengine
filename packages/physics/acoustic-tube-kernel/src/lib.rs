#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sub, unreachable,
};
use core::ops::Range;

const INVALID: i32 = 1;
const OUTSIDE_MODEL: i32 = 2;
const MAX_COURANT: f64 = core::f64::consts::FRAC_1_SQRT_2;
const MAX_AMPLITUDE: f64 = 0.05;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

fn advance_pair(value: [f64; 2], lower: [f64; 2], upper: [f64; 2], r: f64) -> [f64; 2] {
    #[cfg(target_arch = "wasm32")]
    {
        let difference = f64x2_sub(f64x2(upper[0], upper[1]), f64x2(lower[0], lower[1]));
        let next = f64x2_sub(
            f64x2(value[0], value[1]),
            f64x2_mul(f64x2_splat(r), difference),
        );
        [f64x2_extract_lane::<0>(next), f64x2_extract_lane::<1>(next)]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        core::array::from_fn(|i| value[i] - r * (upper[i] - lower[i]))
    }
}

fn advance_gradient(values: &mut [f64], adjacent: &[f64], r: f64) -> Option<()> {
    let (_, lower) = adjacent.split_last()?;
    let (_, upper) = adjacent.split_first()?;
    let (destinations, tail) = values.as_chunks_mut::<2>();
    let (lo, last_lo) = lower.as_chunks::<2>();
    let (hi, last_hi) = upper.as_chunks::<2>();
    for ((target, &base), &top) in destinations.iter_mut().zip(lo).zip(hi) {
        *target = advance_pair(*target, base, top, r);
    }
    if let ([target], [base], [top]) = (tail, last_lo, last_hi) {
        *target -= r * (*top - *base);
    }
    Some(())
}

fn advance_trial(pressure: &mut [f64], velocity: &mut [f64], r: f64) -> Option<()> {
    let (start, inner_and_end) = velocity.split_first_mut()?;
    let (end, _) = inner_and_end.split_last_mut()?;
    *start = 0.0;
    *end = 0.0;
    if r != 0.0 {
        let half = 0.5 * r;
        let n = pressure.len();
        advance_gradient(velocity.get_mut(1..n)?, pressure, half)?;
        advance_gradient(pressure, velocity, r)?;
        advance_gradient(velocity.get_mut(1..n)?, pressure, half)?;
    }
    Some(())
}

fn in_model(values: &[f64]) -> bool {
    values.iter().all(|value| value.abs() <= MAX_AMPLITUDE)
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

fn overlaps(a: &Range<usize>, b: &Range<usize>) -> bool {
    a.start < b.end && b.start < a.end
}

// Caller-owned banks each contain n pressure centres followed by n+1 faces.
// The host supplies a dedicated arena stack. Refusal can write trial only.
#[unsafe(no_mangle)]
unsafe extern "C" fn acoustic_tube_step(
    state: *mut f64,
    published: *mut f64,
    trial: *mut f64,
    n: usize,
    courant: f64,
    bulk_modulus: f64,
    sound_speed: f64,
) -> i32 {
    if n == 0
        || !(0.0..=MAX_COURANT).contains(&courant)
        || !bulk_modulus.is_finite()
        || bulk_modulus <= 0.0
        || !sound_speed.is_finite()
        || sound_speed <= 0.0
    {
        return INVALID;
    }
    let Some(words) = n.checked_mul(2).and_then(|size| size.checked_add(1)) else {
        return INVALID;
    };
    let [Some(state_range), Some(published_range), Some(trial_range)] = [
        range(state, words),
        range(published, words),
        range(trial, words),
    ] else {
        return INVALID;
    };
    if overlaps(&state_range, &published_range)
        || overlaps(&state_range, &trial_range)
        || overlaps(&published_range, &trial_range)
    {
        return INVALID;
    }
    let state = unsafe { core::slice::from_raw_parts_mut(state, words) };
    let published = unsafe { core::slice::from_raw_parts_mut(published, words) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial, words) };
    if state.get(n) != Some(&0.0) || state.last() != Some(&0.0) || !in_model(state) {
        return INVALID;
    }
    trial.copy_from_slice(state);
    let Some((pressure, velocity)) = trial.split_at_mut_checked(n) else {
        return INVALID;
    };
    if advance_trial(pressure, velocity, courant).is_none() {
        return INVALID;
    }
    if !in_model(pressure) || !in_model(velocity) {
        return OUTSIDE_MODEL;
    }

    // The accepted dimensionless amplitudes are no larger than 0.05, so both
    // positive finite SI scales can be applied without overflowing.
    for (dst, src) in published.iter_mut().zip(
        pressure
            .iter()
            .map(|&value| value * bulk_modulus)
            .chain(velocity.iter().map(|&value| value * sound_speed)),
    ) {
        *dst = src;
    }
    state.copy_from_slice(trial);
    0
}

#[cfg(test)]
mod tests;
