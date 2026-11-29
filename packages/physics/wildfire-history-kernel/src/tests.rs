use super::*;

fn step<const N: usize>(
    archive: &[f64; N],
    accepted: &mut [f64; N],
    receipt: &mut Receipt,
    trial: &mut [f64; N],
    time: f64,
) -> i32 {
    unsafe {
        wildfire_history_step(
            archive.as_ptr(),
            accepted.as_mut_ptr(),
            receipt,
            trial.as_mut_ptr(),
            N,
            time,
        )
    }
}

#[test]
fn exact_boundary_distinguishes_accounted_observations_and_future_cells() {
    let t = 60.0_f64;
    let preceding = f64::from_bits(t.to_bits() - 1);
    let archive = [t, preceding, f64::INFINITY, 0.125, 300.0];
    let snapshot = archive.map(f64::to_bits);
    let mut accepted = [0.0; 5];
    let mut receipt = [0.0; 2];
    let mut trial = [0.0; 5];
    assert_eq!(
        step(&archive, &mut accepted, &mut receipt, &mut trial, t),
        0
    );
    assert_eq!(accepted, [0.0, t - preceding, -1.0, 59.875, -1.0]);
    assert_eq!(receipt, [t, 3.0]);

    // Rewind to the last representable instant before the observation.
    assert_eq!(
        step(&archive, &mut accepted, &mut receipt, &mut trial, preceding),
        0
    );
    assert_eq!(accepted, [-1.0, 0.0, -1.0, preceding - 0.125, -1.0]);
    assert_eq!(receipt, [preceding, 2.0]);
    assert_eq!(archive.map(f64::to_bits), snapshot);
}

#[test]
fn canonicalizes_observed_zero_and_preserves_subnormal_or_maximum_elapsed_values() {
    let tiny = f64::from_bits(1);
    let archive = [0.0, -0.0, tiny, 2.0 * tiny, f64::MAX, f64::INFINITY];
    let mut accepted = [0.0; 6];
    let mut receipt = [0.0; 2];
    let mut trial = [0.0; 6];
    assert_eq!(
        step(&archive, &mut accepted, &mut receipt, &mut trial, -0.0),
        0
    );
    assert_eq!(accepted, [0.0, 0.0, -1.0, -1.0, -1.0, -1.0]);
    assert_eq!([accepted[0].to_bits(), accepted[1].to_bits()], [0; 2]);
    assert_eq!(
        receipt.map(f64::to_bits),
        [(-0.0_f64).to_bits(), (2.0_f64).to_bits()]
    );
    assert_eq!(
        step(
            &archive,
            &mut accepted,
            &mut receipt,
            &mut trial,
            2.0 * tiny
        ),
        0
    );
    assert_eq!(
        accepted.map(f64::to_bits),
        [2, 2, 1, 0, (-1.0_f64).to_bits(), (-1.0_f64).to_bits()]
    );
    assert_eq!(receipt, [2.0 * tiny, 4.0]);
    assert_eq!(
        step(&archive, &mut accepted, &mut receipt, &mut trial, f64::MAX),
        0
    );
    assert_eq!(
        accepted,
        [f64::MAX, f64::MAX, f64::MAX, f64::MAX, 0.0, -1.0]
    );
    assert_eq!(receipt, [f64::MAX, 5.0]);
}

#[test]
fn refuses_late_invalid_observations_without_publishing_ages_or_receipts() {
    let original_age = [-0.0, 1.0, -1.0, 3.0, f64::MAX];
    let original_receipt = [-0.0, 4.0];
    let mut accepted = original_age;
    let mut receipt = original_receipt;
    for bad in [f64::NAN, f64::NEG_INFINITY, -1.0, -f64::from_bits(1)] {
        let archive = [30.0, f64::INFINITY, 10.0, 70.0, bad];
        let mut trial = [500.0; 5];
        assert_eq!(
            step(&archive, &mut accepted, &mut receipt, &mut trial, 60.0),
            INVALID
        );
        assert_eq!(trial[0], 30.0, "valid prefix was computed into scratch");
        assert_eq!(accepted.map(f64::to_bits), original_age.map(f64::to_bits));
        assert_eq!(
            receipt.map(f64::to_bits),
            original_receipt.map(f64::to_bits)
        );
    }
}

#[test]
fn refuses_invalid_cursor_bad_count_and_receipt_aliases() {
    let archive = [0.0, 1.0, 2.0];
    let mut accepted = [3.0; 3];
    let mut receipt = [4.0; 2];
    let mut trial = [5.0; 3];
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1.0] {
        assert_eq!(
            step(&archive, &mut accepted, &mut receipt, &mut trial, bad),
            INVALID
        );
    }
    let bank = accepted.as_mut_ptr();
    assert_eq!(
        unsafe {
            wildfire_history_step(
                archive.as_ptr(),
                bank,
                bank.cast(),
                trial.as_mut_ptr(),
                3,
                1.0,
            )
        },
        INVALID,
    );
    assert_eq!(
        unsafe {
            wildfire_history_step(
                archive.as_ptr(),
                accepted.as_mut_ptr(),
                &mut receipt,
                trial.as_mut_ptr(),
                usize::MAX,
                1.0,
            )
        },
        INVALID,
    );
    assert_eq!(accepted, [3.0; 3]);
    assert_eq!(receipt, [4.0; 2]);
}

#[test]
fn empty_archive_commits_a_zero_count_receipt() {
    let empty = core::ptr::null_mut();
    let mut receipt = [7.0; 2];
    assert_eq!(
        unsafe { wildfire_history_step(empty, empty, &mut receipt, empty, 0, 0.25) },
        0
    );
    assert_eq!(receipt, [0.25, 0.0]);
    assert_eq!(
        unsafe { wildfire_history_step(empty, empty, core::ptr::null_mut(), empty, 0, 0.25) },
        INVALID,
    );
}
