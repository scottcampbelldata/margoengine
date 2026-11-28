use super::{
    INVALID, Pair, RANGE, Span, Sphere, Vec3, add_scaled, dot, finite, geometry, largest,
    relative_speed, sqrt, subtract, transfer,
};

const TRAVEL: u32 = 5;
const EXACT_COUNT_LIMIT: u64 = 1 << 53;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Settings {
    dt: f64,
    gravity: Vec3,
    lower: Vec3,
    upper: Vec3,
    max_travel: f64,
    passes: f64,
}

type Receipt = [f64; 4];

const _: () = assert!(core::mem::size_of::<Settings>() == 12 * 8);
const _: () = assert!(core::mem::size_of::<Receipt>() == 4 * 8);

impl Settings {
    fn pass_limit(&self) -> Result<u32, u32> {
        let passes = self.passes as u32;
        if !(self.dt.is_finite()
            && self.dt > 0.0
            && self.max_travel.is_finite()
            && self.max_travel >= 0.0)
            || !finite(self.gravity)
            || !finite(self.lower)
            || !finite(self.upper)
            || !self
                .lower
                .iter()
                .zip(&self.upper)
                .all(|(lo, hi)| hi > lo && (hi - lo).is_finite())
            || passes == 0
            || f64::from(passes) != self.passes
        {
            return Err(INVALID);
        }
        Ok(passes)
    }
}

#[derive(Clone, Copy)]
struct CenterBox {
    lower: Vec3,
    upper: Vec3,
}

impl CenterBox {
    fn from_radius(settings: &Settings, radius: f64) -> Result<Self, u32> {
        let mut limits = Self {
            lower: settings.lower,
            upper: settings.upper,
        };
        for ((center_lo, center_hi), (&lo, &hi)) in limits
            .lower
            .iter_mut()
            .zip(&mut limits.upper)
            .zip(settings.lower.iter().zip(&settings.upper))
        {
            *center_lo = lo + radius;
            *center_hi = hi - radius;
            // Round inward if f64 rounds a center bound through its plane.
            if *center_lo - lo < radius {
                *center_lo = center_lo.next_up();
            }
            if hi - *center_hi < radius {
                *center_hi = center_hi.next_down();
            }
            if !center_lo.is_finite() || !center_hi.is_finite() || *center_lo > *center_hi {
                return Err(INVALID);
            }
        }
        Ok(limits)
    }

    fn contains(&self, p: Vec3) -> bool {
        p.into_iter()
            .zip(self.lower.into_iter().zip(self.upper))
            .all(|(x, (lo, hi))| x >= lo && x <= hi)
    }

    fn project(&self, body: &mut Sphere, dt: f64) -> u64 {
        let mut impulses = 0;
        for ((v, x), (lo, hi)) in body
            .velocity
            .iter_mut()
            .zip(body.position)
            .zip(self.lower.into_iter().zip(self.upper))
        {
            // The interval contains zero. These stationary-wall impulses can
            // only lower the magnitude of the constrained velocity component.
            let (slowest, fastest) = plane_speeds(x, lo, hi, dt);
            if *v < slowest {
                *v = if slowest == 0.0 { 0.0 } else { slowest };
                impulses += 1;
            } else if *v > fastest {
                *v = fastest;
                impulses += 1;
            }
        }
        impulses
    }

    fn advance(&self, body: &mut Sphere, dt: f64) -> Result<f64, u32> {
        let mut next = add_scaled(body.position, body.velocity, dt);
        if !finite(next) {
            return Err(RANGE);
        }
        for ((x, (start, velocity)), (lo, hi)) in next
            .iter_mut()
            .zip(body.position.into_iter().zip(body.velocity))
            .zip(self.lower.into_iter().zip(self.upper))
        {
            if *x < lo || *x > hi {
                // The final plane pass enforces these analytic step speeds.
                // A crossing at an admissible speed comes from subtracting
                // or advancing on the scale of the start, not the wall's ULP.
                let (slowest, fastest) = plane_speeds(start, lo, hi, dt);
                if velocity < slowest || velocity > fastest {
                    return Err(RANGE);
                }
                *x = if *x < lo { lo } else { hi };
            }
        }
        let displacement = subtract(next, body.position);
        let scale = largest(displacement);
        let travel = if scale == 0.0 {
            0.0
        } else {
            let direction = displacement.map(|x| x / scale);
            scale * sqrt(dot(direction, direction))
        };
        if !travel.is_finite() {
            return Err(RANGE);
        }
        body.position = next;
        Ok(travel)
    }
}

