// Two-way contact between moving rigid shapes and the MPM grid.
//
// After the grid velocity update, a node that lies inside a body has its velocity relative to the body's surface
// velocity projected: the part that drives into the surface is removed and the tangential part loses Coulomb friction,
// as a moving boundary condition on the grid. The momentum the node loses is the impulse the body receives, at the
// node's position, so the two are equal and opposite by construction (Hu et al. 2018, "A moving least squares material
// point method with displacement discontinuity and two-way rigid body coupling", ACM TOG 37(4)).
use super::tensor::{M, V, ZERO, add, apply, dot, scale, sqrt, sub};

#[repr(C)]
#[cfg_attr(test, derive(Clone, Copy))]
pub(crate) struct Shape {
    /// Shape centre in the solver cell, metres.
    pub(crate) centre: V,
    /// The shape's local axes in world axes, column by column.
    pub(crate) axes: M,
    /// Box half extents; sphere radius in [0]; capsule radius in [0] and half length along local y in [1]; hull first
    /// face in [0], face count in [1] and bounding radius about the centre in [2].
    pub(crate) half: V,
    /// 0 sphere, 1 box, 2 capsule, 3 convex hull.
    pub(crate) kind: f64,
    /// The body's centre of mass in the solver cell, the torque reference.
    pub(crate) pivot: V,
    /// Linear velocity of the centre of mass and angular velocity, world axes.
    pub(crate) velocity: V,
    pub(crate) spin: V,
    /// Coulomb friction between clay and body.
    pub(crate) friction: f64,
}

/// One face plane of a convex hull in the shape's local frame: outward unit normal and offset, n . p = offset on it.
#[repr(C)]
#[cfg_attr(test, derive(Clone, Copy))]
pub(crate) struct Face {
    pub(crate) normal: V,
    pub(crate) offset: f64,
}

fn length(v: V) -> f64 {
    sqrt(dot(v, v))
}

impl Shape {
    // Signed distance and outward local normal at local point p.
    fn distance(&self, p: V) -> (f64, V) {
        let unit = |v: V, fallback: V| {
            let l = length(v);
            if l > 0.0 { scale(v, 1.0 / l) } else { fallback }
        };
        if self.kind == 1.0 {
            let q = core::array::from_fn::<f64, 3, _>(|i| p[i].abs() - self.half[i]);
            let outside = q.map(|v| v.max(0.0));
            let out = length(outside);
            if out > 0.0 {
                let n = core::array::from_fn(|i| outside[i] * if p[i] < 0.0 { -1.0 } else { 1.0 });
                return (out, scale(n, 1.0 / out));
            }
            let mut axis = 0;
            for i in 1..3 {
                if q[i] > q[axis] {
                    axis = i;
                }
            }
            let mut n = ZERO;
            n[axis] = if p[axis] < 0.0 { -1.0 } else { 1.0 };
            (q[axis], n)
        } else if self.kind == 2.0 {
            let along = p[1].max(-self.half[1]).min(self.half[1]);
            let radial = [p[0], p[1] - along, p[2]];
            (length(radial) - self.half[0], unit(radial, [0.0, 1.0, 0.0]))
        } else {
            (length(p) - self.half[0], unit(p, [0.0, 1.0, 0.0]))
        }
    }

