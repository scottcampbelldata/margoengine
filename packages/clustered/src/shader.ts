import { pcssTurn, pointPcss } from '../../shared/point-pcss.js';
import {
  clusterBrdf,
  clusterCell,
  decayTerms,
  ggxD,
  ggxDOf,
  legacyTerms,
  smithGCorrelated,
} from '../../shared/light-terms.js';
import { lampScatterWgsl } from '../../shared/lamp-scatter.js';
// While some light has a `radius` (sized), each light record carries one more vec4f, `size` (x: the radius).
const declarations = (group: number, sized = false) => /* wgsl */ `
struct ClusterFrame {view:mat4x4f,grid:vec4u,screen:vec4f,depth:vec4f,intensity:vec4f}
struct ClusterLight {positionRange:vec4f,colorIntensity:vec4f,directionOuter:vec4f,params:vec4f${sized ? ',size:vec4f' : ''}}
@group(${group}) @binding(4) var<uniform> clusterFrame:ClusterFrame;
@group(${group}) @binding(5) var<storage,read> clusterLights:array<ClusterLight>;
`;
// Clustered shading (Olsson, Billeter & Assarsson 2012): exponential depth slices, sphere-AABB and cone-sphere culling.
// The 1024 indices per cell is Margo's cap; culling stops at it, so a cell reached by more lights (maxLights above 1,024)
// never writes into the next cell's list.
const culling = (sized: boolean) =>
  declarations(0, sized) +
  /* wgsl */ `
@group(0) @binding(6) var<storage,read_write> clusterCounts:array<u32>;
@group(0) @binding(7) var<storage,read_write> clusterIndices:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) invocation:vec3u){
  let id=invocation.x;let grid=clusterFrame.grid.xyz;if(id>=grid.x*grid.y*grid.z){return;}
  let cell=vec3u(id%grid.x,(id/grid.x)%grid.y,id/(grid.x*grid.y));
  let ortho=clusterFrame.intensity.w>0.5;let near=clusterFrame.depth.x;let far=clusterFrame.depth.y;
  var z0=near*pow(far/near,f32(cell.z)/f32(grid.z));
  var z1=near*pow(far/near,f32(cell.z+1)/f32(grid.z));
  if(ortho){z0=mix(near,far,f32(cell.z)/f32(grid.z));z1=mix(near,far,f32(cell.z+1)/f32(grid.z));}
  let x0=(f32(cell.x)/f32(grid.x)*2-1-clusterFrame.intensity.y)*clusterFrame.screen.z*clusterFrame.screen.w;
  let x1=(f32(cell.x+1)/f32(grid.x)*2-1-clusterFrame.intensity.y)*clusterFrame.screen.z*clusterFrame.screen.w;
  let y0=(1-f32(cell.y+1)/f32(grid.y)*2-clusterFrame.intensity.z)*clusterFrame.screen.z;
  let y1=(1-f32(cell.y)/f32(grid.y)*2-clusterFrame.intensity.z)*clusterFrame.screen.z;
  let s0=select(z0,1.0,ortho);let s1=select(z1,1.0,ortho);
  let lo=vec3f(min(x0*s0,x0*s1),min(y0*s0,y0*s1),-z1);
  let hi=vec3f(max(x1*s0,x1*s1),max(y1*s0,y1*s1),-z0);
  let center=(lo+hi)*0.5;let radius=length(hi-lo)*0.5;var count=0u;
  for(var j=0u;j<clusterFrame.grid.w;j++){
    let light=clusterLights[j];let p=(clusterFrame.view*vec4f(light.positionRange.xyz,1)).xyz;
    let delta=p-clamp(p,lo,hi);if(dot(delta,delta)>light.positionRange.w*light.positionRange.w){continue;}
    if(light.params.y>0.5){
      let direction=normalize((clusterFrame.view*vec4f(light.directionOuter.xyz,0)).xyz);
      let relative=center-p;let axial=dot(relative,direction);let radial=length(relative-direction*axial);
      let cosine=light.directionOuter.w;let sine=sqrt(max(0.0,1-cosine*cosine));
      if(axial+radius<0||radial*cosine-axial*sine>radius){continue;}
    }
    if(count>=1024u){break;}clusterIndices[id*1024u+count]=j;count++;
  }
  clusterCounts[id]=count;
}`;
/**
 * What a particle shader needs to take the clusterer's lamps (`lampScatter`, shared/lamp-scatter.js): the light list and
 * cell lookups at bindings 4 to 7 of `group`, no shadows, no BRDF.
 */
