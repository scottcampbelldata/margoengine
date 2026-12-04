// The structure-of-arrays layout, shared with TypeScript: scripts/build-kernel.mjs reads the `columns!` table below and
// writes the same names into src/wasm.ts, so the two sides cannot disagree. Every column is 4 bytes a row and starts on
// a 16-byte boundary. Row classes grow independently. JS reads columns as typed-array views over the world's memory.

/// Which capacity a column's rows follow.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Rows {
    Body,
    Collider,
    /// Two rows a collider, for the sorted lists.
    Endpoint,
    Pair,
    /// The pair table's slots, a power of two.
    Table,
    /// One row a body too, but dense lists: an index here is a place in a list, not a body, so freeing a row leaves them.
    BodyList,
    /// Four rows a pair: the points of its manifold, pair row times four plus the point.
    Contact,
    /// Convex polyhedra, and the rows of their vertices, half-edges and faces, held for the world's life.
    Hull,
    HullVertex,
    HullEdge,
    HullFace,
    Joint,
    /// One row a joint too, but a dense list, for the same reason as `BodyList`.
    JointList,
    /// JOINT_WORDS rows a joint: what a substep keeps of it.
    JointScratch,
    /// Triangle meshes, and the rows of their vertices, triangles and tree nodes, held for the world's life.
    Mesh,
    MeshVertex,
    MeshTriangle,
    MeshNode,
    /// Cells of voxel grids, four a word, held for the world's life.
    Voxel,
    /// COUPLING_WORDS rows a coupling: the gears, racks, pulleys and distance ranges that tie two bodies' motion together.
    Coupling,
    /// Words of the points of couplings' paths, and the boxes that index them, in ranges a coupling owns (src/couplings.rs).
    PathPoint,
    /// Two rows a collider, the nodes of the dynamic tree of fat boxes (src/tree.rs).
    BroadNode,
    /// Words of the locks' Newton solves, a slice for each path of solving joints (joints.rs, `newton_right`), sized each step
    /// by the paths' lock rows (`newton_words`).
    Newton,
}
pub const ROW_CLASSES: usize = 23;

macro_rules! columns {
    ($($name:ident $kind:ident $rows:ident,)*) => {
        #[allow(non_camel_case_types, clippy::upper_case_acronyms)]
        #[derive(Clone, Copy)]
        #[repr(usize)]
        enum Index { $($name,)* Count }
        $(pub const $name: usize = Index::$name as usize;)*
        pub const COLUMNS: usize = Index::Count as usize;
        pub const COLUMN_ROWS: [Rows; COLUMNS] = [$(Rows::$rows,)*];
    };
}

