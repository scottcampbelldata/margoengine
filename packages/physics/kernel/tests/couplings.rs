// Gears, a rack and pinion and a pulley as rows of the solve: the ratio held, the rope length held, the Atwood acceleration, and a
// replay that gives the same bits.
use margoengine_physics_kernel::couplings::*;
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const DT: f32 = 1.0 / 60.0;
const LOCK_LINEAR_ROWS: u32 = JOINT_LOCK * 7;

fn point(w: &mut World, at: V3, mass: f32, inertia: f32) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    let row = body as usize;
    w.set_s(INVERSE_MASS, row, 1.0 / mass);
    w.set_v(INERTIA_X, row, v3(inertia, inertia, inertia));
    w.set_v(INVERSE_INERTIA_X, row, v3(1.0 / inertia, 1.0 / inertia, 1.0 / inertia));
    w.set_pose(body, at, Q::IDENTITY, false);
    w.set_u(FLAGS, row, w.flags(row) & !CAN_SLEEP);
    body
}
/// A body hinged about z to a fixed body at the same place.
fn wheel(w: &mut World, at: V3, mass: f32, inertia: f32) -> u32 {
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, at, Q::IDENTITY, false);
    let body = point(w, at, mass, inertia);
    let joint = w.add_joint(post, body, LOCK_LINEAR_ROWS | JOINT_LOCK * (6 << 3)).unwrap();
    w.set_joint_axis(joint, v3(0.0, 0.0, 1.0));
    body
}
fn run(w: &mut World, steps: u32) {
    for _ in 0..steps {
        w.step(DT);
    }
}

#[test]
fn a_gear_holds_its_ratio_rigid_and_soft() {
    for hertz in [0.0f32, 30.0] {
        let mut w = World::new(8, 8).unwrap();
        w.header_mut().gravity = [0.0; 3];
        let a = wheel(&mut w, v3(0.0, 0.0, 0.0), 2.0, 0.2);
        let b = wheel(&mut w, v3(1.0, 0.0, 0.0), 5.0, 0.5);
        let gear = w.add_coupling(GEAR, a, b).unwrap();
        w.set_coupling(gear, 0, [0.0, 0.0, 1.0]);
        w.set_coupling(gear, 1, [0.0, 0.0, 1.0]);
        w.set_coupling(gear, 6, [2.0, 0.0, 0.0]);
        w.set_coupling(gear, 8, [hertz, 1.0, 0.2]);
        w.set_v(ANGULAR_X, a as usize, v3(0.0, 0.0, 2.0));
        run(&mut w, 120);
        let (wa, wb) = (w.v(ANGULAR_X, a as usize).z, w.v(ANGULAR_X, b as usize).z);
        assert!((wa + 2.0 * wb).abs() < 0.05, "omega_a + 2 omega_b = {} at {hertz} Hz", wa + 2.0 * wb);
        assert!(wb < -0.1, "the second gear turns the other way: {wb}");
    }
}

#[test]
fn a_rack_and_pinion_moves_the_rack_a_radius_a_radian() {
    let mut w = World::new(8, 8).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let pinion = wheel(&mut w, v3(0.0, 0.0, 0.0), 2.0, 0.2);
    let rail = w.add_body(FIXED).unwrap();
    w.set_pose(rail, v3(0.0, -1.0, 0.0), Q::IDENTITY, false);
    let rack = point(&mut w, v3(0.0, -1.0, 0.0), 1.0, 0.1);
    let slide = w.add_joint(rail, rack, JOINT_LOCK * 6 | JOINT_LOCK * (7 << 3)).unwrap();
    w.set_joint_axis(slide, v3(1.0, 0.0, 0.0));
    let joint = w.add_coupling(RACK_AND_PINION, pinion, rack).unwrap();
    w.set_coupling(joint, 0, [0.0, 0.0, 1.0]);
    w.set_coupling(joint, 1, [1.0, 0.0, 0.0]);
    w.set_coupling(joint, 6, [0.5, 0.0, 0.0]);
    w.set_v(ANGULAR_X, pinion as usize, v3(0.0, 0.0, 4.0));
    run(&mut w, 60);
    let (turn, slide) = (w.v(ANGULAR_X, pinion as usize).z, w.v(LINEAR_X, rack as usize).x);
    assert!((0.5 * turn + slide).abs() < 0.03, "r omega + v = {}", 0.5 * turn + slide);
    assert!(slide < -0.2);
}

