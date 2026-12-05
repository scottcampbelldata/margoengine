// @margoengine/terrain/contact: the drawn terrain as a verified contact surface and the world anchor of the per-frame
// contact check (packages/shared/scene-contacts.js; docs/architecture/film-contact-coverage.md, section 3). A glTF
// object standing on the ground declares `target.model = "terrain"` (Blender: `margo:contactTargetModel = terrain`);
// the check meets each of its samples against the height the terrain draws this frame, as a vertex of the clipmap
// does, from the side its upward face looks to, and refuses a sample over a hole or where no ground is drawn.
// Heightfield ray and normal tests follow Ericson, Real-Time Collision Detection (2004), ch. 5; the drawn height is the
// stream's own (`TerrainStream.heightAt`), so the check and the picture read one source.
import type { EngineKernel } from '@margoengine/core';
import { MargoError } from '@margoengine/math/errors';

/** What a contact terrain needs: the height it draws at world (x, z), undefined where nothing is drawn, and its holes. */
export interface TerrainContactSurface {
  heightAt(x: number, z: number): number | undefined;
  holeAt?(x: number, z: number): boolean;
}
/** Options of {@link bindTerrainContacts}. */
export interface TerrainContactOptions {
  /** The contact model name glTF targets use. Default `'terrain'`. */
  readonly name?: string;
  /** World spacing of the normal's finite differences, metres above 0. Default 0.5 (a fine survey's texel). */
  readonly spacing?: number;
}
/** The terrain bound as the scene's contact anchor; `dispose()` unbinds it. */
export interface TerrainContacts extends Disposable {
  readonly name: string;
  /**
   * Whether the drawn terrain crosses the segment from `origin` along unit `direction` for `distance` metres, entered
   * from above (its upward face toward the segment's start), outside every hole.
   */
  witness(origin: ArrayLike<number>, direction: ArrayLike<number>, distance: number): boolean;
  dispose(): void;
}

const registryKey = Symbol.for('margoengine.scene-terrain-contacts.v1');
function registry(): WeakMap<object, TerrainContacts> {
  const global = globalThis as unknown as Record<symbol, WeakMap<object, TerrainContacts>>;
  return (global[registryKey] ??= new WeakMap());
}

/**
 * Makes `surface` (a `TerrainStream`) the contact terrain and world anchor of `engine`'s contact check: glTF samples
 * targeting `name` are met against it, and no glTF object may also be `fixed`. `bindGLTFCollisionSurfaces`
 * (`@margoengine/gltf/physics`) installs the frame verifier that reads it.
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
  { name = 'terrain', spacing = 0.5 }: TerrainContactOptions = {},
): TerrainContacts {
  if (typeof surface?.heightAt !== 'function' || typeof name !== 'string' || !name.trim() || !(spacing > 0 && Number.isFinite(spacing)))
    throw new TypeError('Invalid terrain contacts; pass a surface with heightAt(x, z), a non-empty name and a spacing above 0');
  const map = registry();
  if (map.has(engine)) throw new MargoError('state', 'This engine already has a contact terrain; dispose it first');
  const hole = (x: number, z: number) => surface.holeAt?.(x, z) === true;
  const contacts: TerrainContacts = {
    name,
    witness(origin, direction, distance) {
      const [ox, oy, oz] = [origin[0], origin[1], origin[2]],
        [dx, dy, dz] = [direction[0], direction[1], direction[2]];
      const ex = ox + dx * distance,
        ey = oy + dy * distance,
        ez = oz + dz * distance;
      const start = surface.heightAt(ox, oz),
        end = surface.heightAt(ex, ez);
      if (start === undefined || end === undefined || hole(ox, oz) || hole(ex, ez)) return false;
      // The segment starts on or above the ground and ends on or below it.
      if (!(oy >= start && ey <= end)) return false;
      // Where it crosses (linear in the short segment), the ground's upward normal faces the segment's start.
      const a = oy - start,
        t = a / (a - (ey - end) || 1),
        x = ox + dx * distance * t,
        z = oz + dz * distance * t;
      const hx0 = surface.heightAt(x - spacing, z),
        hx1 = surface.heightAt(x + spacing, z),
        hz0 = surface.heightAt(x, z - spacing),
        hz1 = surface.heightAt(x, z + spacing);
      if ([hx0, hx1, hz0, hz1].some((h) => h === undefined)) return false;
      const nx = -(hx1! - hx0!) / (2 * spacing),
        nz = -(hz1! - hz0!) / (2 * spacing),
        length = Math.hypot(nx, 1, nz);
      return (nx * dx + dy + nz * dz) / length < -0.5;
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
