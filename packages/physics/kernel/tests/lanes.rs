// Pairs of one colour solved side by side, four or three to a batch, leave the bits of the same pairs solved one at a time (solver.rs,
// `colour_pairs`; batch.rs): the contact rows are one program over lanes, and a lane's result depends on its own pair alone.
// Each scene runs twice, side by side and one at a time, and every word of the two worlds is compared after every step. The
// colouring itself is checked on the lists a step leaves: no two pairs of one colour share a dynamic body, and a pair's colour
// is above that of every pair listed before it on one of its dynamic bodies, so the colours in turn are the listed order's sweep.
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;

/// One test at a time: the work counts are the process's.
static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The least share of each counted scene's rows that goes four side by side, in percent (measured, below).
#[cfg(feature = "counts")]
const FLOORS: [u64; 3] = [50, 80, 70];

fn floor(w: &mut World) {
    let body = w.add_body(FIXED).unwrap();
    w.add_collider(body, SHAPE_BOX, [60.0, 0.5, 60.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, body as usize, v3(0.0, -0.5, 0.0));
}

fn dynamic(w: &mut World, shape: u32, size: [f32; 3], at: V3) -> u32 {
    let body = w.add_body(DYNAMIC).unwrap();
    let collider = w.add_collider(body, shape, size, [0.0; 3], IDENTITY, 1.0).unwrap();
    w.set_v(POSITION_X, body as usize, at);
    collider
}

/// A pyramid of boxes, a wall of bricks, a heap of bouncy balls and capsules dropped on them, a row of separate stacks, bodies
/// of two colliders and a sliding conveyor plate: big islands with every number of points a manifold holds, bounces, friction and bodies that share
/// the fixed floor.
fn scene(w: &mut World) {
    floor(w);
    for level in 0..8 {
        for i in 0..8 - level {
            dynamic(w, SHAPE_BOX, [0.5; 3], v3(-12.0 + i as f32 * 1.05 + level as f32 * 0.525, 0.5 + level as f32 * 1.0, 0.0));
        }
    }
    for level in 0..6 {
        for i in 0..6 {
            dynamic(w, SHAPE_BOX, [0.5, 0.25, 0.25], v3(i as f32 * 1.02 + if level % 2 == 0 { 0.0 } else { 0.5 }, 0.25 + level as f32 * 0.5, -5.0));
        }
    }
    for i in 0..60 {
        let collider = dynamic(w, SHAPE_BALL, [0.25, 0.0, 0.0], v3(4.0 + (i % 5) as f32 * 0.52, 0.4 + (i / 5) as f32 * 0.55, 4.0 + (i % 3) as f32 * 0.5));
        w.set_s(COLLIDER_RESTITUTION, collider as usize, 0.5);
    }
    for i in 0..12 {
        dynamic(w, SHAPE_CAPSULE, [0.2, 0.4, 0.0], v3(4.5 + (i % 4) as f32 * 0.6, 8.0 + (i / 4) as f32, 4.4));
    }
    for stack in 0..10 {
        for level in 0..4 {
            dynamic(w, SHAPE_BOX, [0.4; 3], v3(-14.0 + stack as f32 * 1.5, 0.4 + level as f32 * 0.805, 8.0));
        }
    }
    // Bodies of two boxes each, on the floor and on each other: their pairs between the same two bodies are friction patches.
    for i in 0..8 {
        let body = w.add_body(DYNAMIC).unwrap();
        w.add_collider(body, SHAPE_BOX, [0.3, 0.2, 0.3], [-0.5, 0.0, 0.0], IDENTITY, 1.0).unwrap();
        w.add_collider(body, SHAPE_BOX, [0.3, 0.2, 0.3], [0.5, 0.0, 0.0], IDENTITY, 1.0).unwrap();
        w.set_v(POSITION_X, body as usize, v3(-6.0 + (i % 4) as f32 * 2.0, 0.2 + (i / 4) as f32 * 0.41, -9.0));
    }
    let plate = w.add_body(KINEMATIC_VELOCITY).unwrap();
    w.add_collider(plate, SHAPE_BOX, [4.0, 0.25, 2.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, plate as usize, v3(14.0, 0.25, -6.0));
    w.set_v(LINEAR_X, plate as usize, v3(-0.5, 0.0, 0.1));
    for i in 0..12 {
        dynamic(w, SHAPE_BOX, [0.3; 3], v3(11.5 + (i % 6) as f32 * 0.9, 0.8 + (i / 6) as f32 * 0.61, -6.0));
    }
}

fn world(side_by_side: bool, block_solver: bool, simplified: bool) -> World {
    let mut w = World::new(512, 512).unwrap();
    w.side_by_side = side_by_side;
    w.header_mut().block_solver = block_solver as u32;
    w.header_mut().friction_model = simplified as u32;
    scene(&mut w);
    w
}

#[test]
fn four_pairs_side_by_side_leave_the_bits_of_one_at_a_time() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    for (block_solver, simplified) in [(true, false), (false, false), (true, true)] {
        let (mut wide, mut single) = (world(true, block_solver, simplified), world(false, block_solver, simplified));
        for step in 0..240 {
            // A shove through the heap midway, so the lists and the colours change.
            if step == 120 {
                for w in [&mut wide, &mut single] {
                    let body = dynamic(w, SHAPE_BALL, [0.6, 0.0, 0.0], v3(-12.0, 3.0, 0.3));
                    let at = w.uu(COLLIDER_BODY, body as usize) as usize;
                    w.set_v(LINEAR_X, at, v3(25.0, 0.0, 0.0));
                }
            }
            wide.step(DT);
            single.step(DT);
            assert_eq!(wide.hash(), single.hash(), "block {block_solver}, simplified {simplified}: the state differs after step {step}");
            assert_eq!(wide.arena_hash(), single.arena_hash(), "block {block_solver}, simplified {simplified}: a word differs after step {step}");
        }
    }
}

#[test]
fn no_two_pairs_of_one_colour_share_a_dynamic_body_and_each_waits_for_the_pairs_listed_before_it() {
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let mut w = world(true, true, false);
    let (mut most, mut colours) = (0, 0);
    for _ in 0..90 {
        w.step(DT);
        let solving = w.header().solving as usize;
        most = most.max(solving);
        for group in 0..=w.header().islands as usize {
            let (start, end) = w.group_window(group).pairs;
            let mut held: std::collections::HashMap<(usize, u32), usize> = std::collections::HashMap::new();
            let mut last = (0, 0);
            // Where each pair is listed, and the colour each body's last listed pair took.
            let mut listed: Vec<usize> = (start..end).map(|i| w.uu(SOLVE_PAIRS, i) as usize).collect();
            let mut colour_of: std::collections::HashMap<usize, u32> = std::collections::HashMap::new();
            for &row in &listed {
                let (a, b) = w.pair_bodies(row as u32);
                let colour = w.uu(PAIR_COLOUR, row);
                for body in [a, b] {
                    if w.flags(body) & KIND == DYNAMIC {
                        // Every pair comes after each pair listed before it on one of its dynamic bodies.
                        assert!(colour_of.insert(body, colour).is_none_or(|before| before < colour), "pair {row} does not wait for the pair before it on body {body}");
                    }
                }
            }
            for i in start..end {
                let row = w.uu(SOLVE_ORDER, i) as usize;
                let colour = w.uu(PAIR_COLOUR, row);
                colours = colours.max(colour + 1);
                let key = (colour, w.uu(PAIR_CONTACTS, row));
                assert!(key >= last, "the run is in the order of colour, then points");
                last = key;
                let (a, b) = w.pair_bodies(row as u32);
                for body in [a, b] {
                    if w.flags(body) & KIND == DYNAMIC {
                        assert_eq!(held.insert((body, colour), row), None, "body {body} is in two pairs of colour {colour}");
                    }
                }
                let at = listed.iter().position(|&other| other == row).expect("a listed pair");
                listed.swap_remove(at);
            }
            assert!(listed.is_empty(), "the order holds each listed pair once");
        }
    }
    assert!(most > 200 && colours >= 4, "{most} pairs, {colours} colours");
    println!("up to {most} pairs a step in {colours} colours");
}

/// A pyramid of `rows` rows of unit boxes: one island.
fn pyramid(w: &mut World, rows: usize) {
    floor(w);
    for level in 0..rows {
        for i in 0..rows - level {
            dynamic(w, SHAPE_BOX, [0.5; 3], v3(i as f32 - (rows - level - 1) as f32 * 0.5, 0.5 + level as f32, 0.0));
        }
    }
}

/// A heap: `side` cubed boxes dropped in a loose block, which fall into one pile.
fn heap(w: &mut World, side: usize) {
    floor(w);
    for i in 0..side * side * side {
        let (x, y, z) = (i % side, i / (side * side), i / side % side);
        dynamic(w, SHAPE_BOX, [0.4; 3], v3(x as f32 * 0.9 + 0.05 * (y % 3) as f32, 0.5 + y as f32 * 0.9, z as f32 * 0.9 + 0.04 * (y % 2) as f32));
    }
}

/// The work counts (feature `counts`): the rows each scene's passes solve are the same rows as one pair at a time solves, and
/// how many of them go four side by side is printed and held above a floor each.
#[cfg(feature = "counts")]
#[test]
fn the_rows_solved_four_side_by_side_are_counted() {
    use margoengine_physics_kernel::batch::LANES;
    use std::sync::atomic::Ordering::Relaxed;
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let read = || -> [u64; 4] { core::array::from_fn(|i| LANES[i].load(Relaxed)) };
    let scenes: [(&str, fn(&mut World), u64); 3] = [("mixed", scene, FLOORS[0]), ("pyramid of 20 rows", |w| pyramid(w, 20), FLOORS[1]), ("heap of 512 boxes", |w| heap(w, 8), FLOORS[2])];
    for (name, build, floor) in scenes {
        let mut rows = [[0u64; 4]; 2];
        for (slot, side_by_side) in [false, true].into_iter().enumerate() {
            let mut w = World::new(1024, 1024).unwrap();
            w.side_by_side = side_by_side;
            build(&mut w);
            let before = read();
            for _ in 0..240 {
                w.step(DT);
            }
            let after = read();
            rows[slot] = core::array::from_fn(|i| after[i] - before[i]);
        }
        let [one, four] = rows;
        // Before: every pair one at a time. After: the same pair solves and rows, split between the two.
        assert_eq!((one[0], one[2]), (0, 0));
        assert_eq!((one[1], one[3]), (four[0] + four[1], four[2] + four[3]), "{name}: the same pair solves and rows either way");
        let percent = 100 * four[2] / (four[2] + four[3]);
        println!("{name}: {} pair solves and {} rows in 240 steps; one at a time before; now {} pair solves side by side, four or three to a batch, hold {} rows ({percent}%), and {} rows go one at a time", one[1], one[3], four[0], four[2], four[3]);
        assert!(percent >= floor, "{name}: {percent}% of the rows side by side");
    }
}
