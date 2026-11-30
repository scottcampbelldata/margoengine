// One world: a header followed by the columns, all inside one block addressed by offset, so a snapshot is one copy.
use crate::layout::*;
use crate::memory::Arena;

/// Written first in every world; a restore refuses bytes that do not begin with it. It counts the columns, so a snapshot
/// from a build with another layout is refused too.
pub const MAGIC: u32 = 0x4D50_4B00 + COLUMNS as u32;
/// End of a chain of rows.
pub const NONE: u32 = u32::MAX;
/// The walks a substep makes of its window's trees (`mb_roots`): hold, spring, place and project (`integrate.rs`
/// `run_substep`), each taking one multibody stamp.
pub const MB_WALKS: u32 = 4;
/// The kinetic energy per unit of mass of a body sliding at 0.02 m/s: v^2 / 2.
const SLEEP_ENERGY_DEFAULT: f32 = 2e-4;

/// Scalars of the world. Lives at the start of the block, so a snapshot carries it.
#[repr(C)]
pub struct Header {
    pub magic: u32,
    pub bytes: u32,
    pub capacity: [u32; ROW_CLASSES],
    pub offsets: [u32; COLUMNS],
    /// Body rows handed out so far, and the first freed one to hand out again.
    pub rows: u32,
    pub free_body: u32,
    /// The same for colliders.
    pub collider_rows: u32,
    pub free_collider: u32,
    /// Steps taken, and how many substeps split each.
    pub steps: u32,
    pub substeps: u32,
    pub gravity: [f32; 3],
    /// Endpoints in each sorted list.
    pub endpoints: u32,
    /// The head of the chain of colliders the next step must look at.
    pub pending: u32,
    /// Pairs alive; rows handed out so far; the first freed one to hand out again.
    pub pairs: u32,
    pub pair_rows: u32,
    pub free_pair: u32,
    /// Set when memory could not hold a new pair.
    pub failed: u32,
    /// Bodies on the awake list, pairs on the active list, islands awake after the last step.
    pub awake: u32,
    pub active_pairs: u32,
    pub islands: u32,
    /// A body sleeps under this kinetic energy per unit of mass, in J/kg, held for this many seconds.
    pub sleep_energy: f32,
    pub sleep_time: f32,
    /// How far apart two shapes may be and still have contacts made, in metres: the margin of every fat box and the base of
    /// every contact limit (Rapier's `predictionDistance`). Default `broad::MARGIN`.
    pub prediction: f32,
    /// Set when the prediction changed: the next broad phase fits every box again.
    pub refit: u32,
    /// Rows of hulls, vertices, half-edges and faces handed out so far.
    pub hull_rows: [u32; 4],
    /// The substep the carried impulses were made for, zero before the first step.
    pub contact_substep: f32,
    /// Contact stiffness: the soft constraint's frequency in hertz and its damping ratio. How fast a depth may be pushed out,
    /// in m/s, and the depth left alone, in metres.
    pub contact_hertz: f32,
    pub contact_damping: f32,
    pub contact_max_push: f32,
    pub contact_slop: f32,
    /// Biased passes in a substep.
    pub iterations: u32,
    /// Pairs the solver works on in this step, and points struck in this substep.
    pub solving: u32,
    pub impacts: u32,
    /// This substep's length over the last step's, for impulses carried across a change of step.
    pub substep_ratio: f32,
    /// Joint rows handed out so far; the first freed one to hand out again; joints the solver works on in this step.
    pub joint_rows: u32,
    pub free_joint: u32,
    pub joint_solving: u32,
    /// Joint stiffness: the share of a joint's error a biased pass closes when the solve is exact, when it is only a pass of
    /// Gauss-Seidel among other joints, and how fast it may close it, in units a second.
    pub joint_share: f32,
    pub joint_loose_share: f32,
    pub joint_max_push: f32,
    /// The row of the body that left the range a step can work in, or NONE. No step runs after it.
    pub lost: u32,
    /// Events listed since whoever reads them last cleared them.
    pub events: u32,
    /// Not zero: the narrow phase asks the contact filter about each pair.
    pub filtering: u32,
    /// The most extra passes an island of this step asks for: each substep runs `iterations` plus this many passes.
    pub extra_passes: u32,
    /// Rows of meshes, vertices, triangles, tree nodes and voxel words handed out so far.
    pub mesh_rows: [u32; 5],
    /// Parts that lost their points in this narrow phase, which then frees them.
    pub stale_parts: u32,
    /// The share of each carried contact impulse kept at the start of a substep.
    pub warm_start: f32,
    /// Visits of the multibody pass, so a tree is taken once a visit.
    pub mb_calls: u32,
    /// Counts every change of layout, so JS knows to bind its views again. It says where the words lie, as the offsets do, so it
    /// is no state (`state_ranges`): a snapshot taken before a step grew the world, put back after, leaves it as it is, where
    /// writing the old count back made the replay's hash differ from the run's with every body to the bit.
    pub layout: u32,
    /// How many continuous-collision passes a step may make: 0 leaves every body's CCD off for the world, any other number
    /// lets the one pass a step takes run (it resolves a body's whole sweep, so more passes would find nothing more).
    pub ccd_substeps: u32,
    /// The share of each joint impulse carried from one step to the next (1 keeps all).
    pub joint_warm_start: f32,
    /// One cap on every dynamic body's linear speed, 0 for none.
    pub max_linear_speed: f32,
    /// A contact stiffness of its own for contacts with a body that does not move: frequency and damping ratio, a zero frequency
    /// meaning the same as every other contact.
    pub static_hertz: f32,
    pub static_damping: f32,
    /// Coupling slots handed out so far (src/couplings.rs).
    pub coupling_rows: u32,
    /// Words of PATH_WORD handed out so far, ranges abandoned by a growing path included until the next compaction.
    pub path_used: u32,
    /// Whether friction is solved in the pushing passes too (1, the default) or only in the relaxing ones (0), Rapier's
    /// `friction_in_bias_pass`.
    pub friction_in_bias: u32,
    /// How many relaxing passes a substep makes, or NONE for as many as the pushing passes (Rapier's
    /// `num_internal_stabilization_iterations`).
    pub stabilization: u32,
    /// The friction model: 0 a Coulomb cone at each point, 1 one constraint for the manifold and a twist about its normal.
    pub friction_model: u32,
    /// The least time, in seconds, a continuous-collision advance is worth (Rapier's `min_ccd_dt`), how close a sweep brings a
    /// piece before it stops, in metres, and the most advances a pair of pieces takes.
    pub ccd_min_dt: f32,
    pub ccd_touch: f32,
    pub ccd_advances: u32,
    /// The length of the step being taken, for the parts of it that count in seconds.
    pub step_dt: f32,
    /// Not zero: a body whose numbers leave the range is taken out of the world (QUARANTINED) and the world steps on, in place of
    /// stopping (Rapier's quarantine). How many bodies have been taken out so far.
    pub quarantine: u32,
    pub quarantined: u32,
    /// How far the poses of a pair may drift from where its manifold was found before the manifold is found again, in metres; 0
    /// finds it every step (Rapier's `contact_recycling` and `contact_recycle_distance`).
    pub recycle: f32,
    /// The cosine two parts' contact normals must have to be one plane for contact clustering, 0 for none (Rapier's `contact_clustering`).
    pub cluster: f32,
    /// The broad phase: 0 sweep and prune, 1 the dynamic tree of fat boxes (src/tree.rs); how a batch of new colliders is built into
    /// the tree (0 one at a time, 1 binned surface area heuristic, 2 Morton order and locally ordered clustering); whether the tree
    /// rotates nodes as boxes move (1) or leaves its shape to insertion (0); whether a collider's margin is a share of its size.
    pub broad_kind: u32,
    pub tree_build: u32,
    pub tree_optimize: u32,
    pub adaptive_margin: u32,
    /// The tree's root, the first free node and the nodes handed out so far.
    pub tree_root: u32,
    pub tree_free: u32,
    pub tree_used: u32,
    /// Not zero: a manifold's normal rows are solved exactly in one block (batch.rs, `block_lanes`) in place of by sweeps.
    pub block_solver: u32,
    /// Not zero (the default): each island steps at its own level of substeps, 2^k times the world's (tilt.rs, `island_level`);
    /// zero holds every island at the world's substeps.
    pub adaptive_substeps: u32,
    /// Where the world's zero lies in the scene, in metres: the sum of every `shift_origin` (origin.rs), three f64 kept as six words,
    /// each low then high as `LOCK_SUM` is. State, so the hash, a snapshot and its restore carry it.
    pub origin: [u32; 6],
}

