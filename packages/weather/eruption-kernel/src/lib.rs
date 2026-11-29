#![cfg_attr(target_arch = "wasm32", no_std)]

// Woods (1988) for the volcanic column mixture and Woodhouse et al. (2013)
// for momentum transfer in entrainment of crosswind. This is the native engine
// implementation of Eruption's steady centreline, not a combustion model.

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sqrt, memory_size, v128,
};
use core::mem::{MaybeUninit, align_of, size_of};
use margoengine_physics_kernel_common::atmosphere::{STANDARD_GRAVITY, standard_atmosphere};
use margoengine_physics_kernel_common::pinned::pow;

#[cfg(target_arch = "wasm32")]
struct NoHeap;

#[cfg(target_arch = "wasm32")]
unsafe impl core::alloc::GlobalAlloc for NoHeap {
    unsafe fn alloc(&self, _: core::alloc::Layout) -> *mut u8 {
        core::ptr::null_mut()
    }

    unsafe fn dealloc(&self, _: *mut u8, _: core::alloc::Layout) {}
}

#[cfg(target_arch = "wasm32")]
#[global_allocator]
static NO_HEAP: NoHeap = NoHeap;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const G: f64 = STANDARD_GRAVITY;
const C_SOLIDS: f64 = 1100.0;
const C_VAPOUR: f64 = 1810.0;
const C_AIR: f64 = 1000.0;
const R_VAPOUR: f64 = 462.0;
const R_AIR: f64 = 287.0;
const MAGMA: f64 = 2500.0;
const MAX_STEPS: usize = 200_000;
const MAX_HEIGHT: f64 = 80_000.0;
const HEADER: usize = 3;
const COLUMNS: usize = 9;
const BAD_INPUT: i32 = -1;
const OUTPUT_EXHAUSTED: i32 = -2;
const WORK_LIMIT: i32 = -3;

type State = [f64; 6];
type Row = [f64; COLUMNS];
type Output = MaybeUninit<Row>;

#[derive(Clone, Copy)]
struct Inputs {
    rate: f64,
    wind_10m: f64,
    ground: f64,
    sea_temperature: f64,
    tropopause: f64,
    exit_speed: f64,
    exit_temperature: f64,
    gas_fraction: f64,
    axial_entrainment: f64,
    wind_entrainment: f64,
    front_speed: f64,
}

impl Inputs {
    fn from_words(words: [f64; 11]) -> Option<Self> {
        let [
            rate,
            wind_10m,
            ground,
            sea_temperature,
            tropopause,
            exit_speed,
            exit_temperature,
            gas_fraction,
            axial_entrainment,
            wind_entrainment,
            front_speed,
        ] = words;
        if !words.into_iter().all(f64::is_finite)
            || !(rate > 0.0
                && wind_10m >= 0.0
                && sea_temperature > 0.0
                && tropopause > 0.0
                && exit_speed > 0.0
                && exit_temperature > 0.0
                && gas_fraction > 0.0
                && gas_fraction < 1.0
                && axial_entrainment >= 0.0
                && wind_entrainment >= 0.0
                && front_speed > 0.0)
        {
            return None;
        }
        Some(Self {
            rate,
            wind_10m,
            ground,
            sea_temperature,
            tropopause,
            exit_speed,
            exit_temperature,
            gas_fraction,
            axial_entrainment,
            wind_entrainment,
            front_speed,
        })
    }
}

#[derive(Clone, Copy)]
struct Mixture {
    speed: f64,
    temperature: f64,
    density: f64,
    air_density: f64,
    air_temperature: f64,
    radius: f64,
}

impl Mixture {
    fn valid(self) -> bool {
        [
            self.speed,
            self.temperature,
            self.density,
            self.air_density,
            self.air_temperature,
            self.radius,
        ]
        .into_iter()
        .all(|value| value > 0.0 && value.is_finite())
    }

    fn sample(self, s: f64, x: f64, z: f64, time: f64) -> Row {
        [
            s,
            x,
            z,
            self.radius,
            self.speed,
            self.density,
            self.air_density,
            self.temperature,
            time,
        ]
    }
}

