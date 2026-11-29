//! SEA-12 drag of many compact bodies: the incident water's push on the displaced and added mass, the quadratic drag
//! along each principal axis and the spin's damping torque. Each row is one body and rows are independent, so any
//! split of the rows over threads gives the same bits. Every operation is in the order of the TypeScript path it
//! replaces (loads/solver.ts `loadBody` under `wet > 0`, loads/compact-drag.ts `compactDragArea` and
//! `compactSpinTorque`, loads/morison.ts `sphereDrag`): no fused multiply-add, no reassociation. `pow` and `ln` are
//! the pinned ones the TypeScript path calls (kernel-common's twin of `@margoengine/math/pinned`).

use margoengine_physics_kernel_common::pinned::{ln, pow};

/// f64 words of an input row (see `drag_row`).
pub const DRAG_INPUT_WORDS: usize = 56;
/// f64 words of an output row: force, the spin torque about each axis, added mass an axis, spin inertia an axis, four
/// spare. The caller adds the spin torques to the row's torque in axis order, as the TypeScript path does.
pub const DRAG_OUTPUT_WORDS: usize = 16;

const PI: f64 = 3.141592653589793;

type V3 = [f64; 3];

#[inline(always)]
fn sqrt(x: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane as lane, f64x2_splat, f64x2_sqrt};
    lane::<0>(f64x2_sqrt(f64x2_splat(x)))
}

#[inline(always)]
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline(always)]
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// morison.ts `sphereDrag`; the caller has checked the Reynolds number.
#[inline]
fn sphere_drag(re: f64) -> f64 {
    let r = if re < 1e6 { re } else { 1e6 };
    let a = r / 5.0;
    let b = r / 263000.0;
    24.0 / r
        + (2.6 * a) / (1.0 + pow(a, 1.52))
        + (0.411 * pow(b, -7.94)) / (1.0 + pow(b, -8.0))
        + pow(r, 0.8) / 461000.0
}

pub(crate) struct Geometry {
    pub sphere: bool,
    pub cuboid: bool,
    pub diameter: f64,
    pub areas: V3,
    pub surface_area: f64,
    pub equivalent_area: f64,
    pub sphericity: f64,
    pub pressure_coefficient: f64,
    pub spin_resistance: V3,
    pub spin_radius_squared: V3,
}

/// compact-drag.ts `compactDragArea` on the projection `projection`: `given` is the coefficient passed in (NaN: follow
/// the Reynolds number) and `longitudinal` the lengthwise projection of the low Reynolds number correction, which the
/// caller takes for its direction. `None` where the TypeScript path throws (a sphere's Reynolds number that is not
/// finite).
#[inline]
pub(crate) fn drag_area(
    g: &Geometry,
    speed: f64,
    viscosity: f64,
    projection: f64,
    given: f64,
    longitudinal: f64,
) -> Option<f64> {
    if !given.is_nan() {
        return Some(given * projection);
    }
    if !(speed > 0.0 && projection > 0.0) {
        return Some(0.0);
    }
    let re = (speed * g.diameter) / viscosity;
    if g.sphere {
        if !(re > 0.0 && re.is_finite()) {
            return None;
        }
        return Some(sphere_drag(re) * projection);
    }
    let inverse_longitudinal_sphericity = (g.surface_area / 2.0 - longitudinal) / g.equivalent_area;
    let viscous = (8.0 * sqrt(inverse_longitudinal_sphericity) + 16.0 / sqrt(g.sphericity)) / re;
    let transitional = 3.0 / (sqrt(re) * pow(g.sphericity, 0.75));
    Some((viscous + transitional) * g.equivalent_area + g.pressure_coefficient * projection)
}

// Dennis, Singh and Ingham (1980), Tables 2-3 and eqs. 50-55, doi:10.1017/S0022112080001656. The table's rows are
// arguments, not an array: the module has no data segment.
#[inline(always)]
fn between(re: f64, low: f64, high: f64, ratio_low: f64, ratio_high: f64) -> f64 {
    let fraction = ln(re / low) / ln(high / low);
    ratio_low + fraction * (ratio_high - ratio_low)
}

#[inline]
fn spin_correction(re: f64) -> f64 {
    if re <= 1.0 {
        return 1.0 + (re * re) / 1200.0;
    }
    if re >= 100.0 {
        return (6.45 * sqrt(re) + 32.1) / (16.0 * PI);
    }
    let r1 = 1.0 + 1.0 / 1200.0;
    let r20 = (3.048 * 20.0) / (16.0 * PI);
    let r50 = (1.554 * 50.0) / (16.0 * PI);
    let r100 = (0.966 * 100.0) / (16.0 * PI);
    if !(re > 2.0) {
        between(re, 1.0, 2.0, r1, 1.0034)
    } else if !(re > 10.0) {
        between(re, 2.0, 10.0, 1.0034, 1.0736)
    } else if !(re > 20.0) {
        between(re, 10.0, 20.0, 1.0736, r20)
    } else if !(re > 50.0) {
        between(re, 20.0, 50.0, r20, r50)
    } else {
        between(re, 50.0, 100.0, r50, r100)
    }
}

