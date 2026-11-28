use crate::grid::{Bucket, Grid, visit_heads};
use crate::vector::{Vec3, ZERO, add, cross, dot, floor, length, norm2, scale, sqrt, sub};
use crate::{
    Boundary, Particle, Reaction, Solid, clip_solid, item, item_mut, rebuild, record_impulse,
};

const CUBIC: f64 = 8.0 / core::f64::consts::PI;

#[repr(C)]
pub struct Settings {
    gravity: Vec3,
    lower: Vec3,
    upper: Vec3,
    support: f64,
    rest: f64,
    radius: f64,
    spacing: f64,
    density_tolerance: f64,
    divergence_tolerance: f64,
    viscosity: f64,
    friction: f64,
    density_iterations: f64,
    divergence_iterations: f64,
    walls: f64,
    warm_start: f64,
    viscosity_iterations: f64,
    wall_pressure: f64,
    wall_lattice: f64,
    liquid_vapor: f64,
    solid_liquid: f64,
    solid_vapor: f64,
}

#[repr(C)]
pub struct Work {
    change: Vec3,
    inverse: f64,
    lambda: f64,
    multiplier: f64,
    saved_density: f64,
    saved_divergence: f64,
    error: f64,
    residual: Vec3,
    direction: Vec3,
    product: Vec3,
    rhs: Vec3,
    diagonal: Vec3,
    wall_gradient: Vec3,
    wall_drag: WallDrag,
    surface_slope: f64,
    solid_slope: f64,
    heads: [u32; 27],
    heads_padding: u32,
    pressure_first: u32,
    pressure_count: u32,
}

const _: () = assert!(core::mem::size_of::<Work>() == 50 * 8);

#[repr(C)]
pub struct PressurePair {
    gradient: Vec3,
    distance: f64,
    index: u32,
    padding: u32,
}

const _: () = assert!(core::mem::size_of::<PressurePair>() == 40);
const UNCACHED: u32 = u32::MAX;

#[repr(C)]
pub struct BodyMobility {
    inverse_mass: f64,
    inverse_inertia: [f64; 6],
    linear: Vec3,
    angular: Vec3,
}

const _: () = assert!(core::mem::size_of::<BodyMobility>() == 13 * 8);

impl BodyMobility {
    #[inline]
    fn response(&self, impulse: &Reaction) -> (Vec3, Vec3) {
        let [xx, xy, xz, yy, yz, zz] = self.inverse_inertia;
        let [x, y, z] = [impulse[3], impulse[4], impulse[5]];
        (
            scale([impulse[0], impulse[1], impulse[2]], self.inverse_mass),
            [
                xx * x + xy * y + xz * z,
                xy * x + yy * y + yz * z,
                xz * x + yz * y + zz * z,
            ],
        )
    }
}

#[inline]
fn cubic(q: f64) -> f64 {
    if q < 0.5 {
        CUBIC * (1.0 - 6.0 * q * q * (1.0 - q))
    } else {
        let k = (1.0 - q).max(0.0);
        2.0 * CUBIC * k * k * k
    }
}

#[inline]
fn gradient(r: Vec3, q: f64) -> Vec3 {
    let factor = if q < 0.5 {
        CUBIC * (18.0 * q - 12.0)
    } else {
        let k = 1.0 - q;
        -6.0 * CUBIC * k * k / q
    };
    scale(r, factor)
}

struct Neighborhood<'a> {
    points: &'a [Particle],
    boundary: &'a [Boundary],
    links: &'a [u32],
    inverse_support: f64,
    inverse_rest_volume: f64,
    boundary_volume_scale: f64,
}

impl Neighborhood<'_> {
    #[inline]
    fn around(
        &self,
        i: usize,
        position: Vec3,
        heads: &[u32; 27],
        mut use_neighbor: impl FnMut(usize, f64, Vec3, f64),
    ) {
        visit_heads(self.links, heads, |j| {
            if i == j {
                return;
            }
            let (neighbor, volume) = if j < self.points.len() {
                let p = item(self.points, j);
                (p.position, p.mass * self.inverse_rest_volume)
            } else {
                let b = item(self.boundary, j - self.points.len());
                (b.position, b.volume * self.boundary_volume_scale)
            };
            let r = scale(sub(position, neighbor), self.inverse_support);
            let q2 = norm2(r);
            if q2 < 1.0 {
                let q = sqrt(q2);
                use_neighbor(
                    j,
                    q,
                    scale(gradient(r, q), volume * self.inverse_support),
                    volume * cubic(q),
                );
            }
        });
    }
}

#[inline]
fn inverse_rest_volume(rest: f64, support: f64, inverse_support: f64) -> f64 {
    let inverse_cube = inverse_support * inverse_support * inverse_support;
    if inverse_cube.is_normal() {
        inverse_cube / rest
    } else {
        // The TypeScript entry validates this density-first product. The inverse
        // support cubed can overflow or lose precision even if the result fits.
        1.0 / (rest * support * support * support)
    }
}

#[inline]
fn neighborhood<'a>(
    points: &'a [Particle],
    boundary: &'a [Boundary],
    links: &'a [u32],
    settings: &Settings,
    support: f64,
) -> Neighborhood<'a> {
    let inverse_support = 1.0 / support;
    let scale = settings.support / support;
    Neighborhood {
        points,
        boundary,
        links,
        inverse_support,
        inverse_rest_volume: inverse_rest_volume(settings.rest, support, inverse_support),
        boundary_volume_scale: scale * scale * scale,
    }
}

#[inline]
fn visit(
    i: usize,
    points: &[Particle],
    boundary: &[Boundary],
    links: &[u32],
    settings: &Settings,
    work: &Work,
    cache: &[PressurePair],
    mut use_neighbor: impl FnMut(usize, f64, Vec3),
) {
    if work.pressure_count == UNCACHED {
        neighborhood(points, boundary, links, settings, settings.support).around(
            i,
            item(points, i).position,
            &work.heads,
            |j, q, grad, _| use_neighbor(j, q, grad),
        );
    } else {
        let start = work.pressure_first as usize;
        for row in start..start + work.pressure_count as usize {
            let p = item(cache, row);
            use_neighbor(p.index as usize, p.distance, p.gradient);
        }
    }
}
#[inline]
fn body_velocity(object: &Solid, at: Vec3) -> Vec3 {
    add(object.linear, cross(object.angular, sub(at, object.centre)))
}

#[inline]
fn predicted_body_velocity(object: &Solid, at: Vec3, mobility: &[BodyMobility]) -> Vec3 {
    let velocity = body_velocity(object, at);
    if object.body < 0.0 {
        return velocity;
    }
    let body = item(mobility, object.body as usize);
    add(
        velocity,
        add(body.linear, cross(body.angular, sub(at, object.centre))),
    )
}

#[inline]
fn half_space(q: f64) -> (f64, f64) {
    if q >= 1.0 {
        return (0.0, 0.0);
    }
    if q < 0.0 {
        let (volume, gradient) = half_space(-q);
        return (1.0 - volume, gradient);
    }
    if q >= 0.5 {
        let u = 1.0 - q;
        let u2 = u * u;
        let u4 = u2 * u2;
        return (
            32.0 * u4 * u * (0.05 - u / 30.0),
            -32.0 * u4 * (0.25 - 0.2 * u),
        );
    }
    let q2 = q * q;
    let q4 = q2 * q2;
    let q5 = q4 * q;
    let moment1 = 7.0 / 80.0 - (0.5 * q2 - 1.5 * q4 + 1.2 * q5);
    let moment2 = 1.0 / 32.0 - (q2 * q / 3.0 - 1.2 * q5 + q5 * q);
    (16.0 * (moment2 - q * moment1), -16.0 * moment1)
}

