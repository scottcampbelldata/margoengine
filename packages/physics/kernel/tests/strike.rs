// Strike pieces (KB-PHYS-CCDKNOCK1, strike.rs): a spinning steel bar with continuous collision striking a free plate at 300 m/s
// is knocked sideways by the same speed as on a step fine enough to find its points again, and that speed settles as the
// substeps rise; an island with nothing to strike steps bit for bit as before. The same holds for a plate the contact filter is
// asked about and for a kinematic plate, sliding or turning (KB-PHYS-CCDKNOCK2).
use core::sync::atomic::{AtomicU32, Ordering};
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;

/// The xorshift of `packages/physics/tests/next-ccd.test.js`, in the doubles it draws.
struct Rng(u32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as f64 / 4294967296.0
    }
}

/// Bullet `index` of that test's 200 (seed 9): a 4 x 4 x 12 cm steel bar at 300 m/s, spinning up to 50 rad/s about each axis.
fn bullet(index: usize) -> (V3, V3) {
    let mut next = Rng(9);
    let mut out = (v3(0.0, 0.0, 0.0), v3(0.0, 0.0, 0.0));
    for i in 0..=index {
        let p = [next.next() * 4.0, next.next() * 8.0 - 4.0, next.next() * 8.0 - 4.0];
        let w = [next.next() * 50.0, next.next() * 50.0, next.next() * 50.0];
        if i == index {
            out = (v3(p[0] as f32, p[1] as f32, p[2] as f32), v3(w[0] as f32, w[1] as f32, w[2] as f32));
        }
    }
    out
}

/// The plate a bullet strikes, 2 cm thick at x = 10 and 12 m across.
#[derive(Clone, Copy, PartialEq)]
enum Plate {
    /// Free, of 1e7 kg/m3.
    Free,
    /// Free, with a contact filter that says yes to every pair (`yes`).
    Filtered,
    /// kinematicVelocity, sliding toward the bullet at 20 m/s and turning about z at `spin` rad/s.
    Sliding { spin: f32 },
    /// kinematicPosition, the same slide given as a target every step.
    Targeted,
}

/// The kinematic plates' slide, m/s.
const SLIDE: f32 = -20.0;

/// How often the contact filter of `Plate::Filtered` was asked.
static ASKED: AtomicU32 = AtomicU32::new(0);
fn yes(_: u32, _: u32) -> bool {
    ASKED.fetch_add(1, Ordering::Relaxed);
    true
}

/// The bullet and its plate, no gravity, at `substeps` substeps.
fn world(index: usize, substeps: u32, adaptive: bool, kind: Plate) -> (World, u32, u32) {
    let mut w = World::new(4, 4).unwrap();
    w.header_mut().gravity = [0.0, 0.0, 0.0];
    w.header_mut().substeps = substeps;
    w.header_mut().adaptive_substeps = adaptive as u32;
    let plate = w
        .add_body(match kind {
            Plate::Free | Plate::Filtered => DYNAMIC,
            Plate::Sliding { .. } => KINEMATIC_VELOCITY,
            Plate::Targeted => KINEMATIC_POSITION,
        })
        .unwrap();
    w.add_collider(plate, SHAPE_BOX, [0.01, 6.0, 6.0], [0.0; 3], IDENTITY, 1e7).unwrap();
    w.update_mass(plate);
    w.set_pose(plate, v3(10.0, 0.0, 0.0), Q::IDENTITY, true);
    match kind {
        Plate::Sliding { spin } => {
            w.set_v(LINEAR_X, plate as usize, v3(SLIDE, 0.0, 0.0));
            w.set_v(ANGULAR_X, plate as usize, v3(0.0, 0.0, spin));
        }
        Plate::Filtered => {
            w.filter = Some(yes);
            w.header_mut().filtering = 1;
        }
        _ => {}
    }
    let (position, spin) = bullet(index);
    let body = w.add_body(DYNAMIC).unwrap();
    w.add_collider(body, SHAPE_BOX, [0.02, 0.02, 0.06], [0.0; 3], IDENTITY, 7800.0).unwrap();
    w.update_mass(body);
    w.set_u(FLAGS, body as usize, w.flags(body as usize) | CCD);
    w.set_pose(body, position, Q::IDENTITY, true);
    w.set_v(LINEAR_X, body as usize, v3(300.0, 0.0, 0.0));
    w.set_v(ANGULAR_X, body as usize, spin);
    (w, plate, body)
}

/// The bullet alone with the free plate, `steps` steps of `dt` at `substeps` substeps: the bullet's sideways speed and spin
/// at the end, and the steps' strike events.
fn strike(index: usize, dt: f32, steps: usize, substeps: u32, adaptive: bool) -> (f32, f32, usize) {
    strike_at(index, dt, steps, substeps, adaptive, Plate::Free)
}

