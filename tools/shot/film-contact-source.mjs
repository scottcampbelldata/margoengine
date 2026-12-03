// Physical truth comes from authored model boundaries and package solvers. This check examines actual module
// dependencies, including inline scripts in shot pages, before the runner opens a GPU or consumes cached frames.
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {fileURLToPath} from 'node:url';
import { parseSync } from 'rolldown/utils';
import { parse as parseHTML } from 'parse5';

const engineRoot = resolve(import.meta.dirname,'../..');
const packageRoot = join(engineRoot,'packages');
const valueOf = node => node?.name ?? node?.value;
const physicalShapes = new Set(['box','sphere','capsule','trimesh','convexHull','compound','heightfield','cylinder','ball','cuboid','halfspace']);
const decisions = new Set(['clearance','acceptPose','validateContact','supportCheck','contactCheck','penetrationTest']);
const manualFlags = new Set(['handChecked','manuallyVerified','contactPassed','collisionPassed','skipCollision','skipContacts']);
const builtin = /^(?:node:|@margoengine\/)/;
const scripts = /\.(?:[cm]?[jt]sx?|html?)$/i;
const inside = (root,path) => { const r=relative(root,path); return r==='' || (!isAbsolute(r) && r!=='..' && !r.startsWith('..'+sep)); };

export function checkFilmContactSource(entry) {
  const checked = new Set();
  function moduleSource(source,path) {
    const parsed = parseSync(path,source,{sourceType:'module'});
    if(parsed.errors.length) throw new Error('Cannot check film source '+path+': '+parsed.errors[0].message);
    const dependencies=[];
    function reject(node,detail) {
      const line=source.slice(0,node.start).split('\n').length;
      throw new Error(path+':'+line+' '+detail+'; use model metadata and the owning Margo solver');
    }
    function visit(node) {
      if(!node||typeof node!=='object')return;
      if(Array.isArray(node)){for(const child of node)visit(child);return;}
      if(node.type==='Property'){
        const key=valueOf(node.key);
        if((key==='shape'&&physicalShapes.has(valueOf(node.value)))||key==='colliders'||key==='halfExtents')
          reject(node,'Film-local collision geometry');
        if(manualFlags.has(key)) reject(node,'Film-local physical pass flag');
        if(decisions.has(key) && (node.method||['FunctionExpression','ArrowFunctionExpression'].includes(node.value?.type)))
          reject(node,'Film-local contact decision '+key);
      }
      if(node.type==='ImportDeclaration'||node.type==='ExportNamedDeclaration'||node.type==='ExportAllDeclaration'||node.type==='ImportExpression'){
        if(node.source){
          if(typeof node.source.value!=='string')reject(node,'Cannot verify a computed module import');
          dependencies.push(node.source.value);
        }
      }
      if(node.type==='CallExpression' && node.callee?.type==='MemberExpression' && valueOf(node.callee.property)==='addBody')
        reject(node,'Film-local physical body construction');
      if(node.type==='CallExpression' && ['eval','Function','require'].includes(node.callee?.name))
        reject(node,'Cannot verify dynamically executed film source');
      if(node.type==='NewExpression' && node.callee?.name==='Function')reject(node,'Cannot verify dynamically executed film source');
      for(const child of Object.values(node))visit(child);
    }
    visit(parsed.program);
    for(const id of dependencies){
      if(builtin.test(id))continue;
      if(!id.startsWith('.')&&!id.startsWith('/')&&!id.startsWith('file:'))continue;
      const raw=id.split(/[?#]/)[0];
      const file=raw.startsWith('file:')?fileURLToPath(raw):raw.startsWith('/')?resolve(engineRoot,'.'+raw):resolve(dirname(path),raw);
      if(!extname(file) || scripts.test(file))check(file);
    }
  }
  function check(path) {
    const file=realpathSync(path);
    if(checked.has(file))return;
    checked.add(file);
    if(inside(packageRoot,file))return;
    const source=readFileSync(file,'utf8');
    if(!/\.html?$/i.test(file)){moduleSource(source,file);return;}
    function walk(node){
      if(node.tagName==='script'){
        const attrs=Object.fromEntries(node.attrs.map(a=>[a.name,a.value]));
        if(!attrs.type || ['module','text/javascript','application/javascript'].includes(attrs.type)){
          if(attrs.src){
            if(/^(?:[a-z]+:|\/\/)/i.test(attrs.src))throw Error('Cannot check external film script '+attrs.src);
            check(attrs.src.startsWith('/')?resolve(engineRoot,'.'+attrs.src):resolve(dirname(file),attrs.src));
          }else moduleSource(node.childNodes.map(c=>c.value??'').join(''),file+'.mjs');
        }
      }
      for(const child of node.childNodes??[])walk(child);
    }
    walk(parseHTML(source));
  }
  if(!existsSync(entry))throw Error('Cannot check missing film source '+entry);
  check(entry);
  return checked.size;
}
