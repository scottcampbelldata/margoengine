use super::*;

const CONFIG: Config = [512.0, 64.0, 8192.0, 256.0, 4096.0, 128.0, 0.25];
const SUPPORT: Drive = [1.75, 0.0, 0.0, 0.0];
const REST: State = [1.1875, 0.0, 1.3125, 0.0, 0.0, 0.0];
const DT: f64 = 1.0 / 32.0;
const GRAVITY: f64 = -8.0;

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() <= 4e-13, "{actual} != {expected}");
}

#[test]
fn loaded_and_unladen_static_equilibria_support_their_own_weight() {
    let [h, vh, r, vr, p, q] = solve(REST, CONFIG, SUPPORT, DT, GRAVITY * DT, 0.0).unwrap();
    close(h, REST[0]);
    close(vh, 0.0);
    close(r, REST[2]);
    close(vr, 0.0);
    close(p, 144.0);
    close(q, 16.0);

    let mut config = CONFIG;
    config[1] = 0.0;
    let unladen = [1.25, 0.0, 0.1, 17.0, 0.0, 0.0];
    let [h, vh, r, vr, p, q] = solve(unladen, config, SUPPORT, DT, GRAVITY * DT, 0.0).unwrap();
    close(h, 1.25);
    close(vh, 0.0);
    close(p, 128.0);
    assert_eq!([r, vr, q], [h + config[6], vh, 0.0]);
}

#[test]
fn each_reaction_obeys_the_implicit_end_state_and_the_saddle_impulse_is_reciprocal() {
    let [mh, mr, kh, ch, kr, cr, gap] = CONFIG;
    let state = [1.19, 0.08, 1.31, -0.05, 0.0, 0.0];
    let [h, vh, r, vr, p, q] = solve(
        state,
        CONFIG,
        [1.75, 0.04, 1.0, core::f64::consts::TAU / 8.0],
        DT,
        GRAVITY * DT,
        -0.125,
    )
    .unwrap();
    // omega*time + phase = 0 exactly: height is 1.75 m and target speed is A*omega.
    close(
        p,
        DT * (kh * (1.75 - h) + ch * (0.04 * core::f64::consts::TAU - vh)),
    );
    close(q, DT * (kr * (h + gap - r) + cr * (vh - vr)));
    close(h, state[0] + DT * vh);
    close(r, state[2] + DT * vr);
    close(mh * (vh - state[1] - GRAVITY * DT), p - q);
    close(mr * (vr - state[3] - GRAVITY * DT), q);
    close(
        mh * (vh - state[1]) + mr * (vr - state[3]),
        p + (mh + mr) * GRAVITY * DT,
    );
}

#[test]
fn tiny_positive_rider_mass_retains_the_loaded_equations_without_inverse_overflow() {
    let mut config = CONFIG;
    config[1] = 1e-310;
    let carried = [1.25, 0.0, 1.50, 0.0, 0.0, 0.0];
    let [h, vh, r, vr, p, q] = solve(carried, config, SUPPORT, DT, GRAVITY * DT, 0.0).unwrap();
    assert!(q.is_subnormal() && q > 0.0);
    close(q / config[1], 0.25);
    close(h, carried[0]);
    close(vh, 0.0);
    close(r, carried[2]);
    close(vr, 0.0);
    close(p, 128.0);
}

#[test]
fn extended_drive_reduces_angles_in_the_same_pinned_period() {
    let phase = 3_000_000.25;
    let full = solve(
        REST,
        CONFIG,
        [1.75, 0.04, 0.0, phase],
        DT,
        GRAVITY * DT,
        0.0,
    );
    let wrapped = solve(
        REST,
        CONFIG,
        [1.75, 0.04, 0.0, phase % core::f64::consts::TAU],
        DT,
        GRAVITY * DT,
        0.0,
    );
    assert!(full.is_ok());
    assert_eq!(full, wrapped);

    let drive = [1.75, 0.01, 1.25, 0.375];
    let near = solve(REST, CONFIG, drive, DT, GRAVITY * DT, 0.25).unwrap();
    let later = solve(REST, CONFIG, drive, DT, GRAVITY * DT, 1_099_511_627_776.25).unwrap();
    assert_eq!(near.map(f64::to_bits), later.map(f64::to_bits));

    assert_eq!(
        solve(
            REST,
            CONFIG,
            [1.75, 0.04, f64::MAX, 0.0],
            DT,
            GRAVITY * DT,
            2.0
        ),
        Err(INVALID)
    );
}

#[test]
fn unloaded_contact_refuses_the_batch_and_leaves_the_accepted_page_untouched() {
    let separated = [REST[0], REST[1], REST[2] + 0.5, REST[3], REST[4], REST[5]];
    let accepted = [REST, separated];
    let mut trial = [[0.0; 6]; 2];
    let config = [CONFIG; 2];
    let drive = [SUPPORT; 2];
    let result = unsafe {
        rider_seat_step(
            accepted.as_ptr(),
            trial.as_mut_ptr(),
            config.as_ptr(),
            drive.as_ptr(),
            2,
            DT,
            GRAVITY,
            0.0,
        )
    };
    assert_eq!(result, UNLOADING);
    assert_eq!(accepted, [REST, separated]);
    assert_eq!(trial[1], [0.0; 6]);

    let unsupported = [2.25, 0.0, 2.50, 0.0, 0.0, 0.0];
    let mut unladen_cfg = CONFIG;
    unladen_cfg[1] = 0.0;
    assert_eq!(
        solve(unsupported, unladen_cfg, SUPPORT, DT, 0.0, 0.0),
        Err(UNLOADING)
    );
}