const HEADER_BYTES: u32 = ((core::mem::size_of::<Header>() + 15) & !15) as u32;

/// The part of the step's lists a solve works on: all of them, or one island's runs. `bodies` is a column of body rows (`AWAKE`
/// or `ISLAND_BODIES`) with the range of it; `kin`, when set, is the stage of the substep the kinematic bodies' poses are read at
/// (`World::pose_center` and the others), which is how an island sees a platform at the pose of its own substep while the platform's
/// columns still hold the pose the step began at. Not in the arena: a solve sets it and clears it.
#[derive(Clone, Copy, Debug, Default)]
pub struct Window {
    pub bodies: (usize, usize, usize),
    pub pairs: (usize, usize),
    pub joints: (usize, usize),
    pub couplings: (usize, usize),
    pub kin: Option<u32>,
    /// The substeps this solve's step is cut into (an island's own count, `World::island_level`); 0 for the world's setting.
    pub substeps: u32,
    /// Strikes this substep has found so far (see `normal_lanes`), listed in `IMPACTS` from `pairs.0 * MANIFOLD`: each window
    /// lists its own in its own run of the column, so islands solved at once never share a list.
    pub impacts: usize,
    /// The last stamp this window's multibody walks left (`mb_roots`). A window claims its stamps from the header's count when it
    /// is set up (`claim_stamps`), one for each walk of each substep (`MB_WALKS`), so windows solved at once never share one.
    pub mb_call: u32,
    /// The substep being solved, from 0: a kinematic body on a smooth path (SMOOTH_PATH) moves at its chord over it.
    pub substep: u32,
    /// Seconds into substep `kin` the kinematic bodies' poses are read at: where a strike piece that does not end its substep
    /// has got to (strike.rs), 0 for a whole substep. A kinematic body is there at its stage's pose moved on that long at its
    /// velocity over the substep.
    pub into: f32,
    /// Set while a strike piece finds its pairs' points again: colliders are placed at their bodies' poses as the solve reads
    /// them (`World::collider_pose`), so a kinematic body is found where the piece has it.
    pub strike: bool,
    /// The length of the substep or strike piece being solved, which its points' gaps are read at (`World::cut_anchor`).
    pub h: f32,
}

pub struct World {
    pub arena: Arena,
    /// What the solve is working on now; see `Window`.
    pub window: Window,
    /// Solve a step island by island (the default) or all islands phase by phase; the same bits either way.
    pub island_major: bool,
    /// Solve four pairs of one colour side by side (the default) or every pair one at a time; the same bits either way.
    pub side_by_side: bool,
    /// The contact filter of a native build; Wasm asks its import.
    #[cfg(not(target_arch = "wasm32"))]
    pub filter: Option<fn(u32, u32) -> bool>,
    /// The contact modifier of a native build; Wasm calls its import.
    #[cfg(not(target_arch = "wasm32"))]
    pub modifier: Option<fn(&mut World, usize)>,
    /// Milliseconds the phases of the last step took (see `integrate::PHASES`). Not in the arena: a clock reading is not
    /// part of the world's state, so it never reaches a snapshot or the hash.
    pub timing: [f32; 15],
    /// The upper halves of the next wide queries' groups (`query::QUERY_WIDE`), set by `query_groups_hi`. Not in the arena: a
    /// query leaves no state in the world.
    pub query_groups_hi: u32,
    /// The motion of the next turning shape cast, set by `query_motion`.
    pub query_motion: [f32; 9],
    /// The index of the part (triangle, height field triangle or voxel cell) `each_part` last handed out. Not in the arena.
    pub part_id: core::cell::Cell<u32>,
    /// Spans of paths sampled by the nearest-point searches so far (a work count for the tests; not part of the world's state).
    pub path_samples: core::cell::Cell<u64>,
    /// Nearest-point searches of paths so far, the other half of that count.
    pub path_searches: core::cell::Cell<u64>,
    /// Pairs the narrow phase worked out in full, and pairs that kept their manifold by recycling, so far (work counts; not part of the world's state).
    pub narrow_found: core::cell::Cell<u64>,
    pub narrow_recycled: core::cell::Cell<u64>,
}

