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
export function leafStage(code: string, over: readonly number[], crown = false): string {
  if (!code.includes('let direct=') || !code.includes('shadowLit(direct,')) return code;
  const through = `vec3f(${over.map((v) => v.toFixed(6)).join(',')})`;
  return (
    `fn scatterLeaf(p:vec3f,v:vec3f,l:vec3f,color:vec3f,metal:f32${crown ? ',crown:vec4f,card:vec2f' : ''})->vec3f {let c=cross(dpdx(p),dpdy(p));let face=c*(select(-1.0,1.0,dot(c,v)>=0.0)*inverseSqrt(max(dot(c,c),1e-37)));` +
    (crown
      ? // The card's own mass: its normal is the even blend of its face and the way out of the mass, so the way out is
        // the face mirrored about it; a shell leaf's chord toward the sun is the diameter times -out.l. The product
        // with the envelope's is the chance the card's line to the sun is open, and the card is in a sunfleck or not.
        'let n=normalize(crown.xyz);let side=face*select(-1.0,1.0,dot(face,n)>=0.0);let out=2.0*dot(n,side)*n-side;' +
        'let lobe=max(-dot(face,l),0.0)*select(0.0,1.0,card.y<crown.w*exp(-card.x*max(-dot(out,l),0.0)));'
      : 'let lobe=max(-dot(face,l),0.0);') +
    `return min(color*${through},max(vec3f(1)-color,vec3f(0)))*(0.96*(1.0-metal)*lobe/3.14159265);}\n` +
    lightSide(code).replace(
      'let direct=',
      `let direct=scatterLeaf(i.position,v,l,i.color,i.material.y${crown ? ',i.crownOut,i.crownCard' : ''})+`,
    )
  );
}

/**
 * A crown of leaf cards for `ScatterOptions.crownLight`: its envelope about the instance's up axis, the sun's extinction
 * inside it and the optical depth of one of its foliage masses. Metres at instance scale 1; the optical depth of a path
 * does not change with scale (leaf area grows as the square of it, volume as the cube, the path as the scale).
 */
export interface ScatterCrownLight {
  /** Height of the envelope's centre above the instance's root, 0 to 1,000. */
  height: number;
  /** Horizontal and vertical semi-axes of the ellipsoid envelope, each above 0 and up to 1,000. */
  radius: readonly [number, number];
  /** Extinction per metre of path inside the envelope (G x clumping x leaf area density), 0 to 100. */
  extinction: number;
  /**
   * Optical depth of a foliage mass along its diameter (G x the leaf area density inside it x its diameter), 0 to 20.
   * Each card's normal must be the even blend of its face and the direction out of its mass, as
   * `@margoengine/procedural`'s broadleaf cards are. Default 0: no mass term.
   */
  mass?: number;
}

const within = (v: number, low: number, high: number): boolean => Number.isFinite(v) && v >= low && v <= high;

/** The crown's two material vectors (height, radii, extinction; mass depth), or undefined when unset. */
export function crownLightValues(crown: ScatterCrownLight | undefined, leaf: boolean): Float32Array | undefined {
  if (crown === undefined) return undefined;
  if (typeof crown !== 'object' || crown === null) throw new TypeError('Scatter crownLight must be an options object');
  const { height, radius, extinction, mass = 0 } = crown;
  if (
    !within(height, 0, 1000) ||
    !Array.isArray(radius) ||
    radius.length !== 2 ||
    !radius.every((r) => within(r, 0, 1000) && r > 0) ||
    !within(extinction, 0, 100) ||
    !within(mass, 0, 20)
  )
    throw new RangeError(
      'Scatter crownLight needs a height of 0-1000, two radii above 0 and up to 1000, an extinction of 0-100 and a mass of 0-20',
    );
  if (!leaf) throw new RangeError('Scatter crownLight dims the light through leaves; it needs leafTransmission on');
  return new Float32Array([height, radius[0], radius[1], extinction, mass, 0, 0, 0]);
}

