import type { Kernel } from './kernel.js';
import { MargoError } from '@margoengine/math/errors';
import type { Body2D } from './body.js';
import type { Vec2D } from './shapes.js';

/** Motor of a revolute or prismatic joint. Give a target velocity, a target position, or both. */
export interface MotorOptions2D {
  /** Radians per second (revolute) or world units per second (prismatic). */
  targetVelocity?: number;
  /** How hard it chases the velocity. Default 1. */
  factor?: number;
  /** Radians (revolute) or world units (prismatic). */
  targetPosition?: number;
  stiffness?: number;
  damping?: number;
  maxForce?: number;
  /**
   * `'force'` (default): `stiffness` and `damping` are forces, per unit of error and of speed, so a heavy body follows the motor
   * slowly. `'acceleration'`: they are per unit of the joint's effective mass, so a light body and a heavy one follow it alike
   * (Rapier's default model).
   */
  model?: 'force' | 'acceleration';
}

/** Options for a joint between two bodies. Anchors are in each body's local space, world units. */
export type JointOptions2D = {
  anchorA?: Vec2D;
  anchorB?: Vec2D;
  /**
   * Break the joint when it holds body B by more than this force, N (default none: it never breaks). It goes once a step is
   * done, with a `jointbreak` event (Box2D's joint force threshold).
   */
  breakForce?: number;
  /** Break it when it holds body B by more than this torque, N m (default none). */
  breakTorque?: number;
  /** Let the two bodies collide with each other (default false). */
  collide?: boolean;
  /**
   * Accepted for code written for Rapier's multibody joints and ignored: every chain of joints solves exactly (block
   * elimination along the chain), so a long chain under a heavy end does not stretch. For joint-space control and inverse
   * kinematics use `Physics2D.addArticulation`.
   */
  multibody?: boolean;
} & (
  | { type: 'revolute'; limits?: readonly [number, number]; motor?: MotorOptions2D }
  | { type: 'prismatic'; axis: Vec2D; limits?: readonly [number, number]; motor?: MotorOptions2D }
  | {
      /**
       * Welds B to A. `linearHertz` and `angularHertz` (default 0, rigid) make the weld a spring on the point and on the
       * angle with damping ratios `linearDampingRatio` and `angularDampingRatio` (default 1): Box2D's soft weld, Planck's
       * `frequencyHz`, for a bending plank or a wobbly stack of parts.
       */
      type: 'fixed';
      angleA?: number;
      angleB?: number;
      linearHertz?: number;
      angularHertz?: number;
      linearDampingRatio?: number;
      angularDampingRatio?: number;
    }
  | {
      /**
       * Any mix of the three locks of a plane joint: `lockX` and `lockY` hold the anchors' offset along the first and the
       * second axis of body A's frame (both together pin a point, one alone is a pin-slot that slides along the other
       * axis), `lockAngle` holds the turn between the frames. `frameA` and `frameB` (radians, default 0) turn the frames;
       * the joint holds B's frame turned by `frameB` against A's turned by `frameA`.
       */
      type: 'generic';
      lockX?: boolean;
      lockY?: boolean;
      lockAngle?: boolean;
      frameA?: number;
      frameB?: number;
    }
  | {
      /** A pin-slot: the anchors slide along `axis` (in body A's frame) and the bodies turn freely. */
      type: 'slot';
      axis: Vec2D;
    }
  | { type: 'rope'; length: number }
  | { type: 'spring'; restLength: number; stiffness: number; damping?: number }
  | {
      /**
       * Pulls body B's anchor to `target` (world units, a point in the world) by a spring of `hertz` (default 5) and damping
       * ratio `damping` (default 0.7), its pull capped at `maxForce` N (default no cap): Box2D's and Planck's mouse joint,
       * Matter's mouse constraint, for dragging a body. Body A only holds the target (a fixed body); move it with
       * `joint.setTarget`. `anchorA` is ignored.
       */
      type: 'target';
      target: Vec2D;
      hertz?: number;
      damping?: number;
      maxForce?: number;
    }
  | {
      /**
       * Drives body B to sit `linearOffset` (world units, in A's frame, default [0, 0]) from A and turned `angularOffset`
       * (radians, default 0) from it, at most `maxForce` N and `maxTorque` N m, taking back `correctionFactor` (0 to 1,
       * default 0.3) of the error each substep: Box2D's and Planck.js's motor joint, to move a body by force (a platform, a
       * character's body). The anchors are not used.
       */
      type: 'motor';
      linearOffset?: Vec2D;
      angularOffset?: number;
      maxForce: number;
      maxTorque: number;
      correctionFactor?: number;
    }
  | {
      /**
       * Holds the relative speed at the anchors and the relative spin at zero, with at most `maxForce` N and `maxTorque` N m:
       * Box2D's and Planck.js's friction joint, a top-down game's ground friction (body A the ground).
       */
      type: 'friction';
      maxForce: number;
      maxTorque: number;
    }
  | {
      /**
       * A wheel on a suspension (Box2D's and Planck.js's wheel joint): B's anchor rides the line through A's anchor along
       * `axis` (A's frame), B turns freely, a spring of `hertz` (default 1; 0 for none) and damping ratio `damping` (default
       * 0.7) pulls it back along the line whatever the load, `limits` bound the travel (world units) and `motor` drives the
       * wheel's turn (radians).
       */
      type: 'wheel';
      axis: Vec2D;
      hertz?: number;
      damping?: number;
      limits?: readonly [number, number];
      motor?: MotorOptions2D;
    }
  | {
      /**
       * A rope over two pulleys fixed in the world (Box2D's and Planck.js's pulley joint): A's anchor hangs from
       * `groundA` and B's from `groundB` (world units), and A's strand plus `ratio` (default 1) times B's stays at
       * `length` (world units, default the two strands' lengths when the joint is made). A ratio of 2 is a block and
       * tackle: B moves half as far as A.
       */
      type: 'pulley';
      groundA: Vec2D;
      groundB: Vec2D;
      ratio?: number;
      length?: number;
    }
  | {
      /**
       * Box2D's distance joint: the anchors held `length` apart (world units, default their distance when the joint is
       * made), rigidly, or by a `spring` of `hertz` and damping ratio `damping` (default 0.7) on the line's own
       * effective mass (hertz 0 lets the length go free), kept within `limits` [min, max] (world units), with a `motor`
       * on the length (world units). A rope is a distance joint with a spring of 0 Hz and an upper limit.
       */
      type: 'distance';
      length?: number;
      spring?: { hertz: number; damping?: number };
      limits?: readonly [number, number];
      motor?: MotorOptions2D;
    }
  | {
      /**
       * Gears two joints together (Planck.js's gear joint): `jointA`'s coordinate plus `ratio` (default 1, below 0 to turn
       * the same way) times `jointB`'s stays as it was when the gear was made. Each is a revolute joint (its coordinate
       * the turn, radians, past any number of turns) or a prismatic joint (its travel, world units) from its carrier (its
       * body A, which may move: gears on a car's body) to this joint's body: `jointA` holds body A, `jointB` body B. Two
       * gears of radii rA and rB mesh at ratio rB / rA; a pinion of radius r on a rack at ratio 1 / r or -1 / r, the sign
       * setting which way the rack runs. Removing either joint removes the gear. The anchors are not used.
       */
      type: 'gear';
      jointA: Joint2D;
      jointB: Joint2D;
      ratio?: number;
    }
);