columns! {
    // Pose of the body's origin, what JS reads. Quaternions are x, y, z, w.
    POSITION_X f32 Body,
    POSITION_Y f32 Body,
    POSITION_Z f32 Body,
    ROTATION_X f32 Body,
    ROTATION_Y f32 Body,
    ROTATION_Z f32 Body,
    ROTATION_W f32 Body,
    // The pose before the last step, for interpolation.
    PREVIOUS_X f32 Body,
    PREVIOUS_Y f32 Body,
    PREVIOUS_Z f32 Body,
    PREVIOUS_ROTATION_X f32 Body,
    PREVIOUS_ROTATION_Y f32 Body,
    PREVIOUS_ROTATION_Z f32 Body,
    PREVIOUS_ROTATION_W f32 Body,
    // The angle the body turned through in the last step, every substep's turn added: a pose cannot tell a turn from the turn
    // and whole circles more, and CCD must sweep the whole of it.
    TURNED f32 Body,
    // Velocity of the centre of mass and angular velocity, world space.
    LINEAR_X f32 Body,
    LINEAR_Y f32 Body,
    LINEAR_Z f32 Body,
    ANGULAR_X f32 Body,
    ANGULAR_Y f32 Body,
    ANGULAR_Z f32 Body,
    // Centre of mass: world position, kept during a step, and its place in the body's frame.
    CENTER_X f32 Body,
    CENTER_Y f32 Body,
    CENTER_Z f32 Body,
    // A kinematic body on a smooth path (SMOOTH_PATH): the velocity and spin it reaches its target with, and those it began
    // the step with (its last target's), world axes.
    TARGET_LINEAR_X f32 Body,
    TARGET_LINEAR_Y f32 Body,
    TARGET_LINEAR_Z f32 Body,
    TARGET_ANGULAR_X f32 Body,
    TARGET_ANGULAR_Y f32 Body,
    TARGET_ANGULAR_Z f32 Body,
    START_LINEAR_X f32 Body,
    START_LINEAR_Y f32 Body,
    START_LINEAR_Z f32 Body,
    START_ANGULAR_X f32 Body,
    START_ANGULAR_Y f32 Body,
    START_ANGULAR_Z f32 Body,
    LOCAL_CENTER_X f32 Body,
    LOCAL_CENTER_Y f32 Body,
    LOCAL_CENTER_Z f32 Body,
    // The shift the locks' projection made of the body in this substep (joints.rs, "Locks in time").
    LOCK_SHIFT_X f32 Body,
    LOCK_SHIFT_Y f32 Body,
    LOCK_SHIFT_Z f32 Body,
    LOCK_SHIFT_SPIN_X f32 Body,
    LOCK_SHIFT_SPIN_Y f32 Body,
    LOCK_SHIFT_SPIN_Z f32 Body,
    // The substep stamp of the last substep a lock held the body.
    LOCK_MARK u32 Body,
    // A lock projection iterate's move of the body, summed over the joints of its path before the body moves once: three sliding
    // and three turning parts as f64, each in two words, low then high (joints.rs, `move_path`).
    LOCK_SUM_0 u32 Body,
    LOCK_SUM_1 u32 Body,
    LOCK_SUM_2 u32 Body,
    LOCK_SUM_3 u32 Body,
    LOCK_SUM_4 u32 Body,
    LOCK_SUM_5 u32 Body,
    LOCK_SUM_6 u32 Body,
    LOCK_SUM_7 u32 Body,
    LOCK_SUM_8 u32 Body,
    LOCK_SUM_9 u32 Body,
    LOCK_SUM_10 u32 Body,
    LOCK_SUM_11 u32 Body,
    // Each awake body's velocity and spin at its substep's start, before the loads: what the substep changed them by
    // (joints.rs, `note_mid_start`, `shed_locks`).
    MID_START_X f32 Body,
    MID_START_Y f32 Body,
    MID_START_Z f32 Body,
    MID_START_SPIN_X f32 Body,
    MID_START_SPIN_Y f32 Body,
    MID_START_SPIN_Z f32 Body,
    // What a tree's implicit springs changed of each awake body's velocity and spin this substep, over h (`note_springs`).
    SPRING_CHANGE_X f32 Body,
    SPRING_CHANGE_Y f32 Body,
    SPRING_CHANGE_Z f32 Body,
    SPRING_CHANGE_SPIN_X f32 Body,
    SPRING_CHANGE_SPIN_Y f32 Body,
    SPRING_CHANGE_SPIN_Z f32 Body,
    // Forces stay until the caller clears them and reach every substep; impulses land once, before the first.
    FORCE_X f32 Body,
    FORCE_Y f32 Body,
    FORCE_Z f32 Body,
    TORQUE_X f32 Body,
    TORQUE_Y f32 Body,
    TORQUE_Z f32 Body,
    IMPULSE_X f32 Body,
    IMPULSE_Y f32 Body,
    IMPULSE_Z f32 Body,
    ANGULAR_IMPULSE_X f32 Body,
    ANGULAR_IMPULSE_Y f32 Body,
    ANGULAR_IMPULSE_Z f32 Body,
    // Mass: inverse mass, principal moments, their inverses, and the principal frame in the body's frame.
    INVERSE_MASS f32 Body,
    INERTIA_X f32 Body,
    INERTIA_Y f32 Body,
    INERTIA_Z f32 Body,
    INVERSE_INERTIA_X f32 Body,
    INVERSE_INERTIA_Y f32 Body,
    INVERSE_INERTIA_Z f32 Body,
    INERTIA_FRAME_X f32 Body,
    INERTIA_FRAME_Y f32 Body,
    INERTIA_FRAME_Z f32 Body,
    INERTIA_FRAME_W f32 Body,
    GRAVITY_SCALE f32 Body,
    // The higher of two touching bodies is a wall to the lower.
    DOMINANCE f32 Body,
    LINEAR_DAMPING f32 Body,
    ANGULAR_DAMPING f32 Body,
    // The fastest the body's centre and the fastest it turns, in m/s and rad/s; zero is no cap.
    MAX_LINEAR f32 Body,
    MAX_ANGULAR f32 Body,
    // The pose a kinematicPosition body reaches at the end of the next step.
    TARGET_X f32 Body,
    TARGET_Y f32 Body,
    TARGET_Z f32 Body,
    TARGET_ROTATION_X f32 Body,
    TARGET_ROTATION_Y f32 Body,
    TARGET_ROTATION_Z f32 Body,
    TARGET_ROTATION_W f32 Body,
    // Slot state: bit flags, the slot's generation.
    FLAGS u32 Body,
    GENERATION u32 Body,
    // The next free row; mass given on top of the colliders'; the first of the body's colliders.
    NEXT_FREE u32 Body,
    ADDITIONAL_MASS f32 Body,
    // How far past what the step moves it a body's contacts reach (soft CCD): added to the pair's contact limit.
    SOFT_CCD f32 Body,
    FIRST_COLLIDER u32 Body,
    // A solid of the body's own on top of its colliders: mass at a point of its frame, and principal moments along a frame
    // of its own, both in the body's frame. setAdditionalMass and setMassProperties write it.
    OWN_MASS f32 Body,
    OWN_CENTER_X f32 Body,
    OWN_CENTER_Y f32 Body,
    OWN_CENTER_Z f32 Body,
    OWN_INERTIA_X f32 Body,
    OWN_INERTIA_Y f32 Body,
    OWN_INERTIA_Z f32 Body,
    OWN_FRAME_X f32 Body,
    OWN_FRAME_Y f32 Body,
    OWN_FRAME_Z f32 Body,
    OWN_FRAME_W f32 Body,
    // Solver passes the body's island takes on top of the world's.
    EXTRA_PASSES u32 Body,
    // Substeps the body's island takes on top of the world's (Rapier's `additional_solver_iterations`): the island steps at the
    // world's substeps plus the most any of its bodies asks for.
    EXTRA_SUBSTEPS u32 Body,
    // The first of the body's joints: the chain runs through JOINT_NEXT_A or JOINT_NEXT_B, whichever side the body is on.
    FIRST_JOINT u32 Body,
    // Sleep: seconds under the threshold, and the energy the window began with.
    SLEEP_TIME f32 Body,
    SLEEP_ENERGY f32 Body,
    // This body's own sleep threshold, in J/kg, and window, in seconds; zero takes the world's.
    SLEEP_LIMIT f32 Body,
    SLEEP_AFTER f32 Body,
    // A body of a multibody: 0 none, 1 its root, 2 a link; the root's row; the next link, parents first; the joint to its parent and
    // the parent's row; and the call that last visited the tree.
    MB_ROLE u32 Body,
    MB_ROOT u32 Body,
    MB_NEXT u32 Body,
    MB_JOINT u32 Body,
    MB_PARENT u32 Body,
    MB_STAMP u32 Body,
    // The link before this one in the tree, which the pass from the last link to the first walks.
    MB_PREV u32 Body,
    // On a root: nonzero when no two bodies of its tree touch (the tree's self contacts are off).
    MB_NO_SELF u32 Body,
    // On a root: nonzero while its tree holds (every joint alive, enabled and its link's), found at the start of each substep's
    // passes, so the joint passes leave its links' JOINT_ELASTIC motors to the tree; 2 when a link has springs or drag.
    MB_HELD u32 Body,
    // Drag toward a flow, for a link of a multibody with springs: the flow's velocity at the drag point (m/s), the damping across
    // the body's own +Y axis and along it (kg/s), and the point in the body's frame. The tree's spring solve takes it as
    // backward Euler, so a link held still by its joints feels all of c (u - v), and a light link in a hard flow is stable.
    FLOW_X f32 Body,
    FLOW_Y f32 Body,
    FLOW_Z f32 Body,
    DRAG_ACROSS f32 Body,
    DRAG_ALONG f32 Body,
    DRAG_AT_X f32 Body,
    DRAG_AT_Y f32 Body,
    DRAG_AT_Z f32 Body,
    // Of a link of a multibody, the mass (kg) its tree's solve takes off along the link's own +Y axis: a fluid's added mass,
    // which a slender link carries across itself and not along (`mass6`). Its additional mass carries it every way elsewhere.
    ADDED_ALONG f32 Body,
    // A body's place in the awake list, NONE when it is not there.
    AWAKE_SLOT u32 Body,
    // Islands of this step: the forest, and a body's island.
    ISLAND_PARENT u32 Body,
    ISLAND_SIZE u32 Body,
    ISLAND_ID u32 Body,
    // The next body of a sleeping island's ring.
    ISLAND_NEXT u32 Body,
    // What the contact solver moves a body by, written once a step: inverse mass along each world axis and the world inverse
    // inertia, both zero for anything but an awake dynamic body, with locked axes taken out.
    SOLVE_MASS_X f32 Body,
    SOLVE_MASS_Y f32 Body,
    SOLVE_MASS_Z f32 Body,
    SOLVE_INERTIA_XX f32 Body,
    SOLVE_INERTIA_XY f32 Body,
    SOLVE_INERTIA_XZ f32 Body,
    SOLVE_INERTIA_YY f32 Body,
    SOLVE_INERTIA_YZ f32 Body,
    SOLVE_INERTIA_ZZ f32 Body,
    // The level the body's island last stepped at: its step was cut into 2^level times the world's substeps (tilt.rs). State: the
    // impulses the body's contacts and joints carry were made at that substep's length.
    SUBSTEP_LEVEL u32 Body,
    // The extra substeps the body's island last stepped at, beside its level: state for the same reason.
    SUBSTEP_EXTRA u32 Body,
    // Tipping (tilt.rs), worked out once a step: the mass a body holds up, its count of supports, its conductance to the ground
    // through them, the tipping stiffness gravity takes from it, the sum that bounds the structure above, and the heights of
    // the contacts below and above it.
    TILT_MASS f32 Body,
    TILT_SUPPORTS u32 Body,
    TILT_Y f32 Body,
    TILT_G f32 Body,
    TILT_A f32 Body,
    TILT_BASE f32 Body,
    TILT_TOP f32 Body,
    TILT_TOPS u32 Body,
    // One more than the colour of the last listed pair of this body, zero before its first: spare of `colour_pairs`.
    BODY_COLOUR u32 Body,
    // Colliders: a shape in its body's frame.
    COLLIDER_BODY u32 Collider,
    COLLIDER_NEXT u32 Collider,
    COLLIDER_GENERATION u32 Collider,
    COLLIDER_SHAPE u32 Collider,
    COLLIDER_A f32 Collider,
    COLLIDER_B f32 Collider,
    COLLIDER_C f32 Collider,
    COLLIDER_X f32 Collider,
    COLLIDER_Y f32 Collider,
    COLLIDER_Z f32 Collider,
    COLLIDER_ROTATION_X f32 Collider,
    COLLIDER_ROTATION_Y f32 Collider,
    COLLIDER_ROTATION_Z f32 Collider,
    COLLIDER_ROTATION_W f32 Collider,
    COLLIDER_DENSITY f32 Collider,
    // A collider's own mass properties (Rapier's collider `setMassProperties`), used in place of its shape's and density when
    // COLLIDER_OWN_SOLID is set: the mass, the centre in the collider's frame, the principal moments and the turn of their axes.
    COLLIDER_OWN_MASS f32 Collider,
    COLLIDER_OWN_CENTER_X f32 Collider,
    COLLIDER_OWN_CENTER_Y f32 Collider,
    COLLIDER_OWN_CENTER_Z f32 Collider,
    COLLIDER_OWN_INERTIA_X f32 Collider,
    COLLIDER_OWN_INERTIA_Y f32 Collider,
    COLLIDER_OWN_INERTIA_Z f32 Collider,
    COLLIDER_OWN_FRAME_X f32 Collider,
    COLLIDER_OWN_FRAME_Y f32 Collider,
    COLLIDER_OWN_FRAME_Z f32 Collider,
    COLLIDER_OWN_FRAME_W f32 Collider,
    // A collider's skin: contacts are made and solved as if every shape were this much thicker (Rapier's contact skin).
    COLLIDER_SKIN f32 Collider,
    // A box's or hull's border radius (Rapier's round cuboid and round convex); 0 for none. A cylinder's and cone's is C.
    COLLIDER_BORDER f32 Collider,
    // The hull row of a SHAPE_HULL collider.
    COLLIDER_HULL u32 Collider,
    // Surface: friction, bounce, and how each mixes with another collider's, two bits for friction then two for bounce.
    COLLIDER_FRICTION f32 Collider,
    COLLIDER_RESTITUTION f32 Collider,
    COLLIDER_COMBINE u32 Collider,
    // Bits of what kind of collider it is, then its packed interaction groups and solver groups: memberships in the high 16
    // bits, filter in the low 16, all set by default.
    COLLIDER_FLAGS u32 Collider,
    COLLIDER_GROUPS u32 Collider,
    COLLIDER_SOLVER_GROUPS u32 Collider,
    // The upper 16 bits of the 32-bit memberships (bits 16 to 31 of this word) and of the 32-bit filter (bits 0 to 15), for
    // collision groups and for solver groups, read only when COLLIDER_GROUPS_WIDE (or COLLIDER_SOLVER_WIDE) is set: the packed
    // words above then hold the lower 16 of each. Without it the packed word is Rapier's JavaScript packing, with all ones
    // meaning every one of the 32 groups (`InteractionGroups::all()`), the default.
    COLLIDER_GROUPS_HI u32 Collider,
    COLLIDER_SOLVER_GROUPS_HI u32 Collider,
    // Broad phase. State bits, the next in the pending chain, the first of its pairs.
    COLLIDER_STATE u32 Collider,
    COLLIDER_PENDING u32 Collider,
    COLLIDER_PAIRS u32 Collider,
    // The leaf of the tree broad phase this collider is, or NONE.
    COLLIDER_LEAF u32 Collider,
    // The fat box. MAX columns follow MIN columns, so one index picks an end.
    FAT_MIN_X f32 Collider,
    FAT_MIN_Y f32 Collider,
    FAT_MIN_Z f32 Collider,
    FAT_MAX_X f32 Collider,
    FAT_MAX_Y f32 Collider,
    FAT_MAX_Z f32 Collider,
    // Where each end sits in its axis's sorted list.
    RANK_MIN_X u32 Collider,
    RANK_MIN_Y u32 Collider,
    RANK_MIN_Z u32 Collider,
    RANK_MAX_X u32 Collider,
    RANK_MAX_Y u32 Collider,
    RANK_MAX_Z u32 Collider,
    // The sorted lists, one per axis. An id is the collider's row shifted left, plus 1 for a box's max end.
    ENDPOINT_VALUE_X f32 Endpoint,
    ENDPOINT_VALUE_Y f32 Endpoint,
    ENDPOINT_VALUE_Z f32 Endpoint,
    ENDPOINT_ID_X u32 Endpoint,
    ENDPOINT_ID_Y u32 Endpoint,
    ENDPOINT_ID_Z u32 Endpoint,
    // Working space of one step: colliders that joined, colliders that moved. One can be listed as moved twice only when
    // its box holds a NaN, so these take endpoint rows.
    LIST_NEW u32 Endpoint,
    LIST_MOVED u32 Endpoint,
    SCRATCH_A u32 Endpoint,
    SCRATCH_B u32 Endpoint,
    // Pairs: fat boxes that overlap, by collider row, A below B, in a row that stays put for the pair's life. Each pair is
    // on a list of A's pairs and a list of B's. A free row has NONE in PAIR_A and its next in PAIR_NEXT_A.
    PAIR_A u32 Pair,
    PAIR_B u32 Pair,
    PAIR_FLAGS u32 Pair,
    PAIR_NEXT_A u32 Pair,
    PAIR_PREVIOUS_A u32 Pair,
    PAIR_NEXT_B u32 Pair,
    PAIR_PREVIOUS_B u32 Pair,
    // The pairs with an awake body, densely, and each pair's place in that list, NONE when it is not there.
    ACTIVE_PAIRS u32 Pair,
    PAIR_SLOT u32 Pair,
    // The pair's manifold: points in use, and the shared normal, from the first collider to the second, in world space.
    PAIR_CONTACTS u32 Pair,
    PAIR_NORMAL_X f32 Pair,
    PAIR_NORMAL_Y f32 Pair,
    PAIR_NORMAL_Z f32 Pair,
    // The feature that made the manifold, for the coherence of the next step.
    PAIR_FEATURE u32 Pair,
    // The normal impulse the pair gave in this step, over all its substeps.
    PAIR_FORCE f32 Pair,
    // What the last step has to say: two words an event, see `push_event`.
    EVENTS u32 Contact,
    // The solver's view of a pair for this step: the surfaces mixed, the first tangent, and the pairs it will solve, densely.
    PAIR_FRICTION f32 Pair,
    PAIR_RESTITUTION f32 Pair,
    PAIR_TANGENT_X f32 Pair,
    PAIR_TANGENT_Y f32 Pair,
    PAIR_TANGENT_Z f32 Pair,
    // The velocity the second collider's surface moves relative to the first's (a conveyor), zero but where the contact modifier
    // sets it: friction pushes the relative sliding toward it.
    PAIR_SURFACE_X f32 Pair,
    PAIR_SURFACE_Y f32 Pair,
    PAIR_SURFACE_Z f32 Pair,
    // The impulse of the simplified friction model's twist about the pair's normal, carried from substep to substep.
    PAIR_TWIST f32 Pair,
    // How much stiffer than its own soft step a supporting contact is made this step, so the structure on it cannot tip (tilt.rs).
    PAIR_TILT_GAIN f32 Pair,
    // Not zero: a supporting contact that needs more turning stiffness than the finest level of substeps gives (tilt.rs,
    // `island_level`): what tips on it tips as the bodies would, and it asks its island for no shorter substeps.
    PAIR_TILT_UNHELD u32 Pair,
    // The pose of the second body in the first's frame and the contact normal in the first's frame, as the last full narrow phase
    // found them: a pair may keep its manifold while the poses stay near these (contact recycling). Zero rotation: none kept.
    PAIR_REL_X f32 Pair,
    PAIR_REL_Y f32 Pair,
    PAIR_REL_Z f32 Pair,
    PAIR_REL_ROT_X f32 Pair,
    PAIR_REL_ROT_Y f32 Pair,
    PAIR_REL_ROT_Z f32 Pair,
    PAIR_REL_ROT_W f32 Pair,
    PAIR_LOCAL_NORMAL_X f32 Pair,
    PAIR_LOCAL_NORMAL_Y f32 Pair,
    PAIR_LOCAL_NORMAL_Z f32 Pair,
    SOLVE_PAIRS u32 Pair,
    // The pair's colour this step (`colour_pairs`): no two pairs of one colour share a dynamic body. And the listed pairs in
    // the order the contact passes visit them: an island's run by colour, then by points, then as listed. And each listed
    // pair's place in SOLVE_PAIRS.
    PAIR_COLOUR u32 Pair,
    SOLVE_ORDER u32 Pair,
    PAIR_PLACE u32 Pair,
    // The supporting pairs of this step, lowest first, and the sort's spare.
    TILT_PAIRS u32 Pair,
    TILT_TEMP u32 Pair,
    // The friction patches of this step (`group_patches`, solver.rs): the pairs between two bodies whose normals agree solve
    // their friction as one. A pair's next pair in its patch, in solve order and round from the last to the first (the pair
    // itself when it is alone); not zero on a patch's last pair; the sort's list and its spare; and each point's cut in the
    // patch's last sweep.
    PAIR_PATCH_NEXT u32 Pair,
    PAIR_PATCH_TAIL u32 Pair,
    PATCH_LIST u32 Pair,
    PATCH_TEMP u32 Pair,
    PATCH_SIGN f32 Pair,
    CONTACT_CUT f32 Contact,
    // Open addressing: a pair's row plus one, zero when empty.
    PAIR_TABLE u32 Table,
    // Awake bodies, densely.
    AWAKE u32 BodyList,
    // Islands of this step: bodies in runs, one run an island; each run's start, length, and whether all its bodies are ready.
    ISLAND_BODIES u32 BodyList,
    ISLAND_LEAD u32 BodyList,
    ISLAND_START u32 BodyList,
    ISLAND_COUNT u32 BodyList,
    ISLAND_READY u32 BodyList,
    // The most extra passes any body of the island asks for.
    ISLAND_PASSES u32 BodyList,
    // The most extra substeps any body of the island asks for.
    ISLAND_SUBSTEPS u32 BodyList,
    // Each island's substep level and the first multibody stamp its walks take, planned before the islands solve
    // (`plan_islands`), so islands can solve at once in any order.
    ISLAND_LEVEL u32 BodyList,
    ISLAND_STAMP u32 BodyList,
    // Where each island's run of the solved pairs starts and how long it is, and a cursor the list is filled with: the pairs of
    // an island are listed together, in the order they were listed.
    ISLAND_PAIR_START u32 BodyList,
    ISLAND_PAIR_COUNT u32 BodyList,
    ISLAND_PAIR_CURSOR u32 BodyList,
    // A manifold's points. An anchor is the point on each surface, from its body's centre of mass in its body's frame.
    // Separation is along the normal, negative when the shapes overlap. The id names the features that made the point.
    CONTACT_ANCHOR_A_X f32 Contact,
    CONTACT_ANCHOR_A_Y f32 Contact,
    CONTACT_ANCHOR_A_Z f32 Contact,
    CONTACT_ANCHOR_B_X f32 Contact,
    CONTACT_ANCHOR_B_Y f32 Contact,
    CONTACT_ANCHOR_B_Z f32 Contact,
    CONTACT_SEPARATION f32 Contact,
    CONTACT_ID u32 Contact,
    // The point in world space, midway between the surfaces, when it was found.
    CONTACT_X f32 Contact,
    CONTACT_Y f32 Contact,
    CONTACT_Z f32 Contact,
    // What a point carries from step to step: its normal impulse, its tangent impulse as a world vector, and how far its
    // friction anchor has drifted, a world vector too.
    CONTACT_NORMAL_IMPULSE f32 Contact,
    CONTACT_TANGENT_X f32 Contact,
    CONTACT_TANGENT_Y f32 Contact,
    CONTACT_TANGENT_Z f32 Contact,
    CONTACT_DRIFT_X f32 Contact,
    CONTACT_DRIFT_Y f32 Contact,
    CONTACT_DRIFT_Z f32 Contact,
    // The solver's view of a point for this step: arms from each centre of mass in world space, and effective masses along
    // the normal and the two tangents. An approach speed, and the list of points struck in this substep, densely.
    CONTACT_ARM_A_X f32 Contact,
    CONTACT_ARM_A_Y f32 Contact,
    CONTACT_ARM_A_Z f32 Contact,
    CONTACT_ARM_B_X f32 Contact,
    CONTACT_ARM_B_Y f32 Contact,
    CONTACT_ARM_B_Z f32 Contact,
    CONTACT_NORMAL_MASS f32 Contact,
    CONTACT_TANGENT_MASS f32 Contact,
    CONTACT_OTHER_MASS f32 Contact,
    CONTACT_APPROACH f32 Contact,
    IMPACTS u32 Contact,
    // A hull: where its rows start and how many it has; an interior point; the box around it; volume, and the principal
    // moments per unit of density with their frame, about its centroid.
    HULL_FIRST_VERTEX u32 Hull,
    HULL_VERTICES u32 Hull,
    HULL_FIRST_EDGE u32 Hull,
    HULL_EDGES u32 Hull,
    HULL_FIRST_FACE u32 Hull,
    HULL_FACES u32 Hull,
    HULL_CENTER_X f32 Hull,
    HULL_CENTER_Y f32 Hull,
    HULL_CENTER_Z f32 Hull,
    HULL_BOX_X f32 Hull,
    HULL_BOX_Y f32 Hull,
    HULL_BOX_Z f32 Hull,
    HULL_HALF_X f32 Hull,
    HULL_HALF_Y f32 Hull,
    HULL_HALF_Z f32 Hull,
    HULL_RADIUS f32 Hull,
    HULL_VOLUME f32 Hull,
    HULL_MOMENT_X f32 Hull,
    HULL_MOMENT_Y f32 Hull,
    HULL_MOMENT_Z f32 Hull,
    HULL_FRAME_X f32 Hull,
    HULL_FRAME_Y f32 Hull,
    HULL_FRAME_Z f32 Hull,
    HULL_FRAME_W f32 Hull,
    VERTEX_X f32 HullVertex,
    VERTEX_Y f32 HullVertex,
    VERTEX_Z f32 HullVertex,
    // The head of the chain of half-edges leaving a vertex, used while a hull is built.
    VERTEX_CHAIN u32 HullVertex,
    // Half-edges, all indices from the hull's first row. A face's edges run counter-clockwise seen from outside.
    EDGE_ORIGIN u32 HullEdge,
    EDGE_NEXT u32 HullEdge,
    EDGE_TWIN u32 HullEdge,
    EDGE_FACE u32 HullEdge,
    EDGE_CHAIN u32 HullEdge,
    // 1 on a half-edge whose face is an outline face of a compound and whose twin's face is a cut face the compound's other parts
    // cover, where the outline goes on flat: a contact on that edge is clamped to this face's normal (cuts.rs).
    EDGE_SNAP u32 HullEdge,
    FACE_EDGE u32 HullFace,
    FACE_NORMAL_X f32 HullFace,
    FACE_NORMAL_Y f32 HullFace,
    FACE_NORMAL_Z f32 HullFace,
    FACE_OFFSET f32 HullFace,
    // 1 on a face another part of the same compound covers face to face: it is inside the union (cuts.rs).
    FACE_CUT u32 HullFace,
    // Joints: two bodies, the JOINT_ bits below, and the chain of each body's joints. A free row has its next in JOINT_NEXT_A.
    JOINT_A u32 Joint,
    JOINT_B u32 Joint,
    JOINT_FLAGS u32 Joint,
    // How many joints this row has held and let go, so an old row number can be told from the joint now in the row.
    JOINT_GENERATION u32 Joint,
    JOINT_NEXT_A u32 Joint,
    JOINT_NEXT_B u32 Joint,
    // Where the joint holds each body, from the body's origin in its frame, and the joint's frame on each body.
    JOINT_ANCHOR_A_X f32 Joint,
    JOINT_ANCHOR_A_Y f32 Joint,
    JOINT_ANCHOR_A_Z f32 Joint,
    JOINT_ANCHOR_B_X f32 Joint,
    JOINT_ANCHOR_B_Y f32 Joint,
    JOINT_ANCHOR_B_Z f32 Joint,
    JOINT_FRAME_A_X f32 Joint,
    JOINT_FRAME_A_Y f32 Joint,
    JOINT_FRAME_A_Z f32 Joint,
    JOINT_FRAME_A_W f32 Joint,
    JOINT_FRAME_B_X f32 Joint,
    JOINT_FRAME_B_Y f32 Joint,
    JOINT_FRAME_B_Z f32 Joint,
    JOINT_FRAME_B_W f32 Joint,
    // Six axes in a row: along X, Y, Z of frame A, then about them. Limits; a motor's target, target speed, gains and cap;
    // the impulse a lock or limit carries, and the impulse its motor carries. A column plus an axis names that axis.
    JOINT_MIN_0 f32 Joint,
    JOINT_MIN_1 f32 Joint,
    JOINT_MIN_2 f32 Joint,
    JOINT_MIN_3 f32 Joint,
    JOINT_MIN_4 f32 Joint,
    JOINT_MIN_5 f32 Joint,
    JOINT_MAX_0 f32 Joint,
    JOINT_MAX_1 f32 Joint,
    JOINT_MAX_2 f32 Joint,
    JOINT_MAX_3 f32 Joint,
    JOINT_MAX_4 f32 Joint,
    JOINT_MAX_5 f32 Joint,
    JOINT_TARGET_0 f32 Joint,
    JOINT_TARGET_1 f32 Joint,
    JOINT_TARGET_2 f32 Joint,
    JOINT_TARGET_3 f32 Joint,
    JOINT_TARGET_4 f32 Joint,
    JOINT_TARGET_5 f32 Joint,
    JOINT_SPEED_0 f32 Joint,
    JOINT_SPEED_1 f32 Joint,
    JOINT_SPEED_2 f32 Joint,
    JOINT_SPEED_3 f32 Joint,
    JOINT_SPEED_4 f32 Joint,
    JOINT_SPEED_5 f32 Joint,
    JOINT_STIFFNESS_0 f32 Joint,
    JOINT_STIFFNESS_1 f32 Joint,
    JOINT_STIFFNESS_2 f32 Joint,
    JOINT_STIFFNESS_3 f32 Joint,
    JOINT_STIFFNESS_4 f32 Joint,
    JOINT_STIFFNESS_5 f32 Joint,
    JOINT_DAMPING_0 f32 Joint,
    JOINT_DAMPING_1 f32 Joint,
    JOINT_DAMPING_2 f32 Joint,
    JOINT_DAMPING_3 f32 Joint,
    JOINT_DAMPING_4 f32 Joint,
    JOINT_DAMPING_5 f32 Joint,
    JOINT_CAP_0 f32 Joint,
    JOINT_CAP_1 f32 Joint,
    JOINT_CAP_2 f32 Joint,
    JOINT_CAP_3 f32 Joint,
    JOINT_CAP_4 f32 Joint,
    JOINT_CAP_5 f32 Joint,
    JOINT_IMPULSE_0 f32 Joint,
    JOINT_IMPULSE_1 f32 Joint,
    JOINT_IMPULSE_2 f32 Joint,
    JOINT_IMPULSE_3 f32 Joint,
    JOINT_IMPULSE_4 f32 Joint,
    JOINT_IMPULSE_5 f32 Joint,
    // What of each lock's gap the projection leaves open this substep (joints.rs, "Locks in time"): the gap the substep began
    // with less the share and cap the pushing pass's bias allowed, so a wide gap closes over several substeps.
    JOINT_LEAVE_0 f32 Joint,
    JOINT_LEAVE_1 f32 Joint,
    JOINT_LEAVE_2 f32 Joint,
    JOINT_LEAVE_3 f32 Joint,
    JOINT_LEAVE_4 f32 Joint,
    JOINT_LEAVE_5 f32 Joint,
    // The gap each lock began the substep with: the projection's first stage closes to it, what the substep opened, and only
    // that is the locks' force; the second closes the rest to JOINT_LEAVE and moves no speed.
    JOINT_BEGAN_0 f32 Joint,
    JOINT_BEGAN_1 f32 Joint,
    JOINT_BEGAN_2 f32 Joint,
    JOINT_BEGAN_3 f32 Joint,
    JOINT_BEGAN_4 f32 Joint,
    JOINT_BEGAN_5 f32 Joint,
    // The most a lock's gap may close in a substep as the locks' force, in metres or radians: joint_max_push and what the
    // turning carries the anchors, over the substep, the old pushing pass's cap.
    JOINT_REACH f32 Joint,
    // What each lock's projection gave this substep, an impulse times h, and then the impulse it gives the speeds
    // (joints.rs, `lock_speeds`), which every reading of a joint's load adds to JOINT_IMPULSE.
    JOINT_LOCK_P_0 f32 Joint,
    JOINT_LOCK_P_1 f32 Joint,
    JOINT_LOCK_P_2 f32 Joint,
    JOINT_LOCK_P_3 f32 Joint,
    JOINT_LOCK_P_4 f32 Joint,
    JOINT_LOCK_P_5 f32 Joint,
    JOINT_MOTOR_0 f32 Joint,
    JOINT_MOTOR_1 f32 Joint,
    JOINT_MOTOR_2 f32 Joint,
    JOINT_MOTOR_3 f32 Joint,
    JOINT_MOTOR_4 f32 Joint,
    JOINT_MOTOR_5 f32 Joint,
    // The impulse each row applied over the step, its substeps' summed (`tally_step`): over the step's length, the row's
    // mean force or torque in the step, so a load that peaks inside a step of many substeps is read, not only the last one's.
    JOINT_STEP_0 f32 Joint,
    JOINT_STEP_1 f32 Joint,
    JOINT_STEP_2 f32 Joint,
    JOINT_STEP_3 f32 Joint,
    JOINT_STEP_4 f32 Joint,
    JOINT_STEP_5 f32 Joint,
    // The least and greatest mean impulse a substep each row applied over a quarter of the step (`tally_step`): over the
    // substep's length, the row's force or torque at its lowest and highest within the step, so a load that rings faster
    // than the step is read at its peak, where the step's mean halves a ring of the step's own length.
    JOINT_LOW_0 f32 Joint,
    JOINT_LOW_1 f32 Joint,
    JOINT_LOW_2 f32 Joint,
    JOINT_LOW_3 f32 Joint,
    JOINT_LOW_4 f32 Joint,
    JOINT_LOW_5 f32 Joint,
    JOINT_HIGH_0 f32 Joint,
    JOINT_HIGH_1 f32 Joint,
    JOINT_HIGH_2 f32 Joint,
    JOINT_HIGH_3 f32 Joint,
    JOINT_HIGH_4 f32 Joint,
    JOINT_HIGH_5 f32 Joint,
    // The impulse each row has applied so far in this quarter of the step (scratch, `tally_step`).
    JOINT_QUARTER_0 f32 Joint,
    JOINT_QUARTER_1 f32 Joint,
    JOINT_QUARTER_2 f32 Joint,
    JOINT_QUARTER_3 f32 Joint,
    JOINT_QUARTER_4 f32 Joint,
    JOINT_QUARTER_5 f32 Joint,
    // The angle of a joint with one free turning axis, counted past a whole turn.
    JOINT_ANGLE f32 Joint,
    // The load that breaks the joint, in newtons along its linear rows and newton metres about its angular rows; zero never.
    // The rotation of frame B in frame A that a JOINT_DRIVE joint's turning motors drive toward, x, y, z, w.
    JOINT_DRIVE_X f32 Joint,
    JOINT_DRIVE_Y f32 Joint,
    JOINT_DRIVE_Z f32 Joint,
    JOINT_DRIVE_W f32 Joint,
    // How soft this joint's limits are past their edge: a spring's frequency in hertz and damping ratio; a zero frequency takes the
    // world's contact stiffness, a rigid stop.
    JOINT_LIMIT_HERTZ f32 Joint,
    JOINT_LIMIT_ZETA f32 Joint,
    JOINT_BREAK_FORCE f32 Joint,
    JOINT_BREAK_TORQUE f32 Joint,
    // The step a joint was last listed in, plus one.
    JOINT_SEEN u32 Joint,
    // The sliding axes of frame A (bits 0 to 2) whose distances one limit measures together: the first of them carries the
    // row, along the line from A's frame to the anchor on B inside their plane. Zero couples nothing.
    JOINT_COUPLE u32 Joint,
    // The axes (bit k for axis k) whose locks give way as springs of their own: their flags hold the motor, not the lock, and the
    // measures still count them as locked, so a hinge's angle is read as one. The sliding axes' frequency and damping ratio, then the
    // turning axes'; read by the facade to put the locks back.
    JOINT_SOFT u32 Joint,
    JOINT_SOFT_LINEAR_HERTZ f32 Joint,
    JOINT_SOFT_LINEAR_ZETA f32 Joint,
    JOINT_SOFT_ANGULAR_HERTZ f32 Joint,
    JOINT_SOFT_ANGULAR_ZETA f32 Joint,
    // The axes (bit k for axis k) whose motors a multibody's tree solve holds as implicit springs, in its direct solve of the
    // joint space, not the joint passes: a stiff chain of them (a rod, a cable) stays stable at any stiffness. Only on a link's
    // joint to its parent, while the tree holds (MB_HELD), and only a force-model motor with no cap on an axis with no limit.
    JOINT_ELASTIC u32 Joint,
    // A multibody joint's rotor inertia on each axis, kg for a slide and kg m^2 for a turn (MuJoCo's armature, Featherstone 2008,
    // section 9.7's reflected rotor inertia): it adds to its coordinate's diagonal of the tree's joint-space inertia. 0 adds none.
    JOINT_ARMATURE_0 f32 Joint,
    JOINT_ARMATURE_1 f32 Joint,
    JOINT_ARMATURE_2 f32 Joint,
    JOINT_ARMATURE_3 f32 Joint,
    JOINT_ARMATURE_4 f32 Joint,
    JOINT_ARMATURE_5 f32 Joint,
    // The speed each axis's rotor turns at, read from the links at the start of a substep, before gravity: the projection holds
    // the rotor to it, as a rotor that nothing in the substep pushes keeps its speed.
    JOINT_ROTOR_0 f32 Joint,
    JOINT_ROTOR_1 f32 Joint,
    JOINT_ROTOR_2 f32 Joint,
    JOINT_ROTOR_3 f32 Joint,
    JOINT_ROTOR_4 f32 Joint,
    JOINT_ROTOR_5 f32 Joint,
    // JOINT_MODE_ bits: how a joint's motors are capped (a motor joint caps its force and its torque as vectors, not per axis).
    JOINT_MODE u32 Joint,
    // The joints this step solves, densely, in paths: a row with a body in SOLVE_VIA goes on from the row before through it.
    SOLVE_JOINTS u32 JointList,
    // The joint whose scratch keeps the sums of this one's island, for the warm start; NONE with no body to move.
    SOLVE_LEAD u32 JointList,
    SOLVE_VIA u32 JointList,
    // The share of its error each listed joint closes in a biased pass.
    SOLVE_SHARE f32 JointList,
    // 1 for a joint of a path solved exactly (SOLVE_SHARE is joint_share), 0 for a loose one: the locks' projection steps an
    // exact path the whole way to the gap its share leaves, and leaves a loose one, of a loop, to the passes (joints.rs,
    // `project_to`).
    SOLVE_EXACT u32 JointList,
    // At the first place of each path: where its slice of NEWTON starts, in words, or NONE when memory could not hold it.
    SOLVE_NEWTON u32 JointList,
    // Where each listed joint goes when the list is put in runs by island, and a place to move the lists through.
    JOINT_ORDER u32 JointList,
    JOINT_TEMP u32 JointList,
    // Where each island's run of the solved joints starts and how long it is, and a cursor the list is filled with.
    ISLAND_JOINT_START u32 BodyList,
    ISLAND_JOINT_COUNT u32 BodyList,
    ISLAND_JOINT_CURSOR u32 BodyList,
    // The couplings' slots in runs by island, and where each island's run starts and how long it is.
    COUPLING_ORDER u32 Coupling,
    ISLAND_COUPLING_START u32 BodyList,
    ISLAND_COUPLING_COUNT u32 BodyList,
    ISLAND_COUPLING_CURSOR u32 BodyList,
    // Rows, measures and factors of the solving joints.
    JOINT_SCRATCH f32 JointScratch,
    // The locks' Newton solves, a slice a path (SOLVE_NEWTON).
    NEWTON f32 Newton,
    // A pair of a triangle mesh or a compound holds no points itself: each triangle or compound child that touches has a
    // part, a pair row of its own off the broad phase's lists, chained from the pair; the chain ends in NONE. A part names
    // its triangle, or the child row of the pair's other side for a compound against a convex shape or against the B
    // compound; PAIR_SUB names the compound child on the other side (A's child of two compounds, the child against a
    // mesh), NONE when there is none.
    PAIR_PART u32 Pair,
    PAIR_CHILD u32 Pair,
    PAIR_SUB u32 Pair,
    // A third word of a part's name: the other side's compound child, for a mesh child of a compound against a compound.
    PAIR_THIRD u32 Pair,
    // A word the contact modifier keeps with a pair (Rapier's manifold `user_data`): 0 when the pair is made, and it stays while the
    // pair does.
    PAIR_USER u32 Pair,
    // A triangle mesh: where its rows start and how many it has, MESH_ bits, the box around it and the radius about the
    // box's centre that holds it. MESH_COLUMNS is 0 for a mesh of triangle rows and a height field's columns of cells
    // otherwise: a height field has vertex rows only, and its triangles follow from its cells (mesh.rs, `end_grid`).
    MESH_FIRST_VERTEX u32 Mesh,
    MESH_VERTICES u32 Mesh,
    MESH_FIRST_TRIANGLE u32 Mesh,
    MESH_TRIANGLES u32 Mesh,
    MESH_FIRST_NODE u32 Mesh,
    MESH_NODES u32 Mesh,
    MESH_FLAGS u32 Mesh,
    MESH_COLUMNS u32 Mesh,
    MESH_BOX_X f32 Mesh,
    MESH_BOX_Y f32 Mesh,
    MESH_BOX_Z f32 Mesh,
    MESH_HALF_X f32 Mesh,
    MESH_HALF_Y f32 Mesh,
    MESH_HALF_Z f32 Mesh,
    MESH_RADIUS f32 Mesh,
    // A closed, outward-wound mesh made solid (MESH_SOLID): its volume, centre of mass, principal moments about it at a density of 1,
    // and the turn of their axes.
    MESH_VOLUME f32 Mesh,
    MESH_COM_X f32 Mesh,
    MESH_COM_Y f32 Mesh,
    MESH_COM_Z f32 Mesh,
    MESH_MOMENT_X f32 Mesh,
    MESH_MOMENT_Y f32 Mesh,
    MESH_MOMENT_Z f32 Mesh,
    MESH_FRAME_X f32 Mesh,
    MESH_FRAME_Y f32 Mesh,
    MESH_FRAME_Z f32 Mesh,
    MESH_FRAME_W f32 Mesh,
    // How far the surface moved in its last refit (deformable meshes): the search and the contact limit reach that much further.
    MESH_MOTION f32 Mesh,
    // The step a deformable mesh's motion was last aimed in (its motion and surface velocity count only in that step) and the
    // collider whose mesh it is.
    MESH_STAMP u32 Mesh,
    MESH_OWNER u32 Mesh,
    // A voxel grid (MESH_VOXELS): its first word, its cells along x, y and z, the cell at its corner (i32 bits) and one
    // cell's size. Cell (i, j, k) spans [i, i + 1] times the size along x, and so on, in the collider's frame.
    VOXEL_FIRST u32 Mesh,
    VOXEL_DIM_X u32 Mesh,
    VOXEL_DIM_Y u32 Mesh,
    VOXEL_DIM_Z u32 Mesh,
    VOXEL_MIN_X u32 Mesh,
    VOXEL_MIN_Y u32 Mesh,
    VOXEL_MIN_Z u32 Mesh,
    VOXEL_SIZE_X f32 Mesh,
    VOXEL_SIZE_Y f32 Mesh,
    VOXEL_SIZE_Z f32 Mesh,
    MESH_VERTEX_X f32 MeshVertex,
    MESH_VERTEX_Y f32 MeshVertex,
    MESH_VERTEX_Z f32 MeshVertex,
    // A triangle's corners, counter-clockwise seen from its front, as indices from the mesh's first vertex; the triangle
    // across each edge (A to B, B to C, C to A) from the mesh's first triangle, NONE for an open edge; two bits an edge of
    // EDGE_ classes; and the tree's order of triangles.
    TRIANGLE_A u32 MeshTriangle,
    TRIANGLE_B u32 MeshTriangle,
    TRIANGLE_C u32 MeshTriangle,
    TRIANGLE_ACROSS_0 u32 MeshTriangle,
    TRIANGLE_ACROSS_1 u32 MeshTriangle,
    TRIANGLE_ACROSS_2 u32 MeshTriangle,
    TRIANGLE_EDGES u32 MeshTriangle,
    TRIANGLE_ORDER u32 MeshTriangle,
    // The tree's nodes: a box, then the first child and 0, or a leaf's first place in TRIANGLE_ORDER and its count.
    NODE_MIN_X f32 MeshNode,
    NODE_MIN_Y f32 MeshNode,
    NODE_MIN_Z f32 MeshNode,
    NODE_MAX_X f32 MeshNode,
    NODE_MAX_Y f32 MeshNode,
    NODE_MAX_Z f32 MeshNode,
    NODE_FIRST u32 MeshNode,
    NODE_COUNT u32 MeshNode,
    // Four cells a word, a byte each from the low end: bit 0 filled, bits 1 to 6 whether the cell across each face is
    // filled, faces in a box's order (+x, -x, +y, -y, +z, -z), across a coupled grid's border too (voxel.rs).
    VOXEL_WORD u32 Voxel,
    // The couplings (src/couplings.rs), COUPLING_WORDS words each, read as structs.
    COUPLINGS f32 Coupling,
    // The points of every path and the boxes of their spans, in ranges of words (src/couplings.rs).
    PATH_WORD f32 PathPoint,
    // The tree broad phase's nodes: a box, the parent, the two children and, for a leaf, the collider; a free node's parent is the next free.
    TREE_MIN_X f32 BroadNode,
    TREE_MIN_Y f32 BroadNode,
    TREE_MIN_Z f32 BroadNode,
    TREE_MAX_X f32 BroadNode,
    TREE_MAX_Y f32 BroadNode,
    TREE_MAX_Z f32 BroadNode,
    TREE_PARENT u32 BroadNode,
    TREE_LEFT u32 BroadNode,
    TREE_RIGHT u32 BroadNode,
    TREE_COLLIDER u32 BroadNode,
    // Scratch for building a batch of leaves into the tree.
    TREE_SCRATCH u32 BroadNode,
}

