// The brightest pixel of a linear image, for exposure notes and readouts (a window's peak against the display's white).
import { MargoError } from '@margoengine/math/errors';
import type { FloatImage } from './hdr.js';

/**
 * The greatest scene-linear Rec.709 luminance (0.2126 R + 0.7152 G + 0.0722 B, ITU-R BT.709) of any pixel of a linear
 * image, in the image's own units; 0 for an image with no light in it. Reads RGBA images (as the decoders return them)
 * and RGB ones (`parseHDR` with `channels: 3`).
 */
export function peakLuminance(image: FloatImage): number {
  const { width, height, data } = image,
    channels = data.length / (width * height);
  if (channels !== 3 && channels !== 4)
    throw new MargoError(
      'unsupported',
      `peakLuminance needs ${width} x ${height} RGB or RGBA floats, got ${data.length} values. See https://margoengine.com/errors#unsupported`,
    );
  let peak = 0;
  for (let i = 0; i < data.length; i += channels)
    peak = Math.max(peak, data[i]! * 0.2126 + data[i + 1]! * 0.7152 + data[i + 2]! * 0.0722);
  return peak;
}
