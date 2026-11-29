// Internal protocol: optional packages are separate bundles, so a registry symbol
// identifies the same writer without adding either package as a dependency.
export const shadowPrimitivesInto = Symbol.for('@margoengine/internal/shadowPrimitivesInto');
// A core mesh with receiveShadow false adds 0.25 to its instance's doubleSided factor (0 or 1), core's i.material.z.
// The test allows for interpolation error; core's `i.material.z<0.5` single-sided test keeps its meaning.
export const coreReceives = 'fract(i.material.z+0.125)<0.25';
// Patch for it only in core-shaped shaders while the engine has such a mesh, so other scenes keep their exact WGSL.
export const unshadowedCore = (engine, source) => !!engine?.unshadowed && source.includes('i.material.z<0.5');
// The normal a receiver looks its shadows up along. Where the fragment that holds the patched line declares core's
// `facing`, it is the face the viewer sees: along the vertex normal a lit back face stepped behind its own depth and
// shadowed itself (KB-SHADOWS-BACKFACE1). A shader without it keeps the vertex normal.
export function receiverNormal(source) {
  const at = source.indexOf('let linear=direct*');
  return source.slice(source.lastIndexOf('fn ', at), at).includes('let facing=front==')
    ? 'i.normal*select(-1.0,1.0,facing)'
    : 'i.normal';
}