/// Rows every column of a class is padded to, so each column stays on a 16-byte boundary.
#[inline]
pub fn padded(rows: u32) -> u32 {
    (rows + 3) & !3
}

/// Byte offset of each column from the world's base and the bytes of the whole world; None past 32-bit offsets.
pub fn offsets(start: u32, capacity: &[u32; ROW_CLASSES]) -> Option<([u32; COLUMNS], u32)> {
    let mut at = start as u64;
    let mut out = [0; COLUMNS];
    let mut column = 0;
    while column < COLUMNS {
        out[column] = at as u32;
        at += padded(capacity[COLUMN_ROWS[column] as usize]) as u64 * 4;
        if at > u32::MAX as u64 {
            return None;
        }
        column += 1;
    }
    Some((out, at as u32))
}

/// Points a manifold holds.
pub const MANIFOLD: usize = 4;

/// The rows of every class for `bodies`, `colliders` and `pairs`, keeping the hull and mesh rows a world already has room
/// for.
pub fn capacities(bodies: u32, colliders: u32, pairs: u32, hulls: [u32; 4], joints: u32, meshes: [u32; 5], couplings: u32, paths: u32, newton: u32) -> [u32; ROW_CLASSES] {
    let [hull, vertices, edges, faces] = hulls;
    let [mesh, mesh_vertices, triangles, nodes, words] = meshes;
    [
        bodies,
        colliders,
        colliders * 2,
        pairs,
        (pairs * 2).next_power_of_two(),
        bodies,
        pairs * MANIFOLD as u32,
        hull,
        vertices,
        edges,
        faces,
        joints,
        joints,
        joints * JOINT_WORDS,
        mesh,
        mesh_vertices,
        triangles,
        nodes,
        words,
        couplings,
        paths,
        // The tree broad phase's nodes: a leaf for each collider and one inner node for each pair of them, with a spare.
        colliders * 2 + 2,
        newton,
    ]
}