/// As `strike`, at plate `kind`.
fn strike_at(index: usize, dt: f32, steps: usize, substeps: u32, adaptive: bool, kind: Plate) -> (f32, f32, usize) {
    let (mut w, plate, body) = world(index, substeps, adaptive, kind);
    let mut started = 0;
    for step in 0..steps {
        if kind == Plate::Targeted {
            let t = (step + 1) as f64 * dt as f64;
            w.set_target(plate, v3(10.0 + SLIDE * t as f32, 0.0, 0.0), Q::IDENTITY);
        }
        w.step(dt);
        for e in 0..w.header().events as usize {
            if w.uu(EVENTS, 2 * e) & EVENT_STARTED != 0 {
                started += 1;
            }
        }
    }
    let (v, s) = (w.v(LINEAR_X, body as usize), w.v(ANGULAR_X, body as usize));
    (sqrt(v.y * v.y + v.z * v.z), sqrt(s.dot(s)), started)
}

/// The knock on a step fine enough to find the bullet's points again: 1 substep at 1/(60 x 32,768) s, over the same time.
fn fine(index: usize, steps: usize) -> f32 {
    fine_at(index, steps, Plate::Free)
}

/// As `fine`, at plate `kind`.
fn fine_at(index: usize, steps: usize, kind: Plate) -> f32 {
    let parts = 32_768;
    strike_at(index, DT / parts as f32, steps * parts, 1, false, kind).0
}

/// Within 10 percent of `reference`.
fn near(knock: f32, reference: f32) -> bool {
    (knock - reference).abs() <= 0.1 * reference
}

#[test]
fn a_spinning_bar_striking_a_free_plate_is_knocked_as_on_a_fine_step() {
    // Before strike pieces the default step knocked bullets 64, 10, 100 and 150 sideways at 44.3, 0.28, 4.98 and 0.16 m/s
    // against 63.2, 63.1, 72.5 and 61.3 on the fine step.
    for index in [64, 10, 100, 150] {
        let reference = fine(index, 3);
        let (knock, spin, started) = strike(index, DT, 3, 8, true);
        assert!(near(knock, reference), "bullet {index}: knocked at {knock} m/s (spin {spin} rad/s) against {reference} on a fine step");
        // Two touches in three steps, as before strike pieces: the pieces neither lose a strike's event nor add one.
        assert_eq!(started, 2, "bullet {index}: {started} started events");
    }
}

#[test]
fn the_knock_settles_as_the_substeps_rise() {
    // Before: 44.3, 24.7, 10.7 and 17.6 m/s at 8, 16, 32 and 64 substeps, away from the fine step's 63.2.
    let reference = fine(64, 3);
    for substeps in [8, 16, 32, 64] {
        let (knock, _, _) = strike(64, DT, 3, substeps, true);
        assert!(near(knock, reference), "{substeps} substeps: knocked at {knock} m/s against {reference}");
    }
}

#[test]
fn a_bar_striking_a_sliding_kinematic_plate_is_knocked_as_on_a_fine_step() {
    // Before kinematic bodies took strike pieces the plate sliding at 20 m/s knocked bullet 64 sideways at 0.44, 48.98, 36.12
    // and 22.28 m/s at 8 to 64 substeps against 56.13 on the fine step (kinematicVelocity; kinematicPosition the same to 0.01).
    for kind in [Plate::Sliding { spin: 0.0 }, Plate::Targeted] {
        let name = if kind == Plate::Targeted { "kinematicPosition" } else { "kinematicVelocity" };
        for index in [64, 10, 100, 150] {
            let reference = fine_at(index, 3, kind);
            let (knock, spin, _) = strike_at(index, DT, 3, 8, true, kind);
            assert!(near(knock, reference), "{name}, bullet {index}: knocked at {knock} m/s (spin {spin} rad/s) against {reference} on a fine step");
        }
        let reference = fine_at(64, 3, kind);
        for substeps in [16, 32, 64] {
            let (knock, _, _) = strike_at(64, DT, 3, substeps, true, kind);
            assert!(near(knock, reference), "{name}, {substeps} substeps: knocked at {knock} m/s against {reference}");
        }
    }
}

#[test]
fn a_bar_striking_a_sliding_turning_kinematic_plate_settles() {
    // The plate slides at 20 m/s and turns at 3 rad/s. The fine step has no settled knock to hold it to here (15.4, 16.6 and
    // 19.2 m/s at 8,192, 32,768 and 131,072 parts: a turn of 1.5e-6 rad a fine step is near what an f32 quaternion resolves),
    // so the knocks at 8 to 64 substeps are held to their own mean. Before: 17.66, 8.38, 12.81 and 9.30 m/s.
    let knocks: Vec<f32> = [8u32, 16, 32, 64].iter().map(|&n| strike_at(64, DT, 3, n, true, Plate::Sliding { spin: 3.0 }).0).collect();
    let mean = knocks.iter().sum::<f32>() / knocks.len() as f32;
    for (knock, substeps) in knocks.iter().zip([8, 16, 32, 64]) {
        assert!(near(*knock, mean), "{substeps} substeps: knocked at {knock} m/s against the mean {mean} of {knocks:?}");
    }
}