    /// Projects a node's velocity off the body; returns the new velocity and the impulse given to the body.
    ///
    /// Inside a box, the nearest face holds the node and every other face holds it by a share falling from 1 at the
    /// nearest face's depth to 0 a `skin` deeper (`inner_share`). A node outside the body but within `skin` (one
    /// grid spacing) of it is held in part, by 1 - d / skin, along the outward normal from its nearest surface point
    /// at distance d: the share falls smoothly from 1 on the surface to 0 a spacing out, and turns smoothly round an
    /// edge. The grid's boundary then sits on the body's real surface between the nodes. Holding only the nodes inside
    /// put it on the next node row inside the body, up to a spacing away, with a free node row in the material's
    /// surface while a face crossed a cell, so a footing's bearing jumped with where its face and edges fell on the
    /// grid and did not converge (KB-EARTH01-FOOTING). A held share removes only the approach, so a node leaving the
    /// body is free, and the momentum the node loses is still exactly the impulse the body receives.
    pub(crate) fn contact(&self, position: V, velocity: V, mass: f64, skin: f64, faces: &[Face]) -> Option<(V, V)> {
        let offset = sub(position, self.centre);
        let local: V = core::array::from_fn(|i| dot(self.axes[i], offset));
        if self.kind == 3.0 {
            return self.hull_contact(position, local, velocity, mass, skin, faces);
        }
        let (distance, normal) = self.distance(local);
        if distance.is_nan() {
            return None;
        }
        if distance > 0.0 {
            let (distance, normal) = if self.kind == 1.0 {
                // The box's faces in a hull loader's order, so a box and the hull of its corners agree to the bit.
                let box_faces: [Face; 6] = core::array::from_fn(|k| {
                    let mut normal = ZERO;
                    normal[k / 2] = if k % 2 == 0 { 1.0 } else { -1.0 };
                    Face { normal, offset: self.half[k / 2] }
                });
                nearest_outside(local, &box_faces, skin)?
            } else {
                (distance, normal)
            };
            return self.outside(position, velocity, mass, skin, distance, normal);
        }
        let arm = sub(position, self.pivot);
        let surface = add(self.velocity, cross(self.spin, arm));
        let mut relative = sub(velocity, surface);
        let mut touched = false;
        for axis in 0..3 {
            let (local_normal, held) = if self.kind == 1.0 {
                let held = inner_share(local[axis].abs() - self.half[axis], distance, skin);
                if !(held > 0.0) {
                    continue;
                }
                let mut n = ZERO;
                n[axis] = if local[axis] < 0.0 { -1.0 } else { 1.0 };
                (n, held)
            } else if axis == 0 {
                (normal, 1.0)
            } else {
                break;
            };
            if let Some(next) = self.hold(relative, apply(self.axes, local_normal), held) {
                relative = next;
                touched = true;
            }
        }
        if !touched {
            return None;
        }
        let next = add(surface, relative);
        Some((next, scale(sub(velocity, next), mass)))
    }

    /// A node outside the body at distance `distance` along the local outward unit `normal`: held by 1 - d / skin.
    fn outside(&self, position: V, velocity: V, mass: f64, skin: f64, distance: f64, normal: V) -> Option<(V, V)> {
        if !(distance < skin) {
            return None;
        }
        let arm = sub(position, self.pivot);
        let surface = add(self.velocity, cross(self.spin, arm));
        let relative = sub(velocity, surface);
        let relative = self.hold(relative, apply(self.axes, normal), 1.0 - distance / skin)?;
        let next = add(surface, relative);
        Some((next, scale(sub(velocity, next), mass)))
    }

    /// The relative velocity after a face of world normal `normal` holds the node by the share `held`: the approach
    /// is removed and the tangent loses Coulomb friction, in that share. None when the node does not approach.
    fn hold(&self, relative: V, normal: V, held: f64) -> Option<V> {
        let normal_speed = dot(relative, normal);
        if normal_speed.is_nan() || normal_speed >= 0.0 {
            return None;
        }
        let tangent = sub(relative, scale(normal, normal_speed));
        let speed = length(tangent);
        let retain = if speed > 0.0 {
            (1.0 + self.friction * normal_speed / speed).max(0.0)
        } else {
            0.0
        };
        let projected = scale(tangent, retain);
        Some(if held >= 1.0 {
            projected
        } else {
            add(relative, scale(sub(projected, relative), held))
        })
    }