/// The hull rows of a capacity.
#[inline]
pub fn hull_capacity(c: &[u32; ROW_CLASSES]) -> [u32; 4] {
    [c[7], c[8], c[9], c[10]]
}

/// The mesh rows of a capacity: meshes, vertices, triangles, tree nodes and voxel words.
#[inline]
pub fn mesh_capacity(c: &[u32; ROW_CLASSES]) -> [u32; 5] {
    [c[14], c[15], c[16], c[17], c[18]]
}

/// Most bodies and colliders one world holds.
pub const MAX_BODIES: u32 = 1 << 22;
pub const MAX_COLLIDERS: u32 = 1 << 22;
/// Words of COUPLINGS a coupling takes.
pub const COUPLING_WORDS: u32 = (core::mem::size_of::<crate::couplings::Coupling>() / 4) as u32;

/// Words of JOINT_SCRATCH a joint takes: 64 for its rows and measures, then doubles, 36 of inverse, 36 of link, 6 of right side,
/// 6 of what the pushing pass gave, 4 more, and 18 for a multibody link's implicit springs (multibody.rs, G_AT, V_AT, W_AT),
/// then from JOINT_TAUT 12 words, the inverse inertia its rows turn each of its two bodies by (joints.rs, `taut_inertia`),
/// and 4 for what its sliding locks carried through the substep before; from JOINT_LOCK_START 122 words, its rows and its
/// bodies' poses at the substep's start and the discrete gradient read since (joints.rs, `LockStart`), and from JOINT_STEP 20,
/// the step the projection last moved it by, for the line search (joints.rs, `project_to`).
pub const JOINT_WORDS: u32 = JOINT_STEP + 20;
pub const JOINT_LOCK_START: u32 = JOINT_TAUT + 16;
pub const JOINT_STEP: u32 = JOINT_LOCK_START + 124;
pub const JOINT_TAUT: u32 = 64 + 2 * (36 + 36 + 6 + 36 + 6 + 4 + 18);
/// Most joints one world holds.
pub const MAX_JOINTS: u32 = 1 << 22;
/// Pairs the broad phase can hold; its table then fills 2^30 slots and its points 2^31 rows.
pub const MAX_PAIRS: u32 = 1 << 29;
/// Edges of a hull's largest face: the clipper's buffers are sized by it, and left unwritten until used. 256 holds the cap of
/// a 256-sided cylinder in one face; contact ids give a face's edges 8 bits.
pub const MAX_FACE_EDGES: u32 = 256;

