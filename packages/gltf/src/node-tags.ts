// Reading a node's `margo:` tag as Blender's glTF exporter writes it (flat extras) or as `resolveMargoTags` leaves it
// (`extras.margo.properties`), for the readers of declared behaviour (variants, damage).
export type Json = Record<string, unknown>;
export const record = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
export const nodeTag = (node: Json, key: string): unknown => {
  const extras = record(node.extras) ? node.extras : {};
  if (key in extras) return extras[key];
  const margo = record(extras.margo) ? extras.margo : {};
  return record(margo.properties) ? margo.properties[key] : undefined;
};