    /// The box rule on a convex hull's faces: inside, the nearest face holds the node, and every other face holds it by
    /// its `inner_share` when the node lies on that face's side of the hull centre (n . p > 0), as a box node by an
    /// edge is held by both faces it is near and never by the opposite one; outside, the hull holds the node as a
    /// box does, by its nearest surface point. Faces run in their stored order, which the loader sorts by the normal's
    /// main axis, so a hull of a box's eight corners projects exactly as the box does.
    fn hull_contact(&self, position: V, local: V, velocity: V, mass: f64, skin: f64, faces: &[Face]) -> Option<(V, V)> {
        // Every point of the hull lies within its bounding radius, so a node within a skin of it lies within both.
        let reach = self.half[2] + skin.max(0.0);
        if !(dot(local, local) <= reach * reach) {
            return None;
        }
        let first = self.half[0] as usize;
        let faces = faces.get(first..first + self.half[1] as usize)?;
        let mut nearest = 0;
        let mut distance = f64::NEG_INFINITY;
        for (k, face) in faces.iter().enumerate() {
            let gap = dot(face.normal, local) - face.offset;
            if gap.is_nan() || (gap > 0.0 && !(gap < skin)) {
                return None;
            }
            if gap > distance {
                distance = gap;
                nearest = k;
            }
        }
        if faces.is_empty() {
            return None;
        }
        if distance > 0.0 {
            let (distance, normal) = nearest_outside(local, faces, skin)?;
            return self.outside(position, velocity, mass, skin, distance, normal);
        }
        let arm = sub(position, self.pivot);
        let surface = add(self.velocity, cross(self.spin, arm));
        let mut relative = sub(velocity, surface);
        let mut touched = false;
        for (k, face) in faces.iter().enumerate() {
            let held = if k == nearest {
                1.0
            } else {
                let held = inner_share(dot(face.normal, local) - face.offset, distance, skin);
                if !(held > 0.0) || !(dot(face.normal, local) > 0.0) {
                    continue;
                }
                held
            };
            if let Some(next) = self.hold(relative, apply(self.axes, face.normal), held) {
                relative = next;
                touched = true;
            }
        }
        if !touched {
            return None;
        }
        let next = add(surface, relative);
        Some((next, scale(sub(velocity, next), mass)))
    }
}

/// The distance from a point outside a convex polytope {x : n_k . x <= offset_k} to it, and the outward unit normal
/// from its nearest point, when that distance is below `skin`. The nearest point is the projection onto the face
/// planes of its active set, which in three dimensions is one face, two (an edge line) or three (a vertex): of those
/// projections that lie in the polytope, the closest is the nearest point (the Karush-Kuhn-Tucker conditions of the
/// projection; Boyd and Vandenberghe 2004, "Convex Optimization", section 8.1). An active face's plane passes within
/// the distance of the point, so only faces whose gap exceeds -skin can be active, which keeps the search local.
/// The share by which a face holds a node inside the body, `gap` below its plane where the nearest face's is
/// `distance`: whole on the nearest face, falling to nothing a `skin` deeper, as a node outside is held. A node by an
/// edge is held by both faces and cannot slip past the one it pushes on along the other; one deep along a side face
/// and a skin up from the bottom slides along the side, with no step as a face crosses a node row.
fn inner_share(gap: f64, distance: f64, skin: f64) -> f64 {
    if gap >= distance { 1.0 } else { 1.0 - (distance - gap) / skin }
}