// Values of the COLLIDER_SHAPE column. A, B, C hold the size: a ball's radius; a box's half extents; a capsule's radius
// and half the length of its core along local Y. A hull has its row in COLLIDER_HULL and no size.
pub const SHAPE_BALL: u32 = 0;
pub const SHAPE_BOX: u32 = 1;
pub const SHAPE_CAPSULE: u32 = 2;
pub const SHAPE_HULL: u32 = 3;
/// A triangle mesh or a height field: its row in COLLIDER_HULL, no size, no volume. It touches every other shape but a
/// mesh.
pub const SHAPE_TRIMESH: u32 = 4;
/// Convex children welded into one collider: COLLIDER_HULL holds the first child, a collider row off the broad phase and
/// off its body's chain, and each child's COLLIDER_NEXT the next (NONE ends it). A child keeps its pose in the body's
/// frame and its own fat box; the compound's box holds them all. No size of its own.
pub const SHAPE_COMPOUND: u32 = 5;
/// A cylinder along local Y, its origin at half height: A its radius, B its half height, C its border radius (Rapier's
/// `cylinder` and `roundCylinder`, the border outside A and B).
pub const SHAPE_CYLINDER: u32 = 6;
/// A cone along local Y, its apex at +B and its base disk of radius A at -B, C its border radius (Rapier's `cone` and
/// `roundCone`).
pub const SHAPE_CONE: u32 = 7;
/// A half space: A, B, C the unit normal out of the solid in the collider's frame, the plane through its origin (Rapier's
/// `HalfSpace`). No volume; see halfspace.rs.
pub const SHAPE_HALFSPACE: u32 = 8;

