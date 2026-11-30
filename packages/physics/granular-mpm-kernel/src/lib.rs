#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::unreachable;
use margoengine_physics_kernel_common::pinned::{exp, ln};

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
use body::{Face, Shape, cross};
use material::{ClayState, Material};
use tensor::{
    M, Spectrum, V, ZERO, add, apply, determinant, dot, finite_tensor, finite_vector, scale, sqrt,
    sub,
};

const NONFINITE: i32 = -4;

/// A slice of `length` items at `pointer`, or the empty slice for no items: a caller with nothing to pass may pass a
/// null pointer, which `from_raw_parts` forbids even at length 0.
unsafe fn parts<'a, T>(pointer: *const T, length: usize) -> &'a [T] {
    if length == 0 { &[] } else { unsafe { core::slice::from_raw_parts(pointer, length) } }
}

/// The mutable form of `parts`.
unsafe fn parts_mut<'a, T>(pointer: *mut T, length: usize) -> &'a mut [T] {
    if length == 0 { &mut [] } else { unsafe { core::slice::from_raw_parts_mut(pointer, length) } }
}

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

/// The transfer a point hands the grid: its APIC affine part with the stress term, and its momentum with the buoyant
/// share of its weight removed. Shared by the one-thread scatter and the threaded prepare pass, so both deposit the
/// same bits.
fn point_transfer(
    point: &Point,
    velocity: V,
    material: &Material,
    control: &Control,
    dt: f64,
    factor: f64,
) -> Result<(M, V), i32> {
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
    Ok((transfer, momentum))
}

fn deposit_point(
    position: V,
    mass: f64,
    transfer: M,
    momentum: V,
    spacing: f64,
    mut deposit: impl FnMut([i32; 3], f64, V) -> i32,
) -> Result<(), i32> {
    let mut status = 0;
    grid::stencil(position, spacing, |coord, weight, distance| {
        if status == 0 {
            status = deposit(
                coord,
                mass * weight,
                scale(add(momentum, apply(transfer, distance)), weight),
            );
        }
    });
    if status != 0 {
        return Err(status);
    }
    Ok(())
}

fn scatter_point(
    point: &Point,
    velocity: V,
    material: &Material,
    control: &Control,
    dt: f64,
    factor: f64,
    deposit: impl FnMut([i32; 3], f64, V) -> i32,
) -> Result<(), i32> {
    let (transfer, momentum) = point_transfer(point, velocity, material, control, dt, factor)?;
    deposit_point(point.position, point.mass, transfer, momentum, control.spacing, deposit)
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
    let active = unsafe { core::slice::from_raw_parts_mut(active, slots / 2) };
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
                    grid::deposit(nodes, 0, active, &mut used, coord, mass, momentum)
                },
            )
        });
        if let Err(status) = result {
            grid::clear(nodes, used_prefix(active, used));
            return status;
        }
    }
    grid::sort(nodes, 0, active.get_mut(..used).unwrap_or_else(|| unreachable()));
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

