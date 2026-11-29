//! Work counts of the lock projection where a path cannot close (KB-PHYS-LOCKSTALL1; feature `counts`, native only), in their
//! own binary so no other test's joints add to the counts, and one test at a time (`ONE`) as the counts are shared.
#![cfg(feature = "counts")]
use margoengine_physics_kernel::joints::LOCK_STEPS;
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;
use std::sync::Mutex;
use std::sync::atomic::Ordering::Relaxed;

const DT: f32 = 1.0 / 60.0;
const STEPS: u64 = 60;
static ONE: Mutex<()> = Mutex::new(());

fn point(w: &mut World, at: V3) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    let row = body as usize;
    w.set_s(INVERSE_MASS, row, 1.0);
    w.set_v(INERTIA_X, row, v3(0.1, 0.1, 0.1));
    w.set_v(INVERSE_INERTIA_X, row, v3(10.0, 10.0, 10.0));
    w.set_pose(body, at, Q::IDENTITY, false);
    w.set_u(FLAGS, row, w.flags(row) & !CAN_SLEEP);
    body
}

fn joint(w: &mut World, a: u32, b: u32, flags: u32, on_a: V3, on_b: V3) -> u32 {
    let joint = w.add_joint(a, b, flags).unwrap();
    w.set_v(JOINT_ANCHOR_A_X, joint as usize, on_a);
    w.set_v(JOINT_ANCHOR_B_X, joint as usize, on_b);
    joint
}

/// A kinematic hub at `at` turning at 2 rad/s about z.
fn hub(w: &mut World, at: V3) -> u32 {
    let hub = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.set_pose(hub, at, Q::IDENTITY, false);
    w.set_v(ANGULAR_X, hub as usize, v3(0.0, 0.0, 2.0));
    hub
}

/// Two balls between a wall and a turning hub, welded to each and joined by a ball joint: 15 lock rows on 12 freedoms with
/// the hub's anchor 3 m further off than the path reaches, so no pose closes it. Returns the ball welded to the hub.
fn held_open(w: &mut World, wall: u32) -> u32 {
    let hub = hub(w, v3(6.0, 0.0, 0.0));
    let a = point(w, v3(1.0, 0.0, 0.0));
    let b = point(w, v3(2.0, 0.0, 0.0));
    joint(w, wall, a, JOINT_LOCK * 63, v3(1.0, 0.0, 0.0), v3(0.0, 0.0, 0.0));
    joint(w, a, b, JOINT_LOCK * 7, v3(0.5, 0.0, 0.0), v3(-0.5, 0.0, 0.0));
    joint(w, b, hub, JOINT_LOCK * 63, v3(0.0, 0.0, 0.0), v3(-1.0, 0.0, 0.0));
    b
}

/// A chain of `links` balls hung from the wall at `x` by ball joints, at rest. Returns its last ball.
fn quiet_chain(w: &mut World, wall: u32, x: f32, links: usize) -> u32 {
    let (mut prev, mut on) = (wall, v3(x, 0.0, 0.0));
    for k in 0..links {
        let ball = point(w, v3(x, -(k as f32 + 1.0), 0.0));
        joint(w, prev, ball, JOINT_LOCK * 7, on, v3(0.0, 0.5, 0.0));
        (prev, on) = (ball, v3(0.0, -0.5, 0.0));
    }
    prev
}

/// The projection's iterates, path steps and joints read again over STEPS steps, and the stages it ran.
fn counted(w: &mut World) -> ([u64; 3], u64) {
    let before: [u64; 3] = core::array::from_fn(|k| LOCK_STEPS[k].load(Relaxed));
    for _ in 0..STEPS {
        w.step(DT);
    }
    (core::array::from_fn(|k| LOCK_STEPS[k].load(Relaxed) - before[k]), STEPS * 2 * w.header().substeps as u64)
}