/// MESH_FLAGS: contacts on a triangle's inner edges keep to the normals the surface allows (fixInternalEdges).
pub const MESH_FIX_EDGES: u32 = 1;
/// MESH_FLAGS: a voxel grid, no vertices or triangles: its cells are in VOXEL_WORD rows from VOXEL_FIRST. It meets what a
/// mesh meets, and other grids too.
pub const MESH_VOXELS: u32 = 2;
/// MESH_FLAGS: a closed surface with its outside known, so a point is inside it when a ray from the point leaves through an
/// odd number of triangles: point queries and rays from inside (Rapier's `TriMeshFlags.ORIENTED`).
pub const MESH_ORIENTED: u32 = 4;
/// MESH_FLAGS: the vertices may move after the mesh is made (`TriMeshFlags.DEFORMABLE`): `refit_mesh` follows them with the
/// tree, the boxes and the edge classes, with no rebuild.
pub const MESH_DEFORMABLE: u32 = 8;
/// MESH_FLAGS: a deformable mesh holds targets for its vertices (the second block of its vertex rows) that the end of the
/// step moves it to; its third block holds the velocity of each vertex in the meantime.
pub const MESH_AIMED: u32 = 16;
/// MESH_FLAGS: a closed mesh wound outwards has a volume: `end_mesh` works out its mass properties (Rapier's trimesh mass from the
/// volume it encloses), and a collider on it has mass by its density.
pub const MESH_SOLID: u32 = 32;
/// TRIANGLE_EDGES, two bits an edge: open (no triangle across), convex, concave, or flat.
pub const EDGE_OPEN: u32 = 0;
pub const EDGE_CONVEX: u32 = 1;
pub const EDGE_CONCAVE: u32 = 2;
pub const EDGE_FLAT: u32 = 3;

