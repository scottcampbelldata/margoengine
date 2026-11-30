// A floating origin (origin.rs, KB-PHYS-POSEROUND1): a scene far from the origin, its zero moved under it, steps as it does at
// the origin; a shift leaves everything but world places as it was, wakes nothing and replays to the bit.
use margoengine_physics_kernel::couplings::PULLEY;
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::origin::SHIFTED;
use margoengine_physics_kernel::world::{NONE, World};

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;
/// The recentring the physics package's `recenter: true` makes (src/physics.ts): a whole number of 8 m grains once the followed
/// point is 16 m out.
const RADIUS: f64 = 16.0;
const GRAIN: f64 = 8.0;

/// The deck repro of KB-PHYS-POSEROUND1: a deck driven to its pose each step at 17 m/s from `x0`, its targets worked out in
/// doubles, and a box riding it. With `recenter` the origin follows the deck by whole grains. The box's slip along the deck after
/// `steps`, and the words the shifts could not move exactly.
fn deck(x0: f64, steps: u32, recenter: bool, tree: bool) -> (f64, u32) {
    let mut w = World::new(4, 4).unwrap();
    if tree {
        w.switch_broad_phase();
    }
    let deck = w.add_body(KINEMATIC_POSITION).unwrap();
    w.add_collider(deck, SHAPE_BOX, [20.0, 0.5, 4.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    let b = w.add_body(DYNAMIC).unwrap();
    w.add_collider(b, SHAPE_BOX, [0.25, 0.25, 0.25], [0.0; 3], IDENTITY, 600.0).unwrap();
    let mut inexact = 0;
    // The scene's place of a world x, the origin taken off in doubles.
    let local = |w: &World, x: f64| (x - w.origin()[0]) as f32;
    let follow = |w: &mut World, at: f64| {
        if recenter && at.abs() >= RADIUS {
            w.shift_origin([(at / GRAIN).round() * GRAIN, 0.0, 0.0])
        } else {
            0
        }
    };
    // A scene that starts far moves its origin first: one step out there already costs the rounding this is for.
    inexact += follow(&mut w, x0);
    w.set_pose(deck, v3(local(&w, x0), -0.5, 0.0), Q::IDENTITY, true);
    w.set_pose(b, v3(local(&w, x0), 0.25, 0.0), Q::IDENTITY, true);
    w.set_u(FLAGS, b as usize, w.flags(b as usize) & !CAN_SLEEP);
    w.set_v(LINEAR_X, b as usize, v3(17.0, 0.0, 0.0));
    let rel = |w: &World| w.s(POSITION_X, b as usize) as f64 - w.s(POSITION_X, deck as usize) as f64;
    let start = rel(&w);
    for i in 1..=steps {
        let t = i as f64 / 60.0;
        w.set_v(TARGET_X, deck as usize, v3(local(&w, x0 + 17.0 * t), -0.5, 0.0));
        w.step(DT);
        let at = w.s(POSITION_X, deck as usize) as f64;
        inexact += follow(&mut w, at);
    }
    (rel(&w) - start, inexact)
}

#[test]
fn a_box_rides_a_deck_at_17_m_s_the_same_wherever_the_scene_starts() {
    // The bug: 1 km out, a minute at 17 m/s slides the box back 0.47 m along the deck.
    let (slip, _) = deck(1000.0, 3600, false, false);
    assert!(slip.abs() > 0.3, "without a shift the box slips {slip} m");
    for tree in [false, true] {
        // The deck's box ends 20 m out are left behind by each shift and round outward; the poses shift exactly.
        let home = deck(0.0, 3600, true, tree);
        assert!(home.0.abs() < 2.5e-3, "a minute slips {} m", home.0);
        for x0 in [1000.0, 100_000.0] {
            assert_eq!(deck(x0, 3600, true, tree), home, "from {x0} m, tree {tree}");
        }
    }
}

/// A trimesh of two triangles, a square of `half` metres a side each way on y = 0 of its body.
fn square(w: &mut World, half: f32) -> i32 {
    let vertices = [v3(-half, 0.0, -half), v3(-half, 0.0, half), v3(half, 0.0, -half), v3(half, 0.0, half)];
    let triangles = [[0u32, 1, 2], [2, 1, 3]];
    assert!(w.begin_mesh(4, 2));
    let [_, v0, t0, _, _] = w.header().mesh_rows;
    for (i, &p) in vertices.iter().enumerate() {
        w.set_v(MESH_VERTEX_X, v0 as usize + i, p);
    }
    for (i, t) in triangles.iter().enumerate() {
        let at = t0 as usize + i;
        for (k, column) in [TRIANGLE_A, TRIANGLE_B, TRIANGLE_C].into_iter().enumerate() {
            w.set_u(column, at, t[k]);
            w.set_u(TRIANGLE_ACROSS_0 + k, at, NONE);
        }
    }
    w.end_mesh(4, 2, 0)
}

fn mass_point(w: &mut World, at: V3, mass: f32) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    let row = body as usize;
    w.set_s(INVERSE_MASS, row, 1.0 / mass);
    w.set_v(INERTIA_X, row, v3(0.1, 0.1, 0.1));
    w.set_v(INVERSE_INERTIA_X, row, v3(10.0, 10.0, 10.0));
    w.set_pose(body, at, Q::IDENTITY, false);
    body
}

/// A floor and a stack of three boxes, a hinge chain swinging from a post, a pulley, a multibody chain, a ball dropped on a
/// trimesh and a CCD bullet shot at a thin wall, all about (x0, 0, z0). Every place is a whole multiple of 1/64 m, which an f32
/// holds exactly out to 2^17 m, so the same scene can be built at home and far away.
fn scene(w: &mut World, x0: f32, z0: f32) {
    let at = |x: f32, y: f32, z: f32| v3(x0 + x, y, z0 + z);
    let floor = w.add_body(FIXED).unwrap();
    w.add_collider(floor, SHAPE_BOX, [20.0, 0.5, 20.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(floor, at(0.0, -0.5, 0.0), Q::IDENTITY, false);
    for k in 0..3 {
        let b = w.add_body(DYNAMIC).unwrap();
        w.add_collider(b, SHAPE_BOX, [0.25, 0.25, 0.25], [0.0; 3], IDENTITY, 600.0).unwrap();
        w.set_pose(b, at(0.5 + 0.0625 * k as f32, 0.25 + 0.5 * k as f32, 0.0), Q::IDENTITY, false);
    }
    // A hinge chain, level at the start, so it swings down.
    let mut parent = w.add_body(FIXED).unwrap();
    w.set_pose(parent, at(-3.0, 4.0, 0.0), Q::IDENTITY, false);
    for i in 0..3 {
        let link = w.add_body(DYNAMIC).unwrap();
        w.add_collider(link, SHAPE_BOX, [0.25, 0.0625, 0.0625], [0.0; 3], IDENTITY, 500.0).unwrap();
        w.set_pose(link, at(-2.75 + 0.5 * i as f32, 4.0, 0.0), Q::IDENTITY, false);
        let joint = w.add_joint(parent, link, JOINT_LOCK * 7 | JOINT_LOCK * (6 << 3)).unwrap();
        w.set_v(JOINT_ANCHOR_A_X, joint as usize, v3(if i == 0 { 0.0 } else { 0.25 }, 0.0, 0.0));
        w.set_v(JOINT_ANCHOR_B_X, joint as usize, v3(-0.25, 0.0, 0.0));
        w.set_joint_axis(joint, v3(0.0, 0.0, 1.0));
        parent = link;
    }
    // An Atwood machine on a pulley whose ground points are world places.
    let (a, b) = (mass_point(w, at(5.0, 2.0, 3.0), 2.0), mass_point(w, at(7.0, 2.0, 3.0), 1.0));
    let rope = w.add_coupling(PULLEY, a, b).unwrap();
    w.set_coupling(rope, 4, [x0 + 5.0, 5.0, z0 + 3.0]);
    w.set_coupling(rope, 5, [x0 + 7.0, 5.0, z0 + 3.0]);
    w.set_coupling(rope, 6, [1.0, 0.0, 0.0]);
    w.set_coupling(rope, 7, [6.0, 0.0, 0.0]);
    // A multibody chain of four capsules along x from a wall.
    let wall = w.add_body(FIXED).unwrap();
    w.set_pose(wall, at(-6.0, 3.0, 3.0), Q::IDENTITY, false);
    let along_x = Q { x: 0.0, y: 0.0, z: -core::f32::consts::FRAC_1_SQRT_2, w: core::f32::consts::FRAC_1_SQRT_2 };
    let (mut rows, mut parent) = (Vec::new(), wall);
    for i in 0..4 {
        let link = w.add_body(DYNAMIC).unwrap();
        w.add_collider(link, SHAPE_CAPSULE, [0.03125, 0.125, 0.0], [0.0; 3], IDENTITY, 1000.0).unwrap();
        w.set_pose(link, at(-6.0 + 0.25 * i as f32 + 0.125, 3.0, 3.0), along_x, false);
        let j = w.add_joint(parent, link, JOINT_LOCK * 7).unwrap();
        w.set_s(JOINT_ANCHOR_A_Y, j as usize, if i == 0 { 0.0 } else { 0.125 });
        w.set_s(JOINT_ANCHOR_B_Y, j as usize, -0.125);
        for (column, value) in [(MB_ROLE, 2), (MB_ROOT, wall), (MB_NEXT, NONE), (MB_JOINT, j), (MB_PARENT, parent)] {
            w.set_u(column, link as usize, value);
        }
        w.set_u(MB_NEXT, parent as usize, link);
        rows.push(link);
        parent = link;
    }
    for (column, value) in [(MB_ROLE, 1), (MB_ROOT, wall), (MB_JOINT, NONE), (MB_PARENT, NONE), (MB_NO_SELF, 1)] {
        w.set_u(column, wall as usize, value);
    }
    for &link in &rows {
        w.touch_body(link);
    }
    // A ball dropped on a trimesh floor.
    let mesh = square(w, 2.0);
    let ground = w.add_body(FIXED).unwrap();
    w.add_collider(ground, SHAPE_TRIMESH, [mesh as f32, 0.0, 0.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(ground, at(10.0, 0.0, -3.0), Q::IDENTITY, false);
    let ball = w.add_body(DYNAMIC).unwrap();
    w.add_collider(ball, SHAPE_BALL, [0.25, 0.0, 0.0], [0.0; 3], IDENTITY, 1000.0).unwrap();
    w.set_pose(ball, at(10.0, 1.5, -3.0), Q::IDENTITY, false);
    // A CCD bullet at 200 m/s at a wall 5 cm thick.
    let target = w.add_body(FIXED).unwrap();
    w.add_collider(target, SHAPE_BOX, [0.03125, 1.0, 1.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(target, at(-10.0, 1.0, -3.0), Q::IDENTITY, false);
    let bullet = w.add_body(DYNAMIC).unwrap();
    w.add_collider(bullet, SHAPE_BALL, [0.03125, 0.0, 0.0], [0.0; 3], IDENTITY, 8000.0).unwrap();
    w.set_pose(bullet, at(-6.0, 1.0, -3.0), Q::IDENTITY, false);
    w.set_u(FLAGS, bullet as usize, w.flags(bullet as usize) | CCD);
    w.set_v(LINEAR_X, bullet as usize, v3(-200.0, 0.0, 0.0));
}

/// The words of every state column (`World::state_ranges` without the header), column by column.
fn columns(w: &World) -> Vec<Vec<u32>> {
    let mut out = Vec::new();
    let base = w.arena.base as *const u32;
    w.state_ranges(|from, words| {
        // The header's two ranges come first.
        if from * 4 < w.header().offsets[0] as usize {
            return;
        }
        out.push((from..from + words).map(|i| unsafe { *base.add(i) }).collect());
    });
    out
}

fn shifted_column(column: usize) -> bool {
    SHIFTED.iter().any(|&x| (x..x + 3).contains(&column))
}

#[test]
fn a_world_built_far_and_shifted_home_matches_one_built_at_home() {
    for tree in [false, true] {
        let (mut home, mut far) = (World::new(64, 64).unwrap(), World::new(64, 64).unwrap());
        if tree {
            home.switch_broad_phase();
            far.switch_broad_phase();
        }
        scene(&mut home, 0.0, 0.0);
        scene(&mut far, 4096.0, -1024.0);
        assert_eq!(far.shift_origin([4096.0, 0.0, -1024.0]), 0, "a scene on the grain shifts exactly");
        assert_eq!(far.origin(), [4096.0, 0.0, -1024.0]);
        for step in 0..600 {
            home.step(DT);
            far.step(DT);
            assert!(columns(&home) == columns(&far), "step {step}, tree {tree}: every state word equal");
        }
        assert_eq!(home.header().awake, far.header().awake);
    }
}

#[test]
fn an_exact_shift_and_its_reverse_leave_every_state_word_as_it_was() {
    let mut w = World::new(64, 64).unwrap();
    scene(&mut w, 1024.0, -1024.0);
    for _ in 0..120 {
        w.step(DT);
    }
    let (hash, arena) = (w.hash(), w.arena_hash());
    // Everything lies 512 m or more out along x and z, where x - 992 lands in the same binade or a lower one: exact.
    assert_eq!(w.shift_origin([992.0, 0.0, -992.0]), 0);
    assert_ne!(w.hash(), hash);
    // Back out: each word returns to the binade it came from, on the grain it came from.
    assert_eq!(w.shift_origin([-992.0, 0.0, 992.0]), 0);
    assert_eq!(w.origin(), [0.0, 0.0, 0.0]);
    assert_eq!((w.hash(), w.arena_hash()), (hash, arena));
}

#[test]
fn joint_and_contact_impulses_are_untouched_by_a_shift() {
    let mut w = World::new(64, 64).unwrap();
    scene(&mut w, 1024.0, 0.0);
    for _ in 0..120 {
        w.step(DT);
    }
    let before = columns(&w);
    assert_eq!(w.shift_origin([1024.0, 0.0, 0.0]), 0);
    let after = columns(&w);
    // Every column but the world places, the couplings' words and the scratch is kept to the bit: impulses, warm starts,
    // anchors, arms, separations, speeds, sleep.
    let mut kept = Vec::new();
    for column in 0..COLUMNS {
        if !SCRATCH.contains(&column) {
            kept.push(column);
        }
    }
    assert_eq!(kept.len(), before.len());
    let mut moved = 0;
    for (i, &column) in kept.iter().enumerate() {
        if shifted_column(column) || column == COUPLINGS {
            moved += (before[i] != after[i]) as u32;
        } else {
            assert!(before[i] == after[i], "column {column} changed");
        }
    }
    assert!(moved > 0);
    let carried = |w: &World| (0..w.header().joint_rows as usize).map(|j| w.s(JOINT_IMPULSE_0, j)).sum::<f32>();
    assert!(carried(&w) != 0.0, "the joints carry impulses");
}

#[test]
fn sleepers_stay_asleep_and_keep_their_gaps_through_a_shift() {
    let mut w = World::new(8, 8).unwrap();
    let floor = w.add_body(FIXED).unwrap();
    w.add_collider(floor, SHAPE_BOX, [50.0, 0.5, 50.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(floor, v3(1000.0, -0.5, 0.0), Q::IDENTITY, true);
    let mut boxes = vec![];
    for k in 0..4 {
        let b = w.add_body(DYNAMIC).unwrap();
        w.add_collider(b, SHAPE_BOX, [0.25, 0.25, 0.25], [0.0; 3], IDENTITY, 600.0).unwrap();
        w.set_pose(b, v3(1000.3, 0.25 + 0.5 * k as f32, 0.0), Q::IDENTITY, true);
        boxes.push(b);
    }
    for _ in 0..600 {
        w.step(DT);
    }
    assert_eq!(w.header().awake, 0, "the stack sleeps");
    let gaps = |w: &World| boxes.windows(2).map(|p| w.s(POSITION_Y, p[1] as usize) - w.s(POSITION_Y, p[0] as usize)).collect::<Vec<_>>();
    let xs = |w: &World| boxes.iter().map(|&b| w.s(POSITION_X, b as usize) as f64).collect::<Vec<_>>();
    let (before, x_before) = (gaps(&w), xs(&w));
    assert_eq!(w.shift_origin([992.0, 0.0, 0.0]), 0);
    assert_eq!(w.header().awake, 0, "a shift wakes nothing");
    for _ in 0..120 {
        w.step(DT);
    }
    assert_eq!(w.header().awake, 0);
    assert_eq!(gaps(&w), before);
    assert_eq!(xs(&w).iter().map(|x| x + 992.0).collect::<Vec<_>>(), x_before);
}

/// The deepest contact of the world, as a positive depth.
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

/// A ball resting on a floor whose top is at height `h`, 300 steps; the origin then moves up by `lift`, 300 steps more. The
/// depth at the end.
fn ball(h: f32, lift: f64) -> f32 {
    let mut w = World::new(4, 4).unwrap();
    let floor = w.add_body(FIXED).unwrap();
    w.add_collider(floor, SHAPE_BOX, [50.0, 0.5, 50.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(floor, v3(0.0, h - 0.5, 0.0), Q::IDENTITY, true);
    let b = w.add_body(DYNAMIC).unwrap();
    w.add_collider(b, SHAPE_BALL, [0.5, 0.0, 0.0], [0.0; 3], IDENTITY, 1.0).unwrap();
    w.set_pose(b, v3(0.0, h + 0.5, 0.0), Q::IDENTITY, true);
    w.set_u(FLAGS, b as usize, w.flags(b as usize) & !CAN_SLEEP);
    for _ in 0..300 {
        w.step(DT);
    }
    if lift != 0.0 {
        w.shift_origin([0.0, lift, 0.0]);
    }
    for _ in 0..300 {
        w.step(DT);
    }
    deepest(&w)
}

#[test]
fn a_ball_rests_at_the_origin_depth_once_the_origin_is_under_it() {
    let home = ball(0.0, 0.0);
    assert!(home > 0.0);
    // 1 km up the rounding of the slop's band holds the ball off its floor; 100 m up it rests shallower than at home.
    assert_ne!(ball(1000.0, 0.0), home);
    assert_ne!(ball(100.0, 0.0), home);
    for h in [100.0f32, 1000.0] {
        assert_eq!(ball(h, h as f64), home, "{h} m up, the origin moved under it");
    }
}

/// True when every list of the sweep is in order: by value, a min end before a max end at the same value.
fn sorted(w: &World) -> bool {
    (0..3).all(|axis| {
        (1..w.header().endpoints as usize).all(|at| {
            let (a, b) = (w.s(ENDPOINT_VALUE_X + axis, at - 1), w.s(ENDPOINT_VALUE_X + axis, at));
            let (ia, ib) = (w.uu(ENDPOINT_ID_X + axis, at - 1), w.uu(ENDPOINT_ID_X + axis, at));
            a < b || (a == b && !(ia & 1 == 1 && ib & 1 == 0))
        })
    })
}

#[test]
fn a_body_left_behind_rounds_once_and_its_box_still_holds_it() {
    for tree in [false, true] {
        let mut w = World::new(8, 8).unwrap();
        if tree {
            w.switch_broad_phase();
        }
        // Boxes near home whose places a far origin cannot hold, the third (kinematic) 10 um apart from the second's fat box.
        let mut rows = Vec::new();
        for (x, kind) in [(0.3f32, FIXED), (2.1, FIXED), (2.58001, KINEMATIC_POSITION)] {
            let b = w.add_body(kind).unwrap();
            w.add_collider(b, SHAPE_BOX, [0.2, 0.2, 0.2], [0.0; 3], IDENTITY, 0.0).unwrap();
            w.set_pose(b, v3(x, 0.1, 0.0), Q::IDENTITY, false);
            rows.push(b);
        }
        let ball = w.add_body(DYNAMIC).unwrap();
        w.add_collider(ball, SHAPE_BALL, [0.25, 0.0, 0.0], [0.0; 3], IDENTITY, 1000.0).unwrap();
        w.set_pose(ball, v3(0.3, 2.0, 0.0), Q::IDENTITY, false);
        for _ in 0..10 {
            w.step(DT);
        }
        let place: Vec<f64> = rows.iter().map(|&b| w.s(POSITION_X, b as usize) as f64).collect();
        let inexact = w.shift_origin([-1000.0, 0.0, 0.0]);
        assert!(inexact > 0, "the boxes left behind round");
        for (i, &b) in rows.iter().enumerate() {
            let x = w.s(POSITION_X, b as usize) as f64;
            // Once, to the nearest f32: half a last place at 1 km.
            assert!((x - (place[i] + 1000.0)).abs() <= 0.5 * 2f64.powi(-14), "body {b} at {x}");
            let c = w.uu(FIRST_COLLIDER, b as usize) as usize;
            let (low, high) = (w.v(FAT_MIN_X, c), w.v(FAT_MAX_X, c));
            assert!(low.x as f64 <= x - 0.2 && high.x as f64 >= x + 0.2, "its fat box holds its shape");
        }
        if tree {
            // Every node of the tree holds its children.
            for n in 0..w.header().tree_used as usize {
                let (l, r) = (w.uu(TREE_LEFT, n), w.uu(TREE_RIGHT, n));
                for child in [l, r] {
                    if child != NONE && w.uu(TREE_COLLIDER, n) == NONE {
                        let ch = child as usize;
                        for k in 0..3 {
                            assert!(w.s(TREE_MIN_X + k, n) <= w.s(TREE_MIN_X + k, ch));
                            assert!(w.s(TREE_MAX_X + k, n) >= w.s(TREE_MAX_X + k, ch));
                        }
                    }
                }
            }
        } else {
            assert!(sorted(&w), "the sweep's lists stay in order");
        }
        for _ in 0..120 {
            w.step(DT);
        }
        let y = w.s(POSITION_Y, ball as usize);
        assert!((y - 0.55).abs() < 0.01, "the ball still lands on the first box: {y}");
    }
}

/// One step with the islands split over `threads` threads, as tests/threads.rs does.
fn step_on(w: &mut World, threads: usize) {
    struct Shared(*const World);
    unsafe impl Sync for Shared {}
    unsafe impl Send for Shared {}
    let Some(times) = w.step_begin(DT) else { return };
    let islands = w.header().islands as usize;
    if w.island_major && islands > 0 {
        let run = islands.div_ceil(threads);
        let shared = Shared(w as *const World);
        std::thread::scope(|scope| {
            for t in 0..threads {
                let shared = &shared;
                scope.spawn(move || {
                    // SAFETY: the world does nothing else while the islands solve, and islands share no row a solve writes.
                    let mut view = unsafe { &*shared.0 }.thread_view();
                    for group in (t * run)..((t + 1) * run).min(islands) {
                        view.solve_island(group, DT);
                    }
                });
            }
        });
    }
    w.step_end(DT, times);
}

/// The world's whole block, as `KernelWorld.snapshot` copies it.
fn snapshot(w: &World) -> Vec<u8> {
    let bytes = w.header().bytes as usize;
    unsafe { core::slice::from_raw_parts(w.arena.base, bytes) }.to_vec()
}

fn restore(w: &mut World, state: &[u8]) {
    assert_eq!(w.header().bytes as usize, state.len());
    unsafe { core::slice::from_raw_parts_mut(w.arena.base, state.len()) }.copy_from_slice(state);
}

/// The scene stepped 360 times with shifts at steps 90 and 200, on `threads` threads (0 for `World::step`); the hash every step.
/// With `snap`, a snapshot is taken at step 150 and put back at step 300, and the run goes on from there to 360 again.
fn replay(threads: usize, snap: bool) -> Vec<u32> {
    let mut w = World::new(64, 64).unwrap();
    scene(&mut w, 1024.0, 512.0);
    w.shift_origin([1024.0, 0.0, 512.0]);
    let (mut hashes, mut saved, mut restored) = (Vec::new(), None, false);
    let mut step = 0;
    while step < 360 {
        if step == 90 {
            w.shift_origin([-8.0, 0.0, 16.0]);
        }
        if step == 200 {
            w.shift_origin([64.0, 0.0, -8.0]);
        }
        if snap && step == 150 && !restored {
            saved = Some((snapshot(&w), w.origin(), w.header().layout));
        }
        if threads == 0 { w.step(DT) } else { step_on(&mut w, threads) }
        hashes.push(w.hash());
        step += 1;
        if snap && step == 300 {
            if let Some((state, origin, layout)) = saved.take() {
                assert_eq!(w.header().layout, layout, "the scene keeps its layout, so the snapshot's words lie where they did");
                restore(&mut w, &state);
                restored = true;
                assert_eq!(w.origin(), origin, "the snapshot carries the origin");
                hashes.truncate(150);
                step = 150;
            }
        }
    }
    hashes
}

#[test]
fn a_replay_with_shifts_hashes_the_same_twice_and_through_a_snapshot() {
    let first = replay(0, false);
    assert_eq!(first.len(), 360);
    assert_eq!(replay(0, false), first);
    assert_eq!(replay(0, true), first);
    for threads in [2, 4] {
        assert_eq!(replay(threads, false), first, "{threads} threads");
    }
}

/// The f32 columns of src/layout.rs that hold no world place, by name, a family `NAME_*` for a run of numbered ones. A column
/// added to the layout fails `every_f32_column_is_classed_for_the_shift` until it is classed here or in `origin::SHIFTED`.
const KEPT: &[&str] = &[
    // Bodies: turns, speeds, loads, masses and settings, places in the body's frame, a step's scratch.
    "ROTATION_*", "PREVIOUS_ROTATION_*", "TURNED", "LINEAR_*", "ANGULAR_*", "TARGET_LINEAR_*", "TARGET_ANGULAR_*", "START_LINEAR_*",
    "START_ANGULAR_*", "LOCAL_CENTER_*", "LOCK_SHIFT_*", "LOCK_SHIFT_SPIN_*", "MID_START_*", "MID_START_SPIN_*", "SPRING_CHANGE_*",
    "SPRING_CHANGE_SPIN_*", "FORCE_*", "TORQUE_*", "IMPULSE_*", "ANGULAR_IMPULSE_*", "INVERSE_MASS", "INERTIA_*", "INVERSE_INERTIA_*",
    "INERTIA_FRAME_*", "GRAVITY_SCALE", "DOMINANCE", "LINEAR_DAMPING", "ANGULAR_DAMPING", "MAX_LINEAR", "MAX_ANGULAR",
    "TARGET_ROTATION_*", "ADDITIONAL_MASS", "SOFT_CCD", "OWN_MASS", "OWN_CENTER_*", "OWN_INERTIA_*", "OWN_FRAME_*", "SLEEP_TIME",
    "SLEEP_ENERGY", "SLEEP_LIMIT", "SLEEP_AFTER", "FLOW_*", "DRAG_ACROSS", "DRAG_ALONG", "DRAG_AT_*", "ADDED_ALONG", "SOLVE_MASS_*",
    "SOLVE_INERTIA_*", "TILT_MASS", "TILT_Y", "TILT_G", "TILT_A", "TILT_BASE", "TILT_TOP",
    // Colliders: shapes in their bodies' frames and materials.
    "COLLIDER_A", "COLLIDER_B", "COLLIDER_C", "COLLIDER_X", "COLLIDER_Y", "COLLIDER_Z", "COLLIDER_ROTATION_*", "COLLIDER_DENSITY",
    "COLLIDER_OWN_MASS", "COLLIDER_OWN_CENTER_*", "COLLIDER_OWN_INERTIA_*", "COLLIDER_OWN_FRAME_*", "COLLIDER_SKIN", "COLLIDER_BORDER",
    "COLLIDER_FRICTION", "COLLIDER_RESTITUTION",
    // Pairs: directions, speeds, impulses, the relative pose, materials.
    "PAIR_NORMAL_*", "PAIR_FORCE", "PAIR_FRICTION", "PAIR_RESTITUTION", "PAIR_TANGENT_*", "PAIR_SURFACE_*", "PAIR_TWIST",
    "PAIR_TILT_GAIN", "PAIR_REL_*", "PAIR_REL_ROT_*", "PAIR_LOCAL_NORMAL_*", "PATCH_SIGN",
    // Contacts: anchors and arms in the bodies' frames, depths, impulses, masses.
    "CONTACT_CUT", "CONTACT_ANCHOR_A_*", "CONTACT_ANCHOR_B_*", "CONTACT_SEPARATION", "CONTACT_NORMAL_IMPULSE", "CONTACT_TANGENT_*",
    "CONTACT_DRIFT_*", "CONTACT_ARM_A_*", "CONTACT_ARM_B_*", "CONTACT_NORMAL_MASS", "CONTACT_TANGENT_MASS", "CONTACT_OTHER_MASS",
    "CONTACT_APPROACH",
    // Shapes in their own frames: hulls, meshes, voxels.
    "HULL_*", "VERTEX_*", "FACE_NORMAL_*", "FACE_OFFSET", "MESH_BOX_*", "MESH_HALF_*", "MESH_RADIUS", "MESH_VOLUME", "MESH_COM_*",
    "MESH_MOMENT_*", "MESH_FRAME_*", "MESH_MOTION", "VOXEL_SIZE_*", "MESH_VERTEX_*", "NODE_MIN_*", "NODE_MAX_*",
    // Joints: anchors and frames in the bodies' frames, limits, motors, impulses; the solving joints' scratch, whose one world
    // place (`LockStart`'s poses) each substep's first refresh writes before it is read; the locks' Newton solves.
    "JOINT_ANCHOR_A_*", "JOINT_ANCHOR_B_*", "JOINT_FRAME_A_*", "JOINT_FRAME_B_*", "JOINT_MIN_*", "JOINT_MAX_*", "JOINT_TARGET_*",
    "JOINT_SPEED_*", "JOINT_STIFFNESS_*", "JOINT_DAMPING_*", "JOINT_CAP_*", "JOINT_IMPULSE_*", "JOINT_LEAVE_*", "JOINT_BEGAN_*",
    "JOINT_REACH", "JOINT_LOCK_P_*", "JOINT_MOTOR_*", "JOINT_ANGLE", "JOINT_DRIVE_*", "JOINT_LIMIT_HERTZ", "JOINT_LIMIT_ZETA",
    "JOINT_BREAK_FORCE", "JOINT_BREAK_TORQUE", "JOINT_SOFT_LINEAR_HERTZ", "JOINT_SOFT_LINEAR_ZETA", "JOINT_SOFT_ANGULAR_HERTZ",
    "JOINT_SOFT_ANGULAR_ZETA", "JOINT_ARMATURE_*", "JOINT_ROTOR_*", "SOLVE_SHARE", "JOINT_SCRATCH", "NEWTON",
    // Couplings (their world places, a pulley's grounds and a rack's start, are shifted by kind in origin.rs) and paths (A's frame).
    "COUPLINGS", "PATH_WORD",
];

#[test]
fn every_f32_column_is_classed_for_the_shift() {
    let source = include_str!("../src/layout.rs");
    let table = &source[source.find("columns! {").unwrap()..];
    let table = &table[..table.find("\n}").unwrap()];
    let names = [
        "POSITION", "PREVIOUS", "CENTER", "TARGET", "FAT_MIN", "FAT_MAX", "ENDPOINT_VALUE", "TREE_MIN", "TREE_MAX", "CONTACT",
    ];
    let shifted = |name: &str| names.iter().any(|n| ["_X", "_Y", "_Z"].iter().any(|axis| name == format!("{n}{axis}")));
    let kept = |name: &str| {
        KEPT.iter().any(|k| match k.strip_suffix('*') {
            Some(stem) => name.strip_prefix(stem).is_some_and(|rest| !rest.is_empty()),
            None => name == *k,
        })
    };
    let mut count = 0;
    for line in table.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        if words.len() != 3 || words[1] != "f32" {
            continue;
        }
        let name = words[0];
        count += 1;
        assert!(shifted(name) != kept(name), "{name}: class it once, in origin::SHIFTED or in KEPT");
    }
    assert_eq!(names.len(), SHIFTED.len());
    assert!(count > 300);
}

/// The locality pair of `packages/physics/tests/locality.test.js` (KB-PHYS-ISLANDZERO1): a floor, box A at the zero, pushed
/// along x before every step or left to rest and sleep, and box B tumbling down 20 m away, never touching A. The zero moves
/// as `recenter: true` moves it (the middle of the awake bodies' box, 16 m radius, 8 m grains) when `history` is None, or
/// at the steps and by the offsets `history` gives. B's pose, speeds and centre words after every step, the shifts made and
/// how far A got.
fn apart(push: bool, steps: u32, history: Option<&[(u32, f64)]>) -> (Vec<[u32; 16]>, Vec<(u32, f64)>, f32) {
    let mut w = World::new(4, 4).unwrap();
    let floor = w.add_body(FIXED).unwrap();
    w.add_collider(floor, SHAPE_BOX, [40.0, 0.5, 10.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(floor, v3(0.0, -0.5, 0.0), Q::IDENTITY, false);
    let a = w.add_body(DYNAMIC).unwrap();
    w.add_collider(a, SHAPE_BOX, [0.3, 0.3, 0.3], [0.0; 3], IDENTITY, 1000.0).unwrap();
    w.set_pose(a, v3(0.0, 1.0, 0.0), Q::IDENTITY, false);
    let b = w.add_body(DYNAMIC).unwrap();
    w.add_collider(b, SHAPE_BOX, [0.2, 0.4, 0.2], [0.0; 3], IDENTITY, 1000.0).unwrap();
    w.set_pose(b, v3(20.0, 2.0, 0.0), Q::IDENTITY, false);
    w.set_v(ANGULAR_X, b as usize, v3(0.0, 1.0, 2.0));
    let (mut words, mut shifts, mut reach) = (Vec::new(), Vec::new(), 0f32);
    for step in 0..steps {
        if push {
            w.wake(a);
            let v = w.v(LINEAR_X, a as usize);
            w.set_v(LINEAR_X, a as usize, v3(v.x + 0.25, v.y, v.z));
        }
        let shift = match history {
            Some(given) => given.iter().find(|s| s.0 == step).map_or(0.0, |s| s.1),
            None => {
                let awake = w.header().awake as usize;
                let (mut low, mut high) = (f32::INFINITY, f32::NEG_INFINITY);
                for i in 0..awake {
                    let x = w.s(POSITION_X, w.uu(AWAKE, i) as usize);
                    low = low.min(x);
                    high = high.max(x);
                }
                let middle = (low as f64 + high as f64) / 2.0;
                if awake > 0 && middle.abs() > RADIUS { (middle / GRAIN).round() * GRAIN } else { 0.0 }
            }
        };
        if shift != 0.0 {
            // The floor's far box end moves outward and rounds once (outward); every pose shifts exactly.
            w.shift_origin([shift, 0.0, 0.0]);
            shifts.push((step, shift));
        }
        w.step(DT);
        reach = reach.max(w.s(POSITION_X, a as usize) + w.origin()[0] as f32);
        let mut row = [0u32; 16];
        for (k, column) in (POSITION_X..=ROTATION_W).chain(LINEAR_X..=ANGULAR_Z).chain(CENTER_X..=CENTER_Z).enumerate() {
            row[k] = w.s(column, b as usize).to_bits();
        }
        words.push(row);
    }
    (words, shifts, reach)
}

#[test]
fn a_box_keeps_its_bits_when_a_box_it_never_touches_moves_under_the_same_zero_history() {
    let steps = 90;
    // With the zero moved by the recentre rule, the history reads A: at rest A sleeps, the awake box is B alone, its middle
    // 19.7 m out, and the zero moves 16 m; pushed, A stays awake and pulls the middle in (KB-PHYS-ISLANDZERO1).
    let (_, still, _) = apart(false, steps, None);
    let (_, pushed, reach) = apart(true, steps, None);
    assert!(reach + 0.3 < 20.0 - 0.4 - 1.0, "A reached x {reach}");
    assert!(!still.is_empty() && still != pushed, "the recentre histories: still {still:?}, pushed {pushed:?}");
    // The whole coupling is that history: under either one, pushing A leaves every one of B's words as it was, step by step.
    for history in [&still, &pushed] {
        let (rest, _, _) = apart(false, steps, Some(history));
        let (moved, _, _) = apart(true, steps, Some(history));
        for (step, (x, y)) in rest.iter().zip(&moved).enumerate() {
            assert_eq!(x, y, "B after step {} under the history {history:?}", step + 1);
        }
    }
}
