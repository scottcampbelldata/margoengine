//! SEA-12 held body wrenches. A data-free SIMD module which imports the world arena.
#![no_std]
#![cfg(target_arch = "wasm32")]

use core::arch::wasm32::{f64x2, f64x2_extract_lane, f64x2_mul, memory_size, unreachable};

mod drag;
mod hydrostatics;
mod radiation;
mod wind;
use drag::{DRAG_INPUT_WORDS, DRAG_OUTPUT_WORDS, drag_row};
use hydrostatics::{HYDRO_INPUT_WORDS, HYDRO_OUTPUT_WORDS, hydrostatics_row};
use radiation::{RADIATION_INPUT_WORDS, Regions, radiation_row};
use wind::{WIND_WORDS, wind_row};

// The pinned-math crate holds optional allocating routines; this module links only its scalar arithmetic.
struct NoAllocation;

unsafe impl core::alloc::GlobalAlloc for NoAllocation {
    unsafe fn alloc(&self, _: core::alloc::Layout) -> *mut u8 {
        core::ptr::null_mut()
    }

    unsafe fn dealloc(&self, _: *mut u8, _: core::alloc::Layout) {}
}

#[global_allocator]
static ALLOCATOR: NoAllocation = NoAllocation;

const INPUT_WORDS: usize = 32;
const COUPLED_WORDS: usize = INPUT_WORDS + 9;
const OUTPUT_WORDS: usize = 6;
const MOBILITY_WORDS: usize = 9;

#[panic_handler]
fn trap(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

/// Two independent products run in SIMD. Do not reassociate the scalar sum or use a fused multiply-add.
#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    let products = f64x2_mul(f64x2(a[0], a[1]), f64x2(b[0], b[1]));
    (f64x2_extract_lane::<0>(products) + f64x2_extract_lane::<1>(products)) + a[2] * b[2]
}

#[inline]
fn solve(matrix: [f64; 9], vector: [f64; 3]) -> [f64; 3] {
    let [a, b, c, d, e, f, g, h, i] = matrix;
    let first = e * i - f * h;
    let second = -(d * i - f * g);
    let third = d * h - e * g;
    let determinant = (a * first + b * second) + c * third;
    [
        dot3(
            [
                first / determinant,
                -(b * i - c * h) / determinant,
                (b * f - c * e) / determinant,
            ],
            vector,
        ),
        dot3(
            [
                second / determinant,
                (a * i - c * g) / determinant,
                -(a * f - c * d) / determinant,
            ],
            vector,
        ),
        dot3(
            [
                third / determinant,
                -(a * h - b * g) / determinant,
                (a * e - b * d) / determinant,
            ],
            vector,
        ),
    ]
}

/// One element of (I + added rotational inertia * dry world inverse inertia).
#[inline]
fn angular_element(diagonal: f64, added: [f64; 3], mobility: [f64; 3]) -> f64 {
    let products = f64x2_mul(f64x2(added[0], added[1]), f64x2(mobility[0], mobility[1]));
    ((diagonal + f64x2_extract_lane::<0>(products)) + f64x2_extract_lane::<1>(products))
        + added[2] * mobility[2]
}

#[inline]
fn hold(input: &[f64; INPUT_WORDS], gravity: f64) -> [f64; OUTPUT_WORDS] {
    let m = input[1];
    let weight = -m * gravity;
    let translation = solve(
        [
            m + input[8],
            input[9],
            input[10],
            input[11],
            m + input[12],
            input[13],
            input[14],
            input[15],
            m + input[16],
        ],
        [input[2] + 0.0, input[3] + weight, input[4] + 0.0],
    );
    let mut torque = [input[5], input[6], input[7]];
    let a = [input[17], input[18], input[19]];
    let b = [input[20], input[21], input[22]];
    let c = [input[23], input[24], input[25]];
    if a != [0.0; 3] || b != [0.0; 3] || c != [0.0; 3] {
        let [xx, xy, xz, yy, yz, zz] = [
            input[26], input[27], input[28], input[29], input[30], input[31],
        ];
        let u = [xx, xy, xz];
        let v = [xy, yy, yz];
        let w = [xz, yz, zz];
        torque = solve(
            [
                angular_element(1.0, a, u),
                angular_element(0.0, a, v),
                angular_element(0.0, a, w),
                angular_element(0.0, b, u),
                angular_element(1.0, b, v),
                angular_element(0.0, b, w),
                angular_element(0.0, c, u),
                angular_element(0.0, c, v),
                angular_element(1.0, c, w),
            ],
            torque,
        );
    }
    [
        m * translation[0] - 0.0,
        m * translation[1] - weight,
        m * translation[2] - 0.0,
        torque[0],
        torque[1],
        torque[2],
    ]
}

