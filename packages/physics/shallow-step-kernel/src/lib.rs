#![no_std]
#![cfg(target_arch = "wasm32")]

use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

#[repr(C)]
pub struct Job {
    base: *mut f64,
    predictor: *mut f64,
    rates: *const f64,
    cells: usize,
    work: *mut Work,
    dt: f64,
}

#[repr(C)]
struct Work {
    rows: u32,
    paired_rows: u32,
}

// Three consecutive columns contain h, hu and hv. The caller computes the
// conservative face fluxes and settles each accepted stage in canonical order.
// Gottlieb, Shu and Tadmor (2001), SSPRK(2,2): U1 = U + dt L(U),
// U2 = 1/2 (U + U1 + dt L(U1)). Preserve the scalar association in both stages.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn shallow_step_phase(
    job: *const Job,
    stage: u32,
    part: usize,
    parts: usize,
) -> u32 {
    if job.is_null() || stage > 1 || !matches!(parts, 1 | 2 | 4) || part >= parts {
        return 1;
    }
    let &Job {
        base,
        predictor,
        rates,
        cells,
        work,
        dt,
    } = unsafe { &*job };
    if cells == 0 || !dt.is_finite() || dt <= 0.0 {
        return 1;
    }

    let pairs = cells / 2;
    let lo = 2 * (part * pairs / parts);
    let paired_hi = 2 * ((part + 1) * pairs / parts);
    let hi = if part + 1 == parts { cells } else { paired_hi };
    let target = if stage == 0 { predictor } else { base };
    let step = f64x2_splat(dt);
    let half = f64x2_splat(0.5);
    let limit = f64x2_splat(f64::MAX);
    for column in 0..3 {
        let offset = column * cells;
        let mut row = lo;
        while row < paired_hi {
            let i = offset + row;
            let previous = unsafe { v128_load(base.add(i).cast()) };
            let rate = unsafe { v128_load(rates.add(i).cast()) };
            let increment = f64x2_mul(step, rate);
            let value = if stage == 0 {
                f64x2_add(previous, increment)
            } else {
                let predicted = unsafe { v128_load(predictor.add(i).cast()) };
                f64x2_mul(half, f64x2_add(f64x2_add(previous, predicted), increment))
            };
            // Ordered comparison also rejects NaN.
            if i64x2_bitmask(f64x2_le(f64x2_abs(value), limit)) != 3 {
                return 2;
            }
            unsafe { v128_store(target.add(i).cast(), value) };
            row += 2;
        }
        if paired_hi < hi {
            let i = offset + paired_hi;
            let previous = unsafe { *base.add(i) };
            let increment = dt * unsafe { *rates.add(i) };
            let value = if stage == 0 {
                previous + increment
            } else {
                0.5 * ((previous + unsafe { *predictor.add(i) }) + increment)
            };
            if !value.is_finite() {
                return 2;
            }
            unsafe { *target.add(i) = value };
        }
    }

    unsafe {
        work.add(part).write(Work {
            rows: (hi - lo) as u32,
            paired_rows: (paired_hi - lo) as u32,
        });
    }
    0
}
