#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::unreachable;
use core::ops::Range;

mod advection;
mod grid;
mod pair;
mod pressure;

use advection::{Source, Step, predict_velocity, transport_scalars};
use grid::Grid;

const INVALID: i32 = 1;
const CFL: i32 = 2;
const RESIDUAL: i32 = 3;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

#[cfg(not(target_arch = "wasm32"))]
fn unreachable() -> ! {
    unreachable!("invalid smoke grid arena range")
}

fn at<T>(values: &[T], i: usize) -> &T {
    values.get(i).unwrap_or_else(|| unreachable())
}

fn at_mut<T>(values: &mut [T], i: usize) -> &mut T {
    values.get_mut(i).unwrap_or_else(|| unreachable())
}

fn take(values: &[f64], count: usize) -> (&[f64], &[f64]) {
    values
        .split_at_checked(count)
        .unwrap_or_else(|| unreachable())
}

fn take_mut(values: &mut [f64], count: usize) -> (&mut [f64], &mut [f64]) {
    values
        .split_at_mut_checked(count)
        .unwrap_or_else(|| unreachable())
}

fn velocities<'a>(values: &'a [&mut [f64]; 3]) -> [&'a [f64]; 3] {
    let [x, y, z] = values;
    [x, y, z]
}

fn acceptable_temperature(reference: f64, anomaly: f64) -> bool {
    let temperature = reference + anomaly;
    temperature.is_finite() && temperature > 0.0
}

fn run(
    step: &Step,
    current: &[f64],
    trial: &mut [f64],
    scratch: &mut [f64],
    work: &mut [f64; 6],
) -> Result<(), i32> {
    let grid = step.grid;
    let (density, current) = take(current, grid.cells);
    let (anomaly, current) = take(current, grid.cells);
    let (x_velocity, current) = take(current, grid.face_sizes[0]);
    let (y_velocity, z_velocity) = take(current, grid.face_sizes[1]);
    let current_velocity = [x_velocity, y_velocity, z_velocity];
    if density.iter().any(|&rho| !rho.is_finite() || rho < 0.0)
        || anomaly
            .iter()
            .any(|&theta| !acceptable_temperature(step.temperature_ref, theta))
        || current_velocity
            .into_iter()
            .flatten()
            .any(|v| !v.is_finite())
        || (step.source.seconds != 0.0
            && (step
                .source
                .density
                .iter()
                .any(|&v| !v.is_finite() || v < 0.0)
                || step.source.anomaly.iter().any(|v| !v.is_finite())))
    {
        return Err(INVALID);
    }
    let (next_density, trial) = take_mut(trial, grid.cells);
    let (next_anomaly, trial) = take_mut(trial, grid.cells);
    let (next_x, trial) = take_mut(trial, grid.face_sizes[0]);
    let (next_y, next_z) = take_mut(trial, grid.face_sizes[1]);
    let mut velocity = [next_x, next_y, next_z];
    predict_velocity(step, current_velocity, &mut velocity, anomaly, &mut work[3])?;
    pressure::project(grid, &mut velocity, scratch, work)?;
    transport_scalars(
        step,
        velocities(&velocity),
        [density, anomaly],
        [next_density, next_anomaly],
        &mut work[3],
    )?;
    let [positive, negative] = grid.door_flux(velocity[0]);
    if !positive.is_finite() || !negative.is_finite() {
        return Err(INVALID);
    }
    work[4] = positive;
    work[5] = negative;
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

fn disjoint(ranges: [Range<usize>; 6]) -> bool {
    for (i, current) in ranges.iter().enumerate() {
        for next in ranges.iter().skip(i + 1) {
            if current.start < next.end && next.start < current.end {
                return false;
            }
        }
    }
    true
}

// All arguments point into disjoint caller-owned arena regions. The host allocates
// the module's dedicated stack and commits the trial state after status 0 only.
#[unsafe(no_mangle)]
unsafe extern "C" fn smoke_flow_step(
    current: *const f64,
    trial: *mut f64,
    config: *const [f64; 13],
    source: *const f64,
    scratch: *mut f64,
    work: *mut [f64; 6],
    dt: f64,
    door_open: i32,
    source_scale: f64,
) -> i32 {
    let Some(config_range) = range(config.cast(), 13) else {
        return INVALID;
    };
    if !dt.is_finite()
        || dt <= 0.0
        || !(0.0..=1.0).contains(&source_scale)
        || !(0..=1).contains(&door_open)
    {
        return INVALID;
    }
    let config = unsafe { config.read() };
    let Some(grid) = Grid::new(&config, door_open == 1) else {
        return INVALID;
    };
    let t_ref = config[4];
    let ratio = dt / grid.spacing;
    let buoyancy = [
        -config[5] / t_ref * dt,
        -config[6] / t_ref * dt,
        -config[7] / t_ref * dt,
    ];
    if !t_ref.is_finite()
        || t_ref <= 0.0
        || !ratio.is_finite()
        || ratio <= 0.0
        || buoyancy.iter().any(|g| !g.is_finite())
    {
        return INVALID;
    }
    let Some(source_len) = grid.cells.checked_mul(2) else {
        return INVALID;
    };
    let Some(scratch_len) = grid.cells.checked_mul(4) else {
        return INVALID;
    };
    let Some(state_len) = grid
        .face_sizes
        .into_iter()
        .try_fold(source_len, usize::checked_add)
    else {
        return INVALID;
    };
    let [
        Some(current_range),
        Some(trial_range),
        Some(source_range),
        Some(scratch_range),
        Some(work_range),
    ] = [
        range(current, state_len),
        range(trial, state_len),
        range(source, source_len),
        range(scratch, scratch_len),
        range(work.cast(), 6),
    ]
    else {
        return INVALID;
    };
    if !disjoint([
        current_range,
        trial_range,
        config_range,
        source_range,
        scratch_range,
        work_range,
    ]) {
        return INVALID;
    }
    let current = unsafe { core::slice::from_raw_parts(current, state_len) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial, state_len) };
    let source = unsafe { core::slice::from_raw_parts(source, source_len) };
    let scratch = unsafe { core::slice::from_raw_parts_mut(scratch, scratch_len) };
    let work = unsafe { &mut *work };
    work.fill(0.0);
    let (density, anomaly) = take(source, grid.cells);
    let step = Step {
        grid: &grid,
        source: Source {
            density,
            anomaly,
            seconds: source_scale * dt,
        },
        ratio,
        temperature_ref: t_ref,
        buoyancy,
    };
    run(&step, current, trial, scratch, work).err().unwrap_or(0)
}

#[cfg(test)]
mod tests;
