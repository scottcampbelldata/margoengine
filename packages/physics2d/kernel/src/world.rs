// The 2D world: bodies, the shapes on them, the contacts between shapes, and the step. A step finds candidate pairs by
// sweep and prune over fat boxes (kernel-common, PK38), builds each awake pair's manifold (manifold.rs), joins bodies
// touching each other into islands, wakes an island any awake body touches, solves the awake contacts (solver.rs), then
// lets an island sleep once every body in it has been slow for the sleep time.
//
// Everything runs in an order that depends on the ids alone: shapes and bodies by index, pairs and contacts sorted by
// their shape ids, so two worlds built the same way step the same, bit for bit.
use alloc::vec::Vec;
use margoengine_physics_kernel_common::broad::{Bounds, SweepPrune};
use margoengine_physics_kernel_common::tree::Tree;
use margoengine_physics_kernel_common::island::{UnionFind, sleep_tick};

use crate::error::PhysicsError;
use crate::joint::{Joint, JointDef, JointKind, Motor};
use crate::manifold::{Manifold, collide_coherent_trusted, collide_four_trusted, reference_flip, validate_collision_core, validate_collision_pose};
use crate::mass::{MassData, checked_mass_of};
use crate::math::{Rot, V2, Xf, sqrt, v2};
use crate::shape::{Core, LINEAR_SLOP};
use crate::seams::fit_to_seams;
use crate::smooth::{CHAIN_WELD, collide_smooth_trusted};
use crate::solver;

/// How far apart two shapes may be and still get contact points: a gap the solver closes within a substep.
pub const SPECULATIVE: f32 = 4.0 * LINEAR_SLOP;
/// How far a fat box reaches past its shape, so a slow body keeps its box, and so its pairs, for many steps.
pub const BOX_MARGIN: f32 = 0.1;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// Never moves.
    Static,
    /// Moves at the velocity it is given, pushes and is never pushed.
    Kinematic,
    /// Moved by gravity, forces and contacts.
    Dynamic,
}

#[derive(Clone, Copy, Debug)]
pub struct BodyDef {
    pub kind: Kind,
    /// Where the body's origin is, and its rotation.
    pub position: V2,
    pub rotation: Rot,
    pub linear_velocity: V2,
    pub angular_velocity: f32,
    /// Fractions of the speed lost a second, applied implicitly: v / (1 + h d) each substep.
    pub linear_damping: f32,
    pub angular_damping: f32,
    pub gravity_scale: f32,
    pub can_sleep: bool,
    /// No turning: infinite inertia.
    pub fixed_rotation: bool,
    /// Continuous collision detection against everything it can tunnel through (ccd.rs).
    pub ccd: bool,
    /// In a contact with a body of lower dominance, a body acts as if it had infinite mass.
    pub dominance: i8,
    /// How far apart shapes of this body still get contact points, in metres, when that is more than the world's own
    /// margin (`SPECULATIVE`): a fast body's contacts reach one step ahead, so the solver stops it at what it would hit.
    pub soft_ccd: f32,
}

impl Default for BodyDef {
    fn default() -> Self {
        BodyDef {
            kind: Kind::Dynamic,
            position: V2::ZERO,
            rotation: Rot::IDENTITY,
            linear_velocity: V2::ZERO,
            angular_velocity: 0.0,
            linear_damping: 0.0,
            angular_damping: 0.0,
            gravity_scale: 1.0,
            can_sleep: true,
            fixed_rotation: false,
            ccd: false,
            dominance: 0,
            soft_ccd: 0.0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Body {
    pub kind: Kind,
    /// The pose of the body's origin, its position rounded from `exact_center` after each step.
    pub xf: Xf,
    /// The centre of mass in world space, rounded, and in the body's frame.
    pub center: V2,
    pub local_center: V2,
    /// The centre of mass in world space in doubles: the position the step moves. Everything else works relative to a
    /// pair's first body, so a pile 10 km out steps as one at the origin, where floats alone would move it in steps of
    /// a millimetre (the float spacing at 1e4).
    pub exact_center: [f64; 2],
    pub linear_velocity: V2,
    pub angular_velocity: f32,
    pub mass: f32,
    pub inv_mass: f32,
    pub inertia: f32,
    pub inv_inertia: f32,
    /// The farthest any shape reaches from the centre of mass: turning at w moves a point at most w times this.
    pub extent: f32,
    pub linear_damping: f32,
    pub angular_damping: f32,
    pub gravity_scale: f32,
    /// The most the body may turn at, in radians a second; 0 for no limit (the default: a fast spinner is swept by continuous
    /// collision, so Rapier's default cap is not needed).
    pub max_angular_speed: f32,
    /// Solver passes the body's island takes beyond the world's, each substep (Rapier's additional solver iterations); 0 for none. An
    /// island runs the most any of its awake bodies asks for, on its contacts and joints only.
    pub extra_passes: u32,
    /// Substeps the body's island takes beyond the world's, each step (Rapier's additional solver iterations); 0 for none. An island runs the
    /// most any of its awake bodies asks for, finer than the rest of the world.
    pub extra_substeps: u32,
    pub can_sleep: bool,
    pub fixed_rotation: bool,
    pub ccd: bool,
    pub dominance: i8,
    pub soft_ccd: f32,
    /// Mass added to what the shapes weigh; the inertia grows in proportion (a heavier body of the same build).
    pub additional_mass: f32,
    /// A solid added to the shapes' as it is, not in proportion: its mass, its centre in the body's frame and its inertia about that centre.
    pub extra_solid: Option<(f32, V2, f32)>,
    /// A force and a torque that act every step until reset.
    pub force: V2,
    pub torque: f32,
    /// Where a position-driven kinematic body is to be at the end of the next step.
    pub next_target: Option<(V2, Rot)>,
    pub awake: bool,
    /// False takes the body out of the simulation: it keeps its pose and velocity, moves and wakes nothing, touches nothing, is
    /// found by no query and its joints rest, until it is enabled again.
    pub enabled: bool,
    pub sleep_time: f32,
    pub shapes: Vec<u32>,
    /// A removed body keeps its slot, as a static body with no shapes, until a new body takes it.
    pub dead: bool,
}

impl Body {
    /// The body's origin in doubles.
    #[inline]
    pub fn exact_origin(&self) -> [f64; 2] {
        let offset = self.xf.q.apply(self.local_center);
        [self.exact_center[0] - offset.x as f64, self.exact_center[1] - offset.y as f64]
    }
    /// The offset from `from` to this body's centre of mass, rounded once.
    #[inline]
    pub fn center_from(&self, from: [f64; 2]) -> V2 {
        v2((self.exact_center[0] - from[0]) as f32, (self.exact_center[1] - from[1]) as f32)
    }
    /// The rounded centre and origin from the exact centre.
    #[inline]
    pub(crate) fn round_pose(&mut self) {
        let origin = self.exact_origin();
        self.center = v2(self.exact_center[0] as f32, self.exact_center[1] as f32);
        self.xf.p = v2(origin[0] as f32, origin[1] as f32);
    }
    /// Whether gravity and contacts move it.
    #[inline]
    pub fn is_dynamic(&self) -> bool {
        self.kind == Kind::Dynamic
    }
    /// The speed the sleep test reads: the fastest any point of the body moves, to first order.
    #[inline]
    pub fn sleep_speed(&self) -> f32 {
        self.linear_velocity.length().max(self.angular_velocity.abs() * self.extent)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ShapeDef {
    /// Kilograms per square metre.
    pub density: f32,
    pub friction: f32,
    pub restitution: f32,
    /// Collision groups: memberships in the high 16 bits, the filter in the low 16. Two shapes meet when each one's
    /// filter holds a membership of the other.
    pub groups: u32,
    /// Solver groups, laid out as `groups`: a pair whose solver groups do not meet still reports contacts but pushes
    /// nothing.
    pub solver_groups: u32,
    /// A sensor reports overlaps and pushes nothing.
    pub sensor: bool,
    /// `EVENT_COLLISION` and `EVENT_CONTACT_FORCE`: which events the shape asks for. A pair reports when either asks.
    pub events: u8,
    /// The pairs of body kinds this shape meets, `ACTIVE_*` bits; a pair of shapes needs both to allow it.
    pub active_types: u8,
    /// A contact force event fires above this total force.
    pub force_threshold: f32,
    /// For a chain: only the side its segments' right-hand normals point to is solid (a one-way platform or a one-sided
    /// terrain); a body on the other side passes.
    pub one_sided: bool,
    /// `HOOK_FILTER`, `HOOK_CONTACT` and `HOOK_INTERSECTION`: ask the world's hook about the pairs this shape is in.
    pub hooks: u8,
    /// How a contact combines this shape's friction with the other's (`COMBINE_*`); of two shapes' rules the later in that
    /// list wins, as Rapier's `CoefficientCombineRule` does. Default `COMBINE_AVERAGE`.
    pub friction_rule: u8,
    /// The same for restitution.
    pub restitution_rule: u8,
    /// Rapier's contact skin, m: contacts start this much farther out and the solver holds the shape this far off what
    /// it touches (two shapes rest the sum of their skins apart). Default 0.
    pub skin: f32,
}

/// How a shape's mass is found (Rapier's collider mass properties): from its density and area, a mass of its own with the
/// outline's centre and the inertia of the outline at that mass, or a mass, centre (in the body's frame) and inertia
/// about it as given.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MassMode {
    Density,
    Mass(f32),
    Props { mass: f32, center: V2, inertia: f32 },
}

/// Combine rules of `ShapeDef::friction_rule` and `restitution_rule`, in the order a pair picks between two (the later
/// wins): the mean, the smaller, the product, the larger, the sum held to 0 to 1, the square root of the product.
pub const COMBINE_AVERAGE: u8 = 0;
pub const COMBINE_MIN: u8 = 1;
pub const COMBINE_MULTIPLY: u8 = 2;
pub const COMBINE_MAX: u8 = 3;
pub const COMBINE_CLAMPED_SUM: u8 = 4;
pub const COMBINE_GEOMETRIC_MEAN: u8 = 5;
/// The last combine rule.
pub const COMBINE_LAST: u8 = COMBINE_GEOMETRIC_MEAN;

/// Two shapes' coefficients combined by the later of their two rules.
pub fn combine(a: f32, rule_a: u8, b: f32, rule_b: u8) -> f32 {
    match rule_a.max(rule_b) {
        COMBINE_MIN => a.min(b),
        COMBINE_MULTIPLY => a * b,
        COMBINE_MAX => a.max(b),
        COMBINE_CLAMPED_SUM => (a + b).clamp(0.0, 1.0),
        COMBINE_GEOMETRIC_MEAN => crate::solver::sqrt_product(a, b),
        // Halves first: two coefficients near f32::MAX average to a finite number.
        _ => 0.5 * a + 0.5 * b,
    }
}

/// `ShapeDef::hooks` bits: the hook may veto a pair of solids, may change a pair's contact, and may veto a pair with a sensor in it.
pub const HOOK_FILTER: u8 = 1;
pub const HOOK_CONTACT: u8 = 2;
/// The hook may veto a pair that has a sensor in it (Rapier's intersection pair filter); `HOOK_FILTER` is asked of the pairs that have none.
pub const HOOK_INTERSECTION: u8 = 4;

/// `ShapeDef::events` bits.
pub const EVENT_COLLISION: u8 = 1;
pub const EVENT_CONTACT_FORCE: u8 = 2;
/// `ShapeDef::active_types` bits, one for each pair of body kinds.
pub const ACTIVE_DYNAMIC_DYNAMIC: u8 = 1;
pub const ACTIVE_DYNAMIC_KINEMATIC: u8 = 2;
pub const ACTIVE_DYNAMIC_FIXED: u8 = 4;
pub const ACTIVE_KINEMATIC_KINEMATIC: u8 = 8;
pub const ACTIVE_KINEMATIC_FIXED: u8 = 16;
pub const ACTIVE_FIXED_FIXED: u8 = 32;
pub const ACTIVE_DEFAULT: u8 = ACTIVE_DYNAMIC_DYNAMIC | ACTIVE_DYNAMIC_KINEMATIC | ACTIVE_DYNAMIC_FIXED;
pub const ACTIVE_ALL: u8 = ACTIVE_DEFAULT | ACTIVE_KINEMATIC_KINEMATIC | ACTIVE_KINEMATIC_FIXED | ACTIVE_FIXED_FIXED;

impl Default for ShapeDef {
    fn default() -> Self {
        ShapeDef {
            density: 1.0,
            friction: 0.6,
            restitution: 0.0,
            groups: u32::MAX,
            solver_groups: u32::MAX,
            sensor: false,
            events: 0,
            active_types: ACTIVE_DEFAULT,
            force_threshold: 0.0,
            one_sided: false,
            hooks: 0,
            friction_rule: COMBINE_AVERAGE,
            restitution_rule: COMBINE_AVERAGE,
            skin: 0.0,
        }
    }
}

/// Whether two group words meet: each one's filter (low 16 bits) holds a membership (high 16 bits) of the other.
#[inline]
pub fn groups_meet(a: u32, b: u32) -> bool {
    (a >> 16) & (b & 0xffff) != 0 && (b >> 16) & (a & 0xffff) != 0
}

/// Which `ACTIVE_*` bit covers a pair of body kinds.
#[inline]
fn active_bit(a: Kind, b: Kind) -> u8 {
    use Kind::*;
    match (a, b) {
        (Dynamic, Dynamic) => ACTIVE_DYNAMIC_DYNAMIC,
        (Dynamic, Kinematic) | (Kinematic, Dynamic) => ACTIVE_DYNAMIC_KINEMATIC,
        (Dynamic, Static) | (Static, Dynamic) => ACTIVE_DYNAMIC_FIXED,
        (Kinematic, Kinematic) => ACTIVE_KINEMATIC_KINEMATIC,
        (Kinematic, Static) | (Static, Kinematic) => ACTIVE_KINEMATIC_FIXED,
        (Static, Static) => ACTIVE_FIXED_FIXED,
    }
}

/// Whether two shapes on bodies of these kinds may meet: groups, active types, and a body that moves unless one is a
/// sensor.
#[inline]
pub(crate) fn pair_allowed(sa: &Shape, ka: Kind, sb: &Shape, kb: Kind) -> bool {
    let bit = active_bit(ka, kb);
    (sa.active_types & bit) != 0
        && (sb.active_types & bit) != 0
        && groups_meet(sa.groups, sb.groups)
        && sa.grid.is_none()
        && sb.grid.is_none()
        && (sa.sensor || sb.sensor || ka == Kind::Dynamic || kb == Kind::Dynamic)
}

#[derive(Clone, Debug)]
pub struct Shape {
    pub body: u32,
    /// The core in the body's frame.
    pub core: Core,
    pub density: f32,
    pub friction: f32,
    pub restitution: f32,
    /// For a segment of a chain: the far vertices of the segments before and after it, in the body's frame (smooth.rs);
    /// `None` at a chain's open end, and for every other shape.
    pub ghosts: [Option<V2>; 2],
    /// For a polygon of a mesh joined with `join_seams`: which of its edges are shared and the outline's corners (seams.rs).
    pub seams: Option<alloc::boxed::Box<crate::seams::Seams>>,
    pub chain: bool,
    pub groups: u32,
    pub solver_groups: u32,
    pub sensor: bool,
    pub events: u8,
    pub active_types: u8,
    pub force_threshold: f32,
    pub one_sided: bool,
    pub hooks: u8,
    /// Combine rules (`COMBINE_*`) of its friction and restitution.
    pub friction_rule: u8,
    pub restitution_rule: u8,
    /// Its contact skin, m (`ShapeDef::skin`).
    pub skin: f32,
    /// How its mass is found: from its density (the default), or set (`World::set_shape_mass`).
    pub mass_mode: MassMode,
    /// A grid of solid cells that scene queries meet in place of the core (the core is its bounding box); such a shape
    /// takes part in no contact.
    pub grid: Option<alloc::boxed::Box<crate::voxel::Grid>>,
    /// A removed shape keeps its slot until a new shape takes it.
    pub dead: bool,
    /// Its coefficient of rolling resistance (Box2D's rolling resistance), 0 or more: a contact resists the two shapes'
    /// relative turn with up to this times its normal force times the rolling radius (`World::set_shape_rolling_resistance`).
    pub rolling_resistance: f32,
}

/// What a hook may change about one contact of the step: whether it pushes at all, its friction and restitution, and a
/// direction it lets bodies through from (a one-way contact: it pushes only while the normal, from shape a to shape b,
/// has a positive part along it).
#[derive(Clone, Copy, Debug)]
pub struct ContactMod {
    pub a: u32,
    pub b: u32,
    /// The contact's normal from `a` to `b` and its point count, to decide with.
    pub normal: V2,
    pub points: usize,
    pub solver_active: bool,
    pub friction: Option<f32>,
    pub restitution: Option<f32>,
    pub one_way: Option<V2>,
    /// The relative tangent speed of body B against body A to drive toward, along the right-hand side of `normal`.
    pub tangent_speed: f32,
}

/// Code the world asks about pairs whose shapes have `ShapeDef::hooks` set, in the same order every step.
pub trait Hook {
    /// Whether the pair may meet at all (false: no contact, no events).
    fn filter(&mut self, a: u32, b: u32) -> bool;
    /// Changes a touching contact for this step.
    fn contact(&mut self, change: &mut ContactMod);
}

/// Whether a pair began or stopped touching.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum EventKind {
    Started,
    Stopped,
}

/// A pair of shapes that began or stopped touching in the last step (`sensor` when either is a sensor: an overlap
/// rather than a contact). Listed in shape id order, so two worlds built alike report alike.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Event {
    pub kind: EventKind,
    pub a: u32,
    pub b: u32,
    pub sensor: bool,
}

/// A pair whose contact pushed with more total force than a shape's `force_threshold` in the last step.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct ForceEvent {
    pub a: u32,
    pub b: u32,
    /// The normal impulse over the step divided by its length, in newtons (summed from the biased pass of each substep).
    pub force: f32,
    /// The normal, from `a` to `b`.
    pub normal: V2,
}

/// What two shapes keep between steps: the manifold and each point's impulses, matched by point id.
#[derive(Clone, Copy, Debug)]
pub struct Contact {
    /// Shape ids, `a < b`; the manifold's normal points from `a` to `b`, and its points are relative to the centre of
    /// mass of `a`'s body (world axes): add that body's `exact_center` for world space.
    pub a: u32,
    pub b: u32,
    pub manifold: Manifold,
    pub normal_impulse: [f32; 2],
    pub tangent_impulse: [f32; 2],
    /// Whether the pair pushes: false for a sensor and for solver groups that do not meet. Such a contact keeps its
    /// overlap in `overlap` and an empty manifold, so the solver and the islands never see it.
    pub solved: bool,
    /// The shapes are touching, with the hysteresis of `TOUCH_ON` and `TOUCH_OFF`; the last event reported it.
    pub overlap: bool,
    /// Whether the manifold has been built once: a sensor pair of resting bodies is still checked when it first appears.
    pub primed: bool,
    /// The normal impulse over the whole last step, summed over substeps and points; only kept while a shape asks for
    /// contact force events.
    pub total_impulse: f32,
    /// Friction and restitution a hook set for this step, replacing the shapes' own.
    pub friction: Option<f32>,
    pub restitution: Option<f32>,
    /// The relative tangent speed of body B against body A (along the normal's right-hand side) the contact drives toward,
    /// set by a hook: a conveyor. 0 for an ordinary contact.
    pub tangent_speed: f32,
    /// The rolling resistance's angular impulse of the last substep, the next step's warm start.
    pub rolling_impulse: f32,
    /// How fast its points closed at the start of the last step the solver took it (m/s, 0 or more; Box2D's hit events'
    /// approach speed). Recomputed every step, so not part of a snapshot.
    pub approach: f32,
}

/// A contact starts when its closest point is nearer than this, and stops when it is farther than `TOUCH_OFF`.
pub const TOUCH_ON: f32 = 0.5 * LINEAR_SLOP;
pub const TOUCH_OFF: f32 = 1.5 * LINEAR_SLOP;

impl Contact {
    #[inline]
    pub fn touching(&self) -> bool {
        self.manifold.count > 0
    }

