// A Sarrus linkage as a loop of five hinges: a position-driven crank and four 1 kg links, two limbs in planes at right angles,
// which leave the deck one freedom, straight up, at 2 L sin(a) (Sarrus 1853, in Reuleaux 1876). KB-PHYS-SARRUSLOOP1.
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const DT: f32 = 1.0 / 60.0;
const L: f32 = 0.8;
const HINGE: u32 = JOINT_LOCK * 7 | JOINT_LOCK * (6 << 3);

fn link(w: &mut World, at: V3) -> u32 {
    // A point link of 1 kg and radius 0.02 m.
    let inertia = 0.4 * 0.02 * 0.02;
    let body = w.add_body(DYNAMIC).unwrap();
    let row = body as usize;
    w.set_s(INVERSE_MASS, row, 1.0);
    w.set_v(INERTIA_X, row, v3(inertia, inertia, inertia));
    w.set_v(INVERSE_INERTIA_X, row, v3(1.0 / inertia, 1.0 / inertia, 1.0 / inertia));
    w.set_pose(body, at, Q::IDENTITY, false);
    w.set_u(FLAGS, row, w.flags(row) & !CAN_SLEEP);
    body
}

/// A hinge about `axis` (the same in the world and in both bodies' frames, which only the crank turns, about y) at `point`.
fn hinge(w: &mut World, a: u32, b: u32, point: V3, axis: V3, on_a: V3) {
    let j = w.add_joint(a, b, HINGE).unwrap();
    w.set_joint_axis(j, axis);
    w.set_v(JOINT_ANCHOR_A_X, j as usize, on_a);
    w.set_v(JOINT_ANCHOR_B_X, j as usize, point.sub(w.v(CENTER_X, b as usize)));
}

fn crank_turn(angle: f32) -> Q {
    // The crank's link runs along x turned about y by -angle: (cos a, 0, sin a).
    Q::from_rotation_vector(v3(0.0, -angle, 0.0))
}

#[test]
fn a_sarrus_linkage_keeps_its_deck_on_the_line_driven_and_at_rest() {
    let mut w = World::new(8, 8).unwrap();
    w.header_mut().gravity = [0.0; 3];
    let a0 = 48f32.to_radians();
    let (c, s) = (L * a0.cos(), L * a0.sin());
    let origin = v3(0.0, 0.0, 0.0);
    let base = w.add_body(FIXED).unwrap();
    w.set_pose(base, origin, Q::IDENTITY, false);
    let crank = w.add_body(KINEMATIC_POSITION).unwrap();
    w.set_pose(crank, origin, crank_turn(a0), false);
    let (knee_a, knee_b, top) = (v3(c, 0.0, s), v3(0.0, c, s), v3(0.0, 0.0, 2.0 * s));
    let upper_a = link(&mut w, v3(c / 2.0, 0.0, 1.5 * s));
    let deck = link(&mut w, top);
    let lower_b = link(&mut w, v3(0.0, c / 2.0, s / 2.0));
    let upper_b = link(&mut w, v3(0.0, c / 2.0, 1.5 * s));
    let (y, x) = (v3(0.0, 1.0, 0.0), v3(1.0, 0.0, 0.0));
    let on = |w: &World, body: u32, point: V3| point.sub(w.v(CENTER_X, body as usize));
    let at = on(&w, upper_a, top);
    hinge(&mut w, crank, upper_a, knee_a, y, v3(L, 0.0, 0.0));
    hinge(&mut w, upper_a, deck, top, y, at);
    hinge(&mut w, base, lower_b, origin, x, origin);
    let at = on(&w, lower_b, knee_b);
    hinge(&mut w, lower_b, upper_b, knee_b, x, at);
    let at = on(&w, upper_b, top);
    hinge(&mut w, upper_b, deck, top, x, at);
    // 48 to 74 degrees, down to 30 and back to 48, 2 degrees a step; then 300 steps at rest.
    let mut angles: Vec<f32> = (24..=37).map(|k| 2.0 * k as f32).collect();
    angles.extend((15..37).rev().map(|k| 2.0 * k as f32));
    angles.extend((16..=24).map(|k| 2.0 * k as f32));
    let gap = |w: &World, angle: f32| {
        let d = w.v(CENTER_X, deck as usize).sub(v3(0.0, 0.0, 2.0 * L * angle.sin()));
        sqrt(d.dot(d))
    };
    let mut driven = 0.0f32;
    let mut last = a0;
    for &degrees in &angles[1..] {
        last = degrees.to_radians();
        w.set_target(crank, origin, crank_turn(last));
        w.step(DT);
        driven = driven.max(gap(&w, last));
    }
    let mut rest = 0.0f32;
    for _ in 0..300 {
        w.set_target(crank, origin, crank_turn(last));
        w.step(DT);
        rest = rest.max(gap(&w, last));
    }
    println!("sarrus: worst gap driven {driven:e} m, at rest {rest:e} m");
    assert!(driven < 1e-4, "the deck stays on its line while driven: {driven:e} m");
    assert!(rest < 1e-5, "the deck stands on its line at rest: {rest:e} m");
}
