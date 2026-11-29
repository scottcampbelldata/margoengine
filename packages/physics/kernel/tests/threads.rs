// Islands solved on threads give the bits of one thread (docs/physics-framework.md, section 7, rule 7): a step is
// `step_begin`, then `solve_island` for each island on any thread's view of the world, then `step_end`. Each scene runs one
// thread at a time (`World::step`) and with its islands split over 1, 2, 4 and 8 threads, and the state hashes are compared
// after every step.
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;

/// The world, shared by the threads of one step: each makes a view of its own (`thread_view`) and solves only its islands.
struct Shared(*const World);
unsafe impl Sync for Shared {}
unsafe impl Send for Shared {}

/// One step with the islands split over `threads` threads in fixed runs of island numbers, the same runs whatever thread
/// takes them first.
fn step_on(w: &mut World, threads: usize) {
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

/// Runs `work(view, first, last)` over `count` items split into `threads` fixed runs, one a thread, each on a view of the world
/// of its own; returns each run's count in run order.
fn split(w: &World, threads: usize, count: usize, work: fn(&mut World, u32, u32) -> u32) -> Vec<u32> {
    let run = count.div_ceil(threads).max(1);
    let shared = Shared(w as *const World);
    std::thread::scope(|scope| {
        let runs: Vec<_> = (0..threads)
            .map(|t| {
                let shared = &shared;
                scope.spawn(move || {
                    // SAFETY: the world does nothing else while the runs go, and each run writes only its own rows.
                    let mut view = unsafe { &*shared.0 }.thread_view();
                    work(&mut view, (t * run).min(count) as u32, ((t + 1) * run).min(count) as u32)
                })
            })
            .collect();
        runs.into_iter().map(|run| run.join().unwrap()).collect()
    })
}

/// One step with the awake bodies' boxes, then the narrow phase's pairs, then the islands split over `threads` threads in
/// fixed runs. Returns the colliders fitted on threads, the pairs found on threads and the active pairs left to the world,
/// each run's count added in run order.
fn step_narrow_on(w: &mut World, threads: usize) -> (u32, u32, u32) {
    let Some(times) = w.step_start(DT) else { return (0, 0, 0) };
    let fitted: u32 = split(w, threads, w.header().awake as usize, |view, first, last| view.broad_refresh(first, last, DT)).iter().sum();
    let times = w.step_broad(DT, times);
    let pairs = w.header().active_pairs as usize;
    let kept = (0..pairs).filter(|&i| !w.threadable(w.uu(ACTIVE_PAIRS, i) as usize)).count() as u32;
    let found: u32 = split(w, threads, pairs, |view, first, last| view.narrow_pairs(first, last, DT)).iter().sum();
    let times = w.step_plan(DT, times);
    let islands = w.header().islands as usize;
    if w.island_major && islands > 0 {
        let run = islands.div_ceil(threads);
        let shared = Shared(w as *const World);
        std::thread::scope(|scope| {
            for t in 0..threads {
                let shared = &shared;
                scope.spawn(move || {
                    // SAFETY: as in `step_on`.
                    let mut view = unsafe { &*shared.0 }.thread_view();
                    for group in (t * run)..((t + 1) * run).min(islands) {
                        view.solve_island(group, DT);
                    }
                });
            }
        });
    }
    w.step_end(DT, times);
    (fitted, found, kept)
}

fn floor(w: &mut World) {
    let body = w.add_body(FIXED).unwrap();
    w.add_collider(body, SHAPE_BOX, [60.0, 0.5, 60.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, body as usize, v3(0.0, -0.5, 0.0));
}
fn dynamic(w: &mut World, shape: u32, size: [f32; 3], at: V3) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    w.add_collider(body, shape, size, [0.0; 3], IDENTITY, 1.0).unwrap();
    w.set_v(POSITION_X, body as usize, at);
    body
}

/// Stacks, a pile of balls, joint chains hung from a beam and from a sweeping kinematic platform, a kinematic platform under
/// two stacks, and spinning blocks: many islands of every kind, waking, sleeping and meeting.
fn scene(w: &mut World) {
    floor(w);
    for stack in 0..6 {
        for level in 0..5 {
            dynamic(w, SHAPE_BOX, [0.5; 3], v3(stack as f32 * 3.0 - 8.0, 0.5 + level as f32 * 1.01, -6.0));
        }
    }
    for i in 0..24 {
        dynamic(w, SHAPE_BALL, [0.25, 0.0, 0.0], v3(-4.0 + (i % 6) as f32 * 0.6, 3.0 + (i / 6) as f32 * 0.6, 4.0));
    }
    let beam = w.add_body(FIXED).unwrap();
    w.add_collider(beam, SHAPE_BOX, [20.0, 0.1, 0.1], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, beam as usize, v3(0.0, 9.0, 8.0));
    let sweeper = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.add_collider(sweeper, SHAPE_BOX, [0.3, 0.1, 0.3], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, sweeper as usize, v3(15.0, 9.0, 8.0));
    w.set_v(LINEAR_X, sweeper as usize, v3(-1.0, 0.0, 0.2));
    w.set_v(ANGULAR_X, sweeper as usize, v3(0.0, 0.3, 0.0));
    for chain in 0..5 {
        let mut above = if chain < 4 { beam } else { sweeper };
        let x = if chain < 4 { -9.0 + chain as f32 * 6.0 } else { 15.0 };
        for link in 0..5 {
            let body = dynamic(w, SHAPE_BALL, [0.2, 0.0, 0.0], v3(x + 0.1 * link as f32, 8.5 - link as f32, 8.0));
            let joint = w.add_joint(above, body, 7).unwrap();
            w.set_s(JOINT_ANCHOR_A_Y, joint as usize, if link == 0 { -0.1 } else { -0.5 });
            w.set_s(JOINT_ANCHOR_B_Y, joint as usize, 0.5);
            above = body;
        }
    }
    let lift = w.add_body(KINEMATIC_POSITION).unwrap();
    w.add_collider(lift, SHAPE_BOX, [3.0, 0.25, 1.5], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, lift as usize, v3(10.0, 0.25, 0.0));
    w.set_v(TARGET_X, lift as usize, v3(10.4, 0.6, 0.0));
    for stack in 0..2 {
        for level in 0..3 {
            dynamic(w, SHAPE_BOX, [0.4; 3], v3(8.5 + stack as f32 * 2.5, 0.9 + level as f32 * 0.81, 0.0));
        }
    }
    // A kinematic body on a smooth path (SMOOTH_PATH) under a stack: its chords are read at each island's stages.
    let smooth = w.add_body(KINEMATIC_POSITION).unwrap();
    w.add_collider(smooth, SHAPE_BOX, [1.5, 0.25, 1.5], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, smooth as usize, v3(-14.0, 0.25, 6.0));
    w.set_v(TARGET_X, smooth as usize, v3(-13.6, 0.5, 6.0));
    w.set_v(TARGET_LINEAR_X, smooth as usize, v3(3.0, 0.0, 0.5));
    w.set_u(FLAGS, smooth as usize, w.flags(smooth as usize) | SMOOTH_PATH);
    for level in 0..3 {
        dynamic(w, SHAPE_BOX, [0.4; 3], v3(-14.0, 0.9 + level as f32 * 0.81, 6.0));
    }
    for i in 0..6 {
        let spinner = dynamic(w, SHAPE_BOX, [0.3, 0.2, 0.4], v3(-10.0 + i as f32 * 1.5, 2.0, 0.0));
        w.set_v(ANGULAR_X, spinner as usize, v3(3.0 * i as f32, 20.0, 1.0));
    }
    // A chair (a seat on four legs) and a plate of four boxes, one body each: the pairs between a body and the floor solve
    // their friction as one patch (KB-PHYS-MULTIPAIRCREEP1), grouped from the step's lists alone.
    let chair = w.add_body(DYNAMIC).unwrap();
    w.add_collider(chair, SHAPE_BOX, [0.22, 0.02, 0.22], [0.0; 3], IDENTITY, 600.0).unwrap();
    for (x, z) in [(0.2f32, 0.2f32), (-0.2, 0.2), (0.2, -0.2), (-0.2, -0.2)] {
        w.add_collider(chair, SHAPE_BOX, [0.02, 0.225, 0.02], [x, -0.225, z], IDENTITY, 600.0).unwrap();
    }
    w.set_v(POSITION_X, chair as usize, v3(4.0, 0.46, -2.0));
    w.set_v(LINEAR_X, chair as usize, v3(0.8, 0.0, 0.3));
    let plate = w.add_body(DYNAMIC).unwrap();
    for (x, z) in [(0.06f32, 0.06f32), (-0.06, 0.06), (0.06, -0.06), (-0.06, -0.06)] {
        w.add_collider(plate, SHAPE_BOX, [0.06, 0.01, 0.06], [x, 0.0, z], IDENTITY, 600.0).unwrap();
    }
    w.set_v(POSITION_X, plate as usize, v3(6.0, 0.011, -2.0));
    w.set_v(ANGULAR_X, plate as usize, v3(0.0, 2.0, 0.0));
    // Two free plates, each struck by spinning bars with continuous collision at 300 m/s: their islands cut their substeps at
    // the strikes and find their points again (strike.rs, KB-PHYS-CCDKNOCK1).
    for (k, z) in [-20.0f32, -26.0].into_iter().enumerate() {
        let target = w.add_body(DYNAMIC).unwrap();
        w.add_collider(target, SHAPE_BOX, [0.01, 2.0, 2.0], [0.0; 3], IDENTITY, 1e5).unwrap();
        w.set_v(POSITION_X, target as usize, v3(40.0, 4.0, z));
        for i in 0..3 {
            let bar = dynamic(w, SHAPE_BOX, [0.02, 0.02, 0.06], v3(34.0 + i as f32, 3.0 + 0.7 * i as f32, z - 0.5 + 0.4 * i as f32));
            w.set_u(FLAGS, bar as usize, w.flags(bar as usize) | CCD);
            w.set_v(LINEAR_X, bar as usize, v3(300.0, 0.0, 0.0));
            w.set_v(ANGULAR_X, bar as usize, v3(30.0 + 7.0 * k as f32, 11.0 * i as f32, 23.0));
        }
    }
    struck_plates(w);
}

/// Three spinning bars with continuous collision at 300 m/s, the `k`th set, flying at a plate at x = 40 and `z`.
fn bars(w: &mut World, z: f32, k: usize) {
    for i in 0..3 {
        let bar = dynamic(w, SHAPE_BOX, [0.02, 0.02, 0.06], v3(34.0 + i as f32, 3.0 + 0.7 * i as f32, z - 0.5 + 0.4 * i as f32));
        w.set_u(FLAGS, bar as usize, w.flags(bar as usize) | CCD);
        w.set_v(LINEAR_X, bar as usize, v3(300.0, 0.0, 0.0));
        w.set_v(ANGULAR_X, bar as usize, v3(30.0 + 7.0 * k as f32, 11.0 * i as f32, 23.0));
    }
}

/// The contact modifier of the scene's modified plate: puts the normal on its nearest axis.
fn to_axis(w: &mut World, row: usize) {
    let n = w.v(PAIR_NORMAL_X, row);
    let axis = if n.x.abs() >= n.y.abs() && n.x.abs() >= n.z.abs() {
        v3(n.x.signum(), 0.0, 0.0)
    } else if n.y.abs() >= n.z.abs() {
        v3(0.0, n.y.signum(), 0.0)
    } else {
        v3(0.0, 0.0, n.z.signum())
    };
    w.set_v(PAIR_NORMAL_X, row, axis);
}

/// Plates of the kinds that take strike pieces since KB-PHYS-CCDKNOCK2, each struck by bars: a kinematicVelocity plate closing
/// at 20 m/s and turning, a kinematicPosition plate moving to a target, a fixed mesh wall of 8 by 8 quads, a free compound
/// plate of two halves, a free plate the contact modifier is shown, a plate hinged to a fixed post and one that is a multibody
/// link under its post. Their islands read the plates where each piece has them (`Window::into`), find the mesh's and the
/// compound's parts again by what each names (`collide_part`), solve the modified plate's island on the world
/// (`STRIKE_ON_WORLD`), and take each piece as a substep in the joints' and the tree's calls.
fn struck_plates(w: &mut World) {
    let mover = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.add_collider(mover, SHAPE_BOX, [0.01, 2.0, 2.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, mover as usize, v3(42.0, 4.0, -38.0));
    w.set_v(LINEAR_X, mover as usize, v3(-20.0, 0.0, 0.0));
    w.set_v(ANGULAR_X, mover as usize, v3(0.0, 0.0, 1.0));
    bars(w, -38.0, 3);
    let lift = w.add_body(KINEMATIC_POSITION).unwrap();
    w.add_collider(lift, SHAPE_BOX, [0.01, 2.0, 2.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, lift as usize, v3(40.0, 4.0, -44.0));
    w.set_v(TARGET_X, lift as usize, v3(39.7, 4.0, -44.0));
    bars(w, -44.0, 4);
    let wall = w.add_body(FIXED).unwrap();
    let n = 8usize;
    let mut vertices = vec![];
    for j in 0..=n {
        for i in 0..=n {
            vertices.push(v3(0.0, -2.0 + 4.0 * i as f32 / n as f32, -2.0 + 4.0 * j as f32 / n as f32));
        }
    }
    let at = |i: usize, j: usize| (i + (n + 1) * j) as u32;
    let mut triangles = vec![];
    for j in 0..n {
        for i in 0..n {
            triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
            triangles.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
        }
    }
    assert!(w.begin_mesh(vertices.len() as u32, triangles.len() as u32));
    let [_, v0, t0, _, _] = w.header().mesh_rows;
    for (i, &p) in vertices.iter().enumerate() {
        w.set_v(MESH_VERTEX_X, v0 as usize + i, p);
    }
    for (i, t) in triangles.iter().enumerate() {
        let row = t0 as usize + i;
        w.set_u(TRIANGLE_A, row, t[0]);
        w.set_u(TRIANGLE_B, row, t[1]);
        w.set_u(TRIANGLE_C, row, t[2]);
        for k in 0..3 {
            w.set_u(TRIANGLE_ACROSS_0 + k, row, margoengine_physics_kernel::world::NONE);
        }
    }
    let mesh = w.end_mesh(vertices.len() as u32, triangles.len() as u32, 0);
    assert!(mesh >= 0);
    w.add_collider(wall, SHAPE_TRIMESH, [mesh as f32, 0.0, 0.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(wall, v3(40.0, 4.0, -32.0), Q::IDENTITY, false);
    bars(w, -32.0, 2);
    let halves = w.add_body(DYNAMIC).unwrap();
    let c = w.add_collider(halves, SHAPE_COMPOUND, [0.0; 3], [0.0; 3], IDENTITY, 1e5).unwrap();
    w.add_compound_part(c, SHAPE_BOX, [0.01, 1.0, 2.0], [0.0, -1.0, 0.0], IDENTITY).unwrap();
    w.add_compound_part(c, SHAPE_BOX, [0.01, 1.0, 2.0], [0.0, 1.0, 0.0], IDENTITY).unwrap();
    w.update_mass(halves);
    w.set_v(POSITION_X, halves as usize, v3(40.0, 4.0, -50.0));
    bars(w, -50.0, 5);
    let shown = w.add_body(DYNAMIC).unwrap();
    let c = w.add_collider(shown, SHAPE_BOX, [0.01, 2.0, 2.0], [0.0; 3], IDENTITY, 1e5).unwrap();
    w.set_u(COLLIDER_FLAGS, c as usize, w.uu(COLLIDER_FLAGS, c as usize) | COLLIDER_MODIFY);
    w.modifier = Some(to_axis);
    w.update_mass(shown);
    w.set_v(POSITION_X, shown as usize, v3(40.0, 4.0, -68.0));
    bars(w, -68.0, 8);
    for (k, z) in [-56.0f32, -62.0].into_iter().enumerate() {
        let post = w.add_body(FIXED).unwrap();
        w.set_v(POSITION_X, post as usize, v3(40.0, 4.0, z));
        let plate = w.add_body(DYNAMIC).unwrap();
        w.add_collider(plate, SHAPE_BOX, [0.01, 2.0, 2.0], [0.0; 3], IDENTITY, 1e5).unwrap();
        w.update_mass(plate);
        w.set_v(POSITION_X, plate as usize, v3(40.0, 4.0, z));
        let joint = w.add_joint(post, plate, JOINT_LOCK * 7 | JOINT_LOCK * (6 << 3)).unwrap();
        w.set_joint_axis(joint, v3(0.0, 0.0, 1.0));
        if k == 1 {
            let none = margoengine_physics_kernel::world::NONE;
            for (column, value) in [(MB_ROLE, 2), (MB_ROOT, post), (MB_NEXT, none), (MB_JOINT, joint), (MB_PARENT, post)] {
                w.set_u(column, plate as usize, value);
            }
            w.set_u(MB_NEXT, post as usize, plate);
            for (column, value) in [(MB_ROLE, 1), (MB_ROOT, post), (MB_JOINT, none), (MB_PARENT, none), (MB_NO_SELF, 1)] {
                w.set_u(column, post as usize, value);
            }
            w.touch_body(plate);
        }
        bars(w, z, 6 + k);
    }
}

#[test]
fn islands_on_one_two_four_and_eight_threads_give_the_bits_of_one() {
    let mut serial = World::new(256, 256).unwrap();
    scene(&mut serial);
    let mut worlds: Vec<(usize, World)> = [1usize, 2, 4, 8]
        .into_iter()
        .map(|threads| {
            let mut w = World::new(256, 256).unwrap();
            scene(&mut w);
            (threads, w)
        })
        .collect();
    let mut most = 0;
    for step in 0..300 {
        serial.step(DT);
        most = most.max(serial.header().islands);
        for (threads, w) in worlds.iter_mut() {
            step_on(w, *threads);
            assert_eq!(w.hash(), serial.hash(), "{threads} threads: the state differs after step {step}");
        }
    }
    // The proof means something only if the steps had islands to share out.
    assert!(most >= 8, "at most {most} islands in a step");
    println!("up to {most} islands a step");
}

/// A dumbbell of one compound collider dropped among the balls: its pairs stay on the world (`threadable`), the rest go to threads.
fn mixed_scene(w: &mut World) {
    scene(w);
    let body = w.add_body(DYNAMIC).unwrap();
    let c = w.add_collider(body, SHAPE_COMPOUND, [0.0; 3], [0.0; 3], IDENTITY, 1.0).unwrap();
    w.add_compound_part(c, SHAPE_BALL, [0.3, 0.0, 0.0], [-0.6, 0.0, 0.0], IDENTITY).unwrap();
    w.add_compound_part(c, SHAPE_BALL, [0.3, 0.0, 0.0], [0.6, 0.0, 0.0], IDENTITY).unwrap();
    w.set_v(POSITION_X, body as usize, v3(-2.5, 6.0, 4.0));
}

#[test]
fn broad_and_narrow_phases_on_one_two_four_and_eight_threads_give_the_bits_of_one_and_the_same_work() {
    // The work counts are the proof the split is the same work: every awake collider's box is fitted once and every
    // threadable pair found once, on some thread, and the pairs left to the world (the compound's) are the same in every
    // run. Before each pair took a manifold of its own, 8 threads differed at step 2: a pair with no points kept the normal
    // of the pair found before it in its run. Both broad phases: the sweep along three axes (0) and the dynamic tree (1).
    for kind in [0u32, 1] {
        let mut serial = World::new(256, 256).unwrap();
        serial.header_mut().broad_kind = kind;
        mixed_scene(&mut serial);
        let mut worlds: Vec<(usize, World)> = [1usize, 2, 4, 8]
            .into_iter()
            .map(|threads| {
                let mut w = World::new(256, 256).unwrap();
                w.header_mut().broad_kind = kind;
                mixed_scene(&mut w);
                (threads, w)
            })
            .collect();
        let (mut most, mut kept, mut boxes) = (0u32, 0u32, 0u32);
        for step in 0..300 {
            serial.step(DT);
            let mut counts = vec![];
            for (threads, w) in worlds.iter_mut() {
                counts.push(step_narrow_on(w, *threads));
                assert_eq!(w.hash(), serial.hash(), "broad kind {kind}, {threads} threads: the state differs after step {step}");
            }
            assert!(counts.iter().all(|&c| c == counts[0]), "boxes fitted and pairs found on threads, and pairs left to the world, at step {step}: {counts:?}");
            boxes = boxes.max(counts[0].0);
            most = most.max(counts[0].1);
            kept = kept.max(counts[0].2);
        }
        assert!(boxes >= 32, "at most {boxes} boxes fitted in a step");
        assert!(most >= 32, "at most {most} threadable pairs in a step");
        assert!(kept >= 1, "no pair was left to the world");
        println!("broad kind {kind}: up to {boxes} boxes and {most} pairs a step on threads, up to {kept} pairs on the world");
    }
}