    /// Carries matching point ids' impulses into a new manifold; counts unmatched points when the old one pushed.
    #[inline]
    fn refresh(&mut self, manifold: Manifold) -> u64 {
        let (mut normal, mut tangent) = ([0.0f32; 2], [0.0f32; 2]);
        let pushed = self.normal_impulse[..self.manifold.count].iter().any(|&i| i != 0.0);
        let mut cold = 0;
        for (k, point) in manifold.points[..manifold.count].iter().enumerate() {
            let mut found = false;
            for j in 0..self.manifold.count {
                if self.manifold.points[j].id == point.id {
                    normal[k] = self.normal_impulse[j];
                    tangent[k] = self.tangent_impulse[j];
                    found = true;
                }
            }
            if !found && pushed {
                cold += 1;
            }
        }
        self.manifold = manifold;
        self.normal_impulse = normal;
        self.tangent_impulse = tangent;
        cold
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Settings {
    pub gravity: V2,
    /// Substeps a step, and biased passes (each followed by as many relaxing ones) a substep.
    pub substeps: u32,
    pub passes: u32,
    /// The contact spring: its frequency, held to a quarter of the substep rate, and damping ratio; and how fast a
    /// depth is pushed out at most, in metres a second.
    pub contact_hertz: f32,
    pub contact_damping: f32,
    pub contact_max_push: f32,
    /// Below this approach speed a contact does not bounce.
    pub restitution_threshold: f32,
    /// A body slower than this, everywhere, for `sleep_time` seconds may sleep with its island.
    pub sleep_threshold: f32,
    pub sleep_time: f32,
    pub sleep: bool,
    /// Two-point manifolds solved as one 2 by 2 problem (solver.rs); off, point by point.
    pub block_solver: bool,
    /// The joint spring of the biased pass (joint.rs), held to a quarter of the substep rate, its damping ratio, and how
    /// fast a joint's error is pulled out at most.
    pub joint_hertz: f32,
    pub joint_damping: f32,
    pub joint_max_push: f32,
    /// Joints solve with each body's turning stiffened by the pull of its taut point joints (joint.rs, `stiffen`), which
    /// keeps a heavily loaded chain from flying apart at a few substeps; off, the plain inertia.
    pub joint_geometric_stiffness: bool,
    /// How the broad phase finds pairs; read when the world is made.
    pub broad_phase: BroadPhase,
    /// Contacts solved four at a time in SIMD lanes (the default); off, one at a time, every bit the same. Native builds
    /// only: the Wasm build always solves in lanes.
    pub contact_lanes: bool,
    /// How many impacts continuous collision handles in a step (0: continuous collision is off for the world). The first stops a body where
    /// it touches; each more answers the touch with a collision and sweeps the rest of the step with what it leaves. Default 1.
    pub max_ccd_substeps: u32,
    /// The least time, in seconds, a continuous-collision advance is worth (default 0: every advance is taken). A sweep whose next advance is
    /// shorter stops the body at the time it has reached, which is before any touch (the 3D world's `min_ccd_dt`).
    pub min_ccd_dt: f32,
    /// How close, in metres, the sweep brings a body to what it meets before it stops (default `LINEAR_SLOP`, 5 mm; at least 1e-7).
    pub ccd_tolerance: f32,
    /// The most advances the sweep takes for a pair of shapes (default 32, at most 4096); the time reached after them is before any touch.
    pub ccd_max_advances: u32,
    /// The share, 0 to 1, of each contact's impulses from the last step it starts the step with (Rapier's
    /// `warmstart_coefficient`; default 1).
    pub warm_start: f32,
    /// How deep, in metres, a contact may overlap before the solver pushes it out (Rapier's allowed linear error; default 0:
    /// every depth is pushed out). Shapes at rest overlap by it.
    pub allowed_penetration: f32,
    /// How far apart, in metres, two shapes may be and still get contact points (Rapier's prediction distance; default
    /// `SPECULATIVE`, 0.02 m).
    pub prediction_distance: f32,
    /// The contact spring for contacts with a fixed or kinematic body, hertz and damping ratio (Rapier's static contact
    /// softness); `None` (the default) takes `contact_hertz` and `contact_damping`.
    pub static_contact_hertz: Option<f32>,
    pub static_contact_damping: Option<f32>,
}

/// The broad phase. Both give the same pairs in the same order, so the same step to the bit; they differ in work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BroadPhase {
    /// A dynamic box tree with the pairs kept from step to step: work follows the boxes that moved (the default).
    Tree,
    /// Sweep and prune along one axis, every box each step: kept for the paired comparison.
    Sweep,
}

pub(crate) enum Broad {
    Tree(Tree<2>),
    Sweep(SweepPrune<2>),
}

impl Broad {
    fn place(&mut self, key: u32, tight: &Bounds<2>, margin: f32) -> bool {
        match self {
            Broad::Tree(t) => t.place(key, tight, margin),
            Broad::Sweep(s) => s.place(key, tight, margin),
        }
    }
    fn pairs(&mut self, out: &mut Vec<(u32, u32)>, keep: impl FnMut(u32, u32) -> bool) {
        match self {
            Broad::Tree(t) => t.pairs(out, keep),
            Broad::Sweep(s) => s.pairs(out, keep),
        }
    }
    fn fat(&self, key: u32) -> Option<Bounds<2>> {
        match self {
            Broad::Tree(t) => t.fat(key).copied(),
            Broad::Sweep(s) => s.fat(key).copied(),
        }
    }
    fn remove(&mut self, key: u32) {
        match self {
            Broad::Tree(t) => t.remove(key),
            Broad::Sweep(s) => s.remove(key),
        }
    }
    pub(crate) fn query(&mut self, bounds: &Bounds<2>, out: &mut Vec<u32>) {
        match self {
            Broad::Tree(t) => t.query(bounds, out),
            Broad::Sweep(s) => s.query(bounds, out),
        }
    }
    fn compared(&self) -> u64 {
        match self {
            Broad::Tree(t) => t.compared,
            Broad::Sweep(s) => s.compared,
        }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            gravity: v2(0.0, -9.81),
            substeps: 4,
            passes: 1,
            contact_hertz: 60.0,
            contact_damping: 10.0,
            contact_max_push: 3.0,
            restitution_threshold: 1.0,
            sleep_threshold: 0.05,
            sleep_time: 0.5,
            sleep: true,
            block_solver: true,
            joint_hertz: 60.0,
            joint_damping: 2.0,
            joint_max_push: 3.0,
            joint_geometric_stiffness: true,
            broad_phase: BroadPhase::Tree,
            contact_lanes: true,
            max_ccd_substeps: 1,
            min_ccd_dt: 0.0,
            ccd_tolerance: crate::shape::LINEAR_SLOP,
            ccd_max_advances: 32,
            warm_start: 1.0,
            allowed_penetration: 0.0,
            prediction_distance: SPECULATIVE,
            static_contact_hertz: None,
            static_contact_damping: None,
        }
    }
}

/// Work counts, reset each step: they prove speed changes by work done, not by wall clock (AGENTS.md).
#[derive(Clone, Copy, Debug, Default)]
pub struct Counts {
    /// Fat boxes tested by the broad phase (tree nodes its queries opened, or box pairs the sweep compared), pairs it
    /// kept, manifolds built.
    pub compared: u64,
    pub pairs: u64,
    pub manifolds: u64,
    /// Manifold points that found no id in the contact's last manifold while that manifold pushed (a point with a
    /// normal impulse): each starts from zero impulse, losing its warm start.
    pub cold_points: u64,
    /// Contacts solved, and of their two-point normal solves, how many took the block and how many fell back.
    pub constraints: u64,
    pub block: u64,
    pub sequential: u64,
    /// Colours the contacts took (no two contacts of a colour write the same body), and contacts that fit in none.
    pub colours: u64,
    pub overflow: u64,
    pub islands: u64,
    pub awake_bodies: u64,
    /// Joints solved as branched trees this step (joint.rs, `tree`).
    pub tree_joints: u64,
    /// Islands (groups of dynamic bodies that touch or share a joint) the step solved: those with an awake body in them.
    /// `islands` above counts every body's root, fixed and kinematic bodies and sleepers included, as the sleep pass needs.
    pub active_islands: u64,
}

/// The phases `World::timing` holds, in order: the whole step, then its phases. The next four split `solver`: `assembly`
/// builds the contacts' rows, `resolution` is the warm start and the passes, `update` moves velocities and poses and
/// `writeback` puts the results in the bodies and contacts. The last three split `ccd`: its broad phase, its times of
/// impact, and the bodies put back at them. The splits are sums over the substeps and the bodies.
pub const PHASES: [&str; 15] = [
    "step", "begin", "broad", "narrow", "islands", "solver", "ccd", "events", "assembly", "resolution", "update", "writeback", "ccdBroad",
    "ccdToi", "ccdSolver",
];

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
unsafe extern "C" {
    /// Milliseconds on a clock that only goes forward; it times the phases of a step and nothing reads it back into one.
    fn clock() -> f64;
}
#[cfg(target_arch = "wasm32")]
#[inline(always)]
pub(crate) fn now() -> f64 {
    unsafe { clock() }
}
#[cfg(not(target_arch = "wasm32"))]
#[inline(always)]
pub(crate) fn now() -> f64 {
    0.0
}
/// Adds the time since `since` to a slot of the timings and starts the next stretch there: the finer timers of the solver
/// and the sweep, which are sums over the substeps and the bodies.
#[inline(always)]
pub(crate) fn tick(timing: &mut [f32; 15], slot: usize, since: &mut f64) {
    let at = now();
    timing[slot] += (at - *since) as f32;
    *since = at;
}

pub struct World {
    pub settings: Settings,
    pub bodies: Vec<Body>,
    pub shapes: Vec<Shape>,
    pub contacts: Vec<Contact>,
    pub joints: Vec<Joint>,
    /// What began or stopped touching in the last step, and what pushed past a force threshold.
    pub events: Vec<Event>,
    pub force_events: Vec<ForceEvent>,
    /// Stop events of pairs that lost a shape between steps; the next step reports them first.
    pub(crate) pending_events: Vec<Event>,
    /// Solve every acyclic set of joints as a tree, chains too (the chains' own sweep is the same algebra; for the tests).
    pub solve_chains_as_trees: bool,
    /// Leave branched trees of joints to block Gauss-Seidel, as before the tree solve (for the tests' control).
    pub no_joint_trees: bool,
    /// Asked about the pairs of shapes with hook flags; none by default.
    pub hook: Option<alloc::boxed::Box<dyn Hook>>,
    pub(crate) free_bodies: Vec<u32>,
    pub(crate) free_shapes: Vec<u32>,
    /// Each joint's stable id, by index, and the index of each id (`NONE` once removed).
    pub(crate) joint_ids: Vec<u32>,
    pub(crate) joint_slot: Vec<u32>,
    pub counts: Counts,
    /// Milliseconds the phases of the last step took, in `PHASES` order. From a clock the page gives; not part of the
    /// simulation (a snapshot and the hash leave it out), and zero where there is none.
    pub timing: [f32; 15],
    pub steps: u64,
    pub(crate) broad: Broad,
    pairs: Vec<(u32, u32)>,
    /// Body pairs a joint keeps from colliding, sorted, rebuilt each step.
    apart: Vec<(u32, u32)>,
    union: UnionFind,
    pub(crate) island_of: Vec<u32>,
    /// Reused linear-time witness that current public shape lists name every shape exactly once.
    shape_marks: Vec<bool>,
    pub(crate) scratch: solver::Scratch,
}

impl Default for World {
    fn default() -> Self {
        Self::new(Settings::default())
    }
}

/// The box around `core` at `xf`.
/// A shape's mass data by its mass mode: from its density, a set mass with the outline's centre and the outline's inertia
/// at that mass (an outline of no area, a segment, has its mass at the middle of its points and no inertia), or as given.
fn shape_mass_data(shape: &Shape) -> Result<MassData, PhysicsError> {
    match shape.mass_mode {
        MassMode::Density => checked_mass_of(&shape.core, shape.density),
        MassMode::Mass(m) => {
            let unit = checked_mass_of(&shape.core, 1.0)?;
            if unit.mass > 0.0 {
                Ok(MassData { mass: m, center: unit.center, inertia: unit.inertia * (m / unit.mass) })
            } else {
                let n = shape.core.count.max(1) as f32;
                let middle = shape.core.vertices[..shape.core.count].iter().fold(V2::ZERO, |a, v| a.add(*v)).scale(1.0 / n);
                Ok(MassData { mass: m, center: middle, inertia: 0.0 })
            }
        }
        MassMode::Props { mass, center, inertia } => Ok(MassData { mass, center, inertia }),
    }
}

pub fn bounds_of(core: &Core, xf: Xf) -> Result<Bounds<2>, PhysicsError> {
    validate_collision_core(core)?;
    validate_collision_pose(xf)?;
    bounds_from_validated(core, xf)
}

/// The caller has checked the same current core/pose on this call stack, without an intervening mutation.
/// Broad-phase refits follow World::step's complete current-data preflight; public/creation calls use bounds_of.
fn bounds_from_validated(core: &Core, xf: Xf) -> Result<Bounds<2>, PhysicsError> {
    let first = xf.apply(core.vertices[0]);
    let (mut lo, mut hi) = (first, first);
    for i in 1..core.count {
        let p = xf.apply(core.vertices[i]);
        lo = v2(lo.x.min(p.x), lo.y.min(p.y));
        hi = v2(hi.x.max(p.x), hi.y.max(p.y));
    }
    let r = core.radius;
    let bounds = Bounds { min: [lo.x - r, lo.y - r], max: [hi.x + r, hi.y + r] };
    if bounds.min.into_iter().chain(bounds.max).any(|v| !v.is_finite()) { return Err(PhysicsError::ArithmeticOverflow); }
    Ok(bounds)
}

impl World {
    /// The fat box the broad phase holds for a shape.
    pub(crate) fn broad_fat(&self, shape: u32) -> Option<Bounds<2>> {
        self.broad.fat(shape)
    }
    /// Gives a shape exactly this fat box (restoring a snapshot).
    pub(crate) fn broad_place_exact(&mut self, shape: u32, fat: &Bounds<2>) {
        self.broad.place(shape, fat, 0.0);
    }
    pub fn new(settings: Settings) -> Self {
        World {
            settings,
            bodies: Vec::new(),
            shapes: Vec::new(),
            contacts: Vec::new(),
            joints: Vec::new(),
            events: Vec::new(),
            force_events: Vec::new(),
            pending_events: Vec::new(),
            hook: None,
            solve_chains_as_trees: false,
            no_joint_trees: false,
            free_bodies: Vec::new(),
            free_shapes: Vec::new(),
            joint_ids: Vec::new(),
            joint_slot: Vec::new(),
            counts: Counts::default(),
            timing: [0.0; 15],
            steps: 0,
            broad: if settings.broad_phase == BroadPhase::Sweep { Broad::Sweep(SweepPrune::new()) } else { Broad::Tree(Tree::new()) },
            apart: Vec::new(),
            pairs: Vec::new(),
            union: UnionFind::new(),
            island_of: Vec::new(),
            shape_marks: Vec::new(),
            scratch: solver::Scratch::default(),
        }
    }

