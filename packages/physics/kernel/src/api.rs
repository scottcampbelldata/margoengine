// The Wasm exports: one world per instance, plain numbers across the boundary, columns read through JS views.
#![cfg(target_arch = "wasm32")]
use crate::layout::*;
use crate::math::{Q, V3, sqrt, v3};
use crate::cast::{Cast, CastOptions, Projection, Shape};
use crate::hull::BoxData;
use crate::query::{Filter, RayHit};
use crate::sat::Pose;
use crate::world::World;

static mut WORLD: Option<World> = None;

// The batch queries' records (face.rs, probe.rs) lie in a region the host gives the kernel (`io_bind`), not in statics: a
// module's statics must fit its 64 KiB window of the world's memory (scripts/physics-modules.mjs), and these take 720 KiB.
/// Where the face queries' input records start in the input and output region, in bytes.
pub(crate) const FACE_IN_AT: usize = 0;
/// Where their output records start.
pub(crate) const FACE_OUT_AT: usize = FACE_IN_AT + 4 * crate::face::FACE_IN_WORDS * crate::face::FACE_MAX;
/// Where the particle probes' input records start.
pub(crate) const PROBE_IN_AT: usize = FACE_OUT_AT + 4 * crate::face::FACE_OUT_WORDS * crate::face::FACE_K * crate::face::FACE_MAX;
/// Where their output records start.
pub(crate) const PROBE_OUT_AT: usize = PROBE_IN_AT + 4 * crate::probe::PROBE_IN_WORDS * crate::probe::PROBE_MAX;
/// Bytes of the whole region.
const IO_BYTES: usize = PROBE_OUT_AT + 4 * crate::probe::PROBE_OUT_WORDS * crate::probe::PROBE_K * crate::probe::PROBE_MAX;
static mut IO: u32 = 0;

/// Bytes the input and output region of the batch queries takes, for the host to allocate before `io_bind`.
#[unsafe(no_mangle)]
pub extern "C" fn io_bytes() -> u32 {
    IO_BYTES as u32
}
/// Takes the input and output region at `at` (8-byte aligned, `io_bytes` long).
#[unsafe(no_mangle)]
pub extern "C" fn io_bind(at: u32) {
    unsafe { IO = at };
}
/// The address `offset` bytes into the input and output region.
#[inline(always)]
pub(crate) fn io_at(offset: usize) -> u32 {
    unsafe { IO + offset as u32 }
}

#[inline(always)]
pub(crate) fn world() -> &'static mut World {
    // SAFETY: an instance runs on one thread, and KernelWorld calls world_new before anything else.
    unsafe { (*core::ptr::addr_of_mut!(WORLD)).as_mut().unwrap_unchecked() }
}