fn atwood(heavy: f32, light: f32, steps: u32) -> (f32, f32, f32) {
    let mut w = World::new(8, 8).unwrap();
    let a = point(&mut w, v3(-1.0, 0.0, 0.0), heavy, 0.1);
    let b = point(&mut w, v3(1.0, 0.0, 0.0), light, 0.1);
    let rope = w.add_coupling(PULLEY, a, b).unwrap();
    w.set_coupling(rope, 4, [-1.0, 3.0, 0.0]);
    w.set_coupling(rope, 5, [1.0, 3.0, 0.0]);
    w.set_coupling(rope, 6, [1.0, 0.0, 0.0]);
    w.set_coupling(rope, 7, [6.0, 0.0, 0.0]);
    run(&mut w, steps);
    (w.v(POSITION_X, a as usize).y, w.v(POSITION_X, b as usize).y, w.v(LINEAR_X, a as usize).y)
}

#[test]
fn a_pulley_follows_an_atwood_machine_to_one_percent_whatever_the_masses() {
    for (heavy, light) in [(3.0f32, 1.0f32), (1.5, 1.0), (10.0, 9.0)] {
        let (ya, yb, va) = atwood(heavy, light, 30);
        let a = (heavy - light) / (heavy + light) * 9.81;
        let fall = 0.5 * a * 0.25;
        assert!((-ya - fall).abs() < 0.01 * fall, "{heavy}:{light} falls {} against {fall}", -ya);
        assert!((yb + ya).abs() < 0.002, "the other rises as far: {yb} against {}", -ya);
        assert!((-va - a * 0.5).abs() < 0.02 * a * 0.5 + 0.005, "{heavy}:{light} speed {} against {}", -va, a * 0.5);
    }
}

#[test]
fn a_pulley_rope_goes_slack_and_a_replay_gives_the_same_bits() {
    let (ya, _, _) = atwood(1.0, 1.0, 10);
    assert!(ya.abs() < 1e-3, "equal masses stay where they are: {ya}");
    let first = atwood(3.0, 1.0, 45);
    let second = atwood(3.0, 1.0, 45);
    assert_eq!((first.0.to_bits(), first.1.to_bits(), first.2.to_bits()), (second.0.to_bits(), second.1.to_bits(), second.2.to_bits()));
}

fn hang(start: V3, speed: V3, least: f32, most: f32, hertz: f32, steps: u32) -> (f32, V3) {
    let mut w = World::new(8, 8).unwrap();
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, v3(0.0, 0.0, 0.0), Q::IDENTITY, false);
    let body = point(&mut w, start, 2.0, 0.1);
    w.set_v(LINEAR_X, body as usize, speed);
    let range = w.add_coupling(DISTANCE, post, body).unwrap();
    w.set_coupling(range, 6, [least, 0.0, 0.0]);
    w.set_coupling(range, 7, [most, 0.0, 0.0]);
    w.set_coupling(range, 8, [hertz, 1.0, 0.2]);
    run(&mut w, steps);
    let p = w.v(POSITION_X, body as usize);
    (sqrt(p.dot(p)), p)
}

#[test]
fn a_distance_range_stops_a_body_at_its_greatest_and_its_least() {
    // Falling from half a metre below the post on a rope of 1 m: it comes to rest a metre below, and goes no further.
    let (length, p) = hang(v3(0.0, -0.5, 0.0), v3(0.0, 0.0, 0.0), 0.0, 1.0, 0.0, 180);
    assert!((length - 1.0).abs() < 0.01, "hangs a metre down: {length}");
    assert!(p.y < -0.98);
    // Slack inside the range: a body between 0.5 and 2 m falls freely there (a quarter of a second drops it 0.31 m).
    let (length, _) = hang(v3(0.0, -1.0, 0.0), v3(0.0, 0.0, 0.0), 0.5, 2.0, 0.0, 15);
    assert!((length - (1.0 + 0.5 * 9.81 * 0.0625)).abs() < 0.03, "free inside the range: {length}");
    // Thrown at the post it stops at the least distance, as a strut would.
    let (length, _) = hang(v3(0.0, 2.0, 0.0), v3(0.0, -6.0, 0.0), 1.0, 0.0, 0.0, 60);
    assert!(length > 0.97, "it cannot come nearer than the least: {length}");
    // A soft limit gives a little, but holds.
    let (length, _) = hang(v3(0.0, -0.5, 0.0), v3(0.0, 0.0, 0.0), 0.0, 1.0, 8.0, 240);
    assert!(length > 1.0 && length < 1.25, "a soft range stretches a little and holds: {length}");
}

