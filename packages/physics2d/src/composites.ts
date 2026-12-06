// Ready-made groups of bodies and joints, as Matter.js's Composites and Composite: a stack, a pyramid, a chain, a mesh,
// a Newton's cradle, a car and a soft body, each returned as a Composite2D that moves, turns and removes as one.
// Written from Matter.js's public documentation of what each builds, never from its source.
import type { Body2D, BodyOptions2D } from './body.js';
import type { Joint2D, JointOptions2D } from './joint.js';
import type { Physics2D } from './physics.js';
import type { Vec2D } from './shapes.js';

/** A group of bodies and joints made together (Matter.js's Composite): moved, turned and removed as one. */
export class Composite2D implements Disposable {
  /** @internal */
  constructor(
    private readonly physics: Physics2D,
    /** The bodies, in the order they were made (a grid's row by row). */
    readonly bodies: Body2D[],
    /** The joints between them. */
    readonly joints: Joint2D[],
    /** A grid's columns and rows (a stack, a soft body), for `mesh`; 0 for any other group. */
    readonly columns = 0,
    readonly rows = 0,
  ) {}
  /** Moves every body by `offset` (world units), keeping their velocities. */
  translate(offset: Vec2D): this {
    for (const body of this.live()) {
      const [x, y] = body.position;
      body.teleport([x + offset[0], y + offset[1]]);
    }
    return this;
  }
  /** Turns every body by `angle` (radians) about `about` (world units, default the bodies' mean position). */
  rotate(angle: number, about?: Vec2D): this {
    const bodies = this.live(),
      [cx, cy] = about ?? mean(bodies),
      [c, s] = [Math.cos(angle), Math.sin(angle)];
    for (const body of bodies) {
      const [x, y] = body.position,
        [dx, dy] = [x - cx, y - cy];
      body.teleport([cx + c * dx - s * dy, cy + s * dx + c * dy], body.rotation + angle);
    }
    return this;
  }
  /** Removes the bodies and so every joint on them. */
  remove(): void {
    for (const body of this.live()) this.physics.removeBody(body);
  }
  [Symbol.dispose](): void {
    this.remove();
  }
  private live(): Body2D[] {
    return this.bodies.filter((body) => !body.isRemoved);
  }
}

const mean = (bodies: readonly Body2D[]): [number, number] => {
  let x = 0,
    y = 0;
  for (const body of bodies) [x, y] = [x + body.position[0], y + body.position[1]];
  return bodies.length ? [x / bodies.length, y / bodies.length] : [0, 0];
};

const count = (value: number, what: string): number => {
  if (!Number.isInteger(value) || value < 1)
    throw new RangeError(`${what} is a whole number of 1 or more; got ${value}.`);
  return value;
};

const size = (value: number, what: string, least = 0): number => {
  if (!(value > least && value < Infinity))
    throw new RangeError(`${what} is a finite number above ${least}; got ${value}.`);
  return value;
};

/** The body a grid cell gets: its options, or null to leave the cell empty. `position` is filled in. */
export type CellBody2D = (position: [number, number], column: number, row: number) => BodyOptions2D | null;

export interface StackOptions2D {
  /** The centre of the first cell (column 0, row 0), world units. */
  position: Vec2D;
  columns: number;
  rows: number;
  /** A cell's width and height, world units. */
  cell: Vec2D;
  /** Space between cells, world units (default [0, 0]). */
  gap?: Vec2D;
  /** Makes each cell's body. */
  body: CellBody2D;
}

/**
 * A grid of bodies (Matter.js's `Composites.stack`): columns along +x, rows along +y (down the screen), each cell's
 * body from `body`. Returns them row by row with the grid's size, ready for `mesh`.
 */
export function stack(physics: Physics2D, options: StackOptions2D): Composite2D {
  const columns = count(options.columns, 'columns'),
    rows = count(options.rows, 'rows'),
    [w, h] = [size(options.cell[0], 'cell width'), size(options.cell[1], 'cell height')],
    [gx, gy] = options.gap ?? [0, 0],
    bodies: Body2D[] = [];
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const position: [number, number] = [
        options.position[0] + column * (w + gx),
        options.position[1] + row * (h + gy),
      ];
      const made = options.body(position, column, row);
      if (made) bodies.push(physics.addBody(null, { ...made, position }));
    }
  return new Composite2D(physics, bodies, [], columns, rows);
}

export interface PyramidOptions2D {
  /** The middle of the base row's bottom edge, world units: where the pyramid stands. */
  position: Vec2D;
  /** Bodies in the base row; each row up holds one fewer, set half a cell in. */
  base: number;
  /** A cell's width and height, world units. */
  cell: Vec2D;
  /** Space between cells, world units (default [0, 0]). */
  gap?: Vec2D;
  body: CellBody2D;
}

/**
 * A pyramid (Matter.js's `Composites.pyramid`, Box2D's pyramid): `base` bodies in the bottom row and one fewer in each
 * row up, each row set half a cell in, standing on `position` with up as -y (up the screen).
 */
