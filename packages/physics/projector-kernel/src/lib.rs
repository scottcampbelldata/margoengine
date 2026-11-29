#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sqrt, memory_size, v128,
};

#[cfg(all(target_arch = "wasm32", not(test)))]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const INVALID: u32 = 1;
const DEPLETED: u32 = 2;
const RANGE: u32 = 3;
const MAX_EXACT_STEPS: f64 = 9_007_199_254_740_991.0;

type Pair = [f64; 2];

#[repr(C)]
#[derive(Clone, Copy)]
#[cfg_attr(test, derive(Debug, PartialEq))]
pub struct State {
    length: Pair,
    omega: Pair,
    angle: Pair,
    stretch: Pair,
    advanced: f64,
    tension: Pair,
    radius: Pair,
    gate_speed: f64,
    motor_torque: f64,
    work_steps: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Constants {
    hub: Pair,
    dry_inertia: Pair,
    thickness: f64,
    line_density: f64,
    feed_brake: f64,
    drag: Pair,
    stiffness: f64,
    span: Pair,
}

const _: () = assert!(core::mem::size_of::<State>() == 16 * 8);
const _: () = assert!(core::mem::size_of::<Constants>() == 12 * 8);

#[inline]
fn positive(value: f64) -> bool {
    value.is_finite() && value > 0.0
}

#[inline]
fn nonnegative(value: f64) -> bool {
    value.is_finite() && value >= 0.0
}

fn positive_span(distance: f64, stretch: f64) -> bool {
    positive(distance - stretch)
}

impl State {
    fn valid(self, span: Pair) -> bool {
        self.length
            .into_iter()
            .chain(self.omega)
            .chain(self.tension)
            .chain(self.radius)
            .chain([self.advanced, self.gate_speed, self.motor_torque])
            .all(nonnegative)
            && self.angle.into_iter().all(f64::is_finite)
            && span
                .into_iter()
                .zip(self.stretch)
                .all(|(distance, stretch)| positive_span(distance, stretch))
            && (0.0..=MAX_EXACT_STEPS).contains(&self.work_steps)
            && self.work_steps == self.work_steps as u64 as f64
    }
}

impl Constants {
    fn valid(self) -> bool {
        self.hub
            .into_iter()
            .chain(self.dry_inertia)
            .chain(self.span)
            .chain([self.thickness, self.line_density])
            .all(positive)
            && self
                .drag
                .into_iter()
                .chain([self.feed_brake, self.stiffness])
                .all(nonnegative)
    }
}

#[cfg(target_arch = "wasm32")]
#[inline]
fn lanes(values: Pair) -> v128 {
    f64x2(values[0], values[1])
}

#[cfg(target_arch = "wasm32")]
#[inline]
fn pair(values: v128) -> Pair {
    [
        f64x2_extract_lane::<0>(values),
        f64x2_extract_lane::<1>(values),
    ]
}

#[inline]
fn radius_squared(hub: Pair, length: Pair, thickness_per_turn: f64) -> Pair {
    #[cfg(target_arch = "wasm32")]
    {
        let h = lanes(hub);
        pair(f64x2_add(
            f64x2_mul(h, h),
            f64x2_mul(lanes(length), f64x2_splat(thickness_per_turn)),
        ))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        core::array::from_fn(|i| hub[i] * hub[i] + length[i] * thickness_per_turn)
    }
}

#[inline]
fn root_pair(values: Pair) -> Pair {
    #[cfg(target_arch = "wasm32")]
    {
        pair(f64x2_sqrt(lanes(values)))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        values.map(f64::sqrt)
    }
}

#[inline]
fn inertia(config: Constants, length: Pair, radius2: Pair) -> Pair {
    #[cfg(target_arch = "wasm32")]
    {
        let h = lanes(config.hub);
        let half = f64x2_splat(0.5);
        let area = f64x2_add(
            f64x2_mul(f64x2_mul(h, h), half),
            f64x2_mul(lanes(radius2), half),
        );
        let mass = f64x2_mul(lanes(length), f64x2_splat(config.line_density));
        pair(f64x2_add(lanes(config.dry_inertia), f64x2_mul(mass, area)))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        core::array::from_fn(|i| {
            let area = (config.hub[i] * config.hub[i]) * 0.5 + radius2[i] * 0.5;
            config.dry_inertia[i] + (length[i] * config.line_density) * area
        })
    }
}

#[derive(Clone, Copy)]
struct Reel {
    radius: f64,
    inertia: f64,
    omega: f64,
    stretch: f64,
    drive: f64,
    drag: f64,
    span: f64,
    sign: f64,
}

struct Advance {
    omega: f64,
    stretch: f64,
    tension: f64,
    transport: f64,
}

impl Reel {
    fn solve(self, dt: f64, gate_travel: f64, stiffness: f64) -> Result<Advance, u32> {
        let dt_radius = dt * self.radius;
        let denominator = self.inertia + dt * self.drag;
        let momentum = self.inertia * self.omega + dt * self.drive;
        if !positive(denominator) || !positive(dt_radius) || !momentum.is_finite() {
            return Err(RANGE);
        }
        let free_omega = momentum / denominator;
        let free_stretch = self.stretch + self.sign * (dt_radius * free_omega - gate_travel);
        if !free_stretch.is_finite() {
            return Err(RANGE);
        }

        // Backward Euler on the frozen radius and inertia. At a moving reel
        // the unilateral elastic span reduces to one scalar Schur solve.
        let tension = if free_stretch > 0.0 && stiffness > 0.0 {
            let compliance = ((dt_radius / denominator) * dt_radius) * stiffness;
            if !nonnegative(compliance) {
                return Err(RANGE);
            }
            (free_stretch / (1.0 + compliance)) * stiffness
        } else {
            0.0
        };
        let omega = (momentum - self.sign * dt_radius * tension) / denominator;
        if !nonnegative(tension) || !omega.is_finite() {
            return Err(RANGE);
        }

        // The reel can stop, not wind in reverse. Its static reaction does
        // no work. Re-evaluate the same tension law at zero transport.
        let (omega, tension) = if omega < 0.0 {
            let stretch = self.stretch - self.sign * gate_travel;
            (0.0, stiffness * stretch.max(0.0))
        } else {
            (omega.max(0.0), tension)
        };
        let transport = dt_radius * omega;
        let stretch = self.stretch + self.sign * (transport - gate_travel);
        if !nonnegative(transport) || !nonnegative(tension) || !positive_span(self.span, stretch) {
            return Err(RANGE);
        }
        Ok(Advance {
            omega,
            stretch,
            tension,
            transport,
        })
    }
}

fn step(
    mut state: State,
    config: Constants,
    dt: f64,
    gate_speed: f64,
    motor_torque: f64,
) -> Result<State, u32> {
    if !config.valid()
        || !state.valid(config.span)
        || !positive(dt)
        || !nonnegative(gate_speed)
        || !nonnegative(motor_torque)
    {
        return Err(INVALID);
    }
    let gate_travel = dt * gate_speed;
    let thickness_per_turn = config.thickness / core::f64::consts::PI;
    let radius2 = radius_squared(config.hub, state.length, thickness_per_turn);
    let radius = root_pair(radius2);
    let moment = inertia(config, state.length, radius2);
    if !nonnegative(gate_travel)
        || !positive(thickness_per_turn)
        || !radius.into_iter().chain(moment).all(positive)
        || state.work_steps >= MAX_EXACT_STEPS
    {
        return Err(RANGE);
    }

    // Geometry stays frozen during the step. Material at its no-slip tangent
    // carries the matching angular momentum in or out with the roll's mass.
    // The inertia changes only with the accepted stock transfer below.
    let [r_feed, r_take] = radius;
    let [i_feed, i_take] = moment;
    let [w_feed, w_take] = state.omega;
    let [x_feed, x_take] = state.stretch;
    let [span_feed, span_take] = config.span;
    let [drag_feed, drag_take] = config.drag;
    let feed = Reel {
        radius: r_feed,
        inertia: i_feed,
        omega: w_feed,
        stretch: x_feed,
        drive: -config.feed_brake,
        drag: drag_feed,
        span: span_feed,
        sign: -1.0,
    }
    .solve(dt, gate_travel, config.stiffness)?;
    if feed.transport > state.length[0] {
        return Err(DEPLETED);
    }
    let take = Reel {
        radius: r_take,
        inertia: i_take,
        omega: w_take,
        stretch: x_take,
        drive: motor_torque,
        drag: drag_take,
        span: span_take,
        sign: 1.0,
    }
    .solve(dt, gate_travel, config.stiffness)?;

    // The same transport increments change stock and extension. In exact
    // arithmetic length[0]+length[1]-stretch[0]-stretch[1] is invariant.
    state.length = [
        state.length[0] - feed.transport,
        state.length[1] + take.transport,
    ];
    state.omega = [feed.omega, take.omega];
    state.stretch = [feed.stretch, take.stretch];
    state.tension = [feed.tension, take.tension];
    state.angle = [
        state.angle[0] + dt * feed.omega,
        state.angle[1] + dt * take.omega,
    ];
    state.advanced += gate_travel;
    state.radius = root_pair(radius_squared(config.hub, state.length, thickness_per_turn));
    state.gate_speed = gate_speed;
    state.motor_torque = motor_torque;
    state.work_steps += 1.0;
    if !state.valid(config.span) || !state.radius.into_iter().all(positive) {
        return Err(RANGE);
    }
    Ok(state)
}

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
}

