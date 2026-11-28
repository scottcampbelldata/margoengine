#![cfg_attr(target_arch = "wasm32", no_std)]

mod settle;

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_add, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sqrt, f64x2_sub,
    memory_size,
};

#[cfg(all(target_arch = "wasm32", not(test)))]
#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const INVALID: u32 = 1;
const COINCIDENT: u32 = 2;
const PENETRATING: u32 = 3;
const RANGE: u32 = 4;

type Vec3 = [f64; 3];
type Pair = [u32; 2];
type Work = [f64; 2];

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Sphere {
    position: Vec3,
    radius: f64,
    velocity: Vec3,
    mass: f64,
}

const _: () = assert!(core::mem::size_of::<Sphere>() == 64);

#[inline]
fn finite(v: Vec3) -> bool {
    v.iter().all(|x| x.is_finite())
}

impl Sphere {
    fn valid(self) -> bool {
        finite(self.position)
            && finite(self.velocity)
            && self.radius.is_finite()
            && self.radius > 0.0
            && self.mass.is_finite()
            && self.mass > 0.0
    }
}

#[inline]
fn subtract(a: Vec3, b: Vec3) -> Vec3 {
    #[cfg(target_arch = "wasm32")]
    {
        let xy = f64x2_sub(f64x2(a[0], a[1]), f64x2(b[0], b[1]));
        [
            f64x2_extract_lane::<0>(xy),
            f64x2_extract_lane::<1>(xy),
            a[2] - b[2],
        ]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
    }
}

#[inline]
fn add_scaled(v: Vec3, direction: Vec3, scale: f64) -> Vec3 {
    #[cfg(target_arch = "wasm32")]
    {
        let xy = f64x2_add(
            f64x2(v[0], v[1]),
            f64x2_mul(f64x2(direction[0], direction[1]), f64x2_splat(scale)),
        );
        [
            f64x2_extract_lane::<0>(xy),
            f64x2_extract_lane::<1>(xy),
            v[2] + direction[2] * scale,
        ]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        [
            v[0] + direction[0] * scale,
            v[1] + direction[1] * scale,
            v[2] + direction[2] * scale,
        ]
    }
}

#[inline]
fn dot(a: Vec3, b: Vec3) -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        let xy = f64x2_mul(f64x2(a[0], a[1]), f64x2(b[0], b[1]));
        f64x2_extract_lane::<0>(xy) + f64x2_extract_lane::<1>(xy) + a[2] * b[2]
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    }
}

#[inline]
fn sqrt(x: f64) -> f64 {
    #[cfg(target_arch = "wasm32")]
    {
        f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(x)))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        x.sqrt()
    }
}

#[inline]
fn largest(v: Vec3) -> f64 {
    v[0].abs().max(v[1].abs()).max(v[2].abs())
}

#[inline]
fn valid_restitution(value: f64) -> bool {
    (0.0..=1.0).contains(&value)
}

fn relative_speed(a: Vec3, b: Vec3, normal: Vec3) -> f64 {
    let direct = dot(subtract(b, a), normal);
    if direct.is_finite() {
        return direct;
    }
    // A relative tangential component can overflow even when the projection fits.
    let scale = largest(a).max(largest(b));
    let scaled = subtract(b.map(|v| v / scale), a.map(|v| v / scale));
    dot(scaled, normal) * scale
}

fn scaled_mass_ratio(speed: f64, light: f64, heavy: f64, ratio: f64) -> f64 {
    if ratio.is_normal() {
        return speed * ratio;
    }
    // If mass ratio has lost precision, use a product that stays in range.
    let product = speed * light;
    if product.is_normal() {
        product / heavy
    } else {
        (speed / heavy) * light
    }
}

fn geometry(a: &Sphere, b: &Sphere) -> Result<(Vec3, f64, f64), u32> {
    let offset = subtract(b.position, a.position);
    if !finite(offset) {
        return Err(RANGE);
    }
    let scale = largest(offset);
    if scale == 0.0 {
        return Err(COINCIDENT);
    }
    let scaled = offset.map(|x| x / scale);
    let length = sqrt(dot(scaled, scaled));
    let distance = scale * length;
    let reach = a.radius + b.radius;
    if !distance.is_finite() || !reach.is_finite() {
        return Err(RANGE);
    }
    let normal = scaled.map(|x| x / length);
    Ok((normal, distance, reach))
}

