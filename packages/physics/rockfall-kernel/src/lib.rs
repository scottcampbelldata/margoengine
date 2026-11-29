#![cfg_attr(target_arch = "wasm32", no_std)]

// Natural rockfall contact. The compressive spring follows Cundall and Strack
// (1979); instantaneous Coulomb projection uses a common impulse point and
// rigid-body effective mass. Rolling couples oppose tangent relative spin.

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::{
    f64x2, f64x2_extract_lane, f64x2_mul, f64x2_splat, f64x2_sqrt, memory_size,
};
use core::mem::{align_of, size_of};

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

const BAD_INPUT: i32 = 1;
const UNRESOLVED_STEP: i32 = 2;
const HEADER: usize = 4;
const TRAVEL_RATIO: f64 = 0.25;
type Vec3 = [f64; 3];

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Grain {
    position: Vec3,
    radius: f64,
    mass: f64,
    velocity: Vec3,
    spin: Vec3,
    rotation: [f64; 4],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Motion {
    velocity: Vec3,
    spin: Vec3,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Plane {
    normal: Vec3,
    offset: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Config {
    gravity: Vec3,
    stiffness: f64,
    damping: f64,
    friction: f64,
    rolling: f64,
}

#[derive(Clone, Copy)]
struct Inverse {
    mass: f64,
    inertia: f64,
}

impl Grain {
    fn inverse(self) -> Inverse {
        Inverse {
            mass: 1.0 / self.mass,
            inertia: 1.0 / (0.4 * self.mass * self.radius * self.radius),
        }
    }

    fn valid(self) -> bool {
        let inv = self.inverse();
        let unit = self.rotation.iter().map(|v| v * v).sum::<f64>();
        self.radius > 0.0
            && self.mass > 0.0
            && inv.mass > 0.0
            && inv.inertia > 0.0
            && inv.mass.is_finite()
            && inv.inertia.is_finite()
            && self.position.into_iter().all(|x| {
                let left = x - self.radius;
                let right = x + self.radius;
                left.is_finite() && right.is_finite() && left < x && x < right
            })
            && finite(self.velocity)
            && finite(self.spin)
            && (unit - 1.0).abs() <= 32.0 * f64::EPSILON
    }
}

impl Plane {
    fn valid(self) -> bool {
        self.offset.is_finite()
            && (dot(self.normal, self.normal) - 1.0).abs() <= 32.0 * f64::EPSILON
    }
}

impl Config {
    fn valid(self) -> bool {
        finite(self.gravity)
            && self.stiffness > 0.0
            && self.stiffness.is_finite()
            && [self.damping, self.friction, self.rolling]
                .into_iter()
                .all(|x| x >= 0.0 && x.is_finite())
    }

    fn normal_impulse(self, overlap: f64, normal_speed: f64, mass: f64, dt: f64) -> f64 {
        let damping = 2.0 * self.damping * sqrt(self.stiffness) * sqrt(mass);
        let force = self.stiffness * overlap - damping * normal_speed;
        if force.is_finite() {
            dt * force.max(0.0)
        } else {
            f64::NAN
        }
    }

    fn stable(self, grain: Grain, contact_weight: f64, dt: f64) -> bool {
        // For the symplectic/explicit-damping oscillator, trace=2-a-b and
        // determinant=1-b, where a=dt² k/m and b=dt c/m. The stability
        // inequality a+2b<4 follows from 1+trace+determinant>0.
        // A pair's squared difference has norm at most twice the sum of its
        // endpoint squares. A plane contributes once. Pair reduced mass is
        // at most either mass, so damping uses that mass as an upper bound.
        let x = dt * sqrt(self.stiffness) * sqrt(grain.inverse().mass);
        contact_weight.max(1.0) * x * (x + 4.0 * self.damping) < 4.0
    }
}

impl Motion {
    fn point_velocity(self, arm: Vec3) -> Vec3 {
        add(self.velocity, cross(self.spin, arm))
    }

    fn impulse(&mut self, impulse: Vec3, arm: Vec3, inverse: Inverse) {
        self.velocity = add(self.velocity, scale(impulse, inverse.mass));
        self.spin = add(self.spin, scale(cross(arm, impulse), inverse.inertia));
    }

    fn couple(&mut self, impulse: Vec3, inverse: Inverse) {
        self.spin = add(self.spin, scale(impulse, inverse.inertia));
    }
}

#[cfg(target_arch = "wasm32")]
fn sqrt(x: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}

#[cfg(not(target_arch = "wasm32"))]
fn sqrt(x: f64) -> f64 {
    x.sqrt()
}

#[cfg(target_arch = "wasm32")]
fn dot(a: Vec3, b: Vec3) -> f64 {
    let pair = f64x2_mul(f64x2(a[0], a[1]), f64x2(b[0], b[1]));
    f64x2_extract_lane::<0>(pair) + f64x2_extract_lane::<1>(pair) + a[2] * b[2]
}

#[cfg(not(target_arch = "wasm32"))]
fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn length(v: Vec3) -> f64 {
    let biggest = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if biggest == 0.0 || !biggest.is_finite() {
        return biggest;
    }
    let relative = [v[0] / biggest, v[1] / biggest, v[2] / biggest];
    biggest * sqrt(dot(relative, relative))
}

fn scale(v: Vec3, a: f64) -> Vec3 {
    [v[0] * a, v[1] * a, v[2] * a]
}

fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn finite(v: Vec3) -> bool {
    v.into_iter().all(f64::is_finite)
}

fn tangent(v: Vec3, n: Vec3) -> Vec3 {
    sub(v, scale(n, dot(v, n)))
}

/// The impulse opposing a slip or angular rate, capped by the normal load.
/// Inverse effective mass is scalar on the contact plane for spheres.
fn projected(rate: Vec3, inverse: f64, cap: f64) -> Result<Vec3, i32> {
    if !finite(rate) || !(inverse > 0.0 && inverse.is_finite()) || !(cap >= 0.0 && cap.is_finite())
    {
        return Err(BAD_INPUT);
    }
    let speed = length(rate);
    if speed == 0.0 {
        return Ok([0.0; 3]);
    }
    if !speed.is_finite() {
        return Err(BAD_INPUT);
    }
    let change = cap.min(speed / inverse);
    Ok(scale(
        [rate[0] / speed, rate[1] / speed, rate[2] / speed],
        -change,
    ))
}

fn plane_contact(
    grain: Grain,
    motion: &mut Motion,
    plane: Plane,
    distance: f64,
    config: Config,
    dt: f64,
) -> Result<Vec3, i32> {
    let normal = plane.normal;
    let inv = grain.inverse();
    let overlap = grain.radius - distance;
    let arm = scale(normal, -distance);
    let normal_impulse =
        config.normal_impulse(overlap, dot(grain.velocity, normal), grain.mass, dt);
    if !normal_impulse.is_finite() {
        return Err(BAD_INPUT);
    }
    let push = scale(normal, normal_impulse);
    motion.impulse(push, arm, inv);
    let slip = tangent(motion.point_velocity(arm), normal);
    let drag = projected(
        slip,
        inv.mass + distance * distance * inv.inertia,
        config.friction * normal_impulse,
    )?;
    motion.impulse(drag, arm, inv);
    let rolling = projected(
        tangent(motion.spin, normal),
        inv.inertia,
        config.rolling * normal_impulse * grain.radius,
    )?;
    motion.couple(rolling, inv);
    Ok(scale(add(push, drag), -1.0))
}

fn pair_contact(
    grains: [Grain; 2],
    motions: [&mut Motion; 2],
    normal: Vec3,
    distance: f64,
    overlap: f64,
    config: Config,
    dt: f64,
) -> Result<(), i32> {
    let [a, b] = grains;
    let [va, vb] = motions;
    let ia = a.inverse();
    let ib = b.inverse();
    // One common point keeps the angular impulse about any origin reciprocal
    // even when the contact's overlap is finite.
    let la = distance * (a.radius / (a.radius + b.radius));
    let lb = distance - la;
    let ra = scale(normal, la);
    let rb = scale(normal, -lb);
    let kn = ia.mass + ib.mass;
    let normal_speed = dot(sub(b.velocity, a.velocity), normal);
    let normal_impulse = config.normal_impulse(overlap, normal_speed, 1.0 / kn, dt);
    if !normal_impulse.is_finite() {
        return Err(BAD_INPUT);
    }
    let push = scale(normal, normal_impulse);
    va.impulse(scale(push, -1.0), ra, ia);
    vb.impulse(push, rb, ib);

    let slip = tangent(sub(vb.point_velocity(rb), va.point_velocity(ra)), normal);
    let kt = kn + la * la * ia.inertia + lb * lb * ib.inertia;
    let drag = projected(slip, kt, config.friction * normal_impulse)?;
    va.impulse(scale(drag, -1.0), ra, ia);
    vb.impulse(drag, rb, ib);

    let relative_spin = tangent(sub(vb.spin, va.spin), normal);
    let reduced_radius = (a.radius / (a.radius + b.radius)) * b.radius;
    let rolling = projected(
        relative_spin,
        ia.inertia + ib.inertia,
        config.rolling * normal_impulse * reduced_radius,
    )?;
    va.couple(scale(rolling, -1.0), ia);
    vb.couple(rolling, ib);
    Ok(())
}

fn axis_of_sweep(grains: &[Grain]) -> usize {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for grain in grains {
        for axis in 0..3 {
            lo[axis] = lo[axis].min(grain.position[axis]);
            hi[axis] = hi[axis].max(grain.position[axis]);
        }
    }
    let widths = sub(hi, lo);
    let mut axis = 0;
    for i in 1..3 {
        if widths[i] > widths[axis] {
            axis = i;
        }
    }
    axis
}

fn left_endpoint(grain: Grain, axis: usize) -> f64 {
    grain.position[axis] - grain.radius
}

// The sort only writes a permutation of this slice's generated indices.
fn ordered_grain(grains: &[Grain], index: usize) -> Grain {
    unsafe { *grains.get_unchecked(index) }
}

fn merge(input: &[f64], output: &mut [f64], grains: &[Grain], axis: usize, width: usize) {
    for (source, target) in input.chunks(2 * width).zip(output.chunks_mut(2 * width)) {
        let (head, tail) = source.split_at(source.len().min(width));
        let mut left = head.iter().copied().peekable();
        let mut right = tail.iter().copied().peekable();
        for slot in target {
            let value = match (left.peek().copied(), right.peek().copied()) {
                (Some(a), Some(b))
                    if left_endpoint(ordered_grain(grains, a as usize), axis)
                        <= left_endpoint(ordered_grain(grains, b as usize), axis) =>
                {
                    left.next()
                }
                (_, Some(_)) => right.next(),
                _ => left.next(),
            };
            if let Some(index) = value {
                *slot = index;
            }
        }
    }
}

fn sorted_indices(grains: &[Grain], axis: usize, order: &mut [f64], scratch: &mut [f64]) {
    for (i, slot) in order.iter_mut().enumerate() {
        *slot = i as f64;
    }
    let mut width = 1;
    while width < grains.len() {
        merge(order, scratch, grains, axis, width);
        width *= 2;
        if width >= grains.len() {
            order.copy_from_slice(scratch);
            break;
        }
        merge(scratch, order, grains, axis, width);
        width *= 2;
    }
}

fn two_motions(values: &mut [Motion], a: usize, b: usize) -> [&mut Motion; 2] {
    // The sweep supplies two distinct indices from the permutation of the
    // grain range. The ABI allocates exactly one motion row per grain.
    let ptr = values.as_mut_ptr();
    unsafe { [&mut *ptr.add(a), &mut *ptr.add(b)] }
}

fn integrate(grain: Grain, motion: Motion, dt: f64) -> Result<Grain, i32> {
    if !finite(motion.velocity) || !finite(motion.spin) {
        return Err(BAD_INPUT);
    }
    let travel = scale(motion.velocity, dt);
    // Resolve movement on the scale of the smallest feature of a sphere.
    // This restricts motion through the overlap band; it is not a swept test.
    if !finite(travel) || length(travel) > grain.radius * TRAVEL_RATIO {
        return Err(UNRESOLVED_STEP);
    }
    let position = add(grain.position, travel);
    let [x, y, z, w] = grain.rotation;
    let q = [x, y, z];
    let omega_half = scale(motion.spin, 0.5 * dt);
    let vector = add(q, add(scale(omega_half, w), cross(omega_half, q)));
    let scalar = w - dot(omega_half, q);
    let size = sqrt(dot(vector, vector) + scalar * scalar);
    let rotation = [
        vector[0] / size,
        vector[1] / size,
        vector[2] / size,
        scalar / size,
    ];
    let value = Grain {
        position,
        velocity: motion.velocity,
        spin: motion.spin,
        rotation,
        ..grain
    };
    if !value.valid() {
        return Err(BAD_INPUT);
    }
    Ok(value)
}

fn solve(
    grains: &[Grain],
    trial: &mut [Grain],
    planes: &[Plane],
    config: Config,
    motion: &mut [Motion],
    order: &mut [f64],
    weights: &mut [f64],
    dt: f64,
    counts: &mut [f64; HEADER],
    reactions: &mut [Vec3],
) -> Result<(), i32> {
    if !(dt > 0.0 && dt.is_finite())
        || !config.valid()
        || !planes.iter().all(|plane| plane.valid())
        || !grains.iter().all(|grain| grain.valid())
    {
        return Err(BAD_INPUT);
    }
    counts.fill(0.0);
    reactions.fill([0.0; 3]);
    for (grain, out) in grains.iter().zip(motion.iter_mut()) {
        out.velocity = add(grain.velocity, scale(config.gravity, dt));
        out.spin = grain.spin;
    }
    let axis = axis_of_sweep(grains);
    sorted_indices(grains, axis, order, weights);
    weights.fill(0.0);
    for (offset, &left) in order.iter().enumerate() {
        let i = left as usize;
        let a = ordered_grain(grains, i);
        let far = a.position[axis] + a.radius;
        for &right in order.iter().skip(offset + 1) {
            let j = right as usize;
            let b = ordered_grain(grains, j);
            if left_endpoint(b, axis) > far {
                break;
            }
            counts[0] += 1.0;
            let sum = a.radius + b.radius;
            let direction = sub(b.position, a.position);
            if direction.into_iter().any(|x| x.abs() >= sum) {
                continue;
            }
            let distance = length(direction);
            let overlap = sum - distance;
            if overlap <= 0.0 {
                continue;
            }
            if !distance.is_finite() || distance == 0.0 || overlap >= a.radius.min(b.radius) {
                return Err(BAD_INPUT);
            }
            // The weight rows have the same length as the ordered grain range.
            unsafe {
                *weights.get_unchecked_mut(i) += 2.0;
                *weights.get_unchecked_mut(j) += 2.0;
            }
            counts[1] += 1.0;
            counts[3] = counts[3].max(overlap);
            let normal = [
                direction[0] / distance,
                direction[1] / distance,
                direction[2] / distance,
            ];
            pair_contact(
                [a, b],
                two_motions(motion, i, j),
                normal,
                distance,
                overlap,
                config,
                dt,
            )?;
        }
    }
    for ((grain, velocity), weight) in grains
        .iter()
        .copied()
        .zip(motion.iter_mut())
        .zip(weights.iter_mut())
    {
        for (plane, reaction) in planes.iter().copied().zip(reactions.iter_mut()) {
            let distance = dot(grain.position, plane.normal) - plane.offset;
            if !distance.is_finite() || distance < 0.0 {
                return Err(BAD_INPUT);
            }
            let overlap = grain.radius - distance;
            if overlap <= 0.0 {
                continue;
            }
            *weight += 1.0;
            counts[2] += 1.0;
            counts[3] = counts[3].max(overlap);
            *reaction = add(
                *reaction,
                plane_contact(grain, velocity, plane, distance, config, dt)?,
            );
        }
    }
    if !counts.iter().copied().all(f64::is_finite) || !reactions.iter().copied().all(finite) {
        return Err(BAD_INPUT);
    }
    for (((grain, velocity), weight), output) in grains
        .iter()
        .copied()
        .zip(motion.iter().copied())
        .zip(weights.iter().copied())
        .zip(trial.iter_mut())
    {
        if !config.stable(grain, weight, dt) {
            return Err(UNRESOLVED_STEP);
        }
        let advanced = integrate(grain, velocity, dt)?;
        if planes
            .iter()
            .any(|plane| dot(advanced.position, plane.normal) < plane.offset)
        {
            return Err(UNRESOLVED_STEP);
        }
        *output = advanced;
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Span {
    lo: usize,
    hi: usize,
}

impl Span {
    fn checked<T>(address: *const T, count: usize) -> Option<Self> {
        let lo = address as usize;
        if lo == 0 || lo % align_of::<T>() != 0 {
            return None;
        }
        let bytes = count.checked_mul(size_of::<T>())?;
        if bytes > isize::MAX as usize {
            return None;
        }
        let hi = lo.checked_add(bytes)?;
        #[cfg(target_arch = "wasm32")]
        if lo < 65_536 || hi as u64 > 65_536 * memory_size::<0>() as u64 {
            return None;
        }
        Some(Self { lo, hi })
    }

    fn separate(self, other: Self) -> bool {
        self.lo == self.hi || other.lo == other.hi || self.hi <= other.lo || other.hi <= self.lo
    }
}

/// Perform one natural rockfall step. The caller publishes the trial rows
/// and work receipts only after status zero. One means an invalid address,
/// geometry or nonfinite state. Two means stiffness or travel is unresolved.
///
/// # Safety
///
/// Grain, plane and configuration rows have 15, 4 and 7 aligned f64 words.
/// Scratch is eight words per grain; work is [candidate count, pair count,
/// plane count, peak overlap] followed by a three-word impulse per plane.
/// Ranges must be disjoint, initialized world-arena storage above the first
/// 65,536 bytes. The host sets the exported stack pointer to the end of its
/// dedicated stack region before the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn rockfall_step(
    from: *const f64,
    trial: *mut f64,
    count: usize,
    plane: *const f64,
    planes: usize,
    config: *const f64,
    scratch: *mut f64,
    dt: f64,
    work: *mut f64,
) -> i32 {
    let (Some(scratch_words), Some(work_words)) = (
        count.checked_mul(8),
        planes
            .checked_mul(3)
            .and_then(|size| size.checked_add(HEADER)),
    ) else {
        return BAD_INPUT;
    };
    let buffers = [
        Span::checked(from.cast::<Grain>(), count),
        Span::checked(trial.cast::<Grain>(), count),
        Span::checked(plane.cast::<Plane>(), planes),
        Span::checked(config.cast::<Config>(), 1),
        Span::checked(scratch, scratch_words),
        Span::checked(work, work_words),
    ];
    for (i, buffer) in buffers.iter().enumerate() {
        let Some(buffer) = buffer else {
            return BAD_INPUT;
        };
        if !buffers[..i]
            .iter()
            .flatten()
            .all(|other| buffer.separate(*other))
        {
            return BAD_INPUT;
        }
    }
    let grains = unsafe { core::slice::from_raw_parts(from.cast::<Grain>(), count) };
    let trial = unsafe { core::slice::from_raw_parts_mut(trial.cast::<Grain>(), count) };
    let planes = unsafe { core::slice::from_raw_parts(plane.cast::<Plane>(), planes) };
    let config = unsafe { config.cast::<Config>().read() };
    let motion = unsafe { core::slice::from_raw_parts_mut(scratch.cast::<Motion>(), count) };
    let indices = unsafe { core::slice::from_raw_parts_mut(scratch.add(6 * count), 2 * count) };
    let (order, weights) = indices.split_at_mut(count);
    let counts = unsafe { &mut *work.cast::<[f64; HEADER]>() };
    let reactions =
        unsafe { core::slice::from_raw_parts_mut(work.add(HEADER).cast::<Vec3>(), planes.len()) };
    match solve(
        grains, trial, planes, config, motion, order, weights, dt, counts, reactions,
    ) {
        Ok(()) => 0,
        Err(code) => code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FLOOR: Plane = Plane {
        normal: [0.0, 1.0, 0.0],
        offset: 0.0,
    };
    const MODEL: Config = Config {
        gravity: [0.0; 3],
        stiffness: 256.0,
        damping: 0.0,
        friction: 0.0,
        rolling: 0.0,
    };
    const DT: f64 = 1.0 / 64.0;

    fn grain(position: Vec3) -> Grain {
        Grain {
            position,
            radius: 1.0,
            mass: 4.0,
            velocity: [0.0; 3],
            spin: [0.0; 3],
            rotation: [0.0, 0.0, 0.0, 1.0],
        }
    }

    fn advance(
        grains: &[Grain],
        planes: &[Plane],
        config: Config,
        dt: f64,
    ) -> (i32, Vec<Grain>, Vec<f64>) {
        let mut trial = grains.to_vec();
        let mut scratch = vec![0.0; 8 * grains.len()];
        let mut work = vec![0.0; HEADER + 3 * planes.len()];
        let code = unsafe {
            rockfall_step(
                grains.as_ptr().cast(),
                trial.as_mut_ptr().cast(),
                grains.len(),
                planes.as_ptr().cast(),
                planes.len(),
                (&config as *const Config).cast(),
                scratch.as_mut_ptr(),
                dt,
                work.as_mut_ptr(),
            )
        };
        (code, trial, work)
    }

    fn momentum(grains: &[Grain]) -> (Vec3, Vec3) {
        let mut linear = [0.0; 3];
        let mut angular = [0.0; 3];
        for grain in grains {
            let p = scale(grain.velocity, grain.mass);
            let s = scale(grain.spin, 1.0 / grain.inverse().inertia);
            linear = add(linear, p);
            angular = add(angular, add(cross(grain.position, p), s));
        }
        (linear, angular)
    }

    #[test]
    fn settled_plane_load_balances_gravity_and_publishes_the_opposite_impulse() {
        let supported = grain([0.0, 0.875, 0.0]);
        let config = Config {
            gravity: [0.0, -8.0, 0.0],
            ..MODEL
        };
        let (status, trial, receipt) = advance(&[supported], &[FLOOR], config, DT);
        assert_eq!(status, 0);
        assert_eq!(trial, vec![supported]);
        assert_eq!(receipt, vec![0.0, 0.0, 1.0, 0.125, 0.0, -0.5, 0.0]);
    }

    #[test]
    fn overlapping_pair_transfers_momentum_and_spin_through_one_contact_point() {
        let mut a = grain([-0.9375, 0.0, 0.0]);
        let mut b = grain([0.9375, 0.0, 0.0]);
        b.velocity[1] = 1.0;
        a.spin[2] = 0.25;
        let config = Config {
            friction: 1.0,
            rolling: 0.1,
            ..MODEL
        };
        let (status, trial, receipt) = advance(&[a, b], &[], config, DT);
        assert_eq!(status, 0);
        assert_eq!(receipt, vec![1.0, 1.0, 0.0, 0.125]);
        assert_eq!(trial[0].velocity[0], -0.125);
        assert_eq!(trial[1].velocity[0], 0.125);
        assert!(trial[0].spin[2] > a.spin[2] && trial[1].spin[2] > 0.0);
        let (before_linear, before_angular) = momentum(&[a, b]);
        let (after_linear, after_angular) = momentum(&trial);
        assert!(length(sub(after_linear, before_linear)) <= 32.0 * f64::EPSILON);
        assert!(length(sub(after_angular, before_angular)) <= 32.0 * f64::EPSILON);
    }

    #[test]
    fn damping_never_pulls_and_rolling_preserves_twist_about_the_normal() {
        let config = Config {
            damping: 1.0,
            rolling: 1.0,
            ..MODEL
        };
        let mut departing = grain([0.0, 0.875, 0.0]);
        departing.velocity[1] = 2.0;
        let (status, trial, receipt) = advance(&[departing], &[FLOOR], config, DT);
        assert_eq!(status, 0);
        assert_eq!(trial[0].velocity, departing.velocity);
        assert_eq!(receipt[4..], [0.0, 0.0, 0.0]);

        let mut spinning = grain([0.0, 0.875, 0.0]);
        spinning.spin = [4.0, 5.0, 0.0];
        let (status, trial, _) = advance(&[spinning], &[FLOOR], config, DT);
        assert_eq!(status, 0);
        assert_eq!(trial[0].spin, [4.0 - 0.5 / 1.6, 5.0, 0.0]);
        let q = trial[0].rotation;
        assert!((q.iter().map(|v| v * v).sum::<f64>() - 1.0).abs() <= 4.0 * f64::EPSILON);
    }

    #[test]
    fn sparse_sorted_sweep_visits_only_one_overlapping_interval_and_repeats_in_order() {
        let mut seeds: Vec<_> = (0..65)
            .rev()
            .map(|i| grain([0.0, 0.0, 3.0 * (i as f64)]))
            .collect();
        seeds[0].position[2] = 63.0 * 3.0 + 1.875;
        let expected = advance(&seeds, &[], MODEL, DT);
        assert_eq!(expected.0, 0);
        assert_eq!(expected.2, vec![1.0, 1.0, 0.0, 0.125]);
        assert_eq!(advance(&seeds, &[], MODEL, DT), expected);
        assert_eq!(expected.1[2..], seeds[2..]);
    }

    #[test]
    fn unstable_contact_and_excess_travel_are_refused_without_writing_the_source() {
        let active = grain([0.0, 0.875, 0.0]);
        assert_eq!(advance(&[active], &[FLOOR], MODEL, 1.0).0, UNRESOLVED_STEP);
        let flying = Grain {
            velocity: [32.0, 0.0, 0.0],
            ..active
        };
        let source = [flying];
        assert_eq!(advance(&source, &[], MODEL, DT).0, UNRESOLVED_STEP);
        assert_eq!(source[0], flying);
        assert_eq!(advance(&[active, active], &[], MODEL, DT).0, BAD_INPUT);
    }
}
