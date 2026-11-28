// The narrow phase: for each pair the broad phase found near, one manifold, a set of points that share a normal. One-shot,
// as Gregorius 2015 sets out: find the touching features, then clip one face against the side planes of the other, so a
// box resting on a box has all its points from the first frame, with no artificial torque while they gather.
use crate::gjk::{Posed, Segment, epa, gjk};
use crate::hull::{BoxData, Poly, box_poly};
use crate::layout::*;
use crate::math::*;
use crate::sat::{Feature, Pose, closest_on_segments, sat_coherent};
use crate::smooth::collide_solids;
use crate::world::World;
use core::mem::MaybeUninit;

/// A cylinder or a cone, which meets everything through `smooth`.
#[inline(always)]
pub(crate) fn is_revolved(shape: u32) -> bool {
    shape == SHAPE_CYLINDER || shape == SHAPE_CONE
}

/// A clipped polygon's most vertices: a largest face, plus one for each side plane of another.
const CLIP: usize = 2 * MAX_FACE_EDGES as usize;

// A point's id says which features made it, so that it can be recognised in the next step. The top bit is set when B
// holds the reference face; then a kind, then two small numbers.
const ID_FLIP: u32 = 1 << 31;
const ID_CLIPPED: u32 = 1 << 30;
const ID_EDGES: u32 = 1 << 29;
// Round shapes: one point, or the two ends of what a capsule shares with a face or another capsule.
pub(crate) const ID_END: u32 = 1 << 28;
/// A capsule lies along a face or another capsule when the cosine between the normals is past this, about 2.6 degrees.
const PARALLEL: f32 = 0.999;
/// Centres closer than this have no direction between them.
const COINCIDENT: f32 = 1e-6;

/// One point of a manifold, in world space: the point on each surface and the gap along the normal.
#[derive(Clone, Copy, Debug)]
pub struct Point {
    pub on_a: V3,
    pub on_b: V3,
    pub separation: f32,
    pub id: u32,
}

/// Points that share a normal, which runs from A to B.
#[derive(Clone, Copy, Debug)]
pub struct Manifold {
    pub normal: V3,
    pub count: usize,
    pub points: [Point; MANIFOLD],
    /// What the pair held last step, for the coherence of this one: its point ids, how many, and the feature that won.
    pub held: [u32; MANIFOLD],
    pub held_count: usize,
    pub feature: u32,
}

impl Manifold {
    pub fn new() -> Self {
        let zero = v3(0.0, 0.0, 0.0);
        Self { normal: zero, count: 0, points: [Point { on_a: zero, on_b: zero, separation: 0.0, id: 0 }; MANIFOLD], held: [0; MANIFOLD], held_count: 0, feature: 0 }
    }
}

impl Default for Manifold {
    fn default() -> Self {
        Self::new()
    }
}

/// A vertex of the polygon being clipped: where it is, its id, and the edge leaving it.
#[derive(Clone, Copy)]
struct ClipVertex {
    p: V3,
    id: u32,
    edge: u32,
}

/// An edge that runs along a side plane after clipping, marked so that a later cut names it apart from a polygon edge.
const ALONG_PLANE: u32 = 1 << 8;

/// Room for a clipped polygon. Left unwritten, as a face may hold 256 edges and a cleared buffer would cost every contact the
/// largest face's worth of stores; only the first `count` are ever read.
type Buffer<T> = [MaybeUninit<T>; CLIP];

/// The first `count` entries of a buffer, which the caller wrote.
#[inline(always)]
fn written<T>(buffer: &Buffer<T>, count: usize) -> &[T] {
    debug_assert!(count <= CLIP);
    unsafe { core::slice::from_raw_parts(buffer.as_ptr() as *const T, count) }
}

/// Clips `input` against the plane `normal . x <= offset`, by Sutherland and Hodgman, and returns how many vertices are left.
fn clip(input: &[ClipVertex], output: &mut Buffer<ClipVertex>, normal: V3, offset: f32, plane: u32) -> usize {
    let mut count = 0;
    let mut previous = input[input.len() - 1];
    let mut distance_previous = normal.dot(previous.p) - offset;
    for &vertex in input {
        let distance = normal.dot(vertex.p) - offset;
        if (distance_previous <= 0.0) != (distance <= 0.0) && count < CLIP {
            let t = distance_previous / (distance_previous - distance);
            let p = previous.p.add(vertex.p.sub(previous.p).scale(t));
            let id = ID_CLIPPED | (plane << 16) | previous.edge;
            // Going in, the rest of the old edge leaves this point; going out, the new edge runs along the plane.
            let edge = if distance <= 0.0 { previous.edge } else { ALONG_PLANE | plane };
            output[count] = MaybeUninit::new(ClipVertex { p, id, edge });
            count += 1;
        }
        if distance <= 0.0 && count < CLIP {
            output[count] = MaybeUninit::new(vertex);
            count += 1;
        }
        previous = vertex;
        distance_previous = distance;
    }
    count
}

/// How much better than a point the pair held last step a new one must score, as a fraction: a tiny turn must not swap a
/// point for its neighbour, or the solver loses what the point carried and the stack shakes.
const STICK: f32 = 0.05;
/// The same for depth, in metres.
const STICK_DEPTH: f32 = 1e-3;

