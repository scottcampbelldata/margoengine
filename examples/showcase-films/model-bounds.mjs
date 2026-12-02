// Sizes the films read from their models instead of keeping a copy that drifts when an asset is re-exported (Last
// Train's curtains: the film swung them as 0.93 m drops after the carriage's windows grew and the curtains with them to
// 1.04 m, KB-TRAIN-DOORHEIGHT1).

/**
 * The height of a glTF node's mesh in its own space, top to bottom, from its POSITION bounds (glTF 2.0 requires them):
 * the node named `name`, or its `<name>_geo` child (a moving part's empty with its mesh under it, as Blender lanes
 * export them).
 * @param {{ nodes?: { name?: string, mesh?: number, children?: number[] }[], meshes?: { primitives: { attributes: { POSITION: number } }[] }[], accessors?: { min?: number[], max?: number[] }[] }} doc the glTF JSON.
 * @param {string} name
 * @returns {number}
 * @throws RangeError when no such node with a mesh is in the file.
 */
export function meshHeight(doc, name) {
  const nodes = doc?.nodes ?? [];
  const node = nodes.find((n) => n.name === name);
  const meshed = node?.mesh !== undefined ? node : nodes.find((n) => n.name === `${name}_geo` && n.mesh !== undefined);
  if (!meshed) throw new RangeError(`meshHeight: the model has no mesh node ${name} (or ${name}_geo)`);
  let low = Infinity,
    high = -Infinity;
  for (const primitive of doc.meshes[meshed.mesh].primitives) {
    const { min, max } = doc.accessors[primitive.attributes.POSITION];
    if (!min || !max) throw new RangeError(`meshHeight: ${name}'s POSITION has no bounds`);
    low = Math.min(low, min[1]);
    high = Math.max(high, max[1]);
  }
  return high - low;
}
