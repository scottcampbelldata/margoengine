// The contact rows of one pair, or of four pairs of one colour side by side (`World::colour_pairs`): one program over lanes
// (lanes.rs), so the scalar build, the SIMD build and the threads build run the same operations a pair and leave the same bits.
// Pairs of one colour share no dynamic body, and a body that is not dynamic is only read here, so four of them side by side
// are the four one after another.
use crate::lanes::*;
use crate::layout::*;
use crate::math::*;
use crate::solver::{block_states, Moving, Soft, Sym, REGULARISE, SWEEPS};
use crate::world::World;

/// A pair a pass is about to solve: its row, its bodies and the soft step it takes in this pass.
#[derive(Clone, Copy)]
pub struct Job {
    pub row: usize,
    pub a: usize,
    pub b: usize,
    pub step: Soft,
}

impl Job {
    pub const NONE: Job = Job { row: 0, a: 0, b: 0, step: Soft { bias_rate: 0.0, mass_scale: 0.0, impulse_scale: 0.0 } };
}

/// Work counts (feature `counts`, native only): pairs solved four side by side [0] and one at a time [1], a pass each, and
/// the normal rows of each, [2] and [3].
#[cfg(feature = "counts")]
pub static LANES: [core::sync::atomic::AtomicU64; 4] = [const { core::sync::atomic::AtomicU64::new(0) }; 4];

/// `Sym` in every lane.
#[derive(Clone, Copy)]
struct SymL<L: Lane> {
    xx: L,
    xy: L,
    xz: L,
    yy: L,
    yz: L,
    zz: L,
}

impl<L: Lane> SymL<L> {
    #[inline(always)]
    fn mul(&self, v: V3L<L>) -> V3L<L> {
        V3L {
            x: self.xx.mul(v.x).add(self.xy.mul(v.y)).add(self.xz.mul(v.z)),
            y: self.xy.mul(v.x).add(self.yy.mul(v.y)).add(self.yz.mul(v.z)),
            z: self.xz.mul(v.x).add(self.yz.mul(v.y)).add(self.zz.mul(v.z)),
        }
    }
}

/// `Moving` in every lane.
#[derive(Clone, Copy)]
struct MovingL<L: Lane> {
    mass: V3L<L>,
    inertia: SymL<L>,
    linear: V3L<L>,
    angular: V3L<L>,
    /// The lanes that hold a pair of their own; the rest repeat the last and are never written back. Read by the native
    /// ledger of driven work alone.
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    live: usize,
}

impl<L: Lane> MovingL<L> {
    fn from(each: &[Moving; 4], live: usize) -> Self {
        let sym = |of: fn(&Sym) -> f32| L::from_fn(|i| of(&each[i].inertia));
        MovingL {
            mass: V3L::from_fn(|i| each[i].mass),
            inertia: SymL { xx: sym(|s| s.xx), xy: sym(|s| s.xy), xz: sym(|s| s.xz), yy: sym(|s| s.yy), yz: sym(|s| s.yz), zz: sym(|s| s.zz) },
            linear: V3L::from_fn(|i| each[i].linear),
            angular: V3L::from_fn(|i| each[i].angular),
            live,
        }
    }
    fn lane(&self, i: usize) -> Moving {
        let s = &self.inertia;
        Moving {
            mass: self.mass.lane(i),
            inertia: Sym { xx: s.xx.lane(i), xy: s.xy.lane(i), xz: s.xz.lane(i), yy: s.yy.lane(i), yz: s.yz.lane(i), zz: s.zz.lane(i) },
            linear: self.linear.lane(i),
            angular: self.angular.lane(i),
        }
    }
    /// `Moving::push`.
    #[inline(always)]
    fn push(&mut self, p: V3L<L>, r: V3L<L>) {
        let turn = r.cross(p);
        #[cfg(not(target_arch = "wasm32"))]
        for i in 0..self.live {
            self.lane(i).driven(p.lane(i), turn.lane(i));
        }
        self.linear = self.linear.add(self.mass.mul(p));
        self.angular = self.angular.add(self.inertia.mul(turn));
    }
    /// `push` in the lanes of `mask`; the others keep their speeds.
    #[inline(always)]
    fn push_where(&mut self, mask: L::Mask, p: V3L<L>, r: V3L<L>) {
        let turn = r.cross(p);
        #[cfg(not(target_arch = "wasm32"))]
        for i in 0..self.live {
            if L::test(mask, i) {
                self.lane(i).driven(p.lane(i), turn.lane(i));
            }
        }
        self.linear = V3L::select(mask, self.linear.add(self.mass.mul(p)), self.linear);
        self.angular = V3L::select(mask, self.angular.add(self.inertia.mul(turn)), self.angular);
    }
    /// Sets every lane's speeds to one body's.
    fn set_speeds(&mut self, body: &Moving) {
        (self.linear, self.angular) = (V3L::from_fn(|_| body.linear), V3L::from_fn(|_| body.angular));
    }
    /// `Moving::at`.
    #[inline(always)]
    fn at(&self, r: V3L<L>) -> V3L<L> {
        self.linear.add(self.angular.cross(r))
    }
}

