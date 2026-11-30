// Strike pieces (KB-PHYS-CCDKNOCK1, strike.rs): a spinning steel bar with continuous collision striking a free plate at 300 m/s
// is knocked sideways by the same speed as on a step fine enough to find its points again, and that speed settles as the
// substeps rise; an island with nothing to strike steps bit for bit as before. The same holds for a plate the contact filter is
// asked about, for a kinematic plate, sliding or turning, and for a wall of mesh triangles, height field cells or voxels and a
// compound plate, whose parts are found again, for a plate the contact modifier is shown, whose island solves on the world,
// and for a plate hinged to a post or a multibody link, whose joint takes each piece as a substep (KB-PHYS-CCDKNOCK2). A ball
// joint flown at 300 m/s far from the origin holds closed at fine steps (KB-PHYS-JOINTDRIFT1).
use core::cell::RefCell;
use core::sync::atomic::{AtomicU32, Ordering};
use margoengine_physics_kernel::layout::*;
use margoengine_physics_kernel::math::*;
use margoengine_physics_kernel::world::{NONE, World};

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
    /// A fixed mesh of `quads` by `quads` squares, each two triangles, its face at x = 9.99 where the box plate's near face is.
    Mesh { quads: usize },
    /// A fixed height field of 4 by 4 cells, its up axis turned to -x, its face at x = 9.99.
    HeightField,
    /// A fixed voxel wall of 1 by 12 by 12 cells, each 2 cm by 1 m by 1 m, at x = 9.99 to 10.01.
    Voxels,
    /// Free, a compound of two boxes 6 m tall one above the other.
    Compound,
    /// Free, shown to a contact modifier that changes nothing (`unchanged`), or that puts the normal on its nearest axis
    /// (`to_axis`).
    Modified { axis: bool },
    /// Free, hinged about z through its centre to a fixed post; `tree`, the plate is a multibody link under the post.
    Hinged { tree: bool },
    /// Free, of `density` kg/m3: light enough that the strike moves and turns it.
    Light { density: f32 },
}

/// The kinematic plates' slide, m/s.
const SLIDE: f32 = -20.0;

/// How often the contact filter of `Plate::Filtered` was asked.
static ASKED: AtomicU32 = AtomicU32::new(0);
fn yes(_: u32, _: u32) -> bool {
    ASKED.fetch_add(1, Ordering::Relaxed);
    true
}

thread_local! {
    /// The pairs the contact modifier was shown on this thread, in the order it was shown them.
    static SHOWN: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}
