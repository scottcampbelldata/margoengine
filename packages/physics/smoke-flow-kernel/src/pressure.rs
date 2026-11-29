use super::grid::{Cell, Grid, each, offset};
use super::pair::Pair;
use super::{INVALID, RESIDUAL, at, at_mut, take_mut, velocities};

fn face_sum(grid: &Grid, velocity: [&[f64]; 3], cell: Cell) -> f64 {
    let mut sum = 0.0;
    for (axis, faces) in velocity.into_iter().enumerate() {
        let down = *at(faces, grid.face_index(axis, cell));
        let up = *at(faces, grid.face_index(axis, offset(cell, axis, true)));
        sum += up - down;
    }
    sum
}

fn transform(grid: &Grid, direction: &[f64], output: &mut [f64]) -> f64 {
    let mut dot = 0.0;
    each(grid.shape, |cell, i| {
        let center = *at(direction, i);
        let mut result = 0.0;
        grid.neighbors(cell, i, |other| result += center - *at(direction, other));
        *at_mut(output, i) = result;
        dot += center * result;
    });
    dot
}

fn precondition(grid: &Grid, residual: &[f64], mut update: impl FnMut(usize, f64)) -> f64 {
    let mut dot = 0.0;
    each(grid.shape, |cell, i| {
        let mut degree = 0;
        grid.neighbors(cell, i, |_| degree += 1);
        let error = *at(residual, i);
        let diagonal = if degree > 0 {
            error / degree as f64
        } else {
            0.0
        };
        update(i, diagonal);
        dot += error * diagonal;
    });
    dot
}

fn conjugate_gradient(
    grid: &Grid,
    pressure: &mut [f64],
    residual: &mut [f64],
    direction: &mut [f64],
    applied: &mut [f64],
    threshold: f64,
) -> Result<usize, i32> {
    let mut rho = precondition(grid, residual, |i, pre| *at_mut(direction, i) = pre);
    for iteration in 1..=grid.cells {
        let curvature = transform(grid, direction, applied);
        if !curvature.is_finite() || !rho.is_finite() {
            return Err(INVALID);
        }
        if curvature <= 0.0 || rho <= 0.0 {
            return Err(RESIDUAL);
        }
        let step = rho / curvature;
        let mut max_error = 0.0_f64;
        let mut finite = true;
        for (((p, r), &search), &a_search) in pressure
            .iter_mut()
            .zip(residual.iter_mut())
            .zip(direction.iter())
            .zip(applied.iter())
        {
            let [trial_p, trial_r] = Pair::new(*p, *r)
                .add(Pair::new(search, -a_search).scale(step))
                .lanes();
            finite &= trial_p.is_finite() && trial_r.is_finite();
            *p = trial_p;
            *r = trial_r;
            max_error = max_error.max(trial_r.abs());
        }
        if !finite {
            return Err(INVALID);
        }
        if max_error <= threshold {
            return Ok(iteration);
        }
        let trial_rho = precondition(grid, residual, |i, pre| *at_mut(applied, i) = pre);
        let beta = trial_rho / rho;
        for (search, pre) in direction.iter_mut().zip(applied.iter()) {
            *search = *pre + beta * *search;
        }
        rho = trial_rho;
    }
    Err(RESIDUAL)
}

fn apply_correction(grid: &Grid, velocity: &mut [&mut [f64]; 3], pressure: &[f64], scale: f64) {
    for (axis, faces) in velocity.iter_mut().enumerate() {
        each(grid.face_shape(axis), |face, i| {
            if grid.face_open(axis, face) {
                let low = grid.cell_index(offset(face, axis, false));
                let high = grid.cell_index(face);
                *at_mut(faces, i) -= (*at(pressure, high) - *at(pressure, low)) * scale;
            }
        });
    }
}

pub(super) fn project(
    grid: &Grid,
    velocity: &mut [&mut [f64]; 3],
    scratch: &mut [f64],
    work: &mut [f64; 6],
) -> Result<(), i32> {
    let (pressure, scratch) = take_mut(scratch, grid.cells);
    let (residual, scratch) = take_mut(scratch, grid.cells);
    let (direction, applied) = take_mut(scratch, grid.cells);
    let mut scale = 0.0_f64;
    let mut finite = true;
    each(grid.shape, |cell, i| {
        let value = -face_sum(grid, velocities(velocity), cell);
        *at_mut(residual, i) = value;
        finite &= value.is_finite();
        scale = scale.max(value.abs());
    });
    let before = scale / grid.spacing;
    if !finite || !before.is_finite() {
        return Err(INVALID);
    }
    work[1] = before;
    let allowed = 1e-8 * before.max(1.0);
    if before <= allowed {
        work[2] = before;
        return Ok(());
    }

    // This wall graph has either one connected box or two closed chambers.
    // The constant pressure mode in each component is free. Remove the tiny
    // residual mean from face summation round-off before CG on that subspace.
    let split = grid.split().unwrap_or(grid.shape[0]);
    let mut sums = [0.0; 2];
    let mut counts = [0; 2];
    each(grid.shape, |cell, i| {
        let component = usize::from(cell[0] >= split);
        let value = *at(residual, i) / scale;
        *at_mut(residual, i) = value;
        *at_mut(&mut sums, component) += value;
        *at_mut(&mut counts, component) += 1;
    });
    let left = sums[0] / counts[0] as f64;
    let right = if counts[1] > 0 {
        sums[1] / counts[1] as f64
    } else {
        0.0
    };
    each(grid.shape, |cell, i| {
        *at_mut(residual, i) -= if cell[0] < split { left } else { right }
    });
    pressure.fill(0.0);

    // Solve for a velocity-scale pressure increment, rather than dividing by
    // the time step. Scaling by the largest right-hand side keeps the Krylov
    // dot products representable. Tighten the recurrence target to allow
    // for round-off, then verify the physical divergence of the corrected grid.
    let iterations = conjugate_gradient(
        grid,
        pressure,
        residual,
        direction,
        applied,
        0.5 * allowed / before,
    )?;
    work[0] = iterations as f64;
    apply_correction(grid, velocity, pressure, scale);
    let mut after = 0.0_f64;
    each(grid.shape, |cell, _| {
        let value = face_sum(grid, velocities(velocity), cell).abs() / grid.spacing;
        finite &= value.is_finite();
        after = after.max(value);
    });
    if !finite {
        return Err(INVALID);
    }
    work[2] = after;
    if after > allowed {
        Err(RESIDUAL)
    } else {
        Ok(())
    }
}