fn wall_terms(position: Vec3, settings: &Settings, support: f64) -> (f64, Vec3) {
    let mask = settings.walls as u32;
    let mut fluid = 1.0;
    let mut gradient = ZERO;
    for axis in 0..3 {
        let mut miss = 1.0;
        let mut slope = 0.0;
        if (mask & (1 << (2 * axis))) != 0 {
            let q = (position[axis] - settings.lower[axis]) / support;
            let (density, derivative) = half_space(q);
            miss -= density;
            slope += derivative;
        }
        if (mask & (1 << (2 * axis + 1))) != 0 {
            let q = (settings.upper[axis] - position[axis]) / support;
            let (density, derivative) = half_space(q);
            miss -= density;
            slope -= derivative;
        }
        // Opposite half-spaces are disjoint. At right-angle edges the product
        // removes shared kernel volume approximately, keeping the gradient consistent.
        gradient = scale(gradient, miss);
        gradient[axis] = fluid * slope / support;
        fluid *= miss;
    }
    (1.0 - fluid, gradient)
}

#[repr(C)]
struct WallDrag {
    diagonal: Vec3,
    cross: Vec3,
}

impl WallDrag {
    const ZERO: Self = Self {
        diagonal: ZERO,
        cross: ZERO,
    };

    #[inline]
    fn multiply(&self, v: Vec3) -> Vec3 {
        [
            self.diagonal[0] * v[0] + self.cross[0] * v[1] + self.cross[1] * v[2],
            self.cross[0] * v[0] + self.diagonal[1] * v[1] + self.cross[2] * v[2],
            self.cross[1] * v[0] + self.cross[2] * v[1] + self.diagonal[2] * v[2],
        ]
    }

    #[inline]
    fn add_sample(&mut self, normal: Vec3, scale: f64) {
        for axis in 0..3 {
            self.diagonal[axis] += scale * normal[axis] * normal[axis];
        }
        self.cross[0] += scale * normal[0] * normal[1];
        self.cross[1] += scale * normal[0] * normal[2];
        self.cross[2] += scale * normal[1] * normal[2];
    }
}

fn integrate_pair(f: impl Fn(f64) -> (f64, f64), lower: f64, upper: f64) -> (f64, f64) {
    let centre = 0.5 * (lower + upper);
    let radius = 0.5 * (upper - lower);
    let c = f(centre);
    let a0 = f(centre - radius * 0.538_469_310_105_683_1);
    let a1 = f(centre + radius * 0.538_469_310_105_683_1);
    let b0 = f(centre - radius * 0.906_179_845_938_664);
    let b1 = f(centre + radius * 0.906_179_845_938_664);
    let sum = |c, a0, a1, b0, b1| {
        radius
            * (0.568_888_888_888_888_9 * c
                + 0.478_628_670_499_366_5 * (a0 + a1)
                + 0.236_926_885_056_189_1 * (b0 + b1))
    };
    (
        sum(c.0, a0.0, a1.0, b0.0, b1.0),
        sum(c.1, a0.1, a1.1, b0.1, b1.1),
    )
}

fn half_space_drag(q: f64, support: f64) -> (f64, f64) {
    if q >= 1.0 {
        return (0.0, 0.0);
    }
    let q = q.max(0.0);
    let radial = |r: f64| {
        let x = q / r;
        let angle = (1.0 - x) / 3.0;
        let slope = if r < 0.5 {
            r * (12.0 - 18.0 * r)
        } else {
            6.0 * (1.0 - r) * (1.0 - r)
        };
        let size = 10.0 * core::f64::consts::PI * CUBIC * slope * r * r * r
            / ((r * r + 0.01) * support * support);
        // Angular moments of the wall-facing cone, per tangential direction
        // and in the face-normal direction, respectively.
        (
            size * angle * (1.0 - x) * (2.0 + x),
            size * 2.0 * angle * (1.0 + x + x * x),
        )
    };
    let (mut tangent, mut normal) = integrate_pair(radial, q.max(0.5), 1.0);
    if q < 0.5 {
        let (t, n) = integrate_pair(radial, q, 0.5);
        tangent += t;
        normal += n;
    }
    (tangent, normal)
}

fn continuum_drag(position: Vec3, settings: &Settings) -> WallDrag {
    let mut drag = WallDrag::ZERO;
    if settings.viscosity == 0.0 {
        return drag;
    }
    let h = settings.support;
    let mask = settings.walls as u32;
    for axis in 0..3 {
        for side in 0..2 {
            if (mask & (1 << (2 * axis + side))) == 0 {
                continue;
            }
            let distance = if side == 0 {
                position[axis] - settings.lower[axis]
            } else {
                settings.upper[axis] - position[axis]
            };
            let (tangent, normal) = half_space_drag(distance / h, h);
            drag.diagonal = add(drag.diagonal, [tangent; 3]);
            drag.diagonal[axis] += normal - tangent;
        }
    }
    drag
}

struct PlanarLattice {
    spacing: Vec3,
    cells: [i64; 3],
    volume: f64,
}

impl PlanarLattice {
    fn new(settings: &Settings) -> Option<Self> {
        if settings.wall_lattice == 0.0 || settings.walls == 0.0 {
            return None;
        }
        let span = sub(settings.upper, settings.lower);
        let dimensions = span.map(|width| floor(width / settings.spacing + 0.5).max(1.0));
        let spacing = [
            span[0] / dimensions[0],
            span[1] / dimensions[1],
            span[2] / dimensions[2],
        ];
        // The finite sum resolves the discrete exclusion correction for short
        // kernels. At larger support-to-spacing ratios use the continuous limit.
        if spacing.iter().any(|d| *d < 0.25 * settings.support)
            || dimensions.iter().any(|d| *d > 4_503_599_627_370_496.0)
        {
            return None;
        }
        let [dx, dy, dz] = spacing.map(|size| size / settings.support);
        Some(Self {
            spacing,
            cells: dimensions.map(|d| d as i64),
            volume: dx * dy * dz,
        })
    }

