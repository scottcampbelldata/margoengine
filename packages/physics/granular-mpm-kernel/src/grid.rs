use super::tensor::{V, ZERO, add, finite_vector, floor, sub};
use super::{at, at_mut};

/// A deposit that would fill the sparse page past half: the caller grows the page and scatters again.
pub(crate) const GROW: i32 = -5;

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

/// The x index of a point's first stencil node.
pub(crate) fn base(position: f64, spacing: f64) -> i32 {
    Axis::at(position, spacing).base
}

/// The power-of-two length of each of `parts` slabs of a page of `slots`: a threaded step gives each thread one slab,
/// holding the nodes whose x index it owns, so no two threads ever probe the same slots.
pub(crate) fn part_len(slots: usize, parts: usize) -> usize {
    let mut length = 1;
    while length * 2 * parts <= slots {
        length *= 2;
    }
    length
}

/// The slab owning x index `x`: the number of interior bounds at or below it.
pub(crate) fn owner(bounds: &[i32], x: i32) -> usize {
    bounds.iter().filter(|&&bound| bound <= x).count()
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
    base: usize,
    active: &mut [u32],
    count: &mut usize,
    coord: [i32; 3],
    mass: f64,
    momentum: V,
) -> i32 {
    if !mass.is_finite() || !finite_vector(momentum) {
        return super::NONFINITE;
    }
    if mass == 0.0 {
        return if momentum == ZERO { 0 } else { super::NONFINITE };
    }
    let index = slot(nodes, coord);
    let capacity = nodes.len();
    let node = at_mut(nodes, index);
    let empty = node.mass == 0.0;
    // Probing needs a free slot, and stays short at half load, so the page grows before it passes half.
    if empty && 2 * (*count + 1) > capacity {
        return GROW;
    }
    let next_mass = node.mass + mass;
    let next_momentum = add(if empty { ZERO } else { node.momentum }, momentum);
    if !next_mass.is_finite() || !finite_vector(next_momentum) {
        return super::NONFINITE;
    }
    if empty {
        *at_mut(active, *count) = (base + index) as u32;
        *count += 1;
        node.coord = coord;
    }
    node.mass = next_mass;
    node.momentum = next_momentum;
    0
}

pub(crate) fn clear(nodes: &mut [Node], active: &[u32]) {
    for &index in active {
        at_mut(nodes, index as usize).mass = 0.0;
    }
}

pub(crate) fn gather(nodes: &[Node], bounds: &[i32], coord: [i32; 3]) -> V {
    let length = part_len(nodes.len(), bounds.len() + 1);
    let start = owner(bounds, coord[0]) * length;
    let part = nodes.get(start..start + length).unwrap_or_else(|| super::unreachable());
    let node = at(part, slot(part, coord));
    if node.mass > 0.0 { node.momentum } else { ZERO }
}

/// Adds a point's volume-average shares to an occupied node of `nodes` (a page, or a slab of one): the weighted
/// Jacobian to `momentum[0]` and the weighted volume to `momentum[1]`. A node the point's mass never reached (a zero
/// weight) is skipped.
pub(crate) fn add_volume(nodes: &mut [Node], coord: [i32; 3], moment: f64, volume: f64) -> i32 {
    if !moment.is_finite() || !volume.is_finite() {
        return super::NONFINITE;
    }
    let index = slot(nodes, coord);
    let node = at_mut(nodes, index);
    if node.mass > 0.0 {
        node.momentum[0] += moment;
        node.momentum[1] += volume;
    }
    0
}

/// Puts a slab's occupied nodes in coordinate order (x, then y, then z). Slabs own rising x ranges, so the slabs'
/// lists one after another are the whole page in coordinate order, whatever the thread count.
fn swap(items: &mut [u32], a: usize, b: usize) {
    let first = *at(items, a);
    *at_mut(items, a) = *at(items, b);
    *at_mut(items, b) = first;
}

/// Heapsort (Williams 1964) by coordinate: in place, with no tables, so the module keeps an empty data section.
pub(crate) fn sort(nodes: &[Node], start: usize, active: &mut [u32]) {
    let key = |index: u32| at(nodes, index as usize - start).coord;
    let sift = |active: &mut [u32], mut root: usize, end: usize| loop {
        let mut child = 2 * root + 1;
        if child >= end {
            break;
        }
        if child + 1 < end && key(*at(active, child + 1)) > key(*at(active, child)) {
            child += 1;
        }
        if key(*at(active, root)) >= key(*at(active, child)) {
            break;
        }
        swap(active, root, child);
        root = child;
    };
    let count = active.len();
    for root in (0..count / 2).rev() {
        sift(active, root, count);
    }
    for end in (1..count).rev() {
        swap(active, 0, end);
        sift(active, 0, end);
    }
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
                    assert_eq!(
                        deposit(&mut mixed, 0, &mut active, &mut used, coord, weight, ZERO),
                        0
                    );
                    assert_eq!(active[used - 1] as usize, new_slot);
                },
            );
        }
        assert_eq!(used, count * 27);
        assert!(old_work >= 27 * count * (count + 1) / 2);
        assert!(new_work <= 3 * used);
        println!("{used} nodes, {old_work} legacy probes and {new_work} mixed probes");
    }

    #[test]
    fn a_page_asks_to_grow_before_it_passes_half_load() {
        let mut nodes = vec![Node::EMPTY; 8];
        let mut active = [0; 8];
        let mut used = 0;
        for x in 0..4 {
            assert_eq!(deposit(&mut nodes, 0, &mut active, &mut used, [x, 0, 0], 1.0, ZERO), 0);
        }
        // A fifth node would leave three free slots of eight; a known node still sums.
        assert_eq!(deposit(&mut nodes, 0, &mut active, &mut used, [9, 0, 0], 1.0, ZERO), GROW);
        assert_eq!(deposit(&mut nodes, 0, &mut active, &mut used, [2, 0, 0], 1.0, ZERO), 0);
        assert_eq!(used, 4);
    }

    #[test]
    fn the_sort_puts_occupied_nodes_in_coordinate_order() {
        let mut nodes = vec![Node::EMPTY; 64];
        let mut active = [0; 32];
        let mut used = 0;
        for coord in [[3, 1, 0], [-2, 5, 1], [3, 0, 9], [0, 0, 0], [-2, 5, 0], [7, -1, 2]] {
            assert_eq!(deposit(&mut nodes, 0, &mut active, &mut used, coord, 1.0, ZERO), 0);
        }
        sort(&nodes, 0, &mut active[..used]);
        let order: Vec<_> = active[..used].iter().map(|&i| nodes[i as usize].coord).collect();
        assert_eq!(order, [[-2, 5, 0], [-2, 5, 1], [0, 0, 0], [3, 0, 9], [3, 1, 0], [7, -1, 2]]);
    }
}
