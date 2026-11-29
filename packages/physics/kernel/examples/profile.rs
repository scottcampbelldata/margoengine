// Where a step's time goes, natively: the harness scenes of physics-refs, each phase of `World::step` timed by the kernel's
// own clock readings (`World::timing`, the phases of `integrate::PHASES`).
// `cargo run --release --example profile -- [scene] [default|equal]`. Scenes: pyramid, cubes1000, cubes5000,
// cubes1000-awake, cubes5000-awake, chain, grid, all (the default). With `--features counts` it also prints the normal row
// updates a step makes, every sweep of every pass counted, against one update a point a pass, and how many pair solves and
// rows went four side by side (solver.rs, `colour_pairs`).
//
// The step is `World::step` itself. Until 2026-11-28 this file held a copy of the step with a clock between its phases, checked
// against a twin world; the copy fell behind the step (the strike pass, the couplings, the islands' own substeps) and the
// check stopped every run.
use std::time::Instant;

use margoengine_physics_kernel::integrate::PHASES;
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;

fn floor(w: &mut World) {
    let body = w.add_body(FIXED).unwrap();
    w.add_collider(body, SHAPE_BOX, [500.0, 0.5, 500.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_pose(body, v3(0.0, -0.5, 0.0), Q::IDENTITY, false);
}
fn cube(w: &mut World, at: V3, sleep: bool) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    w.add_collider(body, SHAPE_BOX, [0.5, 0.5, 0.5], [0.0; 3], IDENTITY, 1.0).unwrap();
    w.set_pose(body, at, Q::IDENTITY, false);
    if !sleep {
        w.set_u(FLAGS, body as usize, w.flags(body as usize) & !CAN_SLEEP);
    }
    body
}

/// The scenes of physics-refs/js/margo-next/margo3d.mjs: (world, steps).
fn build(scene: &str, equal: bool) -> (World, usize) {
    let (mut w, steps) = match scene {
        "pyramid" => {
            let rows = 20;
            let mut w = World::new(rows * (rows + 1) / 2 + 1, rows * (rows + 1) / 2 + 1).unwrap();
            floor(&mut w);
            for row in 0..rows {
                for i in 0..rows - row {
                    let x = i as f32 - (rows - row - 1) as f32 * 0.5;
                    cube(&mut w, v3(x, 0.5 + row as f32, 0.0), true);
                }
            }
            (w, 1800)
        }
        "cubes1000" | "cubes5000" | "cubes1000-awake" | "cubes5000-awake" => {
            let n: u32 = if scene.starts_with("cubes1000") { 1000 } else { 5000 };
            let sleep = !scene.ends_with("-awake");
            let mut w = World::new(n + 1, n + 1).unwrap();
            floor(&mut w);
            let side = (n as f64).cbrt().ceil() as u32;
            for i in 0..n {
                let at = v3(
                    (i % side) as f32 * 1.1 - side as f32 / 2.0,
                    1.0 + (i / (side * side)) as f32 * 1.1,
                    ((i / side) % side) as f32 * 1.1 - side as f32 / 2.0,
                );
                cube(&mut w, at, sleep);
            }
            (w, 600)
        }
        "chain" => {
            // 50 balls of r 0.05 m, 0.1 m apart on ball joints from a fixed pivot, the last 1000 kg; no collisions.
            let n = 50;
            let mut w = World::new(n + 1, 1).unwrap();
            let pivot = w.add_body(FIXED).unwrap();
            w.set_pose(pivot, v3(0.0, 20.0, 0.0), Q::IDENTITY, false);
            let mut previous = pivot;
            for i in 1..=n {
                let body = w.add_body(DYNAMIC).unwrap();
                let mass = if i == n { 1000.0 } else { 1.0 };
                let inertia = 0.4 * mass * 0.05 * 0.05;
                w.set_s(INVERSE_MASS, body as usize, 1.0 / mass);
                w.set_v(INERTIA_X, body as usize, v3(inertia, inertia, inertia));
                w.set_v(INVERSE_INERTIA_X, body as usize, v3(1.0 / inertia, 1.0 / inertia, 1.0 / inertia));
                w.set_pose(body, v3(i as f32 * 0.1, 20.0, 0.0), Q::IDENTITY, false);
                w.set_u(FLAGS, body as usize, w.flags(body as usize) & !CAN_SLEEP);
                let joint = w.add_joint(previous, body, JOINT_LOCK * 7).unwrap();
                w.set_v(JOINT_ANCHOR_A_X, joint as usize, v3(0.05, 0.0, 0.0));
                w.set_v(JOINT_ANCHOR_B_X, joint as usize, v3(-0.05, 0.0, 0.0));
                previous = body;
            }
            (w, 600)
        }
        "grid" => {
            // 30 x 30 point masses of a 0.4 m ball, 1 m apart, hinges about z to the right and down, top row fixed.
            let n = 30u32;
            let mut w = World::new(n * n, 1).unwrap();
            let mut id = vec![];
            for r in 0..n {
                for c in 0..n {
                    let body = w.add_body(if r == 0 { FIXED } else { DYNAMIC }).unwrap();
                    if r > 0 {
                        let mass = 4.0 / 3.0 * PI * 0.4 * 0.4 * 0.4;
                        let inertia = 0.4 * mass * 0.4 * 0.4;
                        w.set_s(INVERSE_MASS, body as usize, 1.0 / mass);
                        w.set_v(INERTIA_X, body as usize, v3(inertia, inertia, inertia));
                        w.set_v(INVERSE_INERTIA_X, body as usize, v3(1.0 / inertia, 1.0 / inertia, 1.0 / inertia));
                    }
                    w.set_pose(body, v3(c as f32, -(r as f32), 0.0), Q::IDENTITY, false);
                    id.push(body);
                }
            }
            let hinge = JOINT_LOCK * 7 | JOINT_LOCK * (6 << 3);
            for r in 0..n {
                for c in 0..n {
                    let at = (r * n + c) as usize;
                    let link = |w: &mut World, other: usize, on_a: V3, on_b: V3| {
                        let joint = w.add_joint(id[at], id[other], hinge).unwrap();
                        w.set_v(JOINT_ANCHOR_A_X, joint as usize, on_a);
                        w.set_v(JOINT_ANCHOR_B_X, joint as usize, on_b);
                    };
                    if c + 1 < n && r > 0 {
                        link(&mut w, at + 1, v3(0.5, 0.0, 0.0), v3(-0.5, 0.0, 0.0));
                    }
                    if r + 1 < n {
                        link(&mut w, at + n as usize, v3(0.0, -0.5, 0.0), v3(0.0, 0.5, 0.0));
                    }
                }
            }
            (w, 600)
        }
        _ => panic!("unknown scene {scene}"),
    };
    w.header_mut().gravity = [0.0, -9.81, 0.0];
    if equal {
        w.header_mut().substeps = 4;
        w.header_mut().iterations = 1;
    }
    (w, steps)
}

fn run(scene: &str, equal: bool) {
    let (mut w, steps) = build(scene, equal);
    let mut phases = [0.0f64; PHASES.len()];
    let mut times = Vec::with_capacity(steps);
    let (mut pairs, mut solving, mut points, mut awake) = (0u64, 0u64, 0u64, 0u64);
    #[cfg(feature = "counts")]
    for c in margoengine_physics_kernel::solver::NORMAL_UPDATES.iter().chain(&margoengine_physics_kernel::batch::LANES) {
        c.store(0, std::sync::atomic::Ordering::Relaxed);
    }
    for _ in 0..steps {
        let start = Instant::now();
        w.step(DT);
        times.push(start.elapsed().as_secs_f64() * 1e3);
        for (total, &ms) in phases.iter_mut().zip(&w.timing) {
            *total += ms as f64;
        }
        let header = w.header();
        pairs += header.active_pairs as u64;
        solving += header.solving as u64;
        awake += header.awake as u64;
        for i in 0..header.solving as usize {
            points += w.uu(PAIR_CONTACTS, w.uu(SOLVE_PAIRS, i) as usize) as u64;
        }
    }
    let mut sorted = times.clone();
    sorted.sort_by(|x, y| x.partial_cmp(y).unwrap());
    let total: f64 = times.iter().sum();
    let n = steps as f64;
    println!(
        "{scene} {}: {steps} steps, median {:.4} ms, p95 {:.4} ms, mean {:.4} ms; per step: awake {:.0}, active pairs {:.0}, solving {:.0}, points {:.0}, joints {}",
        if equal { "equal 4x1" } else { "defaults 8x2" },
        sorted[steps / 2],
        sorted[(steps as f64 * 0.95) as usize],
        total / n,
        awake as f64 / n,
        pairs as f64 / n,
        solving as f64 / n,
        points as f64 / n,
        w.header().joint_solving,
    );
    #[cfg(feature = "counts")]
    {
        use std::sync::atomic::Ordering::Relaxed;
        let updates = margoengine_physics_kernel::solver::NORMAL_UPDATES.each_ref().map(|c| c.load(Relaxed));
        let lanes = margoengine_physics_kernel::batch::LANES.each_ref().map(|c| c.load(Relaxed));
        // One update a point a pass is what a single sweep and one relaxing pass gave before 2026-11-07.
        let (h, passes) = (w.header().substeps as f64, w.header().iterations as f64);
        println!(
            "  normal updates per step: biased {:.0}, relaxing {:.0}; one a point a pass would be {:.0} biased, {:.0} for one relaxing pass",
            updates[0] as f64 / n,
            updates[1] as f64 / n,
            points as f64 / n * h * passes,
            points as f64 / n * h,
        );
        // Pairs of one colour with as many points go side by side, four or three to a batch; the rest one at a time.
        println!(
            "  pair solves per step: {:.0} side by side ({:.0} rows), {:.0} one at a time ({:.0} rows); {:.1}% of the rows side by side",
            lanes[0] as f64 / n,
            lanes[2] as f64 / n,
            lanes[1] as f64 / n,
            lanes[3] as f64 / n,
            100.0 * lanes[2] as f64 / (lanes[2] + lanes[3]).max(1) as f64,
        );
    }
    // Slot 0 is the whole step; 8 on are finer timers inside the solver and the sweep.
    for (k, name) in PHASES.iter().enumerate().skip(1) {
        if phases[k] > 0.0005 * phases[0] {
            println!("  {}{name:<22} {:>9.4} ms/step {:>5.1}%", if k >= 8 { "  " } else { "" }, phases[k] / n, 100.0 * phases[k] / phases[0]);
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let scene = args.first().map(String::as_str).unwrap_or("all");
    let modes: Vec<bool> = match args.get(1).map(String::as_str) {
        Some("default") => vec![false],
        Some("equal") => vec![true],
        _ => vec![false, true],
    };
    let scenes: Vec<&str> =
        if scene == "all" { vec!["pyramid", "cubes1000", "cubes1000-awake", "cubes5000", "cubes5000-awake", "chain", "grid"] } else { vec![scene] };
    for scene in scenes {
        for &equal in &modes {
            run(scene, equal);
        }
    }
}