/// Four of the points, spanning the largest area they can, by the iteration of Gregorius 2015: the deepest point, so
/// nothing about to tunnel is dropped, then the point farthest from it, then the largest triangle on that edge, then the
/// point adding the most area outside the triangle, which is a product and a sign rather than a distance. The points lie
/// on one plane with this `normal`. Gregorius takes the third point by signed area alone; here it is by size, with the
/// edge turned to suit, so a set lying wholly on one side of the edge is served as well. `held` are last step's ids.
pub fn reduce(points: &[Point], count: usize, normal: V3, held: &[u32], out: &mut Manifold) {
    if count <= MANIFOLD {
        out.points[..count].copy_from_slice(&points[..count]);
        out.count = count;
        return;
    }
    let is_held = |i: usize| held.iter().any(|&id| id & !ID_FLIP == points[i].id & !ID_FLIP);
    let favour = |i: usize, score: f32| if is_held(i) { score * (1.0 + STICK) } else { score };
    let (mut a, mut deepest) = (0, f32::INFINITY);
    for i in 0..count {
        let depth = points[i].separation - if is_held(i) { STICK_DEPTH } else { 0.0 };
        if depth < deepest {
            deepest = depth;
            a = i;
        }
    }
    let at = |i: usize| points[i].on_a;
    let (mut b, mut farthest) = (a, -1.0);
    for i in 0..count {
        let between = at(i).sub(at(a));
        let score = favour(i, between.dot(between));
        if i != a && score > farthest {
            farthest = score;
            b = i;
        }
    }
    // Twice the signed area of a triangle, seen from the normal's side.
    let area = |x: usize, y: usize, z: usize| at(y).sub(at(x)).cross(at(z).sub(at(x))).dot(normal);
    let (mut c, mut largest) = (a, -1.0);
    for i in 0..count {
        let score = favour(i, area(a, b, i).abs());
        if i != a && i != b && score > largest {
            largest = score;
            c = i;
        }
    }
    if area(a, b, c) < 0.0 {
        core::mem::swap(&mut a, &mut b);
    }
    let (mut d, mut added) = (count, 0.0);
    for i in 0..count {
        if i == a || i == b || i == c {
            continue;
        }
        let (ab, bc, ca) = (area(a, b, i), area(b, c, i), area(c, a, i));
        let outside = if ab < bc { ab } else { bc };
        let outside = if outside < ca { outside } else { ca };
        let score = favour(i, -outside);
        if outside < 0.0 && score > added {
            added = score;
            d = i;
        }
    }
    out.points[0] = points[a];
    out.points[1] = points[b];
    out.points[2] = points[c];
    out.count = 3;
    if d < count {
        out.points[3] = points[d];
        out.count = 4;
    }
}

/// A face contact (Gregorius 2015): the face of `reference` is the reference face, the most anti-parallel face of
/// `incident` is clipped against its side planes, points below `limit` stay and move onto the reference face. Results are
/// in `reference`'s frame, with the normal from `reference` to `incident` and `on_a` on the reference.
pub(crate) fn face_contact(reference: &Poly, incident: &Poly, rel: Pose, face: usize, limit: f32, out: &mut Manifold) {
    let n = reference.normal(face);
    let offset = reference.plane(face);
    let local = rel.q.unrotate(n);
    let (mut chosen, mut lowest) = (0, f32::INFINITY);
    for f in 0..incident.faces {
        let along = incident.normal(f).dot(local);
        if along < lowest {
            lowest = along;
            chosen = f;
        }
    }
    let mut first: Buffer<ClipVertex> = [const { MaybeUninit::uninit() }; CLIP];
    let mut second: Buffer<ClipVertex> = [const { MaybeUninit::uninit() }; CLIP];
    let mut count = 0;
    let start = incident.first(chosen);
    let mut e = start;
    loop {
        let vertex = incident.origin(e);
        first[count] = MaybeUninit::new(ClipVertex { p: rel.apply(incident.vertex(vertex)), id: vertex as u32, edge: count as u32 });
        count += 1;
        e = incident.next(e);
        if e == start {
            break;
        }
    }
    let start = reference.first(face);
    let mut e = start;
    let mut plane = 0;
    loop {
        let next = reference.next(e);
        let (a, b) = (reference.vertex(reference.origin(e)), reference.vertex(reference.origin(next)));
        // Faces run counter-clockwise from outside, so edge x normal points out of the face.
        let side = b.sub(a).cross(n);
        let length = sqrt(side.dot(side));
        let side = side.scale(1.0 / length);
        count = if plane & 1 == 0 {
            clip(written(&first, count), &mut second, side, side.dot(a), plane)
        } else {
            clip(written(&second, count), &mut first, side, side.dot(a), plane)
        };
        plane += 1;
        e = next;
        if e == start || count == 0 {
            break;
        }
    }
    let polygon = written(if plane & 1 == 0 { &first } else { &second }, count);
    let mut points: Buffer<Point> = [const { MaybeUninit::uninit() }; CLIP];
    let mut kept = 0;
    for vertex in polygon {
        let separation = n.dot(vertex.p) - offset;
        if separation <= limit {
            points[kept] = MaybeUninit::new(Point { on_a: vertex.p.sub(n.scale(separation)), on_b: vertex.p, separation, id: vertex.id });
            kept += 1;
        }
    }
    out.normal = n;
    let held = out.held;
    reduce(written(&points, kept), kept, n, &held[..out.held_count], out);
}