pub(crate) fn nearest_outside(p: V, faces: &[Face], skin: f64) -> Option<(f64, V)> {
    let gap = |face: &Face, x: V| dot(face.normal, x) - face.offset;
    let near = |face: &Face| gap(face, p) > -skin;
    // A projection lies in the polytope up to the rounding of a plane test at this scale.
    let tolerance = 1e-9 * skin;
    let inside = |x: V| faces.iter().all(|face| !(gap(face, x) > tolerance));
    let mut best = f64::INFINITY;
    let mut point = p;
    let mut consider = |x: V| {
        let d = sub(p, x);
        let squared = dot(d, d);
        if squared < best && inside(x) {
            best = squared;
            point = x;
        }
    };
    for (i, a) in faces.iter().enumerate() {
        if !near(a) {
            continue;
        }
        let ga = gap(a, p);
        consider(sub(p, scale(a.normal, ga)));
        for (j, b) in faces.iter().enumerate().skip(i + 1) {
            if !near(b) {
                continue;
            }
            let c = dot(a.normal, b.normal);
            let determinant = 1.0 - c * c;
            if !(determinant > 1e-12) {
                continue;
            }
            let gb = gap(b, p);
            let s = (ga - c * gb) / determinant;
            let t = (gb - c * ga) / determinant;
            consider(sub(p, add(scale(a.normal, s), scale(b.normal, t))));
            for e in faces.iter().skip(j + 1) {
                if !near(e) {
                    continue;
                }
                let bc = cross(b.normal, e.normal);
                let volume = dot(a.normal, bc);
                if !(volume.abs() > 1e-12) {
                    continue;
                }
                let x = add(
                    add(scale(bc, a.offset), scale(cross(e.normal, a.normal), b.offset)),
                    scale(cross(a.normal, b.normal), e.offset),
                );
                consider(scale(x, 1.0 / volume));
            }
        }
    }
    let distance = sqrt(best);
    if !(distance > 0.0 && distance < skin) {
        return None;
    }
    Some((distance, scale(sub(p, point), 1.0 / distance)))
}

