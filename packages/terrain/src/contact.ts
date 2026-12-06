// @margoengine/terrain/contact: the drawn terrain as a verified contact surface and the world anchor of the per-frame
// contact check (packages/shared/scene-contacts.js; docs/architecture/film-contact-coverage.md, section 3). A glTF
// object standing on the ground declares `target.model = "terrain"` (Blender: `margo:contactTargetModel = terrain`);
// the check meets each of its samples against the ground the terrain drew this frame (the clipmap triangle over the
// point, at its ring's level of detail: `TerrainStream.drawnHeightAt`), from the side its upward face looks to, and
// refuses a sample whose segment ends, crossing or normal probes fall in a hole or where no ground is drawn.
// Heightfield ray and normal tests follow Ericson, Real-Time Collision Detection (2004), ch. 5.
import type { EngineKernel } from '@margoengine/core';
import { MargoError } from '@margoengine/math/errors';
import { engineRegistry } from '@margoengine/math/registry';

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
    dispose() {
      if (map.get(engine) === contacts) map.delete(engine);
    },
    [Symbol.dispose]() {
      contacts.dispose();
    },
  };
  map.set(engine, contacts);
  return contacts;
}
