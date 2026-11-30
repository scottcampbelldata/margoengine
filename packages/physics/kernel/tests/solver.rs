// The contact solver against what mechanics says. Each proof runs with sleeping on and with it off, as sleeping can hide a
// body that would not have stayed. All on the world's defaults: 8 substeps, 2 passes, 120 Hz.
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::solver::soft;
use margoengine_physics_kernel::world::{NONE, World};

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;

fn world(bodies: u32) -> World {
    World::new(bodies, bodies).unwrap()
}
fn floor(w: &mut World) -> u32 {
    let body = w.add_body(FIXED).unwrap();
    w.add_collider(body, SHAPE_BOX, [50.0, 0.5, 50.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, body as usize, v3(0.0, -0.5, 0.0));
    body
}
fn no_sleep(w: &mut World, body: u32) {
    w.set_u(FLAGS, body as usize, w.flags(body as usize) & !CAN_SLEEP);
}
fn block(w: &mut World, half: [f32; 3], at: V3, density: f32, sleep: bool) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    w.add_collider(body, SHAPE_BOX, half, [0.0; 3], IDENTITY, density).unwrap();
    w.set_v(POSITION_X, body as usize, at);
    if !sleep {
        no_sleep(w, body);
    }
    body
}
fn ball(w: &mut World, at: V3, sleep: bool) -> (u32, u32) {
    let body = w.add_body(DYNAMIC).unwrap();
    let collider = w.add_collider(body, SHAPE_BALL, [0.5, 0.0, 0.0], [0.0; 3], IDENTITY, 1.0).unwrap();
    w.set_v(POSITION_X, body as usize, at);
    if !sleep {
        no_sleep(w, body);
    }
    (body, collider)
}
fn size(v: V3) -> f32 {
    v.dot(v).sqrt()
}
/// The deepest overlap the points found at the start of the last step.
fn deepest(w: &World) -> f32 {
    let mut most = 0.0f32;
    for row in 0..w.header().pair_rows as usize {
        if w.uu(PAIR_A, row) != NONE {
            for k in 0..w.uu(PAIR_CONTACTS, row) as usize {
                most = most.min(w.s(CONTACT_SEPARATION, row * MANIFOLD + k));
            }
        }
    }
    -most
}
/// Gravity turned by a slope of this tangent, in place of turning the floor: the floor stays a plain box.
fn slope(w: &mut World, tangent: f32) {
    let c = 1.0 / (1.0 + tangent * tangent).sqrt();
    w.header_mut().gravity = [9.81 * tangent * c, -9.81 * c, 0.0];
}

#[test]
fn the_soft_coefficients_are_the_implicit_spring_of_their_definition() {
    // An implicit step of x'' = -k x - c x' with k = w^2 and c = 2 zeta w, at unit mass from rest at x: the new velocity is
    // v' = -h k x / (1 + h c + h^2 k), by hand. The solver's impulse from rest must be that velocity.
    let (hertz, zeta, h) = (30.0f64, 0.7f64, 1.0f64 / 240.0);
    let omega = 2.0 * std::f64::consts::PI * hertz;
    let (k, c) = (omega * omega, 2.0 * zeta * omega);
    let x = -0.01;
    let expected = -h * k * x / (1.0 + h * c + h * h * k);
    let s = soft(hertz as f32, zeta as f32, h as f32);
    let got = -(s.mass_scale as f64) * (s.bias_rate as f64 * x);
    assert!((got - expected).abs() < 1e-6, "{got} {expected}");
}

#[test]
fn a_box_at_rest_does_not_drift_in_ten_seconds() {
    for sleep in [true, false] {
        let mut w = world(2);
        floor(&mut w);
        let body = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 0.5, 0.0), 1.0, sleep);
        // A box set down at rest is under the threshold from its first step, so its first window of 0.5 s is enough: energy
        // that rises only by rounding must not start a second one (`NOISE` in island.rs; without it this sleeps at 60).
        for _ in 0..30 {
            w.step(DT);
        }
        assert_eq!(w.flags(body as usize) & SLEEPING != 0, sleep, "asleep when its first window ends, and only if it may");
        for _ in 0..30 {
            w.step(DT);
        }
        let settled = w.v(POSITION_X, body as usize);
        for _ in 0..600 {
            w.step(DT);
        }
        let drift = size(w.v(POSITION_X, body as usize).sub(settled));
        // Asleep it is exactly still; awake the solver's rounding moves it under a micrometre, and that is the bound.
        if sleep {
            assert_eq!(drift, 0.0);
            assert!(w.flags(body as usize) & SLEEPING != 0);
        } else {
            assert!(drift < 1e-6, "{drift}");
        }
        assert!(deepest(&w) < 0.0003);
    }
}

#[test]
fn a_pyramid_of_twenty_rows_stands_for_thirty_seconds_under_a_millimetre() {
    // 210 one-metre cubes of density 1, a row's cubes 5 cm apart, each row set on the one below.
    for sleep in [true, false] {
        let rows = 20;
        let mut w = world(rows * (rows + 1) / 2 + 1);
        floor(&mut w);
        let mut bodies = vec![];
        for row in 0..rows {
            for i in 0..rows - row {
                let x = (i as f32 - (rows - row - 1) as f32 * 0.5) * 1.05;
                let at = v3(x, 0.5 + row as f32, 0.0);
                bodies.push((block(&mut w, [0.5, 0.5, 0.5], at, 1.0, sleep), at));
            }
        }
        let mut worst = 0.0f32;
        for _ in 0..1800 {
            w.step(DT);
            worst = worst.max(deepest(&w));
        }
        let moved = bodies.iter().fold(0.0f32, |m, &(b, at)| m.max(size(w.v(POSITION_X, b as usize).sub(at))));
        assert!(worst < 0.001, "sleep {sleep}: deepest {worst}");
        assert!(moved < 0.01, "sleep {sleep}: moved {moved}");
        assert_eq!(w.header().awake == 0, sleep, "it must fall asleep exactly when it may");
    }
}

/// The harness pyramid at 4 substeps of one pass, `rows` rows of metre cubes touching side by side, 30 s: the fastest box at
/// the end, the farthest any box moved, and the step the world fell asleep at.
fn one_pass_pile(rows: usize, sleep: bool) -> (f32, f32, Option<usize>) {
    let mut w = world((rows * (rows + 1) / 2 + 1) as u32);
    w.header_mut().substeps = 4;
    w.header_mut().iterations = 1;
    floor(&mut w);
    let mut bodies = vec![];
    for row in 0..rows {
        for i in 0..rows - row {
            let at = v3(i as f32 - (rows - row - 1) as f32 * 0.5, 0.5 + row as f32, 0.0);
            bodies.push((block(&mut w, [0.5, 0.5, 0.5], at, 1.0, sleep), at));
        }
    }
    let mut asleep = None;
    for step in 0..1800 {
        w.step(DT);
        if asleep.is_none() && w.header().awake == 0 {
            asleep = Some(step);
        }
    }
    let fastest = bodies.iter().fold(0.0f32, |m, &(b, _)| m.max(size(w.v(LINEAR_X, b as usize))));
    let moved = bodies.iter().fold(0.0f32, |m, &(b, at)| m.max(size(w.v(POSITION_X, b as usize).sub(at))));
    (fastest, moved, asleep)
}

#[test]
fn a_pyramid_settles_at_one_pass_a_substep() {
    // 210 cubes. With every contact at a quarter of the substep rate one pass a substep left this pile rocking for good: its
    // fastest box at 0.278 m/s after 30 s with sleeping off, its top walked 0.27 m, and it never slept. A contact between two
    // movable bodies now takes the eighth of the rate unless a heavy one rests on a light one (`CHAIN_LOAD`).
    for sleep in [true, false] {
        let (fastest, moved, asleep) = one_pass_pile(20, sleep);
        assert!(fastest < 1e-3 && moved < 0.04, "sleep {sleep}: fastest {fastest} m/s at 30 s, moved {moved} m");
        if sleep {
            assert!(asleep.is_some_and(|s| s < 300), "asleep at step {asleep:?}");
        }
    }
}

#[test]
fn a_pyramid_of_thirty_rows_settles_at_one_pass_a_substep() {
    // 465 cubes, whose bottom pairs carry about 40 times a cube's weight: still under `CHAIN_LOAD`, so the whole pile takes the
    // eighth-rate spring and settles.
    for sleep in [true, false] {
        let (fastest, moved, asleep) = one_pass_pile(30, sleep);
        assert!(fastest < 1e-3 && moved < 0.1, "sleep {sleep}: fastest {fastest} m/s at 30 s, moved {moved} m");
        if sleep {
            assert!(asleep.is_some_and(|s| s < 300), "asleep at step {asleep:?}");
        }
    }
}

