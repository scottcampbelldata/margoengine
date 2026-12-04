import type { Physics, PhysicsBody } from '@margoengine/physics';
import { TerrainBed, bedVertexCount, type BedShape } from '@margoengine/physics/earth';
import { ClaySoil, type ClayMaterial } from '@margoengine/physics/terramechanics';
import { BASE_HZ, PhysicsWorld, RigidSolver, isRateLevel, rateOf, type RateLevel } from '@margoengine/physics/world';
import { margoError } from '../../shared/errors.js';
import type { PBRModel } from './pbr.js';

interface ClayDocument {
  readonly terrain: Omit<BedShape, 'centre'> & { readonly centre?: BedShape['centre'] };
  readonly elevations: number;
  readonly bedrock?: number;
  readonly contacts: readonly number[];
  readonly material?: ClayMaterial;
  readonly rate: RateLevel;
}

const invalid = (reason: string) => margoError('unsupported', 'Invalid extras.margo.clay: ' + reason);

/** @internal Resolve the author's bed and rigid contact list before enabling a clock. */
export function prepareClayPhysics(model: PBRModel, input: unknown) {
  if (!input || typeof input !== 'object') throw invalid('expected bed, contact nodes and rigid clock settings');
  const { terrain: grid, elevations, bedrock, material, contacts, rate } = input as ClayDocument;
  if (!grid || typeof grid !== 'object') throw invalid('expected an authored bed grid');
  const terrain: BedShape = { ...grid, centre: grid.centre ?? [0, 0] };
  const count = bedVertexCount(terrain);
  if (!Array.isArray(contacts) || !contacts.length || new Set(contacts).size !== contacts.length ||
      contacts.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= (model.asset.doc.nodes?.length ?? 0)) ||
      !isRateLevel(rate))
    throw invalid('expected unique rigid node indices and a valid fixed clock level');
  const profile = (index: number) => {
    if (!Number.isSafeInteger(index) || index < 0) throw invalid('expected a scalar bed profile accessor');
    const data = model.asset.accessor(index, 'SCALAR');
    if (data.length !== count || !data.every(Number.isFinite))
      throw invalid('bed profile length or data differs from its grid');
    return data;
  };
  return {
    terrain: { ...terrain, elevations: profile(elevations), ...(bedrock === undefined ? {} : { bedrock: profile(bedrock) }) },
    contacts, material, fixedTimestep: 1 / rateOf(rate),
  };
}

/** @internal Keep the drawn rigid transforms on the same fixed clock as their bed and clay reactions. */
export function coupleClayPhysics(
  name: string, physics: Physics, bodies: ReadonlyMap<number, PhysicsBody>, setup: ReturnType<typeof prepareClayPhysics>,
) {
  if (physics.fixedTimestep !== setup.fixedTimestep || physics.stepCount !== 0 || physics.interpolate)
    throw invalid('the clay needs a new non-interpolating rigid world at the selected clock rate');
  const contacts = setup.contacts.map((index) => {
    const body = bodies.get(index), collider = body?.colliders[0];
    if (body?.type !== 'dynamic' || body.colliders.length !== 1 || !body.ccdEveryStep || !collider || collider.isSensor())
      throw invalid('expected an authored swept rigid collider on node ' + index);
    return { collider };
  });
  const bed = new TerrainBed(), clay = new ClaySoil();
  const world = new PhysicsWorld({ rate: { num: BASE_HZ, den: 1 }, gravity: physics.gravity });
  world.add(bed, setup.terrain).add(new RigidSolver(), { physics });
  world.add(clay, { terrain: setup.terrain, physics, material: setup.material, bodies: contacts });
  world.couple(['bed', 'rigid', clay.id], 'staggered');
  let seconds = 0;
  const driver = {
    name: 'gltf/clay:' + name,
    late: true,
    setup() {},
    onPreUpdate(delta: number) {
      seconds += delta;
      world.advance(Math.floor(seconds * BASE_HZ + 1e-6));
      physics.sync();
    },
  };
  return { bed, clay, driver };
}
