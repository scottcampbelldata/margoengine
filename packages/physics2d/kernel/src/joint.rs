// 2D joints on the soft step (Catto, "Solver2D", 2024; soft constraints, Catto, "Soft Constraints", GDC 2011): each
// substep the biased pass pulls positional error out through a spring at `joint_hertz` and `joint_damping`, and the
// relaxing pass solves the same rows rigidly with no bias, as contacts do. Rows are built from the current poses at every
// pass, so a joint's arms turn with its bodies within the step.
//
// The joints are the ones physics2d names (`packages/physics2d/src/joint.ts`): revolute (a shared point, optional
// angle limits and motor), prismatic (a line in A's frame the anchors stay on, the relative angle held, optional limits
// and motor along the line), fixed (a shared point and a relative angle), rope (a distance at most `length`) and spring
// (a distance spring of stiffness k and damping c). Derivations of the row Jacobians: the time derivative of each
// position error (Erin Catto, "Modeling and Solving Constraints", GDC 2009; Witkin, "Constrained Dynamics", SIGGRAPH
// 1999 course notes).
//
// Locks, the rows a joint holds at zero (the point, a weld's angle, a slider's perpendicular and angle), are solved
// whole along paths. Along a path of joints, K = J M^-1 J^T is block tridiagonal (Baraff, "Linear-Time Dynamics using
// Lagrange Multipliers", SIGGRAPH 1996), so block elimination solves every lock of the path exactly in one sweep, in
// time linear in its length. Gauss-Seidel moves a load one joint a pass, so a light chain under a heavy end stretches. A
// path is a run of joints whose dynamic bodies each carry at most two locked joints; a static or kinematic body ends a
// path, as its infinite mass couples nothing. A set of joints with a branch (a body with three or more) and no ring is a
// tree, and `tree.rs` solves it exactly in one sweep too (Baraff's tree elimination). A ring (a joint that closes a loop)
// and every joint of a component that has one are solved by block Gauss-Seidel, one joint's locks at a time: in the 30 by 30 grid, long paths snaking through the mesh fought the cross joints and
// left 8.7 mm gaps where joint-by-joint blocks leave 3.96. Every lock is warm started.
//
// The exact sweep alone does not hold a chain under a heavy load: the 1000:1 chain of 50 still flew to 69 times its
// length. The cause is the geometric stiffness of a taut joint, a stiff mode the substep cannot follow (see `stiffen`),
// and the cure is that paper's implicit diagonal: with it the chain stretches 0.55 percent. Neither alone does it: the
// stiffness with Gauss-Seidel locks left 63 times (tests/joints.rs).
//
// Limits and the rope are one-sided rows treated like contact rows: an open gap is a speculative row that lets the
// bodies close it within the substep, a closed one is soft in the biased pass and rigid in the relaxing one, and the
// impulse keeps one sign. A motor is a force F = k (target - x) + c (target speed - x'), taken implicitly: with
// s = h (h k + c) and m the row's effective mass, the substep impulse is m s / (m + s) (-(h k / s) e + (h c / s) v_t - x'),
// e = x - target, which is the soft row form with mass scale s / (m + s) and impulse scale m / (m + s), clamped to the
// motor's most force times h. A spring joint is the same with no target. A row with stiffness up to omega h = 1 (a spring
// joint, the distance joint's spring, a wheel's suspension, a spring motor) instead takes the exact map of its linear
// oscillator once a substep, in the biased pass (`spring_step`), so an undamped spring keeps its amplitude and period;
// a stiffer one is soft in the biased pass, held to a quarter of the substep rate, and rigid in the relaxing pass
// (`stiff_spring`). Angles come from the bodies' rotation pairs by
// the kernel's own arc tangent (math.rs), built from + - * / and sqrt only, so the step stays deterministic; a revolute
// limit reads the relative angle from -pi to pi, so limits lie within that range.
use alloc::vec::Vec;

use crate::math::{Rot, V2, atan2, v2};
use crate::solver::{Soft, soft};
use crate::world::{Body, World};

/// A motor on a revolute angle or a prismatic line: F = stiffness (target - x) + damping (target speed - x').
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Motor {
    pub target_position: f32,
    pub target_velocity: f32,
    pub stiffness: f32,
    pub damping: f32,
    /// The most force (prismatic) or torque (revolute); infinity for no bound.
    pub max_force: f32,
    /// Not zero: stiffness and damping are per unit of the row's effective mass, so a light body and a heavy one follow the motor
    /// alike (the acceleration model); zero is a force, in newtons per metre or per radian.
    pub per_mass: f32,
}

