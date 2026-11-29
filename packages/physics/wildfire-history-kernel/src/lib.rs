#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_ge, f64x2_le, f64x2_splat, f64x2_sub,
    i64x2_bitmask, unreachable, v128_bitselect,
};
use core::ops::Range;

const INVALID: i32 = 1;
const UNOBSERVED: f64 = -1.0;
const MAX_EXACT_COUNT: u64 = 1 << 53;
type Receipt = [f64; 2];

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

fn age(first_seen: f64, time: f64) -> Option<(f64, usize)> {
    if first_seen.is_nan() || first_seen < 0.0 {
        return None;
    }
    if first_seen <= time {
        // The addition preserves an elapsed subnormal and canonicalizes an
        // observed timestamp equal to the cursor, including either signed zero.
        Some((time - first_seen + 0.0, 1))
    } else {
        Some((UNOBSERVED, 0))
    }
}

fn ages(first_seen: [f64; 2], time: f64) -> Option<([f64; 2], usize)> {
    #[cfg(target_arch = "wasm32")]
    {
        let timestamps = f64x2(first_seen[0], first_seen[1]);
        let zero = f64x2_splat(0.0);
        if i64x2_bitmask(f64x2_ge(timestamps, zero)) != 3 {
            return None;
        }
        let cursor = f64x2_splat(time);
        let observed = f64x2_le(timestamps, cursor);
        let elapsed = f64x2_add(f64x2_sub(cursor, timestamps), zero);
        let result = v128_bitselect(elapsed, f64x2_splat(UNOBSERVED), observed);
        Some((
            [
                f64x2_extract_lane::<0>(result),
                f64x2_extract_lane::<1>(result),
            ],
            i64x2_bitmask(observed).count_ones() as usize,
        ))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let (a, a_count) = age(first_seen[0], time)?;
        let (b, b_count) = age(first_seen[1], time)?;
        Some(([a, b], a_count + b_count))
    }
}

fn fill_trial(first_seen: &[f64], trial: &mut [f64], time: f64) -> Option<usize> {
    let (pairs, last) = first_seen.as_chunks::<2>();
    let (out, last_out) = trial.as_chunks_mut::<2>();
    let mut observed = 0;
    for (&timestamps, rows) in pairs.iter().zip(out) {
        let (result, count) = ages(timestamps, time)?;
        *rows = result;
        observed += count;
    }
    if let ([timestamp], [row]) = (last, last_out) {
        let (result, count) = age(*timestamp, time)?;
        *row = result;
        observed += count;
    }
    Some(observed)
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

// The observed ages and their receipt share a publication boundary. The
// archived timestamps are read-only, and only scratch may change on refusal.
#[unsafe(no_mangle)]
unsafe extern "C" fn wildfire_history_step(
    first_seen: *const f64,
    accepted: *mut f64,
    receipt: *mut Receipt,
    trial: *mut f64,
    count: usize,
    archive_time: f64,
) -> i32 {
    if !archive_time.is_finite() || archive_time < 0.0 || count as u64 > MAX_EXACT_COUNT {
        return INVALID;
    }
    let Some(receipt_range) = range(receipt.cast(), 2) else {
        return INVALID;
    };
    if count == 0 {
        unsafe { receipt.write([archive_time, 0.0]) };
        return 0;
    }
    let [Some(input_range), Some(accepted_range), Some(trial_range)] = [
        range(first_seen, count),
        range(accepted, count),
        range(trial, count),
    ] else {
        return INVALID;
    };
    if !disjoint([input_range, accepted_range, receipt_range, trial_range]) {
        return INVALID;
    }
    let observed = unsafe { core::slice::from_raw_parts(first_seen, count) };
    let accepted = unsafe { core::slice::from_raw_parts_mut(accepted, count) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial, count) };
    let Some(seen) = fill_trial(observed, trial, archive_time) else {
        return INVALID;
    };
    accepted.copy_from_slice(trial);
    unsafe { receipt.write([archive_time, seen as f64]) };
    0
}

#[cfg(test)]
mod tests;
