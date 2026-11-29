#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, unreachable,
};
use core::ops::Range;
use margoengine_physics_kernel_common::pinned::{cos, sin};

const INVALID: i32 = 1;
const UNLOADING: i32 = 2;

type Config = [f64; 7];
type State = [f64; 6];
type Drive = [f64; 4];

#[cfg(target_arch = "wasm32")]
struct ArenaOnly;

#[cfg(target_arch = "wasm32")]
unsafe impl core::alloc::GlobalAlloc for ArenaOnly {
    unsafe fn alloc(&self, _: core::alloc::Layout) -> *mut u8 {
        core::ptr::null_mut()
    }
    unsafe fn dealloc(&self, _: *mut u8, _: core::alloc::Layout) {}
}

#[cfg(target_arch = "wasm32")]
#[global_allocator]
static NO_HEAP: ArenaOnly = ArenaOnly;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    unreachable()
}

fn finite(values: &[f64]) -> bool {
    values.iter().all(|x| x.is_finite())
}

fn support(drive: Drive, time: f64) -> [f64; 2] {
    let [height, amplitude, frequency, phase] = drive;
    if amplitude == 0.0 {
        return [height, 0.0];
    }
    let tau = core::f64::consts::TAU;
    let omega = tau * frequency;
    let mut angle = omega * time + phase;
    if angle.abs() >= 1_048_576.0 {
        // Reduce cycles before multiplying by the approximate irrational
        // constant. This preserves an exact fractional cycle on dyadic clocks.
        angle = (time * frequency % 1.0) * tau + phase % tau;
    }
    [
        height + amplitude * sin(angle),
        amplitude * omega * cos(angle),
    ]
}

// Apply the independent support and saddle spring-dampers in two SIMD lanes.
// The same multiply/add order is used for the scalar native test build.
fn unloaded_reactions(
    stiffness: [f64; 2],
    damping: [f64; 2],
    compression: [f64; 2],
    closing_speed: [f64; 2],
    dt: f64,
) -> [f64; 2] {
    #[cfg(target_arch = "wasm32")]
    {
        let [kh, kr] = stiffness;
        let [ch, cr] = damping;
        let [xh, xr] = compression;
        let [vh, vr] = closing_speed;
        let elastic = f64x2_mul(f64x2(kh, kr), f64x2(xh, xr));
        let dissipative = f64x2_mul(f64x2(ch, cr), f64x2(vh, vr));
        let impulse = f64x2_mul(f64x2_add(elastic, dissipative), f64x2_splat(dt));
        [
            f64x2_extract_lane::<0>(impulse),
            f64x2_extract_lane::<1>(impulse),
        ]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        core::array::from_fn(|i| {
            (stiffness[i] * compression[i] + damping[i] * closing_speed[i]) * dt
        })
    }
}