impl Motor {
    /// A velocity motor, physics2d's `{ targetVelocity, factor }`.
    pub fn velocity(target: f32, factor: f32) -> Motor {
        Motor { target_position: 0.0, target_velocity: target, stiffness: 0.0, damping: factor, max_force: f32::INFINITY, per_mass: 0.0 }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum JointKind {
    Revolute { limits: Option<(f32, f32)>, motor: Option<Motor> },
    /// `axis` in A's frame.
    Prismatic { axis: V2, limits: Option<(f32, f32)>, motor: Option<Motor> },
    /// B's frame turned by `angle_b` sits on A's frame turned by `angle_a` (each a rotation pair).
    Fixed { angle_a: Rot, angle_b: Rot },
    /// Any mix of the three locks of a joint in the plane: A's frame (turned by `frame_a`) has its x axis, its y axis or
    /// the turn between the frames held, and what is not held is free. `lock_x` and `lock_y` together hold a point; one
    /// alone is a pin-slot (the anchor slides along the other axis). The frames' turn is `frame_a` less `frame_b`.
    Generic { lock_x: bool, lock_y: bool, lock_angle: bool, frame_a: Rot, frame_b: Rot },
    Rope { length: f32 },
    Spring { rest_length: f32, stiffness: f32, damping: f32 },
    /// B's anchor pulled to A's (the target, `anchor_a`, in A's frame) by a spring of `hertz` and damping ratio `damping`,
    /// its pull capped at `max_force` as a vector (Box2D's mouse joint): a soft point, not a lock.
    Target { hertz: f32, damping: f32, max_force: f32 },
    /// B's anchor driven to A's and B's angle to A's turned by `angle`, by velocity with a share `correction` of the error
    /// taken back each substep, the push capped at `max_force` as a vector and the turn at `max_torque` (Box2D's motor joint;
    /// with `correction` 0 it holds the relative speed and spin at zero, Box2D's and Planck.js's friction joint).
    Motor { angle: f32, max_force: f32, max_torque: f32, correction: f32 },
    /// A wheel on a suspension (Box2D's and Planck.js's wheel joint): B's anchor held on the line through A's along `axis`
    /// (in A's frame), B free to turn; a spring of `hertz` and damping ratio `damping` along the line (per unit of the
    /// line's effective mass, so the same spring for any load; `hertz` 0 leaves it free), optional `limits` on it and a
    /// `motor` on B's turn. The spring's impulse is kept in `lock[2]`, which the one lock leaves free.
    Wheel { axis: V2, hertz: f32, damping: f32, limits: Option<(f32, f32)>, motor: Option<Motor> },
    /// A rope over two pulleys fixed in the world at `ground_a` and `ground_b` (Planck.js's pulley joint): A's anchor's
    /// distance from `ground_a` plus `ratio` times B's from `ground_b` is held at `length`. Its impulse is `motor`.
    Pulley { ground_a: V2, ground_b: V2, length: f32, ratio: f32 },
    /// Gears two joints (Planck.js's gear joint): A's coordinate plus `ratio` times B's is held at `constant`. A side's
    /// coordinate is between its body and its carrier (`carrier_a`, `carrier_b`, which may move): the turn between them
    /// (`axis` zero, a revolute joint, wound past each full turn in `wound`) or the travel of the body's anchor from the
    /// carrier's (`anchor_ca`, `anchor_cb`) along `axis` in the carrier's frame (a prismatic joint). Its impulse is `motor`.
    Gear { ratio: f32, carrier_a: u32, carrier_b: u32, anchor_ca: V2, anchor_cb: V2, axis_a: V2, axis_b: V2, constant: f32, wound_a: f32, wound_b: f32 },
    /// A soft weld (Box2D's weld joint): B held to A at `reference` (B's turn relative to A's) by a spring of
    /// `linear_hertz` on the point and `angular_hertz` on the angle, each with its damping ratio; a hertz of 0 holds that
    /// part with the joints' own stiffness. The point's impulse is `lower`, `upper`; the angle's `motor`.
    Weld { reference: Rot, linear_hertz: f32, linear_damping: f32, angular_hertz: f32, angular_damping: f32 },
    /// Box2D's distance joint: the anchors held `length` apart, rigidly (`spring` none) or by a spring of a frequency and
    /// damping ratio on the line's own effective mass (a hertz of 0 lets the length go free), between `limits` (min,
    /// max), with a `motor` on the length. The length's impulse is `lock[0]`; the limits' `lower`, `upper`; the motor's
    /// `motor`.
    Distance { length: f32, spring: Option<(f32, f32)>, limits: Option<(f32, f32)>, motor: Option<Motor> },
}

#[derive(Clone, Copy, Debug)]
pub struct JointDef {
    pub kind: JointKind,
    pub a: u32,
    pub b: u32,
    /// Anchors in each body's frame (from the body's origin).
    pub anchor_a: V2,
    pub anchor_b: V2,
    /// Whether the two bodies' shapes still collide.
    pub collide: bool,
}

/// A joint and the impulses it has given this substep (and, for rows that are warm started, kept for the next).
#[derive(Clone, Copy, Debug)]
pub struct Joint {
    pub def: JointDef,
    /// The locked rows, in the order `locks` gives them: the point's x and y, then a weld's angle; a slider's
    /// perpendicular and angle.
    pub lock: [f32; 3],
    /// The one-sided rows: a revolute's angle limits, a slider's line limits; a rope's pull is `upper`.
    pub lower: f32,
    pub upper: f32,
    /// The motor (revolute angle, slider line) or a spring joint's impulse.
    pub motor: f32,
    /// The substep the impulses above were last given at, s (0 before the joint was first solved): its force is them over
    /// it. Not part of a snapshot; a restored joint reads no force until its next step.
    pub h: f32,
}

impl Joint {
    pub fn new(def: JointDef) -> Joint {
        Joint { def, lock: [0.0; 3], lower: 0.0, upper: 0.0, motor: 0.0, h: 0.0 }
    }
}

/// The force (N) and torque (N m, about B's centre of mass) joint `index` puts on body B, from the impulses of its last
/// substep over that substep: its locks' rows and its limits', motor's, rope's or spring's, at the joints' poses now.
pub fn reaction(world: &World, index: usize) -> (V2, f32) {
    let joint = &world.joints[index];
    let def = &joint.def;
    if !(joint.h > 0.0) {
        return (V2::ZERO, 0.0);
    }
    if let JointKind::Gear { .. } = def.kind {
        return gear_reaction(world, joint);
    }
    let (ba, bb) = (&world.bodies[def.a as usize], &world.bodies[def.b as usize]);
    let pair = Pair {
        a: Side::of(ba, ba.inv_inertia, def.anchor_a),
        b: Side::of(bb, bb.inv_inertia, def.anchor_b),
        offset: bb.center_from(ba.exact_center),
        centre_a: ba.exact_center,
        centre_b: bb.exact_center,
    };
    let (mut force, mut torque) = (V2::ZERO, 0.0);
    let mut add = |row: Row, impulse: f32| {
        force = force.add(row.lin.scale(impulse));
        torque += row.ang_b * impulse;
    };
    let l = locks(def, &pair);
    for k in 0..l.n {
        add(l.rows[k], joint.lock[k]);
    }
    match def.kind {
        JointKind::Revolute { .. } => add(ANGLE, joint.lower - joint.upper + joint.motor),
        JointKind::Prismatic { axis, .. } => {
            let (u, d) = (pair.a.q.apply(axis), pair.separation());
            add(pair.line(u, d), joint.lower - joint.upper + joint.motor);
        }
        JointKind::Fixed { .. } | JointKind::Generic { .. } => {}
        JointKind::Rope { .. } => add(pair.along(pair.separation().normalize().0), -joint.upper),
        JointKind::Spring { .. } => add(pair.along(pair.separation().normalize().0), joint.motor),
        JointKind::Target { .. } => {
            add(pair.along(v2(1.0, 0.0)), joint.lower);
            add(pair.along(v2(0.0, 1.0)), joint.upper);
        }
        JointKind::Motor { .. } | JointKind::Weld { .. } => {
            add(pair.along(v2(1.0, 0.0)), joint.lower);
            add(pair.along(v2(0.0, 1.0)), joint.upper);
            add(ANGLE, joint.motor);
        }
        JointKind::Wheel { axis, .. } => {
            let (u, d) = (pair.a.q.apply(axis), pair.separation());
            add(pair.line(u, d), joint.lower - joint.upper + joint.lock[2]);
            add(ANGLE, joint.motor);
        }
        JointKind::Pulley { ground_a, ground_b, ratio, .. } => {
            // B's strand pulls it toward its ground anchor by `ratio` times the rope's tension.
            if let Some((_, _, ub, _)) = strands(&pair, ground_a, ground_b) {
                let pull = ub.scale(ratio * joint.motor);
                force = force.add(pull);
                torque += pair.b.r.cross(pull);
            }
        }
        JointKind::Distance { .. } => {
            let (u, distance) = pair.separation().normalize();
            if distance > 0.0 {
                add(pair.along(u), joint.lock[0] + joint.lower - joint.upper + joint.motor);
            }
        }
        JointKind::Gear { .. } => {}
    }
    (force.scale(1.0 / joint.h), torque / joint.h)
}

/// A body as the joint solver sees it.
#[derive(Clone, Copy)]
pub struct Side {
    pub inv_mass: f32,
    pub inv_i: f32,
    pub v: V2,
    pub w: f32,
    pub q: Rot,
    /// From the centre of mass to the anchor, world axes.
    pub r: V2,
}

impl Side {
    fn of(body: &Body, inv_i: f32, anchor: V2) -> Side {
        let dynamic = body.is_dynamic();
        Side {
            inv_mass: if dynamic { body.inv_mass } else { 0.0 },
            inv_i: if dynamic { inv_i } else { 0.0 },
            v: body.linear_velocity,
            w: body.angular_velocity,
            q: body.xf.q,
            r: body.xf.q.apply(anchor.sub(body.local_center)),
        }
    }
}

/// The two sides' relative place: B's centre of mass less A's, rounded once from doubles.
pub struct Pair {
    pub a: Side,
    pub b: Side,
    pub offset: V2,
    /// The two centres of mass in the world, exactly: for a joint to a point fixed in the world (a pulley's ground anchors).
    pub centre_a: [f64; 2],
    pub centre_b: [f64; 2],
}

/// The terms of one pass.
#[derive(Clone, Copy)]
pub struct Pass {
    pub h: f32,
    pub inv_h: f32,
    pub biased: bool,
    pub spring: Soft,
    pub max_push: f32,
}

/// One scalar row: the speed along it is lin . (vb - va) + ang_b wb - ang_a wa.
#[derive(Clone, Copy)]
pub(crate) struct Row {
    lin: V2,
    ang_a: f32,
    ang_b: f32,
}

impl Pair {
    fn of(world: &World, inv_i: &[f32], def: &JointDef) -> Pair {
        let (ba, bb) = (&world.bodies[def.a as usize], &world.bodies[def.b as usize]);
        Pair {
            a: Side::of(ba, inv_i[def.a as usize], def.anchor_a),
            b: Side::of(bb, inv_i[def.b as usize], def.anchor_b),
            offset: bb.center_from(ba.exact_center),
            centre_a: ba.exact_center,
            centre_b: bb.exact_center,
        }
    }
    fn store(&self, world: &mut World, def: &JointDef) {
        for (id, s) in [(def.a, self.a), (def.b, self.b)] {
            let body = &mut world.bodies[id as usize];
            if body.is_dynamic() {
                body.linear_velocity = s.v;
                body.angular_velocity = s.w;
            }
        }
    }
    #[inline]
    fn separation(&self) -> V2 {
        self.offset.add(self.b.r).sub(self.a.r)
    }
    #[inline]
    fn speed(&self, row: Row) -> f32 {
        row.lin.dot(self.b.v.sub(self.a.v)) + row.ang_b * self.b.w - row.ang_a * self.a.w
    }
    #[inline]
    fn push(&mut self, row: Row, impulse: f32) {
        self.a.v = self.a.v.sub(row.lin.scale(impulse * self.a.inv_mass));
        self.a.w -= row.ang_a * impulse * self.a.inv_i;
        self.b.v = self.b.v.add(row.lin.scale(impulse * self.b.inv_mass));
        self.b.w += row.ang_b * impulse * self.b.inv_i;
    }
    /// B's angle relative to A's turned by `reference`, from -pi to pi.
    #[inline]
    fn relative_angle(&self, reference: Rot) -> f32 {
        let r = self.a.q.inverse_mul(self.b.q).mul(Rot { c: reference.c, s: -reference.s });
        atan2(r.s, r.c)
    }
    /// A row along `u` between the two anchors.
    #[inline]
    fn along(&self, u: V2) -> Row {
        Row { lin: u, ang_a: self.a.r.cross(u), ang_b: self.b.r.cross(u) }
    }
    /// The row of the line coordinate u . d, with u fixed in A's frame: A's arm runs to B's anchor.
    #[inline]
    fn line(&self, u: V2, d: V2) -> Row {
        Row { lin: u, ang_a: d.add(self.a.r).cross(u), ang_b: self.b.r.cross(u) }
    }
}

const ANGLE: Row = Row { lin: V2::ZERO, ang_a: 1.0, ang_b: 1.0 };

impl Row {
    #[inline]
    fn neg(self) -> Row {
        Row { lin: self.lin.neg(), ang_a: -self.ang_a, ang_b: -self.ang_b }
    }
}

/// The locked rows of a joint at its current pose and the error each holds at zero; `point` when the first two are a
/// point's x and y, whose bias is capped as one vector.
pub(crate) struct Locks {
    n: usize,
    rows: [Row; 3],
    error: [f32; 3],
    point: bool,
}

fn locks(def: &JointDef, pair: &Pair) -> Locks {
    let none = Row { lin: V2::ZERO, ang_a: 0.0, ang_b: 0.0 };
    let point = |pair: &Pair| {
        let c = pair.separation();
        (pair.along(v2(1.0, 0.0)), pair.along(v2(0.0, 1.0)), c)
    };
    match def.kind {
        JointKind::Revolute { .. } => {
            let (x, y, c) = point(pair);
            Locks { n: 2, rows: [x, y, none], error: [c.x, c.y, 0.0], point: true }
        }
        JointKind::Fixed { angle_a, angle_b } => {
            // A's frame turned by angle_a meets B's turned by angle_b: B relative to A is angle_a less angle_b.
            let reference = angle_a.mul(Rot { c: angle_b.c, s: -angle_b.s });
            let (x, y, c) = point(pair);
            Locks { n: 3, rows: [x, y, ANGLE], error: [c.x, c.y, pair.relative_angle(reference)], point: true }
        }
        JointKind::Prismatic { axis, .. } => {
            let u = pair.a.q.apply(axis);
            let d = pair.separation();
            let p = u.left();
            Locks { n: 2, rows: [pair.line(p, d), ANGLE, none], error: [p.dot(d), pair.relative_angle(Rot::IDENTITY), 0.0], point: false }
        }
        JointKind::Wheel { axis, .. } => {
            let u = pair.a.q.apply(axis);
            let d = pair.separation();
            let p = u.left();
            Locks { n: 1, rows: [pair.line(p, d), none, none], error: [p.dot(d), 0.0, 0.0], point: false }
        }
        JointKind::Generic { lock_x, lock_y, lock_angle, frame_a, frame_b } => {
            let reference = frame_a.mul(Rot { c: frame_b.c, s: -frame_b.s });
            let mut l = Locks { n: 0, rows: [none; 3], error: [0.0; 3], point: false };
            let mut add = |row: Row, error: f32| {
                l.rows[l.n] = row;
                l.error[l.n] = error;
                l.n += 1;
            };
            if lock_x && lock_y {
                // A held point: its two rows are capped as one vector.
                let (x, y, c) = point(pair);
                add(x, c.x);
                add(y, c.y);
                l.point = true;
            } else {
                let ex = pair.a.q.apply(frame_a.apply(v2(1.0, 0.0)));
                let d = pair.separation();
                if lock_x {
                    add(pair.line(ex, d), ex.dot(d));
                }
                if lock_y {
                    let ey = ex.left();
                    add(pair.line(ey, d), ey.dot(d));
                }
            }
            if lock_angle {
                add(ANGLE, pair.relative_angle(reference));
            }
            l
        }
        JointKind::Rope { .. }
        | JointKind::Spring { .. }
        | JointKind::Target { .. }
        | JointKind::Motor { .. }
        | JointKind::Pulley { .. }
        | JointKind::Gear { .. }
        | JointKind::Weld { .. }
        | JointKind::Distance { .. } => {
            Locks { n: 0, rows: [none; 3], error: [0.0; 3], point: false }
        }
    }
}

/// Whether a joint of this kind has locked rows.
#[inline]
fn locked(kind: &JointKind) -> bool {
    !matches!(
        kind,
        JointKind::Rope { .. } | JointKind::Spring { .. } | JointKind::Target { .. } | JointKind::Motor { .. } | JointKind::Pulley { .. } | JointKind::Gear { .. } | JointKind::Weld { .. } | JointKind::Distance { .. }
    )
}

/// The speed each lock should reach: 0 relaxing, minus the spring's pull biased, a point's pull capped as a vector.
fn lock_bias(l: &Locks, pass: &Pass) -> [f32; 3] {
    let mut bias = [0.0; 3];
    if !pass.biased {
        return bias;
    }
    let rate = pass.spring.bias_rate;
    let mut start = 0;
    if l.point {
        let (dir, length) = v2(l.error[0], l.error[1]).normalize();
        let b = dir.scale((rate * length).min(pass.max_push));
        bias[0] = b.x;
        bias[1] = b.y;
        start = 2;
    }
    for k in start..l.n {
        bias[k] = crate::math::clamp(rate * l.error[k], -pass.max_push, pass.max_push);
    }
    bias
}

/// The soft scales of a force spring of stiffness `k` and damping `c` on a row of effective mass `mass`.
#[inline]
fn force_spring(k: f32, c: f32, mass: f32, h: f32) -> Option<(f32, f32, f32)> {
    let s = h * (h * k + c);
    if !(s > 0.0) || !(mass > 0.0) {
        return None;
    }
    // (mass scale, impulse scale, bias per unit error)
    Some((s / (mass + s), mass / (mass + s), h * k / s))
}

/// A limit or motor row as it acts with its joint's locks held: each impulse along `row` comes with the lock impulses
/// -g that keep the locks where they were, g = K_ll^-1 K_l,row, so its effective mass is that of the Schur complement
/// k = K_row,row - K_row,l g and its speed is the row's less g of the locks'. Alone on the free body the locks would take
/// most of each impulse back in their own solve, and one pass a substep would not settle it: a pendulum's angle limit
/// let the swing through by 69 mrad.
struct Coupled {
    row: Row,
    locks: [Row; 3],
    n: usize,
    g: [f32; 3],
    k: f32,
}

impl Pair {
    #[inline]
    fn product(&self, x: Row, y: Row) -> f64 {
        ((self.a.inv_mass + self.b.inv_mass) * x.lin.dot(y.lin) + self.a.inv_i * x.ang_a * y.ang_a + self.b.inv_i * x.ang_b * y.ang_b) as f64
    }
}

impl Coupled {
    fn new(pair: &Pair, row: Row, l: &Locks) -> Coupled {
        let mut kll = [[0.0f64; 3]; 3];
        let mut klr = [0.0f64; 3];
        for r in 0..l.n {
            for c in 0..l.n {
                kll[r][c] = pair.product(l.rows[r], l.rows[c]);
            }
            klr[r] = pair.product(l.rows[r], row);
        }
        let g = mul_v(&invert(&kll, l.n), &klr, l.n);
        let mut k = pair.product(row, row);
        for r in 0..l.n {
            k -= klr[r] * g[r];
        }
        Coupled { row, locks: l.rows, n: l.n, g: [g[0] as f32, g[1] as f32, g[2] as f32], k: k as f32 }
    }
    #[inline]
    fn speed(&self, pair: &Pair) -> f32 {
        let mut v = pair.speed(self.row);
        for r in 0..self.n {
            v -= self.g[r] * pair.speed(self.locks[r]);
        }
        v
    }
    #[inline]
    fn push(&self, pair: &mut Pair, impulse: f32, lock: &mut [f32; 3]) {
        pair.push(self.row, impulse);
        for r in 0..self.n {
            pair.push(self.locks[r], -self.g[r] * impulse);
            lock[r] -= self.g[r] * impulse;
        }
    }
}

/// A one-sided row whose error `gap` must stay at or above 0, pushing only one way.
#[inline]
fn inequality(pair: &mut Pair, row: &Coupled, gap: f32, impulse: &mut f32, lock: &mut [f32; 3], pass: &Pass) {
    let k = row.k;
    if !(k > 0.0) {
        return;
    }
    let mass = 1.0 / k;
    let v = row.speed(pair);
    let (bias, ms, is) = if gap > 0.0 {
        (gap * pass.inv_h, 1.0, 0.0)
    } else if pass.biased {
        ((pass.spring.bias_rate * gap).max(-pass.max_push), pass.spring.mass_scale, pass.spring.impulse_scale)
    } else {
        (0.0, 1.0, 0.0)
    };
    let total = (*impulse - ms * mass * (v + bias) - is * *impulse).max(0.0);
    let delta = total - *impulse;
    *impulse = total;
    row.push(pair, delta, lock);
}

/// A two-sided row held at `error` 0: soft by the joints' spring in the biased pass, rigid relaxing.
#[inline]
fn equality(pair: &mut Pair, row: &Coupled, error: f32, impulse: &mut f32, lock: &mut [f32; 3], pass: &Pass) {
    let k = row.k;
    if !(k > 0.0) {
        return;
    }
    let (bias, ms, is) = if pass.biased {
        ((pass.spring.bias_rate * error).max(-pass.max_push), pass.spring.mass_scale, pass.spring.impulse_scale)
    } else {
        (0.0, 1.0, 0.0)
    };
    let delta = -ms * (row.speed(pair) + bias) / k - is * *impulse;
    *impulse += delta;
    row.push(pair, delta, lock);
}

/// A motor or spring row: x is the row's coordinate (angle or length), `m` its aims. A row with stiffness is a spring:
/// it acts once a substep, in the biased pass, by `spring_step`'s exact map, and the relaxing pass leaves it alone, since
/// solving it again at the moved coordinate would kick it a second time. A spring stiffer than the exact range is a soft
/// row as the soft step makes every stiff row (`stiff_spring`): its spring, held to a quarter of the substep rate, in the
/// biased pass, and rigid with no bias in the relaxing pass. A row with damping only (a velocity motor) is the implicit
/// damper of the soft row form in every pass, as before.
#[inline]
fn motor_row(pair: &mut Pair, row: &Coupled, x: f32, m: &Motor, impulse: &mut f32, lock: &mut [f32; 3], pass: &Pass) {
    let k = row.k;
    if !(k > 0.0) {
        return;
    }
    let h = pass.h;
    let mass = 1.0 / k;
    let (stiffness, damping) = if m.per_mass != 0.0 { (m.stiffness * mass, m.damping * mass) } else { (m.stiffness, m.damping) };
    let v = row.speed(pair);
    let most = m.max_force * h;
    let exact = if stiffness > 0.0 { spring_step(stiffness * k, damping * k, h) } else { None };
    let total = if let Some(step) = exact {
        if !pass.biased {
            return;
        }
        // v_new = (1 - ms) v - (pull / h) e + lead v_t: the impulse ms (held - m v) - m ((pull / h) e - lead v_t), held
        // cancelled by its own warm start, so solving it again at the same coordinate changes nothing.
        let pull = step.pull / h * (x - m.target_position) - step.lead * m.target_velocity;
        crate::math::clamp(step.ms * *impulse - step.ms * mass * v - mass * pull, -most, most)
    } else if stiffness > 0.0 {
        if !pass.biased {
            // Rigid, no bias: the row's speed brought to its target speed, as the relaxing pass does for every stiff row.
            crate::math::clamp(*impulse - mass * (v - m.target_velocity), -most, most)
        } else {
            let (stiffness, damping) = stiff_spring(stiffness, damping, k, h);
            let Some((ms, is, per_error)) = force_spring(stiffness, damping, mass, h) else {
                return;
            };
            let s = h * (h * stiffness + damping);
            let bias = per_error * (x - m.target_position) - h * damping * m.target_velocity / s;
            crate::math::clamp(*impulse - ms * mass * (v + bias) - is * *impulse, -most, most)
        }
    } else {
        let Some((ms, is, per_error)) = force_spring(stiffness, damping, mass, h) else {
            return;
        };
        let s = h * (h * stiffness + damping);
        let bias = per_error * (x - m.target_position) - h * damping * m.target_velocity / s;
        crate::math::clamp(*impulse - ms * mass * (v + bias) - is * *impulse, -most, most)
    };
    let delta = total - *impulse;
    *impulse = total;
    row.push(pair, delta, lock);
}

/// The spring a row stiffer than the exact range takes in the biased pass: its own, or past a quarter of the substep
/// rate that rate with the same damping ratio (stiffness and damping in the row's units, `k` its inverse effective mass).
///
/// Past `EXACT_UNTIL` the row used to keep the soft step's implicit row at the spring's own stiffness in both passes
/// (KB-PHYS2D-STIFFCHAIN1). As omega h grows, that row's mass scale goes to 1 and its bias rate to 1 / h: each pass
/// takes out the row's whole stretch within the substep. One Gauss-Seidel pass leaves a stretch along a chain under a
/// heavy end, since a load moves one joint a pass and more slowly the larger the mass ratio (Tonge, Benevolenski and
/// Voroshilov, "Mass splitting for jitter-free parallel rigid body simulation", SIGGRAPH 2012), and the relaxing pass
/// solved the row again at the moved length, so that leftover stretch came back each substep as speed: a 20-ball chain
/// with a 100:1 end, 1000 Hz springs at 4 substeps, gained energy from its 18th step on in a transverse zigzag of the
/// links at the fixed end and reached 1e8 m/s, where the end ball can reach 14 m/s falling. Solving the stiff row in the
/// biased pass only still gained 1.6e6 J, and a rigid relaxing pass after the full-stiffness row 3.1e5 J. The soft step
/// keeps every stiff row's spring within what the substep follows, a quarter of its rate, and lets the relaxing pass
/// take out with no bias the speed the spring's push left (Catto, "Solver2D", 2024; "Soft Constraints", GDC 2011; the
/// rigid joints' `joint_spring` here); Macklin et al., "Small Steps in Physics Simulation" (SCA 2019), for why the
/// substep, not more passes, sets what a step resolves, and Tamis and Andrews, "Visualizing the stability of mass-spring
/// systems" (2015), for the stiffness past which an explicit step of the spring diverges. Taken the same way, the chain
/// never gains energy at 80 and 1000 Hz at 1 substep or 1000 Hz at 4 (tests/spring_energy.rs). A spring past a quarter
/// of the substep rate stretches under a load as a quarter-rate spring does, as a rigid joint's row does
/// (docs/limits.md); within it the spring keeps its stiffness, and within `EXACT_UNTIL` the exact map is unchanged.
pub fn stiff_spring(stiffness: f32, damping: f32, k: f32, h: f32) -> (f32, f32) {
    let omega = crate::math::sqrt(stiffness * k);
    let most = core::f32::consts::FRAC_PI_2 / h;
    if omega > most {
        let r = most / omega;
        (stiffness * r * r, damping * r)
    } else {
        (stiffness, damping)
    }
}

/// One substep of a spring row, x'' = -k e - c (x' - v_t) per unit of the row's effective mass, e the coordinate less its
/// target: v_new = (1 - ms) v - (pull / h) e + lead v_t, then the pose moves by h v_new.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpringStep {
    pub ms: f32,
    pub pull: f32,
    pub lead: f32,
}

/// The stiffest spring, as omega h, that takes the exact map; a stiffer one keeps the soft step's implicit row.
pub const EXACT_UNTIL: f64 = 1.0;

/// The exact substep map of a spring of stiffness `k` and damping `c`, both per unit of effective mass, at substep `h`,
/// or `None` past `EXACT_UNTIL`.
///
/// The soft step's implicit row (Catto, "Soft Constraints", GDC 2011; "Solver2D", 2024) is backward Euler in the
/// spring: an undamped spring's map has determinant 1 / (1 + (omega h)^2) a substep, so it keeps (1 + (omega h)^2)^(-N/2)
/// of its amplitude over the N = 2 pi / (omega h) substeps of a cycle, about 1 - 2 pi^2 f h: 11.6 percent lost a cycle
/// at 1.5 Hz and 240 substeps a second, and twice that when the relaxing pass solves the row again at the moved pose.
/// With the pose update x_new = x + h v_new fixed, the one map of the form v_new = (1 - ms) v - (pull / h) e whose
/// eigenvalues are the continuous spring's own, exp((-zeta +- i sqrt(1 - zeta^2)) omega h), is the exact discretisation
/// of the linear oscillator (Gautschi, "Numerical integration of ordinary differential equations based on trigonometric
/// polynomials", Numer. Math. 3, 1961; Hairer, Lubich and Wanner, "Geometric Numerical Integration", 2nd ed.,
/// Springer 2006, chapter XIII). Matching the determinant exp(-c h) and the trace 2 exp(-c h / 2) C, with
/// C = cos(omega_d h) (cosh past critical damping), gives
///
///   1 - ms = d^2,  pull = (1 - d)^2 + 2 d (1 - C),  d = exp(-c h / 2),
///
/// so an undamped spring keeps its amplitude and period to rounding at any substep, and a damped one decays by
/// exp(-zeta omega t) and rings at omega_d exactly. One row alone is stable for any stiffness (|trace| <= 1 + det; Tamis
/// and Andrews, "Visualizing the stability of mass-spring systems", 2015, for the explicit step's bound), but rows
/// coupled through shared bodies are not (a 20-ball chain with a 100:1 end mass diverged at omega h 1.05), and a spring
/// near the substep rate would alias, so past `EXACT_UNTIL` the row is the soft step's soft row (`stiff_spring`),
/// which turns a stiff spring into a nearly rigid row as the soft step means it to. The map is worked in f64 with the
/// kernel's pinned exp and sin, so the bits are the same on every build.
pub fn spring_step(k: f32, c: f32, h: f32) -> Option<SpringStep> {
    use margoengine_physics_kernel_common::pinned::{exp, sin};
    let (k, c, h) = (k as f64, (c as f64).max(0.0), h as f64);
    let (kk, cc) = (k * h * h, c * h);
    if !(kk > 0.0) || !(kk <= EXACT_UNTIL * EXACT_UNTIL) || !cc.is_finite() {
        return None;
    }
    let disc = 0.25 * cc * cc - kk;
    let root = crate::math::sqrt64(disc.abs());
    let ms = one_less_exp(cc);
    // pull = 1 + d^2 - trace = (1 - l1)(1 - l2), l the map's eigenvalues: over critical damping both real,
    // exp(-(cc / 2 -+ root)), with cc / 2 - root = kk / (cc / 2 + root) taken without cancelling; under it a pair,
    // (1 - d)^2 + 4 d sin^2(root / 2).
    let pull = if disc > 0.0 {
        one_less_exp(kk / (0.5 * cc + root)) * one_less_exp(0.5 * cc + root)
    } else {
        let (d, s) = (exp(-0.5 * cc), sin(0.5 * root));
        let less = one_less_exp(0.5 * cc);
        less * less + 4.0 * d * s * s
    };
    Some(SpringStep { ms: ms as f32, pull: pull as f32, lead: ms as f32 })
}

/// 1 - exp(-x) for x >= 0, by its series where the difference would cancel.
fn one_less_exp(x: f64) -> f64 {
    if x < 1e-3 {
        x * (1.0 - x * (0.5 - x * (1.0 / 6.0 - x / 24.0)))
    } else {
        1.0 - margoengine_physics_kernel_common::pinned::exp(-x)
    }
}

/// Pushes every one-sided row and motor of a joint by what it holds: its warm start.
fn warm_start_rows(joint: &Joint, pair: &mut Pair) {
    match joint.def.kind {
        JointKind::Revolute { .. } => pair.push(ANGLE, joint.lower - joint.upper + joint.motor),
        JointKind::Prismatic { axis, .. } => {
            let u = pair.a.q.apply(axis);
            let d = pair.separation();
            pair.push(pair.line(u, d), joint.lower - joint.upper + joint.motor);
        }
        JointKind::Fixed { .. } | JointKind::Generic { .. } => {}
        JointKind::Rope { .. } => {
            let (u, _) = pair.separation().normalize();
            pair.push(pair.along(u), -joint.upper);
        }
        JointKind::Spring { .. } => {
            let (u, _) = pair.separation().normalize();
            pair.push(pair.along(u), joint.motor);
        }
        JointKind::Target { .. } => {
            pair.push(pair.along(v2(1.0, 0.0)), joint.lower);
            pair.push(pair.along(v2(0.0, 1.0)), joint.upper);
        }
        JointKind::Motor { .. } | JointKind::Weld { .. } => {
            pair.push(pair.along(v2(1.0, 0.0)), joint.lower);
            pair.push(pair.along(v2(0.0, 1.0)), joint.upper);
            pair.push(ANGLE, joint.motor);
        }
        JointKind::Wheel { axis, .. } => {
            let u = pair.a.q.apply(axis);
            let d = pair.separation();
            pair.push(pair.line(u, d), joint.lower - joint.upper + joint.lock[2]);
            pair.push(ANGLE, joint.motor);
        }
        JointKind::Pulley { ground_a, ground_b, ratio, .. } => {
            if let Some((ua, _, ub, _)) = strands(pair, ground_a, ground_b) {
                pulley_push(pair, ua, ub, ratio, -joint.motor);
            }
        }
        // Solved apart (gear_warm_start): it has up to four bodies.
        JointKind::Gear { .. } => {}
        JointKind::Distance { .. } => {
            let (u, distance) = pair.separation().normalize();
            if distance > 0.0 {
                pair.push(pair.along(u), joint.lock[0] + joint.lower - joint.upper + joint.motor);
            }
        }
    }
}

/// A pulley's two strands at the pair's pose: the unit vector from each ground anchor to its body's anchor and the
/// strands' lengths. `None` when either strand has no length.
fn strands(pair: &Pair, ground_a: V2, ground_b: V2) -> Option<(V2, f32, V2, f32)> {
    let at = |centre: [f64; 2], r: V2, ground: V2| {
        v2((centre[0] - ground.x as f64) as f32 + r.x, (centre[1] - ground.y as f64) as f32 + r.y).normalize()
    };
    let ((ua, la), (ub, lb)) = (at(pair.centre_a, pair.a.r, ground_a), at(pair.centre_b, pair.b.r, ground_b));
    (la > 0.0 && lb > 0.0).then_some((ua, la, ub, lb))
}

/// Pushes a pulley's impulse: it shortens both strands, A's by `impulse` and B's by `ratio` times it.
fn pulley_push(pair: &mut Pair, ua: V2, ub: V2, ratio: f32, impulse: f32) {
    let (ja, jb) = (ua.scale(-impulse), ub.scale(-impulse * ratio));
    pair.a.v = pair.a.v.add(ja.scale(pair.a.inv_mass));
    pair.a.w += pair.a.inv_i * pair.a.r.cross(ja);
    pair.b.v = pair.b.v.add(jb.scale(pair.b.inv_mass));
    pair.b.w += pair.b.inv_i * pair.b.r.cross(jb);
}

/// A pulley's pass: the rope's length held as one row, soft in the biased pass (the joint spring) and rigid relaxing.
fn pulley_rows(joint: &mut Joint, pair: &mut Pair, ground_a: V2, ground_b: V2, length: f32, ratio: f32, pass: &Pass) {
    let Some((ua, la, ub, lb)) = strands(pair, ground_a, ground_b) else {
        return;
    };
    let (ca, cb) = (pair.a.r.cross(ua), pair.b.r.cross(ub));
    let k = pair.a.inv_mass + pair.a.inv_i * ca * ca + ratio * ratio * (pair.b.inv_mass + pair.b.inv_i * cb * cb);
    if !(k > 0.0) {
        return;
    }
    let speed = ua.dot(pair.a.v.add(pair.a.r.left().scale(pair.a.w))) + ratio * ub.dot(pair.b.v.add(pair.b.r.left().scale(pair.b.w)));
    let error = la + ratio * lb - length;
    let (bias, ms, is) = if pass.biased {
        (pass.spring.bias_rate * error, pass.spring.mass_scale, pass.spring.impulse_scale)
    } else {
        (0.0, 1.0, 0.0)
    };
    let impulse = -ms * (speed + bias) / k - is * joint.motor;
    joint.motor += impulse;
    // The impulse shortens the strands: positive impulse pulls along -u.
    pulley_push(pair, ua, ub, ratio, -impulse);
}

/// One side of a gear, `body` on its `carrier` through a revolute joint (`axis` zero: its coordinate the turn between
/// them, wound past each full turn in `wound`) or a prismatic one (`axis` in the carrier's frame: its coordinate the
/// travel of the body's `anchor` from the carrier's `anchor_c` along it). Returns the coordinate's row on each of the
/// two bodies (the speed is the sum of lin . v + ang w over them), carrier first, and the coordinate.
fn gear_side(world: &World, body: u32, anchor: V2, carrier: u32, anchor_c: V2, axis: V2, wound: f32) -> ([(u32, V2, f32); 2], f32) {
    if axis.length_squared() == 0.0 {
        return ([(carrier, V2::ZERO, -1.0), (body, V2::ZERO, 1.0)], wound);
    }
    let (bb, bc) = (&world.bodies[body as usize], &world.bodies[carrier as usize]);
    let u = bc.xf.q.apply(axis);
    let rb = bb.xf.q.apply(anchor.sub(bb.local_center));
    let rc = bc.xf.q.apply(anchor_c.sub(bc.local_center));
    let d = v2((bb.exact_center[0] - bc.exact_center[0]) as f32, (bb.exact_center[1] - bc.exact_center[1]) as f32).add(rb).sub(rc);
    // d/dt (u . d) = u . (vb + wb x rb - vc - wc x rc) + (wc x u) . d: the carrier turns the axis as well as its anchor.
    ([(carrier, u.neg(), -rc.add(d).cross(u)), (body, u, rb.cross(u))], u.dot(d))
}

/// `wound` carried on to the turn `q`: the turn since, within half a turn, added.
fn wind(wound: f32, q: Rot) -> f32 {
    let back = Rot::from_angle(wound);
    let r = q.mul(Rot { c: back.c, s: -back.s });
    wound + atan2(r.s, r.c)
}

/// The turn of `body` relative to `carrier` now.
fn relative_turn(world: &World, body: u32, carrier: u32) -> Rot {
    world.bodies[carrier as usize].xf.q.inverse_mul(world.bodies[body as usize].xf.q)
}

/// A gear's row over its up to four bodies (each body's parts summed, so a shared carrier counts once) and its error,
/// A's coordinate plus `ratio` times B's less the constant.
fn gear_rows(world: &World, def: &JointDef) -> ([(u32, V2, f32); 4], usize, f32) {
    let JointKind::Gear { ratio, carrier_a, carrier_b, anchor_ca, anchor_cb, axis_a, axis_b, constant, wound_a, wound_b } = def.kind else {
        return ([(0, V2::ZERO, 0.0); 4], 0, 0.0);
    };
    let (a, ca) = gear_side(world, def.a, def.anchor_a, carrier_a, anchor_ca, axis_a, wound_a);
    let (b, cb) = gear_side(world, def.b, def.anchor_b, carrier_b, anchor_cb, axis_b, wound_b);
    let mut rows = [(0u32, V2::ZERO, 0.0f32); 4];
    let mut n = 0;
    for (id, lin, ang) in [a[0], a[1], (b[0].0, b[0].1.scale(ratio), b[0].2 * ratio), (b[1].0, b[1].1.scale(ratio), b[1].2 * ratio)] {
        if let Some(row) = rows[..n].iter_mut().find(|row| row.0 == id) {
            (row.1, row.2) = (row.1.add(lin), row.2 + ang);
        } else {
            rows[n] = (id, lin, ang);
            n += 1;
        }
    }
    (rows, n, ca + ratio * cb - constant)
}

/// A body's inverse mass and inertia as a joint sees it: none unless dynamic.
fn inverse_of(world: &World, inv_i: &[f32], id: u32) -> (f32, f32) {
    let body = &world.bodies[id as usize];
    if body.is_dynamic() { (body.inv_mass, inv_i[id as usize]) } else { (0.0, 0.0) }
}

/// Pushes a gear's impulse along its rows.
fn gear_push(world: &mut World, inv_i: &[f32], rows: &[(u32, V2, f32)], impulse: f32) {
    for &(id, lin, ang) in rows {
        let (im, ii) = inverse_of(world, inv_i, id);
        let body = &mut world.bodies[id as usize];
        body.linear_velocity = body.linear_velocity.add(lin.scale(im * impulse));
        body.angular_velocity += ii * ang * impulse;
    }
}

/// A gear's carriers and bodies are all there.
fn gear_live(world: &World, def: &JointDef) -> bool {
    let JointKind::Gear { carrier_a, carrier_b, .. } = def.kind else { return false };
    [carrier_a, carrier_b].iter().all(|&c| world.bodies.get(c as usize).is_some_and(|b| !b.dead))
}

/// A gear's warm start: last substep's impulse along its rows now.
fn gear_warm_start(world: &mut World, inv_i: &[f32], joint: &Joint) {
    if !gear_live(world, &joint.def) {
        return;
    }
    let (rows, n, _) = gear_rows(world, &joint.def);
    gear_push(world, inv_i, &rows[..n], joint.motor);
}

/// A gear's pass (Planck.js's gear joint, carriers free to move): one row over its bodies and their carriers, soft in
/// the biased pass (the joint spring) and rigid relaxing. Its revolute sides wind on first.
fn gear_solve(world: &mut World, inv_i: &[f32], joint: &mut Joint, pass: &Pass) {
    if !gear_live(world, &joint.def) {
        return;
    }
    let (a, b) = (joint.def.a, joint.def.b);
    let turns = match joint.def.kind {
        JointKind::Gear { carrier_a, carrier_b, .. } => (relative_turn(world, a, carrier_a), relative_turn(world, b, carrier_b)),
        _ => return,
    };
    if let JointKind::Gear { axis_a, axis_b, wound_a, wound_b, .. } = &mut joint.def.kind {
        if axis_a.length_squared() == 0.0 {
            *wound_a = wind(*wound_a, turns.0);
        }
        if axis_b.length_squared() == 0.0 {
            *wound_b = wind(*wound_b, turns.1);
        }
    }
    let (rows, n, error) = gear_rows(world, &joint.def);
    let (mut k, mut speed) = (0.0f32, 0.0f32);
    for &(id, lin, ang) in &rows[..n] {
        let (im, ii) = inverse_of(world, inv_i, id);
        let body = &world.bodies[id as usize];
        k += im * lin.length_squared() + ii * ang * ang;
        speed += lin.dot(body.linear_velocity) + ang * body.angular_velocity;
    }
    if !(k > 0.0) {
        return;
    }
    let (bias, ms, is) = if pass.biased {
        (pass.spring.bias_rate * error, pass.spring.mass_scale, pass.spring.impulse_scale)
    } else {
        (0.0, 1.0, 0.0)
    };
    let impulse = -ms * (speed + bias) / k - is * joint.motor;
    joint.motor += impulse;
    gear_push(world, inv_i, &rows[..n], impulse);
}

/// The force and torque a gear puts on its body B: its impulse along B's own part of the row, over the substep.
fn gear_reaction(world: &World, joint: &Joint) -> (V2, f32) {
    let JointKind::Gear { ratio, carrier_b, anchor_cb, axis_b, wound_b, .. } = joint.def.kind else {
        return (V2::ZERO, 0.0);
    };
    if !gear_live(world, &joint.def) {
        return (V2::ZERO, 0.0);
    }
    let (rows, _) = gear_side(world, joint.def.b, joint.def.anchor_b, carrier_b, anchor_cb, axis_b, wound_b);
    let (_, lin, ang) = rows[1];
    let impulse = ratio * joint.motor / joint.h;
    (lin.scale(impulse), ang * impulse)
}

/// Sets a new gear's turns and constant from its bodies' and carriers' poses now. A gear whose bodies or carriers do not
/// exist is left for the world to refuse.
pub fn gear_start(world: &World, def: &mut JointDef) {
    let JointKind::Gear { carrier_a, carrier_b, .. } = def.kind else { return };
    if [def.a, def.b, carrier_a, carrier_b].iter().any(|&id| world.bodies.get(id as usize).is_none()) {
        return;
    }
    let turns = (relative_turn(world, def.a, carrier_a), relative_turn(world, def.b, carrier_b));
    if let JointKind::Gear { wound_a, wound_b, .. } = &mut def.kind {
        *wound_a = atan2(turns.0.s, turns.0.c);
        *wound_b = atan2(turns.1.s, turns.1.c);
    }
    let (_, _, error) = gear_rows(world, def);
    if let JointKind::Gear { constant, .. } = &mut def.kind {
        *constant = error;
    }
}

/// The terms of a soft weld's part: its own spring at `hertz`, or the joints' own relaxed away when `hertz` is 0 (as
/// Box2D's weld joint).
fn weld_soft((hertz, damping): (f32, f32), pass: &Pass) -> Option<Soft> {
    if hertz > 0.0 {
        Some(joint_spring(hertz, damping, pass.h))
    } else if pass.biased {
        Some(pass.spring)
    } else {
        None
    }
}

/// A soft weld's pass: the angle's row, then the point's two rows solved together.
fn weld_rows(joint: &mut Joint, pair: &mut Pair, reference: Rot, linear: (f32, f32), angular: (f32, f32), pass: &Pass) {
    let ka = pair.product(ANGLE, ANGLE);
    if ka > 0.0 {
        let (bias, ms, is) = match weld_soft(angular, pass) {
            Some(soft) => (soft.bias_rate * pair.relative_angle(reference), soft.mass_scale, soft.impulse_scale),
            None => (0.0, 1.0, 0.0),
        };
        let impulse = -ms * ((pair.speed(ANGLE) + bias) as f64 / ka) as f32 - is * joint.motor;
        joint.motor += impulse;
        pair.push(ANGLE, impulse);
    }
    let (rx, ry) = (pair.along(v2(1.0, 0.0)), pair.along(v2(0.0, 1.0)));
    let (k11, k12, k22) = (pair.product(rx, rx), pair.product(rx, ry), pair.product(ry, ry));
    let det = k11 * k22 - k12 * k12;
    if !(det > 0.0) {
        return;
    }
    let (rate, ms, is) = match weld_soft(linear, pass) {
        Some(soft) => (soft.bias_rate, soft.mass_scale, soft.impulse_scale),
        None => (0.0, 1.0, 0.0),
    };
    let c = pair.separation();
    let (bx, by) = ((pair.speed(rx) + rate * c.x) as f64, (pair.speed(ry) + rate * c.y) as f64);
    let old = v2(joint.lower, joint.upper);
    let delta = v2(((k22 * bx - k12 * by) / det) as f32, ((k11 * by - k12 * bx) / det) as f32).scale(-ms).sub(old.scale(is));
    (joint.lower, joint.upper) = (old.x + delta.x, old.y + delta.y);
    pair.push(rx, delta.x);
    pair.push(ry, delta.y);
}

/// A motor joint's pass: its angle row, then its point's two rows together, each driving the speed to the share
/// `correction` / h of its error in every pass (the drive is the joint's aim, not a drift to stabilise), clamped at
/// `max_torque` h and at `max_force` h as a vector.
fn motor_joint_rows(joint: &mut Joint, pair: &mut Pair, angle: f32, max_force: f32, max_torque: f32, correction: f32, pass: &Pass) {
    let rate = correction * pass.inv_h;
    let ka = pair.product(ANGLE, ANGLE);
    if ka > 0.0 {
        let error = pair.relative_angle(Rot::from_angle(angle));
        let old = joint.motor;
        let most = max_torque * pass.h;
        let total = crate::math::clamp(old - ((pair.speed(ANGLE) + rate * error) as f64 / ka) as f32, -most, most);
        joint.motor = total;
        pair.push(ANGLE, total - old);
    }
    let (rx, ry) = (pair.along(v2(1.0, 0.0)), pair.along(v2(0.0, 1.0)));
    let (k11, k12, k22) = (pair.product(rx, rx), pair.product(rx, ry), pair.product(ry, ry));
    let det = k11 * k22 - k12 * k12;
    if !(det > 0.0) {
        return;
    }
    let c = pair.separation();
    let (bx, by) = ((pair.speed(rx) + rate * c.x) as f64, (pair.speed(ry) + rate * c.y) as f64);
    let old = v2(joint.lower, joint.upper);
    let mut total = old.sub(v2(((k22 * bx - k12 * by) / det) as f32, ((k11 * by - k12 * bx) / det) as f32));
    let most = max_force * pass.h;
    let size = crate::math::sqrt(total.length_squared());
    if size > most {
        total = total.scale(most / size);
    }
    let delta = total.sub(old);
    (joint.lower, joint.upper) = (total.x, total.y);
    pair.push(rx, delta.x);
    pair.push(ry, delta.y);
}

/// A target joint's pass: the two rows of its point solved together as a soft spring (the soft step's form, so it is the
/// same spring however heavy the body), the impulse capped at `max_force` h as a vector and kept for the warm start.
fn target_rows(joint: &mut Joint, pair: &mut Pair, hertz: f32, damping: f32, max_force: f32, h: f32) {
    let (rx, ry) = (pair.along(v2(1.0, 0.0)), pair.along(v2(0.0, 1.0)));
    let (k11, k12, k22) = (pair.product(rx, rx), pair.product(rx, ry), pair.product(ry, ry));
    let det = k11 * k22 - k12 * k12;
    if !(det > 0.0) {
        return;
    }
    let soft = joint_spring(hertz, damping, h);
    let c = pair.separation();
    let (bx, by) = (pair.speed(rx) + soft.bias_rate * c.x, pair.speed(ry) + soft.bias_rate * c.y);
    // K^-1 (v + bias), in f64 as the locks' solves are.
    let (ix, iy) = (((k22 * bx as f64 - k12 * by as f64) / det) as f32, ((k11 * by as f64 - k12 * bx as f64) / det) as f32);
    let old = v2(joint.lower, joint.upper);
    let mut total = old.sub(v2(ix, iy).scale(soft.mass_scale)).sub(old.scale(soft.impulse_scale));
    let most = max_force * h;
    let size = crate::math::sqrt(total.length_squared());
    if size > most {
        total = total.scale(most / size);
    }
    let delta = total.sub(old);
    (joint.lower, joint.upper) = (total.x, total.y);
    pair.push(rx, delta.x);
    pair.push(ry, delta.y);
}

/// One pass over a joint's motor, limits, rope or spring: everything but its locks, each row coupled to the locks.
fn solve_rows(joint: &mut Joint, pair: &mut Pair, pass: &Pass) {
    let free = Locks { n: 0, rows: [ANGLE; 3], error: [0.0; 3], point: false };
    let mut lock = joint.lock;
    match joint.def.kind {
        JointKind::Revolute { limits, motor } => {
            if let Some(m) = motor {
                let row = Coupled::new(pair, ANGLE, &locks(&joint.def, pair));
                let x = pair.relative_angle(Rot::IDENTITY);
                motor_row(pair, &row, x, &m, &mut joint.motor, &mut lock, pass);
            }
            if let Some((lo, hi)) = limits {
                let l = locks(&joint.def, pair);
                let x = pair.relative_angle(Rot::IDENTITY);
                inequality(pair, &Coupled::new(pair, ANGLE, &l), x - lo, &mut joint.lower, &mut lock, pass);
                inequality(pair, &Coupled::new(pair, ANGLE.neg(), &l), hi - x, &mut joint.upper, &mut lock, pass);
            }
        }
        JointKind::Prismatic { axis, limits, motor } => {
            let u = pair.a.q.apply(axis);
            if let Some(m) = motor {
                let d = pair.separation();
                let row = Coupled::new(pair, pair.line(u, d), &locks(&joint.def, pair));
                motor_row(pair, &row, u.dot(d), &m, &mut joint.motor, &mut lock, pass);
            }
            if let Some((lo, hi)) = limits {
                let d = pair.separation();
                let (row, l) = (pair.line(u, d), locks(&joint.def, pair));
                inequality(pair, &Coupled::new(pair, row, &l), u.dot(d) - lo, &mut joint.lower, &mut lock, pass);
                inequality(pair, &Coupled::new(pair, row.neg(), &l), hi - u.dot(d), &mut joint.upper, &mut lock, pass);
            }
        }
        JointKind::Fixed { .. } | JointKind::Generic { .. } => {}
        JointKind::Rope { length } => {
            let (u, distance) = pair.separation().normalize();
            if distance > 0.0 {
                // Pulls only: the impulse along -u is at least 0.
                let row = Coupled::new(pair, pair.along(u.neg()), &free);
                inequality(pair, &row, length - distance, &mut joint.upper, &mut lock, pass);
            }
        }
        JointKind::Spring { rest_length, stiffness, damping } => {
            let (u, distance) = pair.separation().normalize();
            if distance > 0.0 {
                let m = Motor { target_position: rest_length, target_velocity: 0.0, stiffness, damping, max_force: f32::INFINITY, per_mass: 0.0 };
                let row = Coupled::new(pair, pair.along(u), &free);
                motor_row(pair, &row, distance, &m, &mut joint.motor, &mut lock, pass);
            }
        }
        JointKind::Target { hertz, damping, max_force } => target_rows(joint, pair, hertz, damping, max_force, pass.h),
        JointKind::Motor { angle, max_force, max_torque, correction } => {
            motor_joint_rows(joint, pair, angle, max_force, max_torque, correction, pass)
        }
        JointKind::Wheel { axis, hertz, damping, limits, motor } => {
            let u = pair.a.q.apply(axis);
            if hertz > 0.0 {
                // The suspension: a spring to the anchor along the line, per unit of the line's effective mass.
                let omega = core::f32::consts::TAU * hertz;
                let spring = Motor { target_position: 0.0, target_velocity: 0.0, stiffness: omega * omega, damping: 2.0 * damping * omega, max_force: f32::INFINITY, per_mass: 1.0 };
                let d = pair.separation();
                let row = Coupled::new(pair, pair.line(u, d), &locks(&joint.def, pair));
                let mut impulse = lock[2];
                motor_row(pair, &row, u.dot(d), &spring, &mut impulse, &mut lock, pass);
                lock[2] = impulse;
            }
            if let Some(m) = motor {
                let row = Coupled::new(pair, ANGLE, &locks(&joint.def, pair));
                let x = pair.relative_angle(Rot::IDENTITY);
                motor_row(pair, &row, x, &m, &mut joint.motor, &mut lock, pass);
            }
            if let Some((lo, hi)) = limits {
                let d = pair.separation();
                let (row, l) = (pair.line(u, d), locks(&joint.def, pair));
                inequality(pair, &Coupled::new(pair, row, &l), u.dot(d) - lo, &mut joint.lower, &mut lock, pass);
                inequality(pair, &Coupled::new(pair, row.neg(), &l), hi - u.dot(d), &mut joint.upper, &mut lock, pass);
            }
        }
        JointKind::Pulley { ground_a, ground_b, length, ratio } => pulley_rows(joint, pair, ground_a, ground_b, length, ratio, pass),
        // Solved apart (gear_solve): it has up to four bodies.
        JointKind::Gear { .. } => {}
        JointKind::Distance { length, spring, limits, motor } => {
            let (u, distance) = pair.separation().normalize();
            if distance > 0.0 {
                let along = Coupled::new(pair, pair.along(u), &free);
                // The length: its impulse is lock[0] (the joint has no locks, so the rows below leave the rest alone).
                let mut held = lock[0];
                let mut none = [0.0; 3];
                match spring {
                    None => equality(pair, &along, distance - length, &mut held, &mut none, pass),
                    Some((hertz, damping)) if hertz > 0.0 => {
                        let omega = core::f32::consts::TAU * hertz;
                        let m = Motor { target_position: length, target_velocity: 0.0, stiffness: omega * omega, damping: 2.0 * damping * omega, max_force: f32::INFINITY, per_mass: 1.0 };
                        motor_row(pair, &along, distance, &m, &mut held, &mut none, pass);
                    }
                    Some(_) => {}
                }
                if let Some((lo, hi)) = limits {
                    inequality(pair, &along, distance - lo, &mut joint.lower, &mut none, pass);
                    let back = Coupled::new(pair, pair.along(u.neg()), &free);
                    inequality(pair, &back, hi - distance, &mut joint.upper, &mut none, pass);
                }
                if let Some(m) = motor {
                    motor_row(pair, &along, distance, &m, &mut joint.motor, &mut none, pass);
                }
                lock[0] = held;
            }
        }
        JointKind::Weld { reference, linear_hertz, linear_damping, angular_hertz, angular_damping } => {
            weld_rows(joint, pair, reference, (linear_hertz, linear_damping), (angular_hertz, angular_damping), pass)
        }
    }
    joint.lock = lock;
}

/// The joint spring at substep `h`: `hertz` held to a quarter of the substep rate.
pub fn joint_spring(hertz: f32, damping: f32, h: f32) -> Soft {
    soft(hertz.min(0.25 / h), damping, h)
}

// ---- Paths ----

mod tree;

type M3 = [[f64; 3]; 3];

/// The joints split into paths for the exact sweep (see the header), rebuilt each step.
#[derive(Default)]
pub struct Paths {
    /// Joint indices, path after path, each in order along its path.
    order: Vec<u32>,
    /// Where each path starts in `order`, and one past the last.
    starts: Vec<u32>,
    /// Per joint: in a path.
    in_path: Vec<bool>,
    /// Per body: up to two path joints, u32::MAX for none; and the union find parent.
    links: Vec<[u32; 2]>,
    parent: Vec<u32>,
    degree: Vec<u8>,
    /// Scratch of the sweep, per joint of a path.
    rows: Vec<Locks>,
    rhs: Vec<[f64; 3]>,
    inverse: Vec<M3>,
    w: Vec<M3>,
    x: Vec<[f64; 3]>,
    /// Per body: the inverse inertia the joints solve with, the body's own raised by its geometric stiffness.
    inv_i: Vec<f32>,
    /// The trees with a branch, solved whole by `tree::solve`.
    trees: tree::Trees,
    /// Per joint: whether `solve` works it; empty to work every one. An island's joints are all in or all out, so a path or a tree is
    /// never half solved. Set by the solver for the extra passes of the islands that ask for them.
    pub(crate) selected: Vec<bool>,
    /// Paths built and joints in them, for the tests.
    pub count: u32,
    pub joints: u32,
    /// Trees built and joints in them, for the tests.
    pub tree_count: u32,
    pub tree_joints: u32,
}

impl Paths {
    /// Whether the joint is one the pass works.
    #[inline]
    pub(crate) fn works(&self, joint: usize) -> bool {
        self.selected.is_empty() || self.selected[joint]
    }
}

#[inline]
fn active(world: &World, def: &JointDef) -> bool {
    let (ba, bb) = (&world.bodies[def.a as usize], &world.bodies[def.b as usize]);
    def.a != def.b && ba.enabled && bb.enabled && ((ba.is_dynamic() && ba.awake) || (bb.is_dynamic() && bb.awake))
}

fn find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let up = parent[parent[x as usize] as usize];
        parent[x as usize] = up;
        x = up;
    }
    x
}