    fn at(&self, p: Vec3, settings: &Settings, evaluations: &mut f64) -> (f64, Vec3, WallDrag) {
        let mask = settings.walls as u32;
        let h = settings.support;
        let low_distance = sub(p, settings.lower);
        let high_distance = sub(settings.upper, p);
        let near = (0..3).any(|axis| {
            ((mask & (1 << (2 * axis))) != 0 && low_distance[axis] < h)
                || ((mask & (1 << (2 * axis + 1))) != 0 && high_distance[axis] < h)
        });
        if !near {
            return (0.0, ZERO, WallDrag::ZERO);
        }
        // A coordinate beyond the representable local lattice uses the continuous half-space.
        if low_distance
            .iter()
            .chain(high_distance.iter())
            .any(|d| !d.is_finite())
        {
            let (density, gradient) = wall_terms(p, settings, h);
            return (density, gradient, continuum_drag(p, settings));
        }
        let centre = [
            low_distance[0] / self.spacing[0],
            low_distance[1] / self.spacing[1],
            low_distance[2] / self.spacing[2],
        ];
        if centre.iter().any(|x| x.abs() > 4_503_599_627_370_496.0) {
            let (density, gradient) = wall_terms(p, settings, h);
            return (density, gradient, continuum_drag(p, settings));
        }
        let low = [0, 1, 2].map(|i| floor(centre[i] - h / self.spacing[i]) as i64);
        let high = [0, 1, 2].map(|i| floor(centre[i] + h / self.spacing[i]) as i64);
        let outside = |axis: usize, cell: i64| {
            (cell < 0 && (mask & (1 << (2 * axis))) != 0)
                || (cell >= self.cells[axis] && (mask & (1 << (2 * axis + 1))) != 0)
        };
        let inverse_h = 1.0 / h;
        let mut weight = 0.0;
        let mut derivative = ZERO;
        let mut drag = WallDrag::ZERO;
        for z in low[2]..=high[2] {
            for y in low[1]..=high[1] {
                let row = outside(2, z) || outside(1, y);
                for x in low[0]..=high[0] {
                    if row || outside(0, x) {
                        let r = [x, y, z].map(|cell| cell as f64 + 0.5);
                        let q = [0, 1, 2].map(|i| (centre[i] - r[i]) * self.spacing[i] * inverse_h);
                        let distance2 = norm2(q);
                        if distance2 < 1.0 {
                            *evaluations += 1.0;
                            let distance = sqrt(distance2);
                            weight += self.volume * cubic(distance);
                            let grad = scale(gradient(q, distance), self.volume * inverse_h);
                            derivative = add(derivative, grad);
                            if settings.viscosity > 0.0 && distance > 0.0 {
                                let strength =
                                    10.0 * distance * length(grad) * inverse_h / (distance2 + 0.01);
                                drag.add_sample(scale(q, 1.0 / distance), strength);
                            }
                        }
                    }
                }
            }
        }
        (weight, derivative, drag)
    }
}

fn prepare(
    points: &mut [Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    grid: &Grid<'_>,
    settings: &Settings,
    cache: &mut [PressurePair],
    evaluations: &mut f64,
    neighborhoods: &mut f64,
) -> usize {
    let mut cursor = 0;
    let inverse_h = 1.0 / settings.support;
    let mass_scale = inverse_rest_volume(settings.rest, settings.support, inverse_h);
    let lattice = PlanarLattice::new(settings);
    for i in 0..points.len() {
        let particle = item(points, i);
        let heads = grid.heads(particle.position);
        *neighborhoods += 1.0;
        let (wall_density, wall_gradient, wall_drag) = if settings.wall_pressure == 0.0 {
            (0.0, ZERO, WallDrag::ZERO)
        } else if let Some(samples) = &lattice {
            samples.at(particle.position, settings, evaluations)
        } else {
            let (density, gradient) = wall_terms(particle.position, settings, settings.support);
            (
                density,
                gradient,
                continuum_drag(particle.position, settings),
            )
        };
        let mut density = particle.mass * mass_scale * CUBIC + wall_density;
        let mut centre = wall_gradient;
        let mut diagonal = 0.0;
        let first = cursor;
        let mut complete = true;
        let neighbors = neighborhood(points, boundary, grid.links(), settings, settings.support);
        neighbors.around(i, particle.position, &heads, |j, distance, grad, weight| {
            *evaluations += 1.0;
            density += weight;
            centre = add(centre, grad);
            // Boundary particles have prescribed velocity during the liquid solve.
            if j < points.len() {
                diagonal += norm2(grad);
            }
            if let Some(slot) = cache.get_mut(cursor) {
                *slot = PressurePair {
                    gradient: grad,
                    distance,
                    index: j as u32,
                    padding: 0,
                };
                cursor += 1;
            } else {
                complete = false;
            }
        });
        let denominator = diagonal + norm2(centre);
        let w = item_mut(work, i);
        w.wall_gradient = wall_gradient;
        w.heads = heads;
        w.pressure_first = first as u32;
        w.pressure_count = if complete {
            (cursor - first) as u32
        } else {
            // A complete row can always use the normal grid. Roll back the
            // partial write to leave its slots available for later rows.
            cursor = first;
            UNCACHED
        };
        w.wall_drag = wall_drag;
        w.inverse = if denominator > 0.0 {
            1.0 / denominator
        } else {
            0.0
        };
        item_mut(points, i).density = density * settings.rest;
    }
    cursor
}

// A pressure pass reads the same particle and rigid states for every row. Only
// the row's error is written until all participants join and the caller reduces.
struct ResidualInputs<'a> {
    points: &'a [Particle],
    boundary: &'a [Boundary],
    shapes: &'a [Solid],
    cache: &'a [PressurePair],
    mobility: &'a [BodyMobility],
    settings: &'a Settings,
    links: &'a [u32],
    density: bool,
    dt: f64,
}

impl ResidualInputs<'_> {
    fn write_errors(&self, first: usize, work: &mut [Work]) -> u64 {
        let mut evaluations = 0;
        for (index, w) in work.iter_mut().enumerate() {
            let i = first + index;
            let p = item(self.points, i);
            let mut derivative = dot(p.velocity, w.wall_gradient);
            visit(
                i,
                self.points,
                self.boundary,
                self.links,
                self.settings,
                w,
                self.cache,
                |j, _, grad| {
                    evaluations += 1;
                    let velocity = if j < self.points.len() {
                        item(self.points, j).velocity
                    } else {
                        let b = item(self.boundary, j - self.points.len());
                        predicted_body_velocity(
                            item(self.shapes, b.shape as usize),
                            b.position,
                            self.mobility,
                        )
                    };
                    derivative += dot(sub(p.velocity, velocity), grad);
                },
            );
            // Bender and Koschier (2015), Eqs. (7–12). Both residuals are
            // normalized rates so the same pressure update can serve either.
            let bias = if self.density {
                (p.density / self.settings.rest - 1.0) / self.dt
            } else {
                0.0
            };
            w.error = bias + derivative;
        }
        evaluations
    }
}

#[repr(C)]
#[derive(Default)]
pub struct ResidualWork {
    calls: f64,
    rows: f64,
    neighbors: f64,
}

// At 2^53 the existing f64 statistics counter already stops changing on +1.
const EXACT_COUNT_LIMIT: f64 = 9_007_199_254_740_992.0;

impl ResidualWork {
    fn record(&mut self, rows: usize, neighbors: u64) {
        self.calls = (self.calls + 1.0).min(EXACT_COUNT_LIMIT);
        self.rows = (self.rows + rows as f64).min(EXACT_COUNT_LIMIT);
        self.neighbors = (self.neighbors + neighbors as f64).min(EXACT_COUNT_LIMIT);
    }
}

#[repr(C)]
pub struct PressureResidualJob {
    points: *const Particle,
    work: *mut Work,
    count: usize,
    boundary: *const Boundary,
    boundary_count: usize,
    shapes: *const Solid,
    shape_count: usize,
    cache: *const PressurePair,
    cache_count: usize,
    mobility: *const BodyMobility,
    mobility_count: usize,
    settings: *const Settings,
    links: *const u32,
    receipts: *mut ResidualWork,
    density: u32,
    participants: u32,
    dt: f64,
}

const _: () = assert!(core::mem::size_of::<PressureResidualJob>() == 72);
const _: () = assert!(core::mem::size_of::<ResidualWork>() == 24);

#[cfg(feature = "dfsph-threads")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn dfsph_join(job: *mut PressureResidualJob, phase: u32, participants: u32) -> u32;
}

