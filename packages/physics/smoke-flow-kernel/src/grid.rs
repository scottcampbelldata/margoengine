use super::{at, at_mut};

pub(super) type Cell = [usize; 3];

struct Divider {
    x: usize,
    low: [usize; 2],
    high: [usize; 2],
    open: bool,
}

impl Divider {
    fn pass(&self, x: usize, y: usize, z: usize) -> bool {
        x != self.x
            || (self.open
                && y >= self.low[0]
                && y < self.high[0]
                && z >= self.low[1]
                && z < self.high[1])
    }
}

pub(super) struct Grid {
    pub(super) shape: Cell,
    pub(super) cells: usize,
    pub(super) face_sizes: [usize; 3],
    pub(super) spacing: f64,
    divider: Option<Divider>,
}

pub(super) fn offset(mut cell: Cell, axis: usize, higher: bool) -> Cell {
    let coordinate = at_mut(&mut cell, axis);
    if higher {
        *coordinate += 1;
    } else {
        *coordinate -= 1;
    }
    cell
}

fn index([x, y, z]: Cell, [nx, ny, _]: Cell) -> usize {
    x + nx * (y + ny * z)
}

pub(super) fn each([nx, ny, nz]: Cell, mut work: impl FnMut(Cell, usize)) {
    let mut i = 0;
    for z in 0..nz {
        for y in 0..ny {
            for x in 0..nx {
                work([x, y, z], i);
                i += 1;
            }
        }
    }
}

fn cell_count([x, y, z]: Cell) -> Option<usize> {
    x.checked_mul(y)?.checked_mul(z)
}

fn word(value: f64) -> Option<usize> {
    let integer = value as usize;
    (integer as f64 == value && integer < usize::MAX).then_some(integer)
}

impl Grid {
    pub(super) fn new(config: &[f64; 13], door_open: bool) -> Option<Self> {
        let shape = [word(config[0])?, word(config[1])?, word(config[2])?];
        let [nx, ny, nz] = shape;
        let cells = cell_count(shape)?;
        let spacing = config[3];
        if cells == 0 || !spacing.is_finite() || spacing <= 0.0 {
            return None;
        }
        let face_sizes = [
            cell_count([nx.checked_add(1)?, ny, nz])?,
            cell_count([nx, ny.checked_add(1)?, nz])?,
            cell_count([nx, ny, nz.checked_add(1)?])?,
        ];
        let door = word(config[8])?;
        let divider = if door == 0 {
            None
        } else {
            let [y0, y1, z0, z1] = [
                word(config[9])?,
                word(config[10])?,
                word(config[11])?,
                word(config[12])?,
            ];
            if door >= nx || y0 >= y1 || y1 > ny || z0 >= z1 || z1 > nz {
                return None;
            }
            Some(Divider {
                x: door,
                low: [y0, z0],
                high: [y1, z1],
                open: door_open,
            })
        };
        Some(Self {
            shape,
            cells,
            face_sizes,
            spacing,
            divider,
        })
    }

    pub(super) fn face_shape(&self, axis: usize) -> Cell {
        offset(self.shape, axis, true)
    }

    pub(super) fn face_index(&self, axis: usize, face: Cell) -> usize {
        index(face, self.face_shape(axis))
    }

    pub(super) fn cell_index(&self, cell: Cell) -> usize {
        index(cell, self.shape)
    }

    pub(super) fn face_open(&self, axis: usize, face: Cell) -> bool {
        let i = *at(&face, axis);
        i > 0 && i < *at(&self.shape, axis) && (axis != 0 || self.cross_x(face))
    }

    fn cross_x(&self, [x, y, z]: Cell) -> bool {
        self.divider.as_ref().is_none_or(|door| door.pass(x, y, z))
    }

    pub(super) fn neighbors(&self, [x, y, z]: Cell, index: usize, mut add: impl FnMut(usize)) {
        let [nx, ny, nz] = self.shape;
        if x > 0 && self.cross_x([x, y, z]) {
            add(index - 1);
        }
        if x + 1 < nx && self.cross_x([x + 1, y, z]) {
            add(index + 1);
        }
        if y > 0 {
            add(index - nx);
        }
        if y + 1 < ny {
            add(index + nx);
        }
        if z > 0 {
            add(index - nx * ny);
        }
        if z + 1 < nz {
            add(index + nx * ny);
        }
    }

    pub(super) fn split(&self) -> Option<usize> {
        self.divider
            .as_ref()
            .filter(|door| !door.open)
            .map(|door| door.x)
    }

    pub(super) fn velocity_at(&self, velocity: [&[f64]; 3], axis: usize, face: Cell) -> f64 {
        if self.face_open(axis, face) {
            *at(at(&velocity, axis), self.face_index(axis, face))
        } else {
            0.0
        }
    }

    pub(super) fn velocity_donor(
        &self,
        velocity: [&[f64]; 3],
        component: usize,
        face: Cell,
        axis: usize,
        higher: bool,
        center: f64,
    ) -> f64 {
        let i = *at(&face, axis);
        let bound = *at(&self.face_shape(component), axis);
        if (higher && i + 1 == bound) || (!higher && i == 0) {
            return center;
        }
        let donor = offset(face, axis, higher);
        if axis == 0 && component != 0 {
            let crossing = if higher { donor } else { face };
            // The tangential MAC face borders two cells. Mirror its tangential
            // component if neither cell meets the aperture at this crossing.
            if !self.cross_x(crossing) && !self.cross_x(offset(crossing, component, false)) {
                return center;
            }
        }
        self.velocity_at(velocity, component, donor)
    }

    pub(super) fn door_flux(&self, x_velocity: &[f64]) -> [f64; 2] {
        let Some(door) = self.divider.as_ref().filter(|door| door.open) else {
            return [0.0; 2];
        };
        let mut positive = 0.0;
        let mut negative = 0.0;
        for z in door.low[1]..door.high[1] {
            for y in door.low[0]..door.high[0] {
                let u = *at(x_velocity, self.face_index(0, [door.x, y, z]));
                positive += u.max(0.0);
                negative += (-u).max(0.0);
            }
        }
        let area = self.spacing * self.spacing;
        [positive * area, negative * area]
    }
}