/**
 * The sun's beam that reaches a leaf through its own crown, Beer-Lambert's law over the path to the envelope's sunlit
 * side: exp(-extinction x s), s the length of the ray from the vertex toward the sun inside the ellipsoid (0 for a leaf
 * on the sunlit side, or outside the crown with the sun away from it). The ray is turned into the instance's own frame
 * by the inverse of the pose's yaw and tilt (`scatterTurn`). The turbid-medium crown of J. M. Norman and J. M. Welles,
 * "Radiative transfer in an array of canopies", Agronomy Journal 75(3), 1983, 481-488,
 * https://doi.org/10.2134/agronj1983.00021962007500030016x.
 */
const crownLightShader = /* wgsl */ `
fn scatterUnturn(v:vec3f,c:f32,s:f32,up:vec3f)->vec3f {
 let k=vec3f(up.z,0,-up.x);let r=v*up.y-cross(k,v)+k*dot(k,v)/(1.0+up.y);
 return vec3f(c*r.x-s*r.z,r.y,s*r.x+c*r.z);
}
fn scatterCrownHash(a:vec3u,b:vec4u)->f32 {
 var x=(a.x*0x8da6b343u)^(a.y*0xd8163841u)^(a.z*0xcb1ab31fu)^(b.x*0x27d4eb2du)^(b.y*0x165667b1u)^(b.z*0x9e3779b9u)^(b.w*0x85ebca6bu);
 x=(x^(x>>16u))*0x7feb352du;x=(x^(x>>15u))*0x846ca68bu;x=x^(x>>16u);return f32(x)/4294967296.0;
}
fn scatterCrownSun(l:vec3f,p:vec3f,crown:vec4f)->f32 {
 let r=vec3f(crown.y,crown.z,crown.y);let q=(p-vec3f(0,crown.x,0))/r;let d=l/r;
 let a=dot(d,d);let b=dot(q,d);let disc=b*b-a*(dot(q,q)-1.0);
 if(disc<=0.0){return 1.0;}
 let root=sqrt(disc);
 return exp(-crown.w*max(max((root-b)/a,0.0)-max((-root-b)/a,0.0),0.0));
}
`;

/**
 * A lit scatter shader with the crown's sunlight (`ScatterOptions.crownLight`) on its leaf light: two varyings from
 * `location`, written by the vertex stage from material vectors `slot` and `slot + 1`, which the shader's material
 * array is grown to hold: the card's own normal turned into the world with the envelope's transmittance, and the mass
 * depth. A shader without the leaf light keeps its text.
 */
export function crownLightStage(code: string, location: number, slot: number): string {
  const start = code.indexOf('@vertex fn vertex'),
    at = code.indexOf('@fragment fn fragment'),
    end = /return o;\s*\}/;
  if (!code.includes('i.crownOut')) return code;
  if (start < 0 || at < start || !end.test(code.slice(start, at)) || !code.includes('@location(3) material:vec4f'))
    throw new TypeError('Scatter crownLight needs the lit shader it was written for');
  const line =
    'let crownUp=normalize(mix(vec3f(0,1,0),scatterGround(data.rotation.y),material[3].x));' +
    'let crownC=cos(data.rotation.x);let crownS=sin(data.rotation.x);' +
    `o.crownOut=vec4f(scatterTurn(n,crownC,crownS,crownUp),scatterCrownSun(scatterUnturn(frame.light.xyz,crownC,crownS,crownUp),p,material[${slot}]));` +
    // One number a card, the same at its corners (its own normal) and every frame (its instance's root and scale).
    `o.crownCard=vec2f(material[${slot + 1}].x,scatterCrownHash(bitcast<vec3u>(n),bitcast<vec4u>(data.position)));`;
  return (
    crownLightShader +
    code
      .slice(0, start)
      .replace(
        '@location(3) material:vec4f',
        `@location(3) material:vec4f,@location(${location}) crownOut:vec4f,@location(${location + 1}) @interpolate(flat) crownCard:vec2f`,
      )
      .replace(/material:array<vec4f,(\d+)>/, (_, n: string) => `material:array<vec4f,${Math.max(Number(n), slot + 2)}>`) +
    code.slice(start, at).replace(end, line + 'return o;\n}') +
    code.slice(at)
  );
}