export const clusteredLamps = (group: number, sized: boolean, decay: boolean): string =>
  declarations(group, sized) +
  `@group(${group}) @binding(6) var<storage,read> clusterCounts:array<u32>;
@group(${group}) @binding(7) var<storage,read> clusterIndices:array<u32>;` +
  lampScatterWgsl(decay);
export const cullingShader = culling(false);
/** {@link cullingShader} over light records with their `size` (some light has a radius). */
export const sizedCullingShader = culling(true);
// Sphere lights (Karis 2013, "Real Shading in Unreal Engine 4", SIGGRAPH course notes, section "Sphere Lights",
// equations 10, 11 and 14): the specular takes its light direction from the representative point, the point of the
// sphere nearest the reflection ray (centerToRay = (L . r) r - L, closestPoint = L + centerToRay saturate(radius /
// |centerToRay|)), and GGX D at that direction is scaled by (alpha / alpha')^2 with alpha' = saturate(alpha + radius /
// (2 distance)), the energy of the lobe widened by the sphere's angle. Two additions of Margo's: (1) alpha' is kept at
// least radius / (2 distance), the same value from half the radius outward, so inside the source the scale keeps the
// bound below too; (2) the widening is anisotropic, as Karis's tube light: across the plane of incidence the sphere's
// angle maps to half of it in half-vector space, along it to half of it over v.h (the half-vector Jacobian, dl = 4 (v.h)
// dh: Walter, Marschner, Li and Torrance 2007, eq. 14), so the normalisation is alpha^2 / (alpha_x alpha_y) (anisotropic
// GGX's 1 / (pi alpha_x alpha_y)) with alpha_x from radius / (2 distance) and alpha_y from radius / (2 distance v.h). At
// normal incidence (v.h = 1) that is Karis's (alpha / alpha')^2; at grazing views it stops the 1 / (n.v) of the BRDF
// from lifting a highlight past the sphere's own radiance, which an isotropic alpha' allows (4x on the Cabin Hearth
// kettle spout). So where h = n (v.h = n.v) the specular of a light of intensity I and radius r is
// G F I / (4 pi alpha_x alpha_y (n.v) d^2) <= F I / (pi r^2), the sphere's radiance times F, at every distance and
// angle; at normal incidence F0 I / (4 pi alpha'^2 d^2). The loop's names d, g and fresnel hold
// the representative point's terms.
// Diffuse (KB-FIRE-WALLHOT1): the irradiance of the sphere, not of its centre. A sphere of radiance L = I / (pi r^2)
// seen under the angular radius sigma (sin sigma = r / d) lights a plane with L times the cosine-weighted solid angle of
// its cap (Snyder 1996, "Area Light Sources for Real-Time Graphics", MSR-TR-96-11, the subhemispherical source;
// Lagarde and de Rousiers 2014, "Moving Frostbite to Physically Based Rendering 3.0", section 4.7 (area lights); Howell's
// configuration factor B-43, a tilted differential element to a sphere): fully above the horizon pi sin^2 sigma
// cos theta, which is I cos theta / d^2, the point light's own term (Karis 2013 lights diffuse from the centre for that
// reason); crossing it (cos^2 theta < sin^2 sigma) (cos theta acos(y) - x sin theta sqrt(1 - y^2)) sin^2 sigma +
// atan(sin theta sqrt(1 - y^2), x), x = cot sigma, y = -x cot theta. Inside the sphere (d < r) the cap is the
// hemisphere it is at the surface (sin sigma = 1), so the irradiance is continuous at d = r and never above pi L = I / r^2,
// where the point light's I / d^2 grows without limit (the Cabin Hearth firebox back, 0.09 m from flame spheres of
// 0.634 m, was lit 50 times past it). The loop writes it as an effective cosine: `nl` is the cap's form factor over
// pi sin^2 sigma (0 to 1; exactly the clamped centre cosine above the horizon outside the sphere), times d^2 / r^2 inside
// it, so nl times the falloff's 1 / d^2 is the sphere's irradiance per unit intensity. Every BRDF that multiplies the
// loop's nl (this one, materials' Lambert and Phong) gets it; the specular's nl / (4 nl nv) still cancels, and its
// Smith G takes the representative point's cosine. A light of radius 0 skips the block (`if(rs>0.0)`) and keeps the
// point light's own statements, the same text as the plain shader's, so it shades bit for bit as before: written as
// selects over both terms, AMD's compiler fused the point light's arithmetic differently, 13 to 16 ulps off
// (KB-GPU-PRECHECKS1).
const sphereTerms = (head: string) =>
  head
    .replace('let nl=clamp(dot(n,l),0.0,1.0);', 'var nl=clamp(dot(n,l),0.0,1.0);')
    .replace(`let d=${ggxD};`, `var d=${ggxD};`)
    // The search key is concatenated, not a template: tests/smith-shaders.test.js counts every g template in this file
    // as a declaration of the light loop, and a search key is none.
    .replace('let g=' + smithGCorrelated + ';', 'var g=' + smithGCorrelated + ';')
    .replace('let fresnel=', 'var fresnel=')
    .replace(
      'pow(1-vh,5.0);',
      'pow(1-vh,5.0);\n    let rs=light.size.x;if(rs>0.0){\n    ' +
        'let sfc=clamp(dot(n,l),-1.0,1.0);let sfs=min(rs*rs/max(distance*distance,0.000001),1.0);var sfg=max(sfc,0.0);\n    ' +
        'if(sfc*sfc<sfs){let sft=sqrt(max(1.0-sfc*sfc,0.0));let sfx=sqrt(max(1.0/sfs-1.0,0.0));let sfy=clamp(-sfx*sfc/max(sft,0.000001),-1.0,1.0);' +
        'let sfq=sft*sqrt(1.0-sfy*sfy);sfg=clamp(((sfc*clusterAtan2(sqrt(max((1.0-sfy)*(1.0+sfy),0.0)),sfy)-sfx*sfq)*sfs+clusterAtan2(sfq,sfx))/(3.14159265*sfs),0.0,1.0);}\n    ' +
        'nl=sfg*select(1.0,max(distance*distance,0.000244140625)/(rs*rs),distance<rs);\n    ' +
        'let rr=reflect(-v,n);let ray=dot(delta,rr)*rr-delta;let sp=delta+ray*clamp(rs/max(length(ray),0.000001),0.0,1.0);' +
        'let sl=sp/max(length(sp),0.0001);let sh=(v+sl)/max(length(v+sl),0.0001);' +
        'let snl=clamp(dot(n,sl),0.0,1.0);let snh=clamp(dot(n,sh),0.0,1.0);let svh=clamp(dot(v,sh),0.0,1.0);' +
        'let spread=rs/(2.0*max(distance,0.0001));let along=spread/max(svh,0.0001);let ax=max(min(a+spread,1.0),spread);' +
        `let ay=max(min(a+along,1.0),along);\n    d=${ggxDOf('n', 'sh').replace(/\bnh\b/g, 'snh')}*((a/ax)*(a/ay));` +
        `g=${smithGCorrelated.replace(/\bnl\b/g, 'snl')};fresnel=f0+(mix(dielectricF90,1.0,metal)-f0)*pow(1-svh,5.0);}`,
    );