/// Forms (I + A M_dry^-1) in wrench space. The last nine input words are
/// the translation-to-rotation block of the symmetric added inertia A.
fn hold_coupled(
    input: &[f64; COUPLED_WORDS],
    gravity: f64,
    axes: [bool; 3],
) -> [f64; OUTPUT_WORDS] {
    let [xx, xy, xz, yy, yz, zz] = [
        input[26], input[27], input[28], input[29], input[30], input[31],
    ];
    let angular_mobility = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
    let mass = input[1];
    let inverse_mass = axes.map(|free| if free { 1.0 / mass } else { 0.0 });
    let weight = -mass * gravity;
    let mut system = [[0.0; 7]; 6];
    for (row, equation) in system.iter_mut().enumerate() {
        let (linear, angular) = if row < 3 {
            (block_row(input, 8, row), block_row(input, INPUT_WORDS, row))
        } else {
            let at = INPUT_WORDS + row - 3;
            (
                [input[at], input[at + 3], input[at + 6]],
                block_row(input, 17, row - 3),
            )
        };
        for col in 0..3 {
            let linear_diagonal = if row == col { 1.0 } else { 0.0 };
            let angular_diagonal = if row == col + 3 { 1.0 } else { 0.0 };
            equation[col] = linear_diagonal + linear[col] * inverse_mass[col];
            equation[col + 3] = angular_element(angular_diagonal, angular, angular_mobility[col]);
        }
        equation[6] = input[2 + row] + if row == 1 { weight } else { 0.0 };
    }
    let mut held = solve_coupled(system);
    held[1] -= weight;
    held
}

#[inline]
fn block_row(input: &[f64; COUPLED_WORDS], offset: usize, row: usize) -> [f64; 3] {
    let start = offset + 3 * row;
    [input[start], input[start + 1], input[start + 2]]
}

fn solve_coupled(mut system: [[f64; 7]; 6]) -> [f64; 6] {
    for k in 0..6 {
        let mut pivot = k;
        for row in k + 1..6 {
            if system[row][k].abs() > system[pivot][k].abs() {
                pivot = row;
            }
        }
        let diagonal = system[pivot][k];
        if diagonal == 0.0 || !diagonal.is_finite() {
            return [f64::NAN; 6];
        }
        system.swap(pivot, k);
        let top = system[k];
        for row in system.iter_mut().skip(k + 1) {
            let multiplier = row[k] / diagonal;
            for column in k + 1..7 {
                row[column] -= multiplier * top[column];
            }
        }
    }
    let mut solution = [0.0; 6];
    for k in (0..6).rev() {
        let mut rhs = system[k][6];
        for j in k + 1..6 {
            rhs -= system[k][j] * solution[j];
        }
        solution[k] = rhs / system[k][k];
    }
    solution
}

fn region_end(
    address: u32,
    rows: u32,
    words: usize,
    word_bytes: u64,
    arena_bytes: u64,
) -> Option<u64> {
    let address = u64::from(address);
    let byte_len = u64::from(rows) * words as u64 * word_bytes;
    let end = address + byte_len;
    (address > 0
        && address % word_bytes == 0
        && byte_len <= isize::MAX as u64
        && end <= arena_bytes)
        .then_some(end)
}

/// Adds the held wrench of each input to its selected output row. Return zero on success, -1 for the
/// argument envelope, or the one-based input index of a row with an invalid address or nonfinite arithmetic.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_hold(
    scratch: u32,
    count: u32,
    force_region: u32,
    force_rows: u32,
    gravity: f64,
) -> i32 {
    hold_rows(
        scratch,
        count,
        force_region,
        force_rows,
        gravity,
        None,
        |input, gravity, _| hold(input, gravity),
    )
}

