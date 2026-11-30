// A box of a texture written from a larger CPU image, safe on every browser.

/**
 * `queue.writeTexture(destination, data, layout, size)` (size an array) for a box cut out of a larger image. Into a 3D
 * texture, a box of more than one slice with fewer rows than the image's `rowsPerImage` goes one slice a write: native
 * Firefox 161 puts every slice after the first from the wrong place otherwise (KB-FF-SLICEROWS1, docs/known-bugs.md).
 * Every other write is passed on as it is.
 */
export function writeBox(queue, destination, data, layout, size) {
  const [width, height = 1, depth = 1] = size,
    rows = layout.rowsPerImage ?? height;
  if (depth === 1 || height === rows || destination.texture.dimension !== '3d') {
    queue.writeTexture(destination, data, layout, size);
    return;
  }
  const [x = 0, y = 0, z = 0] = destination.origin ?? [],
    offset = layout.offset ?? 0;
  for (let k = 0; k < depth; k++)
    queue.writeTexture(
      { ...destination, origin: [x, y, z + k] },
      data,
      { ...layout, offset: offset + k * rows * layout.bytesPerRow },
      [width, height, 1],
    );
}
