// Springs keep their energy (KB-PHYS2D-SPRINGLOSS1): an undamped spring row, the distance joint's spring and the spring
// joint, rings with its closed-form period and keeps its amplitude at the default substeps, a damped one decays by
// exp(-2 pi zeta / sqrt(1 - zeta^2)) a cycle, and a spring chain under a heavy end stays bounded. Before the fix the soft
// step's implicit row lost 22 percent of the amplitude a cycle at 1.5 Hz and 4 substeps (joint.rs, `spring_step`).
use margoengine_physics2d_kernel::joint::{EXACT_UNTIL, JointDef, JointKind, spring_step};
use margoengine_physics2d_kernel::math::{V2, v2};
use margoengine_physics2d_kernel::shape::Core;
use margoengine_physics2d_kernel::world::{BodyDef, Kind, Settings, ShapeDef, World};

const DT: f32 = 1.0 / 60.0;

/// The amplitude kept a cycle and the period over 1 / hertz, for a 1 m pull of a spring of `hertz` and damping ratio
/// `zeta` on a ball of `mass` in no gravity, at the default substeps.
fn ring(distance: bool, hertz: f32, zeta: f32, mass: f32) -> (f64, f64) {
    let mut world = World::new(Settings { gravity: V2::ZERO, ..Default::default() });
    let anchor = world.create_body(&BodyDef { kind: Kind::Static, ..Default::default() }).unwrap();
    let b = world.create_body(&BodyDef { position: v2(3.0, 0.0), can_sleep: false, ..Default::default() }).unwrap();
    let density = mass / (std::f32::consts::PI * 0.01);
    world.create_shape(b, Core::circle(V2::ZERO, 0.1).unwrap(), &ShapeDef { density, ..Default::default() }).unwrap();
    let omega = std::f32::consts::TAU * hertz;
    let kind = if distance {
        JointKind::Distance { length: 2.0, spring: Some((hertz, zeta)), limits: None, motor: None }
    } else {
        JointKind::Spring { rest_length: 2.0, stiffness: mass * omega * omega, damping: 2.0 * zeta * mass * omega }
    };
    world.create_joint(&JointDef { kind, a: anchor, b, anchor_a: V2::ZERO, anchor_b: V2::ZERO, collide: false }).unwrap();
    let mut x = vec![1.0f64];
    for _ in 0..(8.0 / hertz / DT) as usize {
        world.step(DT).unwrap();
        x.push(world.bodies[b as usize].xf.p.x as f64 - 2.0);
    }
    // Peaks by a parabola through each local maximum and its neighbours.
    let mut peaks = vec![];
    for i in 1..x.len() - 1 {
        if x[i] > x[i - 1] && x[i] >= x[i + 1] && x[i] > 1e-4 {
            let (a, m, c) = (x[i - 1], x[i], x[i + 1]);
            let s = 0.5 * (a - c) / (a - 2.0 * m + c);
            peaks.push(((i as f64 + s) * DT as f64, m - 0.25 * (a - c) * s));
        }
    }
    assert!(peaks.len() >= 5, "{} peaks", peaks.len());
    let n = peaks.len() - 1;
    ((peaks[n].1 / peaks[0].1).powf(1.0 / n as f64), (peaks[n].0 - peaks[0].0) / n as f64 * hertz as f64)
}

#[test]
fn an_undamped_spring_keeps_its_amplitude_and_period_at_the_default_substeps() {
    // The exact map's eigenvalues have modulus 1, so only f32 rounding is left: a tenth of a percent a cycle is the bound
    // (the implicit row lost 22 percent at 1.5 Hz, 56 at 5 Hz).
    for distance in [true, false] {
        for (hertz, mass) in [(0.5f32, 1.0f32), (1.5, 1.0), (1.5, 4.0), (5.0, 1.0)] {
            let (kept, period) = ring(distance, hertz, 0.0, mass);
            println!("distance {distance} {hertz} Hz {mass} kg: kept {kept:.6} a cycle, period {period:.6} T");
            assert!((kept - 1.0).abs() < 1e-3, "distance {distance}, {hertz} Hz, {mass} kg: kept {kept} a cycle");
            assert!((period - 1.0).abs() < 1e-3, "distance {distance}, {hertz} Hz, {mass} kg: period {period} T");
        }
    }
}

#[test]
fn a_damped_spring_decays_by_its_damping_ratio_alone() {
    for distance in [true, false] {
        for zeta in [0.05f32, 0.1, 0.25] {
            let (kept, period) = ring(distance, 1.5, zeta, 1.0);
            let root = (1.0 - (zeta * zeta) as f64).sqrt();
            let want = (-2.0 * std::f64::consts::PI * zeta as f64 / root).exp();
            println!("distance {distance} zeta {zeta}: kept {kept:.5}, closed form {want:.5}");
            assert!((kept / want - 1.0).abs() < 5e-3, "distance {distance}, zeta {zeta}: kept {kept}, closed form {want}");
            assert!((period * root - 1.0).abs() < 1e-3, "distance {distance}, zeta {zeta}: damped period {period}");
        }
    }
}

