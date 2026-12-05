// Meshes a package draws with no physical surface: sky domes, cloud volumes, fog, light shafts, post and overlay quads
// and explainer graphics (docs/architecture/film-contact-coverage.md, section 4). The owning package registers each such
// mesh here and the per-frame contact check (scene-contacts.js) skips it: it receives no contact and anchors nothing.
// Internal: not a public export, and the film source gate (tools/shot/package-picture.mjs) refuses both an import of
// packages/shared and this registry's key, so only a package can mark a mesh visual. Bundled packages share one map.
const key = Symbol.for('margoengine.visual-meshes.v1');
const visuals = globalThis[key] ?? new WeakMap();
if (!globalThis[key]) Object.defineProperty(globalThis, key, { value: visuals });

/** The roles a visual-only mesh may have. */
export const VISUAL_ROLES = Object.freeze(['sky', 'cloud', 'fog', 'light-shaft', 'post', 'overlay', 'graphic']);

/** Marks `mesh` (a scene mesh) as drawn with no physical surface by package `owner`, as `role`. */
export function setVisualMesh(mesh, owner, role) {
  if (!mesh || typeof mesh !== 'object' || typeof owner !== 'string' || !owner.startsWith('@margoengine/') || !VISUAL_ROLES.includes(role))
    throw new TypeError('Invalid visual mesh; pass a scene mesh, the owning @margoengine package and a role of ' + VISUAL_ROLES.join(', '));
  visuals.set(mesh, Object.freeze({ owner, role }));
}
/** Removes `mesh`'s visual mark. */
export function clearVisualMesh(mesh) {
  visuals.delete(mesh);
}
/** `{ owner, role }` of a visual-only mesh, else undefined. */
export function visualMesh(mesh) {
  return mesh ? visuals.get(mesh) : undefined;
}