/// Creates this instance's one world; 0 when it cannot.
#[unsafe(no_mangle)]
pub extern "C" fn world_new(bodies: u32, colliders: u32) -> u32 {
    match World::new(bodies, colliders) {
        Some(created) => {
            unsafe { *core::ptr::addr_of_mut!(WORLD) = Some(created) };
            1
        }
        None => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn world_base() -> u32 {
    world().arena.base as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn world_bytes() -> u32 {
    world().header().bytes
}
#[unsafe(no_mangle)]
pub extern "C" fn world_capacity(class: u32) -> u32 {
    world().header().capacity[class as usize]
}
#[unsafe(no_mangle)]
pub extern "C" fn world_offset(column: u32) -> u32 {
    world().header().offsets[column as usize]
}
/// 1 when column `column` is workspace (`WORKSPACE`): scratch a step writes before it reads, carried into no later step.
#[unsafe(no_mangle)]
pub extern "C" fn world_workspace(column: u32) -> u32 {
    WORKSPACE.contains(&(column as usize)) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn world_columns() -> u32 {
    COLUMNS as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn world_reserve(bodies: u32, colliders: u32) -> u32 {
    world().reserve(bodies, colliders) as u32
}
/// Grows the pair rows to at least `pairs` before a step needs them; 0 when memory or the limit cannot.
#[unsafe(no_mangle)]
pub extern "C" fn world_reserve_pairs(pairs: u32) -> u32 {
    world().reserve_pairs(pairs) as u32
}
/// Moves the world's zero by (dx, dy, dz) metres between steps (origin.rs): every world place goes down by it. Returns the words
/// that did not move exactly, 0 for a whole-grain shift toward the bodies.
#[unsafe(no_mangle)]
pub extern "C" fn world_shift_origin(dx: f64, dy: f64, dz: f64) -> u32 {
    world().shift_origin([dx, dy, dz])
}
/// Where the world's zero lies in the scene along `axis` (0 x, 1 y, 2 z), in metres; NaN for another axis.
#[unsafe(no_mangle)]
pub extern "C" fn world_origin(axis: u32) -> f64 {
    world().origin().get(axis as usize).copied().unwrap_or(f64::NAN)
}
/// Makes room for a snapshot of `bytes`; 0 when memory cannot hold it. JS then writes the block with one copy.
#[unsafe(no_mangle)]
pub extern "C" fn world_ensure(bytes: u32) -> u32 {
    world().arena.ensure(bytes as usize) as u32
}
/// Milliseconds a phase of the last step took: 0 the whole step, then begin, broad phase, narrow phase, islands, solver,
/// continuous collision and events. NaN for another index.
#[unsafe(no_mangle)]
pub extern "C" fn world_timing(phase: u32) -> f32 {
    world().timing.get(phase as usize).copied().unwrap_or(f32::NAN)
}
/// How many continuous-collision passes a step may make; 0 turns CCD off for the world.
#[unsafe(no_mangle)]
pub extern "C" fn world_set_ccd(substeps: u32) {
    world().header_mut().ccd_substeps = substeps;
}
#[unsafe(no_mangle)]
pub extern "C" fn world_ccd() -> u32 {
    world().header().ccd_substeps
}
#[unsafe(no_mangle)]
pub extern "C" fn world_hash() -> u32 {
    world().hash()
}
/// How many ranges of words make up the world's state (`World::state_ranges`).
#[unsafe(no_mangle)]
pub extern "C" fn world_state_range_count() -> u32 {
    let mut count = 0;
    world().state_ranges(|_, _| count += 1);
    count
}
/// Range `index` of the world's state: its byte address in the kernel's memory for `part` 0, its length in bytes for 1; 0 past
/// the last range or for another part.
#[unsafe(no_mangle)]
pub extern "C" fn world_state_range(index: u32, part: u32) -> u32 {
    let (mut at, mut found) = (0u32, 0u32);
    let base = world().arena.base as usize;
    world().state_ranges(|from, words| {
        if at == index {
            found = match part {
                0 => (base + 4 * from) as u32,
                1 => (4 * words) as u32,
                _ => 0,
            };
        }
        at += 1;
    });
    found
}
/// The fingerprint of every word of the world, scratch included (`World::arena_hash`).
#[unsafe(no_mangle)]
pub extern "C" fn world_arena_hash() -> u32 {
    world().arena_hash()
}
#[unsafe(no_mangle)]
pub extern "C" fn world_set_gravity(x: f32, y: f32, z: f32) {
    world().header_mut().gravity = [x, y, z];
}
#[unsafe(no_mangle)]
pub extern "C" fn world_set_substeps(substeps: u32) {
    world().header_mut().substeps = substeps;
}
#[unsafe(no_mangle)]
pub extern "C" fn world_set_iterations(iterations: u32) {
    world().header_mut().iterations = iterations;
}
#[unsafe(no_mangle)]
pub extern "C" fn world_iterations() -> u32 {
    world().header().iterations
}
#[unsafe(no_mangle)]
pub extern "C" fn world_steps() -> u32 {
    world().header().steps
}
#[unsafe(no_mangle)]
pub extern "C" fn world_substeps() -> u32 {
    world().header().substeps
}
#[unsafe(no_mangle)]
pub extern "C" fn world_gravity(axis: u32) -> f32 {
    world().header().gravity[axis as usize]
}
/// A new row of the given kind, or -1 when the rows are used up.
#[unsafe(no_mangle)]
pub extern "C" fn body_add(kind: u32) -> i32 {
    world().add_body(kind).map_or(-1, |row| row as i32)
}
#[unsafe(no_mangle)]
pub extern "C" fn world_step(dt: f32) -> u32 {
    world().step(dt);
    world().header().failed
}

// A step shared by threads (KernelWorld.stepAsync): the main thread calls `world_step_start`; each thread's instance fits the
// boxes of a run of the awake bodies (`world_broad_refresh`); the main thread finishes the broad phase (`world_step_broad`);
// each thread finds a run of the active pairs (`world_narrow_pairs`); the main thread plans the islands (`world_step_plan`);
// each thread solves a run of islands (`world_solve_islands`), all on views of the world of their own; and the main thread
// ends the step (`world_step_end`). A box, a threadable pair and an island share no row another run writes, so the bits are
// those of `world_step` on any number of threads.
static mut STEP_BEGUN: Option<crate::integrate::StepTimes> = None;

/// Begins a step up to the awake bodies' boxes (`World::step_start`): the awake bodies whose runs the threads fit with
/// `world_broad_refresh`, or u32::MAX when the world was lost and does not step. `world_step_broad` then goes on.
#[unsafe(no_mangle)]
pub extern "C" fn world_step_start(dt: f32) -> u32 {
    let w = world();
    match w.step_start(dt) {
        Some(times) => {
            unsafe { *core::ptr::addr_of_mut!(STEP_BEGUN) = Some(times) };
            w.header().awake
        }
        None => u32::MAX,
    }
}
/// Fits the boxes of the awake bodies in slots `first` to `last - 1` of the step begun, on this instance's own view of the
/// world; returns how many colliders it fitted.
#[unsafe(no_mangle)]
pub extern "C" fn world_broad_refresh(first: u32, last: u32, dt: f32) -> u32 {
    world().thread_view().broad_refresh(first, last, dt)
}
/// After every run of `world_broad_refresh`: the rest of the broad phase (`World::step_broad`); returns the active pairs whose
/// runs the threads find with `world_narrow_pairs`.
#[unsafe(no_mangle)]
pub extern "C" fn world_step_broad(dt: f32) -> u32 {
    let w = world();
    if let Some(times) = unsafe { (*core::ptr::addr_of_mut!(STEP_BEGUN)).take() } {
        let times = w.step_broad(dt, times);
        unsafe { *core::ptr::addr_of_mut!(STEP_BEGUN) = Some(times) };
    }
    w.header().active_pairs
}
/// Finds the threadable pairs among active pairs `first` to `last - 1` of the step begun, on this instance's own view of the
/// world; returns how many it found.
#[unsafe(no_mangle)]
pub extern "C" fn world_narrow_pairs(first: u32, last: u32, dt: f32) -> u32 {
    world().thread_view().narrow_pairs(first, last, dt)
}
/// After every run of `world_narrow_pairs`: the rest of the narrow phase and the plan of the islands; returns the islands to
/// solve (0 when the world solves phase by phase, which `world_step_end` does whole).
#[unsafe(no_mangle)]
pub extern "C" fn world_step_plan(dt: f32) -> u32 {
    let w = world();
    if let Some(times) = unsafe { (*core::ptr::addr_of_mut!(STEP_BEGUN)).take() } {
        let times = w.step_plan(dt, times);
        unsafe { *core::ptr::addr_of_mut!(STEP_BEGUN) = Some(times) };
    }
    if w.island_major { w.header().islands } else { 0 }
}
/// Solves islands `first` to `last - 1` of the step begun, on this instance's own view of the world.
#[unsafe(no_mangle)]
pub extern "C" fn world_solve_islands(first: u32, last: u32, dt: f32) {
    let mut view = world().thread_view();
    for group in first..last {
        view.solve_island(group as usize, dt);
    }
}
/// Ends the step `world_step_start` began; what `world_step` returns.
#[unsafe(no_mangle)]
pub extern "C" fn world_step_end(dt: f32) -> u32 {
    if let Some(times) = unsafe { (*core::ptr::addr_of_mut!(STEP_BEGUN)).take() } {
        world().step_end(dt, times);
    }
    world().header().failed
}
/// Finds the contacts and events of the world as it stands, with no dynamics: no body moves.
#[unsafe(no_mangle)]
pub extern "C" fn world_detect() -> u32 {
    world().detect();
    world().header().failed
}
/// How many bodies have been quarantined so far (see `world_set_solver` index 18).
#[unsafe(no_mangle)]
pub extern "C" fn world_quarantined() -> u32 {
    world().header().quarantined
}
/// The row of the body that left the range a step can work in, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn world_lost() -> i32 {
    world().header().lost as i32
}
/// Counts layout changes: when it moves, JS binds its views again.
#[unsafe(no_mangle)]
pub extern "C" fn world_layout() -> u32 {
    world().header().layout
}
#[unsafe(no_mangle)]
pub extern "C" fn world_pairs() -> u32 {
    world().header().pairs
}
/// Pair rows handed out so far: pair columns hold rows below this, freed ones with NONE in PAIR_A.
/// Events waiting in the EVENTS column, two words each.
#[unsafe(no_mangle)]
pub extern "C" fn world_events() -> u32 {
    world().header().events
}
#[unsafe(no_mangle)]
pub extern "C" fn world_clear_events() {
    world().header_mut().events = 0;
}
/// Not zero: the step asks the imported contact_filter about each pair.
#[unsafe(no_mangle)]
pub extern "C" fn world_set_filtering(on: u32) {
    world().header_mut().filtering = on;
}
#[unsafe(no_mangle)]
pub extern "C" fn collider_set_state(collider: u32, state: u32) {
    world().set_collider_state(collider, state);
}
#[unsafe(no_mangle)]
pub extern "C" fn collider_touch(collider: u32) {
    world().touch_collider(collider);
}
#[unsafe(no_mangle)]
pub extern "C" fn body_set_enabled(body: u32, enabled: u32) {
    world().set_body_enabled(body, enabled != 0);
}
/// Pairs the last step solved: the first this many of SOLVE_PAIRS.
#[unsafe(no_mangle)]
pub extern "C" fn world_solving() -> u32 {
    world().header().solving
}
/// A count of the work the last step did, by number: 0 awake bodies, 1 islands, 2 broad-phase pairs, 3 pairs the narrow phase
/// looked at, 4 pairs solved, 5 contact points solved, 6 joints solved, 7 impacts, 8 events, 9 steps taken. These are the world's own
/// bookkeeping, read here for nothing; the solver's inner counts are a native-only feature (`counts`). 0 for another number.
#[unsafe(no_mangle)]
pub extern "C" fn world_count(which: u32) -> u32 {
    let w = world();
    let h = w.header();
    match which {
        0 => h.awake,
        1 => h.islands,
        2 => h.pairs,
        3 => h.active_pairs,
        4 => h.solving,
        5 => (0..h.solving as usize).map(|i| w.uu(crate::layout::PAIR_CONTACTS, w.uu(crate::layout::SOLVE_PAIRS, i) as usize)).sum(),
        6 => h.joint_solving,
        7 => h.impacts,
        8 => h.events,
        9 => h.steps,
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn world_pair_rows() -> u32 {
    world().header().pair_rows
}
#[unsafe(no_mangle)]
pub extern "C" fn body_touch(body: u32) {
    world().touch_body(body);
}
/// Bodies a step walks: the moving ones, as sleepers and fixed bodies are on no list.
#[unsafe(no_mangle)]
pub extern "C" fn world_awake() -> u32 {
    world().header().awake
}
#[unsafe(no_mangle)]
pub extern "C" fn world_islands() -> u32 {
    world().header().islands
}
/// Sets how far apart two shapes may be and still have contacts made, in metres; false for a distance that is negative or
/// not finite. Every box is fitted again at the next step.
#[unsafe(no_mangle)]
pub extern "C" fn world_set_prediction(distance: f32) -> u32 {
    world().set_prediction(distance) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn world_prediction() -> f32 {
    world().header().prediction
}
#[unsafe(no_mangle)]
pub extern "C" fn world_set_sleep(energy: f32, time: f32) {
    let header = world().header_mut();
    header.sleep_energy = energy;
    header.sleep_time = time;
}
#[unsafe(no_mangle)]
pub extern "C" fn world_sleep_energy() -> f32 {
    world().header().sleep_energy
}
#[unsafe(no_mangle)]
pub extern "C" fn world_sleep_time() -> f32 {
    world().header().sleep_time
}
/// Solver settings, by index: 0 contact hertz, 1 contact damping ratio, 2 contact maximum push speed, 3 contact allowed
/// penetration, 4 joint share, 5 loose joint share, 6 joint maximum push speed, 7 contact warm start share, 8 joint warm start share, 9 world linear speed cap, 10 and 11 static contact hertz and damping ratio,
/// 12 friction in the pushing passes (1) or only the relaxing ones (0), 13 relaxing passes a substep (negative: as many as pushing ones), 14 friction model (0 Coulomb cones, 1 simplified),
/// 15 the least time a continuous-collision advance is worth, 16 how close a sweep brings a piece before it stops, 17 the most advances a pair of pieces takes, 18 quarantine (1) in place of stopping when a body leaves the range, 19 how far a pair's poses may drift before its manifold is found again (0: every step), 20 the cosine two parts' normals need to be one plane whose points are reduced to four (0: none), 21 the broad phase (0 sweep and prune, 1 the tree), 22 how a batch joins the tree (0 one at a time, 1 binned, 2 clustered), 23 rotations of the tree as boxes move, 24 a margin of a share of a box's size.
#[unsafe(no_mangle)]
pub extern "C" fn world_set_solver(index: u32, value: f32) -> u32 {
    // Changing the broad phase builds the new one from the colliders there are, so it is more than a store.
    if index == 21 {
        let kind = (value != 0.0) as u32;
        if world().header().broad_kind != kind {
            world().header_mut().broad_kind = kind;
            world().switch_broad_phase();
        }
        return 1;
    }
    // Not a header word: how a step is solved, not what the world holds.
    if index == 26 {
        world().island_major = value != 0.0;
        return 1;
    }
    let header = world().header_mut();
    match index {
        0 => header.contact_hertz = value,
        1 => header.contact_damping = value,
        2 => header.contact_max_push = value,
        3 => header.contact_slop = value,
        4 => header.joint_share = value,
        5 => header.joint_loose_share = value,
        6 => header.joint_max_push = value,
        7 => header.warm_start = value,
        8 => header.joint_warm_start = value,
        9 => header.max_linear_speed = value,
        10 => header.static_hertz = value,
        11 => header.static_damping = value,
        12 => header.friction_in_bias = (value != 0.0) as u32,
        // A negative number is the default: as many relaxing passes as pushing ones.
        13 => header.stabilization = if value < 0.0 { crate::world::NONE } else { value as u32 },
        14 => header.friction_model = (value != 0.0) as u32,
        15 => header.ccd_min_dt = value,
        16 => header.ccd_touch = value,
        17 => header.ccd_advances = value as u32,
        18 => header.quarantine = (value != 0.0) as u32,
        19 => header.recycle = value,
        20 => header.cluster = value,
        22 => header.tree_build = value as u32,
        23 => header.tree_optimize = (value != 0.0) as u32,
        24 => header.adaptive_margin = (value != 0.0) as u32,
        25 => header.block_solver = (value != 0.0) as u32,
        27 => header.adaptive_substeps = (value != 0.0) as u32,
        _ => return 0,
    }
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn world_solver(index: u32) -> f32 {
    if index == 26 {
        return world().island_major as u32 as f32;
    }
    let header = world().header();
    match index {
        0 => header.contact_hertz,
        1 => header.contact_damping,
        2 => header.contact_max_push,
        3 => header.contact_slop,
        4 => header.joint_share,
        5 => header.joint_loose_share,
        6 => header.joint_max_push,
        7 => header.warm_start,
        8 => header.joint_warm_start,
        9 => header.max_linear_speed,
        10 => header.static_hertz,
        11 => header.static_damping,
        12 => header.friction_in_bias as f32,
        13 => if header.stabilization == crate::world::NONE { -1.0 } else { header.stabilization as f32 },
        14 => header.friction_model as f32,
        15 => header.ccd_min_dt,
        16 => header.ccd_touch,
        17 => header.ccd_advances as f32,
        18 => header.quarantine as f32,
        19 => header.recycle,
        20 => header.cluster,
        21 => header.broad_kind as f32,
        22 => header.tree_build as f32,
        23 => header.tree_optimize as f32,
        24 => header.adaptive_margin as f32,
        25 => header.block_solver as f32,
        27 => header.adaptive_substeps as f32,
        _ => f32::NAN,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn body_wake(body: u32) {
    if world().body_alive(body) {
        world().wake(body);
    }
}
/// Wakes a body and what its colliders touch: what a change of kind does at the step after it.
#[unsafe(no_mangle)]
pub extern "C" fn body_wake_touching(body: u32) {
    if world().body_alive(body) {
        world().wake_touching(body);
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn body_sleep(body: u32) {
    if world().body_alive(body) {
        world().request_sleep(body);
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn body_set_pose(body: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, wake: u32) {
    world().set_pose(body, v3(x, y, z), Q { x: qx, y: qy, z: qz, w: qw }, wake != 0);
}
#[unsafe(no_mangle)]
pub extern "C" fn body_set_target(body: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) {
    world().set_target(body, v3(x, y, z), Q { x: qx, y: qy, z: qz, w: qw });
}
#[unsafe(no_mangle)]
pub extern "C" fn body_remove(body: u32) -> u32 {
    world().remove_body(body) as u32
}
/// Recomputes a body's mass after its additional mass changed.
#[unsafe(no_mangle)]
pub extern "C" fn body_update_mass(body: u32) {
    if world().body_alive(body) {
        world().update_mass(body);
    }
}
/// Changes how a body moves: one of the FIXED, DYNAMIC, KINEMATIC_ bits.
#[unsafe(no_mangle)]
pub extern "C" fn body_set_kind(body: u32, kind: u32, wake: u32) {
    world().set_body_kind(body, kind, wake != 0);
}
/// Sets a body's own solid: mass at a point of its frame, principal moments along a frame of its own, then its mass again.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn body_set_own(body: u32, mass: f32, x: f32, y: f32, z: f32, ix: f32, iy: f32, iz: f32, qx: f32, qy: f32, qz: f32, qw: f32) {
    if world().body_alive(body) {
        world().set_own_solid(body, mass, v3(x, y, z), v3(ix, iy, iz), Q { x: qx, y: qy, z: qz, w: qw });
    }
}
/// A new joint between two bodies, or -1 when one is gone, they are one body, or memory is out. JS then writes its columns.
/// Adds a coupling (1 gear, 2 rack and pinion, 3 pulley, 4 distance range) between two bodies; its slot, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn coupling_add(kind: u32, a: u32, b: u32) -> i32 {
    world().add_coupling(kind, a, b).map_or(-1, |slot| slot as i32)
}
/// Writes a field of a coupling: 0 axis A, 1 axis B, 2 anchor A, 3 anchor B, 4 ground A, 5 ground B (three numbers each);
/// 6 ratio, 7 total (the first number); 8 softness (frequency, damping ratio, correction); 9 adds a point to a path, 10 sets its
/// motor (speed, force), 11 closes it (1) or opens it (0).
#[unsafe(no_mangle)]
pub extern "C" fn coupling_set(slot: u32, field: u32, x: f32, y: f32, z: f32) {
    world().set_coupling(slot as usize, field, [x, y, z]);
}
#[unsafe(no_mangle)]
pub extern "C" fn coupling_remove(slot: u32) -> u32 {
    world().remove_coupling(slot as usize) as u32
}
/// The error a coupling has built up, and the impulse it gave in the last substep it was solved.
#[unsafe(no_mangle)]
pub extern "C" fn coupling_error(slot: u32) -> f32 {
    world().coupling_error(slot as usize)
}
#[unsafe(no_mangle)]
pub extern "C" fn coupling_impulse(slot: u32) -> f32 {
    world().coupling_impulse(slot as usize)
}
#[unsafe(no_mangle)]
pub extern "C" fn joint_add(a: u32, b: u32, flags: u32) -> i32 {
    world().add_joint(a, b, flags).map_or(-1, |row| row as i32)
}
#[unsafe(no_mangle)]
pub extern "C" fn joint_remove(joint: u32) -> u32 {
    world().remove_joint(joint) as u32
}
/// Sets both frames so that frame X runs along `axis`.
#[unsafe(no_mangle)]
pub extern "C" fn joint_set_axis(joint: u32, x: f32, y: f32, z: f32) {
    world().set_joint_axis(joint, v3(x, y, z));
}
/// Sets the joint's frame on each body, here so they come out unit length.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn joint_set_frames(joint: u32, ax: f32, ay: f32, az: f32, aw: f32, bx: f32, by: f32, bz: f32, bw: f32) {
    world().set_q(JOINT_FRAME_A_X, joint as usize, Q { x: ax, y: ay, z: az, w: aw }.normalized());
    world().set_q(JOINT_FRAME_B_X, joint as usize, Q { x: bx, y: by, z: bz, w: bw }.normalized());
}
/// A new collider on `body`, or -1 when the rows are used up or the body is gone.
#[unsafe(no_mangle)]
pub extern "C" fn collider_add(
    body: u32, shape: u32, a: f32, b: f32, c: f32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, density: f32,
) -> i32 {
    world().add_collider(body, shape, [a, b, c], [x, y, z], [qx, qy, qz, qw], density).map_or(-1, |row| row as i32)
}
/// Gives a box or hull collider a border: every point within `border` of it (Rapier's round cuboid and round convex). The
/// mass stays the core's. 0 for none. False for a collider that is dead, is not a box or hull, or a border that is negative
/// or not finite.
#[unsafe(no_mangle)]
pub extern "C" fn collider_set_border(collider: u32, border: f32) -> u32 {
    world().set_collider_border(collider, border) as u32
}
/// Gives a box or hull child of a compound a border, as `collider_set_border`; false when it cannot.
#[unsafe(no_mangle)]
pub extern "C" fn collider_set_part_border(compound: u32, child: u32, border: f32) -> u32 {
    world().set_part_border(compound, child, border) as u32
}
/// Gives a live collider another shape (see `World::set_collider_shape`), `a`, `b`, `c` as `collider_add` takes them; false
/// when it cannot.
#[unsafe(no_mangle)]
pub extern "C" fn collider_set_shape(collider: u32, shape: u32, a: f32, b: f32, c: f32) -> u32 {
    world().set_collider_shape(collider, shape, [a, b, c]) as u32
}
/// Moves a live collider in its body's frame; false when it cannot.
#[unsafe(no_mangle)]
pub extern "C" fn collider_set_pose(collider: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> u32 {
    world().set_collider_pose(collider, [x, y, z], [qx, qy, qz, qw]) as u32
}
/// Moves a live collider to another body, at a pose in that body's frame; false when it cannot (see `World::move_collider`).
#[unsafe(no_mangle)]
pub extern "C" fn collider_move(collider: u32, body: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> u32 {
    world().move_collider(collider, body, [x, y, z], [qx, qy, qz, qw]) as u32
}
/// Adds a convex child to a compound collider, placed in the compound's frame: its row, or -1 when the rows are used up,
/// the compound is gone or the shape is not a ball, box, capsule or hull.
#[unsafe(no_mangle)]
pub extern "C" fn collider_add_part(compound: u32, shape: u32, a: f32, b: f32, c: f32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> i32 {
    world().add_compound_part(compound, shape, [a, b, c], [x, y, z], [qx, qy, qz, qw]).map_or(-1, |row| row as i32)
}
/// Makes room for a hull of this size, whose rows JS then writes through its views; 0 when memory cannot.
#[unsafe(no_mangle)]
pub extern "C" fn hull_begin(vertices: u32, faces: u32, edges: u32) -> u32 {
    world().begin_hull(vertices, faces, edges) as u32
}
/// Finishes the hull written after `hull_begin`: its row, or a negative HULL_ code.
#[unsafe(no_mangle)]
pub extern "C" fn hull_end(vertices: u32, faces: u32, edges: u32) -> i32 {
    world().end_hull(vertices, faces, edges)
}
/// Where the next hull's rows start: 0 vertices, 1 half-edges, 2 faces.
#[unsafe(no_mangle)]
pub extern "C" fn hull_next(class: u32) -> u32 {
    world().header().hull_rows[class as usize + 1]
}
#[unsafe(no_mangle)]
pub extern "C" fn collider_remove(collider: u32) -> u32 {
    world().remove_collider(collider) as u32
}
/// Makes room for a triangle mesh of this size, whose rows JS then writes through its views; 0 when memory cannot.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_begin(vertices: u32, triangles: u32) -> u32 {
    world().begin_mesh(vertices, triangles) as u32
}
/// Finishes the mesh written after `mesh_begin`: its row, or a negative MESH_ code. `flags` holds MESH_ bits.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_end(vertices: u32, triangles: u32, flags: u32) -> i32 {
    world().end_mesh(vertices, triangles, flags)
}
/// Follows the vertices a deformable collider's mesh now holds (written into its vertex rows), or the heights a height field
/// collider now holds (written in place into its MESH_VERTEX_Y rows): the tree's boxes, the edge
/// classes and the box are refit with no rebuild, the broad phase and what rests on it are told, and contacts reach `motion`
/// (how far the farthest vertex moved) further until the next refit. The nodes touched, or a negative MESH_ code.
#[unsafe(no_mangle)]
pub extern "C" fn collider_refit(collider: u32, motion: f32) -> i32 {
    let w = world();
    let at = collider as usize;
    if collider >= w.header().collider_rows || w.uu(COLLIDER_STATE, at) & REMOVED != 0 || w.uu(COLLIDER_SHAPE, at) != SHAPE_TRIMESH {
        return -1;
    }
    let mesh = w.uu(COLLIDER_HULL, at) as usize;
    let touched = if w.grid_size(mesh).is_some() { w.refit_grid(mesh, motion) } else { w.refit_mesh(mesh, motion) };
    if touched >= 0 {
        w.mark_pending(collider);
        w.touch_collider(collider);
        w.wake(w.uu(COLLIDER_BODY, at));
    }
    touched
}
/// Aims a deformable collider's mesh at the targets and velocities written into the second and third blocks of its vertex
/// rows: this step's contacts see the surface where it is, each vertex moving at its velocity, and the step's end lands the
/// mesh on its targets, as a kinematic body goes to its target. `motion` is how far the farthest vertex goes. 0, or a
/// negative MESH_ code.
#[unsafe(no_mangle)]
pub extern "C" fn collider_aim(collider: u32, motion: f32) -> i32 {
    let w = world();
    let at = collider as usize;
    if collider >= w.header().collider_rows || w.uu(COLLIDER_STATE, at) & REMOVED != 0 || w.uu(COLLIDER_SHAPE, at) != SHAPE_TRIMESH {
        return -1;
    }
    let done = w.aim_mesh(w.uu(COLLIDER_HULL, at) as usize, collider, motion);
    if done >= 0 {
        w.mark_pending(collider);
        w.touch_collider(collider);
    }
    done
}
/// Finishes a height field written after `mesh_begin(vertices, 0)` as `(rows + 1) (columns + 1)` vertices, column
/// major: its row, or a negative MESH_ code. `flags` holds MESH_ bits.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_end_grid(rows: u32, columns: u32, flags: u32) -> i32 {
    world().end_grid(rows, columns, flags)
}
/// Where the next mesh's rows start: 0 vertices, 1 triangles, 2 tree nodes, 3 voxel words.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_next(class: u32) -> u32 {
    world().header().mesh_rows[class as usize + 1]
}
/// Hulls and meshes handed out so far: a collider may name rows below these.
#[unsafe(no_mangle)]
pub extern "C" fn hull_count() -> u32 {
    world().header().hull_rows[0]
}
#[unsafe(no_mangle)]
pub extern "C" fn mesh_count() -> u32 {
    world().header().mesh_rows[0]
}
/// Makes room for a voxel grid of `cells` cells; its words start at `mesh_next(3)`.
#[unsafe(no_mangle)]
pub extern "C" fn voxels_begin(cells: u32) -> u32 {
    world().begin_voxels(cells) as u32
}
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn voxels_end(x: i32, y: i32, z: i32, dx: u32, dy: u32, dz: u32, sx: f32, sy: f32, sz: f32) -> i32 {
    world().end_voxels([x, y, z], [dx, dy, dz], crate::math::v3(sx, sy, sz))
}
#[unsafe(no_mangle)]
pub extern "C" fn voxels_set(collider: u32, x: i32, y: i32, z: i32, filled: u32) -> i32 {
    world().set_voxel(collider, [x, y, z], filled != 0)
}
/// Sets the status of height field cell (row, column) of a collider: bit 0 splits it the other way, bits 1 and 2 remove its
/// left or right triangle. 1, or 0 when the collider is no height field, the cell is off it or the status is above 7.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_set_cell(collider: u32, row: u32, column: u32, status: u32) -> u32 {
    world().set_cell_status(collider, row, column, status)
}
/// The status of a height field's cell (row, column), 0 off the field.
#[unsafe(no_mangle)]
pub extern "C" fn mesh_cell(collider: u32, row: u32, column: u32) -> u32 {
    world().cell_status(collider, row, column)
}
#[unsafe(no_mangle)]
pub extern "C" fn voxels_combine(a: u32, b: u32, sx: i32, sy: i32, sz: i32) -> i32 {
    world().combine_voxels(a, b, [sx, sy, sz])
}
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn voxels_propagate(a: u32, b: u32, x: i32, y: i32, z: i32, sx: i32, sy: i32, sz: i32) -> i32 {
    world().propagate_voxel(a, b, [x, y, z], [sx, sy, sz])
}

/// Hits of the last ray query, eight words each: collider, distance, normal x y z, point x y z (floats as bits).
const QUERY_HITS: usize = 256;
static mut QUERY: [u32; 8 * QUERY_HITS] = [0; 8 * QUERY_HITS];

/// Where the last query's hits are, for JS to read.
/// Sets the upper halves of the groups of the next queries that carry the WIDE_GROUPS flag: memberships' bits 16 to 31 in
/// bits 16 to 31, the filter's in bits 0 to 15.
#[unsafe(no_mangle)]
pub extern "C" fn query_groups_hi(hi: u32) {
    world().query_groups_hi = hi;
}

#[unsafe(no_mangle)]
pub extern "C" fn query_buffer() -> u32 {
    core::ptr::addr_of!(QUERY) as u32
}

#[allow(clippy::too_many_arguments)]
fn ray_args(ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32, flags: u32, groups: u32, collider: u32, body: u32) -> Option<(V3, V3, Filter)> {
    let length = sqrt(dx * dx + dy * dy + dz * dz);
    if !(length > 0.0 && length < f32::INFINITY) || !(ox.is_finite() && oy.is_finite() && oz.is_finite()) {
        return None;
    }
    Some((v3(ox, oy, oz), v3(dx / length, dy / length, dz / length), Filter { flags, groups, collider, body }))
}

fn write_hit(k: usize, collider: u32, hit: RayHit, origin: V3, dir: V3) {
    let p = origin.add(dir.scale(hit.t));
    let words = [collider, hit.t.to_bits(), hit.normal.x.to_bits(), hit.normal.y.to_bits(), hit.normal.z.to_bits(), p.x.to_bits(), p.y.to_bits(), p.z.to_bits()];
    let at = core::ptr::addr_of_mut!(QUERY) as *mut u32;
    for (i, &word) in words.iter().enumerate() {
        // SAFETY: one thread, and k < QUERY_HITS keeps 8 k + i inside the buffer.
        unsafe { *at.add(8 * k + i) = word };
    }
}

/// The nearest ray hit into the query buffer: 1, 0 for none, -1 for a zero or not finite ray. The direction need not be
/// unit length; distances are along its unit.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_ray(ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32, max: f32, solid: u32, flags: u32, groups: u32, collider: u32, body: u32) -> i32 {
    let Some((origin, dir, filter)) = ray_args(ox, oy, oz, dx, dy, dz, flags, groups, collider, body) else { return -1 };
    match world().cast_ray(origin, dir, max, solid != 0, &filter) {
        Some((c, hit)) => {
            write_hit(0, c, hit, origin, dir);
            1
        }
        None => 0,
    }
}

/// Every collider's hit along a ray, in row order: hits `skip` onwards go into the buffer (up to its 256), and the
/// count of all hits comes back, or -1 for a zero or not finite ray.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_ray_all(ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32, max: f32, solid: u32, flags: u32, groups: u32, collider: u32, body: u32, skip: u32) -> i32 {
    let Some((origin, dir, filter)) = ray_args(ox, oy, oz, dx, dy, dz, flags, groups, collider, body) else { return -1 };
    let w = world();
    let mut count = 0usize;
    w.each_queried(&filter, &mut |c| {
        if let Some(hit) = w.ray_collider(c, origin, dir, max, solid != 0) {
            if count >= skip as usize && count - (skip as usize) < QUERY_HITS {
                write_hit(count - skip as usize, c as u32, hit, origin, dir);
            }
            count += 1;
        }
        true
    });
    count as i32
}

fn write_words(at: usize, words: &[u32]) {
    let base = core::ptr::addr_of_mut!(QUERY) as *mut u32;
    for (i, &word) in words.iter().enumerate() {
        // SAFETY: one thread; callers keep at + words.len() inside the buffer's 8 QUERY_HITS words.
        unsafe { *base.add(at + i) = word };
    }
}

/// A query shape and its pose from plain words; None for a pose that is not finite or a turn of zero length.
#[allow(clippy::too_many_arguments)]
fn shape_args(kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> Option<(Shape, Pose)> {
    let q = Q { x: qx, y: qy, z: qz, w: qw };
    let l = qx * qx + qy * qy + qz * qz + qw * qw;
    if !(x.is_finite() && y.is_finite() && z.is_finite() && l > 0.0 && l < f32::INFINITY && a.is_finite() && b.is_finite() && c.is_finite()) {
        return None;
    }
    // A hull or a triangle has no size of its own, so its first number is its border.
    let border = if kind == SHAPE_HULL || kind == SHAPE_TRIMESH { a.max(0.0) } else { 0.0 };
    Some((Shape { kind, size: v3(a, b, c), hull, border }, Pose { p: v3(x, y, z), q: q.normalized() }))
}

/// Sixteen words of a cast hit: collider, distance, the point and normal on the collider, the point and normal on the
/// query shape, two spare.
fn write_cast(k: usize, collider: u32, hit: Cast) {
    let n = hit.normal;
    let words = [
        collider,
        hit.t.to_bits(),
        hit.on_target.x.to_bits(),
        hit.on_target.y.to_bits(),
        hit.on_target.z.to_bits(),
        n.x.to_bits(),
        n.y.to_bits(),
        n.z.to_bits(),
        hit.on_query.x.to_bits(),
        hit.on_query.y.to_bits(),
        hit.on_query.z.to_bits(),
        (-n.x).to_bits(),
        (-n.y).to_bits(),
        (-n.z).to_bits(),
        hit.started as u32,
        0,
    ];
    write_words(16 * k, &words);
}

/// The nearest shape cast hit into the query buffer (sixteen words, see `write_cast`): 1, 0 for none, -1 for words that
/// are not finite, a zero direction or a kind a query shape cannot be. `options`: 1 stops at a start in contact, 2 works
/// out the touch's geometry then.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_shape_cast(
    kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, dx: f32, dy: f32, dz: f32, max: f32, target: f32, options: u32, flags: u32,
    groups: u32, collider: u32, body: u32,
) -> i32 {
    let Some((shape, pose, dir, o, filter)) = cast_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw, dx, dy, dz, max, target, options, flags, groups, collider, body) else { return -1 };
    match world().cast_shape(shape, pose, dir, &o, &filter) {
        Some((c, hit)) => {
            write_cast(0, c, hit);
            1
        }
        None => 0,
    }
}

/// The motion of the next turning shape cast: the centre in the shape's frame, then the linear and the angular velocity.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn query_motion(cx: f32, cy: f32, cz: f32, vx: f32, vy: f32, vz: f32, wx: f32, wy: f32, wz: f32) {
    world().query_motion = [cx, cy, cz, vx, vy, vz, wx, wy, wz];
}

/// A shape cast whose shape turns (see `query_motion`): `max` is the time limit in seconds and the direction words are not
/// read. The hit is written as `query_shape_cast` writes it, its distance a time. -1 for a motion that is not finite.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_shape_cast_turning(
    kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, max: f32, target: f32, options: u32, flags: u32, groups: u32, collider: u32, body: u32,
) -> i32 {
    let Some((shape, pose, _, o, filter)) = cast_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw, 1.0, 0.0, 0.0, max, target, options, flags, groups, collider, body) else { return -1 };
    let m = world().query_motion;
    if !m.iter().all(|v| v.is_finite()) || !(max >= 0.0 && max.is_finite()) {
        return -1;
    }
    let motion = crate::cast::Turning { center: v3(m[0], m[1], m[2]), linear: v3(m[3], m[4], m[5]), angular: v3(m[6], m[7], m[8]) };
    match world().cast_shape_turning(shape, pose, &motion, max, &o, &filter) {
        Some((c, hit)) => {
            write_cast(0, c, hit);
            1
        }
        None => 0,
    }
}

#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn cast_args(
    kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, dx: f32, dy: f32, dz: f32, max: f32, target: f32, options: u32, flags: u32,
    groups: u32, collider: u32, body: u32,
) -> Option<(Shape, Pose, V3, CastOptions, Filter)> {
    let (shape, pose) = shape_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw)?;
    let (_, dir, filter) = ray_args(x, y, z, dx, dy, dz, flags, groups, collider, body)?;
    if !world().query_valid(shape, pose) {
        return None;
    }
    if max.is_nan() || !(target >= 0.0 && target < f32::INFINITY) {
        return None;
    }
    Some((shape, pose, dir, CastOptions { max, target, stop: options & 1 != 0, geometry: options & 2 != 0 }, filter))
}

/// Every collider's shape cast hit, in row order: hits `skip` onwards go into the buffer (up to 128), and the count of all
/// hits comes back, or -1 as `query_shape_cast` refuses.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_shape_cast_all(
    kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, dx: f32, dy: f32, dz: f32, max: f32, target: f32, options: u32, flags: u32,
    groups: u32, collider: u32, body: u32, skip: u32,
) -> i32 {
    let Some((shape, pose, dir, o, filter)) = cast_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw, dx, dy, dz, max, target, options, flags, groups, collider, body) else { return -1 };
    let w = world();
    let mut count = 0usize;
    w.each_queried(&filter, &mut |c| {
        if let Some(hit) = w.cast_collider(c, shape, pose, dir, &o) {
            if count >= skip as usize && count - (skip as usize) < QUERY_HITS / 2 {
                write_cast(count - skip as usize, c as u32, hit);
            }
            count += 1;
        }
        true
    });
    count as i32
}

