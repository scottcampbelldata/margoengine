/**
 * Winds each triangle from index `start` on so its front faces its vertex normals, in place. A flat card then carries
 * one winding: a double-sided draw shades its front with the card's normal and its back with core's flipped one. With
 * both windings on one card the two tie on depth, the later one wins, and the card shows its normal turned away
 * (KB-PROCEDURAL-WINDING1 and 2).
 * @internal
 */
export function windToNormals(
  {
    positions: p,
    normals: n,
    indices: i,
  }: { positions: ArrayLike<number>; normals: ArrayLike<number>; indices: Uint16Array | Uint32Array },
  start = 0,
): void {
  for (let t = start; t < i.length; t += 3) {
    const a = i[t] * 3,
      b = i[t + 1] * 3,
      c = i[t + 2] * 3,
      ux = p[b] - p[a],
      uy = p[b + 1] - p[a + 1],
      uz = p[b + 2] - p[a + 2],
      vx = p[c] - p[a],
      vy = p[c + 1] - p[a + 1],
      vz = p[c + 2] - p[a + 2];
    if (
      (uy * vz - uz * vy) * (n[a] + n[b] + n[c]) +
        (uz * vx - ux * vz) * (n[a + 1] + n[b + 1] + n[c + 1]) +
        (ux * vy - uy * vx) * (n[a + 2] + n[b + 2] + n[c + 2]) <
      0
    ) {
      i[t + 1] = c / 3;
      i[t + 2] = b / 3;
    }
  }
}