/// The other path joint at `body`, if `body` is dynamic and has one besides `joint`.
#[inline]
fn next_at(links: &[[u32; 2]], world: &World, body: u32, joint: u32) -> Option<u32> {
    if !world.bodies[body as usize].is_dynamic() {
        return None;
    }
    let [x, y] = links[body as usize];
    let other = if x == joint { y } else if y == joint { x } else { u32::MAX };
    (other != u32::MAX).then_some(other)
}

#[inline]
fn far(def: &JointDef, body: u32) -> u32 {
    if def.a == body { def.b } else { def.a }
}

/// Splits the active joints with locks into paths.
pub(crate) fn build_paths(world: &World, paths: &mut Paths) {
    let (nb, nj) = (world.bodies.len(), world.joints.len());
    paths.order.clear();
    paths.starts.clear();
    paths.in_path.clear();
    paths.in_path.resize(nj, false);
    paths.links.clear();
    paths.links.resize(nb, [u32::MAX; 2]);
    paths.parent.clear();
    paths.parent.extend(0..nb as u32);
    // How many locked joints each body has: a body with more than two is a branch and ends every path through it.
    paths.degree.clear();
    paths.degree.resize(nb, 0);
    for joint in &world.joints {
        let def = &joint.def;
        if locked(&def.kind) && active(world, def) {
            paths.degree[def.a as usize] = paths.degree[def.a as usize].saturating_add(1);
            paths.degree[def.b as usize] = paths.degree[def.b as usize].saturating_add(1);
        }
    }
    // Components of dynamic bodies joined by locked joints: one with no cycle and a branch is solved as a tree. Rings
    // and meshes keep the paths and Gauss-Seidel, where the 30 by 30 grid's snaking paths fought its cross joints.
    let mut tparent: Vec<u32> = (0..nb as u32).collect();
    let mut cyclic = alloc::vec![false; nb];
    let mut branchy = alloc::vec![false; nb];
    for joint in &world.joints {
        let def = &joint.def;
        if locked(&def.kind) && active(world, def) && world.bodies[def.a as usize].is_dynamic() && world.bodies[def.b as usize].is_dynamic() {
            let (ra, rb) = (find(&mut tparent, def.a), find(&mut tparent, def.b));
            if ra == rb {
                cyclic[ra as usize] = true;
            } else {
                tparent[ra as usize] = rb;
                cyclic[rb as usize] |= cyclic[ra as usize];
            }
        }
    }
    for b in 0..nb {
        if paths.degree[b] > 2 && world.bodies[b].is_dynamic() {
            let r = find(&mut tparent, b as u32);
            branchy[r as usize] = true;
        }
    }
    let mut in_tree = alloc::vec![false; nj];
    for (j, joint) in world.joints.iter().enumerate() {
        let def = &joint.def;
        if !locked(&def.kind) || !active(world, def) {
            continue;
        }
        let dynamic_end = if world.bodies[def.a as usize].is_dynamic() { def.a } else { def.b };
        let r = find(&mut tparent, dynamic_end) as usize;
        in_tree[j] = !world.no_joint_trees && !cyclic[r] && (branchy[r] || world.solve_chains_as_trees);
    }
    tree::build(world, &in_tree, &mut paths.trees);
    paths.tree_count = paths.trees.count;
    paths.tree_joints = paths.trees.joints;
    for (j, joint) in world.joints.iter().enumerate() {
        let def = &joint.def;
        if !locked(&def.kind) || !active(world, def) || in_tree[j] {
            continue;
        }
        let (da, db) = (world.bodies[def.a as usize].is_dynamic(), world.bodies[def.b as usize].is_dynamic());
        let branch = |body: u32| paths.degree[body as usize] > 2;
        if (da && branch(def.a)) || (db && branch(def.b)) {
            continue;
        }
        if da && db {
            let (ra, rb) = (find(&mut paths.parent, def.a), find(&mut paths.parent, def.b));
            if ra == rb {
                continue;
            }
            paths.parent[ra as usize] = rb;
        }
        for (dynamic, body) in [(da, def.a), (db, def.b)] {
            if dynamic {
                let slot = &mut paths.links[body as usize];
                if slot[0] == u32::MAX { slot[0] = j as u32 } else { slot[1] = j as u32 }
            }
        }
        paths.in_path[j] = true;
    }
    // Walk each path from one end.
    let mut seen = core::mem::take(&mut paths.in_path);
    let marks: Vec<bool> = seen.clone();
    for j in 0..nj as u32 {
        if !seen[j as usize] {
            continue;
        }
        let (mut cur, mut at) = (j, world.joints[j as usize].def.a);
        while let Some(n) = next_at(&paths.links, world, at, cur) {
            at = far(&world.joints[n as usize].def, at);
            cur = n;
        }
        paths.starts.push(paths.order.len() as u32);
        let mut body = far(&world.joints[cur as usize].def, at);
        loop {
            seen[cur as usize] = false;
            paths.order.push(cur);
            match next_at(&paths.links, world, body, cur) {
                Some(n) => {
                    body = far(&world.joints[n as usize].def, body);
                    cur = n;
                }
                None => break,
            }
        }
    }
    paths.count = paths.starts.len() as u32;
    paths.joints = paths.order.len() as u32;
    paths.starts.push(paths.order.len() as u32);
    paths.in_path = marks;
}