/// A manifold between two polyhedra, in world space. `pose_a` and `pose_b` are the shapes' frames.
pub fn collide_polys(a: &Poly, pose_a: Pose, b: &Poly, pose_b: Pose, limit: f32, out: &mut Manifold) {
    out.count = 0;
    let rel = pose_a.relative(pose_b);
    let Some((feature, separation)) = sat_coherent(a, b, rel, limit, Feature::from_code(out.feature)) else { return };
    out.feature = feature.code();
    match feature {
        Feature::FaceA(f) => {
            face_contact(a, b, rel, f, limit, out);
            out.normal = pose_a.q.rotate(out.normal);
            for point in out.points.iter_mut().take(out.count) {
                point.on_a = pose_a.apply(point.on_a);
                point.on_b = pose_a.apply(point.on_b);
            }
        }
        Feature::FaceB(f) => {
            face_contact(b, a, rel.inverse(), f, limit, out);
            // The reference is B, so the normal turns round and the two surfaces swap.
            out.normal = pose_b.q.rotate(out.normal).scale(-1.0);
            for point in out.points.iter_mut().take(out.count) {
                let (on_a, on_b) = (pose_b.apply(point.on_b), pose_b.apply(point.on_a));
                *point = Point { on_a, on_b, separation: point.separation, id: point.id | ID_FLIP };
            }
        }
        Feature::Edges(ea, eb, axis) => {
            let (pa, qa) = (a.vertex(a.origin(ea)), a.vertex(a.origin(a.next(ea))));
            let (pb, qb) = (rel.apply(b.vertex(b.origin(eb))), rel.apply(b.vertex(b.origin(b.next(eb)))));
            let (s, t) = closest_on_segments(pa, qa, pb, qb);
            let on_a = pa.add(qa.sub(pa).scale(s));
            let on_b = pb.add(qb.sub(pb).scale(t));
            out.normal = pose_a.q.rotate(axis);
            out.points[0] =
                Point { on_a: pose_a.apply(on_a), on_b: pose_a.apply(on_b), separation, id: ID_EDGES | ((ea as u32 & 0x3FFF) << 14) | (eb as u32 & 0x3FFF) };
            out.count = 1;
        }
    }
}

/// A round shape: a ball is a point with a radius, a capsule a segment with one (Gregorius 2015), in world space.
#[derive(Clone, Copy)]
pub(crate) struct Round {
    pub p: V3,
    pub q: V3,
    pub radius: f32,
}

/// Any unit vector square to `v`.
fn square_to(v: V3) -> V3 {
    let a = v.abs();
    let axis = if a.x <= a.y && a.x <= a.z {
        v3(1.0, 0.0, 0.0)
    } else if a.y <= a.z {
        v3(0.0, 1.0, 0.0)
    } else {
        v3(0.0, 0.0, 1.0)
    };
    let c = v.cross(axis);
    let squared = c.dot(c);
    if squared > 0.0 { c.scale(1.0 / sqrt(squared)) } else { v3(0.0, 1.0, 0.0) }
}

/// Two round shapes: the closest points of their cores, with a sphere around each. Two capsules lying side by side get
/// two points, the first core clipped against the ends of the second, or they would spin on one (Gregorius 2015).
fn collide_rounds(a: Round, b: Round, limit: f32, out: &mut Manifold) {
    out.count = 0;
    let (s, t) = closest_on_segments(a.p, a.q, b.p, b.q);
    let (axis_a, axis_b) = (a.q.sub(a.p), b.q.sub(b.p));
    let (on_a, on_b) = (a.p.add(axis_a.scale(s)), b.p.add(axis_b.scale(t)));
    let between = on_b.sub(on_a);
    let distance = sqrt(between.dot(between));
    let radii = a.radius + b.radius;
    if distance - radii > limit {
        return;
    }
    let normal = if distance > COINCIDENT {
        between.scale(1.0 / distance)
    } else {
        // Cores that meet: across both when they cross, else any way square to the one there is, else up.
        let c = axis_a.cross(axis_b);
        if c.dot(c) > 1e-10 {
            c.scale(1.0 / sqrt(c.dot(c)))
        } else if axis_a.dot(axis_a) > 0.0 {
            square_to(axis_a)
        } else if axis_b.dot(axis_b) > 0.0 {
            square_to(axis_b)
        } else {
            v3(0.0, 1.0, 0.0)
        }
    };
    out.normal = normal;
    let (length_a, length_b) = (axis_a.dot(axis_a), axis_b.dot(axis_b));
    if length_a > 0.0 && length_b > 0.0 {
        let cosine = axis_a.dot(axis_b);
        if cosine * cosine > PARALLEL * PARALLEL * length_a * length_b {
            // Where B's core lies along A's.
            let along = |x: V3| x.sub(a.p).dot(axis_a) / length_a;
            let (low, high) = (along(b.p), along(b.q));
            let (low, high) = if low < high { (low, high) } else { (high, low) };
            let (low, high) = (if low < 0.0 { 0.0 } else { low }, if high > 1.0 { 1.0 } else { high });
            if high > low {
                let mut count = 0;
                for (end, at) in [low, high].iter().enumerate() {
                    let on_core = a.p.add(axis_a.scale(*at));
                    let t = on_core.sub(b.p).dot(axis_b) / length_b;
                    let t = if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t };
                    let across = b.p.add(axis_b.scale(t));
                    let separation = across.sub(on_core).dot(normal) - radii;
                    if separation <= limit {
                        let on_a = on_core.add(normal.scale(a.radius));
                        let on_b = across.sub(normal.scale(b.radius));
                        out.points[count] = Point { on_a, on_b, separation, id: ID_END | end as u32 };
                        count += 1;
                    }
                }
                out.count = count;
                if count > 0 {
                    return;
                }
            }
        }
    }
    out.points[0] = Point { on_a: on_a.add(normal.scale(a.radius)), on_b: on_b.sub(normal.scale(b.radius)), separation: distance - radii, id: 0 };
    out.count = 1;
}

