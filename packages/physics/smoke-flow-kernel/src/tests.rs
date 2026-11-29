use super::{CFL, Grid, INVALID, smoke_flow_step};

struct Chamber {
    config: [f64; 13],
    current: Vec<f64>,
    trial: Vec<f64>,
    source: Vec<f64>,
    scratch: Vec<f64>,
    work: [f64; 6],
    cells: usize,
}

impl Chamber {
    fn new(config: [f64; 13]) -> Self {
        let Grid {
            cells, face_sizes, ..
        } = Grid::new(&config, false).unwrap();
        let words = 2 * cells + face_sizes.iter().sum::<usize>();
        Self {
            config,
            current: vec![0.0; words],
            trial: vec![0.0; words],
            source: vec![0.0; 2 * cells],
            scratch: vec![0.0; 4 * cells],
            work: [0.0; 6],
            cells,
        }
    }

    fn step(&mut self, dt: f64, door_open: bool, source_scale: f64) -> i32 {
        let before = self.current.clone();
        let status = unsafe {
            smoke_flow_step(
                self.current.as_ptr(),
                self.trial.as_mut_ptr(),
                &self.config,
                self.source.as_ptr(),
                self.scratch.as_mut_ptr(),
                &mut self.work,
                dt,
                i32::from(door_open),
                source_scale,
            )
        };
        assert_eq!(self.current, before, "native writes only its trial page");
        if status == 0 {
            self.current.swap_with_slice(&mut self.trial);
        }
        status
    }

    fn inventory(&self, field: usize, left_only: bool) -> f64 {
        let nx = self.config[0] as usize;
        let split = self.config[8] as usize;
        self.current[field * self.cells..(field + 1) * self.cells]
            .iter()
            .enumerate()
            .filter(|&(i, _)| !left_only || i % nx < split)
            .map(|(_, &value)| value)
            .sum()
    }
}

#[test]
fn heat_drives_conservative_two_way_exchange_and_the_closed_divider_seals() {
    let mut box_flow = Chamber::new([
        8.0, 8.0, 2.0, 0.25, 300.0, 0.0, -9.81, 0.0, 4.0, 1.0, 7.0, 0.0, 2.0,
    ]);
    for i in 0..box_flow.cells {
        if i % 8 < 4 {
            box_flow.current[i] = 1.0;
            box_flow.current[box_flow.cells + i] = 20.0;
        }
    }
    let density = box_flow.inventory(0, false);
    let heat = box_flow.inventory(1, false);
    let dt = 1.0 / 120.0;
    for _ in 0..48 {
        assert_eq!(box_flow.step(dt, true, 0.0), 0);
        let [iterations, before, after, cfl, upward, return_flow] = box_flow.work;
        assert!(iterations > 0.0 && iterations <= box_flow.cells as f64);
        assert!(after <= 1e-8 * before.max(1.0));
        assert!(cfl <= 1.0);
        assert!(upward > 0.0 && return_flow > 0.0);
        // Summed divergence of one chamber reduces to its signed doorway flux.
        assert!((upward - return_flow).abs() <= 1e-8 * before.max(1.0) * 64.0 * 0.25_f64.powi(3));
    }
    assert!(box_flow.inventory(0, true) < density);
    assert!((box_flow.inventory(0, false) - density).abs() < 1e-11);
    assert!((box_flow.inventory(1, false) - heat).abs() < 1e-10);
    let left_density = box_flow.inventory(0, true);
    let left_heat = box_flow.inventory(1, true);
    for _ in 0..8 {
        assert_eq!(box_flow.step(dt, false, 0.0), 0);
        assert_eq!(&box_flow.work[4..], &[0.0; 2]);
        assert!((box_flow.inventory(0, true) - left_density).abs() < 1e-12);
        assert!((box_flow.inventory(1, true) - left_heat).abs() < 1e-11);
    }
}

#[test]
fn fractional_source_and_single_face_projection_work_on_a_true_thin_grid() {
    let mut box_flow = Chamber::new([
        2.0, 1.0, 1.0, 1.0, 300.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0,
    ]);
    box_flow.current[2 * box_flow.cells + 1] = 0.5;
    box_flow.source[0] = 4.0;
    box_flow.source[2] = -12.0;
    assert_eq!(box_flow.step(0.25, true, 0.5), 0);
    assert_eq!(
        &box_flow.current[..7],
        &[0.5, 0.0, -1.5, 0.0, 0.0, 0.0, 0.0]
    );
    assert_eq!(box_flow.work, [1.0, 0.4375, 0.0, 0.125, 0.0, 0.0]);
}

#[test]
fn one_closed_box_with_uniform_heat_remains_hydrostatic() {
    let mut box_flow = Chamber::new([
        2.0, 6.0, 1.0, 0.2, 250.0, 0.0, -10.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    ]);
    box_flow.current[..box_flow.cells].fill(1.0);
    box_flow.current[box_flow.cells..2 * box_flow.cells].fill(25.0);
    assert_eq!(box_flow.step(0.05, false, 0.0), 0);
    assert!((box_flow.work[1] - 0.25).abs() < 1e-15);
    assert!(
        box_flow.current[2 * box_flow.cells..]
            .iter()
            .all(|v| v.abs() <= 1e-15)
    );
    assert_eq!(box_flow.inventory(0, false), box_flow.cells as f64);
    assert_eq!(box_flow.inventory(1, false), box_flow.cells as f64 * 25.0);
}

#[test]
fn unstable_trial_and_invalid_source_refuse_before_commit() {
    let mut box_flow = Chamber::new([
        2.0, 1.0, 1.0, 0.25, 300.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    ]);
    box_flow.current[2 * box_flow.cells + 1] = 8.0;
    assert_eq!(box_flow.step(0.5, false, 0.0), CFL);
    assert_eq!(box_flow.work[3], 16.0);
    box_flow.current.fill(0.0);
    box_flow.source[0] = -1.0;
    assert_eq!(box_flow.step(0.01, false, 1.0), INVALID);
    assert_eq!(box_flow.step(0.01, false, 0.0), 0);
}