/// Eight words of a projection: collider, inside, point x y z, distance (0 inside a solid shape), two spare.
fn write_projection(k: usize, collider: u32, hit: Projection, from: V3, solid: bool) {
    let (p, d) = (hit.point, hit.point.sub(from));
    let distance = if hit.inside && solid { 0.0 } else { sqrt(d.dot(d)) };
    write_words(8 * k, &[collider, hit.inside as u32, p.x.to_bits(), p.y.to_bits(), p.z.to_bits(), distance.to_bits(), 0, 0]);
}

/// The collider point nearest `(x, y, z)` into the query buffer (see `write_projection`): 1, 0 for none, -1 for a
/// point that is not finite.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_project_point(x: f32, y: f32, z: f32, solid: u32, flags: u32, groups: u32, collider: u32, body: u32) -> i32 {
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
        return -1;
    }
    match world().project_point(v3(x, y, z), solid != 0, &Filter { flags, groups, collider, body }) {
        Some((c, hit)) => {
            write_projection(0, c, hit, v3(x, y, z), solid != 0);
            1
        }
        None => 0,
    }
}

/// Every collider's nearest point to `(x, y, z)`, in row order, paged as `query_ray_all`.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_project_point_all(x: f32, y: f32, z: f32, solid: u32, flags: u32, groups: u32, collider: u32, body: u32, skip: u32) -> i32 {
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
        return -1;
    }
    let (w, p) = (world(), v3(x, y, z));
    let mut count = 0usize;
    w.each_queried(&Filter { flags, groups, collider, body }, &mut |c| {
        if let Some(hit) = w.project_collider(c, p, solid != 0) {
            if count >= skip as usize && count - (skip as usize) < QUERY_HITS {
                write_projection(count - skip as usize, c as u32, hit, p, solid != 0);
            }
            count += 1;
        }
        true
    });
    count as i32
}

