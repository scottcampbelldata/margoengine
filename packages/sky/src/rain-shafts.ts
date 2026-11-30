// Rain shafts under a deck (`VolumetricClouds` `rain`), loaded by import() only when a layer has rain cells, so other
// clouds do not carry their WGSL. `volumetric-clouds` takes it through `loadRainShafts`, as it takes the storm field.
//
// The rain is a medium in the air under the base, marched along each view ray in the layer's air band. Its rate at a
// point is each cell's footprint at cloud base (an exponential mound, or HYCELL's Gaussian core in an exponential edge
// cut at the cell's threshold rate, as `PrecipitationField`'s `RainCell`: KB-SKY-SQUALLEDGE1; the cut mixed sideways
// over sqrt(2 K tau) as the water falls, Taylor 1922, so a curtain has no hard wall: KB-SKY-SQUALLWALL1) read where
// the water now passing that point left the base: tau = (base - h) / v seconds ago, at xz - (wind - cell velocity) tau
// (the fall streak trails downwind: the drift law of `@margoengine/weather` `PrecipitationField.sample`), with v the
// fall speed of the median drop of the strongest cell (Marshall and Palmer 1948 sizes, the Atlas, Srivastava and
// Sekhon 1973 fall-speed fit, as `rainFall` in `@margoengine/sky/weather`), and nothing under a cell's `reach` (virga
// that stops above the ground). A streak noise
// carried down the fall line breaks the shaft into curtains (`streaks`, 0 for an even shaft). Extinction is that of
// Marshall and Palmer's drops, N(D) = N0 exp(-L D) with N0 = 8000 per m^3 per mm and L = 4.1 R^-0.21 per mm, at the
// geometric-optics extinction efficiency 2: sigma = 2 (pi / 4) N0 2 / L^3 = pi N0 / L^3 (D in mm, 1e-6 m^2 per mm^2) =
// 3.647e-4 R^0.63 per metre (R in mm/h); a snow shaft (`precipitation: 'snow'`) takes 3.912 R / `snowVisibility`
// and the 1.0 m/s fall of the mean aggregate instead (`cloudShaftExtinction`, CLOUD_SNOW_FALL). The law's k and p ride
// in cells 1 and 2's spare floats. The
// drops scatter the light round them as the layer's mist does, isotropically: the ground's (the sky light's lower half
// and the ground lights at the drop's own place and height) and the deck's, and the sun's and moon's light diffused
// through the deck, which has lost its direction (a stratus deck is tens of optical depths thick). The share of the sun
// and moon that comes through the deck's gaps (1 - coverage) is still a beam, and the drops scatter it by their phase
// function (KB-SKY-SHAFTMOON1; until 2026-11-30 it was isotropic too, so a curtain took one light at every bearing to
// the moon): Henyey-Greenstein with the asymmetry of large drops, g 0.87 (geometric optics, J. E. Hansen and L. D.
// Travis, "Light scattering in planetary atmospheres", Space Sci. Rev. 16, 1974), or of snow crystals and aggregates,
// g 0.8 (A. Macke, J. Mueller and E. Raschke, "Single scattering properties of atmospheric ice crystals", J. Atmos.
// Sci. 53, 1996: 0.74 to 0.85 in the visible).
// The curtains' fall streaks (`streaks`) are a pattern the generating cell carries: a flake now at height h left the
// base tau seconds ago where cell 0 then stood, so the pattern is read in cell 0's frame at the same (wind - cell
// velocity) tau trail as the rate. Until 2026-11-30 (KB-SKY-SHAFTFIBRE1) it was read in the ground's frame at the wind's
// whole drift, wind times tau: for snow falling 1 m/s in a 22 m/s wind the streaks lay 22 to 1 off the vertical, flat
// layers across the sky, so a squall drew as banded haze and never as a hanging curtain.
// The steps grow with distance (cloudStepPower, the cloud march's spacing) from a second step of a quarter of the
// smallest cell or ground light radius, one stratified sample in each, and each step takes the ground lights' mean
// along its own ground track (cloudGroundTrack, the mist's closed form), so a small lit yard under the camera is
// sampled where its light changes rather than by one step in hundreds of metres (KB-SKY-RAINSTEP1).