const finite = (value: number, what: string): number => {
  if (!Number.isFinite(value)) throw new RangeError(`${what} must be a finite number, got ${value}; fix the value.`);
  return value;
};

/** @internal Writes a joint's buffer words (kernel/src/api.rs, `joint_create`) and returns the unit of its limits. */
export function writeJoint(kernel: Kernel, o: JointOptions2D, k: number): number {
  const io = kernel.io(32);
  io.u.fill(0, 0, 32);
  const a = o.anchorA ?? [0, 0],
    b = o.anchorB ?? [0, 0];
  io.f.set(
    [
      finite(a[0], 'anchorA x') * k,
      finite(a[1], 'anchorA y') * k,
      finite(b[0], 'anchorB x') * k,
      finite(b[1], 'anchorB y') * k,
    ],
    1,
  );
  const limits = (o as { limits?: readonly [number, number] }).limits;
  const unit = o.type === 'prismatic' || o.type === 'distance' ? k : 1,
    // A wheel's limits run along its line (world units); its motor turns the wheel (radians).
    along = o.type === 'wheel' ? k : unit;
  if (limits) {
    io.u[5] = 1;
    io.f[6] = finite(limits[0], 'joint limit') * along;
    io.f[7] = finite(limits[1], 'joint limit') * along;
  }
  const motor = (o as { motor?: MotorOptions2D }).motor;
  if (motor) {
    writeMotor(io.f, io.u, 8, motor, unit);
    io.u[25] = motor.model === 'acceleration' ? 1 : 0;
  }
  switch (o.type) {
    case 'revolute':
      io.u[0] = 0;
      break;
    case 'prismatic':
      io.u[0] = 1;
      io.f[14] = finite(o.axis[0], 'axis x');
      io.f[15] = finite(o.axis[1], 'axis y');
      break;
    case 'fixed': {
      const [pa, pb] = [o.angleA ?? 0, o.angleB ?? 0];
      io.f.set([Math.cos(pa), Math.sin(pa), Math.cos(pb), Math.sin(pb)], 16);
      const soft = [
        finite(o.linearHertz ?? 0, 'linearHertz'),
        finite(o.linearDampingRatio ?? 1, 'linearDampingRatio'),
        finite(o.angularHertz ?? 0, 'angularHertz'),
        finite(o.angularDampingRatio ?? 1, 'angularDampingRatio'),
      ];
      if (soft.some((x) => x < 0)) throw new RangeError('A weld has hertz and damping ratios of 0 or more.');
      // A rigid weld is locked exactly; a soft one is solved as springs.
      io.u[0] = soft[0] > 0 || soft[2] > 0 ? 11 : 2;
      io.f.set(soft, 20);
      break;
    }
    case 'generic': {
      io.u[0] = 5;
      io.u[24] = (o.lockX ? 1 : 0) | (o.lockY ? 2 : 0) | (o.lockAngle ? 4 : 0);
      const [pa, pb] = [finite(o.frameA ?? 0, 'frameA'), finite(o.frameB ?? 0, 'frameB')];
      io.f.set([Math.cos(pa), Math.sin(pa), Math.cos(pb), Math.sin(pb)], 16);
      break;
    }
    case 'slot': {
      io.u[0] = 5;
      // Lock the offset across the slot: the second axis of a frame whose first axis is the slot's.
      io.u[24] = 2;
      const angle = Math.atan2(finite(o.axis[1], 'axis y'), finite(o.axis[0], 'axis x'));
      io.f.set([Math.cos(angle), Math.sin(angle), 1, 0], 16);
      break;
    }
    case 'rope':
      io.u[0] = 3;
      io.f[20] = finite(o.length, 'rope length') * k;
      break;
    case 'spring':
      io.u[0] = 4;
      io.f[20] = finite(o.restLength, 'spring restLength') * k;
      io.f[21] = finite(o.stiffness, 'spring stiffness');
      io.f[22] = finite(o.damping ?? 0, 'spring damping');
      break;
    case 'target': {
      io.u[0] = 6;
      const hertz = finite(o.hertz ?? 5, 'target hertz'),
        damping = finite(o.damping ?? 0.7, 'target damping'),
        most = o.maxForce ?? Infinity;
      if (!(hertz > 0) || damping < 0 || !(most > 0))
        throw new RangeError('A target joint has hertz above 0, damping of 0 or more and maxForce above 0.');
      io.f.set([hertz, damping, most], 20);
      break;
    }
    case 'wheel': {
      io.u[0] = 8;
      const hertz = finite(o.hertz ?? 1, 'wheel hertz'),
        damping = finite(o.damping ?? 0.7, 'wheel damping');
      if (hertz < 0 || damping < 0) throw new RangeError('A wheel joint has hertz and damping of 0 or more.');
      io.f[14] = finite(o.axis[0], 'axis x');
      io.f[15] = finite(o.axis[1], 'axis y');
      io.f.set([hertz, damping], 20);
      break;
    }
    case 'pulley': {
      io.u[0] = 9;
      const ratio = finite(o.ratio ?? 1, 'pulley ratio'),
        length = finite(o.length ?? NaN, 'pulley length');
      if (!(ratio > 0) || !(length > 0)) throw new RangeError('A pulley joint has a ratio and a length above 0.');
      io.f.set(
        [
          finite(o.groundA[0], 'groundA x') * k,
          finite(o.groundA[1], 'groundA y') * k,
          finite(o.groundB[0], 'groundB x') * k,
          finite(o.groundB[1], 'groundB y') * k,
        ],
        14,
      );
      io.f.set([length * k, ratio], 20);
      break;
    }
    case 'distance': {
      io.u[0] = 12;
      const length = finite(o.length ?? NaN, 'distance length');
      if (!(length > 0)) throw new RangeError(`A distance joint's length is above 0 (world units); got ${o.length}.`);
      io.f[20] = length * k;
      if (o.spring) {
        const hertz = finite(o.spring.hertz, 'spring hertz'),
          damping = finite(o.spring.damping ?? 0.7, 'spring damping');
        if (hertz < 0 || damping < 0) throw new RangeError('A distance spring has hertz and damping of 0 or more.');
        io.u[24] = 1;
        io.f.set([hertz, damping], 21);
      }
      break;
    }
    case 'gear':
      // Written by Physics2D.addJoint, which reads the two joints' carriers.
      io.u[0] = 10;
      break;
    case 'motor':
    case 'friction': {
      io.u[0] = 7;
      const most = o.maxForce,
        turn = o.maxTorque,
        correction = o.type === 'motor' ? (o.correctionFactor ?? 0.3) : 0;
      if (!(most >= 0) || !(turn >= 0) || !(correction >= 0 && correction <= 1))
        throw new RangeError(
          `A ${o.type} joint has maxForce and maxTorque of 0 or more and a correctionFactor from 0 to 1.`,
        );
      if (o.type === 'motor') {
        const [x, y] = o.linearOffset ?? [0, 0];
        io.f.set([finite(x, 'linearOffset x') * k, finite(y, 'linearOffset y') * k, 0, 0], 1);
      }
      io.f.set([o.type === 'motor' ? finite(o.angularOffset ?? 0, 'angularOffset') : 0, most, turn, correction], 20);
      break;
    }
    default:
      throw new TypeError(
        `Unknown joint type "${(o as { type?: string }).type}"; use revolute, prismatic, fixed, generic, slot, rope, spring, distance, target, motor, friction, wheel, pulley or gear.`,
      );
  }
  return unit;
}