struct Column {
    inputs: Inputs,
    source: f64,
    solids: f64,
    vapour: f64,
    wind_cap: f64,
}

impl Column {
    fn new(inputs: Inputs) -> Self {
        let source = inputs.rate / core::f64::consts::PI;
        Self {
            source,
            solids: (1.0 - inputs.gas_fraction) * source,
            vapour: inputs.gas_fraction * source,
            wind_cap: (inputs.tropopause - inputs.ground).max(10.0),
            inputs,
        }
    }

    fn vent(&self) -> State {
        let q = self.source;
        let u = self.inputs.exit_speed;
        let heat_capacity = (self.solids * C_SOLIDS + self.vapour * C_VAPOUR) / q;
        [
            q,
            0.0,
            q * u,
            q * heat_capacity * self.inputs.exit_temperature + 0.5 * q * u * u,
            0.0,
            0.0,
        ]
    }

    fn mix(&self, [q, px, pz, energy, _, z]: State) -> Mixture {
        let speed = momentum_norm(px, pz) / q;
        let air = q - self.source;
        let cp = (self.solids * C_SOLIDS + self.vapour * C_VAPOUR + air * C_AIR) / q;
        let temperature = (energy / q - 0.5 * speed * speed - G * z) / cp;
        let gas = self.vapour + air;
        let gas_constant = (self.vapour * R_VAPOUR + air * R_AIR) / gas;
        let fraction = gas / q;
        let (air_temperature, pressure) = standard_atmosphere(
            self.inputs.ground + z,
            self.inputs.sea_temperature,
            self.inputs.tropopause,
        );
        let density =
            1.0 / (fraction * gas_constant * temperature / pressure + (1.0 - fraction) / MAGMA);
        Mixture {
            speed,
            temperature,
            density,
            air_density: pressure / (R_AIR * air_temperature),
            air_temperature,
            radius: sqrt(q / (density * speed)),
        }
    }

    fn derivative(&self, [q, px, pz, _, _, z]: State, mix: Mixture) -> State {
        let cos = px / (q * mix.speed);
        let sin = pz / (q * mix.speed);
        let wind = self.inputs.wind_10m * pow(z.max(1.0).min(self.wind_cap) / 10.0, 1.0 / 7.0);
        let entrainment = self.inputs.axial_entrainment * (mix.speed - wind * cos).abs()
            + self.inputs.wind_entrainment * (wind * sin).abs();
        let dq = 2.0 * mix.air_density * mix.radius * entrainment;
        [
            dq,
            wind * dq,
            G * (mix.air_density - mix.density) * mix.radius * mix.radius,
            (C_AIR * mix.air_temperature + G * z + 0.5 * wind * wind) * dq,
            cos,
            sin,
        ]
    }

    fn trial_derivative(&self, state: State) -> Result<State, TrialEnd> {
        let state = rising(state)?;
        let mixture = self.mix(state);
        if !mixture.valid() {
            return Err(TrialEnd::Invalid);
        }
        Ok(self.derivative(state, mixture))
    }

    fn trial(&self, state: State, mix: Mixture, step: f64) -> Result<State, TrialEnd> {
        let k1 = self.derivative(state, mix);
        let half = 0.5 * step;
        let k2 = self.trial_derivative(stage(state, k1, half))?;
        let k3 = self.trial_derivative(stage(state, k2, half))?;
        let k4 = self.trial_derivative(stage(state, k3, step))?;
        rising(weighted(state, k1, k2, k3, k4, step / 6.0))
    }
}

enum TrialEnd {
    Top,
    Invalid,
}

fn rising(state: State) -> Result<State, TrialEnd> {
    if !state.into_iter().all(f64::is_finite) {
        return Err(TrialEnd::Invalid);
    }
    // The integral model's ascending branch ends at zero upward momentum.
    // Sampling an RK stage beyond it can feed the gas closure a descending
    // extrapolation and masquerade as a nonfinite mixture at the plume top.
    if state[2] <= 0.0 {
        return Err(TrialEnd::Top);
    }
    Ok(state)
}

#[cfg(target_arch = "wasm32")]
fn sqrt(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(value)))
}