// The cap's form factor near the horizon is a small difference of terms near pi / 2, so it needs acos and atan2 within a
// few ulps: the check's 1e-4 bar (scripts/clustered-sphere-light-gpu-check.js) fails at 16 ulps, and WGSL lets atan2
// (and acos, inherited from it) be 4096 ulps off (W3C WGSL, "Floating Point Accuracy"); the Intel Arc 140V's read 0.0025
// to 0.011, about 256 ulps (KB-GPU-PRECHECKS1). So the sized shader takes its own: atan on [0, 1], reduced past
// tan(pi / 12) by atan(t) = pi / 6 + atan((t sqrt 3 - 1) / (t + sqrt 3)) (Muller, "Elementary Functions: Algorithms and
// Implementation", 3rd ed. 2016, chapter 11, additive range reduction), then u + u^3 P(u^2), P a cubic fitted here by
// relative least squares on |u| <= tan(pi / 12) (3.4e-10 relative); in float32 at most 2.7 ulps over the plane, the same
// on every GPU. clusterAtan2 takes a >= 0, which both calls have; acos(y) is atan2(sqrt((1 - y)(1 + y)), y).
const sphereMath = /* wgsl */ `
fn clusterAtan01(t0:f32)->f32{var t=t0;var o=0.0;if(t>0.267949194){t=(t*1.73205078-1.0)/(t+1.73205078);o=0.523598790;}
  let z=t*t;return o+(t+t*z*(-0.333333194+z*(0.199979886+z*(-0.142004535+z*0.0965923071))));}
fn clusterAtan2(a:f32,b:f32)->f32{let m=abs(b);var r=0.0;if(a<=m){if(m>0.0){r=clusterAtan01(a/m);}}
  else{r=1.57079637-clusterAtan01(m/a);}return select(r,3.14159274-r,b<0.0);}
`;
// Extra directional lights (Clustered.directional): the point loop's BRDF text, so materials' Lambert and Phong (litShader)
// and the shadow catcher (catcherLit) rewrite and measure them too. `toLight` is the unit vector toward the light.
// `shadow` (LocalShadows' clusterDirectionalShadow factor) darkens each light; empty, the text is the original.
const directionalLoop = (shadow: string) => /* wgsl */ `
  for(var j=0u;j<clusterDirectional.count.x;j++){
    let light=clusterDirectional.lights[j];let l=light.toLight.xyz;let h=(v+l)/max(length(v+l),0.0001);
    let nl=clamp(dot(n,l),0.0,1.0);let nh=clamp(dot(n,h),0.0,1.0);let vh=clamp(dot(v,h),0.0,1.0);
    let d=${ggxD};
    let g=${smithGCorrelated};
    let f0=mix(dielectricF0,base,metal);let fresnel=f0+(mix(dielectricF90,1.0,metal)-f0)*pow(1-vh,5.0);
    result+=${clusterBrdf}*nl*light.color.rgb${shadow};
  }`;
