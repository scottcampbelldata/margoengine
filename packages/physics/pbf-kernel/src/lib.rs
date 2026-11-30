#![no_std]
#![cfg(target_arch = "wasm32")]

#[cfg(feature = "dfsph")]
mod dfsph;
mod grid;
mod vector;
#[cfg(feature = "pbf")]
mod walls;

#[cfg(feature = "pbf")]
use grid::Bucket;
use grid::Grid;
use vector::{Vec3, ZERO, cross, norm2, rotate, scale, sqrt, sub};

#[cfg(feature = "pbf")]
use vector::{add, dot, length};

#[cfg(feature = "pbf")]
const POLY6: f64 = 315.0 / (64.0 * core::f64::consts::PI);
#[cfg(feature = "pbf")]
const SPIKY: f64 = -45.0 / core::f64::consts::PI;

#[panic_handler]
fn abort(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

// A checked access traps on a malformed native buffer without linking panic-location data into the shared arena.
#[inline]
fn item<T>(rows: &[T], index: usize) -> &T {
    match rows.get(index) {
        Some(row) => row,
        None => core::arch::wasm32::unreachable(),
    }
}

#[inline]
fn item_mut<T>(rows: &mut [T], index: usize) -> &mut T {
    match rows.get_mut(index) {
        Some(row) => row,
        None => core::arch::wasm32::unreachable(),
    }
}

#[repr(C)]
pub struct Particle {
    position: Vec3,
    velocity: Vec3,
    density: f64,
    mass: f64,
}

#[repr(C)]
pub struct Work {
    previous: Vec3,
    correction: Vec3,
    curl: Vec3,
    smoothing: Vec3,
    lambda: f64,
    contact: Vec3,
    contact_solid: f64,
}

#[repr(C)]
pub struct Boundary {
    position: Vec3,
    volume: f64,
    shape: f64,
}

#[repr(C)]
pub struct Solid {
    position: Vec3,
    rotation: [f64; 4],
    half: Vec3,
    linear: Vec3,
    angular: Vec3,
    centre: Vec3,
    body: f64,
    active: f64,
}

#[repr(C)]
pub struct Settings {
    gravity: Vec3,
    lower: Vec3,
    upper: Vec3,
    support: f64,
    rest: f64,
    radius: f64,
    relaxation: f64,
    tensile: f64,
    tensile_distance: f64,
    viscosity: f64,
    confinement: f64,
    friction: f64,
    iterations: f64,
    tolerance: f64,
    walls: f64,
    cohesive: f64,
}

type Reaction = [f64; 6];

#[inline]
#[cfg(feature = "pbf")]
fn kernel(distance2: f64) -> f64 {
    let remainder = (1.0 - distance2).max(0.0);
    POLY6 * remainder * remainder * remainder
}

#[inline]
#[cfg(feature = "pbf")]
fn gradient(offset: Vec3, distance2: f64, i: usize, j: usize) -> Vec3 {
    if distance2 >= 1.0 {
        return ZERO;
    }
    if distance2 == 0.0 {
        // Antisymmetric choice at the undefined direction of a coincident particle pair.
        let axis = (i ^ j) % 3;
        let mut direction = ZERO;
        direction[axis] = if i > j { SPIKY } else { -SPIKY };
        return direction;
    }
    let distance = sqrt(distance2);
    let remainder = 1.0 - distance;
    scale(offset, SPIKY * remainder * remainder / distance)
}

fn record_impulse(out: &mut [Reaction], object: &Solid, point: Vec3, impulse: Vec3) {
    if object.body < 0.0 {
        return;
    }
    let torque = cross(sub(point, object.centre), impulse);
    let row = item_mut(out, object.body as usize);
    for axis in 0..3 {
        row[axis] += impulse[axis];
        row[axis + 3] += torque[axis];
    }
}

fn clip_solid(object: &Solid, p: Vec3, radius: f64) -> Option<(Vec3, f64)> {
    if object.active == 0.0 {
        return None;
    }
    let p = rotate(sub(p, object.position), object.rotation, true);
    if object.active >= 2.0 {
        let segment = object.half[1];
        let axis = [0.0, p[1].max(-segment).min(segment), 0.0];
        let offset = sub(p, axis);
        let reach = object.half[0] + radius;
        let d2 = norm2(offset);
        if d2 >= reach * reach {
            return None;
        }
        let distance = sqrt(d2);
        let normal = if distance > 0.0 {
            scale(offset, 1.0 / distance)
        } else {
            [1.0, 0.0, 0.0]
        };
        return Some((rotate(normal, object.rotation, false), reach - distance));
    }
    let closest = [
        p[0].max(-object.half[0]).min(object.half[0]),
        p[1].max(-object.half[1]).min(object.half[1]),
        p[2].max(-object.half[2]).min(object.half[2]),
    ];
    let difference = sub(p, closest);
    let d2 = norm2(difference);
    if d2 >= radius * radius {
        return None;
    }
    let (normal, push) = if d2 > 0.0 {
        let d = sqrt(d2);
        (scale(difference, 1.0 / d), radius - d)
    } else {
        let gap = [
            object.half[0] - p[0].abs(),
            object.half[1] - p[1].abs(),
            object.half[2] - p[2].abs(),
        ];
        let mut axis = if gap[1] < gap[0] { 1 } else { 0 };
        if gap[2] < gap[axis] {
            axis = 2;
        }
        let mut n = ZERO;
        n[axis] = if p[axis] < 0.0 { -1.0 } else { 1.0 };
        (n, radius + gap[axis])
    };
    Some((rotate(normal, object.rotation, false), push))
}

/// Moves a point inside the closed faces' contact margin, with no velocity or reaction.
#[cfg(feature = "pbf")]
fn hold_inside(settings: &Settings, point: &mut Vec3) {
    let walls = settings.walls as u32;
    for axis in 0..3 {
        if (walls & (1 << (2 * axis))) != 0 {
            point[axis] = point[axis].max(settings.lower[axis] + settings.radius);
        }
        if (walls & (1 << (2 * axis + 1))) != 0 {
            point[axis] = point[axis].min(settings.upper[axis] - settings.radius);
        }
    }
}

#[cfg(feature = "pbf")]
fn contacts(
    settings: &Settings,
    point: &mut Particle,
    work: &mut Work,
    shapes: &[Solid],
    reactions: &mut [Reaction],
    dt: f64,
) {
    let walls = settings.walls as u32;
    for axis in 0..3 {
        let low = settings.lower[axis] + settings.radius;
        let high = settings.upper[axis] - settings.radius;
        let q = point.position[axis];
        if (walls & (1 << (2 * axis))) != 0 && q < low {
            point.position[axis] = low;
            work.contact = ZERO;
            work.contact[axis] = 1.0;
            work.contact_solid = -1.0;
        }
        if (walls & (1 << (2 * axis + 1))) != 0 && q > high {
            point.position[axis] = high;
            work.contact = ZERO;
            work.contact[axis] = -1.0;
            work.contact_solid = -1.0;
        }
    }
    for (index, object) in shapes.iter().enumerate() {
        if let Some((normal, displacement)) = clip_solid(object, point.position, settings.radius) {
            let delta = scale(normal, displacement);
            point.position = add(point.position, delta);
            let contact = sub(point.position, scale(normal, settings.radius));
            record_impulse(reactions, object, contact, scale(delta, -point.mass / dt));
            work.contact = normal;
            work.contact_solid = index as f64;
        }
    }
}

fn rebuild(grid: &mut Grid<'_>, points: &[Particle], boundary: &[Boundary]) {
    grid.clear();
    for (i, point) in points.iter().enumerate() {
        grid.insert(point.position, i);
    }
    for (i, sample) in boundary.iter().enumerate() {
        if sample.volume > 0.0 {
            grid.insert(sample.position, points.len() + i);
        }
    }
}

#[cfg(feature = "pbf")]
fn estimate_density(
    points: &mut [Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    grid: &Grid<'_>,
    settings: &Settings,
    volume_scale: f64,
    evaluations: &mut f64,
) -> f64 {
    let mut maximum: f64 = 0.0;
    for i in 0..points.len() {
        let centre = item(points, i).position;
        let mut density = 0.0;
        let mut fluid_weight = 0.0;
        let mut gradient_sum = ZERO;
        let mut neighbours = 0.0;
        grid.nearby(centre, |j| {
            let (p, weight) = if j < points.len() {
                (
                    item(points, j).position,
                    item(points, j).mass * volume_scale,
                )
            } else {
                let sample = item(boundary, j - points.len());
                (sample.position, sample.volume)
            };
            let offset = scale(sub(centre, p), 1.0 / settings.support);
            let d2 = norm2(offset);
            *evaluations += 1.0;
            let kernel_weight = weight * kernel(d2);
            density += kernel_weight;
            if i != j && d2 < 1.0 {
                let g = scale(gradient(offset, d2, i, j), weight);
                gradient_sum = add(gradient_sum, g);
                if j < points.len() {
                    neighbours += norm2(g);
                    fluid_weight += kernel_weight;
                }
            }
        });
        // The closed faces add the density of the solid past them (Harada et al. 2007) and pull toward themselves.
        let (wall, slope) = walls::density(
            centre,
            settings.lower,
            settings.upper,
            settings.support,
            settings.walls as u32,
        );
        density += wall;
        gradient_sum = add(gradient_sum, slope);
        let compression = density - 1.0;
        maximum = maximum.max(compression);
        // Kernel deficiency in an open interface is not negative pressure. The cohesive preview
        // option keeps the signed PBF constraint up to the deficit of a planar half-space.
        let limit = if settings.cohesive == 0.0 { 0.0 } else { -0.5 };
        let state = item_mut(work, i);
        state.lambda =
            -compression.max(limit) / (norm2(gradient_sum) + neighbours + settings.relaxation);
        // The smoothing pass borrows this workspace entry for its fluid-only row sum.
        state.smoothing[0] = fluid_weight;
        item_mut(points, i).density = density * settings.rest;
    }
    maximum
}

/// Neighbours a constraint keeps for its scatter; a denser cluster walks the grid a second time.
#[cfg(feature = "pbf")]
const LISTED: usize = 192;

/// Sorts `order` bottom to top along gravity (index breaks ties), so one Gauss-Seidel sweep carries a column's
/// load from its floor up within the sweep, as shock propagation does for stacks (Guendelman, Bridson and Fedkiw
/// 2003). Heapsort: in place, no allocation and the same permutation from any start.
#[cfg(feature = "pbf")]
fn order_along_gravity(order: &mut [u32], points: &[Particle], gravity: Vec3) {
    let n = order.len();
    for (k, slot) in order.iter_mut().enumerate() {
        *slot = k as u32;
    }
    let height = |k: u32| -dot(item(points, k as usize).position, gravity);
    let below = |a: u32, b: u32| {
        let (ha, hb) = (height(a), height(b));
        ha < hb || (ha == hb && a < b)
    };
    let sift = |order: &mut [u32], mut root: usize, end: usize| {
        loop {
            let mut child = 2 * root + 1;
            if child >= end {
                return;
            }
            if child + 1 < end && below(*item(order, child), *item(order, child + 1)) {
                child += 1;
            }
            if !below(*item(order, root), *item(order, child)) {
                return;
            }
            order.swap(root, child);
            root = child;
        }
    };
    for root in (0..n / 2).rev() {
        sift(order, root, n);
    }
    for end in (1..n).rev() {
        order.swap(0, end);
        sift(order, 0, end);
    }
}

/// One Gauss-Seidel sweep of the density constraints (Macklin and Müller 2013, equations 1 to 12, solved per
/// constraint as in position-based dynamics): each compressed particle's constraint is projected alone and moves
/// it and its neighbours at once, so the next constraint sees the moved positions. The pair moves are equal and
/// opposite, so each projection keeps momentum, and a projected constraint cannot overshoot the way a Jacobi sum
/// of every neighbour's full correction does. Returns the largest compression met.
#[cfg(feature = "pbf")]
fn sweep(
    points: &mut [Particle],
    work: &mut [Work],
    order: &[u32],
    boundary: &[Boundary],
    shapes: &[Solid],
    grid: &Grid<'_>,
    settings: &Settings,
    volume_scale: f64,
    dt: f64,
    reactions: &mut [Reaction],
    evaluations: &mut f64,
) -> f64 {
    let n = points.len();
    let tensile_reference = kernel(settings.tensile_distance * settings.tensile_distance);
    // The position coefficient is specified at 60 Hz. A constant acceleration
    // produces a displacement proportional to the square of the step.
    let reference_steps = dt * 60.0;
    // Each endpoint's constraint applies half of the pair's artificial pressure.
    let tensile = 0.5 * settings.tensile * reference_steps * reference_steps;
    let limit = if settings.cohesive == 0.0 { 0.0 } else { -0.5 };
    // The early-exit tolerance leaves a constraint alone below it, when no artificial pressure needs the pass.
    let skip = if tensile == 0.0 { settings.tolerance } else { 0.0 };
    let mut listed = [0u32; LISTED];
    let mut maximum: f64 = 0.0;
    for &next in order {
        let i = next as usize;
        let centre = item(points, i).position;
        let mut density = 0.0;
        let mut fluid = ZERO;
        let mut solid = ZERO;
        let mut neighbours = 0.0;
        let mut count = 0;
        grid.nearby(centre, |j| {
            let (p, weight) = if j < n {
                (item(points, j).position, item(points, j).mass * volume_scale)
            } else {
                let sample = item(boundary, j - n);
                (sample.position, sample.volume)
            };
            let offset = scale(sub(centre, p), 1.0 / settings.support);
            let d2 = norm2(offset);
            *evaluations += 1.0;
            density += weight * kernel(d2);
            if i == j || d2 >= 1.0 {
                return;
            }
            let g = scale(gradient(offset, d2, i, j), weight);
            if j < n {
                fluid = add(fluid, g);
                neighbours += norm2(g);
                if count < LISTED {
                    *item_mut(&mut listed, count) = j as u32;
                }
                count += 1;
            } else {
                solid = add(solid, g);
            }
        });
        let (wall, slope) = walls::density(
            centre,
            settings.lower,
            settings.upper,
            settings.support,
            settings.walls as u32,
        );
        let compression = density + wall - 1.0;
        maximum = maximum.max(compression);
        // Kernel deficiency in an open interface is not negative pressure (see estimate_density).
        let c = compression.max(limit);
        if c <= skip && settings.cohesive == 0.0 {
            item_mut(work, i).lambda = 0.0;
            continue;
        }
        let total = add(add(fluid, solid), slope);
        let lambda = -c / (norm2(total) + neighbours + settings.relaxation);
        item_mut(work, i).lambda = lambda;
        // Solids never pull (the min), and a closed face cannot move, so its share moves this particle alone.
        let own = scale(
            add(scale(add(fluid, slope), lambda), scale(solid, lambda.min(0.0))),
            settings.support,
        );
        item_mut(points, i).position = add(centre, own);
        let mass = item(points, i).mass;
        let mut scatter = |j: usize| {
            let (p, weight) = if j < n {
                (item(points, j).position, item(points, j).mass * volume_scale)
            } else {
                let sample = item(boundary, j - n);
                (sample.position, sample.volume)
            };
            let offset = scale(sub(centre, p), 1.0 / settings.support);
            let d2 = norm2(offset);
            *evaluations += 1.0;
            if i == j || d2 >= 1.0 {
                return;
            }
            let g = gradient(offset, d2, i, j);
            if j >= n {
                // The solid's share of this particle's move is its reaction.
                let sample = item(boundary, j - n);
                let share = scale(g, settings.support * weight * lambda.min(0.0));
                record_impulse(
                    reactions,
                    item(shapes, sample.shape as usize),
                    sample.position,
                    scale(share, -mass / dt),
                );
                return;
            }
            let mut coefficient = lambda;
            if tensile != 0.0 {
                // Artificial pressure (Macklin and Müller 2013, equation 13) as an equal and opposite pair push.
                let ratio = kernel(d2) / tensile_reference;
                let square = ratio * ratio;
                let push = scale(g, -settings.support * weight * tensile * square * square);
                let row = item_mut(points, i);
                row.position = add(row.position, push);
                coefficient -= tensile * square * square;
            }
            let row = item_mut(points, j);
            row.position = sub(row.position, scale(g, settings.support * weight * coefficient));
            // A moved neighbour meets the faces and solids at once, so the next constraint sees it held there.
            contacts(settings, item_mut(points, j), item_mut(work, j), shapes, reactions, dt);
        };
        if count <= LISTED {
            for k in 0..count {
                scatter(*item(&listed, k) as usize);
            }
            if !shapes.is_empty() {
                grid.nearby(centre, |j| {
                    if j >= n {
                        scatter(j);
                    }
                });
            }
        } else {
            grid.nearby(centre, scatter);
        }
        contacts(settings, item_mut(points, i), item_mut(work, i), shapes, reactions, dt);
    }
    maximum
}

#[cfg(feature = "pbf")]
fn recover_velocity(
    points: &mut [Particle],
    work: &[Work],
    shapes: &[Solid],
    reactions: &mut [Reaction],
    settings: &Settings,
    dt: f64,
) {
    for (p, w) in points.iter_mut().zip(work) {
        p.velocity = scale(sub(p.position, w.previous), 1.0 / dt);
        if norm2(w.contact) == 0.0 {
            continue;
        }
        let surface = sub(p.position, scale(w.contact, settings.radius));
        let object = if w.contact_solid < 0.0 {
            None
        } else {
            Some(item(shapes, w.contact_solid as usize))
        };
        let target = object.map_or(ZERO, |b| {
            add(b.linear, cross(b.angular, sub(surface, b.centre)))
        });
        let relative = sub(p.velocity, target);
        let into = dot(relative, w.contact);
        let tangent = sub(relative, scale(w.contact, into));
        let delta = add(
            scale(w.contact, -into.min(0.0)),
            scale(tangent, -settings.friction),
        );
        p.velocity = add(p.velocity, delta);
        if let Some(body) = object {
            record_impulse(reactions, body, surface, scale(delta, -p.mass));
        }
    }
}

#[cfg(feature = "pbf")]
fn smooth(
    points: &mut [Particle],
    work: &mut [Work],
    grid: &Grid<'_>,
    settings: &Settings,
    volume_scale: f64,
    dt: f64,
    evaluations: &mut f64,
) {
    if settings.viscosity == 0.0 && settings.confinement == 0.0 {
        return;
    }
    for i in 0..points.len() {
        let p = item(points, i);
        let local_weight = item(work, i).smoothing[0].max(1.0);
        let mut difference = ZERO;
        let mut omega = ZERO;
        grid.nearby(p.position, |j| {
            if i == j || j >= points.len() {
                return;
            }
            let q = item(points, j);
            let offset = scale(sub(p.position, q.position), 1.0 / settings.support);
            let d2 = norm2(offset);
            let dv = sub(q.velocity, p.velocity);
            let volume = q.mass * volume_scale;
            *evaluations += 1.0;
            // Symmetric row normalization keeps the mass-weighted edge impulses reciprocal.
            // Each outgoing row sum is at most one, so smoothing is a convex velocity average.
            let denominator = local_weight.max(item(work, j).smoothing[0]);
            difference = add(difference, scale(dv, volume * kernel(d2) / denominator));
            if settings.confinement > 0.0 && d2 < 1.0 {
                omega = add(
                    omega,
                    scale(
                        cross(gradient(offset, d2, i, j), dv),
                        volume / settings.support,
                    ),
                );
            }
        });
        let row = item_mut(work, i);
        row.correction = scale(difference, settings.viscosity);
        row.curl = omega;
    }
    if settings.confinement == 0.0 {
        for (p, w) in points.iter_mut().zip(work) {
            p.velocity = add(p.velocity, w.correction);
        }
        return;
    }

    let mut mass = 0.0;
    let mut net = ZERO;
    let mut energy_before = 0.0;
    let mut energy_smoothed = 0.0;
    for i in 0..points.len() {
        let p = item(points, i);
        let mut direction = ZERO;
        if settings.confinement > 0.0 {
            let magnitude = sqrt(norm2(item(work, i).curl));
            grid.nearby(p.position, |j| {
                if i == j || j >= points.len() {
                    return;
                }
                let offset = scale(
                    sub(p.position, item(points, j).position),
                    1.0 / settings.support,
                );
                let d2 = norm2(offset);
                *evaluations += 1.0;
                if d2 < 1.0 {
                    let difference = sqrt(norm2(item(work, j).curl)) - magnitude;
                    direction = add(
                        direction,
                        scale(
                            gradient(offset, d2, i, j),
                            difference * item(points, j).mass * volume_scale,
                        ),
                    );
                }
            });
        }
        let d2 = norm2(direction);
        let confinement = if d2 > 0.0 {
            scale(
                cross(direction, item(work, i).curl),
                dt * settings.confinement / sqrt(d2),
            )
        } else {
            ZERO
        };
        let velocity = add(p.velocity, item(work, i).correction);
        item_mut(work, i).smoothing = velocity;
        item_mut(work, i).correction = confinement;
        energy_before += p.mass * norm2(p.velocity);
        energy_smoothed += p.mass * norm2(velocity);
        mass += p.mass;
        net = add(net, scale(confinement, p.mass));
    }
    // Confinement may restore energy dissipated by smoothing but cannot create surplus energy.
    let mean = scale(net, 1.0 / mass);
    let mut linear = 0.0;
    let mut quadratic = 0.0;
    for (p, w) in points.iter().zip(work.iter_mut()) {
        w.correction = sub(w.correction, mean);
        linear += 2.0 * p.mass * dot(w.smoothing, w.correction);
        quadratic += p.mass * norm2(w.correction);
    }
    let room = (energy_before - energy_smoothed).max(0.0);
    let strength = if quadratic != 0.0 && linear + quadratic > room {
        let root = sqrt(linear * linear + 4.0 * quadratic * room);
        if linear > 0.0 {
            2.0 * room / (root + linear)
        } else {
            (root - linear) / (2.0 * quadratic)
        }
    } else {
        1.0
    };
    for (p, w) in points.iter_mut().zip(work) {
        p.velocity = add(w.smoothing, scale(w.correction, strength));
    }
}

/// All buffers are caller-owned world regions. Positions and velocities are SI, while density iteration is nondimensional.
#[cfg(feature = "pbf")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn solve_pbf(
    particle_ptr: *mut Particle,
    count: usize,
    work_ptr: *mut Work,
    bucket_ptr: *mut Bucket,
    buckets: usize,
    next_ptr: *mut u32,
    used_ptr: *mut u32,
    boundary_ptr: *const Boundary,
    boundary_count: usize,
    shapes_ptr: *const Solid,
    shape_count: usize,
    reaction_ptr: *mut Reaction,
    order_ptr: *mut u32,
    body_count: usize,
    settings: *const Settings,
    statistics: *mut [f64; 6],
    dt: f64,
) -> u32 {
    let (
        points,
        work,
        buckets,
        next,
        used,
        boundary,
        shapes,
        reactions,
        order,
        settings,
        statistics,
    ) = unsafe {
        (
            core::slice::from_raw_parts_mut(particle_ptr, count),
            core::slice::from_raw_parts_mut(work_ptr, count),
            core::slice::from_raw_parts_mut(bucket_ptr, buckets),
            core::slice::from_raw_parts_mut(next_ptr, count + boundary_count),
            core::slice::from_raw_parts_mut(used_ptr, count + boundary_count),
            core::slice::from_raw_parts(boundary_ptr, boundary_count),
            core::slice::from_raw_parts(shapes_ptr, shape_count),
            core::slice::from_raw_parts_mut(reaction_ptr, body_count),
            core::slice::from_raw_parts_mut(order_ptr, count),
            &*settings,
            &mut *statistics,
        )
    };
    reactions.fill([0.0; 6]);
    let mut velocity = 0.0_f64;
    for p in points.iter() {
        velocity = velocity.max(length(p.velocity));
    }
    for object in shapes.iter() {
        if object.active > 0.0 {
            let extent = if object.active >= 2.0 {
                object.half[0] + object.half[1]
            } else {
                length(object.half)
            };
            let speed = length(object.linear) + length(object.angular) * extent;
            velocity = velocity.max(speed);
        }
    }
    let speed = velocity + dt * length(settings.gravity);
    let requested = dt * speed / (0.4 * settings.support);
    if !requested.is_finite() || requested >= (usize::MAX - 1) as f64 {
        return 1;
    }
    // Small steps of one sweep each (Macklin et al. 2019): the load a step adds, g h², falls as the square of the
    // step while a sweep's work stays the same, so the residual left to turn into velocity is small.
    let substeps = (1 + requested as usize).max(settings.iterations as usize);
    let step = dt / substeps as f64;
    let volume_scale =
        1.0 / (settings.rest * settings.support * settings.support * settings.support);
    let mut grid = Grid::new(buckets, next, used, 1.0 / settings.support);
    let mut evaluations = 0.0;
    let mut rounds = 0.0;
    let compression;
    if dt == 0.0 {
        rebuild(&mut grid, points, boundary);
        statistics[4] = estimate_density(
            points,
            work,
            boundary,
            &grid,
            settings,
            volume_scale,
            &mut evaluations,
        );
        statistics[5] = velocity;
        grid.clear();
        return 0;
    }
    order_along_gravity(order, points, settings.gravity);
    for _ in 0..substeps {
        for (p, w) in points.iter_mut().zip(work.iter_mut()) {
            // Pre-stabilization (Macklin et al. 2014, section 4.4): a start inside a closed face's margin moves with
            // its predicted position, so the correction is not a velocity that grows as the step shrinks.
            hold_inside(settings, &mut p.position);
            w.previous = p.position;
            w.contact = ZERO;
            w.contact_solid = -1.0;
            p.velocity = add(p.velocity, scale(settings.gravity, step));
            p.position = add(p.position, scale(p.velocity, step));
            contacts(settings, p, w, shapes, reactions, step);
        }
        rebuild(&mut grid, points, boundary);
        sweep(
            points,
            work,
            order,
            boundary,
            shapes,
            &grid,
            settings,
            volume_scale,
            step,
            reactions,
            &mut evaluations,
        );
        for (p, w) in points.iter_mut().zip(work.iter_mut()) {
            contacts(settings, p, w, shapes, reactions, step);
        }
        rounds += 1.0;
        recover_velocity(points, work, shapes, reactions, settings, step);
    }
    // XSPH smoothing and confinement act once a world step on the settled positions.
    rebuild(&mut grid, points, boundary);
    compression = estimate_density(
        points,
        work,
        boundary,
        &grid,
        settings,
        volume_scale,
        &mut evaluations,
    );
    smooth(
        points,
        work,
        &grid,
        settings,
        volume_scale,
        dt,
        &mut evaluations,
    );
    statistics[1] = substeps as f64;
    statistics[2] = rounds;
    statistics[3] = evaluations;
    statistics[4] = compression;
    statistics[5] = points
        .iter()
        .fold(0.0_f64, |top, p| top.max(length(p.velocity)));
    grid.clear();
    0
}