/// A round shape and a polyhedron. The core goes to GJK: shallow, its distance to the polyhedron gives the point; deep,
/// with the core inside, the expanding polytope gives the way out (Gregorius 2015 uses a SAT there; this kernel takes the
/// plan's route, which also serves shapes with no faces). Normal from the round shape to the polyhedron, in world space.
pub(crate) fn collide_round_poly(round: Round, poly: &Poly, pose: Pose, limit: f32, out: &mut Manifold) {
    out.count = 0;
    let core = Segment { p: pose.unapply(round.p), q: pose.unapply(round.q) };
    let posed = Posed { shape: poly, pose: Pose { p: v3(0.0, 0.0, 0.0), q: Q::IDENTITY } };
    let first = core.p.sub(poly.center);
    let found = gjk(&core, &posed, first, limit + round.radius);
    if found.apart {
        return;
    }
    let (normal, on_core, on_poly, gap);
    if !found.overlap && found.distance > COINCIDENT {
        normal = found.v.scale(-1.0 / found.distance);
        on_core = found.on_a;
        on_poly = found.on_b;
        gap = found.distance;
    } else {
        let Some(way_out) = epa(&core, &posed, &found) else { return };
        normal = way_out.normal;
        on_core = way_out.on_a;
        on_poly = way_out.on_b;
        gap = -way_out.depth;
    }
    let separation = gap - round.radius;
    if separation > limit {
        return;
    }
    out.normal = pose.q.rotate(normal);
    if core.p != core.q && edge_on_face(&core, poly, normal, round.radius, limit, pose, out) {
        return;
    }
    let surface = on_core.add(normal.scale(round.radius));
    out.points[0] = Point { on_a: pose.apply(surface), on_b: pose.apply(on_poly), separation, id: 0 };
    out.count = 1;
}

/// When a capsule lies against a face, its core clipped against the face's side planes gives two points at once
/// (Gregorius 2015, slides 76 to 78). All in the polyhedron's frame until the points go out. False when no face faces it.
fn edge_on_face(core: &Segment, poly: &Poly, normal: V3, radius: f32, limit: f32, pose: Pose, out: &mut Manifold) -> bool {
    let (mut face, mut best) = (0, PARALLEL);
    let mut found = false;
    for f in 0..poly.faces {
        let along = -poly.normal(f).dot(normal);
        if along > best {
            best = along;
            face = f;
            found = true;
        }
    }
    if !found {
        return false;
    }
    let n = poly.normal(face);
    let (mut p, mut q) = (core.p, core.q);
    let start = poly.first(face);
    let mut e = start;
    loop {
        let next = poly.next(e);
        let (a, b) = (poly.vertex(poly.origin(e)), poly.vertex(poly.origin(next)));
        let side = b.sub(a).cross(n);
        let (dp, dq) = (side.dot(p.sub(a)), side.dot(q.sub(a)));
        if dp > 0.0 && dq > 0.0 {
            return false;
        }
        if dp > 0.0 {
            p = p.add(q.sub(p).scale(dp / (dp - dq)));
        } else if dq > 0.0 {
            q = q.add(p.sub(q).scale(dq / (dq - dp)));
        }
        e = next;
        if e == start {
            break;
        }
    }
    let offset = poly.plane(face);
    let mut count = 0;
    for (end, at) in [p, q].iter().enumerate() {
        let height = n.dot(*at) - offset;
        let separation = height - radius;
        if separation <= limit {
            let on_face = at.sub(n.scale(height));
            let surface = at.sub(n.scale(radius));
            out.points[count] = Point { on_a: pose.apply(surface), on_b: pose.apply(on_face), separation, id: ID_END | end as u32 };
            count += 1;
        }
    }
    out.count = count;
    out.normal = pose.q.rotate(n.scale(-1.0));
    count > 0
}

impl World {
    /// Whether a collider goes through the general convex routes (GJK and clipping on solids): a cylinder or cone, or a
    /// box or hull with a border.
    #[inline(always)]
    pub(crate) fn is_smoothed(&self, c: usize) -> bool {
        let shape = self.uu(COLLIDER_SHAPE, c);
        is_revolved(shape) || ((shape == SHAPE_BOX || shape == SHAPE_HULL) && self.s(COLLIDER_BORDER, c) > 0.0) || self.is_round_triangle(c)
    }

    /// A collider's frame in world space: from its body's columns, or while a strike piece finds its points again
    /// (`Window::strike`), from its body's pose as the solve reads it, so a kinematic body is where the piece has it.
    #[inline(always)]
    pub fn collider_pose(&self, c: usize) -> Pose {
        if self.window.strike {
            return self.struck_collider_pose(c);
        }
        let at = self.uu(COLLIDER_BODY, c) as usize;
        let rotation = self.q(ROTATION_X, at);
        Pose { p: self.v(POSITION_X, at).add(rotation.rotate(self.v(COLLIDER_X, c))), q: rotation.mul(self.q(COLLIDER_ROTATION_X, c)) }
    }

    /// `collider_pose` while a strike piece finds its points again, out of line as only a piece asks for it.
    #[inline(never)]
    fn struck_collider_pose(&self, c: usize) -> Pose {
        let (position, rotation) = self.pose_origin(self.uu(COLLIDER_BODY, c) as usize);
        Pose { p: position.add(rotation.rotate(self.v(COLLIDER_X, c))), q: rotation.mul(self.q(COLLIDER_ROTATION_X, c)) }
    }

