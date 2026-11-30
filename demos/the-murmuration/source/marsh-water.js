import { SpectralSea } from '@margoengine/physics/sea';
import { tma } from '@margoengine/physics/waves';
import { Water } from '@margoengine/water';

export function createMarshWater(engine, sky, height) {
  const frequencies = Float64Array.from({length: 12}, (_, i) => .24 + i * .055);
  const directions = Float64Array.from({length: 12}, (_, i) => i * Math.PI / 6);
  const spectrum = {
    frequencies,
    directions,
    energy: new Float64Array(frequencies.length * directions.length),
    depth: 1.8,
    density: 1025,
  };
  tma({height: .16, period: 2.3, direction: -.9}, spectrum);
  const sea = new SpectralSea({waves: spectrum, seed: 433819});
  return Water.attach(engine, {
    height,
    sea,
    size: [144, 144],
    segments: 96,
    horizon: true,
    wind: {speed: 3, direction: [.62, -.78]},
    whitecaps: 0,
    color: [.045, .073, .08],
    reflection: () => sky.reflectionTexture,
  });
}
