#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::unreachable;
use margoengine_physics_kernel_common::pinned::exp;

mod body;
mod grid;
mod layer;
mod material;
mod tensor;
mod wake;

#[cfg(not(target_arch = "wasm32"))]
fn unreachable() -> ! {
    unreachable!("invalid MPM arena range")
}

fn at<T>(items: &[T], index: usize) -> &T {
    items.get(index).unwrap_or_else(|| unreachable())
}

fn at_mut<T>(items: &mut [T], index: usize) -> &mut T {
    items.get_mut(index).unwrap_or_else(|| unreachable())
}

fn used_prefix<T>(items: &[T], length: usize) -> &[T] {
    items.get(..length).unwrap_or_else(|| unreachable())
}

use grid::Node;
use body::{Shape, cross};
use material::{ClayState, Material};
use tensor::{
    M, Spectrum, V, ZERO, add, apply, determinant, dot, finite_tensor, finite_vector, scale, sqrt,
    sub,
};

const NONFINITE: i32 = -4;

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

#[repr(C)]
#[derive(Clone, Copy)]
#[cfg_attr(test, derive(Debug, PartialEq))]
struct Point {
    position: V,
    velocity: V,
    affine: M,
    elastic: M,
    mass: f64,
    rest_volume: f64,
    plastic: f64,
    material: f64,
    sheared: f64,
}

impl Point {
    fn material<'a>(&self, materials: &'a [Material]) -> Result<&'a Material, i32> {
        let index = self.material as usize;
        materials
            .get(index)
            .filter(|_| index as f64 == self.material)
            .ok_or(NONFINITE)
    }

    fn volume(&self) -> f64 {
        self.rest_volume * determinant(self.elastic) * exp(self.plastic)
    }
}

#[repr(C)]
struct Control {
    gravity: V,
    spacing: f64,
    friction: f64,
    affine: f64,
}

#[repr(C)]
#[cfg_attr(test, derive(Clone, Copy))]
struct Plane {
    normal: V,
    offset: f64,
}

fn speed_squared(point: &Point, velocity: V, wave: &Material, spacing: f64) -> f64 {
    let (mu, lambda) = wave.moduli(point.plastic);
    let inverse_density = point.rest_volume / point.mass;
    let wave_speed = sqrt((2.0 * mu + lambda) * inverse_density);
    let affine_norm = sqrt(point.affine.iter().map(|&v| dot(v, v)).sum());
    let speed = sqrt(dot(velocity, velocity)) + 1.5 * spacing * affine_norm + wave_speed;
    speed * speed
}

fn valid_position(position: V, spacing: f64) -> bool {
    position
        .iter()
        .all(|&value| (value / spacing).abs() < i32::MAX as f64 / 2.0)
}

fn scatter_point(
    point: &Point,
    velocity: V,
    material: &Material,
    control: &Control,
    dt: f64,
    factor: f64,
    mut deposit: impl FnMut([i32; 3], f64, V) -> bool,
) -> Result<(), i32> {
    if !finite_vector(point.position)
        || !finite_vector(velocity)
        || !finite_tensor(point.affine)
        || !positive(point.mass)
        || !positive(point.rest_volume)
        || !point.plastic.is_finite()
    {
        return Err(NONFINITE);
    }
    let test = dt / control.spacing;
    let courant = speed_squared(point, velocity, material, control.spacing) * test * test;
    if !courant.is_finite() {
        return Err(NONFINITE);
    }
    if courant > 0.16 {
        return Err(-1);
    }
    if !valid_position(point.position, control.spacing) {
        return Err(-2);
    }
    let frame = Spectrum::of(point.elastic)?;
    let stress = material.stress(&frame, point.plastic);
    let scale_stress = -dt * point.rest_volume * factor;
    let transfer = core::array::from_fn(|i| {
        add(
            scale(point.affine[i], point.mass * control.affine),
            scale(stress[i], scale_stress),
        )
    });
    // Pore water carries the buoyant share of the point's weight: the skeleton feels its submerged weight.
    let momentum = scale(
        add(velocity, scale(control.gravity, -material.buoyancy * dt)),
        point.mass,
    );
    if !finite_tensor(transfer) || !finite_vector(momentum) {
        return Err(NONFINITE);
    }
    let mut finite = true;
    grid::stencil(
        point.position,
        control.spacing,
        |coord, weight, distance| {
            if finite {
                finite = deposit(
                    coord,
                    point.mass * weight,
                    scale(add(momentum, apply(transfer, distance)), weight),
                );
            }
        },
    );
    if !finite {
        return Err(NONFINITE);
    }
    Ok(())
}