// During the join the descriptor and its input views stay immutable; each
// participant owns only its disjoint Work range and its individual receipt.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn dfsph_thread_phase(
    job: &PressureResidualJob,
    phase: u32,
    participant: u32,
    participants: u32,
) -> u32 {
    if phase != 0
        || !matches!(participants, 1 | 2 | 4)
        || participant >= participants
        || job.participants != participants
        || job.receipts.is_null()
    {
        return 2;
    }
    let start = (job.count as u64 * participant as u64 / participants as u64) as usize;
    let end = (job.count as u64 * (participant as u64 + 1) / participants as u64) as usize;
    if start == end {
        return 0;
    }
    unsafe {
        let inputs = ResidualInputs {
            points: core::slice::from_raw_parts(job.points, job.count),
            boundary: core::slice::from_raw_parts(job.boundary, job.boundary_count),
            shapes: core::slice::from_raw_parts(job.shapes, job.shape_count),
            cache: core::slice::from_raw_parts(job.cache, job.cache_count),
            mobility: core::slice::from_raw_parts(job.mobility, job.mobility_count),
            settings: &*job.settings,
            links: core::slice::from_raw_parts(job.links, job.count + job.boundary_count),
            density: job.density != 0,
            dt: job.dt,
        };
        let work = core::slice::from_raw_parts_mut(job.work.add(start), end - start);
        let evaluated = inputs.write_errors(start, work);
        (*job.receipts.add(participant as usize)).record(work.len(), evaluated);
    }
    0
}

struct ResidualDispatch {
    #[cfg(feature = "dfsph-threads")]
    participants: u32,
    #[cfg(feature = "dfsph-threads")]
    job: *mut PressureResidualJob,
    receipts: *mut ResidualWork,
}

impl ResidualDispatch {
    fn write(
        &self,
        inputs: &ResidualInputs<'_>,
        work: &mut [Work],
        evaluations: &mut f64,
    ) -> Result<(), u32> {
        #[cfg(feature = "dfsph-threads")]
        if self.participants > 1 {
            return self.join(inputs, work, evaluations);
        }
        let evaluated = inputs.write_errors(0, work);
        *evaluations = (*evaluations + evaluated as f64).min(EXACT_COUNT_LIMIT);
        if !work.is_empty() {
            if let Some(receipt) = unsafe { self.receipts.as_mut() } {
                receipt.record(work.len(), evaluated);
            }
        }
        Ok(())
    }

    #[cfg(feature = "dfsph-threads")]
    fn join(
        &self,
        inputs: &ResidualInputs<'_>,
        work: &mut [Work],
        evaluations: &mut f64,
    ) -> Result<(), u32> {
        let mut previous = [0.0; 4];
        let parts = self.participants as usize;
        for (i, value) in previous.iter_mut().take(parts).enumerate() {
            *value = unsafe { (*self.receipts.add(i)).neighbors };
        }
        let job = PressureResidualJob {
            points: inputs.points.as_ptr(),
            work: work.as_mut_ptr(),
            count: inputs.points.len(),
            boundary: inputs.boundary.as_ptr(),
            boundary_count: inputs.boundary.len(),
            shapes: inputs.shapes.as_ptr(),
            shape_count: inputs.shapes.len(),
            cache: inputs.cache.as_ptr(),
            cache_count: inputs.cache.len(),
            mobility: inputs.mobility.as_ptr(),
            mobility_count: inputs.mobility.len(),
            settings: inputs.settings,
            links: inputs.links.as_ptr(),
            receipts: self.receipts,
            density: u32::from(inputs.density),
            participants: self.participants,
            dt: inputs.dt,
        };
        unsafe {
            self.job.write(job);
            if dfsph_join(self.job, 0, self.participants) != 0 {
                return Err(2);
            }
        }
        let mut total = *evaluations;
        for (i, before) in previous.iter().take(parts).enumerate() {
            total += unsafe { (*self.receipts.add(i)).neighbors } - before;
        }
        *evaluations = total.min(EXACT_COUNT_LIMIT);
        Ok(())
    }
}

