// Argument and cancellation checks shared by every lightmap entry; no other imports, so each entry stays small.

/** Yields to the event loop, then throws if `signal` aborted. */
export async function checkpoint(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  signal?.throwIfAborted();
}

/** Throws a RangeError naming `name` unless `value` is a number (an integer by default) from `min` to `max`. */
export function inRange(value: number, min: number, max: number, name: string, integer = true): number {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value)))
    throw new RangeError(`${name} must be ${integer ? 'an integer' : 'a number'} from ${min} to ${max}`);
  return value;
}

/** A mesh's positions (copied) and indices (as Uint32Array, default the vertices in order), checked. */
export function indicesOf(
  subject: string,
  name: string,
  positions: unknown,
  indices: unknown,
): { p: Float32Array; ix: Uint32Array } {
  if (!(positions instanceof Float32Array) || !positions.length || positions.length % 3)
    throw new RangeError(`${subject} ${name} positions must hold 3 floats per vertex; pass at least one`);
  for (const v of positions)
    if (!Number.isFinite(v) || Math.abs(v) > 1e7)
      throw new RangeError(`${subject} ${name} positions must be finite within +-10,000,000`);
  const vertices = positions.length / 3;
  let ix: Uint32Array;
  if (indices === undefined) ix = Uint32Array.from({ length: vertices }, (_, i) => i);
  else if (indices instanceof Uint32Array || indices instanceof Uint16Array) ix = Uint32Array.from(indices);
  else throw new TypeError(`${subject} ${name} indices must be a Uint32Array or Uint16Array`);
  if (!ix.length || ix.length % 3)
    throw new RangeError(`${subject} ${name} needs three indices per triangle; pass at least one triangle`);
  for (const i of ix)
    if (i >= vertices)
      throw new RangeError(
        `${subject} ${name} index ${i} is past the last vertex; pass indices below the vertex count`,
      );
  return { p: positions.slice(), ix };
}