fn contact(a: &mut Sphere, b: &mut Sphere, restitution: f64) -> Result<bool, u32> {
    let (normal, distance, reach) = geometry(a, b)?;
    if distance > reach {
        return Ok(false);
    }
    let speed = relative_speed(a.velocity, b.velocity, normal);
    if !speed.is_finite() {
        return Err(RANGE);
    }
    if speed >= 0.0 {
        return Ok(false);
    }

    let (first, second) = transfer(a, b, normal, -speed, 1.0 + restitution)?;
    a.velocity = first;
    b.velocity = second;
    Ok(true)
}

fn transfer(
    a: &Sphere,
    b: &Sphere,
    normal: Vec3,
    speed_change: f64,
    restitution_factor: f64,
) -> Result<(Vec3, Vec3), u32> {
    // Central Newton impact (Baraff, SIGGRAPH course notes, §8.5). The
    // same normal impulse j separates the two particles: -j on A, +j on B.
    let light = a.mass.min(b.mass);
    let heavy = a.mass.max(b.mass);
    let ratio = light / heavy;
    let light_shift = speed_change * (restitution_factor / (1.0 + ratio));
    let impulse = light_shift * light;
    if !light_shift.is_finite() || !impulse.is_finite() {
        return Err(RANGE);
    }
    let (shift_a, shift_b) = if impulse.is_normal() {
        (impulse / a.mass, impulse / b.mass)
    } else {
        // The velocities can be representable even if the Newton-second
        // impulse is subnormal. Keep the mass-scaled changes in that case.
        let heavy_shift = scaled_mass_ratio(light_shift, light, heavy, ratio);
        if a.mass <= b.mass {
            (light_shift, heavy_shift)
        } else {
            (heavy_shift, light_shift)
        }
    };
    let next_a = add_scaled(a.velocity, normal, -shift_a);
    let next_b = add_scaled(b.velocity, normal, shift_b);
    if !finite(next_a) || !finite(next_b) {
        return Err(RANGE);
    }
    Ok((next_a, next_b))
}

#[repr(C)]
struct PlaneResult {
    position: Vec3,
    velocity: Vec3,
    hit_time: f64,
    impulse: f64,
}

const _: () = assert!(core::mem::size_of::<PlaneResult>() == 64);

fn sweep(
    sphere: Sphere,
    axis: usize,
    side: i32,
    plane: f64,
    dt: f64,
    restitution: f64,
) -> Result<PlaneResult, u32> {
    if !sphere.valid()
        || axis >= 3
        || !matches!(side, -1 | 1)
        || !plane.is_finite()
        || !dt.is_finite()
        || dt < 0.0
        || !valid_restitution(restitution)
    {
        return Err(INVALID);
    }
    let sign = f64::from(side);
    let offset = sign * (*sphere.position.get(axis).ok_or(INVALID)? - plane);
    if !offset.is_finite() {
        return Err(RANGE);
    }
    let gap = offset - sphere.radius;
    if gap < 0.0 {
        return Err(PENETRATING);
    }
    let axis_velocity = *sphere.velocity.get(axis).ok_or(INVALID)?;
    let normal_velocity = sign * axis_velocity;
    let hit_time = if normal_velocity < 0.0 {
        gap / -normal_velocity
    } else {
        f64::INFINITY
    };
    let mut result = PlaneResult {
        position: add_scaled(sphere.position, sphere.velocity, dt),
        velocity: sphere.velocity,
        hit_time: -1.0,
        impulse: 0.0,
    };
    if hit_time <= dt {
        let mut touch = plane + sign * sphere.radius;
        // Pick the next outward representable center if rounding the contact
        // coordinate to f64 would otherwise put the sphere into the plane.
        if sign * (touch - plane) < sphere.radius {
            touch = if side > 0 {
                touch.next_up()
            } else {
                touch.next_down()
            };
        }
        let speed_change = axis_velocity * (1.0 + restitution);
        result.impulse = if speed_change.is_finite() {
            sphere.mass * speed_change
        } else {
            (sphere.mass * axis_velocity) * (1.0 + restitution)
        };
        let next_velocity = if restitution == 0.0 {
            0.0
        } else {
            -restitution * axis_velocity
        };
        *result.velocity.get_mut(axis).ok_or(INVALID)? = next_velocity;
        *result.position.get_mut(axis).ok_or(INVALID)? = touch + next_velocity * (dt - hit_time);
        result.hit_time = hit_time;
    }
    if !finite(result.position) || !finite(result.velocity) || !result.impulse.is_finite() {
        return Err(RANGE);
    }
    Ok(result)
}

#[derive(Clone, Copy)]
struct Span {
    start: usize,
    end: usize,
}

