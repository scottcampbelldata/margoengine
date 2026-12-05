// One threshold for a cut hole, read by the terrain's fragment test (shader.ts `terrainHole`) and by every CPU reader of
// a hole mask (TerrainHoles, TerrainQuery, TerrainStream), so a mask byte the picture cuts is a hole on the CPU too.
/** A hole-mask texel is a hole where its R channel, read as unorm8 (byte / 255), is below this. */
export const HOLE_CUT = 0.5;
/** Whether hole-mask byte `r` (0..255, the R channel) is cut, as the terrain's fragment test reads it. */
export const holeByte = (r: number): boolean => r / 255 < HOLE_CUT;