    pub fn create_body(&mut self, def: &BodyDef) -> Result<u32, PhysicsError> {
        if [def.position.x, def.position.y, def.rotation.c, def.rotation.s, def.linear_velocity.x, def.linear_velocity.y, def.angular_velocity, def.linear_damping, def.angular_damping, def.gravity_scale].into_iter().any(|v| !v.is_finite()) { return Err(PhysicsError::NotFinite); }
        let rotation = Rot::from_pair(def.rotation.c, def.rotation.s);
        if !rotation.c.is_finite() || !rotation.s.is_finite() || rotation.c == 0.0 && rotation.s == 0.0 { return Err(PhysicsError::ArithmeticOverflow); }
        let moving = def.kind != Kind::Static;
        let fresh = Body {
            kind: def.kind,
            xf: Xf { p: def.position, q: rotation },
            center: def.position,
            local_center: V2::ZERO,
            exact_center: [def.position.x as f64, def.position.y as f64],
            linear_velocity: if moving { def.linear_velocity } else { V2::ZERO },
            angular_velocity: if moving { def.angular_velocity } else { 0.0 },
            mass: 0.0,
            inv_mass: 0.0,
            inertia: 0.0,
            inv_inertia: 0.0,
            extent: 0.0,
            linear_damping: def.linear_damping,
            angular_damping: def.angular_damping,
            gravity_scale: def.gravity_scale,
            max_angular_speed: 0.0,
            extra_passes: 0,
            extra_substeps: 0,
            can_sleep: def.can_sleep,
            fixed_rotation: def.fixed_rotation,
            ccd: def.ccd,
            dominance: def.dominance,
            soft_ccd: def.soft_ccd,
            additional_mass: 0.0,
            extra_solid: None,
            force: V2::ZERO,
            torque: 0.0,
            next_target: None,
            awake: moving,
            enabled: true,
            sleep_time: 0.0,
            shapes: Vec::new(),
            dead: false,
        };
        let id = match self.free_bodies.pop() {
            Some(id) => {
                self.bodies[id as usize] = fresh;
                id
            }
            None => {
                self.bodies.push(fresh);
                self.bodies.len() as u32 - 1
            }
        };
        if let Err(error) = self.update_mass(id) {
            self.bodies[id as usize].dead = true;
            self.bodies[id as usize].kind = Kind::Static;
            self.free_bodies.push(id);
            self.trim_dead_tail();
            return Err(error);
        }
        Ok(id)
    }

    /// Adds `core`, given in the body's frame, to `body`, and works out the body's mass again.
    pub fn create_shape(&mut self, body: u32, core: Core, def: &ShapeDef) -> Result<u32, PhysicsError> {
        let (id, bounds) = self.append_shape(body, core, def)?;
        self.broad.place(id, &bounds.grown(def.skin), BOX_MARGIN);
        Ok(id)
    }

    /// Validate and update mass before publishing a broad-phase proxy. A whole chain can therefore commit proxies
    /// only after its last segment succeeds, while keeping the existing per-segment mass arithmetic.
    fn append_shape(&mut self, body: u32, core: Core, def: &ShapeDef) -> Result<(u32, Bounds<2>), PhysicsError> {
        let target = self.bodies.get(body as usize).ok_or(PhysicsError::InvalidHandle)?;
        if target.dead { return Err(PhysicsError::InvalidHandle); }
        let bounds = bounds_of(&core, target.xf)?;
        if [def.density, def.friction, def.restitution].into_iter().any(|v| !v.is_finite()) { return Err(PhysicsError::NotFinite); }
        if def.density < 0.0 || def.friction < 0.0 || def.restitution < 0.0 || def.force_threshold.is_nan() || def.force_threshold < 0.0 || def.events > 3 || def.active_types > ACTIVE_ALL || def.friction_rule > COMBINE_LAST || def.restitution_rule > COMBINE_LAST { return Err(PhysicsError::InvalidParameter); }
        if !def.skin.is_finite() { return Err(PhysicsError::NotFinite); }
        if def.skin < 0.0 { return Err(PhysicsError::InvalidParameter); }
        let shape = Shape { body, core, density: def.density, friction: def.friction, restitution: def.restitution, ghosts: [None; 2], seams: None, chain: false, groups: def.groups, solver_groups: def.solver_groups, sensor: def.sensor, events: def.events, active_types: def.active_types, force_threshold: def.force_threshold, one_sided: def.one_sided, hooks: def.hooks, friction_rule: def.friction_rule, restitution_rule: def.restitution_rule, skin: def.skin, mass_mode: MassMode::Density, grid: None, dead: false, rolling_resistance: 0.0 };
        let reused = self.free_shapes.pop();
        let id = match reused {
            Some(id) => {
                self.shapes[id as usize] = shape;
                id
            }
            None => {
                self.shapes.push(shape);
                self.shapes.len() as u32 - 1
            }
        };
        self.bodies[body as usize].shapes.push(id);
        if let Err(error) = self.update_mass(body) {
            self.bodies[body as usize].shapes.pop();
            self.retire_shape(id);
            self.trim_dead_tail();
            return Err(error);
        }
        Ok((id, bounds))
    }

