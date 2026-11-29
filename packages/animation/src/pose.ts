// The deformation shader's arithmetic (shader.ts, linear blend, or a skinning mode's `blend`) on the CPU, for positions
// and normals only, so a synchronous CPU query tests the pose the GPU pass draws: a GPU buffer cannot be read back
// synchronously.
import type { SkinningMode } from './shader.js';
import type { MorphTable } from './morph-table.js';

/**
 * Writes the pose of `bind` (20 floats per vertex) into `out`. Morph targets are added first: `deltas` is the primitive's sparse
 * table (morph-table.ts), walked in target order as the shader walks it, and `weights` holds one value per target. Then comes the weighted blend
 * of `palette` (16 floats per bone) by `influences`: `words` per vertex, four joint indices then four float weights,
 * twice for eight influences. Everything but position and normal is copied from `bind`. With a skinning `mode`, its
 * `blend` moves each vertex instead, with `palette` encoded for it; a mode with `share` reads each vertex's share from
 * the upper 16 bits of its first joint index, as the mode's shader does; a mode with `vertexData` reads the last four
 * of each vertex's `words` as its data.
 */
export function poseVertices(
  bind: Float32Array,
  out: Float32Array,
  deltas: MorphTable,
  weights: ArrayLike<number>,
  influences: Uint32Array,
  words: number,
  palette: Float32Array,
  mode?: SkinningMode,
): void {
  const blend = mode?.blend,
    shared = !!mode?.share,
    ids: number[] = [],
    amounts: number[] = [],
    count = bind.length / 20,
    { words: rowWords, floats, header, stride } = deltas,
    tabled = deltas.count === count,
    shares = new Float32Array(influences.buffer, influences.byteOffset, influences.length),
    dataWords = mode?.vertexData ? 4 : 0,
    joined = words - dataWords,
    m = new Float64Array(16);
  out.set(bind);
  for (let i = 0, o = 0; i < count; i++, o += 20) {
    let x = bind[o],
      y = bind[o + 1],
      z = bind[o + 2],
      nx = bind[o + 4],
      ny = bind[o + 5],
      nz = bind[o + 6];
    for (let e = tabled ? rowWords[i] : 0, end = tabled ? rowWords[i + 1] : 0; e < end; e++) {
      const d = header + e * stride,
        w = weights[rowWords[d + 3]];
      x += floats[d] * w;
      y += floats[d + 1] * w;
      z += floats[d + 2] * w;
      nx += floats[d + 4] * w;
      ny += floats[d + 5] * w;
      nz += floats[d + 6] * w;
    }
    if (influences.length && blend) {
      ids.length = amounts.length = 0;
      for (let k = i * words, end = k + joined; k < end; k += 8)
        for (let c = 0; c < 4; c++) {
          ids.push(influences[k + c]);
          amounts.push(shares[k + 4 + c]);
        }
      let share = 1;
      if (shared) {
        share = (ids[0] >>> 16) / 65535;
        ids[0] &= 0xffff;
      }
      const data = dataWords ? shares.subarray(i * words + joined, i * words + words) : undefined,
        moved = blend(palette, ids, amounts, [x, y, z], [nx, ny, nz], share, data);
      x = moved.position[0];
      y = moved.position[1];
      z = moved.position[2];
      nx = moved.normal[0];
      ny = moved.normal[1];
      nz = moved.normal[2];
    } else if (influences.length) {
      m.fill(0);
      for (let k = i * words, end = k + joined; k < end; k += 8)
        for (let c = 0; c < 4; c++) {
          const w = shares[k + 4 + c],
            at = influences[k + c] * 16;
          if (w) for (let j = 0; j < 16; j++) m[j] += w * palette[at + j];
        }
      const px = m[0] * x + m[4] * y + m[8] * z + m[12],
        py = m[1] * x + m[5] * y + m[9] * z + m[13];
      z = m[2] * x + m[6] * y + m[10] * z + m[14];
      x = px;
      y = py;
      // The cofactor columns (the blend's inverse transpose times its determinant), flipped for a mirroring blend.
      const ax = m[5] * m[10] - m[6] * m[9],
        ay = m[6] * m[8] - m[4] * m[10],
        az = m[4] * m[9] - m[5] * m[8],
        bx = m[9] * m[2] - m[10] * m[1],
        by = m[10] * m[0] - m[8] * m[2],
        bz = m[8] * m[1] - m[9] * m[0],
        cx = m[1] * m[6] - m[2] * m[5],
        cy = m[2] * m[4] - m[0] * m[6],
        cz = m[0] * m[5] - m[1] * m[4],
        hand = m[0] * ax + m[1] * ay + m[2] * az >= 0 ? 1 : -1,
        tx = (ax * nx + bx * ny + cx * nz) * hand,
        ty = (ay * nx + by * ny + cy * nz) * hand,
        tz = (az * nx + bz * ny + cz * nz) * hand,
        bent = tx * tx + ty * ty + tz * tz > 0;
      nx = bent ? tx : 0;
      ny = bent ? ty : 1;
      nz = bent ? tz : 0;
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
    out[o + 4] = nx / length;
    out[o + 5] = ny / length;
    out[o + 6] = nz / length;
  }
}