/// Every collider that holds `(x, y, z)`, in row order, one word each from the buffer's start (paged by 2048).
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_point_all(x: f32, y: f32, z: f32, flags: u32, groups: u32, collider: u32, body: u32, skip: u32) -> i32 {
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
        return -1;
    }
    let (w, p) = (world(), v3(x, y, z));
    let mut count = 0usize;
    w.each_queried(&Filter { flags, groups, collider, body }, &mut |c| {
        if w.holds_point(c, p) {
            if count >= skip as usize && count - (skip as usize) < 8 * QUERY_HITS {
                write_words(count - skip as usize, &[c as u32]);
            }
            count += 1;
        }
        true
    });
    count as i32
}

/// Every collider a query shape at a pose overlaps, in row order, one word each (paged by 2048); -1 as
/// `query_shape_cast` refuses its shape or pose.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_shape_all(
    kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, flags: u32, groups: u32, collider: u32, body: u32, skip: u32,
) -> i32 {
    let Some((shape, pose)) = shape_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw) else { return -1 };
    let w = world();
    if !w.query_valid(shape, pose) {
        return -1;
    }
    let mut count = 0usize;
    w.each_queried(&Filter { flags, groups, collider, body }, &mut |c| {
        if w.overlaps(c, shape, pose) {
            if count >= skip as usize && count - (skip as usize) < 8 * QUERY_HITS {
                write_words(count - skip as usize, &[c as u32]);
            }
            count += 1;
        }
        true
    });
    count as i32
}