/// The coupling block K_ij = J_i M^-1 J_j^T of two joints through the body they share.
fn coupling(world: &World, inv_i: &[f32], di: &JointDef, li: &Locks, dj: &JointDef, lj: &Locks, body: u32) -> M3 {
    let mut k = [[0.0f64; 3]; 3];
    let b = &world.bodies[body as usize];
    if !b.is_dynamic() {
        return k;
    }
    let (m, i) = (b.inv_mass as f64, inv_i[body as usize] as f64);
    // A body is a joint's A (sign -1, its ang_a) or its B (sign +1, ang_b).
    let side = |d: &JointDef, row: &Row| if d.b == body { (1.0f64, row.ang_b as f64) } else { (-1.0f64, row.ang_a as f64) };
    for r in 0..li.n {
        let (si, ai) = side(di, &li.rows[r]);
        for c in 0..lj.n {
            let (sj, aj) = side(dj, &lj.rows[c]);
            let lin = li.rows[r].lin.x as f64 * lj.rows[c].lin.x as f64 + li.rows[r].lin.y as f64 * lj.rows[c].lin.y as f64;
            k[r][c] = si * sj * (m * lin + i * ai * aj);
        }
    }
    k
}

/// A joint's own block K_ii.
fn own(world: &World, inv_i: &[f32], def: &JointDef, l: &Locks) -> M3 {
    let mut k = coupling(world, inv_i, def, l, def, l, def.a);
    if def.b != def.a {
        let kb = coupling(world, inv_i, def, l, def, l, def.b);
        for r in 0..3 {
            for c in 0..3 {
                k[r][c] += kb[r][c];
            }
        }
    }
    k
}