    /// A grid of solid cells on `body` that queries (points, rays, overlaps, casts) meet cell by cell and that touches
    /// nothing: pair it with outlines of the same cells for contact. It adds no mass.
    pub fn create_voxels(&mut self, body: u32, grid: crate::voxel::Grid, def: &ShapeDef) -> Result<u32, PhysicsError> {
        if !grid.any() {
            return Err(PhysicsError::Degenerate);
        }
        let id = self.create_shape(body, grid.bounds_core(), &ShapeDef { density: 0.0, ..*def })?;
        self.shapes[id as usize].grid = Some(alloc::boxed::Box::new(grid));
        Ok(id)
    }

    /// A polyline through `points` (the body's frame) as one segment shape a pair of points, each knowing its neighbours'
    /// far vertices so shapes slide across the joins (smooth.rs). `closed` joins the last point to the first. Points
    /// closer than `CHAIN_WELD` to the one before are dropped. Returns the segment shapes in order.
    pub fn create_chain(&mut self, body: u32, points: &[V2], closed: bool, def: &ShapeDef) -> Result<Vec<u32>, PhysicsError> {
        let previous_body = self.bodies.get(body as usize).ok_or(PhysicsError::InvalidHandle)?.clone();
        if points.iter().any(|p| !(p.x.is_finite() && p.y.is_finite())) {
            return Err(PhysicsError::NotFinite);
        }
        let mut kept: Vec<V2> = Vec::with_capacity(points.len());
        for &p in points {
            if kept.last().is_none_or(|q| p.sub(*q).length() > CHAIN_WELD) {
                kept.push(p);
            }
        }
        if closed && kept.len() > 1 && kept[0].sub(kept[kept.len() - 1]).length() <= CHAIN_WELD {
            kept.pop();
        }
        let n = kept.len();
        if n < 2 || (closed && n < 3) {
            return Err(PhysicsError::Degenerate);
        }
        let segments = if closed { n } else { n - 1 };
        let staged = (|| -> Result<Vec<(u32, Bounds<2>)>, PhysicsError> {
            let mut staged = Vec::with_capacity(segments);
            for i in 0..segments {
                let (a, b) = (kept[i], kept[(i + 1) % n]);
                let before = if i > 0 { Some(kept[i - 1]) } else if closed { Some(kept[n - 1]) } else { None };
                let after = if i + 2 < n || closed { Some(kept[(i + 2) % n]) } else { None };
                let (id, bounds) = match Core::segment(a, b).map_err(PhysicsError::from).and_then(|core| self.append_shape(body, core, def)) {
                    Ok(made) => made,
                    Err(error) => {
                        for &(id, _) in &staged {
                            self.retire_shape(id);
                        }
                        self.trim_dead_tail();
                        return Err(error);
                    }
                };
                let shape = &mut self.shapes[id as usize];
                shape.ghosts = [before, after];
                shape.chain = true;
                staged.push((id, bounds));
            }
            Ok(staged)
        })();
        match staged {
            Ok(staged) => {
                let mut ids = Vec::with_capacity(staged.len());
                for (id, bounds) in staged {
                    self.broad.place(id, &bounds.grown(def.skin), BOX_MARGIN);
                    ids.push(id);
                }
                Ok(ids)
            }
            Err(error) => {
                self.trim_dead_tail();
                self.bodies[body as usize] = previous_body;
                Err(error)
            }
        }
    }

    /// Mass, centre and inertia from the shapes. A dynamic body with no area gets a mass of 1 kg and does not turn.
    pub(crate) fn update_mass(&mut self, id: u32) -> Result<(), PhysicsError> {
        let body = self.bodies.get(id as usize).ok_or(PhysicsError::InvalidHandle)?;
        validate_collision_pose(body.xf)?;
        validate_body_state(body)?;
        validate_inverse_metric(body.inv_mass)?;
        validate_inverse_metric(body.inv_inertia)?;
        let (mut mass, mut first, mut list) = (0.0f32, V2::ZERO, Vec::new());
        for &s in &body.shapes {
            let shape = self.shapes.get(s as usize).ok_or(PhysicsError::InvalidHandle)?;
            if shape.body != id { return Err(PhysicsError::InvalidHandle); }
            validate_shape(shape)?;
            let data = shape_mass_data(shape)?;
            mass += data.mass;
            first = first.add(data.center.scale(data.mass));
            list.push(data);
        }
        // An added solid joins the shapes by the parallel axis theorem about the combined centre (Goldstein, Classical Mechanics, ch. 5).
        let extra_solid = body.extra_solid;
        if let Some((m, c, _)) = extra_solid {
            mass += m;
            first = first.add(c.scale(m));
        }
        let local_center = if mass > 0.0 { first.scale(1.0 / mass) } else { V2::ZERO };
        let mut inertia = 0.0f32;
        for data in &list {
            inertia += data.inertia + data.mass * data.center.sub(local_center).length_squared();
        }
        if let Some((m, c, i)) = extra_solid {
            inertia += i + m * c.sub(local_center).length_squared();
        }
        let mut extent = 0.0f32;
        for &s in &body.shapes {
            let core = &self.shapes.get(s as usize).ok_or(PhysicsError::InvalidHandle)?.core;
            for i in 0..core.count {
                extent = extent.max(core.vertices[i].sub(local_center).length() + core.radius);
            }
        }
        // Added mass makes the body heavier and its inertia grows with it, as a denser build of the same shape would.
        let extra = body.additional_mass;
        if mass > 0.0 && extra > 0.0 {
            inertia *= (mass + extra) / mass;
            mass += extra;
        }
        let dynamic_mass = if mass > 0.0 { mass } else { 1.0 };
        let inverse_mass = 1.0 / dynamic_mass;
        let inverse_inertia = if inertia > 0.0 && !body.fixed_rotation { 1.0 / inertia } else { 0.0 };
        if [mass, first.x, first.y, local_center.x, local_center.y, inertia, extent, inverse_mass, inverse_inertia].into_iter().any(|v| !v.is_finite()) { return Err(PhysicsError::ArithmeticOverflow); }
        validate_inverse_metric(inverse_mass)?;
        validate_inverse_metric(inverse_inertia)?;
        let origin = body.exact_origin();
        let offset = body.xf.q.apply(local_center);
        let exact_center = [origin[0] + offset.x as f64, origin[1] + offset.y as f64];
        if exact_center.into_iter().any(|v| !v.is_finite() || !(v as f32).is_finite()) { return Err(PhysicsError::ArithmeticOverflow); }
        // round_pose recomputes this origin from the new center and offset. Stage its exact arithmetic too:
        // a finite new center alone does not prove that the published origin fits f32.
        let rounded_origin = [exact_center[0] - offset.x as f64, exact_center[1] - offset.y as f64];
        if rounded_origin.into_iter().any(|v| !v.is_finite() || !(v as f32).is_finite()) { return Err(PhysicsError::ArithmeticOverflow); }
        let body = &mut self.bodies[id as usize];
        body.local_center = local_center;
        body.exact_center = exact_center;
        body.round_pose();
        body.extent = extent;
        if body.kind != Kind::Dynamic {
            (body.mass, body.inv_mass, body.inertia, body.inv_inertia) = (0.0, 0.0, 0.0, 0.0);
            return Ok(());
        }
        let mass = dynamic_mass;
        body.mass = mass;
        body.inv_mass = 1.0 / mass;
        body.inertia = inertia;
        body.inv_inertia = inverse_inertia;
        Ok(())
    }

    /// Joins two bodies (joint.rs) and wakes both.
    pub fn create_joint(&mut self, def: &JointDef) -> Result<u32, PhysicsError> {
        if def.a as usize >= self.bodies.len() || def.b as usize >= self.bodies.len() { return Err(PhysicsError::InvalidHandle); }
        validate_joint_def(def)?;
        validate_body_state(&self.bodies[def.a as usize])?;
        validate_body_state(&self.bodies[def.b as usize])?;
        // A gear's carriers are bodies of this world.
        if let crate::joint::JointKind::Gear { carrier_a, carrier_b, .. } = def.kind {
            if [carrier_a, carrier_b].iter().any(|&c| self.bodies.get(c as usize).is_none_or(|b| b.dead)) { return Err(PhysicsError::InvalidHandle); }
        }
        self.joints.push(Joint::new(*def));
        let id = self.joint_slot.len() as u32;
        self.joint_ids.push(id);
        self.joint_slot.push(self.joints.len() as u32 - 1);
        self.wake(def.a)?;
        self.wake(def.b)?;
        Ok(id)
    }

    /// The index in `joints` of the joint `id` (what `create_joint` returned), or `None` once removed.
    pub fn joint_index(&self, id: u32) -> Option<usize> {
        self.joint_slot.get(id as usize).copied().filter(|&slot| slot != u32::MAX).map(|slot| slot as usize)
    }

    /// Takes a joint out and wakes the two bodies it joined. Other joints keep their ids.
    pub fn remove_joint(&mut self, id: u32) -> Result<(), PhysicsError> {
        let index = self.joint_index(id).ok_or(PhysicsError::InvalidHandle)?;
        let def = self.joints[index].def;
        self.joints.swap_remove(index);
        self.joint_ids.swap_remove(index);
        self.joint_slot[id as usize] = u32::MAX;
        if let Some(&moved) = self.joint_ids.get(index) {
            self.joint_slot[moved as usize] = index as u32;
        }
        for body in [def.a, def.b] {
            self.wake(body)?;
        }
        Ok(())
    }

    /// Replaces a shape's outline with `core`, keeping its material, filtering and flags: a circle, capsule, segment, box or
    /// convex polygon, not a chain's segment or a voxel grid (those are made again whole). The body's mass follows the new
    /// outline, the shape's broad-phase box is refitted, and its contacts keep their pairs (so no collision event is made by
    /// the change alone) but drop their points and warm start, so the next step builds them from the new outline. A seamed
    /// polygon (`join_seams`) loses its seams, which no longer fit. Wakes the body. A refused change leaves the shape as it was.
    pub fn set_shape_core(&mut self, id: u32, core: Core) -> Result<(), PhysicsError> {
        let shape = self.shapes.get(id as usize).ok_or(PhysicsError::InvalidHandle)?;
        if shape.dead {
            return Err(PhysicsError::InvalidHandle);
        }
        if shape.chain || shape.grid.is_some() {
            return Err(PhysicsError::InvalidParameter);
        }
        let body = shape.body;
        let bounds = bounds_of(&core, self.bodies[body as usize].xf)?;
        let before = core::mem::replace(&mut self.shapes[id as usize].core, core);
        if let Err(error) = self.update_mass(body) {
            self.shapes[id as usize].core = before;
            return Err(error);
        }
        self.shapes[id as usize].seams = None;
        self.broad.remove(id);
        self.broad.place(id, &bounds.grown(self.shapes[id as usize].skin), BOX_MARGIN);
        for contact in self.contacts.iter_mut().filter(|c| c.a == id || c.b == id) {
            contact.manifold.count = 0;
            contact.normal_impulse = [0.0; 2];
            contact.tangent_impulse = [0.0; 2];
            contact.rolling_impulse = 0.0;
            contact.primed = false;
        }
        self.wake(body)
    }

    /// Joins polygons `ids` of one body into one solid for contacts (Rapier's `TriMeshFlags::FIX_INTERNAL_EDGES` in 2D,
    /// seams.rs): an edge two of them share, matched by exact vertex positions, is inside the union and makes no contact, and a
    /// contact on a polygon takes only the normals the union's outline has there, so shapes slide over the joins without
    /// catching. Each must be a live, sharp convex polygon (no radius), not a chain's segment or a voxel grid, and each given once.
    /// Joining again replaces the seams of the polygons given. A refused call changes nothing.
    pub fn join_seams(&mut self, ids: &[u32]) -> Result<(), PhysicsError> {
        let mut cores = Vec::with_capacity(ids.len());
        let mut body = None;
        for (at, &id) in ids.iter().enumerate() {
            let shape = self.shapes.get(id as usize).filter(|s| !s.dead).ok_or(PhysicsError::InvalidHandle)?;
            if shape.chain || shape.grid.is_some() || body.is_some_and(|b| b != shape.body) || ids[..at].contains(&id) {
                return Err(PhysicsError::InvalidParameter);
            }
            body = Some(shape.body);
            cores.push(shape.core);
        }
        let seams = crate::seams::find_seams(&cores)?;
        for (&id, seams) in ids.iter().zip(seams) {
            self.shapes[id as usize].seams = Some(alloc::boxed::Box::new(seams));
        }
        for contact in self.contacts.iter_mut().filter(|c| ids.contains(&c.a) || ids.contains(&c.b)) {
            contact.manifold.count = 0;
        }
        Ok(())
    }