impl Span {
    fn checked<T>(pointer: *const T) -> Option<Self> {
        let start = pointer as usize;
        if start == 0 || start % core::mem::align_of::<T>() != 0 {
            return None;
        }
        let end = start.checked_add(core::mem::size_of::<T>())?;
        #[cfg(target_arch = "wasm32")]
        if end as u64 > memory_size::<0>() as u64 * 65_536 {
            return None;
        }
        Some(Self { start, end })
    }

    fn disjoint(self, other: Self) -> bool {
        self.end <= other.start || other.end <= self.start
    }
}

/// Advance two unilateral projector spans in one accepted world tick.
///
/// Safety: arguments denote initialized, aligned current state and constants
/// with a separate writable candidate state in the imported linear memory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn projector_step(
    state: *const State,
    constants: *const Constants,
    dt: f64,
    gate_speed: f64,
    motor_torque: f64,
    output: *mut State,
) -> u32 {
    let (Some(input), Some(params), Some(trial)) = (
        Span::checked(state),
        Span::checked(constants),
        Span::checked(output),
    ) else {
        return INVALID;
    };
    if !trial.disjoint(input) || !trial.disjoint(params) {
        return INVALID;
    }
    match step(
        unsafe { state.read() },
        unsafe { constants.read() },
        dt,
        gate_speed,
        motor_torque,
    ) {
        Ok(value) => {
            unsafe { output.write(value) };
            0
        }
        Err(status) => status,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONFIG: Constants = Constants {
        hub: [0.25, 0.125],
        dry_inertia: [1.0, 0.5],
        thickness: 0.00014,
        line_density: 0.006,
        feed_brake: 0.0,
        drag: [0.0, 0.0],
        stiffness: 0.0,
        span: [1.0, 1.0],
    };
    const INITIAL: State = State {
        length: [2.0, 0.0],
        omega: [0.0, 0.0],
        angle: [0.0, 0.0],
        stretch: [0.0, 0.0],
        advanced: 0.0,
        tension: [0.0, 0.0],
        radius: CONFIG.hub,
        gate_speed: 0.0,
        motor_torque: 0.0,
        work_steps: 0.0,
    };

    fn inventory(state: State) -> f64 {
        state.length[0] + state.length[1] - state.stretch[0] - state.stretch[1]
    }

    #[test]
    fn zero_load_reproduces_exact_spool_and_gate_kinematics() {
        let trial = step(INITIAL, CONFIG, 0.125, 0.25, 0.25).unwrap();
        assert_eq!(trial.omega, [0.0, 0.0625]);
        assert_eq!(trial.angle, [0.0, 0.0078125]);
        assert_eq!(trial.length, [2.0, 0.0009765625]);
        assert_eq!(trial.stretch, [0.03125, -0.0302734375]);
        assert_eq!(trial.tension, [0.0, 0.0]);
        assert_eq!(trial.advanced, 0.03125);
        assert_eq!(trial.work_steps, 1.0);
        assert_eq!(inventory(trial), inventory(INITIAL));
    }

    #[test]
    fn moving_spans_satisfy_torque_tension_inventory_and_work() {
        let initial = State {
            length: [3.0, 1.0],
            omega: [1.25, 0.9],
            stretch: [0.02, 0.01],
            ..INITIAL
        };
        let cfg = Constants {
            feed_brake: 0.01,
            drag: [0.02, 0.015],
            stiffness: 100.0,
            ..CONFIG
        };
        let (dt, gate, motor) = (0.0078125, 0.2, 0.3);
        let trial = step(initial, cfg, dt, gate, motor).unwrap();
        assert!(trial.length[0] < initial.length[0] && trial.length[1] > initial.length[1]);
        for (i, (sign, drive)) in [(-1.0, -cfg.feed_brake), (1.0, motor)]
            .into_iter()
            .enumerate()
        {
            let radius = (cfg.hub[i].powi(2)
                + cfg.thickness * initial.length[i] / core::f64::consts::PI)
                .sqrt();
            let inertia = cfg.dry_inertia[i]
                + 0.5
                    * cfg.line_density
                    * initial.length[i]
                    * (cfg.hub[i].powi(2) + radius.powi(2));
            let omega = trial.omega[i];
            let tension = trial.tension[i];
            assert!(omega > 0.0 && tension > 0.0);
            let torque = inertia * (omega - initial.omega[i]) / dt
                + cfg.drag[i] * omega
                + sign * radius * tension;
            assert!((torque - drive).abs() <= 64.0 * f64::EPSILON / dt);
            assert!((tension - cfg.stiffness * trial.stretch[i]).abs() <= 16.0 * f64::EPSILON);
            assert!(
                (trial.radius[i].powi(2)
                    - cfg.hub[i].powi(2)
                    - cfg.thickness * trial.length[i] / core::f64::consts::PI)
                    .abs()
                    <= f64::EPSILON
            );

            let energy = |state: State| {
                0.5 * inertia * state.omega[i].powi(2)
                    + 0.5 * cfg.stiffness * state.stretch[i].max(0.0).powi(2)
            };
            let work = dt * (drive * omega - cfg.drag[i] * omega.powi(2) - sign * gate * tension);
            assert!(energy(trial) - energy(initial) <= work + 16.0 * f64::EPSILON);
        }
        assert!((inventory(trial) - inventory(initial)).abs() <= 8.0 * f64::EPSILON);
    }

    #[test]
    fn one_way_support_recomputes_each_tension_at_zero_transport() {
        let initial = State {
            stretch: [0.0, 0.0625],
            ..INITIAL
        };
        let cfg = Constants {
            feed_brake: 100.0,
            stiffness: 64.0,
            ..CONFIG
        };
        let trial = step(initial, cfg, 0.125, 0.25, 0.0).unwrap();
        assert_eq!(trial.omega.map(f64::to_bits), [0, 0]);
        assert_eq!(trial.length, initial.length);
        assert_eq!(trial.angle, initial.angle);
        assert_eq!(trial.stretch, [0.03125, 0.03125]);
        assert_eq!(trial.tension, [2.0, 2.0]);
        assert_eq!(inventory(trial), inventory(initial));
    }

    #[test]
    fn depleted_and_late_failures_never_write_trial() {
        let depleted = State {
            length: [0.001, 0.0],
            omega: [10.0, 0.0],
            ..INITIAL
        };
        let short_take_span = State {
            stretch: [0.0, 0.99],
            ..INITIAL
        };
        let marked_trial = State {
            advanced: 99.0,
            work_steps: 120.0,
            ..INITIAL
        };
        let mut output = marked_trial;
        for (state, dt, motor, status) in [
            (depleted, 0.25, 0.0, DEPLETED),
            (INITIAL, 2.0, 1.0e308, RANGE),
            (short_take_span, 0.125, 16.0, RANGE),
            (INITIAL, 0.0, 0.0, INVALID),
        ] {
            let mut input = state;
            assert_eq!(
                unsafe { projector_step(&input, &CONFIG, dt, 0.0, motor, &mut output) },
                status
            );
            assert_eq!(input, state);
            assert_eq!(output, marked_trial);
            let aliased = &raw mut input;
            assert_eq!(
                unsafe { projector_step(aliased, &CONFIG, dt, 0.0, motor, aliased) },
                INVALID
            );
            assert_eq!(input, state);
        }
    }

    #[test]
    fn repeated_drives_keep_stock_and_both_spans_in_the_same_inventory() {
        let mut state = State {
            length: [320.0, 10.0],
            ..INITIAL
        };
        let cfg = Constants {
            feed_brake: 0.04,
            drag: [0.025, 0.02],
            stiffness: 80.0,
            ..CONFIG
        };
        let original = inventory(state);
        for i in 0..12_000 {
            let gate = 0.3 * (i as f64 / 240.0).min(1.0);
            state = step(state, cfg, 1.0 / 240.0, gate, 0.1).unwrap();
            let completed = (i + 1) as f64;
            let bound = 8.0 * f64::EPSILON * completed * original;
            assert!((inventory(state) - original).abs() <= bound);
            assert_eq!(state.work_steps, completed);
        }
        assert!(state.length[0] < 306.0 && state.length[1] > 24.0);
    }
}
