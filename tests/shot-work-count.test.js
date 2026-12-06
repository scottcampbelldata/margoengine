// tools/shot/work-count.js counts a frame's encoded GPU work: draws, instances, vertices, bound texels, indirect draws,
// render bundles as they are executed, and compute dispatches. It runs here in a fresh context over stand-in WebGPU
// classes, as the page script it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { installWorkCount } from '../tools/shot/work-count.js';

const stand = `
var GPUTexture = class {constructor(width,height,layers=1,dimension='2d'){this.width=width;this.height=height;this.depthOrArrayLayers=layers;this.dimension=dimension;}
  createView(d){return {view:true,d};}}
var GPUBindGroup = class {}
var GPURenderBundle = class {}
var GPUDevice = class {createBindGroup(){return new GPUBindGroup();}createRenderBundleEncoder(){return new GPURenderBundleEncoder();}}
var log=[];
var GPURenderPassEncoder = class {setBindGroup(i){log.push('set'+i);}draw(v,n){log.push('draw');}drawIndexed(){log.push('drawIndexed');}
  drawIndirect(){log.push('drawIndirect');}drawIndexedIndirect(){log.push('drawIndexedIndirect');}executeBundles(){log.push('execute');}}
var GPURenderBundleEncoder = class {setBindGroup(){}draw(){}drawIndexed(){}drawIndirect(){}drawIndexedIndirect(){}finish(){return new GPURenderBundle();}}
var GPUComputePassEncoder = class {dispatchWorkgroups(){log.push('dispatch');}dispatchWorkgroupsIndirect(){}}
`;

test('the work count adds each draw, its instances, vertices and bound texels; bundles count as executed; take() resets', () => {
  const context = vm.createContext({});
  vm.runInContext(`${stand};\n(${installWorkCount})();\n(${installWorkCount})();`, context);
  const result = JSON.parse(
    vm.runInContext(
      `(() => {
  const device=new GPUDevice(),pass=new GPURenderPassEncoder();
  const map=new GPUTexture(256,128),mipped=new GPUTexture(256,256),array=new GPUTexture(64,64,4);
  const group=device.createBindGroup({entries:[{binding:0,resource:map.createView()},{binding:1,resource:{buffer:{}}}]});
  const other=device.createBindGroup({entries:[{binding:2,resource:mipped.createView({baseMipLevel:2})},{binding:3,resource:array.createView()}]});
  pass.setBindGroup(0,group);
  pass.draw(4,10);
  pass.setBindGroup(1,other);
  pass.drawIndexed(36);
  pass.drawIndexedIndirect({},0);
  const encoder=device.createRenderBundleEncoder({});
  encoder.setBindGroup(0,group);encoder.drawIndexed(6,3);encoder.draw(3);
  const bundle=encoder.finish();
  pass.executeBundles([bundle,bundle]);
  pass.draw(3);
  new GPUComputePassEncoder().dispatchWorkgroups(4,2);
  const first=__margoWork.take(),second=__margoWork.take();
  return JSON.stringify({first,second,log});
})()`,
      context,
    ),
  );
  const both = 256 * 128 + 64 * 64 + 64 * 64 * 4;
  assert.deepEqual(result.first, {
    draws: 2 + 1 + 4 + 1,
    instances: 10 + 1 + 2 * (3 + 1) + 1,
    vertices: 40 + 36 + 2 * (18 + 3) + 3,
    indirect: 1,
    // draw: the map; drawIndexed and the indirect draw: all three; each bundle draw: the map; the last draw: none,
    // since executeBundles clears the pass's bind groups.
    texels: 32768 + both * 2 + 2 * 2 * 32768,
    bundles: 2,
    dispatches: 1,
    workgroups: 8,
  });
  assert.equal(result.second.draws, 0, 'take() starts again from zero');
  assert.deepEqual(
    [...result.log],
    ['set0', 'draw', 'set1', 'drawIndexed', 'drawIndexedIndirect', 'execute', 'draw', 'dispatch'],
    'every call still reaches WebGPU, once (a second install does nothing)',
  );
});

test('the work count does nothing in a realm without WebGPU', () => {
  const context = vm.createContext({});
  vm.runInContext(`(${installWorkCount})();`, context);
  assert.equal(vm.runInContext('typeof __margoWork', context), 'undefined');
});
