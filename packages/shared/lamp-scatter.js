// Light a lamp gives to a particle the camera sees: falling snow, flying spray, any small scatterer lit by the scene's
// clustered point and spot lights (Clustered, `lamps`). Single scattering from a point source: the radiance a particle
// of albedo A sends to the eye is A * E * p(theta), with E the lamp's irradiance at the particle (the engine's
// `colour * intensity * falloff * cone`, the same units the volumetric fog sums) and p the phase function over the
// whole sphere (integral 4 pi), theta the angle between the light's travel and the way to the eye (Sun, Ramamoorthi,
// Narasimhan and Nayar 2005, "A Practical Analytic Single Scattering Model for Real Time Rendering", ACM Trans. Graph.
// 24(3):1040-1049: the airlight of a point source goes through the medium's phase function).
//
// The phase function is two Henyey-Greenstein lobes (Henyey and Greenstein 1941, "Diffuse radiation in the Galaxy",
// Astrophys. J. 93:70-83, doi:10.1086/144246), p = (1 - w) HG(g_f) + w HG(g_b). Particles much larger than the
// wavelength (snow crystals, spray drops of 0.1 mm and more) scatter in the Mie regime, a sharp forward peak with a weak
// back lobe (Mie 1908, "Beitraege zur Optik trueber Medien, speziell kolloidaler Metalloesungen", Ann. Phys. 330(3):
// 377-445, doi:10.1002/andp.19083300302; Narasimhan and Nayar 2003, "Shedding Light on the Weather", CVPR, for rain,
// snow and fog). One HG lobe cannot hold both; a forward plus a backward lobe is the standard fit (Jendersie and
// d'Eon 2023, "An Approximate Mie Scattering Function for Fog and Cloud Rendering", SIGGRAPH 2023 Talks,
// doi:10.1145/3587421.3595409). Defaults: snow g_f 0.85, g_b -0.3, w 0.15 (ice crystals' asymmetry is 0.85 to 0.9);
// spray 0.9, -0.3, 0.1.
import { clusterCell, decayTerms, legacyTerms } from './light-terms.js';

/** Snow's phase: forward g 0.85, back g -0.3, back share 0.15. */
export const SNOW_PHASE = /* @__PURE__ */ Object.freeze({ forward: 0.85, back: -0.3, backWeight: 0.15 });
/** Spray's phase: forward g 0.9, back g -0.3, back share 0.1. */
export const SPRAY_PHASE = /* @__PURE__ */ Object.freeze({ forward: 0.9, back: -0.3, backWeight: 0.1 });

/**
 * Henyey-Greenstein phase function over the whole sphere (integral 4 pi = 1): (1 - g^2) / (4 pi (1 + g^2 - 2 g cos)^1.5).
 * @throws RangeError for |g| of 1 or more, or a cosine outside -1..1.
 */
export function henyeyGreenstein(cosTheta, g) {
  if (!(Math.abs(g) < 1)) throw new RangeError('Henyey-Greenstein g must lie strictly between -1 and 1; got ' + g);
  if (!(cosTheta >= -1 - 1e-9 && cosTheta <= 1 + 1e-9))
    throw new RangeError('cosTheta must lie in -1..1; got ' + cosTheta);
  const k = 1 + g * g - 2 * g * cosTheta;
  return (1 - g * g) / (4 * Math.PI * k * Math.sqrt(k));
}

/** The two-lobe phase `{forward, back, backWeight}` at `cosTheta`; its integral over the sphere is 1. */
export function particlePhase(cosTheta, phase = SNOW_PHASE) {
  return (
    (1 - phase.backWeight) * henyeyGreenstein(cosTheta, phase.forward) +
    phase.backWeight * henyeyGreenstein(cosTheta, phase.back)
  );
}

/**
 * Clustered's falloff of a lamp `distance` metres from the particle, `range` the lamp's reach (Infinity: none) and
 * `decay` its exponent (2 is the inverse square): window(d / range) / max(d^decay, 2^-12), window = clamp(1 - (d/range)^4)^2.
 */
export function lampFalloff(distance, range = Infinity, decay = 2) {
  const reach = distance / range,
    fade = Math.min(Math.max(1 - reach ** 4, 0), 1);
  return (fade * fade) / Math.max(distance ** decay, 2 ** -12);
}

/**
 * The radiance one lamp adds to a particle: `albedo * colour * intensity * falloff * cone * phase`, per channel.
 * `distance` lamp to particle, `cosTheta` as in {@link henyeyGreenstein}; `cone` 1 for a point lamp.
 */
export function lampRadiance({
  distance,
  cosTheta,
  intensity = 1,
  colour = [1, 1, 1],
  range = Infinity,
  decay = 2,
  cone = 1,
  albedo = 1,
  phase = SNOW_PHASE,
}) {
  const k = albedo * intensity * lampFalloff(distance, range, decay) * cone * particlePhase(cosTheta, phase);
  return colour.map((c) => c * k);
}

/**
 * WGSL for a particle shader: `lampScatter(pixel, p, v, q)` returns the radiance the lamps of the clusterer add to a
 * particle at world point `p` seen along the unit direction `v` (toward the eye) at screen pixel `pixel`, `q` =
 * (forward g, back g, back share, albedo). Needs clustered's declarations (`clusterFrame`, `clusterLights`,
 * `clusterCounts`, `clusterIndices`) in the same module. `decay`: some light has a decay or angle (clustered's `decay`).
 * `lampHG` and `lampPhase` stand alone.
 */
export function lampScatterWgsl(decay = false) {
  return /* wgsl */ `
fn lampHG(c:f32,g:f32)->f32 {let k=1.0+g*g-2.0*g*c;return (1.0-g*g)/(12.5663706*k*sqrt(k));}
fn lampPhase(c:f32,q:vec4f)->f32 {return mix(lampHG(c,q.x),lampHG(c,q.y),q.z);}
fn lampScatter(pixel:vec2f,p:vec3f,v:vec3f,q:vec4f)->vec3f {
${clusterCell('p')}
  for(var j=0u;j<count;j++){
    let light=clusterLights[clusterIndices[cell*1024u+j]];let delta=light.positionRange.xyz-p;let distance=length(delta);
    if(distance>=light.positionRange.w){continue;}let l=delta/max(distance,0.0001);
    ${decay ? decayTerms : legacyTerms}
    result+=light.colorIntensity.rgb*light.colorIntensity.w*falloff*cone*lampPhase(dot(-l,v),q);
  }
  return result*q.w*clusterFrame.intensity.x;
}`;
}
