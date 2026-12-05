// Engine-owned ground claims (docs/architecture/film-contact-coverage.md, section 5): a package that roots a drawn
// mesh in the terrain records where the mesh's own geometry meets the ground: a ring of mesh-local points on the
// mesh's lowest level. The claim carries no tolerance; the per-frame contact check (scene-contacts.js) measures the
// ring against the contact terrain with one engine constant, GROUND_EMBED_MAX. Claims are issued through
// @margoengine/math/registry (`engineRecord`), and the check accepts only issued claims, under a registry fixed at load.
import { engineRecord, engineRegistry } from '@margoengine/math/registry';
const claims = engineRegistry(Symbol.for('margoengine.ground-claims.v1'));

/** Metres the drawn ground may stand above a claimed ring point (the rooted base buried in it): 0 to this. */
export const GROUND_EMBED_MAX = 0.5;

/** Claims that `mesh` is rooted in the contact terrain at `ring` (mesh-local [x, y, z, ...] points), for package `owner`. */
export function setGroundClaim(mesh, owner, ring) {
  if (!mesh || typeof mesh !== 'object' || typeof owner !== 'string' || !owner.startsWith('@margoengine/'))
    throw new TypeError('Invalid ground claim; pass a scene mesh and the owning @margoengine package');
  const points = Float64Array.from(ring ?? []);
  if (!points.length || points.length % 3 || !points.every(Number.isFinite) || points.length > 3 * 64)
    throw new TypeError('Invalid ground claim ring; pass 1 to 64 finite mesh-local points');
  claims.set(mesh, engineRecord({ owner, ring: points }));
}
/** The claim of `mesh`, else undefined. */
export function groundClaim(mesh) {
  return mesh ? claims.get(mesh) : undefined;
}
