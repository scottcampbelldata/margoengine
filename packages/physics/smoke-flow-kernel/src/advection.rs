use super::grid::{Cell, Grid, each, offset};
use super::pair::Pair;
use super::{CFL, INVALID, acceptable_temperature, at, at_mut};

pub(super) struct Source<'a> {
    pub(super) density: &'a [f64],
    pub(super) anomaly: &'a [f64],
    pub(super) seconds: f64,
}

impl Source<'_> {
    fn increment(&self, i: usize) -> Pair {
        if self.seconds == 0.0 {
            return Pair::new(0.0, 0.0);
        }
        Pair::new(*at(self.density, i), *at(self.anomaly, i)).scale(self.seconds)
    }

    fn predicted(&self, i: usize, temperature: &[f64]) -> f64 {
        let rate = if self.seconds == 0.0 {
            0.0
        } else {
            *at(self.anomaly, i)
        };
        *at(temperature, i) + self.seconds * rate
    }
}

pub(super) struct Step<'a> {
    pub(super) grid: &'a Grid,
    pub(super) source: Source<'a>,
    pub(super) ratio: f64,
    pub(super) temperature_ref: f64,
    pub(super) buoyancy: [f64; 3],
}

fn advector(
    grid: &Grid,
    velocity: [&[f64]; 3],
    component: usize,
    face: Cell,
    direction: usize,
) -> f64 {
    if component == direction {
        return grid.velocity_at(velocity, component, face);
    }
    let low = offset(face, component, false);
    let a = grid.velocity_at(velocity, direction, low);
    let b = grid.velocity_at(velocity, direction, face);
    let c = grid.velocity_at(velocity, direction, offset(low, direction, true));
    let d = grid.velocity_at(velocity, direction, offset(face, direction, true));
    0.25 * a + 0.25 * b + 0.25 * c + 0.25 * d
}

pub(super) fn predict_velocity(
    step: &Step,
    current: [&[f64]; 3],
    trial: &mut [&mut [f64]; 3],
    temperature: &[f64],
    max_cfl: &mut f64,
) -> Result<(), i32> {
    let grid = step.grid;
    let mut status = Ok(());
    for (component, faces) in trial.iter_mut().enumerate() {
        each(grid.face_shape(component), |face, i| {
            let out = at_mut(faces, i);
            if status.is_err() || !grid.face_open(component, face) {
                *out = 0.0;
                return;
            }
            let center = *at(at(&current, component), i);
            let mut cour = 0.0;
            let mut sum = 0.0;
            for axis in 0..3 {
                let speed = advector(grid, current, component, face, axis);
                let speed_fraction = speed.abs() * step.ratio;
                cour += speed_fraction;
                let upwind =
                    grid.velocity_donor(current, component, face, axis, speed < 0.0, center);
                sum += speed_fraction * upwind;
            }
            *max_cfl = max_cfl.max(cour);
            if !cour.is_finite() || cour > 1.0 {
                status = Err(CFL);
                return;
            }
            // A tracer does not add mass. Thermal buoyancy is Boussinesq:
            // -g*(T - T_ref)/T_ref with anomaly interpolated to the MAC face.
            let left = grid.cell_index(offset(face, component, false));
            let right = grid.cell_index(face);
            let heat = 0.5 * step.source.predicted(left, temperature)
                + 0.5 * step.source.predicted(right, temperature);
            let value = (1.0 - cour) * center + sum + heat * *at(&step.buoyancy, component);
            if value.is_finite() {
                *out = value;
            } else {
                status = Err(INVALID);
            }
        });
    }
    status
}

pub(super) fn transport_scalars(
    step: &Step,
    velocity: [&[f64]; 3],
    current: [&[f64]; 2],
    trial: [&mut [f64]; 2],
    max_cfl: &mut f64,
) -> Result<(), i32> {
    let grid = step.grid;
    let mut status = Ok(());
    let [density, anomaly] = current;
    let [next_density, next_anomaly] = trial;
    each(grid.shape, |cell, i| {
        if status.is_err() {
            return;
        }
        let mut outgoing = 0.0;
        let mut incoming = Pair::new(0.0, 0.0);
        for (axis, faces) in velocity.into_iter().enumerate() {
            let high = offset(cell, axis, true);
            let in_from_low = *at(faces, grid.face_index(axis, cell)) * step.ratio;
            let in_from_high = -*at(faces, grid.face_index(axis, high)) * step.ratio;
            for (flux, higher) in [(in_from_low, false), (in_from_high, true)] {
                if flux > 0.0 {
                    let donor = grid.cell_index(offset(cell, axis, higher));
                    incoming = incoming
                        .add(Pair::new(*at(density, donor), *at(anomaly, donor)).scale(flux));
                } else {
                    outgoing -= flux;
                }
            }
        }
        *max_cfl = max_cfl.max(outgoing);
        if !outgoing.is_finite() || outgoing > 1.0 {
            status = Err(CFL);
            return;
        }
        // The two cells bordering a face use the same (upwind scalar, flux)
        // pair with opposite sign. Express the retained fraction as a positive
        // weight so an exact zero concentration does not need a limiter.
        let [rho, theta] = Pair::new(*at(density, i), *at(anomaly, i))
            .scale(1.0 - outgoing)
            .add(incoming)
            .add(step.source.increment(i))
            .lanes();
        if rho.is_finite() && rho >= 0.0 && acceptable_temperature(step.temperature_ref, theta) {
            *at_mut(next_density, i) = rho;
            *at_mut(next_anomaly, i) = theta;
        } else {
            status = Err(INVALID);
        }
    });
    status
}