impl World {
    /// A world with room for `bodies` and `colliders`, or None when memory cannot hold it.
    pub fn new(bodies: u32, colliders: u32) -> Option<Self> {
        if !(1..=MAX_BODIES).contains(&bodies) || !(1..=MAX_COLLIDERS).contains(&colliders) {
            return None;
        }
        let mut arena = Arena::new();
        let capacity = capacities(bodies, colliders, colliders.max(16), [0; 4], 0, [0; 5], 0, 0, 0);
        let (offsets, bytes) = offsets(HEADER_BYTES, &capacity)?;
        if !arena.ensure(bytes as usize) {
            return None;
        }
        let world = Self {
            arena,
            #[cfg(not(target_arch = "wasm32"))]
            filter: None,
            #[cfg(not(target_arch = "wasm32"))]
            modifier: None,
            timing: [0.0; 15],
            window: Window::default(),
            island_major: true,
            side_by_side: true,
            query_groups_hi: 0,
            query_motion: [0.0; 9],
            part_id: core::cell::Cell::new(u32::MAX),
            path_samples: core::cell::Cell::new(0),
            path_searches: core::cell::Cell::new(0),
            narrow_found: core::cell::Cell::new(0),
            narrow_recycled: core::cell::Cell::new(0),
        };
        unsafe {
            core::ptr::write_bytes(world.arena.base, 0, bytes as usize);
            world.header_ptr().write(Header {
                magic: MAGIC,
                bytes,
                capacity,
                offsets,
                rows: 0,
                free_body: NONE,
                collider_rows: 0,
                free_collider: NONE,
                steps: 0,
                substeps: 8,
                gravity: [0.0, -9.81, 0.0],
                layout: 0,
                endpoints: 0,
                pending: NONE,
                pairs: 0,
                pair_rows: 0,
                free_pair: NONE,
                failed: 0,
                awake: 0,
                active_pairs: 0,
                islands: 0,
                sleep_energy: SLEEP_ENERGY_DEFAULT,
                sleep_time: 0.5,
                prediction: crate::broad::MARGIN,
                refit: 0,
                hull_rows: [0; 4],
                contact_substep: 0.0,
                contact_hertz: 120.0,
                contact_damping: 10.0,
                contact_max_push: 3.0,
                contact_slop: 0.0002,
                iterations: 2,
                solving: 0,
                impacts: 0,
                substep_ratio: 1.0,
                joint_rows: 0,
                free_joint: NONE,
                joint_solving: 0,
                joint_share: 1.0,
                joint_loose_share: 0.2,
                joint_max_push: 3.0,
                lost: NONE,
                events: 0,
                filtering: 0,
                extra_passes: 0,
                mesh_rows: [0; 5],
                stale_parts: 0,
                warm_start: 1.0,
                mb_calls: 0,
                ccd_substeps: 1,
                joint_warm_start: 1.0,
                max_linear_speed: 0.0,
                static_hertz: 0.0,
                static_damping: 0.0,
                coupling_rows: 0,
                path_used: 0,
                friction_in_bias: 1,
                stabilization: NONE,
                friction_model: 0,
                ccd_min_dt: 0.0,
                ccd_touch: 1e-3,
                ccd_advances: 64,
                step_dt: 0.0,
                quarantine: 0,
                quarantined: 0,
                recycle: 0.0,
                cluster: 0.0,
                broad_kind: 0,
                tree_build: 0,
                tree_optimize: 0,
                adaptive_margin: 0,
                tree_root: NONE,
                tree_free: NONE,
                tree_used: 0,
                block_solver: 1,
                adaptive_substeps: 1,
                origin: [0; 6],
            });
        }
        Some(world)
    }

    #[inline(always)]
    fn header_ptr(&self) -> *mut Header {
        self.arena.base.cast()
    }
    #[inline(always)]
    pub fn header(&self) -> &Header {
        unsafe { &*self.header_ptr() }
    }
    #[inline(always)]
    pub fn header_mut(&mut self) -> &mut Header {
        unsafe { &mut *self.header_ptr() }
    }
    /// In test builds, every row access proves it is inside its column.
    #[inline(always)]
    pub fn in_rows(&self, column: usize, at: usize) {
        debug_assert!(at < self.header().capacity[COLUMN_ROWS[column] as usize] as usize, "row {at} of column {column}");
    }
    /// Start of a column of floats.
    #[inline(always)]
    pub fn f(&self, column: usize) -> *mut f32 {
        unsafe { self.arena.base.add(self.header().offsets[column] as usize).cast() }
    }
    /// Start of a column of unsigned integers.
    #[inline(always)]
    pub fn u(&self, column: usize) -> *mut u32 {
        unsafe { self.arena.base.add(self.header().offsets[column] as usize).cast() }
    }

    /// Grows to at least these rows. Rows keep their index and every value, and no later step can depend on capacity:
    /// nothing iterates over a whole column.
    pub fn reserve(&mut self, bodies: u32, colliders: u32) -> bool {
        let old = self.header().capacity;
        if bodies > MAX_BODIES || colliders > MAX_COLLIDERS {
            return false;
        }
        self.grow(capacities(bodies.max(old[0]), colliders.max(old[1]), old[3], hull_capacity(&old), old[11], mesh_capacity(&old), old[19], old[20], old[22]))
    }

    /// Moves every column up to its place in the larger layout, last column first, so nothing is overwritten before it
    /// moves and no second copy of the world is needed. Offsets stay relative to the base; JS binds its views again.
    pub fn grow(&mut self, capacity: [u32; ROW_CLASSES]) -> bool {
        let old_capacity = self.header().capacity;
        if capacity == old_capacity {
            return true;
        }
        let Some((new_offsets, bytes)) = offsets(HEADER_BYTES, &capacity) else { return false };
        if !self.arena.ensure(bytes as usize) {
            return false;
        }
        let base = self.arena.base;
        let old_offsets = self.header().offsets;
        for column in (0..COLUMNS).rev() {
            let class = COLUMN_ROWS[column] as usize;
            let (rows, new_rows) = (old_capacity[class] as usize, padded(capacity[class]) as usize);
            unsafe {
                let to = base.add(new_offsets[column] as usize);
                core::ptr::copy(base.add(old_offsets[column] as usize), to, rows * 4);
                core::ptr::write_bytes(to.add(rows * 4), 0, (new_rows - rows) * 4);
            }
        }
        let header = self.header_mut();
        header.bytes = bytes;
        header.capacity = capacity;
        header.offsets = new_offsets;
        header.layout = header.layout.wrapping_add(1);
        true
    }