/// Reads the hull children of a compound collider against each other and mends their joins (`World::fix_compound_cuts`): the
/// count of cut faces found.
#[unsafe(no_mangle)]
pub extern "C" fn compound_fix_edges(compound: u32) -> u32 {
    world().fix_compound_cuts(compound)
}

/// Gives a live collider mass properties of its own, in place of its shape's at its density: a mass in kilograms (below 0
/// takes them off), the centre of mass in the collider's frame, the principal moments of inertia and the unit quaternion
/// that turns their axes. False for a collider that is gone, or numbers that cannot be a body.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn collider_set_mass_properties(collider: u32, mass: f32, cx: f32, cy: f32, cz: f32, ix: f32, iy: f32, iz: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> u32 {
    world().set_collider_mass_properties(collider, mass, [cx, cy, cz], [ix, iy, iz], [qx, qy, qz, qw]) as u32
}
/// A collider's volume in cubic metres (a mesh has none): -1 when the collider is gone.
#[unsafe(no_mangle)]
pub extern "C" fn collider_volume(collider: u32) -> f32 {
    if !collider_alive(collider) { -1.0 } else { world().collider_volume(collider as usize) }
}
/// The mass a collider adds to its body in kilograms: -1 when the collider is gone.
#[unsafe(no_mangle)]
pub extern "C" fn collider_mass(collider: u32) -> f32 {
    if !collider_alive(collider) { -1.0 } else { world().collider_mass(collider as usize) }
}

