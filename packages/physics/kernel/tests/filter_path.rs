// A contact filter that lets every pair through leaves the simulation as it is without one, to the bit (KB-PHYS-FILTERPATH1,
// closed: the asked pairs are found after the threadable run, on the world, through the same `narrow_pair`, and every body
// comes out the same). The world's `hash` still differs, by the header's `filtering` word alone: it is a setting of the world,
// hashed as gravity is.
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::World;

const IDENTITY: [f32; 4] = [0.0, 0.0, 0.0, 1.0];
const DT: f32 = 1.0 / 60.0;

fn yes(_: u32, _: u32) -> bool {
    true
}

/// 100 boxes in a loose grid, two layers, falling on a floor; every box's position, turn and velocities after each of 120
/// steps, as bits. (The world's `hash` sees the header's `filtering` word too, so it differs whatever the boxes do.)
fn boxes(filtered: bool) -> (Vec<u32>, World) {
    let mut w = World::new(128, 128).unwrap();
    let floor = w.add_body(FIXED).unwrap();
    w.add_collider(floor, SHAPE_BOX, [50.0, 0.5, 50.0], [0.0; 3], IDENTITY, 0.0).unwrap();
    w.set_v(POSITION_X, floor as usize, v3(0.0, -0.5, 0.0));
    for i in 0..100 {
        let body = w.add_body(DYNAMIC).unwrap();
        w.add_collider(body, SHAPE_BOX, [0.25, 0.25, 0.25], [0.0; 3], IDENTITY, 1.0).unwrap();
        let (x, z, layer) = ((i % 10) as f32, ((i / 10) % 5) as f32, (i / 50) as f32);
        w.set_v(POSITION_X, body as usize, v3(0.6 * x + 0.05 * layer, 0.3 + 0.55 * layer + 0.01 * x, 0.6 * z));
    }
    if filtered {
        w.filter = Some(yes);
        w.header_mut().filtering = 1;
    }
    let mut out = Vec::new();
    for _ in 0..120 {
        w.step(DT);
        for body in 1..=100usize {
            for column in [POSITION_X, LINEAR_X, ANGULAR_X] {
                let v = w.v(column, body);
                out.extend([v.x.to_bits(), v.y.to_bits(), v.z.to_bits()]);
            }
            let q = w.q(ROTATION_X, body);
            out.extend([q.x.to_bits(), q.y.to_bits(), q.z.to_bits(), q.w.to_bits()]);
        }
    }
    (out, w)
}

#[test]
fn a_filter_that_says_yes_leaves_the_steps_as_they_are() {
    let ((filtered, with), (plain, mut without)) = (boxes(true), boxes(false));
    assert_eq!(filtered, plain);
    assert_ne!(with.hash(), without.hash(), "the setting is part of the state");
    without.header_mut().filtering = 1;
    assert_eq!(with.hash(), without.hash(), "the filtering word is all the hashes differ by");
}