/** Light-loop hooks beyond shadows and area lights: `Clustered.directional`, `Clustered.ies`, `Clustered.projector` and `Clustered.shapes`. */
export interface ClusteredSamplingHooks {
  /** WGSL defining `clusterDirectional` (`count:vec4u`, `lights` of `toLight:vec4f`, `color:vec4f`), lit in the light loop. */
  directional?: { declarations(group: number): string };
  /**
   * Per-light factors: each declares a WGSL function and gives `term`, a vec3f or f32 expression in the point and spot
   * loop's `index` (the light's position in the `setLights` list), `light`, `l` (unit, to the light) and `position`.
   */
  terms?: readonly { declarations(group: number): string; readonly term: string }[];
  /** WGSL defining `clusterShapeLighting` (sphere, disc and tube lights), added to the result like the area lights. */
  shapes?: { declarations(group: number, shadow?: string): string };
  /**
   * `StochasticLights` (`@margoengine/clustered/stochastic`): shadows of sampled lights only. Used only with shadows;
   * `lighting` gets the cluster lookup, the loop body's head, the radiance, the shadow factor and the shadowed test.
   */
  stochastic?: {
    declarations(group: number): string;
    lighting(cell: string, head: string, radiance: string, visibility: string, shadowed: string): string;
  };
  /**
   * A per-light shadow factor like `terms` (`Clustered.contact`), also in the loop's `n` and `pixel`; skipped, as the
   * shadows are, on a core mesh with `receiveShadow` false.
   */
  contact?: { declarations(group: number): string; readonly term: string };
  /**
   * Some light has a `radius` (`PointLight.radius`): the light records carry their `size`, and the specular is a sphere
   * light's (Karis 2013 representative point and energy normalisation). Omitted, the text is the point lights' one.
   */
  sized?: boolean;
  /** `LightBounce` (`@margoengine/clustered/bounce`): WGSL defining `clusterBounceLighting`, added to the result. */
  bounce?: { declarations(group: number): string };
  /**
   * Some light with an integrated map (`ClusteredOptions.shadows`) has a shadow radius: each face record also holds its
   * PCSS data, and such a light's shadow is the shared point PCSS kernel's. Omitted, the text is the 3x3 filter's.
   */
  softMaps?: boolean;
}
// BRDF: GGX D (Walter et al. 2007 eq. 33) and height-correlated Smith-GGX G2 (Heitz 2014, JCGT 3(2), eq. 99; KB6016), Schlick 1994 Fresnel, F0 0.04 and Lambert / pi
// (glTF 2.0 Appendix B). Roughness floor 0.045: the minimum perceptual roughness of the Filament design document, a
// published engine standard.
/**
 * WGSL for the clustered light loop in bind group `group`, for custom forward materials (`Clustered.pbr` and
 * `Clustered.shader` call it): the cluster bindings 4-7 and `clusterLighting(pixel, position, n, eye, base, roughness,
 * metal)`, which returns the summed radiance of the fragment's point and spot lights (times `intensityScale`).
 * @param shadow A `ClusteredShadow` hook (its `clusterShadow` darkens each light, and its `directionalShadow` and
 * `areaShadow` calls, when given, the directional and area lights), or `true` for the integrated maps.
 * @param area A `ClusteredArea` hook; its `clusterAreaLighting` is added to the result.
 * @param integratedShadows Also sample the integrated maps of `ClusteredOptions.shadows` (bindings 28-30).
 * @param decay Use the `decay`/`angle` light terms (some light set them) instead of the inverse-square ones.
 * @param receive Declare `clusterReceive`, which a core mesh with `receiveShadow` false sets to skip shadows.
 */
