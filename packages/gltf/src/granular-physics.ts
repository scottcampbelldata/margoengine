import type { Physics, PhysicsBody } from '@margoengine/physics';
import {
  GranularMpmSolver,
  type GranularContact,
  type GranularMaterial,
  type GranularPoint,
} from '@margoengine/physics/granular-mpm';
import { BASE_HZ, PhysicsWorld, RigidSolver, isRateLevel, rateOf, type RateLevel } from '@margoengine/physics/world';
import { margoError } from '../../shared/errors.js';
import type { PBRModel } from './pbr.js';

interface GranularDocument {
  /** Buffer-backed glTF accessors for scene-space positions, volumes, and optional material indices. */
  position: number;
  volume: number;
  material?: number;
  materials: readonly GranularMaterial[];
  /** Nodes whose authored rigid hulls also receive impulses from the granular solver. */
  contacts: readonly number[];
  spacing: number;
  rate: RateLevel;
  floor?: number;
}

const invalid = (why: string) => margoError('unsupported', 'Invalid extras.margo.granular: ' + why);

/** @internal Prepare the authored material data before a rigid world can start. */
export async function prepareGranularPhysics(model: PBRModel, input: unknown) {
  if (!input || typeof input !== 'object') throw invalid('expected a granular scene object');
  const { position, volume, material, materials, contacts, spacing, rate, floor } = input as GranularDocument;
  if (
    ![position, volume, ...(material === undefined ? [] : [material])].every((i) => Number.isSafeInteger(i) && i >= 0)
  )
    throw invalid('expected position, volume and optional material accessor indices');
  if (
    !Array.isArray(materials) ||
    !materials.length ||
    !Array.isArray(contacts) ||
    !contacts.length ||
    contacts.some((i) => !Number.isSafeInteger(i) || i < 0) ||
    new Set(contacts).size !== contacts.length ||
    !isRateLevel(rate) ||
    !Number.isFinite(spacing) ||
    !(spacing > 0) ||
    (floor !== undefined && !Number.isFinite(floor))
  )
    throw invalid('expected materials, unique contact nodes, grid spacing and a stable clock level');
  const positions = model.asset.accessor(position, 'VEC3');
  const volumes = model.asset.accessor(volume, 'SCALAR');
  const indices = material === undefined ? null : model.asset.accessor(material, 'SCALAR');
  if (!volumes.length || volumes.length * 3 !== positions.length || (indices && indices.length !== volumes.length))
    throw invalid('point accessor lengths differ or are empty');
  const points: GranularPoint[] = Array.from(volumes, (size, i) => ({
    position: [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!],
    volume: size,
    material: indices?.[i] ?? 0,
  }));
  const soil = await GranularMpmSolver.load({ bodies: true });
  return { soil, points, contacts, materials, spacing, rate, floor, fixedTimestep: 1 / rateOf(rate) };
}

/** @internal The framework advances both solvers from one clock and syncs the actual rigid bodies to the model. */
export function coupleGranularPhysics(
  name: string,
  physics: Physics,
  bodies: ReadonlyMap<number, PhysicsBody>,
  setup: Awaited<ReturnType<typeof prepareGranularPhysics>>,
) {
  const { soil, points, contacts, materials, spacing, rate, floor, fixedTimestep } = setup;
  if (physics.fixedTimestep !== fixedTimestep || physics.stepCount !== 0 || physics.interpolate)
    throw invalid('the coupled clock needs a new, non-interpolating rigid world at the selected rate');
  const rigidContacts: GranularContact[] = contacts.map((index) => {
    const body = bodies.get(index),
      collider = body?.colliders[0];
    if (
      body?.type !== 'dynamic' ||
      body.colliders.length !== 1 ||
      !body.ccdEveryStep ||
      collider?.shape !== 'convexHull' ||
      !collider.data?.vertices ||
      collider.isSensor()
    )
      throw invalid('expected a rigid node with one authored swept hull at index ' + index);
    const p = collider.translationWrtParent(),
      q = collider.rotationWrtParent();
    return {
      shape: 'hull',
      body: body.row,
      points: collider.data.vertices,
      offset: [p.x, p.y, p.z],
      rotation: [q.x, q.y, q.z, q.w],
      friction: collider.friction(),
    };
  });
  const world = new PhysicsWorld({ rate: { num: BASE_HZ, den: 1 }, gravity: physics.gravity });
  world.add(new RigidSolver(), { physics });
  world.add(soil, { points, materials, spacing, rate, floor, contacts: rigidContacts });
  world.couple([soil.id, 'rigid'], 'staggered');
  let seconds = 0;
  return {
    name: 'gltf/granular:' + name,
    late: true,
    setup() {},
    onPreUpdate(delta: number) {
      seconds += delta;
      world.advance(Math.floor(seconds * BASE_HZ + 1e-6));
      physics.sync();
    },
    dispose() {
      soil.dispose();
    },
  };
}