/// A wheel on a hinge that may sleep.
fn sleepy_wheel(w: &mut World, at: V3) -> u32 {
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, at, Q::IDENTITY, false);
    let body = w.add_body(DYNAMIC).unwrap();
    let row = body as usize;
    w.set_s(INVERSE_MASS, row, 0.5);
    w.set_v(INERTIA_X, row, v3(0.2, 0.2, 0.2));
    w.set_v(INVERSE_INERTIA_X, row, v3(5.0, 5.0, 5.0));
    w.set_pose(body, at, Q::IDENTITY, false);
    let joint = w.add_joint(post, body, LOCK_LINEAR_ROWS | JOINT_LOCK * (6 << 3)).unwrap();
    w.set_joint_axis(joint, v3(0.0, 0.0, 1.0));
    body
}

#[test]
fn a_resting_train_of_gears_sleeps_as_one_and_a_touch_on_one_end_wakes_it_all() {
    let mut w = World::new(32, 32).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let train: Vec<u32> = (0..4).map(|k| sleepy_wheel(&mut w, v3(k as f32, 0.0, 0.0))).collect();
    for pair in train.windows(2) {
        let gear = w.add_coupling(GEAR, pair[0], pair[1]).unwrap();
        w.set_coupling(gear, 0, [0.0, 0.0, 1.0]);
        w.set_coupling(gear, 1, [0.0, 0.0, 1.0]);
    }
    run(&mut w, 90);
    for &wheel in &train {
        assert!(w.flags(wheel as usize) & SLEEPING != 0, "the resting train sleeps");
    }
    // A touch on the first gear: it wakes, and its coupling wakes the rest.
    w.set_v(ANGULAR_X, train[0] as usize, v3(0.0, 0.0, 3.0));
    w.wake(train[0]);
    run(&mut w, 3);
    for &wheel in &train {
        assert!(w.flags(wheel as usize) & SLEEPING == 0, "the whole train wakes");
    }
    assert!(w.v(ANGULAR_X, train[1] as usize).z.abs() > 0.05, "and the next gear turns");
}

#[test]
fn a_gear_that_is_moving_keeps_its_partner_awake() {
    let mut w = World::new(16, 16).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let a = sleepy_wheel(&mut w, v3(0.0, 0.0, 0.0));
    let b = sleepy_wheel(&mut w, v3(1.0, 0.0, 0.0));
    let gear = w.add_coupling(GEAR, a, b).unwrap();
    w.set_coupling(gear, 0, [0.0, 0.0, 1.0]);
    w.set_coupling(gear, 1, [0.0, 0.0, 1.0]);
    w.set_v(ANGULAR_X, a as usize, v3(0.0, 0.0, 20.0));
    run(&mut w, 120);
    assert!(w.flags(a as usize) & SLEEPING == 0 && w.flags(b as usize) & SLEEPING == 0, "a spinning pair stays awake");
}

#[test]
fn a_thousand_gears_in_a_train_fit_in_the_table() {
    let mut w = World::new(2100, 2100).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let train: Vec<u32> = (0..1001).map(|k| wheel(&mut w, v3(k as f32, 0.0, 0.0), 1.0, 0.1)).collect();
    let mut slots = Vec::new();
    for pair in train.windows(2) {
        let gear = w.add_coupling(GEAR, pair[0], pair[1]).expect("room for another gear");
        w.set_coupling(gear, 0, [0.0, 0.0, 1.0]);
        w.set_coupling(gear, 1, [0.0, 0.0, 1.0]);
        slots.push(gear);
    }
    assert_eq!(slots.len(), 1000);
    assert!(slots.windows(2).all(|s| s[1] == s[0] + 1), "slots come in order");
    w.set_v(ANGULAR_X, train[0] as usize, v3(0.0, 0.0, 2.0));
    run(&mut w, 30);
    // Each gear passes its turn on, and a thousand gears are a heavy load for the first one: it turns slowly, and the first pair
    // still meshes at one to one, the other way.
    let (w0, w1) = (w.v(ANGULAR_X, train[0] as usize).z, w.v(ANGULAR_X, train[1] as usize).z);
    assert!((w0 + w1).abs() < 0.05 * w0.abs() && w0.abs() > 1e-5, "the first pair meshes: {w0} {w1}");
    // A removed coupling gives its slot back.
    assert!(w.remove_coupling(slots[10]));
    assert_eq!(w.add_coupling(GEAR, train[10], train[11]), Some(slots[10]));
}

