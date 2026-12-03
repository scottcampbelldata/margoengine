import assert from 'node:assert/strict';
import test from 'node:test';
import {Physics} from '@margoengine/physics';
import {bindGLTFCollisionSurfaces} from '../dist/physics.js';
import {setPoseSource,clearPoseSource} from '../../shared/pose-source.js';
import { hitsDrawnSolverContact } from '../../shared/posed-overlap.js';

test('an exact solver point can bear at the seam between two material primitives', () => {
  const surface = (positions, order = [0, 1, 2]) => ({
    positions: Float32Array.from(positions), indices: Uint32Array.from(order), version: () => 0,
  });
  const side = surface([0, 0, 0, 0, -1, 0, 0, 0, 1]);
  const cap = surface([0, 0, 0, 0, 0, 1, 1, 0, 0]);
  const liftedCap = surface([0, .0004, 0, 0, .0004, 1, 1, .0004, 0]);
  const flippedCap = surface(cap.positions, [0, 2, 1]);
  const point = [0, 0, .35];
  const down = [0, -1, 0];
  assert.equal(hitsDrawnSolverContact(side, [side, cap], point, down, .005), true);
  assert.equal(hitsDrawnSolverContact(side, [side], point, down, .005), false);
  assert.equal(hitsDrawnSolverContact(side, [side, liftedCap], point, down, .005), false);
  assert.equal(hitsDrawnSolverContact(side, [side, flippedCap], point, down, .005), false);
  assert.equal(hitsDrawnSolverContact(side, [side, cap], [.001, 0, .35], down, .005), false);
});

test('model-authored surface collisions follow the rendered pose, ancestors and openings and reject missing evidence',async()=>{
  await Physics.load();
  using world=new Physics(null,{gravity:[0,-9.81,0]});
  const matrix=Float32Array.of(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1);
  const positions=[[-1,0,-1],[-1,0,1],[1,0,-1]];
  const vertices=new Float32Array(60);
  positions.forEach((p,i)=>vertices.set(p,i*20));
  const part={node:{id:1,matrix,name:'support'},nodeIndex:0,vertices,indices:Uint32Array.of(0,1,2),definition:{}};
  const store={tick(){},hidden:[false,false],parents:[-1,0]};
  const node={mesh:0,extensions:{KHR_physics_rigid_bodies:{collider:{geometry:{mesh:0}}}}};
  const model={engine:{store},asset:{doc:{nodes:[node]}},primitives:[part]};
  const ray=(x,z)=>world.raycast([x,5,z],[0,-1,0],{maxDistance:10})?.point[1];
  const binding=bindGLTFCollisionSurfaces(model,world);
  try{
    assert.equal(binding.sync(),1);
    assert.equal(ray(-.5,-.5),0);
    assert.equal(ray(.75,.75),undefined);
    matrix[13]=1;
    binding.sync();
    assert.equal(ray(-.5,-.5),1);
    store.hidden[0]=true;
    assert.equal(binding.sync(),0);
    assert.equal(ray(-.5,-.5),undefined);
    store.hidden[0]=false;
    part.deformed={};
    assert.throws(()=>binding.sync(),/live skin or morph pose/);
    const posed=vertices.slice();
    for(let i=1;i<posed.length;i+=20)posed[i]=2;
    const source=()=>({vertices:posed,revision:1});
    setPoseSource(part,source);
    binding.sync();
    assert.equal(ray(-.5,-.5),3);
    clearPoseSource(part,source);
  }finally{binding.dispose();}
  delete part.deformed;
  const bad={...part,nodeIndex:1};
  model.asset.doc.nodes.push({mesh:1});
  model.primitives.push(bad);
  assert.throws(()=>bindGLTFCollisionSurfaces(model,world),/authored own-mesh/);
  assert.equal(world.getBodies().length,0);
});