/// Adds held wrenches with all six motions coupled. The input has the legacy
/// 32 words followed by the nine cross-inertia words in row-major order.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_hold_coupled(
    scratch: u32,
    count: u32,
    force_region: u32,
    force_rows: u32,
    gravity: f64,
) -> i32 {
    hold_rows(
        scratch,
        count,
        force_region,
        force_rows,
        gravity,
        None,
        hold_coupled,
    )
}

/// Uses the linear free axes from the layout-1 f32 rigid mobility port. The packed input still holds
/// 41 words, with the six projected angular entries already copied into the dry inertia slots.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_hold_coupled_mobility(
    scratch: u32,
    count: u32,
    force_region: u32,
    force_rows: u32,
    gravity: f64,
    mobility: u32,
) -> i32 {
    hold_rows(
        scratch,
        count,
        force_region,
        force_rows,
        gravity,
        Some(mobility),
        hold_coupled,
    )
}

/// The hydrostatics of rows `from` to `to` (exclusive) of `rows` packed inputs, written to the same rows of the
/// output. Rows are independent: threads take disjoint ranges and write disjoint rows. Returns zero on success, -1
/// for the argument envelope, or the one-based index of a row with a bad kind, address or index.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_hydrostatics(
    input: u32,
    output: u32,
    rows: u32,
    from: u32,
    to: u32,
) -> i32 {
    if from > to || to > rows {
        return -1;
    }
    if from == to {
        return 0;
    }
    let arena_bytes = memory_size::<0>() as u64 * 65_536;
    let Some(input_end) = region_end(input, rows, HYDRO_INPUT_WORDS, 8, arena_bytes) else {
        return -1;
    };
    let Some(output_end) = region_end(output, rows, HYDRO_OUTPUT_WORDS, 8, arena_bytes) else {
        return -1;
    };
    if u64::from(input) < output_end && u64::from(output) < input_end {
        return -1;
    }
    let input_ptr = input as *const [f64; HYDRO_INPUT_WORDS];
    let output_ptr = output as *mut [f64; HYDRO_OUTPUT_WORDS];
    for index in from..to {
        // The rectangular regions were checked above; a mesh row's own addresses are checked by the row.
        let row = unsafe { &*input_ptr.add(index as usize) };
        let out = unsafe { &mut *output_ptr.add(index as usize) };
        if !unsafe { hydrostatics_row(row, out, arena_bytes) } {
            return index as i32 + 1;
        }
    }
    0
}

/// The drag of rows `from` to `to` (exclusive) of `rows` packed inputs (drag.rs), written to the same rows of the
/// output. Rows are independent: threads take disjoint ranges and write disjoint rows. Returns zero on success, -1
/// for the argument envelope, or the one-based index of the first row in the range the TypeScript path refuses.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_drag(input: u32, output: u32, rows: u32, from: u32, to: u32) -> i32 {
    if from > to || to > rows {
        return -1;
    }
    if from == to {
        return 0;
    }
    let arena_bytes = memory_size::<0>() as u64 * 65_536;
    let Some(input_end) = region_end(input, rows, DRAG_INPUT_WORDS, 8, arena_bytes) else {
        return -1;
    };
    let Some(output_end) = region_end(output, rows, DRAG_OUTPUT_WORDS, 8, arena_bytes) else {
        return -1;
    };
    if u64::from(input) < output_end && u64::from(output) < input_end {
        return -1;
    }
    let input_ptr = input as *const [f64; DRAG_INPUT_WORDS];
    let output_ptr = output as *mut [f64; DRAG_OUTPUT_WORDS];
    for index in from..to {
        // The rectangular regions were checked above.
        let row = unsafe { &*input_ptr.add(index as usize) };
        let out = unsafe { &mut *output_ptr.add(index as usize) };
        if !drag_row(row, out) {
            return index as i32 + 1;
        }
    }
    0
}