fn sin(x: f32) -> f32 {
    x.sin()
}
fn atan2(y: f32, x: f32) -> f32 {
    y.atan2(x)
}
fn cos(x: f32) -> f32 {
    x.cos()
}

fn path_world(points: &[[f32; 3]], start: V3, speed: f32, force: f32) -> (World, u32) {
    let mut w = World::new(8, 8).unwrap();
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, v3(0.0, 0.0, 0.0), Q::IDENTITY, false);
    let bead = point(&mut w, start, 2.0, 0.1);
    let path = w.add_coupling(PATH, post, bead).unwrap();
    for p in points {
        w.set_coupling(path, 9, *p);
    }
    w.set_coupling(path, 10, [speed, force, 0.0]);
    (w, bead)
}

#[test]
fn a_bead_on_a_curved_path_swings_as_a_pendulum_of_the_curve_s_radius() {
    // An arc of a circle of radius 1 under the post, through thirteen points a tenth of a radian apart.
    let arc: Vec<[f32; 3]> = (-6..=6).map(|k| {
        let angle = k as f32 * 0.1;
        [sin(angle), -cos(angle), 0.0]
    }).collect();
    let start = v3(sin(0.2), -cos(0.2), 0.0);
    let (mut w, bead) = path_world(&arc, start, 0.0, 0.0);
    let mut worst = 0.0f32;
    let mut at_quarter = 0.0;
    for step in 1..=60 {
        w.step(DT);
        let p = w.v(POSITION_X, bead as usize);
        worst = worst.max((sqrt(p.dot(p)) - 1.0).abs()).max(p.z.abs());
        if step == 30 {
            at_quarter = p.x;
        }
    }
    assert!(worst < 0.004, "the bead stays on the curve: off by {worst}");
    // A quarter of the period of a pendulum 1 m long is 0.5 s: the bead is at the bottom.
    assert!(at_quarter.abs() < 0.05, "at the bottom after a quarter period: x = {at_quarter}");
}

#[test]
fn a_path_motor_drives_the_bead_along_the_curve_to_its_speed_within_its_force() {
    let line = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0], [3.0, 0.0, 0.0], [4.0, 0.0, 0.0]];
    let (mut w, bead) = path_world(&line, v3(0.2, 0.0, 0.0), 1.5, 100.0);
    w.header_mut().gravity = [0.0; 3];
    run(&mut w, 30);
    let v = w.v(LINEAR_X, bead as usize);
    assert!((v.x - 1.5).abs() < 0.05 && v.y.abs() < 1e-3, "driven to its speed: {} {}", v.x, v.y);
    let (mut w, bead) = path_world(&line, v3(0.2, 0.0, 0.0), 1.5, 0.5);
    w.header_mut().gravity = [0.0; 3];
    run(&mut w, 60);
    // A force of 0.5 N on 2 kg gives a quarter of a metre a second a second.
    assert!((w.v(LINEAR_X, bead as usize).x - 0.25).abs() < 0.03, "the force caps the drive: {}", w.v(LINEAR_X, bead as usize).x);
}

/// A circle of `n` points of radius `r` about `centre`, in the xy plane, starting at the bottom and turning counter-clockwise.
fn circle(n: usize, r: f32, centre: [f32; 3]) -> Vec<[f32; 3]> {
    (0..n)
        .map(|k| {
            let angle = -core::f32::consts::FRAC_PI_2 + k as f32 / n as f32 * 2.0 * core::f32::consts::PI;
            [centre[0] + r * cos(angle), centre[1] + r * sin(angle), centre[2]]
        })
        .collect()
}

