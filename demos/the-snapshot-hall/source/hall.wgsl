struct HallCamera {
  eye:vec4f,
  direction:vec4f,
  right:vec4f,
  vertical:vec4f,
}
@group(0) @binding(0) var<uniform> camera:HallCamera;
struct Surface {
  @builtin(position) clip:vec4f,
  @location(0) point:vec3f,
  @location(1) n:vec3f,
  @location(2) albedo:vec3f,
  @location(3) @interpolate(flat) kind:f32,
  @location(4) detail:vec3f,
}
fn turn(p:vec3f,angle:vec3f)->vec3f {
  return vec3f(p.x*angle.y+p.z*angle.x,p.y,p.z*angle.y-p.x*angle.x);
}
@vertex fn vertex(@location(0) local:vec3f,@location(1) normal:vec3f,
    @location(2) offset:vec3f,@location(3) scale:vec3f,@location(4) flags:vec3f,
    @location(5) base:vec3f)->Surface {
  let world=turn(local*scale,flags)+offset;
  let n=normalize(turn(normal/scale,flags));
  let q=world-camera.eye.xyz;
  let clip=vec4f(dot(q,camera.right.xyz)/camera.right.w,dot(q,camera.vertical.xyz)/camera.vertical.w,
    .105,dot(q,camera.direction.xyz));
  return Surface(clip,world,n,base,flags.z,local);
}
fn wick(p:vec3f,n:vec3f,eye:vec3f,position:vec3f,metal:f32)->vec2f {
  let delta=position-p;
  let d2=dot(delta,delta);
  let toward=delta*inverseSqrt(max(.005,d2));
  let diffuse=max(0.0,dot(n,toward));
  let halfVector=normalize(toward+eye);
  let reflection=pow(max(0.0,dot(n,halfVector)),mix(28,62,metal));
  let falloff=1.0/(.82+d2*.47);
  return vec2f(diffuse,reflection)*falloff;
}
fn grain(p:vec3f)->f32 {
  let phase=p.y*97+17*sin(p.z*2.84+p.x*4.41);
  return sin(phase+sin(p.y*31.03+p.z*1.82)*1.71)*.023;
}
@fragment fn surface(f:Surface)->@location(0) vec4f {
  let p=f.point;
  let n=normalize(f.n);
  let towardEye=normalize(camera.eye.xyz-p);
  let finish=f.kind;
  let metal=select(0.0,1.0,finish==1.0);
  let beam=round((5.35-p.z)/3.39);
  let lampZ=5.35-clamp(beam,0.0,9.0)*3.39;
  let a=wick(p,n,towardEye,vec3f(-3.575,3.04,lampZ),metal);
  let b=wick(p,n,towardEye,vec3f(3.575,3.04,lampZ),metal);
  let c=wick(p,n,towardEye,vec3f(0,2.92,-28.91),metal);
  let close=wick(p,n,towardEye,vec3f(-.70,4.2,5.85),metal);
  let overheadZ=4.07-clamp(round((4.07-p.z)/10.17),0.0,3.0)*10.17;
  let overhead=wick(p,n,towardEye,vec3f(0,4.953,overheadZ),metal);
  let amber=a+b;
  let crown=smoothstep(2.7,5.55,p.y);
  let seam=.026*sin(p.y*5.8+p.x*4.7)*sin(p.z*8.9+p.x*2.4);
  let key=.29+.23*max(0.0,dot(n,normalize(vec3f(.31,.80,.53))));
  let low=mix(vec3f(.66,.74,.91),vec3f(.49,.63,.89),crown)*(key+.16);
  let cabinetCorner=.75+.25*smoothstep(.28,.67,p.y);
  let shade=(low+vec3f(1.11,.63,.37)*amber.x*.73+vec3f(.27,.68,.87)*c.x*.64+
      vec3f(1.04,.78,.51)*(close.x*.47+overhead.x*1.58))*cabinetCorner;
  var texture=1.0+seam;
  if(finish==2.0){texture+=grain(p)+grain(p*3.13)*.21;}
  if(finish==3.0){
    let ruled=1-smoothstep(.025,.062,abs(fract((f.detail.y+.36)*7.0+.45)-.5));
    let inner=1-smoothstep(.26,.43,abs(f.detail.z));
    texture-=ruled*inner*.22;
  }
  if(finish==6.0){
    let dia=length(fract(p.xz*vec2f(3.42,3.82))-.5);
    texture+=.055*sin(dia*46.7)-.08*smoothstep(.31,.47,abs(p.x)*.41);
  }
  let bright=vec3f(1,.70,.42)*(amber.y+close.y*.55+overhead.y*.43)*(.07+metal*.28)+
      vec3f(.47,.82,1)*c.y*.24;
  let ambientGlint=metal*vec3f(.21,.23,.25)*(.31+pow(1-max(dot(towardEye,n),0.0),2.5)*.53);
  var color=f.albedo*shade*texture+bright+ambientGlint;
  if(finish==4.0){
    let edge=pow(max(0.0,dot(n,towardEye)),.58);
    color=f.albedo*(.83+edge*.25)+vec3f(.16,.075,.018)*edge;
  }
  if(finish==5.0){
    let shape=length(f.detail.xy);
    let etched=(.87+.13*sin(f.detail.x*124.0)*sin(f.detail.y*118.0));
    color=f.albedo*(1.08+.13*sin(shape*77.0))*etched+vec3f(.032,.077,.085);
  }
  let range=length(p-camera.eye.xyz);
  let far=smoothstep(17.0,39.0,range)*.39;
  return vec4f(mix(max(vec3f(0),color),vec3f(.125,.163,.189),far),1);
}