/// One round of the windage of rows `from` to `to` (exclusive) of `rows` rows (wind.rs), each read and written in
/// place, with `scratch_bytes` of scratch at `scratch` for the caller alone. Rows are independent: threads take
/// disjoint ranges, each with its own scratch. Returns zero, or -1 for the argument envelope; a row the kernel
/// cannot take is marked as left to the TypeScript path.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_wind(
    input: u32,
    rows: u32,
    from: u32,
    to: u32,
    scratch: u32,
    scratch_bytes: u32,
) -> i32 {
    if from > to || to > rows {
        return -1;
    }
    if from == to {
        return 0;
    }
    let arena_bytes = memory_size::<0>() as u64 * 65_536;
    let Some(input_end) = region_end(input, rows, WIND_WORDS, 8, arena_bytes) else {
        return -1;
    };
    let scratch_end = u64::from(scratch) + u64::from(scratch_bytes);
    if scratch == 0
        || scratch % 8 != 0
        || scratch_end > arena_bytes
        || (u64::from(input) < scratch_end && u64::from(scratch) < input_end)
    {
        return -1;
    }
    let input_ptr = input as *mut [f64; WIND_WORDS];
    for index in from..to {
        // The rectangular region was checked above; a mesh row's own addresses are checked by the row.
        let row = unsafe { &mut *input_ptr.add(index as usize) };
        unsafe { wind_row(row, scratch as usize, scratch_bytes as usize, arena_bytes) };
    }
    0
}

/// The radiation memory of rows `from` to `to` (exclusive) of `rows` bodies (radiation.rs): each advances its own
/// words of the `history` and writes its modes' loads at its own words of the `output`, reading its modes from the
/// `table`; the three lengths are in f64 words. Bodies are independent: threads take disjoint ranges. Returns zero
/// on success, -1 for the argument envelope, or the one-based index of a row that points outside a region.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_radiation(
    input: u32,
    rows: u32,
    from: u32,
    to: u32,
    table: u32,
    table_words: u32,
    history: u32,
    history_words: u32,
    output: u32,
    output_words: u32,
) -> i32 {
    if from > to || to > rows {
        return -1;
    }
    if from == to {
        return 0;
    }
    let arena_bytes = memory_size::<0>() as u64 * 65_536;
    let Some(input_end) = region_end(input, rows, RADIATION_INPUT_WORDS, 8, arena_bytes) else {
        return -1;
    };
    let (Some(table_end), Some(history_end), Some(output_end)) = (
        region_end(table, table_words, 1, 8, arena_bytes),
        region_end(history, history_words, 1, 8, arena_bytes),
        region_end(output, output_words, 1, 8, arena_bytes),
    ) else {
        return -1;
    };
    // The written regions (history, output) overlap nothing else.
    let apart =
        |a: u32, a_end: u64, b: u32, b_end: u64| u64::from(a) >= b_end || u64::from(b) >= a_end;
    if !(apart(history, history_end, output, output_end)
        && apart(history, history_end, input, input_end)
        && apart(history, history_end, table, table_end)
        && apart(output, output_end, input, input_end)
        && apart(output, output_end, table, table_end))
    {
        return -1;
    }
    let regions = Regions {
        table: table as *const f64,
        table_words: table_words as usize,
        history: history as *mut f64,
        history_words: history_words as usize,
        output: output as *mut f64,
        output_words: output_words as usize,
    };
    let input_ptr = input as *const [f64; RADIATION_INPUT_WORDS];
    for index in from..to {
        // The regions were checked above; the row checks its own addresses in them.
        let row = unsafe { &*input_ptr.add(index as usize) };
        if !unsafe { radiation_row(row, &regions) } {
            return index as i32 + 1;
        }
    }
    0
}