#[test]
fn a_heavy_box_stands_on_a_light_one() {
    // The light box is a metre cube of density 1 on the floor; the sag is the load over the contact's stiffness, which
    // follows the light box's mass (Catto 2011), so it grows with the ratio. The 1:1000 row also holds the manifold's turning
    // first point: solved from a fixed first point, the heavy box walks 3.3 mm in x and 3.8 mm in z.
    for sleep in [true, false] {
        for (ratio, sag) in [(1.0f32, 0.001f32), (100.0, 0.006), (1000.0, 0.05)] {
            let mut w = world(4);
            floor(&mut w);
            let light = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 0.5, 0.0), 1.0, sleep);
            let heavy = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 1.5, 0.0), ratio, sleep);
            for _ in 0..1200 {
                w.step(DT);
            }
            let top = w.v(POSITION_X, heavy as usize);
            assert!(top.y > 1.5 - sag && top.y < 1.5, "1:{ratio}: {top:?}");
            assert!(top.x.abs() < 1e-3 && top.z.abs() < 1e-3, "1:{ratio}: {top:?}");
            let bottom = w.v(POSITION_X, light as usize);
            assert!(bottom.x.abs() < 1e-3 && bottom.z.abs() < 1e-3, "1:{ratio}: {bottom:?}");
        }
    }
}

#[test]
fn a_ball_rolls_down_a_slope_at_five_sevenths_of_g_sin_t() {
    // A solid ball that rolls without slipping: a = 5/7 g sin t, which takes friction 2/7 tan t of the normal force.
    for sleep in [true, false] {
        for tangent in [0.1f32, 0.3, 0.5] {
            let mut w = world(2);
            floor(&mut w);
            slope(&mut w, tangent);
            let (body, _) = ball(&mut w, v3(0.0, 0.5, 0.0), sleep);
            for _ in 0..30 {
                w.step(DT);
            }
            // Measured 0.35 percent of the speed by 2.5 s, from the soft friction spring, not from the cone: the
            // speed and the rim must stay that close.
            let slip = |w: &World| w.v(LINEAR_X, body as usize).x + w.v(ANGULAR_X, body as usize).z * 0.5;
            let (before, slipped) = (w.v(LINEAR_X, body as usize).x, slip(&w));
            for _ in 0..120 {
                w.step(DT);
            }
            let after = w.v(LINEAR_X, body as usize).x;
            let ratio = (after - before) / 2.0 / (5.0 / 7.0 * w.header().gravity[0]);
            assert!((ratio - 1.0).abs() < 0.002, "{ratio}");
            assert!((slip(&w) - slipped).abs() < 0.005 * after, "slip went from {slipped} to {}", slip(&w));
        }
    }
}

#[test]
fn a_ball_rolls_from_rest_at_five_sevenths_of_g_sin_t_on_thirty_degrees() {
    // The point of a turning ball is where the ball meets the floor, not a point fixed in the ball: fixed in the ball it rose
    // r (1 - cos a) after a turn of a, read as an open gap from step 15, and the ball ran 1.0033 of 5/7 g sin t over its
    // first second at 30 degrees, 1.0021 over two (the bar is 0.2 percent).
    for (substeps, iterations) in [(8u32, 2u32), (4, 1)] {
        for tangent in [0.3f32, 0.57735, 0.7] {
            let mut w = world(2);
            w.header_mut().substeps = substeps;
            w.header_mut().iterations = iterations;
            floor(&mut w);
            slope(&mut w, tangent);
            let (body, _) = ball(&mut w, v3(0.0, 0.5, 0.0), false);
            let rolled = 5.0 / 7.0 * w.header().gravity[0];
            for (steps, seconds) in [(60, 1.0f32), (60, 2.0)] {
                for _ in 0..steps {
                    w.step(DT);
                }
                let ratio = w.v(LINEAR_X, body as usize).x / (rolled * seconds);
                assert!((ratio - 1.0).abs() < 0.002, "{substeps} x {iterations}, tan t {tangent}, {seconds} s: {ratio}");
            }
        }
    }
}

#[test]
fn a_block_slides_only_above_tan_t_equal_to_mu() {
    // Both surfaces take the default mu of 0.5. Below it the block must hold its place with sleeping off, not creep; above
    // it the acceleration is g cos t (tan t - mu).
    for sleep in [true, false] {
        for tangent in [0.1f32, 0.3, 0.45, 0.49, 0.51, 0.55, 0.6] {
            let mut w = world(2);
            floor(&mut w);
            slope(&mut w, tangent);
            let body = block(&mut w, [0.5, 0.25, 0.5], v3(0.0, 0.25, 0.0), 1.0, sleep);
            for _ in 0..300 {
                w.step(DT);
            }
            let (x, v) = (w.v(POSITION_X, body as usize).x, w.v(LINEAR_X, body as usize).x);
            for _ in 0..300 {
                w.step(DT);
            }
            let (moved, gained) = (w.v(POSITION_X, body as usize).x - x, w.v(LINEAR_X, body as usize).x - v);
            if tangent < 0.5 {
                assert!(moved.abs() < 1e-6, "tan {tangent}: crept {moved}");
            } else {
                let c = 1.0 / (1.0 + tangent * tangent).sqrt();
                let expected = 9.81 * c * (tangent - 0.5);
                assert!((gained / 5.0 - expected).abs() < 0.002, "tan {tangent}: {} against {expected}", gained / 5.0);
            }
        }
    }
}

#[test]
fn a_cube_released_on_a_slope_below_tan_t_equal_to_mu_holds_from_its_first_second() {
    // Inside the slop a point sank at a speed that followed its load, the downhill points three times the uphill ones, so the
    // cube tilted and its centre moved 2e-5 to 3.8e-5 m between 0.5 s and 2.5 s (the harness bar is 1e-6).
    for (substeps, iterations) in [(8u32, 2u32), (4, 1)] {
        for tangent in [0.36f32, 0.42, 0.47, 0.49] {
            let mut w = world(2);
            w.header_mut().substeps = substeps;
            w.header_mut().iterations = iterations;
            floor(&mut w);
            slope(&mut w, tangent);
            let body = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 0.5, 0.0), 1.0, false);
            for _ in 0..30 {
                w.step(DT);
            }
            let x = w.v(POSITION_X, body as usize).x;
            for _ in 0..120 {
                w.step(DT);
            }
            let moved = w.v(POSITION_X, body as usize).x - x;
            assert!(moved.abs() < 1e-6, "{substeps} x {iterations}, tan {tangent}: moved {moved}");
        }
    }
}

#[test]
fn a_block_slides_at_its_rate_from_release() {
    // Measured from 0.5 s to 2.5 s after release, as the harness does, for a cube and a flat block: a = g cos t (tan t - mu).
    // The relaxing pass once took friction's cone from the normal the soft pass left, short of the load by its impulse scale,
    // and the cube ran up to 0.008 m/s2 fast.
    for half_y in [0.5f32, 0.25] {
        for tangent in [0.51f32, 0.55, 0.6, 0.7, 0.85, 1.0] {
            let mut w = world(2);
            floor(&mut w);
            slope(&mut w, tangent);
            let body = block(&mut w, [0.5, half_y, 0.5], v3(0.0, half_y, 0.0), 1.0, false);
            for _ in 0..30 {
                w.step(DT);
            }
            let v = w.v(LINEAR_X, body as usize).x;
            for _ in 0..120 {
                w.step(DT);
            }
            let c = 1.0 / (1.0 + tangent * tangent).sqrt();
            let expected = 9.81 * c * (tangent - 0.5);
            let got = (w.v(LINEAR_X, body as usize).x - v) / 2.0;
            assert!((got - expected).abs() < 0.002, "half height {half_y}, tan {tangent}: {got} against {expected}");
        }
    }
}

#[test]
fn a_cube_dropped_flat_lands_flat() {
    // A unit cube falls flat onto the floor with no bounce: it must land and stay as it fell, not turned and not moved
    // sideways. From one sweep over its four points the first took the whole strike: from 8 m it spun at 0.64 rad/s, slid
    // at 0.34 m/s and came to rest 2.6 cm off, turned 1.7 degrees.
    for height in [0.5f32, 2.0, 8.0] {
        let mut w = world(2);
        floor(&mut w);
        let body = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 0.5 + height, 0.0), 1.0, false);
        let (mut spin, mut side, mut up) = (0.0f32, 0.0f32, 0.0f32);
        for _ in 0..240 {
            w.step(DT);
            let (v, o) = (w.v(LINEAR_X, body as usize), w.v(ANGULAR_X, body as usize));
            spin = spin.max(size(o));
            side = side.max((v.x * v.x + v.z * v.z).sqrt());
            up = up.max(v.y);
        }
        let (p, q) = (w.v(POSITION_X, body as usize), w.q(ROTATION_X, body as usize));
        assert!(spin < 1e-3 && side < 1e-3 && up < 1e-3, "from {height} m: spin {spin}, sideways {side}, up {up}");
        assert!(p.x.abs() < 1e-5 && p.z.abs() < 1e-5, "from {height} m: rests at {p:?}");
        assert!(q.x.abs() < 1e-5 && q.y.abs() < 1e-5 && q.z.abs() < 1e-5, "from {height} m: turned {q:?}");
    }
}