fn solve(
    state: State,
    cfg: Config,
    drive: Drive,
    dt: f64,
    gravity_step: f64,
    time: f64,
) -> Result<State, i32> {
    let [horse_mass, rider_mass, kh, ch, kr, cr, gap] = cfg;
    if !finite(&cfg)
        || !finite(&state)
        || !finite(&drive)
        || horse_mass <= 0.0
        || rider_mass < 0.0
        || kh <= 0.0
        || ch < 0.0
        || kr <= 0.0
        || cr < 0.0
        || gap < 0.0
        || drive[1] < 0.0
        || drive[2] < 0.0
    {
        return Err(INVALID);
    }
    let [horse_y, horse_v, rider_y, rider_v, _, _] = state;
    let [support_y, support_v] = support(drive, time);
    let horse_free = horse_v + gravity_step;
    let rider_free = rider_v + gravity_step;
    let support_free_compression = (support_y - horse_y) - dt * horse_free;
    let seat_free_closing = horse_free - rider_free;
    let seat_free_compression = (horse_y - rider_y) + gap + dt * seat_free_closing;
    let [support_free, seat_free] = unloaded_reactions(
        [kh, kr],
        [ch, cr],
        [
            support_free_compression,
            if rider_mass == 0.0 {
                0.0
            } else {
                seat_free_compression
            },
        ],
        [
            support_v - horse_free,
            if rider_mass == 0.0 {
                0.0
            } else {
                seat_free_closing
            },
        ],
        dt,
    );

    // Backward Euler endpoints give the spring-dampers effective impulse
    // slopes A = dt*(kH*dt+cH), B = dt*(kS*dt+cS). For impulses p (support)
    // and q (saddle), p = P0 - A*dH, q = Q0 + B*(dH-dR), with velocity
    // increments from free fall dH = (p-q)/mH, dR = q/mR.
    let slope_horse = dt * (kh * dt + ch);
    let effective_horse = horse_mass + slope_horse;
    if !finite(&[support_free, seat_free, effective_horse]) {
        return Err(INVALID);
    }
    let horse_bias = support_free / effective_horse;
    let (saddle_impulse, rider_delta) = if rider_mass == 0.0 {
        (0.0, 0.0)
    } else {
        // Eliminate p with the horse row and solve for dR before q. Positive
        // effective masses avoid determinant cancellation and avoid computing
        // the inverse of a very small rider mass or spring stiffness.
        let slope_rider = dt * (kr * dt + cr);
        let effective_rider = rider_mass + slope_rider;
        if !effective_rider.is_finite() {
            return Err(INVALID);
        }
        let seat_share = slope_rider / effective_rider;
        let denom = 1.0 + (seat_share * rider_mass) / effective_horse;
        if !denom.is_finite() {
            return Err(INVALID);
        }
        let delta = (seat_free / effective_rider) / denom + (seat_share / denom) * horse_bias;
        (rider_mass * delta, delta)
    };
    let support_impulse = (horse_mass / effective_horse) * support_free
        + (slope_horse / effective_horse) * saddle_impulse;
    let horse_v = horse_free + (horse_bias - saddle_impulse / effective_horse);
    let horse_y = horse_y + dt * horse_v;
    let (rider_y, rider_v) = if rider_mass == 0.0 {
        (horse_y + gap, horse_v)
    } else {
        let speed = rider_free + rider_delta;
        (rider_y + dt * speed, speed)
    };
    let trial = [
        horse_y,
        horse_v,
        rider_y,
        rider_v,
        support_impulse,
        saddle_impulse,
    ];
    if !finite(&trial) {
        return Err(INVALID);
    }
    // A negative rider correction still implies negative saddle impulse
    // when the impulse itself underflows for a very small positive mass.
    if support_impulse < 0.0 || rider_delta < 0.0 {
        return Err(UNLOADING);
    }
    Ok(trial)
}

fn region<T>(ptr: *const T, count: usize) -> Option<Range<usize>> {
    let start = ptr as usize;
    let bytes = count.checked_mul(size_of::<T>())?;
    let end = start.checked_add(bytes)?;
    if start == 0 || !start.is_multiple_of(align_of::<T>()) || bytes > isize::MAX as usize {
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

// The caller owns a separate trial page and a dedicated stack. It must publish
// the trial page only when the entire batch succeeds.
#[unsafe(no_mangle)]
unsafe extern "C" fn rider_seat_step(
    accepted: *const State,
    trial: *mut State,
    config: *const Config,
    drive: *const Drive,
    count: usize,
    dt: f64,
    gravity_y: f64,
    time: f64,
) -> i32 {
    if dt <= 0.0 || !finite(&[dt, gravity_y, time]) {
        return INVALID;
    }
    let gravity_step = gravity_y * dt;
    if !gravity_step.is_finite() {
        return INVALID;
    }
    if count == 0 {
        return 0;
    }
    let [
        Some(accepted_range),
        Some(trial_range),
        Some(config_range),
        Some(drive_range),
    ] = [
        region(accepted, count),
        region(trial, count),
        region(config, count),
        region(drive, count),
    ]
    else {
        return INVALID;
    };
    if [accepted_range, config_range, drive_range]
        .iter()
        .any(|range| overlaps(range, &trial_range))
    {
        return INVALID;
    }
    let accepted = unsafe { core::slice::from_raw_parts(accepted, count) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial, count) };
    let config = unsafe { core::slice::from_raw_parts(config, count) };
    let drive = unsafe { core::slice::from_raw_parts(drive, count) };
    for (((state, candidate), cfg), support) in accepted.iter().zip(trial).zip(config).zip(drive) {
        match solve(*state, *cfg, *support, dt, gravity_step, time) {
            Ok(result) => *candidate = result,
            Err(status) => return status,
        }
    }
    0
}

#[cfg(test)]
mod tests;