#[cfg(not(target_arch = "wasm32"))]
fn sqrt(value: f64) -> f64 {
    value.sqrt()
}

fn momentum_norm(x: f64, z: f64) -> f64 {
    // The profile's momentum fluxes are far below the binary64 square limit
    // in the authored domain. Same arithmetic as the engine's pinned hypot.
    sqrt(x * x + z * z)
}

#[cfg(target_arch = "wasm32")]
fn pair(state: State, i: usize) -> v128 {
    f64x2(state[i], state[i + 1])
}

#[cfg(target_arch = "wasm32")]
fn apply_pairs(f: impl Fn(usize) -> v128) -> State {
    let a = f(0);
    let b = f(2);
    let c = f(4);
    [
        f64x2_extract_lane::<0>(a),
        f64x2_extract_lane::<1>(a),
        f64x2_extract_lane::<0>(b),
        f64x2_extract_lane::<1>(b),
        f64x2_extract_lane::<0>(c),
        f64x2_extract_lane::<1>(c),
    ]
}

#[cfg(target_arch = "wasm32")]
fn stage(state: State, derivative: State, h: f64) -> State {
    apply_pairs(|i| {
        f64x2_add(
            pair(state, i),
            f64x2_mul(f64x2_splat(h), pair(derivative, i)),
        )
    })
}

#[cfg(not(target_arch = "wasm32"))]
fn stage(state: State, derivative: State, h: f64) -> State {
    core::array::from_fn(|i| state[i] + h * derivative[i])
}

#[cfg(target_arch = "wasm32")]
fn weighted(state: State, k1: State, k2: State, k3: State, k4: State, h6: f64) -> State {
    apply_pairs(|i| {
        let two = f64x2_splat(2.0);
        let sum = f64x2_add(pair(k1, i), f64x2_mul(two, pair(k2, i)));
        let sum = f64x2_add(sum, f64x2_mul(two, pair(k3, i)));
        let sum = f64x2_add(sum, pair(k4, i));
        f64x2_add(pair(state, i), f64x2_mul(f64x2_splat(h6), sum))
    })
}

#[cfg(not(target_arch = "wasm32"))]
fn weighted(state: State, k1: State, k2: State, k3: State, k4: State, h6: f64) -> State {
    core::array::from_fn(|i| state[i] + h6 * (k1[i] + 2.0 * k2[i] + 2.0 * k3[i] + k4[i]))
}

#[derive(Debug, PartialEq)]
struct Profile {
    count: usize,
    buoyant_from: Option<f64>,
    neutral: Option<usize>,
}

impl Profile {
    fn header(&self) -> [f64; HEADER] {
        [
            self.buoyant_from.unwrap_or(-1.0),
            self.neutral.map_or(-1.0, |index| index as f64),
            if self.buoyant_from.is_none() {
                1.0
            } else {
                0.0
            },
        ]
    }
}

fn solve(model: Column, rows: &mut [Output], max_steps: usize) -> Result<Profile, i32> {
    let mut state = model.vent();
    let mut current = model.mix(state);
    if !current.valid() {
        return Err(BAD_INPUT);
    }
    rows.first_mut()
        .ok_or(OUTPUT_EXHAUSTED)?
        .write(current.sample(0.0, 0.0, 0.0, 0.0));

    let mut profile = Profile {
        count: 1,
        buoyant_from: (current.density < current.air_density).then_some(0.0),
        neutral: None,
    };
    let mut path = 0.0;
    let mut time = 0.0;
    for _ in 0..max_steps {
        if state[5] >= MAX_HEIGHT {
            return Err(WORK_LIMIT);
        }
        let step = (0.1 * current.radius).clamp(0.5, 50.0);
        let next = match model.trial(state, current, step) {
            Ok(next) => next,
            Err(TrialEnd::Top) => {
                if profile.buoyant_from.is_some() && profile.neutral.is_none() {
                    profile.neutral = Some(profile.count - 1);
                }
                return Ok(profile);
            }
            Err(TrialEnd::Invalid) => return Err(BAD_INPUT),
        };
        let after = model.mix(next);
        if !after.valid() {
            return Err(BAD_INPUT);
        }

        // Reuse the accepted mixture here, in the output row and as the next
        // step's k1 input. Each accepted step needs four new mixture solves.
        time += step / (model.inputs.front_speed * (0.5 * (current.speed + after.speed)).max(1e-3));
        path += step;
        if !time.is_finite() {
            return Err(BAD_INPUT);
        }
        if profile.buoyant_from.is_none() && after.density < after.air_density {
            profile.buoyant_from = Some(next[5]);
        } else if profile.buoyant_from.is_some()
            && profile.neutral.is_none()
            && after.density >= after.air_density
        {
            profile.neutral = Some(profile.count);
        }
        rows.get_mut(profile.count)
            .ok_or(OUTPUT_EXHAUSTED)?
            .write(after.sample(path, next[4], next[5], time));
        profile.count += 1;
        current = after;
        state = next;
    }
    Err(WORK_LIMIT)
}

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
}