#[test]
fn a_bead_follows_a_closed_loop_of_a_thousand_points_with_a_search_that_does_not_sample_it_end_to_end() {
    let (n, r) = (1000usize, 5.0f32);
    let mut w = World::new(8, 8).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, v3(0.0, 0.0, 0.0), Q::IDENTITY, false);
    let bead = point(&mut w, v3(0.0, -r, 0.0), 2.0, 0.1);
    let path = w.add_coupling(PATH, post, bead).unwrap();
    w.set_coupling(path, 11, [1.0, 0.0, 0.0]);
    for p in circle(n, r, [0.0; 3]) {
        w.set_coupling(path, 9, p);
    }
    w.set_coupling(path, 10, [3.0, 1000.0, 0.0]);
    let (mut worst, mut laps_angle, mut last) = (0.0f32, 0.0f32, 0.0f32);
    let (before, searches) = (w.path_samples.get(), w.path_searches.get());
    let steps = 480;
    for _ in 0..steps {
        w.step(DT);
        let p = w.v(POSITION_X, bead as usize);
        worst = worst.max((sqrt(p.dot(p)) - r).abs()).max(p.z.abs());
        // The angle the bead has gone round, unwrapped from its x and y.
        let angle = atan2(p.y, p.x) + core::f32::consts::FRAC_PI_2;
        let mut turn = angle - last;
        if turn < -core::f32::consts::PI { turn += 2.0 * core::f32::consts::PI }
        if turn > core::f32::consts::PI { turn -= 2.0 * core::f32::consts::PI }
        laps_angle += turn;
        last = angle;
    }
    assert!(worst < 0.01, "the bead stays on the loop: off by {worst}");
    // 8 s at 3 m/s on a circle of 5 m is 4.8 radians, the motor getting to speed within a few steps.
    assert!((laps_angle - 4.8).abs() < 0.25, "it goes round at the motor's speed: {laps_angle} radians");
    // The search starts at the span the bead was at and prunes by boxes: a handful of spans a search, not the thousand.
    let per = (w.path_samples.get() - before) as f32 / (w.path_searches.get() - searches) as f32;
    assert!(per < 8.0, "{per} spans sampled a search out of 1000");
}

#[test]
fn paths_grown_together_and_removed_keep_their_points_when_the_store_packs_and_grows() {
    let mut w = World::new(16, 16).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, v3(0.0, 0.0, 0.0), Q::IDENTITY, false);
    let mut paths = Vec::new();
    for k in 0..3 {
        let centre = [0.0, 0.0, 10.0 * k as f32];
        let bead = point(&mut w, v3(0.0, -2.0, centre[2]), 1.0, 0.1);
        let path = w.add_coupling(PATH, post, bead).unwrap();
        w.set_coupling(path, 11, [1.0, 0.0, 0.0]);
        w.set_coupling(path, 10, [1.0, 100.0, 0.0]);
        paths.push((path, bead, centre));
    }
    // Their points arrive interleaved, so each outgrows its range again and again, and the first is removed half way.
    let loops: Vec<Vec<[f32; 3]>> = paths.iter().map(|(_, _, c)| circle(700, 2.0, *c)).collect();
    for i in 0..700 {
        for (k, (path, _, _)) in paths.iter().enumerate() {
            if k == 0 && i >= 350 {
                continue;
            }
            w.set_coupling(*path, 9, loops[k][i]);
        }
        if i == 350 {
            assert!(w.remove_coupling(paths[0].0));
        }
    }
    // A new path takes what the removed one left and what the packing frees.
    let late = w.add_coupling(PATH, post, paths[1].1).unwrap();
    for p in circle(1500, 3.0, [0.0, 0.0, 99.0]) {
        w.set_coupling(late, 9, p);
    }
    assert!(w.remove_coupling(late));
    run(&mut w, 120);
    for (k, (_, bead, centre)) in paths.iter().enumerate().skip(1) {
        let p = w.v(POSITION_X, *bead as usize);
        let d = v3(p.x - centre[0], p.y - centre[1], p.z - centre[2]);
        assert!((sqrt(d.dot(d)) - 2.0).abs() < 0.01 && d.z.abs() < 0.01, "bead {k} stays on its own loop: {} {} {}", d.x, d.y, d.z);
        let v = w.v(LINEAR_X, *bead as usize);
        assert!(v.x.abs() + v.y.abs() > 0.5, "and it is moving");
    }
}

/// The angle a body hinged about z has turned from where it started, from its rotation.
fn turned_about_z(w: &World, body: u32) -> f32 {
    let q = w.q(ROTATION_X, body as usize);
    2.0 * atan2(q.z, q.w)
}

