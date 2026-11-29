import { MargoError } from '@margoengine/math/errors';
import type { PhysicsBody } from './body.js';
import { checkVec, fitsFloat32, rotateVec, type Vec3 } from './math.js';
import type { CellMaterial, SoftBodies, SoftBody, SoftBodyDesc } from './soft.js';
import type { SolverHost, StepContext } from './world/solver.js';
import { BODIES_FIELD, BODY_WORDS } from './world/solvers/rigid.js';
import { SoftSolver, type SoftSolverParams } from './world/solvers/soft.js';

/** One tissue vertex coupled to a fixed or kinematic skeletal body. */
export interface TissueBoneBinding {
  readonly tissue: SoftBody;
  readonly particle: number;
  /** Fixed or kinematic bone proxy published by the world's rigid solver. */
  readonly bone: PhysicsBody;
  /** Attachment position relative to the bone origin, in metres. */
  readonly localPoint: Vec3;
  /** If supplied, the particle can slide tangentially on a compliant bone-local plane. */
  readonly sliding?: {
    readonly localNormal: Vec3;
    /** Normal stiffness in N/m. */
    readonly stiffness: number;
    /** Normal damping in N·s/m. Defaults to local critical damping. */
    readonly damping?: number;
  };
}

/**
 * What a tissue solver is made from: the soft-body parameters plus the bone bindings, and the floating-origin
 * cell length in metres (default 4096).
 */
export interface TissueSolverParams extends SoftSolverParams {
  readonly bindings: readonly TissueBoneBinding[];
  /** Length of a PhysicsWorld origin cell, in metres. Defaults to 4096. */
  readonly cellSize?: number;
}

/** Anatomical label of one tetrahedron: `'muscle'`, `'fat'` or `'skin'`. */
export type TissueLayer = 'muscle' | 'fat' | 'skin';

/**
 * Layer labels for a tissue description: one `TissueLayer` per tetrahedron and the passive material of each
 * label present.
 */
export interface TissueLayers {
  /** One anatomical label for each tetrahedron in the description. */
  readonly cells: readonly TissueLayer[];
  /** Passive material for each label present in cells. */
  readonly materials: Readonly<Partial<Record<TissueLayer, CellMaterial>>>;
}

/** Create one conforming tetrahedral body with separate muscle, fat and skin materials. */
export function createLayeredTissue(soft: SoftBodies, desc: SoftBodyDesc, layers: TissueLayers): SoftBody {
  if (typeof soft?.create !== 'function' || typeof desc?.setCellMaterials !== 'function')
    throw tissueError('Layered tissue needs SoftBodies and a body description. Pass both before the layers.');
  if (!layers || !Array.isArray(layers.cells) || !layers.materials)
    throw tissueError('Layered tissue needs cell labels and materials. Supply one label and its material.');
  const materials = Array.from(layers.cells, (layer: TissueLayer) => {
    const material = layer === 'muscle' || layer === 'fat' || layer === 'skin' ? layers.materials[layer] : undefined;
    if (!material) throw tissueError('A tissue cell lacks a layer material. Supply its muscle, fat or skin material.');
    return material;
  });
  return soft.create(desc.setCellMaterials(materials));
}

type Binding = Omit<TissueBoneBinding, 'sliding'> & {
  readonly sliding?: { readonly localNormal: Vec3; readonly stiffness: number; readonly damping: number };
};

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scaled = (a: Vec3, value: number): Vec3 => [a[0] * value, a[1] * value, a[2] * value];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const read = (words: Float32Array | Float64Array, at: number): Vec3 => [words[at]!, words[at + 1]!, words[at + 2]!];

function tissueError(message: string): MargoError {
  return new MargoError('state', message + ' See https://margoengine.com/errors#soft-bodies');
}

function validateBinding(binding: TissueBoneBinding, soft: SoftBodies, rows: number): Binding {
  if (!binding) throw tissueError('A tissue binding is missing. Supply a body, particle and bone for every entry.');
  const { tissue, particle, bone, localPoint, sliding } = binding;
  if (typeof tissue?.belongsTo !== 'function' || !tissue.belongsTo(soft) || tissue.numCells() === 0)
    throw tissueError('Tissue binding needs a live tetrahedral body. Create it in the supplied soft world.');
  if (!Number.isSafeInteger(particle) || particle < 0 || particle >= tissue.particles)
    throw tissueError('Tissue binding needs an existing particle index. Choose a particle in the body.');
  if (!bone?.valid || bone.type === 'dynamic' || bone.row >= rows || !soft.ownsTissueBone(bone))
    throw tissueError('Tissue binding needs a fixed or kinematic bone. Add the bone to the supplied rigid physics.');
  checkVec(localPoint, 'Tissue bone position');
  if (!localPoint.every(fitsFloat32))
    throw tissueError('The local bone point is too large. Use the bone-local offset in metres.');
  const base = { tissue, particle, bone, localPoint: [...localPoint] as Vec3 };
  if (!sliding) return base;
  checkVec(sliding.localNormal, 'Tissue sliding normal');
  const [x, y, z] = sliding.localNormal;
  const largest = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  const { stiffness } = sliding;
  const damping = sliding.damping ?? 2 * Math.sqrt(tissue.masses[particle]!) * Math.sqrt(stiffness);
  if (!(largest > 0 && stiffness > 0 && Number.isFinite(stiffness) && damping >= 0 && Number.isFinite(damping)))
    throw tissueError(
      'Tissue sliding needs a nonzero normal, positive stiffness and nonnegative damping. Set finite local plane values.',
    );
  const direction: Vec3 = [x / largest, y / largest, z / largest];
  return {
    ...base,
    sliding: { localNormal: scaled(direction, 1 / Math.sqrt(dot(direction, direction))), stiffness, damping },
  };
}