    /// Moves a shape on its body by `delta` (in the body's frame: each point p goes to `delta.q` p + `delta.p`), as when a
    /// collider's offset or rotation on its parent changes (Rapier's `setTranslationWrtParent` and `setRotationWrtParent`).
    /// A chain's segment takes its neighbours' far vertices with it; a voxel grid is refused. The body's mass and centre of
    /// mass follow, the shape's broad-phase box is refitted, and its contacts keep their pairs but drop their points and
    /// warm start. Wakes the body. A refused change leaves the shape as it was.
    pub fn move_shape(&mut self, id: u32, delta: Xf) -> Result<(), PhysicsError> {
        let shape = self.shapes.get(id as usize).ok_or(PhysicsError::InvalidHandle)?;
        if shape.dead {
            return Err(PhysicsError::InvalidHandle);
        }
        if shape.grid.is_some() {
            return Err(PhysicsError::InvalidParameter);
        }
        if !(delta.p.x.is_finite() && delta.p.y.is_finite() && delta.q.c.is_finite() && delta.q.s.is_finite()) {
            return Err(PhysicsError::NotFinite);
        }
        let body = shape.body;
        let mut core = shape.core;
        for i in 0..core.count {
            core.vertices[i] = delta.apply(core.vertices[i]);
            core.normals[i] = delta.q.apply(core.normals[i]);
        }
        let ghosts = shape.ghosts.map(|g| g.map(|v| delta.apply(v)));
        // A seamed polygon's corner normals turn with it.
        let seams = shape.seams.as_ref().map(|seams| {
            let mut moved = **seams;
            for corner in moved.corner.iter_mut().flatten() {
                (corner.0, corner.1) = (delta.q.apply(corner.0), delta.q.apply(corner.1));
            }
            alloc::boxed::Box::new(moved)
        });
        let bounds = bounds_of(&core, self.bodies[body as usize].xf)?;
        let (before_core, before_ghosts) = (shape.core, shape.ghosts);
        (self.shapes[id as usize].core, self.shapes[id as usize].ghosts) = (core, ghosts);
        if let Err(error) = self.update_mass(body) {
            (self.shapes[id as usize].core, self.shapes[id as usize].ghosts) = (before_core, before_ghosts);
            return Err(error);
        }
        self.shapes[id as usize].seams = seams;
        self.broad.remove(id);
        self.broad.place(id, &bounds.grown(self.shapes[id as usize].skin), BOX_MARGIN);
        for contact in self.contacts.iter_mut().filter(|c| c.a == id || c.b == id) {
            contact.manifold.count = 0;
            contact.normal_impulse = [0.0; 2];
            contact.tangent_impulse = [0.0; 2];
            contact.rolling_impulse = 0.0;
            contact.primed = false;
        }
        self.wake(body)
    }

    /// Sets how a shape's mass is found (Rapier's collider `setMass` and `setMassProperties`; `MassMode::Density` goes back
    /// to its density, as `setDensity` does), works the body's mass out again and wakes it. A mass or inertia below 0 or not
    /// finite is refused and the shape left as it was.
    pub fn set_shape_mass(&mut self, id: u32, mode: MassMode) -> Result<(), PhysicsError> {
        let shape = self.shapes.get(id as usize).ok_or(PhysicsError::InvalidHandle)?;
        if shape.dead {
            return Err(PhysicsError::InvalidHandle);
        }
        let numbers: &[f32] = match &mode {
            MassMode::Density => &[],
            MassMode::Mass(m) => &[*m][..],
            MassMode::Props { mass, center, inertia } => &[*mass, center.x, center.y, *inertia][..],
        };
        if numbers.iter().any(|v| !v.is_finite()) {
            return Err(PhysicsError::NotFinite);
        }
        if match mode {
            MassMode::Mass(m) => m < 0.0,
            MassMode::Props { mass, inertia, .. } => mass < 0.0 || inertia < 0.0,
            MassMode::Density => false,
        } {
            return Err(PhysicsError::InvalidParameter);
        }
        let body = shape.body;
        let before = core::mem::replace(&mut self.shapes[id as usize].mass_mode, mode);
        if let Err(error) = self.update_mass(body) {
            self.shapes[id as usize].mass_mode = before;
            return Err(error);
        }
        self.wake(body)
    }

    /// A shape's mass, centre of mass (in the body's frame) and inertia about it, as its mass mode gives them, and the area of
    /// its outline (its mass at density 1).
    pub fn shape_mass(&self, id: u32) -> Result<(MassData, f32), PhysicsError> {
        let shape = self.shapes.get(id as usize).filter(|s| !s.dead).ok_or(PhysicsError::InvalidHandle)?;
        Ok((shape_mass_data(shape)?, checked_mass_of(&shape.core, 1.0)?.mass))
    }

    /// Takes a shape out of its body and the broad phase, ends its contacts (reporting a stop where a pair was touching)
    /// and wakes what it touched; the body's mass is worked out again.
    /// A shape of a seamed mesh leaves its neighbours' seams as they were: remove the mesh whole.
    pub fn remove_shape(&mut self, id: u32) -> Result<(), PhysicsError> {
        let shape = self.shapes.get(id as usize).ok_or(PhysicsError::InvalidHandle)?;
        if shape.dead { return Err(PhysicsError::InvalidHandle); }
        let body = shape.body;
        self.bodies[body as usize].shapes.retain(|&s| s != id);
        self.retire_shape(id);
        self.update_mass(body)
    }

    /// Takes a body out with its shapes and its joints. Its slot is reused by the next body.
    pub fn remove_body(&mut self, id: u32) -> Result<(), PhysicsError> {
        let body = self.bodies.get(id as usize).ok_or(PhysicsError::InvalidHandle)?;
        if body.dead { return Err(PhysicsError::InvalidHandle); }
        let joined: Vec<u32> = (0..self.joint_ids.len()).filter(|&i| self.joints[i].def.a == id || self.joints[i].def.b == id).map(|i| self.joint_ids[i]).collect();
        for joint in joined {
            self.remove_joint(joint)?;
        }
        for shape in core::mem::take(&mut self.bodies[id as usize].shapes) {
            self.retire_shape(shape);
        }
        let body = &mut self.bodies[id as usize];
        body.kind = Kind::Static;
        body.awake = false;
        body.dead = true;
        body.linear_velocity = V2::ZERO;
        body.angular_velocity = 0.0;
        (body.mass, body.inv_mass, body.inertia, body.inv_inertia, body.extent) = (0.0, 0.0, 0.0, 0.0, 0.0);
        body.local_center = V2::ZERO;
        body.exact_center = body.exact_origin();
        body.round_pose();
        self.free_bodies.push(id);
        Ok(())
    }

    /// Drops the dead slots at the ends of the shape and body lists, so a refused creation leaves nothing behind.
    fn trim_dead_tail(&mut self) {
        while self.shapes.last().is_some_and(|s| s.dead) {
            let id = self.shapes.len() as u32 - 1;
            self.shapes.pop();
            self.free_shapes.retain(|&f| f != id);
        }
        while self.bodies.last().is_some_and(|b| b.dead) {
            let id = self.bodies.len() as u32 - 1;
            self.bodies.pop();
            self.free_bodies.retain(|&f| f != id);
        }
    }

    /// Marks a shape dead and ends everything that refers to it. The caller has taken it out of its body's list.
    fn retire_shape(&mut self, id: u32) {
        self.broad.remove(id);
        let old = core::mem::take(&mut self.contacts);
        let mut woken = Vec::new();
        for contact in old {
            if contact.a != id && contact.b != id {
                self.contacts.push(contact);
                continue;
            }
            if contact.overlap {
                let (sa, sb) = (&self.shapes[contact.a as usize], &self.shapes[contact.b as usize]);
                if (sa.events | sb.events) & EVENT_COLLISION != 0 {
                    self.pending_events.push(Event { kind: EventKind::Stopped, a: contact.a, b: contact.b, sensor: sa.sensor || sb.sensor });
                }
            }
            woken.push(self.shapes[if contact.a == id { contact.b } else { contact.a } as usize].body);
        }
        for body in woken {
            let b = &mut self.bodies[body as usize];
            if b.kind != Kind::Static && !b.dead && b.enabled {
                b.awake = true;
                b.sleep_time = 0.0;
            }
        }
        self.shapes[id as usize].dead = true;
        self.free_shapes.push(id);
    }


    /// Puts `body`'s origin at `position` turned by `rotation` now, waking it; velocities stay. Its shapes' boxes follow, so
    /// a query right after sees it.
    pub fn set_transform(&mut self, body: u32, position: V2, rotation: Rot) -> Result<(), PhysicsError> {
        if ![position.x, position.y, rotation.c, rotation.s].into_iter().all(f32::is_finite) { return Err(PhysicsError::NotFinite); }
        let rotation = Rot::from_pair(rotation.c, rotation.s);
        if rotation.c == 0.0 && rotation.s == 0.0 { return Err(PhysicsError::InvalidParameter); }
        let before = self.bodies.get(body as usize).ok_or(PhysicsError::InvalidHandle)?.clone();
        {
            let b = &mut self.bodies[body as usize];
            let offset = rotation.apply(b.local_center);
            b.xf = Xf { p: position, q: rotation };
            b.exact_center = [position.x as f64 + offset.x as f64, position.y as f64 + offset.y as f64];
            b.round_pose();
        }
        let mut staged = Vec::new();
        for &s in &self.bodies[body as usize].shapes {
            match bounds_of(&self.shapes[s as usize].core, self.bodies[body as usize].xf) {
                Ok(bounds) => staged.push((s, bounds)),
                Err(error) => {
                    self.bodies[body as usize] = before;
                    return Err(error);
                }
            }
        }
        for (s, bounds) in staged {
            self.broad.place(s, &bounds.grown(self.shapes[s as usize].skin), BOX_MARGIN);
        }
        self.wake(body)
    }

    fn live_body(&mut self, body: u32) -> Result<&mut Body, PhysicsError> {
        let b = self.bodies.get_mut(body as usize).ok_or(PhysicsError::InvalidHandle)?;
        if b.dead { Err(PhysicsError::InvalidHandle) } else { Ok(b) }
    }

    /// Sets the velocities of a kinematic or dynamic body (a static body keeps none) and wakes it.
    pub fn set_velocity(&mut self, body: u32, linear: V2, angular: f32) -> Result<(), PhysicsError> {
        if ![linear.x, linear.y, angular].into_iter().all(f32::is_finite) { return Err(PhysicsError::NotFinite); }
        let b = self.live_body(body)?;
        if b.kind != Kind::Static {
            b.linear_velocity = linear;
            b.angular_velocity = angular;
        }
        self.wake(body)
    }

    /// Adds `impulse` (kg m/s) at the centre of mass, or at world `point` when given, and wakes the body.
    pub fn apply_impulse(&mut self, body: u32, impulse: V2, point: Option<V2>) -> Result<(), PhysicsError> {
        if !finite_vector(impulse) || point.is_some_and(|p| !finite_vector(p)) { return Err(PhysicsError::NotFinite); }
        let b = self.live_body(body)?;
        if b.kind == Kind::Dynamic {
            b.linear_velocity = b.linear_velocity.add(impulse.scale(b.inv_mass));
            if let Some(p) = point {
                let center = v2(b.exact_center[0] as f32, b.exact_center[1] as f32);
                b.angular_velocity += b.inv_inertia * p.sub(center).cross(impulse);
            }
        }
        self.wake(body)
    }

    pub fn apply_torque_impulse(&mut self, body: u32, impulse: f32) -> Result<(), PhysicsError> {
        if !impulse.is_finite() { return Err(PhysicsError::NotFinite); }
        let b = self.live_body(body)?;
        if b.kind == Kind::Dynamic {
            b.angular_velocity += b.inv_inertia * impulse;
        }
        self.wake(body)
    }

    /// Adds to the force and torque that act on the body every step until `reset_forces`.
    pub fn add_force(&mut self, body: u32, force: V2, torque: f32) -> Result<(), PhysicsError> {
        if !finite_vector(force) || !torque.is_finite() { return Err(PhysicsError::NotFinite); }
        let b = self.live_body(body)?;
        b.force = b.force.add(force);
        b.torque += torque;
        self.wake(body)
    }

    /// Adds a force that acts every step until reset, applied at a world point: it pushes the body and turns it by the arm
    /// from the centre of mass.
    pub fn add_force_at(&mut self, body: u32, force: V2, point: V2) -> Result<(), PhysicsError> {
        if !finite_vector(force) || !finite_vector(point) { return Err(PhysicsError::NotFinite); }
        let b = self.live_body(body)?;
        let center = v2(b.exact_center[0] as f32, b.exact_center[1] as f32);
        b.force = b.force.add(force);
        b.torque += point.sub(center).cross(force);
        self.wake(body)
    }

    /// Clears the torque that acts every step and keeps the force.
    pub fn reset_torques(&mut self, body: u32) -> Result<(), PhysicsError> {
        self.live_body(body)?.torque = 0.0;
        Ok(())
    }

