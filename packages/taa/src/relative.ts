// Camera-relative velocity matrices (KB-SHOT-SUBVEL1). A view-projection held in float32 rounds its translation column,
// which is about the eye's distance from the origin in size: 1.6 km away a rounding of about 1e-4 in clip space, which
// differs from frame to frame as the camera moves. Every velocity pass projected world positions with this frame's and
// last frame's rounded matrices and took the difference, so a still surface 3 m away read about 0.02 px of false motion
// per frame, and a velocity taken over a short sub-frame step and scaled up to a frame (a probe's 1 / fps over the step:
// 128 at 64 sub-frames) read pixels of it. Rendering relative to the camera is the usual cure: positions are moved so the
// eye sits at the origin before they meet a matrix, and the matrices are built in float64 for that origin ("relative to
// eye": Ohlarik, "Precisions, Precisions", AGI, 2008; Cozzi and Ring, "3D Engine Design for Virtual Globes", CRC Press,
// 2011, chapter 5, "Vertex Transform Precision").
//
// Only the float32 matrices reach TAA, not the camera's float64 view. Their rotation columns (0 to 2) carry relative
// errors of 2^-24 and stay; the projection's own translation column K (P times [0, 0, 0, 1], jittered) is recovered as
// the matrix's translation plus its rotation columns times the float64 eye: K = M3 + M012 eye. That K holds this frame's
// rounding of M3, so both frames are built from the same K: last frame's matrix relative to the origin O is
// [M'012 | M'012 (O - eye') + K + jitter change], this frame's [M012 | M012 (O - eye) + K], and the rounding is
// added to both frames' clip positions alike, so it leaves the velocity (to first order in the clip w change).
const ulp = 2 ** -24;

/** What {@link relativeCamera} keeps from one frame for the next: the projection column K it found. */
export interface RelativeState {
  /** K of the last frame (4 values), and whether it holds one. */
  readonly column: Float64Array;
  valid: boolean;
}

/** A fresh {@link RelativeState}. */
export const relativeState = (): RelativeState => ({ column: new Float64Array(4), valid: false });

/**
 * Writes this frame's and last frame's view-projections relative to an origin O, this frame's eye rounded to float32,
 * into `out` (36 floats: this frame's matrix at 0, last frame's at 16, O at 32 to 34, and 35 is 1 when the matrices are
 * relative or 0 when they are the world matrices themselves). A velocity shader projects `world - O` with both. With no
 * history, `previous` is `current` and `previousEye` is `eye`.
 *
 * `jitter` is last frame's jitter minus this frame's, in clip x and y per clip w (the offsets TAA adds to rows x and y
 * times row w). It moves K between the frames only where K has a w part (an orthographic projection).
 *
 * The matrices are checked against the eye: K is the same from frame to frame (bar the jitter) only when the matrix was
 * made from that eye. Where it is not (a camera whose matrix someone set without its position, or a projection that
 * changed without a reset), or without a finite eye, `out` holds the world matrices and O = 0, as before.
 * @returns true when `out` holds camera-relative matrices.
 */
export function relativeCamera(
  out: Float32Array,
  state: RelativeState,
  current: ArrayLike<number>,
  eye: ArrayLike<number> | undefined,
  previous: ArrayLike<number>,
  previousEye: ArrayLike<number> | undefined,
  jitter: ArrayLike<number>,
): boolean {
  const usable =
    eye?.length === 3 &&
    previousEye?.length === 3 &&
    Number.isFinite(eye[0]) &&
    Number.isFinite(eye[1]) &&
    Number.isFinite(eye[2]) &&
    Number.isFinite(previousEye[0]) &&
    Number.isFinite(previousEye[1]) &&
    Number.isFinite(previousEye[2]);
  const k = [0, 0, 0, 0];
  let fits = usable;
  if (usable) {
    for (let r = 0; r < 4; r++) {
      k[r] = current[12 + r] + current[r] * eye[0] + current[4 + r] * eye[1] + current[8 + r] * eye[2];
      // K changes from last frame's only by the jitter; anything past a few roundings of the terms that made it is a
      // matrix that the eye did not make.
      if (state.valid) {
        const size =
          Math.abs(current[12 + r]) +
          Math.abs(current[r] * eye[0]) +
          Math.abs(current[4 + r] * eye[1]) +
          Math.abs(current[8 + r] * eye[2]);
        const expected = state.column[r] - (r < 2 ? jitter[r] * state.column[3] : 0);
        if (!(Math.abs(k[r] - expected) <= 16 * ulp * size)) fits = false;
      }
    }
    state.column.set(k);
    state.valid = true;
  } else state.valid = false;
  if (!fits) {
    for (let i = 0; i < 16; i++) {
      out[i] = current[i];
      out[16 + i] = previous[i];
    }
    out[32] = out[33] = out[34] = out[35] = 0;
    return false;
  }
  const o0 = Math.fround(eye![0]),
    o1 = Math.fround(eye![1]),
    o2 = Math.fround(eye![2]);
  const c0 = o0 - eye![0],
    c1 = o1 - eye![1],
    c2 = o2 - eye![2],
    p0 = o0 - previousEye![0],
    p1 = o1 - previousEye![1],
    p2 = o2 - previousEye![2];
  for (let i = 0; i < 12; i++) {
    out[i] = current[i];
    out[16 + i] = previous[i];
  }
  for (let r = 0; r < 4; r++) {
    out[12 + r] = current[r] * c0 + current[4 + r] * c1 + current[8 + r] * c2 + k[r];
    out[28 + r] =
      previous[r] * p0 + previous[4 + r] * p1 + previous[8 + r] * p2 + k[r] + (r < 2 ? jitter[r] * k[3] : 0);
  }
  out[32] = o0;
  out[33] = o1;
  out[34] = o2;
  out[35] = 1;
  return true;
}