export function pyramid(physics: Physics2D, options: PyramidOptions2D): Composite2D {
  const base = count(options.base, 'base'),
    [w, h] = [size(options.cell[0], 'cell width'), size(options.cell[1], 'cell height')],
    [gx, gy] = options.gap ?? [0, 0],
    bodies: Body2D[] = [];
  for (let row = 0; row < base; row++) {
    const n = base - row,
      left = options.position[0] - ((n - 1) * (w + gx)) / 2,
      y = options.position[1] - h / 2 - row * (h + gy);
    for (let column = 0; column < n; column++) {
      const position: [number, number] = [left + column * (w + gx), y];
      const made = options.body(position, column, row);
      if (made) bodies.push(physics.addBody(null, { ...made, position }));
    }
  }
  return new Composite2D(physics, bodies, []);
}

/** A joint between two neighbours: any joint's options but its anchors. A spring's `restLength` defaults to the gap now. */
export type LinkOptions2D =
  | Exclude<JointOptions2D, { type: 'spring' | 'gear' }>
  | (Omit<Extract<JointOptions2D, { type: 'spring' }>, 'restLength'> & { restLength?: number });

/** Joins `a` and `b` with `link` at `anchorA` and `anchorB` (local, world units). */
function join(physics: Physics2D, a: Body2D, b: Body2D, link: LinkOptions2D, anchorA: Vec2D, anchorB: Vec2D): Joint2D {
  if (link.type === 'spring' && link.restLength === undefined) {
    const [pa, pb] = [world(a, anchorA), world(b, anchorB)];
    return physics.addJoint(a, b, { ...link, anchorA, anchorB, restLength: Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) });
  }
  return physics.addJoint(a, b, { ...link, anchorA, anchorB } as JointOptions2D);
}

const world = (body: Body2D, [x, y]: Vec2D): [number, number] => {
  const [px, py] = body.position,
    r = body.rotation;
  return [px + Math.cos(r) * x - Math.sin(r) * y, py + Math.sin(r) * x + Math.cos(r) * y];
};

export interface ChainOptions2D {
  /** Where each body holds the link to the next, in its own frame (world units). */
  anchorA: Vec2D;
  /** Where each body holds the link from the one before. */
  anchorB: Vec2D;
  /** The link (default a revolute joint). */
  link?: LinkOptions2D;
}

/**
 * Joins each body to the next (Matter.js's `Composites.chain`): body i's `anchorA` to body i + 1's `anchorB`, by
 * `link`. Returns a group of the same bodies with the new joints.
 */
export function chain(
  physics: Physics2D,
  group: Composite2D | readonly Body2D[],
  options: ChainOptions2D,
): Composite2D {
  const bodies = [...(group instanceof Composite2D ? group.bodies : group)],
    link = options.link ?? { type: 'revolute' },
    joints: Joint2D[] = [];
  for (let i = 0; i + 1 < bodies.length; i++)
    joints.push(join(physics, bodies[i], bodies[i + 1], link, options.anchorA, options.anchorB));
  return new Composite2D(physics, bodies, joints);
}

export interface MeshOptions2D {
  /** Also join each cell to its diagonal neighbours (default false). */
  crossBrace?: boolean;
  /** The link between neighbours' centres (default a spring at the gap now, stiffness 1000 N/m, damping 10 N s/m). */
  link?: LinkOptions2D;
}

/**
 * Joins a full grid's neighbours (Matter.js's `Composites.mesh`): each body to the one right of it and the one below,
 * and to both below-diagonals with `crossBrace`, centre to centre. `grid` is a `stack` with no empty cells.
 */
export function mesh(physics: Physics2D, grid: Composite2D, options: MeshOptions2D = {}): Composite2D {
  const { columns, rows, bodies } = grid;
  if (columns * rows !== bodies.length || columns === 0)
    throw new TypeError('mesh joins a full grid: a stack with a body in every cell.');
  const link = options.link ?? { type: 'spring', stiffness: 1000, damping: 10 },
    at = (column: number, row: number) => bodies[row * columns + column],
    joints: Joint2D[] = [],
    centre: Vec2D = [0, 0];
  const add = (a: Body2D, b: Body2D) => joints.push(join(physics, a, b, link, centre, centre));
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      if (column + 1 < columns) add(at(column, row), at(column + 1, row));
      if (row + 1 < rows) add(at(column, row), at(column, row + 1));
      if (options.crossBrace && row + 1 < rows) {
        if (column + 1 < columns) add(at(column, row), at(column + 1, row + 1));
        if (column > 0) add(at(column, row), at(column - 1, row + 1));
      }
    }
  return new Composite2D(physics, bodies, [...grid.joints, ...joints], columns, rows);
}

export interface NewtonsCradleOptions2D {
  /** The first ball's pivot, world units: the pivots run along +x, the balls hang below (+y). */
  position: Vec2D;
  /** Balls (default 5). */
  count?: number;
  /** A ball's radius, world units. */
  radius: number;
  /** Pivot to ball centre, world units. */
  length: number;
  /**
   * Space between neighbouring balls, world units (default 3 cm): wider than the 2 cm within which two shapes get a
   * contact, so each collision is one ball striking the next, as in an ideal cradle. Touching balls are solved together
   * in one step and share the blow among them (as in Box2D and Rapier).
   */
  gap?: number;
}

