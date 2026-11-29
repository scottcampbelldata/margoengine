use super::*;
use core::f64::consts::PI;

fn step(
    n: usize,
    state: &mut [f64],
    published: &mut [f64],
    trial: &mut [f64],
    r: f64,
    bulk: f64,
    sound: f64,
) -> i32 {
    assert_eq!(state.len(), 2 * n + 1);
    assert_eq!(state.len(), published.len());
    assert_eq!(state.len(), trial.len());
    unsafe {
        acoustic_tube_step(
            state.as_mut_ptr(),
            published.as_mut_ptr(),
            trial.as_mut_ptr(),
            n,
            r,
            bulk,
            sound,
        )
    }
}

fn modified_energy(n: usize, state: &[f64], r: f64) -> f64 {
    let (p, v) = state.split_at(n);
    let derivative_norm = p
        .windows(2)
        .map(|pair| (pair[1] - pair[0]).powi(2))
        .sum::<f64>();
    let norm = p.iter().chain(v).map(|value| value * value).sum::<f64>();
    0.5 * (norm - 0.25 * r * r * derivative_norm)
}

fn close(actual: f64, expected: f64, error: f64) {
    assert!(
        (actual - expected).abs() <= error,
        "{actual} != {expected} within {error}"
    );
}

#[test]
fn follows_the_closed_form_rigid_wall_mode_and_modified_energy() {
    let n = 17;
    let mode = 3.0;
    let r = MAX_COURANT;
    let amp = 0.0125;
    let offset = 0.003125;
    let theta = mode * PI / n as f64;
    let q = 2.0 * r * (0.5 * theta).sin();
    let omega = 2.0 * (0.5 * q).asin();
    let velocity_amplitude = amp * (1.0 - 0.25 * q * q).sqrt();
    let mut state = vec![0.0; 2 * n + 1];
    let mut published = state.clone();
    let mut trial = state.clone();
    for (i, p) in state[..n].iter_mut().enumerate() {
        *p = offset + amp * ((i as f64 + 0.5) * theta).cos();
    }
    let energy = modified_energy(n, &state, r);
    for k in 1..=640 {
        assert_eq!(
            step(n, &mut state, &mut published, &mut trial, r, 128.0, 16.0),
            0
        );
        let (p, v) = state.split_at(n);
        // A pressure cosine and interior velocity sine diagonalize D and
        // -div. Their exact 2x2 update is a rotation of angle omega in the
        // energy norm. Allow accumulated roundoff per step, scaled by |p|.
        let roundoff = 80.0 * f64::EPSILON * k as f64;
        for (i, &value) in p.iter().enumerate() {
            let shape = ((i as f64 + 0.5) * theta).cos();
            close(
                value,
                offset + amp * shape * (k as f64 * omega).cos(),
                roundoff * amp,
            );
            assert_eq!(published[i], value * 128.0);
        }
        for (i, &value) in v.iter().enumerate() {
            let shape = (theta * i as f64).sin();
            close(
                value,
                velocity_amplitude * shape * (k as f64 * omega).sin(),
                roundoff * amp,
            );
            assert_eq!(published[n + i], value * 16.0);
        }
        assert_eq!(v[0].to_bits(), 0);
        assert_eq!(v[n].to_bits(), 0);
        close(p.iter().sum(), n as f64 * offset, roundoff * n as f64 * amp);
        close(modified_energy(n, &state, r), energy, roundoff * energy);
    }
}

#[test]
fn reversing_particle_velocity_reverses_the_trajectory() {
    let n = 4;
    let r = 0.625;
    let original = [
        0.021, -0.011, 0.006, -0.003, 0.0, 0.0015, -0.002, 0.001, 0.0,
    ];
    let mut state = original;
    let mut published = [0.0; 9];
    let mut trial = [0.0; 9];
    let count = 96;
    for _ in 0..count {
        assert_eq!(
            step(n, &mut state, &mut published, &mut trial, r, 1.0, 1.0),
            0
        );
    }
    for v in &mut state[n..] {
        *v = -*v;
    }
    for _ in 0..count {
        assert_eq!(
            step(n, &mut state, &mut published, &mut trial, r, 1.0, 1.0),
            0
        );
    }
    let error = 80.0 * f64::EPSILON * (2 * count) as f64 * 0.021;
    for (i, value) in state.into_iter().enumerate() {
        close(value, if i < n { original[i] } else { -original[i] }, error);
    }
}