    /// A box or hull collider as a polyhedron; a box keeps its numbers in `data`.
    #[inline(always)]
    pub(crate) fn poly_of(&self, c: usize, data: &mut BoxData) -> Poly {
        self.poly(c, data)
    }

    #[inline(always)]
    fn poly(&self, c: usize, data: &mut BoxData) -> Poly {
        match self.uu(COLLIDER_SHAPE, c) {
            SHAPE_HULL => self.hull_poly(self.uu(COLLIDER_HULL, c) as usize),
            _ => box_poly(self.v(COLLIDER_A, c), data),
        }
    }

    /// How far apart two colliders may be and still touch before the step ends: the margin, what each can move in the
    /// step, and gravity's pull. Anything closer gets contact points now, so detection once a step serves every substep
    /// (Macklin et al. 2019).
    #[inline(always)]
    pub(crate) fn contact_limit_of(&self, a: usize, b: usize, dt: f32) -> f32 {
        self.contact_limit(a, b, dt)
    }

    fn contact_limit(&self, a: usize, b: usize, dt: f32) -> f32 {
        let g = self.header().gravity;
        let pull = sqrt(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]) * dt * dt;
        let mut limit = self.header().prediction + 2.0 * pull;
        for c in [a, b] {
            let at = self.uu(COLLIDER_BODY, c) as usize;
            let (linear, angular) = (self.v(LINEAR_X, at), self.v(ANGULAR_X, at));
            let rim = self.collider_reach(c);
            limit += (sqrt(linear.dot(linear)) + sqrt(angular.dot(angular)) * rim) * dt + self.s(SOFT_CCD, at) + self.s(COLLIDER_SKIN, c);
        }
        limit
    }

    /// The farthest a collider's surface lies from its body's centre of mass, for the CCD pass.
    pub(crate) fn collider_reach_of(&self, c: usize) -> f32 {
        self.collider_reach(c)
    }

    /// The farthest a collider's surface lies from its body's centre of mass.
    fn collider_reach(&self, c: usize) -> f32 {
        let at = self.uu(COLLIDER_BODY, c) as usize;
        let offset = self.v(COLLIDER_X, c).sub(self.v(LOCAL_CENTER_X, at));
        let (x, y, z) = (self.s(COLLIDER_A, c), self.s(COLLIDER_B, c), self.s(COLLIDER_C, c));
        let radius = match self.uu(COLLIDER_SHAPE, c) {
            SHAPE_BALL => x,
            SHAPE_BOX => sqrt(x * x + y * y + z * z) + self.s(COLLIDER_BORDER, c),
            SHAPE_HULL => {
                let hull = self.uu(COLLIDER_HULL, c) as usize;
                let center = self.v(HULL_CENTER_X, hull);
                self.s(HULL_RADIUS, hull) + sqrt(center.dot(center)) + self.s(COLLIDER_BORDER, c)
            }
            SHAPE_TRIMESH => {
                let mesh = self.uu(COLLIDER_HULL, c) as usize;
                let center = self.v(MESH_BOX_X, mesh);
                self.s(MESH_RADIUS, mesh) + sqrt(center.dot(center))
            }
            SHAPE_CYLINDER | SHAPE_CONE => sqrt(x * x + y * y) + z,
            SHAPE_HALFSPACE => 0.0,
            _ => x + y,
        };
        sqrt(offset.dot(offset)) + radius
    }

    /// A ball or capsule collider in world space.
    #[inline(always)]
    pub(crate) fn round_of(&self, c: usize) -> Round {
        self.round(c)
    }

    #[inline(always)]
    fn round(&self, c: usize) -> Round {
        let pose = self.collider_pose(c);
        let radius = self.s(COLLIDER_A, c);
        if self.uu(COLLIDER_SHAPE, c) == SHAPE_BALL {
            return Round { p: pose.p, q: pose.p, radius };
        }
        let along = pose.q.rotate(v3(0.0, self.s(COLLIDER_B, c), 0.0));
        Round { p: pose.p.sub(along), q: pose.p.add(along), radius }
    }

    /// One manifold between two colliders, from `a` to `b`.
    pub fn collide(&self, a: usize, b: usize, limit: f32, out: &mut Manifold) {
        out.count = 0;
        let (shape_a, shape_b) = (self.uu(COLLIDER_SHAPE, a), self.uu(COLLIDER_SHAPE, b));
        if shape_a == SHAPE_HALFSPACE || shape_b == SHAPE_HALFSPACE {
            self.collide_halfspace(a, b, limit, out);
            return;
        }
        let polyhedral = |shape: u32| shape == SHAPE_BOX || shape == SHAPE_HULL;
        let (mut data_a, mut data_b) = (BoxData::new(), BoxData::new());
        if self.is_smoothed(a) || self.is_smoothed(b) {
            let (Some(sa), Some(sb)) = (
                self.solid(self.shape_of(a), self.collider_pose(a), &mut data_a),
                self.solid(self.shape_of(b), self.collider_pose(b), &mut data_b),
            ) else {
                return;
            };
            collide_solids(&sa, &sb, limit, out);
            return;
        }
        match (polyhedral(shape_a), polyhedral(shape_b)) {
            (true, true) => {
                let (poly_a, poly_b) = (self.poly(a, &mut data_a), self.poly(b, &mut data_b));
                collide_polys(&poly_a, self.collider_pose(a), &poly_b, self.collider_pose(b), limit, out);
            }
            (false, true) => {
                let poly = self.poly(b, &mut data_b);
                collide_round_poly(self.round(a), &poly, self.collider_pose(b), limit, out);
            }
            (true, false) => {
                let poly = self.poly(a, &mut data_a);
                collide_round_poly(self.round(b), &poly, self.collider_pose(a), limit, out);
                // That found the normal from B to A.
                out.normal = out.normal.scale(-1.0);
                for point in out.points.iter_mut().take(out.count) {
                    core::mem::swap(&mut point.on_a, &mut point.on_b);
                }
            }
            (false, false) => collide_rounds(self.round(a), self.round(b), limit, out),
        }
    }

    /// Finds the manifold of every pair with an awake body. A pair of two sleepers keeps the one it has. The same as
    /// `narrow_begin`, `narrow_pairs` over every active pair and `narrow_finish`, which is how threads share it: the pairs a
    /// thread may take (`threadable`) are found on views of the world in fixed runs, the rest after them on the world.
    pub fn narrow_phase(&mut self, dt: f32) {
        self.narrow_begin(dt);
        self.narrow_pairs(0, self.header().active_pairs, dt);
        self.narrow_finish(dt);
    }

    /// The narrow phase's header before any pair: this step's substep and its ratio to the last one's.
    pub fn narrow_begin(&mut self, dt: f32) {
        let h = dt / self.header().substeps as f32;
        let before = self.header().contact_substep;
        let ratio = if before > 0.0 { h / before } else { 1.0 };
        self.header_mut().contact_substep = h;
        self.header_mut().substep_ratio = ratio;
    }

    /// Whether active pair `row` may be found on a thread: it writes only its own row. A mesh or compound pair makes and frees
    /// parts, and a pair the contact filter asks about calls out to it, so those stay on the world (`narrow_finish`).
    pub fn threadable(&self, row: usize) -> bool {
        if self.uu(PAIR_FLAGS, row) & PAIR_IS_PART != 0 || self.uu(PAIR_CHILD, row) != crate::world::NONE {
            return false;
        }
        let (a, b) = (self.uu(PAIR_A, row) as usize, self.uu(PAIR_B, row) as usize);
        let (shape_a, shape_b) = (self.uu(COLLIDER_SHAPE, a), self.uu(COLLIDER_SHAPE, b));
        shape_a != SHAPE_TRIMESH && shape_b != SHAPE_TRIMESH && !self.has_compound(a, b) && !(self.header().filtering != 0 && self.asks_filter(a, b))
    }

    /// The threadable pairs among active pairs `first` to `last - 1`, on this world or a thread's view of it; returns how many.
    /// A pair that loses its contacts marks itself (`PAIR_WAKES`) for `narrow_finish` to wake its bodies, so no two threads
    /// write one body.
    pub fn narrow_pairs(&mut self, first: u32, last: u32, dt: f32) -> u32 {
        let ratio = self.header().substep_ratio;
        let mut found = 0;
        for i in first as usize..last as usize {
            let row = self.uu(ACTIVE_PAIRS, i) as usize;
            if self.threadable(row) {
                self.narrow_pair(row, dt, ratio, true);
                found += 1;
            }
        }
        found
    }

    /// The narrow phase after the threadable pairs: their bodies woken, then every other pair in order, then the parts swept.
    pub fn narrow_finish(&mut self, dt: f32) {
        let ratio = self.header().substep_ratio;
        for i in 0..self.header().active_pairs as usize {
            let row = self.uu(ACTIVE_PAIRS, i) as usize;
            let flags = self.uu(PAIR_FLAGS, row);
            if flags & PAIR_WAKES != 0 {
                self.set_u(PAIR_FLAGS, row, flags & !PAIR_WAKES);
                let (a, b) = (self.uu(PAIR_A, row) as usize, self.uu(PAIR_B, row) as usize);
                self.set_s(SLEEP_TIME, self.uu(COLLIDER_BODY, a) as usize, 0.0);
                self.set_s(SLEEP_TIME, self.uu(COLLIDER_BODY, b) as usize, 0.0);
            }
        }
        for i in 0..self.header().active_pairs as usize {
            let row = self.uu(ACTIVE_PAIRS, i) as usize;
            if !self.threadable(row) {
                self.narrow_pair(row, dt, ratio, false);
            }
        }
        self.sweep_parts();
    }

    /// A pair losing its contacts: on a thread (`threaded`) it marks itself for `narrow_finish` to wake its bodies.
    fn drop_pair_contacts(&mut self, row: usize, a: usize, b: usize, threaded: bool) {
        if threaded {
            if self.uu(PAIR_CONTACTS, row) != 0 {
                self.set_u(PAIR_CONTACTS, row, 0);
                self.set_u(PAIR_FLAGS, row, self.uu(PAIR_FLAGS, row) | PAIR_WAKES);
            }
        } else {
            self.drop_contacts(row, a, b);
        }
    }

    /// The narrow phase of one active pair.
    /// A manifold of its own each pair: one carried from pair to pair left the last pair's normal on a pair with no points, so
    /// what a pair stored depended on the pair found before it, and so on how the pairs were split over threads.
    fn narrow_pair(&mut self, row: usize, dt: f32, ratio: f32, threaded: bool) {
        let mut manifold = Manifold::new();
        let manifold = &mut manifold;
        let flags = self.uu(PAIR_FLAGS, row) & !PAIR_OVERLAP;
        // A part is its mesh pair's to fill.
        if flags & PAIR_IS_PART != 0 {
            return;
        }
        let (a, b) = (self.uu(PAIR_A, row) as usize, self.uu(PAIR_B, row) as usize);
        let (body_a, body_b) = (self.uu(COLLIDER_BODY, a) as usize, self.uu(COLLIDER_BODY, b) as usize);
        let (shape_a, shape_b) = (self.uu(COLLIDER_SHAPE, a), self.uu(COLLIDER_SHAPE, b));
        let meshed = shape_a == SHAPE_TRIMESH || shape_b == SHAPE_TRIMESH;
        // A half space meets every convex shape, and nothing it cannot be laid under: a mesh, or another half space.
        if (shape_a == SHAPE_HALFSPACE || shape_b == SHAPE_HALFSPACE)
            && (meshed || (shape_a == SHAPE_HALFSPACE && shape_b == SHAPE_HALFSPACE))
        {
            self.set_u(PAIR_FLAGS, row, flags);
            self.drop_pair_contacts(row, body_a, body_b, threaded);
            return;
        }
        let compound = self.has_compound(a, b);
        let sensor = (self.uu(COLLIDER_FLAGS, a) | self.uu(COLLIDER_FLAGS, b)) & COLLIDER_SENSOR != 0;
        // Pairs of the kinds a collider leaves out pass through each other, and by default so do scripted bodies:
        // nothing can push them. A sensor still sees them.
        let verdict = if !sensor && !self.types_allow(a, b, body_a, body_b) { crate::events::PAIR_SKIP } else { self.touch_verdict(a, b, body_a, body_b) };
        if verdict == crate::events::PAIR_SKIP {
            self.set_u(PAIR_FLAGS, row, flags);
            self.drop_pair_contacts(row, body_a, body_b, threaded);
            return;
        }
        // A pair nothing solves needs to know only that it overlaps.
        if sensor || verdict == crate::events::PAIR_EVENTS_ONLY || !self.colliders_meet(a, b, true) {
            manifold.held_count = 0;
            manifold.feature = 0;
            let overlaps = if compound {
                self.compound_overlaps(a, b)
            } else if meshed {
                self.mesh_overlaps(a, b)
            } else {
                self.collide(a, b, 0.0, manifold);
                manifold.points[..manifold.count].iter().any(|point| point.separation <= 0.0)
            };
            self.set_u(PAIR_FLAGS, row, if overlaps { flags | PAIR_OVERLAP } else { flags });
            self.drop_pair_contacts(row, body_a, body_b, threaded);
            return;
        }
        self.set_u(PAIR_FLAGS, row, flags);
        if compound {
            self.compound_pair(row, a, b, dt, ratio);
            if self.header().cluster > 0.0 {
                self.cluster_parts(row);
            }
            return;
        }
        let limit = self.contact_limit(a, b, dt);
        if meshed {
            self.mesh_pair(row, a, b, limit, ratio);
            if self.header().cluster > 0.0 {
                self.cluster_parts(row);
            }
            return;
        }
        if self.header().recycle > 0.0 && self.uu(PAIR_CONTACTS, row) > 0 && self.recycle_pair(row, a, b, body_a, body_b, limit) {
            self.narrow_recycled.set(self.narrow_recycled.get() + 1);
            return;
        }
        self.narrow_found.set(self.narrow_found.get() + 1);
        manifold.held_count = self.uu(PAIR_CONTACTS, row) as usize;
        for k in 0..manifold.held_count {
            manifold.held[k] = self.uu(CONTACT_ID, row * MANIFOLD + k);
        }
        manifold.feature = self.uu(PAIR_FEATURE, row);
        self.collide(a, b, limit, manifold);
        self.set_u(PAIR_FEATURE, row, if manifold.count > 0 { manifold.feature } else { 0 });
        if manifold.count == 0 {
            self.drop_pair_contacts(row, body_a, body_b, threaded);
            self.set_s(PAIR_REL_ROT_W, row, 0.0);
        }
        self.store_manifold(row, body_a, body_b, manifold, ratio);
        if self.header().recycle > 0.0 && manifold.count > 0 {
            self.remember_poses(row, body_a, body_b);
        }
    }

    /// Pair `row`'s points found again from the bodies' poses now, within the reach of the `left` seconds still to go in the
    /// step: a strike piece's (strike.rs), with the colliders placed where the piece has their bodies (`Window::strike`). The
    /// pair is one `refreshable` allows (no mesh or compound), and it was listed this step, so it meets and is solved, and the
    /// contact filter, if asked, said yes in the step's narrow phase and is not asked again; it writes its own row alone, as on
    /// a narrow-phase thread. A part of a mesh, height field, voxel or compound pair is found again by what it names
    /// (`collide_part`); no part is made or freed here, as that writes lists every island shares. Each new point
    /// carries what the point it continues had (`store_manifold`), scaled by `ratio`, this piece over the last. A pair or part
    /// found apart keeps its row with no points, and its bodies wake next step (`PAIR_WAKES`); the next narrow phase frees such
    /// a part (`drop_unseen`). A pair or part whose old points touched or held a load is marked `PAIR_STRUCK` for the step's
    /// events.
    pub(crate) fn refresh_pair(&mut self, row: usize, left: f32, ratio: f32) {
        let (a, b) = (self.uu(PAIR_A, row) as usize, self.uu(PAIR_B, row) as usize);
        let (body_a, body_b) = (self.uu(COLLIDER_BODY, a) as usize, self.uu(COLLIDER_BODY, b) as usize);
        let held = self.uu(PAIR_CONTACTS, row) as usize;
        let touched = (0..held).any(|k| {
            let at = row * MANIFOLD + k;
            self.s(CONTACT_SEPARATION, at) <= 0.0 || self.s(CONTACT_NORMAL_IMPULSE, at) > 0.0
        });
        if touched {
            self.set_u(PAIR_FLAGS, row, self.uu(PAIR_FLAGS, row) | PAIR_STRUCK);
        }
        let mut manifold = Manifold::new();
        manifold.held_count = held;
        for k in 0..held {
            manifold.held[k] = self.uu(CONTACT_ID, row * MANIFOLD + k);
        }
        manifold.feature = self.uu(PAIR_FEATURE, row);
        let part = self.uu(PAIR_FLAGS, row) & PAIR_IS_PART != 0;
        if part {
            self.collide_part(row, a, b, left, &mut manifold);
        } else {
            let limit = self.contact_limit(a, b, left);
            self.collide(a, b, limit, &mut manifold);
        }
        self.set_u(PAIR_FEATURE, row, if manifold.count > 0 { manifold.feature } else { 0 });
        if manifold.count == 0 {
            self.drop_pair_contacts(row, body_a, body_b, true);
            self.set_s(PAIR_REL_ROT_W, row, 0.0);
        }
        self.store_manifold(row, body_a, body_b, &manifold, ratio);
        // A part is never recycled: its mesh or compound pair is found again whole each step.
        if self.header().recycle > 0.0 && manifold.count > 0 && !part {
            self.remember_poses(row, body_a, body_b);
        }
    }

    /// The pose of body `b` in body `a`'s frame, and the unit quaternion's dot with another, for contact recycling: from the
    /// poses the solve reads, so a strike piece's (strike.rs) has a kinematic body where the piece has it.
    fn relative_pose(&self, a: usize, b: usize) -> (V3, Q) {
        let ((pa, qa), (pb, qb)) = (self.pose_origin(a), self.pose_origin(b));
        (qa.unrotate(pb.sub(pa)), qa.conjugate().mul(qb))
    }

    /// Notes the poses a pair's manifold was found at, and its normal in the first body's frame.
    fn remember_poses(&mut self, row: usize, a: usize, b: usize) {
        let (p, q) = self.relative_pose(a, b);
        self.set_v(PAIR_REL_X, row, p);
        self.set_q(PAIR_REL_ROT_X, row, q);
        let normal = self.pose_rotation(a).unrotate(self.v(PAIR_NORMAL_X, row));
        self.set_v(PAIR_LOCAL_NORMAL_X, row, normal);
    }

    /// Contact recycling (Rapier's `contact_recycling`): a pair whose bodies have kept within `recycle` of the poses its manifold was
    /// found at keeps the manifold, with the normal turned with the first body and the separations worked out again from the points'
    /// anchors; the points do not slide along the surfaces, so a contact is stale by up to that drift. False when the manifold has to
    /// be found again: no poses were kept, the bodies moved or turned further than the drift allows (the turn counts at the reach
    /// of the two colliders), or a point left the range contacts are made within.
    fn recycle_pair(&mut self, row: usize, a: usize, b: usize, body_a: usize, body_b: usize, limit: f32) -> bool {
        let drift = self.header().recycle;
        if self.s(PAIR_REL_ROT_W, row) == 0.0 {
            return false;
        }
        let (p, q) = self.relative_pose(body_a, body_b);
        let (kept_p, kept_q) = (self.v(PAIR_REL_X, row), self.q(PAIR_REL_ROT_X, row));
        let moved = p.sub(kept_p);
        let dot = q.x * kept_q.x + q.y * kept_q.y + q.z * kept_q.z + q.w * kept_q.w;
        let dot = if dot < 0.0 { -dot } else { dot };
        // The turn between the two poses as an angle: twice the arc cosine of the dot, which is 2 sqrt(1 - dot^2) near 1.
        let turn = 2.0 * sqrt(if dot >= 1.0 { 0.0 } else { 1.0 - dot * dot });
        let reach = self.collider_reach_of(a).max(self.collider_reach_of(b));
        if sqrt(moved.dot(moved)) + turn * reach >= drift {
            return false;
        }
        let normal = self.q(ROTATION_X, body_a).rotate(self.v(PAIR_LOCAL_NORMAL_X, row));
        let (rotation_a, rotation_b) = (self.q(ROTATION_X, body_a), self.q(ROTATION_X, body_b));
        let center_a = self.v(POSITION_X, body_a).add(rotation_a.rotate(self.v(LOCAL_CENTER_X, body_a)));
        let center_b = self.v(POSITION_X, body_b).add(rotation_b.rotate(self.v(LOCAL_CENTER_X, body_b)));
        let count = self.uu(PAIR_CONTACTS, row) as usize;
        let mut separations = [0.0f32; MANIFOLD];
        for k in 0..count {
            let at = row * MANIFOLD + k;
            let on_a = center_a.add(rotation_a.rotate(self.v(CONTACT_ANCHOR_A_X, at)));
            let on_b = center_b.add(rotation_b.rotate(self.v(CONTACT_ANCHOR_B_X, at)));
            separations[k] = on_b.sub(on_a).dot(normal);
            if separations[k] > limit {
                return false;
            }
        }
        self.set_v(PAIR_NORMAL_X, row, normal);
        for k in 0..count {
            let at = row * MANIFOLD + k;
            let on_a = center_a.add(rotation_a.rotate(self.v(CONTACT_ANCHOR_A_X, at)));
            let on_b = center_b.add(rotation_b.rotate(self.v(CONTACT_ANCHOR_B_X, at)));
            self.set_s(CONTACT_SEPARATION, at, separations[k]);
            self.set_v(CONTACT_X, at, on_a.add(on_b).scale(0.5));
        }
        true
    }
}