    /// Zeroes one row of every column of a class but `keep`, which counts reuse.
    pub fn clear_row(&mut self, class: Rows, at: usize, keep: usize) {
        for column in 0..COLUMNS {
            if COLUMN_ROWS[column] as usize == class as usize && column != keep {
                unsafe { *self.u(column).add(at) = 0 };
            }
        }
    }

    /// Hands out a row: the last one freed, else the next new one. None when the rows are used up, so the caller reserves
    /// more and asks again. Freed rows come back last in, first out, a pure function of the calls made, so replays match.
    pub fn add_body(&mut self, kind: u32) -> Option<u32> {
        let header = self.header();
        let (free, rows, capacity) = (header.free_body, header.rows, header.capacity[0]);
        let row = if free != NONE {
            self.header_mut().free_body = unsafe { *self.u(NEXT_FREE).add(free as usize) };
            free
        } else if rows < capacity {
            self.header_mut().rows = rows + 1;
            rows
        } else {
            return None;
        };
        let at = row as usize;
        self.clear_row(Rows::Body, at, GENERATION);
        unsafe {
            for column in [ROTATION_W, PREVIOUS_ROTATION_W, INERTIA_FRAME_W, TARGET_ROTATION_W, OWN_FRAME_W, GRAVITY_SCALE] {
                *self.f(column).add(at) = 1.0;
            }
            *self.u(FLAGS).add(at) = ALIVE | CAN_SLEEP | (kind & KIND);
            *self.u(FIRST_COLLIDER).add(at) = NONE;
            *self.u(FIRST_JOINT).add(at) = NONE;
            *self.u(AWAKE_SLOT).add(at) = NONE;
            *self.u(ISLAND_NEXT).add(at) = NONE;
            // No island holds a new body until the next island build names it; a zeroed row would read as island 0.
            *self.u(ISLAND_ID).add(at) = NONE;
        }
        if kind & KIND != FIXED {
            self.list_awake(row);
        }
        Some(row)
    }

    /// True when `body` is a live row.
    #[inline(always)]
    pub fn body_alive(&self, body: u32) -> bool {
        body < self.header().rows && unsafe { *self.u(FLAGS).add(body as usize) } & ALIVE != 0
    }

    /// Frees a body and its colliders; false when the row is not alive.
    pub fn remove_body(&mut self, body: u32) -> bool {
        if !self.body_alive(body) {
            return false;
        }
        // Its neighbours may have rested on it.
        self.wake(body);
        self.remove_joints_of(body);
        let at = body as usize;
        if unsafe { *self.u(AWAKE_SLOT).add(at) } != NONE {
            self.unlist_awake(body);
        }
        let mut collider = unsafe { *self.u(FIRST_COLLIDER).add(at) };
        while collider != NONE {
            let next = unsafe { *self.u(COLLIDER_NEXT).add(collider as usize) };
            self.retire_collider(collider);
            collider = next;
        }
        unsafe {
            *self.u(FLAGS).add(at) = 0;
            *self.u(FIRST_COLLIDER).add(at) = NONE;
            *self.u(GENERATION).add(at) += 1;
            *self.u(NEXT_FREE).add(at) = self.header().free_body;
        }
        self.header_mut().free_body = body;
        true
    }

    /// A collider leaves its body now; the next step drops it from the broad phase and frees its row, so removing many
    /// costs one pass over the lists.
    fn retire_collider(&mut self, collider: u32) {
        let at = collider as usize;
        // What it touched ends with a stop marked as a removal, and what it held up or pushed wakes, while its pairs still name
        // its body. Its pairs keep their contacts until the next step drops them with the collider.
        self.remove_touches(collider);
        // A compound's children go with it: rows off the broad phase, so the next step only frees them.
        if unsafe { *self.u(COLLIDER_SHAPE).add(at) } == SHAPE_COMPOUND {
            let mut child = unsafe { *self.u(COLLIDER_HULL).add(at) };
            unsafe { *self.u(COLLIDER_HULL).add(at) = NONE };
            while child != NONE {
                let next = unsafe { *self.u(COLLIDER_NEXT).add(child as usize) };
                unsafe {
                    *self.u(COLLIDER_BODY).add(child as usize) = NONE;
                    *self.u(COLLIDER_GENERATION).add(child as usize) += 1;
                    *self.u(COLLIDER_STATE).add(child as usize) |= REMOVED;
                }
                self.mark_pending(child);
                child = next;
            }
        }
        unsafe {
            *self.u(COLLIDER_BODY).add(at) = NONE;
            *self.u(COLLIDER_GENERATION).add(at) += 1;
            *self.u(COLLIDER_STATE).add(at) |= REMOVED;
        }
        self.mark_pending(collider);
    }

    /// Puts a collider on the chain the next step looks at, once.
    pub fn mark_pending(&mut self, collider: u32) {
        let at = collider as usize;
        unsafe {
            let state = self.u(COLLIDER_STATE).add(at);
            if *state & PENDING == 0 {
                *state |= PENDING;
                *self.u(COLLIDER_PENDING).add(at) = self.header().pending;
                self.header_mut().pending = collider;
            }
        }
    }

    /// Says a body's pose was written by hand: a sleeping body wakes and a fixed body's box is looked at again.
    pub fn touch_body(&mut self, body: u32) {
        if !self.body_alive(body) {
            return;
        }
        self.wake(body);
        self.mark_moved(body);
    }

    /// Puts a body's colliders on the chain the next step looks at.
    pub fn mark_moved(&mut self, body: u32) {
        let mut collider = unsafe { *self.u(FIRST_COLLIDER).add(body as usize) };
        while collider != NONE {
            self.mark_pending(collider);
            collider = unsafe { *self.u(COLLIDER_NEXT).add(collider as usize) };
        }
    }