#[test]
fn zero_courant_publishes_si_scales_and_a_single_cell_remains_static() {
    let n = 3;
    let mut state = [-0.0, 0.03125, -0.03125, -0.0, 0.015625, -0.015625, -0.0];
    let mut published = [0.0; 7];
    let mut trial = [0.0; 7];
    assert_eq!(
        step(n, &mut state, &mut published, &mut trial, 0.0, 512.0, 64.0),
        0
    );
    assert_eq!(state[0].to_bits(), (-0.0_f64).to_bits());
    assert_eq!(state[3].to_bits(), 0);
    assert_eq!(state[6].to_bits(), 0);
    assert_eq!(published, [-0.0, 16.0, -16.0, 0.0, 1.0, -1.0, 0.0]);
    assert_eq!(
        step(
            n,
            &mut state,
            &mut published,
            &mut trial,
            0.0,
            f64::MAX,
            f64::MAX
        ),
        0
    );
    assert!(published.iter().all(|value| value.is_finite()));
    assert_eq!(published[1], f64::MAX * 0.03125);

    let mut state = [-0.03125, 0.0, 0.0];
    let mut published = [0.0; 3];
    let mut trial = [0.0; 3];
    assert_eq!(
        step(
            1,
            &mut state,
            &mut published,
            &mut trial,
            MAX_COURANT,
            32.0,
            32.0
        ),
        0
    );
    assert_eq!(state, [-0.03125, 0.0, 0.0]);
    assert_eq!(published, [-1.0, 0.0, 0.0]);
}

#[test]
fn rejects_a_late_out_of_model_face_without_changing_either_accepted_bank() {
    let n = 5;
    let prior_state = [-0.0, 0.0, 0.0, 0.04, -0.04, -0.0, 0.0, 0.0, 0.0, 0.04, 0.0];
    let prior_si = [-0.0, 11.0, 2.0, 9.0, 17.0, 0.0, -0.7, 0.8, 0.0, 0.02, -0.0];
    let mut state = prior_state;
    let mut published = prior_si;
    let mut trial = [0.0; 11];
    assert_eq!(
        step(n, &mut state, &mut published, &mut trial, 0.5, 512.0, 256.0),
        OUTSIDE_MODEL
    );
    assert!(trial[9] > MAX_AMPLITUDE);
    assert_eq!(state.map(f64::to_bits), prior_state.map(f64::to_bits));
    assert_eq!(published.map(f64::to_bits), prior_si.map(f64::to_bits));
}

#[test]
fn rejects_invalid_courant_scales_state_and_overlapping_banks() {
    let n = 2;
    let prior_state = [0.025, -0.025, 0.0, 0.0, 0.0];
    let mut state = prior_state;
    let mut published = [3.0; 5];
    let mut trial = [1.0; 5];
    for (r, bulk, c) in [
        (-0.5, 1.0, 1.0),
        (f64::NAN, 1.0, 1.0),
        (f64::INFINITY, 1.0, 1.0),
        (f64::from_bits(MAX_COURANT.to_bits() + 1), 1.0, 1.0),
        (0.5, 0.0, 1.0),
        (0.5, 1.0, f64::INFINITY),
    ] {
        assert_eq!(
            step(n, &mut state, &mut published, &mut trial, r, bulk, c),
            INVALID
        );
    }
    assert_eq!(state, prior_state);
    assert_eq!(published, [3.0; 5]);

    state[n] = f64::from_bits(1);
    assert_eq!(
        step(n, &mut state, &mut published, &mut trial, 0.5, 1.0, 1.0),
        INVALID
    );
    state[n] = 0.0;
    state[1] = 0.0500001;
    assert_eq!(
        step(n, &mut state, &mut published, &mut trial, 0.5, 1.0, 1.0),
        INVALID
    );
    state[1] = f64::NAN;
    assert_eq!(
        step(n, &mut state, &mut published, &mut trial, 0.5, 1.0, 1.0),
        INVALID
    );
    let ptr = state.as_mut_ptr();
    assert_eq!(
        unsafe { acoustic_tube_step(ptr, published.as_mut_ptr(), ptr, n, 0.5, 1.0, 1.0) },
        INVALID,
    );
    assert_eq!(published, [3.0; 5]);
    assert_eq!(trial, [1.0; 5]);
}
