use super::*;

fn step<const N: usize>(
    density: &[f64; N],
    anomaly: &[f64; N],
    accepted: &mut [f64; N],
    reference: f64,
    absorption: f64,
) -> i32 {
    let mut trial = [0.0; N];
    unsafe {
        flame_emission_step(
            density.as_ptr(),
            anomaly.as_ptr(),
            accepted.as_mut_ptr(),
            trial.as_mut_ptr(),
            N,
            reference,
            absorption,
        )
    }
}

#[test]
fn emits_a_tiny_temperature_anomaly_even_when_the_absolute_sum_rounds_away() {
    let reference = 256.0;
    let tiny = normal_power(-60);
    assert_eq!(reference + tiny, reference);
    let mut accepted = [0.0; 3];
    assert_eq!(
        step(&[1.0, 2.0, 1.0], &[tiny; 3], &mut accepted, reference, 1.0),
        0
    );
    // 4*T_ref^3*d = 2^-34, and the higher powers are below an ulp.
    let expected = SIGMA_OVER_PI * normal_power(-34);
    assert_eq!(accepted, [expected, expected * 2.0, expected]);
}

#[test]
fn known_gray_source_scales_linearly_with_absorption_and_density() {
    let mut accepted = [0.0; 3];
    assert_eq!(
        step(&[0.5, 1.0, 2.0], &[2.0; 3], &mut accepted, 0.0, 2.0),
        0
    );
    assert_eq!(accepted, [16.0, 32.0, 64.0].map(|x| SIGMA_OVER_PI * x));
    let source = Optics::new(256.0, 1.0).cell(1.0, 256.0);
    // (512^4 - 256^4) = 15 * 2^32 exactly.
    assert_eq!(source, 15.0 * normal_power(32) * SIGMA_OVER_PI);
}

#[test]
fn cold_and_zero_absorption_are_dark_and_validate_all_cell_inputs() {
    let mut accepted = [7.0; 3];
    assert_eq!(
        step(
            &[1.0, 0.0, f64::MAX],
            &[-300.0, f64::MAX, -20.0],
            &mut accepted,
            300.0,
            f64::MAX
        ),
        0,
    );
    assert_eq!(accepted.map(f64::to_bits), [0; 3]);
    assert_eq!(
        step(
            &[1.0; 3],
            &[0.0, f64::MAX, -300.0],
            &mut accepted,
            300.0,
            0.0
        ),
        0
    );
    assert_eq!(accepted, [0.0; 3]);
    assert_eq!(
        step(&[0.0; 3], &[0.0, 0.0, -301.0], &mut accepted, 300.0, 0.0),
        INVALID
    );
    assert_eq!(
        step(&[0.0, 0.0, -1.0], &[0.0; 3], &mut accepted, 300.0, 0.0),
        INVALID
    );
    assert_eq!(
        step(&[0.0; 3], &[0.0; 3], &mut accepted, -0.1, 1.0),
        INVALID
    );
}

#[test]
fn dissimilar_magnitudes_do_not_lose_a_representable_product() {
    let mass_absorption = normal_power(-900);
    let mut accepted = [0.0];
    assert_eq!(
        step(
            &[mass_absorption],
            &[normal_power(-500)],
            &mut accepted,
            normal_power(1000),
            mass_absorption,
        ),
        0,
    );
    // d / T_ref underflows, but 4*d*T_ref^3*rho*kMass is Sigma/pi times 2^702.
    assert_eq!(accepted[0], SIGMA_OVER_PI * normal_power(702));

    let opacity_factor = normal_power(900);
    assert_eq!(
        step(
            &[opacity_factor],
            &[normal_power(-450)],
            &mut accepted,
            0.0,
            opacity_factor
        ),
        0,
    );
    // The opacity and the quartic would overflow and underflow separately.
    assert_eq!(accepted[0], SIGMA_OVER_PI);
}

#[test]
fn handles_subnormal_positive_inputs_and_outputs() {
    let min_subnormal = f64::from_bits(1);
    let mut accepted = [0.0];
    assert_eq!(
        step(
            &[1.0],
            &[normal_power(300)],
            &mut accepted,
            0.0,
            min_subnormal
        ),
        0
    );
    assert_eq!(accepted[0], SIGMA_OVER_PI * normal_power(126));
    assert_eq!(
        step(&[1.0], &[normal_power(-262)], &mut accepted, 0.0, 1.0),
        0
    );
    assert_eq!(accepted[0], SIGMA_OVER_PI * f64::from_bits(1 << 26));
    assert!(accepted[0].is_subnormal());
    assert_eq!(
        step(&[1.0], &[normal_power(-310)], &mut accepted, 0.0, 1.0),
        0
    );
    assert_eq!(accepted[0].to_bits(), 0);
}

#[test]
fn refuses_late_overflow_and_malformed_values_without_publishing() {
    let prior = [-0.0, 11.0, 2.0];
    let mut accepted = prior;
    assert_eq!(
        step(
            &[1.0, 1.0, f64::MAX],
            &[1.0, 2.0, f64::MAX],
            &mut accepted,
            300.0,
            1.0
        ),
        OVERFLOW,
    );
    assert_eq!(accepted.map(f64::to_bits), prior.map(f64::to_bits));
    assert_eq!(
        step(&[1.0; 3], &[1.0, 2.0, f64::NAN], &mut accepted, 300.0, 1.0),
        INVALID
    );
    assert_eq!(accepted.map(f64::to_bits), prior.map(f64::to_bits));
}

#[test]
fn overlapping_planes_refuse_without_publishing() {
    let mut values = [1.0; 8];
    let ptr = values.as_mut_ptr();
    let status = unsafe { flame_emission_step(ptr, ptr.add(2), ptr, ptr.add(6), 2, 300.0, 1.0) };
    assert_eq!(status, INVALID);
    assert_eq!(values, [1.0; 8]);
}
