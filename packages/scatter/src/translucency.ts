// Sunlight seen through thin leaves and blades, added to core's direct light, so the sun's shadows (and every other
// patch of that light) apply to it.
//
// Blades and ScatterInstances foliage take wrapped back-light translucency (C. Barre-Brisebois and M. Bouchard,
// "Approximating Translucency for a Fast, Cheap and Convincing Subsurface Scattering Look", GDC 2011): a surface facing
// away from the sun glows when the camera looks toward the sun, plus a wrapped term on the side away from it.
//
// Leaf cards take a diffuse transmission lobe. A leaf passes about as much visible light as it reflects, and sends it out
// of its other side nearly evenly in all directions: R. Habel, A. Kusternig and M. Wimmer, "Physically based real-time
// translucency for leaves", Eurographics Symposium on Rendering 2007, 253-263
// (https://cg.tuwien.ac.at/research/publications/2007/Habel_2007_RTT); L. Wang, W. Wang, J. Dorsey, X. Yang, B. Guo
// and H.-Y. Shum, "Real-time rendering of plant leaves", ACM Transactions on Graphics 24(3), 2005, 712-719
// (https://doi.org/10.1145/1073204.1073252); the thin-surface diffuse BTDF of the Khronos glTF extension proposal
// KHR_materials_diffuse_transmission. A leaf whose other side faces the sun adds
// albedo x T x (1 - F0) x max(-f.l, 0) / pi, T the leaf's transmittance over its reflectance, the transmitted albedo
// held to what the reflected one leaves of 1, and f the card's own face toward the viewer.
export const translucencyShader = /* wgsl */ `
fn foliageTranslucency(n:vec3f,v:vec3f,l:vec3f,occlusion:f32,strength:f32)->f32 {
 let back=pow(clamp(dot(v,-normalize(l+n*0.4)),0.0,1.0),4.0);let wrap=clamp((0.5-dot(n,l))/1.5,0.0,1.0);
 return strength*occlusion*(back+0.3*wrap)/3.14159265;
}
`;

/**
 * A green leaf's transmittance over its reflectance, linear RGB: the sycamore maple leaves of 40 ug/cm2 chlorophyll and
 * more of the ANGERS 2003 leaf optical properties database (grass blades take the same; see `GrassShape.transmittance`).
 */
export const leafTransmittance: readonly [number, number, number] = [1.0909, 1.1726, 0];

/**
 * Core's shadow lookup steps off the surface along the vertex normal. A surface lit from its other side steps toward the
 * sun instead, or it takes itself for a caster and the light through it is lost.
 */
export const lightSide = (code: string): string =>
  code.replace(
    // As the shadows patch leaves it: along the vertex normal, or the face the viewer sees where core's shader has one.
    /shadowLit\(direct,i\.position,i\.normal(\*select\(-1\.0,1\.0,facing\))?\)/,
    'shadowLit(direct,i.position,i.normal*select(-1.0,1.0,dot(i.normal,l)>=0.0))',
  );

/**
 * A lit colour stage with the light through thin leaves: `over` is transmittance over reflectance per channel. Light
 * passes a leaf only from one side to the other, so the lobe takes the face itself, from the screen derivatives of its
 * position, not the shading normal: a foliage card's normals lean out of its crown, and judged by them cards the sun
 * and the viewer saw from the same side glowed too, filling the shade between a crown's clusters (the shadowed oak
 * forest of the biome look check fell to 0.054 median luma texture, floor 0.062; by the face it holds 0.063). Only a
 * shader whose direct light the sun's shadows wrap takes it: without them nothing says whether the sun reaches a leaf's
 * far side, every card of a crown glows through, and the crown loses the shading that parts its clusters (the biome
 * look check's median tree luma texture fell from 0.069 to 0.054, floor 0.062). A shader without core's `direct` keeps
 * its text too.
 */
export function leafStage(code: string, over: readonly number[]): string {
  if (!code.includes('let direct=') || !code.includes('shadowLit(direct,')) return code;
  const through = `vec3f(${over.map((v) => v.toFixed(6)).join(',')})`;
  return (
    `fn scatterLeaf(p:vec3f,v:vec3f,l:vec3f,color:vec3f,metal:f32)->vec3f {let c=cross(dpdx(p),dpdy(p));let face=c*(select(-1.0,1.0,dot(c,v)>=0.0)*inverseSqrt(max(dot(c,c),1e-37)));return min(color*${through},max(vec3f(1)-color,vec3f(0)))*(0.96*(1.0-metal)*max(-dot(face,l),0.0)/3.14159265);}\n` +
    lightSide(code).replace('let direct=', 'let direct=scatterLeaf(i.position,v,l,i.color,i.material.y)+')
  );
}