#[test]
fn a_filtered_pair_takes_pieces_and_never_asks_the_filter_in_them() {
    // The filter is asked in the step's narrow phase, on the world; a piece finds the pair's points again without asking. The
    // filtered run is the unfiltered one bit for bit, so it took the same pieces (before, a filtered pair took none: 44.25 m/s).
    let (mut free, _, free_body) = world(64, 8, true, Plate::Free);
    let (mut w, _, body) = world(64, 8, true, Plate::Filtered);
    let (mut asked, mut in_islands) = (0, 0);
    for _ in 0..3 {
        free.step(DT);
        let before = ASKED.load(Ordering::Relaxed);
        let times = w.step_begin(DT).unwrap();
        let begun = ASKED.load(Ordering::Relaxed);
        for group in 0..w.header().islands as usize {
            w.solve_island(group, DT);
        }
        in_islands += ASKED.load(Ordering::Relaxed) - begun;
        w.step_end(DT, times);
        asked += ASKED.load(Ordering::Relaxed) - before;
    }
    assert_eq!(in_islands, 0, "the filter was asked {in_islands} times while the islands solved");
    assert!(asked > 0, "the filter was never asked");
    let (v, u) = (w.v(LINEAR_X, body as usize), free.v(LINEAR_X, free_body as usize));
    assert_eq!([v.x.to_bits(), v.y.to_bits(), v.z.to_bits()], [u.x.to_bits(), u.y.to_bits(), u.z.to_bits()]);
    let (knock, reference) = (sqrt(v.y * v.y + v.z * v.z), fine(64, 3));
    assert!(near(knock, reference), "knocked at {knock} m/s against {reference} on a fine step");
}

/// A cylinder 0.3 m in radius rolling at 30 m/s on a floor, its axis along Z, with or without continuous collision: the
/// poses of 120 steps, as bits.
fn rolling(ccd: bool) -> Vec<[u32; 7]> {
    let mut w = World::new(4, 4).unwrap();
    let floor = w.add_body(FIXED).unwrap();
    w.add_collider(floor, SHAPE_BOX, [100.0, 0.5, 100.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(floor, v3(0.0, -0.5, 0.0), Q::IDENTITY, false);
    let wheel = w.add_body(DYNAMIC).unwrap();
    let half = core::f32::consts::FRAC_1_SQRT_2;
    w.add_collider(wheel, SHAPE_CYLINDER, [0.3, 0.1, 0.0], [0.0; 3], [half, 0.0, 0.0, half], 1000.0).unwrap();
    w.update_mass(wheel);
    w.set_pose(wheel, v3(-50.0, 0.3, 0.0), Q::IDENTITY, true);
    w.set_v(LINEAR_X, wheel as usize, v3(30.0, 0.0, 0.0));
    w.set_v(ANGULAR_X, wheel as usize, v3(0.0, 0.0, -100.0));
    if ccd {
        w.set_u(FLAGS, wheel as usize, w.flags(wheel as usize) | CCD);
    }
    (0..120)
        .map(|_| {
            w.step(DT);
            let (p, q) = (w.v(POSITION_X, wheel as usize), w.q(ROTATION_X, wheel as usize));
            [p.x.to_bits(), p.y.to_bits(), p.z.to_bits(), q.x.to_bits(), q.y.to_bits(), q.z.to_bits(), q.w.to_bits()]
        })
        .collect()
}

#[test]
fn a_rolling_ccd_cylinder_takes_no_strike_piece() {
    // A cylinder turning about its own axis brings no new feature to the floor, so its island steps as one without
    // continuous collision would, bit for bit.
    let (with, without) = (rolling(true), rolling(false));
    assert_eq!(with, without);
    let end = f32::from_bits(with[119][0]);
    assert!(end > -20.0, "the wheel rolled to x = {end}");
}

#[test]
#[ignore]
fn print_the_knocks() {
    let kinds = [("free", Plate::Free), ("kinematicVelocity", Plate::Sliding { spin: 0.0 }), ("kinematicPosition", Plate::Targeted)];
    for (name, kind) in kinds {
        for index in [64, 10, 100, 150] {
            let fine = fine_at(index, 3, kind);
            let at: Vec<String> = [8u32, 16, 32, 64].iter().map(|&n| format!("{:.2}", strike_at(index, DT, 3, n, true, kind).0)).collect();
            println!("{name}, bullet {index}: fine {fine:.2} m/s, default {}", at.join(", "));
        }
    }
    let turning: Vec<String> = [8u32, 16, 32, 64].iter().map(|&n| format!("{:.2}", strike_at(64, DT, 3, n, true, Plate::Sliding { spin: 3.0 }).0)).collect();
    println!("sliding and turning, bullet 64: default {}", turning.join(", "));
}
