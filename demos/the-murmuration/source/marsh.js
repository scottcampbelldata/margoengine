import { box, Geometry, PbrMaterial } from '@margoengine/core';
import { randomFrom } from './birds.js';

export const waterline = -11.5;
const material = (color, roughness = .84) => new PbrMaterial({color,roughness,metalness:0});
const batch = () => ({points:[],normals:[],indices:[]});

function face(mesh,a,b,c,normal=[0,1,0]) {
  const start = mesh.points.length / 3;
  mesh.points.push(...a,...b,...c);
  mesh.normals.push(...normal,...normal,...normal);
  mesh.indices.push(start,start+1,start+2);
}

function install(engine, mesh, color, roughness) {
  const geometry = new Geometry(mesh.points,mesh.normals,mesh.indices);
  engine.createMesh().setGeometry(geometry).setMaterial(material(color,roughness));
}

const bankLine = (x,z,l,w,a) => ({x,z,l,w,a});
const banks = [
  bankLine(-42,18,45,9,.21), bankLine(35,3,52,8,-.13),
  bankLine(-36,-21,53,11,-.08), bankLine(29,-35,40,10,.11),
  bankLine(3,-52,89,8,-.04), bankLine(-65,-66,52,18,.05),
  bankLine(35,-85,102,10,-.08), bankLine(-43,-105,98,15,.03),
];

export function buildMarsh(engine) {
  const random = randomFrom(433819);
  const mud=batch(), blades=[batch(),batch(),batch()];
  for (const bank of banks) {
    const points=[];
    const cos=Math.cos(bank.a), sin=Math.sin(bank.a);
    const inBank=(u,v,y)=>[bank.x+u*cos-v*sin,y,bank.z+u*sin+v*cos];
    for(let i=0;i<27;i++){
      const phase=i*2*Math.PI/27, jitter=.84+random()*.22;
      points.push(inBank(Math.cos(phase)*bank.l*.5*jitter,Math.sin(phase)*bank.w*.5*jitter,waterline+.18));
    }
    const middle=[bank.x,waterline+.62,bank.z];
    for(let i=0;i<points.length;i++)face(mud,middle,points[(i+1)%points.length],points[i]);

    for(let i=0;i<160;i++){
      const u=bank.l*(random()-.5)*.94;
      const side=(i%2)*2-1, v=side*bank.w*(.26+random()*.19);
      const [x,y,z]=inBank(u,v,waterline+.22);
      const height=.28+random()*.86, lean=(random()-.25)*.47;
      const mesh=blades[Math.floor(random()*blades.length)], r=.018+random()*.019;
      const joint=[x+lean*.30,y+height*.61,z+.04], top=[x+lean,y+height,z+.06];
      face(mesh,[x-r,y,z],[x+r,y,z],joint,[0,.25,1]);
      face(mesh,[joint[0]-r*.72,joint[1],joint[2]],[joint[0]+r*.72,joint[1],joint[2]],top,[0,.25,1]);
      const leaf=[joint[0]+side*.17,joint[1]+.21,joint[2]-.025];
      face(mesh,joint,[joint[0]+side*.04,joint[1]+.08,joint[2]+.012],leaf,[0,.25,1]);
    }
  }
  install(engine,mud,'#403b45',.94);
  const reeds=['#504744','#62554f','#73584c'];
  for(const [i, mesh] of blades.entries()) install(engine,mesh,reeds[i],.90);

  const stake = box(.19,3.2,.18), timber = material('#4b3c42');
  for (const [x,z] of [[-27,7],[-24,0],[-21,-7],[-18,-14],[-15,-21],[-12,-28]]) {
    const post = engine.createMesh().setGeometry(stake).setMaterial(timber);
    post.setPosition([x,waterline+.79+random()*.24,z]);
  }
}
