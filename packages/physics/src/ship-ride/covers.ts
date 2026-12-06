// A ridden ship's steel hatch covers (`ShipRide` `hatchCovers`): each cover's steel on its own rig, stepped in lockstep
// with the ride, and its broken flag published as a girder-seam row, so the hull solver opens the opening it closes
// (`girderJoint`, its row) the step the cover gives way.
import { Physics } from '../physics.js';
import { PhysicsWorld } from '../world/world.js';
import { RigidSolver } from '../world/solvers/rigid.js';
import { HatchCoverSolver, type HatchCoverPlacement, type HatchCoverState } from '../structure/hatch-cover.js';
import { GIRDER_SEAM_BROKEN_WORD, GIRDER_SEAM_LAYOUT, GIRDER_SEAM_QUANTITY, GIRDER_SEAM_WORDS } from '../crush/port.js';
import type { FieldDescriptor, Port, Region, Solver, SolverDescription, SolverHost, StepContext } from '../world/solver.js';

const F64 = 8;

/**
 * The ride's hatch covers as a solver of the ride's world. The covers' elements are rigid bodies, and one world holds one
 * rigid solver (its `bodies` field has one writer), so they live in a world of their own (their own Physics, 32 substeps,
 * the ride's gravity) that this solver steps by each of the ride's steps. It writes `field`, the covers' rows in the
 * girder-seam layout, for the hull solver to read as its `girderSeams`.
 */
export class RideCoverSolver implements Solver<Record<string, never>> {
  readonly field: FieldDescriptor;
  private readonly covers: HatchCoverSolver;
  private readonly world: PhysicsWorld;
  private host?: SolverHost;
  private rows?: Region;
  /** The seconds it has run (f64), and its rig's world as a snapshot, as `stateRegions` last took it (u8). */
  private clock?: Region;
  private saved?: Region;
  /** The seconds the rig stands at, to tell a restored world (whose clock went back) from one going on. */
  private ran = 0;

  constructor(
    readonly id: string,
    gravity: readonly [number, number, number],
    placements: readonly HatchCoverPlacement[],
  ) {
    this.field = {
      name: `${id}:seams`,
      kind: 'surfaceSampleSet',
      quantity: GIRDER_SEAM_QUANTITY,
      unit: 'm, 1, 1, m, 1, 1',
      centring: 'particle',
    };
    const physics = new Physics(null, { gravity: [...gravity], fixedTimestep: 1 / 60, substeps: 32 });
    this.covers = new HatchCoverSolver(`${id}:steel`);
    this.world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
      .add(this.covers, { physics, covers: placements })
      .add(new RigidSolver(), { physics });
  }

  describe(): SolverDescription {
    return { id: this.id, fields: [{ field: this.field, access: 'write' }], rate: 0, stableRate: () => 0 };
  }

  init(host: SolverHost): void {
    this.host = host;
    this.rows = host.allocate(this.field.name, this.covers.covers.length * GIRDER_SEAM_WORDS * F64, 'f64', GIRDER_SEAM_LAYOUT);
    this.clock = host.allocate(`${this.id}:clock`, F64, 'f64', 1);
    const bytes = this.world.takeSnapshot().bytes;
    this.saved = host.allocate(`${this.id}:rig`, bytes.length, 'u8', 1);
    this.keep(bytes);
  }

  /** The rig's snapshot into its region (its length never changes: the rig's solvers and fields are fixed). */
  private keep(bytes: Uint8Array): void {
    if (bytes.length !== this.saved!.byteLength) throw new RangeError("The hatch covers' rig changed its state size.");
    new Uint8Array(this.host!.memory.buffer, this.saved!.byteOffset, bytes.length).set(bytes);
  }

  /** After a restore (the clock is not the rig's), puts the rig back as the restored regions hold it. */
  private sync(): Float64Array {
    const clock = new Float64Array(this.host!.memory.buffer, this.clock!.byteOffset, 1);
    if (clock[0] !== this.ran) {
      this.world.restoreSnapshot(new Uint8Array(this.host!.memory.buffer, this.saved!.byteOffset, this.saved!.byteLength).slice());
      this.ran = clock[0]!;
    }
    return clock;
  }

  step(_context: StepContext, dt: number): void {
    const clock = this.sync();
    // The rig runs at 60 Hz whatever the world's rate: to the last of its steps at or before the world's time.
    this.ran += dt;
    clock[0] = this.ran;
    this.world.advance(Math.floor(this.ran * 60 + 1e-6));
    const w = new Float64Array(this.host!.memory.buffer, this.rows!.byteOffset, this.covers.covers.length * GIRDER_SEAM_WORDS);
    this.covers.covers.forEach((_, n) => {
      const s = this.covers.read(n),
        at = n * GIRDER_SEAM_WORDS;
      w[at] = s.sag;
      w[at + 1] = s.utilisation;
      w[at + 2] = s.hinges;
      w[at + 3] = s.slide;
      w[at + 4] = ['intact', 'torn', 'dislodged', 'sunk', 'lifted'].indexOf(s.mode);
      w[at + GIRDER_SEAM_BROKEN_WORD] = s.broken ? 1 : 0;
    });
  }

  /** Cover `n` as it stands. */
  read(n: number): HatchCoverState {
    return this.covers.read(n);
  }

  exportPorts(tick: number): readonly Port[] {
    return this.rows ? [{ field: this.field.name, region: this.rows, tick, cell: [0, 0, 0] }] : [];
  }

  importPorts(): void {}

  /**
   * Its rows, its clock and its rig's state. The rig's snapshot (2.4 MB of kernel columns) is taken here, when the world
   * asks for its state (a snapshot or a hash), never on a step, and put back on the first step after a restore.
   */
  stateRegions(): readonly Region[] {
    if (!this.rows) return [];
    this.sync();
    this.keep(this.world.takeSnapshot().bytes);
    return [this.rows, this.clock!, this.saved!];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