#[inline]
fn plane_speeds(x: f64, lower: f64, upper: f64, dt: f64) -> (f64, f64) {
    (-(x - lower) / dt, (upper - x) / dt)
}

fn project_pair(a: &mut Sphere, b: &mut Sphere, dt: f64) -> Result<bool, u32> {
    let (normal, distance, reach) = geometry(a, b)?;
    let target = -(distance - reach).max(0.0) / dt;
    let speed = relative_speed(a.velocity, b.velocity, normal);
    if !speed.is_finite() {
        return Err(RANGE);
    }
    if speed >= target {
        return Ok(false);
    }
    let correction = target - speed;
    let (next_a, next_b) = transfer(a, b, normal, correction, 1.0)?;
    if next_a == a.velocity && next_b == b.velocity {
        return Ok(false);
    }
    let projected = relative_speed(next_a, next_b, normal);
    if !projected.is_finite() {
        return Err(RANGE);
    }
    if projected.abs() >= -speed {
        // An unresolved cancellation cannot justify a change in either row.
        // If the worsening is resolved, fail the trial instead of accepting it.
        let resolution =
            normal_resolution(normal, a.velocity, b.velocity, next_a, next_b, correction);
        return if correction.max((projected - target).abs()) <= resolution {
            Ok(false)
        } else {
            Err(RANGE)
        };
    }
    a.velocity = next_a;
    b.velocity = next_b;
    Ok(true)
}

fn normal_resolution(
    n: Vec3,
    a: Vec3,
    b: Vec3,
    next_a: Vec3,
    next_b: Vec3,
    correction: f64,
) -> f64 {
    // Relative normal speed forms three differences, three products, and
    // an ordered sum. Its range fallback divides by the velocity scale and
    // rescales the sum. Bound both dot evaluations by gamma_8 times the
    // sum of their absolute terms, plus the planned correction's scale.
    const U: f64 = f64::EPSILON / 2.0;
    const GAMMA: f64 = (8.0 * U) / (1.0 - 8.0 * U);
    // An underflow inside a scaled dot can be magnified when rescaled.
    let scale = largest(a)
        .max(largest(b))
        .max(largest(next_a))
        .max(largest(next_b))
        .max(1.0);
    let mut bound = GAMMA * correction + (16.0 * f64::from_bits(1)) * scale;
    for ((normal, (before_a, before_b)), (after_a, after_b)) in n
        .into_iter()
        .zip(a.into_iter().zip(b))
        .zip(next_a.into_iter().zip(next_b))
    {
        // Scale before summing so even the bound is finite at large speeds.
        let weight = GAMMA * normal.abs();
        bound += weight * before_a.abs() + weight * before_b.abs();
        bound += weight * after_a.abs() + weight * after_b.abs();
    }
    bound
}

fn exact_count_bound(rows: usize, passes: u32, factor: u64) -> bool {
    (rows as u64)
        .checked_mul(u64::from(passes) * factor)
        .is_some_and(|n| n <= EXACT_COUNT_LIMIT)
}