fn positive(value: f64) -> bool {
    value > 0.0 && value.is_finite()
}

#[unsafe(no_mangle)]
unsafe extern "C" fn mpm_scatter(
    points: *const Point,
    count: usize,
    models: *const Material,
    model_count: usize,
    nodes: *mut Node,
    slots: usize,
    active: *mut u32,
    control: *const Control,
    dt: f64,
    kicks: *const V,
    driven: i32,
) -> i32 {
    let points = unsafe { core::slice::from_raw_parts(points, count) };
    let kicks = unsafe { core::slice::from_raw_parts(kicks, if driven == 0 { 0 } else { count }) };
    let materials = unsafe { core::slice::from_raw_parts(models, model_count) };
    let nodes = unsafe { core::slice::from_raw_parts_mut(nodes, slots) };
    let active = unsafe { core::slice::from_raw_parts_mut(active, count * 27) };
    let control = unsafe { &*control };
    let factor = 4.0 / (control.spacing * control.spacing);
    if !positive(control.spacing) || !positive(factor) || !positive(dt) {
        return NONFINITE;
    }
    let mut used = 0;
    for (i, point) in points.iter().enumerate() {
        let velocity = add(point.velocity, kicks.get(i).copied().unwrap_or(ZERO));
        let result = point.material(materials).and_then(|material| {
            scatter_point(
                point,
                velocity,
                material,
                control,
                dt,
                factor,
                |coord, mass, momentum| {
                    grid::deposit(nodes, active, &mut used, coord, mass, momentum)
                },
            )
        });
        if let Err(status) = result {
            grid::clear(nodes, used_prefix(active, used));
            return status;
        }
    }
    used as i32
}

fn collide(velocity: V, position: V, plane: &Plane, dt: f64, friction: f64) -> Option<V> {
    let normal_speed = dot(velocity, plane.normal);
    if !normal_speed.is_finite() || !plane.offset.is_finite() {
        return None;
    }
    if normal_speed >= 0.0 {
        return Some(velocity);
    }
    let distance = dot(position, plane.normal) - plane.offset + normal_speed * dt;
    if !distance.is_finite() {
        return None;
    }
    if distance >= 0.0 {
        return Some(velocity);
    }
    let tangent = sub(velocity, scale(plane.normal, normal_speed));
    let speed = sqrt(dot(tangent, tangent));
    if !speed.is_finite() {
        return None;
    }
    let retain = if speed == 0.0 {
        0.0
    } else {
        (1.0 + friction * normal_speed / speed).max(0.0)
    };
    let result = scale(tangent, retain);
    finite_vector(result).then_some(result)
}

