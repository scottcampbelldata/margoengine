// Damping against the balance it must not move, and the decay it must give (KB-PHYS-DAMPKICK1).
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const DT: f32 = 1.0 / 60.0;
const G: f64 = 9.80665;
const LOCK_LINEAR_ROWS: u32 = JOINT_LOCK * 7;
const EPS: f64 = 1.0 / 16_777_216.0; // half an f32 ulp at 1.0

/// A ball of 1 kg, `length` out on a hinge about the tangent of a spindle turned about z at `spin` rad/s by its target each
/// step, started on Maxwell's balance w^2 L cos a = g with w x r and w z. Returns the arm's mean angle from straight down over
/// the last second of `steps`, and the balance, in radians.
fn spindle_ball(spin: f64, length: f64, inertia: f32, damping: [f32; 2], substeps: u32, steps: u32) -> (f64, f64) {
    let balance = (G / (spin * spin * length)).acos();
    let mut w = World::new(4, 4).unwrap();
    w.header_mut().gravity = [0.0, 0.0, -G as f32];
    w.header_mut().substeps = substeps;
    w.header_mut().adaptive_substeps = 0;
    let spindle = w.add_body(KINEMATIC_POSITION).unwrap();
    let ball = w.add_body(DYNAMIC).unwrap();
    let row = ball as usize;
    w.set_s(INVERSE_MASS, row, 1.0);
    w.set_v(INERTIA_X, row, v3(inertia, inertia, inertia));
    w.set_v(INVERSE_INERTIA_X, row, v3(1.0 / inertia, 1.0 / inertia, 1.0 / inertia));
    w.set_s(LINEAR_DAMPING, row, damping[0]);
    w.set_s(ANGULAR_DAMPING, row, damping[1]);
    w.set_u(FLAGS, row, w.flags(row) & !CAN_SLEEP);
    let r = v3((length * balance.sin()) as f32, 0.0, (-length * balance.cos()) as f32);
    w.set_pose(ball, r, Q::IDENTITY, false);
    w.set_v(LINEAR_X, row, v3(0.0, 0.0, spin as f32).cross(r));
    w.set_v(ANGULAR_X, row, v3(0.0, 0.0, spin as f32));
    let joint = w.add_joint(spindle, ball, LOCK_LINEAR_ROWS | JOINT_LOCK * (6 << 3)).unwrap();
    w.set_v(JOINT_ANCHOR_A_X, joint as usize, v3(0.0, 0.0, 0.0));
    w.set_v(JOINT_ANCHOR_B_X, joint as usize, r.scale(-1.0));
    w.set_joint_axis(joint, v3(0.0, 1.0, 0.0));
    let (mut sum, mut count) = (0.0f64, 0.0f64);
    for step in 1..=steps {
        let turn = (spin * step as f64 * DT as f64) as f32;
        w.set_target(spindle, v3(0.0, 0.0, 0.0), Q::from_rotation_vector(v3(0.0, 0.0, turn)));
        w.step(DT);
        if step + 60 > steps {
            let p = w.v(POSITION_X, row);
            let out = ((p.x as f64).powi(2) + (p.y as f64).powi(2)).sqrt();
            sum += out.atan2(-p.z as f64);
            count += 1.0;
        }
    }
    (sum / count, balance)
}

#[test]
fn damping_on_a_ball_spun_on_a_hinge_leaves_maxwell_s_balance_where_it_is() {
    // The drag -c v on a ball carried round on a hinge about the spindle's tangent points along the path, so along the hinge
    // axis: it has no moment about the hinge and the arm keeps w^2 L cos a = g. Damping taken with the forces, on the
    // kicked speed, cut gravity's swing kick by 1 / (1 + c h) before the joint's centripetal pull came, and the arm settled
    // where w^2 L cos a = g / (1 + c h): c h cot a too far out at first order, 0.633 degrees at c = 6 / s and 8 substeps
    // (0.622 measured). Taken as its own step on the speeds the joints have made consistent, the damping meets the swing
    // only as the substep ends it, so that first-order term must be gone; the bound is the split's next order,
    // (c h)^2 cot a, past the offset the same run has with no damping at all (which is KB-PHYS-SPINBIAS1's, not this).
    // Held for a light and a heavy ball, 8 and 32 substeps, a strong drag, and angular damping.
    let spin = 68.0 * std::f64::consts::TAU / 60.0;
    for (inertia, damping, substeps) in [
        (1e-2f32, [6.0f32, 0.0], 8u32),
        (1e-6, [6.0, 0.0], 8),
        (1e-2, [6.0, 0.0], 32),
        (1e-2, [30.0, 0.0], 8),
        (1e-2, [0.0, 6.0], 8),
    ] {
        let (free, balance) = spindle_ball(spin, 0.292, inertia, [0.0, 0.0], substeps, 600);
        let (damped, _) = spindle_ball(spin, 0.292, inertia, damping, substeps, 600);
        let ch = damping[0].max(damping[1]) as f64 / (60.0 * substeps as f64);
        let bound = ch * ch / balance.tan();
        let shift = damped - free;
        assert!(
            shift.abs() <= bound,
            "I {inertia}, damping {damping:?}, {substeps} substeps: the damping moved the arm {:.5} degrees, bound {:.5} (c h cot a {:.4})",
            shift.to_degrees(),
            bound.to_degrees(),
            (ch / balance.tan()).to_degrees()
        );
    }
}

#[test]
fn decay_is_e_to_the_minus_x_within_f32_rounding() {
    // Every result is the f64 series rounded once to f32: within half an f32 ulp of e^-x, plus the f64 series' own error far
    // below it, or the smallest subnormal where e^-x is that small.
    let mut x = 0.0f64;
    while x < 120.0 {
        let got = decay(x as f32) as f64;
        let exact = (-(x as f32 as f64)).exp();
        assert!((got - exact).abs() <= exact * EPS * 1.000_001 + 1.4e-45, "x {x}: {got} against {exact}");
        x += 0.013_7;
    }
    assert_eq!(decay(0.0), 1.0);
    assert_eq!(decay(-1.0), 1.0);
    assert_eq!(decay(f32::NAN), 1.0);
    assert_eq!(decay(800.0), 0.0);
    assert_eq!(decay(f32::INFINITY), 0.0);
}