    pub fn reset_forces(&mut self, body: u32) -> Result<(), PhysicsError> {
        let b = self.live_body(body)?;
        b.force = V2::ZERO;
        b.torque = 0.0;
        Ok(())
    }

    /// Damping, gravity scale, sleep permission and continuous collision of a body.
    pub fn set_body_params(&mut self, body: u32, linear_damping: f32, angular_damping: f32, gravity_scale: f32, can_sleep: bool, ccd: bool, dominance: i8) -> Result<(), PhysicsError> {
        if ![linear_damping, angular_damping, gravity_scale].into_iter().all(f32::is_finite) { return Err(PhysicsError::NotFinite); }
        if linear_damping < 0.0 || angular_damping < 0.0 { return Err(PhysicsError::InvalidParameter); }
        let b = self.live_body(body)?;
        (b.linear_damping, b.angular_damping, b.gravity_scale, b.can_sleep, b.ccd, b.dominance) = (linear_damping, angular_damping, gravity_scale, can_sleep, ccd, dominance);
        self.wake(body)
    }

    /// Limits how fast the body may turn, in radians a second (0 takes the limit away). Applied each substep before the solve.
    pub fn set_max_angular_speed(&mut self, body: u32, speed: f32) -> Result<(), PhysicsError> {
        if !speed.is_finite() { return Err(PhysicsError::NotFinite); }
        if speed < 0.0 { return Err(PhysicsError::InvalidParameter); }
        self.live_body(body)?.max_angular_speed = speed;
        self.wake(body)
    }

    /// Gives the body's island `passes` more solver passes each substep than the world's setting (0 takes them away): its contacts and
    /// joints are solved that many extra times, one at a time, and the other islands are not. The island takes the most any of its
    /// awake bodies asks for. The body wakes.
    pub fn set_extra_passes(&mut self, body: u32, passes: u32) -> Result<(), PhysicsError> {
        self.live_body(body)?.extra_passes = passes;
        self.wake(body)
    }

    /// Gives the body's island `substeps` more substeps each step than the world's setting (0 takes them away): the island is solved with
    /// that many, each shorter, and the other islands are not. The island takes the most any of its awake bodies asks for. The body wakes.
    pub fn set_extra_substeps(&mut self, body: u32, substeps: u32) -> Result<(), PhysicsError> {
        self.live_body(body)?.extra_substeps = substeps;
        self.wake(body)
    }

    /// Changes what kind of body this is: static bodies stop, kinematic ones keep their velocity, and a dynamic body is
    /// weighed again from its shapes. The body wakes.
    pub fn set_body_kind(&mut self, body: u32, kind: Kind) -> Result<(), PhysicsError> {
        let before = self.live_body(body)?.clone();
        let b = &mut self.bodies[body as usize];
        b.kind = kind;
        b.next_target = None;
        if kind == Kind::Static {
            b.linear_velocity = V2::ZERO;
            b.angular_velocity = 0.0;
            b.awake = false;
        }
        if let Err(error) = self.update_mass(body) {
            self.bodies[body as usize] = before;
            return Err(error);
        }
        // Its boxes follow, so the broad phase treats it as moving or still from now on.
        self.set_transform(body, self.bodies[body as usize].xf.p, self.bodies[body as usize].xf.q)?;
        if kind == Kind::Static {
            self.bodies[body as usize].awake = false;
        }
        Ok(())
    }

    /// Sets how far ahead (metres) this body's contacts reach, beyond the world's own margin; 0 for the margin alone.
    pub fn set_soft_ccd(&mut self, body: u32, distance: f32) -> Result<(), PhysicsError> {
        if !distance.is_finite() { return Err(PhysicsError::NotFinite); }
        if distance < 0.0 { return Err(PhysicsError::InvalidParameter); }
        self.live_body(body)?.soft_ccd = distance;
        self.wake(body)
    }

    /// Adds `mass` kilograms to what the body's shapes weigh (0 takes it away) and works the mass out again.
    pub fn set_additional_mass(&mut self, body: u32, mass: f32) -> Result<(), PhysicsError> {
        if !mass.is_finite() { return Err(PhysicsError::NotFinite); }
        if mass < 0.0 { return Err(PhysicsError::InvalidParameter); }
        let before = self.live_body(body)?.clone();
        self.bodies[body as usize].additional_mass = mass;
        if let Err(error) = self.update_mass(body) {
            self.bodies[body as usize] = before;
            return Err(error);
        }
        self.wake(body)
    }

    /// Adds a solid of `mass` kilograms with its centre at `center` (the body's frame) and `inertia` about that centre to what the
    /// shapes weigh, as it is. A mass and an inertia of 0 take it away.
    pub fn set_additional_mass_properties(&mut self, body: u32, mass: f32, center: V2, inertia: f32) -> Result<(), PhysicsError> {
        if ![mass, center.x, center.y, inertia].into_iter().all(f32::is_finite) { return Err(PhysicsError::NotFinite); }
        if mass < 0.0 || inertia < 0.0 { return Err(PhysicsError::InvalidParameter); }
        let before = self.live_body(body)?.clone();
        self.bodies[body as usize].extra_solid = (mass > 0.0 || inertia > 0.0).then_some((mass, center, inertia));
        if let Err(error) = self.update_mass(body) {
            self.bodies[body as usize] = before;
            return Err(error);
        }
        self.wake(body)
    }

    /// Locks or frees the body's turning (its inertia is worked out again).
    pub fn set_fixed_rotation(&mut self, body: u32, fixed: bool) -> Result<(), PhysicsError> {
        let before = self.live_body(body)?.clone();
        self.bodies[body as usize].fixed_rotation = fixed;
        if let Err(error) = self.update_mass(body) {
            self.bodies[body as usize] = before;
            return Err(error);
        }
        if fixed {
            self.bodies[body as usize].angular_velocity = 0.0;
        }
        self.wake(body)
    }

    /// Where a position-driven kinematic body is to be when the next step ends; the step moves it there at the speed that
    /// takes exactly one step, so what it pushes feels the motion.
    pub fn set_next_kinematic(&mut self, body: u32, position: V2, rotation: Rot) -> Result<(), PhysicsError> {
        if ![position.x, position.y, rotation.c, rotation.s].into_iter().all(f32::is_finite) { return Err(PhysicsError::NotFinite); }
        let rotation = Rot::from_pair(rotation.c, rotation.s);
        let b = self.live_body(body)?;
        if b.kind != Kind::Kinematic { return Err(PhysicsError::InvalidParameter); }
        b.next_target = Some((position, rotation));
        self.wake(body)
    }

    /// Wakes `body` and resets its sleep timer.
    pub fn wake(&mut self, body: u32) -> Result<(), PhysicsError> {
        let b = self.bodies.get_mut(body as usize).ok_or(PhysicsError::InvalidHandle)?;
        validate_body_state(b)?;
        if b.kind != Kind::Static && b.enabled {
            b.awake = true;
            b.sleep_time = 0.0;
        }
        Ok(())
    }

    /// Takes a body out of the simulation (false) or puts it back (true). Out, it keeps its pose and velocity, moves and wakes nothing,
    /// touches nothing, is found by no query and its joints rest. Back, it wakes with the velocity it had.
    pub fn set_body_enabled(&mut self, body: u32, enabled: bool) -> Result<(), PhysicsError> {
        let b = self.live_body(body)?;
        b.enabled = enabled;
        if !enabled {
            b.awake = false;
            return Ok(());
        }
        self.wake(body)
    }

    /// Whether a contact between the two shapes' bodies can do anything: two shapes of one body, or two bodies that
    /// nothing moves, never touch.
    fn may_touch(&self, a: u32, b: u32) -> bool {
        let (sa, sb) = (&self.shapes[a as usize], &self.shapes[b as usize]);
        sa.body != sb.body && pair_allowed(sa, self.bodies[sa.body as usize].kind, sb, self.bodies[sb.body as usize].kind)
    }

    /// Checks the shared World::step and public solver entry boundary before either mutates physics state.
    pub(crate) fn validate_step_inputs(&mut self, dt: f32) -> Result<(), PhysicsError> {
        let settings = &self.settings;
        if [dt, settings.gravity.x, settings.gravity.y, settings.contact_hertz, settings.contact_damping, settings.contact_max_push, settings.restitution_threshold, settings.sleep_threshold, settings.sleep_time, settings.joint_hertz, settings.joint_damping, settings.joint_max_push].into_iter().any(|v| !v.is_finite()) { return Err(PhysicsError::NotFinite); }
        if settings.contact_max_push < 0.0 || settings.joint_max_push < 0.0 { return Err(PhysicsError::InvalidParameter); }
        let extra = [settings.warm_start, settings.allowed_penetration, settings.prediction_distance, settings.static_contact_hertz.unwrap_or(0.0), settings.static_contact_damping.unwrap_or(0.0)];
        if extra.iter().any(|v| !v.is_finite()) { return Err(PhysicsError::NotFinite); }
        if !(0.0..=1.0).contains(&settings.warm_start) || extra[1..].iter().any(|v| *v < 0.0) { return Err(PhysicsError::InvalidParameter); }
        self.shape_marks.resize(self.shapes.len(), false);
        for (mark, shape) in self.shape_marks.iter_mut().zip(&self.shapes) {
            *mark = shape.dead;
        }
        for (id, body) in self.bodies.iter().enumerate() {
            validate_collision_pose(body.xf)?;
            validate_body_state(body)?;
            validate_inverse_metric(body.inv_mass)?;
            validate_inverse_metric(body.inv_inertia)?;
            if body.kind == Kind::Dynamic && body.inv_mass <= 0.0 { return Err(PhysicsError::InvalidParameter); }
            for &shape in &body.shapes {
                let seen = self.shape_marks.get_mut(shape as usize).ok_or(PhysicsError::InvalidHandle)?;
                if *seen { return Err(PhysicsError::InvalidHandle); }
                *seen = true;
                let shape = self.shapes.get(shape as usize).ok_or(PhysicsError::InvalidHandle)?;
                if shape.body as usize != id { return Err(PhysicsError::InvalidHandle); }
                validate_shape(shape)?;
            }
        }
        if self.shape_marks.iter().any(|&seen| !seen) { return Err(PhysicsError::InvalidHandle); }
        for contact in &self.contacts {
            if contact.a as usize >= self.shapes.len() || contact.b as usize >= self.shapes.len() { return Err(PhysicsError::InvalidHandle); }
            if contact.manifold.count > contact.manifold.points.len() { return Err(PhysicsError::InvalidParameter); }
            let n = contact.manifold.count;
            if n > 0 && (!finite_vector(contact.manifold.normal)
                || contact.manifold.points[..n].iter().any(|p| !finite_vector(p.point) || !p.separation.is_finite())
                || contact.normal_impulse[..n].iter().chain(&contact.tangent_impulse[..n]).any(|v| !v.is_finite())) { return Err(PhysicsError::NotFinite); }
            if contact.normal_impulse[..n].iter().any(|&v| v < 0.0) { return Err(PhysicsError::InvalidParameter); }
        }
        for joint in &self.joints {
            if joint.def.a as usize >= self.bodies.len() || joint.def.b as usize >= self.bodies.len() { return Err(PhysicsError::InvalidHandle); }
            validate_joint_def(&joint.def)?;
            if joint.lock.into_iter().chain([joint.lower, joint.upper, joint.motor]).any(|v| !v.is_finite()) { return Err(PhysicsError::NotFinite); }
        }
        Ok(())
    }

    /// Checks derived body and solver-cache results before either checked entry returns success.
    pub(crate) fn validate_solver_outputs(&self) -> Result<(), PhysicsError> {
        if self.bodies.iter().any(|body| !finite_body(body) || !nonzero_rotation(body.xf.q)) || !finite_solver_caches(self) { return Err(PhysicsError::ArithmeticOverflow); }
        Ok(())
    }

    pub fn step(&mut self, dt: f32) -> Result<(), PhysicsError> {
        self.validate_step_inputs(dt)?;
        if !(dt > 0.0) {
            return Ok(());
        }
        let (begun, mut stamp) = (now(), now());
        self.counts = Counts::default();
        // The finer timers add up over the step; the phases are set as each ends.
        self.timing[8..].fill(0.0);
        self.events.clear();
        self.events.append(&mut self.pending_events);
        self.force_events.clear();
        self.steps = self.steps.checked_add(1).ok_or(PhysicsError::ArithmeticOverflow)?;
        for body in self.bodies.iter_mut() {
            if let (Some((target, q)), true) = (body.next_target, body.enabled) {
                let origin = body.exact_origin();
                let turn = q.mul(Rot { c: body.xf.q.c, s: -body.xf.q.s });
                body.linear_velocity = v2(((target.x as f64 - origin[0]) / dt as f64) as f32, ((target.y as f64 - origin[1]) / dt as f64) as f32);
                body.angular_velocity = crate::math::atan2(turn.s, turn.c) / dt;
                body.awake = true;
                body.sleep_time = 0.0;
            }
        }
        let lap = |world: &mut World, phase: usize, stamp: &mut f64| {
            let at = now();
            world.timing[phase] = (at - *stamp) as f32;
            *stamp = at;
        };
        lap(self, 1, &mut stamp);
        self.broad_phase()?;
        lap(self, 2, &mut stamp);
        self.narrow_phase()?;
        lap(self, 3, &mut stamp);
        self.wake_and_join();
        lap(self, 4, &mut stamp);
        let ccd = self.ccd_starts();
        solver::solve_islands(self, dt)?;
        lap(self, 5, &mut stamp);
        self.solve_ccd(&ccd, dt)?;
        lap(self, 6, &mut stamp);
        for body in self.bodies.iter_mut() {
            // The body ends the step exactly where it was told to be, with the velocity that took it there.
            if let Some((target, q)) = body.next_target.take() {
                let offset = q.apply(body.local_center);
                body.xf.q = q;
                body.exact_center = [target.x as f64 + offset.x as f64, target.y as f64 + offset.y as f64];
                body.round_pose();
                body.linear_velocity = V2::ZERO;
                body.angular_velocity = 0.0;
            }
        }
        self.validate_solver_outputs()?;
        self.force_events(dt);
        self.sleep(dt);
        if self.bodies.iter().any(|body| !finite_body(body) || !nonzero_rotation(body.xf.q)) { return Err(PhysicsError::ArithmeticOverflow); }
        lap(self, 7, &mut stamp);
        self.timing[0] = (stamp - begun) as f32;
        Ok(())
    }