/// The larger by a compare: `b` where it is greater, else `a`.
#[inline(always)]
fn larger<L: Lane>(a: L, b: L) -> L {
    L::select(b.gt(a), b, a)
}

/// The smaller by a compare: `b` where it is less, else `a`.
#[inline(always)]
fn smaller<L: Lane>(a: L, b: L) -> L {
    L::select(b.lt(a), b, a)
}

/// What one pass needs of the pairs it solves side by side, the same for every lane or a value a lane.
struct Rows<L: Lane> {
    jobs: [Job; 4],
    /// The lanes that hold a pair of their own.
    live: usize,
    count: usize,
    normal: V3L<L>,
    tangent: V3L<L>,
    other: V3L<L>,
    friction: L,
    surface: V3L<L>,
    bias_rate: L,
    mass_scale: L,
    impulse_scale: L,
}

impl World {
    /// One pass over the first `live` pairs of `jobs`, each in a lane of its own: `solve_contacts` for each of them. More than
    /// one only when they are of one colour, hold the same number of points and take the point friction model. The lanes past
    /// `live` must repeat a live pair: they run its arithmetic again and are never written back.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn solve_rows<L: Lane>(&mut self, jobs: &[Job; 4], live: usize, h: f32, biased: bool, turn: usize, last: bool, impacts: &mut usize) {
        let width = live;
        debug_assert!(live >= 1 && live <= L::WIDTH);
        #[cfg(feature = "counts")]
        {
            let count = self.uu(PAIR_CONTACTS, jobs[0].row) as usize;
            use core::sync::atomic::Ordering::Relaxed;
            let slot = if width > 1 { 0 } else { 1 };
            LANES[slot].fetch_add(width as u64, Relaxed);
            LANES[slot + 2].fetch_add((width * count) as u64, Relaxed);
        }
        let still = Moving { mass: v3(0.0, 0.0, 0.0), inertia: Sym { xx: 0.0, xy: 0.0, xz: 0.0, yy: 0.0, yz: 0.0, zz: 0.0 }, linear: v3(0.0, 0.0, 0.0), angular: v3(0.0, 0.0, 0.0) };
        let (mut each_a, mut each_b) = ([still; 4], [still; 4]);
        for i in 0..L::WIDTH {
            (each_a[i], each_b[i]) = self.pair_moving(jobs[i].row, jobs[i].a, jobs[i].b);
        }
        let (mut body_a, mut body_b) = (MovingL::<L>::from(&each_a, live), MovingL::<L>::from(&each_b, live));
        let rows = self.rows_of::<L>(jobs, live);
        let given = if biased {
            // Friction in the pushing pass is a switch (Rapier's `friction_in_bias_pass`), but with no relaxing pass to
            // solve it, the pushing one must.
            if self.header().friction_in_bias != 0 || self.header().stabilization == 0 {
                self.friction_lanes(&rows, true, turn, &mut body_a, &mut body_b);
            }
            self.normal_lanes(&rows, h, true, turn, impacts, &mut body_a, &mut body_b)
        } else {
            let given = self.normal_lanes(&rows, h, false, turn, impacts, &mut body_a, &mut body_b);
            // A pair in a patch leaves its friction to the patch's last pair, which solves the patch's points together
            // once every pair of it has its normal impulses. Such pairs come one at a time (`solve_contacts`).
            let row = jobs[0].row;
            if self.uu(PAIR_PATCH_NEXT, row) as usize == row {
                self.friction_lanes(&rows, false, turn, &mut body_a, &mut body_b);
            } else if self.uu(PAIR_PATCH_TAIL, row) != 0 {
                debug_assert_eq!(live, 1);
                let (mut a, mut b) = (body_a.lane(0), body_b.lane(0));
                self.patch_friction(row, turn, &mut a, &mut b);
                body_a.set_speeds(&a);
                body_b.set_speeds(&b);
            }
            given
        };
        for (i, job) in jobs.iter().enumerate().take(width) {
            // What a point holds after the last relaxing pass is all it gave in this substep, its warm start included.
            if last {
                self.set_s(PAIR_FORCE, job.row, self.s(PAIR_FORCE, job.row) + given.lane(i));
            }
            // A body that is not dynamic takes no push and is not written: the pairs of one colour may share it, and each reads
            // it as the step's other phases left it.
            for (body, moving) in [(job.a, &body_a), (job.b, &body_b)] {
                if self.flags(body) & KIND == DYNAMIC {
                    self.set_v(LINEAR_X, body, moving.linear.lane(i));
                    self.set_v(ANGULAR_X, body, moving.angular.lane(i));
                }
            }
        }
    }

    fn rows_of<L: Lane>(&self, jobs: &[Job; 4], live: usize) -> Rows<L> {
        let normal = V3L::<L>::from_fn(|i| self.v(PAIR_NORMAL_X, jobs[i].row));
        let tangent = V3L::<L>::from_fn(|i| self.v(PAIR_TANGENT_X, jobs[i].row));
        Rows {
            jobs: *jobs,
            live,
            count: self.uu(PAIR_CONTACTS, jobs[0].row) as usize,
            normal,
            tangent,
            other: normal.cross(tangent),
            friction: L::from_fn(|i| self.s(PAIR_FRICTION, jobs[i].row)),
            surface: V3L::from_fn(|i| self.v(PAIR_SURFACE_X, jobs[i].row)),
            bias_rate: L::from_fn(|i| jobs[i].step.bias_rate),
            mass_scale: L::from_fn(|i| jobs[i].step.mass_scale),
            impulse_scale: L::from_fn(|i| jobs[i].step.impulse_scale),
        }
    }

    /// One pair's friction on bodies the caller holds (`solve_impacts`): `friction_lanes` in one lane.
    pub(crate) fn friction_rows(&mut self, row: usize, step: Soft, biased: bool, turn: usize, body_a: &mut Moving, body_b: &mut Moving) {
        let rows = self.rows_of::<f32>(&[Job { row, a: 0, b: 0, step }; 4], 1);
        let (mut a, mut b) = (MovingL::<f32>::from(&[*body_a; 4], 1), MovingL::<f32>::from(&[*body_b; 4], 1));
        self.friction_lanes(&rows, biased, turn, &mut a, &mut b);
        (*body_a, *body_b) = (a.lane(0), b.lane(0));
    }

    /// One sweep of one pair's friction on bodies the caller holds (`patch_friction`): `friction_sweep_lanes` in one lane.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn friction_sweep(&mut self, row: usize, step: Soft, biased: bool, turn: usize, body_a: &mut Moving, body_b: &mut Moving, cuts: &mut [f32; MANIFOLD]) -> (f32, f32) {
        let rows = self.rows_of::<f32>(&[Job { row, a: 0, b: 0, step }; 4], 1);
        let (mut a, mut b) = (MovingL::<f32>::from(&[*body_a; 4], 1), MovingL::<f32>::from(&[*body_b; 4], 1));
        let swept = self.friction_sweep_lanes(&rows, biased, turn, &mut a, &mut b, cuts, true);
        (*body_a, *body_b) = (a.lane(0), b.lane(0));
        swept
    }

    /// The pairs' friction, swept over the points until it settles, each in a circular cone of mu times its normal impulse so
    /// far. From one sweep the points' shares were uneven: the busiest reached its cone while the patch held well inside its
    /// own, its anchor alone was cut, and anchors cut one at a time no longer agreed with any rigid move, so the points pushed
    /// against each other at their cones and a plate 60 m from a pitching deck's axis slid 2 mm at 1.3 times its friction
    /// demand (KB-PHYS-CONECUT1). The relaxing pass, which decides the cuts, sweeps until it settles, and an anchor is cut from
    /// its last sweep's answer, the one the point holds. The pushing pass keeps one sweep: swept to the end, its anchors' pull
    /// did work no relaxing pass took back, and a web of joints and contacts gained 2e-3 of the work its kinematic bodies did
    /// (`a_web_of_joints_stays_in_the_numbers`, which allows 1e-6). A lane that has settled is left as it stands while the
    /// others sweep on.
    fn friction_lanes<L: Lane>(&mut self, rows: &Rows<L>, biased: bool, turn: usize, body_a: &mut MovingL<L>, body_b: &mut MovingL<L>) {
        let count = rows.count;
        if self.header().friction_model == 1 && count > 1 {
            // The simplified model's one constraint a manifold is solved a pair at a time (`solve_contacts` never puts it side by side).
            debug_assert_eq!(rows.live, 1);
            let (mut a, mut b) = (body_a.lane(0), body_b.lane(0));
            self.simplified_friction(rows.jobs[0].row, rows.jobs[0].step, biased, &mut a, &mut b);
            body_a.set_speeds(&a);
            body_b.set_speeds(&b);
            return;
        }
        let mut cuts = [L::splat(1.0); MANIFOLD];
        let mut done = L::mask(false);
        let mut sweeps = 0;
        loop {
            let (moved, largest) = self.friction_sweep_lanes(rows, biased, turn, body_a, body_b, &mut cuts, L::not(done));
            sweeps += 1;
            // One sweep when pushing (see above); the relaxing pass sweeps until the shares settle.
            if biased || count == 1 || sweeps == SWEEPS {
                break;
            }
            done = L::or(done, moved.le(L::splat(f32::EPSILON).mul(largest)));
            if !L::any(L::not(done)) {
                break;
            }
        }
        // Only the last word counts: within a substep the first point of a manifold sees the whole load. The anchor comes
        // along, to where the cone holds it: a sliding block pulls it along, and one that stops holds from there.
        if !biased {
            for i in 0..rows.live {
                for (k, cut) in cuts.iter().enumerate().take(count) {
                    let cut = cut.lane(i);
                    if cut < 1.0 {
                        let at = rows.jobs[i].row * MANIFOLD + k;
                        self.set_v(CONTACT_DRIFT_X, at, self.v(CONTACT_DRIFT_X, at).scale(cut));
                    }
                }
            }
        }
    }

    /// One sweep of the pairs' friction rows over their points, each in its circular cone of mu times its normal impulse so
    /// far, in the lanes of `sweeping`: writes each point's cut (1 where its cone held it) into `cuts` and returns the largest
    /// change of a point's impulse and the largest impulse a point holds. The other lanes are left as they stand.
    #[allow(clippy::too_many_arguments)]
    #[inline(always)]
    fn friction_sweep_lanes<L: Lane>(&mut self, rows: &Rows<L>, biased: bool, turn: usize, body_a: &mut MovingL<L>, body_b: &mut MovingL<L>, cuts: &mut [L; MANIFOLD], sweeping: L::Mask) -> (L, L) {
        let count = rows.count;
        let (normal, tangent, other) = (rows.normal, rows.tangent, rows.other);
        let (mut moved, mut largest) = (L::splat(0.0), L::splat(0.0));
        for k in 0..count {
            let slot = (k + turn) % count;
            let at = |i: usize| rows.jobs[i].row * MANIFOLD + slot;
            let (arm_a, arm_b) = (V3L::<L>::from_fn(|i| self.v(CONTACT_ARM_A_X, at(i))), V3L::<L>::from_fn(|i| self.v(CONTACT_ARM_B_X, at(i))));
            let pressed = L::from_fn(|i| self.s(CONTACT_NORMAL_IMPULSE, at(i)));
            let held = V3L::<L>::from_fn(|i| self.v(CONTACT_TANGENT_X, at(i)));
            let drift = V3L::<L>::from_fn(|i| self.v(CONTACT_DRIFT_X, at(i)));
            // A surface that moves (a conveyor) is a relative velocity that sliding is brought to, not to zero.
            let relative = body_b.at(arm_b).sub(body_a.at(arm_a)).sub(rows.surface);
            let slide = relative.sub(normal.scale(relative.dot(normal)));
            let (mass_scale, impulse_scale, target) = if biased {
                (rows.mass_scale, rows.impulse_scale, slide.add(drift.scale(rows.bias_rate)))
            } else {
                (L::splat(1.0), L::splat(0.0), slide)
            };
            let tangent_mass = L::from_fn(|i| self.s(CONTACT_TANGENT_MASS, at(i)));
            let other_mass = L::from_fn(|i| self.s(CONTACT_OTHER_MASS, at(i)));
            let along = tangent_mass.neg().mul(mass_scale).mul(target.dot(tangent)).sub(impulse_scale.mul(held.dot(tangent)));
            let across = other_mass.neg().mul(mass_scale).mul(target.dot(other)).sub(impulse_scale.mul(held.dot(other)));
            let next = held.add(tangent.scale(along)).add(other.scale(across));
            let most = rows.friction.mul(pressed);
            let squared = next.dot(next);
            let over = squared.gt(most.mul(most));
            let cut = most.div(squared.sqrt());
            let next = V3L::select(over, next.scale(cut), next);
            cuts[slot] = L::select(sweeping, L::select(over, cut, L::splat(1.0)), cuts[slot]);
            let applied = next.sub(held);
            body_a.push_where(sweeping, applied.scale(L::splat(-1.0)), arm_a);
            body_b.push_where(sweeping, applied, arm_b);
            for i in 0..rows.live {
                if L::test(sweeping, i) {
                    self.set_v(CONTACT_TANGENT_X, at(i), next.lane(i));
                }
            }
            moved = larger(moved, applied.dot(applied).sqrt());
            largest = larger(largest, next.dot(next).sqrt());
        }
        (moved, largest)
    }

    /// The pairs' normal rows; returns what each pair's points hold. Each row's update is the one a single point always had; the
    /// sweeps run on the points' speeds alone, through the manifold's own J M^-1 J^T, and the impulses land on the bodies at the end.
    #[allow(clippy::too_many_arguments)]
    fn normal_lanes<L: Lane>(&mut self, rows: &Rows<L>, h: f32, biased: bool, turn: usize, impacts: &mut usize, body_a: &mut MovingL<L>, body_b: &mut MovingL<L>) -> L {
        let (width, live) = (L::WIDTH, rows.live);
        let count = rows.count;
        let max_push = self.header().contact_max_push;
        let slop = self.header().contact_slop;
        let threshold = self.bounce_speed(h);
        let normal = rows.normal;
        let zero = L::splat(0.0);
        let nothing = V3L { x: zero, y: zero, z: zero };
        // A lane's own numbers, read and worked out one pair at a time: the gaps from where the bodies are now, and from them
        // each row's bias, scale, leak and cap.
        let mut gaps = [[0.0f32; MANIFOLD]; 4];
        let (mut bias, mut scale, mut leak, mut cap) = ([[0.0f32; MANIFOLD]; 4], [[0.0f32; MANIFOLD]; 4], [[0.0f32; MANIFOLD]; 4], [[f32::MAX; MANIFOLD]; 4]);
        let (mut bounces, mut laters, mut surfaces) = ([0.0f32; 4], [false; 4], [0.0f32; 4]);
        for i in 0..width {
            let Job { row, a, b, step } = rows.jobs[i];
            bounces[i] = self.s(PAIR_RESTITUTION, row);
            laters[i] = self.uu(PAIR_FLAGS, row) & PAIR_STRIKE_LATER != 0;
            surfaces[i] = self.v(PAIR_SURFACE_X, row).dot(self.v(PAIR_NORMAL_X, row));
            // The gap from where the bodies are now. A ball or a capsule meets the other surface at its core plus its radius
            // along the normal, wherever it has turned to; a point fixed in it would rise off the floor as it rolls.
            let (center_a, center_b) = (self.pose_center(a), self.pose_center(b));
            let (rotation_a, rotation_b) = (self.pose_rotation(a), self.pose_rotation(b));
            let pair_normal = self.v(PAIR_NORMAL_X, row);
            let (round_a, round_b) = (self.round_core(self.uu(PAIR_A, row) as usize), self.round_core(self.uu(PAIR_B, row) as usize));
            for k in 0..count {
                let at = row * MANIFOLD + k;
                let (anchor_a, anchor_b) = (self.v(CONTACT_ANCHOR_A_X, at), self.v(CONTACT_ANCHOR_B_X, at));
                let on_a = match round_a {
                    Some(core) => center_a.add(rotation_a.rotate(core.nearest(anchor_a))).add(pair_normal.scale(core.radius)),
                    None => center_a.add(rotation_a.rotate(anchor_a)),
                };
                let on_b = match round_b {
                    Some(core) => center_b.add(rotation_b.rotate(core.nearest(anchor_b))).sub(pair_normal.scale(core.radius)),
                    None => center_b.add(rotation_b.rotate(anchor_b)),
                };
                // A moving surface has come on by what it made since the step began: the gap closes by that, and the speed counts it.
                let gap = on_b.sub(on_a).dot(pair_normal) - surfaces[i] * h * (turn as f32);
                gaps[i][k] = gap;
                let pressed = self.s(CONTACT_NORMAL_IMPULSE, at);
                // What the gap's float32 sums round by: two units of the last place of the largest coordinate in them, the
                // bodies' centres and the points the gap is measured between.
                let large = |p: V3| p.x.abs().max(p.y.abs()).max(p.z.abs());
                let reach = large(center_a).max(large(center_b)).max(large(on_a)).max(large(on_b));
                let rounding = 2.0 * f32::EPSILON * reach;
                (bias[i][k], scale[i][k], leak[i][k]) = if gap > 0.0 && (biased || gap > rounding) {
                    (gap / h, 1.0, 0.0)
                } else if biased && gap + slop > rounding {
                    // Inside the slop the point closes to the slop's depth as a speculative row, rigidly (Catto's Solver2D
                    // soft step). A soft row here, with nothing to push, let a point sink at a speed that followed its load,
                    // so a cube on a slope tilted downhill for its first second. A point the row has closed is at the slop to
                    // within the gap's rounding, and from there it is the soft row's, which sinks it on to where its spring
                    // holds the load. Closed to a rounding short of the slop it stayed in this row, held there with no give,
                    // while one a rounding past it sank by the give, g / omega^2: the resting depth jumped by that with g
                    // changed in its fifth digit (KB-PHYS-RESTDEPTH1).
                    ((gap + slop) / h, 1.0, 0.0)
                } else if biased {
                    let depth = gap + slop;
                    let depth = if depth < 0.0 { depth } else { 0.0 };
                    let push = step.bias_rate * depth;
                    (if push > -max_push { push } else { -max_push }, step.mass_scale, step.impulse_scale)
                } else {
                    (0.0, 1.0, 0.0)
                };
                // A relaxing pass only takes back. A gap still open is met by the next biased pass, which is where a strike is
                // noticed; acting here would slow the body first and hide it. A gap no wider than its rounding is closed: the
                // relaxing pass reads it after the poses moved, and a point the biased pass's speculative row brought to the
                // surface reads as touching or as one unit of the last place apart (9.5e-7 m at 10 m from the origin), by how
                // its sums round. Read as open, its strike was held at the speculative impulse and met the next substep, after
                // friction had pushed against the slip from before it; a spinning bar's strike lost 8 N s of its sideways
                // impulse, and its knock followed the rounding of a plate's pose (KB-PHYS-LIGHTPLATE1).
                if !biased && gap > rounding {
                    cap[i][k] = pressed;
                }
            }
        }
        let bounce = L::from_fn(|i| bounces[i]);
        let bouncy = bounce.gt(zero);
        let later = L::mask_from_fn(|i| laters[i]);
        let surface_normal = L::from_fn(|i| surfaces[i]);
        let at = |i: usize, k: usize| rows.jobs[i].row * MANIFOLD + k;
        let (mut hold, mut was, mut speed, mut approach) = ([zero; MANIFOLD], [zero; MANIFOLD], [zero; MANIFOLD], [zero; MANIFOLD]);
        let (mut bias_l, mut scale_l, mut leak_l, mut most, mut mass) = ([zero; MANIFOLD], [zero; MANIFOLD], [zero; MANIFOLD], [zero; MANIFOLD], [zero; MANIFOLD]);
        let (mut arms_a, mut arms_b) = ([nothing; MANIFOLD], [nothing; MANIFOLD]);
        let (mut turn_a, mut turn_b, mut spin_a, mut spin_b) = ([nothing; MANIFOLD], [nothing; MANIFOLD], [nothing; MANIFOLD], [nothing; MANIFOLD]);
        for k in 0..count {
            let (arm_a, arm_b) = (V3L::<L>::from_fn(|i| self.v(CONTACT_ARM_A_X, at(i, k))), V3L::<L>::from_fn(|i| self.v(CONTACT_ARM_B_X, at(i, k))));
            (arms_a[k], arms_b[k]) = (arm_a, arm_b);
            let pressed = L::from_fn(|i| self.s(CONTACT_NORMAL_IMPULSE, at(i, k)));
            (hold[k], was[k]) = (pressed, pressed);
            speed[k] = body_b.at(arm_b).sub(body_a.at(arm_a)).dot(normal).sub(surface_normal);
            // A bouncy pair's approach is its pre-solve speed (`note_approach`), not one an earlier pair's push gave in this pass.
            approach[k] = L::select(bouncy, L::from_fn(|i| self.s(CONTACT_APPROACH, at(i, k))), speed[k]);
            (bias_l[k], scale_l[k], leak_l[k]) = (L::from_fn(|i| bias[i][k]), L::from_fn(|i| scale[i][k]), L::from_fn(|i| leak[i][k]));
            // A strike into a line the pass left for a later substep stays open here, in the pushing and the relaxing passes
            // alike: the pass strikes it one pair at a time (`collide_pairwise`, PAIR_STRIKE_LATER) the next substep, from
            // an overlap of at most what this substep's other rows added to its speed, times h. Held in the relaxing pass,
            // the overlap stopped it dead, a strike with no bounce.
            most[k] = L::select(L::and(later, approach[k].lt(L::splat(-threshold))), zero, L::from_fn(|i| cap[i][k]));
            mass[k] = L::from_fn(|i| self.s(CONTACT_NORMAL_MASS, at(i, k)));
            (turn_a[k], turn_b[k]) = (arm_a.cross(normal), arm_b.cross(normal));
            (spin_a[k], spin_b[k]) = (body_a.inertia.mul(turn_a[k]), body_b.inertia.mul(turn_b[k]));
        }
        let along = normal.mul(normal).dot(body_a.mass.add(body_b.mass));
        // The manifold's own J M^-1 J^T: what a unit of point i's impulse adds to point j's speed.
        let mut k_of = [[zero; MANIFOLD]; MANIFOLD];
        for i in 0..count {
            for j in 0..count {
                k_of[i][j] = along.add(turn_a[j].dot(spin_a[i])).add(turn_b[j].dot(spin_b[i]));
            }
        }
        // Four points of one plane push the bodies through three numbers, a force and two turns, so one pattern of their
        // impulses moves no body: `null`, with sum zero and no turn about either body. On a soft row only the leak sees it,
        // and Gauss-Seidel settles it by about the leak a sweep (3 percent at the defaults), so the sweeps used to run out
        // first. Each sweep ends with the exact step along it, the minimum of the rows' quadratic on that line, cut to the bounds.
        let (mut null, mut cfm) = ([zero; MANIFOLD], [zero; MANIFOLD]);
        let mut along_null = L::mask(false);
        if count == 4 {
            let (tangent, other) = (rows.tangent, rows.other);
            let (u, w): ([L; 4], [L; 4]) = (core::array::from_fn(|i| turn_a[i].dot(tangent)), core::array::from_fn(|i| turn_a[i].dot(other)));
            // The cross product of the rows (1, 1, 1, 1), u and w in four dimensions: each entry a signed 3 x 3 minor.
            let minor = |a: usize, b: usize, c: usize| u[b].mul(w[c]).sub(u[c].mul(w[b])).sub(u[a].mul(w[c]).sub(u[c].mul(w[a]))).add(u[a].mul(w[b]).sub(u[b].mul(w[a])));
            null = [minor(1, 2, 3), minor(0, 2, 3).neg(), minor(0, 1, 3), minor(0, 1, 2).neg()];
            let mut curve = zero;
            for k in 0..4 {
                cfm[k] = L::select(mass[k].gt(zero), leak_l[k].div(mass[k].mul(scale_l[k])), zero);
                curve = curve.add(cfm[k].mul(null[k]).mul(null[k]));
            }
            along_null = curve.gt(zero);
        }
        // The exact solve of the manifold's normal rows, when the world asks for it: no sweeps then, unless no active set holds.
        let mut done = L::mask(false);
        if self.header().block_solver != 0 && count >= 2 {
            let (mut g, mut c) = ([zero; MANIFOLD], [zero; MANIFOLD]);
            for i in 0..count {
                let soft = mass[i].mul(scale_l[i]);
                let cfm = L::select(soft.gt(zero), leak_l[i].div(soft), zero);
                c[i] = cfm.add(L::splat(REGULARISE).mul(k_of[i][i]));
            }
            for i in 0..count {
                // The sum starts from minus zero, the identity of plus, as `Iterator::sum` does.
                let mut pushed = L::splat(-0.0);
                for j in 0..count {
                    pushed = pushed.add(k_of[i][j].mul(hold[j]));
                }
                g[i] = speed[i].add(bias_l[i]).sub(pushed);
            }
            done = block_lanes(count, &k_of, &g, &c, &most, &mut hold);
            #[cfg(feature = "counts")]
            for i in 0..live {
                crate::solver::BLOCK_SOLVES[(!L::test(done, i)) as usize].fetch_add(1, core::sync::atomic::Ordering::Relaxed);
            }
        }
        let mut sweeps = 0;
        while L::any(L::not(done)) {
            let live = L::not(done);
            let (mut moved, mut largest) = (zero, zero);
            for k in 0..count {
                let i = (k + turn) % count;
                let change = mass[i].neg().mul(scale_l[i]).mul(speed[i].add(bias_l[i])).sub(leak_l[i].mul(hold[i]));
                let total = hold[i].add(change);
                let total = L::select(total.gt(zero), total, zero);
                let total = L::select(total.gt(most[i]), most[i], total);
                let applied = total.sub(hold[i]);
                let changes = L::and(live, applied.ne(zero));
                for j in 0..count {
                    speed[j] = L::select(changes, speed[j].add(k_of[i][j].mul(applied)), speed[j]);
                }
                hold[i] = L::select(changes, total, hold[i]);
                let size = L::select(applied.lt(zero), applied.neg(), applied);
                moved = larger(moved, size);
                largest = larger(largest, total);
            }
            if count == 4 {
                let (mut slope, mut curve) = (zero, zero);
                let (mut low, mut high) = (L::splat(f32::MIN), L::splat(f32::MAX));
                for k in 0..4 {
                    slope = slope.add(null[k].mul(speed[k].add(bias_l[k]).add(cfm[k].mul(hold[k]))));
                    curve = curve.add(cfm[k].mul(null[k]).mul(null[k]));
                    let (to_zero, to_most) = (hold[k].neg().div(null[k]), most[k].sub(hold[k]).div(null[k]));
                    let (up, down) = (null[k].gt(zero), null[k].lt(zero));
                    low = L::select(up, larger(low, to_zero), L::select(down, larger(low, to_most), low));
                    high = L::select(up, smaller(high, to_most), L::select(down, smaller(high, to_zero), high));
                }
                let t = slope.neg().div(curve);
                let t = L::select(t.lt(low), low, L::select(t.gt(high), high, t));
                let steps = L::and(L::and(live, along_null), L::and(low.le(high), t.ne(zero)));
                for k in 0..4 {
                    let total = hold[k].add(t.mul(null[k]));
                    let total = L::select(total.gt(zero), L::select(total.gt(most[k]), most[k], total), zero);
                    hold[k] = L::select(steps, total, hold[k]);
                }
            }
            sweeps += 1;
            #[cfg(feature = "counts")]
            for i in 0..rows.live {
                if L::test(live, i) {
                    crate::solver::NORMAL_UPDATES[if biased { 0 } else { 1 }].fetch_add(count as u64, core::sync::atomic::Ordering::Relaxed);
                }
            }
            // A lone point is exact in one sweep.
            if count == 1 || sweeps == SWEEPS {
                break;
            }
            done = L::or(done, moved.le(L::splat(f32::EPSILON).mul(largest)));
        }
        let mut given = zero;
        for k in 0..count {
            let applied = normal.scale(hold[k].sub(was[k]));
            given = given.add(hold[k]);
            body_a.push(applied.scale(L::splat(-1.0)), arms_a[k]);
            body_b.push(applied, arms_b[k]);
        }
        for i in 0..live {
            let Job { row, a, b, .. } = rows.jobs[i];
            for k in 0..count {
                let at = row * MANIFOLD + k;
                let (held, before, came) = (hold[k].lane(i), was[k].lane(i), approach[k].lane(i));
                self.set_s(CONTACT_NORMAL_IMPULSE, at, held);
                // A strike: the speed the point came in at, before any point of the manifold pushed.
                if biased && bounces[i] > 0.0 && before == 0.0 && held > 0.0 && came < -threshold {
                    // A point struck across an open gap meets the surface faster than it is moving now, by what gravity adds
                    // over the gap: v^2 = v0^2 + 2 a d, constant acceleration over the distance. Taking the speed of now left the
                    // bounce short by about g h (4.5 mm of 0.25 m at 4 substeps).
                    let pull = self.gravity_pull(a, b).dot(self.v(PAIR_NORMAL_X, row));
                    let gap = gaps[i][k];
                    let approach = if gap > 0.0 && pull < 0.0 { -sqrt(came * came - 2.0 * pull * gap) } else { came };
                    self.set_s(CONTACT_APPROACH, at, approach);
                    // A window's strikes are listed in its own run of the column: at most one a point of its pairs.
                    self.set_u(IMPACTS, self.window.pairs.0 * MANIFOLD + *impacts, at as u32);
                    *impacts += 1;
                }
            }
        }
        given
    }
}