// How two colliders mix a surface property: a pair takes the larger number of its two rules. COLLIDER_COMBINE holds the friction
// rule in bits 0, 1 and 4 and the restitution rule in bits 2, 3 and 5 (the third bit of each came later, so the first two sit
// where they always did); `friction_rule` and `restitution_rule` read them whole.
pub const COMBINE_AVERAGE: u32 = 0;
pub const COMBINE_MIN: u32 = 1;
pub const COMBINE_MULTIPLY: u32 = 2;
pub const COMBINE_MAX: u32 = 3;
pub const COMBINE_CLAMPED_SUM: u32 = 4;
pub const COMBINE_GEOMETRIC_MEAN: u32 = 5;

/// The friction rule of a COLLIDER_COMBINE word.
#[inline(always)]
pub const fn friction_rule(bits: u32) -> u32 {
    (bits & 3) | ((bits >> 2) & 4)
}

/// The restitution rule of a COLLIDER_COMBINE word.
#[inline(always)]
pub const fn restitution_rule(bits: u32) -> u32 {
    ((bits >> 2) & 3) | ((bits >> 3) & 4)
}

/// A COLLIDER_COMBINE word for a friction rule and a restitution rule.
#[inline(always)]
pub const fn combine_bits(friction: u32, restitution: u32) -> u32 {
    (friction & 3) | ((restitution & 3) << 2) | ((friction & 4) << 2) | ((restitution & 4) << 3)
}

// Bits of the FLAGS column.
pub const ALIVE: u32 = 1;
/// Two bits of body kind; `FIXED` is zero, so a fresh row never moves.
pub const KIND: u32 = 3 << 1;
pub const FIXED: u32 = 0;
pub const DYNAMIC: u32 = 1 << 1;
pub const KINEMATIC_POSITION: u32 = 2 << 1;
pub const KINEMATIC_VELOCITY: u32 = 3 << 1;
/// World axes a body may not move along or turn about: X, Y, Z in three consecutive bits each.
pub const LOCK_LINEAR_X: u32 = 1 << 3;
pub const LOCK_LINEAR: u32 = 7 << 3;
pub const LOCK_ANGULAR_X: u32 = 1 << 6;
pub const LOCK_ANGULAR: u32 = 7 << 6;
/// Asleep: on no list a step walks. Fixed bodies never are.
pub const SLEEPING: u32 = 1 << 9;
/// May go to sleep; a body without it keeps its island awake.
pub const CAN_SLEEP: u32 = 1 << 10;
/// Out of the world: on no list, touching nothing, its joints at rest.
pub const DISABLED: u32 = 1 << 11;
/// A kinematic body still for the sleep window: it reads asleep, as Rapier's does, though it stays on the awake list, since a
/// script may give it speed at any time. It moves and wakes nothing while still, so this changes no result.
pub const RESTING: u32 = 1 << 12;
/// Continuous collision on (Rapier's `ccd_enabled`), see ccd.rs.
pub const CCD: u32 = 1 << 13;
/// Set by the last step's CCD pass on the bodies it checked (`is_ccd_active`).
pub const CCD_ACTIVE: u32 = 1 << 14;
/// Asked to sleep (`sleep`): ready at once, whatever the pose was pushed through, until it sleeps or wakes.
pub const ASKED_TO_SLEEP: u32 = 1 << 15;
/// The gyroscopic term is off for this body (Rapier's default; here the term is on unless this bit is set).
pub const NO_GYROSCOPIC: u32 = 1 << 16;
/// Taken out of the world by the step because its numbers left the range (see `check_range`); stays set, with DISABLED.
pub const QUARANTINED: u32 = 1 << 17;
/// A kinematicPosition body that reaches its target at a velocity (TARGET_LINEAR_X, TARGET_ANGULAR_X), moving through the
/// step along the cubic of its pose, its target and its speeds at both ends (`World::smooth_velocity`), not at one speed.
pub const SMOOTH_PATH: u32 = 1 << 18;
/// Run the CCD sweep on every awake step, including motion below the usual thickness threshold.
pub const CCD_EVERY_STEP: u32 = 1 << 19;

// Bits of the COLLIDER_FLAGS column.
/// Sees overlaps and pushes nothing.
pub const COLLIDER_SENSOR: u32 = 1;
/// Touches nothing and is seen by nothing.
pub const COLLIDER_OFF: u32 = 2;
/// Bits 2 to 7 of COLLIDER_FLAGS: which pairs of body kinds the collider takes part in, each bit flipping the default
/// (Rapier's `ActiveCollisionTypes`): a pair of colliders is made when both want its kind. The bits are dynamic with
/// dynamic, dynamic with kinematic, dynamic with fixed, kinematic with kinematic, kinematic with fixed and fixed with
/// fixed; the default is the first three.
pub const COLLIDER_TYPES_SHIFT: u32 = 2;
pub const COLLIDER_TYPES: u32 = 63 << COLLIDER_TYPES_SHIFT;
/// Bit 8 of COLLIDER_FLAGS: a pair this collider is in is shown to the contact modifier (Rapier's `MODIFY_SOLVER_CONTACTS`)
/// after its friction and bounce are set and before it is solved. The modifier may change the pair's friction, bounce
/// and normal, or clear its contacts.
pub const COLLIDER_MODIFY: u32 = 1 << 8;
/// Bits 9 and 10 of COLLIDER_FLAGS: the world's pair filter is not asked about a solid pair, or about a pair with a sensor,
/// unless one of the two colliders leaves the bit clear (Rapier's `FILTER_CONTACT_PAIRS` and `FILTER_INTERSECTION_PAIRS`,
/// reversed so that clear, the default, asks).
pub const COLLIDER_NO_CONTACT_FILTER: u32 = 1 << 9;
pub const COLLIDER_NO_INTERSECTION_FILTER: u32 = 1 << 10;
/// Bit 11 of COLLIDER_FLAGS: the collider's mass properties are the COLLIDER_OWN_ columns, not its shape's at its density.
pub const COLLIDER_OWN_SOLID: u32 = 1 << 11;
/// Bits 12 and 13 of COLLIDER_FLAGS: the collider's collision groups, or its solver groups, test by `Or` in place of `And`
/// (Rapier's `InteractionTestMode`); a pair uses `Or` only when both of its colliders ask for it.
pub const COLLIDER_GROUPS_OR: u32 = 1 << 12;
pub const COLLIDER_SOLVER_OR: u32 = 1 << 13;
/// Bits 14 and 15 of COLLIDER_FLAGS: the collider's collision groups, or its solver groups, are 32 bits wide: the upper
/// halves are in COLLIDER_GROUPS_HI (or COLLIDER_SOLVER_GROUPS_HI).
pub const COLLIDER_GROUPS_WIDE: u32 = 1 << 14;
pub const COLLIDER_SOLVER_WIDE: u32 = 1 << 15;
/// Bit 16 of COLLIDER_FLAGS: a hull part of a compound whose internal edges are fixed (`World::fix_compound_cuts`): contacts on its
/// cut faces are dropped, and on the edges of its cuts clamped to the outline.
pub const COLLIDER_CUTS: u32 = 1 << 16;
/// Bit 17 of COLLIDER_FLAGS: a read-only observer needs this pair's contact geometry before each solve.
pub const COLLIDER_OBSERVE: u32 = 1 << 17;
pub const TYPES_DEFAULT: u32 = 7;