// Grid momentum and the trial page are scratch. The caller commits trial points only
// after every consumer of the step has accepted them.
#[unsafe(no_mangle)]
unsafe extern "C" fn mpm_move(
    points: *const Point,
    next: *mut Point,
    count: usize,
    models: *const Material,
    model_count: usize,
    nodes: *mut Node,
    slots: usize,
    active: *const u32,
    used: usize,
    planes: *const Plane,
    control: *const Control,
    dt: f64,
    shapes: *const Shape,
    shape_count: usize,
    impulses: *mut f64,
) -> i32 {
    let shapes = unsafe { core::slice::from_raw_parts(shapes, shape_count) };
    let impulses = unsafe { core::slice::from_raw_parts_mut(impulses, 6 * shape_count) };
    impulses.fill(0.0);
    let points = unsafe { core::slice::from_raw_parts(points, count) };
    let next = unsafe { core::slice::from_raw_parts_mut(next, count) };
    let materials = unsafe { core::slice::from_raw_parts(models, model_count) };
    let nodes = unsafe { core::slice::from_raw_parts_mut(nodes, slots) };
    let active = unsafe { core::slice::from_raw_parts(active, used) };
    let planes = unsafe { core::slice::from_raw_parts(planes, used) };
    let control = unsafe { &*control };
    let factor = 4.0 / (control.spacing * control.spacing);
    if !positive(control.spacing)
        || !positive(factor)
        || !positive(dt)
        || !control.friction.is_finite()
    {
        return NONFINITE;
    }
    for (index, plane) in active.iter().zip(planes) {
        let node = at_mut(nodes, *index as usize);
        if !positive(node.mass) {
            return NONFINITE;
        }
        let velocity = add(
            scale(node.momentum, 1.0 / node.mass),
            scale(control.gravity, dt),
        );
        let position = node.coord.map(|axis| axis as f64 * control.spacing);
        let mut velocity = velocity;
        for (index, shape) in shapes.iter().enumerate() {
            if let Some((next, impulse)) = shape.contact(position, velocity, node.mass, control.spacing) {
                velocity = next;
                let torque = cross(sub(position, shape.pivot), impulse);
                let slot = impulses
                    .get_mut(6 * index..6 * index + 6)
                    .unwrap_or_else(|| unreachable());
                for i in 0..3 {
                    slot[i] += impulse[i];
                    slot[3 + i] += torque[i];
                }
            }
        }
        let Some(velocity) = collide(velocity, position, plane, dt, control.friction) else {
            return NONFINITE;
        };
        node.momentum = velocity;
    }
    for (point, candidate) in points.iter().zip(next.iter_mut()) {
        let mut velocity = ZERO;
        let mut gradient = [ZERO; 3];
        grid::stencil(point.position, control.spacing, |coord, weight, offset| {
            let sample = scale(grid::gather(nodes, coord), weight);
            velocity = add(velocity, sample);
            for i in 0..3 {
                gradient[i] = add(gradient[i], scale(sample, factor * offset[i]));
            }
        });
        let mut advance = gradient.map(|axis| scale(axis, dt));
        for i in 0..3 {
            advance[i][i] += 1.0;
        }
        let deformation = point.elastic.map(|axis| apply(advance, axis));
        let position = add(point.position, scale(velocity, dt));
        if !finite_vector(position) || !finite_tensor(gradient) {
            return NONFINITE;
        }
        if !valid_position(position, control.spacing) {
            return -2;
        }
        let trial = match Spectrum::of(deformation) {
            Ok(trial) => trial,
            Err(status) => return status,
        };
        let material = match point.material(materials) {
            Ok(material) => material,
            Err(status) => return status,
        };
        let rate = {
            let strain = core::array::from_fn::<V, 3, _>(|i| {
                core::array::from_fn(|j| 0.5 * (gradient[i][j] + gradient[j][i]))
            });
            let mean = (strain[0][0] + strain[1][1] + strain[2][2]) / 3.0;
            let mut sum = 0.0;
            for i in 0..3 {
                for j in 0..3 {
                    let d = strain[i][j] - if i == j { mean } else { 0.0 };
                    sum += d * d;
                }
            }
            sqrt(2.0 * sum)
        };
        let state = ClayState {
            rate,
            height: position[1],
            sheared: point.sheared,
        };
        let (elastic, plastic, sheared) = material.project(&trial, point.plastic, dt, state);
        let updated = Point {
            position,
            velocity,
            affine: gradient,
            elastic: trial.rebuild(elastic),
            plastic: point.plastic + plastic,
            sheared: point.sheared + sheared,
            ..*point
        };
        if !elastic.into_iter().all(positive)
            || !updated.plastic.is_finite()
            || !updated.sheared.is_finite()
            || !positive(updated.volume())
        {
            return NONFINITE;
        }
        *candidate = updated;
    }
    0
}

