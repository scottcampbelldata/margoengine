import type { Physics, PhysicsBody } from '@margoengine/physics';
import { WrappedRopeSolver, type WrappedRopeSolverParams } from '@margoengine/physics/wrapped-rope';
import { BASE_HZ, PhysicsWorld, RigidSolver } from '@margoengine/physics/world';
import { margoError } from '../../shared/errors.js';

type Vec3 = [number, number, number];
type Node = { node: number; point: Vec3 };
type Wrap = { node: number; center: Vec3; axis: Vec3; radius: number; turn: 1 | -1; friction?: number };
interface RopeDocument {
  nodes: readonly Node[];
  wraps: readonly (Wrap | null)[];
}

const invalid = (message: string) => margoError('unsupported', 'Invalid extras.margo.wrappedRope: ' + message);
function vector(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((component) => Number.isFinite(component));
}

/** @internal Resolve a body rather than creating an unmodeled anchor. */
export function prepareWrappedRope(input: unknown, nodeCount: number) {
  if (typeof input !== 'object' || !input) throw invalid('expected a rope object');
  const { nodes, wraps } = input as RopeDocument;
  const modelNode = (node: unknown) =>
    typeof node === 'number' && Number.isSafeInteger(node) && node >= 0 && node < nodeCount;
  if (
    !Array.isArray(nodes) ||
    nodes.length < 2 ||
    nodes.length > 1024 ||
    nodes.some((item) => !item || !modelNode(item.node) || !vector(item.point))
  )
    throw invalid('expected two to 1024 attachment points in rigid glTF node coordinates');
  if (!Array.isArray(wraps) || wraps.length !== nodes.length - 1)
    throw invalid('expected one cylindrical wrap or null for every span');
  for (const wrap of wraps) {
    if (wrap === null) continue;
    if (
      !wrap ||
      !modelNode(wrap.node) ||
      !vector(wrap.center) ||
      !vector(wrap.axis) ||
      Math.abs(Math.hypot(...wrap.axis) - 1) > 1e-5 ||
      !Number.isFinite(wrap.radius) ||
      wrap.radius <= 0 ||
      (wrap.turn !== 1 && wrap.turn !== -1) ||
      (wrap.friction !== undefined && !(Number.isFinite(wrap.friction) && wrap.friction >= 0))
    )
      throw invalid('each wrap needs a modeled cylinder, center, unit axis, radius, turn and optional friction');
  }
  return { nodes, wraps };
}

/** @internal GlTF and the solver share the committed rigid poses and run on one clock. */
export function coupleWrappedRope(
  name: string,
  physics: Physics,
  bodies: ReadonlyMap<number, PhysicsBody>,
  input: RopeDocument,
  scaleOf: (index: number) => Vec3,
) {
  if (physics.fixedTimestep !== 1 / 60 || physics.stepCount !== 0 || physics.interpolate)
    throw invalid('a wrapped rope needs a new, non-interpolating 60 Hz rigid world');
  const body = (index: number) => {
    const anchor = bodies.get(index);
    if (!anchor?.colliders.some((collider) => !collider.isSensor()))
      throw invalid('missing authored solid boundary on attachment or wrap node ' + index);
    return anchor;
  };
  const scalePoint = (point: Vec3, scale: Vec3): Vec3 => [
    point[0] * scale[0],
    point[1] * scale[1],
    point[2] * scale[2],
  ];
  const nodes = input.nodes.map(({ node, point }) => ({
    body: body(node).row,
    point: scalePoint(point, scaleOf(node)),
  }));
  const wraps = input.wraps.map((wrap) => {
    if (!wrap) return null;
    const { node, center, radius, ...parameters } = wrap;
    const scale = scaleOf(node);
    if (!(scale[0] > 0) || scale.some((component) => Math.abs(component - scale[0]) > scale[0] * 1e-6))
      throw invalid('a circular wrap needs uniform positive scale; apply the model transforms first');
    return { ...parameters, center: scalePoint(center, scale), radius: radius * scale[0], body: body(node).row };
  });
  const parameters: WrappedRopeSolverParams = { nodes, wraps };
  const rope = new WrappedRopeSolver();
  const world = new PhysicsWorld({ rate: { num: BASE_HZ, den: 1 }, gravity: physics.gravity });
  world.add(new RigidSolver(), { physics }).add(rope, parameters);
  world.couple([rope.id, 'rigid'], 'staggered');
  let seconds = 0;
  const driver = {
    name: 'gltf/wrapped-rope:' + name,
    late: true,
    setup() {},
    onPreUpdate(delta: number) {
      seconds += delta;
      world.advance(Math.floor(seconds * BASE_HZ + 1e-6));
      physics.sync();
    },
  };
  return { rope, driver };
}