/// The inverse of a symmetric block of size n by Cholesky; a pivot under an f32 epsilon of its diagonal marks a row that
/// depends on the others, and that row is dropped (its part of the inverse is zero).
fn invert(k: &M3, n: usize) -> M3 {
    let mut l = [[0.0f64; 3]; 3];
    let mut dropped = [false; 3];
    for c in 0..n {
        let mut d = k[c][c];
        for p in 0..c {
            d -= l[c][p] * l[c][p];
        }
        if !(d > f32::EPSILON as f64 * k[c][c]) {
            dropped[c] = true;
            continue;
        }
        let root = crate::math::sqrt64(d);
        l[c][c] = root;
        for r in c + 1..n {
            let mut s = k[r][c];
            for p in 0..c {
                s -= l[r][p] * l[c][p];
            }
            l[r][c] = s / root;
        }
    }
    let mut inv = [[0.0f64; 3]; 3];
    for col in 0..n {
        // Solve L L^T x = e_col, skipping dropped rows.
        let mut y = [0.0f64; 3];
        for r in 0..n {
            if dropped[r] {
                continue;
            }
            let mut s = if r == col { 1.0 } else { 0.0 };
            for p in 0..r {
                s -= l[r][p] * y[p];
            }
            y[r] = s / l[r][r];
        }
        for r in (0..n).rev() {
            if dropped[r] {
                continue;
            }
            let mut s = y[r];
            for p in r + 1..n {
                s -= l[p][r] * inv[p][col];
            }
            inv[r][col] = s / l[r][r];
        }
    }
    inv
}

