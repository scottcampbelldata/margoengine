//! A path's Newton factor kept from `shed_locks` for `take_back_locked`, which solve on the same matrix: the bits a whole
//! second solve gives, every word of the world included, and one factor fewer a path a substep (feature `counts`). One test
//! in its own binary, so no other test's joints add to the counts.
#[cfg(feature = "counts")]
use margoengine_physics_kernel::joints::LOCK_STEPS;
use margoengine_physics_kernel::joints::{BANDED_ROWS, KEEP_FACTORS};
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;
#[cfg(feature = "counts")]
use std::sync::atomic::Ordering::Relaxed;

const DT: f32 = 1.0 / 60.0;
const STEPS: usize = 60;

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

fn joint(w: &mut World, a: u32, b: u32, flags: u32, on_a: V3, on_b: V3) {
    let joint = w.add_joint(a, b, flags).unwrap();
    w.set_v(JOINT_ANCHOR_A_X, joint as usize, on_a);
    w.set_v(JOINT_ANCHOR_B_X, joint as usize, on_b);
}

/// A chain of `links` balls level with its pivot, joined at arms of 0.05 m, so it swings and its links turn.
fn swinging_chain(links: usize) -> World {
    let mut w = World::new(links as u32 + 1, 4).unwrap();
    let pivot = w.add_body(FIXED).unwrap();
    let mut above = pivot;
    for i in 0..links {
        let ball = point(&mut w, v3(0.1 * (i + 1) as f32, 0.0, 0.0));
        let on_a = if above == pivot { v3(0.0, 0.0, 0.0) } else { v3(0.05, 0.0, 0.0) };
        joint(&mut w, above, ball, JOINT_LOCK * 7, on_a, v3(-0.05, 0.0, 0.0));
        above = ball;
    }
    w
}

/// Pendulums whose bobs hang by their centres: the take-back has no turn to take, so no second solve comes.
fn centred_pendulums() -> World {
    let mut w = World::new(8, 4).unwrap();
    for k in 0..3 {
        let pivot = w.add_body(FIXED).unwrap();
        w.set_pose(pivot, v3(2.0 * k as f32, 0.0, 0.0), Q::IDENTITY, false);
        let bob = point(&mut w, v3(2.0 * k as f32 + 0.6, -0.8, 0.0));
        joint(&mut w, pivot, bob, JOINT_LOCK * 7, v3(0.6, -0.8, 0.0), v3(0.0, 0.0, 0.0));
    }
    w
}

/// Two balls welded between a wall and a turning hub out of reach: 15 lock rows on 12 freedoms, a row that depends.
fn held_open() -> World {
    let mut w = World::new(8, 4).unwrap();
    let wall = w.add_body(FIXED).unwrap();
    let hub = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.set_pose(hub, v3(6.0, 0.0, 0.0), Q::IDENTITY, false);
    w.set_v(ANGULAR_X, hub as usize, v3(0.0, 0.0, 2.0));
    let a = point(&mut w, v3(1.0, 0.0, 0.0));
    let b = point(&mut w, v3(2.0, 0.0, 0.0));
    joint(&mut w, wall, a, JOINT_LOCK * 63, v3(1.0, 0.0, 0.0), v3(0.0, 0.0, 0.0));
    joint(&mut w, a, b, JOINT_LOCK * 7, v3(0.5, 0.0, 0.0), v3(-0.5, 0.0, 0.0));
    joint(&mut w, b, hub, JOINT_LOCK * 63, v3(0.0, 0.0, 0.0), v3(-1.0, 0.0, 0.0));
    w
}

/// The state and arena hashes after each of STEPS steps, with the factors kept or not, and the Newton solves and factors.
fn run(make: fn() -> World, keep: bool) -> (Vec<(u32, u32)>, u64, u64) {
    KEEP_FACTORS.with(|k| k.set(keep));
    let mut w = make();
    #[cfg(feature = "counts")]
    let before = [LOCK_STEPS[3].load(Relaxed), LOCK_STEPS[4].load(Relaxed)];
    let mut hashes = Vec::new();
    for _ in 0..STEPS {
        w.step(DT);
        hashes.push((w.hash(), w.arena_hash()));
    }
    KEEP_FACTORS.with(|k| k.set(true));
    #[cfg(feature = "counts")]
    return (hashes, LOCK_STEPS[3].load(Relaxed) - before[0], LOCK_STEPS[4].load(Relaxed) - before[1]);
    #[cfg(not(feature = "counts"))]
    (hashes, 0, 0)
}

#[test]
fn a_kept_factor_leaves_the_bits_whole_solves_leave() {
    // KB-RAGDOLL-STANDCREEP1 gave `shed_locks` a solve of each exact path a substep on J W J^T at the rows the substep began
    // with, and `take_back_locked` solves on that matrix next, nothing read again between: 629,844 Newton solves in the joint
    // tests became 845,261. Its second solve now applies the first one's Householder reflectors to its own right side. Kept
    // or built again, every step must hash the same, scratch included (`arena_hash`): a chain that swings (the second solve
    // takes the kept factor), pendulums whose take-back has nothing to take (the factor is put back unused), a path with a
    // row that depends (not kept), and a chain long enough for the banded solve (not kept).
    assert!(3 * 25 >= BANDED_ROWS);
    let scenes: [(&str, fn() -> World, u64); 4] = [
        ("swinging chain of 10", || swinging_chain(10), 1),
        ("centred pendulums", centred_pendulums, 0),
        ("held open", held_open, 0),
        ("banded chain of 25", || swinging_chain(25), 0),
    ];
    for (name, make, reused) in scenes {
        let (kept, solves, factors) = run(make, true);
        let (whole, whole_solves, whole_factors) = run(make, false);
        for (step, (k, b)) in kept.iter().zip(&whole).enumerate() {
            assert_eq!(k, b, "{name}: step {} hashes (state, arena) {k:?} kept, {b:?} built again", step + 1);
        }
        println!("{name}: {solves} Newton solves on {factors} factors kept, {whole_solves} on {whole_factors} built again");
        if cfg!(feature = "counts") {
            let substeps = STEPS as u64 * World::new(1, 1).unwrap().header().substeps as u64;
            assert_eq!(solves, whole_solves, "{name}: the same solves either way");
            assert_eq!(whole_solves, whole_factors, "{name}: built again, every solve factors");
            // One factor fewer a substep for the chain's one path, and none where no second solve takes it.
            assert_eq!(solves - factors, reused * substeps, "{name}: {solves} solves on {factors} factors in {substeps} substeps");
        }
    }
}