#[test]
fn a_ball_bounces_to_e_squared_of_its_drop() {
    for sleep in [true, false] {
        for e in [0.25f32, 0.5, 0.75, 1.0] {
            let mut w = world(2);
            floor(&mut w);
            let (body, collider) = ball(&mut w, v3(0.0, 2.5, 0.0), sleep);
            w.set_s(COLLIDER_RESTITUTION, collider as usize, e);
            w.set_u(COLLIDER_COMBINE, collider as usize, COMBINE_MAX << 2);
            let (mut top, mut rising) = (0.0f32, false);
            for _ in 0..300 {
                w.step(DT);
                let (y, v) = (w.v(POSITION_X, body as usize).y, w.v(LINEAR_X, body as usize).y);
                rising |= v > 0.0;
                if rising {
                    top = top.max(y);
                    if v < 0.0 {
                        break;
                    }
                }
            }
            let expected = 2.0 * e * e;
            assert!((top - 0.5 - expected).abs() < 0.005, "e {e}: {} against {expected}", top - 0.5);
        }
    }
}

#[test]
fn a_strike_passes_down_a_spaced_row_of_balls_and_makes_no_energy() {
    // Elastic balls of equal mass 2 mm apart: the struck ball stops and the next takes its speed, one pair at a time. A
    // strike noted inside the pushing pass bounced off both pairs of the middle ball and left -0.5, 0.5 and 1 (KB-PHYS-BOUNCECHAIN1).
    for gap in [0.002f32, 0.02] {
        let mut w = world(3);
        w.header_mut().gravity = [0.0, 0.0, 0.0];
        let balls: Vec<u32> = (0..3)
            .map(|i| {
                let (body, collider) = ball(&mut w, v3(i as f32 * (1.0 + gap) - if i == 0 { 0.05 } else { 0.0 }, 0.0, 0.0), false);
                w.set_s(COLLIDER_RESTITUTION, collider as usize, 1.0);
                w.set_s(COLLIDER_FRICTION, collider as usize, 0.0);
                w.set_u(COLLIDER_COMBINE, collider as usize, COMBINE_MAX << 2);
                body
            })
            .collect();
        w.set_v(LINEAR_X, balls[0] as usize, v3(1.0, 0.0, 0.0));
        for _ in 0..240 {
            w.step(DT);
        }
        let v: Vec<f32> = balls.iter().map(|&b| w.v(LINEAR_X, b as usize).x).collect();
        assert!(v[0].abs() < 1e-3 && v[1].abs() < 1e-3 && (v[2] - 1.0).abs() < 1e-3, "gap {gap}: {v:?}");
        assert!(v.iter().map(|x| x * x).sum::<f32>() <= 1.0 + 1e-5, "gap {gap}: energy grew, {v:?}");
    }
}

#[test]
fn a_ball_bounces_to_e_squared_at_four_substeps_of_one_pass() {
    // The cost of Rapier's and Box2D v3's defaults. A strike is seen while the gap is still open, and the speed of that moment
    // is short of the speed at the surface by what gravity adds over the gap: from 1 m at e 0.5 the first peak was 0.2432 m.
    for (height, e) in [(1.0f32, 0.5f32), (2.0, 0.5), (1.0, 0.75), (2.0, 0.25)] {
        let mut w = world(2);
        w.header_mut().substeps = 4;
        w.header_mut().iterations = 1;
        floor(&mut w);
        let (body, collider) = ball(&mut w, v3(0.0, 0.5 + height, 0.0), false);
        w.set_s(COLLIDER_RESTITUTION, collider as usize, e);
        w.set_u(COLLIDER_COMBINE, collider as usize, COMBINE_MAX << 2);
        let (mut top, mut rising) = (0.0f32, false);
        for _ in 0..300 {
            w.step(DT);
            let (y, v) = (w.v(POSITION_X, body as usize).y, w.v(LINEAR_X, body as usize).y);
            rising |= v > 0.0;
            if rising {
                top = top.max(y);
                if v < 0.0 {
                    break;
                }
            }
        }
        let expected = height * e * e;
        assert!((top - 0.5 - expected).abs() < 0.005, "from {height} m at e {e}: {} against {expected}", top - 0.5);
    }
}

#[test]
fn with_no_bounce_a_dropped_ball_stays_down() {
    let mut w = world(2);
    floor(&mut w);
    let (body, _) = ball(&mut w, v3(0.0, 2.5, 0.0), false);
    let mut highest = 0.0f32;
    for i in 0..200 {
        w.step(DT);
        if i > 50 {
            highest = highest.max(w.v(LINEAR_X, body as usize).y);
        }
    }
    assert!(highest < 1e-3, "{highest}");
}

#[test]
fn a_pair_mixes_its_surfaces_by_the_higher_rule() {
    let mix = |a: (f32, u32), b: (f32, u32)| {
        let mut w = world(2);
        let fixed = w.add_body(FIXED).unwrap();
        let first = w.add_collider(fixed, SHAPE_BOX, [5.0, 0.5, 5.0], [0.0; 3], IDENTITY, 0.0).unwrap();
        w.set_v(POSITION_X, fixed as usize, v3(0.0, -0.5, 0.0));
        let (_, second) = ball(&mut w, v3(0.0, 0.5, 0.0), true);
        for (c, (value, rule)) in [(first, a), (second, b)] {
            w.set_s(COLLIDER_FRICTION, c as usize, value);
            w.set_u(COLLIDER_COMBINE, c as usize, combine_bits(rule, COMBINE_AVERAGE));
        }
        w.step(DT);
        w.s(PAIR_FRICTION, 0)
    };
    assert!((mix((0.2, COMBINE_AVERAGE), (0.6, COMBINE_AVERAGE)) - 0.4).abs() < 1e-6);
    assert_eq!(mix((0.2, COMBINE_MIN), (0.6, COMBINE_AVERAGE)), 0.2);
    assert_eq!(mix((0.5, COMBINE_MIN), (0.5, COMBINE_MULTIPLY)), 0.25);
    assert_eq!(mix((0.2, COMBINE_MULTIPLY), (0.6, COMBINE_MAX)), 0.6);
    // The two newer rules sit above the others, and read as Rapier's docs write them.
    assert!((mix((0.3, COMBINE_CLAMPED_SUM), (0.4, COMBINE_MAX)) - 0.7).abs() < 1e-6, "clamped sum wins over max: 0.3 + 0.4");
    assert_eq!(mix((0.8, COMBINE_CLAMPED_SUM), (0.7, COMBINE_AVERAGE)), 1.0, "and the sum stops at 1");
    assert!((mix((0.2, COMBINE_GEOMETRIC_MEAN), (0.8, COMBINE_CLAMPED_SUM)) - 0.4).abs() < 1e-6, "the geometric mean wins over clamped sum: sqrt(0.16)");
    assert_eq!(mix((0.0, COMBINE_GEOMETRIC_MEAN), (0.9, COMBINE_AVERAGE)), 0.0, "a zero on either side gives zero");
    assert_eq!(combine_bits(COMBINE_MAX, COMBINE_MULTIPLY), 3 | (2 << 2));
    assert_eq!((friction_rule(combine_bits(COMBINE_GEOMETRIC_MEAN, COMBINE_CLAMPED_SUM)), restitution_rule(combine_bits(COMBINE_GEOMETRIC_MEAN, COMBINE_CLAMPED_SUM))), (COMBINE_GEOMETRIC_MEAN, COMBINE_CLAMPED_SUM));
}

#[test]
fn a_fast_ball_stops_on_the_floor_without_passing_through() {
    let mut w = world(2);
    floor(&mut w);
    let (body, _) = ball(&mut w, v3(0.0, 3.0, 0.0), false);
    w.set_v(LINEAR_X, body as usize, v3(0.0, -50.0, 0.0));
    for _ in 0..120 {
        w.step(DT);
        assert!(w.v(POSITION_X, body as usize).y > 0.45, "{:?}", w.v(POSITION_X, body as usize));
    }
    assert!((w.v(POSITION_X, body as usize).y - 0.5).abs() < 0.001);
}

#[test]
fn a_locked_axis_takes_no_contact_impulse() {
    // Locked along Y over a floor it overlaps: nothing may lift it, and its effective mass there must not divide by zero.
    let mut w = world(2);
    floor(&mut w);
    let body = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 0.45, 0.0), 1.0, false);
    w.set_u(FLAGS, body as usize, w.flags(body as usize) | (LOCK_LINEAR_X << 1) | LOCK_ANGULAR);
    for _ in 0..60 {
        w.step(DT);
    }
    let at = w.v(POSITION_X, body as usize);
    assert_eq!(at.y, 0.45);
    assert!(at.x.is_finite() && at.z.is_finite());
}