    /// Adds a collider to a live body and recomputes its mass. None when the rows are used up or the body is not alive.
    /// A density of zero adds no mass.
    pub fn add_collider(&mut self, body: u32, shape: u32, size: [f32; 3], position: [f32; 3], rotation: [f32; 4], density: f32) -> Option<u32> {
        if !self.body_alive(body) {
            return None;
        }
        self.wake(body);
        let row = self.take_collider_row()?;
        let at = row as usize;
        self.clear_row(Rows::Collider, at, COLLIDER_GENERATION);
        unsafe {
            *self.u(COLLIDER_BODY).add(at) = body;
            *self.u(COLLIDER_SHAPE).add(at) = shape;
            for k in 0..3 {
                *self.f(COLLIDER_A + k).add(at) = size[k];
                *self.f(COLLIDER_X + k).add(at) = position[k];
            }
            if shape == SHAPE_HULL || shape == SHAPE_TRIMESH {
                *self.u(COLLIDER_HULL).add(at) = size[0] as u32;
                *self.f(COLLIDER_A).add(at) = 0.0;
            } else if shape == SHAPE_COMPOUND {
                // Empty until add_compound_part gives it children.
                *self.u(COLLIDER_HULL).add(at) = NONE;
                for k in 0..3 {
                    *self.f(COLLIDER_A + k).add(at) = 0.0;
                }
            }
            for k in 0..4 {
                *self.f(COLLIDER_ROTATION_X + k).add(at) = rotation[k];
            }
            *self.f(COLLIDER_DENSITY).add(at) = density;
            *self.f(COLLIDER_FRICTION).add(at) = 0.5;
            *self.f(COLLIDER_RESTITUTION).add(at) = 0.0;
            *self.u(COLLIDER_COMBINE).add(at) = 0;
            *self.u(COLLIDER_GROUPS).add(at) = u32::MAX;
            *self.u(COLLIDER_SOLVER_GROUPS).add(at) = u32::MAX;
            *self.u(COLLIDER_GROUPS_HI).add(at) = 0;
            *self.u(COLLIDER_SOLVER_GROUPS_HI).add(at) = 0;
            *self.u(COLLIDER_PAIRS).add(at) = NONE;
            *self.u(COLLIDER_LEAF).add(at) = NONE;
            // At the end of the body's chain, so colliders add up in the order they were given.
            *self.u(COLLIDER_NEXT).add(at) = NONE;
            let first = self.u(FIRST_COLLIDER).add(body as usize);
            if *first == NONE {
                *first = row;
            } else {
                let mut last = *first;
                while *self.u(COLLIDER_NEXT).add(last as usize) != NONE {
                    last = *self.u(COLLIDER_NEXT).add(last as usize);
                }
                *self.u(COLLIDER_NEXT).add(last as usize) = row;
            }
        }
        self.mark_pending(row);
        self.update_mass(body);
        Some(row)
    }

    /// Gives a live collider another shape: a size for a ball, box, capsule, cylinder, cone or half space, or a hull or mesh
    /// row in `size[0]`. The border goes, what it touched ends and the body's mass is worked out again. False for a collider
    /// that is gone or is, or would become, a compound, or a shape the kernel does not hold.
    pub fn set_collider_shape(&mut self, collider: u32, shape: u32, size: [f32; 3]) -> bool {
        let at = collider as usize;
        let held = matches!(shape, SHAPE_BALL | SHAPE_BOX | SHAPE_CAPSULE | SHAPE_HULL | SHAPE_TRIMESH | SHAPE_CYLINDER | SHAPE_CONE | SHAPE_HALFSPACE);
        if collider >= self.header().collider_rows
            || self.uu(COLLIDER_STATE, at) & REMOVED != 0
            || self.uu(COLLIDER_STATE, at) & (IN_BROAD | PENDING) == 0
            || self.uu(COLLIDER_SHAPE, at) == SHAPE_COMPOUND
            || !held
            || !size.iter().all(|v| v.is_finite())
        {
            return false;
        }
        self.end_touches(collider);
        self.set_u(COLLIDER_SHAPE, at, shape);
        self.set_s(COLLIDER_BORDER, at, 0.0);
        if shape == SHAPE_HULL || shape == SHAPE_TRIMESH {
            self.set_u(COLLIDER_HULL, at, size[0] as u32);
            self.set_s(COLLIDER_A, at, 0.0);
            self.set_s(COLLIDER_B, at, 0.0);
            self.set_s(COLLIDER_C, at, 0.0);
        } else {
            self.set_s(COLLIDER_A, at, size[0]);
            self.set_s(COLLIDER_B, at, size[1]);
            self.set_s(COLLIDER_C, at, size[2]);
        }
        self.mark_pending(collider);
        self.update_mass(self.uu(COLLIDER_BODY, at));
        self.wake(self.uu(COLLIDER_BODY, at));
        true
    }

    /// Moves a live collider in its body's frame (see `api::collider_set_pose`). False for a collider that is gone, a turn
    /// that is not a unit quaternion or numbers that are not finite.
    pub fn set_collider_pose(&mut self, collider: u32, position: [f32; 3], rotation: [f32; 4]) -> bool {
        let at = collider as usize;
        let length = rotation.iter().map(|v| v * v).sum::<f32>();
        if collider >= self.header().collider_rows
            || self.uu(COLLIDER_STATE, at) & REMOVED != 0
            || self.uu(COLLIDER_STATE, at) & (IN_BROAD | PENDING) == 0
            || !position.iter().chain(rotation.iter()).all(|v| v.is_finite())
            || !(0.99..=1.01).contains(&length)
        {
            return false;
        }
        for k in 0..3 {
            self.set_s(COLLIDER_X + k, at, position[k]);
        }
        for k in 0..4 {
            self.set_s(COLLIDER_ROTATION_X + k, at, rotation[k]);
        }
        self.mark_pending(collider);
        self.update_mass(self.uu(COLLIDER_BODY, at));
        self.wake(self.uu(COLLIDER_BODY, at));
        true
    }