#[inline]
fn mul_v(m: &M3, x: &[f64; 3], n: usize) -> [f64; 3] {
    let mut y = [0.0; 3];
    for r in 0..n {
        for c in 0..n {
            y[r] += m[r][c] * x[c];
        }
    }
    y
}

/// The right side of a joint's locks: the speed along each plus its bias.
fn lock_rhs(pair: &Pair, l: &Locks, pass: &Pass) -> [f64; 3] {
    let bias = lock_bias(l, pass);
    let mut rhs = [0.0; 3];
    for k in 0..l.n {
        rhs[k] = (pair.speed(l.rows[k]) + bias[k]) as f64;
    }
    rhs
}

/// Applies a joint's lock impulses `delta` to its bodies in the world.
fn apply_locks(world: &mut World, inv_i: &[f32], def: &JointDef, l: &Locks, delta: &[f32; 3]) {
    for (id, sign) in [(def.a, -1.0f32), (def.b, 1.0f32)] {
        let body = &mut world.bodies[id as usize];
        if !body.is_dynamic() {
            continue;
        }
        let (mut dv, mut dw) = (V2::ZERO, 0.0f32);
        for k in 0..l.n {
            let row = &l.rows[k];
            dv = dv.add(row.lin.scale(sign * delta[k]));
            dw += sign * delta[k] * if id == def.b { row.ang_b } else { row.ang_a };
        }
        body.linear_velocity = body.linear_velocity.add(dv.scale(body.inv_mass));
        body.angular_velocity += inv_i[id as usize] * dw;
    }
}