/// Solves each lane's manifold's normal rows exactly: the loads `hold` in [0, most] with, for every point,
/// `w = g + (K hold)_i + c_i hold_i` zero where the load is between its bounds, not below zero where it is zero and not above
/// zero where it is at `most`. Each assignment of points to free, at zero or at `most` (a point with no finite `most` is never
/// at it) is tried in a fixed order, the free block solved by Cholesky (Baraff 1994, principal pivoting; Catto 2006 and 2024
/// for two points), and the first that meets all three conditions within a few roundings of the terms it adds is taken. `c` is
/// positive, so `K + diag(c)` is positive definite and the answer is the only one.
///
/// In every lane: each lane takes the first assignment of its points that meets the conditions, in the one fixed
/// order, and is left alone from there. Returns the lanes that found one; the others keep `hold` as it was.
fn block_lanes<L: Lane>(count: usize, k: &[[L; MANIFOLD]; MANIFOLD], g: &[L; MANIFOLD], c: &[L; MANIFOLD], most: &[L; MANIFOLD], hold: &mut [L; MANIFOLD]) -> L::Mask {
    let zero = L::splat(0.0);
    let slack = L::splat(16.0 * f32::EPSILON);
    let limit = L::splat(f32::MAX);
    let mut found = L::mask(false);
    let mut combinations = 1usize;
    for _ in 0..count {
        combinations *= 3;
    }
    for code in 0..combinations {
        if !L::any(L::not(found)) {
            break;
        }
        // The state of each point: 0 free, 1 at zero, 2 at its most.
        let state = block_states(count, code);
        // A point with no finite `most` is never at it.
        let mut tried = L::not(found);
        for i in 0..count {
            if state[i] == 2 {
                tried = L::and(tried, most[i].lt(limit));
            }
        }
        if !L::any(tried) {
            continue;
        }
        let mut lambda = [zero; MANIFOLD];
        let (mut free, mut n) = ([0usize; MANIFOLD], 0);
        for i in 0..count {
            match state[i] {
                0 => {
                    free[n] = i;
                    n += 1;
                }
                2 => lambda[i] = most[i],
                _ => {}
            }
        }
        // The free block, A lambda_F = -g - K_FX x_X, by Cholesky.
        let mut a = [[zero; MANIFOLD]; MANIFOLD];
        let mut r = [zero; MANIFOLD];
        for p in 0..n {
            let i = free[p];
            let mut fixed = L::splat(-0.0);
            for j in 0..count {
                if state[j] != 0 {
                    fixed = fixed.add(k[i][j].mul(lambda[j]));
                }
            }
            r[p] = g[i].neg().sub(fixed);
            for q in 0..n {
                a[p][q] = if p == q { k[i][free[q]].add(c[i]) } else { k[i][free[q]].add(zero) };
            }
        }
        let mut sound = tried;
        for p in 0..n {
            for q in 0..=p {
                let mut sum = a[p][q];
                for t in 0..q {
                    sum = sum.sub(a[p][t].mul(a[q][t]));
                }
                if p == q {
                    // Positive and finite.
                    sound = L::and(sound, L::and(sum.gt(zero), sum.lt(L::splat(f32::INFINITY))));
                    a[p][p] = L::select(sum.gt(zero), sum, L::splat(1.0)).sqrt();
                } else {
                    a[p][q] = sum.div(a[q][q]);
                }
            }
        }
        if !L::any(sound) {
            continue;
        }
        for p in 0..n {
            let mut sum = r[p];
            for t in 0..p {
                sum = sum.sub(a[p][t].mul(r[t]));
            }
            r[p] = sum.div(a[p][p]);
        }
        for p in (0..n).rev() {
            let mut sum = r[p];
            for t in p + 1..n {
                sum = sum.sub(a[t][p].mul(r[t]));
            }
            r[p] = sum.div(a[p][p]);
        }
        for p in 0..n {
            lambda[free[p]] = r[p];
        }
        let mut accepted = sound;
        for i in 0..count {
            let mut terms = g[i].abs();
            let mut w = g[i].add(c[i].mul(lambda[i]));
            for j in 0..count {
                let push = k[i][j].mul(lambda[j]);
                w = w.add(push);
                terms = terms.add(push.abs());
            }
            let room = slack.mul(terms);
            let holds = match state[i] {
                0 => {
                    // A free load may round below zero by the rounding of its row's terms, which are speeds: as a load that is
                    // those over the row's own diagonal. Held against the terms themselves, a load in kilogram metres a second
                    // against metres a second, bodies under about 0.1 g had every pull pass as rounding, and two cells 4 cm
                    // apart with nothing moving left the solve at 11 m/s (KB-PHYS-LIGHTPILE1).
                    let size = lambda[i].abs();
                    let rounds = terms.div(k[i][i].add(c[i]));
                    L::and(lambda[i].ge(slack.neg().mul(larger(size, rounds))), L::not(lambda[i].gt(most[i].add(slack.mul(size)))))
                }
                1 => w.ge(room.neg()),
                _ => w.le(room),
            };
            accepted = L::and(accepted, holds);
        }
        for i in 0..count {
            let kept = L::select(lambda[i].gt(zero), L::select(lambda[i].gt(most[i]), most[i], lambda[i]), zero);
            hold[i] = L::select(accepted, kept, hold[i]);
        }
        found = L::or(found, accepted);
    }
    found
}