#[test]
fn a_coupling_started_broken_holds_its_coordinates_from_the_first_substep() {
    // Two wheels hinged about z, one started at 1 rad/s and the other still, which breaks their 1 : 2 row. The row's impulse takes
    // the broken speed back at once: a jump, which the midpoint move of the poses read as a force over the substep, so the poses
    // kept h/2 of the broken speed and the angles stood h/2 rad off the row for good, where the speeds held it exactly
    // (1.05e-3 rad at 8 substeps of a 60 Hz step). A gear started broken did the same.
    for kind in [COORDS, GEAR] {
        let mut w = World::new(8, 8).unwrap();
        w.header_mut().gravity = [0.0; 3];
        let a = wheel(&mut w, v3(0.0, 0.0, 0.0), 1.0, 0.05);
        let b = wheel(&mut w, v3(3.0, 0.0, 0.0), 1.0, 0.05);
        // `wheel` adds each wheel's post just before it.
        let (post_a, post_b) = (a - 1, b - 1);
        let k = w.add_coupling(kind, a, b).unwrap();
        w.set_coupling(k, 0, [0.0, 0.0, 1.0]);
        w.set_coupling(k, 1, [0.0, 0.0, 1.0]);
        w.set_coupling(k, 6, [2.0, 0.0, 0.0]);
        w.set_coupling(k, 8, [0.0, 1.0, 0.2]);
        if kind == COORDS {
            w.set_coupling(k, 12, [post_a as f32, post_b as f32, 0.0]);
        }
        w.set_v(ANGULAR_X, a as usize, v3(0.0, 0.0, 1.0));
        run(&mut w, 90);
        let (qa, qb) = (turned_about_z(&w, a), turned_about_z(&w, b));
        assert!(qa > 0.1 && qb < -0.05, "kind {kind}: both turn, {qa} and {qb}");
        assert!((qa + 2.0 * qb).abs() < 1e-4, "kind {kind}: q_a + 2 q_b stays 0: {}", qa + 2.0 * qb);
    }
}

/// The angle `child` has turned about z in `parent`'s frame, from their rotations.
fn relative_turn_about_z(w: &World, parent: u32, child: u32) -> f32 {
    let q = w.q(ROTATION_X, parent as usize).conjugate().mul(w.q(ROTATION_X, child as usize));
    2.0 * atan2(q.z, q.w)
}

/// An arm of three links of 1 kg hinged about z from a fixed root and held as one tree, with the second and third links' hinges
/// coupled 1 : 2 (`coupleDofs`, kind COORDS), kicked so the whole arm turns and the second link turns against the first.
fn coupled_arm() -> (World, u32, [u32; 3], f32) {
    let mut w = World::new(8, 8).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let inertia = (0.8 * 0.8 + 0.2 * 0.2) / 12.0;
    let root = w.add_body(FIXED).unwrap();
    w.set_pose(root, v3(0.0, 0.0, 0.0), Q::IDENTITY, false);
    let links: Vec<u32> = (1..=3).map(|i| point(&mut w, v3(i as f32, 0.0, 0.0), 1.0, inertia)).collect();
    let mut parent = root;
    for &b in &links {
        let j = w.add_joint(parent, b, LOCK_LINEAR_ROWS | JOINT_LOCK * (6 << 3)).unwrap() as usize;
        w.set_joint_axis(j as u32, v3(0.0, 0.0, 1.0));
        w.set_s(JOINT_ANCHOR_B_X, j, -1.0);
        for (column, value) in [(MB_ROLE, 2), (MB_ROOT, root), (MB_NEXT, margoengine_physics_kernel::world::NONE), (MB_JOINT, j as u32), (MB_PARENT, parent)] {
            w.set_u(column, b as usize, value);
        }
        w.set_u(MB_NEXT, parent as usize, b);
        parent = b;
    }
    for (column, value) in [(MB_ROLE, 1), (MB_ROOT, root), (MB_JOINT, margoengine_physics_kernel::world::NONE), (MB_PARENT, margoengine_physics_kernel::world::NONE), (MB_NO_SELF, 1)] {
        w.set_u(column, root as usize, value);
    }
    for &b in &links {
        w.touch_body(b);
    }
    let [l1, l2, l3] = [links[0], links[1], links[2]];
    let k = w.add_coupling(COORDS, l2, l3).unwrap();
    w.set_coupling(k, 0, [0.0, 0.0, 1.0]);
    w.set_coupling(k, 1, [0.0, 0.0, 1.0]);
    w.set_coupling(k, 6, [2.0, 0.0, 0.0]);
    w.set_coupling(k, 8, [0.0, 1.0, 0.2]);
    w.set_coupling(k, 12, [l1 as f32, l2 as f32, 0.0]);
    w.set_v(ANGULAR_X, l1 as usize, v3(0.0, 0.0, 6.0 / inertia));
    w.set_v(ANGULAR_X, l2 as usize, v3(0.0, 0.0, 0.5 / inertia));
    (w, root, [l1, l2, l3], inertia)
}

