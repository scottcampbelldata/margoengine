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
    /// Box half extents; sphere radius in [0]; capsule radius in [0] and half length along local y in [1].
    pub(crate) half: V,
    /// 0 sphere, 1 box, 2 capsule.
    pub(crate) kind: f64,
    /// The body's centre of mass in the solver cell, the torque reference.
    pub(crate) pivot: V,
    /// Linear velocity of the centre of mass and angular velocity, world axes.
    pub(crate) velocity: V,
    pub(crate) spin: V,
    /// Coulomb friction between clay and body.
    pub(crate) friction: f64,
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

    /// Projects a node's velocity off the body; returns the new velocity and the impulse given to the body. Inside a
    /// box, every face within `skin` of the nearest one constrains the node, so a node by an edge or a corner cannot
    /// slip past the face it is pushing on along the other one.
    pub(crate) fn contact(&self, position: V, velocity: V, mass: f64, skin: f64) -> Option<(V, V)> {
        let offset = sub(position, self.centre);
        let local: V = core::array::from_fn(|i| dot(self.axes[i], offset));
        let (distance, normal) = self.distance(local);
        if distance.is_nan() || distance > 0.0 {
            return None;
        }
        let arm = sub(position, self.pivot);
        let surface = add(self.velocity, cross(self.spin, arm));
        let mut relative = sub(velocity, surface);
        let mut touched = false;
        for axis in 0..3 {
            let local_normal = if self.kind == 1.0 {
                let gap = local[axis].abs() - self.half[axis];
                if gap < distance - skin {
                    continue;
                }
                let mut n = ZERO;
                n[axis] = if local[axis] < 0.0 { -1.0 } else { 1.0 };
                n
            } else if axis == 0 {
                normal
            } else {
                break;
            };
            let normal = apply(self.axes, local_normal);
            let normal_speed = dot(relative, normal);
            if normal_speed.is_nan() || normal_speed >= 0.0 {
                continue;
            }
            let tangent = sub(relative, scale(normal, normal_speed));
            let speed = length(tangent);
            let retain = if speed > 0.0 {
                (1.0 + self.friction * normal_speed / speed).max(0.0)
            } else {
                0.0
            };
            relative = scale(tangent, retain);
            touched = true;
        }
        if !touched {
            return None;
        }
        let next = add(surface, relative);
        Some((next, scale(sub(velocity, next), mass)))
    }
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
        let (next, impulse) = body.contact(position, velocity, mass, 0.0).unwrap();
        let surface = add(body.velocity, cross(body.spin, position));
        // Normal -y: the relative normal speed leaves at zero, never into the body.
        assert!((next[1] - surface[1]).abs() < 1e-15);
        for i in 0..3 {
            assert_eq!(mass * (velocity[i] - next[i]), impulse[i]);
        }
        // A node leaving the surface is untouched.
        assert!(body.contact(position, [0.0, -5.0, 0.0], mass, 0.0).is_none());
        assert!(body.contact([0.0, -1.2, 0.0], velocity, mass, 0.0).is_none());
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
        let (next, _) = body.contact([0.4, -0.4, 0.0], [0.3, 1.0, 0.0], 1.0, 0.1).unwrap();
        assert_eq!(next, [0.3, 0.0, 0.0]);
        let (next, _) = body.contact([-0.4, -0.4, 0.0], [0.3, 1.0, 0.0], 1.0, 0.1).unwrap();
        assert_eq!(next, ZERO);
    }
}