fn grid_update(
    nodes: &mut [Node],
    active: &[u32],
    planes: &[Plane],
    control: &Control,
    dt: f64,
    shapes: &[Shape],
    impulses: &mut [f64],
    faces: &[Face],
) -> i32 {
    impulses.fill(0.0);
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
            if let Some((next, impulse)) =
                shape.contact(position, velocity, node.mass, control.spacing, faces)
            {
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
    0
}

/// The trial half of a point's step: velocity, velocity gradient, position and the trial elastic deformation gradient,
/// before any volume averaging or return mapping. Plastic volume and shear stay as they were.
fn gather_trial(
    point: &Point,
    nodes: &[Node],
    bounds: &[i32],
    control: &Control,
    dt: f64,
    factor: f64,
) -> Result<Point, i32> {
    let mut velocity = ZERO;
    let mut gradient = [ZERO; 3];
    grid::stencil(point.position, control.spacing, |coord, weight, offset| {
        let sample = scale(grid::gather(nodes, bounds, coord), weight);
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
    if !finite_vector(position) || !finite_tensor(gradient) || !finite_tensor(deformation) {
        return Err(NONFINITE);
    }
    if !valid_position(position, control.spacing) {
        return Err(-2);
    }
    Ok(Point {
        position,
        velocity,
        affine: gradient,
        elastic: deformation,
        ..*point
    })
}

/// Whether a material's volume is averaged over the grid before its stress update: undrained clay, which deforms at
/// constant volume and so locks on the quadratic B-spline grid without it (KB-EARTH01-FOOTING).
fn averages_volume(material: &Material) -> bool {
    material.clay != 0.0
}

/// The volume ratio of a point's step, det(1 + dt grad v), from the velocity gradient its trial holds.
fn step_jacobian(trial: &Point, dt: f64) -> f64 {
    let mut advance = trial.affine.map(|axis| scale(axis, dt));
    for i in 0..3 {
        advance[i][i] += 1.0;
    }
    determinant(advance)
}

/// The volume average of a point's step Jacobian over the grid: each stencil node of the point's start position gains
/// w V^n dJ and w V^n, in `momentum[0]` and `momentum[1]` of nodes the step has finished with, the volume-weighted
/// particle-to-grid transfer of Zhao, Jiang and Choo (2023, eq. 19) applied to the step's increment as in the F-bar
/// material point method of Coombs et al. (2018). `add` returns a status.
fn deposit_volume(
    point: &Point,
    trial: &Point,
    spacing: f64,
    dt: f64,
    mut add: impl FnMut([i32; 3], f64, f64) -> i32,
) -> Result<(), i32> {
    let volume = point.volume();
    let jacobian = step_jacobian(trial, dt);
    if !positive(volume) || !positive(jacobian) {
        return Err(NONFINITE);
    }
    let mut status = 0;
    grid::stencil(point.position, spacing, |coord, weight, _| {
        if status == 0 {
            status = add(coord, weight * volume * jacobian, weight * volume);
        }
    });
    if status != 0 { Err(status) } else { Ok(()) }
}

/// The finishing half of a point's step: for a volume-averaged material the step's deformation is scaled by
/// (dJ-bar / dJ)^(1/3), dJ-bar interpolated back from the grid, so the step changes the point's volume by the local
/// average rather than its own (the incremental F-bar of de Souza Neto et al. 1996 and Coombs et al. 2018); then the
/// material's return mapping runs on it. Averaging the increment, not the total, keeps an existing volume field from
/// being smoothed again at every step.
fn finish_point(
    point: &Point,
    trial: &Point,
    nodes: &[Node],
    bounds: &[i32],
    materials: &[Material],
    control: &Control,
    dt: f64,
) -> Result<Point, i32> {
    let material = trial.material(materials)?;
    let mut deformation = trial.elastic;
    if averages_volume(material) {
        let (mut sum, mut weights) = (0.0, 0.0);
        grid::stencil(point.position, control.spacing, |coord, weight, _| {
            let node = grid::gather(nodes, bounds, coord);
            if node[1] > 0.0 {
                sum += weight * node[0] / node[1];
                weights += weight;
            }
        });
        let ratio = sum / weights / step_jacobian(trial, dt);
        if !positive(ratio) {
            return Err(NONFINITE);
        }
        let cube_root = exp(ln(ratio) / 3.0);
        deformation = deformation.map(|axis| scale(axis, cube_root));
    }
    let trial_frame = Spectrum::of(deformation)?;
    let gradient = trial.affine;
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
        height: trial.position[1],
        sheared: point.sheared,
    };
    let (elastic, plastic, sheared) = material.project(&trial_frame, point.plastic, dt, state);
    let updated = Point {
        elastic: trial_frame.rebuild(elastic),
        plastic: point.plastic + plastic,
        sheared: point.sheared + sheared,
        ..*trial
    };
    if !elastic.into_iter().all(positive)
        || !updated.plastic.is_finite()
        || !updated.sheared.is_finite()
        || !positive(updated.volume())
    {
        return Err(NONFINITE);
    }
    Ok(updated)
}

fn valid_step(control: &Control, dt: f64) -> Option<f64> {
    let factor = 4.0 / (control.spacing * control.spacing);
    (positive(control.spacing) && positive(factor) && positive(dt) && control.friction.is_finite())
        .then_some(factor)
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
    faces: *const Face,
    face_count: usize,
) -> i32 {
    let status = unsafe {
        mpm_grid(
            nodes, slots, active, used, planes, control, dt, shapes, shape_count, impulses, faces,
            face_count,
        )
    };
    if status != 0 {
        return status;
    }
    let points = unsafe { core::slice::from_raw_parts(points, count) };
    let next = unsafe { core::slice::from_raw_parts_mut(next, count) };
    let materials = unsafe { core::slice::from_raw_parts(models, model_count) };
    let nodes = unsafe { core::slice::from_raw_parts_mut(nodes, slots) };
    let active = unsafe { core::slice::from_raw_parts(active, used) };
    let control = unsafe { &*control };
    let Some(factor) = valid_step(control, dt) else {
        return NONFINITE;
    };
    for (point, candidate) in points.iter().zip(next.iter_mut()) {
        match gather_trial(point, nodes, &[], control, dt, factor) {
            Ok(trial) => *candidate = trial,
            Err(status) => return status,
        }
    }
    if materials.iter().any(averages_volume) {
        // The step is done with the grid's momentum: it now carries the volume averages.
        for &index in active {
            at_mut(nodes, index as usize).momentum = ZERO;
        }
        for (point, trial) in points.iter().zip(next.iter()) {
            let Ok(material) = point.material(materials) else {
                return NONFINITE;
            };
            if !averages_volume(material) {
                continue;
            }
            let result = deposit_volume(point, trial, control.spacing, dt, |coord, moment, volume| {
                grid::add_volume(nodes, coord, moment, volume)
            });
            if let Err(status) = result {
                return status;
            }
        }
    }
    for (point, candidate) in points.iter().zip(next.iter_mut()) {
        match finish_point(point, candidate, nodes, &[], materials, control, dt) {
            Ok(updated) => *candidate = updated,
            Err(status) => return status,
        }
    }
    0
}

/// The grid half of a step: node velocities, body contact and the ground, in active-node order, so the contact
/// impulse sums run in one fixed order whatever the thread count.
#[unsafe(no_mangle)]
unsafe extern "C" fn mpm_grid(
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
    faces: *const Face,
    face_count: usize,
) -> i32 {
    let shapes = unsafe { parts(shapes, shape_count) };
    let impulses = unsafe { parts_mut(impulses, 6 * shape_count) };
    let faces = unsafe { parts(faces, face_count) };
    let nodes = unsafe { core::slice::from_raw_parts_mut(nodes, slots) };
    let active = unsafe { core::slice::from_raw_parts(active, used) };
    let planes = unsafe { core::slice::from_raw_parts(planes, used) };
    let control = unsafe { &*control };
    if valid_step(control, dt).is_none() {
        return NONFINITE;
    }
    grid_update(nodes, active, planes, control, dt, shapes, impulses, faces)
}

/// f64 words of a point's prepared transfer: momentum, then the affine-and-stress matrix by columns.
const PREPARED: usize = 12;

/// Joins the slabs' occupied-node lists after a threaded deposit: slab t's list starts at t times half its length.
#[unsafe(no_mangle)]
unsafe extern "C" fn mpm_compact(active: *mut u32, slots: usize, parts: usize, counts: *const f64) -> i32 {
    let active = unsafe { core::slice::from_raw_parts_mut(active, slots / 2) };
    let counts = unsafe { core::slice::from_raw_parts(counts, parts) };
    let segment = grid::part_len(slots, parts) / 2;
    let mut used = 0;
    for (t, &count) in counts.iter().enumerate() {
        let count = count as usize;
        for k in 0..count {
            *at_mut(active, used + k) = *at(active, t * segment + k);
        }
        used += count;
    }
    used as i32
}

/// One pass of a threaded step, written in shared memory by the main thread (granular-mpm/threads.ts).
#[repr(C)]
struct Job {
    pass: f64,
    points: f64,
    next: f64,
    count: f64,
    models: f64,
    model_count: f64,
    nodes: f64,
    slots: f64,
    control: f64,
    dt: f64,
    kicks: f64,
    driven: f64,
    prepared: f64,
    status: f64,
    active: f64,
    bounds: f64,
    counts: f64,
    ranges: f64,
}

/// Runs thread `thread`'s part of a pass. Pass 1 prepares the transfers of a contiguous share of points and the x range
/// of their stencils; pass 2 deposits every point, in point order, onto the nodes of the thread's slab and sorts the
/// slab's list; pass 3 gathers the trial points of a share; pass 4 zeroes the slab's nodes and deposits every volume-averaged
/// point's Jacobian onto them, in point order; pass 5 finishes the trial points of a share. A node sums its shares in point order and every point's
/// work reads only its own row and the grid, so any thread count gives the same bits. Writes the share's first failing
/// point and its status, or the share's end and 0.
#[unsafe(no_mangle)]
unsafe extern "C" fn mpm_part(job: *const Job, thread: usize, threads: usize) {
    let job = unsafe { &*job };
    if threads == 0 || thread >= threads {
        return;
    }
    let count = job.count as usize;
    let begin = count * thread / threads;
    let end = count * (thread + 1) / threads;
    let points = unsafe { core::slice::from_raw_parts(job.points as usize as *const Point, count) };
    let materials = unsafe {
        core::slice::from_raw_parts(job.models as usize as *const Material, job.model_count as usize)
    };
    let control = unsafe { &*(job.control as usize as *const Control) };
    let status = unsafe { core::slice::from_raw_parts_mut(job.status as usize as *mut f64, 2 * threads) };
    let dt = job.dt;
    let mut failed = (end, 0);
    match valid_step(control, dt) {
        None => failed = (begin, NONFINITE),
        Some(factor) if job.pass == 1.0 => {
            let driven = job.driven != 0.0;
            let kicks = unsafe {
                core::slice::from_raw_parts(job.kicks as usize as *const V, if driven { count } else { 0 })
            };
            let prepared = unsafe {
                core::slice::from_raw_parts_mut(job.prepared as usize as *mut f64, count * PREPARED)
            };
            let ranges = unsafe { core::slice::from_raw_parts_mut(job.ranges as usize as *mut f64, 2 * threads) };
            let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
            for i in begin..end {
                let point = at(points, i);
                if valid_position(point.position, control.spacing) {
                    let first = grid::base(point.position[0], control.spacing) as f64;
                    low = low.min(first);
                    high = high.max(first + 2.0);
                }
                let velocity = add(point.velocity, kicks.get(i).copied().unwrap_or(ZERO));
                let result = point.material(materials).and_then(|material| {
                    point_transfer(point, velocity, material, control, dt, factor)
                });
                match result {
                    Ok((transfer, momentum)) => {
                        let row = prepared
                            .get_mut(i * PREPARED..(i + 1) * PREPARED)
                            .unwrap_or_else(|| unreachable());
                        row[..3].copy_from_slice(&momentum);
                        for c in 0..3 {
                            row[3 + 3 * c..6 + 3 * c].copy_from_slice(&transfer[c]);
                        }
                    }
                    Err(code) => {
                        failed = (i, code);
                        break;
                    }
                }
            }
            *at_mut(ranges, 2 * thread) = low;
            *at_mut(ranges, 2 * thread + 1) = high;
        }
        Some(_) if job.pass == 2.0 => {
            let slots = job.slots as usize;
            let length = grid::part_len(slots, threads);
            let start = thread * length;
            let nodes = unsafe {
                core::slice::from_raw_parts_mut((job.nodes as usize as *mut Node).add(start), length)
            };
            let active = unsafe {
                core::slice::from_raw_parts_mut(
                    (job.active as usize as *mut u32).add(thread * (length / 2)),
                    length / 2,
                )
            };
            let bounds = unsafe { core::slice::from_raw_parts(job.bounds as usize as *const i32, threads - 1) };
            let prepared = unsafe {
                core::slice::from_raw_parts(job.prepared as usize as *const f64, count * PREPARED)
            };
            let low = if thread == 0 { i32::MIN } else { *at(bounds, thread - 1) };
            let high = if thread + 1 == threads { i32::MAX } else { *at(bounds, thread) - 1 };
            let mut used = 0;
            failed = (count, 0);
            for (i, (point, row)) in points.iter().zip(prepared.chunks_exact(PREPARED)).enumerate() {
                let first = grid::base(point.position[0], control.spacing);
                if first > high || first.saturating_add(2) < low {
                    continue;
                }
                let momentum = [row[0], row[1], row[2]];
                let transfer = [[row[3], row[4], row[5]], [row[6], row[7], row[8]], [row[9], row[10], row[11]]];
                let result = deposit_point(
                    point.position,
                    point.mass,
                    transfer,
                    momentum,
                    control.spacing,
                    |coord, mass, momentum| {
                        if coord[0] < low || coord[0] > high {
                            return 0;
                        }
                        grid::deposit(nodes, start, active, &mut used, coord, mass, momentum)
                    },
                );
                if let Err(code) = result {
                    for &index in used_prefix(active, used) {
                        at_mut(nodes, index as usize - start).mass = 0.0;
                    }
                    used = 0;
                    failed = (i, code);
                    break;
                }
            }
            grid::sort(nodes, start, active.get_mut(..used).unwrap_or_else(|| unreachable()));
            let counts = unsafe { core::slice::from_raw_parts_mut(job.counts as usize as *mut f64, threads) };
            *at_mut(counts, thread) = used as f64;
        }
        Some(_) if job.pass == 4.0 => {
            let slots = job.slots as usize;
            let length = grid::part_len(slots, threads);
            let start = thread * length;
            let nodes = unsafe {
                core::slice::from_raw_parts_mut((job.nodes as usize as *mut Node).add(start), length)
            };
            let bounds = unsafe { core::slice::from_raw_parts(job.bounds as usize as *const i32, threads - 1) };
            let counts = unsafe { core::slice::from_raw_parts(job.counts as usize as *const f64, threads) };
            let next = unsafe { core::slice::from_raw_parts(job.next as usize as *const Point, count) };
            // After the compaction the slabs' node lists lie one after another: this slab's starts after the earlier ones.
            let first: usize = counts.iter().take(thread).map(|&c| c as usize).sum();
            let mine = unsafe {
                core::slice::from_raw_parts((job.active as usize as *const u32).add(first), *at(counts, thread) as usize)
            };
            for &index in mine {
                at_mut(nodes, index as usize - start).momentum = ZERO;
            }
            let low = if thread == 0 { i32::MIN } else { *at(bounds, thread - 1) };
            let high = if thread + 1 == threads { i32::MAX } else { *at(bounds, thread) - 1 };
            failed = (count, 0);
            for (i, (point, trial)) in points.iter().zip(next.iter()).enumerate() {
                let first = grid::base(point.position[0], control.spacing);
                if first > high || first.saturating_add(2) < low {
                    continue;
                }
                let result = point.material(materials).and_then(|material| {
                    if !averages_volume(material) {
                        return Ok(());
                    }
                    deposit_volume(point, trial, control.spacing, dt, |coord, moment, volume| {
                        if coord[0] < low || coord[0] > high {
                            return 0;
                        }
                        grid::add_volume(nodes, coord, moment, volume)
                    })
                });
                if let Err(code) = result {
                    failed = (i, code);
                    break;
                }
            }
        }
        Some(factor) => {
            let nodes = unsafe {
                core::slice::from_raw_parts(job.nodes as usize as *const Node, job.slots as usize)
            };
            let bounds = unsafe { core::slice::from_raw_parts(job.bounds as usize as *const i32, threads - 1) };
            let next = unsafe { core::slice::from_raw_parts_mut(job.next as usize as *mut Point, count) };
            for i in begin..end {
                let result = if job.pass == 5.0 {
                    finish_point(at(points, i), at(next, i), nodes, bounds, materials, control, dt)
                } else {
                    gather_trial(at(points, i), nodes, bounds, control, dt, factor)
                };
                match result {
                    Ok(updated) => *at_mut(next, i) = updated,
                    Err(code) => {
                        failed = (i, code);
                        break;
                    }
                }
            }
        }
    }
    let slot = status.get_mut(2 * thread..2 * thread + 2).unwrap_or_else(|| unreachable());
    slot[0] = failed.0 as f64;
    slot[1] = failed.1 as f64;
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
        let mut active = [0; 256];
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
            let mut active = [0; 32];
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
                    core::ptr::null(),
                    0,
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

    #[test]
    fn clay_takes_the_grid_average_of_the_step_volume_change_and_sand_keeps_its_own() {
        // Clay (KB-EARTH01-FOOTING): a step's volume change is the volume-weighted grid average of the points' own,
        // so a constant-volume clay does not lock on the grid. Sand keeps its own. v_x = 0.6 x^2 varies the divergence.
        let clay = Material { clay: 1.0, strength: 1.0e12, tension: f64::INFINITY, ..SAND };
        let mut points = Vec::new();
        for k in 0..4 {
            for j in 0..4 {
                for i in 0..4 {
                    let position = [0.5 * i as f64 - 0.7, 0.5 * j as f64 - 0.7, 0.5 * k as f64 - 0.7];
                    points.push(Point { position, velocity: [0.6 * position[0] * position[0], 0.0, 0.0], ..POINT });
                }
            }
        }
        for (material, averaged) in [(clay, true), (SAND, false)] {
            let mut nodes = vec![Node::EMPTY; 1024];
            let mut active = [0; 512];
            let used = unsafe {
                mpm_scatter(
                    points.as_ptr(), points.len(), &material, 1, nodes.as_mut_ptr(), nodes.len(),
                    active.as_mut_ptr(), &CONTROL, DT, &ZERO, 0,
                )
            };
            assert!(used > 0);
            let planes = vec![Plane { normal: ZERO, offset: 0.0 }; used as usize];
            let mut trial = points.clone();
            let moved = unsafe {
                mpm_move(
                    points.as_ptr(), trial.as_mut_ptr(), points.len(), &material, 1, nodes.as_mut_ptr(),
                    nodes.len(), active.as_ptr(), used as usize, planes.as_ptr(), &CONTROL, DT,
                    core::ptr::null(), 0, core::ptr::null_mut(), core::ptr::null(), 0,
                )
            };
            assert_eq!(moved, 0);
            let own: Vec<f64> = trial.iter().map(|t| step_jacobian(t, DT)).collect();
            let mut sums = std::collections::HashMap::<[i32; 3], (f64, f64)>::new();
            for (point, &jacobian) in points.iter().zip(&own) {
                grid::stencil(point.position, CONTROL.spacing, |coord, weight, _| {
                    let entry = sums.entry(coord).or_insert((0.0, 0.0));
                    entry.0 += weight * point.volume() * jacobian;
                    entry.1 += weight * point.volume();
                });
            }
            let mut spread = 0.0_f64;
            for ((point, finished), &jacobian) in points.iter().zip(&trial).zip(&own) {
                let (mut sum, mut weights) = (0.0, 0.0);
                grid::stencil(point.position, CONTROL.spacing, |coord, weight, _| {
                    let (moment, volume) = sums[&coord];
                    sum += weight * moment / volume;
                    weights += weight;
                });
                let average = sum / weights;
                spread = spread.max((average - jacobian).abs());
                let change = finished.volume() / point.volume();
                let expected = if averaged { average } else { jacobian };
                assert!((change - expected).abs() < 1e-12, "{change} against {expected}");
            }
            assert!(spread > 1e-4, "the field must vary for the test to tell the two apart: {spread}");
        }
    }
}