export function clusteredSampling(
  group: number,
  shadow?:
    | boolean
    | {
        declarations(group: number): string;
        readonly directionalShadow?: string;
        readonly areaShadow?: string;
        readonly shapeShadow?: string;
      },
  area?: { declarations(group: number, shadow?: string): string },
  integratedShadows = false,
  decay = false,
  receive = false,
  { directional, terms = [], shapes, stochastic, contact, sized = false, bounce, softMaps = false }: ClusteredSamplingHooks = {},
): string {
  const shadows = shadow === true || integratedShadows,
    hook = typeof shadow === 'object' ? shadow : undefined,
    // A core mesh with receiveShadow false sets clusterReceive false before calling clusterLighting.
    term = (call: string) => (receive ? `*select(1.0,${call},clusterReceive)` : '*' + call),
    directionalShadow = hook?.directionalShadow,
    areaShadow = hook?.areaShadow,
    sampled = !!(hook || shadows) && stochastic,
    visibility =
      (hook ? term('clusterShadow(light,position,n)') : '') +
      (shadows ? term('clusterShadowVisibility(light,position,n)') : ''),
    point = `${terms.length || sampled || contact ? 'let index=clusterIndices[cell*1024u+j];let light=clusterLights[index];' : 'let light=clusterLights[clusterIndices[cell*1024u+j]];'}let delta=light.positionRange.xyz-position;let distance=length(delta);
    if(distance>=light.positionRange.w){continue;}let l=delta/max(distance,0.0001);let h=(v+l)/max(length(v+l),0.0001);
    let nl=clamp(dot(n,l),0.0,1.0);let nh=clamp(dot(n,h),0.0,1.0);let vh=clamp(dot(v,h),0.0,1.0);
    let d=${ggxD};
    let g=${smithGCorrelated};
    let f0=mix(dielectricF0,base,metal);let fresnel=f0+(mix(dielectricF90,1.0,metal)-f0)*pow(1-vh,5.0);
    ${decay ? decayTerms : legacyTerms}`,
    head = sized ? sphereTerms(point) : point,
    start =
      '\n  let v=normalize(eye-position);let nv=clamp(dot(n,v),0.0001,1.0);let a=max(roughness,0.045)*max(roughness,0.045);let a2=a*a;',
    radiance = `${clusterBrdf}*nl*light.colorIntensity.rgb*light.colorIntensity.w*falloff*cone${terms.map((t) => '*' + t.term).join('')}${contact ? term(contact.term) : ''}`;
  const code =
    declarations(group, sized) +
    (sized ? sphereMath : '') +
    (hook ? hook.declarations(group) : '') +
    (area ? (areaShadow ? area.declarations(group, term(areaShadow)) : area.declarations(group)) : '') +
    (directional ? directional.declarations(group) : '') +
    terms.map((t) => t.declarations(group)).join('') +
    (shapes ? shapes.declarations(group, hook?.shapeShadow ? term(hook.shapeShadow) : undefined) : '') +
    (sampled ? sampled.declarations(group) : '') +
    (contact ? contact.declarations(group) : '') +
    (bounce ? bounce.declarations(group) : '') +
    /* wgsl */ `
@group(${group}) @binding(6) var<storage,read> clusterCounts:array<u32>;
@group(${group}) @binding(7) var<storage,read> clusterIndices:array<u32>;${receive ? '\nvar<private> clusterReceive=true;' : ''}
fn clusterLighting(pixel:vec2f,position:vec3f,n:vec3f,eye:vec3f,base:vec3f,roughness:f32,metal:f32,dielectricF0:vec3f,dielectricF90:f32)->vec3f {
${
  sampled
    ? sampled.lighting(
        clusterCell('position') + start,
        head,
        radiance,
        visibility,
        `(${hook ? 'light.params.z>=1.0' : 'false'}||${shadows ? 'light.params.w>=1.0' : 'false'})${receive ? '&&clusterReceive' : ''}`,
      )
    : `${/* @__PURE__ */ clusterCell('position')}${start}
  for(var j=0u;j<count;j++){
    ${head}
    result+=${radiance}${visibility};
  }`
}${directional ? directionalLoop(directionalShadow ? term(directionalShadow) : '') : ''}
  return ${area || shapes || bounce ? `(result${area ? '+clusterAreaLighting(position,n,v,nv,base,roughness,metal,dielectricF0,dielectricF90)' : ''}${shapes ? '+clusterShapeLighting(position,n,v,nv,base,roughness,metal,dielectricF0,dielectricF90)' : ''}${bounce ? '+clusterBounceLighting(position,n,base,metal)' : ''})` : 'result'}*clusterFrame.intensity.x;
}`;
  return shadows ? localShadowSampling(group, softMaps) + code : code;
}