impl Span {
    fn checked<T>(pointer: *const T, count: usize) -> Option<Self> {
        if count == 0 {
            return Some(Self { start: 0, end: 0 });
        }
        let start = pointer as usize;
        let bytes = count.checked_mul(core::mem::size_of::<T>())?;
        let end = start.checked_add(bytes)?;
        if start == 0 || start % core::mem::align_of::<T>() != 0 || bytes > isize::MAX as usize {
            return None;
        }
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

/// Consume one immutable GPU candidate list in order. Only the private trial
/// rows can change before success. The receipt is written after all contacts.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpu_rigid_pairs(
    input: *const Sphere,
    body_count: usize,
    pairs: *const Pair,
    pair_count: usize,
    restitution: f64,
    trial: *mut Sphere,
    receipt: *mut Work,
) -> u32 {
    let (Some(source), Some(pair_span), Some(destination), Some(work_span)) = (
        Span::checked(input, body_count),
        Span::checked(pairs, pair_count),
        Span::checked(trial, body_count),
        Span::checked(receipt, 1),
    ) else {
        return INVALID;
    };
    if !valid_restitution(restitution)
        || !destination.disjoint(source)
        || !destination.disjoint(pair_span)
        || !destination.disjoint(work_span)
        || !work_span.disjoint(source)
        || !work_span.disjoint(pair_span)
    {
        return INVALID;
    }
    let bodies = if body_count == 0 {
        &[]
    } else {
        unsafe { core::slice::from_raw_parts(input, body_count) }
    };
    let candidates = if pair_count == 0 {
        &[]
    } else {
        unsafe { core::slice::from_raw_parts(pairs, pair_count) }
    };
    if !bodies.iter().all(|body| body.valid())
        || candidates
            .iter()
            .any(|&[a, b]| a >= b || b as usize >= body_count)
    {
        return INVALID;
    }
    if body_count == 0 {
        unsafe { receipt.write([0.0, 0.0]) };
        return 0;
    }

    // The raw output can be fresh memory. Copy before reading/borrowing a
    // typed slice of it, so no part of the call reads uninitialized output rows.
    unsafe { core::ptr::copy_nonoverlapping(input, trial, body_count) };
    let mut impulses = 0u32;
    for &[a, b] in candidates {
        // Checked bounds and strict a < b give two distinct initialized rows.
        let (first, second) = unsafe { (&mut *trial.add(a as usize), &mut *trial.add(b as usize)) };
        match contact(first, second, restitution) {
            Ok(applied) => impulses += u32::from(applied),
            Err(status) => return status,
        }
    }
    unsafe { receipt.write([pair_count as f64, f64::from(impulses)]) };
    0
}

/// Sweep against one stationary axis-aligned plane over a constant velocity
/// interval. The last output word is the signed impulse on the plane.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gpu_rigid_plane(
    body: *const Sphere,
    axis: u32,
    side: i32,
    coordinate: f64,
    dt: f64,
    restitution: f64,
    output: *mut [f64; 8],
) -> u32 {
    let (Some(input), Some(destination)) = (Span::checked(body, 1), Span::checked(output, 1))
    else {
        return INVALID;
    };
    if !input.disjoint(destination) {
        return INVALID;
    }
    let body = unsafe { body.read() };
    match sweep(body, axis as usize, side, coordinate, dt, restitution) {
        Ok(value) => {
            let [x, y, z] = value.position;
            let [vx, vy, vz] = value.velocity;
            unsafe { output.write([x, y, z, vx, vy, vz, value.hit_time, value.impulse]) };
            0
        }
        Err(status) => status,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sphere(position: Vec3, velocity: Vec3, mass: f64) -> Sphere {
        Sphere {
            position,
            radius: 0.5,
            velocity,
            mass,
        }
    }

    #[test]
    fn one_to_three_mass_collision_has_exact_restitution_and_reciprocal_momentum() {
        let bodies = [
            sphere([0.0, 0.0, 0.0], [4.0, 2.0, -1.0], 1.0),
            sphere([0.75, 0.0, 0.0], [0.0, -3.0, 5.0], 3.0),
        ];
        let pairs = [[0, 1]];
        let mut output = bodies;
        let mut receipt = [0.0; 2];
        let status = unsafe {
            gpu_rigid_pairs(
                bodies.as_ptr(),
                2,
                pairs.as_ptr(),
                1,
                0.5,
                output.as_mut_ptr(),
                &mut receipt,
            )
        };
        assert_eq!(status, 0);
        assert_eq!(receipt, [1.0, 1.0]);
        assert_eq!(output[0].velocity, [-0.5, 2.0, -1.0]);
        assert_eq!(output[1].velocity, [1.5, -3.0, 5.0]);
        assert_eq!(output[0].velocity[0] + 3.0 * output[1].velocity[0], 4.0);
        assert_eq!(output[1].velocity[0] - output[0].velocity[0], 2.0);
        assert_eq!(bodies[0].velocity[0], 4.0);
    }

    #[test]
    fn separating_tangent_and_nonoverlapping_pairs_do_not_apply_impulses() {
        let cases = [
            ([0.8, 0.0, 0.0], [-1.0, 0.0, 0.0], [2.0, 0.0, 0.0]),
            ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 4.0, 0.0]),
            ([1.25, 0.0, 0.0], [4.0, 1.0, 0.0], [-2.0, 4.0, 0.0]),
        ];
        for (position, va, vb) in cases {
            let mut a = sphere([0.0; 3], va, 1.0);
            let mut b = sphere(position, vb, 3.0);
            assert_eq!(contact(&mut a, &mut b, 1.0), Ok(false));
            assert_eq!(a.velocity, va);
            assert_eq!(b.velocity, vb);
        }
    }

    #[test]
    fn coincident_centers_do_not_invent_a_normal_or_commit_a_receipt() {
        let bodies = [
            sphere([0.0; 3], [4.0, 0.0, 0.0], 1.0),
            sphere([0.75, 0.0, 0.0], [0.0; 3], 3.0),
            sphere([0.75, 0.0, 0.0], [0.0; 3], 1.0),
        ];
        let mut trial = bodies;
        let mut receipt = [-1.0; 2];
        let pairs = [[0, 1], [1, 2]];
        let status = unsafe {
            gpu_rigid_pairs(
                bodies.as_ptr(),
                3,
                pairs.as_ptr(),
                2,
                0.5,
                trial.as_mut_ptr(),
                &mut receipt,
            )
        };
        assert_eq!(status, COINCIDENT);
        assert_eq!(receipt, [-1.0; 2]);
        assert_eq!(bodies[0].velocity, [4.0, 0.0, 0.0]);
        assert_eq!(bodies[1].velocity, [0.0; 3]);
    }

    #[test]
    fn axis_sweep_advances_on_both_sides_of_the_exact_hit() {
        let cases = [
            (2.0, -3.0, 1, 1.25, 1.5, -9.0),
            (-2.0, 3.0, -1, -1.25, -1.5, 9.0),
        ];
        for (y, vy, side, expected_y, expected_vy, wall_impulse) in cases {
            let body = sphere([1.0, y, 3.0], [2.0, vy, -1.0], 2.0);
            let mut out = [0.0; 8];
            let status = unsafe { gpu_rigid_plane(&body, 1, side, 0.0, 1.0, 0.5, &mut out) };
            assert_eq!(status, 0);
            assert_eq!(
                out,
                [
                    3.0,
                    expected_y,
                    2.0,
                    2.0,
                    expected_vy,
                    -1.0,
                    0.5,
                    wall_impulse
                ]
            );
            assert_eq!(body.mass * (expected_vy - vy), -wall_impulse);
        }
    }

    #[test]
    fn plane_refusal_leaves_output_and_an_outward_sweep_reports_no_hit() {
        let body = sphere([0.0, 0.25, 0.0], [0.0, 1.0, 0.0], 2.0);
        let mut out = [-1.0; 8];
        assert_eq!(
            unsafe { gpu_rigid_plane(&body, 1, 1, 0.0, 1.0, 0.5, &mut out) },
            PENETRATING
        );
        assert_eq!(out, [-1.0; 8]);
        let mut body = body;
        body.position[1] = 0.5;
        assert_eq!(
            unsafe { gpu_rigid_plane(&body, 1, 1, 0.0, 1.0, 0.5, &mut out) },
            0
        );
        assert_eq!(out, [0.0, 1.5, 0.0, 0.0, 1.0, 0.0, -1.0, 0.0]);
    }

    #[test]
    fn invalid_pair_index_or_live_alias_is_rejected_before_copying_trial() {
        let mut bodies = [sphere([0.0; 3], [0.0; 3], 1.0)];
        let mut trial = [sphere([42.0; 3], [0.0; 3], 3.0)];
        let mut receipt = [-1.0; 2];
        let pairs = [[0, 1]];
        assert_eq!(
            unsafe {
                gpu_rigid_pairs(
                    bodies.as_ptr(),
                    1,
                    pairs.as_ptr(),
                    1,
                    0.5,
                    trial.as_mut_ptr(),
                    &mut receipt,
                )
            },
            INVALID
        );
        assert_eq!(trial[0].position, [42.0; 3]);
        let same = bodies.as_mut_ptr();
        assert_eq!(
            unsafe { gpu_rigid_pairs(same, 1, core::ptr::null(), 0, 0.5, same, &mut receipt) },
            INVALID
        );
        assert_eq!(receipt, [-1.0; 2]);
    }
}
