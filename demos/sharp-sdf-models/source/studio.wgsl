struct Studio {
  eye:vec4f,
  forward:vec4f,
  side:vec4f,
  vertical:vec4f,
  light:vec4f,
  lightRight:vec4f,
  lightUp:vec4f,
  settings:vec4f,
}
@group(0) @binding(0) var<uniform> studio:Studio;
@group(0) @binding(1) var shadowAtlas:texture_depth_2d;
struct Surface {
  @builtin(position) clip:vec4f,
  @location(0) world:vec3f,
  @location(1) normal:vec3f,
  @location(2) @interpolate(flat) material:f32,
  @location(3) bary:vec2f,
}
fn lightClip(p:vec3f)->vec3f {
  let center=p-vec3f(0,.18,0);
  return vec3f(dot(center,studio.lightRight.xyz)*1.04,dot(center,studio.lightUp.xyz)*1.04,
    .52-.47*dot(center,studio.light.xyz));
}
@vertex fn depthVertex(@location(0) p:vec3f)->@builtin(position) vec4f {
  return vec4f(lightClip(p),1);
}
@vertex fn vertex(@location(0) point:vec3f,@location(1) normal:vec3f,@location(2) material:f32,
  @location(3) bary:vec2f)->Surface {
  let d=point-studio.eye.xyz;
  return Surface(vec4f(dot(d,studio.side.xyz)/studio.side.w,dot(d,studio.vertical.xyz)/studio.vertical.w,
    .025,dot(d,studio.forward.xyz)),point,normal,material,bary);
}
fn shadow(p:vec3f,n:vec3f)->f32 {
  let cosine=dot(n,studio.light.xyz);
  let projected=lightClip(p+.00145*n);
  let outer=max(abs(projected.x),abs(projected.y));
  if(outer>.985||cosine<.035||projected.z<=0.0||projected.z>=.999){return 1;}
  let uv=projected.xy*vec2f(.5,-.5)+.5;
  let dimensions=vec2f(textureDimensions(shadowAtlas));
  let base=vec2i(uv*dimensions);
  let slope=vec2f(dot(n,studio.lightRight.xyz),-dot(n,studio.lightUp.xyz))*.94/
    (max(cosine,.16)*1.04);
  var lit=0.0;
  for(var y=-2;y<=2;y++){
    for(var x=-2;x<=2;x++){
      let tap=base+vec2i(x,y)*2;
      let v=textureLoad(shadowAtlas,tap,0);
      let offset=(vec2f(tap)+.5)/dimensions-uv;
      lit+=select(0.0,1.0,v>=.99995||projected.z+dot(slope,offset)-.00115<=v);
    }
  }
  let validity=1-smoothstep(.875,.985,outer);
  return 1-(1-lit/25.0)*.61*validity;
}
fn keySpecular(n:vec3f,l:vec3f,v:vec3f,width:f32)->f32 {
  return pow(max(dot(n,normalize(l+v)),0.0),width);
}
fn glaze(point:vec3f,n:vec3f,material:f32,v:vec3f,visibility:f32)->vec3f {
  let key=studio.light.xyz;
  let facing=max(0.0,dot(n,key));
  let cool=max(0.0,dot(n,normalize(vec3f(.73,.50,-.54))));
  let warm=max(0.0,dot(n,normalize(vec3f(.28,.38,.87))));
  let grazing=pow(1-max(dot(n,v),0.0),3.0);
  let coat=keySpecular(n,key,v,26.0)*.16+keySpecular(n,key,v,120.0)*.10;
  let marble=.004*sin(point.y*128.0+point.x*79.0+sin(point.z*99.9));
  let bone=vec3f(.86,.84,.755);
  let amber=vec3f(.77,.408,.177);
  let inset=vec3f(.59,.289,.156);
  let base=select(select(bone,amber,material>.32),inset,material>.62);
  let body=base*(.31+ .60*facing*visibility+ .27*cool+.15*warm+marble);
  let softFresnel=vec3f(.12,.163,.22)*grazing*.32;
  return (body+vec3f(1,.90,.78)*coat*visibility+softFresnel)*vec3f(1.025,1.00,.99);
}
@fragment fn fragment(f:Surface)->@location(0) vec4f {
  let n=normalize(f.normal);
  let v=normalize(studio.eye.xyz-f.world);
  let visibility=shadow(f.world,n);
  let bary=vec3f(f.bary,1-f.bary.x-f.bary.y);
  let width=max(fwidth(bary),vec3f(.0001));
  if(f.material==0.0){
    let radial=length(f.world.xz*vec2f(.9,1.27)+vec2f(.28,-.23));
    let vignette=exp(-2.25*radial*radial);
    let color=vec3f(.097,.127,.179)+vec3f(.101,.122,.154)*vignette;
    let grit=.003*sin(f.world.x*272.0+f.world.z*120.0)*sin(f.world.z*203.0);
    let show=f.world.xz-vec2f(.09,.03);
    let edge=max(abs(show.x)-.42,abs(show.y)-.36);
    let contact=.70+.30*smoothstep(-.01,.14,edge);
    return vec4f((color+vec3f(grit*exp(-radial*radial)))*visibility*contact,1);
  }
  if(f.material<.99){
    let aaa=smoothstep(width*.1,width*.88,bary);
    let edge=(1-min(aaa.x,min(aaa.y,aaa.z)))*studio.settings.x;
    let color=glaze(f.world,n,f.material,v,visibility);
    return vec4f(mix(color,vec3f(.107,.18,.245),edge*.58),1);
  }
  let l=studio.light.xyz;
  let ndl=max(dot(n,l),0.0);
  let satin=keySpecular(n,l,v,46.0);
  if(f.material>1.40){return vec4f(vec3f(.74,.56,.35)*(.54+.48*ndl)+satin*.1,1);}
  var base=vec3f(.076,.110,.152);
  if(f.material>1.18){base=vec3f(.459,.309,.203);}
  if(f.material>1.04&&f.material<1.18){base=vec3f(.18,.237,.306);}
  let machining=.007*sin(f.world.z*643.0+f.world.x*43.0)*sin(f.world.x*242.0);
  let color=base*(.65+.43*ndl*visibility)+vec3f(.28,.31,.36)*satin*.44+vec3f(machining);
  return vec4f(color,1);
}