/// The impulse change of a lock block from the solution x of K x = rhs: soft in the biased pass, rigid relaxing.
#[inline]
fn lock_delta(x: &[f64; 3], held: &[f32; 3], n: usize, pass: &Pass) -> [f32; 3] {
    let mut d = [0.0f32; 3];
    for k in 0..n {
        d[k] = if pass.biased { -pass.spring.mass_scale * x[k] as f32 - pass.spring.impulse_scale * held[k] } else { -(x[k] as f32) };
    }
    d
}

/// Warm starts every active joint: one-sided rows, motors and springs always, locks only off the paths. A path's locks
/// start each substep from nothing.
pub(crate) fn warm_start(world: &mut World, paths: &mut Paths, h: f32, geometric: bool) {
    stiffen(world, paths, h, geometric);
    for i in 0..world.joints.len() {
        let def = world.joints[i].def;
        if !active(world, &def) {
            continue;
        }
        if let JointKind::Gear { .. } = def.kind {
            let joint = world.joints[i];
            gear_warm_start(world, &paths.inv_i, &joint);
            continue;
        }
        let mut pair = Pair::of(world, &paths.inv_i, &def);
        warm_start_rows(&world.joints[i], &mut pair);
        pair.store(world, &def);
        if locked(&def.kind) {
            let pair = Pair::of(world, &paths.inv_i, &def);
            let l = locks(&def, &pair);
            let held = world.joints[i].lock;
            apply_locks(world, &paths.inv_i, &def, &l, &held);
        }
    }
}

