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
export function leafStage(code: string, over: readonly number[], crown = false, baked = false): string {
  if (!code.includes('let direct=') || !code.includes('shadowLit(direct,')) return code;
  const through = `vec3f(${over.map((v) => v.toFixed(6)).join(',')})`,
    // A ring of `textures.bakedNormals` draws boards that stand for the leaves of a slab of crown, each leaf at its own
    // angle: the light through them is the mean of max(-f . l, 0) over leaves facing the viewer at every angle (the
    // spherical leaf angle distribution the crown's own extinction takes), (1 - v . l) / 4, not the board's own face.
    // Judged by the board's face, a far conifer's vertical cards lit from behind the camera passed nothing (their planes
    // part the eye and the sun only within the 17 degrees between them about the axis) where the near ring's needles
    // passed 0.003 (KB-SCATTER-BAKEDLEAF1).
    lobe = baked ? '(1.0-dot(v,l))*0.25' : 'max(-dot(face,l),0.0)';
  return (
    `fn scatterLeaf(p:vec3f,v:vec3f,l:vec3f,color:vec3f,metal:f32${crown ? ',crown:vec3f,card:vec4f,at:vec3f' : ''})->vec3f {let c=cross(dpdx(p),dpdy(p));let face=c*(select(-1.0,1.0,dot(c,v)>=0.0)*inverseSqrt(max(dot(c,c),1e-37)));` +
    (crown
      ? // The card's own mass: its normal is the even blend of its face and the way out of the mass, so the way out is
        // the face mirrored about it; a shell leaf's chord toward the sun is the diameter times -out.l. With the
        // envelope's path, the chance the card's line to the sun is open (`scatterCrownLit`).
        'let n=normalize(crown);let side=face*select(-1.0,1.0,dot(face,n)>=0.0);let out=2.0*dot(n,side)*n-side;' +
        `let lobe=${lobe}*scatterCrownLit(at,card,out,l);`
      : `let lobe=${lobe};`) +
    `return min(color*${through},max(vec3f(1)-color,vec3f(0)))*(0.96*(1.0-metal)*lobe/3.14159265);}\n` +
    lightSide(code).replace(
      'let direct=',
      `let direct=scatterLeaf(i.position,v,l,i.color,i.material.y${crown ? ',i.crownOut,i.crownCard,i.crownAt' : ''})+`,
    )
  );
}

/**
 * A crown of leaf cards for `ScatterOptions.crownLight`: its envelope about the instance's up axis (an ellipsoid, or a
 * cone for a conifer), the sun's extinction inside it and the optical depth of one of its foliage masses. Metres at instance scale 1; the optical depth of a path
 * does not change with scale (leaf area grows as the square of it, volume as the cube, the path as the scale).
 */
export interface ScatterCrownLight {
  /** Height of the envelope's centre (half way up it) above the instance's root, 0 to 1,000. */
  height: number;
  /**
   * The envelope's horizontal and vertical semi-axes, each above 0 and up to 1,000: an ellipsoid's, or a cone's radius
   * at its base and half its height.
   */
  radius: readonly [number, number];
  /**
   * The envelope's shape: 'ellipsoid' (a broadleaf crown) or 'cone' (a conifer's, its tip `radius[1]` above `height` and
   * its base as far below). Default 'ellipsoid'.
   */
  shape?: 'ellipsoid' | 'cone';
  /**
   * A cone's radius at its top over its radius at its base, 0 to 1: above 0 a blunt crown's frustum, 1 a cylinder.
   * Default 0 (a pointed cone); an ellipsoid takes none.
   */
  tip?: number;
  /** Extinction per metre of path inside the envelope (G x clumping x leaf area density), 0 to 100. */
  extinction: number;
  /**
   * Optical depth of a foliage mass along its diameter (G x the leaf area density inside it x its diameter), 0 to 20.
   * Each card's normal must be the even blend of its face and the direction out of its mass, as
   * `@margoengine/procedural`'s broadleaf cards are. Default 0: no mass term.
   */
  mass?: number;
  /**
   * The size of the crown's clumps in metres, above 0 and up to 1,000: the leaves of one clump stand in a sunfleck
   * together or not, so a near crown shows lit clumps; one under a few pixels draws the mean instead, so a far crown
   * shows no speckle. Default a third of `radius[0]`.
   */
  clump?: number;
}