pub(crate) fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    const EYE: M = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

    fn shape(kind: f64, half: V) -> Shape {
        Shape {
            centre: ZERO,
            axes: EYE,
            half,
            kind,
            pivot: ZERO,
            velocity: [0.0, -2.0, 0.0],
            spin: [0.0, 0.0, 1.5],
            friction: 0.4,
        }
    }

    #[test]
    fn distances_match_the_closed_forms() {
        assert_eq!(shape(0.0, [1.0, 0.0, 0.0]).distance([0.0, 0.5, 0.0]).0, -0.5);
        assert_eq!(shape(1.0, [1.0, 2.0, 3.0]).distance([0.0, 1.5, 0.0]), (-0.5, [0.0, 1.0, 0.0]));
        assert_eq!(shape(1.0, [1.0, 1.0, 1.0]).distance([4.0, 5.0, 0.0]).0, 5.0);
        assert_eq!(shape(2.0, [0.5, 2.0, 0.0]).distance([0.3, 2.0, 0.0]).0, 0.3 - 0.5);
    }

    #[test]
    fn the_node_loses_exactly_the_impulse_the_body_receives_and_stops_driving_in() {
        let body = shape(1.0, [1.0, 1.0, 1.0]);
        let position = [0.3, -0.9, 0.2];
        let velocity = [0.7, 1.0, -0.4];
        let mass = 3.0;
        let (next, impulse) = body.contact(position, velocity, mass, 0.0, &[]).unwrap();
        let surface = add(body.velocity, cross(body.spin, position));
        // Normal -y: the relative normal speed leaves at zero, never into the body.
        assert!((next[1] - surface[1]).abs() < 1e-15);
        for i in 0..3 {
            assert_eq!(mass * (velocity[i] - next[i]), impulse[i]);
        }
        // A node leaving the surface is untouched.
        assert!(body.contact(position, [0.0, -5.0, 0.0], mass, 0.0, &[]).is_none());
        assert!(body.contact([0.0, -1.2, 0.0], velocity, mass, 0.0, &[]).is_none());
    }

    #[test]
    fn a_node_by_a_box_edge_is_held_by_both_faces() {
        let body = Shape {
            velocity: ZERO,
            spin: ZERO,
            friction: 0.0,
            ..shape(1.0, [0.5, 0.5, 1.0])
        };
        // A node 0.1 inside the bottom and the side face, pushing up and out: neither face lets it through.
        let (next, _) = body.contact([0.4, -0.4, 0.0], [0.3, 1.0, 0.0], 1.0, 0.1, &[]).unwrap();
        assert_eq!(next, [0.3, 0.0, 0.0]);
        let (next, _) = body.contact([-0.4, -0.4, 0.0], [0.3, 1.0, 0.0], 1.0, 0.1, &[]).unwrap();
        assert_eq!(next, ZERO);
    }

    #[test]
    fn the_hold_falls_smoothly_over_a_spacing_outside_the_face_and_round_the_edge() {
        // KB-EARTH01-FOOTING: only nodes inside a body were held, so the grid's boundary sat on the next node row
        // inside it and a footing's bearing jumped with where its face and edges fell on the grid.
        let body = Shape {
            velocity: [0.0, -1.0, 0.0],
            spin: ZERO,
            friction: 0.0,
            ..shape(1.0, [0.5, 0.5, 1.0])
        };
        let skin = 0.1;
        let rising = [0.0, 1.0, 0.0];
        // A node a quarter spacing under the bottom face, rising into it, is held by three quarters of the approach.
        let (next, impulse) = body.contact([0.0, -0.525, 0.0], rising, 2.0, skin, &[]).unwrap();
        assert!((next[1] - (1.0 - 0.75 * 2.0)).abs() < 1e-12, "{next:?}");
        assert!((impulse[1] - 2.0 * (rising[1] - next[1])).abs() < 1e-12);
        // A spacing out, or leaving the face, it is free.
        assert!(body.contact([0.0, -0.61, 0.0], rising, 2.0, skin, &[]).is_none());
        assert!(body.contact([0.0, -0.525, 0.0], [0.0, -3.0, 0.0], 2.0, skin, &[]).is_none());
        // The held share and its direction turn smoothly round the edge: just under the bottom face beside the
        // corner, the node is held along the side normal as the node just beside the side face is.
        let below = body.contact([0.55, -0.5 - 1e-9, 0.0], [-1.0, 1.0, 0.0], 1.0, skin, &[]).unwrap().0;
        let beside = body.contact([0.55, -0.5 + 1e-9, 0.0], [-1.0, 1.0, 0.0], 1.0, skin, &[]).unwrap().0;
        for i in 0..3 {
            assert!((below[i] - beside[i]).abs() < 1e-6, "{below:?} {beside:?}");
        }
        // Inside, a face the node lies a quarter spacing deeper below than the nearest one holds it by three quarters.
        let (next, _) = body.contact([0.475, -0.45, 0.0], [-1.0, 1.0, 0.0], 1.0, skin, &[]).unwrap();
        assert!((next[0] - 0.0).abs() < 1e-12 && (next[1] - (1.0 - 0.75 * 2.0)).abs() < 1e-12, "{next:?}");
    }

    fn box_faces(half: V) -> [Face; 6] {
        core::array::from_fn(|k| {
            let mut normal = ZERO;
            normal[k / 2] = if k % 2 == 0 { 1.0 } else { -1.0 };
            Face { normal, offset: half[k / 2] }
        })
    }

    #[test]
    fn a_hull_of_a_box_projects_every_node_as_the_box_does() {
        let half = [0.5, 0.3, 0.8];
        let faces = box_faces(half);
        let cube = shape(1.0, half);
        let radius = sqrt(dot(half, half)) * 1.001;
        let hull = Shape { kind: 3.0, half: [0.0, 6.0, radius], ..cube };
        let mut checked = 0;
        for i in 0..23 {
            for j in 0..19 {
                for k in 0..17 {
                    let p = [-0.6 + 0.053 * i as f64, -0.4 + 0.047 * j as f64, -0.9 + 0.11 * k as f64];
                    let v = [0.3 - 0.07 * j as f64, 1.0 - 0.1 * i as f64, -0.4 + 0.05 * k as f64];
                    let a = cube.contact(p, v, 2.0, 0.1, &[]);
                    let b = hull.contact(p, v, 2.0, 0.1, &faces);
                    assert_eq!(a.map(|(v, i)| (v, i)), b.map(|(v, i)| (v, i)), "at {p:?}");
                    checked += a.is_some() as usize;
                }
            }
        }
        assert!(checked > 500, "{checked} nodes touched");
    }
}