#[test]
fn a_coupling_three_levels_down_a_turning_arm_holds_its_coordinates() {
    // An arm of three links hinged about z, held as one tree, with the second and third links' hinges coupled 1 : 2, kicked so the
    // whole arm turns and the second link turns against the first. The locks close at the substep's pose by a move in the mass
    // metric, which also turns the links about their free axes; with its error integrated from its speed the row never saw those
    // moves (0.024 rad off after 90 steps), and with the error read from the poses but only its bias to take it back it stood
    // 4.9e-3 rad off. With no gravity and no loads the arm keeps its angular momentum about the pivot, 6.5 N m s.
    let (mut w, root, [l1, l2, l3], inertia) = coupled_arm();
    let links = [l1, l2, l3];
    let momentum = |w: &World| -> f32 {
        links.iter().map(|&b| {
            let (c, v, s) = (w.v(CENTER_X, b as usize), w.v(LINEAR_X, b as usize), w.v(ANGULAR_X, b as usize));
            c.x * v.y - c.y * v.x + inertia * s.z
        }).sum()
    };
    let (mut worst, mut turned, mut drift) = (0.0f32, 0.0f32, 0.0f32);
    for _ in 0..90 {
        w.step(DT);
        let (q2, q3) = (relative_turn_about_z(&w, l1, l2), relative_turn_about_z(&w, l2, l3));
        worst = worst.max((q2 + 2.0 * q3).abs());
        turned = turned.max(relative_turn_about_z(&w, root, l1).abs());
        drift = drift.max((momentum(&w) - 6.5).abs());
    }
    println!("three levels down: q2 + 2 q3 worst {worst:e} rad, arm turned {turned} rad, momentum off by {drift} N m s");
    assert!(turned > 0.3, "the arm turned as a whole: {turned} rad");
    assert!(worst < 1e-5, "q2 + 2 q3 holds while the arm turns: {worst} rad");
    assert!(drift < 0.065, "the arm keeps its angular momentum about the pivot to 1 %: off by {drift} N m s");
}

#[test]
fn a_coordinates_coupling_holds_for_ten_minutes_of_turning() {
    // KB-PHYS-COORDSDRIFT1: with its error the sum of its speed, the row's two coordinates parted by the f32 rounding of the poses,
    // |q2 + 2 q3| 4.5e-4 rad at 10 s, 7.5e-3 at 60 s and 0.11 at 600 s. Read from the poses (`read_coords_error`), the error
    // is what the poses say, so it holds over the whole run. The coordinates are unwrapped step by step past whole turns.
    let (mut w, _, [l1, l2, l3], _) = coupled_arm();
    let (mut q2, mut q3) = (0.0f64, 0.0f64);
    let (mut last2, mut last3) = (0.0f32, 0.0f32);
    let wrap = |d: f32| -> f64 { (d - core::f32::consts::TAU * (d / core::f32::consts::TAU).round()) as f64 };
    let (mut worst, mut at) = (0.0f64, 0u32);
    for step in 1..=36_000u32 {
        w.step(DT);
        let (a, b) = (relative_turn_about_z(&w, l1, l2), relative_turn_about_z(&w, l2, l3));
        q2 += wrap(a - last2);
        q3 += wrap(b - last3);
        (last2, last3) = (a, b);
        let off = (q2 + 2.0 * q3).abs();
        if off > worst {
            (worst, at) = (off, step);
        }
    }
    println!("ten minutes: |q2 + 2 q3| worst {worst:e} rad at step {at}, q3 travelled {q3} rad");
    assert!(q3.abs() > 10.0, "the coupled links turned many times: q3 {q3} rad");
    assert!(worst < 1e-4, "q2 + 2 q3 holds for ten minutes: worst {worst:e} rad at step {at}");
}