/// compact-drag.ts `compactSpinTorque`.
#[inline]
fn spin_torque(
    g: &Geometry,
    axis: usize,
    spin: f64,
    wet: f64,
    density: f64,
    viscosity: f64,
    scale: f64,
) -> f64 {
    if spin == 0.0 || wet == 0.0 || scale == 0.0 {
        return 0.0;
    }
    let magnitude = if spin < 0.0 { -spin } else { spin };
    let re = (magnitude * g.spin_radius_squared[axis]) / viscosity;
    -density * viscosity * wet * scale * g.spin_resistance[axis] * spin * spin_correction(re)
}

/// One body's drag. The input row, f64 words:
/// 0 sphere (1 or 0); 1 box (1 or 0); 2-4 the given drag coefficient an axis (NaN: follow the Reynolds number);
/// 5 the spin drag's scale; 6 diameter; 7-9 projected areas; 10 surface area; 11 equivalent area; 12 sphericity;
/// 13 pressure coefficient; 14-16 spin resistance; 17-19 spin radius squared; 20-22 added mass coefficients;
/// 23 volume; 24 submerged volume (above 0); 25-27 velocity; 28-30 angular velocity; 31-33 the centre from the centre
/// of mass; 34-36 the water's velocity; 37-39 the water's acceleration; 40-48 the principal axes in world axes;
/// 49-51 spare; 52 dt; 53 density; 54 viscosity.
/// False where the TypeScript path throws.
pub fn drag_row(row: &[f64; DRAG_INPUT_WORDS], out: &mut [f64; DRAG_OUTPUT_WORDS]) -> bool {
    let g = Geometry {
        sphere: row[0] == 1.0,
        cuboid: row[1] == 1.0,
        diameter: row[6],
        areas: [row[7], row[8], row[9]],
        surface_area: row[10],
        equivalent_area: row[11],
        sphericity: row[12],
        pressure_coefficient: row[13],
        spin_resistance: [row[14], row[15], row[16]],
        spin_radius_squared: [row[17], row[18], row[19]],
    };
    let spin_scale = row[5];
    let submerged = row[24];
    let wet = submerged / row[23];
    let v = [row[25], row[26], row[27]];
    let w = [row[28], row[29], row[30]];
    let r = [row[31], row[32], row[33]];
    let u = [row[34], row[35], row[36]];
    let a = [row[37], row[38], row[39]];
    let axes = [
        [row[40], row[41], row[42]],
        [row[43], row[44], row[45]],
        [row[46], row[47], row[48]],
    ];
    let (dt, rho, nu) = (row[52], row[53], row[54]);
    let spun = cross(w, r);
    let vc = [v[0] + spun[0], v[1] + spun[1], v[2] + spun[2]];
    let vr = [u[0] - vc[0], u[1] - vc[1], u[2] - vc[2]];
    let speed = sqrt(dot(vr, vr));
    let mut force = [0.0f64; 3];
    let mut spin_torques = [0.0f64; 3];
    for k in 0..3 {
        force[k] += rho * submerged * a[k];
    }
    let mut added = [
        row[20] * rho * submerged,
        row[21] * rho * submerged,
        row[22] * rho * submerged,
    ];
    for i in 0..3 {
        let along = dot(a, axes[i]);
        for k in 0..3 {
            force[k] += added[i] * along * axes[i][k];
        }
    }
    let mut spin_inertia = [0.0f64; 3];
    for i in 0..3 {
        let axis = axes[i];
        // A box's lengthwise projection is the mean of its other two faces; other shapes take Cauchy's S / 4.
        let longitudinal = if g.cuboid {
            (2.0 / PI) * (g.areas[(i + 1) % 3] + g.areas[(i + 2) % 3])
        } else {
            g.surface_area / 4.0
        };
        let Some(area) = drag_area(&g, speed, nu, g.areas[i], row[2 + i], longitudinal) else {
            return false;
        };
        let damping = 0.5 * rho * area * wet * speed;
        let spin = dot(w, axis);
        let f = damping * dot(vr, axis);
        let m = spin_torque(&g, i, spin, wet, rho, nu, spin_scale);
        added[i] += dt * damping;
        if spin != 0.0 {
            spin_inertia[i] = (-dt * m) / spin;
        }
        spin_torques[i] = m;
        for k in 0..3 {
            force[k] += f * axis[k];
        }
    }
    out[0] = force[0];
    out[1] = force[1];
    out[2] = force[2];
    out[3] = spin_torques[0];
    out[4] = spin_torques[1];
    out[5] = spin_torques[2];
    out[6] = added[0];
    out[7] = added[1];
    out[8] = added[2];
    out[9] = spin_inertia[0];
    out[10] = spin_inertia[1];
    out[11] = spin_inertia[2];
    true
}