#[unsafe(no_mangle)]
unsafe extern "C" fn mpm_clear(nodes: *mut Node, slots: usize, active: *const u32, used: usize) {
    let nodes = unsafe { core::slice::from_raw_parts_mut(nodes, slots) };
    let active = unsafe { core::slice::from_raw_parts(active, used) };
    grid::clear(nodes, active);
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAND: Material = Material {
        shear: 10.0,
        lame: 10.0,
        friction: 0.5,
        cohesion: 0.0,
        snow: 0.0,
        compression: 0.0,
        stretch: 0.0,
        hardening: 0.0,
        static_friction: 0.0,
        friction_range: 0.0,
        inertial_scale: 0.0,
        clay: 0.0,
        strength: 0.0,
        strength_gradient: 0.0,
        mudline: 0.0,
        rate_coefficient: 0.0,
        reference_rate: 0.0,
        remoulded: 1.0,
        ductility: 0.0,
        buoyancy: 0.0,
        tension: 0.0,
    };
    const CONTROL: Control = Control {
        gravity: ZERO,
        spacing: 1.0,
        friction: 0.0,
        affine: 1.0,
    };
    const DT: f64 = 1.0 / 60.0;
    const POINT: Point = Point {
        position: ZERO,
        velocity: [1.0, 0.0, 0.0],
        affine: [ZERO; 3],
        elastic: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        mass: 1.0,
        rest_volume: 0.001,
        plastic: 0.0,
        material: 0.0,
        sheared: 0.0,
    };

    fn scatter(points: &[Point], nodes: &mut [Node], active: &mut [u32]) -> i32 {
        unsafe {
            mpm_scatter(
                points.as_ptr(),
                points.len(),
                &SAND,
                1,
                nodes.as_mut_ptr(),
                nodes.len(),
                active.as_mut_ptr(),
                &CONTROL,
                DT,
                &ZERO,
                0,
            )
        }
    }

    #[test]
    fn scatter_refuses_overflow_and_clears_every_used_bucket() {
        let mut nodes = vec![Node::EMPTY; 512];
        let mut active = [0; 6 * 27];
        let mass_overflow = Point {
            mass: 0.9 * f64::MAX,
            velocity: ZERO,
            ..POINT
        };
        let momentum_overflow = Point {
            mass: 0.2 * f64::MAX,
            velocity: [3.0, 0.0, 0.0],
            ..POINT
        };
        for points in [&[mass_overflow; 3][..], &[momentum_overflow; 6][..]] {
            assert_eq!(scatter(points, &mut nodes, &mut active), NONFINITE);
            assert!(nodes.iter().all(|node| node.mass == 0.0));
            assert!(nodes.iter().all(|node| finite_vector(node.momentum)));
        }
        assert_eq!(scatter(&[POINT], &mut nodes, &mut active), 27);
    }

    #[test]
    fn move_validates_physical_volume_and_leaves_the_accepted_point_untouched() {
        for (point, expected) in [
            (POINT, 0),
            (
                Point {
                    plastic: 1000.0,
                    ..POINT
                },
                NONFINITE,
            ),
        ] {
            let accepted = [point];
            let mut trial = [POINT];
            let mut nodes = vec![Node::EMPTY; 64];
            let mut active = [0; 27];
            let used = scatter(&accepted, &mut nodes, &mut active);
            assert_eq!(used, 27);
            let planes = [Plane {
                normal: ZERO,
                offset: 0.0,
            }; 27];
            let moved = unsafe {
                mpm_move(
                    accepted.as_ptr(),
                    trial.as_mut_ptr(),
                    1,
                    &SAND,
                    1,
                    nodes.as_mut_ptr(),
                    nodes.len(),
                    active.as_ptr(),
                    used as usize,
                    planes.as_ptr(),
                    &CONTROL,
                    DT,
                    core::ptr::null(),
                    0,
                    core::ptr::null_mut(),
                )
            };
            assert_eq!(moved, expected);
            assert_eq!(accepted, [point]);
            if moved == 0 {
                assert_eq!(trial[0].position, [DT, 0.0, 0.0]);
                assert_eq!(trial[0].volume(), point.volume());
            }
        }
    }
}
