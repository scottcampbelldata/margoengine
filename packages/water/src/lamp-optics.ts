// WGSL of the lamp-lit water medium (@margoengine/water/lamps), kept separate so the numerical GPU oracle runs the same
// functions as the pass (test/lamp-optics.browser.mjs). Every function takes its inputs as arguments.
//
// Model: the single-scattering underwater image of McGlamery 1980 ("A computer model for underwater camera systems",
// Proc. SPIE 208, 221-231) and Jaffe 1990 ("Computer modeling and the design of optimal underwater imaging systems",
// IEEE J. Oceanic Eng. 15(2), 101-111, doi:10.1109/48.50695): the direct image is the lamp-lit surface carried back
// through exp(-c R); backscatter is the single-scattered lamp light along the view ray,
//   L = sum over lamps of  integral beta(psi) I(theta) exp(-c (d + t)) / d^2 dt,
// with beta the volume scattering function (water after Morel 1974 plus Fournier-Forand particles), I the lamp's
// intensity in its beam direction, d the lamp-to-point distance and t the camera-to-point distance (Mobley 1994,
// "Light and Water: Radiative Transfer in Natural Waters", Academic Press, chapter 3 and 5 on the VSF and single
// scattering). The integral is taken with equiangular sampling (Kulla and Fajardo 2012, "Importance Sampling
// Techniques for Path Tracing in Participating Media", Computer Graphics Forum 31(4), EGSR): t = D + h tan(theta)
// turns dt / d^2 into d(theta) / h, so the inverse-square peak near the lamp is integrated exactly and the remaining
// integrand is smooth. Forward-scatter blur of the direct image (Jaffe's third term) is not modelled.
export const lampOptics = /* wgsl */ `
struct Lamp {position:vec4f,direction:vec4f,color:vec4f}
// Fournier-Forand phase function at cos(psi), parameters (nu, k, tail): Mobley, Sundman and Boss 2002 eq. 1-2.
fn forand(cosine:f32,f:vec3f)->f32 {
 let s=max(0.5*(1.0-cosine),6.25e-8);let d=f.y*s;let dn=exp(f.x*log(d));
 return (f.x*(1.0-d)-(1.0-dn)+(d*(1.0-dn)-f.x*(1.0-d))/s)/(12.566370614*(1.0-d)*(1.0-d)*dn)+f.z*(3.0*cosine*cosine-1.0);
}
// Morel 1974 pure water phase function, normalised over the sphere.
fn waterPhase(cosine:f32)->f32 {return (1.0+0.835*cosine*cosine)/(12.566370614*(1.0+0.835/3.0));}
// The lamp's radiant intensity toward unit direction w (from the lamp): colour times its cone. direction.w is
// cos(outer); color.w is cos(inner); an outer cosine below -1.5 marks an omnidirectional lamp.
fn lampIntensity(lamp:Lamp,w:vec3f)->vec3f {
 let along=dot(w,lamp.direction.xyz);let lo=lamp.direction.w;let hi=lamp.color.w;
 let cone=select(select(select(0.0,1.0,along>=lo),smoothstep(lo,hi,along),hi>lo),1.0,lo< -1.5);
 return lamp.color.rgb*cone;
}
// Single-scattered light of one lamp along origin + ray * t for t in ta..tb, medium attenuation c, water scattering bw,
// particle scattering bp with Fournier-Forand parameters f, in n equiangular samples offset by jitter (0..1).
// sin and cos on 0..pi/2 by their Taylor series to the 13th and 14th power (error below 6e-8): a GPU's built-in sin
// and cos may be off by 2^-11 in absolute terms (WGSL's bound), which near a ray that passes a lamp at millimetres is
// most of the value.
fn sinHalf(x:f32)->f32 {let y=x*x;return x*(1.0-y/6.0*(1.0-y/20.0*(1.0-y/42.0*(1.0-y/72.0*(1.0-y/110.0*(1.0-y/156.0))))));}
fn cosHalf(x:f32)->f32 {let y=x*x;return 1.0-y/2.0*(1.0-y/12.0*(1.0-y/30.0*(1.0-y/56.0*(1.0-y/90.0*(1.0-y/132.0*(1.0-y/182.0))))));}
// One side of the foot of the perpendicular from the lamp: |x| from near to far (0 <= near < far), x = side * |x|.
// gamma = atan(h / |x|) is the complement of the equiangular angle, so it is small and exact where theta nears pi/2.
fn lampSide(origin:vec3f,ray:vec3f,along:f32,h:f32,near:f32,far:f32,side:f32,lamp:Lamp,c:vec3f,bw:vec3f,bp:vec3f,f:vec3f,n:f32,jitter:f32)->vec3f {
 let g0=atan2(h,far);let g1=atan2(h,near);let step=(g1-g0)/n;var sum=vec3f(0);
 for(var i=0.0;i<n;i+=1.0){
  let g=g0+(i+jitter)*step;let s=sinHalf(g);let t=along+side*h*cosHalf(g)/s;let d=h/s;
  let p=origin+ray*t;let w=normalize(p-lamp.position.xyz);let cosine=dot(w,-ray);
  sum+=(bw*waterPhase(cosine)+bp*forand(cosine,f))*lampIntensity(lamp,w)*exp(-c*(d+t));
 }
 return sum*step/h;
}
fn lampScatter(origin:vec3f,ray:vec3f,ta:f32,tb:f32,lamp:Lamp,c:vec3f,bw:vec3f,bp:vec3f,f:vec3f,n:f32,jitter:f32)->vec3f {
 if(tb<=ta){return vec3f(0);}
 let to=lamp.position.xyz-origin;let along=dot(to,ray);let h=max(length(to-ray*along),0.001);
 let xa=ta-along;let xb=tb-along;
 if(xa>=0.0){return lampSide(origin,ray,along,h,xa,xb,1.0,lamp,c,bw,bp,f,n,jitter);}
 if(xb<=0.0){return lampSide(origin,ray,along,h,-xb,-xa,-1.0,lamp,c,bw,bp,f,n,jitter);}
 // The segment holds the foot: split the samples between the two sides by the angle each subtends.
 let back=atan2(-xa,h);let front=atan2(xb,h);let nb=clamp(round(n*back/(back+front)),1.0,max(n-1.0,1.0));
 return lampSide(origin,ray,along,h,0.0,-xa,-1.0,lamp,c,bw,bp,f,nb,jitter)
  +lampSide(origin,ray,along,h,0.0,xb,1.0,lamp,c,bw,bp,f,max(n-nb,1.0),jitter);
}
// Irradiance-weighted share of the lamp light that survives the lamp-to-surface path at point p with normal n: exact
// for one lamp; for several, each lamp's share is its unattenuated irradiance. 1 where no lamp reaches p.
fn lampPathWeight(p:vec3f,n:vec3f,lamp:Lamp,c:vec3f,acc:ptr<function,vec4f>,att:ptr<function,vec3f>) {
 let l=lamp.position.xyz-p;let d=max(length(l),0.001);let e=lampIntensity(lamp,-l/d)*max(dot(n,l/d),0.0)/(d*d);
 *acc+=vec4f(e,0);*att+=e*exp(-c*d);
}
// Radiance of a Lambertian sphere of albedo albedo averaged over its projected disc, under irradiance e at phase angle
// g (light-to-sphere-to-eye, cos g given): (2 / (3 pi)) albedo e (sin g + (pi - g) cos g) / pi.
fn lambertSphere(e:vec3f,albedo:f32,cosine:f32)->vec3f {
 let g=acos(clamp(cosine,-1.0,1.0));return e*albedo*0.21220659*(sin(g)+(3.14159265-g)*cos(g))*0.31830989;
}
`;