const within = (v: number, low: number, high: number): boolean => Number.isFinite(v) && v >= low && v <= high;

/**
 * The crown's two material vectors (height, radii, extinction; mass depth, the cone's tip or -1 for an ellipsoid,
 * clump), or undefined when unset.
 */
export function crownLightValues(crown: ScatterCrownLight | undefined, leaf: boolean): Float32Array | undefined {
  if (crown === undefined) return undefined;
  if (typeof crown !== 'object' || crown === null) throw new TypeError('Scatter crownLight must be an options object');
  const { height, radius, extinction, mass = 0, shape = 'ellipsoid', tip = 0 } = crown,
    clump = crown.clump ?? (Array.isArray(radius) ? radius[0] / 3 : NaN);
  if (
    !within(height, 0, 1000) ||
    !Array.isArray(radius) ||
    radius.length !== 2 ||
    !radius.every((r) => within(r, 0, 1000) && r > 0) ||
    !within(extinction, 0, 100) ||
    !within(mass, 0, 20) ||
    !(within(clump, 0, 1000) && clump > 0) ||
    (shape !== 'ellipsoid' && shape !== 'cone') ||
    !within(tip, 0, 1) ||
    (shape === 'ellipsoid' && tip !== 0)
  )
    throw new RangeError(
      "Scatter crownLight needs a height of 0-1000, two radii and a clump above 0 and up to 1000, an extinction of 0-100, a mass of 0-20, a shape of 'ellipsoid' or 'cone' and a cone's tip of 0-1",
    );
  if (!leaf) throw new RangeError('Scatter crownLight dims the light through leaves; it needs leafTransmission on');
  return new Float32Array([height, radius[0], radius[1], extinction, mass, shape === 'cone' ? tip : -1, clump, 0]);
}

/**
 * The sun's beam that reaches a leaf through its own crown, Beer-Lambert's law over the path to the envelope's sunlit
 * side: exp(-extinction x s), s the length of the ray from the point toward the sun inside the envelope (0 for a leaf
 * on the sunlit side, or outside the crown with the sun away from it). A cone (the conifer crowns of T. Kuuluvainen and
 * T. Pukkala, "Effect of crown shape and tree distribution on the spatial distribution of shade", Agricultural and
 * Forest Meteorology 40(3), 1987, 215-231, https://doi.org/10.1016/0168-1923(87)90060-8), or with a `tip` the frustum
 * of a blunt one, is the solid x^2 + z^2 <= (k0 - k1 y)^2, k1 = (1 - tip) / 2 and k0 = 1 - k1, between y = -1 and 1
 * in units of its radii: the ray's interval inside that slab clipped by the quadratic's (below the apex the solid is
 * convex, so one interval). The ray is turned into the instance's own frame
 * by the inverse of the pose's yaw and tilt (`scatterTurn`). The turbid-medium crown of J. M. Norman and J. M. Welles,
 * "Radiative transfer in an array of canopies", Agronomy Journal 75(3), 1983, 481-488,
 * https://doi.org/10.2134/agronj1983.00021962007500030016x.
 */
export const crownLightShader = /* wgsl */ `
fn scatterUnturn(v:vec3f,c:f32,s:f32,up:vec3f)->vec3f {
 let k=vec3f(up.z,0,-up.x);let r=v*up.y-cross(k,v)+k*dot(k,v)/(1.0+up.y);
 return vec3f(c*r.x-s*r.z,r.y,s*r.x+c*r.z);
}
fn scatterCrownHash(a:vec3u,b:vec4u)->f32 {
 var x=(a.x*0x8da6b343u)^(a.y*0xd8163841u)^(a.z*0xcb1ab31fu)^(b.x*0x27d4eb2du)^(b.y*0x165667b1u)^(b.z*0x9e3779b9u)^(b.w*0x85ebca6bu);
 x=(x^(x>>16u))*0x7feb352du;x=(x^(x>>15u))*0x846ca68bu;x=x^(x>>16u);return f32(x)/4294967296.0;
}
fn scatterCrownSun(l:vec3f,p:vec3f,crown:vec4f,tip:f32)->f32 {
 let r=vec3f(crown.y,crown.z,crown.y);let q=(p-vec3f(0,crown.x,0))/r;let d=l/r;
 if(tip<0.0){
  let a=dot(d,d);let b=dot(q,d);let disc=b*b-a*(dot(q,q)-1.0);
  if(disc<=0.0){return 1.0;}
  let root=sqrt(disc);
  return exp(-crown.w*max(max((root-b)/a,0.0)-max((-root-b)/a,0.0),0.0));
 }
 let e=select(d.y,1e-6,abs(d.y)<1e-6);let u=(-1.0-q.y)/e;let w=(1.0-q.y)/e;var t0=min(u,w);var t1=max(u,w);
 let k=0.5-0.5*tip;let h=1.0-k-k*q.y;let a0=d.x*d.x+d.z*d.z-k*k*d.y*d.y;let a=select(a0,1e-9,abs(a0)<1e-9);
 let b=q.x*d.x+q.z*d.z+k*h*d.y;let disc=b*b-a*(q.x*q.x+q.z*q.z-h*h);
 if(disc<0.0){if(a>0.0){return 1.0;}}else{
  let root=sqrt(disc);let lo=min((-b-root)/a,(-b+root)/a);let hi=max((-b-root)/a,(-b+root)/a);
  if(a>0.0){t0=max(t0,lo);t1=min(t1,hi);}else if(t0<=lo){t1=min(t1,lo);}else{t0=max(t0,hi);}
 }
 return exp(-crown.w*max(t1-max(t0,0.0),0.0));
}
`;