    /// Moves a live collider to another live body, at `position` and `rotation` in that body's frame: what it touched ends, both
    /// bodies' masses are worked out again and both wake. A compound takes its children with it. False for a collider or body that is
    /// gone, a compound's child, a turn that is not a unit quaternion or numbers that are not finite.
    pub fn move_collider(&mut self, collider: u32, body: u32, position: [f32; 3], rotation: [f32; 4]) -> bool {
        let at = collider as usize;
        let length = rotation.iter().map(|v| v * v).sum::<f32>();
        if collider >= self.header().collider_rows
            || self.uu(COLLIDER_STATE, at) & REMOVED != 0
            || self.uu(COLLIDER_STATE, at) & (IN_BROAD | PENDING) == 0
            || self.uu(COLLIDER_BODY, at) == NONE
            || !self.body_alive(body)
            || !position.iter().chain(rotation.iter()).all(|v| v.is_finite())
            || !(0.99..=1.01).contains(&length)
        {
            return false;
        }
        let old = self.uu(COLLIDER_BODY, at);
        if old == body {
            return self.set_collider_pose(collider, position, rotation);
        }
        // A compound's child is a row on the compound's chain, not on a body's: only the compound itself moves.
        let mut first = self.uu(FIRST_COLLIDER, old as usize);
        let mut on_chain = false;
        let mut previous = NONE;
        while first != NONE {
            if first == collider {
                on_chain = true;
                break;
            }
            previous = first;
            first = self.uu(COLLIDER_NEXT, first as usize);
        }
        if !on_chain {
            return false;
        }
        self.end_touches(collider);
        let next = self.uu(COLLIDER_NEXT, at);
        if previous == NONE {
            self.set_u(FIRST_COLLIDER, old as usize, next);
        } else {
            self.set_u(COLLIDER_NEXT, previous as usize, next);
        }
        self.set_u(COLLIDER_NEXT, at, NONE);
        let head = self.uu(FIRST_COLLIDER, body as usize);
        if head == NONE {
            self.set_u(FIRST_COLLIDER, body as usize, collider);
        } else {
            let mut last = head;
            while self.uu(COLLIDER_NEXT, last as usize) != NONE {
                last = self.uu(COLLIDER_NEXT, last as usize);
            }
            self.set_u(COLLIDER_NEXT, last as usize, collider);
        }
        self.set_u(COLLIDER_BODY, at, body);
        if self.uu(COLLIDER_SHAPE, at) == SHAPE_COMPOUND {
            let mut child = self.uu(COLLIDER_HULL, at);
            while child != NONE {
                self.set_u(COLLIDER_BODY, child as usize, body);
                child = self.uu(COLLIDER_NEXT, child as usize);
            }
        }
        for k in 0..3 {
            self.set_s(COLLIDER_X + k, at, position[k]);
        }
        for k in 0..4 {
            self.set_s(COLLIDER_ROTATION_X + k, at, rotation[k]);
        }
        self.mark_pending(collider);
        self.update_mass(old);
        self.update_mass(body);
        self.wake(old);
        self.wake(body);
        true
    }

    /// Gives a box or hull child of a compound a border (see `api::collider_set_part_border`). False when the child is not
    /// in the compound's chain or cannot have one.
    pub fn set_part_border(&mut self, compound: u32, child: u32, border: f32) -> bool {
        if compound >= self.header().collider_rows
            || self.uu(COLLIDER_SHAPE, compound as usize) != SHAPE_COMPOUND
            || !(border >= 0.0 && border < f32::INFINITY)
        {
            return false;
        }
        let mut at = self.uu(COLLIDER_HULL, compound as usize);
        while at != NONE && at != child {
            at = self.uu(COLLIDER_NEXT, at as usize);
        }
        if at == NONE || !matches!(self.uu(COLLIDER_SHAPE, at as usize), SHAPE_BOX | SHAPE_HULL) {
            return false;
        }
        self.set_s(COLLIDER_BORDER, at as usize, border);
        self.mark_pending(compound);
        self.wake(self.uu(COLLIDER_BODY, compound as usize));
        true
    }

    /// Gives a live collider mass properties of its own, or takes them off with `mass` below 0 (see `api::collider_set_mass_properties`).
    pub fn set_collider_mass_properties(&mut self, collider: u32, mass: f32, center: [f32; 3], inertia: [f32; 3], frame: [f32; 4]) -> bool {
        let at = collider as usize;
        if collider >= self.header().collider_rows
            || self.uu(COLLIDER_STATE, at) & REMOVED != 0
            || self.uu(COLLIDER_STATE, at) & (IN_BROAD | PENDING) == 0
        {
            return false;
        }
        let flags = self.uu(COLLIDER_FLAGS, at);
        if mass < 0.0 {
            self.set_u(COLLIDER_FLAGS, at, flags & !COLLIDER_OWN_SOLID);
        } else {
            let length = frame.iter().map(|v| v * v).sum::<f32>();
            let finite = center.iter().chain(inertia.iter()).chain(frame.iter()).chain([mass].iter()).all(|v| v.is_finite());
            if !finite || mass >= f32::INFINITY || inertia.iter().any(|v| *v < 0.0) || !(0.99..=1.01).contains(&length) {
                return false;
            }
            self.set_s(COLLIDER_OWN_MASS, at, mass);
            for k in 0..3 {
                self.set_s(COLLIDER_OWN_CENTER_X + k, at, center[k]);
                self.set_s(COLLIDER_OWN_INERTIA_X + k, at, inertia[k]);
            }
            for k in 0..4 {
                self.set_s(COLLIDER_OWN_FRAME_X + k, at, frame[k]);
            }
            self.set_u(COLLIDER_FLAGS, at, flags | COLLIDER_OWN_SOLID);
        }
        self.update_mass(self.uu(COLLIDER_BODY, at));
        self.wake(self.uu(COLLIDER_BODY, at));
        true
    }

    /// Sets the prediction distance (see `api::world_set_prediction`).
    pub fn set_prediction(&mut self, distance: f32) -> bool {
        if !(distance >= 0.0 && distance < 1.0e6) {
            return false;
        }
        self.header_mut().prediction = distance;
        self.header_mut().refit = 1;
        for c in 0..self.header().collider_rows {
            if self.uu(COLLIDER_STATE, c as usize) & (IN_BROAD | REMOVED) == IN_BROAD {
                self.mark_pending(c);
            }
        }
        true
    }

    /// Sets a box's or hull's border (see `api::collider_set_border`).
    pub fn set_collider_border(&mut self, collider: u32, border: f32) -> bool {
        let at = collider as usize;
        if collider >= self.header().collider_rows
            || self.uu(COLLIDER_STATE, at) & REMOVED != 0
            || self.uu(COLLIDER_STATE, at) & (IN_BROAD | PENDING) == 0
            || !(border >= 0.0 && border < f32::INFINITY)
            || !(matches!(self.uu(COLLIDER_SHAPE, at), SHAPE_BOX | SHAPE_HULL)
                || (self.uu(COLLIDER_SHAPE, at) == SHAPE_TRIMESH && self.is_one_triangle(self.uu(COLLIDER_HULL, at) as usize)))
        {
            return false;
        }
        self.set_s(COLLIDER_BORDER, at, border);
        self.mark_pending(collider);
        self.wake(self.uu(COLLIDER_BODY, at));
        true
    }

