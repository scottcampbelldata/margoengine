/**
 * `queue.writeTexture` for a box cut out of a larger image: into a 3D texture, more than one slice with fewer rows than
 * `rowsPerImage` goes one slice a write (native Firefox 161 misplaces the later slices otherwise, KB-FF-SLICEROWS1).
 */
export declare function writeBox(
  queue: GPUQueue,
  destination: GPUTexelCopyTextureInfo & { origin?: readonly number[] },
  data: ArrayBufferView<ArrayBuffer> | ArrayBuffer,
  layout: GPUTexelCopyBufferLayout & { bytesPerRow: number },
  size: readonly [width: number, height: number, depth: number] | number[],
): void;