/**
 * The chance a leaf's line to the sun is open, per fragment so a large card (an imposter's) takes its own point's path:
 * the envelope's transmittance at `at` (the instance's own frame) toward `card.xyz` (the sun there) times the mass
 * term, then a sunfleck per clump: the clump's number `card.w` against it gives lit or not, which holds while the clump
 * spans 8 pixels and fades to the chance itself by 2. Either way the mean over clumps is the chance, so the crown's
 * light holds and only a far crown loses the speckle it cannot show (one pixel samples many clumps: the pixel's
 * expected value is the mean).
 */
const crownLitShader = (slot: number): string => /* wgsl */ `
fn scatterCrownLit(at:vec3f,card:vec4f,out:vec3f,l:vec3f)->f32 {
 let m=material[${slot + 1}];let px=m.z/max(max(length(dpdx(at)),length(dpdy(at))),1e-9);
 let t=scatterCrownSun(card.xyz,at,material[${slot}],m.y)*exp(-m.x*max(-dot(out,l),0.0));
 return mix(t,select(0.0,1.0,card.w<t),smoothstep(2.0,8.0,px));
}
fn scatterCrownSide(p:vec3f,eye:vec3f,blend:vec3f)->vec3f {
 let c=cross(dpdx(p),dpdy(p));let face=c*(select(-1.0,1.0,dot(c,eye-p)>=0.0)*inverseSqrt(max(dot(c,c),1e-37)));
 let n=normalize(blend);let side=face*select(-1.0,1.0,dot(face,n)>=0.0);let b=face+2.0*dot(n,side)*n-side;
 return select(face,normalize(b),dot(b,b)>1e-6);
}
fn scatterCrownSees(at:vec3f,turn:vec4f,r:vec3f)->f32 {
 let up=vec3f(turn.z,sqrt(max(1.0-turn.z*turn.z-turn.w*turn.w,0.0)),turn.w);
 return scatterCrownSun(scatterUnturn(r,turn.x,turn.y,up),at,material[${slot}],material[${slot + 1}].y);
}
`;

