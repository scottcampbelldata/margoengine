// The source of features.html's bitmapCopies case, shared by the page and bitmap-check.mjs (no imports: the page loads
// it).

export const WIDTH = 7;
export const HEIGHT = 5;

/** Straight RGBA bytes, alpha 0, 1, 128 and 255 in turn under varied colour. */
export function bitmapSource() {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4),
    alphas = [0, 1, 128, 255];
  for (let i = 0; i < WIDTH * HEIGHT; i++)
    data.set([(i * 37 + 11) % 256, (i * 91 + 200) % 256, (i * 53 + 7) % 256, alphas[i % 4]], i * 4);
  return data;
}
