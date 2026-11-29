use super::tensor::{V, ZERO, add, finite_vector, floor, sub};
use super::{at, at_mut};

#[repr(C)]
#[cfg_attr(test, derive(Clone))]
pub(crate) struct Node {
    pub(crate) coord: [i32; 3],
    padding: i32,
    pub(crate) mass: f64,
    pub(crate) momentum: V,
}

#[cfg(test)]
impl Node {
    pub(crate) const EMPTY: Self = Self {
        coord: [0; 3],
        padding: 0,
        mass: 0.0,
        momentum: ZERO,
    };
}

#[derive(Clone, Copy)]
struct Axis {
    base: i32,
    weights: V,
}

impl Axis {
    fn at(position: f64, spacing: f64) -> Self {
        let x = position / spacing;
        let base = floor(x - 0.5);
        let f = x - base;
        let end = 1.5 - f;
        let middle = f - 1.0;
        let start = f - 0.5;
        Self {
            base: base as i32,
            weights: [0.5 * end * end, 0.75 - middle * middle, 0.5 * start * start],
        }
    }
}

pub(crate) fn stencil(position: V, spacing: f64, mut run: impl FnMut([i32; 3], f64, V)) {
    let [x, y, z] = position.map(|axis| Axis::at(axis, spacing));
    for k in 0..3 {
        for j in 0..3 {
            for i in 0..3 {
                let weight = x.weights[i] * y.weights[j] * z.weights[k];
                if weight > 0.0 {
                    let index = [x.base + i as i32, y.base + j as i32, z.base + k as i32];
                    let offset = sub(index.map(|axis| axis as f64 * spacing), position);
                    run(index, weight, offset);
                }
            }
        }
    }
}

fn coordinate_hash(coord: [i32; 3]) -> u32 {
    let [x, y, z] = coord.map(|v| v as u32);
    x.wrapping_mul(73856093) ^ y.wrapping_mul(19349663) ^ z.wrapping_mul(83492791)
}

fn home(coord: [i32; 3], mask: usize) -> usize {
    // Mix high lattice bits into the masked low bits before linear probing.
    let mut hash = coordinate_hash(coord);
    hash = (hash ^ (hash >> 16)).wrapping_mul(0x85ebca6b);
    hash = (hash ^ (hash >> 13)).wrapping_mul(0xc2b2ae35);
    ((hash ^ (hash >> 16)) as usize) & mask
}

fn probe(nodes: &[Node], coord: [i32; 3], mut index: usize) -> usize {
    let mask = nodes.len() - 1;
    loop {
        let node = at(nodes, index);
        if node.mass == 0.0 || node.coord == coord {
            return index;
        }
        index = (index + 1) & mask;
    }
}

// A power-of-two sparse page has at least twice the worst-case number of occupied nodes.
pub(crate) fn slot(nodes: &[Node], coord: [i32; 3]) -> usize {
    probe(nodes, coord, home(coord, nodes.len() - 1))
}

pub(crate) fn deposit(
    nodes: &mut [Node],
    active: &mut [u32],
    count: &mut usize,
    coord: [i32; 3],
    mass: f64,
    momentum: V,
) -> bool {
    if !mass.is_finite() || !finite_vector(momentum) {
        return false;
    }
    if mass == 0.0 {
        return momentum == ZERO;
    }
    let index = slot(nodes, coord);
    let node = at_mut(nodes, index);
    let empty = node.mass == 0.0;
    let next_mass = node.mass + mass;
    let next_momentum = add(if empty { ZERO } else { node.momentum }, momentum);
    if !next_mass.is_finite() || !finite_vector(next_momentum) {
        return false;
    }
    if empty {
        *at_mut(active, *count) = index as u32;
        *count += 1;
        node.coord = coord;
    }
    node.mass = next_mass;
    node.momentum = next_momentum;
    true
}

pub(crate) fn clear(nodes: &mut [Node], active: &[u32]) {
    for &index in active {
        at_mut(nodes, index as usize).mass = 0.0;
    }
}

pub(crate) fn gather(nodes: &[Node], coord: [i32; 3]) -> V {
    let node = at(nodes, slot(nodes, coord));
    if node.mass > 0.0 { node.momentum } else { ZERO }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_lattice_stride_keeps_probe_work_bounded() {
        let count = 513;
        let capacity = 32_768;
        let mask = capacity - 1;
        let mut legacy = vec![Node::EMPTY; capacity];
        let mut mixed = vec![Node::EMPTY; capacity];
        let mut active = vec![0; count * 27];
        let mut used = 0;
        let (mut old_work, mut new_work) = (0, 0);
        for i in 0..count {
            stencil(
                [(i * capacity) as f64, 0.0, 0.0],
                1.0,
                |coord, weight, _| {
                    let old_home = coordinate_hash(coord) as usize & mask;
                    let old_slot = probe(&legacy, coord, old_home);
                    old_work += (old_slot.wrapping_sub(old_home) & mask) + 1;
                    assert_eq!(legacy[old_slot].mass, 0.0);
                    legacy[old_slot].mass = weight;
                    legacy[old_slot].coord = coord;

                    let new_home = home(coord, mask);
                    let new_slot = slot(&mixed, coord);
                    new_work += (new_slot.wrapping_sub(new_home) & mask) + 1;
                    assert!(deposit(
                        &mut mixed,
                        &mut active,
                        &mut used,
                        coord,
                        weight,
                        ZERO
                    ));
                    assert_eq!(active[used - 1] as usize, new_slot);
                },
            );
        }
        assert_eq!(used, count * 27);
        assert!(old_work >= 27 * count * (count + 1) / 2);
        assert!(new_work <= 3 * used);
        println!("{used} nodes, {old_work} legacy probes and {new_work} mixed probes");
    }
}