// Integrated point/spot shadow maps: 3x3 PCF (Reeves, Salesin & Cook 1987) with normal offset (Holbert 2011). While some
// light has a shadow radius (`soft`), each face also holds its radius' UV extent per unit depth (x, y), near and far, and
// settings.w its guard band; a face whose guard band is above 0 is filtered by the point PCSS kernel LocalShadows uses
// (pcss.ts), on this map's standard depth (near 0, far 1) with the face's depth bias, and the others keep the 3x3 filter.
/** Bindings 8/9 are already used by optional camera, sky and terrain effects. */
function localShadowSampling(group: number, soft = false): string {
  return /* wgsl */ `
struct ClusterShadowFace {matrix:mat4x4f,settings:vec4f${soft ? ',soft:vec4f' : ''}}
@group(${group}) @binding(28) var<storage,read> clusterShadowFaces:array<ClusterShadowFace>;
@group(${group}) @binding(29) var clusterShadowMap:texture_depth_2d_array;
@group(${group}) @binding(30) var clusterShadowSampler:sampler_comparison;
fn clusterShadowFace(direction:vec3f)->u32 {
  let axis=abs(direction);
  if(axis.x>=axis.y&&axis.x>=axis.z){return select(1u,0u,direction.x>=0.0);}
  if(axis.y>=axis.z){return select(3u,2u,direction.y>=0.0);}
  return select(5u,4u,direction.z>=0.0);
}
fn clusterShadowVisibility(light:ClusterLight,position:vec3f,normal:vec3f)->f32 {
  if(light.params.w<1.0){return 1.0;}
  var layer=(u32(light.params.w)-1u)*6u;
  let settings=clusterShadowFaces[layer].settings;
  let receiver=position+normal/max(length(normal),0.000001)*settings.y;
  if(light.params.y<0.5||settings.z>0.5){layer+=clusterShadowFace(receiver-light.positionRange.xyz);}
  let face=clusterShadowFaces[layer];
  let clip=face.matrix*vec4f(receiver,1);
  if(clip.w<=0.0){return 1.0;}
  let projected=clip.xyz/clip.w;
  let uv=projected.xy*vec2f(0.5,-0.5)+0.5;
  let reference=projected.z-face.settings.x;
  if(any(uv<vec2f(0))||any(uv>vec2f(1))||reference<=0.0||reference>=1.0){return 1.0;}
${soft ? '  if(face.settings.w>0.0){return clusterMapSoftShadow(face.matrix,receiver,normal/max(length(normal),0.000001),clip.w,uv,projected.z,i32(layer),length(receiver-light.positionRange.xyz));}\n' : ''}  let dimensions=vec2f(textureDimensions(clusterShadowMap));let texel=1.0/dimensions;
  var visibility=0.0;
  for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
    let sampleUV=clamp(uv+vec2f(f32(x),f32(y))*texel,texel*0.5,vec2f(1)-texel*0.5);
    visibility+=textureSampleCompareLevel(clusterShadowMap,clusterShadowSampler,sampleUV,i32(layer),reference);
  }}
  return visibility/9.0;
}
` + (soft ? softMapShadow : '');
}
const softMapShadow =
  pcssTurn('clusterShadowGolden', 'clusterShadowTurn') +
  pointPcss({
    head: 'fn clusterMapSoftShadow(m:mat4x4f,p:vec3f,n:vec3f,w:f32,uv:vec2f,z:f32,layer:i32,distance:f32)->f32',
    data: 'let face=clusterShadowFaces[u32(layer)];let s=vec3f(face.soft.xy,face.settings.w);let d=face.soft.zw;let smallest=1.5/f32(textureDimensions(clusterShadowMap).x);let r=z-face.settings.x;',
    map: 'clusterShadowMap',
    sampler: 'clusterShadowSampler',
    turn: 'clusterShadowTurn',
    golden: 'clusterShadowGolden',
    reversed: false,
    reference: 'r',
  });