    /// A free collider row, or None when the rows are used up.
    fn take_collider_row(&mut self) -> Option<u32> {
        let header = self.header();
        let (free, rows, capacity) = (header.free_collider, header.collider_rows, header.capacity[1]);
        if free != NONE {
            self.header_mut().free_collider = unsafe { *self.u(COLLIDER_NEXT).add(free as usize) };
            Some(free)
        } else if rows < capacity {
            self.header_mut().collider_rows = rows + 1;
            Some(rows)
        } else {
            None
        }
    }

    /// Adds a convex child (ball, box, capsule, hull, cylinder or cone, sized as `add_collider` takes them) to a compound collider, placed
    /// in the compound's frame, then recomputes the body's mass. None when the rows are used up, `compound` is not a live
    /// compound, or the shape is not convex.
    pub fn add_compound_part(&mut self, compound: u32, shape: u32, size: [f32; 3], position: [f32; 3], rotation: [f32; 4]) -> Option<u32> {
        if compound >= self.header().collider_rows || !matches!(shape, SHAPE_BALL | SHAPE_BOX | SHAPE_CAPSULE | SHAPE_HULL | SHAPE_CYLINDER | SHAPE_CONE | SHAPE_TRIMESH | SHAPE_HALFSPACE) {
            return None;
        }
        let parent = compound as usize;
        let body = unsafe { *self.u(COLLIDER_BODY).add(parent) };
        if body == NONE || !self.body_alive(body) || unsafe { *self.u(COLLIDER_SHAPE).add(parent) } != SHAPE_COMPOUND {
            return None;
        }
        let row = self.take_collider_row()?;
        let at = row as usize;
        self.clear_row(Rows::Collider, at, COLLIDER_GENERATION);
        // The child's pose in the body's frame: the compound's pose, then the part's within it.
        let (place, turn) = (self.v(COLLIDER_X, parent), self.q(COLLIDER_ROTATION_X, parent));
        let local = crate::math::Q { x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] };
        let p = place.add(turn.rotate(crate::math::v3(position[0], position[1], position[2])));
        let q = turn.mul(local);
        unsafe {
            *self.u(COLLIDER_BODY).add(at) = body;
            *self.u(COLLIDER_SHAPE).add(at) = shape;
            for k in 0..3 {
                *self.f(COLLIDER_A + k).add(at) = size[k];
            }
            if shape == SHAPE_HULL || shape == SHAPE_TRIMESH {
                *self.u(COLLIDER_HULL).add(at) = size[0] as u32;
                *self.f(COLLIDER_A).add(at) = 0.0;
            }
            *self.f(COLLIDER_DENSITY).add(at) = *self.f(COLLIDER_DENSITY).add(parent);
            *self.u(COLLIDER_PAIRS).add(at) = NONE;
            *self.u(COLLIDER_LEAF).add(at) = NONE;
            *self.u(COLLIDER_NEXT).add(at) = NONE;
            // At the end of the compound's chain, so children keep the order they were given.
            let first = self.u(COLLIDER_HULL).add(parent);
            if *first == NONE {
                *first = row;
            } else {
                let mut last = *first;
                while *self.u(COLLIDER_NEXT).add(last as usize) != NONE {
                    last = *self.u(COLLIDER_NEXT).add(last as usize);
                }
                *self.u(COLLIDER_NEXT).add(last as usize) = row;
            }
        }
        self.set_v(COLLIDER_X, at, p);
        self.set_q(COLLIDER_ROTATION_X, at, q);
        self.wake(body);
        // The compound's box grows to hold the child at the next step.
        self.mark_pending(compound);
        self.update_mass(body);
        Some(row)
    }

    /// Removes a collider from its body and recomputes the body's mass; false when the row holds no collider. Its row
    /// comes back after the next step.
    pub fn remove_collider(&mut self, collider: u32) -> bool {
        if collider >= self.header().collider_rows {
            return false;
        }
        let at = collider as usize;
        let body = unsafe { *self.u(COLLIDER_BODY).add(at) };
        if body == NONE || !self.body_alive(body) {
            return false;
        }
        self.wake(body);
        unsafe {
            let next = *self.u(COLLIDER_NEXT).add(at);
            let first = self.u(FIRST_COLLIDER).add(body as usize);
            if *first == collider {
                *first = next;
            } else {
                let mut row = *first;
                while *self.u(COLLIDER_NEXT).add(row as usize) != collider {
                    row = *self.u(COLLIDER_NEXT).add(row as usize);
                }
                *self.u(COLLIDER_NEXT).add(row as usize) = next;
            }
        }
        self.retire_collider(collider);
        self.update_mass(body);
        true
    }

    /// The window on every list the step solves: all the awake bodies, every listed pair, joint and coupling.
    /// A handle on the same world for one thread of an island solve: the same block, and a window, clock readings and counts
    /// of its own, so threads solving different islands at once never write the same field. Only `World::solve_island` may
    /// run on a view, and only while the world itself does nothing else.
    pub fn thread_view(&self) -> World {
        World {
            arena: self.arena.view(),
            #[cfg(not(target_arch = "wasm32"))]
            filter: self.filter,
            #[cfg(not(target_arch = "wasm32"))]
            modifier: self.modifier,
            timing: [0.0; 15],
            window: Window::default(),
            island_major: self.island_major,
            side_by_side: self.side_by_side,
            query_groups_hi: 0,
            query_motion: [0.0; 9],
            part_id: core::cell::Cell::new(u32::MAX),
            path_samples: core::cell::Cell::new(0),
            path_searches: core::cell::Cell::new(0),
            narrow_found: core::cell::Cell::new(0),
            narrow_recycled: core::cell::Cell::new(0),
        }
    }

    /// Gives the current window the multibody stamps its `substeps` substeps take, `MB_WALKS` a substep, from the header's
    /// count. Two a substep, as claimed before, let a window's walks run on into the next window's stamps, and a step later the
    /// first walk of a tree no other walk stamped could be given the stamp its own last walk left, and passed the tree by.
    pub fn claim_stamps(&mut self, substeps: u32) {
        let first = self.header().mb_calls;
        self.window.mb_call = first;
        self.header_mut().mb_calls = first.wrapping_add(substeps.wrapping_mul(MB_WALKS));
    }

    pub fn whole_window(&self) -> Window {
        let h = self.header();
        Window { bodies: (AWAKE, 0, h.awake as usize), pairs: (0, h.solving as usize), joints: (0, h.joint_solving as usize), couplings: (0, h.coupling_rows as usize), kin: None, substeps: 0, impacts: 0, mb_call: 0, substep: 0, into: 0.0, strike: false, h: 0.0 }
    }

    /// FNV-1a over the world's state, the replay proof's fingerprint: the header's scalars and every column but those of `SCRATCH`, which
    /// hold the order a step happens to solve in (the lists of pairs and joints it solves, the impacts it found, the islands it
    /// numbered). Two worlds with the same bodies, colliders, joints, couplings, manifolds and carried impulses hash alike
    /// whatever order their steps took the independent parts in.
    /// The words of the world that are its state, as ranges of 32-bit words from the arena's base, in a fixed order: the header's
    /// scalars, after the words that say what the layout is (the magic number, which counts the columns, the block size, the row
    /// capacities and the column offsets) and before the padding that rounds the header up to a multiple of 16 bytes, without the
    /// count of multibody walks (`mb_calls`, a stamp the walks leave on the roots they have reached, in a column left out too)
    /// and the count of layouts after it (`layout`, which says where the words lie); then every column that is not scratch, over
    /// its capacity. `hash` covers exactly these, and the physics framework's state
    /// regions are these (`world_state_range`), so the two can never cover different words.
    pub fn state_ranges(&self, mut visit: impl FnMut(usize, usize)) {
        let layout = 2 + ROW_CLASSES + COLUMNS;
        let stamp = core::mem::offset_of!(Header, mb_calls) / 4;
        const _: () = assert!(core::mem::offset_of!(Header, layout) == core::mem::offset_of!(Header, mb_calls) + 4);
        visit(layout, stamp - layout);
        visit(stamp + 2, core::mem::size_of::<Header>() / 4 - stamp - 2);
        for column in 0..COLUMNS {
            if !SCRATCH.contains(&column) {
                let header = self.header();
                visit(header.offsets[column] as usize / 4, header.capacity[COLUMN_ROWS[column] as usize] as usize);
            }
        }
    }

    /// FNV-1a over the world's state (`state_ranges`): the state, not where it lies.
    pub fn hash(&self) -> u32 {
        let data: *const u32 = self.arena.base.cast();
        let mut hash = 0x811C_9DC5u32;
        self.state_ranges(|from, words| {
            for word in from..from + words {
                hash = (hash ^ unsafe { *data.add(word) }).wrapping_mul(0x0100_0193);
            }
        });
        hash
    }

    /// FNV-1a over every 32-bit word of the world, scratch and padding included: the fingerprint `hash` used to be. It also sees
    /// the order a step solved in, so it moves when that order does, with every body where it was.
    pub fn arena_hash(&self) -> u32 {
        let words = (self.header().bytes / 4) as usize;
        let data: *const u32 = self.arena.base.cast();
        let mut hash = 0x811C_9DC5u32;
        for word in 0..words {
            hash = (hash ^ unsafe { *data.add(word) }).wrapping_mul(0x0100_0193);
        }
        hash
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_start_on_16_bytes_and_stay_in_the_block() {
        for bodies in [1, 2, 3, 4, 5, 1000, 1023] {
            let world = World::new(bodies, bodies).unwrap();
            let header = world.header();
            for column in 0..COLUMNS {
                assert_eq!(header.offsets[column] % 16, 0, "column {column} with {bodies} bodies");
                assert!(header.offsets[column] >= HEADER_BYTES);
                assert!(header.offsets[column] + header.capacity[COLUMN_ROWS[column] as usize] * 4 <= header.bytes);
            }
        }
    }

    #[test]
    fn reserve_keeps_every_row_at_its_index() {
        let mut world = World::new(5, 5).unwrap();
        assert!(world.reserve_hull(5, 5, 5, 5));
        assert!(world.reserve_mesh([5, 5, 5, 5, 5]));
        assert!(world.grow_joints());
        assert!(world.grow_couplings());
        assert!(world.reserve_paths(64));
        // NEWTON is sized by the step's lock rows (joints.rs `place_newton`) and starts empty, so give it rows as the
        // step would.
        let mut capacity = world.header().capacity;
        capacity[Rows::Newton as usize] = 64;
        assert!(world.grow(capacity));
        // Every column must hold the five rows written below, or a write lands in the next column.
        for column in 0..COLUMNS {
            assert!(world.header().capacity[COLUMN_ROWS[column] as usize] >= 5, "column {column} has under five rows");
        }
        for row in 0..5 {
            for column in 0..COLUMNS {
                unsafe { *world.u(column).add(row) = (column * 100 + row) as u32 };
            }
        }
        assert!(world.reserve(1000, 1000));
        assert!(world.reserve_hull(1000, 1000, 1000, 1000));
        assert!(world.reserve_mesh([1000, 1000, 1000, 1000, 1000]));
        assert!(world.grow_joints());
        assert!(world.grow_couplings());
        assert!(world.reserve_paths(4096));
        let mut capacity = world.header().capacity;
        capacity[Rows::Newton as usize] = 4096;
        assert!(world.grow(capacity));
        assert_eq!(world.header().capacity[0], 1000);
        for row in 0..5 {
            for column in 0..COLUMNS {
                assert_eq!(unsafe { *world.u(column).add(row) }, (column * 100 + row) as u32);
            }
        }
        for column in 0..COLUMNS {
            assert_eq!(unsafe { *world.u(column).add(5) }, 0, "new rows start at zero");
        }
    }

    #[test]
    fn a_capacity_outside_the_limits_is_refused() {
        assert!(World::new(0, 1).is_none());
        assert!(World::new(1, 0).is_none());
        assert!(World::new(MAX_BODIES + 1, 1).is_none());
        let mut world = World::new(4, 4).unwrap();
        assert!(!world.reserve(MAX_BODIES + 1, 4));
        assert!(world.reserve(2, 2), "a smaller request is already met");
        assert_eq!(world.header().capacity[0], 4);
    }

    #[test]
    fn the_hash_sees_one_changed_bit() {
        let world = World::new(4, 4).unwrap();
        let before = world.hash();
        unsafe { *world.u(FLAGS).add(3) ^= 1 };
        assert_ne!(world.hash(), before);
        unsafe { *world.u(FLAGS).add(3) ^= 1 };
        assert_eq!(world.hash(), before);
    }
}
