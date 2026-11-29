use super::*;

fn step<const N: usize>(
    current: &[f64; N],
    previous: &mut [f64; N],
    exposure: &mut [f64; N],
    reference: f64,
    dt: f64,
) -> i32 {
    let mut trial = [0.0; N];
    unsafe {
        solid_exposure_step(
            current.as_ptr(),
            previous.as_mut_ptr(),
            exposure.as_mut_ptr(),
            trial.as_mut_ptr(),
            N,
            reference,
            dt,
        )
    }
}

#[test]
fn integrates_both_crossing_directions_and_preserves_exposure_when_cooling() {
    let current = [320.0, 280.0, 330.0, 300.0, 299.0];
    let mut previous = [280.0, 320.0, 310.0, 310.0, 300.0];
    let mut exposure = [1.0, 1.0, 0.0, 0.0, 9.0];
    assert_eq!(step(&current, &mut previous, &mut exposure, 300.0, 2.0), 0);
    assert_eq!(previous, current);
    assert_eq!(exposure, [11.0, 11.0, 40.0, 10.0, 9.0]);

    let cool = [280.0; 5];
    assert_eq!(step(&cool, &mut previous, &mut exposure, 300.0, 1.0), 0);
    assert_eq!(previous, cool);
    assert_eq!(exposure, [16.0, 11.0, 49.0, 10.0, 9.0]);
    assert_eq!(step(&cool, &mut previous, &mut exposure, 300.0, 4.0), 0);
    assert_eq!(exposure, [16.0, 11.0, 49.0, 10.0, 9.0]);
}

#[test]
fn representable_exposure_survives_upper_range_midpoint_and_crossing() {
    let top = f64::MAX;
    let mut previous = [top, top / 2.0];
    let mut exposure = [0.0; 2];
    assert_eq!(step(&[top, 0.0], &mut previous, &mut exposure, 0.0, 1.0), 0);
    assert_eq!(exposure, [top, top / 4.0]);

    let mut previous = [top, 0.0];
    let mut exposure = [0.0; 2];
    assert_eq!(
        step(&[0.0, top], &mut previous, &mut exposure, top / 4.0, 3.0),
        0
    );
    assert_eq!(exposure[0], exposure[1]);
    assert!((exposure[0] / top - 27.0 / 32.0).abs() <= f64::EPSILON);
}

#[test]
fn subnormal_means_are_carried_through_integration_when_dt_is_large() {
    let quantum = f64::from_bits(1);
    let mut previous = [quantum, 0.0];
    let mut exposure = [0.0; 2];
    assert_eq!(
        step(&[0.0, quantum], &mut previous, &mut exposure, 0.0, f64::MAX),
        0
    );
    assert_eq!(exposure, [quantum * f64::MAX * 0.5; 2]);

    let mut previous = [2.0 * quantum, 0.0];
    let mut exposure = [0.0; 2];
    assert_eq!(
        step(
            &[0.0, 2.0 * quantum],
            &mut previous,
            &mut exposure,
            quantum,
            f64::MAX
        ),
        0
    );
    assert_eq!(exposure, [quantum * f64::MAX * 0.25; 2]);
}

#[test]
fn late_invalid_input_or_overflow_leaves_exposure_and_previous_bytes_unchanged() {
    let original_temperature = [-0.0, 330.0, 340.0];
    let original_exposure = [0.0, -0.0, f64::MAX];
    for (current, dt, code) in [
        ([300.0, 310.0, f64::NAN], 1.0, INVALID),
        ([300.0, 310.0, f64::MAX], 1.0, OVERFLOW),
        ([300.0, 310.0, f64::MAX], 3.0, OVERFLOW),
        ([300.0, 310.0, 200.0], 0.0, INVALID),
    ] {
        let mut previous = original_temperature;
        let mut exposure = original_exposure;
        assert_eq!(
            step(&current, &mut previous, &mut exposure, 300.0, dt),
            code
        );
        assert_eq!(
            previous.map(f64::to_bits),
            original_temperature.map(f64::to_bits)
        );
        assert_eq!(
            exposure.map(f64::to_bits),
            original_exposure.map(f64::to_bits)
        );
    }
}

#[test]
fn overlapping_planes_refuse_without_publishing() {
    let mut values = [300.0; 8];
    let ptr = values.as_mut_ptr();
    let status = unsafe { solid_exposure_step(ptr, ptr, ptr.add(2), ptr.add(4), 2, 300.0, 1.0) };
    assert_eq!(status, INVALID);
    assert_eq!(values, [300.0; 8]);
}