#[test]
fn the_exact_map_is_bounded_for_any_damping_and_gives_way_past_its_range() {
    let h = DT / 4.0;
    for omega_h in [1e-4f32, 0.1, 0.5, 0.99] {
        let k = (omega_h / h) * (omega_h / h);
        for zeta in [0.0f32, 0.3, 1.0, 3.0, 1e3, 1e9] {
            let c = 2.0 * zeta * omega_h / h;
            let s = spring_step(k, c, h).expect("in range");
            // pull = (1 - l1)(1 - l2) for the map's eigenvalues l, which lie in the unit disc.
            assert!(s.ms >= 0.0 && s.ms <= 1.0 && s.pull >= 0.0 && s.pull <= 4.0, "omega h {omega_h}, zeta {zeta}: {s:?}");
            // Undamped: pull = 4 sin^2(omega h / 2), the trigonometric step's.
            if zeta == 0.0 {
                let want = 4.0 * (0.5 * omega_h as f64).sin().powi(2);
                assert!((s.pull as f64 / want - 1.0).abs() < 1e-5, "omega h {omega_h}: pull {} against {want}", s.pull);
            }
        }
    }
    let past = (1.01 * EXACT_UNTIL as f32 / h).powi(2);
    assert_eq!(spring_step(past, 0.0, h), None, "a spring past the exact range keeps the implicit row");
}

#[test]
fn a_spring_chain_with_a_heavy_end_stays_bounded_up_to_the_exact_range() {
    // 20 balls on distance springs falling from level, a 100 kg ball on the end, springs up to omega h just under
    // EXACT_UNTIL: the rows couple through the balls, which the single-row bound does not cover.
    let h = DT / 4.0;
    for omega_h in [0.25f32, 0.6, 0.95] {
        let hertz = omega_h / (h * std::f32::consts::TAU);
        let mut world = World::new(Settings { gravity: v2(0.0, -9.81), ..Default::default() });
        let mut prev = world.create_body(&BodyDef { kind: Kind::Static, ..Default::default() }).unwrap();
        let mut ids = vec![];
        for i in 0..20 {
            let mass = if i == 19 { 100.0 } else { 1.0 };
            let b = world.create_body(&BodyDef { position: v2(0.5 * (i + 1) as f32, 0.0), can_sleep: false, ..Default::default() }).unwrap();
            world.create_shape(b, Core::circle(V2::ZERO, 0.05).unwrap(), &ShapeDef { density: mass / (std::f32::consts::PI * 0.0025), ..Default::default() }).unwrap();
            let kind = JointKind::Distance { length: 0.5, spring: Some((hertz, 0.0)), limits: None, motor: None };
            world.create_joint(&JointDef { kind, a: prev, b, anchor_a: V2::ZERO, anchor_b: V2::ZERO, collide: false }).unwrap();
            prev = b;
            ids.push(b);
        }
        let mut fastest = 0.0f32;
        for _ in 0..600 {
            world.step(DT).unwrap();
            for &b in &ids {
                fastest = fastest.max(world.bodies[b as usize].linear_velocity.length());
            }
        }
        println!("omega h {omega_h}: fastest {fastest:.2} m/s");
        // The links whip as the chain swings down from level; a divergence runs to thousands of m/s or infinity.
        assert!(fastest.is_finite() && fastest < 100.0, "omega h {omega_h}: a ball reached {fastest} m/s");
    }
}

#[test]
fn a_spring_chain_stiffer_than_the_substep_never_gains_energy() {
    // KB-PHYS2D-STIFFCHAIN1: the same chain with springs far past the exact range, at 80 and 1000 Hz at 1 substep and
    // 1000 Hz at 4. It starts at rest, so its kinetic and gravitational energy can never pass 0 (the springs' energy is
    // never negative). Before the fix the stiff rows' implicit form in both passes ran it to 1e8 m/s within 10 s.
    for (hertz, substeps) in [(80.0f32, 1u32), (1000.0, 1), (1000.0, 4)] {
        let mut world = World::new(Settings { gravity: v2(0.0, -9.81), substeps, ..Default::default() });
        let mut prev = world.create_body(&BodyDef { kind: Kind::Static, ..Default::default() }).unwrap();
        let mut balls = vec![];
        for i in 0..20 {
            let mass = if i == 19 { 100.0 } else { 1.0 };
            let b = world.create_body(&BodyDef { position: v2(0.5 * (i + 1) as f32, 0.0), can_sleep: false, ..Default::default() }).unwrap();
            world.create_shape(b, Core::circle(V2::ZERO, 0.05).unwrap(), &ShapeDef { density: mass / (std::f32::consts::PI * 0.0025), ..Default::default() }).unwrap();
            let kind = JointKind::Distance { length: 0.5, spring: Some((hertz, 0.0)), limits: None, motor: None };
            world.create_joint(&JointDef { kind, a: prev, b, anchor_a: V2::ZERO, anchor_b: V2::ZERO, collide: false }).unwrap();
            prev = b;
            balls.push((b, mass as f64));
        }
        let (mut most, mut fastest) = (f64::NEG_INFINITY, 0.0f32);
        for _ in 0..600 {
            world.step(DT).unwrap();
            let mut energy = 0.0f64;
            for &(b, mass) in &balls {
                let body = &world.bodies[b as usize];
                let v = body.linear_velocity;
                energy += 0.5 * mass * ((v.x as f64).powi(2) + (v.y as f64).powi(2)) + mass * 9.81 * body.xf.p.y as f64;
                fastest = fastest.max(v.length());
            }
            most = most.max(energy);
        }
        println!("{hertz} Hz, {substeps} substeps: kinetic and gravitational energy at most {most:.4} J, fastest {fastest:.2} m/s");
        // 1 J against the 9.8 kJ the end ball gives up falling the chain's 10 m.
        assert!(most.is_finite() && most < 1.0, "{hertz} Hz, {substeps} substeps: energy rose to {most} J");
        assert!(fastest < 30.0, "{hertz} Hz, {substeps} substeps: a ball reached {fastest} m/s");
    }
}