/**
 * A lit scatter shader with the crown's sunlight (`ScatterOptions.crownLight`) on its leaf light: four varyings from
 * `location`, written by the vertex stage, and material vectors `slot` and `slot + 1`, which the shader's material
 * array is grown to hold: the card's own normal turned into the world, the sun in the instance's own frame with the
 * clump's number (one per clump cell of the vertex, the same every frame), the point in that frame, and the instance's
 * turn (its yaw's cosine and sine, its up axis's x and z). A shader without the leaf light keeps its text.
 *
 * A card's shading normal is the even blend of the face the viewer sees and the way out of its mass, from either side
 * (`scatterCrownSide`): the way out is the stored normal mirrored about its own face, as `leafStage` reads it. A double-
 * sided draw's flipped normal turned a card seen from behind into its mass, so a crown's outer cards seen from their
 * other side shaded as if they faced its centre and missed the sun that lights their side (KB-SCATTER-CROWNBACK1).
 * With `baked` (a ring of `textures.bakedNormals`) the face as drawn stays the base normal: the ring's normal map
 * already holds the crown's blend about each board's plane, and bending the crown blend by it again turned the far
 * boards away from the eye (KB-PROCEDURAL-BOARDSPEC1).
 *
 * The sky's reflection (`margoAmbient`, Sky's split sum) is dimmed as the sun is, along the reflected ray: a leaf
 * mirrors the sky it sees, and inside a crown that ray crosses the crown's own leaves (Beer-Lambert over the envelope's
 * path, `scatterCrownSees`). The card's own mass is not on that ray: the shading normal n is the bisector of the seen
 * face and the way out, so reflect(-v, n) leaves along the way out at least as far as v meets the seen face (out . r =
 * v . face >= 0), and a normal-mapped far board, whose texel normal is that bisector baked, shows the same; dimming it
 * along the board's own plane instead darkened the far boards' sky reflection to about 0.6 where the near cards keep 1
 * (KB-PROCEDURAL-BAKEBACK1). The contact stage's sky factor is the hemisphere's mean and
 * stays on both parts; the specular part (`skyLighting` with a black albedo: core's dielectric F0 and Karis's split
 * sum, exact for the metal-free leaves) loses what the ray's path keeps out (KB-SCATTER-LEAFSKYSPEC1). Specular
 * occlusion from a visibility estimate: S. Lagarde and C. de Rousiers, "Moving Frostbite to Physically Based
 * Rendering 3.0", SIGGRAPH 2014 course notes, section 4.10.2; J. Jimenez, X. Wu, A. Pesce and A. Jarabo, "Practical
 * Real-Time Strategies for Accurate Indirect Occlusion", SIGGRAPH 2016 course notes; the path's optical depth is the
 * turbid crown of Norman and Welles 1983 cited above.
 */
export function crownLightStage(code: string, location: number, slot: number, baked = false): string {
  const start = code.indexOf('@vertex fn vertex'),
    at = code.indexOf('@fragment fn fragment'),
    end = /return o;\s*\}/;
  if (!code.includes('i.crownOut')) return code;
  if (start < 0 || at < start || !end.test(code.slice(start, at)) || !code.includes('@location(3) material:vec4f'))
    throw new TypeError('Scatter crownLight needs the lit shader it was written for');
  const line =
    'let crownUp=normalize(mix(vec3f(0,1,0),scatterGround(data.rotation.y),material[3].x));' +
    'let crownC=cos(data.rotation.x);let crownS=sin(data.rotation.x);' +
    'o.crownOut=scatterTurn(n,crownC,crownS,crownUp);o.crownAt=p;o.crownTurn=vec4f(crownC,crownS,crownUp.x,crownUp.z);' +
    // One number a clump, the same every frame (its cell in the crown, its instance's root and scale).
    `o.crownCard=vec4f(scatterUnturn(frame.light.xyz,crownC,crownS,crownUp),scatterCrownHash(bitcast<vec3u>(vec3i(floor(p/material[${slot + 1}].z))),bitcast<vec4u>(data.position)));`;
  return (
    crownLightShader +
    crownLitShader(slot) +
    code
      .slice(0, start)
      .replace(
        '@location(3) material:vec4f',
        `@location(3) material:vec4f,@location(${location}) crownOut:vec3f,@location(${location + 1}) @interpolate(flat) crownCard:vec4f,@location(${location + 2}) crownAt:vec3f,@location(${location + 3}) @interpolate(flat) crownTurn:vec4f`,
      )
      .replace(
        /material:array<vec4f,(\d+)>/,
        (_, n: string) => `material:array<vec4f,${Math.max(Number(n), slot + 2)}>`,
      ) +
    code.slice(start, at).replace(end, line + 'return o;\n}') +
    code
      .slice(at)
      .replace(
        'normalize(i.normal)*select(-1.0,1.0,facing)',
        baked ? 'normalize(i.normal)*select(-1.0,1.0,facing)' : 'scatterCrownSide(i.position,frame.eye.xyz,i.normal)',
      )
      .replace(
        /let margoAmbient=(skyLighting\(|scatterSkyLobe\(surfLobe,)n,v,[^,]+,[^,]+,([^,]+),([^;]+)\);/,
        (sky, call: string, rough: string, rest: string) =>
          `${sky.slice(0, -1)}-${call}n,v,vec3f(0.0),0.0,${rough},${rest})*(1.0-scatterCrownSees(i.crownAt,i.crownTurn,reflect(-v,n)));`,
      )
  );
}