/** What a layer needs to draw rain shafts: its WGSL. */
export interface RainShafts {
  /** WGSL of the rain march (replaces `//[rain-fns]` of the picture shader). */
  readonly fns: string;
  /** The WGSL lines that put the rain in front of the cloud (replace `//[rain-call]`). */
  readonly call: string;
}
/** The rain shafts' shader code. */
export function rainShafts(): RainShafts {
  return {
    fns: /* wgsl */ `
// 0.5 erfc(x / sqrt 2) (cloudNormalTail): Abramowitz and Stegun 7.1.26.
fn cloudNormalTail(x:f32)->f32 {
 let z=abs(x)*0.70710678;let t=1.0/(1.0+0.3275911*z);
 let y=t*(0.254829592+t*(-0.284496736+t*(1.421413741+t*(-1.453152027+t*1.061405429))))*exp(-z*z);
 return select(1.0-0.5*y,0.5*y,x>0.0);
}
// One cell's rate r metres from its centre (cloudCellRate): HYCELL's Gaussian core of 1/e radius g to r1 = g^2 / (2 a),
// the exponential edge of e-fold a beyond it, and the step to nothing at the edge rate e mixed over s metres.
fn cloudCellRate(r:f32,rate:f32,a:f32,g:f32,e:f32,s:f32)->f32 {
 var v=rate*exp(-r/a);
 if(g>0.0){let r1=g*g/(2.0*a);v=select(rate*exp(-(r1*r1)/(g*g)-(r-r1)/a),rate*exp(-(r*r)/(g*g)),r<=r1);}
 if(e<=0.0){return v;}
 if(s<=0.0){return select(v,0.0,v<e);}
 if(rate<=e){return 0.0;}
 let q=log(rate/e);var reach=a*q;
 if(g>0.0){let r1=g*g/(2.0*a);let k=r1*r1/(g*g);reach=select(r1+a*(q-k),g*sqrt(q),q<=k);}
 return v*cloudNormalTail((r-reach)/s);
}
fn cloudRainAt(p:vec2f,h:f32)->f32 {
 let base=clouds.rain[0].z;if(h>=base){return 0.0;}
 let tau=(base-max(h,0.0))/clouds.rain[0].w;var rate=0.0;
 for(var i=0u;i<8u;i++){
  let c=clouds.rainCells[2u*i];if(c.z<=0.0){break;}let m=clouds.rainCells[2u*i+1u];
  if(h<m.z){continue;}
  let o=p-c.xy-(clouds.rain[1].xy-m.xy)*tau;
  rate+=cloudCellRate(length(o),c.w,c.z,clouds.rainShape[i].x,clouds.rainShape[i].y,sqrt(2.0*clouds.rainShape[i].z*tau));
 }
 return rate;
}
fn cloudRain(d:vec3f,far:f32,jitter:f32)->vec4f {
 let e=clouds.eye.xyz;let low=clouds.rain[1].z;let high=clouds.rain[1].w;let altitude=cloudAltitude(clouds,e);
 let up=dot(d,normalize(vec3f(e.x,e.y+clouds.eye.w,e.z)))>0.0;var a=0.0;var b=0.0;
 if(altitude>=high){
  let hi=cloudShell(d,high);if(hi.x<=0.0){return vec4f(0,0,0,1);}a=hi.x;
  let lo=cloudShell(d,low);b=select(hi.y,lo.x,lo.x>0.0);
 } else if(altitude>=low){
  let lo=cloudShell(d,low);b=select(cloudShell(d,high).y,lo.x,lo.x>0.0);
 } else {
  if(!up){return vec4f(0,0,0,1);}a=cloudShell(d,low).y;b=cloudShell(d,high).y;
 }
 b=min(b,min(far,a+clouds.shape.z));if(b<=a){return vec4f(0,0,0,1);}
 let n=u32(clouds.rain[0].y);let nf=f32(n);let span=b-a;let power=cloudStepPower(span,nf,clouds.rainCells[1].w);
 let streaks=clouds.rain[2].x;let r=clouds.rain[2].y;
 let above=textureLoad(skyLight,vec2i(0,0),0).rgb*clouds.link.z;let sky=textureLoad(skyLight,vec2i(1,0),0).rgb+clouds.look.w*above;
 // Through the deck: rain[2].zw the whole share of the sun and moon that passes it, rainCells[7].w and [9].w the part
 // that passes its gaps as a beam (scattered by the drops' phase, asymmetry rainCells[11].w), the rest diffuse.
 let g=clouds.rainCells[11].w;let beamSun=clouds.rainCells[7].w;let beamMoon=clouds.rainCells[9].w;
 let sunShare=clouds.rain[2].z-beamSun+beamSun*cloudHG(dot(d,clouds.sun.xyz),g);
 let moonShare=clouds.rain[2].w-beamMoon+beamMoon*cloudHG(dot(d,clouds.moon.xyz),g);
 let lit=clouds.sunColor.rgb*clouds.sun.w*clouds.link.x*sunShare+clouds.moonColor.rgb*clouds.moon.w*clouds.link.y*moonShare*0.15;
 var transmittance=1.0;var light=vec3f(0);
 for(var k=0u;k<n;k++){
  let u=f32(k)/nf;let t0=a+span*select(pow(u,power),0.0,k==0u);let t1=a+span*pow(u+1.0/nf,power);let dt=t1-t0;
  let t=a+span*pow(max((f32(k)+jitter)/nf,1e-7),power);let p=e+d*t;let h=cloudAltitude(clouds,p);
  var rate=cloudRainAt(p.xz,h);if(rate<=0.0){continue;}
  if(streaks>0.0){
   let tau=(clouds.rain[0].z-max(h,0.0))/clouds.rain[0].w;
   let s=(p.xz-clouds.rainCells[0].xy-(clouds.rain[1].xy-clouds.rainCells[1].xy)*tau)/3000.0;
   let fibre=smoothstep(0.35,0.65,textureSampleLevel(erosionNoise,noiseSampler,vec3f(s.x,s.y,0.5),0.0).r);
   rate*=mix(1.0,2.0*fibre,streaks);
  }
  let sigma=clouds.rainCells[3].w*pow(rate,clouds.rainCells[5].w);let step=exp(-sigma*dt);
  let source=0.5*((1.0+r)*(sky+cloudGroundTrack((e+d*t0).xz,(e+d*t1).xz,max(h,0.0)))+(1.0-r)*above)+lit;
  light+=transmittance*(1.0-step)*source;transmittance*=step;
 }
 return vec4f(light,transmittance);
}
`,
    call: /* wgsl */ ` if(clouds.rain[0].x>0.0){let rain=cloudRain(d,sceneFar,fract(cloudHash3(vec3u(vec2u(i.position.xy),11u)).x+clouds.flags.y));light=rain.rgb+rain.a*light;opacity=1.0-rain.a*(1.0-opacity);}`,
  };
}