/// Manifold `k` of a contacts answer into the query buffer, 38 words (kept up to 53 of them): the 36 of a manifold, then the
/// sub-shape of each collider it is on (a compound's child index or a mesh's triangle or cell, 0xffffffff for none).
fn write_manifold(k: usize, m: &crate::narrow::Manifold, sub_a: u32, sub_b: u32) {
    if k >= 53 {
        return;
    }
    let mut words = [0u32; 38];
    words[36] = sub_a;
    words[37] = sub_b;
    words[..4].copy_from_slice(&[m.normal.x.to_bits(), m.normal.y.to_bits(), m.normal.z.to_bits(), m.count as u32]);
    for (i, p) in m.points.iter().enumerate().take(m.count) {
        let at = 4 + 8 * i;
        words[at..at + 8].copy_from_slice(&[p.on_a.x.to_bits(), p.on_a.y.to_bits(), p.on_a.z.to_bits(), p.on_b.x.to_bits(), p.on_b.y.to_bits(), p.on_b.z.to_bits(), p.separation.to_bits(), p.id]);
    }
    write_words(38 * k, &words);
}

/// Manifolds of a collider and a query shape within `prediction` of touching (the layout of `pair_contacts`), normals from
/// the collider to the shape; -1 when the collider is gone, the shape is refused or `prediction` is not 0 or more.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn collider_shape_contacts(collider: u32, kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, prediction: f32) -> i32 {
    let Some((shape, pose)) = shape_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw) else { return -1 };
    if !collider_alive(collider) || !(prediction >= 0.0 && prediction < f32::INFINITY) || world().solid(shape, pose, &mut BoxData::new()).is_none() {
        return -1;
    }
    let mut count = 0usize;
    world().shape_contacts(collider as usize, shape, pose, prediction, &mut |m| {
        write_manifold(count, m, u32::MAX, u32::MAX);
        count += 1;
    });
    count as i32
}