fn unchanged(_: &mut World, row: usize) {
    SHOWN.with(|shown| shown.borrow_mut().push(row as u32));
}
fn to_axis(w: &mut World, row: usize) {
    SHOWN.with(|shown| shown.borrow_mut().push(row as u32));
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
/// The pairs the modifier was shown on this thread since the last call.
fn shown() -> Vec<u32> {
    SHOWN.with(|shown| core::mem::take(&mut *shown.borrow_mut()))
}

/// The world, shared by the threads of one step, as in `kernel/tests/threads.rs`.
struct Shared(*const World);
unsafe impl Sync for Shared {}
unsafe impl Send for Shared {}

/// One step with the islands split over `threads` threads in fixed runs of island numbers, each on a view of its own.
fn step_on(w: &mut World, threads: usize) {
    let Some(times) = w.step_begin(DT) else { return };
    let islands = w.header().islands as usize;
    if islands > 0 {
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

/// The bullet and its plate, no gravity, at `substeps` substeps.
fn world(index: usize, substeps: u32, adaptive: bool, kind: Plate) -> (World, u32, u32) {
    let mut w = World::new(4, 4).unwrap();
    w.header_mut().gravity = [0.0, 0.0, 0.0];
    w.header_mut().substeps = substeps;
    w.header_mut().adaptive_substeps = adaptive as u32;
    let plate = w
        .add_body(match kind {
            Plate::Free | Plate::Filtered | Plate::Compound | Plate::Modified { .. } | Plate::Hinged { .. } | Plate::Light { .. } => {
                DYNAMIC
            }
            Plate::Sliding { .. } => KINEMATIC_VELOCITY,
            Plate::Targeted => KINEMATIC_POSITION,
            Plate::Mesh { .. } | Plate::HeightField | Plate::Voxels => FIXED,
        })
        .unwrap();
    let mut x = 9.99;
    match kind {
        Plate::Mesh { quads } => mesh_wall(&mut w, plate, quads),
        Plate::HeightField => height_field_wall(&mut w, plate),
        Plate::Voxels => voxel_wall(&mut w, plate),
        Plate::Compound => {
            let c = w.add_collider(plate, SHAPE_COMPOUND, [0.0; 3], [0.0; 3], IDENTITY, 1e7).unwrap();
            w.add_compound_part(c, SHAPE_BOX, [0.01, 3.0, 6.0], [0.0, -3.0, 0.0], IDENTITY).unwrap();
            w.add_compound_part(c, SHAPE_BOX, [0.01, 3.0, 6.0], [0.0, 3.0, 0.0], IDENTITY).unwrap();
            x = 10.0;
        }
        _ => {
            let density = if let Plate::Light { density } = kind { density } else { 1e7 };
            let c = w.add_collider(plate, SHAPE_BOX, [0.01, 6.0, 6.0], [0.0; 3], IDENTITY, density).unwrap();
            if let Plate::Modified { axis } = kind {
                w.set_u(COLLIDER_FLAGS, c as usize, w.uu(COLLIDER_FLAGS, c as usize) | COLLIDER_MODIFY);
                w.modifier = Some(if axis { to_axis } else { unchanged });
            }
            x = 10.0;
        }
    }
    w.update_mass(plate);
    w.set_pose(plate, v3(x, 0.0, 0.0), Q::IDENTITY, true);
    match kind {
        Plate::Sliding { spin } => {
            w.set_v(LINEAR_X, plate as usize, v3(SLIDE, 0.0, 0.0));
            w.set_v(ANGULAR_X, plate as usize, v3(0.0, 0.0, spin));
        }
        Plate::Filtered => {
            w.filter = Some(yes);
            w.header_mut().filtering = 1;
        }
        Plate::Hinged { tree } => {
            hinge(&mut w, plate, tree);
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

/// Hinges `plate` about z through its centre to a fixed post there; with `tree`, the plate is a multibody link under the post.
/// Returns the joint.
fn hinge(w: &mut World, plate: u32, tree: bool) -> u32 {
    let post = w.add_body(FIXED).unwrap();
    w.set_pose(post, v3(10.0, 0.0, 0.0), Q::IDENTITY, false);
    let joint = w.add_joint(post, plate, JOINT_LOCK * 7 | JOINT_LOCK * (6 << 3)).unwrap();
    w.set_joint_axis(joint, v3(0.0, 0.0, 1.0));
    if tree {
        for (column, value) in [(MB_ROLE, 2), (MB_ROOT, post), (MB_NEXT, NONE), (MB_JOINT, joint), (MB_PARENT, post)] {
            w.set_u(column, plate as usize, value);
        }
        w.set_u(MB_NEXT, post as usize, plate);
        for (column, value) in [(MB_ROLE, 1), (MB_ROOT, post), (MB_JOINT, NONE), (MB_PARENT, NONE), (MB_NO_SELF, 1)] {
            w.set_u(column, post as usize, value);
        }
        w.touch_body(plate);
    }
    joint
}

/// A mesh of `quads` by `quads` squares 12 m across in the plane x = 0, on `body`.
fn mesh_wall(w: &mut World, body: u32, quads: usize) {
    let n = quads;
    let mut vertices = vec![];
    for j in 0..=n {
        for i in 0..=n {
            vertices.push(v3(0.0, -6.0 + 12.0 * i as f32 / n as f32, -6.0 + 12.0 * j as f32 / n as f32));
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
            w.set_u(TRIANGLE_ACROSS_0 + k, row, NONE);
        }
    }
    let mesh = w.end_mesh(vertices.len() as u32, triangles.len() as u32, 0);
    assert!(mesh >= 0);
    w.add_collider(body, SHAPE_TRIMESH, [mesh as f32, 0.0, 0.0], [0.0; 3], IDENTITY, 0.0).unwrap();
}

/// A flat height field of 4 by 4 cells over 12 m on `body`, its up axis turned from y to -x (as `kernel/tests/ccd.rs`).
fn height_field_wall(w: &mut World, body: u32) {
    assert!(w.begin_mesh(25, 0));
    assert!(w.begin_voxels(16));
    let v0 = w.header().mesh_rows[1] as usize;
    for c in 0..5 {
        for r in 0..5 {
            w.set_v(MESH_VERTEX_X, v0 + r + 5 * c, v3(-6.0 + 3.0 * c as f32, 0.0, -6.0 + 3.0 * r as f32));
        }
    }
    let mesh = w.end_grid(4, 4, 0);
    assert!(mesh >= 0);
    let s = core::f32::consts::FRAC_1_SQRT_2;
    w.add_collider(body, SHAPE_TRIMESH, [mesh as f32, 0.0, 0.0], [0.0; 3], [0.0, 0.0, s, s], 0.0).unwrap();
}

/// A voxel wall of 1 by 12 by 12 cells, each 2 cm by 1 m by 1 m, from x = 0 to 2 cm and y and z = -6 to 6 m, on `body`.
fn voxel_wall(w: &mut World, body: u32) {
    let dims = [1u32, 12, 12];
    assert!(w.begin_voxels(dims[0] * dims[1] * dims[2]));
    let first = w.header().mesh_rows[4] as usize;
    for index in 0..dims[0] * dims[1] * dims[2] {
        let at = first + (index >> 2) as usize;
        w.set_u(VOXEL_WORD, at, w.uu(VOXEL_WORD, at) | margoengine_physics_kernel::voxel::CELL_FILLED << (8 * (index & 3)));
    }
    let mesh = w.end_voxels([0, -6, -6], dims, v3(0.02, 1.0, 1.0));
    assert!(mesh >= 0, "grid refused: {mesh}");
    w.add_collider(body, SHAPE_TRIMESH, [mesh as f32, 0.0, 0.0], [0.0; 3], IDENTITY, 0.0).unwrap();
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
    fine_parts(index, steps, kind, 32_768)
}

/// As `fine_at`, each step cut into `parts`.
fn fine_parts(index: usize, steps: usize, kind: Plate, parts: usize) -> f32 {
    strike_at(index, DT / parts as f32, steps * parts, 1, false, kind).0
}

/// Bullets 64, 10, 100 and 150 struck at plate `kind` at 8 substeps are knocked within 10 percent of the fine step (cut into
/// `parts`), with the two started events of the box plate, and bullet 64 within 10 percent at 16 to 64 substeps.
fn holds_the_knock(kind: Plate, name: &str, parts: usize) {
    for index in [64, 10, 100, 150] {
        let reference = fine_parts(index, 3, kind, parts);
        let (knock, spin, started) = strike_at(index, DT, 3, 8, true, kind);
        assert!(near(knock, reference), "{name}, bullet {index}: knocked at {knock} m/s (spin {spin} rad/s) against {reference} on a fine step");
        assert_eq!(started, 2, "{name}, bullet {index}: {started} started events");
    }
    let reference = fine_parts(64, 3, kind, parts);
    for substeps in [16, 32, 64] {
        let (knock, _, _) = strike_at(64, DT, 3, substeps, true, kind);
        assert!(near(knock, reference), "{name}, {substeps} substeps: knocked at {knock} m/s against {reference}");
    }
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

/// The bits of body `at`'s pose, velocity and spin.
fn bits(w: &World, at: u32) -> Vec<u32> {
    let at = at as usize;
    let (p, q, v, s) = (w.v(POSITION_X, at), w.q(ROTATION_X, at), w.v(LINEAR_X, at), w.v(ANGULAR_X, at));
    [p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, s.x, s.y, s.z].iter().map(|f| f.to_bits()).collect()
}

#[test]
fn a_modified_pair_takes_pieces_on_the_world() {
    // Before, an island holding a pair the contact modifier is shown took no pieces: bullet 64 left at 44.25 m/s against 63.20
    // on the fine step. Now the modifier is shown the pair again after each piece finds its points, and a modifier that
    // changes nothing leaves the run of the unmodified plate bit for bit.
    let (mut free, _, free_body) = world(64, 8, true, Plate::Free);
    let (mut w, _, body) = world(64, 8, true, Plate::Modified { axis: false });
    shown();
    for _ in 0..3 {
        free.step(DT);
        w.step(DT);
    }
    let calls = shown().len();
    assert_eq!(bits(&w, body), bits(&free, free_body));
    // Once a step at the step's start, and once after each piece found the pair again.
    assert!(calls > 3, "the modifier was shown the pair {calls} times in 3 steps");
    let v = w.v(LINEAR_X, body as usize);
    let (knock, reference) = (sqrt(v.y * v.y + v.z * v.z), fine(64, 3));
    assert!(near(knock, reference), "knocked at {knock} m/s against {reference} on a fine step");
    println!("shown {calls} times in 3 steps, knocked at {knock} m/s against {reference}");
}

/// Four bullets at four plates 20 m apart, each plate shown to `to_axis`: four islands that solve on the world.
fn modified_scene() -> (World, Vec<u32>) {
    let mut w = World::new(16, 16).unwrap();
    w.header_mut().gravity = [0.0, 0.0, 0.0];
    w.header_mut().substeps = 8;
    w.modifier = Some(to_axis);
    let mut bullets = vec![];
    for (k, index) in [64usize, 10, 100, 150].into_iter().enumerate() {
        let z = 20.0 * k as f32;
        let plate = w.add_body(DYNAMIC).unwrap();
        let c = w.add_collider(plate, SHAPE_BOX, [0.01, 6.0, 6.0], [0.0; 3], IDENTITY, 1e7).unwrap();
        w.set_u(COLLIDER_FLAGS, c as usize, w.uu(COLLIDER_FLAGS, c as usize) | COLLIDER_MODIFY);
        w.update_mass(plate);
        w.set_pose(plate, v3(10.0, 0.0, z), Q::IDENTITY, true);
        let (position, spin) = bullet(index);
        let body = w.add_body(DYNAMIC).unwrap();
        w.add_collider(body, SHAPE_BOX, [0.02, 0.02, 0.06], [0.0; 3], IDENTITY, 7800.0).unwrap();
        w.update_mass(body);
        w.set_u(FLAGS, body as usize, w.flags(body as usize) | CCD);
        w.set_pose(body, position.add(v3(0.0, 0.0, z)), Q::IDENTITY, true);
        w.set_v(LINEAR_X, body as usize, v3(300.0, 0.0, 0.0));
        w.set_v(ANGULAR_X, body as usize, spin);
        bullets.push(body);
    }
    (w, bullets)
}

#[test]
fn a_modified_striking_pair_is_shown_in_one_order_on_any_number_of_threads() {
    // The islands that take pieces with a modified pair solve on the world in island order, so a modifier that changes the
    // normal is shown the same pairs in the same order, all on the thread that steps the world, and the bits are the same, on
    // 1 and 8 threads. A call on a worker thread would be missing from this thread's list.
    let run = |threads: usize| {
        let (mut w, bullets) = modified_scene();
        shown();
        let mut most = 0;
        for _ in 0..3 {
            if threads == 1 {
                w.step(DT);
            } else {
                step_on(&mut w, threads);
            }
            most = most.max(w.header().islands);
        }
        assert!(most >= 4, "at most {most} islands a step");
        (shown(), bullets.iter().flat_map(|&b| bits(&w, b)).collect::<Vec<u32>>(), w.hash())
    };
    let (one, eight) = (run(1), run(8));
    assert!(one.0.len() > 12, "the modifier was shown {} pairs in 3 steps of 4 islands", one.0.len());
    assert_eq!(one.0, eight.0, "the pairs shown, in order");
    assert_eq!(one.1, eight.1, "the bullets' bits");
    assert_eq!(one.2, eight.2, "the state hash");
}

#[test]
fn a_bar_striking_a_mesh_wall_is_knocked_as_on_a_fine_step() {
    // Before mesh parts took strike pieces bullet 64 left a two-triangle wall at 44.25, 24.65, 10.66 and 17.63 m/s at 8 to 64
    // substeps, and a wall of 24 by 24 quads at 14.24, 18.51, 11.69 and 11.51, against 63.13 and 61.54 on the fine step.
    holds_the_knock(Plate::Mesh { quads: 1 }, "two triangles", 32_768);
    // 1,152 triangles: the fine step is cut into 8,192 parts, as each part walks the mesh's tree.
    holds_the_knock(Plate::Mesh { quads: 24 }, "24 by 24 quads", 8_192);
}

#[test]
fn a_bar_striking_a_height_field_is_knocked_as_on_a_fine_step() {
    holds_the_knock(Plate::HeightField, "height field", 32_768);
}

#[test]
fn a_bar_striking_a_voxel_wall_is_knocked_as_on_a_fine_step() {
    holds_the_knock(Plate::Voxels, "voxel wall", 32_768);
}

#[test]
fn a_bar_striking_a_compound_plate_is_knocked_as_on_a_fine_step() {
    // Before compound parts took strike pieces bullet 64 left at 44.25, 24.65, 10.67 and 17.63 m/s against 63.20.
    holds_the_knock(Plate::Compound, "compound", 32_768);
}

#[test]
fn a_bar_striking_a_hinged_plate_is_knocked_as_on_a_fine_step() {
    // Before islands with a joint took strike pieces bullet 64 left at 44.25, 24.65, 10.66 and 17.63 m/s against 63.20.
    holds_the_knock(Plate::Hinged { tree: false }, "hinged", 32_768);
}

#[test]
fn a_bar_striking_a_multibody_plate_is_knocked_as_on_a_fine_step() {
    // Before islands with a multibody took strike pieces bullet 64 left at 44.25, 24.65, 10.66 and 17.63 m/s against 63.20.
    holds_the_knock(Plate::Hinged { tree: true }, "multibody link", 32_768);
}

#[test]
fn a_bar_striking_a_light_free_plate_is_knocked_as_on_a_fine_step() {
    // A plate of 100 kg/m3 (288 kg) moves and turns under the strike. Before the relaxing pass read a gap within its rounding
    // as closed, bullet 64 left it at 57.85, 62.25, 58.14 and 56.72 m/s at 8 to 64 substeps against 63.09 on the fine step:
    // a strike whose corner the speculative row brought to the plate read as 9.5e-7 m apart, was held at the speculative
    // impulse and met a piece later (KB-PHYS-LIGHTPLATE1).
    holds_the_knock(Plate::Light { density: 100.0 }, "100 kg/m3", 32_768);
    holds_the_knock(Plate::Light { density: 1_000.0 }, "1,000 kg/m3", 32_768);
    // Before: 58.30 m/s at 32 substeps against 63.20.
    holds_the_knock(Plate::Light { density: 10_000.0 }, "10,000 kg/m3", 32_768);
}

/// The step in which the hinge of a plate pulled along y at `PULL` N breaks, at a break force 20 percent under the pull, with
/// a bullet that starts at x = `x` and strikes the plate (bullet 64's spin, y and z); None if it holds 3 steps.
fn breaks_at(x: f32, tree: bool) -> Option<usize> {
    let (mut w, plate, body) = world(64, 8, true, Plate::Free);
    let joint = hinge(&mut w, plate, tree);
    w.set_s(JOINT_BREAK_FORCE, joint as usize, PULL / 1.2);
    let p = w.v(POSITION_X, body as usize);
    w.set_pose(body, v3(x, p.y, p.z), Q::IDENTITY, true);
    for step in 1..=3 {
        w.set_v(FORCE_X, plate as usize, v3(0.0, PULL, 0.0));
        w.step(DT);
        if w.uu(JOINT_FLAGS, joint as usize) & JOINT_BROKEN != 0 {
            return Some(step);
        }
    }
    None
}

/// The steady pull on the plate of `breaks_at`, N: far over what the strike adds to the hinge's load.
const PULL: f32 = 1e9;

#[test]
fn a_loaded_joint_breaks_in_the_step_a_strike_cuts() {
    // A hinge loaded 20 percent over its break force breaks in the first step, wherever in it the bullet strikes. Joint
    // breaking reads the last impulse over the substep, and after a strike piece shorter than the substep it read the piece's
    // impulse over the whole substep: a step whose strike ran on to its end held, and the hinge broke a step late. The
    // island now keeps the last piece's length (`keep_piece`).
    for tree in [false, true] {
        let late: Vec<(f32, Option<usize>)> =
            (0..24).map(|i| 4.9 + 0.01 * i as f32).map(|x| (x, breaks_at(x, tree))).filter(|&(_, step)| step != Some(1)).collect();
        assert!(late.is_empty(), "tree {tree}: bullets starting at x, and the step the hinge broke in: {late:?}");
    }
}

#[test]
fn with_contact_clustering_on_the_mesh_knock_holds() {
    // A piece finds each part's own points, as a world with clustering off would; the next step clusters them again.
    let kind = Plate::Mesh { quads: 24 };
    let clustered = |index: usize, dt: f32, steps: usize, substeps: u32, adaptive: bool| {
        let (mut w, _, body) = world(index, substeps, adaptive, kind);
        w.header_mut().cluster = 0.99;
        for _ in 0..steps {
            w.step(dt);
        }
        let v = w.v(LINEAR_X, body as usize);
        sqrt(v.y * v.y + v.z * v.z)
    };
    for index in [64, 10] {
        let parts = 8_192;
        let reference = clustered(index, DT / parts as f32, 3 * parts, 1, false);
        for substeps in [8, 64] {
            let knock = clustered(index, DT, 3, substeps, true);
            assert!(near(knock, reference), "bullet {index}, {substeps} substeps, clustered: knocked at {knock} m/s against {reference}");
        }
    }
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

/// The bar of bullet `index` dragging a 2 cm steel ball on a ball joint `off` metres behind its centre (along x, the way it
/// flies), struck at the free plate over `steps` steps of `dt` at `substeps`: the sideways speed of the bar and ball's centre
/// of mass at the end. With `follow` the world's zero follows the bar (`shift_origin`) whenever it strays 0.125 m from it.
fn tailed(index: usize, off: f32, dt: f32, steps: usize, substeps: u32, adaptive: bool, follow: bool) -> f32 {
    let (mut w, _, body) = world(index, substeps, adaptive, Plate::Free);
    let tail = w.add_body(DYNAMIC).unwrap();
    w.add_collider(tail, SHAPE_BALL, [0.02, 0.0, 0.0], [0.0; 3], IDENTITY, 7800.0).unwrap();
    w.update_mass(tail);
    w.set_pose(tail, bullet(index).0.sub(v3(off, 0.0, 0.0)), Q::IDENTITY, true);
    w.set_v(LINEAR_X, tail as usize, v3(300.0, 0.0, 0.0));
    let joint = w.add_joint(body, tail, JOINT_LOCK * 7).unwrap();
    w.set_v(JOINT_ANCHOR_A_X, joint as usize, v3(-off, 0.0, 0.0));
    for _ in 0..steps {
        w.step(dt);
        let at = w.pose_position(body as usize);
        if follow && at.x.abs().max(at.y.abs()).max(at.z.abs()) > 0.125 {
            w.shift_origin([at.x as f64, at.y as f64, at.z as f64]);
        }
    }
    let (a, b) = (1.0 / w.s(INVERSE_MASS, body as usize), 1.0 / w.s(INVERSE_MASS, tail as usize));
    let v = w.v(LINEAR_X, body as usize).scale(a).add(w.v(LINEAR_X, tail as usize).scale(b)).scale(1.0 / (a + b));
    sqrt(v.y * v.y + v.z * v.z)
}

/// Within 5 percent of `reference`.
fn close(knock: f32, reference: f32) -> bool {
    (knock - reference).abs() <= 0.05 * reference
}

#[test]
fn a_bar_with_a_ball_joint_at_its_centre_is_knocked_as_on_a_fine_step() {
    // KB-PHYS-CCDKNOCK3: with the ball at the bar's centre of mass, bullet 64 was knocked 49.71, 51.37, 53.04 and 52.87 m/s at
    // 8, 16, 32 and 64 substeps against 53.59 on the fine step, 7.2 percent under at 8, as the relaxing pass read the striking
    // corner one unit of the last place apart where the speculative row had closed it (KB-PHYS-LIGHTPLATE1, d18cb8fa97). Now
    // 53.20, 53.19, 52.80 and 52.79; bullets 10, 100 and 150 within 2.8 percent at 8.
    for index in [64, 10, 100, 150] {
        let reference = tailed(index, 0.0, DT / 32_768.0, 3 * 32_768, 1, false, false);
        let counts: &[u32] = if index == 64 { &[8, 16, 32, 64] } else { &[8] };
        for &substeps in counts {
            let knock = tailed(index, 0.0, DT, 3, substeps, true, false);
            assert!(close(knock, reference), "bullet {index}, {substeps} substeps: knocked at {knock} m/s against {reference}");
        }
    }
}

#[test]
fn a_bar_dragging_a_ball_on_a_joint_moves_its_pair_as_on_a_fine_step() {
    // KB-PHYS-CCDKNOCK3: with the ball 0.1 m behind the bar, the bar's own sideways speed swings with the pair's turn (the bar
    // rides 15 mm off the pair's centre of mass, so at 200 to 650 rad/s it swings by 3 to 10 m/s), and a fine step 10 m from
    // the origin opens the joint by pose rounding before the strike (3.5 mm at 1/(60 x 32,768) s, KB-PHYS-JOINTDRIFT1), so the
    // reference never settled. The pair's centre of mass, with the world's zero following the bar, settles: 40.77, 41.76,
    // 41.30 and 41.01 m/s for bullet 64 at 8,192 to 65,536 parts.
    for index in [64, 10, 100, 150] {
        let reference = tailed(index, 0.1, DT / 32_768.0, 3 * 32_768, 1, false, true);
        let knock = tailed(index, 0.1, DT, 3, 8, true, true);
        assert!(close(knock, reference), "bullet {index}: the pair knocked at {knock} m/s against {reference}");
    }
}

/// The bar of bullet 64 and a 2 cm steel ball on a ball joint 0.1 m behind it, both at 300 m/s, the bar spinning as the bullet
/// does, flown from x = `from` over `steps` steps of `dt` at 1 substep with nothing to strike: the widest the joint stood open
/// at any step, in metres, read in doubles.
fn drift(from: f32, dt: f32, steps: usize) -> f64 {
    let mut w = World::new(4, 4).unwrap();
    w.header_mut().gravity = [0.0, 0.0, 0.0];
    w.header_mut().substeps = 1;
    w.header_mut().adaptive_substeps = 0;
    let (position, spin) = bullet(64);
    let position = v3(from, position.y, position.z);
    let bar = w.add_body(DYNAMIC).unwrap();
    w.add_collider(bar, SHAPE_BOX, [0.02, 0.02, 0.06], [0.0; 3], IDENTITY, 7800.0).unwrap();
    w.update_mass(bar);
    w.set_pose(bar, position, Q::IDENTITY, true);
    w.set_v(LINEAR_X, bar as usize, v3(300.0, 0.0, 0.0));
    w.set_v(ANGULAR_X, bar as usize, spin);
    let ball = w.add_body(DYNAMIC).unwrap();
    w.add_collider(ball, SHAPE_BALL, [0.02, 0.0, 0.0], [0.0; 3], IDENTITY, 7800.0).unwrap();
    w.update_mass(ball);
    w.set_pose(ball, position.sub(v3(0.1, 0.0, 0.0)), Q::IDENTITY, true);
    w.set_v(LINEAR_X, ball as usize, v3(300.0, 0.0, 0.0));
    let joint = w.add_joint(bar, ball, JOINT_LOCK * 7).unwrap();
    w.set_v(JOINT_ANCHOR_A_X, joint as usize, v3(-0.1, 0.0, 0.0));
    let mut widest = 0.0f64;
    for _ in 0..steps {
        w.step(dt);
        let (p, q, b) = (w.pose_position(bar as usize), w.pose_rotation(bar as usize), w.pose_position(ball as usize));
        let arm = q.rotate(v3(-0.1, 0.0, 0.0));
        let gap = [
            p.x as f64 + arm.x as f64 - b.x as f64,
            p.y as f64 + arm.y as f64 - b.y as f64,
            p.z as f64 + arm.z as f64 - b.z as f64,
        ];
        widest = widest.max((gap[0] * gap[0] + gap[1] * gap[1] + gap[2] * gap[2]).sqrt());
    }
    widest
}

#[test]
fn a_fast_ball_joint_far_from_the_origin_holds_closed_at_fine_steps() {
    // KB-PHYS-JOINTDRIFT1: at steps of 1/(60 x 32,768) s and shorter, the pair's poses round apart by up to 0.3 units of the last
    // place a step from x = 4 m on, and the lock projection's stage that closes old gaps never stepped: it may close
    // h (joint_max_push + what the turning carries the anchors) a substep, 2.6e-6 m, which read below what the anchors resolve
    // past 6 m (4 eps |x|, 2.9e-6 m at 6 m), so the gap was never taken back and opened 0.3 mm a millisecond. Now that stage's
    // first iterate steps a lock whose whole gap its anchors resolve, whatever share of it the substep may close.
    for (parts, steps) in [(32_768, 23_600), (65_536, 47_200)] {
        let widest = drift(6.0, DT / parts as f32, steps);
        assert!(widest < 2e-5, "at 1/(60 x {parts}) s the joint opened {widest} m over 12 ms from x = 6 m");
    }
}

#[test]
#[ignore]
fn print_the_knocks() {
    let kinds = [
        ("free", Plate::Free, 32_768),
        ("kinematicVelocity", Plate::Sliding { spin: 0.0 }, 32_768),
        ("kinematicPosition", Plate::Targeted, 32_768),
        ("two triangles", Plate::Mesh { quads: 1 }, 32_768),
        ("24 by 24 quads", Plate::Mesh { quads: 24 }, 8_192),
        ("height field", Plate::HeightField, 32_768),
        ("voxel wall", Plate::Voxels, 32_768),
        ("compound", Plate::Compound, 32_768),
        ("hinged", Plate::Hinged { tree: false }, 32_768),
        ("multibody link", Plate::Hinged { tree: true }, 32_768),
        ("free, 100 kg/m3", Plate::Light { density: 100.0 }, 32_768),
        ("free, 1,000 kg/m3", Plate::Light { density: 1_000.0 }, 32_768),
        ("free, 10,000 kg/m3", Plate::Light { density: 10_000.0 }, 32_768),
    ];
    for (name, kind, parts) in kinds {
        for index in [64, 10, 100, 150] {
            let fine = fine_parts(index, 3, kind, parts);
            let at: Vec<String> = [8u32, 16, 32, 64].iter().map(|&n| format!("{:.2}", strike_at(index, DT, 3, n, true, kind).0)).collect();
            println!("{name}, bullet {index}: fine {fine:.2} m/s, default {}", at.join(", "));
        }
    }
    let turning: Vec<String> = [8u32, 16, 32, 64].iter().map(|&n| format!("{:.2}", strike_at(64, DT, 3, n, true, Plate::Sliding { spin: 3.0 }).0)).collect();
    println!("sliding and turning, bullet 64: default {}", turning.join(", "));
}

