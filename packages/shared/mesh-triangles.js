// The read path of the mesh-source registry (./mesh-source.js) for code that must stay out of
// @margoengine/math/registry: the stage root reads model sources for bounds and buffers, writes none, and pays no
// registry bytes. It reads the slot only when it has the registry's shape (a WeakMap defined non-writable and
// non-configurable on globalThis); any package that writes sources imports the registry, which throws at load on a
// slot it did not define, so a forged slot never meets a writer.
const key = Symbol.for('margoengine.mesh-sources.v1');

/** The mesh-source slot, or undefined while no package has defined it (or something else holds it). */
function slot() {
  const d = Object.getOwnPropertyDescriptor(globalThis, key);
  return d && !d.writable && !d.configurable && d.value instanceof WeakMap ? d.value : undefined;
}
export function meshTriangles(mesh) {
  if (mesh?.geometry) return { kind: 'core', geometry: mesh.geometry };
  const source = mesh && slot()?.get(mesh);
  if (!source || source.model.disposed) return null;
  try {
    mesh.check?.();
  } catch {
    return null;
  }
  return { kind: 'pbr', source };
}