/// A collider cast as it is (its shape, its pose) along a direction against another collider: 1 with the hit in the buffer
/// (see `query_shape_cast`), 0 for none, -1 for a direction that is not finite and nonzero or a collider that is gone.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn collider_cast_collider(moving: u32, target: u32, dx: f32, dy: f32, dz: f32, max: f32, target_distance: f32, options: u32) -> i32 {
    let Some((_, dir, _)) = ray_args(0.0, 0.0, 0.0, dx, dy, dz, 0, u32::MAX, crate::world::NONE, crate::world::NONE) else { return -1 };
    if !collider_alive(moving) || !collider_alive(target) || max.is_nan() || !(target_distance >= 0.0 && target_distance < f32::INFINITY) {
        return -1;
    }
    let o = CastOptions { max, target: target_distance, stop: options & 1 != 0, geometry: options & 2 != 0 };
    match world().cast_collider_collider(moving as usize, target as usize, dir, &o) {
        Some(hit) => {
            write_cast(0, target, hit);
            1
        }
        None => 0,
    }
}

/// Whether a collider row is alive and in the world.
fn collider_alive(c: u32) -> bool {
    let w = world();
    c < w.header().collider_rows && w.uu(COLLIDER_STATE, c as usize) & REMOVED == 0 && w.uu(COLLIDER_STATE, c as usize) & (IN_BROAD | PENDING) != 0
}