/** The kernel's motor from the options: a velocity motor chases `targetVelocity` with gain `factor`, a position motor is a spring. */
function writeMotor(f: Float32Array, u: Uint32Array, at: number, m: MotorOptions2D, unit: number): void {
  if (m.model !== undefined && m.model !== 'force' && m.model !== 'acceleration')
    throw new RangeError(`Motor model must be 'force' or 'acceleration', got ${String(m.model)}; pass one of them.`);
  u[at] = 1;
  const velocity = m.targetVelocity !== undefined,
    position = m.targetPosition !== undefined;
  f[at + 1] = position ? finite(m.targetPosition as number, 'motor targetPosition') * unit : 0;
  f[at + 2] = velocity ? finite(m.targetVelocity as number, 'motor targetVelocity') * unit : 0;
  f[at + 3] = position ? finite(m.stiffness ?? 1, 'motor stiffness') : 0;
  f[at + 4] = position ? finite(m.damping ?? 0, 'motor damping') : finite(m.factor ?? 1, 'motor factor');
  if (position && velocity && m.damping === undefined) f[at + 4] = finite(m.factor ?? 1, 'motor factor');
  f[at + 5] = m.maxForce === undefined ? Infinity : finite(m.maxForce, 'motor maxForce');
}

/** A joint between two bodies. */
export class Joint2D {
  private removed = false;
  /** @internal */
  constructor(
    private readonly kernel: Kernel,
    private readonly world: number,
    /** The kernel's handle. @internal */
    readonly handle: number,
    readonly bodyA: Body2D,
    readonly bodyB: Body2D,
    private readonly type: JointOptions2D['type'],
    private readonly unit: number,
    private readonly onRemove: (joint: Joint2D) => void,
    /** Kernel metres a world unit. @internal */
    private readonly scale = 1,
    /** The options it was made with (a gear reads its joints' carriers from them). @internal */
    readonly spec?: JointOptions2D,
  ) {}
  /** A target joint's target: moves where it pulls body B's anchor to (world units), and wakes the bodies. */
  setTarget(target: Vec2D): this {
    if (this.type !== 'target') throw new TypeError('Only a target joint has a target; add one with {type: "target"}.');
    if (this.removed) throw new MargoError('state', 'Joint2D was removed; add a new joint with Physics2D.addJoint.');
    const [x, y] = localTo(this.bodyA, finite(target[0], 'target x'), finite(target[1], 'target y'));
    this.kernel.ok(this.kernel.exports.joint_set_anchor_a(this.world, this.handle, x * this.scale, y * this.scale));
    return this;
  }
  private get limited(): boolean {
    if (this.type !== 'revolute' && this.type !== 'prismatic' && this.type !== 'wheel' && this.type !== 'distance')
      throw new TypeError(
        'Only revolute, prismatic, wheel and distance joints have limits and motors; use one of those types.',
      );
    if (this.removed) throw new MargoError('state', 'Joint2D was removed; add a new joint with Physics2D.addJoint.');
    return true;
  }
  /** Revolute: radians. Prismatic and wheel: world units along the line. */
  setLimits(min: number, max: number): this {
    void this.limited;
    // A wheel's limits run along its line, in world units.
    const u = this.type === 'wheel' ? this.scale : this.unit;
    this.kernel.ok(
      this.kernel.exports.joint_set_limits(
        this.world,
        this.handle,
        1,
        finite(min, 'limit') * u,
        finite(max, 'limit') * u,
      ),
    );
    return this;
  }
  /** Removes the limits. */
  clearLimits(): this {
    void this.limited;
    this.kernel.ok(this.kernel.exports.joint_set_limits(this.world, this.handle, 0, 0, 0));
    return this;
  }
  setMotor(motor: MotorOptions2D): this {
    void this.limited;
    const io = this.kernel.io(8);
    writeMotor(io.f, io.u, 0, motor, this.unit);
    // `writeMotor` puts its flag first; the kernel reads the five numbers from word 0.
    io.f.copyWithin(0, 1, 6);
    io.f[5] = motor.model === 'acceleration' ? 1 : 0;
    this.kernel.ok(this.kernel.exports.joint_set_motor(this.world, this.handle, 1));
    return this;
  }
  /** Turns the motor off. */
  clearMotor(): this {
    void this.limited;
    this.kernel.ok(this.kernel.exports.joint_set_motor(this.world, this.handle, 0));
    return this;
  }
  /**
   * The force this joint put on body B in its last step's last substep, N (kernel units, y down): how hard it holds B. Zero
   * before its first step and, after a `restore`, until the next step.
   */
  get force(): [number, number] {
    const [x, y] = this.reaction();
    return [x, y];
  }
  /** The torque this joint put on body B about B's centre of mass in its last substep, N m. */
  get torque(): number {
    return this.reaction()[2];
  }
  /** @internal */
  reaction(): [number, number, number] {
    if (this.removed) throw new MargoError('state', 'Joint2D was removed; add a new joint with Physics2D.addJoint.');
    this.kernel.ok(this.kernel.exports.joint_force(this.world, this.handle));
    const io = this.kernel.io(3);
    return [io.f[0], io.f[1], io.f[2]];
  }
  /** Whether the joint was removed (by `remove`, its bodies' removal, or breaking). */
  get isRemoved(): boolean {
    return this.removed;
  }
  remove(): void {
    this.onRemove(this);
  }
  /** @internal */
  free(): void {
    if (this.removed) return;
    this.removed = true;
    this.kernel.exports.joint_remove(this.world, this.handle);
  }
}

/** A world point in `body`'s own frame, from its origin (world units). */
/** @internal A point in `body`'s frame, in the world. */
export function worldOf(body: Body2D, x: number, y: number): [number, number] {
  const [px, py] = body.position,
    r = body.rotation;
  return [px + Math.cos(r) * x - Math.sin(r) * y, py + Math.sin(r) * x + Math.cos(r) * y];
}

export function localTo(body: Body2D, x: number, y: number): [number, number] {
  const [px, py] = body.position,
    r = body.rotation,
    dx = x - px,
    dy = y - py;
  return [Math.cos(r) * dx + Math.sin(r) * dy, -Math.sin(r) * dx + Math.cos(r) * dy];
}
