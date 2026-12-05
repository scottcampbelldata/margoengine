// Engine-owned ground claims (docs/architecture/film-contact-coverage.md, section 5, the `embedded` mode): a package
// that roots a drawn mesh in the terrain (a planted tree's hero twigs and needles, which hang on the stem it planted)
// records where the mesh meets the ground, from the placement it computed, never re-sampled by a film. Each claim is a
// ring of points on the mesh's ground line (mesh-local, so the claim moves with the mesh) and an embed depth in world
// metres: how far the rooted part continues below the ground line. The per-frame contact check (scene-contacts.js)
// casts from each ring point `embed` above the ground line down `2 * embed` onto the contact terrain: a floating mesh
// (ground below its bottom) and a buried one (ground more than `embed` above its ground line) both miss and fail.
// Internal: only packages register claims; the film gate refuses the key and the import, and the registry is fixed on
// globalThis when the owning package loads (registry.js).
import { engineRegistry } from './registry.js';
const claims = engineRegistry(Symbol.for('margoengine.ground-claims.v1'));

/**
 * Claims that `mesh` is rooted in the contact terrain at `ring` (mesh-local [x, y, z, ...] points on its ground line)
 * with `embed` world metres below it, for package `owner`.
 */
export function setGroundClaim(mesh, owner, ring, embed) {
  if (!mesh || typeof mesh !== 'object' || typeof owner !== 'string' || !owner.startsWith('@margoengine/'))
    throw new TypeError('Invalid ground claim; pass a scene mesh and the owning @margoengine package');
  const points = Float64Array.from(ring ?? []);
  if (!points.length || points.length % 3 || !points.every(Number.isFinite) || points.length > 3 * 64)
    throw new TypeError('Invalid ground claim ring; pass 1 to 64 finite mesh-local points');
  if (!(embed > 0 && embed < 100)) throw new RangeError('Invalid ground claim embed; pass metres above 0 and below 100');
  claims.set(mesh, Object.freeze({ owner, ring: points, embed }));
}
/** The claim of `mesh`, else undefined. */
export function groundClaim(mesh) {
  return mesh ? claims.get(mesh) : undefined;
}