/// The tight box of a collider whose body stood at (x, y, z) turned by the unit quaternion (qx, qy, qz, qw), into the query
/// buffer as `collider_aabb` writes it. 0 when the collider is gone.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn collider_aabb_at(collider: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> u32 {
    if !collider_alive(collider) {
        return 0;
    }
    let (low, high) = world().collider_box_at(collider as usize, crate::math::v3(x, y, z), crate::math::Q { x: qx, y: qy, z: qz, w: qw });
    write_words(0, &[low.x.to_bits(), low.y.to_bits(), low.z.to_bits(), high.x.to_bits(), high.y.to_bits(), high.z.to_bits()]);
    1
}

/// The tight box of a collider into the query buffer, six words: low x y z, high x y z. 0 when the collider is gone.
#[unsafe(no_mangle)]
pub extern "C" fn collider_aabb(collider: u32) -> u32 {
    if !collider_alive(collider) {
        return 0;
    }
    let (low, high) = world().collider_box(collider as usize);
    write_words(0, &[low.x.to_bits(), low.y.to_bits(), low.z.to_bits(), high.x.to_bits(), high.y.to_bits(), high.z.to_bits()]);
    1
}

/// Every collider whose tight box meets the box from `(lx, ly, lz)` to `(hx, hy, hz)`, in row order, one word each (paged
/// by 2048); -1 for a box that is not finite or is inside out.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn query_aabb(lx: f32, ly: f32, lz: f32, hx: f32, hy: f32, hz: f32, flags: u32, groups: u32, collider: u32, body: u32, skip: u32) -> i32 {
    let ok = [lx, ly, lz, hx, hy, hz].iter().all(|v| v.is_finite()) && lx <= hx && ly <= hy && lz <= hz;
    if !ok {
        return -1;
    }
    let w = world();
    let mut count = 0usize;
    w.each_queried(&Filter { flags, groups, collider, body }, &mut |c| {
        let (low, high) = w.collider_box(c);
        if low.x <= hx && lx <= high.x && low.y <= hy && ly <= high.y && low.z <= hz && lz <= high.z {
            if count >= skip as usize && count - (skip as usize) < 8 * QUERY_HITS {
                write_words(count - skip as usize, &[c as u32]);
            }
            count += 1;
        }
        true
    });
    count as i32
}

/// 1 when two colliders overlap now, 0 when not, -1 when either is gone.
#[unsafe(no_mangle)]
pub extern "C" fn pair_intersects(a: u32, b: u32) -> i32 {
    if !collider_alive(a) || !collider_alive(b) {
        return -1;
    }
    world().pair_intersects(a as usize, b as usize) as i32
}

/// Manifolds of two colliders within `prediction` of touching, into the query buffer, 38 words each: the normal from a to
/// b (3), the point count (1), then four points of on a (3), on b (3), separation, id, then the sub-shape of a and of b (a
/// compound's child index or a mesh's triangle or cell, 0xffffffff for none). The count of all manifolds comes
/// back, 53 at most are kept; -1 when either collider is gone or `prediction` is not 0 or more.
#[unsafe(no_mangle)]
pub extern "C" fn pair_contacts(a: u32, b: u32, prediction: f32) -> i32 {
    if !collider_alive(a) || !collider_alive(b) || !(prediction >= 0.0 && prediction < f32::INFINITY) {
        return -1;
    }
    let mut count = 0usize;
    world().pair_contacts(a as usize, b as usize, prediction, &mut |m, sub_a, sub_b| {
        write_manifold(count, m, sub_a, sub_b);
        count += 1;
    });
    count as i32
}

/// The distance between two colliders and the nearest point on each into the query buffer, seven words: distance, on a (3),
/// on b (3). 1; 0 when no distance can be read (a half space against a mesh); -1 when either collider is gone.
#[unsafe(no_mangle)]
pub extern "C" fn pair_distance(a: u32, b: u32) -> i32 {
    if !collider_alive(a) || !collider_alive(b) {
        return -1;
    }
    match world().pair_distance(a as usize, b as usize) {
        Some((d, on_a, on_b)) => {
            write_words(0, &[d.to_bits(), on_a.x.to_bits(), on_a.y.to_bits(), on_a.z.to_bits(), on_b.x.to_bits(), on_b.y.to_bits(), on_b.z.to_bits()]);
            1
        }
        None => 0,
    }
}

/// A ray against one collider (see `query_ray`): 1 with the hit in the buffer, 0 for a miss, -1 for a zero or not finite ray
/// or a collider that is gone.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn collider_ray(collider: u32, ox: f64, oy: f64, oz: f64, dx: f32, dy: f32, dz: f32, max: f32, solid: u32) -> i32 {
    // The origin comes in doubles (scene minus the world's zero): a triangle mesh is met from it in doubles
    // (`World::ray_collider_at`), so a collider far from the world's zero is not missed by rounding the origin to f32.
    if !(ox.is_finite() && oy.is_finite() && oz.is_finite() && (ox as f32).is_finite() && (oy as f32).is_finite() && (oz as f32).is_finite()) {
        return -1;
    }
    let Some((origin, dir, _)) = ray_args(ox as f32, oy as f32, oz as f32, dx, dy, dz, 0, u32::MAX, crate::world::NONE, crate::world::NONE) else { return -1 };
    if !collider_alive(collider) {
        return -1;
    }
    match world().ray_collider_at(collider as usize, [ox, oy, oz], dir, max, solid != 0) {
        Some(hit) => {
            write_hit(0, collider, hit, origin, dir);
            1
        }
        None => 0,
    }
}

/// The nearest point of one collider to a point (see `query_project_point`): 1, 0 when nothing can be projected, -1 for a
/// point that is not finite or a collider that is gone.
#[unsafe(no_mangle)]
pub extern "C" fn collider_project(collider: u32, x: f32, y: f32, z: f32, solid: u32) -> i32 {
    if !(x.is_finite() && y.is_finite() && z.is_finite()) || !collider_alive(collider) {
        return -1;
    }
    match world().project_collider(collider as usize, v3(x, y, z), solid != 0) {
        Some(hit) => {
            write_projection(0, collider, hit, v3(x, y, z), solid != 0);
            1
        }
        None => 0,
    }
}

/// A shape cast against one collider (see `query_shape_cast`): 1 with the hit in the buffer, 0 for none, -1 as
/// `query_shape_cast` refuses or the collider is gone.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn collider_shape_cast(
    collider: u32, kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32, dx: f32, dy: f32, dz: f32, max: f32, target: f32, options: u32,
) -> i32 {
    let Some((shape, pose, dir, o, _)) = cast_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw, dx, dy, dz, max, target, options, 0, u32::MAX, crate::world::NONE, crate::world::NONE) else { return -1 };
    if !collider_alive(collider) {
        return -1;
    }
    match world().cast_collider(collider as usize, shape, pose, dir, &o) {
        Some(hit) => {
            write_cast(0, collider, hit);
            1
        }
        None => 0,
    }
}

/// Whether a shape at a pose overlaps one collider: 1, 0, or -1 as `query_shape_all` refuses or the collider is gone.
#[allow(clippy::too_many_arguments)]
#[unsafe(no_mangle)]
pub extern "C" fn collider_overlaps(collider: u32, kind: u32, a: f32, b: f32, c: f32, hull: u32, x: f32, y: f32, z: f32, qx: f32, qy: f32, qz: f32, qw: f32) -> i32 {
    let Some((shape, pose)) = shape_args(kind, a, b, c, hull, x, y, z, qx, qy, qz, qw) else { return -1 };
    if !collider_alive(collider) || !world().query_valid(shape, pose) {
        return -1;
    }
    world().overlaps(collider as usize, shape, pose) as i32
}