impl Span {
    fn checked<T>(pointer: *const T, count: usize) -> Option<Self> {
        let start = pointer as usize;
        if start == 0 || start % align_of::<T>() != 0 {
            return None;
        }
        let end = start.checked_add(count.checked_mul(size_of::<T>())?)?;
        #[cfg(target_arch = "wasm32")]
        if start < 65_536 || end as u64 > memory_size::<0>() as u64 * 65_536 {
            return None;
        }
        Some(Self { start, end })
    }

    fn disjoint(self, other: Self) -> bool {
        self.end <= other.start || other.end <= self.start
    }
}

/// Build the steady volcanic centreline. Numerical scratch and result are
/// supplied by the caller. A positive result is the number of rows. Status
/// -1 means invalid input, address or arithmetic; -2 means no row capacity;
/// -3 means the work or height ceiling was reached before the top.
/// Result starts with [buoyancy height, neutral row, collapse], then the
/// interleaved rows [s, x, z, radius, speed, density, air, temperature, time].
/// A missing height or neutral row is -1, while collapse is 0 or 1.
/// A failure may leave a scratch prefix in the output rows. The header is
/// written on success only.
///
/// # Safety
///
/// Input must be 11 initialized f64 values. Output must be writable storage
/// for three f64 header values and nine f64 values per row, aligned and
/// disjoint from input. Wasm callers reserve the first 65,536 bytes for the
/// linked stack and set its exported pointer before entering.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn eruption_profile(
    input: *const [f64; 11],
    output: *mut f64,
    row_capacity: usize,
) -> i32 {
    if !(1..=MAX_STEPS + 1).contains(&row_capacity) {
        return BAD_INPUT;
    }
    let (Some(source), Some(target)) = (
        Span::checked(input, 1),
        Span::checked(output, HEADER + COLUMNS * row_capacity),
    ) else {
        return BAD_INPUT;
    };
    if !source.disjoint(target) {
        return BAD_INPUT;
    }
    let Some(inputs) = Inputs::from_words(unsafe { input.read() }) else {
        return BAD_INPUT;
    };
    let rows = unsafe {
        core::slice::from_raw_parts_mut(output.add(HEADER).cast::<Output>(), row_capacity)
    };
    match solve(Column::new(inputs), rows, MAX_STEPS) {
        Ok(profile) => {
            unsafe { output.cast::<[f64; HEADER]>().write(profile.header()) };
            profile.count as i32
        }
        Err(code) => code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DEFAULT: [f64; 11] = [
        1e7, 0.0, 0.0, 288.15, 11_000.0, 200.0, 1200.0, 0.04, 0.09, 0.5, 0.5,
    ];

    fn profile(input: [f64; 11]) -> (Profile, Vec<Row>) {
        let mut rows = vec![Output::uninit(); MAX_STEPS + 1];
        let result = solve(
            Column::new(Inputs::from_words(input).unwrap()),
            &mut rows,
            MAX_STEPS,
        )
        .unwrap();
        let values = rows[..result.count]
            .iter()
            .map(|row| unsafe { row.assume_init() })
            .collect();
        (result, values)
    }

    #[test]
    fn calm_plume_has_positive_ordered_rows_and_a_neutral_level_below_the_top() {
        let (metadata, rows) = profile(DEFAULT);
        assert_eq!(rows[0][4], 200.0);
        assert!((rows[0][7] - 1200.0).abs() < 1e-12);
        assert!(
            rows.iter()
                .all(|row| row[1] == 0.0 && row.iter().all(|v| v.is_finite()))
        );
        assert!(rows.windows(2).all(|pair| {
            pair[1][0] > pair[0][0] && pair[1][2] > pair[0][2] && pair[1][8] > pair[0][8]
        }));
        let neutral = rows[metadata.neutral.unwrap()][2];
        assert!(metadata.buoyant_from.unwrap() < neutral && neutral < rows.last().unwrap()[2]);
    }

    #[test]
    fn wind_bends_the_weak_column_and_a_dense_slow_fountain_collapses() {
        let weak = [
            1.5e6, 0.0, 1500.0, 288.15, 11_000.0, 135.0, 1273.0, 0.03, 0.09, 0.5, 0.5,
        ];
        let (_, calm) = profile(weak);
        let mut windy = weak;
        windy[1] = 10.0;
        let (_, blown) = profile(windy);
        assert!(blown.last().unwrap()[1] > 1000.0);
        assert!(blown.last().unwrap()[2] < calm.last().unwrap()[2]);

        let mut fountain = DEFAULT;
        fountain[0] = 1e8;
        fountain[5] = 60.0;
        fountain[7] = 0.01;
        let (metadata, rows) = profile(fountain);
        assert_eq!(metadata.header(), [-1.0, -1.0, 1.0]);
        assert!(rows.last().unwrap()[2] < 1000.0);
    }

    #[test]
    fn initial_positive_buoyancy_starts_at_the_vent_below_sea_level_too() {
        let mut inputs = DEFAULT;
        inputs[2] = -200.0;
        inputs[6] = 1600.0;
        inputs[7] = 0.2;
        let (metadata, rows) = profile(inputs);
        assert_eq!(metadata.buoyant_from, Some(0.0));
        assert!(rows[0][5] < rows[0][6]);
        assert!(metadata.neutral.unwrap() > 0);
    }

    #[test]
    fn running_out_of_work_is_not_a_physical_top() {
        let mut rows = [Output::uninit(); 2];
        let model = Column::new(Inputs::from_words(DEFAULT).unwrap());
        assert_eq!(solve(model, &mut rows, 1), Err(WORK_LIMIT));
    }

    #[test]
    fn entrainment_free_control_keeps_mass_flux_from_the_vent_at_each_row() {
        let mut inputs = DEFAULT;
        inputs[8] = 0.0;
        inputs[9] = 0.0;
        let (_, rows) = profile(inputs);
        assert!(rows.len() > 2);
        for row in rows {
            let radius = row[3];
            let flow = core::f64::consts::PI * radius * radius * row[4] * row[5];
            assert!((flow - inputs[0]).abs() <= 6.0 * f64::EPSILON * inputs[0]);
        }
    }

    #[test]
    fn invalid_and_short_ranges_do_not_publish_a_success_header() {
        let sentinel = 9.0;
        let mut tiny = [sentinel; HEADER + COLUMNS];
        assert_eq!(
            unsafe { eruption_profile(&DEFAULT, tiny.as_mut_ptr(), 1) },
            OUTPUT_EXHAUSTED,
        );
        assert_eq!(&tiny[..HEADER], &[sentinel; HEADER]);
        let mut invalid = DEFAULT;
        invalid[7] = 1.0;
        tiny.fill(sentinel);
        assert_eq!(
            unsafe { eruption_profile(&invalid, tiny.as_mut_ptr(), 1) },
            BAD_INPUT
        );
        assert_eq!(tiny, [sentinel; HEADER + COLUMNS]);
        let mut overlap: [f64; HEADER + COLUMNS] = [sentinel; HEADER + COLUMNS];
        let words = overlap.as_mut_ptr();
        assert_eq!(
            unsafe { eruption_profile(words.cast(), words, 1) },
            BAD_INPUT
        );
        assert_eq!(overlap, [sentinel; HEADER + COLUMNS]);
    }
}