/// The inverse inertia each body's joints solve with this substep (`Settings::joint_geometric_stiffness`, on by
/// default). A taut point joint pulling with force F at an arm r
/// stiffens its body's turning by |F| |r| (the second derivative of the point's place in the angle is -R r, scaled by the
/// joint's force: the geometric stiffness). Under a heavy load that is a stiff mode, the zigzag of a taut chain, whose
/// frequency outruns the substep: 1000:1 at 50 links, r 0.05, sqrt(2 F r / I) = 890 rad/s, so omega h = 3.7 at 4
/// substeps, past the 2 an explicit step survives. Following Andrews, Teichmann and Kry, "Geometric Stiffness for
/// Real-time Constrained Multibody Dynamics" (Computer Graphics Forum 36(2), 2017), the stiffness is taken implicitly
/// in its diagonal form, I' = I + h^2 sum |F| |r|, with F from the joint's impulse of the substep before. It damps that
/// mode alone: a loose joint carries no force, and it moves a pendulum's period by 0.007 percent (tests/joints.rs).
fn stiffen(world: &World, paths: &mut Paths, h: f32, geometric: bool) {
    paths.inv_i.clear();
    paths.inv_i.extend(world.bodies.iter().map(|b| b.inertia));
    if geometric {
        for joint in &world.joints {
            let def = &joint.def;
            if !locked(&def.kind) || !active(world, def) {
                continue;
            }
            // The point's impulse over the substep, times h: h^2 |F| = h |impulse|.
            let pull = h * v2(joint.lock[0], joint.lock[1]).length();
            if matches!(def.kind, JointKind::Prismatic { .. } | JointKind::Generic { lock_x: false, .. } | JointKind::Generic { lock_y: false, .. }) {
                continue;
            }
            for (id, anchor) in [(def.a, def.anchor_a), (def.b, def.anchor_b)] {
                let body = &world.bodies[id as usize];
                if body.is_dynamic() {
                    paths.inv_i[id as usize] += pull * anchor.sub(body.local_center).length();
                }
            }
        }
    }
    for (inv, body) in paths.inv_i.iter_mut().zip(&world.bodies) {
        *inv = if body.inv_inertia > 0.0 { 1.0 / (1.0 / body.inv_inertia + (*inv - body.inertia)) } else { 0.0 };
    }
}

/// One pass over every active joint: rows and motors by Gauss-Seidel, then the locks off the paths one joint at a time,
/// then each path's locks exactly.
pub(crate) fn solve(world: &mut World, paths: &mut Paths, pass: &Pass) {
    for i in 0..world.joints.len() {
        let def = world.joints[i].def;
        if !active(world, &def) || !paths.works(i) {
            continue;
        }
        if let JointKind::Gear { .. } = def.kind {
            let mut joint = world.joints[i];
            joint.h = pass.h;
            gear_solve(world, &paths.inv_i, &mut joint, pass);
            world.joints[i] = joint;
            continue;
        }
        let mut pair = Pair::of(world, &paths.inv_i, &def);
        let mut joint = world.joints[i];
        joint.h = pass.h;
        solve_rows(&mut joint, &mut pair, pass);
        pair.store(world, &def);
        if locked(&def.kind) && !paths.in_path[i] && !paths.trees.member.get(i).copied().unwrap_or(false) {
            let pair = Pair::of(world, &paths.inv_i, &def);
            let l = locks(&def, &pair);
            let inv = invert(&own(world, &paths.inv_i, &def, &l), l.n);
            let x = mul_v(&inv, &lock_rhs(&pair, &l, pass), l.n);
            let d = lock_delta(&x, &joint.lock, l.n, pass);
            apply_locks(world, &paths.inv_i, &def, &l, &d);
            for k in 0..l.n {
                joint.lock[k] += d[k];
            }
        }
        world.joints[i] = joint;
    }
    for p in 0..paths.count as usize {
        let (s, e) = (paths.starts[p] as usize, paths.starts[p + 1] as usize);
        if !paths.works(paths.order[s] as usize) {
            continue;
        }
        sweep(world, paths, s, e, pass);
    }
    tree::solve(world, paths, pass);
}

/// The exact solve of one path's locks: block LDL^T of the block tridiagonal K, forward and back.
fn sweep(world: &mut World, paths: &mut Paths, s: usize, e: usize, pass: &Pass) {
    let n = e - s;
    paths.rows.clear();
    paths.rhs.clear();
    paths.inverse.clear();
    paths.w.clear();
    paths.x.clear();
    for k in 0..n {
        let def = world.joints[paths.order[s + k] as usize].def;
        let pair = Pair::of(world, &paths.inv_i, &def);
        let l = locks(&def, &pair);
        paths.rhs.push(lock_rhs(&pair, &l, pass));
        paths.rows.push(l);
    }
    // Forward: D_k = K_kk - C_k W_k with C_k = K_{k,k-1} and W_k = D_{k-1}^-1 C_k^T; y_k = r_k - W_k^T y_{k-1}.
    for k in 0..n {
        let def = world.joints[paths.order[s + k] as usize].def;
        let mut d = own(world, &paths.inv_i, &def, &paths.rows[k]);
        let nk = paths.rows[k].n;
        let mut w = [[0.0f64; 3]; 3];
        if k > 0 {
            let prev = world.joints[paths.order[s + k - 1] as usize].def;
            let shared = if def.a == prev.a || def.a == prev.b { def.a } else { def.b };
            let np = paths.rows[k - 1].n;
            // C (nk by np).
            let c = coupling(world, &paths.inv_i, &def, &paths.rows[k], &prev, &paths.rows[k - 1], shared);
            let inv = &paths.inverse[k - 1];
            // W = D_{k-1}^-1 C^T (np by nk).
            for r in 0..np {
                for col in 0..nk {
                    let mut sum = 0.0;
                    for t in 0..np {
                        sum += inv[r][t] * c[col][t];
                    }
                    w[r][col] = sum;
                }
            }
            for r in 0..nk {
                for col in 0..nk {
                    let mut sum = 0.0;
                    for t in 0..np {
                        sum += c[r][t] * w[t][col];
                    }
                    d[r][col] -= sum;
                }
            }
            let y_prev = paths.rhs[k - 1];
            for col in 0..nk {
                let mut sum = 0.0;
                for t in 0..np {
                    sum += w[t][col] * y_prev[t];
                }
                paths.rhs[k][col] -= sum;
            }
        }
        paths.inverse.push(invert(&d, nk));
        paths.w.push(w);
    }
    // Back: x_last = D^-1 y; x_k = D_k^-1 y_k - W_{k+1} x_{k+1}.
    paths.x.resize(n, [0.0; 3]);
    for k in (0..n).rev() {
        let nk = paths.rows[k].n;
        let mut x = mul_v(&paths.inverse[k], &paths.rhs[k], nk);
        if k + 1 < n {
            let (w, next) = (&paths.w[k + 1], paths.x[k + 1]);
            let nn = paths.rows[k + 1].n;
            for r in 0..nk {
                for t in 0..nn {
                    x[r] -= w[r][t] * next[t];
                }
            }
        }
        paths.x[k] = x;
    }
    for k in 0..n {
        let j = paths.order[s + k] as usize;
        let def = world.joints[j].def;
        let l = &paths.rows[k];
        let d = lock_delta(&paths.x[k], &world.joints[j].lock, l.n, pass);
        apply_locks(world, &paths.inv_i, &def, l, &d);
        for t in 0..l.n {
            world.joints[j].lock[t] += d[t];
        }
    }
}