/// One thread's share of a batch: rows part * rows / parts to (part + 1) * rows / parts of the stage's job. The job
/// is three u32 words a stage (the input address, the output address, the row count): stage 0 the hydrostatics,
/// stage 1 the drag; then the wind's four (its rows' address, the first part's scratch address, the row count, the
/// scratch bytes a part), stage 2; then the radiation's eight (its rows' address and count, then the address and
/// f64 words of the table, the history and the output), stage 3. Zero on success. Each part writes only its own
/// output rows, so the parts run at once and any number of them gives the same bits.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn loads_thread_phase(
    job: *const [u32; 18],
    stage: u32,
    part: u32,
    parts: u32,
) -> u32 {
    if stage > 3 || part >= parts {
        return 1;
    }
    let Some(job) = (unsafe { job.as_ref() }) else {
        return 1;
    };
    let at = if stage == 3 { 9 } else { 3 * stage as usize };
    let rows = u64::from(job[at + 2]);
    let from = (u64::from(part) * rows / u64::from(parts)) as u32;
    let to = ((u64::from(part) + 1) * rows / u64::from(parts)) as u32;
    let status = if stage == 2 {
        let Some(scratch) = job[9]
            .checked_mul(part)
            .and_then(|offset| job[7].checked_add(offset))
        else {
            return 1;
        };
        unsafe { loads_wind(job[6], job[8], from, to, scratch, job[9]) }
    } else if stage == 3 {
        unsafe {
            loads_radiation(
                job[10], job[11], from, to, job[12], job[13], job[14], job[15], job[16], job[17],
            )
        }
    } else if stage == 0 {
        unsafe { loads_hydrostatics(job[at], job[at + 1], job[at + 2], from, to) }
    } else {
        unsafe { loads_drag(job[at], job[at + 1], job[at + 2], from, to) }
    };
    (status != 0) as u32
}

fn hold_rows<const WORDS: usize>(
    scratch: u32,
    count: u32,
    force_region: u32,
    force_rows: u32,
    gravity: f64,
    mobility: Option<u32>,
    solve: impl Fn(&[f64; WORDS], f64, [bool; 3]) -> [f64; OUTPUT_WORDS],
) -> i32 {
    if !(gravity.is_finite() && gravity >= 0.0) || count > force_rows {
        return -1;
    }
    if count == 0 {
        return 0;
    }
    let arena_bytes = memory_size::<0>() as u64 * 65_536;
    let Some(input_end) = region_end(scratch, count, WORDS, 8, arena_bytes) else {
        return -1;
    };
    let Some(output_end) = region_end(force_region, force_rows, OUTPUT_WORDS, 8, arena_bytes)
    else {
        return -1;
    };
    if u64::from(scratch) < output_end && u64::from(force_region) < input_end {
        return -1;
    }
    let mobility = if let Some(address) = mobility {
        let Some(end) = region_end(address, force_rows, MOBILITY_WORDS, 4, arena_bytes) else {
            return -1;
        };
        if u64::from(address) < output_end && u64::from(force_region) < end {
            return -1;
        }
        Some(address as *const [f32; MOBILITY_WORDS])
    } else {
        None
    };

    let input_ptr = scratch as *const [f64; WORDS];
    let output_ptr = force_region as *mut [f64; OUTPUT_WORDS];
    for index in 0..count {
        // The rectangular regions were checked above, and the selected row is validated before writing it.
        let input = unsafe { &*input_ptr.add(index as usize) };
        let row = input[0] as u32;
        if input[0] != f64::from(row)
            || row >= force_rows
            || input[1] <= 0.0
            || input.iter().any(|value| !value.is_finite())
        {
            return index as i32 + 1;
        }
        let axes = if let Some(mobility) = mobility {
            let response = unsafe { &*mobility.add(row as usize) };
            let linear = [response[0], response[1], response[2]];
            if linear
                .iter()
                .any(|value| !value.is_finite() || *value < 0.0)
            {
                return index as i32 + 1;
            }
            linear.map(|value| value > 0.0)
        } else {
            [true; 3]
        };
        let wrench = solve(input, gravity, axes);
        let output = unsafe { &mut *output_ptr.add(row as usize) };
        let next = [
            output[0] + wrench[0],
            output[1] + wrench[1],
            output[2] + wrench[2],
            output[3] + wrench[3],
            output[4] + wrench[4],
            output[5] + wrench[5],
        ];
        if next.iter().any(|value| !value.is_finite()) {
            return index as i32 + 1;
        }
        *output = next;
    }
    0
}
