// @margoengine/terrain/contact: the drawn terrain as a verified contact surface and the world anchor of the per-frame
// contact check (packages/shared/scene-contacts.js; docs/architecture/film-contact-coverage.md, section 3). A glTF
// object standing on the ground declares `target.model = "terrain"` (Blender: `margo:contactTargetModel = terrain`);
// the check meets each of its samples against the ground the terrain drew this frame (the clipmap triangle over the
// point, at its ring's level of detail: `TerrainStream.drawnHeightAt`), from the side its upward face looks to, and
// refuses a sample whose segment ends, crossing or normal probes fall in a hole or where no ground is drawn.
// Heightfield ray and normal tests follow Ericson, Real-Time Collision Detection (2004), ch. 5.
import type { EngineKernel, Geometry, Mesh } from '@margoengine/core';
import { toGeometry } from '@margoengine/geometry/utils';
import type { HeightField } from '@margoengine/math';
import { MargoError } from '@margoengine/math/errors';
import { engineRegistry } from '@margoengine/math/registry';
import { heightfieldDrawnHeight, heightfieldGeometry, type HeightfieldOptions } from './heightfield.js';

// The drawn height of a `Terrain` over a heightmap its owner holds on the CPU (a view that uploads its own heights).
export { heightmapDrawnHeightAt, type DrawnHeightmap, type TerrainClipmap } from './drawn.js';

/**
 * What a contact terrain needs, in scene coordinates: the height of the ground drawn at (x, z) this frame, undefined
 * where none is drawn or it cannot be known, and whether (x, z) is in a hole the terrain cuts.
 */
export interface TerrainContactSurface {
  drawnHeightAt(x: number, z: number): number | undefined;
  drawnHoleAt?(x: number, z: number): boolean;
}
/** Options of {@link bindTerrainContacts}. */
export interface TerrainContactOptions {
  /** The contact model name glTF targets use. Default `'terrain'`. */
  readonly name?: string;
  /** World spacing of the normal's finite differences, metres above 0. Default 0.05. */
  readonly spacing?: number;
  /**
   * Whether the surface cuts holes. Default true, and then `drawnHoleAt` is required; pass `false` only for ground
   * that has none, so a missing hole test is never read as "no holes".
   */
  readonly holes?: boolean;
}
/** The terrain bound as the scene's contact anchor; `dispose()` unbinds it. */
export interface TerrainContacts extends Disposable {
  readonly name: string;
  /**
   * Whether the drawn terrain crosses the segment from `origin` along unit `direction` for `distance` metres, entered
   * from above (its upward face toward the segment's start), with the segment's ends, its crossing and the normal's
   * probes all on drawn ground outside every hole.
   */
  witness(origin: ArrayLike<number>, direction: ArrayLike<number>, distance: number): boolean;
  /**
   * The drawn ground's slope at (x, z) in degrees from level, from the same normal probes `witness` reads; undefined in
   * a hole or where no ground is drawn. A downward witness only proves contact on ground up to 60 degrees.
   */
  slopeAt(x: number, z: number): number | undefined;
  /**
   * Whether `mesh` is this terrain's own drawn ground: a mesh {@link heightfieldTerrain} built, still drawing the
   * geometry it was given, unmoved (identity world matrix). The frame check takes such a mesh as the world anchor
   * itself, so it needs no glTF collision of its own. Always false for a terrain bound by `bindTerrainContacts`.
   */
  draws(mesh: object): boolean;
  dispose(): void;
}

// Fixed on globalThis when this module loads (@margoengine/math/registry), before any film code runs.
const contactRegistry = engineRegistry<TerrainContacts>(Symbol.for('margoengine.scene-terrain-contacts.v1'));
function registry(): WeakMap<object, TerrainContacts> {
  return contactRegistry;
}

/**
 * Makes `surface` (a `TerrainStream`) the contact terrain and world anchor of `engine`'s contact check: glTF samples
 * targeting `name` are met against it, and no glTF object may also be `fixed`. `@margoengine/gltf/physics` fixes the
 * frame verifier that reads it on globalThis when it loads.
 * @throws MargoError `'state'` when the engine already has a contact terrain.
 * @example
 * import { bindTerrainContacts } from '@margoengine/terrain/contact';
 * const ground = bindTerrainContacts(engine, stream); // stream: a TerrainStream
 * // ... bindGLTFCollisionSurfaces(model, world) for every model; the render checks each frame.
 * ground.dispose();
 */
export function bindTerrainContacts(
  engine: EngineKernel,
  surface: TerrainContactSurface,
  { name = 'terrain', spacing = 0.05, holes = true }: TerrainContactOptions = {},
): TerrainContacts {
  return bind(engine, surface, { name, spacing, holes }, new Map());
}