#[test]
fn a_path_at_its_fixed_point_takes_no_more_iterates() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    // A weld no step can close whose solve moves no body and gives its locks nothing: each later iterate of the stage would
    // read the same rows and solve the same nothing, bit for bit. Before, each took all 24 iterates of every stage, each with
    // a refresh of every joint: 23,040 path steps in 960 stages for both.
    // A wall welded to a kinematic hub driven away from it: no body of the path can move.
    let mut w = World::new(16, 16).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    let away = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.set_pose(away, v3(3.0, 0.0, 0.0), Q::IDENTITY, false);
    w.set_v(LINEAR_X, away as usize, v3(1.0, 0.0, 0.0));
    joint(&mut w, wall, away, JOINT_LOCK * 63, v3(1.0, 0.0, 0.0), v3(-1.0, 0.0, 0.0));
    let ([iterates, paths, refreshed], stages) = counted(&mut w);
    println!("wall to hub: {iterates} iterates, {paths} path steps, {refreshed} joints refreshed in {stages} stages");
    assert!(paths <= 4 * stages, "a weld whose bodies cannot move took {paths} steps in {stages} stages");
    // A ball welded to the wall and to a turning hub out of reach.
    let mut w = World::new(16, 16).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    let hub = hub(&mut w, v3(6.0, 0.0, 0.0));
    let ball = point(&mut w, v3(1.0, 0.0, 0.0));
    joint(&mut w, wall, ball, JOINT_LOCK * 63, v3(1.0, 0.0, 0.0), v3(0.0, 0.0, 0.0));
    joint(&mut w, ball, hub, JOINT_LOCK * 63, v3(0.0, 0.0, 0.0), v3(-1.0, 0.0, 0.0));
    let ([iterates, paths, refreshed], stages) = counted(&mut w);
    println!("welded ball: {iterates} iterates, {paths} path steps, {refreshed} joints refreshed in {stages} stages");
    assert!(paths <= 4 * stages, "a ball welded out of reach took {paths} steps in {stages} stages");
}

#[test]
fn a_quiet_chain_is_not_read_again_at_another_path_s_iterates() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    // The path held open and a quiet chain of 20 balls in one island, joined by a limit that never reaches its stops: each
    // iterate and each cut of the open path read every joint of the island again before, the chain's 20 included, though
    // nothing moved them. Now only the path that moved is read again, so the chain costs the island what it costs alone.
    let mut w = World::new(16, 16).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    held_open(&mut w, wall);
    let (open, _) = counted(&mut w);
    let mut w = World::new(32, 32).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    quiet_chain(&mut w, wall, 3.0, 20);
    let (quiet, _) = counted(&mut w);
    let mut w = World::new(48, 48).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    let end = held_open(&mut w, wall);
    let last = quiet_chain(&mut w, wall, 3.0, 20);
    let limit = joint(&mut w, end, last, JOINT_LIMIT, v3(0.0, 0.0, 0.0), v3(0.0, 0.0, 0.0));
    w.set_s(JOINT_MIN_0, limit as usize, -100.0);
    w.set_s(JOINT_MAX_0, limit as usize, 100.0);
    let (both, _) = counted(&mut w);
    assert_eq!(w.header().islands, 1, "the limit joins the path and the chain into one island");
    println!("joints refreshed: open path {}, quiet chain {}, both in one island {}", open[2], quiet[2], both[2]);
    assert!(
        both[2] <= open[2] + 2 * quiet[2],
        "the island read {} joints again against {} for the path and {} for the chain alone",
        both[2],
        open[2],
        quiet[2]
    );
}

#[test]
fn a_path_its_ends_hold_open_stops_its_projection() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    // The path held open: each iterate's line search ran out with the gap still wider than the iterate found it, kept 1/256
    // of the step and tried again, to the cap of every stage: 23,040 path steps and 173,515 cuts in 960 stages before.
    let mut w = World::new(16, 16).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    held_open(&mut w, wall);
    let ([iterates, paths, refreshed], stages) = counted(&mut w);
    println!("held open: {iterates} iterates, {paths} path steps, {refreshed} joints refreshed in {stages} stages");
    assert!(paths <= 4 * stages, "a path that cannot close took {paths} steps in {stages} stages");
}