#[test]
fn a_moving_platform_carries_what_stands_on_it() {
    // A scripted platform at 1 m/s: friction must bring the box up to it and hold it there.
    let mut w = world(2);
    let platform = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.add_collider(platform, SHAPE_BOX, [20.0, 0.5, 20.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, platform as usize, v3(0.0, -0.5, 0.0));
    w.set_v(LINEAR_X, platform as usize, v3(1.0, 0.0, 0.0));
    let body = block(&mut w, [0.5, 0.5, 0.5], v3(0.0, 0.5, 0.0), 1.0, false);
    for _ in 0..300 {
        w.step(DT);
    }
    assert!((w.v(LINEAR_X, body as usize).x - 1.0).abs() < 1e-3, "{:?}", w.v(LINEAR_X, body as usize));
    assert_eq!(w.v(LINEAR_X, platform as usize).x, 1.0, "nothing pushes a scripted body");
}

#[test]
fn two_bodies_meeting_keep_their_momentum() {
    let mut w = world(2);
    w.header_mut().gravity = [0.0; 3];
    let (a, _) = ball(&mut w, v3(-2.0, 0.0, 0.0), false);
    let (b, _) = ball(&mut w, v3(2.0, 0.0, 0.0), false);
    w.set_v(LINEAR_X, a as usize, v3(3.0, 0.0, 0.0));
    w.set_v(LINEAR_X, b as usize, v3(-1.0, 0.0, 0.0));
    for _ in 0..120 {
        w.step(DT);
    }
    let total = w.v(LINEAR_X, a as usize).add(w.v(LINEAR_X, b as usize));
    assert!((total.x - 2.0).abs() < 1e-4, "{total:?}");
}

#[test]
fn the_same_scene_runs_the_same_twice() {
    let run = || {
        let mut w = world(32);
        floor(&mut w);
        for i in 0..20 {
            block(&mut w, [0.5, 0.5, 0.5], v3((i % 3) as f32 * 0.3, 0.5 + i as f32 * 1.1, (i % 2) as f32 * 0.2), 1.0, true);
        }
        for _ in 0..300 {
            w.step(DT);
        }
        w.hash()
    };
    assert_eq!(run(), run());
}

/// The pile of `one_pass_pile`, sleeping off, under gravity `g` and with the block solver if `block`: its fastest box at the end of
/// each of `windows`, in seconds.
fn pile_over_time(rows: usize, g: f32, block: bool, windows: &[u32]) -> Vec<f32> {
    let mut w = world((rows * (rows + 1) / 2 + 1) as u32);
    w.header_mut().substeps = 4;
    w.header_mut().iterations = 1;
    w.header_mut().gravity = [0.0, -g, 0.0];
    w.header_mut().block_solver = block as u32;
    floor(&mut w);
    let mut bodies = vec![];
    for row in 0..rows {
        for i in 0..rows - row {
            let at = v3(i as f32 - (rows - row - 1) as f32 * 0.5, 0.5 + row as f32, 0.0);
            bodies.push(block_at(&mut w, at));
        }
    }
    let mut fastest = vec![];
    let mut step = 0;
    for &end in windows {
        while step < end * 60 {
            w.step(DT);
            step += 1;
        }
        fastest.push(bodies.iter().fold(0.0f32, |m, &b| m.max(size(w.v(LINEAR_X, b as usize)))));
    }
    fastest
}
fn block_at(w: &mut World, at: V3) -> u32 {
    block(w, [0.5, 0.5, 0.5], at, 1.0, false)
}

/// A pile at rest stays at rest: its fastest box under 1 mm/s at 30, 60 and 90 s and no faster at 90 than a quarter over what it
/// was at 30, so a slow growth shows long before it would leave the bound. Before an island took substeps fine enough to hold
/// its tipping modes (tilt.rs), the 30-row pile crept at 5.6 mm/s at 30 s under 9.80665 m/s^2 while it rested at 9.81, and the
/// 26- and 28-row piles crept at both (KB-PHYS-PILECREEP1).
fn holds_still(rows: usize, g: f32, block: bool) {
    let fastest = pile_over_time(rows, g, block, &[30, 60, 90]);
    println!("{rows} rows, g {g}, block {block}: fastest {fastest:?} m/s at 30, 60 and 90 s");
    for (k, &f) in fastest.iter().enumerate() {
        assert!(f < 1e-3, "{rows} rows, g {g}, block {block}: {f} m/s at {} s", 30 * (k + 1));
        assert!(f <= 1.25 * fastest[0], "{rows} rows, g {g}, block {block}: {f} m/s at {} s grew from {} at 30 s", 30 * (k + 1), fastest[0]);
    }
}

#[test]
fn a_pile_of_twenty_rows_holds_still_for_ninety_seconds() {
    for g in [9.81, 9.80665] {
        holds_still(20, g, false);
    }
}

#[test]
fn a_pile_of_thirty_rows_holds_still_for_ninety_seconds_at_either_gravity() {
    holds_still(30, 9.80665, false);
}

#[test]
fn a_pile_of_thirty_rows_holds_still_for_ninety_seconds_at_the_old_gravity() {
    holds_still(30, 9.81, false);
}

#[test]
fn the_block_solver_holds_a_pile_of_thirty_rows_still_for_ninety_seconds() {
    // At one pass a substep the exact block solve once let the apex box's z velocity grow from 0.003 m/s at 30 s to 0.07 at 60
    // and 150 by 90 (KB-PHYS-BLOCK1).
    holds_still(30, 9.80665, true);
}

#[test]
fn a_plate_rides_a_deck_turning_about_an_axis_far_away() {
    // A deck 140 m long pitching 4 degrees at 9 s about an axis through its middle, driven to its pose each step, and a plate
    // resting on it 60 m from the axis with friction of 0.5, five times what the pitch asks of it (0.1), for 36 s at the
    // world's 8 substeps. The slide was tallied from the speeds at the step's levers, which miss how the turning deck
    // carries the plate's anchor round (its w^2 r, always the same way): the plate slid 4 mm a pitch, 1.4 cm in 36 s. Tallied
    // as the move of each anchor's material points, it rides. (Over minutes a deck driven to its pose at one speed a step still makes the plate slip at each
    // step's change of speed, KB-PHYS-KINJUMP1, which a smooth path ends.) With the deck's levers turned with it each substep
    // (KB-PHYS-FINECONE1) the plate slid 3.1 mm here: at each step's start through each low of the pitch the deck drops away
    // from it, its points go light for a substep, and the relaxing pass let go of their anchors whole each time, 8 um a step.
    // An anchor that carries no load follows its body by its slide in that substep and keeps the rest (`cut_anchor`).
    let mut w = world(4);
    let deck = w.add_body(KINEMATIC_POSITION).unwrap();
    w.add_collider(deck, SHAPE_BOX, [70.0, 0.5, 8.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    // The deck's middle 60 m along x, the plate at the origin: 60 m from the axis, where its pose rounds to nothing that
    // matters (KB-PHYS-POSEROUND1 is rounding far out, not this).
    w.set_v(POSITION_X, deck as usize, v3(60.0, -0.5, 0.0));
    let plate = block(&mut w, [0.12, 0.01, 0.12], v3(0.0, 0.01, 0.0), 600.0, false);
    let (amplitude, omega) = (4.0f64.to_radians(), 2.0 * std::f64::consts::PI / 9.0);
    // The deck's pose: turned by theta about z through (0, -0.5, 0)... its centre, so the centre stays put.
    let pose = |t: f64| {
        let theta = amplitude * (omega * t).sin();
        Q { x: 0.0, y: 0.0, z: (theta / 2.0).sin() as f32, w: (theta / 2.0).cos() as f32 }
    };
    // Start the plate with the deck's motion at its place: theta' r across.
    let spin = amplitude * omega;
    w.set_v(ANGULAR_X, plate as usize, v3(0.0, 0.0, spin as f32));
    w.set_v(LINEAR_X, plate as usize, v3(0.0, (-60.0 * spin) as f32, 0.0));
    let local = |w: &World| {
        let q = w.q(ROTATION_X, deck as usize);
        q.conjugate().rotate(w.v(POSITION_X, plate as usize).sub(w.v(POSITION_X, deck as usize)))
    };
    let start = local(&w);
    let mut worst = 0.0f32;
    for i in 1..=(36 * 60) {
        w.set_q(TARGET_ROTATION_X, deck as usize, pose(i as f64 / 60.0));
        w.set_v(TARGET_X, deck as usize, v3(60.0, -0.5, 0.0));
        w.step(DT);
        let d = local(&w).sub(start);
        worst = worst.max((d.x * d.x + d.z * d.z).sqrt());
    }
    // Held, the plate keeps to its contacts' softness, a part of a millimetre, where it slid 1.4 cm.
    assert!(worst < 1e-3, "the plate slid {worst} m on the deck");
    println!("the plate stayed within {worst:e} m of its place, 60 m from the pitch axis");
}

#[test]
fn a_box_kicked_up_keeps_the_slide_it_made_while_it_bore_nothing() {
    // A box resting on a fixed floor with friction of 1 is kicked up at 0.03 m/s and along at 0.002 m/s. In the substep of the
    // kick its points bear nothing, so Coulomb's law gives them no friction and the box slides the kick's speed times the
    // substep, 4.17 um; from the next substep the points bear again and friction holds it there. The stick spring's stored
    // slide is capped at the cone (Biegert, Vowinckel and Meiburg 2017, eq. C.2), which is 0 with no load. With the anchors
    // of the light points kept whole through that substep (0abfaa7eef, KB-RAGDOLL-FINECONECELLS1), friction dragged the box
    // back to where it stood before the kick: 0.9 nm from it.
    let mut w = world(2);
    floor(&mut w);
    let box_ = block(&mut w, [0.2, 0.05, 0.2], v3(0.0, 0.05, 0.0), 500.0, false);
    for at in 0..2 {
        w.set_s(COLLIDER_FRICTION, at, 1.0);
    }
    for _ in 0..120 {
        w.step(DT);
    }
    let start = w.v(POSITION_X, box_ as usize);
    let (along, up) = (0.002f32, 0.03f32);
    let v = w.v(LINEAR_X, box_ as usize);
    w.set_v(LINEAR_X, box_ as usize, v3(v.x + along, v.y + up, v.z));
    for _ in 0..60 {
        w.step(DT);
    }
    let slide = w.v(POSITION_X, box_ as usize).x - start.x;
    let substep = DT / w.header().substeps as f32;
    assert!(
        (slide - along * substep).abs() < 0.01 * along * substep,
        "the box ended {slide} m along, where it slid {} m unloaded",
        along * substep
    );
    println!("the box kept {slide:e} m of the {:e} m it slid unloaded", along * substep);
}

#[test]
fn a_plate_rides_a_deck_on_a_smooth_path_for_minutes_at_any_substeps() {
    // The pitching deck of `a_plate_rides_a_deck_turning_about_an_axis_far_away`, given the spin it is to reach each target
    // with (SMOOTH_PATH): it moves along the cubic of its poses and spins, so its speed changes through the step and not at
    // its start. Driven to its pose at one speed a step, the plate slipped 3.6 mm in six minutes at 8 substeps
    // (KB-PHYS-KINJUMP1); on the smooth path it holds at 8 and 16. At 64 it slid 11.7 cm while the deck's levers stayed
    // those of the step's first pose, 2.3 mm/s off the speed of its point under the plate by the step's end, which the plate
    // snapped back from in one substep when the next step made its rows (KB-PHYS-FINECONE1); turned with the deck each
    // substep, they hold it at 32 and 64 as well.
    for substeps in [8u32, 16, 32, 64] {
        let mut w = world(4);
        w.header_mut().substeps = substeps;
        let deck = w.add_body(KINEMATIC_POSITION).unwrap();
        w.add_collider(deck, SHAPE_BOX, [70.0, 0.5, 8.0], [0.0; 3], IDENTITY, 0.0).unwrap();
        w.set_v(POSITION_X, deck as usize, v3(60.0, -0.5, 0.0));
        w.set_u(FLAGS, deck as usize, w.flags(deck as usize) | SMOOTH_PATH);
        let plate = block(&mut w, [0.12, 0.01, 0.12], v3(0.0, 0.01, 0.0), 600.0, false);
        let (amplitude, omega) = (4.0f64.to_radians(), 2.0 * std::f64::consts::PI / 9.0);
        let spin = |t: f64| (amplitude * omega * (omega * t).cos()) as f32;
        let pose = |t: f64| {
            let theta = amplitude * (omega * t).sin();
            Q { x: 0.0, y: 0.0, z: (theta / 2.0).sin() as f32, w: (theta / 2.0).cos() as f32 }
        };
        w.set_v(START_ANGULAR_X, deck as usize, v3(0.0, 0.0, spin(0.0)));
        w.set_v(ANGULAR_X, plate as usize, v3(0.0, 0.0, spin(0.0)));
        w.set_v(LINEAR_X, plate as usize, v3(0.0, -60.0 * spin(0.0), 0.0));
        let local = |w: &World| {
            let q = w.q(ROTATION_X, deck as usize);
            q.conjugate().rotate(w.v(POSITION_X, plate as usize).sub(w.v(POSITION_X, deck as usize)))
        };
        let start = local(&w);
        let mut worst = 0.0f32;
        for i in 1..=(360 * 60) {
            let t = i as f64 / 60.0;
            w.set_q(TARGET_ROTATION_X, deck as usize, pose(t));
            w.set_v(TARGET_X, deck as usize, v3(60.0, -0.5, 0.0));
            w.set_v(TARGET_ANGULAR_X, deck as usize, v3(0.0, 0.0, spin(t)));
            w.step(DT);
            let d = local(&w).sub(start);
            worst = worst.max((d.x * d.x + d.z * d.z).sqrt());
        }
        assert!(worst < 1e-3, "{substeps} substeps: the plate slid {worst} m on the deck in six minutes");
        println!("{substeps} substeps: the plate stayed within {worst:e} m over six minutes");
    }
}

#[test]
fn a_kinematic_body_on_a_smooth_path_lands_on_its_targets_and_moves_through_the_step_at_its_chords() {
    // Targets 1 m apart a step with speeds of 0 and 120 m/s at the ends (a start and a stop of a 60 m/s mean): its chords
    // over the substeps sum to the move, the first slow and the last fast, and it lands on each target exactly.
    let mut w = world(2);
    w.header_mut().substeps = 8;
    let body = w.add_body(KINEMATIC_POSITION).unwrap();
    w.add_collider(body, SHAPE_BALL, [0.1, 0.0, 0.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_u(FLAGS, body as usize, w.flags(body as usize) | SMOOTH_PATH);
    w.set_v(TARGET_X, body as usize, v3(1.0, 0.0, 0.0));
    w.set_v(TARGET_LINEAR_X, body as usize, v3(120.0, 0.0, 0.0));
    w.step(DT);
    assert_eq!(w.v(POSITION_X, body as usize), v3(1.0, 0.0, 0.0));
    assert_eq!(w.v(START_LINEAR_X, body as usize), v3(120.0, 0.0, 0.0), "the next step begins at the speed it arrived with");
    // The chords of that step, read back with the step's pose as its start: a cubic from rest to 120 m/s over 1 m.
    w.set_v(PREVIOUS_X, body as usize, v3(0.0, 0.0, 0.0));
    w.set_v(START_LINEAR_X, body as usize, v3(0.0, 0.0, 0.0));
    let h = DT / 8.0;
    let (mut sum, mut speeds) = (0.0f32, [0.0f32; 8]);
    for s in 0..8u32 {
        let (v, _) = w.smooth_velocity(body as usize, s, 8);
        speeds[s as usize] = v.x;
        sum += v.x * h;
    }
    assert!((sum - 1.0).abs() < 1e-5, "the chords move it {sum} m");
    assert!(speeds[0] < speeds[7] && speeds.windows(2).all(|p| p[0] <= p[1] + 1e-3), "{speeds:?}");
}

#[test]
fn a_smooth_path_spins_each_substep_by_the_turn_its_poses_make_when_its_axis_swings() {
    // Spun about z at the step's start and about x at its end, through a half radian about x: the path's rotation vector swings
    // through the step, and the turn its poses make over a substep, exp(b) exp(a)^-1, is not b - a (rotations do not
    // commute). The spin is the Baker-Campbell-Hausdorff series to third order, so what is left is fourth order,
    // under |a|^2 |b - a| / 12, and the rounding of the poses' quaternions, a few ten millionths of a radian. The plain
    // b - a misses by the cross term (a x b) / 2, ten to a hundred times that.
    let mut w = world(2);
    w.header_mut().substeps = 8;
    w.header_mut().step_dt = DT;
    let body = w.add_body(KINEMATIC_POSITION).unwrap() as usize;
    w.add_collider(body as u32, SHAPE_BOX, [1.0, 1.0, 1.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_u(FLAGS, body, w.flags(body) | SMOOTH_PATH);
    let (spin_start, spin_end, half) = (v3(0.0, 0.0, 30.0), v3(30.0, 0.0, 0.0), 0.25f32);
    w.set_v(START_ANGULAR_X, body, spin_start);
    w.set_v(TARGET_ANGULAR_X, body, spin_end);
    w.set_q(TARGET_ROTATION_X, body, Q { x: half.sin(), y: 0.0, z: 0.0, w: half.cos() });
    let turn = v3(2.0 * half, 0.0, 0.0);
    // The path's rotation vector at a share t of the step, in doubles' worth of care: the Hermite cubic of the step's turn.
    let path = |t: f32| turn.scale(t * t * (3.0 - 2.0 * t)).add(spin_start.scale(t * (t * t - 2.0 * t + 1.0) * DT)).add(spin_end.scale(t * t * (t - 1.0) * DT));
    let h = DT / 8.0;
    for s in 1..7u32 {
        let (_, _, before) = w.kinematic_pose(body, s - 1, 8);
        let (_, _, after) = w.kinematic_pose(body, s, 8);
        let mut r = after.mul(before.conjugate());
        if r.w < 0.0 {
            r = Q { x: -r.x, y: -r.y, z: -r.z, w: -r.w };
        }
        let made = r.to_rotation_vector();
        let (a, b) = (path(s as f32 / 8.0), path((s + 1) as f32 / 8.0));
        let bound = a.dot(a) * size(b.sub(a)) / 12.0 + 1e-6;
        let spun = w.smooth_velocity(body, s, 8).1.scale(h);
        assert!(size(made.sub(spun)) < bound, "substep {s}: spun {spun:?}, the poses turned {made:?}, bound {bound}");
        assert!(size(made.sub(b.sub(a))) > 10.0 * size(made.sub(spun)), "substep {s}: b - a would have done as well");
    }
}

#[test]
fn a_resting_depth_is_continuous_in_the_load_inside_and_past_the_slop() {
    // A 5 cm ball on a box, 60 Hz contacts, 3 mm of slop: whatever g, it rests at the slop plus the soft spring's give,
    // g / omega^2 (Catto 2011), wherever it settles. The rigid row inside the slop closed to the slop alone, so a ball that
    // settled a rounding short of it stayed there with no give: at 9.80665 and 9.82 it rested 6.9e-5 m higher than at 9.81,
    // a jump the load's fifth digit made (KB-PHYS-RESTDEPTH1). The bound is the small scene's of next-parameters.test.js,
    // 1e-7 m: the soft step's float32 rounding at this size (KB-PHYS-SOFTGIVE1), seven hundred times under the jump.
    let rest = |g: f32, from: f32| {
        let mut w = world(2);
        let fixed = w.add_body(FIXED).unwrap();
        w.add_collider(fixed, SHAPE_BOX, [2.0, 0.05, 2.0], [0.0; 3], IDENTITY, 0.0).unwrap();
        w.set_v(POSITION_X, fixed as usize, v3(0.0, -0.05, 0.0));
        let body = w.add_body(DYNAMIC).unwrap();
        w.add_collider(body, SHAPE_BALL, [0.05, 0.0, 0.0], [0.0; 3], IDENTITY, 1000.0).unwrap();
        w.set_v(POSITION_X, body as usize, v3(0.0, from, 0.0));
        no_sleep(&mut w, body);
        let header = w.header_mut();
        (header.gravity, header.contact_hertz, header.contact_slop) = ([0.0, -g, 0.0], 60.0, 0.003);
        for _ in 0..900 {
            w.step(DT);
        }
        0.05 - w.v(POSITION_X, body as usize).y - 0.003
    };
    let omega = 2.0 * std::f32::consts::PI * 60.0;
    for g in [2.0f32, 9.8, 9.80665, 9.81, 9.82, 9.9, 20.0] {
        // Dropped from 1 cm, set down inside the slop, and set down past it.
        for from in [0.06f32, 0.0475, 0.04698] {
            let (past, give) = (rest(g, from), g / (omega * omega));
            assert!((past - give).abs() < 1e-7, "g {g} from {from}: rests {past:e} past the slop, the give is {give:e}");
        }
    }
}

#[test]
fn a_ball_struck_at_a_gap_of_zero_takes_its_impulse_in_the_step_wherever_it_is() {
    // A 5 cm ball set exactly on the floor and struck down and along it leaves the step at what mechanics gives: stopped on
    // the floor, and rolling at 5/7 of its slide once friction can bring it there, else sliding with friction 0.5 of the
    // normal impulse taken (|vy| plus g dt). Such a point reads in the pushing pass as touching or as one unit of the last
    // place open, by how its sums round at the place it is, and so takes the slop's row or the speculative one; the relaxing
    // pass reads both as closed (KB-PHYS-LIGHTPLATE1) and meets the strike in the same substep, so the step's speeds do not
    // follow the rounding. With the call moved to the rounding, and with the relaxing pass as before LIGHTPLATE1, every
    // speed here came out the same to the bit. The bound is 16 units of the last place of the case's largest speed; the
    // worst measured is 2.1.
    let places = [0.0f32, 1.0, 10.0, f32::from_bits(10.0f32.to_bits() + 1), 37.7, 100.0, 270.0];
    let (r, mu, g) = (0.05f32, 0.5f32, 9.81f32);
    for adaptive in [0u32, 1] {
        for substeps in [1u32, 2, 4, 8, 16] {
            for x in places {
                for (vx, vy) in [(5.0f32, -3.0f32), (2.0, -0.5), (0.3, -0.2), (5.0, -20.0)] {
                    let mut w = world(2);
                    (w.header_mut().substeps, w.header_mut().adaptive_substeps) = (substeps, adaptive);
                    let fixed = w.add_body(FIXED).unwrap();
                    w.add_collider(fixed, SHAPE_BOX, [20.0, 0.5, 20.0], [0.0; 3], IDENTITY, 0.0).unwrap();
                    w.set_pose(fixed, v3(x, -0.5, 0.0), Q::IDENTITY, false);
                    let body = w.add_body(DYNAMIC).unwrap();
                    w.add_collider(body, SHAPE_BALL, [r, 0.0, 0.0], [0.0; 3], IDENTITY, 1000.0).unwrap();
                    w.update_mass(body);
                    no_sleep(&mut w, body);
                    w.set_pose(body, v3(x, r, 0.0), Q::IDENTITY, true);
                    w.set_v(LINEAR_X, body as usize, v3(vx, vy, 0.0));
                    w.step(DT);
                    let (v, spin) = (w.v(LINEAR_X, body as usize), w.v(ANGULAR_X, body as usize));
                    let pressed = -vy + g * DT;
                    let rolls = 2.0 / 7.0 * vx <= mu * pressed;
                    let slide = if rolls { 5.0 / 7.0 * vx } else { vx - mu * pressed };
                    let turn = if rolls { slide / r } else { mu * pressed / (0.4 * r) };
                    let bound = 16.0 * f32::EPSILON * vx.max(-vy);
                    let case = format!("{substeps} substeps (adaptive {adaptive}) at x = {x}, struck at ({vx}, {vy})");
                    assert!((v.x - slide).abs() <= bound && v.y.abs() <= bound && v.z.abs() <= bound, "{case}: leaves at {v:?}, mechanics gives {slide} along");
                    assert!((spin.z + turn).abs() <= bound / r && spin.x.abs() <= bound / r && spin.y.abs() <= bound / r, "{case}: spins {spin:?}, mechanics gives -{turn} about z");
                }
            }
        }
    }
}

#[test]
fn a_plate_held_near_its_friction_rides_a_deck_pitching_far_from_it() {
    // The smooth-path pitching deck of `a_plate_rides_a_deck_on_a_smooth_path_for_minutes_at_any_substeps`, the plate 60 m
    // from the axis, with friction 0.138: 1.3 times the most the pitch asks of it (its tilt, the turn's w^2 r and the swing
    // of its load, about 0.106). Its friction took one sweep over the four corners, whose shares came out uneven, so the
    // busiest corner met its own cone while the plate held 30 percent inside its own, and its anchor alone was cut; anchors
    // cut one corner at a time pushed against each other, and the plate slid 2.2 mm in 36 s (KB-PHYS-CONECUT1). With the
    // sweeps run until they settle it keeps to its contacts' softness, as at friction 0.5.
    let mut w = world(4);
    let deck = w.add_body(KINEMATIC_POSITION).unwrap();
    let floor = w.add_collider(deck, SHAPE_BOX, [70.0, 0.5, 8.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, deck as usize, v3(60.0, -0.5, 0.0));
    w.set_u(FLAGS, deck as usize, w.flags(deck as usize) | SMOOTH_PATH);
    let plate = w.add_body(DYNAMIC).unwrap();
    let top = w.add_collider(plate, SHAPE_BOX, [0.12, 0.01, 0.12], [0.0; 3], IDENTITY, 600.0).unwrap();
    w.set_v(POSITION_X, plate as usize, v3(0.0, 0.01, 0.0));
    no_sleep(&mut w, plate);
    for c in [floor, top] {
        w.set_s(COLLIDER_FRICTION, c as usize, 0.138);
    }
    let (amplitude, omega) = (4.0f64.to_radians(), 2.0 * std::f64::consts::PI / 9.0);
    let angle = |t: f64| amplitude * (omega * t + 1.0).sin();
    let spin = |t: f64| (amplitude * omega * (omega * t + 1.0).cos()) as f32;
    let pose = |t: f64| Q { x: 0.0, y: 0.0, z: (angle(t) / 2.0).sin() as f32, w: (angle(t) / 2.0).cos() as f32 };
    w.set_q(ROTATION_X, deck as usize, pose(0.0));
    w.set_v(START_ANGULAR_X, deck as usize, v3(0.0, 0.0, spin(0.0)));
    w.set_v(ANGULAR_X, deck as usize, v3(0.0, 0.0, spin(0.0)));
    // The plate starts on the deck at its place and speed: turned with it about the axis, moving at w across the 60 m arm.
    let (c, s) = (angle(0.0).cos() as f32, angle(0.0).sin() as f32);
    let arm = v3(-60.0 * c - 0.51 * s, -60.0 * s + 0.51 * c, 0.0);
    w.set_v(POSITION_X, plate as usize, v3(60.0, -0.5, 0.0).add(arm));
    w.set_q(ROTATION_X, plate as usize, pose(0.0));
    w.set_v(ANGULAR_X, plate as usize, v3(0.0, 0.0, spin(0.0)));
    w.set_v(LINEAR_X, plate as usize, v3(-spin(0.0) * arm.y, spin(0.0) * arm.x, 0.0));
    let local = |w: &World| {
        let q = w.q(ROTATION_X, deck as usize);
        q.conjugate().rotate(w.v(POSITION_X, plate as usize).sub(w.v(POSITION_X, deck as usize)))
    };
    let start = local(&w);
    let mut worst = 0.0f32;
    for i in 1..=(36 * 60) {
        let t = i as f64 / 60.0;
        w.set_q(TARGET_ROTATION_X, deck as usize, pose(t));
        w.set_v(TARGET_X, deck as usize, v3(60.0, -0.5, 0.0));
        w.set_v(TARGET_ANGULAR_X, deck as usize, v3(0.0, 0.0, spin(t)));
        w.step(DT);
        let d = local(&w).sub(start);
        worst = worst.max((d.x * d.x + d.z * d.z).sqrt());
    }
    assert!(worst < 1e-4, "the plate slid {worst} m on the deck at 1.3 times its friction demand");
    println!("the plate stayed within {worst:e} m of its place at 1.3 times its friction demand");
}

/// The storm deck of `packages/physics/tests/deck-props.test.js`, in doubles: a laker making way at 7.5 m/s, rolling 20 degrees
/// at 12 s, pitching 4 degrees at 9 s (phase 1) and heaving 2 m at 9 s (phase 0.4) about the crossing of its roll and pitch
/// axes, the props 60 m aft on the deck 4 m above the roll axis.
mod storm {
    pub const SPEED: f64 = 7.5;
    pub const SPOT: [f64; 3] = [-60.0, 4.0, 0.0];
    fn wave(amplitude: f64, period: f64, phase: f64, t: f64) -> f64 {
        amplitude * (2.0 * std::f64::consts::PI * t / period + phase).sin()
    }
    /// Roll about x after pitch about z: q_roll q_pitch, as [x, y, z, w].
    pub fn rotation(t: f64) -> [f64; 4] {
        let (roll, pitch) = (wave(20f64.to_radians(), 12.0, 0.0, t), wave(4f64.to_radians(), 9.0, 1.0, t));
        let (sx, cx, sz, cz) = ((roll / 2.0).sin(), (roll / 2.0).cos(), (pitch / 2.0).sin(), (pitch / 2.0).cos());
        [sx * cz, -sx * sz, cx * sz, cx * cz]
    }
    pub fn origin(t: f64) -> [f64; 3] {
        [SPEED * t, wave(2.0, 9.0, 0.4, t), 0.0]
    }
    pub fn rotate(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
        let [x, y, z, w] = q;
        let t = [2.0 * (y * v[2] - z * v[1]), 2.0 * (z * v[0] - x * v[2]), 2.0 * (x * v[1] - y * v[0])];
        [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]]
    }
    pub fn conjugate(q: [f64; 4]) -> [f64; 4] {
        [-q[0], -q[1], -q[2], q[3]]
    }
    /// A point fixed in the deck's frame, in the world.
    pub fn world_of(t: f64, p: [f64; 3]) -> [f64; 3] {
        let (r, o) = (rotate(rotation(t), p), origin(t));
        [o[0] + r[0], o[1] + r[1], o[2] + r[2]]
    }
    /// The velocity of a point fixed in the deck's frame, by a centred difference.
    pub fn velocity_of(t: f64, p: [f64; 3]) -> [f64; 3] {
        let (a, b, h) = (world_of(t + 1e-4, p), world_of(t - 1e-4, p), 2e-4);
        [(a[0] - b[0]) / h, (a[1] - b[1]) / h, (a[2] - b[2]) / h]
    }
    /// The deck's spin: the rotation vector of q(t + h) q(t - h)^-1 over 2 h.
    pub fn spin(t: f64) -> [f64; 3] {
        let h = 1e-4;
        let (a, b) = (rotation(t + h), conjugate(rotation(t - h)));
        let x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1];
        let y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
        let z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3];
        let w = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
        let n = (x * x + y * y + z * z).sqrt();
        let angle = 2.0 * n.atan2(w);
        let s = if n > 0.0 { angle / (2.0 * h) / n } else { 0.0 };
        [x * s, y * s, z * s]
    }
    /// The most friction the spot asks over [0, seconds]: max |f across| / f into the deck, f = R^T (a - g).
    pub fn demand(seconds: f64) -> f64 {
        let (h, mut most, mut t) = (1e-3, 0.0f64, 0.0);
        while t <= seconds {
            let (a, b, c) = (world_of(t - h, SPOT), world_of(t, SPOT), world_of(t + h, SPOT));
            let acc: Vec<f64> = (0..3).map(|k| (a[k] - 2.0 * b[k] + c[k]) / (h * h)).collect();
            let f = rotate(conjugate(rotation(t)), [acc[0], acc[1] + 9.81, acc[2]]);
            most = most.max(f[0].hypot(f[2]) / f[1]);
            t += 0.01;
        }
        most
    }
}

/// Rides one prop on the storm deck for `seconds` at the world's substeps: `parts` are its box colliders (half extents and
/// offset from the body), the body's centre `lift` above the deck, all at friction `mu`. Returns the most the prop moved
/// across the deck and the most its up axis turned from the deck's.
fn ride_storm(parts: &[([f32; 3], [f32; 3])], lift: f64, mu: f32, seconds: u32) -> (f64, f64) {
    use storm::*;
    let f = |v: [f64; 3]| v3(v[0] as f32, v[1] as f32, v[2] as f32);
    let q32 = |q: [f64; 4]| Q { x: q[0] as f32, y: q[1] as f32, z: q[2] as f32, w: q[3] as f32 };
    let mut w = World::new(4, 8).unwrap();
    let centre = [0.0, SPOT[1] - 0.5, 0.0];
    let deck = w.add_body(KINEMATIC_POSITION).unwrap();
    let floor = w.add_collider(deck, SHAPE_BOX, [70.0, 0.5, 8.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_s(COLLIDER_FRICTION, floor as usize, mu);
    w.set_u(FLAGS, deck as usize, w.flags(deck as usize) | SMOOTH_PATH);
    w.set_v(POSITION_X, deck as usize, f(world_of(0.0, centre)));
    w.set_q(ROTATION_X, deck as usize, q32(rotation(0.0)));
    for (velocity, turning) in [(LINEAR_X, ANGULAR_X), (START_LINEAR_X, START_ANGULAR_X)] {
        w.set_v(velocity, deck as usize, f(velocity_of(0.0, centre)));
        w.set_v(turning, deck as usize, f(spin(0.0)));
    }
    let prop = w.add_body(DYNAMIC).unwrap();
    for (half, offset) in parts {
        let c = w.add_collider(prop, SHAPE_BOX, *half, *offset, IDENTITY, 600.0).unwrap();
        w.set_s(COLLIDER_FRICTION, c as usize, mu);
    }
    no_sleep(&mut w, prop);
    let at = [SPOT[0], SPOT[1] + lift, SPOT[2]];
    w.set_v(POSITION_X, prop as usize, f(world_of(0.0, at)));
    w.set_q(ROTATION_X, prop as usize, q32(rotation(0.0)));
    w.set_v(LINEAR_X, prop as usize, f(velocity_of(0.0, at)));
    w.set_v(ANGULAR_X, prop as usize, f(spin(0.0)));
    let local = |w: &World, t: f64| {
        let p = w.v(POSITION_X, prop as usize);
        let o = origin(t);
        rotate(conjugate(rotation(t)), [p.x as f64 - o[0], p.y as f64 - o[1], p.z as f64 - o[2]])
    };
    let placed = local(&w, 0.0);
    let (mut moved, mut turned) = (0.0f64, 0.0f64);
    for i in 1..=(seconds * 60) {
        let t = i as f64 / 60.0;
        w.set_v(TARGET_X, deck as usize, f(world_of(t, centre)));
        w.set_q(TARGET_ROTATION_X, deck as usize, q32(rotation(t)));
        w.set_v(TARGET_LINEAR_X, deck as usize, f(velocity_of(t, centre)));
        w.set_v(TARGET_ANGULAR_X, deck as usize, f(spin(t)));
        w.step(DT);
        let p = local(&w, t);
        moved = moved.max((p[0] - placed[0]).hypot(p[2] - placed[2]));
        let up = w.q(ROTATION_X, prop as usize).rotate(v3(0.0, 1.0, 0.0));
        let deck_up = rotate(rotation(t), [0.0, 1.0, 0.0]);
        let cos = up.x as f64 * deck_up[0] + up.y as f64 * deck_up[1] + up.z as f64 * deck_up[2];
        turned = turned.max(cos.min(1.0).acos());
    }
    (moved, turned)
}

#[test]
fn a_plate_cut_into_four_colliders_rides_the_storm_deck_as_one_collider_does() {
    // The plate of `deck-props.test.js` (0.24 m square, 2 cm thick) at 1.3 times the storm deck's friction demand, made of
    // one, two and four box colliders on one body, for 36 s at the world's 8 substeps. Each pair's friction was solved with a
    // cone of its own points: when the load swung, the pair solved first took the change, met its share of the cone while
    // the body's other pairs still held, and the relaxing pass cut its anchors, so the plate of two crept 7.2 mm and the
    // plate of four 10.5 mm where the plate of one held within 0.9 mm (KB-PHYS-MULTIPAIRCREEP1). The pairs between two
    // bodies now solve their friction as one patch, so a plate rides the same whatever it is cut into.
    let mu = (1.3 * storm::demand(36.0)) as f32;
    let one = [([0.12, 0.01, 0.12], [0.0; 3])];
    let two = [([0.06, 0.01, 0.12], [0.06, 0.0, 0.0]), ([0.06, 0.01, 0.12], [-0.06, 0.0, 0.0])];
    let four = [
        ([0.06, 0.01, 0.06], [0.06, 0.0, 0.06]),
        ([0.06, 0.01, 0.06], [-0.06, 0.0, 0.06]),
        ([0.06, 0.01, 0.06], [0.06, 0.0, -0.06]),
        ([0.06, 0.01, 0.06], [-0.06, 0.0, -0.06]),
    ];
    let moved: Vec<f64> = [&one[..], &two[..], &four[..]].iter().map(|parts| ride_storm(parts, 0.01, mu, 36).0).collect();
    println!("friction {mu}: the plate of one, two and four colliders moved {:e}, {:e} and {:e} m", moved[0], moved[1], moved[2]);
    for (k, m) in moved.iter().enumerate() {
        assert!(*m < 1e-3, "the plate of {} colliders moved {m} m on the storm deck", [1, 2, 4][k]);
    }
    for k in [1, 2] {
        assert!(moved[k] <= moved[0] + 1e-4, "the plate of {} colliders moved {} m, one collider {} m", [1, 2, 4][k], moved[k], moved[0]);
    }
}

/// Rides a plate of `parts` (box colliders: half extents and offset) on a turntable spinning at 1 rad/s, 2 m from its axis,
/// at friction 0.6, three times the 0.2 its turn asks, for `seconds` after a second to settle. Returns how far the plate
/// moved across the table and the fullest any of its points came to its cone, |friction| / (mu normal), after a step.
fn ride_turntable(parts: &[([f32; 3], [f32; 3])], seconds: u32) -> (f32, f32) {
    let (spin, radius, mu) = (1.0f32, 2.0f32, 0.6f32);
    let mut w = World::new(4, 8).unwrap();
    let table = w.add_body(KINEMATIC_VELOCITY).unwrap();
    let top = w.add_collider(table, SHAPE_BOX, [5.0, 0.5, 5.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_s(COLLIDER_FRICTION, top as usize, mu);
    w.set_v(POSITION_X, table as usize, v3(0.0, -0.5, 0.0));
    w.set_v(ANGULAR_X, table as usize, v3(0.0, spin, 0.0));
    let plate = w.add_body(DYNAMIC).unwrap();
    for (half, offset) in parts {
        let c = w.add_collider(plate, SHAPE_BOX, *half, *offset, IDENTITY, 600.0).unwrap();
        w.set_s(COLLIDER_FRICTION, c as usize, mu);
    }
    no_sleep(&mut w, plate);
    w.set_v(POSITION_X, plate as usize, v3(radius, 0.01, 0.0));
    w.set_v(ANGULAR_X, plate as usize, v3(0.0, spin, 0.0));
    w.set_v(LINEAR_X, plate as usize, v3(0.0, 0.0, -spin * radius));
    let local = |w: &World| {
        let q = w.q(ROTATION_X, table as usize);
        q.conjugate().rotate(w.v(POSITION_X, plate as usize).sub(w.v(POSITION_X, table as usize)))
    };
    for _ in 0..60 {
        w.step(DT);
    }
    let start = local(&w);
    let (mut moved, mut fullest) = (0.0f32, 0.0f32);
    for _ in 0..seconds * 60 {
        w.step(DT);
        let d = local(&w).sub(start);
        moved = moved.max((d.x * d.x + d.z * d.z).sqrt());
        for row in 0..w.header().pair_rows as usize {
            if w.uu(PAIR_A, row) == NONE {
                continue;
            }
            for k in 0..w.uu(PAIR_CONTACTS, row) as usize {
                let at = row * MANIFOLD + k;
                let (held, pressed) = (w.v(CONTACT_TANGENT_X, at), w.s(CONTACT_NORMAL_IMPULSE, at));
                if pressed > 0.0 {
                    fullest = fullest.max(size(held) / (mu * pressed));
                }
            }
        }
    }
    (moved, fullest)
}

#[test]
fn a_plate_on_a_turntable_holds_inside_its_friction() {
    // A turning kinematic body's levers were turned with it each substep (KB-PHYS-FINECONE1) while the plate's stayed the
    // step's, so a point's two levers reached points apart by the plate's turn crossed with its lever, which differs from
    // point to point: the rows read the table's speed off by a stretch across the plate that no move of it can meet, the
    // relaxing sweeps pushed the points' friction against each other until each met its cone, and the cut anchors let the
    // plate creep, 8.2 mm in 5 s for a plate of one collider and 9.6 mm for one of four (KB-PHYS-FOURPLATE1). The table's
    // levers now reach where the plate's do. What is left, 0.32 mm in 5 s, shrinks with the substep: 2.6, 0.65, 0.30 and
    // 0.23 mm in 10 s at 4, 8, 16 and 32 substeps.
    let one = [([0.12, 0.01, 0.12], [0.0; 3])];
    let four = [
        ([0.06, 0.01, 0.06], [0.06, 0.0, 0.06]),
        ([0.06, 0.01, 0.06], [-0.06, 0.0, 0.06]),
        ([0.06, 0.01, 0.06], [0.06, 0.0, -0.06]),
        ([0.06, 0.01, 0.06], [-0.06, 0.0, -0.06]),
    ];
    let (moved, fullest) = ride_turntable(&one, 5);
    let (moved_four, _) = ride_turntable(&four, 5);
    println!("the plate of one collider moved {moved:e} m, its fullest point at {fullest} of its cone; of four, {moved_four:e} m");
    assert!(moved < 5e-4, "the plate of one collider moved {moved} m on the turntable in 5 s");
    assert!(moved_four < 5e-4, "the plate of four colliders moved {moved_four} m on the turntable in 5 s");
    assert!(fullest < 0.8, "a point of the plate came to {fullest} of its cone at three times the friction its turn asks");
}

/// A chair: a seat 0.44 m square on four legs 0.45 m tall, one body of five boxes, at friction `mu`.
fn chair_parts() -> Vec<([f32; 3], [f32; 3])> {
    let mut parts = vec![([0.22, 0.02, 0.22], [0.0; 3])];
    for (x, z) in [(0.2f32, 0.2f32), (-0.2, 0.2), (0.2, -0.2), (-0.2, -0.2)] {
        parts.push(([0.02, 0.225, 0.02], [x, -0.225, z]));
    }
    parts
}

#[test]
fn a_chair_rests_on_a_floor_tilted_near_its_friction() {
    // The chair on a floor tilted to tan 0.47 against friction 0.72, for 36 s: the load is constant, so it must neither creep
    // nor rock. Gates on single anchors that held the chair better on the storm deck made it rock on its light legs here and
    // creep 5 to 23 cm (KB-PHYS-MULTIPAIRCREEP1), so this guards the patch.
    let mut w = World::new(4, 8).unwrap();
    floor(&mut w);
    // The floor's one collider is row 0.
    w.set_s(COLLIDER_FRICTION, 0, 0.72);
    slope(&mut w, 0.47);
    let chair = w.add_body(DYNAMIC).unwrap();
    for (half, offset) in chair_parts() {
        let c = w.add_collider(chair, SHAPE_BOX, half, offset, IDENTITY, 600.0).unwrap();
        w.set_s(COLLIDER_FRICTION, c as usize, 0.72);
    }
    no_sleep(&mut w, chair);
    w.set_v(POSITION_X, chair as usize, v3(0.0, 0.45, 0.0));
    // Set down onto its legs, then watched.
    for _ in 0..60 {
        w.step(DT);
    }
    let start = w.v(POSITION_X, chair as usize);
    let (mut moved, mut turned) = (0.0f32, 0.0f32);
    for _ in 0..(36 * 60) {
        w.step(DT);
        let d = w.v(POSITION_X, chair as usize).sub(start);
        moved = moved.max((d.x * d.x + d.z * d.z).sqrt());
        let up = w.q(ROTATION_X, chair as usize).rotate(v3(0.0, 1.0, 0.0));
        turned = turned.max(up.y.min(1.0).acos());
    }
    println!("the chair moved {moved:e} m and its up axis turned {turned:e} rad on the tilted floor");
    assert!(moved < 5e-4, "the chair crept {moved} m on a floor tilted inside its friction");
    assert!(turned < 1e-3, "the chair rocked {turned} rad on a floor tilted inside its friction");
}

#[test]
fn a_chair_rides_the_storm_deck_as_a_plate_does() {
    // The chair of `deck-props.test.js` at 1.3 times the storm deck's demand crept 2.0 cm in 36 s, its five colliders' pairs
    // each cut alone (KB-PHYS-MULTIPAIRCREEP1). Its legs' pairs with the deck now share one patch.
    let mu = (1.3 * storm::demand(36.0)) as f32;
    let (moved, turned) = ride_storm(&chair_parts(), 0.45, mu, 36);
    println!("friction {mu}: the chair moved {moved:e} m and turned {turned:e} rad on the storm deck");
    assert!(moved < 2e-3, "the chair moved {moved} m on the storm deck at 1.3 times its friction demand");
}