fn pressure_error(
    points: &[Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    shapes: &[Solid],
    grid: &Grid<'_>,
    settings: &Settings,
    cache: &[PressurePair],
    dt: f64,
    density: bool,
    evaluations: &mut f64,
    reactions: &[Reaction],
    mobility: &mut [BodyMobility],
    residual: &ResidualDispatch,
) -> Result<(f64, f64), u32> {
    for (body, impulse) in mobility.iter_mut().zip(reactions) {
        (body.linear, body.angular) = body.response(impulse);
    }
    let inputs = ResidualInputs {
        points,
        boundary,
        shapes,
        cache,
        mobility,
        settings,
        links: grid.links(),
        density,
        dt,
    };
    residual.write(&inputs, work, evaluations)?;
    let mut compression = 0.0;
    let mut complementarity = 0.0;
    for w in work.iter() {
        compression += w.error.max(0.0);
        // A positive existing multiplier must also relax when it over-corrects.
        complementarity += if w.multiplier > 0.0 {
            w.error.abs()
        } else {
            w.error.max(0.0)
        };
    }
    let inverse_count = 1.0 / points.len().max(1) as f64;
    Ok((compression * inverse_count, complementarity * inverse_count))
}

fn pressure_velocity(
    points: &mut [Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    shapes: &[Solid],
    reactions: &mut [Reaction],
    trial: &mut [Reaction],
    grid: &Grid<'_>,
    settings: &Settings,
    cache: &[PressurePair],
    evaluations: &mut f64,
    mobility: &[BodyMobility],
) -> f64 {
    trial.fill([0.0; 6]);
    for (i, p) in points.iter().enumerate() {
        let lambda = item(work, i).lambda;
        let mut change = scale(item(work, i).wall_gradient, -lambda);
        visit(
            i,
            points,
            boundary,
            grid.links(),
            settings,
            item(work, i),
            cache,
            |j, _, grad| {
                *evaluations += 1.0;
                if j < points.len() {
                    change = sub(change, scale(grad, lambda + item(work, j).lambda));
                } else {
                    let b = item(boundary, j - points.len());
                    let dv = scale(grad, -lambda);
                    change = add(change, dv);
                    record_impulse(
                        trial,
                        item(shapes, b.shape as usize),
                        b.position,
                        scale(dv, -p.mass),
                    );
                }
            },
        );
        item_mut(work, i).change = change;
    }
    // The pressure dual uses the fluid and rigid inverse-mass metric.
    // The relative boundary velocity changes with its reciprocal impulse,
    // including the angular response about the body's centre of mass.
    let (descent, mut curvature) = work.iter().fold((0.0, 0.0), |(slope, norm), w| {
        (slope + w.lambda * w.error, norm + norm2(w.change))
    });
    if let Some(particle) = points.first() {
        for (body, impulse) in mobility.iter().zip(trial.iter()) {
            let (linear, angular) = body.response(impulse);
            let translation = dot(linear, [impulse[0], impulse[1], impulse[2]]);
            let rotation = dot(angular, [impulse[3], impulse[4], impulse[5]]);
            curvature += (translation + rotation) / particle.mass;
        }
    }
    let fraction = if curvature > 0.0 {
        (descent / curvature).clamp(0.0, 1.0)
    } else {
        0.0
    };
    for (p, w) in points.iter_mut().zip(work.iter()) {
        p.velocity = add(p.velocity, scale(w.change, fraction));
    }
    for (out, impulse) in reactions.iter_mut().zip(trial.iter()) {
        for axis in 0..6 {
            out[axis] += fraction * impulse[axis];
        }
    }
    fraction
}

fn pressure(
    points: &mut [Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    shapes: &[Solid],
    reactions: &mut [Reaction],
    trial: &mut [Reaction],
    grid: &Grid<'_>,
    settings: &Settings,
    cache: &[PressurePair],
    dt: f64,
    density: bool,
    evaluations: &mut f64,
    mobility: &mut [BodyMobility],
    residual: &ResidualDispatch,
) -> Result<(f64, f64), u32> {
    for w in work.iter_mut() {
        w.multiplier = 0.0;
    }
    let mut error = pressure_error(
        points,
        work,
        boundary,
        shapes,
        grid,
        settings,
        cache,
        dt,
        density,
        evaluations,
        reactions,
        mobility,
        residual,
    )?;
    let (iterations, tolerance) = if density {
        (settings.density_iterations, settings.density_tolerance / dt)
    } else {
        (
            settings.divergence_iterations,
            settings.divergence_tolerance,
        )
    };
    let mut warm = false;
    for w in work.iter_mut() {
        w.lambda = if error.1 > tolerance && settings.warm_start > 0.0 && w.error > 0.0 {
            let saved = if density {
                w.saved_density / dt
            } else {
                w.saved_divergence
            };
            (0.5 * saved).min(w.error * w.inverse)
        } else {
            0.0
        };
        warm |= w.lambda > 0.0;
    }
    let fraction = if warm {
        let fraction = pressure_velocity(
            points,
            work,
            boundary,
            shapes,
            reactions,
            trial,
            grid,
            settings,
            cache,
            evaluations,
            mobility,
        );
        fraction
    } else {
        0.0
    };
    for w in work.iter_mut() {
        w.multiplier = fraction * w.lambda;
    }
    if fraction > 0.0 {
        error = pressure_error(
            points,
            work,
            boundary,
            shapes,
            grid,
            settings,
            cache,
            dt,
            density,
            evaluations,
            reactions,
            mobility,
            residual,
        )?;
    }
    let mut used = 0.0;
    for _ in 0..iterations as usize {
        if error.1 <= tolerance {
            break;
        }
        for w in work.iter_mut() {
            w.lambda = (w.error * w.inverse).max(-w.multiplier);
        }
        let fraction = pressure_velocity(
            points,
            work,
            boundary,
            shapes,
            reactions,
            trial,
            grid,
            settings,
            cache,
            evaluations,
            mobility,
        );
        if fraction == 0.0 {
            break;
        }
        for w in work.iter_mut() {
            w.multiplier = (w.multiplier + fraction * w.lambda).max(0.0);
        }
        used += 1.0;
        error = pressure_error(
            points,
            work,
            boundary,
            shapes,
            grid,
            settings,
            cache,
            dt,
            density,
            evaluations,
            reactions,
            mobility,
            residual,
        )?;
    }
    for w in work.iter_mut() {
        if density {
            w.saved_density = w.multiplier * dt;
        } else {
            w.saved_divergence = w.multiplier;
        }
    }
    Ok((used, error.0))
}

fn remove_inward(p: &mut Particle, normal: Vec3, surface_velocity: Vec3, friction: f64) -> Vec3 {
    let relative = sub(p.velocity, surface_velocity);
    let inward = dot(relative, normal);
    if inward >= 0.0 {
        return ZERO;
    }
    let tangent = sub(relative, scale(normal, inward));
    let change = sub(scale(normal, -inward), scale(tangent, friction));
    p.velocity = add(p.velocity, change);
    scale(change, -p.mass)
}

fn mobility_at(body: &BodyMobility, arm: Vec3, force: Vec3, liquid_inverse_mass: f64) -> Vec3 {
    let torque = cross(arm, force);
    let (linear, angular) = body.response(&[
        force[0], force[1], force[2], torque[0], torque[1], torque[2],
    ]);
    add(
        scale(force, liquid_inverse_mass),
        add(linear, cross(angular, arm)),
    )
}

fn moving_contact(
    p: &mut Particle,
    shape: &Solid,
    normal: Vec3,
    at: Vec3,
    friction: f64,
    body: &BodyMobility,
    pending: &Reaction,
) -> Vec3 {
    let arm = sub(at, shape.centre);
    let (linear, angular) = body.response(pending);
    let surface_velocity = add(body_velocity(shape, at), add(linear, cross(angular, arm)));
    let relative = sub(p.velocity, surface_velocity);
    let inward = dot(relative, normal);
    if inward >= 0.0 {
        return ZERO;
    }
    let inverse = 1.0 / p.mass;
    let normal_change = mobility_at(body, arm, normal, inverse);
    let normal_mobility = dot(normal, normal_change);
    let magnitude = -inward / normal_mobility;
    let mut impulse = scale(normal, magnitude);
    if friction > 0.0 {
        let relative_after_normal = add(relative, scale(normal_change, magnitude));
        let tangent = sub(
            relative_after_normal,
            scale(normal, dot(relative_after_normal, normal)),
        );
        let slip = length(tangent);
        if slip > 0.0 {
            let direction = scale(tangent, 1.0 / slip);
            // Remove tangent speed along an impulse direction with zero normal
            // velocity response. Limit that impulse to keep contact unilateral.
            let cross_mobility = dot(direction, normal_change);
            let friction_direction =
                sub(direction, scale(normal, cross_mobility / normal_mobility));
            let drag_mobility = dot(
                friction_direction,
                mobility_at(body, arm, friction_direction, inverse),
            );
            let mut drag = friction * slip / drag_mobility;
            let normal_fraction = dot(friction_direction, normal);
            if normal_fraction > 0.0 {
                drag = drag.min(magnitude / normal_fraction);
            }
            impulse = sub(impulse, scale(friction_direction, drag));
        }
    }
    p.velocity = add(p.velocity, scale(impulse, inverse));
    scale(impulse, -1.0)
}

#[repr(C)]
#[derive(Default)]
pub struct Impact {
    time: f64,
    position: Vec3,
    normal_impulse: f64,
    energy: f64,
    count: f64,
}

const _: () = assert!(core::mem::size_of::<Impact>() == 7 * 8);

impl Impact {
    fn add(&mut self, time: f64, position: Vec3, normal_impulse: f64, energy: f64) {
        if normal_impulse <= 0.0 || energy <= 0.0 {
            return;
        }
        let total = self.energy + energy;
        let fraction = energy / total;
        self.time = (1.0 - fraction) * self.time + fraction * time;
        self.position = add(
            scale(self.position, 1.0 - fraction),
            scale(position, fraction),
        );
        self.normal_impulse += normal_impulse;
        self.energy = total;
        self.count += 1.0;
    }
}

fn contacts(
    settings: &Settings,
    p: &mut Particle,
    shapes: &[Solid],
    out: &mut [Reaction],
    mobility: &[BodyMobility],
    mut impact: Option<&mut Impact>,
    clock: f64,
) -> f64 {
    let mut normal_impulse = 0.0;
    let walls = settings.walls as u32;
    for axis in 0..3 {
        let low = settings.lower[axis] + settings.radius;
        let high = settings.upper[axis] - settings.radius;
        let mut normal = ZERO;
        if (walls & (1 << (2 * axis))) != 0 && p.position[axis] < low {
            p.position[axis] = low;
            normal[axis] = 1.0;
        }
        if (walls & (1 << (2 * axis + 1))) != 0 && p.position[axis] > high {
            p.position[axis] = high;
            normal[axis] = -1.0;
        }
        let before = p.velocity;
        let reaction = remove_inward(p, normal, ZERO, settings.friction);
        let normal_size = dot(normal, reaction).abs();
        normal_impulse += normal_size;
        if let Some(event) = impact.as_deref_mut().filter(|_| normal_size > 0.0) {
            let at = sub(p.position, scale(normal, settings.radius));
            let energy = dot(reaction, scale(add(before, p.velocity), 0.5));
            event.add(clock, at, normal_size, energy);
        }
    }
    for shape in shapes {
        if let Some((normal, depth)) = clip_solid(shape, p.position, settings.radius) {
            p.position = add(p.position, scale(normal, depth));
            let at = sub(p.position, scale(normal, settings.radius));
            let before = p.velocity;
            let impulse = if shape.body < 0.0 {
                remove_inward(p, normal, body_velocity(shape, at), settings.friction)
            } else {
                let row = shape.body as usize;
                moving_contact(
                    p,
                    shape,
                    normal,
                    at,
                    settings.friction,
                    item(mobility, row),
                    item(out, row),
                )
            };
            let normal_size = dot(normal, impulse).abs();
            normal_impulse += normal_size;
            if normal_size > 0.0 {
                if let Some(event) = impact.as_deref_mut() {
                    let arm = sub(at, shape.centre);
                    let surface = body_velocity(shape, at);
                    let (incoming, delta) = if shape.body < 0.0 {
                        (sub(before, surface), sub(p.velocity, before))
                    } else {
                        let row = shape.body as usize;
                        let body = item(mobility, row);
                        let (linear, angular) = body.response(item(out, row));
                        let incoming = sub(before, add(surface, add(linear, cross(angular, arm))));
                        let delta = mobility_at(body, arm, scale(impulse, -1.0), 1.0 / p.mass);
                        (incoming, delta)
                    };
                    // The relative work of the contact impulse is the
                    // kinetic energy dissipated by its normal and tangent law.
                    let energy = dot(impulse, add(incoming, scale(delta, 0.5)));
                    event.add(clock, at, normal_size, energy);
                }
            }
            record_impulse(out, shape, at, impulse);
        }
    }
    normal_impulse
}

#[inline]
fn diffusion(
    points: &[Particle],
    i: usize,
    j: usize,
    settings: &Settings,
    dt: f64,
    q: f64,
    grad: Vec3,
) -> (Vec3, f64) {
    let norm = length(grad);
    if norm == 0.0 {
        return (ZERO, 0.0);
    }
    let density_i = item(points, i).density;
    let density_j = if j < points.len() {
        item(points, j).density
    } else {
        density_i
    };
    let volume = (settings.rest / density_i) * (settings.rest / density_j);
    // Weiler et al. 2018, Eq. (7–12). The central rank-one diffusion conserves rigid rotation.
    let weight =
        10.0 * settings.viscosity * dt * q * norm * volume / (settings.support * (q * q + 0.01));
    (scale(grad, 1.0 / norm), weight)
}

#[inline]
fn along(direction: Vec3, value: Vec3, weight: f64) -> Vec3 {
    scale(direction, weight * dot(value, direction))
}

#[inline]
fn precondition(v: Vec3, diagonal: Vec3) -> Vec3 {
    [v[0] / diagonal[0], v[1] / diagonal[1], v[2] / diagonal[2]]
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct ViscousBody {
    impulse: Reaction,
    residual: Reaction,
    direction: Reaction,
    product: Reaction,
}

const _: () = assert!(core::mem::size_of::<ViscousBody>() == 24 * 8);

#[inline]
fn add_wrench(row: &mut Reaction, point: Vec3, centre: Vec3, impulse: Vec3) {
    let torque = cross(sub(point, centre), impulse);
    for axis in 0..3 {
        row[axis] += impulse[axis];
        row[axis + 3] += torque[axis];
    }
}

#[inline]
fn body_inner(body: &BodyMobility, mass: f64, left: &Reaction, right: &Reaction) -> f64 {
    let (linear, angular) = body.response(right);
    mass * (dot([left[0], left[1], left[2]], linear) + dot([left[3], left[4], left[5]], angular))
}

fn diffuse(
    points: &mut [Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    shapes: &[Solid],
    reactions: &mut [Reaction],
    grid: &Grid<'_>,
    settings: &Settings,
    cache: &[PressurePair],
    dt: f64,
    evaluations: &mut f64,
    mobility: &mut [BodyMobility],
    body_work: &mut [ViscousBody],
) -> f64 {
    if settings.viscosity == 0.0 || points.is_empty() {
        return 0.0;
    }
    let mass = item(points, 0).mass;
    let coupled = shapes.iter().any(|shape| shape.body >= 0.0);
    let mobility = if coupled { mobility } else { &mut [] };
    let body_work = if coupled { body_work } else { &mut [] };
    // Body unknowns are impulses divided by particle mass. Their inner
    // product is the inverse world mass/inertia metric scaled by that mass.
    body_work.fill(ViscousBody::default());
    for (body, pending) in mobility.iter_mut().zip(reactions.iter()) {
        (body.linear, body.angular) = body.response(pending);
    }
    let mut squared = 0.0;
    for (i, p) in points.iter().enumerate() {
        let w = item_mut(work, i);
        w.rhs = p.velocity;
        let wall_scale = settings.rest / p.density;
        let drag = settings.viscosity * dt * wall_scale * wall_scale;
        let mut residual = scale(w.wall_drag.multiply(p.velocity), -drag);
        let mut diagonal = add([1.0; 3], scale(w.wall_drag.diagonal, drag));
        visit(
            i,
            points,
            boundary,
            grid.links(),
            settings,
            w,
            cache,
            |j, q, grad| {
                *evaluations += 1.0;
                let (axis, weight) = diffusion(points, i, j, settings, dt, q, grad);
                let v = if j < points.len() {
                    item(points, j).velocity
                } else {
                    let b = item(boundary, j - points.len());
                    predicted_body_velocity(item(shapes, b.shape as usize), b.position, mobility)
                };
                for k in 0..3 {
                    diagonal[k] += weight * axis[k] * axis[k];
                }
                let change = along(axis, sub(v, p.velocity), weight);
                residual = add(residual, change);
                if j >= points.len() {
                    let b = item(boundary, j - points.len());
                    let object = item(shapes, b.shape as usize);
                    if object.body >= 0.0 {
                        let row = item_mut(body_work, object.body as usize);
                        add_wrench(
                            &mut row.residual,
                            b.position,
                            object.centre,
                            scale(change, -1.0),
                        );
                    }
                }
            },
        );
        w.residual = residual;
        // Keep the coupled Krylov directions conservative even when the
        // configured iteration count stops before the residual is zero.
        w.diagonal = if coupled { [1.0; 3] } else { diagonal };
        w.direction = precondition(residual, w.diagonal);
        squared += dot(w.direction, w.residual);
    }
    for (body, work) in mobility.iter().zip(body_work.iter_mut()) {
        work.direction = work.residual;
        squared += body_inner(body, mass, &work.direction, &work.residual);
    }
    let target = squared * 1e-20;
    let mut used = 0.0;
    for _ in 0..settings.viscosity_iterations as usize {
        if squared <= target {
            break;
        }
        let mut denominator = 0.0;
        for (body, work) in mobility.iter_mut().zip(body_work.iter_mut()) {
            work.product = work.direction;
            let (linear, angular) = body.response(&work.direction);
            body.linear = scale(linear, mass);
            body.angular = scale(angular, mass);
        }
        for (i, w) in work.iter().enumerate() {
            let wall_scale = settings.rest / item(points, i).density;
            let drag = settings.viscosity * dt * wall_scale * wall_scale;
            let mut product = add(w.direction, scale(w.wall_drag.multiply(w.direction), drag));
            visit(
                i,
                points,
                boundary,
                grid.links(),
                settings,
                item(work, i),
                cache,
                |j, q, grad| {
                    *evaluations += 1.0;
                    let (axis, weight) = diffusion(points, i, j, settings, dt, q, grad);
                    if j < points.len() {
                        product = add(
                            product,
                            along(axis, sub(w.direction, item(work, j).direction), weight),
                        );
                    } else {
                        let sample = item(boundary, j - points.len());
                        let object = item(shapes, sample.shape as usize);
                        let direction = if object.body >= 0.0 {
                            let body = item(mobility, object.body as usize);
                            add(
                                body.linear,
                                cross(body.angular, sub(sample.position, object.centre)),
                            )
                        } else {
                            ZERO
                        };
                        let change = along(axis, sub(w.direction, direction), weight);
                        product = add(product, change);
                        if object.body >= 0.0 {
                            let row = item_mut(body_work, object.body as usize);
                            add_wrench(
                                &mut row.product,
                                sample.position,
                                object.centre,
                                scale(change, -1.0),
                            );
                        }
                    }
                },
            );
            denominator += dot(w.direction, product);
            item_mut(points, i).velocity = product;
        }
        for (body, work) in mobility.iter().zip(body_work.iter()) {
            denominator += body_inner(body, mass, &work.direction, &work.product);
        }
        if denominator <= 0.0 {
            break;
        }
        let step = squared / denominator;
        let mut next = 0.0;
        for (p, w) in points.iter_mut().zip(work.iter_mut()) {
            w.rhs = add(w.rhs, scale(w.direction, step));
            w.residual = sub(w.residual, scale(p.velocity, step));
            w.product = precondition(w.residual, w.diagonal);
            next += dot(w.product, w.residual);
        }
        for (body, work) in mobility.iter().zip(body_work.iter_mut()) {
            for axis in 0..6 {
                work.impulse[axis] += step * work.direction[axis];
                work.residual[axis] -= step * work.product[axis];
            }
            next += body_inner(body, mass, &work.residual, &work.residual);
        }
        let beta = next / squared;
        for w in work.iter_mut() {
            w.direction = add(w.product, scale(w.direction, beta));
        }
        for work in body_work.iter_mut() {
            for axis in 0..6 {
                work.direction[axis] = work.residual[axis] + beta * work.direction[axis];
            }
        }
        squared = next;
        used += 1.0;
    }
    for (p, w) in points.iter_mut().zip(work.iter()) {
        p.velocity = w.rhs;
    }
    for (pending, work) in reactions.iter_mut().zip(body_work.iter()) {
        for axis in 0..6 {
            pending[axis] += mass * work.impulse[axis];
        }
    }
    used
}
#[inline]
fn interface_slope(contribution: f64) -> f64 {
    contribution.max(0.0) / sqrt(contribution * contribution + 0.05 * 0.05)
}

fn capillary(
    points: &mut [Particle],
    work: &mut [Work],
    boundary: &[Boundary],
    boundary_color: &mut [f64],
    shapes: &[Solid],
    reactions: &mut [Reaction],
    grid: &Grid<'_>,
    settings: &Settings,
    dt: f64,
    evaluations: &mut f64,
    neighborhoods: &mut f64,
) {
    let support = 3.0 * settings.spacing;
    let neighbors = neighborhood(points, boundary, grid.links(), settings, support);
    // The rest lattice has spacing d and volume d³. Normalize the energy
    // integrated through a flat surface with the support of 3d:
    // A0/d² = 1 / (3 ∫₀¹ [√(C(u)² + ε²) − ε] du).
    // C is the fraction of the unit cubic kernel beyond a plane at u.
    let area = 3.79461105717 * settings.spacing * settings.spacing;

    // Probst and Teschner, Eqs. (8), (10), and (12). Vertex energy uses the
    // positive free surface residue and the kernel fraction occupied by the solid.
    for (i, (p, w)) in points.iter().zip(work.iter_mut()).enumerate() {
        let mut fluid = p.mass * neighbors.inverse_rest_volume * CUBIC;
        let mut solid = 0.0;
        neighbors.around(i, p.position, &w.heads, |j, _, _, weight| {
            *evaluations += 1.0;
            if j < points.len() {
                fluid += weight;
            } else {
                solid += weight;
            }
        });
        let (plane, derivative) = wall_terms(p.position, settings, support);
        w.surface_slope = settings.liquid_vapor * interface_slope(1.0 - fluid - solid - plane);
        w.solid_slope = settings.solid_liquid * interface_slope(solid + plane);
        let wall_slope = settings.solid_vapor * interface_slope(plane);
        w.change = scale(
            derivative,
            (w.surface_slope - w.solid_slope + wall_slope) * area * dt,
        );
    }
    for (index, sample) in boundary.iter().enumerate() {
        if sample.volume == 0.0 {
            *item_mut(boundary_color, index) = 0.0;
            continue;
        }
        let mut fluid = 0.0;
        let mut solid = sample.volume * neighbors.boundary_volume_scale * CUBIC;
        let heads = grid.heads(sample.position);
        *neighborhoods += 1.0;
        neighbors.around(
            points.len() + index,
            sample.position,
            &heads,
            |j, _, _, weight| {
                *evaluations += 1.0;
                if j < points.len() {
                    fluid += weight;
                } else {
                    solid += weight;
                }
            },
        );
        *item_mut(boundary_color, index) = settings.solid_vapor
            * interface_slope(1.0 - fluid - solid)
            - settings.solid_liquid * interface_slope(fluid);
    }

    // Negative derivative of the surface energy, Eq. (11). Pair forces are
    // central. The force on any rigid boundary sample is recorded at that point.
    for (i, p) in points.iter().enumerate() {
        let w = item(work, i);
        let mut impulse = w.change;
        let fluid_volume = p.mass * neighbors.inverse_rest_volume;
        neighbors.around(i, p.position, &w.heads, |j, _, grad, _| {
            *evaluations += 1.0;
            if j < points.len() {
                let color = w.surface_slope + item(work, j).surface_slope;
                impulse = add(impulse, scale(grad, color * area * dt));
            } else {
                let index = j - points.len();
                let b = item(boundary, index);
                let solid_volume = b.volume * neighbors.boundary_volume_scale;
                let color = w.surface_slope - w.solid_slope
                    + *item(boundary_color, index) * fluid_volume / solid_volume;
                let contact = scale(grad, color * area * dt);
                impulse = add(impulse, contact);
                record_impulse(
                    reactions,
                    item(shapes, b.shape as usize),
                    b.position,
                    scale(contact, -1.0),
                );
            }
        });
        item_mut(work, i).change = impulse;
    }
    for (p, w) in points.iter_mut().zip(work.iter()) {
        p.velocity = add(p.velocity, scale(w.change, 1.0 / p.mass));
    }
}

fn bound_extent(object: &Solid) -> f64 {
    if object.active >= 2.0 {
        object.half[0] + object.half[1]
    } else {
        length(object.half)
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn solve_dfsph(
    particles: *mut Particle,
    count: usize,
    work: *mut Work,
    buckets: *mut Bucket,
    bucket_count: usize,
    next: *mut u32,
    used: *mut u32,
    boundary: *const Boundary,
    boundary_count: usize,
    shapes: *const Solid,
    shape_count: usize,
    reactions: *mut Reaction,
    trial: *mut Reaction,
    body_count: usize,
    settings: *const Settings,
    stats: *mut [f64; 12],
    dt: f64,
    boundary_color: *mut f64,
    pair_cache: *mut PressurePair,
    pair_capacity: usize,
    body_mobility: *mut BodyMobility,
    viscosity_bodies: *mut ViscousBody,
    impact: *mut Impact,
    participants: u32,
    residual_job: *mut PressureResidualJob,
    work_receipts: *mut ResidualWork,
) -> u32 {
    // An omitted trailing count from the original raw scalar ABI selects one participant.
    let participants = if participants == 0 { 1 } else { participants };
    if !matches!(participants, 1 | 2 | 4)
        || (participants > 1
            && (!cfg!(feature = "dfsph-threads")
                || residual_job.is_null()
                || work_receipts.is_null()))
    {
        return 2;
    }
    if !work_receipts.is_null() {
        unsafe {
            for i in 0..participants as usize {
                work_receipts.add(i).write(ResidualWork::default());
            }
        }
    }
    let residual = ResidualDispatch {
        #[cfg(feature = "dfsph-threads")]
        participants,
        #[cfg(feature = "dfsph-threads")]
        job: residual_job,
        receipts: work_receipts,
    };
    let (points, work, boundary, shapes, reactions, trial, settings, stats) = unsafe {
        (
            core::slice::from_raw_parts_mut(particles, count),
            core::slice::from_raw_parts_mut(work, count),
            core::slice::from_raw_parts(boundary, boundary_count),
            core::slice::from_raw_parts(shapes, shape_count),
            core::slice::from_raw_parts_mut(reactions, body_count),
            core::slice::from_raw_parts_mut(trial, body_count),
            &*settings,
            &mut *stats,
        )
    };
    let mut impact = unsafe { impact.as_mut() };
    if let Some(event) = impact.as_deref_mut() {
        *event = Impact::default();
    }
    let cache = unsafe { core::slice::from_raw_parts_mut(pair_cache, pair_capacity) };
    let mobility = unsafe { core::slice::from_raw_parts_mut(body_mobility, body_count) };
    let body_work = unsafe {
        core::slice::from_raw_parts_mut(
            viscosity_bodies,
            if settings.viscosity > 0.0 {
                body_count
            } else {
                0
            },
        )
    };
    let surface = settings
        .liquid_vapor
        .max(settings.solid_liquid)
        .max(settings.solid_vapor);
    let grid_radius = if surface > 0.0 {
        settings.support.max(3.0 * settings.spacing)
    } else {
        settings.support
    };
    let boundary_color = unsafe {
        core::slice::from_raw_parts_mut(
            boundary_color,
            if surface > 0.0 { boundary_count } else { 0 },
        )
    };
    let mut grid = unsafe {
        Grid::new(
            core::slice::from_raw_parts_mut(buckets, bucket_count),
            core::slice::from_raw_parts_mut(next, count + boundary_count),
            core::slice::from_raw_parts_mut(used, count + boundary_count),
            1.0 / grid_radius,
        )
    };
    reactions.fill([0.0; 6]);
    let mut bounds_speed = 0.0_f64;
    for object in shapes.iter().filter(|o| o.active > 0.0) {
        bounds_speed =
            bounds_speed.max(length(object.linear) + length(object.angular) * bound_extent(object));
    }
    let travel = 0.4 * settings.spacing.min(2.0 * settings.radius);
    let gravity = length(settings.gravity);
    let capillary_step = if surface > 0.0 {
        let inverse_wave_number = settings.spacing / core::f64::consts::PI;
        sqrt(
            settings.rest * inverse_wave_number * inverse_wave_number * inverse_wave_number
                / surface,
        )
    } else {
        dt
    };
    let mut remaining = dt;
    let mut substeps = 0.0;
    let mut density_rounds = 0.0;
    let mut divergence_rounds = 0.0;
    let mut viscosity_rounds = 0.0;
    let mut evaluations = 0.0;
    let mut neighborhoods = 0.0;
    let mut density_error = 0.0;
    let mut divergence_error = 0.0;
    let mut normal_impulse = 0.0;
    rebuild(&mut grid, points, boundary);
    let mut cached = prepare(
        points,
        work,
        boundary,
        &grid,
        settings,
        cache,
        &mut evaluations,
        &mut neighborhoods,
    );
    while remaining > 0.0 && !points.is_empty() {
        let drift = points
            .iter()
            .fold(bounds_speed, |top, p| top.max(length(p.velocity)));
        let speed = drift + remaining * gravity;
        let step = if speed > 0.0 {
            remaining.min(travel / speed)
        } else {
            remaining
        };
        let step = step.min(capillary_step);
        let following = remaining - step;
        if !speed.is_finite() || following == remaining || dt / step >= u32::MAX as f64 {
            grid.clear();
            return 1;
        }
        for p in points.iter_mut() {
            p.velocity = add(p.velocity, scale(settings.gravity, step));
        }
        if surface > 0.0 {
            capillary(
                points,
                work,
                boundary,
                boundary_color,
                shapes,
                reactions,
                &grid,
                settings,
                step,
                &mut evaluations,
                &mut neighborhoods,
            );
        }
        viscosity_rounds += diffuse(
            points,
            work,
            boundary,
            shapes,
            reactions,
            &grid,
            settings,
            cache,
            step,
            &mut evaluations,
            mobility,
            body_work,
        );
        let Ok((rounds, error)) = pressure(
            points,
            work,
            boundary,
            shapes,
            reactions,
            trial,
            &grid,
            settings,
            cache,
            step,
            true,
            &mut evaluations,
            mobility,
            &residual,
        ) else {
            grid.clear();
            return 2;
        };
        density_rounds += rounds;
        density_error = error * step;
        for p in points.iter_mut() {
            p.position = add(p.position, scale(p.velocity, step));
            normal_impulse += contacts(
                settings,
                p,
                shapes,
                reactions,
                mobility,
                impact.as_deref_mut(),
                dt - following,
            );
        }
        rebuild(&mut grid, points, boundary);
        cached += prepare(
            points,
            work,
            boundary,
            &grid,
            settings,
            cache,
            &mut evaluations,
            &mut neighborhoods,
        );
        let Ok((rounds, error)) = pressure(
            points,
            work,
            boundary,
            shapes,
            reactions,
            trial,
            &grid,
            settings,
            cache,
            step,
            false,
            &mut evaluations,
            mobility,
            &residual,
        ) else {
            grid.clear();
            return 2;
        };
        divergence_rounds += rounds;
        divergence_error = error;
        substeps += 1.0;
        remaining = following;
    }
    let max_speed = points
        .iter()
        .fold(0.0_f64, |top, p| top.max(length(p.velocity)));
    if !points.iter().all(|p| {
        p.position
            .iter()
            .chain(p.velocity.iter())
            .all(|v| v.is_finite())
            && p.density.is_finite()
    }) {
        grid.clear();
        return 1;
    }
    *stats = [
        count as f64,
        substeps,
        density_rounds,
        divergence_rounds,
        evaluations,
        density_error,
        max_speed,
        divergence_error,
        viscosity_rounds,
        normal_impulse,
        neighborhoods,
        cached as f64,
    ];
    grid.clear();
    0
}