    /// Refits the boxes of moving shapes, then merges the sweep's pairs into the contact list, keeping what the
    /// contacts that remain had.
    fn broad_phase(&mut self) -> Result<(), PhysicsError> {
        for s in 0..self.shapes.len() {
            let body = &self.bodies[self.shapes[s].body as usize];
            if !self.shapes[s].dead && body.kind != Kind::Static && body.awake {
                let tight = bounds_from_validated(&self.shapes[s].core, body.xf)?;
                self.broad.place(s as u32, &tight.grown(body.soft_ccd + self.shapes[s].skin), BOX_MARGIN);
            }
        }
        // The body pairs joints keep apart, sorted once, so each pair's filter is a binary search, not a scan of every
        // joint (the 30 by 30 joint grid has 1,711).
        self.apart.clear();
        self.apart.extend(self.joints.iter().filter(|j| !j.def.collide).map(|j| (j.def.a.min(j.def.b), j.def.a.max(j.def.b))));
        self.apart.sort_unstable();
        self.apart.dedup();
        let mut pairs = core::mem::take(&mut self.pairs);
        let shapes = &self.shapes;
        let bodies = &self.bodies;
        let apart = &self.apart;
        let mut invalid_handle = false;
        let mut hook = self.hook.take();
        self.broad.pairs(&mut pairs, |a, b| {
            let (Some(sa), Some(sb)) = (shapes.get(a as usize), shapes.get(b as usize)) else { invalid_handle = true; return false; };
            let (ba, bb) = (sa.body, sb.body);
            let allowed = ba != bb && bodies[ba as usize].enabled && bodies[bb as usize].enabled && pair_allowed(sa, bodies[ba as usize].kind, sb, bodies[bb as usize].kind) && (apart.is_empty() || apart.binary_search(&(ba.min(bb), ba.max(bb))).is_err());
            // A hook is asked only about a pair that would meet, and only when one of its shapes asks for it.
            // A pair with a sensor in it is an intersection: it is the intersection filter that is asked, not the contact filter.
            let asks = if sa.sensor || sb.sensor { HOOK_INTERSECTION } else { HOOK_FILTER };
            if allowed && (sa.hooks | sb.hooks) & asks != 0 {
                if let Some(hook) = hook.as_mut() {
                    return hook.filter(a, b);
                }
            }
            allowed
        });
        self.hook = hook;
        if invalid_handle { self.pairs = pairs; return Err(PhysicsError::InvalidHandle); }
        debug_assert!(pairs.iter().all(|&(a, b)| self.may_touch(a, b)));
        self.counts.compared = self.broad.compared();
        self.counts.pairs = pairs.len() as u64;
        // Both lists are sorted by (a, b): one merge keeps the contacts whose pair remains.
        let old = core::mem::take(&mut self.contacts);
        let mut next = Vec::with_capacity(pairs.len());
        let mut i = 0;
        for &(a, b) in &pairs {
            while i < old.len() && (old[i].a, old[i].b) < (a, b) {
                i += 1;
            }
            if i < old.len() && (old[i].a, old[i].b) == (a, b) {
                next.push(old[i]);
            } else {
                next.push(Contact { a, b, manifold: Manifold::default(), normal_impulse: [0.0; 2], tangent_impulse: [0.0; 2], solved: true, overlap: false, primed: false, total_impulse: 0.0, friction: None, restitution: None, tangent_speed: 0.0, rolling_impulse: 0.0, approach: 0.0 });
            }
        }
        // A pair that left the list stops touching, if it was.
        for contact in &old {
            if contact.overlap && pairs.binary_search(&(contact.a, contact.b)).is_err() {
                self.push_event(contact, EventKind::Stopped);
            }
        }
        self.contacts = next;
        self.pairs = pairs;
        Ok(())
    }

    /// New manifolds for the contacts with an awake body; each new point takes the impulses of the old point with its id.
    fn narrow_phase(&mut self) -> Result<(), PhysicsError> {
        let (mut built, mut cold) = (0u64, 0u64);
        let mut inputs = [None; 4];
        let mut pending: [Option<&mut Contact>; 4] = [None, None, None, None];
        let mut queued = 0;
        for contact in self.contacts.iter_mut() {
            let (sa, sb) = (&self.shapes[contact.a as usize], &self.shapes[contact.b as usize]);
            let (ba, bb) = (&self.bodies[sa.body as usize], &self.bodies[sb.body as usize]);
            if !ba.awake && !bb.awake && (contact.primed || !(sa.sensor || sb.sensor)) {
                continue;
            }
            contact.primed = true;
            contact.solved = !(sa.sensor || sb.sensor) && groups_meet(sa.solver_groups, sb.solver_groups);
            built += 1;
            // In a frame at A's centre of mass with world axes, the offsets rounded once from doubles.
            let from = ba.exact_center;
            let (oa, ob) = (ba.exact_origin(), bb.exact_origin());
            let xa = Xf { p: v2((oa[0] - from[0]) as f32, (oa[1] - from[1]) as f32), q: ba.xf.q };
            let xb = Xf { p: v2((ob[0] - from[0]) as f32, (ob[1] - from[1]) as f32), q: bb.xf.q };
            // Contact skins: the pair's points start the skins farther out and read that much nearer, so the solver holds the
            // shapes the sum of their skins apart (Rapier's contact skin).
            let skin = sa.skin + sb.skin;
            let reach = self.settings.prediction_distance;
            let spec = reach.max(ba.soft_ccd).max(bb.soft_ccd) + skin;
            if !sa.chain && !sb.chain && sa.seams.is_none() && sb.seams.is_none() && sa.core.count == 4 && sb.core.count == 4 && spec == reach {
                inputs[queued] = Some((&sa.core, xa, &sb.core, xb, reference_flip(&contact.manifold)));
                pending[queued] = Some(contact);
                queued += 1;
                if queued == 4 {
                    let manifolds = collide_four_trusted(inputs.map(Option::unwrap), reach)?;
                    for (slot, manifold) in pending.iter_mut().zip(manifolds) {
                        cold += slot.take().unwrap().refresh(manifold);
                    }
                    queued = 0;
                }
                continue;
            }
            // A chain segment takes its ghosts (smooth.rs); with the chain second, the pair is solved the other way round
            // and the normal turned back, so it still runs from `a` to `b`.
            let manifold = if sa.chain {
                let mut m = collide_smooth_trusted(&sa.core, sa.ghosts, xa, &sb.core, xb, spec)?;
                // A one-sided chain is solid on the side its segments' right-hand normals point to.
                if sa.one_sided && m.count > 0 && xa.q.apply(sa.core.normals[0]).dot(m.normal) < 0.0 {
                    m = Manifold::default();
                }
                m
            } else if sb.chain {
                let mut m = collide_smooth_trusted(&sb.core, sb.ghosts, xb, &sa.core, xa, spec)?;
                if sb.one_sided && m.count > 0 && xb.q.apply(sb.core.normals[0]).dot(m.normal) < 0.0 {
                    m = Manifold::default();
                }
                m.normal = m.normal.neg();
                m
            } else {
                // Last step's reference face is kept within the hysteresis, so resting points keep their ids.
                collide_coherent_trusted(&sa.core, xa, &sb.core, xb, spec, reference_flip(&contact.manifold))?
            };
            let mut manifold = manifold;
            // A polygon of a seamed mesh keeps only the normals the mesh's outline has (seams.rs).
            if let Some(seams) = &sa.seams {
                fit_to_seams(&mut manifold, &sa.core, seams, xa, true, sb.core.radius);
            }
            if let Some(seams) = &sb.seams {
                fit_to_seams(&mut manifold, &sb.core, seams, xb, false, sa.core.radius);
            }
            if skin > 0.0 {
                for point in &mut manifold.points[..manifold.count] {
                    point.separation -= skin;
                }
            }
            cold += contact.refresh(manifold);
        }
        // Fewer than four remaining quads keep the scalar path, with the same per-contact frame and last face.
        for (slot, input) in pending.into_iter().zip(inputs).take(queued) {
            let (a, xa, b, xb, last) = input.unwrap();
            cold += slot.unwrap().refresh(collide_coherent_trusted(a, xa, b, xb, self.settings.prediction_distance, last)?);
        }
        self.counts.manifolds = built;
        self.counts.cold_points = cold;
        self.apply_hooks();
        self.touch_events();
        Ok(())
    }

    /// Asks the hook about each touching contact whose shapes ask for it, and applies its answer for this step.
    fn apply_hooks(&mut self) {
        let Some(mut hook) = self.hook.take() else { return };
        for contact in self.contacts.iter_mut() {
            let (sa, sb) = (&self.shapes[contact.a as usize], &self.shapes[contact.b as usize]);
            if (sa.hooks | sb.hooks) & HOOK_CONTACT == 0 || (!self.bodies[sa.body as usize].awake && !self.bodies[sb.body as usize].awake) {
                continue;
            }
            contact.friction = None;
            contact.restitution = None;
            contact.tangent_speed = 0.0;
            if contact.manifold.count == 0 {
                continue;
            }
            let mut change = ContactMod { a: contact.a, b: contact.b, normal: contact.manifold.normal, points: contact.manifold.count, solver_active: true, friction: None, restitution: None, one_way: None, tangent_speed: 0.0 };
            hook.contact(&mut change);
            let open = change.one_way.is_none_or(|way| contact.manifold.normal.dot(way) > 0.0);
            if !change.solver_active || !open {
                contact.solved = false;
            }
            contact.friction = change.friction.filter(|f| f.is_finite() && *f >= 0.0);
            contact.restitution = change.restitution.filter(|r| r.is_finite() && *r >= 0.0);
            contact.tangent_speed = if change.tangent_speed.is_finite() { change.tangent_speed } else { 0.0 };
        }
        self.hook = Some(hook);
    }

    /// Reads each contact's closest point against `TOUCH_ON` and `TOUCH_OFF`, reports the pairs that began or stopped,
    /// and takes the manifold away from a contact that does not push.
    fn touch_events(&mut self) {
        for index in 0..self.contacts.len() {
            let c = self.contacts[index];
            let m = &c.manifold;
            let nearest = m.points[..m.count].iter().fold(f32::INFINITY, |least, p| least.min(p.separation));
            let touching = if c.overlap { nearest <= TOUCH_OFF } else { nearest <= TOUCH_ON };
            if touching != c.overlap {
                self.contacts[index].overlap = touching;
                self.push_event(&c, if touching { EventKind::Started } else { EventKind::Stopped });
            }
            if !c.solved {
                let contact = &mut self.contacts[index];
                contact.manifold.count = 0;
                contact.normal_impulse = [0.0; 2];
                contact.tangent_impulse = [0.0; 2];
                contact.rolling_impulse = 0.0;
            }
        }
    }

    fn push_event(&mut self, contact: &Contact, kind: EventKind) {
        let (sa, sb) = (&self.shapes[contact.a as usize], &self.shapes[contact.b as usize]);
        if (sa.events | sb.events) & EVENT_COLLISION == 0 {
            return;
        }
        self.events.push(Event { kind, a: contact.a, b: contact.b, sensor: sa.sensor || sb.sensor });
    }

    /// After the solve: contact force events, from each pushing contact's normal impulses over the substep.
    fn force_events(&mut self, dt: f32) {
        for c in &self.contacts {
            if !c.solved || c.manifold.count == 0 {
                continue;
            }
            let (sa, sb) = (&self.shapes[c.a as usize], &self.shapes[c.b as usize]);
            if !self.bodies[sa.body as usize].awake && !self.bodies[sb.body as usize].awake {
                continue;
            }
            if (sa.events | sb.events) & EVENT_CONTACT_FORCE == 0 {
                continue;
            }
            let force = c.total_impulse / dt;
            let threshold = if sa.events & EVENT_CONTACT_FORCE != 0 { sa.force_threshold } else { 0.0 }.max(if sb.events & EVENT_CONTACT_FORCE != 0 { sb.force_threshold } else { 0.0 });
            if force > threshold {
                self.force_events.push(ForceEvent { a: c.a, b: c.b, force, normal: c.manifold.normal });
            }
        }
    }