/// A gravity kick, finite ordered speculative contact passes, and a velocity
/// drift. The immutable GPU candidate order is observed on every pass.
///
/// Only distinct caller-owned trial rows may be written before success. The
/// caller must reserve enough broad-phase margin for every accepted drift.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpu_rigid_settle(
    input: *const Sphere,
    body_count: usize,
    pairs: *const Pair,
    pair_count: usize,
    settings: *const Settings,
    trial: *mut Sphere,
    receipt: *mut Receipt,
) -> u32 {
    let (Some(source), Some(pair_span), Some(parameters), Some(destination), Some(work_span)) = (
        Span::checked(input, body_count),
        Span::checked(pairs, pair_count),
        Span::checked(settings, 1),
        Span::checked(trial, body_count),
        Span::checked(receipt, 1),
    ) else {
        return INVALID;
    };
    if [source, pair_span, parameters, work_span]
        .into_iter()
        .any(|span| !destination.disjoint(span))
        || [source, pair_span, parameters]
            .into_iter()
            .any(|span| !work_span.disjoint(span))
    {
        return INVALID;
    }

    let settings = unsafe { &*settings };
    let passes = match settings.pass_limit() {
        Ok(value) => value,
        Err(code) => return code,
    };
    if !exact_count_bound(body_count, passes, 3) || !exact_count_bound(pair_count, passes, 1) {
        return INVALID;
    }

    let candidates = if pair_count == 0 {
        &[]
    } else {
        unsafe { core::slice::from_raw_parts(pairs, pair_count) }
    };
    if candidates
        .iter()
        .any(|&[a, b]| a >= b || b as usize >= body_count)
    {
        return INVALID;
    }
    if body_count == 0 {
        unsafe { receipt.write([0.0; 4]) };
        return 0;
    }
    let source = unsafe { core::slice::from_raw_parts(input, body_count) };
    for body in source {
        let Ok(limits) = CenterBox::from_radius(settings, body.radius) else {
            return INVALID;
        };
        if !body.valid() || !limits.contains(body.position) {
            return INVALID;
        }
    }

    unsafe { core::ptr::copy_nonoverlapping(input, trial, body_count) };
    for body in unsafe { core::slice::from_raw_parts_mut(trial, body_count) } {
        body.velocity = add_scaled(body.velocity, settings.gravity, settings.dt);
        if !finite(body.velocity) {
            return RANGE;
        }
    }
    let mut pair_visits = 0u64;
    let mut pair_impulses = 0u64;
    let mut plane_impulses = 0u64;
    for _ in 0..passes {
        let mut pair_updates = 0u64;
        let mut plane_updates = 0u64;
        for &[a, b] in candidates {
            // Validated distinct indices keep each projection disjoint.
            let (first, second) =
                unsafe { (&mut *trial.add(a as usize), &mut *trial.add(b as usize)) };
            match project_pair(first, second, settings.dt) {
                Ok(applied) => pair_updates += u64::from(applied),
                Err(code) => return code,
            }
        }
        for body in unsafe { core::slice::from_raw_parts_mut(trial, body_count) } {
            let Ok(limits) = CenterBox::from_radius(settings, body.radius) else {
                return INVALID;
            };
            plane_updates += limits.project(body, settings.dt);
        }
        pair_visits += pair_count as u64;
        pair_impulses += pair_updates;
        plane_impulses += plane_updates;
        if pair_updates == 0 && plane_updates == 0 {
            break;
        }
    }

    let mut max_travel = 0.0_f64;
    for body in unsafe { core::slice::from_raw_parts_mut(trial, body_count) } {
        let Ok(limits) = CenterBox::from_radius(settings, body.radius) else {
            return INVALID;
        };
        let travel = match limits.advance(body, settings.dt) {
            Ok(value) => value,
            Err(code) => return code,
        };
        if travel > settings.max_travel {
            return TRAVEL;
        }
        max_travel = max_travel.max(travel);
    }
    unsafe {
        receipt.write([
            pair_visits as f64,
            pair_impulses as f64,
            plane_impulses as f64,
            max_travel,
        ])
    };
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(position: Vec3, velocity: Vec3, mass: f64) -> Sphere {
        Sphere {
            position,
            velocity,
            mass,
            radius: 0.5,
        }
    }

    fn settings() -> Settings {
        Settings {
            dt: 0.25,
            gravity: [0.0; 3],
            lower: [-4.0, 0.0, -4.0],
            upper: [4.0; 3],
            max_travel: 1.0,
            passes: 12.0,
        }
    }

    fn settle(
        spheres: &[Sphere],
        pairs: &[Pair],
        settings: Settings,
    ) -> (u32, Vec<Sphere>, Receipt) {
        let mut out = spheres.to_vec();
        let mut work = [-1.0; 4];
        let status = unsafe {
            gpu_rigid_settle(
                spheres.as_ptr(),
                spheres.len(),
                pairs.as_ptr(),
                pairs.len(),
                &settings,
                out.as_mut_ptr(),
                &mut work,
            )
        };
        (status, out, work)
    }

    #[test]
    fn separated_unequal_masses_retain_only_the_speed_that_closes_the_gap() {
        let input = [
            body([0.0, 1.0, 0.0], [2.0, 0.0, 0.0], 1.0),
            body([1.25, 1.0, 0.0], [0.0; 3], 3.0),
        ];
        let (status, out, work) = settle(&input, &[[0, 1]], settings());
        assert_eq!(status, 0);
        assert_eq!(out[0].position[0], 0.3125);
        assert_eq!(out[1].position[0], 1.3125);
        assert_eq!(out[0].velocity[0], 1.25);
        assert_eq!(out[1].velocity[0], 0.25);
        assert_eq!(out[0].velocity[0] + 3.0 * out[1].velocity[0], 2.0);
        let after = out
            .iter()
            .map(|b| 0.5 * b.mass * dot(b.velocity, b.velocity))
            .sum::<f64>();
        assert_eq!(2.0 - after, 1.125);
        assert_eq!(work, [2.0, 1.0, 0.0, 0.3125]);
    }

    #[test]
    fn two_grains_on_the_floor_exhibit_the_exact_finite_pass_residual() {
        let input = [
            body([0.0, 0.5, 0.0], [0.0; 3], 1.0),
            body([0.0, 1.5, 0.0], [0.0; 3], 1.0),
        ];
        let config = Settings {
            dt: 0.125,
            gravity: [0.0, -8.0, 0.0],
            ..settings()
        };
        let expected_speed = 1.0 / 2048.0;
        let expected_distance = config.dt * expected_speed;
        let (status, out, work) = settle(&input, &[[0, 1]], config);
        assert_eq!(status, 0);
        assert_eq!(out[0].position, input[0].position);
        assert_eq!(out[0].velocity, [0.0; 3]);
        assert_eq!(out[1].velocity[1], -expected_speed);
        assert_eq!(out[1].position[1], input[1].position[1] - expected_distance);
        assert_eq!(work, [12.0, 11.0, 12.0, expected_distance]);
    }

    #[test]
    fn one_pass_consumes_pairs_in_input_order() {
        let input = [
            body([0.0, 1.0, 0.0], [2.0, 0.0, 0.0], 1.0),
            body([1.0, 1.0, 0.0], [0.0; 3], 1.0),
            body([2.0, 1.0, 0.0], [0.0; 3], 1.0),
        ];
        let config = Settings {
            passes: 1.0,
            ..settings()
        };
        let (status, out, work) = settle(&input, &[[0, 1], [1, 2]], config);
        assert_eq!(status, 0);
        assert_eq!(
            [out[0].velocity[0], out[1].velocity[0], out[2].velocity[0]],
            [1.0, 0.5, 0.5]
        );
        assert_eq!(work, [2.0, 2.0, 0.0, 0.25]);
    }

    #[test]
    fn unresolved_tangential_cancellation_leaves_both_velocities_unchanged() {
        // Actual tray grains from a late projection of the 648-body film.
        let radius = 0.006000000052154064;
        let mass = 0.002261946710584651;
        let mut a = Sphere {
            radius,
            ..body(
                [0.232052037875675, radius, 0.1402549630535054],
                [-0.000886918385227616, 0.0, 0.003405013370123851],
                mass,
            )
        };
        let mut b = Sphere {
            radius,
            ..body(
                [0.22586370876919806, radius, 0.1300283936241638],
                [0.027725913565184022, 0.0, -0.013909260199411286],
                mass,
            )
        };
        let (normal, distance, reach) = geometry(&a, &b).unwrap();
        assert!(distance < reach);
        let speed = relative_speed(a.velocity, b.velocity, normal);
        assert_eq!(speed, -1.734723475976807e-18);
        let (candidate_a, candidate_b) = transfer(&a, &b, normal, -speed, 1.0).unwrap();
        assert_eq!(
            relative_speed(candidate_a, candidate_b, normal),
            3.469446951953614e-18
        );

        let before = [a.velocity.map(f64::to_bits), b.velocity.map(f64::to_bits)];
        assert_eq!(project_pair(&mut a, &mut b, 1.0 / 120.0), Ok(false));
        assert_eq!(
            [a.velocity.map(f64::to_bits), b.velocity.map(f64::to_bits)],
            before
        );
    }

    #[test]
    fn unresolved_correction_to_finite_approach_speed_leaves_both_rows_unchanged() {
        let radius = 0.006000000052154064;
        let mass = 0.002261946710584651;
        let dt = 1.0 / 120.0;
        let mut a = Sphere {
            radius,
            ..body(
                [
                    0.025934853106076638,
                    0.021409850337354885,
                    -0.06409618781030747,
                ],
                [0.0358012865289137, -0.3129242328439981, -0.4423912430315963],
                mass,
            )
        };
        let mut b = Sphere {
            radius,
            ..body(
                [
                    0.01943374342063131,
                    0.026697445372434316,
                    -0.05549894452797946,
                ],
                [
                    0.0023890590302889244,
                    -0.31313495990387635,
                    -0.4684745935537835,
                ],
                mass,
            )
        };
        let (normal, distance, reach) = geometry(&a, &b).unwrap();
        let speed = relative_speed(a.velocity, b.velocity, normal);
        let target = -(distance - reach) / dt;
        assert_eq!(speed, -0.0006782300199188844);
        assert_eq!(target, -0.000678230019918874);
        let (candidate_a, candidate_b) = transfer(&a, &b, normal, target - speed, 1.0).unwrap();
        assert_ne!(candidate_b, b.velocity);
        assert_eq!(relative_speed(candidate_a, candidate_b, normal), speed);

        let before = [a.velocity.map(f64::to_bits), b.velocity.map(f64::to_bits)];
        assert_eq!(project_pair(&mut a, &mut b, dt), Ok(false));
        assert_eq!(
            [a.velocity.map(f64::to_bits), b.velocity.map(f64::to_bits)],
            before
        );
    }

    #[test]
    fn floor_cancellation_uses_the_accepted_velocity_bound() {
        let radius = 0.0125;
        let y = 0.1;
        let dt = 1.0 / 60.0;
        let body = Sphere {
            radius,
            ..body([0.0, y, 0.0], [0.0, -10.0, 0.0], 1.0)
        };
        let config = Settings { dt, ..settings() };
        let allowed_speed = -(y - radius) / dt;
        assert!((y + allowed_speed * dt).next_up() < radius);

        let (status, output, work) = settle(&[body], &[], config);
        assert_eq!(status, 0);
        assert_eq!(output[0].position[1], radius);
        assert_eq!(output[0].velocity[1], allowed_speed);
        assert_eq!(work, [0.0, 0.0, 1.0, y - radius]);

        let mut without_projection = body;
        let limits = CenterBox::from_radius(&config, radius).unwrap();
        assert_eq!(limits.advance(&mut without_projection, dt), Err(RANGE));
    }

    #[test]
    fn late_margin_refusal_and_initial_box_refusal_preserve_receipts() {
        let input = [
            body([0.0, 1.0, 0.0], [0.0; 3], 1.0),
            body([1.0, 1.0, 0.0], [0.0, 0.0, 2.0], 1.0),
        ];
        let config = Settings {
            max_travel: 0.125,
            ..settings()
        };
        let (status, _, receipt) = settle(&input, &[], config);
        assert_eq!(status, TRAVEL);
        assert_eq!(receipt, [-1.0; 4]);
        assert_eq!(input[1].position, [1.0, 1.0, 0.0]);
        assert_eq!(input[1].velocity, [0.0, 0.0, 2.0]);

        let mut incompatible = input;
        incompatible[1].position[1] = 0.375;
        let (status, output, receipt) = settle(&incompatible, &[], settings());
        assert_eq!(status, INVALID);
        assert_eq!(output[1].position, incompatible[1].position);
        assert_eq!(receipt, [-1.0; 4]);
    }
}
