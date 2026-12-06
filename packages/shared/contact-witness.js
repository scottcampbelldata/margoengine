// Model contact certificates cast from 2 mm behind the drawn vertex to 3 mm beyond it: the one contact band, which
// the points derived from contact intent are chosen within too (scene-contacts.js deriveSamples).
export const contactWitnessBack = 0.002;
export const contactWitnessDistance = 0.005;

export function contactWitnessOrigin(positions, vertex, direction) {
  return direction.map((component, axis) => positions[3 * vertex + axis] - contactWitnessBack * component);
}

export function contactWitnessFacesSource(normal, direction) {
  return normal.reduce((dot, component, axis) => dot + component * direction[axis], 0) < -0.5;
}

// Authored contact directions are mesh-local, in the frame of the vertex they start from (glTF mesh space, as
// `margo:contactPoints` positions are). The posed world direction is the mesh's current world linear map applied to it,
// renormalised: the image of the local ray under any non-degenerate affine pose (rotation, scale, mirror) is the world
// ray from the posed vertex. Undefined when the map is degenerate or the result is not finite.
export function contactDirection(matrix, direction) {
  const d = [0, 1, 2].map(
    (a) => matrix[a] * direction[0] + matrix[4 + a] * direction[1] + matrix[8 + a] * direction[2],
  );
  const length = Math.hypot(...d);
  return length > 1e-9 && Number.isFinite(length) ? d.map((v) => v / length) : undefined;
}

// The mesh-local direction whose posed world direction under `matrix` is the world `direction` (the inverse of
// contactDirection): the inverse linear map (adjugate over the determinant) applied, renormalised.
export function localContactDirection(matrix, direction) {
  const [a, b, c, , d, e, f, , g, h, i] = matrix;
  // Columns (a b c), (d e f), (g h i) of the linear part; the inverse's rows are the cross products of its columns.
  const r0 = [e * i - f * h, f * g - d * i, d * h - e * g],
    r1 = [h * c - i * b, i * a - g * c, g * b - h * a],
    r2 = [b * f - c * e, c * d - a * f, a * e - b * d];
  const det = a * r0[0] + b * r0[1] + c * r0[2];
  if (!(Math.abs(det) > 1e-12)) return undefined;
  const v = [r0, r1, r2].map((r) => (r[0] * direction[0] + r[1] * direction[1] + r[2] * direction[2]) / det);
  const length = Math.hypot(...v);
  return length > 1e-9 && Number.isFinite(length) ? v.map((x) => x / length) : undefined;
}