/**
 * A Newton's cradle (Matter.js's `Composites.newtonsCradle`): `count` balls of steel's density in a row `gap` apart,
 * each on a rigid arm from a fixed pivot, bouncing with restitution 1 and no friction. Swing the first out (turn it with
 * its arm: `teleport(position, angle)`) and let it go: the last flies out at the first's speed.
 */
export function newtonsCradle(physics: Physics2D, options: NewtonsCradleOptions2D): Composite2D {
  const n = count(options.count ?? 5, 'count'),
    r = size(options.radius, 'radius'),
    length = size(options.length, 'length'),
    spacing = 2 * r + (options.gap ?? 0.03 / physics.scale),
    pivot = physics.addBody(null, {
      type: 'fixed',
      position: [options.position[0], options.position[1]],
      colliders: [],
    }),
    bodies: Body2D[] = [],
    joints: Joint2D[] = [];
  for (let i = 0; i < n; i++) {
    const x = options.position[0] + spacing * i,
      ball = physics.addBody(null, {
        position: [x, options.position[1] + length],
        colliders: { shape: 'circle', radius: r, density: 7850, restitution: 1, friction: 0 },
      });
    joints.push(physics.addJoint(pivot, ball, { type: 'revolute', anchorA: [spacing * i, 0], anchorB: [0, -length] }));
    bodies.push(ball);
  }
  return new Composite2D(physics, [pivot, ...bodies], joints);
}

export interface CarOptions2D {
  /** The body's centre, world units. */
  position: Vec2D;
  /** The body's width and height, world units. */
  width: number;
  height: number;
  /** The wheels' radius, world units. */
  wheelRadius: number;
  /** The suspension's frequency (default 4 Hz) and damping ratio (default 0.7). */
  hertz?: number;
  damping?: number;
}

/**
 * A car (Matter.js's `Composites.car`, Box2D's car): a box body on two wheels, each on a wheel joint with a suspension
 * spring, the wheels at the body's corners and below its bottom. Bodies: the body, the rear wheel, the front wheel.
 * Drive it with `joints[i].setMotor`.
 */
export function car(physics: Physics2D, options: CarOptions2D): Composite2D {
  const w = size(options.width, 'width'),
    h = size(options.height, 'height'),
    r = size(options.wheelRadius, 'wheelRadius'),
    [x, y] = options.position,
    chassis = physics.addBody(null, {
      position: [x, y],
      colliders: { shape: 'box', width: w, height: h, density: 400, collisionGroups: 0x0001_fffe },
    }),
    bodies = [chassis],
    joints: Joint2D[] = [];
  for (const side of [-1, 1]) {
    const anchor: Vec2D = [(side * (w - 2 * r)) / 2, h / 2 + r * 0.5],
      wheel = physics.addBody(null, {
        position: [x + anchor[0], y + anchor[1]],
        colliders: { shape: 'circle', radius: r, density: 1000, friction: 0.9, collisionGroups: 0x0001_fffe },
      });
    joints.push(
      physics.addJoint(chassis, wheel, {
        type: 'wheel',
        anchorA: anchor,
        axis: [0, 1],
        hertz: options.hertz ?? 4,
        damping: options.damping ?? 0.7,
      }),
    );
    bodies.push(wheel);
  }
  return new Composite2D(physics, bodies, joints);
}

export interface SoftBodyOptions2D {
  /** The first particle's centre, world units. */
  position: Vec2D;
  columns: number;
  rows: number;
  /** A particle's radius, world units. */
  radius: number;
  /** Space between particles, world units (default 0). */
  gap?: number;
  /** Join the diagonals too (default true): it holds its shape. */
  crossBrace?: boolean;
  /** Particles' density (default 1000 kg per square metre) and friction (default 0.4). */
  density?: number;
  friction?: number;
  /** The springs' frequency on a particle (default 8 Hz) and damping ratio (default 0.3). */
  hertz?: number;
  damping?: number;
}

/**
 * A soft body (Matter.js's `Composites.softBody`): a grid of circle particles joined to their neighbours by springs of
 * `hertz` on a particle's mass, cross-braced by default. Bodies row by row.
 */
export function softBody(physics: Physics2D, options: SoftBodyOptions2D): Composite2D {
  const r = size(options.radius, 'radius'),
    gap = options.gap ?? 0,
    grid = stack(physics, {
      position: options.position,
      columns: options.columns,
      rows: options.rows,
      cell: [2 * r, 2 * r],
      gap: [gap, gap],
      body: () => ({
        colliders: { shape: 'circle', radius: r, density: options.density ?? 1000, friction: options.friction ?? 0.4 },
      }),
    });
  const mass = grid.bodies[0].mass,
    w = 2 * Math.PI * (options.hertz ?? 8);
  return mesh(physics, grid, {
    crossBrace: options.crossBrace ?? true,
    link: {
      type: 'spring',
      stiffness: mass * w * w,
      damping: 2 * (options.damping ?? 0.3) * mass * w,
    },
  });
}