    /// Islands of dynamic bodies joined by touching contacts. An island any awake body is in, or that an awake body
    /// outside it touches, is awake as a whole; a body woken here starts its sleep timer again.
    fn wake_and_join(&mut self) {
        let n = self.bodies.len();
        self.union.reset(n);
        let mut woken = Vec::new();
        for contact in &self.contacts {
            if !contact.touching() {
                continue;
            }
            let (a, b) = (self.shapes[contact.a as usize].body, self.shapes[contact.b as usize].body);
            let (ba, bb) = (&self.bodies[a as usize], &self.bodies[b as usize]);
            if ba.is_dynamic() && bb.is_dynamic() {
                self.union.union(a, b);
            } else {
                // A kinematic or static body joins no island; an awake kinematic one wakes the dynamic body it touches.
                let (other, dynamic) = if ba.is_dynamic() { (bb, b) } else { (ba, a) };
                if other.kind == Kind::Kinematic && other.awake {
                    woken.push(dynamic);
                }
            }
        }
        // A joint between two dynamic bodies joins them; one to a kinematic body wakes the dynamic one while it moves.
        for joint in &self.joints {
            let (a, b) = (joint.def.a, joint.def.b);
            let (ba, bb) = (&self.bodies[a as usize], &self.bodies[b as usize]);
            if !ba.enabled || !bb.enabled {
                continue;
            }
            if ba.is_dynamic() && bb.is_dynamic() {
                self.union.union(a, b);
            } else {
                let (other, dynamic) = if ba.is_dynamic() { (bb, b) } else { (ba, a) };
                if other.kind == Kind::Kinematic && other.awake {
                    woken.push(dynamic);
                }
            }
        }
        let count = self.union.islands(&mut self.island_of);
        self.counts.islands = count as u64;
        let mut awake = Vec::new();
        awake.resize(count, false);
        for (i, body) in self.bodies.iter().enumerate() {
            if body.is_dynamic() && body.awake {
                awake[self.island_of[i] as usize] = true;
            }
        }
        for &b in &woken {
            awake[self.island_of[b as usize] as usize] = true;
            self.bodies[b as usize].sleep_time = 0.0;
        }
        self.counts.active_islands = awake.iter().filter(|&&active| active).count() as u64;
        for (i, body) in self.bodies.iter_mut().enumerate() {
            if body.is_dynamic() && body.enabled && !body.awake && awake[self.island_of[i] as usize] {
                body.awake = true;
                body.sleep_time = 0.0;
            }
        }
    }

    /// Sleep timers, then every island whose bodies have all been slow for the sleep time goes to sleep.
    fn sleep(&mut self, dt: f32) {
        let threshold = self.settings.sleep_threshold;
        let mut awake_bodies = 0u64;
        for (id, body) in self.bodies.iter_mut().enumerate() {
            if body.kind == Kind::Static || !body.awake {
                continue;
            }
            awake_bodies += 1;
            let actual_speed = body.sleep_speed().max(self.scratch.pose_speed.get(id).copied().unwrap_or(0.0));
            body.sleep_time = if body.can_sleep { sleep_tick(body.sleep_time, actual_speed, threshold, dt) } else { 0.0 };
            if body.kind == Kind::Kinematic && body.sleep_time > 0.0 {
                // A kinematic body at rest sleeps alone: it is in no island.
                if self.settings.sleep && body.sleep_time >= self.settings.sleep_time {
                    body.awake = false;
                }
            }
        }
        self.counts.awake_bodies = awake_bodies;
        if !self.settings.sleep {
            return;
        }
        let count = self.counts.islands as usize;
        let mut least = Vec::new();
        least.resize(count, f32::INFINITY);
        for (i, body) in self.bodies.iter().enumerate() {
            if body.is_dynamic() && body.awake {
                let slot = &mut least[self.island_of[i] as usize];
                *slot = slot.min(body.sleep_time);
            }
        }
        for (i, body) in self.bodies.iter_mut().enumerate() {
            if body.is_dynamic() && body.awake && least[self.island_of[i] as usize] >= self.settings.sleep_time {
                body.awake = false;
                body.linear_velocity = V2::ZERO;
                body.angular_velocity = 0.0;
            }
        }
    }

    /// The total kinetic energy of the dynamic bodies.
    pub fn kinetic_energy(&self) -> f64 {
        self.bodies
            .iter()
            .filter(|b| b.is_dynamic())
            .map(|b| 0.5 * (b.mass as f64 * b.linear_velocity.length_squared() as f64 + b.inertia as f64 * (b.angular_velocity as f64) * (b.angular_velocity as f64)))
            .sum()
    }

    /// The angle of a body, read from its rotation pair (for tests and debugging; the step never needs it).
    pub fn angle(&self, body: u32) -> Result<f32, PhysicsError> {
        let q = self.bodies.get(body as usize).ok_or(PhysicsError::InvalidHandle)?.xf.q;
        if !q.c.is_finite() || !q.s.is_finite() { return Err(PhysicsError::NotFinite); }
        if !nonzero_rotation(q) { return Err(PhysicsError::InvalidParameter); }
        Ok(crate::math::atan2(q.s, q.c))
    }
}

fn nonzero_rotation(q: Rot) -> bool { q.c != 0.0 || q.s != 0.0 }

fn validate_body_state(body: &Body) -> Result<(), PhysicsError> {
    if !finite_body(body) { return Err(PhysicsError::NotFinite); }
    if !nonzero_rotation(body.xf.q) { return Err(PhysicsError::InvalidParameter); }
    Ok(())
}

fn finite_body(body: &Body) -> bool {
    [body.xf.p.x, body.xf.p.y, body.xf.q.c, body.xf.q.s, body.center.x, body.center.y, body.local_center.x, body.local_center.y, body.linear_velocity.x, body.linear_velocity.y, body.angular_velocity, body.mass, body.inv_mass, body.inertia, body.inv_inertia, body.extent, body.linear_damping, body.angular_damping, body.gravity_scale, body.sleep_time].into_iter().all(f32::is_finite)
        && body.exact_center.into_iter().all(f64::is_finite)
}

fn finite_vector(v: V2) -> bool { v.x.is_finite() && v.y.is_finite() }

fn validate_inverse_metric(inverse: f32) -> Result<(), PhysicsError> {
    if !inverse.is_finite() { return Err(PhysicsError::NotFinite); }
    if inverse < 0.0 { return Err(PhysicsError::InvalidParameter); }
    if inverse > 0.0 && !(1.0 / inverse).is_finite() { return Err(PhysicsError::ArithmeticOverflow); }
    Ok(())
}

fn finite_solver_caches(world: &World) -> bool {
    world.contacts.iter().all(|c| c.normal_impulse[..c.manifold.count].iter().chain(&c.tangent_impulse[..c.manifold.count]).all(|v| v.is_finite()))
        && world.joints.iter().all(|j| j.lock.into_iter().chain([j.lower, j.upper, j.motor]).all(f32::is_finite))
}

fn validate_shape(shape: &Shape) -> Result<(), PhysicsError> {
    validate_collision_core(&shape.core)?;
    if [shape.density, shape.friction, shape.restitution].into_iter().any(|v| !v.is_finite())
        || shape.ghosts.into_iter().flatten().any(|v| !finite_vector(v)) { return Err(PhysicsError::NotFinite); }
    if shape.density < 0.0 || shape.friction < 0.0 || shape.restitution < 0.0 { return Err(PhysicsError::InvalidParameter); }
    Ok(())
}

fn validate_joint_def(def: &JointDef) -> Result<(), PhysicsError> {
    if !finite_vector(def.anchor_a) || !finite_vector(def.anchor_b) { return Err(PhysicsError::NotFinite); }
    let nonnegative = |values: &[f32]| -> Result<(), PhysicsError> {
        if values.iter().any(|v| !v.is_finite()) { return Err(PhysicsError::NotFinite); }
        if values.iter().any(|&v| v < 0.0) { return Err(PhysicsError::InvalidParameter); }
        Ok(())
    };
    let limits_and_motor = |limits: Option<(f32, f32)>, motor: Option<Motor>| -> Result<(), PhysicsError> {
        if let Some((lo, hi)) = limits {
            if !lo.is_finite() || !hi.is_finite() { return Err(PhysicsError::NotFinite); }
            if lo > hi { return Err(PhysicsError::InvalidParameter); }
        }
        if let Some(motor) = motor {
            if !motor.target_position.is_finite() || !motor.target_velocity.is_finite()
                || motor.max_force.is_nan() || motor.max_force == f32::NEG_INFINITY { return Err(PhysicsError::NotFinite); }
            nonnegative(&[motor.stiffness, motor.damping])?;
            // Positive infinity is the documented unbounded-force sentinel, including Motor::velocity's default.
            if motor.max_force < 0.0 { return Err(PhysicsError::InvalidParameter); }
        }
        Ok(())
    };
    match def.kind {
        JointKind::Revolute { limits, motor } => limits_and_motor(limits, motor),
        JointKind::Prismatic { axis, limits, motor } => {
            if !finite_vector(axis) { return Err(PhysicsError::NotFinite); }
            if axis.x == 0.0 && axis.y == 0.0 { return Err(PhysicsError::Degenerate); }
            limits_and_motor(limits, motor)
        }
        JointKind::Fixed { angle_a, angle_b } => {
            if [angle_a.c, angle_a.s, angle_b.c, angle_b.s].into_iter().any(|v| !v.is_finite()) { Err(PhysicsError::NotFinite) } else { Ok(()) }
        }
        JointKind::Generic { frame_a, frame_b, .. } => {
            if [frame_a.c, frame_a.s, frame_b.c, frame_b.s].into_iter().any(|v| !v.is_finite()) { Err(PhysicsError::NotFinite) } else { Ok(()) }
        }
        JointKind::Rope { length } => nonnegative(&[length]),
        JointKind::Spring { rest_length, stiffness, damping } => nonnegative(&[rest_length, stiffness, damping]),
        JointKind::Target { hertz, damping, max_force } => {
            nonnegative(&[hertz, damping])?;
            // Positive infinity is an unbounded pull, as a motor's.
            if max_force.is_nan() || max_force < 0.0 { Err(PhysicsError::InvalidParameter) } else { Ok(()) }
        }
        JointKind::Distance { length, spring, limits, motor } => {
            if !length.is_finite() || spring.is_some_and(|(h, d)| !h.is_finite() || !d.is_finite()) { return Err(PhysicsError::NotFinite); }
            if !(length > 0.0) || spring.is_some_and(|(h, d)| h < 0.0 || d < 0.0) || limits.is_some_and(|(lo, _)| !(lo >= 0.0)) { return Err(PhysicsError::InvalidParameter); }
            limits_and_motor(limits, motor)
        }
        JointKind::Weld { reference, linear_hertz, linear_damping, angular_hertz, angular_damping } => {
            if ![reference.c, reference.s, linear_hertz, linear_damping, angular_hertz, angular_damping].iter().all(|x| x.is_finite()) { return Err(PhysicsError::NotFinite); }
            if linear_hertz < 0.0 || linear_damping < 0.0 || angular_hertz < 0.0 || angular_damping < 0.0 { Err(PhysicsError::InvalidParameter) } else { Ok(()) }
        }
        JointKind::Gear { ratio, carrier_a, carrier_b, anchor_ca, anchor_cb, axis_a, axis_b, constant, .. } => {
            if ![anchor_ca, anchor_cb, axis_a, axis_b].iter().all(|&p| finite_vector(p)) || !ratio.is_finite() || !constant.is_finite() { return Err(PhysicsError::NotFinite); }
            let _ = (carrier_a, carrier_b);
            if ratio == 0.0 { Err(PhysicsError::InvalidParameter) } else { Ok(()) }
        }
        JointKind::Pulley { ground_a, ground_b, length, ratio } => {
            if !finite_vector(ground_a) || !finite_vector(ground_b) || !length.is_finite() || !ratio.is_finite() { return Err(PhysicsError::NotFinite); }
            if !(length > 0.0) || !(ratio > 0.0) { Err(PhysicsError::InvalidParameter) } else { Ok(()) }
        }
        JointKind::Wheel { axis, hertz, damping, limits, motor } => {
            if !finite_vector(axis) { return Err(PhysicsError::NotFinite); }
            if axis.x == 0.0 && axis.y == 0.0 { return Err(PhysicsError::Degenerate); }
            nonnegative(&[hertz, damping])?;
            limits_and_motor(limits, motor)
        }
        JointKind::Motor { angle, max_force, max_torque, correction } => {
            if !angle.is_finite() || !correction.is_finite() { return Err(PhysicsError::NotFinite); }
            if !(0.0..=1.0).contains(&correction) { return Err(PhysicsError::InvalidParameter); }
            if max_force.is_nan() || max_force < 0.0 || max_torque.is_nan() || max_torque < 0.0 { Err(PhysicsError::InvalidParameter) } else { Ok(()) }
        }
    }
}

/// The length of the gravity vector, for the solver's chain rule.
pub(crate) fn gravity_length(settings: &Settings) -> f32 {
    sqrt(settings.gravity.length_squared())
}

#[cfg(test)]
#[path = "world_bounds_tests.rs"]
mod bounds_tests;
