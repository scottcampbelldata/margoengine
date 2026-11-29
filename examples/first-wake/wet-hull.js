import { install, Texture } from '@margoengine/materials';
import { materialPlugin } from '@margoengine/materials/plugins';
import { MargoError } from '@margoengine/math/errors';
import { waterlineOffset } from './timeline.js';

const sampleSpacing = 1;
const hullMargin = 1.5;
// Henrik Wann Jensen, Justin Legakis and Julie Dorsey, Rendering of Wet Materials (1999),
// https://doi.org/10.2312/EGWR/EGWR99/273-282, motivates a smoother lobe and a weaker body return.
// These authored factors approximate the thin film on this painted hull.
const roughnessReduction = 0.33;
const bodyDarkening = 0.07;
const band = [0.5, 0.65, 1.25, 1.5];

/** Wet the surveyed hull between 0.5 and 1.5 metres above the moving surface. */
export function attachWetHull(survey, { water, wakes, length, beam }) {
  const materials = survey.asset.doc.materials;
  const materialName = materials?.length === 1 ? materials[0].name : undefined;
  if (!materialName)
    throw new MargoError(
      'state',
      'First Wake wet steel needs one named PBR material; load the authored survey hull. https://margoengine.com/errors#state',
    );

  const width = Math.ceil((beam + 2 * hullMargin) / sampleSpacing);
  const height = Math.ceil((length + 2 * hullMargin) / sampleSpacing);
  const data = new Float32Array(width * height);
  const level = new Texture(
    { data, width, height, format: 'r16float' },
    { colorSpace: 'linear', mipmaps: false, magFilter: 'linear', minFilter: 'linear' },
  );
  const feature = materialPlugin({
    name: 'wakeWet',
    uniforms: {
      centre: [0, 0],
      axes: [1, 0, 0, 1],
      inverseSize: [1 / (width * sampleSpacing), 1 / (height * sampleSpacing)],
      look: [0, roughnessReduction, bodyDarkening, 0],
      band,
    },
    textures: { level },
    surface: `
let offset = i.position.xz - wakeWet.centre;
let local = vec2f(dot(offset, wakeWet.axes.xy), dot(offset, wakeWet.axes.zw));
let uv = local * wakeWet.inverseSize + vec2f(0.5);
if (wakeWet.look.x > 0.0 && all(uv >= vec2f(0.0)) && all(uv <= vec2f(1.0))) {
  let waterY = textureSampleLevel(wakeWet_level, wakeWet_levelSampler, uv, 0.0).r;
  let clearance = i.position.y - waterY;
  let wet = smoothstep(wakeWet.band.x, wakeWet.band.y, clearance) * (1.0 - smoothstep(wakeWet.band.z, wakeWet.band.w, clearance));
  let wetRoughness = max(0.045, s.roughness * (1.0 - wet * wakeWet.look.y));
  s.roughness = min(s.roughness, wetRoughness);
  s.base = vec4f(s.base.rgb * (1.0 - wet * wakeWet.look.z), s.base.a);
}
`,
  });
  let installation;
  try {
    installation = install(survey, { features: { [materialName]: [feature] } });
  } catch (error) {
    level.dispose();
    throw error;
  }

  const uniforms = feature.uniforms;
  let sampled;
  let minimum;
  let maximum;
  return {
    update({ position, heading, visible = true }) {
      uniforms.look[0] = visible ? 1 : 0;
      if (!visible) return;
      const stamp = [position[0], position[2], heading, water.time, wakes.time];
      if (sampled && stamp.every((value, i) => value === sampled[i])) return;
      const forwardX = Math.sin(heading);
      const forwardZ = Math.cos(heading);
      const sideX = forwardZ;
      const sideZ = -forwardX;
      // shipPose starts at the waterplane centre. The mesh centre is 1.02 m ahead.
      const centreX = position[0] - waterlineOffset * forwardX;
      const centreZ = position[2] - waterlineOffset * forwardZ;
      let lo = Infinity;
      let hi = -Infinity;
      for (let j = 0; j < height; j++) {
        const along = (j + 0.5 - height / 2) * sampleSpacing;
        for (let i = 0; i < width; i++) {
          const across = (i + 0.5 - width / 2) * sampleSpacing;
          const x = centreX + across * sideX + along * forwardX;
          const z = centreZ + across * sideZ + along * forwardZ;
          // Water inverts the swell's horizontal displacement. The wake is sampled at its resulting
          // world XZ as an approximation to the vertex effect, which evaluates the wake before that shift.
          const elevation = water.sampleHeight(x, z) + wakes.sample(x, z).height;
          data[i + j * width] = elevation;
          lo = Math.min(lo, elevation);
          hi = Math.max(hi, elevation);
        }
      }
      uniforms.centre.set([centreX, centreZ]);
      uniforms.axes.set([sideX, sideZ, forwardX, forwardZ]);
      level.update();
      minimum = lo;
      maximum = hi;
      sampled = stamp;
    },
    read() {
      return {
        visible: uniforms.look[0] === 1,
        waterTime: sampled?.[3],
        wakeTime: sampled?.[4],
        centre: Array.from(uniforms.centre),
        heading: sampled?.[2],
        sampleCount: data.length,
        sampleSpacing,
        minimum,
        maximum,
        band: [band[0], band[3]],
        roughnessReduction,
        bodyDarkening,
      };
    },
    dispose() {
      installation.dispose();
      level.dispose();
    },
  };
}