function bind(
  engine: EngineKernel,
  surface: TerrainContactSurface,
  { name = 'terrain', spacing = 0.05, holes = true }: TerrainContactOptions,
  drawn: Map<object, Geometry>,
): TerrainContacts {
  if (
    typeof surface?.drawnHeightAt !== 'function' ||
    typeof name !== 'string' ||
    !name.trim() ||
    !(spacing > 0 && Number.isFinite(spacing))
  )
    throw new TypeError(
      'Invalid terrain contacts; pass a surface with drawnHeightAt(x, z), a non-empty name and a spacing above 0',
    );
  if (holes !== false && typeof surface.drawnHoleAt !== 'function')
    throw new TypeError(
      'Invalid terrain contacts; the surface has no drawnHoleAt(x, z): give one, or pass holes: false for ground without holes',
    );
  const map = registry();
  if (map.has(engine)) throw new MargoError('state', 'This engine already has a contact terrain; dispose it first');
  /** The drawn height at (x, z); undefined in a hole (any answer but false) or where none is known. */
  const ground = (x: number, z: number) =>
    holes !== false && surface.drawnHoleAt!(x, z) !== false ? undefined : surface.drawnHeightAt(x, z);
  /** The drawn ground's upward normal at (x, z) from central differences `spacing` apart; undefined off drawn ground. */
  const normal = (x: number, z: number): [number, number, number] | undefined => {
    const hx0 = ground(x - spacing, z),
      hx1 = ground(x + spacing, z),
      hz0 = ground(x, z - spacing),
      hz1 = ground(x, z + spacing);
    if (ground(x, z) === undefined || hx0 === undefined || hx1 === undefined || hz0 === undefined || hz1 === undefined)
      return undefined;
    const nx = -(hx1 - hx0) / (2 * spacing),
      nz = -(hz1 - hz0) / (2 * spacing),
      length = Math.hypot(nx, 1, nz);
    return [nx / length, 1 / length, nz / length];
  };
  const contacts: TerrainContacts = {
    name,
    slopeAt(x, z) {
      const n = normal(x, z);
      return n && (Math.acos(Math.min(1, n[1])) * 180) / Math.PI;
    },
    witness(origin, direction, distance) {
      const [ox, oy, oz] = [origin[0], origin[1], origin[2]],
        [dx, dy, dz] = [direction[0], direction[1], direction[2]];
      const ex = ox + dx * distance,
        ey = oy + dy * distance,
        ez = oz + dz * distance;
      const start = ground(ox, oz),
        end = ground(ex, ez);
      if (start === undefined || end === undefined) return false;
      // The segment starts on or above the ground and ends on or below it.
      if (!(oy >= start && ey <= end)) return false;
      // Where it crosses (linear in the short segment), the ground's upward normal faces the segment's start.
      const a = oy - start,
        t = a / (a - (ey - end) || 1),
        x = ox + dx * distance * t,
        z = oz + dz * distance * t;
      // The crossing and the normal's probes are on ground too: a hole between the ends is no contact.
      const n = normal(x, z);
      return !!n && n[0] * dx + n[1] * dy + n[2] * dz < -0.5;
    },
    draws(mesh) {
      const geometry = drawn.get(mesh),
        m = (mesh as { matrix?: ArrayLike<number> }).matrix;
      if (!geometry || (mesh as { geometry?: unknown }).geometry !== geometry || m?.length !== 16) return false;
      for (let k = 0; k < 16; k++) if (Math.abs(m[k] - (k % 5 ? 0 : 1)) > 1e-6) return false;
      return true;
    },
    dispose() {
      if (map.get(engine) === contacts) map.delete(engine);
    },
    [Symbol.dispose]() {
      contacts.dispose();
    },
  };
  // Frozen, so no film can replace witness or draws after binding.
  Object.freeze(contacts);
  map.set(engine, contacts);
  return contacts;
}

/** Options of {@link heightfieldTerrain}: the heightfield's grid and the contact terrain's name and spacing. */
export interface HeightfieldTerrainOptions extends HeightfieldOptions, Omit<TerrainContactOptions, 'holes'> {}
/** A heightfield ground mesh bound as the contact terrain; `dispose()` unbinds it and disposes the mesh. */
export interface HeightfieldTerrain extends TerrainContacts {
  /** The ground mesh, named after the contact terrain; set its material, never its geometry or transform. */
  readonly mesh: Mesh;
}

/**
 * Draws `height` as a heightfield ground mesh (`heightfieldGeometry`) and makes the same triangles the contact terrain
 * (`heightfieldDrawnHeight`, `holes: false`), so the ground the frame check meets is the ground drawn, and the mesh owns
 * its collision surface: the per-frame check takes it as the world anchor rather than refusing it as a drawn mesh with
 * no model-owned collision. Replacing its geometry or moving it ends that: the check refuses it again.
 * @throws MargoError `'state'` when the engine already has a contact terrain; RangeError for an invalid grid.
 * @example
 * import { heightfieldTerrain } from '@margoengine/terrain/contact';
 * const ground = heightfieldTerrain(engine, (x, z) => 0.5 * Math.sin(x / 9), { size: [400, 400], resolution: 128 });
 * ground.mesh.setMaterial(grass);
 */
export function heightfieldTerrain(
  engine: EngineKernel,
  height: HeightField,
  options: HeightfieldTerrainOptions,
): HeightfieldTerrain {
  const at = heightfieldDrawnHeight(height, options),
    geometry = toGeometry(heightfieldGeometry(height, options)),
    drawn = new Map<object, Geometry>();
  const contacts = bind(
    engine,
    // NaN off the field: no ground drawn there.
    { drawnHeightAt: (x, z) => ((h) => (Number.isNaN(h) ? undefined : h))(at(x, z)) },
    { name: options.name, spacing: options.spacing, holes: false },
    drawn,
  );
  const mesh = engine.createMesh().setGeometry(geometry);
  mesh.name = contacts.name;
  drawn.set(mesh, geometry);
  const dispose = () => {
    contacts.dispose();
    mesh.dispose();
  };
  return Object.freeze({ ...contacts, mesh, dispose, [Symbol.dispose]: dispose });
}