// Bits of the PAIR_FLAGS column.
/// It touched at the end of the last step that looked at it.
pub const PAIR_TOUCHING: u32 = 1;
/// A pair that is not solved overlaps: a sensor, or solver groups that do not meet.
pub const PAIR_OVERLAP: u32 = 2;
/// In this step's solve the first body, or the second, is a wall to the other.
pub const PAIR_A_RULES: u32 = 4;
pub const PAIR_B_RULES: u32 = 8;
/// A part of a mesh pair: off the broad phase's lists, solved like any pair, silent in events.
pub const PAIR_IS_PART: u32 = 16;
/// Within a narrow phase only: a pair found on a thread lost its contacts, and `narrow_finish` wakes its bodies.
pub const PAIR_WAKES: u32 = 32;
/// Set through one substep's solve: a point of the pair strikes a body that touches a third, still apart, and the strike pass
/// (`collide_pairwise`) found it does not close this substep, so the pass and not the contact solve strikes it when it does.
/// 32 is a mesh part's own bit (mesh.rs).
pub const PAIR_STRIKE_LATER: u32 = 64;
/// Set by a strike piece that found the pair again (strike.rs): the points it replaced touched or held a load, so the step's
/// events count the pair as touching though its last piece's points are apart (a bullet that struck and left within a step).
pub const PAIR_STRUCK: u32 = 128;

// Top bits of an event's first word, over the collider's row.
pub const EVENT_STARTED: u32 = 1 << 31;
pub const EVENT_SENSOR: u32 = 1 << 30;
pub const EVENT_COLLIDER: u32 = (1 << 30) - 1;
/// The top bit of an event's second word: the stop is because a collider (or its body) was removed, Rapier's
/// `CollisionEventFlags::REMOVED`. The collider row is the word below it.
pub const EVENT_REMOVED: u32 = 1 << 31;

// Bits of the COLLIDER_STATE column.
/// Its ends are in the sorted lists.
pub const IN_BROAD: u32 = 1;
/// Waiting in the pending chain for the next step.
pub const PENDING: u32 = 2;
/// Gone from its body; the next step drops its ends and pairs and frees the row.
pub const REMOVED: u32 = 4;
/// Within a broad phase only: `broad_refresh` fitted this collider's box again, and `broad_finish` lists it as moved.
pub const MOVED: u32 = 8;
/// Joining the lists in this step.
pub const JOINING: u32 = 8;

// Bits of the JOINT_FLAGS column. Each of the first four is six bits, one an axis in the order of the JOINT_ axis columns.
/// The axis does not move.
pub const JOINT_LOCK: u32 = 1;
/// The axis stays between JOINT_MIN and JOINT_MAX.
pub const JOINT_LIMIT: u32 = 1 << 6;
/// A motor drives the axis.
pub const JOINT_MOTOR_ON: u32 = 1 << 12;
/// That motor's gains are in force units; otherwise they are per unit of effective mass, so its load does not change them.
pub const JOINT_MOTOR_FORCE: u32 = 1 << 18;
pub const JOINT_ALIVE: u32 = 1 << 24;
/// The two bodies may collide with each other.
pub const JOINT_CONTACTS: u32 = 1 << 25;
/// A cone: the first turning axis is the twist about frame X, the second how far past its swing limit frame B's X stands.
pub const JOINT_CONE: u32 = 1 << 26;
/// The first axis is the line between the anchors, and what it measures is their distance: a rope's limit, a spring's motor.
pub const JOINT_DISTANCE: u32 = 1 << 27;
/// A body of the joint is out of the world, so nothing solves the joint.
pub const JOINT_OFF: u32 = 1 << 28;
/// The joint was loaded past its break force or torque: it solves nothing and keeps its bodies from nothing.
pub const JOINT_BROKEN: u32 = 1 << 29;
/// The three turning motors drive frame B toward JOINT_DRIVE_ in frame A, whatever the joint's own turning rows measure: a
/// cone's rows are its twist and swing, so its rotation motor cannot ride on them.
pub const JOINT_DRIVE: u32 = 1 << 30;
/// The caller switched the joint off (`joint.enabled = false`): it solves nothing until switched on, and its bodies keep the
/// contact rule the joint gave them.
pub const JOINT_DISABLED: u32 = 1 << 31;
/// JOINT_MODE: the three sliding motors' impulse is capped as one vector at axis 0's cap, and the three turning motors' at axis
/// 3's (Box2D's motor joint, Catto 2011), so a pull on a slant is no stronger than one along an axis.
pub const JOINT_MODE_VECTOR_CAPS: u32 = 1;
/// Any reason a joint solves nothing.
pub const JOINT_IDLE: u32 = JOINT_OFF | JOINT_BROKEN | JOINT_DISABLED;

/// The columns that hold the order a step solves in, rebuilt every step from the world's state: the pairs and joints it
/// solves, the impacts it found, the islands it numbered, the solving joints' scratch, which is indexed by place in
/// their list, the rotor speeds read at each substep's start, the locks' Newton solves and what each body's speeds were and
/// what the springs changed of them in the substep. `World::hash` leaves them out; `World::arena_hash` does not.
pub const SCRATCH: [usize; 90] = [
    BODY_COLOUR, PAIR_COLOUR, SOLVE_ORDER, PAIR_PLACE,
    ISLAND_LEVEL, ISLAND_STAMP, MB_HELD, ISLAND_SUBSTEPS,
    SOLVE_PAIRS, IMPACTS, ISLAND_BODIES, ISLAND_LEAD, ISLAND_START, ISLAND_COUNT, ISLAND_READY, ISLAND_PASSES, SOLVE_JOINTS,
    SOLVE_LEAD, SOLVE_VIA, SOLVE_SHARE, ISLAND_PAIR_START, ISLAND_PAIR_COUNT, ISLAND_PAIR_CURSOR, JOINT_ORDER, JOINT_TEMP, ISLAND_JOINT_START,
    ISLAND_JOINT_COUNT, ISLAND_JOINT_CURSOR, COUPLING_ORDER, ISLAND_COUPLING_START, ISLAND_COUPLING_COUNT, ISLAND_COUPLING_CURSOR, MB_STAMP,
    TILT_MASS, TILT_SUPPORTS, TILT_Y, TILT_G, TILT_A, TILT_BASE, TILT_TOP, TILT_TOPS, PAIR_TILT_GAIN, PAIR_TILT_UNHELD, TILT_PAIRS, TILT_TEMP,
    JOINT_ROTOR_0, JOINT_ROTOR_1, JOINT_ROTOR_2, JOINT_ROTOR_3, JOINT_ROTOR_4, JOINT_ROTOR_5, SOLVE_NEWTON, NEWTON, SOLVE_EXACT,
    MID_START_X, MID_START_Y, MID_START_Z, MID_START_SPIN_X, MID_START_SPIN_Y, MID_START_SPIN_Z,
    SPRING_CHANGE_X, SPRING_CHANGE_Y, SPRING_CHANGE_Z, SPRING_CHANGE_SPIN_X, SPRING_CHANGE_SPIN_Y, SPRING_CHANGE_SPIN_Z,
    LOCK_SUM_0, LOCK_SUM_1, LOCK_SUM_2, LOCK_SUM_3, LOCK_SUM_4, LOCK_SUM_5, LOCK_SUM_6, LOCK_SUM_7, LOCK_SUM_8, LOCK_SUM_9,
    LOCK_SUM_10, LOCK_SUM_11, JOINT_QUARTER_0, JOINT_QUARTER_1, JOINT_QUARTER_2, JOINT_QUARTER_3, JOINT_QUARTER_4, JOINT_QUARTER_5,
    PAIR_PATCH_NEXT, PAIR_PATCH_TAIL, PATCH_LIST, PATCH_TEMP, PATCH_SIGN, CONTACT_CUT,
];

/// The scratch columns no step carries into the next: every word of them is written inside a step before it is read there, so
/// they are workspace, not history. A snapshot of the world's state and what it carries (the framework's `extraState`) leaves
/// them out, as their size may grow inside a step (NEWTON, sized for the paths' lock rows by `place_newton`): a snapshot taken
/// before that growth still names the same regions after it.
pub const WORKSPACE: [usize; 1] = [NEWTON];
// Workspace is scratch: the state hash leaves it out as it does all scratch.
const _: () = {
    let mut i = 0;
    while i < WORKSPACE.len() {
        let (mut j, mut found) = (0, false);
        while j < SCRATCH.len() {
            found |= SCRATCH[j] == WORKSPACE[i];
            j += 1;
        }
        assert!(found);
        i += 1;
    }
};