/** A soft solver with kinematic tissue insertions and normal-only sliding skin attachments. */
export class TissueSolver extends SoftSolver {
  private bindings: readonly Binding[] = [];
  private memory: WebAssembly.Memory | null = null;
  private updates = new Float64Array(0);
  private cellSize = 4096;

  constructor(id = 'tissue') {
    super(id);
  }

  override init(host: SolverHost, params: TissueSolverParams): void {
    if (typeof params?.soft?.stepOnce !== 'function' || !Array.isArray(params.bindings))
      throw tissueError('Tissue needs SoftBodies and a list of bindings. Supply both to the solver.');
    if (params.capacity !== undefined && !(Number.isInteger(params.capacity) && params.capacity > 0))
      throw tissueError('Tissue needs a positive whole number of rigid body rows. Adjust capacity or leave it unset.');
    const cellSize = params.cellSize ?? 4096;
    if (!(cellSize > 0 && Number.isFinite(cellSize)))
      throw tissueError('The tissue origin cell needs a finite positive width. Use the world cell size in metres.');
    const rows = host.bodyRows();
    const bindings = Array.from(params.bindings, (binding) => validateBinding(binding, params.soft, rows));
    const particles = new Map<SoftBody, Set<number>>();
    for (const { tissue, particle } of bindings) {
      const seen = particles.get(tissue) ?? new Set<number>();
      if (seen.has(particle))
        throw tissueError('A tissue particle can bind to one bone. Give each binding a different particle.');
      seen.add(particle);
      particles.set(tissue, seen);
    }
    const updates = new Float64Array(3 * bindings.length);
    super.init(host, params);
    for (const { tissue, particle, sliding } of bindings) tissue.setParticlePinned(particle, !sliding);
    this.bindings = bindings;
    this.updates = updates;
    this.memory = host.memory;
    this.cellSize = cellSize;
  }

  override step(context: StepContext, dt: number): void {
    const port = context.inputs.get(BODIES_FIELD.name);
    if (this.bindings.length && (!port || port.region.type !== 'f32' || port.region.layout !== 2 || !this.memory))
      throw tissueError('Tissue needs the layout-2 bodies port. Add RigidSolver to the same world.');
    if (port && this.memory) {
      const { region } = port;
      const words = new Float32Array((region.memory ?? this.memory).buffer, region.byteOffset, region.byteLength / 4);
      const offset = scaled(sub(port.cell, context.cell), this.cellSize);
      for (const [i, binding] of this.bindings.entries()) {
        if (binding.tissue.valid) this.updates.set(this.planBinding(binding, words, offset, dt), 3 * i);
      }
      for (const [i, { tissue, particle, sliding }] of this.bindings.entries()) {
        if (!tissue.valid) continue;
        const update = read(this.updates, 3 * i);
        if (sliding) tissue.applyParticleImpulse(particle, update);
        else tissue.setParticleKinematicTarget(particle, update);
      }
    }
    super.step(context, dt);
  }

  private planBinding(binding: Binding, words: Float32Array, offset: Vec3, dt: number): Vec3 {
    const { tissue, particle, bone, localPoint, sliding } = binding;
    const at = bone.row * BODY_WORDS;
    if (!bone.valid || bone.type === 'dynamic' || words[at + 23] !== 0)
      throw tissueError('Tissue bones must remain fixed or kinematic. Rebuild the bindings with the current bones.');
    const rotation = [words[at + 3]!, words[at + 4]!, words[at + 5]!, words[at + 6]!];
    if (!(rotation.some((value) => value !== 0) && rotation.every(Number.isFinite)))
      throw tissueError('Tissue bone has no valid rotation. Publish the rigid world before stepping tissue.');
    const anchor = add(read(words, at), rotateVec(rotation, localPoint));
    const position = add(anchor, offset);
    if (!position.every(fitsFloat32))
      throw tissueError(
        'The skeletal point leaves the tissue coordinate range. Recenter the solver or adjust the local anchor.',
      );
    if (!sliding) return position;
    const normal = rotateVec(rotation, sliding.localNormal);
    const current = tissue.particlePosition(particle);
    const center = add(read(words, at + 7), offset);
    const velocity = add(read(words, at + 10), cross(read(words, at + 13), sub(current, center)));
    const distance = dot(normal, sub(current, position));
    const particleVelocity = tissue.particleVelocity(particle);
    const speed = dot(normal, sub(particleVelocity, velocity));
    const mass = tissue.masses[particle]!;
    // Divide the implicit force balance by a common scale before forming the spring and damper sums.
    const scale = Math.max(mass, sliding.stiffness, sliding.damping);
    const stiffness = sliding.stiffness / scale;
    const rate = sliding.damping / scale + dt * stiffness;
    const change = (-dt * (stiffness * distance + rate * speed)) / (mass / scale + dt * rate);
    const impulse = scaled(normal, mass * change);
    if (!particleVelocity.every((v, i) => fitsFloat32(v + impulse[i]! / mass)))
      throw tissueError(
        'The sliding update leaves the tissue velocity range. Use a smaller bone movement or a higher world rate.',
      );
    return impulse;
  }
}
