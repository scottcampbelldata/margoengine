const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./preview-C7Njg7zQ.js","./errors-CKFZBSDN-DEIUX3Qy.js"])))=>i.map(i=>d[i]);
(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);new MutationObserver(e=>{for(let t of e)if(t.type===`childList`)for(let e of t.addedNodes)e.tagName===`LINK`&&e.rel===`modulepreload`&&n(e)}).observe(document,{childList:!0,subtree:!0});function t(e){let t={};return e.integrity&&(t.integrity=e.integrity),e.referrerPolicy&&(t.referrerPolicy=e.referrerPolicy),t.credentials=e.crossOrigin===`use-credentials`?`include`:e.crossOrigin===`anonymous`?`omit`:`same-origin`,t}function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}})();var e=new Float64Array(5);function t(t){let n=e,r=0,i=0,a=0,o=!1;for(let e=0;e<t;e++){let t=n[e]=Math.abs(n[e]);t>r?r=t:t!==t&&(o=!0)}if(r===1/0||o||!r)n[4]=r===1/0||!o?r:NaN;else{for(let e=0;e<t;e++){let t=n[e]/r,o=t*t-a,s=i+o;a=s-i-o,i=s}n[4]=i,n[4]=Math.sqrt(n[4])*r}}function n(n,r,i,a=0,o=0){let s=e;return s[0]=r,s[1]=i,s[2]=a,s[3]=o,t(n),s[4]}var r=(e,t)=>Object.assign(Error(t),{name:`MargoError`,code:e}),i=(e,t)=>`${e}; see https://margoengine.com/errors#${t}`,a=(e,t,n=e)=>r(e,i(t,n)),o=(e,t)=>TypeError(i(e,t)),s=(e,t)=>RangeError(i(e,t)),c=()=>{throw Object.assign(o(`Retained vector: use a transform setter`,`transform`),{code:`transform`})};function l(e){return!/^(Compile|Eval|Runtime)Error$/.test(e?.name)||!/wasm-unsafe-eval|content security policy|\bCSP\b|disallowed by embedder/i.test(e.message)?e:Object.assign(r(`failed`,`Wasm compilation blocked by CSP; add 'wasm-unsafe-eval' to script-src; see https://margoengine.com/llms/docs/csp.md`),{cause:e})}function u(){return globalThis[Symbol.for(`margoengine.layers`)]}function d(e){return u()?.maskOf(e)??1}var f=(e,t,n)=>!!e&&(e[0]!==0||e[1]!==0||e[2]!==t||e[3]!==n);function p(e,t,n){if(e!==void 0){if(!Array.isArray(e)||e.length!==4)throw s(`Invalid draw rectangle`,`views`);for(let t=0;t<4;t++)if(!Number.isSafeInteger(e[t])||e[t]<(t<2?0:1))throw s(`Invalid draw rectangle`,`views`);if(e[0]+e[2]>t||e[1]+e[3]>n)throw s(`Draw rectangle exceeds target`,`views`)}}function m(e,t){if(!Number.isInteger(e)||e<0||e>4294967295)throw RangeError(`${t} ${e} is not a 32-bit layer mask; pass an integer from 0 to 0xffffffff`);return e>>>0}var h=[.018,.023,.035,1],g=e=>/^#([\da-f]{3}){1,2}$/i.test(e)?parseInt((e[4]?e:e.replace(/\w/g,`$&$&`)).slice(1),16):-1,_=e=>(e/=255)>.04045?((e+.055)/1.055)**2.4:e/12.92,v=e=>e/255,y=/float$|srgb$/,b=h.map(e=>_(e*255));function x(e,t){let n=y.test(t)?_:v;if(e==null||e===!1)return n===v?h:b;let r=g(e);if(r<0)throw RangeError(`Invalid color; use #rrggbb`);return[n(r>>16),n(r>>8&255),n(r&255),1]}var S=new WeakMap;function C(e,t){let n=S.get(e);if(!n){let t=e.createBindGroupLayout({entries:[{binding:0,visibility:2,buffer:{}}]});n={group:t,layout:e.createPipelineLayout({bindGroupLayouts:[t]}),groups:new Map},S.set(e,n)}let r=t.join(),i=n.groups.get(r);if(!i){let a=e.createBuffer({size:16,usage:72});if(e.queue.writeBuffer(a,0,new Float32Array(t)),i=e.createBindGroup({layout:n.group,entries:[{binding:0,resource:{buffer:a}}]}),i.b=a,n.groups.size>63){let[t,r]=n.groups.entries().next().value;n.groups.delete(t),e.queue.onSubmittedWorkDone().then(()=>r.b.destroy())}n.groups.set(r,i)}return[n.layout,i]}function w(e,t,n,{formats:r,values:i=[],depthFormat:a,writeDepth:o,samples:s=1,writeColor:c=!0,tint:l=h}){let u=[r,i,a,+!!o,s,+c].join(`|`),[d,f]=C(e,l),p=t.get(u);if(!p){let n=r.map((e,t)=>`@location(${t}) c${t}:vec4f`).join(`,`),l=e.createShaderModule({code:`@group(0) @binding(0) var<uniform> t:vec4f;
struct Out{${n}}
@vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{return vec4f(f32(i&1u)*4-1,f32(i>>1u)*4-1,0,1);}
@fragment fn f()->Out{return Out(t${i.map(e=>`,vec4f(${e})`).join(``)});}`});p=e.createRenderPipeline({layout:d,vertex:{module:l,entryPoint:`v`},fragment:{module:l,entryPoint:`f`,targets:r.map((e,t)=>t?{format:e}:{format:e,writeMask:c?15:0})},...a?{depthStencil:{format:a,depthWriteEnabled:!!o,depthCompare:`always`}}:{},multisample:{count:s}}),t.set(u,p)}n.setPipeline(p),n.setBindGroup(0,f),n.draw(3)}function T(e,t,n){if(e.length!==t)throw o(`${n}: ${t} values`,`transform`);for(let r=0;r<t;r++){let t=e[r];if(typeof t!=`number`||!(Math.abs(t)<34028235677973366e22))throw s(`${n}: finite values`,`transform`)}}var E=class{vertices;indices;bounds;constructor(e,t,n){let r=e.length/3;if(!Number.isInteger(r)||r>11184810||(r===0?n.length!==0:r<3||!n.length)||n.length%3)throw s(`Invalid geometry`,`geometry`);T(e,r*3,`Positions`),T(t,r*3,`Normals`);for(let e=0;e<n.length;e++)if(!Number.isInteger(n[e])||n[e]<0||n[e]>=r)throw s(`Invalid geometry`,`geometry`);this.vertices=new Float32Array(r*6);let i=[1/0,1/0,1/0],a=[-1/0,-1/0,-1/0];for(let n=0;n<r;n++)for(let r=0;r<3;r++)this.vertices[n*6+r]=e[n*3+r],this.vertices[n*6+3+r]=t[n*3+r],i[r]=Math.min(i[r],e[n*3+r]),a[r]=Math.max(a[r],e[n*3+r]);this.indices=Uint32Array.from(n);let o=this.bounds=new Float32Array(4),c=this.vertices;if(r)for(let e=0;e<3;e++)o[e]=(i[e]+a[e])/2;let l=0;for(let e=0;e<r;e++)l=Math.max(l,Math.hypot(c[e*6]-o[0],c[e*6+1]-o[1],c[e*6+2]-o[2]));o[3]=l,o[3]<l&&new Uint32Array(o.buffer)[3]++,T(o,4,`Bounds`)}};function D(e=1,t=1,n=1){let r=[e,t,n];if(T(r,3,`Box size`),Math.min(e,t,n)<=0)throw s(`Box size: positive`,`geometry`);let i=[],a=[],o=[];for(let e=0;e<3;e++)for(let t of[-1,1]){let n=i.length/3,s=(e+1)%3;for(let[n,o]of[[-1,-1],[1,-1],[1,1],[-1,1]])for(let c=0;c<3;c++)i.push((c===e?t:c===s?n:o)*r[c]/2),a.push(c===e?t:0);for(let e of t>0?[0,1,2,0,2,3]:[0,2,1,0,3,2])o.push(n+e)}return new E(i,a,o)}var O=class{data=new Float32Array([0,0,0,1,.5,0,1,0]);constructor(e={}){this.set({...e,color:e.color??`#4f46e5`})}set({color:e=this.data.slice(0,3),roughness:t=this.data[4],metalness:n=this.data[5],doubleSided:r=!!this.data[6]}){let i=typeof e==`string`?g(e):0,a=typeof e==`string`?i<0?null:[16,8,0].map(e=>_(i>>e&255)):e;if(!a)throw o(`Invalid Color`,`material`);if(T(a,3,`Color`),[...a,t,n].some(e=>!Number.isFinite(e)||e<0||e>1))throw s(`Invalid material`,`material`);if(typeof r!=`boolean`)throw o(`Invalid material`,`material`);this.data.set([...a,1,Math.max(.045,t),n,+r])}},k=`zVf/ixxHdq+qrv423T0zWu3aK68svS6tpNVqBfpBHMIY1IW1soSdnBObYPA6J53tHFc7tm/GG18uspgJiLBh9YMR+4N+OHBrLr8lkB8OFsIYzj/eX5CfHRBGPyiw51NAIdts9Kq6Z3p6RnIECkRip9579XnvVVd9XvVrcu2zjykhhJ5yr9Iu7V61ut18uJFr5Crtkqusa35o16r5lFmEE2I7tkXJAfdnrvPxRx9/2vkVI8H6R51PPmr95MNrG9eINdQ6n/6C8DDX/qp17WefEbuWq5989EvizObKZ7/65IOfdD7duLbx808/IW4RYOPnH6wTr/Yvq/6ObQVdep3eYAlLgMkLb0QEyBLzhI9DU7jSbgFVSnhnCBGWpJciwhKwVnkCnqSvEA0nwjJwLu+wlgIqnQ0lvyVK2BlhBCzg0sI4oibZhtI63QCqco0CH4o4ZmuMZH/BCMUfhj+WqGd/lr0tAp6ADfUsYCQAWzaVcIYZ3NYoIpfOmGaPaazI/eREIU/AGSUCJaJhooWWWSb+CUebamPx/THN+uFsFk8gKrI5MlTgSK6y9w2e6SOBmjpDSHbYEnWw5VklOC5Iu9s8AV64kzNkFgIIO2B1wO5I8non1sdDwB2tc5kR0XiNkN7v3osoNL4Wttzf399324JLuo6ydQVsSS4Luw1c9nq9PfdSp5DeyCW+jr+P3CtgtzvQAPe3VzsRgwY09qjgv12LGHDwcd2rEQMCHJikqknkPm0LJtmliAEDqxNbIQ3AktalBg60vRpRIECh0aQRDSRrBOCBJZlCxlnBPxzkM1/43cYNep0lhoEvmDPB5zr1taQb+Ai/RDq/YKj5YunBlyuAF0dsxOnTE9OGvHMF4MgEgG2Il0oRjk4A7PLGw8S0U56OJ6bd8rSYXF559ccmpv2y9+LY9JGBsMHuw9GBsMDqpwADwYH3U4gHwgGnnwr3Isn/XYtILu9eAAvcr4T7G+0mAuDg/kZ7Ci8VPvjpXRAD4fd3xJHsINg4ayMyBA4Oam5fOKmoQS0FRB3NgIKN/jUM3RfRXVGHupmEDBiE4NzFJaVwbCCc/o6IM6RK9k80Cwkh++W/LMnC/X1Cyn/Zn44Wj88sfPBS4YGX3gUMJ7KDWK59wXG5fWGn+GypnjuGq6tBlJsWB8Lq74hFXBYH+y4+eApoOv6sa8r+nmZvl/fVhyDV8e7qgCfGjktfzQswhxUVz7EuMFPCPIE5SV6P5yXFQlqAl4DtUUEUAsW83CdtcQhvd6oJ8XvaUkDwkhYEr+llRvD8jwxE0Acid3MLR1p4/RSI7FFjspEgtX6azQKR93KcC9rtYa46YHxu5j4+oIMwWzL2L9ul4kwWE0OSM1lMcyIEQOT9PFzQBw+IfJSrJvZmHjsEsxgL+VrrA0fWRf0UbGRJ/QfzamaZxEM6QYAH3MC0xwei2U8hhBMDcaCfDish3REnNF1ODcQMZl0eiIM66+mBmNUr/NKsMN0Rp/CJXJjpgwMI8sEgtoeIZVxFgAhPI8IccWeIOD3k1b9OpRa4jzcCHIh0/LrekwBNnjaF8MNbIYZHoNluQQMfrKmf6oAO6KLJ0SZfm54ecHG0t08vi4hQbnt+GDUPzM7NHzr8cvY2TyRpBJrUMP+NJJc78TwcklQF8SGgkm+Iw5rJD0hLKUHwYmPjlbLMuDhZNXliqWoKxcrXYq54+ZHRy28OX35zbSR//vIjw5cfGX/5zbU7EQGGNQSDPpzE0jk26KewhBVzAqXTg1S4OzED63FRGZ7qnT2Ow/IgFc5OfBKwBnEyNpOLOJwapMLeiZckVnwCK6/hLr83vDIIgSNbWGRHtwYiSAG2BngFP76nwPrpgrBGsJH44YKej7ewgMTWQNRSOLY1EJG+eYD/dEFwvAtz3OLWQNTh+NZANFI4sTUQzQncKIsPYQr1/90CArz9G9OTehClMJmo/xWsDPpgw9Lgrn73gAMnczEFF1ghf5UKa0esfB3PgQUrgw9XIwJzkqp4LoASCaDEkQ6UOITgwt7JX6T63qT5vflrqjQfrB8xAkTeeqwSI+6RofhgJN6hCk6f1+ImVXDCiI+IgmNGvE8UgBFvUgXHjfiQKBBGvEcUHDXiNlWwbMQvqYJTRuxRBYtG3CUKYiN+SxQcQREfYRP788O4/gdEwdyPhpnZKMfJkd8Sii/BggKq4JDs0Q4cgvmFVwiRNH45gJeD7yLLu05v0G71Kti9IHhsYxcnb+G+MRm2zEdBiOUaaB6v8QSCQc6Lby/0s9lhmN78mYvv/Hf8XxfwRrHAykJjOJQUY/ZHmm3TKfbvafYHahgIVvYfNPueCqsIPJ8UI/p/T4Wd7VIYTp9LijH7IwV7ErCaFOMTAH+eFON0QO+9pBifAPggKcbpgEQlxfiENbSTYpwOuPrXSTE+IcXfJsU4HZB2k2IsANkuje0AQrx6//8cL3/K8fJJwPjxTgGMH+8koHK8UwDjxzsJqBzvlDWMH+8koHK8U1KMH+8koHK8PD9eHgDDjx2m6zpsKQU2HriXH/h7/Hqxxt0LxU1gT3CgOPuCC//XHHCewgFnEjDOgSmAcQ5MAiocmAIY58AkoMKBKWsY58AkoMKBKSnGOTAJqHDAMRwIhJVFnl8LwqjeKEbhAAcLOzlmcdtxi1G42fdUH9HQZTjlYUIf7Kl+tok3kYfreOhZy3Yp9pn6ZaV7QgVMgQ+17A8Uu85iYralJxxNYtBZ9SfeMJJViTRvHHABw0iBq7++SHCK0i4QnqAWCmoETxKgewEJZK/3DZHkFUKC3MML/pPRWpclQOTfFU3jF1cioqFn8EXaxk5U/htpyXklPF1eMu19Q5RwgUi3JWwlqGx+DlTu71ttSV5Xgl8ggr7BE+BA1xMiu5ciGgDjifaUBBguB2yegCsJ2FojcqmVR3ZiSy+JbQhf8nVBZfhjnoADVLLPJVWiJvdMS8wl21CxBU7MgMfUSoAhP3q/K/9lASPAZFPFDI9iXdCIBMChppflgK+0p6U7puvYdViSK2EBfT0iQSDv4KIpthXbvW8IYMskv0TJRukWSi5Kmyh5KN1ED3wWVHpDdzTHVgBWcIxSvevY+FE8iaZgP47MKQID2mRB8M8LFr8x0+XX9XzssgToakRYYlCu7lyEs8RI+avBWWK8onsVPazozYo+W9HnK/rhig4VfbGiL1X0lYp+tqKfq+jnK/qrFT2p6Bcr+uWK/mZFf6uiv1PR363oa6g//rr6myvIH1dS1Qh0NcUHWAKuZjXbiOvgyju0FfvmqOIQXGltxE04gD4bKp7RBxk7VsIS8OCAOkM0ITyYQVHUzGnXJG1r9vtKBNijYodqQYDtsP62/MuIggORKjMBrCd8OnRwzTXJSiHvj0I+GAtZf6aQvBRydxTy4VjI5jOF9EohH41C7o2FDHXj/ixhm6WwPToMe5NWwt57trDQXtWePl5Qm0XcGn595XGJiXv/KXEjUor8JxjYMwSrS67iOvjyrIp9CGWo4hCaaGxChEMErsYKD68tQ7aoxD3kYi2npiRxU5LY19Tzc755SD6/xMOCeE0l8J6sKdEoSGdBo6AigwAHDhz42oIeGf5fWxA48vfNWOi6KVpbEBbK7y/g6wu8go/1UqYHo0z3n2OmnKZRKdPDUabd55gpZ6/h5yjb3ijbo+eYrTnMdq+c7SYdZsup/lyywTDb/XK2W6Nsm88x2/n2qq4dF/wmCwq65zVQw4qoFfWRV4QLPpaCr0sBL1y7peKDksSevqAPSgKubjtc6bSs4fWLHRN4kjSJ3KdtyS5FVlAtq01m6uj3eV1t0paus5u0pe98F+94V+6RVhzAARXPgitXWnEDXNTm9Gqwa3nBXP8zuCi9gjklXtTtWWk1HhxESVqXeAINmFHCgRAHPy8/7AsdyRX4eWkag4eG+yVDiIYHJUMTDbslwywaHpYM82h4VDIcRsNeyQBoMLQyhkU03CwZltCwWTKsoOFWyXAWDV+WDOfQsF0ynEfDnZLhVTT8emgIYEZBTe9NaVOaaHVKm1I3htGmRMYw2hQPZpXu1AJ4ETx4Qe989zPZo23pfq7tAdIrKFiWcy7nYw1bzBqEMlmPQ2jg0BgjT5C3cEiAz0UTGwWkhKeJIJy8pYvxHaJphdEcwywkuqPJhZkcwy8V160E6hlhRMwDzXzWzL6jEGnDIW2Yzb6j2T0Koba9pG3zCELhcHZPT9ZwMvt3Khay17J/pGBiEYSZKDyPYvy9wj/M/Y1bJ/eDkd/imN9S4bcy1e/syO/cmN/5wu/VqX7JyO/imN/lwu/NqX5vjfzeGfN7t/BbG/cTjnkheuYbChzz1sLzHVq4sbCRxTMWq7DUkSXImaa5w5rmDtPU8ZBIHjQlXRdNJMzjc/6iLTxwL+UfB4Lq20P+oi0KEmA7QDU1wFEYhRrKaC3U2mauRYZwjjYarmEHwBKIlhm5hZ88yywE31zcdJmRbaiZ65suM759G0LUbNS87du3saOhy+wwaHBzGzRudvs2aMj89u3bYL1vQCsGBDlosQAtlUGvGtDZHHSuAJ0vg940oCQHXSxAl8ugNQN6Kwe9U4DeNaBV8+nnFafi48772MWaEua4dXldmwIG94o+EYIes5Jgz4+XxayeD/4H`,A=new WeakMap;function j(e,t){let n=A.get(e);if(!n?.handle)throw a(`disposed`,`Transforms disposed`);n.api.kernel_sync_rotation(n.handle,t)}var M,N=0,ee=1,P=2,te=3,ne=4,re=5,ie=6,F=7,ae=8,oe=9,I=10,L=11,se=27,ce=35,le=38,ue=24,de=0,fe=1,pe=2,me=3,he=6,ge=class e{f;static async create(t=1024){M??=(async()=>{let e=Uint8Array.from(atob(k),e=>e.charCodeAt(0));return WebAssembly.compile(await new Response(new Blob([e]).stream().pipeThrough(new DecompressionStream(`deflate-raw`))).arrayBuffer())})().catch(e=>{throw M=void 0,e});try{let n=await WebAssembly.instantiate(await M);return new e(n.exports,t)}catch(e){throw l(e)}}constructor(e,t){this.f=e,A.set(this,{handle:0,api:e}),this.g(t)}g(e){if(!Number.isSafeInteger(e)||e<1||e>1<<23)throw s(`Capacity: 1..8388608`,`limits`);let t=this.f,n=t.kernel_new(e);if(!n)throw a(`failed`,`Transform allocation`,`limits`);let r=t.kernel_data(n),i=t.kernel_flags(n),o=t.memory.buffer,c=(t,n=e)=>new Float32Array(o,r+t*4,n),l=t=>new Uint8Array(o,i+t*e,e);this.e=n;let u=A.get(this);u&&(u.handle=n),Object.assign(this,{capacity:e,transforms:{x:c(N*e),y:c(ee*e),z:c(P*e),qx:c(te*e),qy:c(ne*e),qz:c(re*e),qw:c(ie*e),sx:c(F*e),sy:c(ae*e),sz:c(oe*e)},parents:c(I*e),matrices:c(L*e,16*e),bounds:c(se*e,4*e),planes:c(ce*e,ue),rotations:c(ce*e+ue,3*e),limits:c(le*e+ue,12*e),active:l(de),visible:l(fe),constrained:l(pe),hidden:l(me),changed:l(he)})}grow(e){if(!(e>this.capacity))throw s(`Capacity`,`limits`);let t=()=>Object.values({...this.transforms,...this}).filter(ArrayBuffer.isView),n=t().map(e=>e.slice()),r=this.capacity;this.f.kernel_drop(this.e);try{this.g(e)}catch(e){throw this.g(r),e}finally{t().forEach((e,t)=>e.set(n[t]))}}tick(e=!0){if(!this.e)throw a(`disposed`,`Transforms disposed`);let t=this.f.kernel_tick(this.e,+e);if(t)throw t>this.capacity?s(`Invalid frustum`,`camera`):s(`Invalid transform/bounds: ${t-1}`,`transform`)}dispose(){let e=A.get(this);e&&(e.handle=0),this.e&&=(this.f.kernel_drop(this.e),0)}},_e=new Float64Array(1),ve=new Float32Array(16),ye=new Float32Array(24),be=class{fov;near;far;position;target;up=[0,1,0];project;matrix=new Float32Array(16);planes=new Float32Array(24);e;g=new Float64Array(16);f=new Float64Array(16);constructor({fov:e=60,position:t=[0,2,5],target:n=[0,0,0],near:r=.1,far:i=1e3}={}){this.fov=e,this.position=t,this.target=n,this.near=r,this.far=i}update(e,t){if(T(this.position,3,`Camera position`),T(this.target,3,`Camera target`),!Number.isFinite(e)||!Number.isFinite(this.fov)||!Number.isFinite(this.near)||!Number.isFinite(this.far)||e<=0||this.fov<=0||this.fov>=180||this.near<=0||this.far<=this.near)throw s(`Invalid projection`,`camera`);let r=this.position[0]-this.target[0],i=this.position[1]-this.target[1],a=this.position[2]-this.target[2],o=n(3,r,i,a);if(!o)throw s(`Camera at target`,`camera`);r/=o,i/=o,a/=o;let c=this.up,l=c[1]*a-c[2]*i,u=c[2]*r-c[0]*a,d=c[0]*i-c[1]*r,f=n(3,l,u,d);if(!f)throw s(`Vertical camera`,`camera`);l/=f,u/=f,d/=f;let p=i*d-a*u,m=a*l-r*d,h=r*u-i*l,g=this.position,_=this.g;_[0]=l,_[1]=p,_[2]=r,_[4]=u,_[5]=m,_[6]=i,_[8]=d,_[9]=h,_[10]=a,_[12]=-l*g[0]-u*g[1]-d*g[2],_[13]=-p*g[0]-m*g[1]-h*g[2],_[14]=-r*g[0]-i*g[1]-a*g[2],_[15]=1;let v=1/Math.tan(this.fov*Math.PI/360),y=this.near-this.far,b=this.f;b.fill(0),this.project?this.project(b,e,t):(b[0]=v/e,b[5]=v,b[10]=t?-this.near/y:(this.far+this.near)/y,b[11]=-1,b[14]=t?-this.far*this.near/y:2*this.far*this.near/y);let x=ve;for(let e=0;e<4;e++)for(let t=0;t<4;t++)x[e*4+t]=b[t]*_[e*4]+b[4+t]*_[e*4+1]+b[8+t]*_[e*4+2]+b[12+t]*_[e*4+3];T(x,16,`Camera matrix`);for(let e=0;e<6;e++){let n=e>>1,r=e%2==0?1:-1,i=0;for(let a=0;a<4;a++){let o=e===4&&t?x[a*4+2]:x[a*4+3]+r*x[a*4+n];ye[e*4+a]=o,a<3&&(i+=o*o)}_e[0]=i;let a=Math.sqrt(_e[0]);if(!a)throw s(`Invalid frustum`,`camera`);for(let t=0;t<4;t++)ye[e*4+t]/=a}this.matrix.set(x),this.planes.set(ye)}fitToBoundingBox(e,t,{aspect:n=1,duration:r=.3,padding:i=1.1}={}){if(T(e,3,`Bounds`),T(t,3,`Bounds`),e.some((e,n)=>e>t[n])||![n,r,i,this.fov,this.near,this.far].every(Number.isFinite)||n<=0||r<0||i<1||this.fov<=0||this.fov>=180||this.near<=0||this.far<=this.near)throw s(`Invalid fit`,`camera`);let a=e.map((e,n)=>(e+t[n])/2),o=Math.hypot(...t.map((t,n)=>(t-e[n])/2)),c=Math.atan(Math.tan(this.fov*Math.PI/360)*Math.min(1,n)),l=Math.max(o/Math.sin(c),o+this.near)*i,u=this.position.map((e,t)=>e-this.target[t]),d=Math.hypot(...u);if(!d||l+o>=this.far)throw s(`Bounds exceed far: raise camera.far`,`camera`);let f=a.map((e,t)=>e+u[t]/d*l);this.e={position:f,target:a,elapsed:0,duration:r,from:this.position,fromTarget:this.target},this.advance(0)}advance(e){if(!this.e)return;let t=this.e,n=t.duration?Math.min(1,(t.elapsed+=e)/t.duration):1,r=n*n*(3-2*n);this.position=t.from.map((e,n)=>e+(t.position[n]-e)*r),this.target=t.fromTarget.map((e,n)=>e+(t.target[n]-e)*r),n===1&&(this.e=void 0)}cancelFit(){this.e=void 0}},xe=/Mobi|Android/;function Se(e){return e?.exact||(globalThis.margoLow||xe.test(globalThis.navigator?.userAgent)?1:4)}var Ce=`
struct Frame { camera:mat4x4f,eye:vec4f,light:vec4f,radiance:vec4f,ambient:vec4f }
@group(0) @binding(0) var<uniform> frame:Frame;
override C=false;
fn pbrNeutral(input:vec3f)->vec3f {let x=min(input.r,min(input.g,input.b));let offset=select(0.04,x-6.25*x*x,x<0.08);var v=input-offset;let peak=max(v.r,max(v.g,v.b));if(peak<0.76){return v;}let newPeak=1.0-0.24*0.24/(peak+0.24-0.76);v*=newPeak/peak;return mix(v,vec3f(newPeak),1.0-1.0/(0.15*(peak-newPeak)+1.0));}
struct Input { @location(0) position:vec3f,@location(1) normal:vec3f,@location(2) m0:vec4f,@location(3) m1:vec4f,@location(4) m2:vec4f,@location(5) m3:vec4f,@location(6) color:vec4f,@location(7) factors:vec4f }
struct Output { @builtin(position) @invariant clip:vec4f,@location(0) position:vec3f,@location(1) normal:vec3f,@location(2) color:vec3f,@location(3) material:vec4f }
@vertex fn vertex(i:Input)->Output {
let model=mat4x4f(i.m0,i.m1,i.m2,i.m3);let p=model*vec4f(i.position,1);
var o:Output;o.clip=frame.camera*p;o.position=p.xyz;
o.normal=mat3x3f(cross(i.m1.xyz,i.m2.xyz),cross(i.m2.xyz,i.m0.xyz),cross(i.m0.xyz,i.m1.xyz))*i.normal*select(-1.0,1.0,dot(i.m0.xyz,cross(i.m1.xyz,i.m2.xyz))>=0.0);o.normal=select(vec3f(0,1,0),o.normal,dot(o.normal,o.normal)>0.0);
o.color=i.color.rgb;o.material=vec4f(i.factors.xyz,select(-1.0,1.0,dot(i.m0.xyz,cross(i.m1.xyz,i.m2.xyz))>=0.0));return o;
}
@fragment fn fragment(i:Output,@builtin(front_facing) front:bool)->@location(0) vec4f {
let facing=front==(i.material.w>0.0);if(!C&&!facing&&i.material.z<0.5){discard;}
let n=normalize(i.normal)*select(-1.0,1.0,facing);let v=normalize(frame.eye.xyz-i.position);let l=frame.light.xyz;let h=(v+l)/max(length(v+l),0.0001);
let nl=clamp(dot(n,l),0.0,1.0);let nv=clamp(dot(n,v),0.0001,1.0);let nh=clamp(dot(n,h),0.0,1.0);let vh=clamp(dot(v,h),0.0,1.0);
let a=i.material.x*i.material.x;let a2=a*a;let k=cross(n,h);let q=max(dot(k,k),step(nh,0.0))+a2*nh*nh;let d=a2/(3.14159265*q*q);
let g=2.0*nl*nv/max(nl*sqrt(a2+(1.0-a2)*nv*nv)+nv*sqrt(a2+(1.0-a2)*nl*nl),1e-30);
let f0=mix(vec3f(0.04),i.color,i.material.y);let w=1.0-pow(1.0-vh,5.0);let f=1.0-(1.0-f0)*w;
let direct=(0.96*w*(1.0-i.material.y)*i.color/3.14159265+d*g*f/max(4.0*nl*nv,0.0001))*nl;
let linear=direct*frame.radiance.xyz*frame.light.w+i.color*(1.0-i.material.y)*frame.radiance.w*frame.ambient.rgb;
let mapped=pbrNeutral(max(linear,vec3f(0)));return vec4f(select(mapped*12.92,1.055*pow(mapped,vec3f(1.0/2.4))-0.055,mapped>=vec3f(0.0031308)),1);
}`,we={},Te=e=>(e.count||e.redirect)&&!e.claimed;function Ee(e,t,n,r,i,a){if(!r&&!i)return`none`;if(!f(e,t,n))return`attachment`;if(a)throw o(`Partial-view clear: draw extra attachments with clear: false`,`views`);return`draw`}var De=(e,t,n,r,i,a)=>{r*=24,i=i*24>a?a:i*24,i>r&&e.writeBuffer(t,r*4,n,r,i-r)};function Oe(e,t,n,r){let{rows:i,instances:a}=n,o=n.count*24;if(r||!i||!(n.dirty>=0))De(e,t,a,0,o,o),i?.fill(0);else if(n.dirty){let n=i.h??=new Uint16Array(i.buffer,i.byteOffset,i.length*2);for(let r=0,i=0,s=0;r<=n.length;r++){let c=n[r];if(r===n.length)De(e,t,a,i,s,o);else if(c)for(n[r]=0;c;){let n=31-Math.clz32(c&-c),l=~(c>>n),u=n+31-Math.clz32(l&-l),d=r*16+n;d!==s&&(De(e,t,a,i,s,o),i=d),s=r*16+u,c=c>>u<<u}}}n.dirty=0}var ke=(e,t,{signal:n,startupWarning:r=8e3,startupTimeout:i},o)=>new Promise((s,c)=>{let l=1,u=()=>{clearTimeout(p),clearTimeout(m),n?.removeEventListener(`abort`,f)},d=e=>{l=0,u(),c(e)},f=()=>d(n.reason),p=setTimeout(console.warn,r,`Margo: still waiting for ${t} after ${r/1e3} s; see https://margoengine.com/errors#timeout`),m=setTimeout(d,i??3e4,a(`timeout`,`WebGPU ${t} never settled`));n?.aborted?f():n?.addEventListener(`abort`,f),e.then(e=>{u(),l?s(e):o?.(e)},d)}),Ae=class e{o;e;x;q;z;f;H;set onLost(e){this.e.lost.then(t=>{this.i||e(this.memory??a(`failed`,`GPU lost: ${t.message}`,`gpu-lost`),!!this.memory)})}get target(){return{format:this.q,depthFormat:this.f.depthStencil.format,samples:this.f.multisample.count}}get gpu(){return this.e}backend=`webgpu`;g=new Float32Array(32);v=[];k;l;s=!1;cleared=!1;depthView;keepDepth=!1;u;resolvePass;I=[];B=[];r;D;y=!1;G=new Map;w=[];t=0;p;memory;h=!1;j=new Map;n=[];E=new WeakMap;m;A;C;i=!1;static async create(t,n=[],r=Se(),i={},o=!0){let s=navigator.gpu,c=i.powerPreference,l=s&&await ke(s.requestAdapter(c?{powerPreference:c}:/Win/.test(navigator.userAgent)?{}:{powerPreference:`high-performance`}),`requestAdapter`,i);if(!l)throw a(`unsupported`,`WebGPU adapter unavailable`,`webgpu`);let u=l.limits,d=await ke(l.requestDevice({requiredLimits:{maxTextureArrayLayers:u?.maxTextureArrayLayers,maxBufferSize:u?.maxBufferSize,maxStorageBufferBindingSize:u?.maxStorageBufferBindingSize},requiredFeatures:[`depth32float-stencil8`,...n].filter(e=>l.features.has(e))}),`requestDevice`,i,e=>e.destroy());try{let n=navigator.gpu.getPreferredCanvasFormat(),s=d.createShaderModule({code:Ce}),c={layout:`auto`,vertex:{module:s,entryPoint:`vertex`,buffers:[{arrayStride:24,attributes:[{shaderLocation:0,offset:0,format:`float32x3`},{shaderLocation:1,offset:12,format:`float32x3`}]},{arrayStride:96,stepMode:`instance`,attributes:Array.from({length:6},(e,t)=>({shaderLocation:t+2,offset:t*16,format:`float32x4`}))}]},fragment:{module:s,entryPoint:`fragment`,targets:[{format:n}]},depthStencil:{format:d.features.has(`depth32float-stencil8`)?`depth32float-stencil8`:`depth32float`,depthWriteEnabled:!0,depthCompare:`greater-equal`},multisample:{count:r}},l=`createRenderPipelineAsync`,u=await ke(d.createRenderPipelineAsync(c),l,i),f=await ke(d.createRenderPipelineAsync({...c,primitive:{cullMode:`back`},fragment:{...c.fragment,constants:{C:1}}}),l,i),p=t.getContext(`webgpu`);if(!p)throw a(`unsupported`,`No WebGPU canvas`,`webgpu`);let m=new e(t,d,p,n,u,c,f);return o&&m.configure(),m}catch(e){throw d.destroy(),e}}constructor(e,t,n,r,i,o,s){this.o=e,this.e=t,this.x=n,this.q=r,this.z=i,this.f=o,this.H=s,this.m=t.createBuffer({size:128,usage:72}),this.A=t.createBindGroup({layout:i.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:this.m}}]}),this.C=t.createBindGroup({layout:s.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:this.m}}]}),t.lost.then(()=>this.h=!0);let c=t.destroy.bind(t);t.destroy=()=>{this.h=!0,c()},t.addEventListener(`uncapturederror`,({error:e})=>{this.memory||(e instanceof GPUOutOfMemoryError?(this.memory=a(`failed`,`GPU out of memory: ${e.message}`,`gpu-lost`),this.h=!0,t.destroy()):this.p??=a(`failed`,e.message,`gpu-lost`))})}configure(){this.x.configure({device:this.e,format:this.q})}add(e,t){let n=[];try{let r=(e,t)=>{if(e.byteLength>this.e.limits.maxBufferSize)throw s(`GPU buffer limit`,`limits`);let r=this.e.createBuffer({size:e.byteLength,usage:t|8});return n.push(r),this.e.queue.writeBuffer(r,0,e),r},i=r(e.vertices,160),a=r(e.indices,144);if(t*96>this.e.limits.maxBufferSize)throw s(`GPU buffer limit`,`limits`);let o=this.e.createBuffer({size:t*96,usage:168});n.push(o),this.remove(e),this.j.set(e,{vertex:i,index:a,instance:o,frame:-1})}catch(e){for(let e of n)e.destroy();throw e}}remove(e){let t=this.j.get(e);t&&(t.vertex.destroy(),t.index.destroy(),t.instance.destroy(),t.indirect?.destroy(),this.j.delete(e))}geometryBuffers(e){let t=this.j.get(e);if(this.i||this.h||!t)throw a(`state`,`Geometry unavailable`,`device-restore`);return t}render(e,t,n,r,i,a){if(!(this.h||this.i))try{this.J(e,t,n,r,i,a)}catch(e){throw this.p=void 0,e}}J(e,t,n,r,i,a){if(this.p)throw this.p;let s=a?.target,{width:c,height:l}=s?.color??this.o,u=s?.color.format.replace(`-srgb`,``)??this.q,d=this.F(+!!s,c,l,u),f=this.f.multisample.count,m=s?.depth;if(s&&(s.color.sampleCount>1||m&&(m.width!==c||m.height!==l)))throw o(`Invalid view target: use 1-sample colour`,`views`);if(m&&(m.sampleCount!==f||m.format!==this.f.depthStencil.format))throw o(`Invalid view depth: use the scene depth format and samples, or omit depth`,`views`);this.g.set(e.matrix),this.g.set(e.position,16),this.g.set(t.direction,20);let g=Math.hypot(this.g[20],this.g[21],this.g[22]);for(let e=20;e<23;e++)this.g[e]/=g;this.g.set(t.radiance,24),this.g.fill(1,28,31),t.ambient&&this.g.set(t.ambient,28),this.e.queue.writeBuffer(this.m,0,this.g),this.r?.settle();let _=!!a&&a.index+1!==a.count;this.y=_;let v=this.e.createCommandEncoder();this.t++;let y=this.I;for(let e=0;e<n.length;e++)y[e]=n[e];y.length=n.length;let b=s&&s.color.format!==u;b&&this.e.pushErrorScope(`validation`),this.l=s?.color.createView({format:u})??this.x.getCurrentTexture().createView(),b&&this.e.popErrorScope().then(e=>{e&&(this.p=o(`Invalid view target: add viewFormats ['${u}']`,`views`))}),this.k=d.length>1?d[0]:void 0;let S=this.k??this.l,C=m?m.createView():d.at(-1);this.s=(r.revision>0||_)&&!!this.k,this.keepDepth=!!m,this.depthView=C;let T=this.r??={backend:`webgpu`,draw:(e=we)=>{let t=this.r,n=e.colorAttachments?void 0:e.snapshot??t.snapshot;t.snapshot=void 0;let r=t.view?.viewport,i=e.viewport===void 0?r:e.viewport,a=e.scissor===void 0?e.viewport===void 0?t.view?.scissor??r:void 0:e.scissor;p(i,t.width,t.height),p(a,t.width,t.height);let o=e.pipeline??this.z,s=e.bindings??t.bindings;if(!e.pipeline&&(t.shader!==Ce||t.format!==this.q||t.descriptor!==this.f)){let e=t.descriptor.multisample?.count+t.format+t.descriptor.depthStencil?.format;o=this.variant(t.shader,e,e=>({...t.descriptor,vertex:{...this.f.vertex,module:e},fragment:{...this.f.fragment,module:e,targets:[{format:t.format}]}}))}let c=this.A;if(o!==this.z||s.length){let e=this.E.get(o),t=!e||e.bindings.length!==s.length;for(let n=0;!t&&n<s.length;n++){let r=s[n],i=e.bindings[n],a=r.resource,o=i.resource;t=r.binding!==i.binding||(a.buffer?a.buffer!==o.buffer||a.offset!==o.offset||a.size!==o.size:a!==o)}if(t||!e){let t=this.e.createBindGroup({layout:o.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:this.m}},...s]});e={bindings:s.map(({binding:e,resource:t})=>({binding:e,resource:t.buffer?{...t}:t})),group:t},this.E.set(o,e)}c=e.group}let l=t.view?.clear?.color,u=e.clear??(l===!1?!1:typeof l==`string`||!t.view?.index),d=e.clearDepth??t.view?.clear?.depth??e.clear??!0,f=x(l,t.color!==this.k&&t.color!==this.l&&t.format),m=Ee(t.view?i??a:void 0,t.width,t.height,!!u,!!d,e.colorAttachments?.length??0),g=this.u??={colorAttachments:[{view:t.color,clearValue:h,loadOp:`clear`,storeOp:`store`}],depthStencilAttachment:{view:t.depth,depthClearValue:0,depthLoadOp:`clear`,depthStoreOp:`store`}},_=g.colorAttachments,v=_[0],b=g.depthStencilAttachment;v.view=t.color,v.loadOp=m===`attachment`&&u?`clear`:`load`,m===`attachment`&&u&&(v.clearValue=f),b.view=t.depth,b.depthLoadOp=m===`attachment`&&d?`clear`:`load`,v.resolveTarget=t.color===this.k&&!this.s?this.l:void 0,v.storeOp=v.resolveTarget?`discard`:`store`,b.depthStoreOp=this.keepDepth?`store`:v.storeOp,_.length=1,e.colorAttachments&&_.push(...e.colorAttachments);let S=t.descriptor.depthStencil.format.includes(`stencil`);if(b.stencilClearValue=S?e.stencilClear??0:void 0,b.stencilLoadOp=S?m===`draw`?`load`:u||e.stencilClear!==void 0?`clear`:`load`:void 0,b.stencilStoreOp=S?b.depthStoreOp:void 0,t.only&&t.draw===this.D){if(t.joins&&m===`attachment`&&!y.some(Te)){this.cleared=!0;return}t.attach(v,b,!0)}let C=t.encoder.beginRenderPass(g);i&&C.setViewport(...i,0,1),a&&C.setScissorRect(...a),m===`draw`&&w(this.e,this.G,C,{formats:[t.format],depthFormat:t.descriptor.depthStencil.format,writeDepth:!!d,samples:t.descriptor.multisample?.count,writeColor:!!u,tint:f});let T,E=n?.bundle&&n.group===c,D=n&&!E?this.e.createRenderBundleEncoder({colorFormats:[t.format],depthStencilFormat:t.descriptor.depthStencil.format,sampleCount:t.descriptor.multisample?.count}):C;for(let n=0;n<y.length;n++){let r=y[n];if(Te(r)){let n=o===this.z&&!s.length&&!r.mask?this.H:o,i=this.j.get(r.geometry);i.frame!==this.t&&this.upload(r,i,this.t);let a=r.redirect?.args;if(!a&&(e.indirect??t.indirect)&&(a=i.indirect??=this.e.createBuffer({size:20,usage:264}),i.command??=new Uint32Array([r.geometry.indices.length,0,0,0,0]),i.command[1]!==r.count&&(i.command[1]=r.count,this.e.queue.writeBuffer(a,0,i.command))),!E){n!==T&&(T=n,D.setPipeline(n),D.setBindGroup(0,n===o?c:this.C)),D.setVertexBuffer(0,i.vertex),D.setVertexBuffer(1,r.redirect?.instances??i.instance),D.setIndexBuffer(i.index,`uint32`);let e=r.redirect&&r.draws||1;if(!a)D.drawIndexed(r.geometry.indices.length,r.count);else if(r.redirect&&r.multi&&D===C)C.multiDrawIndexedIndirect(a,0,e);else for(let t=0;t<e;t++)D.drawIndexedIndirect(a,t*20)}}}n&&(E||(n.bundle=D.finish(),n.group=c),C.executeBundles([n.bundle])),C.end()},attach:(e,t,n)=>{if(this.cleared){let n=this.u.colorAttachments[0],r=this.u.depthStencilAttachment;this.cleared=!1,e.loadOp=n.loadOp,e.clearValue=n.clearValue,t.depthLoadOp=r.depthLoadOp,t.depthClearValue=r.depthClearValue,r.stencilLoadOp&&(t.stencilReadOnly=void 0,t.stencilLoadOp=r.stencilLoadOp,t.stencilClearValue=r.stencilClearValue,t.stencilStoreOp=`store`)}n&&this.r.last&&this.s&&!this.y&&e.view===this.k&&t.view===this.depthView&&(e.resolveTarget=this.l,e.storeOp=`discard`,t.depthStoreOp=this.keepDepth?`store`:`discard`,t.stencilStoreOp&&=t.depthStoreOp,this.s=!1)},settle:()=>{this.cleared&&(this.cleared=!1,this.r.encoder.beginRenderPass(this.u).end())}};for(T.batches=y,T.draw=this.D??=T.draw,T.descriptor=this.f,T.device=this.e,T.encoder=v,T.color=S,T.depth=C,T.camera=e,T.view=a&&{id:a.id,camera:e,viewport:a.rect,scissor:a.scissor,index:a.index,count:a.count,clear:a.clear,layers:a.layers,target:a.target},T.width=c,T.height=l,T.delta=i,T.format=u,T.shader=Ce,T.bindings=this.w,T.indirect=!1;this.w.length;)this.w.pop();if(r.execute(T),!this.h&&!this.i){if(this.s&&!this.y){let e=this.resolvePass??={colorAttachments:[{view:S,loadOp:`load`,storeOp:`store`}],depthStencilAttachment:{view:C,depthLoadOp:`load`,stencilReadOnly:!0}},t=e.colorAttachments[0];t.view=S,t.resolveTarget=this.l,t.storeOp=_?`store`:`discard`,e.depthStencilAttachment.view=C,e.depthStencilAttachment.depthStoreOp=_||m?`store`:`discard`,v.beginRenderPass(e).end()}this.B[0]=v.finish(),this.e.queue.submit(this.B)}}F(e,t,n,r){let i=this.v[e];if(!i||i.width!==t||i.height!==n||i.format!==r){for(let e of i?.textures??[])e.destroy();i=this.v[e]={width:t,height:n,format:r,textures:[],views:[]};for(let e of[r,this.f.depthStencil.format].slice(this.f.multisample.count===4?0:1)){let r=this.e.createTexture({size:[t,n],sampleCount:this.f.multisample.count,format:e,usage:16});i.textures.push(r),i.views.push(r.createView())}}return i.views}upload(e,t,n){Oe(this.e.queue,t.instance,e,t.frame<0),t.frame=n}variant(e,t,n){for(let n=0;n<this.n.length;n++)if(this.n[n][0]===e&&this.n[n][1]===t)return this.n[n][2];if(this.n.length>=64)throw s(`Shader limit: 64`,`limits`);let r=this.e.createRenderPipeline(n(this.e.createShaderModule({code:e})));return this.n.push([e,t,r]),r}async pick(e,t,n,r,i,a,o){if(this.h||this.i)return null;let s,c,l,u;try{let d=this.e;s=d.createTexture({size:[1,1],format:`r32uint`,usage:17}),c=d.createTexture({size:[1,1],format:`depth32float`,usage:16}),l=d.createBuffer({size:4,usage:9});let f=e.matrix.slice(),p=o?.[0]??this.o.width,m=o?.[1]??this.o.height,h=2*(Math.floor(i)+.5)/p-1,g=1-2*(Math.floor(a)+.5)/m;for(let t=0;t<4;t++)f[t*4]=(e.matrix[t*4]-h*e.matrix[t*4+3])*p,f[t*4+1]=(e.matrix[t*4+1]-g*e.matrix[t*4+3])*m;let _=new Float32Array(32);_.set(f),_.set(e.position,16),_.set(t.direction,20),_.set(t.radiance,24),_.fill(1,28,31),t.ambient&&_.set(t.ambient,28),u=d.createBuffer({size:128,usage:72}),d.queue.writeBuffer(u,0,_);let v=d.createCommandEncoder(),y={backend:`webgpu`,device:d,encoder:v,color:s.createView(),depth:c.createView(),camera:e,width:this.o.width,height:this.o.height,delta:0,format:this.q,shader:Ce,bindings:[],indirect:!1,descriptor:this.f,draw:()=>{}};r.prepare(y);let b=y.shader.replace(`@location(3) material:vec4f`,`@location(3) material:vec4f,@location(4) @interpolate(flat) id:u32`).replace(`o.color=i.color.rgb`,`o.id=u32(i.factors.w)+1u;o.color=i.color.rgb`).replace(`->@location(0) vec4f {`,`->@location(0) u32 {`).replace(/let n=normalize\(i.normal\)[\s\S]*$/,`return i.id;
}`),x=this.variant(b,``,e=>({...this.f,multisample:{count:1},vertex:{...this.f.vertex,module:e},fragment:{module:e,entryPoint:`fragment`,targets:[{format:`r32uint`}]},depthStencil:{format:`depth32float`,depthWriteEnabled:!0,depthCompare:`greater-equal`}})),S=d.createBindGroup({layout:x.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:u}},...y.bindings]}),C=v.beginRenderPass({colorAttachments:[{view:s.createView(),clearValue:[0,0,0,0],loadOp:`clear`,storeOp:`store`}],depthStencilAttachment:{view:c.createView(),depthClearValue:0,depthLoadOp:`clear`,depthStoreOp:`store`}});C.setPipeline(x),C.setBindGroup(0,S);for(let e of n)if(e.count){let t=this.j.get(e.geometry);this.upload(e,t,this.t-1),C.setVertexBuffer(0,t.vertex),C.setVertexBuffer(1,t.instance),C.setIndexBuffer(t.index,`uint32`),C.drawIndexed(e.geometry.indices.length,e.count)}if(C.end(),this.h||this.i||(v.copyTextureToBuffer({texture:s},{buffer:l},[1,1]),d.queue.submit([v.finish()]),!await l.mapAsync(1).then(()=>1,e=>{if(this.h||this.i)return 0;throw e})))return null;let w=new Uint32Array(l.getMappedRange())[0];return l.unmap(),w===0?null:w-1}finally{u?.destroy(),s?.destroy(),c?.destroy(),l?.destroy()}}dispose(e=!0){if(!this.i){this.i=!0;for(let e of this.j.keys())this.remove(e);for(let e of this.v)for(let t of e?.textures??[])t.destroy();this.m.destroy(),e&&this.x.unconfigure(),this.e.destroy()}}},je=class{revision=0;e=[{name:`main`,order:0,joins:!0,execute:e=>{e.only=!0,e.draw(),e.only=!1}}];g;f=!1;idle(){if(this.f)throw a(`state`,`Graph executing`,`reentrancy`)}add(e){if(this.idle(),!e.name||!Number.isFinite(e.order)||typeof e.execute!=`function`||this.e.some(t=>t.name===e.name))throw o(`Invalid pass`,`arguments`);let t={...e,owner:this.g,execute:t=>e.execute(t),prepare:t=>e.prepare?.(t)};return this.e.push(t),this.e.sort((e,t)=>e.order-t.order),this.revision++,()=>{this.idle(),this.e=this.e.filter(e=>e!==t),this.revision++}}withOwner(e,t){this.idle();let n=this.g;this.g=e;try{t()}finally{this.g=n}}removeOwner(e){this.idle(),this.e=this.e.filter(t=>t.owner!==e),this.revision++}execute(e){if(this.f)throw a(`state`,`Graph recursion`,`reentrancy`);this.f=!0;try{for(let t=0;t<this.e.length;t++)e.last=t+1===this.e.length&&this.e[t].joins,e.joins=this.e[t+1]?.joins,this.e[t].execute(e),e.backend===`webgpu`&&!e.joins&&e.settle?.()}finally{this.f=!1}}prepare(e){if(this.f)throw a(`state`,`Graph recursion`,`reentrancy`);this.f=!0;try{for(let t of this.e)t.prepare?.(e)}finally{this.f=!1}}},Me=`1.0.0`,Ne={version:Me,source:import.meta.url};function Pe(e=Me,t=import.meta.url){return{version:e,source:t,runtime:Ne}}function Fe(e,t=Pe()){let n=e?.coreRequirement?.runtime;if(n&&(n.version!==t.version||n.version!==t.runtime.version||n!==t.runtime))throw a(`version`,`core ${n.version} ${n.source}; ${t.source} needs ${t.version}, got ${t.runtime.version} ${t.runtime.source}`);return e}var Ie=`Engine disposed`,Le=`WebGPU required`,Re=[`x`,`y`,`z`],ze=[`sx`,`sy`,`sz`],Be=new WeakMap,Ve=(e,t)=>{try{t()}catch(t){e.push(t)}},He=class{e;f;constructor(e,t){this.e=e,this.f=t}h(e){return this.e.check(),this.f===`rotation`?this.e.engine.store.rotations[this.e.id*3+e]:this.e.engine.store.transforms[(this.f===`scale`?ze:Re)[e]][this.e.id]}g(e){if(typeof e!=`number`||!(e<34028235677973366e22&&e>-34028235677973366e22))throw s(`Invalid transform`,`transform`)}i(e,t){this.e.check(),this.g(t),this.f===`rotation`?(this.e.engine.store.rotations[this.e.id*3+e]=t,this.e.syncRotation()):this.e.engine.store.transforms[(this.f===`scale`?ze:Re)[e]][this.e.id]=t}set(e,t,n){this.e.check(),this.g(e),this.g(t),this.g(n);let r=this.f===`scale`?ze:Re,i=this.e.engine.store.transforms,a=this.e.id;for(let o=0;o<3;o++){let s=o===0?e:o===1?t:n;this.f===`rotation`?this.e.engine.store.rotations[a*3+o]=s:i[r[o]][a]=s}return this.f===`rotation`&&this.e.syncRotation(),this}setAll(e){return this.set(e,e,e)}get x(){return this.h(0)}set x(e){this.i(0,e)}get y(){return this.h(1)}set y(e){this.i(1,e)}get z(){return this.h(2)}set z(e){this.i(2,e)}},Ue=(e,t,r,i)=>{let a=n(4,r[i],r[i+1],r[i+2],r[i+3]);if(!a)throw s(`Quaternion nonzero`,`transform`);let o=r[i]/a,c=r[i+1]/a,l=r[i+2]/a,u=r[i+3]/a,d=e.transforms,f=e.rotations,p=t*3;d.qx[t]=o,d.qy[t]=c,d.qz[t]=l,d.qw[t]=u;let m=2*(o*l+u*c),h=2*(u*l-o*c),g=1-2*(c*c+l*l);f[p+1]=Math.asin(m>1?1:m<-1?-1:m),h*h+g*g<36e-13?(f[p]=0,f[p+2]=2*Math.atan2(l,u)):(f[p]=Math.atan2(2*(u*o-c*l),1-2*(o*o+c*c)),f[p+2]=Math.atan2(h,g))},We=(e,t)=>+(e[t+22]>.5||e[t]*(e[t+5]*e[t+10]-e[t+6]*e[t+9])-e[t+4]*(e[t+1]*e[t+10]-e[t+2]*e[t+9])+e[t+8]*(e[t+1]*e[t+6]-e[t+2]*e[t+5])<0),Ge=(e,t)=>{let n=t/24,r=1<<(n&31),i=e.rows;e.dirty>=0&&!(i[n>>5]&r)&&(i[n>>5]|=r,e.dirty++)},Ke=e=>Object.assign(e,{matrix:e.engine.store.matrices.subarray(e.id*16,e.id*16+16)}),qe=class{engine;id;scene;name=``;geometry=null;e=new O;get material(){return this.e}set material(e){if(!(e instanceof O))throw o(`Invalid material`,`arguments`);this.e=e,this.engine.collected=-1}f=!0;get receiveShadow(){return this.f}set receiveShadow(e){if(typeof e!=`boolean`)throw o(`receiveShadow: boolean`,`arguments`);this.f=e,this.engine.collected=-1}constructor(e,t,n=e.scene){this.engine=e,this.id=t,this.scene=n;for(let e of[`position`,`rotation`,`scale`]){let t=new He(this,e);Object.defineProperty(this,e,{get:()=>t,set:c,enumerable:!0})}Ke(this)}get visible(){return this.check(),this.engine.store.hidden[this.id]===0}set visible(e){if(this.check(),typeof e!=`boolean`)throw o(`Visibility: boolean`,`arguments`);this.engine.store.hidden[this.id]=+!e}check(){if(this.engine.disposed||this.engine.meshes.get(this.id)!==this)throw a(`disposed`,`Mesh disposed`)}setPosition(e){return this.check(),T(e,3,`Position`),this.position.set(e[0],e[1],e[2]),this}setScale(e){return this.check(),T(e,3,`Scale`),this.scale.set(e[0],e[1],e[2]),this}setRotation(e){return this.check(),T(e,3,`Rotation`),this.rotation.set(e[0],e[1],e[2]),this}syncRotation(){j(this.engine.store,this.id)}setQuaternion(e){return this.check(),T(e,4,`Quaternion`),Ue(this.engine.store,this.id,e,0),this}setParent(e){if(this.check(),e?.check(),e&&(e.engine!==this.engine||e.scene!==this.scene))throw o(`Foreign parent`,`hierarchy`);let t=0;for(let n=e?.id??-1;n!==-1;n=this.engine.store.parents[n]){if(n===this.id)throw o(`Hierarchy cycle`,`hierarchy`);if(++t>=64)throw s(`Parent depth: 64`,`hierarchy`)}let n=e=>{let t=0;for(let r of e?.kids??[])t=Math.max(t,1+n(this.engine.meshes.get(r)));return t};if(e&&t+n(this)>=64)throw s(`Parent depth: 64`,`hierarchy`);let r=this.engine.store.parents;return this.engine.meshes.get(r[this.id])?.kids?.delete(this.id),e&&(e.kids??=new Set).add(this.id),r[this.id]=e?.id??-1,this}setGeometry(e){if(this.check(),e!==null&&!(e instanceof E))throw o(`Invalid geometry`,`arguments`);if(e===this.geometry)return this;e&&this.engine.retain(e);let t=this.geometry;this.geometry=e;let n=this.engine.store.bounds;return n.fill(0,this.id*4,this.id*4+4),e&&n.set(e.bounds,this.id*4),t&&this.engine.release(t),this.engine.collected=-1,this}setMaterial(e){return this.check(),this.material=e,this}dispose(){this.engine.meshes.get(this.id)===this&&this.engine.remove(this)}},Je=class{engine;name;background;frameGraph=new je;plugins=new Map;meshes=new Map;stats={visible:0,drawCalls:0};lighting={direction:new Float32Array([3,5,4,3]),radiance:new Float32Array([1,1,1,.15]),ambient:new Float32Array([1,1,1])};constructor(e,t){this.engine=e,this.name=t}createMesh(e=null){return this.engine.createMesh(e,this)}use(e){return this.engine.use(e,this),this}removePlugin(e){this.engine.removePlugin(e,this)}dispose(){let e=this.engine,t=[];if(this===e.scene)throw o(`Default scene: dispose the engine instead`,`scene`);if(e.scenes.delete(this)){for(let n of this.plugins.keys())Ve(t,()=>e.removePlugin(n,this));for(let t of this.meshes.values())e.remove(t);if(t.length)throw t[0]}}},Ye=class e{canvas;store;renderer;fallbackReason;coreRequirement=Pe();scene;scenes=new Set;meshes=new Map;camera;disposed=!1;onError=e=>{typeof reportError==`function`?reportError(e):console.error(e)};pace;maxDelta=.1;views;j=new Map;l=[];I=new WeakMap;C=0;R=[];D=0;r=0;collected=-1;unshadowed=0;L;K=-1;w=[];F;m;t=new Set;p=null;o=0;s=!1;f=0;U=!0;q={delta:null};k=!1;h;A=new AbortController;y=0;B=0;g;e=-1;v;x;J=new WeakMap;features;exact;fixed;power;get frameGraph(){return this.g.frameGraph}get lighting(){return this.g.lighting}get stats(){return this.g.stats}get plugins(){return this.g.plugins}static async create(t,n={}){if(!t||typeof t.getContext!=`function`)throw o(`Expected canvas`,`arguments`);let r=n.backend??`auto`;if(![`auto`,`webgpu`,`webgl2`].includes(r))throw o(`Unknown backend`,`arguments`);let i=n.exactSize,c=n.antialias??!i?void 0:1;if(Array.isArray(i)){if(i.length!==2||!i.every(e=>Number.isInteger(e)&&e>0&&e<=8192))throw s(`Invalid exactSize`,`pixel-exact`);[t.width,t.height]=i}let l=await ge.create(n.capacity??1024),u,d=null;try{if(n.signal?.throwIfAborted(),r!==`webgl2`)try{u=await Ae.create(t,n.features,c,n)}catch(e){if(r===`webgpu`||n.signal?.aborted)throw e;d=String(e)}u??=(n.fallback??(()=>{throw a(`unsupported`,r===`webgl2`?`webgl2 needs fallback: webglRenderer`:`WebGPU unavailable`,`webgpu`)}))(t);let o=new e(t,l,u,n.camera,d);return o.features=n.features,o.exact=c,o.fixed=i?1:void 0,o.power=n.powerPreference,o}catch(e){throw u?.dispose(),l.dispose(),e}}constructor(e,t,n,r,i){this.canvas=e,this.store=t,this.renderer=n,this.fallbackReason=i,this.camera=new be(r),this.scenes.add(this.scene=this.g=new Je(this,`default`)),this.F=new Uint8Array(t.capacity),this.m=new Int32Array(t.capacity),this.W()}W(){let e=this.renderer,t=(n,r)=>{if(this.disposed||this.k||this.renderer!==e)return;let i=()=>t(n,r);if(this.h)return void this.h.then(i,i);r&&this.onError(n),this.B=0,++this.y<4?this.rebootDevice().catch(e=>this.disposed||this.onError(e)):this.y===4&&this.onError(a(`failed`,`GPU lost 4 times; reload the page`,`gpu-lost`))};e.onLost=t}rebootDevice(){return this.disposed||this.k?Promise.reject(a(`disposed`,Ie)):this.backend===`webgpu`?(this.h||=(async()=>{let e=this.renderer,t=await Ae.create(this.canvas,this.features,this.exact,{powerPreference:this.power,signal:this.A.signal},!1);try{this.A.signal.throwIfAborted();for(let e of this.j.values())t.add(e.geometry,e.instances.length/24);t.configure()}catch(e){throw t.dispose(!1),e}this.renderer=t,this.W(),e.dispose(!1);let n=[];for(let e of this.scenes){let t=this.i(e);for(let t of e.plugins.values())Ve(n,()=>t.onDeviceRestored?.(this));this.i(t)}if(n.length)throw n[0]})().finally(()=>{this.h=void 0}),this.h):Promise.reject(a(`unsupported`,Le,`webgpu`))}O(){return this.y&&++this.B>=120&&(this.y=this.B=0),!0}get backend(){return this.renderer.backend}get renderTarget(){return this.renderer.target??null}get gpu(){return this.renderer.gpu??null}geometryBuffers(e){if(this.disposed||this.k||this.h)throw a(`state`,`Geometry unavailable`,`device-restore`);return e.indices.length?this.renderer.geometryBuffers?.(e)??null:null}hasPlugin(e){return this.plugins.has(e)}i(e){let t=this.g;if(t!==e){for(let n of this.j.values()){let r=this.J.get(n);r||this.J.set(n,r=new WeakMap),r.set(t,[n.claimed,n.redirect]),[n.claimed,n.redirect]=r.get(e)??[]}this.g=e}return t}n(){if(this.disposed||this.k)throw a(`disposed`,Ie)}u(e){if(!this.scenes.has(e))throw o(`Unknown scene: use engine.createScene()`,`scene`)}use(e,t=this.g){this.n(),e.coreRequirement&&Fe(this,e.coreRequirement),this.u(t);let n=e.name,r=t.plugins;if(!n||r.has(n)||Be.has(e)||typeof e.setup!=`function`)throw o(`Invalid plugin`,`arguments`);let i=this.i(t);try{t.frameGraph.withOwner(n,()=>{r.set(n,e);for(let[e,t]of[...r])t.late&&(r.delete(e),r.set(e,t));Be.set(e,t);try{e.setup(this),e.registerPasses?.(t.frameGraph)}catch(i){t.frameGraph.removeOwner(n),r.delete(n),Be.delete(e);try{e.dispose?.()}catch{}throw i}})}finally{this.i(i)}return this}removePlugin(e,t=this.g){let n=t.plugins.get(e);if(!n)return;t.frameGraph.removeOwner(e),t.plugins.delete(e),Be.delete(n);let r=this.i(t);try{n.dispose?.()}finally{this.i(r)}}createScene(e=`scene`){this.n();let t=new Je(this,e);return this.scenes.add(t),t}sceneOf(e){let t=Be.get(e);return t?.engine===this?t:void 0}createMesh(e=null,t=this.g){if(this.n(),this.u(t),e?.check(),e&&(e.engine!==this||e.scene!==t))throw o(`Foreign parent`,`hierarchy`);let n=this.R.pop()??this.D++;if(n>=this.store.capacity)try{let e=Math.min(n*2,1<<23),t=new Uint8Array(e),r=new Int32Array(e);this.store.grow(e),this.F=t,this.m=r,this.meshes.forEach(Ke)}catch(e){throw this.D=n,e}let r=this.store.transforms;for(let e of[`x`,`y`,`z`,`qx`,`qy`,`qz`])r[e][n]=0;for(let e of[`qw`,`sx`,`sy`,`sz`])r[e][n]=1;this.store.parents[n]=-1,this.store.constrained[n]=0,this.store.hidden[n]=0,this.store.rotations.fill(0,n*3,n*3+3);let i=new qe(this,n,t);this.meshes.set(n,i),t.meshes.set(n,i),i.born=this.r++,this.store.active[n]=1;try{return i.setParent(e)}catch(e){throw i.dispose(),e}}remove(e){let t=this.store.parents;if(e.check(),!this.k){for(let n of e.kids??[])t[n]=-1;e.setParent(null)}e.geometry&&this.release(e.geometry),this.meshes.delete(e.id),e.scene.meshes.delete(e.id),this.r++,this.store.active[e.id]=0,this.store.visible[e.id]=0,this.R.push(e.id)}writePoses(e,t,n=e.length){this.n();let{transforms:r,active:i}=this.store;if(!(n>=0&&n<=e.length&&t.length>=n*7))throw s(`Invalid poses`,`transform`);for(let r=0,o=0;r<n;r++,o+=7){if(i[e[r]]!==1)throw a(`disposed`,`Mesh disposed`);for(let e=o;e<o+7;e++){let n=t[e];if(typeof n!=`number`||!(n<34028235677973366e22&&n>-34028235677973366e22))throw s(`Invalid transform: ${r}`,`transform`)}if(!(t[o+3]||t[o+4]||t[o+5]||t[o+6]))throw s(`Quaternion nonzero: ${r}`,`transform`)}for(let i=0,a=0;i<n;i++,a+=7){let n=e[i];r.x[n]=t[a],r.y[n]=t[a+1],r.z[n]=t[a+2],Ue(this.store,n,t,a+3)}}retain(e){if(!e.indices.length)return;let t=this.j.get(e)??{geometry:e,instances:new Float32Array,rows:new Uint32Array,count:0,references:0};if(t.references>=t.instances.length/24){let n=(t.references+1)*2,r=new Float32Array(n*24),i=new Uint32Array(n+31>>5);this.renderer.add(e,n),t.instances=r,t.rows=i,this.collected=-1}t.references++||(this.j.set(e,t),this.l.push(t))}release(e){if(!e.indices.length)return;let t=this.j.get(e);--t.references===0&&(this.renderer.remove(e),this.j.delete(e),this.l.splice(this.l.indexOf(t),1))}Y=e=>{(this.e===-1||d(e)&this.e)&&(this.unshadowed+=+!e.receiveShadow,e.geometry?.indices.length&&this.store.visible[e.id]&&this.T(e))};T(e){if(this.I.get(e.material)!==this.C){let t=e.material.data;T(t,8,`Material`);for(let e=0;e<8;e++)if(t[e]<0||t[e]>1)throw s(`Invalid material`,`material`);if(t[3]!==1||t[4]<Math.fround(.045)||t[6]!==0&&t[6]!==1)throw s(`Invalid material`,`material`);this.I.set(e.material,this.C),this.w.push([e.material,...t])}let t=this.j.get(e.geometry),n=t.count++*24;this.m[e.id]=n,t.instances.set(e.matrix,n),t.instances.set(e.material.data,n+16),e.receiveShadow||(t.instances[n+22]+=.25),t.instances[n+23]=e.id,t.mask+=We(t.instances,n),Ge(t,n)}render({camera:e=this.camera,culling:t=!0,delta:n=0,views:r}={}){if(this.f)throw a(`state`,`Render recursion`,`reentrancy`);if(r)return this.a(r,t,n);if(!(e instanceof be))throw o(`Invalid camera`,`arguments`);this.f=1,this.v=void 0;let i=!1;try{this.G(t,n,e);let r=this.g.background,{width:i,height:a}=this.canvas;!this.h&&!this.disposed&&this.O()&&(this.f=2)&&this.renderer.render(e,this.lighting,this.l,this.frameGraph,n,r===void 0&&this.e===-1?void 0:{rect:[0,0,i,a],index:0,count:1,id:`0`,clear:r===void 0?void 0:{color:r??!1},layers:this.e===-1?void 0:this.e})}catch(e){throw i=!0,e}finally{try{e!==this.camera&&!this.disposed&&!this.k&&(this.camera.update(this.canvas.width/this.canvas.height,this.backend===`webgpu`),this.store.planes.set(this.camera.planes),this.store.tick(this.U),this.e=this.H(this.camera),this.M())}catch(e){if(!i)throw e}finally{this.P()}}}P(){let e=this.f>2;this.f=0,e&&this.dispose()}a(e,t,n){if(!Array.isArray(e)||!e.length)throw o(`Invalid views`,`views`);this.f=1;let r=new Set,i=new Set,a=[],s=e=>e?.target?.color??this.canvas,c=new Map,l=new Map;for(let t of e)c.set(s(t),(c.get(s(t))??0)+1);let u=[...c.keys()],d=e.map((e,t)=>t).sort((t,n)=>u.indexOf(s(e[t]))-u.indexOf(s(e[n])));try{this.E();for(let u of d){let d=e[u];if(!(d?.camera instanceof be)||!d.viewport)throw o(`Invalid view: pass {camera, viewport}`,`views`);let f={...d,viewport:[...d.viewport],scissor:d.scissor&&[...d.scissor]},p=f.scene??this.scene,m=f.target?.color,h=m?[m.width,m.height]:[this.canvas.width,this.canvas.height],g=this.z(f.viewport,f.pixels,h),_=!i.has(p);if(this.u(p),this.i(p),this.G(t,r.has(f.camera)?0:n,f.camera,g,_,n,f.layers),this.disposed||(r.add(f.camera),i.add(p),!this.h&&(u||this.O())&&(this.f=2)&&this.renderer.render(f.camera,this.lighting,this.l,this.frameGraph,_?n:0,{rect:g,scissor:f.scissor&&this.z(f.scissor,f.pixels,h),layers:this.e===-1?void 0:this.e,index:l.get(s(f))??0,count:c.get(s(f)),id:f.id??String(u),clear:f.clear??(p.background===void 0?void 0:{color:p.background??!1}),target:f.target}),l.set(s(f),(l.get(s(f))??0)+1),m||a.push(f),this.f>2))break;this.f=1}}finally{this.P(),this.v=a,this.i(this.scene)}}z(e,t,[n,r],i){let a=t?[...e]:[Math.round(e[0]*n),Math.round(e[1]*r),Math.round((e[0]+e[2])*n)-Math.round(e[0]*n),Math.round((e[1]+e[3])*r)-Math.round(e[1]*r)];return i||p(a,n,r),a}G(e,t,n=this.camera,r,i=!0,a=t,o){if(this.n(),!Number.isFinite(a)||a<0||a>1)throw s(`Invalid delta`,`arguments`);if(this.N=a,i&&this.plugins.forEach(this.Z),this.disposed)return;r||this.E(),n.advance(t),n.update(r?r[2]/r[3]:this.canvas.width/this.canvas.height,this.backend===`webgpu`),this.e=this.H(n,o),this.store.planes.set(n.planes),this.store.tick(e);let{direction:c,radiance:l,ambient:u}=this.lighting;T(c,4,`Light`),T(l,4,`Radiance`),T(u,3,`Ambient`);let d=!(c[0]||c[1]||c[2])||c[3]<0;for(let e=0;e<4;e++)d||=l[e]<0||e<3&&u[e]<0;if(d)throw s(`Invalid lighting`,`lighting`);if(this.M(),this.f){let{stats:e}=this,t=this.l;e.visible=e.drawCalls=0;for(let n=0;n<t.length;n++)e.visible+=t[n].count,(t[n].count||t[n].redirect)&&!t[n].claimed&&e.drawCalls++}n===this.camera&&(this.U=e)}H(e,t){return(t===void 0?u()?.cameras.get(e)??-1:m(t,`View layers`))|0}E(){if(this.fixed)return;let e=Math.min(globalThis.devicePixelRatio??1,globalThis.margoLow||2,4/Se(this)),t=Math.round(this.canvas.clientWidth*e)||this.canvas.width,n=Math.round(this.canvas.clientHeight*e)||this.canvas.height,r=Math.min(1,(this.gpu?.limits.maxTextureDimension2D??4096)/Math.max(t,n)),i=Math.max(1,Math.round(t*r)),a=Math.max(1,Math.round(n*r));this.canvas.width!==i&&(this.canvas.width=i),this.canvas.height!==a&&(this.canvas.height=a)}M(){let{visible:e,changed:t}=this.store,n=this.F,r=this.g,i=this.e,a=this.collected!==this.r||this.L!==r||this.K!==i||i!==-1&&!!u()?.source;for(let e=0;!a&&e<this.w.length;e++)for(let t=0,n=this.w[e];!a&&t<8;t++)a=n[0].data[t]!==n[t+1];if(a){this.collected=-1;for(let e of this.l)e.count=e.mask=0,e.dirty=-1;this.unshadowed=0,this.C++,this.w.length=0,this.m.fill(-1),r.meshes.forEach(this.Y),this.collected=this.r,this.L=r,this.K=i,n.set(e),t.fill(0)}else{for(let a=0;a<this.D;a++)if(e[a]!==n[a]){let o=this.meshes.get(a),s=this.m[a];if(o?.geometry?.indices.length&&o.scene===r&&(i===-1||d(o)&i)&&+(s>=0)!==e[a]){if(s<0)this.T(o),t[a]=0;else{let e=this.j.get(o.geometry),t=--e.count*24,n=e.instances;e.mask-=We(n,s),s!==t&&(n.copyWithin(s,t,t+24),this.m[n[s+23]]=s,Ge(e,s)),this.m[a]=-1}}n[a]=e[a]}for(let e=t.indexOf(1);e>=0;e=t.indexOf(1,e+1)){t[e]=0;let n=this.m[e];if(n>=0){let t=this.meshes.get(e),r=this.j.get(t.geometry);r.mask-=We(r.instances,n),r.instances.set(t.matrix,n),r.mask+=We(r.instances,n),Ge(r,n)}}}}pick(e,t,n){let r=n&&{...n},i=this.x??(this.f?Promise.resolve():void 0),a,o=this.x=new Promise(e=>a=e),s=i?i.then(()=>this.disposed||this.k?null:this.S(e,t,r)):this.S(e,t,r),c=()=>{this.x===o&&(this.x=void 0),a()};return s.then(c,c),s}async S(e,t,n){if(![e,t].every(Number.isFinite))throw s(`Invalid pick`,`views`);if(this.n(),this.backend!==`webgpu`)throw a(`unsupported`,Le,`webgpu`);let r=this.canvas.clientWidth||this.canvas.width,i=this.canvas.clientHeight||this.canvas.height;if(e<0||t<0||e>=r||t>=i||this.h)return null;this.E();let c=this.renderer,l=this.r,u=[this.canvas.width,this.canvas.height],f=e*u[0]/r,p=t*u[1]/i,m=e=>!e||f>=e[0]&&p>=e[1]&&f<e[0]+e[2]&&p<e[1]+e[3],h=(e,t)=>({...e,viewport:this.z(e.viewport,e.pixels,u,t),scissor:e.scissor&&this.z(e.scissor,e.pixels,u,t),pixels:!0}),g=n&&h(n);if(!n&&this.v){for(let e of this.v){let t=h(e,!0);m(t.viewport)&&m(t.scissor)&&(g=t)}if(!g)return null}if(g&&!(m(g.viewport)&&m(g.scissor)))return null;let _=g?.scene??this.scene,v=g?.camera??this.camera,y=g?.viewport;if(this.u(_),!(v instanceof be))throw o(`Invalid camera`,`arguments`);let b=this.i(_),x;try{this.G(!0,0,v,y,!0,0,g?.layers),g&&(g.layers=this.e===-1?void 0:this.e);let n=[...this.plugins.values()].find(e=>e.onPick);x=n?n.onPick(e,t,g):c.pick(v,this.lighting,this.l,this.frameGraph,f-(y?.[0]??0),p-(y?.[1]??0),y&&[y[2],y[3]]).then(e=>this.meshes.get(e??-1)??null)}finally{this.i(b)}let S=this.e,C=await x;return this.renderer===c&&(!C||this.meshes.get(C.id)===C&&C.born<l&&C.scene===_&&(S===-1||d(C)&S))?C:null}onFrame(e){return this.t.add(e),()=>{this.t.delete(e)}}start({culling:e}={}){this.n(),this.q.culling=e,!this.s&&(this.s=!0,this.o=0,globalThis.document?.addEventListener(`visibilitychange`,this.V),this.p=requestAnimationFrame(this.Q))}V=()=>{this.o=0};N=0;Z=e=>e.onPreUpdate?.(this.N);X=e=>e(this,this.q.delta);Q=e=>{if(this.p=null,this.s){if(!this.pace||this.pace(e)){let t=(e-this.o)/1e3,n=this.maxDelta,r=this.o?t!==t||t<n?t:n:0;this.o=e;try{this.q.delta=r,this.t.forEach(this.X),this.q.views=this.views?.length?this.views:void 0,this.disposed||this.render(this.q)}catch(e){this.stop(),this.onError(e);return}}this.s&&(this.p??=requestAnimationFrame(this.Q))}};stop(){this.s=!1,this.p!==null&&cancelAnimationFrame(this.p),this.p=null,this.o=0,globalThis.document?.removeEventListener(`visibilitychange`,this.V)}dispose(){if(this.disposed||this.k||this.f>1&&(this.f=3))return;this.k=!0,this.stop(),this.A.abort(a(`disposed`,Ie));let e=[];for(let t of this.scenes)for(let n of t.plugins.keys())Ve(e,()=>this.removePlugin(n,t));for(let t of this.meshes.values())Ve(e,()=>t.dispose());if(this.t.clear(),Ve(e,()=>this.renderer.dispose()),Ve(e,()=>this.store.dispose()),this.disposed=!0,e.length)throw e[0]}};if(Symbol.dispose)for(let e of[Ye,qe,Je])e.prototype[Symbol.dispose]=e.prototype.dispose;var Xe=(e,t=Me,n=import.meta.url)=>(Fe(e,Pe(t,n)),e),Ze=`modulepreload`,Qe=function(e,t){return new URL(e,t).href},$e={},et=function(e){return e.pathname.endsWith(`.css`)},tt=function(e,t,n){if(t in e)return e[t];let r=n();if(!r){e[t]=void 0;return}let i=r.then(()=>{e[t]=void 0},n=>{throw e[t]=void 0,n});return e[t]=i,i},R=function(e,t,n){let r=Promise.resolve();if(t&&t.length>0){let e,i=document.querySelector(`meta[property=csp-nonce]`),a=i?.nonce||i?.getAttribute(`nonce`);function o(e){return Promise.all(e.map(e=>Promise.resolve(e).then(e=>({status:`fulfilled`,value:e}),e=>({status:`rejected`,reason:e}))))}function s(e){return import.meta.resolve?new URL(import.meta.resolve(e)):new URL(e,import.meta.url)}r=o(t.map(t=>{t=Qe(t,n);let r=s(t),i=et(r);return tt($e,r.href,()=>{if(e===void 0){e={all:new Set,styles:new Set};let t=document.getElementsByTagName(`link`);for(let n=t.length-1;n>=0;n--){let r=t[n];e.all.add(r.href),r.rel===`stylesheet`&&e.styles.add(r.href)}}if((i?e.styles:e.all).has(r.href))return;let t=document.createElement(`link`);if(t.rel=i?`stylesheet`:Ze,i||(t.as=`script`),t.crossOrigin=``,t.href=r.href,a&&t.setAttribute(`nonce`,a),document.head.appendChild(t),i)return new Promise((e,n)=>{t.addEventListener(`load`,e),t.addEventListener(`error`,()=>n(Error(`Unable to preload CSS for ${r}`)))})})}).filter(e=>e!==void 0))}function i(e){let t=new Event(`vite:preloadError`,{cancelable:!0});if(t.payload=e,window.dispatchEvent(t),!t.defaultPrevented)throw e}return r.then(t=>{for(let e of t||[])e.status===`rejected`&&i(e.reason);return e().catch(i)})},nt={shadows:{resolution:1024,filter:`pcf`},ssao:{samples:16},ssr:{enabled:!1,steps:32},volumetric:{grid:[80,45,32]},localShadows:{resolution:256},vfx:{capacity:1e5}},rt={high:{},light:nt,phone:{...nt,shadows:{...nt.shadows,cascades:2},ssao:{enabled:!1},volumetric:{enabled:!1},scatter:{lodFade:0}}},it=`margoQualityLowered`,at=`margoQuality`,ot=`held`,st=`timestamp-query`;function ct(e){let t=e.requestDevice;function n(e={}){return t.call(this,this.features.has(st)?{...e,requiredFeatures:new Set([...e.requiredFeatures??[],st])}:e)}return e.requestDevice=n,()=>{e.requestDevice===n&&(e.requestDevice=t)}}var lt,ut=()=>{try{return globalThis.localStorage}catch{return}},dt=()=>{try{return globalThis.sessionStorage}catch{return}};function ft({search:e=globalThis.location?.search,page:t=globalThis.location?.pathname,storage:n=ut(),session:r=dt(),userAgent:i=globalThis.navigator?.userAgent??``}={}){let a=new URLSearchParams(e),o=a.get(`quality`)??void 0,s=t?`${at}:${t}`:at,c,l=!1;try{c=n?.getItem(s)??void 0}catch{}try{l=!!r?.getItem(it)}catch{}let u=o===`high`||o===`low`?o:void 0,d=u??c,f=l&&!u&&c===`high`,p=/Mobi|Android|iPhone/.test(i)?`phone`:d===`high`&&!f?`high`:`light`;p===`high`?delete globalThis.margoLow:globalThis.margoLow=p===`phone`?1:Math.min(2,Math.max(1,Number(a.get(`scale`))||1)),globalThis.margoPreset=rt[p];let m=u??(f?`power`:void 0);return lt?.(),lt=p===`light`&&!m&&c!==ot&&typeof GPUAdapter<`u`?ct(GPUAdapter.prototype):void 0,p}var pt=(e,t)=>Object.assign(Error(t),{name:`MargoError`,code:e});function z(e){return e?.view?.viewport}function B(e,t){let n=z(t);if(!n)return;e.setViewport(n[0],n[1],n[2],n[3],0,1);let r=t.view.scissor??n;e.setScissorRect(r[0],r[1],r[2],r[3])}function V(e,t=`clear`){return e?.view?.index?`load`:t}var mt=`
struct Vertex { @builtin(position) position:vec4f,@location(0) uv:vec2f }
@vertex fn vertex(@builtin(vertex_index) index:u32)->Vertex {
 let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[index];
 return Vertex(vec4f(p,0,1),vec2f(p.x*0.5+0.5,0.5-p.y*0.5));
}`;function ht(e,t,n){return e.createBindGroup({layout:t.getBindGroupLayout(0),entries:n.map((e,t)=>({binding:t,resource:e}))})}function H(e,t,n=`main`){return e.createComputePipeline({layout:`auto`,compute:{module:e.createShaderModule({code:t}),entryPoint:n}})}function gt(e,t,n,r,i=1){let a=e.encoder.beginComputePass();a.setPipeline(t),a.setBindGroup(0,n),a.dispatchWorkgroups(r,i),a.end()}var _t=()=>({colorAttachments:[{view:void 0,loadOp:`load`,storeOp:`store`}],depthStencilAttachment:{view:void 0,depthReadOnly:!0,stencilReadOnly:!0}}),vt=.014;function yt(e,t=new Float32Array(3)){if(!Number.isFinite(e)||t.length!==3)throw RangeError(`Invalid sun clock; pass finite hours and an out array of 3 elements.`);let n=(e%24-6)*Math.PI/12;return t[0]=Math.cos(n),t[1]=Math.sin(n),t[2]=0,t}var bt=Math.SQRT1_2,xt={new:{phase:-1,waning:!1},waxingCrescent:{phase:-bt,waning:!1},firstQuarter:{phase:0,waning:!1},waxingGibbous:{phase:bt,waning:!1},full:{phase:1,waning:!1},waningGibbous:{phase:bt,waning:!0},lastQuarter:{phase:0,waning:!0},waningCrescent:{phase:-bt,waning:!0},half:{phase:0,waning:!1},quarter:{phase:0,waning:!1}},St=e=>{let t=typeof e==`string`&&Object.hasOwn(xt,e)?xt[e]:void 0;if(!t&&!(typeof e==`number`&&Number.isFinite(Math.fround(e))))throw RangeError(`Invalid moon phase ${String(e)}; give a number from -1 to 1 or one of ${Object.keys(xt).join(`, `)}.`);return t};function Ct(e){return St(e)?.phase??Math.max(-1,Math.min(1,e))}var wt=e=>e<=.04045?e/12.92:((e+.055)/1.055)**2.4,Tt=e=>e<=.0031308?e*12.92:1.055*e**(1/2.4)-.055,Et=e=>e<0?-wt(-e):wt(e);function Dt(e){let[t,n,r,i,a,o,s,c,l]=e,u=a*l-o*c,d=o*s-i*l,f=i*c-a*s,p=t*u+n*d+r*f;return[u,r*c-n*l,n*o-r*a,d,t*l-r*s,r*i-t*o,f,n*s-t*c,t*a-n*i].map(e=>e/p)}var Ot=(e,t)=>e.map((n,r)=>{let i=r-r%3,a=r%3;return e[i]*t[a]+e[i+1]*t[3+a]+e[i+2]*t[6+a]});function kt(e,t,n,r){let[i,a,o,s]=[e,t,n,r].map(e=>[e[0]/e[1],1,(1-e[0]-e[1])/e[1]]),c=[i[0],a[0],o[0],i[1],a[1],o[1],i[2],a[2],o[2]],l=Dt(c),u=[0,1,2].map(e=>l[e*3]*s[0]+l[e*3+1]*s[1]+l[e*3+2]*s[2]);return c.map((e,t)=>e*u[t%3])}var At=[.3127,.329],jt=Object.freeze(Ot(Dt(kt([.64,.33],[.3,.6],[.15,.06],At)),kt([.68,.32],[.265,.69],[.15,.06],At)));function Mt(e,t,n,r){let i=t[0],a=t[1],o=t[2];n[r]=e[0]*i+e[1]*a+e[2]*o,n[r+1]=e[3]*i+e[4]*a+e[5]*o,n[r+2]=e[6]*i+e[7]*a+e[8]*o}function Nt(e,t,n=0){let r=t??[0,0,0],i=e[0],a=e[1],o=e[2],s=Math.max(0,.2126*i+.7152*a+.0722*o),c=1;return i<0&&(c=Math.min(c,s/(s-i))),a<0&&(c=Math.min(c,s/(s-a))),o<0&&(c=Math.min(c,s/(s-o))),r[n]=Math.max(0,s+(i-s)*c),r[n+1]=Math.max(0,s+(a-s)*c),r[n+2]=Math.max(0,s+(o-s)*c),r}function Pt(e,t,n,r,i,a){let o=r===`srgb`||r===`display-p3`?[Et(e),Et(t),Et(n)]:[e,t,n];r===`display-p3`||r===`display-p3-linear`?Mt(jt,o,i,a):(i[a]=o[0],i[a+1]=o[1],i[a+2]=o[2])}var Ft=[`srgb`,`srgb-linear`,`display-p3`,`display-p3-linear`];function It(e){let t=/^color\(\s*([a-z0-9-]+)\s+([^)]*)\)$/i.exec(e.trim());if(!t)return null;let n=t[1].toLowerCase(),r=t[2].split(`/`)[0].trim().split(/[\s,]+/);if(!Ft.includes(n))throw TypeError(`Color space '${t[1]}' is unknown; use srgb, srgb-linear, display-p3 or display-p3-linear`);let i=r.map(e=>e.endsWith(`%`)?parseFloat(e)/100:Number(e));if(i.length!==3||!i.every(Number.isFinite))throw TypeError(`Color '${e}' needs three numbers: color(${n} r g b)`);return{rgb:i,space:n}}function Lt(e){let t=/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(e)?.[1];return t?(t.length<4?t.replace(/./g,`$&$&`):t).padEnd(8,`f`).match(/../g).map(e=>parseInt(e,16)/255):void 0}function Rt(e,t=[0,0,0],n=0){let r;if(typeof e==`number`){if(!Number.isInteger(e)||e<0||e>16777215)throw RangeError(`Numeric colors must be 0x000000..0xffffff`);r=[e>>16&255,e>>8&255,e&255].map(e=>wt(e/255))}else if(typeof e==`string`&&/^\s*color\(/i.test(e)){let{rgb:t,space:n}=It(e);r=[0,0,0],Pt(t[0],t[1],t[2],n,r,0)}else if(typeof e==`string`){let t=Lt(e);if(!t)throw TypeError(`Color strings must be #rrggbb or #rgb`);r=t.slice(0,3).map(wt)}else if(e&&typeof e==`object`&&e.length===3){if(r=[e[0],e[1],e[2]],r.some(e=>typeof e!=`number`||!Number.isFinite(e)||e<0))throw RangeError(`Linear RGB colors must be finite and non-negative`)}else throw TypeError(`Expected a color`);return t[n]=r[0],t[n+1]=r[1],t[n+2]=r[2],t}function zt(e){if(typeof e!=`number`||!(e>=1667&&e<=25e3))throw RangeError(`Invalid blackbody temperature ${String(e)}; use 1667 to 25000 Kelvin.`);let t=e,n=t<=4e3?-266123900/t**3-234358.9/t**2+877.6956/t+.17991:-3025846900/t**3+2107037.9/t**2+222.6347/t+.24039;return[n,t<=2222?-1.1063814*n**3-1.3481102*n**2+2.18555832*n-.20219683:t<=4e3?-.9549476*n**3-1.37418593*n**2+2.09137015*n-.16748867:3.081758*n**3-5.8733867*n**2+3.75112997*n-.37001483]}function Bt(e,t,n,r=0){if(!(t>0&&e>=0&&e+t<=1))throw RangeError(`Invalid chromaticity (${String(e)}, ${String(t)}); use x of 0 or more, y above 0 and x + y up to 1.`);let i=e/t,a=(1-e-t)/t,o=Nt([3.2404542*i-1.5371385-.4985314*a,-.969266*i+1.8760108+.041556*a,.0556434*i-.2040259+1.0572252*a],n,r),s=Math.max(o[r],o[r+1],o[r+2]);for(let e=0;e<3;e++)o[r+e]/=s;return o}var Vt=.172,[Ht,Ut]=zt(4943.405869870266),Wt=.25,Gt=[0,0,0];function Kt(e,t,n=Vt,r={illuminance:0,color:[0,0,0],intensity:0}){let i=Math.hypot(t[0],t[1],t[2]);if(!(e>=-1&&e<=1)||!(i>0&&Number.isFinite(i))||!(n>=0&&n<=2))throw RangeError(`Invalid moonlight; give a phase from -1 to 1, a finite non-zero direction and an extinction from 0 to 2 magnitudes per airmass.`);let a=Math.acos(e)*180/Math.PI,o=10**(-.4*(3.84+.026*a+4e-9*a**4))*10.7639,s=t[1]/i,c=s>0?o*10**(-.4*n*Yt(s)):0,l=qt(c,r.color);return r.illuminance=c,r.intensity=c/(.2126*l[0]+.7152*l[1]+.0722*l[2]),r}function qt(e,t=[0,0,0],n){if(!(e>=0&&Number.isFinite(e)))throw RangeError(`Invalid moonlight illuminance; give a finite number of lux, 0 or more.`);let r=Ht,i=Ut;if(n){let[e,t,a]=[n[0],n[1],n[2]],o=.4124*e+.3576*t+.1805*a,s=.2126*e+.7152*t+.0722*a,c=o+s+.0193*e+.1192*t+.9505*a;if(!(c>0&&Number.isFinite(c)))throw RangeError(`Invalid moonlight source colour; give non-negative linear RGB, not black.`);r=o/c,i=s/c}let a=Math.max(0,Math.min(1,(Math.log10(e/Math.PI)+2)/2.6)),o=a*a*(3-2*a),s=Bt((1-o)*Wt+o*r,(1-o)*Wt+o*i,Gt);for(let e=0;e<3;e++)t[e]=s[e];return t}function Jt(e){if(!(e>=0&&e<=1))throw RangeError(`Invalid cloud cover; give a fraction of the sky from 0 to 1.`);return 1-.75*e**3.4}function Yt(e){return 1/Math.sqrt(1-.96*(1-e*e))}var Xt=384400/356375,Zt=.5,Qt=10**(-.4*(12.74-2.8)),$t=[.005802,.013558,.0331],en=[65e-5,.001881,85e-6],tn=1/(Math.sin(5*Math.PI/180)+.50572*11.07995**-1.6364),nn=12,rn,an=()=>{if(rn)return rn;let e=0;for(let t=.5;t<700;t++)e+=2*Math.max(0,1-Math.abs(nn+t*t/12720-25)/15);let t=Math.exp(-12/8)*Math.sqrt(2*Math.PI*6360*8);return rn={low:$t.map((e,t)=>Math.exp(-(e*8+en[t]*15)*tn)),limb:$t.map((n,r)=>Math.exp(-(n*t+en[r]*e)))}};function on(e=1,t,n=1,r=Vt){let i=1,a=1,o;if(e===`bright`)i=Xt*Xt,a=Xt;else if(e===`dim`)i=Zt;else if(typeof e==`number`&&e>=0&&Number.isFinite(e))i=e;else throw RangeError(`Invalid moon brightness ${String(e)}; give a number of 0 or more, 'bright' or 'dim'.`);let s=i/(a*a);if(t===`blood`)o=an().limb,i*=Qt,s*=Qt;else if(t===`reddened`){o=an().low;let e=Math.min(1,10**(-.4*r*(tn-Yt(Math.max(0,Math.min(1,n))))));i*=e,s*=e}else if(typeof t==`string`)throw RangeError(`Invalid moon color ${t}; give linear RGB, 'blood' or 'reddened'.`);let c=s**(1/3),l=o??[1,1,1],u=.2126*l[0]+.7152*l[1]+.0722*l[2],d;if(o){let e=Bt(Ht,Ut,[0,0,0]);d=[e[0]*o[0],e[1]*o[1],e[2]*o[2]]}return{light:i,size:a,disc:[c*l[0]/u,c*l[1]/u,c*l[2]/u],source:d}}var sn=133775*Math.exp(-.21);function cn(e){if(!Number.isFinite(e))throw RangeError(`Invalid sun elevation; give finite radians.`);let t=Math.max(-Math.PI/2,Math.min(Math.PI/2,e)),n=Math.sin(t),r=753.66156,i=Math.cos(Math.asin(r*Math.cos(t)/754.66156)),a=r*(i-n)+i;return 3866.0975*Math.exp(-.042*a)*(1+(t*180/Math.PI+90)*n/57.29578)}var ln=[.005802,.013558,.0331],un=[65e-5,.001881,85e-6],dn=6360,fn=e=>Math.max(0,1-Math.abs(e-25)/15),pn=NaN,mn=6*Math.PI/180,hn=[0,0,0],gn=[0,0,0];function _n(e,t=[0,0,0]){if(!Number.isFinite(e))throw RangeError(`Invalid sun depression; give finite radians.`);let n=Math.max(0,Math.min(mn,e));if(n!==pn){let e=Math.sin(n);gn.fill(0);let t=0;for(let r=.5;r<100;r++){let i=dn+r;if(t+=fn(r-.5),i*Math.cos(n)<dn)continue;let a=0,o=0;for(let t=2;t<2400;t+=4){let n=Math.sqrt(i*i+t*t-2*i*t*e)-dn;if(n>100)break;a+=Math.exp(-n/8)*4,o+=fn(n)*4}let s=8*(1-Math.exp(-r/8));for(let e=0;e<3;e++)gn[e]+=ln[e]*Math.exp(-r/8-ln[e]*(a+s)-un[e]*(o+t))}let r=Math.max(gn[0],gn[1],gn[2])||1;for(let e=0;e<3;e++)hn[e]=gn[e]/r;pn=n}return t[0]=hn[0],t[1]=hn[1],t[2]=hn[2],t}function vn(e,t,n=[0,0,0]){return qt(t,n,_n(e,n))}var yn=`
const R=6360.0;const TOP=6460.0;const BETA_R=vec3f(0.005802,0.013558,0.033100);

struct Frame {inverse:mat4x4f,eye:vec4f,sun:vec4f,settings:vec4f,moon:vec4f,moonColor:vec4f,clouds:vec4f,nightZenith:vec4f,nightHorizon:vec4f,nightMoon:vec4f,nightMoonColor:vec4f,nightParams:vec4f,sunlight:vec4f}
@group(0) @binding(0) var<uniform> frame:Frame;
fn mie()->f32{return 0.003996*max(0.25,(frame.settings.z-1.0)*0.5);}
fn densities(r:f32)->vec2f{return exp(-max(0.0,r-R)/vec2f(8.0,1.2));}
fn extinction(r:f32)->vec3f{let d=densities(r);return BETA_R*d.x+vec3f(mie()/0.9*d.y);}
`,bn=`fn ground(r:f32,mu:f32)->bool{return mu<0.0&&r*r*(mu*mu-1.0)+R*R>=0.0;}
fn boundary(r:f32,mu:f32)->f32{if(ground(r,mu)){return max(0.0,-r*mu-sqrt(max(0.0,r*r*(mu*mu-1.0)+R*R)));}return max(0.0,-r*mu+sqrt(max(0.0,r*r*(mu*mu-1.0)+TOP*TOP)));}
fn trans(t:texture_2d<f32>,r:f32,mu:f32)->vec3f {
 if(ground(r,mu)){return vec3f(0);}let uv=vec2f((sign(mu)*sqrt(abs(mu))+1.0)*0.5,sqrt(clamp((r-R)/100.0,0.0,1.0)));
 let p=uv*vec2f(127,31);let a=vec2i(floor(p));let f=fract(p);let b=min(a+1,vec2i(127,31));
 return mix(mix(textureLoad(t,a,0).rgb,textureLoad(t,vec2i(b.x,a.y),0).rgb,f.x),mix(textureLoad(t,vec2i(a.x,b.y),0).rgb,textureLoad(t,b,0).rgb,f.x),f.y);
}
`,xn=`
@group(0) @binding(1) var output:texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 if(any(id.xy>=vec2u(128,32))){return;}let u=f32(id.x)/127.0*2.0-1.0;let mu=u*abs(u);let r=R+100.0*pow(f32(id.y)/31.0,2.0)+0.001;
 var result=vec3f(0);if(!ground(r,mu)){let step=boundary(r,mu)/64.0;var optical=vec3f(0);for(var i=0u;i<64u;i++){let d=(f32(i)+0.5)*step;optical+=extinction(sqrt(r*r+d*d+2.0*r*mu*d))*step;}result=exp(-optical);}
 textureStore(output,vec2i(id.xy),vec4f(result,1));
}`,Sn=[.005802,.013558,.0331],U=new Float64Array(6);function Cn(e,t,n,r=!1){let i=(-e*t+Math.sqrt(Math.max(0,e*e*(t*t-1)+41731600)))/64,a=0,o=0,s=0;for(let n=0;n<64;n++){let c=(n+.5)*i,l=Math.max(0,Math.sqrt(e*e+c*c+2*e*t*c)-6360);a+=Math.exp(-l/8)*i,o+=Math.exp(-l/1.2)*i,r&&(s+=Math.max(0,1-Math.abs(l-25)/15)*i)}U[n]=a,U[n+1]=o,r&&(U[4+n/2]=s)}var wn=[65e-5,.001881,85e-6];function Tn(e,t,n,r=new Float32Array(3),i){if(!Number.isFinite(e)||!Number.isFinite(t)||!Number.isFinite(n)||r.length!==3)throw RangeError(`Invalid sunlight: pass finite mu, altitude and turbidity and a 3-element output`);if(i)return En(e,t,n,r,i);let a=6360+Math.min(99.9,Math.max(.001,t)),o=-Math.sqrt(Math.max(0,1-(6360/a)**2)),s=Math.max(0,Math.min(1,(e-o+.014)/.028)),c=s*s*(3-2*s),l=.003996*Math.max(.25,(n-1)*.5)/.9;Cn(a,Math.min(1,Math.max(e,o+1e-4)),0),Cn(a,1,2);for(let e=0;e<3;e++)r[e]=c?c*Math.exp(-(Sn[e]*(U[0]-U[2])+l*(U[1]-U[3]))):0;return r}function En(e,t,n,r,i){let a=6360+Math.min(99.9,Math.max(.001,t)),o=-Math.sqrt(Math.max(0,1-(6360/a)**2)),s=Math.max(0,Math.min(1,(e-o+.014)/.028)),c=s*s*(3-2*s),l=.003996*Math.max(.25,(n-1)*.5)/.9;Cn(a,Math.min(1,Math.max(e,o+1e-4)),0,!0),Cn(a,1,2,!0);for(let e=0;e<3;e++)r[e]=c?c*Math.exp(-(i[e]*(U[0]-U[2])+l*i[8]*(U[1]-U[3])+wn[e]*i[3]*(U[4]-U[5]))):0;return r}function Dn(e,t,n){let r=6360+Math.min(99.9,Math.max(.001,e)),i=.003996*Math.max(.25,(t-1)*.5)/.9,a=[.2126,.7152,.0722];Cn(r,1,2,!!n);let o=0;for(let e=0;e<3;e++)o+=a[e]*Math.exp(-(n?n[e]*U[2]+i*n[8]*U[3]+wn[e]*n[3]*U[5]:Sn[e]*U[2]+i*U[3]));return o}var On=`fn pbrNeutral(input:vec3f)->vec3f {let x=min(input.r,min(input.g,input.b));let offset=select(0.04,x-6.25*x*x,x<0.08);var v=input-offset;let peak=max(v.r,max(v.g,v.b));if(peak<0.76){return v;}let newPeak=1.0-0.24*0.24/(peak+0.24-0.76);v*=newPeak/peak;return mix(v,vec3f(newPeak),1.0-1.0/(0.15*(peak-newPeak)+1.0));}
fn toDisplay(c:vec3f)->vec3f {let x=pbrNeutral(max(c,vec3f(0)));return select(x*12.92,1.055*pow(x,vec3f(1.0/2.4))-0.055,x>=vec3f(0.0031308));}
`,kn=e=>typeof e==`string`&&e.endsWith(`float`);function An(e,t,n){if(!t||t.length<16||!e||e.length<16)return null;let r=n??new Float64Array(52);if(!(r instanceof Float64Array)||r.length<52||r.buffer===t.buffer||r.buffer===e.buffer)return null;for(let t=0;t<4;t++){let n=0;for(let i=0;i<8;i++){let a=i<4?e[i*4+t]:+(i-4===t);if(typeof a!=`number`||a-a!==0)return null;r[t*8+i]=a,i<4&&Math.abs(a)>n&&(n=Math.abs(a))}if(!n)return null;r[32+t]=n}for(let e=0;e<4;e++){let t=e;for(let n=e+1;n<4;n++)Math.abs(r[n*8+e])/r[32+n]>Math.abs(r[t*8+e])/r[32+t]&&(t=n);let n=r[t*8+e];if(n===0||n-n!==0)return null;for(let n=0;n<8;n++){let i=r[e*8+n];r[e*8+n]=r[t*8+n],r[t*8+n]=i}let i=r[32+e];r[32+e]=r[32+t],r[32+t]=i;let a=r[e*8+e];for(let t=0;t<8;t++)r[e*8+t]/=a;for(let t=0;t<4;t++)if(t!==e){let n=r[t*8+e];for(let i=0;i<8;i++)r[t*8+i]-=n*r[e*8+i]}}let i=t instanceof Float32Array;for(let e=0;e<16;e++){let t=r[e%4*8+(e>>2)+4];if(t-t!==0||i&&!(Math.abs(t)<34028235677973366e22))return null;r[36+e]=t}for(let e=0;e<16;e++)t[e]=r[36+e];return t}var W=class extends Error{constructor(e,t){super(t),this.name=`MargoError`,this.code=e}static[Symbol.hasInstance](e){return e instanceof Error&&e.name===`MargoError`}},jn=(e,t=`1.0.0`,n=import.meta.url)=>Xe(e,t,n),Mn=`fn dither(p:vec2f)->f32{
 var x=(u32(p.x)*0x9e3779b9u)^(u32(p.y)*0x85ebca6bu);x=(x^(x>>16u))*0x7feb352du;x=(x^(x>>15u))*0x846ca68bu;x^=x>>16u;
 return f32(x&0xffffu)/65536.0+f32(x>>16u)/65536.0-1.0;
}`,Nn=`
const SUN_RADIUS=${vt};const MOON_RADIUS=0.018;
fn celestialProfile(ray:vec3f,direction:vec3f,radius:f32,angularFootprint:f32)->vec2f {
 let angle=atan2(length(cross(ray,direction)),clamp(dot(ray,direction),-1.0,1.0));
 let edge=max(0.0002,angularFootprint*0.5);

 let disk=(1.0-smoothstep(radius-edge,radius+edge,angle))*min(1.0,radius*radius/(edge*edge));
 return vec2f(disk,exp(-angle*angle/(radius*radius*8.0)));
}
fn moonRadiance(ray:vec3f,direction:vec3f,angularFootprint:f32)->f32 {
 let moon=celestialProfile(ray,direction,MOON_RADIUS,angularFootprint);

 return moon.x*4.0+pow(moon.y,8.0)*0.025;
}
`,Pn=4*Math.PI*.55,Fn=208;function In(e){let t=Math.min(1,Math.max(0,(e-.8)/.2));return t*t*(3-2*t)}var Ln=e=>.2126*e[0]+.7152*e[1]+.0722*e[2],Rn=[.25,.45,.75],zn=[-.3,.22,-1],Bn=[.4,.7,.5],Vn={day:[.04,.04,.04],night:[.01,.015,.03]};function Hn(e,t,n,r=!1){let[i,a]=Un(e,t,n);return r&&e.look?[e.look.extend(i,!1),e.look.extend(a,!0)]:[i,a]}function Un(e,t,n){let r=e.bruneton,i=n&&e.night,a=!!e.preetham&&t!==`bruneton`,o=t===`bruneton`&&r,s=yn+(r?.phase??``)+bn+(r?.tail??``);return[s,mt+s+(e.clouds?.wgsl??`
fn cloudSky(color:vec3f,backdrop:vec3f,ray:vec3f,angularFootprint:f32)->vec3f {return color;}
`)+Nn+`
@group(0) @binding(1) var scattering:texture_2d<f32>;
@group(0) @binding(2) var transmission:texture_2d<f32>;
`+(o?o.sky:``)+(i?i.wgsl:``)+`
fn nightSky(w:vec3f,footprint:f32)->vec3f {
`+(i?` if(frame.sunlight.w>0.5){return stylizedNight(w,footprint);}
`:``)+` return mix(vec3f(0.012,0.019,0.038),vec3f(0.003,0.006,0.02),sqrt(max(0.0,w.y)));
}
`+(e.preetham?.wgsl??``)+`fn daySky(direction:vec3f)->vec3f {

 let w=normalize(vec3f(direction.x,max(0.01,direction.y),direction.z));
 let s=frame.sun.xyz;
 var color=vec3f(0);`+(a?`color=preetham(w,s);`:``)+(o?`let r=R+clamp(frame.eye.w,0.001,99.9);color=brunetonSky(scattering,r,w.y,s.y,dot(w,s));`:``)+`
 return color;
}
fn skyRadiance(w:vec3f,footprint:f32)->vec3f {if(frame.sun.w>=1.0){return nightSky(w,footprint);}return mix(daySky(w),nightSky(w,footprint),frame.sun.w);}
${On}




${Mn}
@fragment fn fragment(i:Vertex)->@location(0) vec4f {
 let p=frame.inverse*vec4f(i.uv.x*2.0-1.0,1.0-i.uv.y*2.0,0.000001,1);let w=normalize(p.xyz/p.w-frame.eye.xyz)*select(-1.0,1.0,p.w>=0.0);let s=frame.sun.xyz;
 let footprint=max(length(dpdx(w)),length(dpdy(w)));let sky=skyRadiance(w,footprint);var color=sky;
 let sun=celestialProfile(w,s,SUN_RADIUS,footprint);
 color+=(sun.x*60.0+sun.y*0.8)*trans(transmission,R+clamp(frame.eye.w,0.001,99.9),s.y)*(1.0-frame.sun.w);
 color+=frame.moonColor.rgb*frame.moon.w*moonRadiance(w,frame.moon.xyz,footprint)*f32(frame.sunlight.w<0.5);
 color=cloudSky(color,sky,w,footprint);color*=exp2(frame.settings.y);if(frame.settings.w<0.5&&frame.sunlight.w<0.5){color=toDisplay(color);color+=dither(i.position.xy)*min(vec3f(1.0/255.0),min(color,1.0-color));}return vec4f(color,1);
}`]}var Wn=class{coreRequirement=Pe(`1.0.0`,import.meta.url);get airControls(){return!!this.features.look}look(e){let t=this.lookKey,n=this.moon[1];return(!this.disc||t[0]!==e.brightness||t[1]!==e.color||t[2]!==n||t[3]!==e.extinction)&&(this.disc=on(e.brightness,e.color,n,e.extinction),t[0]=e.brightness,t[1]=e.color,t[2]=n,t[3]=e.extinction),this.disc}get cloudLayer(){let e=this.options.clouds,t=this.features.clouds?.field;if(e&&t)return{field:t,coverage:e.coverage??.45,drift:this.cloudTime,height:e.height??1500}}get coverageTexture(){return this.cover?.[1]}get reflectionTexture(){return this.reflectionRequested=!0,this.reflection?.texture}get nightFactor(){return this.values[23]}constructor(e={},t={}){this.options=e,this.features=t,this.presentation=_t(),this.attachment=this.presentation.colorAttachments[0],this.depthAttachment=this.presentation.depthStencilAttachment,this.name=`sky`,this.environmentLayer=void 0,this.environmentLightLayer=void 0,this.lightScale=0,this.zenithSun=0,this.pictureScale=1,this.deck=void 0,this.entries=[],this.format=``,this.computedT=NaN,this.scatteringT=NaN,this.scatteringA=new Float64Array(3),this.albedo=new Float32Array(4),this.values=new Float32Array(64),this.extra=new Float32Array(Fn),this.air=new Float32Array(9),this.computedAir=new Float32Array(9).fill(NaN),this.seconds=0,this.inverse=this.values.subarray(0,16),this.scratch=new Float64Array(52),this.sunColor=new Float32Array(3),this.sun=new Float32Array(3),this.moon=Float32Array.from(zn,e=>e/Math.hypot(...zn)),this.moonlit={illuminance:0,color:[0,0,0],intensity:0},this.lookKey=[],this.aboveColor=[0,0,0],this.belowColor=[0,0,0],this.disposed=!1,this.cloudTime=0,this.reflectionRequested=!1,this.owned=[],this.targets=new Map,this.lights=[{direction:new Float32Array([1,0,0,0]),radiance:new Float32Array(3)},{direction:new Float32Array([...this.moon,0]),radiance:new Float32Array(3)}],this.moonUnderClouds={direction:new Float32Array([...this.moon,0]),radiance:new Float32Array(3)},this.twilightLight={direction:new Float32Array([0,1,0,0]),radiance:new Float32Array([1,1,1])},this.twilightColor=[1,1,1],this.startHours=e.hours,this.model=e.model,this.stylized=!!e.night,this.extended=!!(e.look||e.atmosphere)&&!!t.look,[this.atmosphere,this.code]=Hn(t,this.model,this.stylized,this.extended),this.validate()}add(e){if(this.disposed)throw pt(`disposed`,`Sky is disposed; create a new Sky`);if(!e||typeof e.addLighting!=`function`)throw TypeError(`Sky lighting target needs addLighting; pass a native PBR model or VoxelRenderer`);let t=this.targets.get(e);if(!t){let n=e.addLighting(this);t=()=>{this.targets.get(e)===t&&(this.targets.delete(e),n())},this.targets.set(e,t)}return t}async irradiance(e=[0,1,0],{signal:t}={}){if(!Array.isArray(e)||e.length!==3||e.some(e=>!Number.isFinite(e)))throw RangeError(`Sky irradiance needs a normal of three finite numbers`);let n=Math.hypot(...e);if(!(n>0))throw RangeError(`Sky irradiance needs a normal of nonzero length`);t?.throwIfAborted();let r=(this.ambient()?this.lit?.bindings().find(e=>e.binding===8):void 0)?.resource?.buffer,i=this.engine?.gpu;if(!r||!i)return;let a=i.createBuffer({size:160,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST}),o=i.createCommandEncoder(),s;try{o.copyBufferToBuffer(r,0,a,0,160),i.queue.submit([o.finish()]),await a.mapAsync(GPUMapMode.READ),s=new Float32Array(a.getMappedRange().slice(0))}finally{a.destroy()}t?.throwIfAborted();let[c,l,u]=e.map(e=>e/n),d=[1,l,u,c,c*l,l*u,3*u*u-1,c*u,c*c-l*l],f=[0,0,0];for(let e=0;e<3;e++){let t=0;for(let n=0;n<9;n++)t+=s[n*4+e]*d[n];f[e]=Math.max(t*s[39],s[36+e])}return f}get ready(){return this.lit?.ready??Promise.resolve()}pbr(e){return this.ambient()?this.lit?.pbr(e):void 0}bindings(){return this.ambient()?this.lit?.bindings()??[]:[]}shader(e,t){return e}finish(e,t){return this.ambient()?this.lit?.terrain(e,t)??e:e}ambient(){let e=this.options;return e.lighting?.ambient?e.lighting.ambient:e.environment?Vn:void 0}validate(){let e=this.options,t=this.features,n=e.model??`preetham`;if(e.sunDirection!==void 0&&(!Array.isArray(e.sunDirection)||e.sunDirection.length!==3||e.sunDirection.some(e=>!Number.isFinite(Math.fround(e)))||!(Math.hypot(...e.sunDirection)>0)))throw RangeError(`Sky sun direction needs three finite components and nonzero length`);if(e.model!==void 0&&e.model!==`preetham`&&e.model!==`bruneton`||!Number.isFinite(e.hours??12)||!Number.isFinite(e.timeScale??1/3600)||Math.abs(e.timeScale??1/3600)>24||!Number.isFinite(e.turbidity??2)||(e.turbidity??2)<1||(e.turbidity??2)>10||!Number.isFinite(e.exposure??0)||Math.abs(e.exposure??0)>16||e.balance!==void 0&&typeof e.balance!=`boolean`)throw RangeError(`Invalid sky options; keep timeScale within ±24, turbidity from 1 to 10, exposure within ±16 and hours finite, balance a boolean, and use model "preetham" or "bruneton".`);if((e.model!==void 0||t.preetham||t.bruneton)&&!t[n])throw TypeError(`Sky model '${n}' needs ${n} from @margoengine/sky/${n}`);let r=e.groundAlbedo;if(r!==void 0){let e=typeof r==`number`?[r]:r;if(!Array.isArray(e)||typeof r!=`number`&&e.length!==3||e.some(e=>!(typeof e==`number`&&e>=0&&e<=1)))throw RangeError(`Invalid sky groundAlbedo; use a number from 0 to 1 or three of them (linear RGB)`);if(!t.bruneton)throw TypeError(`Sky groundAlbedo needs bruneton from @margoengine/sky/bruneton`)}if(e.coverage!==void 0&&typeof e.coverage!=`boolean`)throw RangeError(`Sky coverage must be true or false; pass a boolean`);if(e.environment!==void 0&&typeof e.environment!=`boolean`)throw RangeError(`Sky environment must be true or false; pass a boolean`);if(e.environment&&!t.lighting)throw TypeError(`Sky environment needs lighting from @margoengine/sky/lighting`);if(e.look!==void 0||e.atmosphere!==void 0){if(!t.look)throw TypeError(`Sky look and atmosphere need look from @margoengine/sky/look`);t.look.validate(e)}for(let n of[`clouds`,`fog`,`night`,`lighting`]){let r=e[n],i=t[n];if(r!==void 0){if(!i)throw TypeError(`Sky ${n} needs ${n} from @margoengine/sky/${n}`);i.validate(r)}}}static attach(e,t={},n={}){Fe(e,Pe(`1.0.0`,import.meta.url));let r=jn(e);if(r.plugins.has(`sky`))throw pt(`attached`,`This scene already has a Sky; change sky.options on that one, or dispose() it first`);let i=new this(t,n);return r.use(i),i}setup(e){if(this.disposed||!e.gpu)throw new W(this.disposed?`disposed`:`unsupported`,`Sky requires WebGPU; attach a new Sky to a WebGPU engine; see https://margoengine.com/errors#webgpu`);this.engine=e;let t=e.gpu,n=this.features,r=this.bindUniform(t);this.transmission=t.createTexture({size:[128,32],format:`rgba16float`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING});let i=this.transmission.createView();this.tables=n.bruneton?.create(t,r,i,this.owned,this.extend()),this.entries=this.skyEntries(r),this.pipeline=H(t,this.atmosphere+xn),this.group=ht(t,this.pipeline,[r,i]),this.reflection=n.reflection?.create(t,this.code,this.entries,this.owned),this.lit=n.lighting?.create(t,this.code,this.entries,this.owned)}registerPasses(e){this.features.lighting&&e.add({name:`sky:lighting`,order:-6,execute:e=>{e.backend===`webgpu`&&this.options.lighting?.ambient&&(this.prepare(e),this.lit.pass(e,this.environmentLightLayer??this.environmentLayer))}}),this.features.lighting&&e.add({name:`sky:environment`,order:-.5,execute:e=>{e.backend!==`webgpu`||e.shader.includes(`let margoAmbient=`)||(this.options.lighting?.ambient?this.lit.patch(e):this.options.environment&&(this.prepare(e),this.lit.pass(e,this.environmentLightLayer??this.environmentLayer),this.lit.patch(e)))}}),e.add({name:`sky:atmosphere`,order:2,execute:e=>{e.backend===`webgpu`&&this.draw(e)}}),this.features.reflection&&e.add({name:`sky:environment-layer`,order:3.5,execute:e=>{e.backend===`webgpu`&&this.environmentLayer&&this.reflectionRequested&&this.reflection?.run(e,this.environmentLayer)}}),this.features.fog&&e.add({name:`sky:fog`,order:5,execute:e=>{e.backend===`webgpu`&&this.options.fog&&(this.fogPass??=this.features.fog.create(this.code)).draw(e,this.options.fog,this.entries)}})}get time(){return this.seconds}resetTime(){this.cloudTime=0,this.seconds=0,this.options.hours=this.startHours}advanceTime(e){if(this.validate(),!Number.isFinite(e)||e<0)throw RangeError(`Invalid sky delta; pass a finite delta of 0 or more seconds.`);this.cloudTime+=e*(this.options.clouds?.speed??8),this.seconds+=e,this.options.hours=(((this.options.hours??12)+e*(this.options.timeScale??1/3600))%24+24)%24}onPreUpdate(e){if(this.advanceTime(e),this.options.sunDirection){let e=Math.hypot(...this.options.sunDirection);for(let t=0;t<3;t++)this.sun[t]=this.options.sunDirection[t]/e}else yt(this.options.hours??12,this.sun);let t=this.options.lighting,n=Math.max(0,Math.min(1,(this.sun[1]+.12)/.2)),r=1-n*n*(3-2*n);if(r<1&&!this.features.preetham&&!this.features.bruneton)throw RangeError(`Daylight needs a day model: preetham or bruneton from @margoengine/sky`);let i=this.options.night?.moonDirection??(this.options.night?Bn:zn),a=Math.hypot(i[0],i[1],i[2]);for(let e=0;e<3;e++)this.moon[e]=i[e]/a;let o=Math.max(0,Math.min(1,-this.sun[1]/.12)),s=o*o*(3-2*o),c=t?.moon?Kt(this.options.night?Ct(this.options.night.moonPhase??.85):1,this.moon,t.moon.extinction,this.moonlit):void 0,l=t?.moon?this.look(t.moon):void 0,u=l?.light??1,d=typeof t?.moon?.color==`object`?t.moon.color:void 0,f=d??(c?qt(c.illuminance*u,this.aboveColor,l.source):Rn),p=t?.moon?(t.moon.intensity??c.illuminance/(Ln(f)||1))*u:0;this.disc=l;let m=t?.moon?.cloudCover??(this.options.clouds?this.options.clouds.coverage??.45:0),h=p*Ln(f)*(this.deck?this.deck(this.moon[1]):Jt(m)),g=d??(t?.moon?qt(h,this.belowColor,l.source):Rn);this.values[23]=r,this.values.set(this.moon,28),this.values[31]=p*s,this.values.set(f,32);let _=Math.max(.001,(this.engine?.camera.position[1]??0)/1e3),v=this.options.atmosphere,y=Tn(this.sun[1],_,this.options.turbidity??2,this.sunColor,v&&this.features.look?this.features.look.air(this.options,this.air):void 0);if(v)for(let e=0;e<3;e++)y[e]*=(v.sunColor?.[e]??1)*(v.sunIntensity??1);let b=Math.max(y[0],y[1],y[2]);this.values.set(y,60),this.lights[0].direction.set(this.sun);let x=this.features.clouds&&this.options.clouds?this.options.clouds.coverage??.45:0;this.lights[0].direction[3]=t?(t.intensity??1)*b*(this.deck?this.deck(this.sun[1]):1)*(1-In(x)):0;for(let e=0;e<3;e++)this.lights[0].radiance[e]=(t?.color?.[e]??1)*(b>0?y[e]/b:1);this.lights[1].direction.set(this.moon),this.lights[1].direction[3]=this.values[31],this.lights[1].radiance.set(f),this.moonUnderClouds.direction.set(this.moon),this.moonUnderClouds.direction[3]=h/(Ln(g)||1)*s,this.moonUnderClouds.radiance.set(g);let S=t&&t.twilight!==!1?t.twilight??{}:void 0,C=this.twilightLight.direction;if(C[3]=0,S&&r>0){let e=r*cn(Math.asin(this.sun[1]))*(S.brightness??1)*Jt(S.cloudCover??(this.options.clouds?this.options.clouds.coverage??.45:0)),n=S.color??vn(-Math.asin(this.sun[1]),e,this.twilightColor),i=Math.hypot(this.sun[0],this.sun[2])/Math.SQRT1_2;C[0]=i>0?this.sun[0]/i:0,C[1]=i>0?Math.SQRT1_2:1,C[2]=i>0?this.sun[2]/i:0,C[3]=e/sn*(t.intensity??1)/C[1]/(Ln(n)||1),this.twilightLight.radiance.set(n)}let w=this.options.model===`bruneton`?20*Dn(_,this.options.turbidity??2,v&&this.features.look?this.air:void 0):Pn;this.zenithSun=w,this.lightScale=w>0?(t?t.intensity??1:this.engine?.lighting?.direction[3]??0)/w:0;let T=!!this.lit&&!!(t||this.options.environment);this.pictureScale=T&&this.options.balance!==!1&&this.lightScale>0?this.lightScale+(1-this.lightScale)*r:1,T&&this.lit.update(this.engine.lighting,this,t,this.ambient(),r,this.lightScale/this.pictureScale)}prepare(e){this.validate();let t=!!(this.options.look||this.options.atmosphere);if((this.options.model!==this.model||!!this.options.night!==this.stylized||t!==this.extended)&&this.recode(),!An(e.camera.matrix,this.inverse,this.scratch))throw new W(`state`,`Invalid sky camera; give the camera a finite, invertible projection`);this.values.set(e.camera.position,16),this.values[19]=Math.max(.001,e.camera.position[1]/1e3),this.values.set(this.sun,20),this.values[24]=+(this.options.model===`bruneton`),this.values[25]=(this.options.exposure??0)+Math.log2(this.pictureScale),this.values[26]=this.options.turbidity??2,this.values[36]=this.options.clouds?this.options.clouds.coverage??.45:0,this.values[37]=this.cloudTime,this.values[38]=this.options.clouds?.height??1500;let n=this.options.model===`bruneton`?20*Dn(this.values[19],this.options.turbidity??2,this.options.atmosphere&&this.features.look?this.air:void 0)/Pn:1;this.values[35]=this.options.clouds?n/(1+(this.options.clouds.depth??20)*.075):0,this.values[27]=+kn(e.format);let r=this.options.night;if(this.values[63]=+!!r,r){this.features.night.write(this.values,r,this.seconds);let e=this.disc;if(e){for(let t=0;t<3;t++)this.values[52+t]*=e.disc[t];let t=Math.min(1.57,(r.moonSize??.038)*e.size);this.values[51]=Math.cos(t),this.values[55]=Math.sin(t)}}this.extended&&this.features.look.air(this.options,this.air),this.options.model===`bruneton`&&(this.values[39]=this.extended?this.air[7]:.8),e.device.queue.writeBuffer(this.uniform,0,this.values);let i=!1;if(this.extended){this.features.look.write(this.extra,this.options,this.air,this.zenithSun,2**(this.options.exposure??0)*this.pictureScale),e.device.queue.writeBuffer(this.uniform,256,this.extra);for(let e=0;e<9;e++)i||=this.air[e]!==this.computedAir[e];this.computedAir.set(this.air)}let a=this.options.turbidity??2;(this.computedT!==a||i)&&gt(e,this.pipeline,this.group,16,4);let o=this.options.groundAlbedo??0,s=this.albedo;s[3]=0;for(let e=0;e<3;e++)s[e]=typeof o==`number`?o:o[e],s[e]!==this.scatteringA[e]&&(s[3]=1);if(this.options.model===`bruneton`&&(this.scatteringT!==a||s[3]||i)){this.tables.run(e,s),this.scatteringT=a;for(let e=0;e<3;e++)this.scatteringA[e]=s[e]}this.computedT=a}recode(){this.model=this.options.model,this.stylized=!!this.options.night;let e=!!(this.options.look||this.options.atmosphere)&&!!this.features.look;if(e!==this.extended){if(this.extended=e,this.atmosphere=Hn(this.features,this.model,this.stylized,e)[0],this.engine?.gpu&&this.uniform){let e=this.bindUniform(this.engine.gpu);this.pipeline=H(this.engine.gpu,this.atmosphere+xn),this.group=ht(this.engine.gpu,this.pipeline,[e,this.transmission.createView()]),this.tables?.recode?.(this.extend(),e)}this.computedT=this.scatteringT=NaN,this.computedAir.fill(NaN)}this.code=Hn(this.features,this.model,this.stylized,e)[1],this.uniform&&(this.entries=this.skyEntries({buffer:this.uniform})),this.format=``,this.fogPass?.release(),this.fogPass=void 0,this.reflection?.recode(this.code,this.entries),this.lit?.recode(this.code,this.entries)}bindUniform(e){let t=this.extended?this.wide:this.plain;return t||(t=e.createBuffer({size:this.extended?1088:256,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),this.extended?this.wide=t:this.plain=t),this.uniform=t,{buffer:t}}extend(){let e=this.features.look;return this.extended&&e?t=>e.extend(t,!1):void 0}skyEntries(e){return[{binding:0,resource:e},...this.tables&&this.model===`bruneton`?[{binding:1,resource:this.tables.view}]:[]]}draw(e){this.prepare(e),this.reflectionRequested&&this.reflection?.run(e);let t=e.format+`:`+e.descriptor.multisample?.count+`:`+e.descriptor.depthStencil.format;if(this.format!==t){let n=e.device.createShaderModule({code:this.code});this.render=e.device.createRenderPipeline({layout:`auto`,vertex:{module:n,entryPoint:`vertex`},fragment:{module:n,entryPoint:`fragment`,targets:[{format:e.format}]},multisample:e.descriptor.multisample,depthStencil:{format:e.descriptor.depthStencil.format,depthCompare:`greater-equal`,depthWriteEnabled:!1}}),this.bind=e.device.createBindGroup({layout:this.render.getBindGroupLayout(0),entries:[...this.entries,{binding:2,resource:this.transmission.createView()}]}),this.format=t}this.attachment.view=e.color,this.depthAttachment.view=e.depth;let n=e.encoder.beginRenderPass(this.presentation);n.setPipeline(this.render),n.setBindGroup(0,this.bind),B(n,e),n.draw(3),n.end(),this.options.coverage?e.view?.target||this.drawCoverage(e):this.dropCoverage()}drawCoverage(e){let t=e.device,n=e.descriptor.multisample?.count??1,r=e.descriptor.depthStencil.format,i=[e.width,e.height],a=i+`:`+n+`:`+r;if(this.cover?.[0]!==a){this.dropCoverage();let o=t.createTexture({size:i,format:`r8unorm`,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC}),s=n>1?t.createTexture({size:i,format:`r8unorm`,sampleCount:n,usage:GPUTextureUsage.RENDER_ATTACHMENT}):void 0,c=t.createShaderModule({code:mt+`@fragment fn fragment()->@location(0) vec4f{return vec4f(1);}`});this.cover=[a,o,o.createView(),t.createRenderPipeline({layout:`auto`,vertex:{module:c,entryPoint:`vertex`},fragment:{module:c,entryPoint:`fragment`,targets:[{format:`r8unorm`}]},multisample:e.descriptor.multisample,depthStencil:{format:r,depthCompare:`greater-equal`,depthWriteEnabled:!1}}),s?.createView(),s]}let[,,o,s,c]=this.cover,l=e.encoder.beginRenderPass({colorAttachments:[{view:c??o,resolveTarget:c&&o,loadOp:V(e),clearValue:[0,0,0,0],storeOp:`store`}],depthStencilAttachment:{view:e.depth,depthReadOnly:!0,stencilReadOnly:!0}});l.setPipeline(s),B(l,e),l.draw(3),l.end()}dropCoverage(){this.cover?.[1].destroy(),this.cover?.[5]?.destroy(),this.cover=void 0}release(){this.dropCoverage(),this.plain?.destroy(),this.wide?.destroy(),this.fogPass?.release(),this.transmission?.destroy();for(let e of this.owned)e.destroy();this.owned=[],this.uniform=this.plain=this.wide=this.transmission=void 0,this.lit=this.fogPass=this.tables=this.reflection=void 0,this.pipeline=this.group=this.render=this.bind=void 0,this.entries=[],this.format=``,this.computedT=this.scatteringT=NaN}onDeviceRestored(e){this.release(),this.setup(e)}dispose(){if(!this.disposed){this.disposed=!0;for(let e of[...this.targets.values()])e();this.engine?.sceneOf(this)?.removePlugin(this.name),this.release(),this.engine=void 0}}[Symbol.dispose??Symbol()](){this.dispose()}},Gn=`

fn cloudHash(p:vec2i)->f32 {
 var v=bitcast<vec2u>(p)*1664525u+1013904223u;
 v.x+=v.y*1664525u;v.y+=v.x*1664525u;v^=v>>vec2u(16u);
 v.x+=v.y*1664525u;v.y+=v.x*1664525u;v^=v>>vec2u(16u);
 return f32(v.x)*2.3283064e-10;
}
fn cloudNoise(p:vec2f)->f32 {
 let cell=vec2i(floor(p));let f=fract(p);let u=f*f*(3.0-2.0*f);
 return mix(mix(cloudHash(cell),cloudHash(cell+vec2i(1,0)),u.x),mix(cloudHash(cell+vec2i(0,1)),cloudHash(cell+vec2i(1)),u.x),u.y);
}



fn cloudOctaves(p:vec2f,footprint:f32,first:u32,last:u32)->f32 {
 var q=p;var cells=footprint;var weight=1.0;var sum=0.0;var total=0.0;
 for(var octave=0u;octave<last;octave++){
  if(octave>=first){sum+=weight*mix(cloudNoise(q),0.5,smoothstep(0.35,1.0,cells));total+=weight;}
  q=mat2x2f(1.39741,1.60753,-1.60753,1.39741)*q+vec2f(-31.4,12.6);cells*=2.13;weight*=0.5;
 }
 return sum/max(total,0.000001);
}
`,Kn=2.2,qn=.12,Jn=Math.sqrt(3/5)/2,Yn=(()=>{let e=[];for(let[t,n]of[[.5-Jn,5/18],[.5,8/18],[.5+Jn,5/18]]){let r=Math.sqrt(1-t),i=Math.sqrt(t);for(let t=0;t<=4;t++){let a=t*Math.PI/4;e.push([i*Math.cos(a),r,i*Math.sin(a),n*(t===0||t===4?1:2)/8])}}return e})(),Xn=e=>e.toFixed(7),Zn={field:Gn,wgsl:`${Gn}
fn cloudCover(shape:f32)->f32 {return clamp((shape-1.0+frame.clouds.x)/max(frame.clouds.x,0.001),0.0,1.0);}

fn cloudPhase(nu:f32)->f32 {return mix(0.9375/pow(1.0625+0.5*nu,1.5),0.64/pow(1.36-1.2*nu,1.5),0.6);}

fn cloudSky(color:vec3f,backdrop:vec3f,ray:vec3f,angularFootprint:f32)->vec3f {


 let r=R+clamp(frame.eye.y*0.001,0.001,99.9);let shell=R+frame.clouds.z*0.001;let mu=ray.y;
 if(frame.clouds.x<=0.0||r>=shell||(mu<0.0&&r*r*(mu*mu-1.0)+R*R>=0.0)){return color;}
 let t=-r*mu+sqrt(r*r*(mu*mu-1.0)+shell*shell);

 let haze=exp(-t/40.0);

 let slant=max((r*mu+t)/shell,0.03);
 let p=frame.eye.xz*0.001+ray.xz*t+normalize(vec2f(1,0.35))*frame.clouds.y*0.001;
 let footprint=angularFootprint*t/slant;
 var sheet=color;if(haze>=0.01){sheet=cloudSheet(color,backdrop,ray,p,footprint,slant,haze);}

 let deck=smoothstep(0.8,1.0,frame.clouds.x);if(deck<=0.0){return sheet;}
 return mix(sheet,cloudDeck(ray,p,footprint,haze),deck);
}

fn cloudSheet(color:vec3f,backdrop:vec3f,ray:vec3f,p:vec2f,footprint:f32,slant:f32,haze:f32)->vec3f {
 let cover=cloudCover(cloudOctaves(p,footprint,0u,2u));if(cover<=0.0){return color;}

 let erode=cloudOctaves(p,footprint,2u,4u)*0.35;let density=clamp((cover-erode)/(1.0-erode),0.0,1.0);
 if(density<=0.0){return color;}




 let thick=pow(density,5.0/3.0);
 let opacity=(1.0-exp(-thick*3.0/max(slant,0.25)))*haze;




 let s=frame.sun.xyz;let nu=dot(ray,s);var lit=vec3f(0);
 if(max(frame.sunlight.r,max(frame.sunlight.g,frame.sunlight.b))>0.0){
  let step=s.xz/max(s.y,0.1)*0.13;var depth=thick*2.5;
  for(var k=1;k<=3;k++){depth+=pow(cloudCover(cloudOctaves(p+step*f32(k),footprint,0u,2u)),5.0/3.0);}
  let tau=depth*1.2;let powder=mix(1.0-exp(-2.0*tau-0.3),1.0,0.5+0.5*nu);
  lit=frame.sunlight.rgb*1.6*(exp(-tau)*powder*cloudPhase(nu)+0.4*exp(-0.25*tau));
 }

 let moon=frame.moonColor.rgb*frame.moon.w*0.15*cloudPhase(dot(ray,frame.moon.xyz));
 return mix(color,lit+moon+backdrop*(1.0-0.4*density)+vec3f(0.006,0.01,0.02),opacity);
}
${`

${`
fn deckUnits()->f32 {
 if(frame.settings.x<0.5){return 1.0;}
 let r=R+clamp(frame.eye.w,0.001,99.9);let step=(TOP-r)/64.0;var optical=vec3f(0);
 for(var i=0u;i<64u;i++){optical+=extinction(r+(f32(i)+0.5)*step)*step;}
 return 20.0*dot(exp(-optical),vec3f(0.2126,0.7152,0.0722))/${Xn(4*Math.PI*.55)};
}
fn clearSkyLevel()->vec3f {
 let s=frame.sun.xyz;let flat=length(s.xz);var a=vec2f(1,0);if(flat>0.0001){a=s.xz/flat;}
 var sum=vec3f(0);
${Yn.map(([e,t,n,r])=>` sum+=${Xn(r)}*daySky(vec3f(${Xn(e)}*a.x-${Xn(n)}*a.y,${Xn(t)},${Xn(e)}*a.y+${Xn(n)}*a.x));`).join(`
`)}
 return sum;
}

fn overcastLight(day:f32)->vec3f {
 let T=max(frame.moonColor.w,0.0);if(T<=0.0){return vec3f(0);}
 return (frame.sunlight.rgb*(${Kn.toFixed(6)}*max(frame.sun.y,0.0))+clearSkyLevel()*(day/deckUnits()))*T;
}
`}
fn cloudDeck(ray:vec3f,p:vec2f,footprint:f32,haze:f32)->vec3f {
 let T=max(frame.moonColor.w,0.0);
 let zenith=overcastLight(1.0-clamp(frame.sun.w,0.0,1.0))*${(9/7).toFixed(6)};
 let grade=(1.0+2.0*max(ray.y,0.0))/3.0;
 let shade=1.0+${qn.toFixed(3)}*(2.0*cloudOctaves(p,footprint,0u,4u)-1.0)*haze;
 let moon=frame.moonColor.rgb*frame.moon.w*0.15*T;
 return (zenith*shade+moon)*grade+vec3f(0.006,0.01,0.02)*T;
}
`}`,validate(e){if(typeof e!=`object`||!e||!Number.isFinite(e.coverage??.45)||(e.coverage??.45)<0||(e.coverage??.45)>1||!Number.isFinite(e.speed??8)||Math.abs(e.speed??8)>100||!Number.isFinite(e.height??1500)||(e.height??1500)<100||(e.height??1500)>1e4||!Number.isFinite(e.depth??20)||(e.depth??20)<1||(e.depth??20)>200)throw RangeError(`Invalid sky clouds; keep coverage from 0 to 1, speed within ±100, height from 100 to 10000 and depth from 1 to 200.`)}},Qn=(e,t,n)=>typeof e==`number`&&e>=t&&e<=n;function $n(e,t){if(e!==void 0){if(!Array.isArray(e)||e.length>8)throw RangeError(`Invalid sky ${t}; use a list of at most 8 spots {color, x, z}`);for(let n of e)if(typeof n!=`object`||!n||!Array.isArray(n.color)||n.color.length!==3||!n.color.every(e=>Qn(e,0,4))||!Qn(n.x,-1e7,1e7)||!Qn(n.z,-1e7,1e7)||!Qn(n.height??1e3,-1e5,1e5)||!Qn(n.reach??1e3,1,1e6))throw RangeError(`Invalid sky ${t}; each spot is {color: three numbers 0 to 4, x, z, height -1e5 to 1e5, reach 1 to 1e6}`)}}function er(e,t,n,r=1){e.fill(0,t,t+64),n?.forEach((n,i)=>{let a=t+8*i;e[a]=n.color[0]*r,e[a+1]=n.color[1]*r,e[a+2]=n.color[2]*r,e[a+3]=(n.reach??1e3)**2,e[a+4]=n.x,e[a+5]=n.height??1e3,e[a+6]=n.z})}var tr=e=>`fn fireLayer(w:vec3f)->vec3f {
 let ray=normalize(w);let up=max(ray.y,0.052336);var light=vec3f(0.0);let sight=${e}.fires[1].w;let flat=length(ray.xz);
 for(var i=0u;i<8u;i++){
  let spot=${e}.fires[2u*i];if(spot.w<=0.0){break;}let at=${e}.fires[2u*i+1u].xyz;
  var run=max(at.y-${e}.eye.y,0.0)/up;if(sight>0.0&&run*flat>sight){run=sight/flat;}
  let across=${e}.eye.xz+ray.xz*run-at.xz;
  light+=spot.rgb*pow(spot.w/(spot.w+dot(across,across)),1.5);
 }
 return light;
}
`;function nr(e,t,n,r=1){let i=n?.density??.01,a=n!==void 0&&i>0&&(n.fireSpots?.length??0)>0&&r>0;er(e,t,a?n.fireSpots:void 0,a?1/r:1),e[t+7]=a?2/i:0}var rr=(e,t)=>`fn ${e}(start:vec2f,end:vec2f)->vec3f {
 let path=end-start;let span=length(path);var light=vec3f(0.0);
 for(var i=0u;i<8u;i++){
  let spot=${t(0)};let R2=spot.w;if(R2<=0.0){break;}let toFire=${t(1)}.xz-start;
  if(span<1.0){let near=toFire-path*0.5;light+=spot.rgb*pow(R2/(R2+dot(near,near)),1.5);continue;}
  let s0=dot(toFire,path/span);let a2=R2+max(dot(toFire,toFire)-s0*s0,0.0);let u1=span-s0;
  let mean=(R2/a2)*sqrt(R2)*(u1/sqrt(a2+u1*u1)+s0/sqrt(a2+s0*s0))/span;
  light+=spot.rgb*clamp(mean,0.0,1.0);
 }
 return light;
}
`,ir=e=>`${tr(e)}${rr(`fireHazeTrack`,t=>`${e}.hazeFires[2u*i${t?`+1u`:``}]`)}fn fireSky(w:vec3f,t:vec3f)->vec3f {
 let layer=fireLayer(w);if(${e}.hazeFires[0].w<=0.0){return layer;}
 let ray=normalize(w);
 return layer*t+(vec3f(1.0)-t)*fireHazeTrack(${e}.eye.xz,${e}.eye.xz+ray.xz*${e}.hazeFires[1].w);
}
`,ar=[.005802/.0331,.013558/.0331,1],or=`

fn lookTint(c:vec3f,tint:vec4f,weight:f32)->vec3f {
 let luma=vec3f(0.2126,0.7152,0.0722);let toward=tint.rgb*dot(c,luma)/max(dot(tint.rgb,luma),0.0001);
 return mix(c,toward,clamp(tint.w*weight,0.0,1.0));
}

fn lookSky(w:vec3f,c:vec3f)->vec3f {
 let e=clamp(w.y,-1.0,1.0);var o=c;
 o=lookTint(o,frame.lookZenith,max(e,0.0));
 o=lookTint(o,frame.lookHorizon,pow(1.0-abs(e),4.0));
 o=lookTint(o,frame.lookGround,clamp(-e*8.0,0.0,1.0));
 let n=i32(frame.lookShape.z);
 if(n>=2&&frame.lookShape.y>0.0){
  let a=degrees(asin(e));var g=frame.lookStops[0].rgb;
  for(var i=1;i<n;i++){let p=frame.lookStops[i-1];let q=frame.lookStops[i];if(a>p.w){g=mix(p.rgb,q.rgb,clamp((a-p.w)/max(q.w-p.w,0.001),0.0,1.0));}}
  o=mix(o,g,frame.lookShape.y);
 }
 let width=frame.lookGlow.w;let band=select(exp(e*4.0/width),exp(-e/width),e>=0.0);
 let h=w.xz;let sh=frame.sun.xz;
 let toward=select(1.0,0.5+0.5*dot(normalize(h),normalize(sh)),length(h)>0.0001&&length(sh)>0.0001);
 return o+frame.lookGlow.rgb*band*mix(1.0,toward,frame.lookShape.x);
}

fn daySky(direction:vec3f)->vec3f {return lookSky(direction,physicalDaySky(direction)*frame.air2.rgb+frame.air3.rgb);}
fn nightSky(w:vec3f,footprint:f32)->vec3f {return lookSky(w,physicalNightSky(w,footprint));}


















${ir(`frame`)}fn lowLayer(c:vec3f,w:vec3f)->vec3f {
 let t=pow(max(frame.air4.rgb,vec3f(1e-30)),vec3f(1.0/max(w.y/max(length(w),1e-6),0.052336)));
 return c*mix(vec3f(1.0),t,frame.sun.w)+frame.air3.rgb*frame.sun.w+fireSky(w,t);
}
fn hazeLayer(c:vec3f,w:vec3f)->vec3f {
 let t=pow(max(frame.air4.rgb,vec3f(1e-30)),vec3f(1.0/max(w.y/max(length(w),1e-6),0.052336)));
 return c*mix(vec3f(1.0),t,frame.sun.w)+frame.air3.rgb*frame.sun.w;
}
fn cloudSky(color:vec3f,backdrop:vec3f,ray:vec3f,angularFootprint:f32)->vec3f {return lowLayer(cloudSkyAbove(color,backdrop,ray,angularFootprint),ray);}
`;function sr(e,t,n,r=!1){if(!(typeof t==`string`?e.includes(t):t.test(e))){if(r)return e;throw pt(`state`,`Sky look: the sky shader no longer contains ${String(t)}; update extendSky in @margoengine/sky/look to match it`)}return e.replace(t,n)}function cr(e,t){let n=sr(e,`const BETA_R=vec3f(0.005802,0.013558,0.033100);`,``);return n=sr(n,/sunlight:vec4f\}/,`sunlight:vec4f,air0:vec4f,air1:vec4f,air2:vec4f,lookZenith:vec4f,lookHorizon:vec4f,lookGround:vec4f,lookGlow:vec4f,lookShape:vec4f,lookSun:vec4f,lookCloud:vec4f,lookStops:array<vec4f,8>,air3:vec4f,air4:vec4f,fires:array<vec4f,16>,hazeFires:array<vec4f,16>}`),n=n.replace(/\bBETA_R\b/g,`betaR()`),n=sr(n,`fn mie()->f32{return 0.003996*max(0.25,(frame.settings.z-1.0)*0.5);}`,`fn betaR()->vec3f{return frame.air0.rgb;}
fn mie()->vec3f{return 0.003996*max(0.25,(frame.settings.z-1.0)*0.5)*frame.air1.rgb;}
fn mieExtinction()->f32{return 0.003996*max(0.25,(frame.settings.z-1.0)*0.5)*frame.air2.w/0.9;}
fn ozone(r:f32)->vec3f{return vec3f(0.00065,0.001881,0.000085)*frame.air0.w*max(0.0,1.0-abs(r-R-25.0)/15.0);}`),n=sr(n,`return betaR()*d.x+vec3f(mie()/0.9*d.y);`,`return betaR()*d.x+vec3f(mieExtinction()*d.y)+ozone(r);`),n=sr(n,`let g=0.8;`,`let g=frame.air1.w;`,!0),t?(n=sr(n,`fn daySky(direction:vec3f)->vec3f {`,`fn physicalDaySky(direction:vec3f)->vec3f {`),n=sr(n,`fn nightSky(w:vec3f,footprint:f32)->vec3f {`,`fn physicalNightSky(w:vec3f,footprint:f32)->vec3f {`),n=sr(n,`fn cloudSky(color:vec3f,backdrop:vec3f,ray:vec3f,angularFootprint:f32)->vec3f {`,`fn cloudSkyAbove(color:vec3f,backdrop:vec3f,ray:vec3f,angularFootprint:f32)->vec3f {`),n=sr(n,`celestialProfile(w,s,SUN_RADIUS,footprint)`,`celestialProfile(w,s,SUN_RADIUS*frame.lookSun.w,max(footprint,2.0*SUN_RADIUS*frame.lookSun.w*frame.lookShape.w))`),n=sr(n,`*trans(transmission,R+clamp(frame.eye.w,0.001,99.9),s.y)*(1.0-frame.sun.w);`,`*trans(transmission,R+clamp(frame.eye.w,0.001,99.9),s.y)*(1.0-frame.sun.w)*frame.lookSun.rgb;`),n=sr(n,`let opacity=(1.0-exp(-thick*3.0/max(slant,0.25)))*haze;`,`let opacity=(1.0-exp(-thick*3.0*frame.lookCloud.w/max(slant,0.25)))*haze;`,!0),n=sr(n,`return mix(color,lit+moon+backdrop*(1.0-0.4*density)+vec3f(0.006,0.01,0.02),opacity);`,`return mix(color,(lit+moon+backdrop*(1.0-0.4*density)+vec3f(0.006,0.01,0.02))*frame.lookCloud.rgb,opacity);`,!0),n=sr(n,`return (zenith*shade+moon)*grade+vec3f(0.006,0.01,0.02)*T;`,`return ((zenith*shade+moon)*grade+vec3f(0.006,0.01,0.02)*T)*frame.lookCloud.rgb;`,!0),n+or):n}var lr=(e,t,n)=>typeof e==`number`&&e>=t&&e<=n,ur=(e,t)=>Array.isArray(e)&&e.length===3&&e.every(e=>lr(e,0,t)),dr=[[`sunIntensity`,0,100],[`rayleigh`,0,20],[`mie`,0,50],[`mieAnisotropy`,-.95,.95],[`ozone`,0,20],[`fireSight`,0,1e6]],fr=[[`sunColor`,4],[`rayleighColor`,4],[`mieColor`,1],[`scatteredLight`,4],[`layerTransmittance`,1]],pr=[[`zenithStrength`,0,1],[`horizonStrength`,0,1],[`groundStrength`,0,1],[`gradientStrength`,0,1],[`gradientIntensity`,0,1e3],[`sunDiscSize`,.1,20],[`sunDiscIntensity`,0,100],[`sunDiscSoftness`,0,1],[`glowStrength`,0,100],[`glowWidth`,.5,90],[`glowSunward`,0,1],[`cloudDensity`,0,4]],mr=[[`zenithColor`,1],[`horizonColor`,1],[`groundColor`,1],[`sunDiscColor`,4],[`glowColor`,1],[`cloudColor`,4]];function hr(e,t,n,r){if(e!==void 0){if(typeof e!=`object`||!e)throw RangeError(`Invalid sky ${t}; pass an object`);for(let[r,i,a]of n)if(e[r]!==void 0&&!lr(e[r],i,a))throw RangeError(`Invalid sky ${t}.${String(r)}; use a number from ${i} to ${a}`);for(let[n,i]of r)if(e[n]!==void 0&&!ur(e[n],i))throw RangeError(`Invalid sky ${t}.${String(n)}; use three numbers from 0 to ${i} (linear RGB)`)}}var gr=[{elevation:-90,color:[.3,.27,.24]},{elevation:0,color:[.85,.85,.9]},{elevation:90,color:[.25,.45,.9]}],_r=(e,t,n,r=1)=>{e[t]=n[0]*r,e[t+1]=n[1]*r,e[t+2]=n[2]*r},vr={extend:cr,validate(e){hr(e.atmosphere,`atmosphere`,dr,fr),hr(e.look,`look`,pr,mr),$n(e.atmosphere?.fireSpots,`atmosphere.fireSpots`);let t=e.look?.gradient;if(t!==void 0&&!(Array.isArray(t)&&t.length>=2&&t.length<=8&&t.every((e,n)=>typeof e==`object`&&!!e&&lr(e.elevation,-90,90)&&ur(e.color,1)&&(n===0||e.elevation>t[n-1].elevation))))throw RangeError(`Invalid sky look.gradient; use 2 to 8 stops {elevation, color}, elevations -90 to 90 degrees rising, colours three numbers 0 to 1`)},air(e,t){let n=e.atmosphere??{},r=(n.rayleigh??1)*.0331;return _r(t,0,n.rayleighColor??ar,r),t[3]=n.ozone??0,_r(t,4,n.mieColor??[1,1,1],n.mie??1),t[7]=n.mieAnisotropy??.8,t[8]=n.mie??1,t},write(e,t,n,r=0,i=1){let a=t.atmosphere??{},o=t.look??{},s=a.sunColor??[1,1,1],c=a.sunIntensity??1;e.set(n.subarray(0,8),0),_r(e,8,s,c),e[11]=n[8],_r(e,12,o.zenithColor??[.25,.45,1]),e[15]=o.zenithStrength??0,_r(e,16,o.horizonColor??[1,.8,.6]),e[19]=o.horizonStrength??0,_r(e,20,o.groundColor??[.3,.25,.2]),e[23]=o.groundStrength??0,_r(e,24,o.glowColor??[1,.45,.15],o.glowStrength??0),e[27]=Math.sin((o.glowWidth??8)*Math.PI/180);let l=o.gradient??gr;e[28]=o.glowSunward??.5,e[29]=o.gradientStrength??0,e[30]=l.length,e[31]=o.sunDiscSoftness??0;let u=o.sunDiscColor??[1,1,1],d=o.sunDiscIntensity??1;for(let t=0;t<3;t++)e[32+t]=u[t]*d*s[t]*c;e[35]=o.sunDiscSize??1,_r(e,36,o.cloudColor??[1,1,1]),e[39]=o.cloudDensity??1,e.fill(0,40),l.forEach((t,n)=>{_r(e,40+4*n,t.color,o.gradientIntensity??1),e[43+4*n]=t.elevation}),_r(e,72,a.scatteredLight??[0,0,0],c*r/Math.PI),_r(e,76,a.layerTransmittance??[1,1,1]),er(e,80,a.fireSpots,c*r/Math.PI),e[87]=a.fireSight??0,nr(e,144,t.fog,i)}},yr={wgsl:`fn perez(theta:f32,gamma:f32,a:f32,b:f32,c:f32,d:f32,e:f32)->f32{return (1.0+a*exp(b/max(0.01,cos(theta))))*(1.0+c*exp(d*gamma)+e*cos(gamma)*cos(gamma));}
fn preetham(w:vec3f,s:vec3f)->vec3f {
 let t=max(2.0,frame.settings.z);let theta=acos(clamp(w.y,0.01,1.0));let gamma=acos(clamp(dot(w,s),-1.0,1.0));let z=acos(clamp(s.y,0.01,1.0));let z2=z*z;let z3=z2*z;
 let yz=max(0.001,(4.0453*t-4.9710)*tan((4.0/9.0-t/120.0)*(3.14159265-2.0*z))-0.2155*t+2.4192);
 let xz=(0.00166*z3-0.00375*z2+0.00209*z)*t*t+(-0.02903*z3+0.06377*z2-0.03202*z+0.00394)*t+0.11693*z3-0.21196*z2+0.06052*z+0.25886;
 let zz=(0.00275*z3-0.00610*z2+0.00317*z)*t*t+(-0.04214*z3+0.08970*z2-0.04153*z+0.00516)*t+0.15346*z3-0.26756*z2+0.06670*z+0.26688;
 let y=yz*perez(theta,gamma,0.1787*t-1.4630,-0.3554*t+0.4275,-0.0227*t+5.3251,0.1206*t-2.5771,-0.0670*t+0.3703)/perez(0.0,z,0.1787*t-1.4630,-0.3554*t+0.4275,-0.0227*t+5.3251,0.1206*t-2.5771,-0.0670*t+0.3703)*0.05;
 let x=xz*perez(theta,gamma,-0.0193*t-0.2592,-0.0665*t+0.0008,-0.0004*t+0.2125,-0.0641*t-0.8989,-0.0033*t+0.0452)/perez(0.0,z,-0.0193*t-0.2592,-0.0665*t+0.0008,-0.0004*t+0.2125,-0.0641*t-0.8989,-0.0033*t+0.0452);
 let chroma=max(-3.0*x*x+2.87*x-0.275,zz*perez(theta,gamma,-0.0167*t-0.2608,-0.0950*t+0.0092,-0.0079*t+0.2102,-0.0441*t-1.6537,-0.0109*t+0.0529)/perez(0.0,z,-0.0167*t-0.2608,-0.0950*t+0.0092,-0.0079*t+0.2102,-0.0441*t-1.6537,-0.0109*t+0.0529));
 let xyz=vec3f(x*y/max(chroma,0.001),y,(1.0-x-chroma)*y/max(chroma,0.001));
 return max(vec3f(0),mat3x3f(vec3f(3.2406,-0.9689,0.0557),vec3f(-1.5372,1.8758,-0.2040),vec3f(-0.4986,0.0415,1.0570))*xyz)*smoothstep(-0.2,0.05,s.y);
}
`},br=`





fn skyEnvironment(w:vec3f,footprint:f32)->vec3f {
 let ray=normalize(vec3f(w.x,max(0.001,w.y),w.z));var color=daySky(ray);
 color=mix(color,nightSky(w,footprint),frame.sun.w);
 let sky=color;color+=frame.moonColor.rgb*frame.moon.w*moonRadiance(w,frame.moon.xyz,footprint)*f32(frame.sunlight.w<0.5);
 color=mix(vec3f(0.015,0.018,0.012),cloudSky(color,sky,ray,footprint),smoothstep(-0.2,0.02,w.y));
 return color*exp2(frame.settings.y);
}

fn environmentDirection(uv:vec2f)->vec3f {
 let phi=(uv.x-0.5)*6.2831853;let theta=uv.y*3.14159265;return vec3f(sin(theta)*cos(phi),cos(theta),sin(theta)*sin(phi));
}
`,xr=`
@group(0) @binding(4) var environmentLayer:texture_2d<f32>;
fn layered(sky:vec3f,texel:vec2u)->vec3f {
 let layer=textureLoad(environmentLayer,vec2i(texel),0);return sky*(1.0-layer.a)+layer.rgb;
}
`,Sr=`
@group(0) @binding(3) var reflectionMap:texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn reflectSky(@builtin(global_invocation_id) id:vec3u){
 if(any(id.xy>=vec2u(64,32))){return;}

 textureStore(reflectionMap,vec2i(id.xy),vec4f(skyEnvironment(environmentDirection((vec2f(id.xy)+0.5)/vec2f(64,32)),0.1),1));
}`,Cr=`${xr}
@group(0) @binding(3) var reflectionMap:texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,8) fn reflectSky(@builtin(global_invocation_id) id:vec3u){
 if(any(id.xy>=vec2u(64,32))){return;}
 textureStore(reflectionMap,vec2i(id.xy),vec4f(layered(skyEnvironment(environmentDirection((vec2f(id.xy)+0.5)/vec2f(64,32)),0.1),id.xy),1));
}`,wr={create(e,t,n,r){let i={},a,o,s=()=>{if(a)return a;let t=e.createTexture({size:[64,32],format:`rgba16float`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING});return r.push(t),a={texture:t,...c(t)}},c=r=>{let i=H(e,t+br+Sr,`reflectSky`);return{pipeline:i,group:e.createBindGroup({layout:i.getBindGroupLayout(0),entries:[...n,{binding:3,resource:r.createView()}]})}};return{get texture(){return s().texture},recode(e,r){t=e,n=r,a&&={texture:a.texture,...c(a.texture)},o=void 0},run(r,a){let{pipeline:c,group:l,texture:u}=s();a&&(o??={pipeline:H(e,t+`





fn skyEnvironment(w:vec3f,footprint:f32)->vec3f {
 let ray=normalize(vec3f(w.x,max(0.001,w.y),w.z));var color=daySky(ray);
 color=mix(color,nightSky(w,footprint),frame.sun.w);
 let sky=color;color+=frame.moonColor.rgb*frame.moon.w*moonRadiance(w,frame.moon.xyz,footprint)*f32(frame.sunlight.w<0.5);
 color=mix(vec3f(0.015,0.018,0.012),cloudSky(color,sky,ray,footprint),smoothstep(-0.2,0.02,w.y));
 return color*exp2(frame.settings.y);
}

fn environmentDirection(uv:vec2f)->vec3f {
 let phi=(uv.x-0.5)*6.2831853;let theta=uv.y*3.14159265;return vec3f(sin(theta)*cos(phi),cos(theta),sin(theta)*sin(phi));
}
`+Cr,`reflectSky`)},o.layer!==a&&(o.group=e.createBindGroup({layout:o.pipeline.getBindGroupLayout(0),entries:[...n,{binding:3,resource:u.createView()},{binding:4,resource:a.createView()}]})),o.layer=a,c=o.pipeline,l=o.group);let d=r.encoder.beginComputePass(i);d.setPipeline(c),d.setBindGroup(0,l),d.dispatchWorkgroups(8,4),d.end()}}}},Tr=[-.28,.045,-.958];function Er(e){return Wn.attach(e,{sunDirection:Tr,timeScale:0,hours:18,turbidity:5.4,exposure:-.85,clouds:{coverage:.36,height:2600,speed:46},look:{gradientStrength:.75,gradientIntensity:1,gradient:[{elevation:-25,color:[.075,.039,.072]},{elevation:0,color:[.54,.237,.197]},{elevation:12,color:[.27,.115,.165]},{elevation:42,color:[.086,.076,.175]},{elevation:90,color:[.024,.031,.095]}],sunDiscColor:[1,.55,.31],sunDiscSize:1.75,sunDiscIntensity:.48,sunDiscSoftness:.15,glowColor:[.56,.19,.13],glowStrength:.4,glowWidth:9,cloudColor:[.69,.39,.46],cloudDensity:.88}},{preetham:yr,look:vr,clouds:Zn,reflection:wr})}var Dr=65536;function Or(){return typeof SharedArrayBuffer==`function`&&globalThis.crossOriginIsolated!==!1}var kr=e=>typeof SharedArrayBuffer==`function`&&e.buffer instanceof SharedArrayBuffer,Ar={generation:0,stage:1,ready:2,done:3,fault:4,status:5},jr=1e4,Mr=Ar;function Nr(e,t,n){return Object.assign(new W(`failed`,`${e} workers ${t}. Load a new solver with working worker assets or threads: 1.`),{cause:n})}function Pr(e){if(Or())try{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,0);return}catch{}throw new W(`unsupported`,`${e} threads need a blocking agent and shared memory. Use Node, a cross-origin-isolated browser worker, or threads: 1.`)}async function Fr(){if(typeof Worker==`function`){let e=new Worker(new URL(new URL(`solver-phase-thread-DdC6BLd6.js`,import.meta.url).href,``+import.meta.url),{type:`module`}),{port1:t,port2:n}=new MessageChannel;return{post:e=>t.postMessage(e),observe(r,i){t.onmessage=({data:e})=>{e===`ready`&&r()},t.onmessageerror=i,e.onerror=e=>i(e.error??e.message),e.onmessageerror=i,e.postMessage(n,[n])},unref(){},close(){t.close(),e.terminate()}}}let{Worker:e}=await R(async()=>{let{Worker:e}=await import(`node:worker_threads`);return{Worker:e}},[],import.meta.url),t=new e(new URL(`./solver-phase-thread.js`,import.meta.url),{execArgv:[]});return{post:e=>t.postMessage(e),observe(e,n){t.on(`message`,t=>{t===`ready`&&e()}),t.on(`error`,n),t.on(`messageerror`,n),t.on(`exit`,n)},unref:()=>t.unref(),close:()=>void t.terminate()}}async function Ir(e,t){let n;try{await new Promise((r,i)=>{n=()=>i(t.reason),e.observe(r,i),t.addEventListener(`abort`,n,{once:!0}),t.aborted&&n()}),e.unref()}finally{t.removeEventListener(`abort`,n)}}var Lr=class{constructor(e,t){this.workers=e,this.solver=t,this.closed=!1,this.count=e.length+1,this.controlWords=Mr.status+e.length}init(e){let{subject:t}=this.solver;if(this.closed||this.binding)throw new W(`state`,`${t} worker pool is already bound or closed. Load a new ${t.toLowerCase()} solver.`);if(!kr(e.memory))throw this.close(),new W(`unsupported`,`${t} threads need shared world memory. Use worldMemory(true) or threads: 1.`);if(e.stackTops.length!==this.workers.length)throw this.close(),new W(`state`,`Give each ${t.toLowerCase()} worker its own stack top in the shared world arena.`);this.binding=e;try{let t=this.control();t.fill(0);for(let[t,n]of this.workers.entries())n.post({phaseExport:this.solver.phaseExport,module:e.module,memory:e.memory,control:e.control,job:e.job,stackTop:e.stackTops[t],part:t+1,parts:this.count});this.waitFor(t,Mr.ready,`did not initialize`)}catch(e){throw this.close(),e instanceof W?e:Nr(t,`did not initialize`,e)}}phase(e,t){let{subject:n,phase:r}=this.solver;if(this.closed||!this.binding)throw new W(`state`,`${n} workers are not available. Load a new solver with threads: 1 or working workers.`);try{let n=this.control();Atomics.store(n,Mr.done,0),Atomics.store(n,Mr.stage,e),Atomics.add(n,Mr.generation,1),Atomics.notify(n,Mr.generation);let i=t();if(this.waitFor(n,Mr.done,`did not finish a ${r} phase`),i!==0)return i;for(let e=0;e<this.workers.length;e++){let t=Atomics.load(n,Mr.status+e);if(t!==0)return t}return 0}catch(e){throw this.close(),e instanceof W?e:Nr(n,`trapped in a ${r} phase`,e)}}close(){if(!this.closed){this.closed=!0;for(let e of this.workers)e.close();this.binding=void 0}}control(){let{memory:e,control:t}=this.binding;return new Int32Array(e.buffer,t,this.controlWords)}waitFor(e,t,n){let r=performance.now()+jr;for(;;){let i=Atomics.load(e,t);if(Atomics.load(e,Mr.fault))throw Nr(this.solver.subject,`stopped during native work`);if(i===this.workers.length)return;let a=r-performance.now();if(a<=0)throw Nr(this.solver.subject,n);Atomics.wait(e,t,i,a)}}};async function Rr(e,t){let{signal:n,...r}=t,{subject:i}=r;if(n?.throwIfAborted(),!Number.isSafeInteger(e)||e<2)throw new W(`state`,`Give the ${i.toLowerCase()} worker pool a whole thread count of at least two.`);Pr(i);let a=AbortSignal.timeout(jr),o=n?AbortSignal.any([a,n]):a,s=[];try{for(let t=1;t<e;t++){o.throwIfAborted();let e=await Fr();s.push(e),await Ir(e,o)}return o.throwIfAborted(),new Lr(s,r)}catch(e){for(let e of s)e.close();throw n?.throwIfAborted(),Nr(i,`could not start`,e)}}var zr=.6931471805598903,Br=5497923018708371e-29,Vr=1.5707963267341256,Hr=6077100506303966e-26,Ur=22250738585072014e-324,Wr=new Float64Array(1),Gr=new Uint32Array(Wr.buffer);function Kr(e){return Gr[0]=0,Gr[1]=e+1023<<20,Wr[0]}var qr=e=>e<0?-Math.floor(-e):Math.floor(e);function G(e){if(e!==e)return e;if(e>709.782712893384)return 1/0;if(e<-745.1332191019411)return 0;let t=qr(e*1.4426950408889634+(e<0?-.5:.5)),n=e-t*zr-t*Br,r=1/20922789888e3;for(let e=15;e>=1;e--){let t=1,i=1;for(;i<e;)i++,t*=i;r=r*n+1/t}let i=r*n+1;return t>1023?i*Kr(t-1e3)*Kr(1e3):t<-1022?i*Kr(t+1e3)*Kr(-1e3):i*Kr(t)}function Jr(e){Wr[0]=e;let t=(Gr[1]>>>20&2047)-1023;Gr[1]=Gr[1]&1048575|1072693248;let n=Wr[0];return n>1.4142135623730951&&(n*=.5,t+=1),[t,n]}function Yr(e){let t=(e-1)/(e+1),n=t*t,r=1/27,i=25;for(;i>=3;)r=r*n+1/i,i-=2;return 2*t*(1+n*r)}function Xr(e){if(e!==e||e<0)return NaN;if(e===0)return-1/0;if(e===1/0)return e;let t=0;e<Ur&&(e*=Kr(54),t=-54);let[n,r]=Jr(e),i=n+t;return i*zr+(Yr(r)+i*Br)}function Zr(e){let t=qr(e*.6366197723675814+(e<0?-.5:.5)),n=e-t*Vr;return n-=t*Hr,n-=t*20222662487111665e-37,n-=t*84784276603689e-45,[t&3,n]}var Qr=new Float64Array(14),$r=new Float64Array(15);{let e=1;for(let t=0;t<14;t++)t>0&&(e*=2*t*(2*t+1)),Qr[t]=1/e;e=1;for(let t=0;t<15;t++)t>0&&(e*=(2*t-1)*(2*t)),$r[t]=1/e}function ei(e){let t=e*e,n=0;for(let e=13;e>=0;e--)n=n*t+(e%2==0?1:-1)*Qr[e];return e*n}function ti(e){let t=e*e,n=0;for(let e=14;e>=0;e--)n=n*t+(e%2==0?1:-1)*$r[e];return n}function ni(e){if(!(e<1048576&&e>-1048576))return NaN;let[t,n]=Zr(e);return t===0?ei(n):t===1?ti(n):t===2?-ei(n):-ti(n)}function ri(e){if(!(e<1048576&&e>-1048576))return NaN;let[t,n]=Zr(e);return t===0?ti(n):t===1?-ei(n):t===2?-ti(n):ei(n)}function ii(e,t){let n=e+t,r=n-e;return[n,e-(n-r)+(t-r)]}function ai(e,t){let n=134217729,r=n*e,i=r-(r-e),a=e-i,o=n*t,s=o-(o-t),c=t-s,l=e*t;return[l,i*s-l+i*c+a*s+a*c]}function oi(e){if(!(e>Ur))return[Xr(e),0];let[t,n]=Jr(e),[r,i]=ii(t*zr,Yr(n));return ii(r,i+t*Br)}function K(e,t){if(t===0)return 1;if(!(e>0)||!Number.isFinite(e)||!Number.isFinite(t))return G(t*Xr(e));let[n,r]=oi(e),[i,a]=ai(t,n),o=a+t*r,s=G(i);return s+s*(o+.5*o*o)}function si(e,t,n=0){return Math.sqrt(e*e+t*t+n*n)}var ci=Object.freeze([0,-9.81,0]);function li(e=ci){return Math.sqrt(e[0]*e[0]+e[1]*e[1]+e[2]*e[2])}function ui(e,t){return new W(e,`${t} See https://margoengine.com/errors#wave-spectrum`)}var di=6.283185307179586,fi=3.141592653589793,pi=.017453292519943295;11.48*pi,33.56*pi;function mi(e,t,n=li(ci),r=0){let i=di*e,a=i*i/n;if(r>0)return hi(i,t,n,r);if(!(t<1e6))return a;if(!(t>0))return 0;let o=i/K(n*t,.5),s=a>o?a:o;for(let e=0;e<60;e++){let e=s*t,r=_i(e),a=n*s*r-i*i,o=n*r+n*e*(1-r*r),c=s-a/o;if(!(c>0)){s/=2;continue}let l=c>s?c-s:s-c;if(s=c,l<=1e-15*s)break}return s}function hi(e,t,n,r){if(!(t>0))return 0;let i=e*e,a=!(t<1e6),o=i/n,s=K(i/r,1/3),c=o<s?o:s;for(let e=0;e<100;e++){let e=c*t,o=a?1:_i(e),s=n*c+r*c*c*c,l=s*o-i,u=(n+3*r*c*c)*o+(a?0:s*t*(1-o*o)),d=c-l/u;if(!(d>0)){c/=2;continue}let f=d>c?d-c:c-d;if(c=d,f<=1e-15*c)break}return c}function gi(e){if(e<.0625&&e>-.0625){let t=1;for(let n=10;n>=2;n--)t=1-e/n*t;return e*t}return 1-G(-e)}function _i(e){if(e>20)return 1;if(e<.03125&&e>-.03125){let t=gi(2*e);return t/(2-t)}let t=G(-2*e);return(1-t)/(1+t)}function vi(e){return e<.03125&&e>-.03125?.5*G(e)*gi(2*e):.5*(G(e)-G(-e))}function yi(e,t,n=li(ci)){return xi(`JONSWAP`,e,t,n,!1)}function bi(e,t,n=li(ci)){return xi(`TMA`,e,t,n,!0)}function xi(e,t,n,r,i){let{height:a,period:o,direction:s,peakedness:c=3.3,spread:l,blend:u=0}=t??{};if(!(a>=0&&o>0&&c>0&&u>=0&&u<=1&&[a,o,s,c,r].every(Number.isFinite)&&r>0))throw ui(`unsupported`,`${e} needs nonnegative height, positive period, peak enhancement and gravity, finite direction and a blend of 0 to 1; pass a resolved sea state in SI units.`);Ci(e,n);let d=n.depth;if(i&&!(d>0))throw ui(`unsupported`,`TMA needs a depth above 0 m (Infinity for deep water; got ${d}); set the spectrum's depth.`);let f=n.frequencies,p=1/o,m=new Float64Array(f.length);for(let e=0;e<f.length;e++){let t=f[e],n=t<=p?.07:.09,a=G(-((t-p)*(t-p))/(2*n*n*p*p)),o=r*r/(di*di*di*di)*K(t,-5)*G(-1.25*K(p/t,4))*K(c,a);m[e]=i&&d<1/0?o*Si(t,d,r):o}let h=new Float64Array(n.energy.length);return Ti(e,n,m,p,a,s,l,h,u),n.energy.set(h),n}function Si(e,t,n){let r=mi(e,t,n)*t,i=_i(r);return i*i/(1+2*r/vi(2*r))}function Ci(e,t){let{frequencies:n,directions:r,energy:i}=t??{};if(!(n?.length&&r?.length&&i?.length===n.length*r.length&&typeof i.set==`function`))throw ui(`unsupported`,`${e} needs a nonempty frequency and direction grid and an energy word per bin; pass a matching spectrum buffer.`);let a=0;for(let t of n){if(!(t>a&&Number.isFinite(t)))throw ui(`unsupported`,`The ${e} frequencies must increase from positive finite hertz; fix the frequency grid.`);a=t}if(!r.every(Number.isFinite))throw ui(`unsupported`,`${e} directions must be finite radians; fix the direction grid.`)}function wi(e,t){if(t===void 0||t===`cos2`||t===`donelan`)return;let n=t;if(!(typeof n==`object`&&n&&(`s`in n&&typeof n.s==`number`&&n.s>=0&&n.s<1/0&&(n.constant===void 0||typeof n.constant==`boolean`)||`n`in n&&typeof n.n==`number`&&n.n>0&&n.n<1/0||`poisson`in n&&typeof n.poisson==`number`&&n.poisson>=0&&n.poisson<1||`hasselmann`in n&&typeof n.hasselmann==`number`&&n.hasselmann>=.5&&n.hasselmann<=10)))throw ui(`unsupported`,`${e}'s spread is 'cos2', 'donelan', {s} (s 0 or more), {n} (n above 0), {poisson} (0 to below 1) or {hasselmann} (U / c_p 0.5 to 10); pass one of them.`)}function Ti(e,t,n,r,i,a,o,s,c=0){if(wi(e,o),!(c>=0&&c<=1))throw ui(`unsupported`,`${e}'s blend toward every direction is 0 to 1 (got ${c}); pass one in range.`);if(i===0)return;let{frequencies:l,directions:u}=t,d=l.length,f=u.length,p=di/f,m=new Float64Array(d*f),h=new Float64Array(f),g=0;for(let t=0;t<d;t++){let i=n[t],s=Oi(l,t);Ei(e,o,u,a,l[t]/r,h,c);for(let e=0;e<f;e++){let n=i*h[e];m[t*f+e]=n,g+=n*s*p}}let _=i*i/16/g;if(!(_>0&&Number.isFinite(_)))throw ui(`unsupported`,`The ${e} peak or energy is unresolved; use a representable height and a frequency grid around the peak.`);for(let t=0;t<m.length;t++)if(m[t]*=_,!Number.isFinite(m[t]))throw ui(`unsupported`,`${e} normalization exceeds the spectrum range; reduce the height or use a resolved grid.`);for(let e=0;e<m.length;e++)s[e]+=m[e]}function Ei(e,t,n,r,i,a,o=0){let s=n.length;if((t===void 0||t===`cos2`)&&o===0){for(let e=0;e<s;e++){let t=ri(n[e]-r);a[e]=t>0?2/fi*t*t:0}return}let c=0;for(let e=0;e<s;e++){let o=n[e]-r;o-=di*Math.round(o/di);let s;if(t===void 0||t===`cos2`){let e=ri(o);s=e>0?e*e:0}else if(t===Di){let e=ri(o);s=e*e}else if(t===`donelan`){let e=G(-2*(i>.56&&i<.95?2.61*K(i,1.3):i>=.95&&i<1.6?2.28*K(i,-1.3):i>=1.6?K(10,-.4+.8393*G(-.567*Xr(i*i))):1.24)*(o<0?-o:o));s=4*e/((1+e)*(1+e))}else if(`s`in t){let e=t.constant?t.s:t.s*(i<=1?K(i,5):K(i,-2.5));s=K((1+ri(o))/2,e)}else if(`hasselmann`in t){let e=i<1.05?6.97*K(i,4.06):9.77*K(i,-2.33-1.45*(t.hasselmann-1.17));s=K((1+ri(o))/2,e)}else if(`n`in t){let e=ri(o);s=e>0?K(e,t.n):0}else{let e=t.poisson;s=(1-e*e)/(1+e*e-2*e*ri(o))}a[e]=s,c+=s}if(!(c>0&&c<1/0))throw ui(`unsupported`,`${e}'s spread is narrower than the direction grid resolves; use more directions or a wider spread.`);let l=(1-o)/(di/s*c),u=o/di;for(let e=0;e<s;e++)a[e]=a[e]*l+u}var Di={n:2};function Oi(e,t){let n=e.length;if(n===1)return e[0];let r=t>0?(e[t]+e[t-1])/2:e[0]-(e[1]-e[0])/2;return(t<n-1?(e[t]+e[t+1])/2:e[n-1]+(e[n-1]-e[n-2])/2)-r}function ki(e){let{frequencies:t,directions:n,energy:r}=e,i=n.length,a=di/i,o=0;for(let e=0;e<t.length;e++){let n=Oi(t,e);for(let t=0;t<i;t++)o+=r[e*i+t]*n*a}return 4*K(o>0?o:0,.5)}function Ai(e){let{frequencies:t,directions:n,energy:r}=e,i=n.length,a=0,o=t[0];for(let e=0;e<t.length;e++){let n=0;for(let t=0;t<i;t++)n+=r[e*i+t];n>a&&(a=n,o=t[e])}return o}var ji=class{constructor(){this.vertices=[],this.colors=[]}segment(e,t,n){this.vertices.push(e[0],e[1],e[2],t[0],t[1],t[2]),this.colors.push(...n,...n)}arrow(e,t,n){let r=si(t[0],t[1],t[2]);if(!(r>1e-6))return;let i=[e[0]+t[0],e[1]+t[1],e[2]+t[2]],a=[t[0]/r,t[1]/r,t[2]/r],o=Math.abs(a[1])<.9?Mi([a[2],0,-a[0]]):Mi([0,-a[2],a[1]]),s=Math.min(.15,.2*r);this.segment(e,i,n);for(let e of[1,-1])this.segment(i,[i[0]-s*a[0]+e*.5*s*o[0],i[1]-s*a[1]+e*.5*s*o[1],i[2]-s*a[2]+e*.5*s*o[2]],n)}cross(e,t,n){for(let r=0;r<3;r++){let i=[e[0],e[1],e[2]],a=[e[0],e[1],e[2]];i[r]-=t,a[r]+=t,this.segment(i,a,n)}}lines(){return{vertices:Float32Array.from(this.vertices),colors:Float32Array.from(this.colors)}}};function Mi(e){let t=si(e[0],e[1],e[2]);return[e[0]/t,e[1]/t,e[2]/t]}Float64Array.BYTES_PER_ELEMENT,Float64Array.BYTES_PER_ELEMENT,Float64Array.BYTES_PER_ELEMENT;var Ni=3528531795,Pi=3449720151;function Fi(e,t){let n=e&65535,r=e>>>16,i=t&65535,a=t>>>16,o=n*i,s=r*i,c=n*a,l=(o>>>16)+(s&65535)+(c&65535);return r*a+(s>>>16)+(c>>>16)+(l>>>16)>>>0}function Ii(e,t,n,r,i,a,o=new Uint32Array(4)){let s=e>>>0,c=t>>>0,l=n>>>0,u=r>>>0,d=i>>>0,f=a>>>0;for(let e=0;e<10;e++){let e=Fi(Ni,s),t=Math.imul(Ni,s)>>>0,n=Fi(Pi,l),r=Math.imul(Pi,l)>>>0;s=(n^c^d)>>>0,c=r,l=(e^u^f)>>>0,u=t,d=d+2654435769>>>0,f=f+3144134277>>>0}return o[0]=s,o[1]=c,o[2]=l,o[3]=u,o}new TextEncoder;var Li=65536,Ri=16,zi=96,Bi=128,Vi=4,Hi=4096,Ui=(e,t,n)=>Object.assign(new W(e,`Invalid sea. ${t} See https://margoengine.com/errors#physics-sea`),{cause:n});async function Wi(e,t){let n=e?new URL(new URL(`sea-surface-kernel-shared-DznMIezG.wasm`,import.meta.url).href,``+import.meta.url):new URL(new URL(`sea-surface-kernel-D6Cg1z6E.wasm`,import.meta.url).href,``+import.meta.url);try{if(n.protocol===`file:`){n.search=``;let{readFile:e}=await R(async()=>{let{readFile:e}=await import(`node:fs/promises`);return{readFile:e}},[],import.meta.url);return await WebAssembly.compile(await e(n,{signal:t}))}let e=await fetch(n,{signal:t});if(!e.ok)throw Ui(`failed`,`The native sea asset returned HTTP ${e.status}; serve the shipped Wasm file.`);return await WebAssembly.compile(await e.arrayBuffer())}catch(e){throw t?.throwIfAborted(),e instanceof W?e:Ui(`failed`,"Load the native sea asset in a Wasm SIMD runtime, or use `new SpectralSea`.",e)}}async function Gi({threads:e=1,signal:t}={}){if(t?.throwIfAborted(),e!==1&&e!==2&&e!==4)throw Ui(`unsupported`,`A native sea runs on 1, 2 or 4 participants (got ${e}); pass one of them.`);let n=e>1,r=await Wi(n,t);t?.throwIfAborted();let i=(e+1)*Li,a=i+3*Hi*8,o=a+20*Hi*8,s,c;try{s=new WebAssembly.Memory({initial:Math.ceil(o/Li),maximum:Dr,shared:n}),c=new WebAssembly.Instance(r,{env:{memory:s}}).exports}catch(e){throw Ui(`failed`,`Run native sea helpers in Node or an isolated browser worker, or choose threads: 1.`,e)}let{__stack_pointer:l,sea_surface_thread_phase:u}=c;if(!(l instanceof WebAssembly.Global)||typeof u!=`function`)throw Ui(`failed`,`Serve the matching native sea assets with their point evaluation export.`);l.value=2*Li;let d,f=!1;function p(){f||(f=!0,t?.removeEventListener(`abort`,p),d?.close())}try{n&&(d=await Rr(e,{subject:`Sea surface`,phaseExport:`sea_surface_thread_phase`,phase:`surface sums`,signal:t}),d.init({memory:s,module:r,job:Ri,control:zi,stackTops:Array.from({length:e-1},(e,t)=>(t+3)*Li)})),t?.addEventListener(`abort`,p,{once:!0}),t?.throwIfAborted()}catch(e){throw p(),t?.throwIfAborted(),Ui(`failed`,`Start native sea helpers in Node or an isolated browser worker, or choose threads: 1.`,e)}let m,h=new Float64Array,g=new Uint32Array,_=h,v=h,y=()=>{m!==s.buffer&&(m=s.buffer,h=new Float64Array(m),g=new Uint32Array(m),_=new Float64Array(m,i,3*Hi),v=new Float64Array(m,a,20*Hi))},b=new Float64Array(Vi*e),x=o,S=o,C=!1,w=(t,n,r,i)=>o+8*(8*t+3*n*(n+1)+(r>0?6+r:0)+(i===1?1+t:i>1?8+3*i+3*t+3*i*t:0)+(2*n+(r>0||i>1?4*t:0)+(i===1?t:i>1?7*t:0))*e),T={reserve(e,t,n=0,r=0){let i=w(e,t,n,r),a=Math.ceil(i/Li),o=s.buffer.byteLength/Li;if(!(a<=o)){if(a>65536)throw Ui(`unsupported`,`A native sea this large does not fit Wasm memory; pass fewer waves, or order 1.`);try{s.grow(a-o)}catch(e){throw Ui(`unsupported`,`The native sea could not grow its memory; pass fewer waves, or order 1.`,e)}}},stage(e){let{count:t,bound:n,across:r,doppler:s,varying:c}=e,l=r?r.nx*r.nz:0;T.reserve(t,n,l*t,s?1:c?c[1]:0),y();let u=[e.amp,e.kx,e.kz,e.k,e.omega,e.phase,e.coth,e.lift];for(let[e,n]of u.entries())h.set(n.subarray(0,t),o/8+e*t);x=o+64*t;let d=n*(n+1)/2;h.set(e.pairs.subarray(0,6*d),x/8);let f=x+48*d;S=f,r&&(h.set([r.nx,r.nz,r.x0,r.z0,r.dx,r.dz],f/8),h.set(r.ratios.subarray(0,l*t),f/8+6),S=f+8*(6+l*t));let p=s||c?S:0;s?(h[p/8]=1,h.set(s.subarray(0,t),p/8+1),S=p+8*(1+t)):c&&(h.set(c,p/8),S=p+8*c.length);let m=Ri/8;h[m]=0,h[3]=e.chop,h[4]=e.depth,g.set([o,x,i,a,S,Bi,t,n,0,0,r?f:0,p],10),C=!0},points:()=>(y(),_),out:()=>(y(),v),run(t,n,r,i,a=!1){if(f)throw Ui(`state`,`This native sea was disposed; load a new one with SpectralSea.load.`);if(!C||!(n>=1&&n<=4096))throw Ui(`state`,`Stage the sea and its points first.`);y(),h[Ri/8]=r,g[18]=n,g[19]=t;let o=i&&d?e:1,s=Bi/8;h.fill(0,s,s+Vi*o);let c;try{let e=()=>u(Ri,0,0,o);c=o>1?d.phase(0,e):e()}catch(e){throw Ui(`failed`,`Use matching native sea workers and Wasm, or choose threads: 1.`,e)}if(c!==0)throw Ui(`failed`,`Use the matching native sea Wasm and staging layout.`);a||b.fill(0);for(let e=0;e<Vi*o;e++)b[e]+=h[s+e]},workCounts(){let t=Array.from({length:e},(e,t)=>({points:b[t*Vi],waves:b[t*Vi+1],pairs:b[t*Vi+2],lanes:b[t*Vi+3]})),n=e=>t.reduce((t,n)=>t+n[e],0);return{threads:e,points:n(`points`),waves:n(`waves`),pairs:n(`pairs`),lanes:n(`lanes`),workers:t}},[Symbol.dispose]:p};return T}var Ki=6.283185307179586,qi=e=>e-Ki*Math.floor(e/Ki),Ji=1e9,Yi=1e10,Xi=24,Zi=.001,Qi=387586,$i=2.5,ea=2048,ta=40,na=e=>e<20?gi(2*e)/(1+G(-2*e)):1,ra=e=>{let t=G(-2*e),n=gi(2*e);return 4*t/(n*n)},ia=[.4,.9,1,1],aa=[.15,.3,.9,1],oa=[1,.6,.15,1],sa=4194304,ca=50,la=1024,ua=4194304,da=16,fa=50;function pa(e){let{frequencies:t,directions:n,energy:r}=e,i=t?.length??0,a=n?.length??0;if(!(i>=1&&a>=1&&r?.length===i*a))throw q(`A wave spectrum holds frequencies x directions energies (got ${i} x ${a} and ${r?.length}); pass the wave solver's sample.`);for(let e=0;e<i;e++)if(!(Number.isFinite(t[e])&&t[e]>0&&(e===0||t[e]>t[e-1])))throw q(`A spectrum's frequencies are finite, above 0 and increasing (frequency ${e} is ${t[e]} Hz); pass the wave solver's grid.`);for(let e=0;e<a;e++)if(!Number.isFinite(n[e]))throw q(`A spectrum's directions are finite radians (direction ${e} is ${n[e]}).`);for(let e=0;e<i*a;e++)if(!(Number.isFinite(r[e])&&r[e]>=0))throw q(`A spectrum's energies are finite and at least 0 (energy ${e} is ${r[e]} m^2/Hz/rad); pass the wave solver's sample.`);for(let e=0;e<i;e++){let n=i>1?Oi(t,e):t[e];for(let t=0;t<a;t++)if(!Number.isFinite(2*r[e*a+t]*n*(Ki/a)))throw q(`A spectrum's energy ${e*a+t} (${r[e*a+t]} m^2/Hz/rad) gives a wave of no finite height; pass the wave solver's sample.`)}if(!(e.depth>=0))throw q(`A spectrum's depth is at least 0 m, Infinity for deep water (got ${e.depth}).`);if(e.depth>0&&!(Number.isFinite(e.density)&&e.density>0))throw q(`Water has a finite density above 0 (got ${e.density} kg/m^3); pass about 1025 for sea water.`)}var q=e=>new W(`state`,`Invalid sea. ${e} See https://margoengine.com/errors#physics-sea`),ma=e=>typeof e.sample==`function`;function ha(e,t,n,r){if(!(Math.abs(e)<=Ji&&Math.abs(t)<=Ji&&Math.abs(n)<=Ji&&Math.abs(r)<=Yi))throw q(`A sea answers at finite places within ${Ji} m of its cell and times within ${Yi} s (got x ${e}, y ${t}, z ${n}, t ${r}); move the cell (a floating origin) or the clock's origin for more.`)}function ga(e){if(e===void 0)return;if(!e||typeof e!=`object`)throw q(`A sea look is an object {steepness, swell}; pass one, or undefined for none.`);let{steepness:t=1,swell:n}=e;if(!(t>=0&&Number.isFinite(t)))throw q(`A look's steepness is a finite factor of 0 or more (got ${t}); 1 keeps the spectrum's.`);if(n===void 0)return Object.freeze({steepness:t});if(!n||typeof n!=`object`)throw q(`A look's swell is an object {share, period, direction}; pass one or leave it out.`);let{share:r,period:i,direction:a,spread:o=25,peakedness:s=3.3}=n;if(!(r>=0&&r<=1))throw q(`A swell's share of the sea's energy is 0 to 1 (got ${r}); pass a fraction such as 0.3.`);if(!(i>0&&Number.isFinite(i)))throw q(`A swell's period is finite seconds above 0 (got ${i}); pass one such as 14.`);if(!Number.isFinite(a))throw q(`A swell's direction is finite radians (got ${a}); pass the way it travels.`);if(!(o>=1&&o<=100))throw q(`A swell's spread exponent is 1 to 100 (got ${o}); 25 is a swell after a short decay.`);if(!(s>0&&Number.isFinite(s)))throw q(`A swell's peak enhancement is finite and above 0 (got ${s}); 3.3 is JONSWAP's.`);return Object.freeze({steepness:t,swell:Object.freeze({share:r,period:i,direction:a,spread:o,peakedness:s})})}var _a=class e{constructor(e){this.amp=new Float64Array,this.kx=new Float64Array,this.kz=new Float64Array,this.k=new Float64Array,this.omega=new Float64Array,this.phase=new Float64Array,this.basePhase=new Float64Array,this.rideBlock=new Float64Array,this.kx0=new Float64Array,this.kz0=new Float64Array,this.capillarity=0,this.lift=new Float64Array,this.coth=new Float64Array,this.count=0,this.lots=new Float64Array,this.ranks=new Int32Array,this.depth=1/0,this.waterDensity=0,this.flow={velocity:[0,0,0],density:0,temperature:0},this.looked=new Float64Array,this.bound=0,this.pairs=new Float64Array,this.cosAt=new Float64Array,this.sinAt=new Float64Array,this.second=[0,0,0],this.flow2=[0,0,0,0],this.orbital=[0,0,0],this.bernoulli=0,this.bernoulliTerms=new Float64Array,this.ratios=new Float64Array,this.bins=new Int32Array,this.nodeEnergies=new Float64Array,this.amps=new Float64Array,this.shares=new Float64Array,this.gradX=new Float64Array,this.gradZ=new Float64Array,this.ran=!1,this.sums=new Float64Array(20),this.many={height:0,normal:[0,1,0],velocity:[0,0,0],current:[0,0,0],depth:0,density:0},this.latest=0,this.lx=0,this.lz=0,this.local={height:0,slope:[0,0],velocity:[0,0,0]};let{waves:t,at:n=[0,0],seed:r=1,current:i,gravity:a=li(ci),temperature:o=288.15,surfaceTension:s=0,patches:c=[],look:l,order:u=1,choppiness:d=0,across:f,ride:p=!1,fold:m=!1}=e??{};if(typeof m!=`boolean`)throw q(`A sea's fold is true or false (got ${m}); pass a boolean.`);if(m&&u===2)throw q(`An order-2 sea's bound waves move no surface particle sideways, so it has no fold to answer; pass order 1 with fold.`);if(this.folds=m,typeof p!=`boolean`&&!(typeof p==`object`&&p))throw q(`A sea's ride is true, false or a SeaRide (got ${p}); pass a boolean or {stations}.`);if(p!==!1&&i===void 0)throw q("A sea rides the current it is given; pass `current` (a flow field of water), or leave out `ride`.");if(typeof p==`object`){let{direction:e=[1,0],stations:t}=p,n=Math.hypot(e?.[0],e?.[1]);if(!(n>0&&n<1/0))throw q(`A varying current runs along a finite direction [x, z] of length above 0; pass one, such as [1, 0].`);let r=t?.length;if(!(Number.isInteger(r)&&r>=2&&r<=la))throw q(`A varying current is read at 2 to ${la} stations (got ${r}); pass \`stations\`, m along its direction.`);let i=Float64Array.from(t);for(let e=0;e<r;e++)if(!(Math.abs(i[e])<=Ji&&(e===0||i[e]>i[e-1])))throw q(`A varying current's stations are finite, within ${Ji} m and increasing (station ${e} is ${i[e]}); pass them in order.`);if(u===2)throw q(`An order-2 sea cannot ride a varying current (its bound waves need one wavenumber a wave); pass order 1, or ride: true.`);this.varying={nx:e[0]/n,nz:e[1]/n,stations:i}}if(this.rides=p===!0,!(d>=0&&d<=1))throw q(`A sea's choppiness is 0 to 1 (got ${d}); 1 is linear theory's own surface particles.`);if(d>0&&u===2)throw q(`An order-2 sea holds its bound waves, which choppiness approximates; pass choppiness 0 with order 2, or order 1.`);if(this.chop=d,u!==1&&u!==2)throw q(`A sea's order is 1 (linear waves) or 2 (with their bound waves) (got ${u}); pass one.`);if(this.waveOrder=u,!t||typeof t!=`object`)throw q("A sea needs its waves: pass a WaveSpectrumField or a spectrum as `waves`.");if(!(a>0&&Number.isFinite(a)))throw q(`Gravity is a finite number above 0 (got ${a}); pass m/s^2 such as 9.81, or leave it out for the world's gravity.`);if(!Number.isInteger(r)||r<0||r>4294967295)throw q(`A sea's seed is a whole number from 0 to 2^32 - 1 (got ${r}); pass an integer seed in that range.`);if(!(Number.isFinite(n?.[0])&&Number.isFinite(n?.[1])))throw q("A sea reads its spectrum at a finite [x, z]; pass `at`.");if(!(o>0&&Number.isFinite(o)))throw q(`A water temperature is finite kelvin above 0 (got ${o}); pass kelvin such as 288.15 (15 C).`);if(!(s===0||s>=.01&&s<=.1))throw q(`A surface tension is 0 (gravity waves alone) or 0.01 to 0.1 N/m (got ${s}); sea water is 0.0735.`);if(i!==void 0&&(typeof i.sample!=`function`||i.medium!==`water`))throw q(`A current is a flow field of water (medium "water"); pass one, or none.`);if(f!==void 0){if(!ma(t))throw q("A sea reads its spectrum across a grid from a wave field; pass a WaveSpectrumField as `waves`, or leave out `across`.");let{min:e,max:n,nodes:r=[9,9]}=f??{},[i,a]=r??[];if(!(Number.isInteger(i)&&Number.isInteger(a)&&i>=2&&i<=65&&a>=2&&a<=65))throw q(`A sea's grid has 2 to 65 whole nodes along x and along z (got ${i} x ${a}); pass nodes such as [9, 9].`);let o=e=>Math.abs(e)<=Ji;if(!(o(e?.[0])&&o(e?.[1])&&o(n?.[0])&&o(n?.[1])))throw q(`A sea's grid has a finite min and max [x, z] within ${Ji} m of the cell; pass them in m.`);let s=(n[0]-e[0])/(i-1),c=(n[1]-e[1])/(a-1);if(!(s>=.001&&c>=.001))throw q(`A sea's grid runs from min to a max above it on both axes, its nodes at least 1 mm apart (got ${s} by ${c} m); pass a larger max or fewer nodes.`);this.grid={x0:e[0],z0:e[1],dx:s,dz:c,nx:i,nz:a}}if(this.waves=t,this.at=[n[0],n[1]],this.seed=r,this.current=i,this.g=a,this.temperature=o,this.tension=s,!Array.isArray(c)||c.some(e=>typeof e?.sample!=`function`))throw q(`A sea's patches are surfaces with sample(x, z); pass WakeSolvers or none.`);this.patches=c,this.seaLook=ga(l),this.cell=ma(t)?t.cell:[0,0,0];let h=this;this.water={medium:`water`,cell:this.cell,sample:(e,t,n,r,i)=>h.below(e,t,n,r,i)},this.refresh()}get waveCount(){return this.count}get stillDepth(){return this.depth}get density(){return this.waterDensity}static async load(t,n={}){n.signal?.throwIfAborted();let r=new e(t),i=await Gi(n);try{i.stage(r.kernelState())}catch(e){throw i[Symbol.dispose](),e}return r.native=i,r}readNativeWork(){return this.native&&this.ran?this.native.workCounts():void 0}[Symbol.dispose](){this.native?.[Symbol.dispose]()}sampleMany(e,t,n){if(!(e instanceof Float64Array&&e.length%2==0))throw q(`sampleMany reads a Float64Array of x, z pairs; pass one.`);let r=e.length/2,i=this.folds?10:7,a=n??new Float64Array(i*r);if(!(a instanceof Float64Array&&a.length>=i*r))throw q(`sampleMany writes ${i*r} numbers (${r} places); pass a Float64Array that long.`);ha(0,0,0,t);for(let n=0;n<r;n++)ha(e[2*n],0,e[2*n+1],t);if(r===0)return a;this.latest=t;let o=this.many,s=this.native;for(let n=0;n<r;n+=Hi){let c=Math.min(Hi,r-n);if(s){let r=s.points();for(let t=0;t<c;t++)r[3*t]=e[2*(n+t)],r[3*t+1]=e[2*(n+t)+1],r[3*t+2]=0;s.run(0,c,t,!0,n>0),this.ran=!0}for(let r=0;r<c;r++){let c=e[2*(n+r)],l=e[2*(n+r)+1];s?this.finish(c,l,t,s.out(),20*r,o):(this.surfaceSums(c,l,t,this.sums),this.finish(c,l,t,this.sums,0,o));let u=i*(n+r);a[u]=o.height,a[u+1]=o.normal[0],a[u+2]=o.normal[1],a[u+3]=o.normal[2],a[u+4]=o.velocity[0],a[u+5]=o.velocity[1],a[u+6]=o.velocity[2],this.folds&&(a[u+7]=o.jacobian,a[u+8]=o.foldDirection[0],a[u+9]=o.foldDirection[1])}}return a}kernelState(){return{amp:this.amp,kx:this.varying?this.kx0:this.kx,kz:this.varying?this.kz0:this.kz,k:this.k,omega:this.omega,phase:this.basePhase,doppler:this.doppler,varying:this.varying?this.rideBlock:void 0,coth:this.coth,lift:this.lift,count:this.count,pairs:this.pairs,bound:this.bound,depth:this.depth,chop:this.chop,across:this.grid?{...this.grid,ratios:this.ratios}:void 0}}one(e,t,n,r,i){let a=this.native,o=a.points();return o[0]=t,o[1]=n,o[2]=r,a.run(e,1,i,!1),this.ran=!0,a.out()}elevation(e,t,n){ha(e,0,t,n),this.latest=n;let r=0;if(this.native){let i=this.one(1,e,t,0,n);r=i[2]+i[11]}else{this.localize(e,t,n),this.label(e,t,n);let i=this.lx,a=this.lz;for(let e=0;e<this.count;e++)r+=this.amps[e]*ri(qi(this.kx[e]*i+this.kz[e]*a-this.omega[e]*n+this.phase[e]));r+=this.boundHeight(e,t,n,!1)}for(let n of this.patches)r+=n.sample(e,t,this.local).height;return r}boundHeight(e,t,n,r){return this.bound===0?(this.second[0]=this.second[1]=this.second[2]=0,0):(this.boundPhases(e,t,n),this.boundAt(r),this.second[0])}boundPhases(e,t,n){for(let r=0;r<this.bound;r++){let i=qi(this.kx[r]*e+this.kz[r]*t-this.omega[r]*n+this.phase[r]);this.cosAt[r]=ri(i),this.sinAt[r]=ni(i),this.grid&&(this.cosAt[r]*=this.shares[r],this.sinAt[r]*=this.shares[r])}}pressure(e,t,n,r){if(ha(e,t,n,r),this.latest=r,!(this.waterDensity>0))return 0;let i=!(this.depth<1/0),a=t<0?i||t>-this.depth?t:-this.depth:0,o=0,s=0,c=0,l=0;if(this.localize(e,n,r),this.native){let i=this.one(2,e,n,t,r);s=i[2],o=i[3],c=i[11],this.bound>0&&(l=this.secondPressure(t,i[14],i[15],i[16],i[17],i[18]))}else{this.label(e,n,r);let u=this.lx,d=this.lz,f=this.bound>0,p=0,m=0,h=0,g=0;for(let e=0;e<this.count;e++){let t=this.k[e],n=qi(this.kx[e]*u+this.kz[e]*d-this.omega[e]*r+this.phase[e]),c=ri(n);s+=this.amps[e]*c;let l=i?G(t*a):(G(t*a)+G(-t*(a+2*this.depth)))/(1+G(-2*t*this.depth));o+=this.amps[e]*this.lift[e]*l*c,f&&e<this.bound&&(this.orbit(e,c,ni(n),a),p+=this.orbital[0],m+=this.orbital[1],h+=this.orbital[2],g+=this.amps[e]*this.lift[e]*t/this.coth[e]*c)}c=this.boundHeight(e,n,r,!1),f&&(this.boundFlow(a),l=this.secondPressure(t,this.flow2[3],p,m,h,g))}let u=0;for(let t of this.patches)u+=t.sample(e,n,this.local).height;if(t>=s+c+u)return 0;let d=this.waterDensity*this.g*(o+u-t);return this.bound>0?d+this.waterDensity*l:d}secondPressure(e,t,n,r,i,a){return t-.5*(n*n+r*r+i*i)+this.bernoulliHere()+(e>0?this.g*e*a:0)}orbit(e,t,n,r){let i=this.amps[e],a=this.k[e],o=this.omega[e],s=G(a*r),c=s,l=s;if(this.depth<1/0){let e=G(-a*(r+2*this.depth)),t=gi(2*a*this.depth);c=(s+e)/t,l=s*gi(2*a*(r+this.depth))/t}let u=i*o*c*t/a;this.orbital[0]=u*this.kx[e],this.orbital[1]=u*this.kz[e],this.orbital[2]=i*o*l*n}waveComponents(e,t,n=this.at){let r=this.count;if(!(t instanceof Float32Array&&t.length>=4*r))throw q(`waveComponents writes ${4*r} numbers (${r} waves); pass a Float32Array that long.`);if(!(Math.abs(e)<=Yi))throw q(`waveComponents takes a finite time within ${Yi} s (got ${e}); pass seconds.`);if(!(Math.abs(n?.[0])<=Ji&&Math.abs(n?.[1])<=Ji))throw q(`waveComponents draws the sea at a finite [x, z] within ${Ji} m of the cell; pass one.`);this.localize(n[0],n[1],e);for(let n=0;n<r;n++){let r=this.phase[n]-this.omega[n]*e;t[4*n]=this.kx[n],t[4*n+1]=this.kz[n],t[4*n+2]=this.amps[n],t[4*n+3]=r-Ki*Math.floor(r/Ki)}let i=Math.floor(t.length/4)-r;if(this.bound===0||i<=0)return r;let{entries:a,rows:o}=this.drawnBound(i),s=this.bound*(this.bound+1)/2;for(let n=0;n<a.length;n++){let i=a[n],c=o[2*n],l=o[2*n+1],u=i<s?1:-1,d=this.grid?this.pairs[i]*this.shares[c]*this.shares[l]:this.pairs[i],f=this.phase[c]+u*this.phase[l]-(this.omega[c]+u*this.omega[l])*e+(d<0?Math.PI:0),p=4*(r+n);t[p]=this.kx[c]+u*this.kx[l],t[p+1]=this.kz[c]+u*this.kz[l],t[p+2]=Math.abs(d),t[p+3]=f-Ki*Math.floor(f/Ki)}return r+a.length}drawnBound(e){if(this.drawn?.room===e)return this.drawn;let t=this.bound,n=t*(t+1)/2,r=this.pairs,i=new Int32Array(Math.min(e,2*n)),a=(e,t)=>{let n=Math.abs(r[e]),i=Math.abs(r[t]);return n<i||n===i&&e>t},o=0,s=e=>{for(;;){let t=2*e+1,n=t+1,r=e;if(t<o&&a(i[t],i[r])&&(r=t),n<o&&a(i[n],i[r])&&(r=n),r===e)return;let s=i[e];i[e]=i[r],i[r]=s,e=r}};for(let e=0;e<2*n;e++)if(r[e]!==0){if(o<i.length){let t=o++;for(i[t]=e;t>0;){let e=t-1>>1;if(!a(i[t],i[e]))break;let n=i[t];i[t]=i[e],i[e]=n,t=e}}else a(i[0],e)&&(i[0]=e,s(0))}let c=Array.from(i.subarray(0,o)).sort((e,t)=>a(e,t)?1:a(t,e)?-1:0),l=new Int32Array(2*o),u=e=>e*t-e*(e-1)/2;return c.forEach((e,r)=>{let i=e<n?e:e-n,a=0,o=t-1;for(;a<o;){let e=a+o+1>>1;u(e)<=i?a=e:o=e-1}l[2*r]=a,l[2*r+1]=a+i-u(a)}),this.drawn={room:e,entries:Int32Array.from(c),rows:l},this.drawn}get choppiness(){return this.chop}label(e,t,n){let r=e,i=t,a=this.chop,o=1e-9+4e-16*(Math.abs(e)+Math.abs(t));for(let s=0;a>0&&s<Xi;s++){let s=0,c=0,l=0,u=0,d=0;for(let e=0;e<this.count;e++){let t=this.kx[e],a=this.kz[e],o=this.k[e],f=qi(t*r+a*i-this.omega[e]*n+this.phase[e]),p=this.amps[e]*this.coth[e]/o,m=ni(f),h=ri(f);s-=p*t*m,c-=p*a*m,l-=p*t*t*h,u-=p*t*a*h,d-=p*a*a*h}let f=r+a*s-e,p=i+a*c-t;if(f*f+p*p<=o*o)break;let m=1+a*l,h=a*u,g=1+a*d,_=m*g-h*h;_>.1?(r-=(g*f-h*p)/_,i-=(m*p-h*f)/_):(r-=.5*f,i-=.5*p)}this.lx=r,this.lz=i}get order(){return this.waveOrder}get boundCount(){return this.bound}get look(){return this.seaLook}setLook(e){let t=this.seaLook,n=ga(e);this.seaLook=n;try{this.refresh()}catch(e){throw this.seaLook=t,e}return this}shape(e){let t=this.seaLook;if(!t)return e.energy;let{frequencies:n,directions:r,energy:i}=e,a=n.length,o=r.length,s=t.steepness??1,c=t.swell,l=c?c.share:0,u=ki(e);if(c&&!(1/c.period>=n[0]&&1/c.period<=n[a-1]))throw q(`A swell's period lies within the spectrum's grid, ${1/n[a-1]} to ${1/n[0]} s (got ${c.period} s); pass one in it.`);let d=1/0;if(u>0&&s*Math.sqrt(1-l)>1&&(d=Math.min(d,this.steepest(1/Ai(e),e.depth)/(u*Math.sqrt(1-l)))),c&&u>0&&l>0&&(d=Math.min(d,this.steepest(c.period,e.depth)/(u*Math.sqrt(l)))),s>d)throw q(`A look's steepness ${s} makes ${c&&l>0?`the sea or its swell`:`the sea`} steeper than a real sea breaks at (DNV-RP-C205); pass ${Math.floor(d*1e3)/1e3} or less.`);let f=this.looked.length===i.length?this.looked:this.looked=new Float64Array(i.length),p=s*s*(1-l);for(let e=0;e<i.length;e++)f[e]=p*i[e];let m=s*u*Math.sqrt(l);if(!c||!(m>0))return f;let h=yi({height:m,period:c.period,direction:c.direction,peakedness:c.peakedness},{...e,energy:new Float64Array(i.length)},this.g).energy,g=new Float64Array(o),_=c.spread??25,v=0;for(let e=0;e<o;e++)v+=g[e]=K((1+ri(r[e]-c.direction))/2,_);for(let e=0;e<a;e++){let t=0;for(let n=0;n<o;n++)t+=h[e*o+n];for(let n=0;n<o;n++)f[e*o+n]+=t*g[n]/v}return f}steepest(e,t){let n=e<=8?1/15:e>=15?1/25:1/15+(e-8)/7*(1/25-1/15),r=mi(1/e,t,this.g,0),i=t<1/0?r*t:1/0;return n*(i<20?(1-G(-2*i))/(1+G(-2*i)):1)*Ki/r}boundCut(e,t){let{frequencies:n,directions:r}=e,i=n.length,a=r.length,o=Ki/a,s=0,c=0,l=0;for(let e=0;e<i;e++){let r=0;for(let n=0;n<a;n++)r+=t[e*a+n];l+=r*(i>1?Oi(n,e):n[e])*o,r>s&&(s=r,c=n[e])}if(!(c>0)||!(e.depth>=Zi))return[0,0];let u=$i*c,d=0;for(let e=0;e<i&&n[e]<=u;e++)for(let n=0;n<a;n++)t[e*a+n]>0&&d++;if(d>ea)throw q(`An order-2 sea pairs its waves up to ${$i} times its peak frequency, at most ${ea} of them (got ${d}); pass a coarser grid there, or order 1.`);if(e.depth<1/0){let t=Ki/mi(c,e.depth,this.g,0),n=4*Math.sqrt(l)*t*t/(e.depth*e.depth*e.depth);if(!(n<ta))throw q(`An order-2 sea holds where Stokes theory does, an Ursell number Hs Lp^2 / D^3 under ${ta} (got ${n}); this water is too shallow for its waves, pass order 1.`)}return[u,d]}pairKernels(){let e=this.bound,t=e*(e+1)/2;this.pairs.length!==6*t&&(this.pairs=new Float64Array(6*t)),this.cosAt.length!==e&&(this.cosAt=new Float64Array(e),this.sinAt=new Float64Array(e));let n=0;for(let r=0;r<e;r++)for(let i=r;i<e;i++,n++){let e=this.amp[r]*this.amp[i];r===i?(this.pairs[n]=.5*e*this.kernel(r,i,1),this.pairs[t+n]=0,this.potential(r,i,1,.5*e,n,t),this.pairs[3*t+n]=this.pairs[5*t+n]=0):(this.pairs[n]=e*this.kernel(r,i,1),this.pairs[t+n]=e*this.kernel(r,i,-1),this.potential(r,i,1,e,n,t),this.potential(r,i,-1,e,t+n,t))}this.drawn=void 0;let r=0;if(this.bernoulliTerms.length!==e&&(this.bernoulliTerms=new Float64Array(e)),this.bernoulliTerms.fill(0),this.depth<1/0)for(let t=0;t<e;t++){let e=this.amp[t]*this.omega[t];r+=this.bernoulliTerms[t]=.25*e*e*ra(this.k[t]*this.depth)}this.bernoulli=r}potential(e,t,n,r,i,a){let o=this.g,s=this.depth,c=!(s<1/0),l=this.omega[e],u=this.omega[t],d=this.k[e],f=this.k[t],p=this.kx[e]+n*this.kx[t],m=this.kz[e]+n*this.kz[t],h=Math.sqrt(p*p+m*m),g=l+n*u,_=c?1:na(d*s),v=c?1:na(f*s),y=c?0:o*d*d*_*_*ra(d*s),b=c?0:o*f*f*v*v*ra(f*s),x=o/l,S=o/u,C=this.kx[e]*this.kx[t]+this.kz[e]*this.kz[t],w=-g*x*S*(C-n*d*f*_*v)-n*(S*b+n*x*y)/2,T=o*h*(c?1:na(h*s))-g*g,E=c?0:G(-2*h*s);this.pairs[2*a+i]=T===0?0:r*w/T/(1+E),this.pairs[4*a+i]=E}kernel(e,t,n){let r=this.g,i=this.depth,a=!(i<1/0),o=this.omega[e],s=this.omega[t],c=this.k[e],l=this.k[t],u=this.kx[e]+n*this.kx[t],d=this.kz[e]+n*this.kz[t],f=Math.sqrt(u*u+d*d),p=o+n*s,m=(this.kx[e]*this.kx[t]+this.kz[e]*this.kz[t])/(c*l),h=o*s/(2*r)*(1-n*m/(a?1:na(c*i)*na(l*i))),g=a?1:na(f*i),_=p*p+r*f*g,v=p*p-r*f*g,y=a?0:o*o*o*ra(c*i)+n*(s*s*s)*ra(l*i);return(o*o+s*s)/(2*r)-n*h*_/v+p*y/(2*r*v)}boundAt(e){let t=this.bound,n=t*(t+1)/2,r=this.cosAt,i=this.sinAt,a=this.kx,o=this.kz,s=this.pairs,c=[0,0],l=[0,0],u=[0,0],d=0;for(let f=0;f<t;f++){let p=r[f],m=i[f],h=a[f],g=o[f];for(let _=f;_<t;_++,d++){let t=_-f&1,v=s[d],y=s[n+d],b=p*r[_],x=m*i[_];if(c[t]+=v*(b-x)+y*(b+x),e){let e=m*r[_],n=p*i[_],s=v*(e+n),c=y*(e-n);l[t]-=s*(h+a[_])+c*(h-a[_]),u[t]-=s*(g+o[_])+c*(g-o[_])}}}this.second[0]=c[0]+c[1],this.second[1]=l[0]+l[1],this.second[2]=u[0]+u[1]}boundFlow(e){let t=this.bound,n=t*(t+1)/2,r=this.cosAt,i=this.sinAt,a=this.kx,o=this.kz,s=this.omega,c=this.pairs,l=[0,0],u=[0,0],d=[0,0],f=[0,0],p=0;for(let m=0;m<t;m++){let h=r[m],g=i[m],_=a[m],v=o[m],y=s[m];for(let b=m;b<t;b++,p++){let t=b-m&1,x=h*r[b],S=g*i[b],C=g*r[b],w=h*i[b],T=_+a[b],E=v+o[b],D=_-a[b],O=v-o[b],k=Math.sqrt(T*T+E*E),A=Math.sqrt(D*D+O*O),j=e===0?1:G(k*e),M=e===0?1:G(A*e),N=c[4*n+p],ee=c[5*n+p],P=N>0?N/j:0,te=ee>0?ee/M:0,ne=c[2*n+p],re=c[3*n+p],ie=ne*(j+P),F=re*(M+te),ae=ne*k*(j-P),oe=re*A*(M-te),I=x-S,L=x+S;l[t]+=ie*T*I+F*D*L,u[t]+=ie*E*I+F*O*L,d[t]+=ae*(C+w)+oe*(C-w),f[t]+=ie*(y+s[b])*I+F*(y-s[b])*L}}this.flow2[0]=l[0]+l[1],this.flow2[1]=u[0]+u[1],this.flow2[2]=d[0]+d[1],this.flow2[3]=f[0]+f[1]}refresh(){let e=ma(this.waves)?this.waves.sample(this.at[0],this.at[1],this.spectrum):this.waves;pa(e);let{frequencies:t,directions:n}=e,r=t.length,i=n.length,a=this.grid,o=this.shape(e),s=0;if(a){let e=r*i,c=Float64Array.from(o);s=a.nx*a.nz,this.nodeEnergies.length!==s*e&&(this.nodeEnergies=new Float64Array(s*e));for(let o=0;o<s;o++){let s=o%a.nx,l=(o-s)/a.nx,u=this.nodeSample=this.waves.sample(a.x0+s*a.dx,a.z0+l*a.dz,this.nodeSample);pa(u);let d=u.frequencies.length===r&&u.directions.length===i;for(let e=0;d&&e<r;e++)d=u.frequencies[e]===t[e];for(let e=0;d&&e<i;e++)d=u.directions[e]===n[e];if(!d)throw q(`A wave field's nodes share its grid of frequencies and directions (node ${s}, ${l} has another); pass the wave solver's field.`);let f=u.depth>=Zi?this.shape(u):void 0,p=o*e;for(let t=0;t<e;t++){let e=f?f[t]:0;this.nodeEnergies[p+t]=e,e>c[t]&&(c[t]=e)}}let l=0;for(let t=0;t<e;t++)c[t]>0&&l++;if(s*l>sa)throw q(`A sea's grid holds at most ${sa} node amplitudes, its nodes times its waves (got ${s} x ${l}); pass fewer nodes or a coarser spectrum.`);o=c}let[c,l]=this.waveOrder===2?this.boundCut(e,o):[0,0],u=this.varying,d=u?this.stationCurrents(r*i):void 0;if(this.native?.reserve(r*i,l,s*r*i,this.rides?1:u?u.stations.length:0),this.spectrum=e,this.depth=e.depth,this.waterDensity=e.depth>0?e.density:0,this.amp.length!==r*i){for(let e of[`amp`,`kx`,`kz`,`k`,`omega`,`basePhase`,`lift`,`coth`])this[e]=new Float64Array(r*i);this.bins=new Int32Array(r*i),this.phase=this.rides||u?new Float64Array(r*i):this.basePhase,this.rides&&(this.doppler=new Float64Array(r*i)),u&&(this.kx0=new Float64Array(r*i),this.kz0=new Float64Array(r*i))}let f=Ki/i,p=this.capillarity=this.tension>0&&this.waterDensity>0?this.tension/this.waterDensity:0,m=new Uint32Array(4),h=this.lots.length>=i?this.lots:this.lots=new Float64Array(i),g=this.ranks.length>=i?this.ranks:this.ranks=new Int32Array(i),_=0,v=0;for(let a=0;a<r;a++){let s=t[a],l=r>1?Oi(t,a):s;if(!(e.depth>=Zi&&s>0))continue;let u=0;for(let e=0;e<i;e++)o[a*i+e]>0&&(Ii(a,e,0,0,this.seed,Qi,m),h[e]=m[1]+e/i,g[u++]=e);g.subarray(0,u).sort((e,t)=>h[e]-h[t]);for(let t=0;t<u;t++){let r=g[t],c=s+l*((t+.5)/u-.5),d=mi(c,e.depth,this.g,p);if(!(d>0))continue;let h=n[r];Ii(a,r,0,0,this.seed,Qi,m),this.amp[_]=Math.sqrt(2*o[a*i+r]*l*f),this.bins[_]=a*i+r,this.k[_]=d,this.lift[_]=1+p*d*d/this.g,this.coth[_]=e.depth<1/0?(1+G(-2*d*e.depth))/gi(2*d*e.depth):1,this.kx[_]=d*ri(h),this.kz[_]=d*ni(h),this.omega[_]=Ki*c,this.basePhase[_]=Ki*m[0]/4294967296,_++}s<=c&&(v=_)}if(this.count=_,this.bound=v,this.doppler){let e=this.current.sample(this.at[0],0,this.at[1],0,this.flow).velocity,t=e[0],n=e[2];if(!(Math.hypot(t,n)<=ca))throw q(`A sea rides a current of at most ${ca} m/s across the surface (got [${t}, ${n}] at \`at\`); pass a current in m/s.`);for(let e=0;e<_;e++)this.doppler[e]=this.kx[e]*t+this.kz[e]*n}if(u&&(this.kx0.set(this.kx.subarray(0,_)),this.kz0.set(this.kz.subarray(0,_)),this.phase.set(this.basePhase.subarray(0,_)),this.rideTables(_,d)),a){let e=r*i;this.ratios.length!==s*_&&(this.ratios=new Float64Array(s*_));for(let t=0;t<s;t++)for(let n=0;n<_;n++)this.ratios[t*_+n]=Math.sqrt(this.nodeEnergies[t*e+this.bins[n]]/o[this.bins[n]])}return a||u?((this.amps.length!==_||this.amps===this.amp)&&(this.amps=new Float64Array(_),this.shares=new Float64Array(_),this.gradX=new Float64Array(_),this.gradZ=new Float64Array(_)),a||this.amps.set(this.amp.subarray(0,_))):this.amps=this.amp,v>0&&this.pairKernels(),this.native?.stage(this.kernelState()),this}localize(e,t,n){if(this.doppler)for(let e=0;e<this.count;e++)this.phase[e]=this.basePhase[e]-this.doppler[e]*n;let r=this.grid;if(!r){this.varying&&this.rideAt(e,t,n,!1);return}let i=this.count,a=this.ratios,o=this.amp,s=(e-r.x0)/r.dx,c=(t-r.z0)/r.dz,l=0,u=0,d=0,f=0,p=0,m=0;s>=r.nx-1?(l=r.nx-2,u=1):s>0&&(l=Math.floor(s),u=s-l,d=1/r.dx),c>=r.nz-1?(f=r.nz-2,p=1):c>0&&(f=Math.floor(c),p=c-f,m=1/r.dz);let h=(f*r.nx+l)*i,g=h+i,_=h+r.nx*i,v=_+i;for(let e=0;e<i;e++){let t=a[h+e],n=a[g+e],r=a[_+e],i=a[v+e],s=t+p*(r-t),c=n+p*(i-n),l=s+u*(c-s);this.shares[e]=l,this.amps[e]=o[e]*l,this.gradX[e]=o[e]*((c-s)*d),this.gradZ[e]=o[e]*((r-t+u*(i-n-(r-t)))*m)}this.varying&&this.rideAt(e,t,n,!0)}stationCurrents(e){let{nx:t,nz:n,stations:r}=this.varying,i=r.length,a=new Float64Array(2*i);if(i*e>ua)throw q(`A sea over a varying current holds at most ${ua} station tables, its stations times its waves (got ${i} x ${e}); pass fewer stations or a coarser spectrum.`);for(let e=0;e<i;e++){let i=r[e],o=this.current.sample(this.at[0]+i*t,0,this.at[1]+i*n,0,this.flow).velocity;if(!(Math.hypot(o[0],o[2])<=ca))throw q(`A sea rides a current of at most ${ca} m/s across the surface (got [${o[0]}, ${o[2]}] at station ${e}); pass a current in m/s.`);a[2*e]=o[0],a[2*e+1]=o[2]}return a}dispersion(e,t){let n=this.g,r=this.capillarity,i=this.depth,a=n*e+r*e*e*e,o=1,s=0;if(i<1/0){let t=G(-2*e*i);o=gi(2*e*i)/(1+t),s=i*4*t/((1+t)*(1+t))}let c=Math.sqrt(a*o);t[0]=c,t[1]=((n+3*r*e*e)*o+a*s)/(2*c)}rideTables(e,t){let{nx:n,nz:r,stations:i}=this.varying,a=i.length,o=8+3*a+3*e+3*a*e;this.rideBlock.length!==o&&(this.rideBlock=new Float64Array(o));let s=this.rideBlock,c=8+3*a,l=c+3*e,u=[0,0],d=[0,0];s.set([2,a,n,r,this.at[0],this.at[1],this.g,this.capillarity]),s.set(i,8),s.set(t,8+a);let f=e=>{let n=0;if(e>=i[a-1])n=a-1;else if(e>i[0]){for(;i[n+1]<=e;)n++;let r=(e-i[n])/(i[n+1]-i[n]);d[0]=t[2*n]+r*(t[2*n+2]-t[2*n]),d[1]=t[2*n+1]+r*(t[2*n+3]-t[2*n+1]);return}d[0]=t[2*n],d[1]=t[2*n+1]};f(0);let p=d[0],m=d[1],h=p*n+m*r;for(let t=0;t<e;t++){let e=this.kx[t],o=this.kz[t],g=this.k[t],_=this.omega[t],v=this.amp[t],y=e*n+o*r,b=o*n-e*r,x=_+(e*p+o*m),S=l+3*a*t;this.dispersion(g,u);let C=u[1]*y/g+h;s[c+3*t]=y,s[c+3*t+1]=b,s[c+3*t+2]=x;let w=(e,t)=>{f(t);let i=d[0]*n+d[1]*r,a=d[1]*n-d[0]*r,o=.5*Math.sqrt(e*e+b*b),s=e;for(let t=0;t<fa;t++){let t=Math.sqrt(s*s+b*b);if(!(t>0))return NaN;this.dispersion(t,u);let n=u[1]*s/t+i;if(!(n*C>0))return NaN;let r=s-(u[0]+s*i+b*a-x)/n;if(!(Math.abs(r-e)<=o))return NaN;let c=Math.abs(r-s)<=1e-13*t;if(s=r,c){let e=Math.sqrt(s*s+b*b);return this.dispersion(e,u),u[1]*s/e+i>0==C>0?s:NaN}}return NaN},T=(e,t)=>{f(t);let i=Math.sqrt(e*e+b*b);this.dispersion(i,u);let a=u[1]*e/i+d[0]*n+d[1]*r,o=Math.sqrt(u[0]/_*(C/a)),s=this.depth,c=s<1/0?gi(2*i*s)/(1+G(-2*i*s)):1,l=.142*Math.PI*c/i;return v>0&&o*v>l?l/v:o};for(let e of[!0,!1]){let t=0,n=y,r=0,o=C===0;for(let c=0;c<a;c++){let l=e?c:a-1-c,u=i[l];if(e?u<0:u>=0)continue;let d=(u-t)/da;for(let e=0;d!==0&&e<da;e++){let i=t+e*d,a=o?NaN:w(n,i+.5*d),s=a===a?w(a,e===15?u:i+d):NaN;s===s?(r+=d/6*(n-y+4*(a-y)+(s-y)),n=s):(o=!0,r+=d*(n-y))}t=u,s[S+l]=n,s[S+a+l]=r,s[S+2*a+l]=o?0:T(n,t)}}}}rideAt(e,t,n,r){let{nx:i,nz:a,stations:o}=this.varying,s=this.rideBlock,c=o.length,l=this.count,u=8+c,d=8+3*c,f=d+3*l,p=(e-this.at[0])*i+(t-this.at[1])*a,m=this.depth,h=0,g=0,_=0,v=!1;if(p>=o[c-1])h=c-1;else if(p>o[0]){let e=c-1;for(;e-h>1;){let t=h+e>>1;o[t]<=p?h=t:e=t}_=o[h+1]-o[h],g=(p-o[h])/_,v=!0}let y=v?s[u+2*h]+g*(s[u+2*h+2]-s[u+2*h]):s[u+2*h],b=v?s[u+2*h+1]+g*(s[u+2*h+3]-s[u+2*h+1]):s[u+2*h+1],x=g*g,S=x*g,C=2*S-3*x+1,w=S-2*x+g,T=3*x-2*S,E=S-x,D=6*x-6*g,O=3*x-4*g+1,k=3*x-2*g,A=p-o[h];for(let o=0;o<l;o++){let l=f+3*c*o,u=s[d+3*o],p=s[d+3*o+1],x=s[d+3*o+2],S=s[l+h]-u,j=s[l+c+h],M=s[l+2*c+h],N=j+S*A,ee=S,P=M,te=0;if(v){let e=s[l+h+1]-u,t=s[l+c+h+1],n=s[l+2*c+h+1];N=C*j+T*t+_*(w*S+E*e),ee=D*(j-t)/_+O*S+k*e,P=M+g*(n-M),te=(n-M)/_}let ne=u+ee,re=ne*i-p*a,ie=ne*a+p*i,F=Math.sqrt(re*re+ie*ie),ae=x-(re*y+ie*b),oe=r?this.amps[o]:this.amp[o];this.kx[o]=re,this.kz[o]=ie,this.k[o]=F,this.omega[o]=ae,this.coth[o]=m<1/0?(1+G(-2*F*m))/gi(2*F*m):1,this.lift[o]=1+this.capillarity*F*F/this.g,this.amps[o]=oe*P,this.gradX[o]=(r?this.gradX[o]*P:0)+oe*te*i,this.gradZ[o]=(r?this.gradZ[o]*P:0)+oe*te*a,this.phase[o]=this.basePhase[o]+N-((re-this.kx0[o])*e+(ie-this.kz0[o])*t)-(x-ae)*n}}bernoulliHere(){if(!this.grid)return this.bernoulli;let e=0;for(let t=0;t<this.bound;t++)e+=this.shares[t]*this.shares[t]*this.bernoulliTerms[t];return e}sample(e,t,n,r){let i=r??{height:0,normal:[0,1,0],velocity:[0,0,0],current:[0,0,0],depth:0,density:0};return ha(e,0,t,n),this.latest=n,this.native?this.finish(e,t,n,this.one(0,e,t,0,n),0,i):(this.surfaceSums(e,t,n,this.sums),this.finish(e,t,n,this.sums,0,i))}surfaceSums(e,t,n,r){this.localize(e,t,n),this.label(e,t,n);let i=this.lx,a=this.lz,o=0,s=0,c=0,l=0,u=0,d=0,f=0,p=0,m=0,h=0,g=0,_=0,v=this.bound>0,y=this.grid!==void 0||this.varying!==void 0;for(let e=0;e<this.count;e++){let t=this.amps[e],r=this.kx[e],b=this.kz[e],x=this.k[e],S=this.omega[e],C=qi(r*i+b*a-S*n+this.phase[e]),w=ri(C),T=ni(C),E=this.coth[e],D=t*S*E*w/x;if(o+=t*w,s-=t*r*T,c-=t*b*T,y&&(s+=this.gradX[e]*w,c+=this.gradZ[e]*w),l+=D*r,u+=D*b,d+=t*S*T,this.chop>0){let e=t*E*w/x;f-=e*r*r,p-=e*r*b,m-=e*b*b}if(v){let e=t*S;h+=e*r*w,g+=e*b*w,_+=e*x*E*T}}r[0]=i,r[1]=a,r[2]=o,r[3]=s,r[4]=c,r[5]=l,r[6]=u,r[7]=d,r[8]=f,r[9]=p,r[10]=m,r[11]=this.boundHeight(e,t,n,!0),r[12]=this.second[1],r[13]=this.second[2],v&&(this.boundFlow(0),r[14]=this.flow2[0],r[15]=this.flow2[1],r[16]=this.flow2[2],r[17]=h,r[18]=g,r[19]=_)}finish(e,t,n,r,i,a){let o=r[i+2],s=r[i+5],c=r[i+6],l=r[i+7],u=r[i+3],d=r[i+4],f=r[i+8],p=r[i+9],m=r[i+10],h=r[i+11],g=r[i+12],_=r[i+13];if(this.bound>0){let e=r[i+2];s+=r[i+14]+e*r[i+17],c+=r[i+15]+e*r[i+18],l+=r[i+16]+e*r[i+19]}let v=this.chop,y=1+v*f,b=v*p,x=v*p,S=1+v*m,C=u,w=d;for(let n of this.patches){let r=n.sample(e,t,this.local);o+=r.height,C+=r.slope[0]*y+r.slope[1]*b,w+=r.slope[0]*x+r.slope[1]*S,s+=r.velocity[0],l+=r.velocity[1],c+=r.velocity[2]}o+=h,C+=g,w+=_;let T=w*b-S*C,E=S*y-x*b,D=x*C-w*y,O=Math.sqrt(T*T+E*E+D*D);return a.height=o,a.normal[0]=O>0?T/O:0,a.normal[1]=O>0?E/O:1,a.normal[2]=O>0?D/O:0,this.currentAt(e,o,t,n,a.current),a.velocity[0]=s+a.current[0],a.velocity[1]=l+a.current[1],a.velocity[2]=c+a.current[2],a.depth=this.depth,a.density=this.waterDensity,this.folds&&this.foldOf(y,b,S,a),a}foldOf(e,t,n,r){r.jacobian=e*n-t*t;let i=.5*(e-n),a=Math.sqrt(i*i+t*t),o=r.foldDirection??=[0,0],s=i>=0?t:i-a,c=i>=0?-i-a:t,l=Math.sqrt(s*s+c*c);l>0?((s<0||s===0&&c<0)&&(s=-s,c=-c),o[0]=s/l+0,o[1]=c/l+0):(o[0]=0,o[1]=0)}debugRender(e={}){let{time:t=this.latest,centre:n=[0,0],lines:r=33,exaggeration:i=1,velocity:a=1}=e??{},o=e?.size;if(o===void 0){let e=0,t=0;for(let n=0;n<this.count;n++)this.amp[n]>e&&(e=this.amp[n],t=this.k[n]);o=t>0?4*Ki/t:100}if(!(Number.isInteger(r)&&r>=2&&r<=256))throw q(`A sea debug view draws 2 to 256 lines a side (got ${r}); pass a whole number or leave it out.`);if(!(i>=1&&i<=1e3))throw q(`A sea debug exaggeration is 1 to 1000 (got ${i}); pass one or leave it out.`);if(!(a>=0&&a<=1e3))throw q(`A sea debug velocity is 0 to 1000 seconds an arrow (got ${a}); pass one, 0 for none.`);if(!(o>0&&o<=Ji))throw q(`A sea debug square's side is above 0 and at most ${Ji} m (got ${o}); pass one or leave it out.`);if(!(Number.isFinite(n?.[0])&&Number.isFinite(n?.[1])))throw q(`A sea debug square has a finite centre [x, z]; pass one or leave it out.`);let s=o/(r-1),c=n[0]-o/2,l=n[1]-o/2;ha(c,0,l,t),ha(c+o,0,l+o,t);let u=new Float64Array(r*r),d=new Float64Array(3*r*r),f={height:0,normal:[0,1,0],velocity:[0,0,0],current:[0,0,0],depth:0,density:0};for(let e=0;e<r;e++)for(let n=0;n<r;n++){let a=this.sample(c+n*s,l+e*s,t,f),o=n+r*e;u[o]=i*a.height,d[3*o]=a.velocity[0],d[3*o+1]=a.velocity[1],d[3*o+2]=a.velocity[2]}let p=new ji,m=(e,t)=>[c+e*s,u[e+r*t],l+t*s],h=(e,t,n,r)=>{let i=m(e,t),a=m(n,r);p.segment(i,a,i[1]+a[1]>=0?ia:aa)};for(let e=0;e<r;e++)for(let t=0;t+1<r;t++)h(t,e,t+1,e);for(let e=0;e<r;e++)for(let t=0;t+1<r;t++)h(e,t,e,t+1);if(a>0)for(let e=0;e<r;e+=4)for(let t=0;t<r;t+=4){let n=t+r*e;p.arrow(m(t,e),[a*d[3*n],a*d[3*n+1],a*d[3*n+2]],oa)}return p.lines()}below(e,t,n,r,i){let a=i??{velocity:[0,0,0],density:0,temperature:0},o=!(this.depth<1/0);ha(e,t,n,r);let s=this.elevation(e,n,r);if(!(this.waterDensity>0)||t>s||!o&&t<-this.depth)return a.velocity[0]=a.velocity[1]=a.velocity[2]=0,a.density=0,a.temperature=this.temperature,a;let c=t<0?t:0,l=0,u=0,d=0,f=this.bound>0,p=t>0?t:0;if(this.native){let i=this.one(3,e,n,t,r);l=i[0],u=i[1],d=i[2],f&&(l+=i[3]+p*i[6],u+=i[4]+p*i[7],d+=i[5]+p*i[8])}else{let t=0,i=0,a=0;this.localize(e,n,r);for(let o=0;o<this.count;o++){let s=this.amps[o],p=this.kx[o],m=this.kz[o],h=this.k[o],g=this.omega[o],_=qi(p*e+m*n-g*r+this.phase[o]),v=ri(_),y=ni(_);if(this.orbit(o,v,y,c),l+=this.orbital[0],u+=this.orbital[1],d+=this.orbital[2],f){let e=s*g;t+=e*p*v,i+=e*m*v,a+=e*h*this.coth[o]*y}}f&&(this.boundPhases(e,n,r),this.boundFlow(c),l+=this.flow2[0]+p*t,u+=this.flow2[1]+p*i,d+=this.flow2[2]+p*a)}for(let r of this.patches)if(r.velocityAt){let i=r.velocityAt(e,t,n,this.local.velocity);l+=i[0],d+=i[1],u+=i[2]}return this.currentAt(e,t,n,r,this.flow.velocity),a.velocity[0]=l+this.flow.velocity[0],a.velocity[1]=d+this.flow.velocity[1],a.velocity[2]=u+this.flow.velocity[2],a.density=this.waterDensity,a.temperature=this.current?this.flow.temperature:this.temperature,a}currentAt(e,t,n,r,i){if(!this.current){i[0]=i[1]=i[2]=0,this.flow.temperature=this.temperature;return}let a=this.current.sample(e,t,n,r,this.flow);i[0]=a.velocity[0],i[1]=a.velocity[1],i[2]=a.velocity[2]}};Float64Array.BYTES_PER_ELEMENT,Float32Array.BYTES_PER_ELEMENT;var va=(e,t)=>Object.assign(Error(t),{name:`MargoError`,code:e}),ya=(e,t)=>`${e}; see https://margoengine.com/errors#${t}`,J=(e,t,n=e)=>va(e,ya(t,n));function ba(e){return e?.view?.viewport}function xa(e,t){let n=ba(t);if(!n)return;e.setViewport(n[0],n[1],n[2],n[3],0,1);let r=t.view.scissor??n;e.setScissorRect(r[0],r[1],r[2],r[3])}function Sa(e,t=`clear`){return e?.view?.index?`load`:t}function Ca(e){return e?.view?.id??0}var wa=class{constructor(e,t=()=>{}){this.create=e,this.release=t,this.states=new Map,this.frame=0}get(e){let t=Ca(e),n=this.states.get(t);return n||this.states.set(t,n={state:this.create(e),frame:0}),n.frame=this.frame,n.state}find(e){return this.states.get(e)?.state}*values(){for(let e of this.states.values())yield e.state}*drawn(){for(let e of this.states.values())e.frame===this.frame&&(yield e.state)}prune(){for(let[e,t]of this.states)t.frame<this.frame&&(this.states.delete(e),this.release(t.state));this.frame++}clear(){for(let e of this.states.values())this.release(e.state);this.states.clear()}},Ta=(globalThis[Symbol.for(`margoengine.frame-resources`)]??={devices:new WeakMap}).devices;function Ea(e){let t=Ta.get(e);return t||(Ta.set(e,t={frame:0,open:!1,lost:!1,views:new Set,drawing:0,retired:[],written:new WeakMap}),e.lost?.then?.(()=>{t.lost=!0;let e=t.retired;t.retired=[];for(let t of e)t.destroy()})),t}function Da(e,t){if(!t)return;let n=Ea(e),r=[t,...n.written.get(t)?.extras??[]];if(n.written.delete(t),!n.lost&&n.open&&(n.views.size>1||n.drawing>0))n.retired.push(...r);else for(let e of r)e.destroy()}function Oa(e){return e?.adapterInfo?.vendor===`margo-webgl2`?`webgl2`:`native`}function ka(e){return Oa(e)===`native`&&e?.features?.has(`core-features-and-limits`)===!1}var Aa=`@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);}`,ja=(e,t,n)=>e.createBindGroup({layout:t.getBindGroupLayout(0),entries:[{binding:0,resource:n}]}),Ma=Symbol.for(`margoengine.optional.msaa`),Na=Aa+`
@group(0) @binding(0) var source:texture_depth_multisampled_2d;
@fragment fn fragment(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {
 let q=vec2i(p.xy);
 return max(max(textureLoad(source,q,0),textureLoad(source,q,1)),max(textureLoad(source,q,2),textureLoad(source,q,3)));
}`;function Pa(e,t,n,r,i,a=!1){let o=e=>Na.replace(/return max[^;]+;/,`return textureLoad(source,q,${e});`),s=(n,r)=>{let a=e.createShaderModule({code:n}),o=e.createRenderPipeline({layout:`auto`,vertex:{module:a,entryPoint:`vertex`},fragment:{module:a,entryPoint:`fragment`,targets:[]},depthStencil:{format:i,depthWriteEnabled:!0,depthCompare:`always`},multisample:r});return{pipeline:o,group:ja(e,o,t)}};return{draws:a?[s(o(0).replace(`_multisampled`,``),{count:r})]:r===4?ka(e)?[0,1,2,3].map(e=>s(o(e),{count:r,mask:1<<e})):[s(o(`i32(sample)`).replace(`p:vec4f)`,`p:vec4f,@builtin(sample_index) sample:u32)`),{count:r})]:[s(Na,{count:r})],descriptor:{colorAttachments:[],depthStencilAttachment:{view:n,depthLoadOp:`clear`,depthClearValue:0,depthStoreOp:`store`,stencilReadOnly:!0}}}}function Fa(e,t,n,r,i,a){let o=e.pipelines.get(r);o||e.pipelines.set(r,o=new Map);let s=o.get(i);if(!s){let t=e.samples===1;o.set(i,s=Pa(e.device,e.depthSource,n,r,i,t))}s.descriptor.depthStencilAttachment.view=n,s.descriptor.depthStencilAttachment.depthLoadOp=a?.view?`load`:`clear`;let c=t.beginRenderPass(s.descriptor);a&&xa(c,a);let l=s.draws;for(let e=0;e<l.length;e++)c.setPipeline(l[e].pipeline),c.setBindGroup(0,l[e].group),c.draw(3);c.end()}var Ia=class{constructor(e,t,n){this.device=e,this.samples=n,this.pipelines=new Map,this.depthSource=t.createView({aspect:`depth-only`})}copy(e,t,n,r){Fa(this,e.encoder,t,n,r,e)}},La=class{constructor(e,t,n,r=4){if(r!==1&&r!==4)throw RangeError(`Scene samples must be 1 or 4`);this.samples=r,this.device=e,this.resolvedColor=t,this.resolvedDepth=n,this.textures=[],this.pipelines=new Map;try{if(r===1){this.color=t.createView(),this.depth=n.createView();return}for(let r of[t,n])this.textures.push(e.createTexture({size:[r.width,r.height],format:r.format,sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}));this.color=this.textures[0].createView(),this.depth=this.textures[1].createView(),this.resolution={colorAttachments:[{view:this.color,resolveTarget:t.createView(),loadOp:`load`,storeOp:`store`}]},this.finalResolution={colorAttachments:[{...this.resolution.colorAttachments[0],storeOp:`discard`}],depthStencilAttachment:{view:this.depth,depthLoadOp:`load`,depthStoreOp:`discard`,stencilReadOnly:!0}},this.depthSource=this.textures[1].createView({aspect:`depth-only`}),this.resolvedDepthView=n.createView()}catch(e){throw this.dispose(),e}}begin(e){(this.viewContext??={}).view=e.view,Object.assign(this.original??={},{color:e.color,depth:e.depth,format:e.format,descriptor:e.descriptor,owner:Ra(e)}),e.color=this.color,e.depth=this.depth,e.format=this.resolvedColor.format,this.baseDescriptor!==e.descriptor&&(this.baseDescriptor=e.descriptor,this.descriptor={...e.descriptor,depthStencil:{...e.descriptor.depthStencil,format:this.resolvedDepth.format},multisample:{count:this.samples}}),e.descriptor=this.descriptor,e[Ma]=this,this.retired=!1,this.resized=e.width!==void 0&&(e.width!==this.resolvedDepth.width||e.height!==this.resolvedDepth.height)}copyDepth(e,t,n,r=this.resolvedDepth.format){this.depthSource??=this.resolvedDepth.createView({aspect:`depth-only`}),Fa(this,e,t,n,r,this.viewContext)}resolve(e,t=!1,n=!0){if(this.samples===1)t&&this.give(e);else{if(n&&this.copyDepth(e,this.resolvedDepthView,1),t){let t=this.viewContext?.view?`store`:`discard`;this.finalResolution.colorAttachments[0].storeOp=t,this.finalResolution.depthStencilAttachment.depthStoreOp=t,this.give(e)}e.beginRenderPass(t?this.finalResolution:this.resolution).end()}}give(e){let t=this.original;this.retired||!t||this.resized||(this.copyDepth(e,t.depth,t.descriptor.multisample?.count??1,t.descriptor.depthStencil.format),this.retired=!0)}restore(e){let t=this.original;this.give(e.encoder),Object.assign(e,{color:t.color,depth:t.depth,format:t.format,descriptor:t.descriptor}),e[Ma]=t.owner}present(e){this.resolve(e.encoder,!0),this.restore(e);let t=e.descriptor.multisample?.count??1;if(!this.presentation||this.presentationFormat!==e.format||this.presentationSamples!==t){let n=this.device.createShaderModule({code:Aa+`@group(0) @binding(0) var source:texture_2d<f32>;@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f{return textureLoad(source,vec2i(p.xy),0);}`});this.presentation=this.device.createRenderPipeline({layout:`auto`,vertex:{module:n,entryPoint:`vertex`},fragment:{module:n,entryPoint:`fragment`,targets:[{format:e.format}]},multisample:e.descriptor.multisample}),this.presentationGroup=ja(this.device,this.presentation,this.resolvedColor.createView()),this.presentationFormat=e.format,this.presentationSamples=t}let n=this.presentationPass??={colorAttachments:[{view:e.color,loadOp:`clear`,storeOp:`store`}]};n.colorAttachments[0].view=e.color,n.colorAttachments[0].loadOp=Sa(e,`clear`);let r=e.encoder.beginRenderPass(n);r.setPipeline(this.presentation),r.setBindGroup(0,this.presentationGroup),xa(r,e),r.draw(3),r.end()}dispose(){for(let e of this.textures)Da(this.device,e);this.textures=[],this.pipelines.clear()}};function Ra(e){let t=e[Ma];return t?.color===e.color&&t.depth===e.depth?t:void 0}function za(e,t){return t>1&&ka(e)?Array.from({length:t},(e,t)=>t):[null]}function Ba(e){Ra(e)?.resolve(e.encoder)}function Va(e,t,n){return e.createBindGroup({layout:t.getBindGroupLayout(0),entries:n.map((e,t)=>({binding:t,resource:e}))})}function Ha(e,t,n=`main`){return e.createComputePipeline({layout:`auto`,compute:{module:e.createShaderModule({code:t}),entryPoint:n}})}function Ua(e){if(!e.gpu)throw va(`unsupported`,`Scene depth requires WebGPU; see https://margoengine.com/errors#webgpu`);let t=e.plugins.get(`optional:scene-depth`);t||(t={coreRequirement:Pe(`1.0.0`,import.meta.url),name:`optional:scene-depth`,references:0,texture:void 0,color:void 0,target:void 0,borrowed:!1,setup(){},registerPasses(e){e.add({name:this.name+`:capture`,order:-15,execute:e=>{if(e.backend!==`webgpu`)return;let t=Ra(e);if(this.borrowed=!!t,t){this.borrowedDepth=t.resolvedDepth;return}let n=e.descriptor.multisample?.count??4;try{if(n===1){(!this.depthView||this.texture?.width!==e.width||this.texture?.height!==e.height||this.texture?.format!==e.descriptor.depthStencil.format)&&(this.onDeviceRestored(),this.texture=e.device.createTexture({size:[e.width,e.height],format:e.descriptor.depthStencil.format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}),this.depthView=this.texture.createView()),this.outer=e.depth,e.depth=this.depthView;return}(this.target?.samples!==n||this.texture?.width!==e.width||this.texture?.height!==e.height||this.texture?.format!==e.descriptor.depthStencil.format||this.color?.format!==e.format)&&(this.onDeviceRestored(),this.texture=e.device.createTexture({size:[e.width,e.height],format:e.descriptor.depthStencil.format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}),this.color=e.device.createTexture({size:[e.width,e.height],format:e.format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}),this.target=new La(e.device,this.color,this.texture,n)),this.target.begin(e)}catch(e){throw this.onDeviceRestored(),e}}}),e.add({name:this.name+`:restore`,order:1e4,execute:e=>{if(!(e.backend!==`webgpu`||this.borrowed)){if(e.descriptor.multisample?.count!==1)return this.target.present(e);this.outer&&=(this.copier??=new Ia(e.device,this.texture,1),this.copier.copy(e,this.outer,1,e.descriptor.depthStencil.format),e.depth=this.outer,void 0)}}})},onDeviceRestored(){this.target?.dispose(),this.texture?.destroy(),this.color?.destroy(),this.target=this.texture=this.color=this.depthView=this.copier=this.outer=void 0},dispose(){this.onDeviceRestored()}},e.use(t)),t.references++;let n=!1;return{texture:()=>t.borrowed?t.borrowedDepth:t.texture,release(){n||(n=!0,--t.references===0&&e.sceneOf(t)?.removePlugin(t.name))}}}var Wa=`
struct Swell {direction:vec2f,gradient:vec2f,phase:f32,amplitude:f32}

fn swellComponent(index:u32)->vec4f {
 let spectrum=array<vec4f,3>(vec4f(0,1,0.4,0),vec4f(-0.64,0.84,0.35,2.17),vec4f(0.81,1.18,0.25,4.91));return spectrum[index];
}

fn swellFilter(k:f32,sampleWidth:f32)->f32 {let t=clamp((6.2831853/(k*1.114)/max(0.0001,sampleWidth)-2.0)*0.5,0.0,1.0);return t*t*(3.0-2.0*t);}
`,Ga=`

fn swellAt(w:Wave,xz:vec2f,index:u32,sampleWidth:f32,time:f32)->Swell {
 let component=swellComponent(index);
 let rotation=vec2f(cos(component.x),sin(component.x));let d=vec2f(w.wave.x*rotation.x-w.wave.y*rotation.y,w.wave.x*rotation.y+w.wave.y*rotation.x);let across=vec2f(-d.y,d.x);let k=w.wave.w*component.y;let speed=w.shape.y*sqrt(component.y);
 let bend=k*0.35*dot(across,xz)-speed*time*0.12+w.shape.z+component.w;

 let gradient=k*(d+across*0.49*cos(bend));
 return Swell(d,gradient,k*dot(d,xz)-speed*time+w.shape.z+component.w+1.4*sin(bend),w.wave.z*component.z*min(w.shape.w,swellFilter(k,sampleWidth)));
}
`,Ka=`
struct Wave {wave:vec4f,shape:vec4f}
struct Light {direction:vec4f,radiance:vec4f}
struct Frame {camera:mat4x4f,eye:vec4f,settings:vec4f,color:vec4f,cameraData:vec4f,waves:array<Wave,8>,coast:vec4f,flow:vec4f,sun:vec4f,radiance:vec4f,lights:array<Light,2>,grid:vec4f,foam:vec4f,shallow:vec4f,viewport:vec4f,far:array<vec4f,18>,sea:vec4f,seaWaves:array<vec4f,896>}
@group(0) @binding(0) var<uniform> frame:Frame;

fn hdrSkyTurn()->f32 {return frame.lights[0].radiance.w;}
fn hdrSkyScale()->f32 {return frame.lights[1].radiance.w;}
`,qa=Wa+`fn swell(w:Wave,xz:vec2f,index:u32,sampleWidth:f32)->Swell {return swellAt(w,xz,index,sampleWidth,frame.settings.x);}`+Ga,Ja=e=>qa+e+`
fn oceanHeight(p:vec2i,size:vec2i,ground:f32)->vec4f{
 surfShift=surfClock(u32(size.x*size.y)).x;
 return surfSea(frame.coast.xy+(vec2f(p)+0.5)/vec2f(size)*frame.coast.zw,ground,size,length(frame.flow.yz));
}

fn coastStep(size:vec2i)->f32 {let s=surfClock(u32(size.x*size.y)).y;return select(frame.flow.x,s,s>0.0);}
`,Ya=qa+`
fn oceanHeight(p:vec2i,size:vec2i,ground:f32)->vec4f{
 let xz=frame.coast.xy+(vec2f(p)+0.5)/vec2f(size)*frame.coast.zw;
 var h=frame.settings.y;
 for(var j=0u;j<u32(frame.settings.w);j++){
  for(var c=0u;c<3u;c++){let s=swell(frame.waves[j],xz,c,length(frame.flow.yz));h+=s.amplitude*sin(s.phase);}
 }return vec4f(h,smoothstep(0.65,2.4,frame.settings.y-ground),0.0,0.0);
}
`,Xa=Ka+`
@group(0) @binding(1) var terrain:texture_2d<f32>;
@group(0) @binding(2) var state:texture_storage_2d<rgba32float,write>;
@group(0) @binding(3) var flux:texture_storage_2d<rgba32float,write>;
@group(0) @binding(4) var<storage,read_write> connected:array<u32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(state);if(any(id.xy>=size)){return;}
 let p=vec2i(id.xy);let ground=textureLoad(terrain,p,0).r;
 let index=id.y*size.x+id.x+1u;let edge=id.x==0u||id.y==0u||id.x==size.x-1u||id.y==size.y-1u;
 connected[index]=select(select(index,0u,edge),0xffffffffu,ground>=frame.settings.y);
 textureStore(state,p,vec4f(max(0.0,frame.settings.y-ground),ground,0,0));textureStore(flux,p,vec4f(0));
}`,Za=Ka+`
@group(0) @binding(1) var terrain:texture_2d<f32>;
@group(0) @binding(2) var fill:texture_2d<f32>;
@group(0) @binding(3) var state:texture_storage_2d<rgba32float,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(state);if(any(id.xy>=size)){return;}
 let p=vec2i(id.xy);let ground=textureLoad(terrain,p,0).r;let level=textureLoad(fill,p,0).r;
 textureStore(state,p,vec4f(max(max(0.0,frame.settings.y-ground),level-ground),ground,0,level));
}`,Qa=`
@group(0) @binding(0) var terrain:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> connected:array<atomic<u32>>;
fn root(index:u32)->u32 {
 var p=index;
 loop {let next=atomicLoad(&connected[p]);if(next==p){break;}atomicMin(&connected[p],atomicLoad(&connected[next]));p=next;}
 return p;
}
fn join(a:u32,b:u32){
 var x=a;var y=b;
 loop {x=root(x);y=root(y);if(x==y){return;}let high=max(x,y);let low=min(x,y);let previous=atomicMin(&connected[high],low);if(previous==high){return;}

  x=previous;y=low;
 }
}
@compute @workgroup_size(8,8) fn connect(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(terrain);if(any(id.xy>=size)){return;}let index=id.y*size.x+id.x+1u;if(atomicLoad(&connected[index])==0xffffffffu){return;}
 if(id.x>0u&&atomicLoad(&connected[index-1u])!=0xffffffffu){join(index,index-1u);}
 if(id.y>0u&&atomicLoad(&connected[index-size.x])!=0xffffffffu){join(index,index-size.x);}
}
@compute @workgroup_size(8,8) fn compress(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(terrain);if(any(id.xy>=size)){return;}let index=id.y*size.x+id.x+1u;if(atomicLoad(&connected[index])!=0xffffffffu){atomicStore(&connected[index],root(index));}
}`,$a=(e=``)=>Ka+e+`
@group(0) @binding(1) var state:texture_2d<f32>;
@group(0) @binding(2) var previous:texture_2d<f32>;
@group(0) @binding(3) var next:texture_storage_2d<rgba32float,write>;
${e?`@group(0) @binding(4) var<storage,read> connected:array<u32>;`:``}

const COAST_DRY=1e-4;
const COAST_MANNING=0.02;
var<private> coastGrid:vec2i;
fn axisStep(axis:i32)->vec2i {return select(vec2i(0,1),vec2i(1,0),axis==0);}
fn axisLength(axis:i32)->f32 {return select(frame.flow.z,frame.flow.y,axis==0);}
fn inside(p:vec2i,n:vec2i)->bool {return all(p>=vec2i(0))&&all(n<coastGrid);}

fn faceQ(p:vec2i,axis:i32)->f32 {
 let n=p+axisStep(axis);if(!inside(p,n)){return 0.0;}
 let a=textureLoad(previous,p,0);let b=textureLoad(previous,n,0);return select(a.w-b.z,a.y-b.x,axis==0);
}

fn faceDepth(p:vec2i,axis:i32)->f32 {
 let n=p+axisStep(axis);if(!inside(p,n)){return 0.0;}
 let a=textureLoad(state,p,0);let b=textureLoad(state,n,0);return max(a.x+a.y,b.x+b.y)-max(a.y,b.y);
}
fn faceU(p:vec2i,axis:i32)->f32 {let h=faceDepth(p,axis);return select(0.0,faceQ(p,axis)/h,h>COAST_DRY);}

fn koren(d1:f32,d2:f32)->f32 {if(abs(d1)<1e-12){return 0.0;}let r=d2/d1;return 0.5*d1*max(0.0,min(min(2.0*r,(1.0+2.0*r)/3.0),2.0));}



fn faceStep(p:vec2i,axis:i32,dt:f32)->f32 {
 let e=axisStep(axis);let t=axisStep(1-axis);let n=p+e;if(!inside(p,n)){return 0.0;}
 let a=textureLoad(state,p,0);let b=textureLoad(state,n,0);let za=a.x+a.y;let zb=b.x+b.y;
 let bed=max(a.y,b.y);let h=max(za,zb)-bed;if(h<=COAST_DRY){return 0.0;}

 var u:array<f32,7>;
 for(var k=0;k<7;k++){u[k]=faceU(select(p+(k-2)*e,p+select(-t,t,k==6),k>4),axis);}
 let q=faceQ(p,axis);let along=axisLength(axis);let across=axisLength(1-axis);


 var mean=array<f32,2>(0.5*(faceQ(p-e,axis)+q),0.5*(q+faceQ(n,axis)));var star:array<f32,2>;
 for(var c=0;c<2;c++){
  let w=c+1;
  if(mean[c]>0.0){star[c]=u[w]+koren(u[w]-u[w-1],u[w+1]-u[w]);}else{star[c]=u[w+1]+koren(u[w+1]-u[w+2],u[w]-u[w+1]);}
 }
 var flux=(mean[1]*star[1]-mean[0]*star[0])/along;

 let qn=0.5*(faceQ(p,1-axis)+faceQ(n,1-axis));let qs=0.5*(faceQ(p-t,1-axis)+faceQ(n-t,1-axis));
 flux+=(qn*select(u[6],u[2],qn>0.0)-qs*select(u[2],u[5],qs>0.0))/across;


 let pressure=0.5*(max(0.0,za-bed)+max(0.0,zb-bed));
 var moved=q-dt*flux-dt*9.81*pressure*(zb-za)/along;
 moved/=1.0+dt*9.81*COAST_MANNING*COAST_MANNING*abs(moved)/pow(h,2.3333333);
 let cap=h*0.5*min(frame.flow.y,frame.flow.z)/dt;return clamp(moved,-cap,cap);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 coastGrid=vec2i(textureDimensions(state));let size=coastGrid;let p=vec2i(id.xy);if(any(p>=size)){return;}
 let v=textureLoad(state,p,0);let dt=${e?`coastStep(size)`:`frame.flow.x`};

 var out:array<f32,4>;
 for(var k=0;k<4;k++){let axis=k/2;let back=k%2==0;let f=faceStep(select(p,p-axisStep(axis),back),axis,dt);out[k]=max(0.0,select(f,-f,back));}
 var q=vec4f(out[0],out[1],out[2],out[3]);
${e?`
 if(connected[u32(p.y*size.x+p.x)+1u]==0u&&surfReady(u32(size.x*size.y))){
  let sea=oceanHeight(p,size,v.y);
  q=mix(q,vec4f(max(0.0,-sea.z),max(0.0,sea.z),max(0.0,-sea.w),max(0.0,sea.w)),(1.0-exp(-dt*4.0))*sea.y);



  for(var k=0;k<4;k++){let axis=k/2;if(faceDepth(select(p,p-axisStep(axis),k%2==0),axis)<=COAST_DRY){q[k]=0.0;}}
 }
`:``} if(p.x==0){q.x=0;}if(p.x==size.x-1){q.y=0;}if(p.y==0){q.z=0;}if(p.y==size.y-1){q.w=0;}

 let outgoing=(q.x+q.y)/frame.flow.y+(q.z+q.w)/frame.flow.z;
 q*=min(1.0,v.x/max(0.000001,dt*outgoing));textureStore(next,p,q);
}`,eo=(e=`frame.flow.x`,t=``,n=Ya)=>Ka+n+t+`
@group(0) @binding(1) var state:texture_2d<f32>;
@group(0) @binding(2) var flux:texture_2d<f32>;
@group(0) @binding(3) var next:texture_storage_2d<rgba32float,write>;
@group(0) @binding(4) var<storage,read> connected:array<u32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
 let size=vec2i(textureDimensions(state));let p=vec2i(id.xy);if(any(p>=size)){return;}
 let v=textureLoad(state,p,0);let q=textureLoad(flux,p,0);let dt=${e};
 var incoming=vec4f(0);
 if(p.x>0){incoming.x=textureLoad(flux,p-vec2i(1,0),0).y;}
 if(p.x<size.x-1){incoming.y=textureLoad(flux,p+vec2i(1,0),0).x;}
 if(p.y>0){incoming.z=textureLoad(flux,p-vec2i(0,1),0).w;}
 if(p.y<size.y-1){incoming.w=textureLoad(flux,p+vec2i(0,1),0).z;}
 var h=max(0.0,v.x+dt*((incoming.x+incoming.y-q.x-q.y)/frame.flow.y+(incoming.z+incoming.w-q.z-q.w)/frame.flow.z)${t?`+dt*inflow(p,size)`:``});

 let seaCell=connected[id.y*u32(size.x)+id.x+1u]==0u;let boundary=p.x==0||p.y==0||p.x==size.x-1||p.y==size.y-1;
 if(seaCell||boundary){
  let sea=oceanHeight(p,size,v.y);
  if(seaCell){h=mix(h,max(0.0,sea.x-v.y),(1.0-exp(-dt*4.0))*sea.y);}
  if(boundary){h=max(0.0,sea.x-v.y);}
 }
 var carried=v.x*v.z;
 if(p.x>0){carried+=dt*incoming.x*textureLoad(state,p-vec2i(1,0),0).z/frame.flow.y;}
 if(p.x<size.x-1){carried+=dt*incoming.y*textureLoad(state,p+vec2i(1,0),0).z/frame.flow.y;}
 if(p.y>0){carried+=dt*incoming.z*textureLoad(state,p-vec2i(0,1),0).z/frame.flow.z;}
 if(p.y<size.y-1){carried+=dt*incoming.w*textureLoad(state,p+vec2i(0,1),0).z/frame.flow.z;}
 carried-=dt*v.z*((q.x+q.y)/frame.flow.y+(q.z+q.w)/frame.flow.z);
 let velocity=vec2f(q.y-q.x+incoming.x-incoming.y,q.w-q.z+incoming.z-incoming.w)/max(0.04,2.0*h);
 let froude=length(velocity)/sqrt(9.81*max(0.03,h));
 let breaker=smoothstep(0.45,1.0,froude)*smoothstep(0.01,0.08,h)*(1.0-smoothstep(0.8,1.8,h));
 let foam=max(clamp(carried/max(0.003,h),0.0,1.0)*exp(-dt*0.8),breaker);
 textureStore(next,p,vec4f(h,v.y,foam,breaker));
}`,to=$a(),no=eo(),ro=-1e30,io=class{constructor(e,t,n,r,i=!1,a,o){this.terrain=n,this.still=i,this.river=a,this.states=[],this.views=[],this.fluxes=[],this.flowGroups=[],this.integrateGroups=[],this.descriptor={},this.initialized=!1,this.spinFrames=0,this.current=0,this.device=e;try{let s=n.width*n.height,c=i||a?void 0:o;this.connected=e.createBuffer({size:(c?c.words(s):s+1)*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});for(let t=0;t<2;t++)this.states.push(e.createTexture({size:[n.width,n.height],format:`rgba32float`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC})),this.fluxes.push(e.createTexture({size:[n.width,n.height],format:`rgba32float`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING}));this.views=this.states.map(e=>e.createView());let l=this.fluxes.map(e=>e.createView());this.initializer=Ha(e,Xa);let u=c&&Ja(c.waves);this.flowing=Ha(e,a?.flow??(u?$a(u):to)),this.integrating=Ha(e,a?.integrate??(u?eo(`coastStep(size)`,``,u):no)),a&&(this.sources=e.createBuffer({size:a.sources.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}));let d=e.createShaderModule({code:Qa});this.connector=e.createComputePipeline({layout:`auto`,compute:{module:d,entryPoint:`connect`}}),this.compressor=e.createComputePipeline({layout:`auto`,compute:{module:d,entryPoint:`compress`}}),this.connectGroup=Va(e,this.connector,[n.createView(),{buffer:this.connected}]),this.surf=c?.build(e,t,n,this.connected,Ka),this.spinFrames=c?.spinFrames??0,this.compressGroup=Va(e,this.compressor,[n.createView(),{buffer:this.connected}]),this.initialGroup=Va(e,this.initializer,[{buffer:t},n.createView(),this.views[0],l[0],{buffer:this.connected}]),r&&(this.fillTexture=e.createTexture({size:[n.width,n.height],format:`r32float`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST}),e.queue.writeTexture({texture:this.fillTexture},r,{bytesPerRow:n.width*4,rowsPerImage:n.height},[n.width,n.height]),this.filling=Ha(e,Za),this.fillGroup=Va(e,this.filling,[{buffer:t},n.createView(),this.fillTexture.createView(),this.views[0]]));for(let n=0;n<2;n++)this.flowGroups.push(Va(e,this.flowing,[{buffer:t},this.views[n],l[n],l[1-n],...u?[{buffer:this.connected}]:[]])),this.integrateGroups.push(Va(e,this.integrating,[{buffer:t},this.views[n],l[1-n],this.views[1-n],{buffer:this.connected},...this.sources?[{buffer:this.sources}]:[]]))}catch(e){throw this.dispose(),e}}get substeps(){return this.river?.substeps??3}get isSetUp(){return this.initialized}ready(){this.initialized||this.setUp(Math.ceil(this.terrain.width/8),Math.ceil(this.terrain.height/8))}writeSources(){this.river&&this.device.queue.writeBuffer(this.sources,0,this.river.sources)}tick(e){if(this.ready(),this.still)return;let t=e.beginComputePass(this.descriptor);this.substep(()=>t,Math.ceil(this.terrain.width/8),Math.ceil(this.terrain.height/8)),t.end()}step(e){if(this.still&&this.initialized)return;let t=Math.ceil(this.terrain.width/8),n=Math.ceil(this.terrain.height/8);if(this.initialized||this.setUp(t,n),this.still)return;let r=e.beginComputePass(this.descriptor),i=()=>r;this.river&&this.device.queue.writeBuffer(this.sources,0,this.river.sources);for(let e=0;e<(this.river?.substeps??3);e++)this.substep(i,t,n);r.end()}setUp(e,t){let n,r,i=0,a=()=>{n&&(r.end(),this.device.queue.submit([n.finish()]),n=r=void 0,i=0)},o=(o=e*t)=>(i+o>262144&&a(),i+=o,r||=(n=this.device.createCommandEncoder()).beginComputePass(this.descriptor),r),s=(n,r)=>{let i=o();i.setPipeline(n),i.setBindGroup(0,r),i.dispatchWorkgroups(e,t)};if(s(this.initializer,this.initialGroup),s(this.connector,this.connectGroup),s(this.compressor,this.compressGroup),this.surf?.build(o,this.terrain.width,this.terrain.height),this.filling&&s(this.filling,this.fillGroup),this.surf&&!this.still&&this.spinFrames>0){this.surf.clock(o(1),0);for(let n=0;n<this.spinFrames;n++){for(let n=0;n<3;n++)this.substep(o,e,t);this.surf.clock(o(1),1)}this.surf.clock(o(1),2)}a(),this.initialized=!0}substep(e,t,n){let r=e();r.setPipeline(this.flowing),r.setBindGroup(0,this.flowGroups[this.current]),r.dispatchWorkgroups(t,n),r=e(),r.setPipeline(this.integrating),r.setBindGroup(0,this.integrateGroups[this.current]),r.dispatchWorkgroups(t,n),this.current=1-this.current}dispose(){this.connected?.destroy(),this.fillTexture?.destroy(),this.sources?.destroy();for(let e=0;e<this.states.length;e++)this.states[e].destroy();for(let e=0;e<this.fluxes.length;e++)this.fluxes[e].destroy()}};function ao(e){return!!e&&typeof e==`object`&&`equirectTexture`in e}function oo(e){return typeof e==`function`?e():e?.equirectTexture}function so(e,t,n,r=n+1,i=1){let a=e&&typeof e!=`function`?e:void 0,o=a?.rotation??0,s=a?.radianceScale??1;if(!Number.isFinite(o)||!Number.isFinite(s)||s<=0||s>34028234663852886e22)throw RangeError(`Water sky needs a finite rotation and a positive finite radiance scale`);t[n]=a?.25+o/(2*Math.PI)%1:0,t[r]=a?s:i}var co=`
fn seaSkyUv(ray:vec3f,turn:f32)->vec2f {
  var u=0.5;
  if(dot(ray.xz,ray.xz)>1e-12){u+=atan2(ray.z,ray.x)*0.1591549431;}
  return vec2f(u+turn,acos(clamp(ray.y,-1.0,1.0))*0.3183098862);
}`,lo=`fn pbrNeutral(input:vec3f)->vec3f {let x=min(input.r,min(input.g,input.b));let offset=select(0.04,x-6.25*x*x,x<0.08);var v=input-offset;let peak=max(v.r,max(v.g,v.b));if(peak<0.76){return v;}let newPeak=1.0-0.24*0.24/(peak+0.24-0.76);v*=newPeak/peak;return mix(v,vec3f(newPeak),1.0-1.0/(0.15*(peak-newPeak)+1.0));}
fn toDisplay(c:vec3f)->vec3f {let x=pbrNeutral(max(c,vec3f(0)));return select(x*12.92,1.055*pow(x,vec3f(1.0/2.4))-0.055,x>=vec3f(0.0031308));}
`,uo=(e,t,n=`nh`,r=`a2`)=>`(max(dot(cross(${e},${t}),cross(${e},${t})),step(${n},0.0))+${r}*${n}*${n})`,fo=e=>typeof e==`string`&&e.endsWith(`float`),po=new WeakMap,mo=new WeakMap,ho=new WeakMap,go=new WeakMap,_o=new WeakMap;function vo(e,t,n){let r=Math.hypot(n[0],n[1],n[2]);e[t]=n[0]/r,e[t+1]=n[1]/r,e[t+2]=n[2]/r,e[t+3]=n[3]}var yo=9.81,bo=8,xo=3.7,So=23.09,Co=318e-7,wo=482e-8,To=1.98,Eo=Math.cbrt(Co/wo),Do=(Eo*xo+To)/(Eo-1);function Oo(e){return Ao(`windSpeed`,e,0,100),e<Do?Co*Math.max(0,e-xo)**3:wo*(Math.min(e,So)+To)**3}function ko(e=bo){return jo(e),e===1?[Math.sqrt(3e3)]:Array.from({length:e},(t,n)=>2*750**(n/(e-1)))}function Ao(e,t,n,r){if(typeof t!=`number`||!Number.isFinite(t)||t<n||t>r)throw J(`unsupported`,`Invalid sea ${e}; use a number from ${n} to ${r}`,`ocean`)}function jo(e){if(!Number.isInteger(e)||e<1||e>bo)throw J(`unsupported`,`Invalid sea trains; use an integer from 1 to 8`,`ocean`)}function Mo(e,t){let n=e<=t?.07:.09,r=Math.exp(-((e-t)**2)/(2*n*n*t*t));return e**-5*Math.exp(-1.25*(t/e)**4)*3.3**r}var No=[1,.3];function Po(e,t={}){let{fetch:n=1e5,direction:r=No,trains:i=bo,seed:a=0}=t;Ao(`windSpeed`,e,0,100),Ao(`fetch`,n,1,1e7),Ao(`seed`,a,-1e9,1e9),jo(i);let o=Math.hypot(r[0],r[1]);if(r.length!==2||!Number.isFinite(o)||!o)throw J(`unsupported`,`Invalid sea direction; use a nonzero [x, z]`,`ocean`);let s=ko(i),c=e===0,l=e*e,u=c?0:.0016*Math.sqrt(yo*n/l)*l/yo,d=c?0:.22*l/yo,f=Math.min(u,d),p=c?1:yo/e*3.5*(yo*n/l)**-.33,m=c?1:.13*yo/e,h=Math.max(p,m),g=[],_=i===1?750:750**(1/(i-1)),v=s.map(e=>{if(c)return 0;let t=e/Math.sqrt(_),n=e*Math.sqrt(_),r=e=>Math.sqrt(yo/(2*Math.PI*e)),i=r(n),a=r(t),o=0;for(let e=0;e<200;e++){let t=i*(a/i)**((e+.5)/200);o+=Mo(t,h)*t*Math.log(a/i)/200}return o}),y=v.reduce((e,t)=>e+t,0),b=c?0:yo/(2*Math.PI*h*h),x=(f/4)**2,S=[r[0]/o,r[1]/o],C=Math.atan2(S[1],S[0]),w=s.map((e,t)=>t).reverse(),T=s.reduce((e,t,n)=>!c&&Math.abs(Math.log(t/b))<Math.abs(Math.log(s[e]/b))?n:e,0),E=1;for(let e of w){let t=s[e],n=2*Math.PI/t,r=y>0?Math.sqrt(2*x*v[e]/y):0,o=c?0:Math.abs(Math.log2(t/b)),l=C+(e===T?0:Math.min(75,12*(1+o))*(Math.PI/180)*E),u=r*n*i,d=u>0?Math.min(.6,.95/u):.6;e!==T&&(E=-E),g.push({direction:[Math.cos(l),Math.sin(l)],amplitude:r,wavelength:t,steepness:d,phase:((e+1)*2.399963229728653+a)%(2*Math.PI)})}return{windSpeed:e,significantHeight:f,peakPeriod:c?0:1/h,peakWavelength:b,fullyDeveloped:!c&&(p<=m||u>=d),whitecapCoverage:c?0:Oo(e),waves:g}}var Fo=32,Io=28,Lo=2,Ro=1500,zo=e=>Math.sqrt(yo/(2*Math.PI*e)),Bo=1465075009;function Vo(e,t,n,r){return Ii(t,n,0,0,e,Bo,r)}function Ho(e){return e<.56?2.61*.56**1.3:e<.95?2.61*e**1.3:e<1.6?2.28*e**-1.3:10**(-.4+.8393*Math.exp(-.567*Math.log(e*e)))}function Uo(e,t={}){let{fetch:n=1e5,direction:r=No,seed:i=1}=t;if(!Number.isInteger(i)||i<0||i>4294967295)throw J(`unsupported`,`Invalid sea seed; use an integer from 0 to 2^32 - 1`,`ocean`);let a=Po(e,{fetch:n,direction:r,trains:1}),o=a.significantHeight,s=o>0?896:0,c=new Float64Array(s),l=new Float64Array(s),u=new Float64Array(s),d=new Float64Array(s),f=new Float64Array(s),p=0;if(s){let e=1/a.peakPeriod,t=Math.max(zo(Ro),Math.min(.6*e,zo(Lo)/1.5)),n=Math.min(zo(Lo),Math.max(6*e,1.5*t)),s=e=>t*(n/t)**(e/Fo),m=Array.from({length:Fo},(t,n)=>{let r=s(n),i=s(n+1),a=0;for(let t=0;t<16;t++){let n=r*(i/r)**((t+.5)/16);a+=Mo(n,e)*n*Math.log(i/r)/16}return a}),h=m.reduce((e,t)=>e+t,0),g=(o/4)**2,_=Math.hypot(r[0],r[1]),v=Math.atan2(r[1]/_,r[0]/_),y=[7,21,...Array.from({length:Io},(e,t)=>t).filter(e=>e!==7&&e!==21)],b=new Uint32Array(4);for(let t=0;t<Fo;t++){let n=Math.sqrt(2*g*m[t]/h/Io);for(let r=0;r<Io;r++){let a=Vo(i,t,r,b),o=y[r],m=s(t)*(s(t+1)/s(t))**(a[0]/4294967296),h=Ho(m/e),g=Math.tanh(h*Math.PI),_=v+Math.atanh(g*(2*((o+a[1]/4294967296)/Io)-1))/h,x=2*Math.PI*m,S=x*x/yo,C=r*Fo+t;c[C]=S*Math.cos(_),l[C]=S*Math.sin(_),u[C]=n,d[C]=x,f[C]=2*Math.PI*a[2]/4294967296,p+=.5*(n*S)**2}}}let m={count:s,significantHeight:o,meanSquareSlope:p,scale:1,waveComponents(e,t){if(!(t instanceof Float32Array)||t.length<4*s)throw J(`unsupported`,`windSea writes ${4*s} numbers; pass a Float32Array that long`,`ocean`);if(typeof e!=`number`||!(Math.abs(e)<=1e9))throw J(`unsupported`,`Invalid sea time; pass finite seconds within 1e9`,`ocean`);if(!(m.scale>=0&&m.scale<=1e4))throw J(`unsupported`,`Invalid sea scale; use 0 to 10000`,`ocean`);for(let n=0;n<s;n++){let r=f[n]-d[n]*e;t[4*n]=c[n],t[4*n+1]=l[n],t[4*n+2]=u[n]*m.scale,t[4*n+3]=r-2*Math.PI*Math.floor(r/(2*Math.PI))}return s}};return m}var Wo=(e,t=`1.0.0`,n=import.meta.url)=>Xe(e,t,n),Go=e=>e*9+5,Ko=1/45,qo=Math.round(40/(3*Ko)),Jo=`

var<private> surfShift:f32;

fn surfClock(n:u32)->vec2f {let at=n*9u+3u;if(arrayLength(&connected)<=at+1u){return vec2f(0);}return vec2f(bitcast<f32>(connected[at]),bitcast<f32>(connected[at+1u]));}

const SURF_GAMMA=0.78;

const SURF_SWASH=vec2f(0.35,0.9);

fn surfK(k0:f32,d:f32)->f32 {return k0/pow(tanh(min(pow(k0*max(d,0.01),0.75),10.0)),0.6666667);}

fn surfShoal(k0:f32,d:f32)->f32 {let k=surfK(k0,d);let kh=min(k*max(d,0.01),10.0);return sqrt(0.5*k/((0.5+kh/sinh(2.0*kh))*k0));}



fn surfFieldK()->f32 {var k=1e9;var top=0.0;for(var j=0u;j<u32(frame.settings.w);j++){if(frame.waves[j].wave.z>top){top=frame.waves[j].wave.z;k=frame.waves[j].wave.w*0.84;}}return k;}
fn surfReady(n:u32)->bool {let flag=n*9u+1u;return frame.flow.w>0.5&&arrayLength(&connected)>flag+1u&&connected[flag]==1u;}
struct SurfField {source:vec2f,tau:f32,weight:f32}

fn surfField(xz:vec2f,size:vec2i)->SurfField {
 let n=u32(size.x*size.y);if(!surfReady(n)){return SurfField(xz,0.0,0.0);}
 let uv=(xz-frame.coast.xy)/frame.coast.zw;
 let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let lo=vec2i(floor(pixel));let hi=min(lo+1,size-1);let t=fract(pixel);
 let weights=vec4f((1.0-t.x)*(1.0-t.y),t.x*(1.0-t.y),(1.0-t.x)*t.y,t.x*t.y);
 let cells=array<vec2i,4>(lo,vec2i(hi.x,lo.y),vec2i(lo.x,hi.y),hi);
 var source=vec2f(0);var tau=0.0;var total=0.0;
 for(var c=0;c<4;c++){
  let i=n+1u+u32(cells[c].y*size.x+cells[c].x)*4u;let time=bitcast<f32>(connected[i+2u]);
  if(time<1e29){source+=weights[c]*vec2f(bitcast<f32>(connected[i]),bitcast<f32>(connected[i+1u]));tau+=weights[c]*time;total+=weights[c];}
 }
 if(total<1e-4){return SurfField(xz,0.0,0.0);}
 return SurfField(source/total,tau/total,total);
}


fn surfPcg(v:u32)->u32 {let s=v*747796405u+2891336453u;let w=((s>>((s>>28u)+4u))^s)*277803737u;return (w>>22u)^w;}
fn surfHash(p:vec2i)->f32 {return f32(surfPcg(bitcast<u32>(p.x)+surfPcg(bitcast<u32>(p.y))))*4.656612875e-10-1.0;}
fn surfNoise(p:vec2f)->f32 {
 let i=vec2i(floor(p));let f=fract(p);let u=f*f*(3.0-2.0*f);
 return mix(mix(surfHash(i),surfHash(i+vec2i(1,0)),u.x),mix(surfHash(i+vec2i(0,1)),surfHash(i+vec2i(1,1)),u.x),u.y);
}


const SURF_CREST=0.45;const SURF_SWING=0.3;
struct SurfProfile {value:f32,slope:f32}

fn surfProfile(phase:f32,r:f32,phi:f32)->SurfProfile {
 let t=3.14159265-phase;let s=sqrt(1.0-r*r);let lift=r*sin(phi)/(1.0+s);let d=1.0-r*cos(t+phi);
 return SurfProfile(s*(sin(t)+lift)/d,-s*(cos(t)*d-(sin(t)+lift)*r*sin(t+phi))/(d*d));
}

fn surfFoamAt(phase:f32,r:f32,phi:f32)->vec3f {
 let s=sqrt(1.0-r*r);let lift=r*sin(phi)/(1.0+s);

 let p=1.0-lift*r*sin(phi);let q=lift*r*cos(phi);let base=atan2(q,p);let a=acos(clamp(r*cos(phi)/max(length(vec2f(p,q)),1e-6),-1.0,1.0));
 let t1=a-base;let t2=-a-base;let v1=(sin(t1)+lift)/(1.0-r*cos(t1+phi));let v2=(sin(t2)+lift)/(1.0-r*cos(t2+phi));
 let crest=3.14159265-select(t2,t1,v1>=v2);let trough=3.14159265-select(t1,t2,v1>=v2);
 let behind=phase-crest-6.2831853*floor((phase-crest+3.14159265)/6.2831853);
 let front=max(0.3,(trough-crest)-6.2831853*floor((trough-crest)/6.2831853));
 let roller=smoothstep(-0.6,-0.1,behind)*(1.0-smoothstep(0.35*front,0.9*front,behind));
 return vec3f(roller,select(0.0,exp(behind*0.7),behind<0.0),max(0.0,-behind*0.31830989));
}










fn surfBreakingShare(beta:f32)->f32 {
 if(beta>=1.0){return 1.0;}if(beta<0.2){return 0.0;}
 let b2=beta*beta;var q=max(exp(-1.0/b2),select(0.0,(2.0*beta-1.0)*(2.0*beta-1.0),beta>0.5));
 for(var i=0;i<4;i++){q=min(1.0,q-(1.0-q+b2*log(q))/(b2/q-1.0));}
 return q;
}
struct SurfPart {gradient:vec2f,phase:f32,amplitude:f32,steepness:f32,swell:f32}
struct Surf {offset:vec3f,dx:vec3f,dz:vec3f,crest:f32,breaking:f32,foam:vec2f,stir:f32,heading:vec2f,zone:f32,foamSection:vec4f,trailProgress:f32}






fn surfSample(xz:vec2f,sampleWidth:f32,depth:f32,field:SurfField,foam:bool)->Surf {
 let kField=surfFieldK();let d=max(depth,0.02);
 var parts:array<SurfPart,24>;var count=0u;

 var envelope=vec2f(0);var gCos=vec2f(0);var gSin=vec2f(0);var weight=0.0;var k=0.0;var omega=0.0;var energy=0.0;
 var lead=0.0;var leadPhase=0.0;var deepMean=vec2f(0);var deepTotal=0.0;
 for(var j=0u;j<u32(frame.settings.w);j++){
  let w=frame.waves[j];
  for(var c=0u;c<3u;c++){
   let component=swellComponent(c);let k0=w.wave.w*component.y;let kl=surfK(k0,d);let ks=surfShoal(k0,d);
   let deep=swellAt(w,xz,c,sampleWidth,frame.settings.x+surfShift);let a=w.wave.z*component.z*min(w.shape.w,swellFilter(kl,sampleWidth));
   if(k0<=kField*2.5){

    let s=swellAt(w,field.source,c,sampleWidth,frame.settings.x+surfShift-field.tau);let travel=xz-field.source;
    let u=select(deep.direction,travel*inverseSqrt(max(dot(travel,travel),1e-12)),dot(travel,travel)>1e-6);
    let along=deep.gradient-u*dot(deep.gradient,u);let g=along+u*sqrt(max(kl*kl-dot(along,along),0.0));
    parts[count]=SurfPart(g,s.phase,a*ks,w.shape.x,1.0);
    envelope+=a*ks*vec2f(cos(s.phase),sin(s.phase));gCos+=a*ks*g*cos(s.phase);gSin+=a*ks*g*sin(s.phase);
    weight+=a*ks;k+=a*ks*kl;omega+=a*ks*sqrt(9.81*k0);energy+=a*ks*a*ks;deepMean+=w.wave.z*component.z*deep.direction;deepTotal+=w.wave.z*component.z;
    if(w.wave.z*component.z>lead){lead=w.wave.z*component.z;leadPhase=s.phase;}
   } else {parts[count]=SurfPart(deep.gradient,deep.phase,a*min(ks,1.0),w.shape.x,0.0);energy+=a*min(ks,1.0)*a*min(ks,1.0);}
   count++;
  }
 }
 let size=length(envelope);let high=2.0*size;let saturate=min(1.0,SURF_GAMMA*d/max(high,1e-4));
 let breaking=smoothstep(0.8,1.05,high/(SURF_GAMMA*d));
 var result=Surf(vec3f(0),vec3f(0),vec3f(0),0.0,breaking,vec2f(0),0.0,vec2f(0),surfBreakingShare(2.0*sqrt(energy)/(SURF_GAMMA*d)),vec4f(0),0.0);
 if(size>1e-5){

  let phase=atan2(envelope.y,envelope.x);let turn=(gCos*envelope.x+gSin*envelope.y)/(size*size);
  let grow=-(envelope.x*gSin-envelope.y*gCos)/size;
  k/=weight;let kd=k*d;let ursell=max(0.375*high*saturate*k/(kd*kd*kd),1e-6);
  let big=0.857/(1.0+exp((-0.471-log(ursell)*0.4342945)/0.297));let psi=-1.5707963+1.5707963*tanh(min(0.815/pow(ursell,0.672),10.0));
  let b=big*sqrt(2.0/(9.0+2.0*big*big));let r=2.0*b/(1.0+b*b);let phi=-1.5707963-psi;
  let profile=surfProfile(phase,r,phi);let slope=saturate*(grow*profile.value+size*profile.slope*turn);
  result.offset.y=saturate*size*profile.value;result.dx.y=slope.x;result.dz.y=slope.y;
  result.crest=smoothstep(0.75,0.98,sin(phase))*smoothstep(0.14,0.32,size*saturate*k);result.heading=turn/max(length(turn),1e-6);
  if(foam&&breaking>0.0){

















   let mean=length(deepMean);let across=select(vec2f(0,1),vec2f(-deepMean.y,deepMean.x)/mean,mean>1e-6);
   let spread=sqrt(max(2.0*(1.0-mean/max(deepTotal,1e-6)),0.0));
   let crest=SURF_CREST*6.2831853/(k*max(spread,0.12));let cycle=leadPhase*0.15915494;let sAlong=dot(xz,across);
   let swing=surfNoise(vec2f(sAlong/crest,cycle))*0.7+surfNoise(vec2f(sAlong*2.7/crest+17.0,cycle*1.9+5.0))*0.3;
   let toe=surfNoise(vec2f(sAlong*4.0/crest+41.0,cycle*1.3+11.0))*0.75+surfNoise(vec2f(sAlong*10.0/crest+7.0,cycle*2.3+3.0))*0.25;
   let onset=smoothstep(0.8,1.05,(high/(SURF_GAMMA*d))*(1.0+SURF_SWING*swing));
   let density=mix(0.3,1.0,smoothstep(-0.45,0.35,swing));
   let profileFoam=surfFoamAt(phase+0.4*toe,r,phi);
   result.foam=profileFoam.xy*onset*density;
   result.foamSection=vec4f(across/crest,cycle,k*0.15915494);
   result.trailProgress=profileFoam.z;
  }




  result.stir=smoothstep(0.1,0.6,size*saturate*(omega/weight)/sinh(min(kd,10.0)));
 }
 for(var i=0u;i<count;i++){
  let part=parts[i];var a=part.amplitude;
  if(part.swell>0.5){a*=saturate;} else {a*=min(1.0,SURF_GAMMA*d/max(2.0*a,1e-4))*(1.0-0.8*breaking);}
  let kc=length(part.gradient);let dir=part.gradient/max(kc,1e-6);

  let q=min(part.steepness*0.9,0.9/(f32(count)*max(a*kc,1e-6)));let s=sin(part.phase);let c=cos(part.phase);
  result.offset+=vec3f(q*a*dir.x*c,0.0,q*a*dir.y*c);
  var derivative=vec3f(-q*a*dir.x*s,0.0,-q*a*dir.y*s);
  if(part.swell<0.5){
   result.offset.y+=a*s;derivative.y=a*c;
   result.crest=max(result.crest,smoothstep(0.75,0.98,s)*smoothstep(0.14,0.32,a*kc));
  }
  result.dx+=derivative*part.gradient.x;result.dz+=derivative*part.gradient.y;
 }
 return result;
}









fn surfSea(xz:vec2f,ground:f32,size:vec2i,sampleWidth:f32)->vec4f {
 var h=frame.settings.y;
 for(var j=0u;j<u32(frame.settings.w);j++){for(var c=0u;c<3u;c++){let s=swellAt(frame.waves[j],xz,c,sampleWidth,frame.settings.x+surfShift);h+=s.amplitude*sin(s.phase);}}
 let depth=frame.settings.y-ground;
 if(surfReady(u32(size.x*size.y))){
  let field=surfField(xz,size);var flux=vec2f(0);
  if(field.weight>0.0){
   let s=surfSample(xz,sampleWidth,depth,field,false);h=mix(h,frame.settings.y+s.offset.y,field.weight);
   flux=s.heading*s.offset.y*sqrt(9.81*max(h-ground,0.01))*field.weight;
  }
  return vec4f(h,smoothstep(SURF_SWASH.x,SURF_SWASH.y,depth),flux);
 }
 return vec4f(h,smoothstep(0.65,2.4,depth),0.0,0.0);
}
`,Yo=(e,t)=>e+`
@group(0) @binding(1) var terrain:texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> cells:array<${t?`atomic<u32>`:`u32`}>;
fn word(i:u32)->u32 {return ${t?`atomicLoad(&cells[i])`:`cells[i]`};}
fn put(i:u32,v:u32){${t?`atomicStore(&cells[i],v);`:`cells[i]=v;`}}
fn cellCount()->u32 {let s=textureDimensions(terrain);return s.x*s.y;}
fn fieldK()->f32 {var k=1e9;var top=0.0;for(var j=0u;j<u32(frame.settings.w);j++){if(frame.waves[j].wave.z>top){top=frame.waves[j].wave.z;k=frame.waves[j].wave.w*0.84;}}return k;}
fn waveK(k0:f32,d:f32)->f32 {return k0/pow(tanh(min(pow(k0*max(d,0.01),0.75),10.0)),0.6666667);}
fn depthAt(p:vec2i)->f32 {return frame.settings.y-textureLoad(terrain,p,0).r;}
fn root(p:vec2i)->u32 {return word(u32(p.y)*textureDimensions(terrain).x+u32(p.x)+1u);}

fn passable(p:vec2i)->bool {let r=root(p);return r==0u||(r==0xffffffffu&&depthAt(p)>-1.5);}

fn slowness(p:vec2i)->f32 {let k=fieldK();return waveK(k,max(depthAt(p),0.05))/sqrt(9.81*k);}
fn centre(p:vec2i)->vec2f {return frame.coast.xy+(vec2f(p)+0.5)*frame.flow.yz;}
fn store(base:u32,source:vec2f,tau:f32){put(base,bitcast<u32>(source.x));put(base+1u,bitcast<u32>(source.y));put(base+2u,bitcast<u32>(tau));}
fn load(base:u32)->vec3f {return vec3f(bitcast<f32>(word(base)),bitcast<f32>(word(base+1u)),bitcast<f32>(word(base+2u)));}
fn edge(p:vec2i)->bool {let s=vec2i(textureDimensions(terrain));return p.x==0||p.y==0||p.x==s.x-1||p.y==s.y-1;}
${t?`@compute @workgroup_size(8,8) fn deepest(@builtin(global_invocation_id) id:vec3u){
 let s=textureDimensions(terrain);if(any(id.xy>=s)){return;}let p=vec2i(id.xy);
 if(edge(p)&&root(p)==0u&&depthAt(p)>0.0){atomicMax(&cells[cellCount()*9u+2u],bitcast<u32>(depthAt(p)));}
}`:`@compute @workgroup_size(8,8) fn seed(@builtin(global_invocation_id) id:vec3u){
 let s=textureDimensions(terrain);if(any(id.xy>=s)){return;}let p=vec2i(id.xy);let n=cellCount();
 let d=depthAt(p);let deepest=bitcast<f32>(word(n*9u+2u));
 let source=root(p)==0u&&(d>=3.14159265/fieldK()||(edge(p)&&d>=0.7*deepest));
 store(n+1u+(id.y*s.x+id.x)*4u,centre(p),select(1e30,0.0,source));
 if(all(id.xy==vec2u(0))){put(n*9u+1u,1u);}
}
fn relax(id:vec3u,fromField:u32,toField:u32){
 let s=textureDimensions(terrain);if(any(id.xy>=s)){return;}let p=vec2i(id.xy);let i=id.y*s.x+id.x;
 var best=load(fromField+i*4u);
 if(passable(p)&&best.z>0.0){
  let own=slowness(p);
  for(var y=-1;y<=1;y++){for(var x=-1;x<=1;x++){
   let q=p+vec2i(x,y);if((x==0&&y==0)||any(q<vec2i(0))||any(q>=vec2i(s))||!passable(q)){continue;}
   let other=load(fromField+(u32(q.y)*s.x+u32(q.x))*4u);if(other.z>=1e29){continue;}
   let time=other.z+length(vec2f(f32(x),f32(y))*frame.flow.yz)*0.5*(own+slowness(q));
   if(time<best.z){best=vec3f(other.xy,time);}
  }}
 }
 store(toField+i*4u,best.xy,best.z);
}


@compute @workgroup_size(1) fn spinStart(){let at=cellCount()*9u+3u;put(at,bitcast<u32>(f32(-${40 .toFixed(1)})));put(at+1u,bitcast<u32>(f32(${Ko})));}
@compute @workgroup_size(1) fn spinTick(){let at=cellCount()*9u+3u;put(at,bitcast<u32>(bitcast<f32>(word(at))+3.0*bitcast<f32>(word(at+1u))));}
@compute @workgroup_size(1) fn spinEnd(){let at=cellCount()*9u+3u;put(at,0u);put(at+1u,0u);}
@compute @workgroup_size(8,8) fn forward(@builtin(global_invocation_id) id:vec3u){let n=cellCount();relax(id,n+1u,n*5u+1u);}
@compute @workgroup_size(8,8) fn backward(@builtin(global_invocation_id) id:vec3u){let n=cellCount();relax(id,n*5u+1u,n+1u);}`}
`,Xo=class{constructor(e,t,n,r,i){let a=e.createShaderModule({code:Yo(i,!0)}),o=e.createShaderModule({code:Yo(i,!1)});this.pipelines=[`deepest`,`seed`,`forward`,`backward`,`spinStart`,`spinTick`,`spinEnd`].map(t=>e.createComputePipeline({layout:`auto`,compute:{module:t===`deepest`?a:o,entryPoint:t}})),this.groups=this.pipelines.map((i,a)=>a<4?Va(e,i,[{buffer:t},n.createView(),{buffer:r}]):e.createBindGroup({layout:i.getBindGroupLayout(0),entries:[{binding:1,resource:n.createView()},{binding:2,resource:{buffer:r}}]}))}clock(e,t){e.setPipeline(this.pipelines[4+t]),e.setBindGroup(0,this.groups[4+t]),e.dispatchWorkgroups(1)}build(e,t,n){let r=Math.ceil(t/8),i=Math.ceil(n/8),a=t+n+1&-2;for(let t=0;t<2+a;t++){let n=e(r*i),a=t<2?t:2+(t&1);n.setPipeline(this.pipelines[a]),n.setBindGroup(0,this.groups[a]),n.dispatchWorkgroups(r,i)}}},Zo={waves:Jo,words:Go,spinFrames:qo,build:(e,t,n,r,i)=>new Xo(e,t,n,r,i)},Qo=()=>({colorAttachments:[{view:void 0,loadOp:`load`,storeOp:`store`}],depthStencilAttachment:{view:void 0,depthReadOnly:!0,stencilReadOnly:!0}}),$o=(e,t)=>`
struct MargoFog {color:vec4f,params:vec4f,eye:vec4f}
@group(${e}) @binding(${t}) var<uniform> margoFog:MargoFog;
fn fogAmount(p:vec3f)->f32 {
  let d=distance(p,margoFog.eye.xyz);let q=margoFog.params;
  let amount=select(clamp((d-q.x)/max(q.y-q.x,1e-6),0.0,1.0),1.0-exp(-q.z*q.z*d*d),q.z>0.0);
  return amount*exp(-q.w*max(p.y-margoFog.color.w,0.0));
}
`,es=(e,t,n,r)=>{let i=e===void 0?t:e;if(typeof i!=`number`||!Number.isFinite(i)||i<r)throw RangeError(`Fog ${n} is ${String(i)}; pass a finite number${r===0?`, 0 or more`:``}`);return i};function ts(e){if(e!==null&&(typeof e!=`object`||Array.isArray(e)))throw TypeError(`Fog must be an object with Fog fields; pass an environment Fog, such an object or null`);return e&&ns(e,[0,0,0],new Float32Array(12)),e}function ns(e,t,n,r=!1){let i=e.enabled??!0;if(typeof i!=`boolean`)throw TypeError(`Fog enabled is ${String(i)}; pass true or false`);let a=es(e.height,0,`height`,-1/0),o=es(e.near,1,`near`,0),s=es(e.far,1e3,`far`,0),c=es(e.density,0,`density`,0),l=es(e.heightFalloff,0,`heightFalloff`,0);if(Rt(e.color??`#ffffff`,n,0),r)for(let e=0;e<3;e++)n[e]=Tt(n[e]);n[3]=a,n[4]=o,n[5]=s,n[6]=c,n[7]=l,i||(n.fill(0,0,8),n[4]=n[5]=34028234663852886e22),n[8]=t[0],n[9]=t[1],n[10]=t[2],n[11]=0}var rs=`struct Particle {position:vec4f,velocity:vec4f}
fn random(value:u32)->f32 {var x=value;x=(x^(x>>16u))*2246822519u;x=(x^(x>>13u))*3266489917u;return f32(x^(x>>16u))/4294967295.0;}`,is=Ka+qa+rs+`
@group(0) @binding(1) var coast:texture_2d<f32>;
@group(0) @binding(2) var flux:texture_2d<f32>;
@group(0) @binding(3) var<storage,read_write> droplets:array<Particle>;
@group(0) @binding(4) var<storage,read> connected:array<u32>;
fn impact(pixel:vec2i,size:vec2i,water:vec4f)->vec3f {
 let sea=water.x>=0.5&&connected[u32(pixel.y*size.x+pixel.x)+1u]==0u;
 if(!sea&&water.x<0.05){return vec3f(0);}
 var n=vec2f(0);
 for(var o=0u;o<8u;o++){
  let dir=vec2f(cos(f32(o)*0.78539816),sin(f32(o)*0.78539816));
  for(var r=1;r<=2;r++){let q=clamp(pixel+vec2i(round(dir*f32(r))),vec2i(0),size-1);if(textureLoad(coast,q,0).y>water.x+water.y+0.3){n+=dir/f32(r);}}
 }
 if(dot(n,n)<0.01){return vec3f(0);}
 n=normalize(n);
 let xz=frame.coast.xy+(vec2f(pixel)+0.5)/vec2f(size)*frame.coast.zw;var drive=0.0;
 if(sea){
  for(var j=0u;j<u32(frame.settings.w);j++){
   for(var c=0u;c<3u;c++){let s=swell(frame.waves[j],xz,c,length(frame.flow.yz));drive+=s.amplitude*sqrt(9.81*max(0.0,dot(s.gradient,s.direction)))*sin(s.phase)*dot(s.direction,n);}
  }
 }
 let out=clamp(pixel-vec2i(round(n)),vec2i(0),size-1);let behind=textureLoad(coast,out,0).x;let q=textureLoad(flux,out,0);
 if(behind>0.05){drive=max(drive,dot(vec2f(q.y-q.x,q.w-q.z)/behind,n));}
 return vec3f(n,max(0.0,drive));
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
 let index=id.x;if(index>=arrayLength(&droplets)){return;}
 let size=vec2i(textureDimensions(coast));let dt=min(0.05,frame.cameraData.z);var p=droplets[index];
 p.position.w-=dt;
 if(p.position.w>0){
  p.velocity.y-=9.81*dt;p.position=vec4f(p.position.xyz+p.velocity.xyz*dt,p.position.w);
  let uv=(p.position.xz-frame.coast.xy)/frame.coast.zw;let pixel=clamp(vec2i(uv*vec2f(size)),vec2i(0),size-1);
  let water=textureLoad(coast,pixel,0);if(p.position.y<water.x+water.y){p.position.w=0;}
 }else{
  let clock=u32(frame.settings.x*60.0);let caps=frame.grid.z;let seed=index*73856093u+clock*19349663u;
  for(var i=0u;i<4u;i++){
   let key=seed+i*83492791u;let pixel=vec2i(vec2f(random(key),random(key+1u))*vec2f(size-1));let water=textureLoad(coast,pixel,0);
   if(water.x>0.01&&water.w>0.08&&random(key+2u)<min(0.9,dt*45.0*water.w*(1.0+3.0*caps))){
    let q=textureLoad(flux,pixel,0);let velocity=clamp(vec2f(q.y-q.x,q.w-q.z)/max(0.04,water.x),vec2f(-4),vec2f(4));
    let xz=frame.coast.xy+(vec2f(pixel)+vec2f(random(key+3u),random(key+4u)))/vec2f(size)*frame.coast.zw;
    p.position=vec4f(xz.x,water.x+water.y+0.03,xz.y,0.4+random(key+5u)*0.5);
    p.velocity=vec4f(velocity.x*0.4+(random(key+6u)-0.5)*0.6,(1.3+random(key+7u)*2.2)*(1.0+1.5*caps),velocity.y*0.4+(random(key+8u)-0.5)*0.6,random(key+9u));break;
   }
   let hit=impact(pixel,size,water);
   if(hit.z>0.4&&random(key+10u)<min(0.9,dt*70.0*(hit.z-0.4)*(1.0+2.0*caps))){
    let cell=frame.coast.zw/vec2f(size);let side=vec2f(-hit.y,hit.x)*(random(key+3u)-0.5);
    let xz=frame.coast.xy+(vec2f(pixel)+0.5+hit.xy*0.4+side)*cell;
    p.position=vec4f(xz.x,water.x+water.y+0.1,xz.y,0.8+random(key+5u)*0.9);
    let up=min(16.0,hit.z*(4.0+3.0*random(key+7u))+1.0);let back=-hit.xy*(0.5+random(key+6u)*1.5)+vec2f(-hit.y,hit.x)*(random(key+8u)-0.5)*1.5;
    p.velocity=vec4f(back.x,up,back.y,2.0+random(key+9u));break;
   }
  }
 }droplets[index]=p;
}`,as=Ka+rs+`
@group(0) @binding(1) var<storage,read> droplets:array<Particle>;
@group(0) @binding(2) var surface:texture_depth_2d;
@group(0) @binding(3) var environment:texture_2d<f32>;
@group(0) @binding(4) var skySampler:sampler;
${co}
struct Output {@builtin(position) clip:vec4f,@location(0) uv:vec4f,@location(1) alpha:f32,@location(2) sky:vec3f}
fn sprayNoise(p:vec2f)->f32 {
 let c=floor(p);let f=fract(p);let u=f*f*(3.0-2.0*f);let k=bitcast<vec2u>(vec2i(c));
 let a=k.x*73856093u;let b=a+73856093u;let c0=k.y*19349663u;let c1=c0+19349663u;
 let h=vec4f(random(a^c0),random(b^c0),random(a^c1),random(b^c1));
 return mix(mix(h.x,h.y,u.x),mix(h.z,h.w,u.x),u.y);
}
fn spraySky()->vec3f {
 var sum=vec3f(0);
 for(var k=0u;k<8u;k++){
  let a=f32(k)*0.78539816;let up=select(0.5,0.8660254,(k&1u)==1u);let side=sqrt(1.0-up*up);let r=vec3f(cos(a)*side,up,sin(a)*side);
  if(frame.color.w>0.5){sum+=textureSampleLevel(environment,skySampler,seaSkyUv(r,hdrSkyTurn()),0.0).rgb*select(1.0,hdrSkyScale(),hdrSkyScale()>0.0);}
  else{sum+=mix(vec3f(0.18,0.27,0.32),vec3f(0.035,0.10,0.20),sqrt(r.y))*frame.radiance.rgb*(0.015+min(1.0,frame.sun.w*0.15));}
 }
 return sum*0.125;
}
@vertex fn vertex(@builtin(vertex_index) v:u32,@builtin(instance_index) index:u32)->Output {
 let p=droplets[index];if(p.position.w<=0){return Output(vec4f(-2,-2,0,1),vec4f(0,0,0,1),0,vec3f(0));}
 let corners=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1));let corner=corners[v];
 let right=normalize(vec3f(frame.camera[0].x,frame.camera[1].x,frame.camera[2].x));let up=normalize(vec3f(frame.camera[0].y,frame.camera[1].y,frame.camera[2].y));
 var size=(0.018+p.velocity.w*0.025)*(1.0+p.position.w*0.2)*(1.0+2.5*frame.grid.z);var alpha=min(1.0,p.position.w*5.0);
 if(p.velocity.w>=2.0){size=(0.08+0.14*(p.velocity.w-2.0))*(1.0+frame.grid.z)*(1.6-0.5*min(1.0,p.position.w));alpha=2.0+min(1.0,p.position.w*2.0)*0.4;}
 let motion=vec2f(dot(p.velocity.xyz,right),dot(p.velocity.xyz,up));let speed=length(motion);
 let along=select(vec2f(0,1),motion/max(speed,1e-4),speed>1e-3);let stretch=min(4.0,1.0+speed*0.033/size);
 let world=p.position.xyz+((right*along.x+up*along.y)*corner.y*stretch+(up*along.x-right*along.y)*corner.x)*size;
 let uv=vec4f(corner,fract(f32(index)*0.6180340),stretch);
 return Output(frame.camera*vec4f(world,1),uv,alpha,spraySky());
}
fn linear(d:f32)->f32{return frame.cameraData.x*frame.cameraData.y/(frame.cameraData.x+d*(frame.cameraData.y-frame.cameraData.x));}
@fragment fn fragment(i:Output)->@location(0) vec4f {
 let radius=dot(i.uv.xy,i.uv.xy);if(radius>1){discard;}
 let gap=max(0.0,linear(textureLoad(surface,vec2i(i.clip.xy),0))-linear(i.clip.z));
 let clump=i.alpha>=2.0;let falloff=(1.0-radius)*(1.0-radius);
 let p=i.uv.xy*1.7+vec2f(i.uv.z*37.0,i.uv.z*91.0);let n=sprayNoise(p)*0.6+sprayNoise(p*2.9+3.1)*0.4;
 let specks=smoothstep(0.78,0.92,sprayNoise(i.uv.xy*6.0+vec2f(i.uv.z*53.0,i.uv.z*17.0)));
 let shape=falloff*select(smoothstep(0.3,0.7,n),0.3*smoothstep(0.35,0.8,n)+0.7*specks,clump);
 let alpha=shape*select(i.alpha,i.alpha-2.0,clump)*min(1.0,gap*12.0)*0.65/sqrt(i.uv.w);
 let color=vec3f(0.78,0.84,0.85)*(frame.eye.w+i.sky+frame.radiance.rgb*min(1.0,frame.sun.w));
 return vec4f(color*alpha,alpha);
}`,os=[[`@location(2) sky:vec3f}`,`@location(2) sky:vec3f,@location(3) world:vec3f}`],[`return Output(vec4f(-2,-2,0,1),vec4f(0,0,0,1),0,vec3f(0));`,`return Output(vec4f(-2,-2,0,1),vec4f(0,0,0,1),0,vec3f(0),vec3f(0));`],[`return Output(frame.camera*vec4f(world,1),uv,alpha,spraySky());`,`return Output(frame.camera*vec4f(world,1),uv,alpha,spraySky(),world);`],[`return vec4f(color*alpha,alpha);`,`let fogColor=select(select(margoFog.color.rgb*12.92,1.055*pow(margoFog.color.rgb,vec3f(1.0/2.4))-0.055,margoFog.color.rgb>=vec3f(0.0031308)),margoFog.color.rgb,frame.cameraData.w>0.5);return vec4f(mix(color,fogColor,fogAmount(i.world))*alpha,alpha);`]];function ss(){let e=as;for(let[t,n]of os){if(e.split(t).length!==2)throw va(`unsupported`,`Water spray fog needs the spray shader it was written for; update its fog edits`);e=e.replace(t,n)}return e+$o(0,5)}var cs=class{constructor(e,t,n,r=4096){this.uniform=t,this.coast=n,this.count=r,this.simulationGroups=[],this.descriptor={},this.presentation=Qo(),this.color=this.presentation.colorAttachments[0],this.depth=this.presentation.depthStencilAttachment,this.renders=[],this.renderGroups=[],this.format=``,this.depthFormat=``,this.buffer=e.createBuffer({size:r*32,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});try{this.simulation=Ha(e,is);for(let r=0;r<2;r++)this.simulationGroups.push(Va(e,this.simulation,[{buffer:t},n.views[r],n.fluxes[r].createView(),{buffer:this.buffer},{buffer:n.connected}]))}catch(e){throw this.buffer.destroy(),e}}step(e){let t=e.beginComputePass(this.descriptor);t.setPipeline(this.simulation),t.setBindGroup(0,this.simulationGroups[this.coast.current]),t.dispatchWorkgroups(this.count/64),t.end()}draw(e,t,n,r,i,a){let o=e.format+`:`+t.sampleCount+(a?`:fog`:``);if(this.format!==o||this.depthFormat!==t.format){let n=a?ss():as,r=t.sampleCount;this.renders=za(e.device,r).map(i=>{let a=n.replace(`surface:texture_depth_2d`,`surface:texture_depth_multisampled_2d`),o=r===1?n:i===null?a.replace(`fragment(i:Output)`,`fragment(i:Output,@builtin(sample_index) sample:u32)`).replace(`textureLoad(surface,vec2i(i.clip.xy),0)`,`textureLoad(surface,vec2i(i.clip.xy),i32(sample))`):a.replace(`textureLoad(surface,vec2i(i.clip.xy),0)`,`textureLoad(surface,vec2i(i.clip.xy),${i})`),s=e.device.createShaderModule({code:o});return e.device.createRenderPipeline({layout:`auto`,vertex:{module:s,entryPoint:`vertex`},fragment:{module:s,entryPoint:`fragment`,targets:[{format:e.format,blend:{color:{srcFactor:`one`,dstFactor:`one-minus-src-alpha`},alpha:{srcFactor:`one`,dstFactor:`one-minus-src-alpha`}}}]},depthStencil:{format:t.format,depthWriteEnabled:!1,depthCompare:`greater-equal`},multisample:i===null?{count:r}:{count:r,mask:1<<i}})}),this.format=o,this.depthFormat=t.format,this.sampled=void 0}let s=r??(this.blank??=e.device.createTexture({size:[1,1],format:`rgba16float`,usage:GPUTextureUsage.TEXTURE_BINDING}));if(this.sampled!==t||this.sampledFog!==a||this.sampledSky!==s){let n=t.createView({aspect:`depth-only`});this.renderGroups=this.renders.map(t=>Va(e.device,t,[{buffer:this.uniform},{buffer:this.buffer},n,s.createView(),i,...a?[{buffer:a}]:[]])),this.sampled=t,this.sampledFog=a,this.sampledSky=s}this.color.view=e.color,this.depth.view=n;let c=e.encoder.beginRenderPass(this.presentation);xa(c,e);for(let e=0;e<this.renders.length;e++)c.setPipeline(this.renders[e]),c.setBindGroup(0,this.renderGroups[e]),c.draw(6,this.count);c.end()}dispose(){this.buffer.destroy(),this.blank?.destroy()}},ls=.78,us=[[1,.4],[.84,.35],[1.18,.25]],ds=(e,t)=>e/Math.tanh((e*Math.max(t,.01))**.75)**(2/3),fs=(e,t)=>{let n=ds(e,t),r=Math.min(n*Math.max(t,.01),10);return Math.sqrt(.5*n/((.5+r/Math.sinh(2*r))*e))};function ps(e){let t=1/0,n=0;for(let r of e){if(!(Number.isFinite(r.amplitude)&&r.amplitude>=0)||!(Number.isFinite(r.wavenumber)&&r.wavenumber>0))throw RangeError(`Breaker waves need a finite amplitude of 0 or more and a wavenumber above 0`);r.amplitude>n&&(n=r.amplitude,t=r.wavenumber*.84)}if(t===1/0)return 0;let r=[];for(let n of e)if(n.amplitude>0)for(let[e,i]of us)n.wavenumber*e<=t*2.5&&r.push([n.wavenumber*e,n.amplitude*i]);let i=e=>{let t=0;for(let[n,i]of r)t+=(i*fs(n,e))**2;return 2*Math.sqrt(t)-ls*e},a=Math.max(1,Math.PI/t);for(;i(a)>=0;)a*=2;let o=a;for(;o>.001&&i(o)<0;)o/=1.25;if(i(o)<0)return 0;let s=o,c=o*1.25;for(;c-s>.001;){let e=.5*(s+c);i(e)>=0?s=e:c=e}return .5*(s+c)}function ms(e,t,n,r){let{data:i,width:a,height:o}=e,s=n[0]/a,c=n[1]/o,l=[],u=(e,t)=>i[t*a+e]-r,d=(e,n,r,i,a,o)=>{let l=r/(r-o);return[t[0]+(e+l*(i-e)+.5)*s,t[1]+(n+l*(a-n)+.5)*c]};for(let e=0;e+1<o;e++)for(let t=0;t+1<a;t++){let n=u(t,e),r=u(t+1,e),i=u(t+1,e+1),a=u(t,e+1),o=[];n<0!=r<0&&o.push(d(t,e,n,t+1,e,r)),r<0!=i<0&&o.push(d(t+1,e,r,t+1,e+1,i)),a<0!=i<0&&o.push(d(t,e+1,a,t+1,e+1,i)),n<0!=a<0&&o.push(d(t,e,n,t,e+1,a)),o.length===2?l.push([o[0],o[1]]):o.length===4&&((n+r+i+a)/4>=0==n>=0?l.push([o[0],o[1]],[o[2],o[3]]):l.push([o[0],o[3]],[o[1],o[2]]))}return l}var hs=`
fn surfaceContactGap(i:Output, waterDepth:f32, opaqueDepth:f32, radius:f32)->f32 {
 let ray=(i.world-frame.eye.xyz)/max(waterDepth,0.0001);
 let hitDepth=linear(opaqueDepth);
 let hit=ray*hitDepth;
 let dx=dpdx(hit);let dy=dpdy(hit);
 let span=max(length(dx),length(dy));
 let pixel=hitDepth*max(length(dpdx(ray)),length(dpdy(ray)));
 let face=cross(dx,dy);let area=length(face);
 let normal=face/max(area,1e-12);
 let sine=length(cross(normal,normalize(i.normal)));
 let separation=max(0.0,hitDepth-waterDepth)*ray;


 if(opaqueDepth<=0.0||area<1e-12||sine<0.1||span>max(radius,8.0*pixel)||length(separation)>radius+2.0*span){
  return 2.0*radius+0.08;
 }
 return abs(dot(separation,normal))/sine;
}
`,gs=Symbol.for(`margoengine.optional.surface-depth`);function _s(e,t){e[gs]={encoder:e.encoder,view:e.view,texture:t}}var vs=Symbol.for(`margoengine.optional.reactive-mask`);function ys(e,t){let n=e[vs];n&&n.encoder===e.encoder&&n.view===e.view?n.textures.includes(t)||n.textures.push(t):e[vs]={encoder:e.encoder,view:e.view,textures:[t]}}var bs=Symbol.for(`margoengine.temporal-camera-source`),xs=e=>e[bs]??e,Ss=8192,Cs=144,ws=216,Ts=217,Es=218,Ds=219,Os=220,ks=880,As=e=>{let t=60;for(let n=1;n<e;n*=2)t*=2;return t},js=[.26,.994,1.65,2.07,2.4,2.77,2.93,3.11,3.33,3.59,4.2],Ms=[.126,.806,1.41,1.79,2.06,2.36,2.45,2.54,2.61,2.63,2.8],Ns=.025,Ps=3,Fs=.003,Is=2.6,Ls=[[.4,1],[.35,.84],[.25,1.18]],Rs=[[Math.cos(0),Math.sin(0),1,1,.4,0],[Math.cos(-.64),Math.sin(-.64),.84,Math.sqrt(.84),.35,2.17],[Math.cos(.81),Math.sin(.81),1.18,Math.sqrt(1.18),.25,4.91]];function zs(e,t){let n=Math.max(0,Math.min(1,(6.2831853/(e*1.114)/Math.max(1e-4,t)-2)*.5));return n*n*(3-2*n)}function Bs(e){if(e>.5)return-Bs(1-e);let t=Math.sqrt(-2*Math.log(e));return t-(2.515517+t*(.802853+t*.010328))/(1+t*(1.432788+t*(.189269+t*.001308)))}var Vs=6,Hs=e=>typeof e==`number`?{speed:e}:e,Us=e=>{let t=Hs(e);return Po(t.speed,{fetch:t.fetch,direction:t.direction})},Ws=Ka+qa+Jo+`
const HORIZON=false;
const STILL=false;

const BLEND_UNDER=true;
const COAST_SURF=true;

const SHORE_FOAM=0.35;


const FOAM_ALBEDO=vec3f(0.84,0.86,0.87);
const FOAM_DEPTH=8.0;
const FOAM_OPEN=0.95;
@group(0) @binding(1) var depth:texture_depth_2d;
@group(0) @binding(2) var history:texture_2d<f32>;
@group(0) @binding(3) var coast:texture_2d<f32>;
@group(0) @binding(4) var environment:texture_2d<f32>;
@group(0) @binding(5) var skySampler:sampler;
@group(0) @binding(6) var opaque:texture_2d<f32>;
@group(0) @binding(7) var<storage,read> connected:array<u32>;
fn inCoast(xz:vec2f)->bool {let uv=(xz-frame.coast.xy)/frame.coast.zw;return frame.flow.w>0.5&&all(uv>=vec2f(0))&&all(uv<=vec2f(1));}

fn coastBlend(xz:vec2f)->vec3f {
 let distances=vec4f(xz-frame.coast.xy,frame.coast.xy+frame.coast.zw-xz);
 let mask=vec4u(u32(frame.sea.y))&vec4u(1u,2u,4u,8u);
 let edges=select(vec4f(1e20),distances,mask!=vec4u(0u));
 let distance=min(min(edges.x,edges.y),min(edges.z,edges.w));
 let width=min(max(4.0,4.0*max(frame.flow.y,frame.flow.z)),min(frame.coast.z,frame.coast.w)*0.25);let t=clamp(distance/width,0.0,1.0);let slope=6.0*t*(1.0-t)/width;
 var gradient=vec2f(0);if(distance==edges.x){gradient.x=slope;}else if(distance==edges.y){gradient.y=slope;}else if(distance==edges.z){gradient.x=-slope;}else{gradient.y=-slope;}
 return vec3f(gradient,t*t*(3.0-2.0*t));
}
struct CoastalSample {water:vec4f,normal:vec3f,surface:f32,blend:vec3f,ocean:f32,edge:f32,wet:f32}
fn coastal(xz:vec2f)->CoastalSample {
 let size=vec2i(textureDimensions(coast));let uv=(xz-frame.coast.xy)/frame.coast.zw;
 let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let lo=vec2i(floor(pixel));let hi=min(lo+1,size-1);let t=fract(pixel);
 let a=textureLoad(coast,lo,0);let b=textureLoad(coast,vec2i(hi.x,lo.y),0);let c=textureLoad(coast,vec2i(lo.x,hi.y),0);let d=textureLoad(coast,hi,0);
 let standing=vec4f(a.x,b.x,c.x,d.x);var levels=vec4f(a.x+a.y,b.x+b.y,c.x+c.y,d.x+d.y);var has=standing;var signed=standing;


 if(STILL){let fill=vec4f(a.w,b.w,c.w,d.w);levels=select(fill,levels,standing>vec4f(0.003));has=select(standing,vec4f(1),fill>vec4f(-1e29));signed=select(select(vec4f(-1),fill-vec4f(a.y,b.y,c.y,d.y),fill>vec4f(-1e29)),standing,standing>vec4f(0.003));}
 let weights=vec4f((1.0-t.x)*(1.0-t.y),t.x*(1.0-t.y),(1.0-t.x)*t.y,t.x*t.y)*step(vec4f(0.003),has);
 let total=dot(weights,vec4f(1));let surface=select(frame.settings.y,dot(weights,levels)/max(0.0001,total),total>0.0001);




 if(!STILL){signed=select(select(vec4f(-1),vec4f(surface)-vec4f(a.y,b.y,c.y,d.y),total>0.0001),standing,standing>vec4f(0.003))-vec4f(0.003);}
 let h=select(vec4f(surface),levels,has>vec4f(0.003));
 let dx=mix(h.y-h.x,h.w-h.z,t.y)/max(0.0001,frame.flow.y);let dz=mix(h.z-h.x,h.w-h.y,t.x)/max(0.0001,frame.flow.z);
 let depths=max(vec4f(0),vec4f(frame.settings.y)-vec4f(a.y,b.y,c.y,d.y));
 let indices=vec4u(u32(lo.y*size.x+lo.x),u32(lo.y*size.x+hi.x),u32(hi.y*size.x+lo.x),u32(hi.y*size.x+hi.x))+1u;

 let band=select(vec2f(0.65,2.4),SURF_SWASH,surfReady(u32(size.x*size.y)));
 let sea=smoothstep(vec4f(band.x),vec4f(band.y),depths)*vec4f(select(0.0,1.0,connected[indices.x]==0u),select(0.0,1.0,connected[indices.y]==0u),select(0.0,1.0,connected[indices.z]==0u),select(0.0,1.0,connected[indices.w]==0u));
 let ocean=mix(mix(sea.x,sea.y,t.x),mix(sea.z,sea.w,t.x),t.y);let gradient=vec2f(mix(sea.y-sea.x,sea.w-sea.z,t.y)/frame.flow.y,mix(sea.z-sea.x,sea.w-sea.y,t.x)/frame.flow.z);let edge=coastBlend(xz);
 let blend=vec3f(edge.xy*(1.0-ocean)-edge.z*gradient,edge.z*(1.0-ocean));
 return CoastalSample(mix(mix(a,b,t.x),mix(c,d,t.x),t.y),normalize(vec3f(-dx,1,-dz)),surface,blend,ocean,mix(mix(signed.x,signed.y,t.x),mix(signed.z,signed.w,t.x),t.y),total);
}










fn coastalReach(xz:vec2f,reach:f32)->vec2f {
 let size=vec2i(textureDimensions(coast));let cell=frame.coast.zw/vec2f(size);

 let far=reach+length(cell);let centre=vec2i(floor((xz-frame.coast.xy)/cell));let r=min(vec2i(ceil(vec2f(far)/cell)),vec2i(8));
 var best=1e30;var level=frame.settings.y;
 for(var z=-r.y;z<=r.y;z++){
  for(var x=-r.x;x<=r.x;x++){
   let p=centre+vec2i(x,z);if(any(p<vec2i(0))||any(p>=size)){continue;}
   let texel=textureLoad(coast,p,0);let away=length(frame.coast.xy+(vec2f(p)+0.5)*cell-xz);
   if(texel.x>0.003&&away<=far&&away<best){best=away;level=texel.x+texel.y;}
  }
 }
 return vec2f(level,select(0.0,1.0,best<1e29));
}
struct SurfHere {surf:Surf,weight:f32}

fn surfHere(xz:vec2f,sampleWidth:f32,foam:bool)->SurfHere {
 let size=vec2i(textureDimensions(coast));let field=surfField(xz,size);
 if(STILL||field.weight<=0.0){return SurfHere(Surf(vec3f(0),vec3f(0),vec3f(0),0.0,0.0,vec2f(0),0.0,vec2f(0),0.0,vec4f(0),0.0),0.0);}
 let uv=(xz-frame.coast.xy)/frame.coast.zw;let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let lo=vec2i(floor(pixel));let hi=min(lo+1,size-1);let t=fract(pixel);
 let ground=mix(mix(textureLoad(coast,lo,0).y,textureLoad(coast,vec2i(hi.x,lo.y),0).y,t.x),mix(textureLoad(coast,vec2i(lo.x,hi.y),0).y,textureLoad(coast,hi,0).y,t.x),t.y);
 return SurfHere(surfSample(xz,sampleWidth,frame.settings.y-ground,field,foam),field.weight*coastBlend(xz).z);
}







fn farSample(i:u32)->f32 {return frame.far[2u+i/4u][i%4u];}
fn farSea(xz:vec2f)->f32 {
 let on=frame.far[1];if(on.w<0.5){return 0.0;}
 let lo=frame.coast.xy;let hi=lo+frame.coast.zw;let sides=frame.far[0];
 let beyond=vec4f(lo.x-xz.x,xz.x-hi.x,lo.y-xz.y,xz.y-hi.y);
 let r=max(0.0,max(max(beyond.x*sides.x,beyond.y*sides.y),max(beyond.z*sides.z,beyond.w*sides.w)));
 let count=u32(on.y);let s=clamp(r/max(on.x,0.001),0.0,1.0)*f32(count-1u);let i=min(u32(floor(s)),count-1u);let j=min(i+1u,count-1u);
 let incoming=mix(farSample(i),farSample(j),s-f32(i));
 let m=max(max(beyond.x,beyond.y),max(beyond.z,beyond.w));
 let nearest=select(select(select(sides.w,sides.z,beyond.z==m),sides.y,beyond.y==m),sides.x,beyond.x==m);
 if(nearest<0.5||frame.flow.w<0.5){return incoming;}
 let size=vec2i(textureDimensions(coast));let uv=(clamp(xz,lo,hi)-lo)/frame.coast.zw;
 let pixel=clamp(uv*vec2f(size)-0.5,vec2f(0),vec2f(size-1));let a0=vec2i(floor(pixel));let a1=min(a0+1,size-1);let t=fract(pixel);
 let a=textureLoad(coast,a0,0);let b=textureLoad(coast,vec2i(a1.x,a0.y),0);let c=textureLoad(coast,vec2i(a0.x,a1.y),0);let d=textureLoad(coast,a1,0);
 let w=vec4f((1.0-t.x)*(1.0-t.y),t.x*(1.0-t.y),(1.0-t.x)*t.y,t.x*t.y);let depth=vec4f(a.x,b.x,c.x,d.x);
 let wet=w*smoothstep(vec4f(0.0),vec4f(0.5),depth);let total=dot(wet,vec4f(1));
 if(total<0.0001){return incoming;}
 let level=dot(wet,depth+vec4f(a.y,b.y,c.y,d.y))/total;
 return incoming+(level-frame.settings.y)*min(1.0,total/dot(w,vec4f(1)))/sqrt(1.0+r/max(on.z,1.0));
}
struct Surface {position:vec3f,normal:vec3f,crest:f32}
fn surface(xz:vec2f,sampleWidth:f32)->Surface {
 let far=farSea(xz);var p=vec3f(xz.x,frame.settings.y+far,xz.y);var tangent=vec3f(1,0,0);var binormal=vec3f(0,0,1);var crest=0.0;

 if(frame.far[1].w>0.5){tangent.y=(farSea(xz+vec2f(0.5,0))-far)*2.0;binormal.y=(farSea(xz+vec2f(0,0.5))-far)*2.0;}

 for(var j=0u;j<select(u32(frame.settings.w),0u,frame.sea.x>0.0);j++){
  let w=frame.waves[j];
  for(var component=0u;component<3u;component++){
   let wave=swell(w,xz,component,sampleWidth);let d=wave.direction;let a=wave.amplitude;

   let q=w.shape.x*0.9;let s=sin(wave.phase);let c=cos(wave.phase);
   p+=vec3f(q*a*d.x*c,a*s,q*a*d.y*c);
   let derivative=vec3f(-q*a*d.x*s,a*c,-q*a*d.y*s);
   tangent+=derivative*wave.gradient.x;binormal+=derivative*wave.gradient.y;
   crest=max(crest,smoothstep(0.75,0.98,s)*smoothstep(0.14,0.32,a*length(wave.gradient)));
  }
 }



 for(var n=0u;n<u32(frame.sea.x);n++){
  let w=frame.seaWaves[n];let theta=w.x*xz.x+w.y*xz.y+w.w;let r=theta-6.2831853*round(theta*0.15915494);
  let a=w.z*swellFilter(length(w.xy),sampleWidth);let s=sin(r);
  p.y+=a*cos(r);tangent.y-=a*w.x*s;binormal.y-=a*w.y*s;
 }
 if(inCoast(xz)){
  if(COAST_SURF){




   let e=0.01;let steps=array<vec2f,3>(vec2f(0),vec2f(e,0),vec2f(0,e));
   var weights:array<f32,3>;var shifted:array<vec3f,3>;var offset=vec3f(0);var surfCrest=0.0;
   for(var k=0u;k<3u;k++){
    let here=surfHere(xz+steps[k],sampleWidth,false);weights[k]=here.weight;shifted[k]=here.surf.offset*here.weight;
    if(k==0u){if(here.weight<=0.0){break;}offset=here.surf.offset;surfCrest=here.surf.crest;}
   }
   let w=weights[0];
   if(w>0.0){
    let base=vec3f(xz.x,frame.settings.y,xz.y);
    let wx=(weights[1]-w)/e;let wz=(weights[2]-w)/e;let ax=(shifted[1]-shifted[0])/e;let az=(shifted[2]-shifted[0])/e;
    tangent=tangent*(1.0-w)+vec3f(w,0,0)+(base-p)*wx+ax;binormal=binormal*(1.0-w)+vec3f(0,0,w)+(base-p)*wz+az;
    p=mix(p,base+offset,w);crest=mix(crest,surfCrest,w);
   }
  }
  let v=coastal(xz);let blend=v.blend;var level=v.surface;if(!STILL&&v.wet<=0.0001){level=coastalReach(xz,sampleWidth).x;}
  let shore=vec3f(xz.x,level,xz.y);let delta=shore-p;
  tangent=mix(tangent,vec3f(1,-v.normal.x/max(0.0001,v.normal.y),0),blend.z)+delta*blend.x;
  binormal=mix(binormal,vec3f(0,-v.normal.z/max(0.0001,v.normal.y),1),blend.z)+delta*blend.y;
  p=mix(p,shore,blend.z);
 }
 return Surface(p,normalize(cross(binormal,tangent)),crest);
}
struct Output {@builtin(position) clip:vec4f,@location(0) normal:vec3f,@location(1) world:vec3f,@location(2) crest:f32,@location(3) xz:vec2f}

@vertex fn vertex(@location(0) grid:vec2f,@location(1) sampleWidth:f32)->Output {
 var xz=grid;if(HORIZON){xz+=frame.grid.xy;}
 let v=surface(xz,sampleWidth);var clip=frame.camera*vec4f(v.position,1);if(HORIZON){clip.z=max(clip.z,0.000001*clip.w);}return Output(clip,v.normal,v.position,v.crest,xz);
}
fn linear(d:f32)->f32 {return frame.cameraData.x*frame.cameraData.y/(frame.cameraData.x+d*(frame.cameraData.y-frame.cameraData.x));}
fn refractionPixel(clip:vec4f)->vec2i {
 if(clip.w<=0.000001||any(abs(clip.xy)>=vec2f(clip.w))){return vec2i(-1);}
 let p=vec2i(frame.viewport.xy+(clip.xy/clip.w*vec2f(0.5,-0.5)+0.5)*frame.viewport.zw);
 if(any(p>=vec2i(frame.viewport.xy+frame.viewport.zw))){return vec2i(-1);}
 return p;
}


fn refractedScene(a:vec4f,b:vec4f,initial:f32)->vec4f {
 var p=refractionPixel(a+b*initial);
 for(var step=0;step<5;step++){
  if(p.x<0){break;}
  let d=textureLoad(depth,p,0);let denominator=b.z-d*b.w;
  if(d<=0.0||abs(denominator)<0.00000001){break;}
  let distance=(d*a.w-a.z)/denominator;
  if(distance<=0.0||distance>50.0){break;}
  let next=refractionPixel(a+b*distance);
  if(all(next==p)){return vec4f(textureLoad(opaque,p,0).rgb,distance);}
  p=next;
 }
 return vec4f(0,0,0,-1);
}
fn refractionBehind(clip:vec4f,p:vec2i)->bool {
 if(p.x<0){return false;}
 return textureLoad(depth,p,0)>clip.z/clip.w;
}

fn refractionBisect(a:vec4f,b:vec4f,lower:f32,upper:f32)->vec4f {
 var lo=lower;var hi=upper;
 for(var j=0;j<10;j++){
  let t=(lo+hi)*0.5;let at=a+b*t;
  if(refractionBehind(at,refractionPixel(at))){hi=t;}else{lo=t;}
 }

 let hit=refractedScene(a,b,hi);
 if(hit.w>=lower&&hit.w<=upper){return hit;}





 let at=a+b*hi;let q=refractionPixel(at);
 if(q.x>=0){let ray=linear(at.z/at.w);if(abs(linear(textureLoad(depth,q,0))-ray)<=max(0.05,0.02*ray)){return vec4f(textureLoad(opaque,q,0).rgb,hi);}}
 return vec4f(0,0,0,-1);
}
fn refractionCrossing(a:vec4f,b:vec4f)->vec4f {
 var lower=0.0;var upper=0.08;var wasBehind=false;
 for(var step=0;step<8;step++){
  let clip=a+b*upper;let p=refractionPixel(clip);


  var bisect=false;var last=false;var span=vec2f(0);var behind=false;
  if(p.x<0){





   if(wasBehind){break;}
   var lo=lower;var hi=upper;
   for(var j=0;j<10;j++){let t=(lo+hi)*0.5;if(refractionPixel(a+b*t).x<0){hi=t;}else{lo=t;}}
   let at=a+b*lo;let q=refractionPixel(at);
   if(q.x<0){break;}
   if(!refractionBehind(at,q)){
    if(textureLoad(depth,q,0)>0.0){return vec4f(textureLoad(opaque,q,0).rgb,lo);}
    break;
   }

   bisect=true;last=true;span=vec2f(lower,lo);
  }else{
   behind=refractionBehind(clip,p);
   if(behind&&!wasBehind){bisect=true;span=vec2f(lower,upper);}
  }
  if(bisect){
   let hit=refractionBisect(a,b,span.x,span.y);
   if(last||hit.w>=0.0){return hit;}
  }
  if(upper>=50.0){break;}
  wasBehind=behind;lower=upper;upper=min(50.0,upper*2.8);
 }
 return vec4f(0,0,0,-1);
}



fn ripplePcg(v:u32)->u32 {let s=v*747796405u+2891336453u;let w=((s>>((s>>28u)+4u))^s)*277803737u;return (w>>22u)^w;}
fn rippleGradient(cell:vec2i)->vec2f {
 let c=bitcast<vec2u>(cell);let angle=f32(ripplePcg(c.x+ripplePcg(c.y))>>8u)*3.7450703e-7;return vec2f(cos(angle),sin(angle));
}



fn noise(p:vec2f)->vec3f {
 let base=floor(p);let cell=vec2i(base);let f=p-base;
 let g00=rippleGradient(cell);let g10=rippleGradient(cell+vec2i(1,0));let g01=rippleGradient(cell+vec2i(0,1));let g11=rippleGradient(cell+vec2i(1,1));
 let r00=dot(g00,f);let r10=dot(g10,f-vec2f(1,0));let r01=dot(g01,f-vec2f(0,1));let r11=dot(g11,f-vec2f(1,1));
 let q=f*f*f*(10.0+f*(6.0*f-15.0));let dq=30.0*f*f*(1.0-f)*(1.0-f);
 let low=mix(r00,r10,q.x);let high=mix(r01,r11,q.x);
 let dlow=mix(g00,g10,q.x)+vec2f(dq.x*(r10-r00),0.0);let dhigh=mix(g01,g11,q.x)+vec2f(dq.x*(r11-r01),0.0);
 return vec3f(mix(low,high,q.y),mix(dlow,dhigh,q.y)+vec2f(0.0,dq.y*(high-low)));
}



fn foamLace(xz:vec2f,footprint:f32)->f32 {
 let fine=1.0-smoothstep(0.19,0.57,footprint);
 let detail=1.0-smoothstep(0.45,1.35,footprint);
 if(detail<=0.0){return 0.0;}
 let t=frame.settings.x;let q=xz+vec2f(-0.13,0.09)*t;
 let at=array<vec2f,2>(q*0.74,vec2f(dot(q,vec2f(0.8,-0.6)),dot(q,vec2f(0.6,0.8)))*2.3+vec2f(3.1,7.3));
 var layers:array<f32,2>;
 for(var k=0u;k<waterLoops(2u);k++){layers[k]=noise(at[k]).x;}
 return clamp(0.87-5.4*abs(layers[0]+layers[1]*0.45*fine),-1.0,1.0)*detail;
}
fn foamLaceCoverage(coverage:f32,lace:f32,contrast:f32)->f32 {
 let c=clamp(coverage,0.0,1.0);
 return c+min(c,1.0-c)*lace*contrast;
}
fn shorelineFilm(near:f32,lace:f32)->f32 {
 return foamLaceCoverage(0.5*smoothstep(0.04,0.3,near),lace,1.0);
}


fn surfReleaseArea(at:f32)->f32 {
 let x=fract(at);
 let lo=clamp(x-0.13,0.0,0.26);let hi=clamp(x-0.61,0.0,0.26);
 return floor(at)*0.48+(lo*lo-hi*hi)/0.52+max(x-0.39,0.0)-max(x-0.87,0.0);
}
fn surfRelease(at:f32,width:f32)->f32 {
 if(width>=1.0){return 0.48;}
 if(width<0.001){return clamp((0.37-abs(fract(at)-0.5))/0.26,0.0,1.0);}
 let begin=fract(at-0.5*width);
 return clamp((surfReleaseArea(begin+width)-surfReleaseArea(begin))/width,0.0,1.0);
}




fn surfSpots(xz:vec2f,heading:vec2f,section:vec4f,pixelX:vec2f,pixelY:vec2f)->vec2f {
 let alongRate=3.5*section.xy;let phaseRate=heading*(section.w*0.35);
 let dx=vec2f(dot(pixelX,alongRate),dot(pixelX,phaseRate));
 let dy=vec2f(dot(pixelY,alongRate),dot(pixelY,phaseRate));
 let footprint=abs(dx)+abs(dy);let detail=1.0-smoothstep(0.3,1.0,length(footprint));
 let coordinates=vec2f(dot(xz,alongRate),section.z*0.35);
 var roller=0.66;
 if(detail>0.0){roller=mix(roller,smoothstep(-0.4,0.1,surfNoise(coordinates)),detail);}
 let warp=0.18*surfNoise(coordinates*vec2f(0.55,1.0)+vec2f(4.8,2.3));

 let travel=surfRelease(coordinates.x+warp,1.297*footprint.x+0.54*footprint.y);
 return vec2f(roller,travel);
}




fn surfTrail(progress:f32,release:f32,width:f32)->f32 {
 let edge=max(0.015,0.5*width);
 return release*(1.0-smoothstep(release-edge,release+edge,progress));
}





struct NoiseLayer {basis:mat2x2f,scale:vec2f,at:vec2f,detail:f32}
fn rippleLayerAt(xz:vec2f,turn:vec2f,scale:vec2f,drift:vec2f,offset:vec2f,pixelX:vec2f,pixelY:vec2f)->NoiseLayer {
 let w=frame.waves[0].wave.xy;let along=vec2f(w.x*turn.x-w.y*turn.y,w.x*turn.y+w.y*turn.x);let across=vec2f(-along.y,along.x);
 let basis=mat2x2f(along,across);let local=transpose(basis);
 let width=max(length((local*pixelX)*scale),length((local*pixelY)*scale));
 let detail=1.0-smoothstep(0.25,1.0,width);
 return NoiseLayer(basis,scale,(local*xz)*scale+frame.settings.x*drift+offset,detail);
}
fn rippleLayerSlope(o:NoiseLayer,noise:vec2f)->vec2f {
 if(o.detail<=0.0){return vec2f(0);}
 let n=noise*o.scale;
 return (o.basis*n)*o.detail;
}

fn shortWaveSlope(p:vec2f,pixelX:vec2f,pixelY:vec2f,k:vec2f,height:f32,warp:vec3f)->vec2f {
 let gradient=k+warp.yz;
 let width=max(abs(dot(gradient,pixelX)),abs(dot(gradient,pixelY)));
 let keep=1.0-smoothstep(0.9,3.14159265,width);
 let phase=dot(k,p)-sqrt(9.81*length(k))*frame.settings.x+warp.x;
 return gradient*(height*cos(phase)*keep);
}







var<private> resolvedShort:f32;
fn shortWind(chop:f32)->f32 {let u=16.0*chop;return u*sqrt((0.8+0.065*u)*1e-3);}
fn shortSaturation(k:f32,friction:f32)->f32 {
 let c=sqrt(9.81/k+7.4e-5*k);let m=0.01*(1.0+select(1.0,3.0,friction>0.23)*log(max(friction,1e-4)/0.23));
 let r=k/370.0-1.0;return 0.5*max(m,0.0)*(0.23/c)*exp(-0.25*r*r);
}



fn shortOctaveAt(xz:vec2f,turn:vec2f,k:f32,offset:vec2f,pixelX:vec2f,pixelY:vec2f)->NoiseLayer {
 let w=frame.waves[0].wave.xy;let along=vec2f(w.x*turn.x-w.y*turn.y,w.x*turn.y+w.y*turn.x);let across=vec2f(-along.y,along.x);
 let basis=mat2x2f(along,across);let local=transpose(basis);

 let s=k/3.77;let scale=vec2f(s,0.55*s);
 let width=max(length((local*pixelX)*scale),length((local*pixelY)*scale));
 let detail=1.0-smoothstep(0.25,1.0,width);
 let c=sqrt(9.81/k+7.4e-5*k);
 return NoiseLayer(basis,scale,(local*xz)*scale+frame.settings.x*vec2f(-c,0.12*c)*scale+offset,detail);
}
fn shortOctaveSlope(o:NoiseLayer,k:f32,friction:f32,noise:vec2f)->vec3f {
 if(o.detail<=0.0){return vec3f(0);}
 let variance=shortSaturation(k,friction)*0.6931472;

 let s=k/3.77;let h=sqrt(variance/1.3025)/(0.62*s);
 let n=noise*o.scale;
 return vec3f((o.basis*n)*(h*o.detail),variance*o.detail*o.detail);
}
















fn waterLoops(n:u32)->u32 {return n+u32(frame.sea.z);}
fn fresnel(cosine:f32)->f32 {return 0.02+0.98*pow(1.0-clamp(cosine,0.0,1.0),5.0);}
fn landNearby(xz:vec2f)->f32 {
 let size=vec2f(textureDimensions(coast));var land=0.0;
 for(var r=1;r<=3;r++){
  for(var a=0;a<6;a++){
   let angle=f32(a)*1.0471976+f32(r)*0.52;let p=xz+vec2f(cos(angle),sin(angle))*f32(r)*1.2*frame.settings.z;
   let uv=(p-frame.coast.xy)/frame.coast.zw;
   if(all(uv>=vec2f(0))&&all(uv<vec2f(1))&&textureLoad(coast,vec2i(uv*size),0).y>frame.settings.y-0.3){land+=1.0/f32(r);}
  }
 }
 return land/11.0;
}
fn whitecap(xz:vec2f,footprint:f32)->f32 {
 let amount=frame.grid.z;if(amount<=0.0){return 0.0;}
 var crest=0.0;
 var trail=0.0;
 var variance=${Ns*Ns};



 if(frame.sea.x>0.0&&frame.settings.w>0.0){
  let rows=u32(frame.sea.x);let used=min(rows,64u);let weight=sqrt(f32(rows)/f32(used));
  for(var n=0u;n<waterLoops(used);n++){
   let w=frame.seaWaves[n];let k=length(w.xy);let theta=w.x*xz.x+w.y*xz.y+w.w-0.4;let r=theta-6.2831853*round(theta*0.15915494);
   let steep=w.z*k*weight*swellFilter(k,max(footprint*2.0,0.05));
   crest+=steep*cos(r);trail-=steep*sin(r);variance+=0.5*steep*steep;
  }
 }
 for(var j=0u;j<select(u32(frame.settings.w),0u,frame.sea.x>0.0);j++){

  var wave=frame.waves[j];wave.shape.w=1.0;
  for(var c=0u;c<3u;c++){
   let s=swell(wave,xz,c,max(footprint*2.0,0.05));let steep=s.amplitude*length(s.gradient);
   crest+=steep*sin(s.phase-0.4);trail+=steep*cos(s.phase-0.4);
   let slope=s.amplitude*wave.wave.w*swellComponent(c).y;
   variance+=0.56*slope*slope;
  }
 }



 for(var n=0u;n<u32(frame.sea.x);n++){
  let sw=frame.seaWaves[n];let k=length(sw.xy);let theta=sw.x*xz.x+sw.y*xz.y+sw.w;
  let r=theta-0.4-6.2831853*round((theta-0.4)*0.15915494);
  let steep=sw.z*k*swellFilter(k,max(footprint*2.0,0.05));
  crest+=steep*cos(r);trail-=steep*sin(r);variance+=0.56*steep*steep;
 }
 let w=frame.waves[0].wave.xy;let q=vec2f(dot(xz,w),dot(xz,vec2f(-w.y,w.x)));let t=frame.settings.x;
 let detail=1.0-smoothstep(0.3,1.5,footprint);
 let at=array<vec2f,6>(q*vec2f(0.32,0.7)+vec2f(-t*0.35,0),q*vec2f(1.3,2.9)+vec2f(-t*0.8,5.1),q*vec2f(0.75,1.3)+vec2f(-t*0.6,2.3),
  q*vec2f(2.1,2.7)+vec2f(-t*0.9,7.7),q*vec2f(0.16,2.2)+vec2f(-t*0.45,3.7),q*vec2f(0.06,1.4)+vec2f(-t*0.5,0));
 var layers:array<f32,6>;
 for(var k=0u;k<waterLoops(6u);k++){layers[k]=noise(at[k]).x;}
 let patches=layers[0]+layers[1]*0.5*detail;
 let threshold=select(mix(0.42,0.16,amount),sqrt(variance)*frame.foam.x,frame.foam.x>0.0);


 let earlier=select(max(crest,trail),length(vec2f(crest,trail)),min(crest,trail)>0.0);
 let wake=smoothstep(-0.02,0.07,earlier+patches*0.08-threshold);
 let broke=smoothstep(0.0,0.07,earlier+patches*0.08-threshold);





 let widen=0.16*amount*broke;
 let over=crest+patches*0.08-threshold+(layers[5]+layers[4]*0.5)*(0.045+widen)*1.4*broke;


 let core=pow(smoothstep(-0.02-widen,0.07,over),1.25);
 let bubbles=layers[2]+layers[3]*0.5;
 let streak=layers[4];
 let broken=smoothstep(-0.55,0.3,bubbles*0.8+streak*0.7+core*0.8-0.3);


 let marble=1.0-0.45*amount*(1.0-core*core)*smoothstep(-0.15,0.5,layers[2]*0.7+layers[5]*0.6);
 let caps=core*mix(0.85+0.15*core,broken*(0.55+0.45*core),detail)*marble;



 let streaks=max(sqrt(wake)*amount*amount*smoothstep(0.25,0.55,layers[5])*0.25,
  broke*amount*amount*amount*smoothstep(-0.05,0.55,layers[5]+layers[4]*0.3)*0.4)*detail;
 return caps+(1.0-caps)*streaks;
}



fn seaGlint(n:vec3f,v:vec3f,l:vec3f,rough:f32)->f32 {
 let nl=clamp(dot(n,l),0.0,1.0);let nv=clamp(dot(n,v),0.001,1.0);
 let h=(v+l)/max(0.0001,length(v+l));let nh=clamp(dot(n,h),0.0,1.0);let vh=clamp(dot(v,h),0.0,1.0);
 let alpha=rough*rough;let a2=alpha*alpha+max(0.0,frame.foam.y-${Is}*resolvedShort);let denominator=${uo(`n`,`h`)};let d=a2/(3.14159265*denominator*denominator);let k=(rough+1.0)*(rough+1.0)*0.125;
 let g=nv/(nv*(1.0-k)+k)*nl/max(0.001,nl*(1.0-k)+k);
 return d*g*fresnel(vh)/max(0.004,4.0*nv);
}
fn directionalGlint(light:Light,n:vec3f,v:vec3f,rough:f32)->vec3f {
 if(light.direction.w<=0.0){return vec3f(0);}
 return light.radiance.rgb*light.direction.w*seaGlint(n,v,light.direction.xyz,rough);
}


${co}



fn aboveHorizon(uv:vec2f)->vec2f {return vec2f(uv.x,min(uv.y,0.5-0.5/f32(textureDimensions(environment).y)));}
fn skyTap(direction:vec3f,horizon:f32,turn:f32)->vec3f {
 let d=normalize(vec3f(direction.x,max(horizon,direction.y),direction.z));
 return textureSampleLevel(environment,skySampler,aboveHorizon(seaSkyUv(d,turn)),0.0).rgb;
}
fn skyLobe(direction:vec3f,rough:f32,horizon:f32,turn:f32)->vec3f {
 let r=normalize(vec3f(direction.x,max(max(1e-6,horizon),direction.y),direction.z));
 let across=normalize(cross(select(vec3f(0,1,0),vec3f(1,0,0),r.y>0.999),r));
 let up=cross(r,across);
 let width=rough*rough*1.41421356;
 let at=array<vec3f,5>(r,r+across*width,r-across*width,r+up*width,r-up*width);
 var taps:array<vec3f,5>;
 for(var k=0u;k<waterLoops(5u);k++){taps[k]=skyTap(at[k],horizon,turn);}
 return taps[0]*0.5+(taps[1]+taps[2]+taps[3]+taps[4])*0.125;
}
fn reflectionRay(r:vec3f)->vec3f {return normalize(vec3f(r.x,max(0.02,r.y),r.z));}
fn incidentSky(direction:vec3f,rough:f32)->vec3f {
 if(frame.color.w>0.5&&hdrSkyScale()>0.0){return skyLobe(direction,rough,0.0,hdrSkyTurn())*hdrSkyScale();}
 let r=reflectionRay(direction);
 if(frame.color.w>0.5){let uv=aboveHorizon(seaSkyUv(r,0.0));let spread=vec2f(rough*0.035,0);return textureSampleLevel(environment,skySampler,uv,0).rgb*0.5+(textureSampleLevel(environment,skySampler,uv-spread,0).rgb+textureSampleLevel(environment,skySampler,uv+spread,0).rgb)*0.25;}
 return mix(vec3f(0.18,0.27,0.32),vec3f(0.035,0.10,0.20),sqrt(max(0.0,r.y)))*frame.radiance.rgb*(0.015+min(1.0,frame.sun.w*0.15));
}




fn skyAmbient()->f32 {
 let at=array<vec3f,2>(vec3f(0.866,0.5,0),vec3f(0.5,0.866,0));
 var sky:array<vec3f,2>;
 for(var k=0u;k<waterLoops(2u);k++){sky[k]=incidentSky(at[k],0.4);}
 let a=sky[0];let b=sky[1];
 return clamp(dot((a+b)*0.5,vec3f(0.2126,0.7152,0.0722))/0.02,0.0,1.0);
}
fn foamSky()->vec3f {
 var sum=vec3f(0);
 for(var k=0u;k<8u;k++){let a=f32(k)*0.78539816;let up=select(0.5,0.8660254,(k&1u)==1u);let side=sqrt(1.0-up*up);sum+=incidentSky(vec3f(cos(a)*side,up,sin(a)*side),0.4);}
 return sum*0.125;
}
fn foamLight(deep:vec3f,n:vec3f,xz:vec2f,amount:f32,footprint:f32,fine:f32,sky:vec3f,sun:vec3f,toward:vec3f)->vec3f {
 let t=frame.settings.x;
 let at=array<vec2f,2>(xz*1.9+vec2f(t*0.07,-t*0.05),xz*4.7+vec2f(-t*0.11,3.3));
 var layers:array<vec3f,2>;
 for(var k=0u;k<waterLoops(2u);k++){layers[k]=noise(at[k]);}
 let a=layers[0];let b=layers[1];
 let detail=(1.0-smoothstep(0.15,0.6,footprint))*min(1.0,amount*1.5);
 let slope=(a.yz*(1.9*0.08)+b.yz*(4.7*0.03*fine))*detail;
 let lump=normalize(n-vec3f(slope.x,0.0,slope.y));
 let seen=mix(FOAM_OPEN,clamp(FOAM_OPEN+(a.x*0.6+b.x*0.4*fine)*0.45,0.75,1.0),detail);
 let layer=exp(-FOAM_DEPTH*amount);let albedo=deep*(1.0-layer)/(vec3f(1.0)-deep*deep*layer);
 return albedo*(sky*(0.5+0.5*lump.y)*seen+sun*max(dot(lump,toward),0.0)/3.14159265);
}

fn hdrDiffuse()->vec3f {
 var sum=vec3f(0);
 for(var k=0u;k<8u;k++){


  let upSquared=select(0.25,0.75,(k&1u)==1u);let up=sqrt(upSquared);let side=sqrt(1.0-up*up);let a=f32(k)*0.78539816;
  sum+=skyTap(vec3f(cos(a)*side,up,sin(a)*side),0.0,hdrSkyTurn());
 }
 return sum*(0.125*hdrSkyScale());
}
fn skyColorBase(direction:vec3f,rough:f32)->vec3f {
 if(frame.color.w>0.5&&hdrSkyScale()<=0.0){return skyLobe(direction,rough,0.02,0.0);}
 return incidentSky(direction,rough);
}
fn skyColor(direction:vec3f,rough:f32)->vec3f {return skyColorBase(direction,rough);}
struct Result {@location(0) color:vec4f,@location(1) foam:vec4f,@location(2) reactive:vec4f,@location(3) surface:vec4f}
${lo}
@fragment fn fragment(i:Output)->Result{
 let pixel=vec2i(i.clip.xy);let waterDistance=linear(i.clip.z);let sceneDepth=textureLoad(depth,pixel,0);
 var gap=50.0;if(sceneDepth>0){gap=max(0.0,linear(sceneDepth)-waterDistance)*abs(frame.eye.y-i.world.y)/max(0.0001,waterDistance);}
 var movement=i.crest;let isCoast=inCoast(i.xz);var refraction=1.0;var dry=false;var river=false;var open=1.0;
 if(frame.flow.w>0.5){
  let sample=coastal(i.xz);let v=sample.water;refraction=coastBlend(i.xz).z;

  let outside=max(max(frame.coast.xy-i.xz,i.xz-frame.coast.xy-frame.coast.zw),vec2f(0));let bed=max(0.0,i.world.y-v.y)+length(outside)*0.35;
  gap=mix(gap,min(gap,bed),select(sample.ocean,1.0,isCoast));
  if(isCoast){dry=sample.edge<=0.0;gap=mix(gap,v.x,sample.blend.z);movement=mix(movement,v.z,sample.blend.z);river=STILL&&v.y>frame.settings.y;open=1.0-sample.blend.z;}
 }
 let pixelX=dpdx(i.world.xz);let pixelY=dpdy(i.world.xz);
 let surfDx=dpdx(i.xz);let surfDy=dpdy(i.xz);
 let footprint=max(length(pixelX),length(pixelY));

 let contactRadius=max(0.03,frame.settings.z);
 let contactGap=gap;
 let edge=clamp(fwidth(min(contactGap,contactRadius))*1.5,0.015,contactRadius*0.5);
 let normalWidth=length(fwidth(i.normal));
 let grainDetail=1.0-smoothstep(0.25,1.0,footprint*2.4);var grain=0.5;

 if(grainDetail>0){grain=0.5+noise(i.world.xz*2.4+vec2f(frame.settings.x*0.22,0)).x*grainDetail;}






 var surfing=0.0;var surfZone=0.0;var surfFoam=0.0;var murk=0.0;var coastalLace=0.0;
 if(isCoast&&!river){coastalLace=foamLace(i.world.xz,footprint);}
 if(COAST_SURF&&isCoast&&!river){
  let here=surfHere(i.xz,footprint,true);surfing=here.weight*here.surf.breaking;surfZone=here.weight*here.surf.zone;
  if(surfing>0.0){
   let spots=surfSpots(i.xz,here.surf.heading,here.surf.foamSection,surfDx,surfDy);
   let roller=foamLaceCoverage(here.surf.foam.x*spots.x,coastalLace,0.42);
   let across=here.surf.heading*(2.0*here.surf.foamSection.w);
   let width=abs(dot(surfDx,across))+abs(dot(surfDy,across));
   let taper=surfTrail(here.surf.trailProgress,spots.y,width);
   let trail=foamLaceCoverage(0.72*here.surf.foam.y*taper,coastalLace,1.0);
   surfFoam=(roller+trail*(1.0-roller))*here.weight;
  }
  murk=here.weight*max(here.surf.breaking,here.surf.stir);
 }
 let outsideSurf=1.0-smoothstep(0.0,0.3,surfZone);
 var shore=(1.0-smoothstep(0.0,max(frame.settings.z*0.5,edge*2.0),max(0.0,contactGap+(grain-0.5)*0.08)))*outsideSurf;
 if(isCoast){shore=foamLaceCoverage(shore*0.78,coastalLace,1.0);}
 let pattern=mix(mix(0.45,1.0,frame.foam.z),1.0,grain);let caps=frame.grid.z;
 let fresh=clamp((select(shore,0.0,river)*SHORE_FOAM+movement*(0.9+0.9*caps))*pattern,0.0,1.0);
 var foam=max(fresh,surfFoam);if(frame.flow.w<0.5&&frame.sea.w>=0.0){foam=max(foam,textureLoad(history,pixel,0).r*exp(-frame.sea.w*3.0)*shore);}
 if(caps>0.0&&!river){
  var lines=0.0;


  if(isCoast){lines=shorelineFilm(landNearby(i.world.xz),coastalLace)*outsideSurf;}
  foam=max(foam,max(whitecap(i.world.xz,footprint)*open,lines*caps));
 }
 var shown=foam;if(frame.foam.z>0.0){shown=pow(foam,1.0-0.4*frame.foam.z);}
 var ripple=vec3f(0);

 if(footprint<13.334){


 let p=i.world.xz;
 let ripples=array<NoiseLayer,5>(rippleLayerAt(p,vec2f(0.98200,0.18886),vec2f(0.22,0.16),vec2f(-0.09,0.03),vec2f(0),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.93233,-0.36162),vec2f(0.57,0.42),vec2f(-0.17,-0.06),vec2f(3.17,9.23),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.86281,0.50553),vec2f(1.8,0.65),vec2f(-0.5,0.12),vec2f(0),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.75836,-0.65183),vec2f(3.4,1.9),vec2f(-0.7,0.2),vec2f(7.13,3.71),pixelX,pixelY),
  rippleLayerAt(p,vec2f(0.99619,-0.08716),vec2f(0.11,0.075),vec2f(-0.3,0.05),vec2f(1.9,6.4),pixelX,pixelY));
 var rippleNoise:array<vec2f,5>;
 for(var k=0u;k<waterLoops(5u);k++){rippleNoise[k]=vec2f(0);if(ripples[k].detail>0.0){rippleNoise[k]=noise(ripples[k].at).yz;}}
 let slope=rippleLayerSlope(ripples[0],rippleNoise[0])*0.186
  +rippleLayerSlope(ripples[1],rippleNoise[1])*0.062
  +rippleLayerSlope(ripples[2],rippleNoise[2])*0.0112
  +rippleLayerSlope(ripples[3],rippleNoise[3])*0.0037;
 let chop=frame.grid.w;
 let windSea=rippleLayerSlope(ripples[4],rippleNoise[4])*0.5;
 let w=frame.waves[0].wave.xy;let basis=mat2x2f(w,vec2f(-w.y,w.x));let local=transpose(basis);let q=local*p;

 var shortWaves=vec2f(0);var gain=1.0;
 if(chop>0.0){
  let scale=vec3f(1.0,0.041,0.073);
  let windPatch=noise(q*scale.yz-vec2f(frame.settings.x*0.095,0))*scale;
  let gust=smoothstep(-0.48,0.48,windPatch.x);
  gain=mix(1.0,mix(0.4,1.6,gust),sqrt(chop));
  let dx=local*pixelX;let dy=local*pixelY;
  let a=shortWaveSlope(q,dx,dy,vec2f(1.48,0.81),0.060,windPatch*4.1);
  let b=shortWaveSlope(q,dx,dy,vec2f(1.63,-2.21),0.029,vec3f(2.1,0,0)-windPatch*3.4);
  shortWaves=(basis*(a+b))*(chop*gain*(1.0-smoothstep(7.0,13.333334,footprint)));
 }
 var capillary=vec2f(0);
 if(chop>0.0&&footprint<0.16){
  let u=shortWind(chop);
  let octaves=array<NoiseLayer,5>(shortOctaveAt(p,vec2f(0.99255,0.12187),25.0,vec2f(0.37,5.1),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.95630,-0.29237),48.0,vec2f(8.3,1.9),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.89879,0.43837),92.0,vec2f(2.6,7.7),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.78801,-0.61566),177.0,vec2f(6.1,3.3),pixelX,pixelY),
   shortOctaveAt(p,vec2f(0.68200,0.73135),340.0,vec2f(4.4,9.6),pixelX,pixelY));
  var n:array<vec2f,5>;
  for(var k=0u;k<waterLoops(5u);k++){n[k]=vec2f(0);if(octaves[k].detail>0.0){n[k]=noise(octaves[k].at).yz;}}
  let o=shortOctaveSlope(octaves[0],25.0,u,n[0])+shortOctaveSlope(octaves[1],48.0,u,n[1])
   +shortOctaveSlope(octaves[2],92.0,u,n[2])+shortOctaveSlope(octaves[3],177.0,u,n[3])
   +shortOctaveSlope(octaves[4],340.0,u,n[4]);
  capillary=o.xy;resolvedShort=o.z*gain*gain;
 }
 let agitated=(slope*(1.0+3.0*chop)+windSea*chop)*gain+shortWaves+capillary*gain;
 ripple=vec3f(-agitated.x,0,-agitated.y)*(1.0-shown);
 }
 let n=normalize(i.normal+ripple);


 let normalDx=dpdx(n);let normalDy=dpdy(n);
 let variance=(dot(normalDx,normalDx)+dot(normalDy,normalDy))/12.0;

 if(dry){discard;}
 let v=normalize(frame.eye.xyz-i.world);let nv=clamp(dot(n,v),0.001,1.0);


 var optical=min(50.0,gap/max(0.15,abs(v.y)));var opticalGap=gap;
 let hdr=hdrSkyScale()>0.0;
 var irradiance=vec3f(0);
 var ambient=frame.eye.w;
 if(hdr){irradiance=hdrDiffuse();ambient*=clamp(dot(irradiance,vec3f(0.2126,0.7152,0.0722))/0.02,0.0,1.0);}
 else{ambient*=skyAmbient();}

 let diffuse=select(vec3f(ambient),irradiance*(frame.eye.w/0.18),hdr);
 var bottom=vec3f(0.28,0.25,0.17)*(diffuse+frame.radiance.rgb*frame.sun.w*0.12);




 let seeThrough=BLEND_UNDER&&frame.radiance.w<=0.5&&frame.flow.w<0.5&&sceneDepth>0.0;
 if(seeThrough){bottom=vec3f(0);}
 if(frame.radiance.w>0.5&&refraction>0.0){
  let bent=refract(-v,n,0.75187970);
  let a=frame.camera*vec4f(i.world,1);let b=frame.camera*vec4f(bent,0);
  var hit=refractedScene(a,b,min(50.0,gap/max(0.05,-bent.y)));
  if(hit.w<0.0){hit=refractionCrossing(a,b);}
  if(hit.w>0.0){
   bottom=mix(bottom,hit.rgb,refraction);
   optical=mix(optical,hit.w,refraction);opticalGap=mix(gap,max(0.0,-bent.y*hit.w),refraction);
  }else if(frame.flow.w<0.5){

   optical=50.0;opticalGap=50.0;
  }
 }
 let transmission=exp(-(vec3f(0.38,0.10,0.045)+vec3f(1.4,1.3,1.5)*murk)*optical);
 let nl=clamp(dot(n,frame.sun.xyz),0.0,1.0);
 let baseRough=clamp(max(frame.foam.w,0.12+normalWidth*0.6+footprint*0.025),frame.foam.w,max(0.4,frame.foam.w));
 let alpha=baseRough*baseRough;
 let rough=min(sqrt(sqrt(alpha*alpha+2.0*variance)),max(0.55,frame.foam.w));


 let reflectedY=reflect(-v,n).y;
 let skyVisible=1.0-0.34*smoothstep(0.0,0.18+1.41421356*rough*rough,-reflectedY);
 let reflection=fresnel(nv)*mix(1.0,skyVisible,open);
 let glint=directionalGlint(frame.lights[0],n,v,rough)+directionalGlint(frame.lights[1],n,v,rough);

 var shade=1.0;if(foam>0.002||max(glint.x,max(glint.y,glint.z))>0.002){shade=waterShadow(i.world);}
 let shallowBand=select(0.0,1.0-smoothstep(0.0,frame.shallow.w,opticalGap),frame.shallow.w>0.0);
 let bodyLight=diffuse+frame.radiance.rgb*nl*frame.sun.w*0.12;
 let body=bottom*transmission+frame.color.rgb*(vec3f(1)-transmission)*bodyLight+(frame.shallow.rgb-frame.color.rgb)*shallowBand*(vec3f(1)-transmission)*bodyLight;



 let foamAlbedo=FOAM_ALBEDO;
 var foamColor=vec3f(0);
 if(shown>0.002){
  var skyLight=vec3f(ambient);if(hdr){skyLight=max(irradiance,skyLight);}else{skyLight=max(foamSky(),skyLight);}
  foamColor=foamLight(foamAlbedo,n,i.world.xz,shown,footprint,grainDetail,skyLight,frame.radiance.rgb*frame.sun.w*shade,frame.sun.xyz);
 }
 var color=mix(body,skyColor(reflect(-v,n),rough),reflection)+glint*shade;
 color=mix(color,foamColor,shown);



 var through=0.0;
 if(seeThrough){through=(1.0-reflection)*(1.0-shown)*dot(transmission,vec3f(0.2126,0.7152,0.0722));
  if(frame.cameraData.w<0.5){through=pow(through,1.0/2.2);}}
 if(frame.cameraData.w<0.5){color=toDisplay(color);}



 var travel=0.6;
 for(var j=0u;j<u32(frame.settings.w);j++){travel=max(travel,sqrt(9.81/max(frame.waves[j].wave.w,1e-4)));}
 let reactive=smoothstep(0.25,1.0,travel*frame.cameraData.z/max(footprint,1e-6));

 return Result(vec4f(color,1.0-through),vec4f(foam,0,0,1),vec4f(reactive,0,0,1),vec4f(1,0,0,1));
}`,Gs={color:{srcFactor:`one`,dstFactor:`one-minus-src-alpha`,operation:`add`},alpha:{srcFactor:`one`,dstFactor:`one-minus-src-alpha`,operation:`add`}},Ks=`@fragment fn fragment(i:Output)->Result{`,qs=/var color=mix\(body,skyColor\(reflect\(-v,n\),rough\),reflection\)\+glint\*shade;[\s\S]*return Result\(vec4f\(color,1\.0-through\),vec4f\(foam,0,0,1\),vec4f\(reactive,0,0,1\),vec4f\(1,0,0,1\)\);/;function Js(e){let t=`let v=surface(xz,sampleWidth);var clip=frame.camera*vec4f(v.position,1);if(HORIZON){clip.z=max(clip.z,0.000001*clip.w);}return Output(clip,v.normal,v.position,v.crest,xz);`,n=`if(dry){discard;}`;if(!e.includes(t)||!e.includes(n))throw va(`unsupported`,`Water horizon depth needs the unclipped surface and dry-fragment anchors; update its shader edit`);return e.replace(t,`if(sampleWidth<0.0){
        let p=vec3f(xz.x,frame.settings.y,xz.y);let clip=frame.camera*vec4f(p,1);
        return Output(vec4f(clip.xy,0.0,clip.w),vec3f(0,1,0),p,0.0,xz);
       }
       let v=surface(xz,sampleWidth);
       return Output(frame.camera*vec4f(v.position,1),v.normal,v.position,v.crest,xz);`).replace(n,`if(i.clip.z==0.0&&(frame.camera*vec4f(i.world,1)).z>0.0){discard;}\n ${n}`)}var Ys=/struct MargoSSR \{\s*@location\(0\) specular:vec4f,\s*@location\(1\) weight:vec4f,\s*@location\(2\) normal:vec4f\s*\}/;function Xs(e,t){let n=Ys.test(t)?`let keep=reflection*(1.0-shown);_=body;_=glint*shade;return MargoSSR(vec4f(skyColor(reflect(-v,n),rough)*keep,rough),vec4f(vec3f(keep),1),vec4f(n*0.5+0.5,1));`:`_=body;_=glint*shade;_=reflection;${t.includes(`var<private> margoPosition`)?`margoPosition=i.world;`:``}return margoSSR(n,v,mix(frame.color.rgb,foamColor,shown),0.0,rough);`,r=e.replace(Ks,`@fragment fn fragment(i:Output)->MargoSSR{`).replace(qs,n);if(!r.includes(`->MargoSSR{`)||!/return (MargoSSR|margoSSR)\(/.test(r))throw va(`unsupported`,`Water capture needs the water fragment; its shader changed`);return t+r}var Zs=`if(frame.cameraData.w<0.5){color=toDisplay(color);}`,Qs=`let fogA=fogAmount(i.world);if(frame.cameraData.w<0.5){let mapped=mix(pbrNeutral(max(color,vec3f(0))),margoFog.color.rgb,fogA);color=select(mapped*12.92,1.055*pow(mapped,vec3f(1.0/2.4))-0.055,mapped>=vec3f(0.0031308));}else{color=mix(color,margoFog.color.rgb,fogA);}`;function $s(e){if(e.split(Zs).length!==2)throw va(`unsupported`,`Water fog needs the water fragment it was written for; update its fog edit`);return e.replace(Zs,Qs)+$o(0,8)}var ec=`
fn waterShadow(p:vec3f)->f32 {return 1.0;}`,tc=`
fn waterShadow(p:vec3f)->f32 {return shadowVisibility(p,vec3f(0,1,0));}`,nc=`
@group(0) @binding(0) var sceneDepth:texture_depth_2d;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
 let p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);
}
@fragment fn fragment(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {return textureLoad(sceneDepth,vec2i(p.xy),0);}
`,rc=0;function ic(e,t){if(typeof e!=`number`||!(e>=0&&e<=1))throw J(`unsupported`,`Invalid water ${t}; use a number from 0 to 1`,`ocean`);return e}var ac=1e7,oc=class e{coreRequirement=Pe(`1.0.0`,import.meta.url);constructor(e={}){this.options=e,this.attachment={view:void 0,loadOp:`load`,storeOp:`store`},this.foamAttachment={view:void 0,loadOp:`clear`,storeOp:`store`,clearValue:{r:0,g:0,b:0,a:0}},this.depthAttachment={view:void 0,depthLoadOp:`load`,depthStoreOp:`store`,stencilReadOnly:!0},this.reactiveAttachment={view:void 0,loadOp:`clear`,storeOp:`store`,clearValue:{r:0,g:0,b:0,a:0}},this.surfaceAttachment={view:void 0,loadOp:`clear`,storeOp:`store`,clearValue:{r:0,g:0,b:0,a:0}},this.presentation={colorAttachments:[this.attachment,this.foamAttachment,this.reactiveAttachment,this.surfaceAttachment],depthStencilAttachment:this.depthAttachment},this.copiedDepth={view:void 0,depthClearValue:0,depthLoadOp:`clear`,depthStoreOp:`store`,stencilReadOnly:!0},this.depthPresentation={colorAttachments:[],depthStencilAttachment:this.copiedDepth},this.copyKey=``,this.copyBuilt=-1,this.colorSource={texture:void 0},this.colorTarget={texture:void 0},this.colorSize={width:1,height:1,depthOrArrayLayers:1},this.views=new wa(()=>({foam:[],foamViews:[],current:0,foamInterval:-1,groups:[],resources:[],drawn:0,built:-1,captureGroups:new Map}),e=>{for(let t of e.foam)t.destroy();e.reactive?.destroy(),e.surface?.destroy(),e===this.drawnView&&(this.drawnView=void 0)}),this.built=0,this.shaderCode=``,this.effectBindings=[],this.vertexBindings=[],this.captures=new Map,this.disposers=new Set,this.name=`water:`+ ++rc,this.count=0,this.format=``,this.seconds=0,this.values=new Float32Array(3804),this.flowTicks=0,this.seaRows=this.values.subarray(220),this.fogSource=null,this.fogData=new Float32Array(12),this.waveHeights=new Float32Array(8),this.maxWaveHeight=0,this.foamFollowsWind=!1,this.disposed=!1,this.cpuSeaTime=NaN,this.cpuSeaCount=0;let{size:t=[100,100],segments:n=128,height:r=0,color:i=[.01,.18,.25],foamDistance:a=1,waves:o=Us(e.wind??Vs).waves}=e;if(!e.waves){let t=Hs(e.wind??Vs);this.windSea={speed:t.speed,fetch:t.fetch,direction:t.direction}}if(t.length!==2||t.some(e=>!Number.isFinite(Math.fround(e))||e<=0||e>1e5)||!Number.isInteger(n)||n<1||n>512||!Number.isFinite(Math.fround(r))||!Number.isFinite(a)||a<=0||a>100||i.length!==3||i.some(e=>!Number.isFinite(e)||e<0||e>1)||o.length<1||o.length>8||e.depth!==void 0&&typeof e.depth!=`function`)throw J(`unsupported`,`Invalid water options; use size and segments above 0, finite color and height, 1 to 8 waves and a depth function`,`ocean`);if(e.sea!==void 0&&typeof e.sea?.waveComponents!=`function`)throw J(`unsupported`,`Water sea needs waveComponents(t, out); pass a SpectralSea from @margoengine/physics/sea`,`ocean`);if(e.contactFoam!==void 0&&e.contactFoam!==`depth`&&e.contactFoam!==`surface`)throw J(`unsupported`,`Invalid water contactFoam; use 'depth' or 'surface'`,`ocean`);if(this.contactFromSurface=e.contactFoam===`surface`,!e.sea&&!e.waves&&this.windSea&&(this.ownSea=Uo(this.windSea.speed,this.windSea)),this.drawnSea=e.sea??this.ownSea,this.values.set([0,r,a,e.sea&&!e.waves?0:o.length],20),this.values[Es]=0,this.values.set(i,24),this.values[135]=.12,this.values.set([0,.28,.3],136),this.values.set([.6,.8,0,3,1,.9,.75,0],104),this.setWhitecaps(e.whitecaps??0).setChop(e.chop??0),this.foamFollowsWind=e.whitecaps===void 0&&!!this.windSea,e.reflection!==void 0&&typeof e.reflection!=`function`||e.reflectionEnvironment!==void 0&&!ao(e.reflectionEnvironment))throw J(`unsupported`,`Invalid water optics; pass a Sky texture callback as reflection or an HDR Environment as reflectionEnvironment`,`ocean`);if(e.sceneColor!==void 0&&typeof e.sceneColor!=`function`||e.spray!==void 0&&typeof e.spray!=`boolean`||e.spray&&!e.terrain||e.sprayCount!==void 0&&(!Number.isInteger(e.sprayCount)||e.sprayCount<64||e.sprayCount>65536||e.sprayCount%64!=0)||e.horizon!==void 0&&typeof e.horizon!=`boolean`)throw J(`unsupported`,`Invalid water optics or spray options; sceneColor takes a function and horizon takes a boolean, spray needs options.terrain, and sprayCount is a multiple of 64 from 64 to 65536`,`ocean`);if(e.shadows!==void 0&&(typeof e.shadows?.pbr!=`function`||typeof e.shadows?.bindings!=`function`))throw J(`unsupported`,`Water shadows need pbr() and bindings(); pass a Shadows from @margoengine/shadows`,`ocean`);if(e.fill!==void 0&&(typeof e.fill!=`function`||!e.terrain)||e.still!==void 0&&(typeof e.still!=`boolean`||!e.terrain||e.spray))throw J(`unsupported`,`Invalid water fill or still; fill takes a function, still a boolean, both need options.terrain and still does not take spray`,`ocean`);this.validateLights(),this.horizon=e.horizon??!1,this.cell=[t[0]/n,t[1]/n],this.sampleWidth=Math.hypot(this.cell[0],this.cell[1]),this.values[98]=this.values[99]=1;let s=e.terrain;if(s){if(typeof s.heightmap!=`function`||s.origin.length!==2||s.origin.some(e=>!Number.isFinite(Math.fround(e)))||s.size.length!==2||s.size.some(e=>!Number.isFinite(Math.fround(e))||e<=0||e>1e5)||s.heights!==void 0&&(typeof s.heights!=`object`||s.heights===null||!Number.isInteger(s.heights.width)||!Number.isInteger(s.heights.height)||s.heights.width<2||s.heights.height<2||s.heights.width>Ss||s.heights.height>Ss||s.heights.data?.length!==s.heights.width*s.heights.height))throw J(`unsupported`,`Invalid water terrain; pass a heightmap function, a finite origin [x, z], a size [x, z] from 0 to 100000 and heights of width x height values (2 to 8192 a side)`,`ocean`);this.values.set(s.origin,96),this.values.set(s.size,98),this.values[103]=1}let c=Math.hypot(t[0]/n,t[1]/n);for(let e=0;e<o.length;e++){let t=o[e],n=Math.hypot(...t.direction),r=t.steepness??.5;if(t.direction.length!==2||t.direction.some(e=>!Number.isFinite(e))||!n||!Number.isFinite(t.amplitude)||t.amplitude<0||t.amplitude>100||!Number.isFinite(t.wavelength)||t.wavelength<=0||t.wavelength>1e5||!Number.isFinite(r)||r<0||r>1||!Number.isFinite(t.phase??0))throw J(`unsupported`,`Invalid Gerstner wave; use a non-zero [x, z] direction, amplitude 0-100, wavelength above 0 up to 100000, steepness 0-1`,`ocean`);let i=2*Math.PI/t.wavelength;if(r*t.amplitude*i>1/o.length)throw J(`failed`,`Wave steepness would fold the surface; lower the amplitude or steepness, or lengthen the wavelength`,`geometry`);let a=Math.max(0,Math.min(1,(t.wavelength/c-2)/2));this.values.set([t.direction[0]/n,t.direction[1]/n,t.amplitude,i,r,Math.sqrt(9.81*i),t.phase??0,a*a*(3-2*a)],32+e*8),this.waveHeights[e]=t.amplitude,this.maxWaveHeight=Math.max(this.maxWaveHeight,t.amplitude)}this.followWind();let l=(n+1)**2,u=n**2*6;this.positions=new Float32Array((l+(this.horizon?4:0))*3),this.triangles=new Uint32Array(u+(this.horizon?6:0));let d=Math.max(0,Math.floor(n*.875)-n/2),f=n/2-d-1,p=(this.horizon&&f>0?t:[]).map(e=>{let t=e/n,r=(e/2+1e4-d*t)/t,i=e=>e*(e**f-1)/(e-1),a=1,o=2;for(;i(o)<r;)o*=2;for(let e=0;e<200;e++){let e=(a+o)/2;i(e)<r?a=e:o=e}return o}),m=(e,r)=>{let i=e/n-.5,a=Math.abs(e-n/2);if(!this.horizon||a<=d)return i*t[r];if(a>=n/2)return Math.sign(i)*ac;let o=t[r]/n,s=p[r];return Math.sign(i)*(d*o+o*s*(s**(a-d)-1)/(s-1))},h=(e,t)=>Math.max(m(Math.min(n,e+1),t)-m(e,t),m(e,t)-m(Math.max(0,e-1),t));for(let e=0;e<=n;e++)for(let t=0;t<=n;t++){let r=(e*(n+1)+t)*3;if(this.positions[r]=m(t,0),this.positions[r+1]=m(e,1),this.positions[r+2]=Math.hypot(h(t,0),h(e,1)),t<n&&e<n){let i=r/3,a=i+n+1;this.triangles.set([i,a,i+1,i+1,a,a+1],(e*n+t)*6)}}if(this.horizon){let e=ac;this.positions.set([-1e7,-1e7,-1,e,-1e7,-1,-1e7,e,-1,e,e,-1],l*3),this.triangles.set([l,l+2,l+1,l+1,l+2,l+3],u)}this.count=this.triangles.length,mo.set(this,()=>this.disposed||!this.engine?.gpu||!this.uniform||!this.drawnView?.groups.length?void 0:{kind:`water`,device:this.engine.gpu,token:this.uniform,values:this.values,time:this.values[20],shader:this.shaderCode.slice(0,this.shaderCode.indexOf(`struct Output`)),segments:n,positions:this.positions,resources:this.drawnView.resources[this.drawnView.drawn],coast:this.coastal,extraBindings:this.vertexBindings,extraVelocity:(_o.get(this)??[]).map(e=>e.velocity).filter(e=>!!e),still:this.shaderCode.includes(`const STILL=true;`)})}static attach(t,n={}){Fe(t,Pe(`1.0.0`,import.meta.url));let r=new e(n);return Wo(t).use(r),r}get reactiveTexture(){return this.drawnView?.reactive}get surfaceTexture(){return this.drawnView?.surface}get coastalDepthTexture(){return this.coastal?.states[this.coastal.current]}get depthTexture(){return this.surfaceDepth}get fog(){return this.fogSource}setFog(e){return this.fogSource=ts(e),this}setWhitecaps(e){return e===null?(this.values[130]=this.values[132]=0,this.foamFollowsWind=!!this.windSea,this.followWind(),this):(this.values[130]=ic(e,`whitecaps`),this.values[132]=0,this.foamFollowsWind=!1,this)}get wind(){let e=this.windSea;return e&&{speed:e.speed,fetch:e.fetch,direction:e.direction&&[e.direction[0],e.direction[1]]}}setColor(e){if(e.length!==3||e.some(e=>!Number.isFinite(e)||e<0||e>1))throw J(`unsupported`,`Invalid water color; use three numbers from 0 to 1`,`ocean`);return this.values.set(e,24),this}setSeaLevel(e){if(this.disposed)throw new W(`disposed`,`Water disposed; create a new Water`);if(typeof e!=`number`||!Number.isFinite(Math.fround(e))||Math.abs(e)>1e5)throw J(`unsupported`,`Invalid water sea level; use a finite world Y from -100000 to 100000`,`ocean`);return this.values[21]=e,this}setFarField(e){let t=this.values;if(e===null)return t.fill(0,Cs,216),this;let n=e?.profile,r=n?.length??0;if(!e||typeof e!=`object`||r<2||r>64)throw J(`unsupported`,`Invalid water far field; use { sides, profile, range } with 2 to 64 samples`,`ocean`);for(let e=0;e<r;e++)if(!Number.isFinite(n[e])||Math.abs(n[e])>1e5)throw J(`unsupported`,`Invalid water far field profile; use finite metres from -100000 to 100000`,`ocean`);let i=(e,t,n)=>{let r=e??n;if(!Number.isFinite(r)||r<=0||r>1e7)throw J(`unsupported`,`Invalid water far field ${t}; use metres above 0 and up to 10000000`,`ocean`);return r},a=this.options.terrain,o=i(e.range,`range`,1),s=i(e.spread,`spread`,a?Math.max(a.size[0],a.size[1]):1),c=e.sides??{};t.set([+!!c.west,+!!c.east,+!!c.south,+!!c.north,o,r,s,1],Cs);for(let e=0;e<64;e++)t[152+e]=n[Math.min(e,r-1)];return this}get seaLevel(){return this.values[21]}setGlitterRoughness(e){if(!Number.isFinite(e)||e<.02||e>.6)throw J(`unsupported`,`Invalid water glitterRoughness; use a number from 0.02 to 0.6`,`ocean`);return this.values[135]=e,this}setFoamSoftness(e){return this.values[134]=ic(e,`foamSoftness`),this}setShallow(e,t){if(e.length!==3||e.some(e=>!Number.isFinite(e)||e<0||e>1)||!Number.isFinite(t)||t<0||t>100)throw J(`unsupported`,`Invalid water shallow band; use a colour of three numbers from 0 to 1 and a depth from 0 to 100`,`ocean`);return this.values.set(e,136),this.values[139]=t,this}setFoamDistance(e){if(!Number.isFinite(e)||e<=0||e>100)throw J(`unsupported`,`Invalid water foamDistance; use a number above 0 and up to 100`,`ocean`);return this.values[22]=e,this}setChop(e){return this.values[131]=ic(e,`chop`),this}breakerLine(){let e=this.options.terrain;if(!e?.heights)return[];let t=[];for(let e=0;e<this.values[23];e++)t.push({amplitude:this.values[34+e*8],wavenumber:this.values[35+e*8]});let n=ps(t),r=this.values[21]-n,i=this.breakers;if(i&&i.level===r&&i.data===e.heights.data)return i.lines;let a=n>0?ms(e.heights,e.origin,e.size,r):[];return this.breakers={level:r,data:e.heights.data,lines:a},a}setWind(e){if(this.disposed)throw new W(`disposed`,`Water disposed; create a new Water`);if(!this.windSea)throw J(`unsupported`,`setWind needs a Water without options.waves; the trains you passed stay as they are`,`ocean`);let t=Hs(e),n=this.windSea;this.windSea={speed:t.speed,fetch:t.fetch??n.fetch,direction:t.direction??n.direction};let r=Us(this.windSea);return this.ownSea&&(this.drawnSea=this.ownSea=Uo(this.windSea.speed,this.windSea),this.cpuSeaTime=NaN),this.maxWaveHeight=0,r.waves.forEach((e,t)=>{let n=32+t*8,r=Math.hypot(e.direction[0],e.direction[1]);this.values[n]=e.direction[0]/r,this.values[n+1]=e.direction[1]/r,this.values[n+2]=e.amplitude,this.values[n+4]=e.steepness??.5,this.waveHeights[t]=e.amplitude,this.maxWaveHeight=Math.max(this.maxWaveHeight,e.amplitude)}),this.followWind(),this}tickFlow(e,t,n,r=480){let i=this.coastal,a=i.substeps,o=As(a),s=n.ticks(o);if(!Number.isSafeInteger(s)||s<0)throw J(`unsupported`,`A Water clock gives whole ticks from 0; got ${s}. Pass a FilmClock`,`ocean`);if(!i.isSetUp){let t=this.tickSlice??=new Float32Array(Os);for(let e=0;e<Os;e++)t[e]=this.values[e];t[20]=this.flowTicks/o,t[100]=a/(3*o),t[30]=1/o,e.queue.writeBuffer(this.uniform,0,t),i.ready(),e.queue.writeBuffer(this.uniform,0,this.values,0,Os)}let c=Math.min(r,s-this.flowTicks);if(!(c>0))return 0;this.ring??=e.createBuffer({size:481*ks,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});let l=this.ringData??=new Float32Array(481*Os),u=this.values;for(let e=0;e<=c;e++){let t=e*Os;for(let e=0;e<Os;e++)l[t+e]=u[e];if(e===c)break;l[t+20]=(this.flowTicks+e)/o,l[t+100]=a/(3*o),l[t+30]=1/o}e.queue.writeBuffer(this.ring,0,l,0,(c+1)*Os),i.writeSources();for(let e=0;e<c;e++)t.copyBufferToBuffer(this.ring,e*ks,this.uniform,0,ks),i.tick(t),this.spray?.step(t);return t.copyBufferToBuffer(this.ring,c*ks,this.uniform,0,ks),this.flowTicks+=c,c}async settle(){let e=this.options.clock;if(!e)throw new W(`state`,`Water.settle needs a film clock; pass options.clock (a FilmClock).`);let t=this.engine?.gpu;if(this.coastal instanceof io&&this.uniform&&t){for(;;){let n=t.createCommandEncoder(),r=this.tickFlow(t,n,e);if(t.queue.submit([n.finish()]),r<480)break}await t.queue.onSubmittedWorkDone()}}writeSea(e){let t=e.waveComponents(this.seconds,this.seaRows);if(!Number.isInteger(t)||t<0||t>896)throw J(`unsupported`,`Water draws 0 to 896 sea waves; the sea gave ${t}. Give the wave spectrum fewer frequencies or directions`,`ocean`);this.values[ws]=t}followWind(){if(!this.windSea)return;let e=this.ownSea?this.ownSea.meanSquareSlope*this.ownSea.scale**2:0;for(let t=0;!this.ownSea&&t<this.values[23];t++){let n=32+t*8,r=this.values[n+2]*this.values[n+3]*this.values[n+7];for(let[t,n]of Ls)e+=.56*(r*t*n)**2}if(this.values[133]=Is*Math.max(0,.003+.00512*this.windSea.speed-e-Fs),!this.foamFollowsWind)return;let t=Oo(this.windSea.speed);if(this.windSea.speed<Ps||t<=0){this.values[130]=this.values[132]=0;return}let n=Bs(Math.min(.9,t)),r=n-(js[0]-Ms[0]);if(n>=js[js.length-1])r=n-(js[js.length-1]-Ms[Ms.length-1]);else if(n>js[0]){for(let e=1;e<js.length;e++)if(n<=js[e]){let t=(n-js[e-1])/(js[e]-js[e-1]);r=Ms[e-1]+t*(Ms[e]-Ms[e-1]);break}}this.values[130]=Math.min(1,t/.25),this.values[132]=Math.max(1e-4,r)}setWaveHeight(e){if(e===null&&(e=this.maxWaveHeight),this.disposed)throw new W(`disposed`,`Water disposed; create a new Water`);if(!Number.isFinite(e)||e<0||e>100||!this.maxWaveHeight&&e>0)throw J(`unsupported`,`Invalid water wave height; use 0 to 100 meters, and a wave train with an amplitude above 0 to scale`,`ocean`);for(let t=0;t<this.values[23];t++){let n=32+t*8,r=this.maxWaveHeight?e*this.waveHeights[t]/this.maxWaveHeight:0;if(this.values[n+4]*r*this.values[n+3]>1/this.values[23])throw J(`failed`,`Wave steepness would fold the surface; lower the amplitude or steepness, or lengthen the wavelength`,`geometry`)}for(let t=0;t<this.values[23];t++)this.values[34+t*8]=this.maxWaveHeight?e*this.waveHeights[t]/this.maxWaveHeight:0;return this.ownSea&&(this.ownSea.scale=this.maxWaveHeight?e/this.maxWaveHeight:0,this.cpuSeaTime=NaN),this.followWind(),this}setup(e){if(this.disposed||!e.gpu)throw new W(this.disposed?`disposed`:`unsupported`,`Water requires WebGPU; attach a new Water to a WebGPU engine; see https://margoengine.com/errors#webgpu`);this.engine=e,this.options.depth||(this.shared??=Ua(e)),this.source=this.options.depth??this.shared.texture,this.uniform=e.gpu.createBuffer({size:this.values.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),this.skySampler=e.gpu.createSampler({addressModeU:`repeat`,addressModeV:`clamp-to-edge`,minFilter:`linear`,magFilter:`linear`}),this.vertices=e.gpu.createBuffer({size:this.positions.byteLength,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST}),e.gpu.queue.writeBuffer(this.vertices,0,this.positions),this.indices=e.gpu.createBuffer({size:this.triangles.byteLength,usage:GPUBufferUsage.INDEX|GPUBufferUsage.COPY_DST}),e.gpu.queue.writeBuffer(this.indices,0,this.triangles)}registerPasses(e){e.add({name:this.name+`:draw`,order:4,execute:e=>{e.backend===`webgpu`&&this.drawSurface(e)}})}validateLights(){let e=this.options.lights;if(e!==void 0){if(!Array.isArray(e)||e.length>2)throw J(`unsupported`,`Water accepts up to two directional lights; pass options.lights with at most two entries`,`ocean`);for(let t of e){if(!t||t.direction?.length!==4||t.radiance?.length!==3)throw J(`unsupported`,`Invalid water light; use a finite direction [x, y, z, w >= 0] that is not zero and a finite radiance [r, g, b] of 0 or more`,`ocean`);for(let e=0;e<4;e++)if(!Number.isFinite(Math.fround(t.direction[e]))||e<3&&(!Number.isFinite(Math.fround(t.radiance[e]))||t.radiance[e]<0))throw J(`unsupported`,`Invalid water light; use a finite direction [x, y, z, w >= 0] that is not zero and a finite radiance [r, g, b] of 0 or more`,`ocean`);if(t.direction[3]<0||!Math.hypot(Math.fround(t.direction[0]),Math.fround(t.direction[1]),Math.fround(t.direction[2])))throw J(`unsupported`,`Invalid water light; use a finite direction [x, y, z, w >= 0] that is not zero and a finite radiance [r, g, b] of 0 or more`,`ocean`)}}}fillCells(e){let{fill:t,still:n,terrain:r}=this.options;if(!t&&!n)return;let{width:i,height:a}=e,o=new Float32Array(i*a).fill(ro);if(t)for(let e=0;e<a;e++)for(let n=0;n<i;n++){let s=t(r.origin[0]+(n+.5)*r.size[0]/i,r.origin[1]+(e+.5)*r.size[1]/a);s!==void 0&&Number.isFinite(s)&&(o[e*i+n]=s)}return o}drawSurface(e){Ba(e);let t=e.descriptor.multisample?.count??1,n=this.source();if(!n||n.width!==e.width||n.height!==e.height||!n.format.startsWith(`depth`)||!(n.usage&GPUTextureUsage.TEXTURE_BINDING))throw new W(`state`,`Water needs viewport-sized sampleable scene depth; return one from options.depth`);let r=this.options.reflectionEnvironment??this.options.reflection,i=oo(r);if(r&&(!i||i.dimension!==`2d`||i.sampleCount!==1||i.depthOrArrayLayers>1||i.format!==`rgba16float`||!(i.usage&GPUTextureUsage.TEXTURE_BINDING)))throw new W(`state`,`Water reflection needs a sampleable rgba16float sky texture from Sky or Environment`);this.reflected!==i&&(this.reflected=i,this.built++),this.values[27]=+!!i;let a=this.options.sceneColor?.();if(this.values[111]=+!!a,this.options.sceneColor){if(!a||a.dimension!==`2d`||a.sampleCount!==1||a.depthOrArrayLayers>1||a.width!==e.width||a.height!==e.height||a.format!==`rgba16float`||a.format!==e.format||!(a.usage&GPUTextureUsage.COPY_SRC))throw new W(`state`,`Water scene color needs a viewport-sized copyable HDR color texture; return an rgba16float one from options.sceneColor`);let n=Ra(e);t===4&&n?.samples===4&&a===n.resolvedColor&&a.usage&GPUTextureUsage.TEXTURE_BINDING?((this.colorSource.texture!==a||!this.capturedView||this.captured)&&(this.captured?.destroy(),this.captured=void 0,this.capturedView=a.createView(),this.built++),this.colorSource.texture=a):((this.captured?.width!==e.width||this.captured?.height!==e.height||this.captured?.format!==e.format)&&(this.captured?.destroy(),this.captured=e.device.createTexture({size:[e.width,e.height],format:e.format,usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING}),this.capturedView=this.captured.createView(),this.colorTarget.texture=this.captured,this.colorSize.width=e.width,this.colorSize.height=e.height,this.built++),this.colorSource.texture=a,e.encoder.copyTextureToTexture(this.colorSource,this.colorTarget,this.colorSize))}(this.surfaceDepth?.width!==e.width||this.surfaceDepth?.height!==e.height||this.surfaceDepth?.format!==n.format||this.surfaceDepth?.sampleCount!==t)&&(this.surfaceDepth?.destroy(),this.surfaceDepth=e.device.createTexture({size:[e.width,e.height],format:n.format,sampleCount:t,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}),this.surfaceView=this.surfaceDepth.createView(),this.copiedDepth.view=this.surfaceView,this.built++);let o=`${n.format}:${t}`;if(this.copyKey!==o){let r=e.device.createShaderModule({code:nc});this.copyPipeline=e.device.createRenderPipeline({layout:`auto`,vertex:{module:r,entryPoint:`vertex`},fragment:{module:r,entryPoint:`fragment`,targets:[]},depthStencil:{format:n.format,depthWriteEnabled:!0,depthCompare:`always`},multisample:{count:t}}),this.copyKey=o,this.built++,this.format=``}if((t===4&&(this.foamMSAA?.width!==e.width||this.foamMSAA.height!==e.height||!this.foamMSAAView)||t===1&&this.foamMSAA)&&(this.foamMSAA?.destroy(),this.foamMSAA=void 0,this.foamMSAAView=void 0,this.reactiveMSAA?.destroy(),this.reactiveMSAA=void 0,this.reactiveMSAAView=void 0,this.surfaceMSAA?.destroy(),this.surfaceMSAA=void 0,this.surfaceMSAAView=void 0,t===4)){let t=()=>e.device.createTexture({size:[e.width,e.height],format:`r8unorm`,sampleCount:4,usage:GPUTextureUsage.RENDER_ATTACHMENT});this.foamMSAA=t(),this.foamMSAAView=this.foamMSAA.createView(),this.reactiveMSAA=t(),this.reactiveMSAAView=this.reactiveMSAA.createView(),this.surfaceMSAA=t(),this.surfaceMSAAView=this.surfaceMSAA.createView()}let s=this.view=this.drawnView=this.views.get(e);if(s.foam[0]?.width!==e.width||s.foam[0]?.height!==e.height){for(let e of s.foam)e.destroy();s.foam=[];for(let t=0;t<2;t++)s.foam.push(e.device.createTexture({size:[e.width,e.height],format:`r8unorm`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT}));s.foamViews=s.foam.map(e=>e.createView()),s.reactive?.destroy(),s.reactive=e.device.createTexture({size:[e.width,e.height],format:`r8unorm`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT}),s.reactiveView=s.reactive.createView(),s.surface?.destroy(),s.surface=e.device.createTexture({size:[e.width,e.height],format:`r8unorm`,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT}),s.surfaceView=s.surface.createView(),s.built=-1,s.current=0,s.foamTime=void 0}if(s.foamTime!==this.seconds){let e=s.foamTime;e!==void 0&&(s.current=1-s.current),s.foamInterval=e===void 0||this.seconds<e?-1:this.seconds-e,s.foamTime=this.seconds}this.values[Ds]=s.foamInterval;let c=this.options.shadows,l=this.fogSource;l&&(ns(l,e.camera.position,this.fogData),this.fogBuffer??=e.device.createBuffer({size:48,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),e.device.queue.writeBuffer(this.fogBuffer,0,this.fogData));let u=_o.get(this)??[],d=[],f=[],p=9;for(let t of u)for(let n of t.prepare(e)){let e={binding:p++,resource:n};d.push(e),t.vertex&&f.push(e)}(d.length!==this.effectBindings.length||d.some((e,t)=>e.resource!==this.effectBindings[t].resource))&&this.built++,this.effectBindings=d,this.vertexBindings=f;let m=u.map(e=>e.key).join(`,`),h=ho.get(this),g=go.get(this),_=!!this.options.terrain&&!this.options.still&&!h&&!g,v=`${m}:${e.format}:${t}:${n.format}:${!!c}${l?`:fog`:``}${_?`:surf`:``}`;if(this.format!==v){let r=!e.format.endsWith(`32float`),i=Ws.replace(`const HORIZON=false;`,`const HORIZON=${this.horizon};`).replace(`const STILL=false;`,`const STILL=${!!this.options.still};`).replace(`const BLEND_UNDER=true;`,`const BLEND_UNDER=${r};`).replace(`const COAST_SURF=true;`,`const COAST_SURF=${_};`)+(c?`
`+c.pbr(1).declarations+tc:ec);this.contactFromSurface&&(i=i.replace(Ks,()=>hs+Ks).replace(`let contactGap=gap;`,`let contactGap=select(surfaceContactGap(i,waterDistance,sceneDepth,contactRadius),gap,isCoast);`)),this.horizon&&(i=Js(i));let a=9;for(let e of u)i=e.shader(i,a),a+=e.count;this.shaderCode=l?$s(i):i;let o=e.device.createShaderModule({code:this.shaderCode});this.pipeline=e.device.createRenderPipeline({layout:`auto`,vertex:{module:o,entryPoint:`vertex`,buffers:[{arrayStride:12,attributes:[{shaderLocation:0,offset:0,format:`float32x2`},{shaderLocation:1,offset:8,format:`float32`}]}]},fragment:{module:o,entryPoint:`fragment`,targets:[e.format,`r8unorm`,`r8unorm`,`r8unorm`].map(e=>({format:e,blend:r?Gs:void 0}))},primitive:{cullMode:`none`},depthStencil:{format:n.format,depthCompare:`greater-equal`,depthWriteEnabled:!0},multisample:{count:t}}),this.format=v,this.built++,this.shadowEntries=void 0}if(this.values.set(e.camera.matrix),this.values.set(e.camera.position,16),this.horizon){let[t,n]=this.cell;this.values[128]=Math.round(e.camera.position[0]/t)*t,this.values[129]=Math.round(e.camera.position[2]/n)*n}this.values[20]=this.seconds;let y=this.drawnSea;y&&this.writeSea(y),this.values[28]=e.camera.near,this.values[29]=e.camera.far,this.values[30]=e.delta,this.values[31]=+fo(e.format),this.values.set(e.view?.viewport??[0,0,e.width,e.height],140);let b=this.engine.lighting;if(this.values[19]=b?.radiance[3]??.15,b&&(vo(this.values,104,b.direction),this.values[108]=b.radiance[0],this.values[109]=b.radiance[1],this.values[110]=b.radiance[2]),this.validateLights(),this.values.fill(0,112,128),this.options.lights)for(let e=0;e<this.options.lights.length;e++){let t=this.options.lights[e],n=Math.hypot(t.direction[0],t.direction[1],t.direction[2]);for(let r=0;r<3;r++)this.values[112+e*8+r]=t.direction[r]/n;this.values[115+e*8]=t.direction[3],this.values.set(t.radiance,116+e*8)}else this.values.copyWithin(112,104,108),this.values.copyWithin(116,108,111);if(this.options.clock&&this.coastal instanceof io&&this.options.clock.ticks(As(this.coastal.substeps))<this.flowTicks&&(this.coastalSource=void 0),this.options.terrain){let t=this.options.terrain.heightmap();if(!t||t.dimension!==`2d`||t.sampleCount!==1||t.depthOrArrayLayers>1||t.width<2||t.height<2||t.format!==`r32float`||!(t.usage&GPUTextureUsage.TEXTURE_BINDING))throw new W(`state`,`Water terrain needs a sampleable 2D r32float heightmap of at least 2 cells per side; return one from options.terrain.heightmap`);let n=t.width*t.height,r=(g||h||this.options.still?n+1:Zo.words(n))*4,i=Math.min(e.device.limits.maxStorageBufferBindingSize,e.device.limits.maxBufferSize);if(r>i)throw new W(`state`,`Water terrain of ${t.width} x ${t.height} cells needs ${r} B in one storage binding, over this device's ${i} B; use larger cells`);(!this.coastalSource||this.coastal?.terrain!==t||this.coastalSource[0]!==h||this.coastalSource[1]!==g)&&(this.spray?.dispose(),this.spray=void 0,this.coastal?.dispose(),this.coastal=void 0,this.flowTicks=0,this.coastal=g?g({device:e.device,uniform:this.uniform,terrain:t,fill:this.fillCells(t)}):new io(e.device,this.uniform,t,this.fillCells(t),this.options.still,h,Zo),this.coastalSource=[h,g],this.options.spray&&(this.spray=new cs(e.device,this.uniform,this.coastal,this.options.sprayCount??4096)),this.values[101]=this.values[98]/t.width,this.values[102]=this.values[99]/t.height,this.built++),this.values[100]=Math.min(Math.max(e.delta,0),1/15)/3}this.values[Ts]=this.coastal?.seaBlendEdges??15,so(r,this.values,119,127,0),e.device.queue.writeBuffer(this.uniform,0,this.values,0,220+4*this.values[ws]),this.options.clock&&this.coastal instanceof io?this.tickFlow(e.device,e.encoder,this.options.clock):(this.coastal?.step(e.encoder),this.spray?.step(e.encoder)),this.bindDepth(e,s,n);let x=c?.bindings();x&&this.shadowEntries!==x&&(this.shadowGroup=e.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(1),entries:x}),this.shadowEntries=x);let S=Ra(e);if(S&&t===4)S.copyDepth(e.encoder,this.surfaceView,4,this.surfaceDepth.format);else{let t=e.encoder.beginRenderPass(this.depthPresentation);t.setPipeline(this.copyPipeline),t.setBindGroup(0,this.copyGroup),xa(t,e),t.draw(3),t.end()}s.drawn=s.current*(this.coastal?2:1)+(this.coastal?.current??0);let C=!1,w=po.get(this);if(w)for(let t of w)C=!!t.draw(e)||C;C&&this.captured&&this.colorSource.texture===S?.resolvedColor&&e.encoder.copyTextureToTexture(this.colorSource,this.colorTarget,this.colorSize);let T=s.groups[s.drawn],E=s.foamViews[1-s.current];this.attachment.view=e.color,this.foamAttachment.view=t===4?this.foamMSAAView:E,this.foamAttachment.resolveTarget=t===4?E:void 0,this.foamAttachment.storeOp=t===4?`discard`:`store`,this.reactiveAttachment.view=t===4?this.reactiveMSAAView:s.reactiveView,this.reactiveAttachment.resolveTarget=t===4?s.reactiveView:void 0,this.reactiveAttachment.storeOp=t===4?`discard`:`store`,this.surfaceAttachment.view=t===4?this.surfaceMSAAView:s.surfaceView,this.surfaceAttachment.resolveTarget=t===4?s.surfaceView:void 0,this.surfaceAttachment.storeOp=t===4?`discard`:`store`,this.depthAttachment.view=this.surfaceView;let D=e.encoder.beginRenderPass(this.presentation);xa(D,e),D.setPipeline(this.pipeline),D.setBindGroup(0,T),x&&D.setBindGroup(1,this.shadowGroup),D.setVertexBuffer(0,this.vertices),D.setIndexBuffer(this.indices,`uint32`),D.drawIndexed(this.count),D.end(),_s(e,this.surfaceDepth),ys(e,s.reactive),this.spray?.draw(e,this.surfaceDepth,this.surfaceView,i,this.skySampler,l?this.fogBuffer:void 0)}setCapture(e){if(this.disposed||!e||typeof e.declarations!=`function`||typeof e.begin!=`function`||!Array.isArray(e.targets))throw J(`unsupported`,`Invalid water capture hook; pass an object with a targets array and the callbacks it documents`,`ocean`);return this.capture=e,()=>{this.capture===e&&(this.capture=void 0)}}bindDepth(e,t,n){if(this.sampledDepth!==n&&(this.sampledDepth=n,this.built++),this.copyBuilt!==this.built&&(this.depthView=n.createView({aspect:`depth-only`}),this.copyGroup=Va(e.device,this.copyPipeline,[this.depthView]),this.copyBuilt=this.built),t.built!==this.built){t.groups=[],t.resources=[],t.captureGroups.clear();for(let n=0;n<2;n++)for(let r=0;r<(this.coastal?2:1);r++){let i=[{buffer:this.uniform},this.depthView,t.foamViews[n],this.coastal?.views[r]??t.foamViews[n],this.reflected?.createView()??t.foamViews[n],this.skySampler,this.capturedView??t.foamViews[n],{buffer:this.coastal?.connected??this.uniform}];this.fogSource&&i.push({buffer:this.fogBuffer}),t.groups.push(e.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),entries:[...i.map((e,t)=>({binding:t,resource:e})),...this.effectBindings]})),t.resources.push(i)}t.built=this.built}}onDispose(e){if(typeof e!=`function`)throw J(`unsupported`,`Water onDispose needs a function; pass the callback to run on dispose`,`ocean`);return this.disposers.add(e),()=>this.disposers.delete(e)}draw(e,t,n,r){let i=this.capture,a=this.view??this.drawnView;if(t!==`capture`||!i||this.disposed||!a?.groups.length||!this.shaderCode)return;let o=this.source();o&&o!==this.sampledDepth&&this.bindDepth(e,a,o);let s=this.options.shadows,c=i.declarations(this.shaderCode),l=i.targets.map(e=>e.format).join(`,`)+`:`+e.descriptor.multisample?.count+`:`+e.descriptor.depthStencil.format+`\0`+c+`\0`+this.shaderCode,u=this.captures.get(l);if(!u){let t=e.device.createShaderModule({code:Xs(this.shaderCode,c)}),n=e.device.createRenderPipeline({layout:`auto`,vertex:{module:t,entryPoint:`vertex`,buffers:[{arrayStride:12,attributes:[{shaderLocation:0,offset:0,format:`float32x2`},{shaderLocation:1,offset:8,format:`float32`}]}]},fragment:{module:t,entryPoint:`fragment`,targets:i.targets},primitive:{cullMode:`none`},depthStencil:{format:e.descriptor.depthStencil.format,depthCompare:`greater-equal`,depthWriteEnabled:!0},multisample:e.descriptor.multisample});if(this.captures.size>=8){this.captures.clear();for(let e of this.views.values())e.captureGroups.clear()}this.captures.set(l,u={pipeline:n})}let d=u.pipeline,f=xs(e.camera),p=this.captureValues??=new Float32Array(this.values.length);if(p.set(this.values),p.set(f.matrix),p.set(f.position,16),this.horizon){let[e,t]=this.cell;p[128]=Math.round(f.position[0]/e)*e,p[129]=Math.round(f.position[2]/t)*t}if(p[20]=this.seconds,p[28]=f.near,p[29]=f.far,this.captureUniform?.size!==this.uniform.size){this.captureUniform?.destroy(),this.captureUniform=e.device.createBuffer({size:this.uniform.size,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});for(let e of this.views.values())e.captureGroups.clear()}e.device.queue.writeBuffer(this.captureUniform,0,p,0,220+4*p[ws]);let m=a.captureGroups.get(d);m||a.captureGroups.set(d,m=a.resources.map(t=>e.device.createBindGroup({layout:d.getBindGroupLayout(0),entries:[...t.slice(0,8).map((e,t)=>({binding:t,resource:t===0?{buffer:this.captureUniform}:e})),...this.effectBindings]})));let h=s?.bindings();h&&u.shadowEntries!==h&&(u.shadowEntries=h,u.shadow=e.device.createBindGroup({layout:d.getBindGroupLayout(1),entries:h}));let g=i.begin();g.setPipeline(d),g.setBindGroup(0,m[a.drawn]),h&&g.setBindGroup(1,u.shadow),g.setVertexBuffer(0,this.vertices),g.setIndexBuffer(this.indices,`uint32`),g.drawIndexed(this.count)}release(){this.captures.clear();for(let e of this.views.values())e.captureGroups.clear();this.shaderCode=``,this.foamMSAA?.destroy(),this.foamMSAA=void 0,this.foamMSAAView=void 0,this.reactiveMSAA?.destroy(),this.reactiveMSAA=void 0,this.reactiveMSAAView=void 0,this.surfaceMSAA?.destroy(),this.surfaceMSAA=void 0,this.surfaceMSAAView=void 0,this.shared?.release(),this.shared=void 0,this.spray?.dispose(),this.spray=void 0,this.coastal?.dispose(),this.coastal=void 0,this.coastalSource=void 0,this.surfaceDepth?.destroy(),this.surfaceDepth=void 0,this.surfaceView=void 0,this.copyPipeline=void 0,this.copyKey=``,this.copyGroup=this.depthView=void 0,this.captured?.destroy(),this.captured=void 0,this.capturedView=void 0,this.reflected=void 0,this.skySampler=void 0,this.uniform?.destroy(),this.captureUniform?.destroy(),this.captureUniform=void 0,this.vertices?.destroy(),this.indices?.destroy(),this.fogBuffer?.destroy(),this.fogBuffer=void 0,this.ring?.destroy(),this.ring=void 0,this.views.clear(),this.view=this.drawnView=void 0,this.built++,this.shadowGroup=this.shadowEntries=void 0,this.sampledDepth=void 0,this.uniform=this.vertices=this.indices=void 0,this.pipeline=void 0,this.format=``}onDeviceRestored(e){let t=this.shared;this.shared=void 0,this.release(),this.shared=t,this.setup(e)}get time(){return this.seconds}resetTime(){this.seconds=0,this.views.clear(),this.view=void 0,this.coastalSource=void 0,this.flowTicks=0}advanceTime(e){this.options.clock?this.seconds=this.options.clock.time:e>0&&(this.seconds+=e)}setTime(e){if(!Number.isFinite(e)||e<0||e>1e9)throw J(`unsupported`,`Invalid water time; pass seconds from 0 to 1e9`,`ocean`);return this.seconds=e,this}farIncoming(e,t){let n=this.values;if(n[151]<.5)return 0;let r=n[96],i=n[97],a=r+n[98],o=i+n[99],s=Math.max(0,(r-e)*n[Cs],(e-a)*n[145],(i-t)*n[146],(t-o)*n[147]),c=n[149],l=Math.max(0,Math.min(1,s/Math.max(n[148],.001)))*(c-1),u=Math.min(Math.floor(l),c-1),d=Math.min(u+1,c-1),f=n[152+u];return f+(n[152+d]-f)*(l-u)}syncCpuSea(e){let t=this.drawnSea;if(this.cpuSeaTime===e)return;let n=this.cpuSeaWaves??=new Float32Array(3584),r=this.cpuSeaNext??=new Float32Array(3584),i=this.cpuSeaRates??=new Float32Array(896),a=t.waveComponents(e,n);if(!Number.isInteger(a)||a<0||a>896)throw J(`unsupported`,`Water draws 0 to 896 sea waves; the sea gave ${a}. Give the wave spectrum fewer frequencies or directions`,`ocean`);let o=.001,s=t.waveComponents(e+o,r),c=2*Math.PI;for(let e=0;e<a;e++)if(e<s){let t=r[e*4+3]-n[e*4+3];t-=c*Math.round(t/c),i[e]=t/o}else i[e]=-Math.sqrt(9.81*Math.hypot(n[e*4],n[e*4+1]));this.cpuSeaCount=a,this.cpuSeaTime=e}sample(e,t,n){if(this.disposed)throw new W(`disposed`,`Water disposed; create a new Water`);if(typeof e!=`number`||typeof t!=`number`||!Number.isFinite(e)||!Number.isFinite(t))throw J(`unsupported`,`Invalid water sample coordinates; pass finite world XZ metres`,`ocean`);let r=n??this.seconds;if(typeof r!=`number`||!Number.isFinite(r)||r<0||r>1e9)throw J(`unsupported`,`Invalid water sample time; pass finite seconds from 0 to 1e9`,`ocean`);let i=this.values,a=this.drawnSea?0:i[23],o=this.sampleWidth,s=e,c=t;if(a>0)for(let n=0;n<6;n++){let n=s,l=c,u=1,d=0,f=0,p=1;for(let e=0;e<a;e++){let t=32+e*8,a=i[t],m=i[t+1],h=i[t+2],g=i[t+3],_=i[t+4]*.9,v=i[t+5],y=i[t+6],b=i[t+7];if(h!==0&&_!==0)for(let e=0;e<3;e++){let t=Rs[e],i=a*t[0]-m*t[1],x=a*t[1]+m*t[0],S=-x,C=i,w=g*t[2],T=v*t[3],E=h*t[4]*Math.min(b,zs(w,o));if(E===0)continue;let D=w*.35*(S*s+C*c)-T*r*.12+y+t[5],O=Math.cos(D),k=w*(i+S*.49*O),A=w*(x+C*.49*O),j=w*(i*s+x*c)-T*r+y+t[5]+1.4*Math.sin(D),M=Math.sin(j),N=Math.cos(j);n+=_*E*i*N,l+=_*E*x*N;let ee=-_*E*i*M,P=-_*E*x*M;u+=ee*k,d+=P*k,f+=ee*A,p+=P*A}}let m=n-e,h=l-t;if(m*m+h*h<=1e-16)break;let g=u*p-f*d;if(Math.abs(g)<1e-9)break;s-=(p*m-f*h)/g,c-=(-d*m+u*h)/g}let l=this.farIncoming(s,c),u=i[21]+l,d=1,f=0,p=0,m=0,h=0,g=1,_=0,v=0,y=0;i[151]>.5&&(f=(this.farIncoming(s+.5,c)-l)*2,h=(this.farIncoming(s,c+.5)-l)*2);for(let e=0;e<a;e++){let t=32+e*8,n=i[t],a=i[t+1],l=i[t+2],b=i[t+3],x=i[t+4]*.9,S=i[t+5],C=i[t+6],w=i[t+7];if(l!==0)for(let e=0;e<3;e++){let t=Rs[e],i=n*t[0]-a*t[1],T=n*t[1]+a*t[0],E=-T,D=i,O=b*t[2],k=S*t[3],A=l*t[4]*Math.min(w,zs(O,o));if(A===0)continue;let j=O*.35*(E*s+D*c)-k*r*.12+C+t[5],M=Math.cos(j),N=O*(i+E*.49*M),ee=O*(T+D*.49*M),P=O*(i*s+T*c)-k*r+C+t[5]+1.4*Math.sin(j),te=Math.sin(P),ne=Math.cos(P);u+=A*te;let re=-x*A*i*te,ie=A*ne,F=-x*A*T*te;d+=re*N,f+=ie*N,p+=F*N,m+=re*ee,h+=ie*ee,g+=F*ee;let ae=-k*(1+.168*M);_+=-x*i*te*A*ae,v+=ne*A*ae,y+=-x*T*te*A*ae}}if(this.drawnSea){this.syncCpuSea(r);let e=this.cpuSeaWaves,t=this.cpuSeaRates;for(let n=0;n<this.cpuSeaCount;n++){let r=n*4,i=e[r],a=e[r+1],l=e[r+2],d=e[r+3],p=l*zs(Math.hypot(i,a),o);if(p===0)continue;let m=i*s+a*c+d,g=Math.sin(m);u+=p*Math.cos(m),f-=p*i*g,h-=p*a*g,v-=p*g*t[n]}}let b=h*p-g*f,x=g*d-m*p,S=m*f-h*d,C=Math.hypot(b,x,S);return{height:u,normal:C>0?[b/C,x/C,S/C]:[0,1,0],velocity:[_,v,y],time:r}}sampleHeight(e,t,n){return this.sample(e,t,n).height}onPreUpdate(e){this.advanceTime(e),e>0&&(this.views.prune(),this.view=void 0)}dispose(){if(this.disposed)return;this.disposed=!0,this.engine?.sceneOf(this)?.removePlugin(this.name),this.release(),this.cpuSeaWaves=this.cpuSeaNext=this.cpuSeaRates=void 0,this.cpuSeaTime=NaN,this.cpuSeaCount=0,this.capture=void 0,this.engine=void 0;let e=[...this.disposers];this.disposers.clear();for(let t of e)t()}[Symbol.dispose??Symbol()](){this.dispose()}};function sc(e,t,n){let r=Float64Array.from({length:12},(e,t)=>.24+t*.055),i=Float64Array.from({length:12},(e,t)=>t*Math.PI/6),a={frequencies:r,directions:i,energy:new Float64Array(r.length*i.length),depth:1.8,density:1025};bi({height:.16,period:2.3,direction:-.9},a);let o=new _a({waves:a,seed:433819});return oc.attach(e,{height:n,sea:o,size:[144,144],segments:96,horizon:!0,wind:{speed:3,direction:[.62,-.78]},whitecaps:0,color:[.045,.073,.08],reflection:()=>t.reflectionTexture})}function cc(e){return e?.view?.viewport}function lc(e,t){let n=cc(t);if(!n)return;e.setViewport(n[0],n[1],n[2],n[3],0,1);let r=t.view.scissor??n;e.setScissorRect(r[0],r[1],r[2],r[3])}function uc(e){return e?.adapterInfo?.vendor===`margo-webgl2`?`webgl2`:`native`}function dc(e,t){return e.backend=uc(t)===`webgl2`?`webgl2-compat`:`webgpu`,e.backend===`webgl2-compat`}function fc(e,t){if(e.backend===`webgl2`||!e.gpu)throw new W(`unsupported`,`${t} needs WebGPU; see https://margoengine.com/errors#webgpu`)}var pc=e=>{let t=Math.imul(e^e>>>15,e|1);return t^=t+Math.imul(t^t>>>7,t|61),((t^t>>>14)>>>0)/4294967296},mc=1831565813;function hc(e=0){let t=e|0;return()=>pc(t=t+mc|0)}var gc=(e,t=`1.0.0`,n=import.meta.url)=>Xe(e,t,n);function _c(){return{color:{view:void 0,loadOp:`load`,storeOp:`store`},depth:{view:void 0,depthLoadOp:`load`,depthStoreOp:`store`}}}var vc=`
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
struct Sim {

  counts: vec4u,

  boundsCenter: vec4f,

  boundsHalf: vec4f,

  radii: vec4f,

  weights: vec4f,

  speeds: vec4f,

  limits: vec4f,

  anim: vec4f,

  entities: vec4u,

  debug: vec4u,

  attractors: array<vec4f, 32>,

  predators: array<vec4f, 32>,

  obstacles: array<vec4f, 64>,

  zonal: vec4f,

  flowBox: vec4f,
  flowStep: vec4f,
  flow: array<vec4f, 64>,


  fields: array<vec4f, 20>,

  wander: vec4f,

  pathA: vec4f,
  pathB: vec4f,

  path: array<vec4f, 16>,
}
@group(0) @binding(0) var<uniform> sim: Sim;




const SD_MASS = 0.08;
const SD_HARD = 0.2;
const SD_WS = 1.0;
const SD_WA = 2.0;
const SD_WC = 1.0;
const SD_WRAND = 0.01;
const SD_TAU = 10.0;
const SD_DRAG0 = 0.24;
const SD_ROLL = 10.0;
const SD_COS_VIEW = -0.95105652;
const SD_G = 9.81;


fn flowAt(p: vec3f) -> vec3f {
  if (sim.flowStep.w < 0.5) { return vec3f(0.0); }
  let g = clamp((p - sim.flowBox.xyz) / sim.flowStep.xyz, vec3f(0.0), vec3f(3.0));
  let c = min(vec3u(floor(g)), vec3u(2u));
  let t = g - vec3f(c);
  var u = vec3f(0.0);
  for (var k = 0u; k < 8u; k = k + 1u) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let w = select(1.0 - t.x, t.x, o.x == 1u) * select(1.0 - t.y, t.y, o.y == 1u) * select(1.0 - t.z, t.z, o.z == 1u);
    let q = c + o;
    u = u + sim.flow[q.x + 4u * q.y + 16u * q.z].xyz * w;
  }
  return u;
}

fn pcgWander(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

fn wanderWave(x: f32) -> f32 {
  let t = abs(fract(x) * 2.0 - 1.0);
  return 2.0 * t * t * (3.0 - 2.0 * t) - 1.0;
}


fn wanderAt(i: u32, p: vec3f) -> vec3f {
  var dirs = array<vec3f, 6>(
    vec3f(0.8, 0.6, 0.0), vec3f(0.0, 0.8, 0.6), vec3f(0.6, 0.0, 0.8),
    vec3f(-0.6, 0.8, 0.0), vec3f(0.0, -0.6, 0.8), vec3f(0.8, 0.0, -0.6),
  );
  let q = p * sim.wander.y;
  let root = pcgWander(i ^ sim.debug.w);
  var w = vec3f(0.0);
  for (var j = 0u; j < 6u; j = j + 1u) {
    let phase = f32(pcgWander(root + j)) / 4294967296.0;
    w[j / 2u] = w[j / 2u] + 0.5 * wanderWave(dot(q, dirs[j]) + phase);
  }
  return w;
}



fn pathTarget(f: vec3f) -> vec4f {
  let n = u32(sim.pathA.x);
  let closed = sim.pathA.y > 0.5;
  let total = sim.pathB.z;
  let segs = select(n - 1u, n, closed);
  var best = 3.4e38;
  var bestS = 0.0;
  for (var j = 0u; j < segs; j = j + 1u) {
    let a = sim.path[j];
    let b = sim.path[(j + 1u) % n];
    let e = b.xyz - a.xyz;
    let l2 = dot(e, e);
    var t = 0.0;
    if (l2 > 0.0) { t = clamp(dot(f - a.xyz, e) / l2, 0.0, 1.0); }
    let dv = f - a.xyz - e * t;
    let d2 = dot(dv, dv);
    if (d2 < best) {
      best = d2;
      bestS = a.w + t * sqrt(l2);
    }
  }
  if (best <= sim.pathA.z * sim.pathA.z) { return vec4f(0.0); }
  var s = bestS + sim.pathA.w;
  if (closed) { s = s - floor(s / total) * total; } else { s = min(s, total); }
  var goalPt = vec3f(0.0);
  for (var j = 0u; j < segs; j = j + 1u) {
    let a = sim.path[j];
    let b = sim.path[(j + 1u) % n];
    let sB = select(b.w, total, j + 1u == n);
    if (s <= sB || j == segs - 1u) {
      let l = sB - a.w;
      var t = 0.0;
      if (l > 0.0) { t = clamp((s - a.w) / l, 0.0, 1.0); }
      goalPt = a.xyz + (b.xyz - a.xyz) * t;
      break;
    }
  }
  return vec4f(goalPt, 1.0);
}

fn hashCell(c: vec3i) -> u32 {
  return ((bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u)) & sim.counts.z;
}
fn cellOf(p: vec3f) -> vec3i {
  return vec3i(floor(p * sim.radii.w));
}
`,yc=vc+`
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < sim.counts.y) {
    grid[id.x] = 0u;
  }
}
`,bc=vc+`
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
@group(0) @binding(2) var<storage, read_write> grid: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> keys: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  let b = hashCell(cellOf(boids[i].pos.xyz));
  keys[i] = b;
  keys[n + i] = atomicAdd(&grid[b], 1u);
}
`,xc=vc+`
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
var<workgroup> temp: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wg: vec3u) {
  let g = sim.counts.y;
  let tid = lid.x;
  let gid = wg.x * 256u + tid;
  temp[tid] = select(0u, grid[gid], gid < g);

  var offset = 1u;
  for (var d = 128u; d > 0u; d = d >> 1u) {
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      temp[bi] = temp[bi] + temp[ai];
    }
    offset = offset << 1u;
  }
  workgroupBarrier();
  if (tid == 0u) {
    grid[2u * g + wg.x] = temp[255u];
    temp[255u] = 0u;
  }

  for (var d = 1u; d < 256u; d = d << 1u) {
    offset = offset >> 1u;
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      let t = temp[ai];
      temp[ai] = temp[bi];
      temp[bi] = temp[bi] + t;
    }
  }
  workgroupBarrier();
  if (gid < g) {
    grid[g + gid] = temp[tid];
  }
}
`,Sc=vc+`
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
var<workgroup> temp: array<u32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3u) {
  let g = sim.counts.y;
  let tid = lid.x;
  let blocks = g >> 8u;
  temp[tid] = select(0u, grid[2u * g + tid], tid < blocks);
  var offset = 1u;
  for (var d = 128u; d > 0u; d = d >> 1u) {
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      temp[bi] = temp[bi] + temp[ai];
    }
    offset = offset << 1u;
  }
  workgroupBarrier();
  if (tid == 0u) {
    temp[255u] = 0u;
  }
  for (var d = 1u; d < 256u; d = d << 1u) {
    offset = offset >> 1u;
    workgroupBarrier();
    if (tid < d) {
      let ai = offset * (2u * tid + 1u) - 1u;
      let bi = offset * (2u * tid + 2u) - 1u;
      let t = temp[ai];
      temp[ai] = temp[bi];
      temp[bi] = temp[bi] + t;
    }
  }
  workgroupBarrier();
  if (tid < blocks) {
    grid[2u * g + 256u + tid] = temp[tid];
  }
}
`,Cc=vc+`
@group(0) @binding(1) var<storage, read_write> grid: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let g = sim.counts.y;
  if (id.x < g) {
    grid[g + id.x] = grid[g + id.x] + grid[2u * g + 256u + (id.x >> 8u)];
  }
}
`,wc=vc+`
@group(0) @binding(1) var<storage, read> grid: array<u32>;
@group(0) @binding(2) var<storage, read_write> keys: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  keys[2u * n + grid[sim.counts.y + keys[i]] + keys[n + i]] = i;
}
`,Tc=vc+`
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
@group(0) @binding(2) var<storage, read> grid: array<u32>;
@group(0) @binding(3) var<storage, read_write> keys: array<u32>;
@group(0) @binding(4) var<storage, read_write> sorted: array<Boid>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  let b = keys[i];
  let start = grid[sim.counts.y + b];
  let m = grid[b];
  var rank = 0u;
  for (var k = 0u; k < m; k = k + 1u) {
    if (keys[2u * n + start + k] < i) { rank = rank + 1u; }
  }
  sorted[start + rank] = boids[i];
  keys[3u * n + start + rank] = i;
}
`,Ec=vc+`
@group(0) @binding(1) var<storage, read> boidsIn: array<Boid>;
@group(0) @binding(2) var<storage, read> sorted: array<Boid>;
@group(0) @binding(3) var<storage, read> keys: array<u32>;
@group(0) @binding(4) var<storage, read> grid: array<u32>;
@group(0) @binding(5) var<storage, read_write> boidsOut: array<Boid>;
@group(0) @binding(6) var<storage, read_write> debugOut: array<vec4f, 8>;

@group(0) @binding(7) var<storage, read> fieldSamples: array<f32>;

fn rotateBy(q: vec4f, s: f32, v: vec3f) -> vec3f {
  let u = q.xyz * s;
  let t = 2.0 * cross(u, v);
  return v + q.w * t + cross(u, t);
}


fn fieldAt(f: u32, p: vec3f) -> vec4f {
  let h0 = sim.fields[5u * f];
  let h1 = sim.fields[5u * f + 1u];
  let h2 = sim.fields[5u * f + 2u];
  let place = sim.fields[5u * f + 3u];
  let rot = sim.fields[5u * f + 4u];
  let q = rotateBy(rot, -1.0, p - place.xyz);
  let size = vec3u(h1.xyz);
  let hi = h0.xyz + h2.xyz * (h1.xyz - vec3f(1.0));
  let c = clamp(q, h0.xyz, hi);
  let away = q - c;
  let g = (c - h0.xyz) / h2.xyz;
  let base = min(vec3u(floor(g)), size - vec3u(2u));
  let t = g - vec3f(base);
  let sx = size.x;
  let sxy = size.x * size.y;
  let o = u32(h0.w) + base.x + base.y * sx + base.z * sxy;
  let c000 = fieldSamples[o];
  let c100 = fieldSamples[o + 1u];
  let c010 = fieldSamples[o + sx];
  let c110 = fieldSamples[o + sx + 1u];
  let c001 = fieldSamples[o + sxy];
  let c101 = fieldSamples[o + sxy + 1u];
  let c011 = fieldSamples[o + sxy + sx];
  let c111 = fieldSamples[o + sxy + sx + 1u];
  let x00 = c000 + (c100 - c000) * t.x;
  let x10 = c010 + (c110 - c010) * t.x;
  let x01 = c001 + (c101 - c001) * t.x;
  let x11 = c011 + (c111 - c011) * t.x;
  let y0 = x00 + (x10 - x00) * t.y;
  let y1 = x01 + (x11 - x01) * t.y;
  let dist = y0 + (y1 - y0) * t.z;
  let outLen = length(away);
  var grad = vec3f(
    ((1.0 - t.z) * ((1.0 - t.y) * (c100 - c000) + t.y * (c110 - c010)) + t.z * ((1.0 - t.y) * (c101 - c001) + t.y * (c111 - c011))),
    (1.0 - t.z) * (x10 - x00) + t.z * (x11 - x01),
    y1 - y0,
  ) / h2.xyz;

  if (outLen > 0.0) { grad = select(grad, away / outLen, away != vec3f(0.0)); }
  let gl = length(grad);
  let n = select(vec3f(0.0, 1.0, 0.0), rotateBy(rot, 1.0, grad / max(gl, 1e-12)), gl > 1e-12);
  return vec4f(n, dist + outLen);
}



fn escapeFrom(i: u32, myPos: vec3f, myVel: vec3f) -> vec4f {
  var nearest = 3.4e38;
  var escape = vec3f(0.0);
  for (var q = 0u; q < sim.entities.y; q = q + 1u) {
    let pp = sim.predators[2u * q];
    let pq = sim.predators[2u * q + 1u];
    if (pq.x <= 0.0) { continue; }
    let delta = myPos - pp.xyz;
    let rel = myVel - pq.yzw;
    let q2 = dot(rel, rel);
    var t = 0.0;
    if (q2 > 0.0) { t = clamp(-dot(delta, rel) / q2, 0.0, sim.zonal.w); }
    let closest = delta + rel * t;
    let dist = length(closest);
    if (dist < pp.w && dist < nearest) {
      nearest = dist;
      if (dist > 0.0) {
        escape = closest / dist;
      } else {

        var side = vec3f(0.0, rel.z, -rel.y);
        if (abs(rel.x) > abs(rel.y)) { side = vec3f(-rel.z, 0.0, rel.x); }
        let sl = length(side);
        if (sl > 0.0) {
          escape = side / sl;
        } else {
          escape = vec3f(f32(i % 3u == 0u), f32(i % 3u == 1u), f32(i % 3u == 2u));
        }
      }
    }
  }
  return vec4f(escape, select(0.0, 1.0, nearest < 3.4e38));
}

fn closer(d2: f32, j: u32, otherD2: f32, otherJ: u32) -> bool {
  return d2 < otherD2 || (d2 == otherD2 && j < otherJ);
}
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let n = sim.counts.x;
  if (i >= n) { return; }
  let me = boidsIn[i];
  let myPos = me.pos.xyz;
  let myVel = me.vel.xyz;
  let h = sim.limits.x;
  let spd = length(myVel);
  let fwd = select(vec3f(0.0, 0.0, 1.0), myVel / max(spd, 1e-5), spd > 1e-5);
  let neighR2 = sim.radii.x * sim.radii.x;
  let sepR = sim.radii.y;
  let cosHalfVision = sim.radii.z;
  let maxN = sim.counts.w;

  let zonal = sim.entities.w == 1u;
  let flight = sim.entities.w == 2u;


  let seeAll = select(select(sepR * 0.5, sepR, zonal), 3.4e38, flight);
  let g = sim.counts.y;
  let c = cellOf(myPos);

  var sepSum = vec3f(0.0);
  var sepCount = 0u;
  var aliSum = vec3f(0.0);
  var cohSum = vec3f(0.0);
  var neighCount = 0u;


  var cenSum = vec3i(0);
  var cenN = 0u;
  var seen: array<u32, 27>;
  var nSeen = 0u;



  var rankD2: array<f32, 128>;
  var rankId: array<u32, 128>;
  var kept = 0u;

  for (var dz = -1; dz <= 1; dz = dz + 1) {
    for (var dy = -1; dy <= 1; dy = dy + 1) {
      for (var dx = -1; dx <= 1; dx = dx + 1) {
        let b = hashCell(c + vec3i(dx, dy, dz));

        var dup = false;
        for (var s = 0u; s < nSeen; s = s + 1u) {
          if (seen[s] == b) { dup = true; }
        }
        if (dup) { continue; }
        seen[nSeen] = b;
        nSeen = nSeen + 1u;
        let start = grid[g + b];
        let cnt = grid[b];
        for (var k = 0u; k < cnt; k = k + 1u) {
          let j = keys[3u * n + start + k];
          if (j == i) { continue; }
          let other = sorted[start + k];
          let diff = other.pos.xyz - myPos;
          let d2 = dot(diff, diff);
          if (d2 <= 1e-8 || d2 > neighR2) { continue; }
          let d = sqrt(d2);
          cenSum = cenSum + vec3i(floor(diff / d * 4096.0 + vec3f(0.5)));
          cenN = cenN + 1u;
          if (dot(diff / d, fwd) < cosHalfVision && d >= seeAll) { continue; }
          if (kept == maxN && !closer(d2, j, rankD2[maxN - 1u], rankId[maxN - 1u])) { continue; }
          var at = kept;
          if (kept == maxN) { at = maxN - 1u; } else { kept = kept + 1u; }
          while (at > 0u && closer(d2, j, rankD2[at - 1u], rankId[at - 1u])) {
            rankD2[at] = rankD2[at - 1u];
            rankId[at] = rankId[at - 1u];
            at = at - 1u;
          }
          rankD2[at] = d2;
          rankId[at] = j;
        }
      }
    }
  }


  for (var r = 0u; r < kept; r = r + 1u) {
    let other = boidsIn[rankId[r]];
    let diff = other.pos.xyz - myPos;
    let d = sqrt(rankD2[r]);
    let dir = diff / d;
    if (d < sepR) {
      sepSum = sepSum - dir * ((sepR - d) / (sepR * max(d, 0.05)));
      sepCount = sepCount + 1u;
    }
    if (dot(dir, fwd) >= cosHalfVision) {
      aliSum = aliSum + other.vel.xyz;
      cohSum = cohSum + other.pos.xyz;
      neighCount = neighCount + 1u;
    }
  }

  let minSpeed = sim.speeds.x;
  let maxSpeed = sim.speeds.y;
  let maxForce = sim.speeds.z;
  let maxTurn = sim.speeds.w;


  var sf = vec3f(0.0);
  var fleeing = false;
  if (flight) {








    let sepSpan = max(sepR - SD_HARD, 1e-6);
    var gs = vec3f(0.0);
    var xs = vec3f(0.0);
    var hs = vec3f(0.0);
    var nCo = 0u;
    for (var r = 0u; r < kept; r = r + 1u) {
      let other = boidsIn[rankId[r]];
      let diff = other.pos.xyz - myPos;
      let d = sqrt(rankD2[r]);
      let u = diff / d;
      let x = clamp((d - SD_HARD) / sepSpan, 0.0, 1.0);
      let s = x * x * x * (x * (6.0 * x - 15.0) + 10.0);
      if (r == 0u) { gs = -u * (1.0 - s); }
      if (dot(u, fwd) >= SD_COS_VIEW) {
        xs = xs + u * s;
        let w = length(other.vel.xyz);
        if (w > 0.0) { hs = hs + other.vel.xyz / w; }
        nCo = nCo + 1u;
      }
    }
    sf = gs * (SD_WS / SD_MASS);
    if (nCo > 0u) {
      let rg = min(2.0 * sqrt(rankD2[kept - 1u]), sim.radii.x);
      let rg2 = rg * rg;
      var gSum = vec3i(0);
      var gN = 0u;
      for (var s = 0u; s < nSeen; s = s + 1u) {
        let start = grid[g + seen[s]];
        let cnt = grid[seen[s]];
        for (var k = 0u; k < cnt; k = k + 1u) {
          let j = keys[3u * n + start + k];
          if (j == i) { continue; }
          let e = sorted[start + k].pos.xyz - myPos;
          let e2 = dot(e, e);
          if (e2 <= 1e-8 || e2 > rg2) { continue; }
          gSum = gSum + vec3i(floor(e / sqrt(e2) * 4096.0 + vec3f(0.5)));
          gN = gN + 1u;
        }
      }
      let cen = min(length(vec3f(gSum)) / (4096.0 * f32(max(gN, 1u))), 1.0);
      sf = sf + xs * ((cen * cen * SD_WC) / (SD_MASS * f32(nCo))) + (hs - fwd * f32(nCo)) * (SD_WA / (SD_MASS * f32(nCo)));
    }

    sf = sf + fwd * ((sim.zonal.y - spd) / SD_TAU);

    let h1 = pcgWander(sim.debug.w ^ (i * 0x9e3779b9u) ^ bitcast<u32>(myPos.x));
    let h2 = pcgWander(h1 ^ bitcast<u32>(myPos.z));
    let rz = f32(h1) / 4294967296.0 * 2.0 - 1.0;
    let rphi = f32(h2) / 4294967296.0 * 6.283185307;
    let rr = sqrt(max(0.0, 1.0 - rz * rz));
    sf = sf + vec3f(rr * cos(rphi), rz, rr * sin(rphi)) * (SD_WRAND / SD_MASS);
    let escape = escapeFrom(i, myPos, myVel);
    if (escape.w > 0.5) {
      fleeing = true;
      sf = sf + escape.xyz * maxForce;
    }
  } else if (zonal) {



    var rep = vec3f(0.0);
    var ori = vec3f(0.0);
    var att = vec3f(0.0);
    var repelling = false;
    for (var r = 0u; r < kept; r = r + 1u) {
      let other = boidsIn[rankId[r]];
      let d = sqrt(rankD2[r]);
      let u = (other.pos.xyz - myPos) / d;
      if (d < sepR) {
        repelling = true;
        rep = rep - u;
      } else if (dot(u, fwd) >= cosHalfVision) {
        if (d <= sim.zonal.x) {
          let w = length(other.vel.xyz);
          if (w > 0.0) { ori = ori + other.vel.xyz / w; }
        } else {
          att = att + u;
        }
      }
    }
    var goal = fwd;
    if (repelling) {
      let l = length(rep);
      if (l > 0.0) { goal = rep / l; }
    } else {
      let escape = escapeFrom(i, myPos, myVel);
      if (escape.w > 0.5) {
        fleeing = true;
        goal = escape.xyz;
      } else {
        let ol = length(ori);
        let tl = length(att);
        var social = vec3f(0.0);
        if (ol > 0.0) { social = social + ori / ol; }
        if (tl > 0.0) { social = social + att / tl; }
        let sl = length(social);
        if (sl > 0.0) { goal = social / sl; }
      }
    }
    sf = (goal * sim.zonal.y - myVel) * sim.zonal.z;
  } else if (sepCount > 0u && sim.weights.x > 0.0) {
    let sl = length(sepSum);
    if (sl > 1e-5) { sf = (sepSum * (maxSpeed / sl) - myVel) * sim.weights.x; }
  }
  var af = vec3f(0.0);
  var cf = vec3f(0.0);
  if (!zonal && !flight && neighCount > 0u) {
    if (sim.weights.y > 0.0) {
      let al = length(aliSum);
      if (al > 1e-5) { af = (aliSum * (maxSpeed / al) - myVel) * sim.weights.y; }
    }
    if (sim.weights.z > 0.0) {
      let toCenter = cohSum / f32(neighCount) - myPos;
      let cl = length(toCenter);


      let centrality = min(length(vec3f(cenSum)) / (4096.0 * f32(max(cenN, 1u))), 1.0);
      if (cl > 1e-5) { cf = (toCenter * (maxSpeed / cl) - myVel) * sim.weights.z * centrality; }
    }
  }

  var attF = vec3f(0.0);
  for (var a = 0u; a < sim.entities.x; a = a + 1u) {
    let ap = sim.attractors[2u * a];
    let ar = sim.attractors[2u * a + 1u].x;
    if (ap.w <= 0.0) { continue; }
    let toA = ap.xyz - myPos;
    let d = length(toA);
    if (d > 1e-4 && (ar <= 0.0 || d < ar)) {
      let falloff = select(1.0, 1.0 - d / ar, ar > 0.0);
      attF = attF + (toA * (maxSpeed / d) - myVel) * (ap.w * falloff);
    }
  }


  if (sim.pathA.x > 0.5) {
    let pt = pathTarget(myPos + myVel * sim.pathB.y);
    if (pt.w > 0.5) {
      let toP = pt.xyz - myPos;
      let d = length(toP);
      if (d > 1e-4) { attF = attF + (toP * (maxSpeed / d) - myVel) * sim.pathB.x; }
    }
  }


  var wanF = vec3f(0.0);
  if (sim.wander.x > 0.0) { wanF = wanderAt(i, myPos) * (sim.wander.x * maxForce); }


  var predF = vec3f(0.0);
  for (var q = 0u; q < select(sim.entities.y, 0u, zonal || flight); q = q + 1u) {
    let pp = sim.predators[2u * q];
    let ps = sim.predators[2u * q + 1u].x;
    if (ps <= 0.0) { continue; }
    let away = myPos - pp.xyz;
    let d = length(away);
    if (d < pp.w && d > 1e-5) {
      let u = 1.0 - d / pp.w;
      predF = predF + away * ((ps * (1.0 + 2.0 * u * u)) / d);
      fleeing = true;
    }
  }

  var obsF = vec3f(0.0);
  var dodging = false;
  let margin = max(sim.limits.y, 0.001);
  let obsMargin = max(margin * 0.6, sepR);
  for (var o = 0u; o < sim.entities.z; o = o + 1u) {
    let op = sim.obstacles[2u * o];
    let os = sim.obstacles[2u * o + 1u].x;
    let avoidR = op.w + obsMargin;
    let away = myPos - op.xyz;
    let d = length(away);
    if (d < avoidR && d > 1e-5) {
      let t = 1.0 - d / avoidR;
      obsF = obsF + away * ((os * t * t * maxForce) / d);
      dodging = true;
    }
  }

  for (var f = 0u; f < sim.debug.z; f = f + 1u) {
    let fs = fieldAt(f, myPos);
    let fm = select(obsMargin, sim.fields[5u * f + 1u].w, sim.fields[5u * f + 1u].w > 0.0);
    if (fs.w < fm) {
      let t = min(1.0, 1.0 - fs.w / fm);
      obsF = obsF + fs.xyz * (sim.fields[5u * f + 2u].w * t * t * maxForce);
      dodging = true;
    }
  }


  var bndF = vec3f(0.0);
  let bndScale = sim.weights.w * maxForce;
  let bCenter = sim.boundsCenter.xyz;
  let bHalf = sim.boundsHalf.xyz;
  let bRad = sim.boundsHalf.w;
  let rel = myPos - bCenter;
  if (sim.boundsCenter.w > 0.5) {
    let d = length(rel);
    let inner = max(0.0, bRad - margin);
    if (d > inner && d > 1e-5) {
      let t = min(2.0, (d - inner) / margin);
      bndF = -rel * ((t * t * bndScale) / d);
    }
  } else {
    let inner = max(vec3f(0.0), bHalf - vec3f(margin));
    for (var k = 0; k < 3; k = k + 1) {
      if (rel[k] > inner[k]) {
        let t = min(2.0, (rel[k] - inner[k]) / margin);
        bndF[k] = -(t * t) * bndScale;
      } else if (rel[k] < -inner[k]) {
        let t = min(2.0, (-inner[k] - rel[k]) / margin);
        bndF[k] = t * t * bndScale;
      }
    }
  }


  var acc = sf + af + cf + attF + wanF + bndF;
  let baseLen = length(acc);
  if (!flight && baseLen > maxForce) { acc = acc * (maxForce / baseLen); }
  acc = acc + predF + obsF;
  let totalCap = select(maxForce, maxForce * 2.5, fleeing || dodging);
  let totalLen = length(acc);
  if (!flight && totalLen > totalCap) { acc = acc * (totalCap / totalLen); }



  let aPar = dot(acc, fwd);
  var lat = acc - fwd * aPar;
  let latLen = length(lat);
  let turnCap = select(maxTurn, maxTurn * 2.0, fleeing || dodging);
  if (!flight && latLen > turnCap) { lat = lat * (turnCap / latLen); }
  acc = fwd * aPar + lat;




  var flightBank = 0.0;
  if (flight) {
    var rgt = vec3f(fwd.z, 0.0, -fwd.x);
    let rl = length(rgt);
    rgt = select(vec3f(1.0, 0.0, 0.0), rgt / max(rl, 1e-12), rl > 1e-4);
    let up0 = vec3f(-fwd.y * fwd.x, 1.0 - fwd.y * fwd.y, -fwd.y * fwd.z);
    let ul = length(up0);
    let up = select(vec3f(0.0, 0.0, 1.0), up0 / max(ul, 1e-12), ul > 1e-4);
    let q = (spd / sim.zonal.y) * (spd / sim.zonal.y);
    let liftA = SD_G * q;
    let pull = dot(acc, rgt);
    acc = acc - rgt * pull;
    let want = clamp(atan2(-pull, max(liftA, 1e-3)), -1.4, 1.4);
    flightBank = me.vel.w + (want - me.vel.w) * min(1.0, SD_ROLL * h);
    let thrust = SD_DRAG0 * (1.0 - q) / SD_MASS;
    acc = acc + (up * cos(flightBank) - rgt * sin(flightBank)) * liftA + fwd * thrust - vec3f(0.0, SD_G, 0.0);
  }


  var nv = myVel + acc * h;
  var nSpd = length(nv);
  let hiSpd = select(maxSpeed, maxSpeed * 1.35, fleeing);
  if (nSpd < 1e-5) {
    nv = fwd * minSpeed;
    nSpd = minSpeed;
  } else if (nSpd < minSpeed || nSpd > hiSpd) {
    let goal = select(hiSpd, minSpeed, nSpd < minSpeed);
    nv = nv * (goal / nSpd);
    nSpd = goal;
  }

  var np = myPos + (nv + flowAt(myPos)) * h;


  let boidRad = sim.limits.z * 0.35;
  for (var o = 0u; o < sim.entities.z; o = o + 1u) {
    let op = sim.obstacles[2u * o];
    let diff = np - op.xyz;
    let d = length(diff);
    let minD = op.w + boidRad;
    if (d < minD) {
      let nrm = select(vec3f(0.0, 1.0, 0.0), diff / max(d, 1e-5), d > 1e-5);
      np = op.xyz + nrm * minD;
      let vn = dot(nv, nrm);
      if (vn < 0.0) { nv = nv - nrm * (1.5 * vn); }
    }
  }

  for (var f = 0u; f < sim.debug.z; f = f + 1u) {
    var fs = fieldAt(f, np);
    if (fs.w >= boidRad) { continue; }
    let nrm = fs.xyz;
    for (var it = 0u; it < 3u && fs.w < boidRad; it = it + 1u) {
      np = np + fs.xyz * (boidRad - fs.w);
      fs = fieldAt(f, np);
    }
    let vn = dot(nv, nrm);
    if (vn < 0.0) { nv = nv - nrm * (1.5 * vn); }
  }


  if (sim.boundsCenter.w > 0.5) {
    let r = np - bCenter;
    let d = length(r);
    if (d > bRad) {
      let nrm = r / d;
      np = bCenter + nrm * bRad;
      let vn = dot(nv, nrm);
      if (vn > 0.0) { nv = nv - nrm * (1.5 * vn); }
    }
  } else {
    let hi = bCenter + bHalf;
    let lo = bCenter - bHalf;
    for (var k = 0; k < 3; k = k + 1) {
      if (np[k] > hi[k]) {
        np[k] = hi[k];
        if (nv[k] > 0.0) { nv[k] = -nv[k] * 0.6; }
      } else if (np[k] < lo[k]) {
        np[k] = lo[k];
        if (nv[k] < 0.0) { nv[k] = -nv[k] * 0.6; }
      }
    }
  }


  let newFwd = nv / max(length(nv), 1e-5);
  var right2 = vec2f(newFwd.z, -newFwd.x);
  let rLen = length(right2);
  right2 = select(vec2f(1.0, 0.0), right2 / rLen, rLen > 1e-4);
  let latDotRight = lat.x * right2.x + lat.z * right2.y;
  let targetBank = clamp(-latDotRight * sim.anim.x * sim.anim.z * 0.12, -1.1, 1.1);
  let newBank = me.vel.w + (targetBank - me.vel.w) * min(1.0, h * 6.0);
  let sRatio = clamp((nSpd - minSpeed) / max(maxSpeed - minSpeed, 1e-3), 0.0, 1.0);
  let twoPi = 6.283185307;
  let rawPhase = me.pos.w + h * sim.anim.y * (0.75 + 0.55 * sRatio) * twoPi;
  let newPhase = rawPhase - floor(rawPhase / twoPi) * twoPi;

  boidsOut[i] = Boid(vec4f(np, newPhase), vec4f(nv, select(newBank, flightBank, flight)));


  if (sim.debug.x != 0u && i == sim.debug.y) {
    debugOut[0] = vec4f(np, newBank);
    debugOut[1] = vec4f(nv, f32(neighCount));
    debugOut[2] = vec4f(sf, f32(sepCount));
    debugOut[3] = vec4f(af, 0.0);
    debugOut[4] = vec4f(cf, 0.0);
    debugOut[5] = vec4f(predF, 0.0);
    debugOut[6] = vec4f(vec3f(c), sim.limits.w);
    debugOut[7] = vec4f(0.0, 0.0, 0.0, 1.0);
  }
}
`,Dc=`
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
struct RenderUniform {
  camera: mat4x4f,

  eyeScale: vec4f,

  lightDirAmb: vec4f,

  primaryFlap: vec4f,

  accentMode: vec4f,

  lightColorEncode: vec4f,

  ambientLit: vec4f,
}
@group(0) @binding(0) var<uniform> r: RenderUniform;
@group(0) @binding(1) var<storage, read> boids: array<Boid>;

@group(0) @binding(2) var<storage, read> meshCorners: array<vec4f>;
struct Out {
  @builtin(position) clip: vec4f,
  @location(0) normal: vec3f,
  @location(1) color: vec3f,
  @location(2) world: vec3f,
}

fn boidHash(v: u32) -> f32 {
  var x = v * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  x = (x >> 22u) ^ x;
  return f32(x & 0xffffu) / 65535.0;
}
fn encodeSrgb(c: vec3f) -> vec3f {
  let k = max(c, vec3f(0.0));
  return select(1.055 * pow(k, vec3f(1.0 / 2.4)) - 0.055, k * 12.92, k <= vec3f(0.0031308));
}
@vertex
fn vertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) instance: u32) -> Out {
  let b = boids[instance];
  let cPos = meshCorners[corner * 2u];
  let cNrm = meshCorners[corner * 2u + 1u];
  var lp = cPos.xyz;
  var ln = cNrm.xyz;
  let w = cPos.w;
  let phase = b.pos.w;
  let amp = r.primaryFlap.w;
  if (r.accentMode.w < 0.5) {

    let flap = sin(phase) * amp * w;
    lp.y = lp.y + flap * abs(lp.x);
    let tilt = flap * select(-1.0, 1.0, lp.x >= 0.0) * 0.45;
    ln = normalize(vec3f(ln.x - tilt, ln.y + 0.1, ln.z));
  } else {

    let wave = sin(phase + lp.z * 3.5) * amp * w;
    lp.x = lp.x + wave * 0.55;
    let twist = cos(phase + lp.z * 3.5) * amp * w * 0.35;
    ln = normalize(vec3f(ln.x, ln.y, ln.z - twist));
  }

  let spd = length(b.vel.xyz);
  let fwd = select(vec3f(0.0, 0.0, 1.0), b.vel.xyz / max(spd, 1e-5), spd > 1e-5);
  let upHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(fwd.y) > 0.96);
  let right0 = normalize(cross(upHint, fwd));
  let up0 = cross(fwd, right0);
  let cb = cos(b.vel.w);
  let sb = sin(b.vel.w);
  let right = right0 * cb + up0 * sb;
  let up = -right0 * sb + up0 * cb;
  let world = b.pos.xyz + (right * lp.x + up * lp.y + fwd * lp.z) * r.eyeScale.w;
  var o: Out;
  o.clip = r.camera * vec4f(world, 1.0);
  o.normal = normalize(right * ln.x + up * ln.y + fwd * ln.z);
  o.color = mix(r.primaryFlap.rgb, r.accentMode.rgb, clamp(cNrm.w * 0.72 + boidHash(instance) * 0.28, 0.0, 1.0));
  o.world = world;
  return o;
}
@fragment
fn fragment(i: Out) -> @location(0) vec4f {

  let n = normalize(i.normal);
  let v = normalize(r.eyeScale.xyz - i.world);
  let ndl = max(dot(n, r.lightDirAmb.xyz), 0.0);
  let hemi = 0.5 + 0.5 * n.y;
  let amb = r.lightDirAmb.w;
  let rim = pow(1.0 - max(dot(n, v), 0.0), 2.5) * 0.22;
  let lit = amb * (0.65 + 0.35 * hemi) + (1.0 - amb) * ndl;
  let rgb = i.color * r.lightColorEncode.rgb * lit + r.accentMode.rgb * rim;
  return vec4f(select(rgb, encodeSrgb(rgb), r.lightColorEncode.w > 0.5), 1.0);
}
`,Oc=Dc.slice(Dc.indexOf(`@fragment`));function kc(e,t,n){let r=`i.color * r.lightColorEncode.rgb * (max(dot(n, r.lightDirAmb.xyz), 0.0) * 0.31830989)`;return e+Dc.replace(Oc,`@fragment
fn fragment(i: Out) -> @location(0) vec4f {
  let n = normalize(i.normal);
  let g = r.ambientLit.w;
  let sky = r.ambientLit.rgb * ((1.0 + n.y) + g * (1.0 - n.y)) / (1.0 + g);
  var rgb = i.color * sky + ${n?`shadowLit(${r}, i.world, n)`:r};
  ${t?`rgb = rgb + clusterLighting(i.clip.xy, i.world, n, r.eyeScale.xyz, i.color, 1.0, 0.0, vec3f(0.04), 1.0);`:``}
  return vec4f(select(rgb, encodeSrgb(rgb), r.lightColorEncode.w > 0.5), 1.0);
}
`)}var Ac=`
struct DebugUniform {
  camera: mat4x4f,

  boundsCenterShape: vec4f,

  boundsHalfRad: vec4f,

  radiiVision: vec4f,

  flags: vec4f,

  velocity: vec4f,
}
@group(0) @binding(0) var<uniform> d: DebugUniform;
struct Out {
  @builtin(position) clip: vec4f,
  @location(0) color: vec3f,
}
fn encodeSrgb(c: vec3f) -> vec3f {
  let k = max(c, vec3f(0.0));
  return select(1.055 * pow(k, vec3f(1.0 / 2.4)) - 0.055, k * 12.92, k <= vec3f(0.0031308));
}
@fragment
fn fragment(i: Out) -> @location(0) vec4f {
  return vec4f(select(i.color, encodeSrgb(i.color), d.flags.w > 0.5), 1.0);
}
`,jc=Ac+`
struct Boid {
  pos: vec4f,
  vel: vec4f,
}
@group(0) @binding(1) var<storage, read> boids: array<Boid>;
@vertex
fn vertex(@builtin(vertex_index) vid: u32, @builtin(instance_index) instance: u32) -> Out {
  let b = boids[instance];
  let tip = b.pos.xyz + b.vel.xyz * d.velocity.x;
  let t = clamp(length(b.vel.xyz) / max(d.velocity.y, 1e-5), 0.0, 1.0);
  var o: Out;
  o.clip = d.camera * vec4f(select(b.pos.xyz, tip, vid == 1u), 1.0);
  o.color = mix(vec3f(0.2, 0.55, 1.0), vec3f(1.0, 0.25, 0.2), t);
  return o;
}
`,Mc=Ac+`

@group(0) @binding(1) var<storage, read> debugBuf: array<vec4f, 8>;

fn boxEdgeVertex(edgeIdx: u32, endBit: u32, center: vec3f, size: vec3f) -> vec3f {
  var a = vec3f(0.0);
  var b = vec3f(0.0);
  switch (edgeIdx) {
    case 0u: { a = vec3f(-1.0, -1.0, -1.0); b = vec3f(1.0, -1.0, -1.0); }
    case 1u: { a = vec3f(1.0, -1.0, -1.0); b = vec3f(1.0, -1.0, 1.0); }
    case 2u: { a = vec3f(1.0, -1.0, 1.0); b = vec3f(-1.0, -1.0, 1.0); }
    case 3u: { a = vec3f(-1.0, -1.0, 1.0); b = vec3f(-1.0, -1.0, -1.0); }
    case 4u: { a = vec3f(-1.0, 1.0, -1.0); b = vec3f(1.0, 1.0, -1.0); }
    case 5u: { a = vec3f(1.0, 1.0, -1.0); b = vec3f(1.0, 1.0, 1.0); }
    case 6u: { a = vec3f(1.0, 1.0, 1.0); b = vec3f(-1.0, 1.0, 1.0); }
    case 7u: { a = vec3f(-1.0, 1.0, 1.0); b = vec3f(-1.0, 1.0, -1.0); }
    case 8u: { a = vec3f(-1.0, -1.0, -1.0); b = vec3f(-1.0, 1.0, -1.0); }
    case 9u: { a = vec3f(1.0, -1.0, -1.0); b = vec3f(1.0, 1.0, -1.0); }
    case 10u: { a = vec3f(1.0, -1.0, 1.0); b = vec3f(1.0, 1.0, 1.0); }
    default: { a = vec3f(-1.0, -1.0, 1.0); b = vec3f(-1.0, 1.0, 1.0); }
  }
  return center + select(a, b, endBit == 1u) * size;
}
@vertex
fn vertex(@builtin(vertex_index) vid: u32) -> Out {
  let seg = vid >> 1u;
  let endBit = vid & 1u;
  var o: Out;

  o.clip = vec4f(2.0, 2.0, 2.0, 1.0);
  o.color = vec3f(1.0);
  let showGrid = d.flags.x > 0.5;
  let showPerc = d.flags.y > 0.5;
  let showVecs = d.flags.z > 0.5;
  let twoPi = 6.283185307;
  let bPos = debugBuf[0].xyz;
  let bVel = debugBuf[1].xyz;
  let hasBoid = debugBuf[7].w > 0.5;
  let spd = length(bVel);
  let fwd = select(vec3f(0.0, 0.0, 1.0), bVel / max(spd, 1e-5), spd > 1e-5);
  let upHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(fwd.y) > 0.96);
  let right = normalize(cross(upHint, fwd));
  let up = cross(fwd, right);
  var world = vec3f(0.0);
  var col = vec3f(0.35, 0.75, 1.0);
  var shown = false;

  if (seg < 12u) {

    if (showGrid && d.boundsCenterShape.w < 0.5) {
      world = boxEdgeVertex(seg, endBit, d.boundsCenterShape.xyz, d.boundsHalfRad.xyz);
      col = vec3f(0.35, 0.78, 1.0);
      shown = true;
    }
  } else if (seg < 108u) {

    if (showGrid && d.boundsCenterShape.w > 0.5) {
      let local = seg - 12u;
      let ring = local / 32u;
      let ang = f32(local % 32u + endBit) * (twoPi / 32.0);
      var dir = vec3f(cos(ang), 0.0, sin(ang));
      if (ring == 1u) { dir = vec3f(cos(ang), sin(ang), 0.0); }
      else if (ring == 2u) { dir = vec3f(0.0, cos(ang), sin(ang)); }
      world = d.boundsCenterShape.xyz + dir * d.boundsHalfRad.w;
      col = vec3f(0.35, 0.78, 1.0);
      shown = true;
    }
  } else if (seg < 132u) {

    if (showGrid && hasBoid) {
      let cell = debugBuf[6];
      let cellCenter = (cell.xyz + vec3f(0.5)) * cell.w;
      let inner = seg < 120u;
      world = boxEdgeVertex(select(seg - 120u, seg - 108u, inner), endBit, cellCenter, vec3f(cell.w * select(1.5, 0.5, inner)));
      col = select(vec3f(0.95, 0.62, 0.18), vec3f(1.0, 0.92, 0.25), inner);
      shown = true;
    }
  } else if (seg < 180u) {

    if (showPerc && hasBoid) {
      let local = seg - 132u;
      let ang = f32(local % 24u + endBit) * (twoPi / 24.0);
      let axisA = select(right, up, local / 24u == 1u);
      world = bPos + (fwd * cos(ang) + axisA * sin(ang)) * d.radiiVision.y;
      col = vec3f(1.0, 0.32, 0.35);
      shown = true;
    }
  } else if (seg < 228u) {

    if (showPerc && hasBoid) {
      let local = seg - 180u;
      let halfAng = d.radiiVision.z;
      let t0 = -halfAng + f32(local % 24u + endBit) * (2.0 * halfAng / 24.0);
      let axisA = select(right, up, local / 24u == 1u);
      world = bPos + (fwd * cos(t0) + axisA * sin(t0)) * d.radiiVision.x;
      col = vec3f(0.22, 0.92, 0.85);
      shown = true;
    }
  } else if (seg < 252u) {

    if (showPerc && hasBoid) {
      let halfAng = d.radiiVision.z;
      let phi = f32(seg - 228u + endBit) * (twoPi / 24.0);
      world = bPos + fwd * (cos(halfAng) * d.radiiVision.x) + (right * cos(phi) + up * sin(phi)) * (sin(halfAng) * d.radiiVision.x);
      col = vec3f(0.22, 0.92, 0.85);
      shown = true;
    }
  } else if (seg < 256u) {

    if (showPerc && hasBoid && d.radiiVision.z < 3.09) {
      let halfAng = d.radiiVision.z;
      let phi = f32(seg - 252u) * 1.5707963;
      let tip = bPos + fwd * (cos(halfAng) * d.radiiVision.x) + (right * cos(phi) + up * sin(phi)) * (sin(halfAng) * d.radiiVision.x);
      world = select(bPos, tip, endBit == 1u);
      col = vec3f(0.22, 0.92, 0.85);
      shown = true;
    }
  } else if (seg < 259u) {

    if ((showVecs || showPerc) && hasBoid) {
      let span = max(d.radiiVision.y * 0.3, 0.35);
      var axis = vec3f(span, 0.0, 0.0);
      if (seg == 257u) { axis = vec3f(0.0, span, 0.0); }
      else if (seg == 258u) { axis = vec3f(0.0, 0.0, span); }
      world = select(bPos - axis, bPos + axis, endBit == 1u);
      col = vec3f(1.0);
      shown = true;
    }
  } else if (seg < 274u) {


    if (showVecs && hasBoid) {
      let local = seg - 259u;
      let vecIdx = local / 3u;
      let part = local % 3u;
      var vecVal = debugBuf[2u + min(vecIdx, 4u) - 1u].xyz * 0.18;
      col = vec3f(1.0, 0.55, 0.15);
      if (vecIdx == 0u) { vecVal = bVel * 0.25; col = vec3f(1.0); }
      else if (vecIdx == 1u) { col = vec3f(1.0, 0.28, 0.35); }
      else if (vecIdx == 2u) { col = vec3f(0.22, 0.88, 1.0); }
      else if (vecIdx == 3u) { col = vec3f(0.28, 0.95, 0.45); }
      let vLen = length(vecVal);
      if (vLen > 0.02) {
        let len = min(vLen, max(d.radiiVision.x * 1.4, 3.0));
        let vDir = vecVal / vLen;
        let tip = bPos + vDir * len;
        let sideHint = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(vDir.y) > 0.92);
        let side = normalize(cross(sideHint, vDir));
        let headLen = min(len * 0.25, 0.4);
        if (part == 0u) {
          world = select(bPos, tip, endBit == 1u);
        } else {
          let s = select(-1.0, 1.0, part == 1u);
          world = select(tip, tip - vDir * headLen + side * (headLen * 0.5 * s), endBit == 1u);
        }
        shown = true;
      }
    }
  }
  if (shown) {
    o.clip = d.camera * vec4f(world, 1.0);
    o.color = col;
  }
  return o;
}
`,Nc=262144,Pc=1048576,Fc=16384,Ic=.05,Lc=.075/1.05,Rc=.28*.45/.5,zc=Object.freeze({bird:Object.freeze({species:`European starling (Sturnus vulgaris)`,scale:.2,separationRadius:1.05,neighborRadius:2.9,minSpeed:6.9,cruiseSpeed:10.6,maxSpeed:15.2,maxForce:14,maxTurnAccel:12,boundsHalfSize:Object.freeze([18,10,18]),boundsMargin:3,predatorRadius:6,responseSeconds:.5}),fish:Object.freeze({species:`rummy-nose tetra (Hemigrammus rhodostomus)`,scale:.0155,separationRadius:.03,neighborRadius:.2,orientationRadius:.075,minSpeed:.0155,cruiseSpeed:.14,maxSpeed:.28,maxForce:Rc*14/12,maxTurnAccel:Rc,boundsHalfSize:Object.freeze([18*Lc,10*Lc,18*Lc]),boundsMargin:3*Lc,predatorRadius:6*Lc,responseSeconds:.8})}),Bc=Object.freeze({count:4096,seed:1337,preset:`bird`,boundsMargin:3,boundsStrength:6,separation:1.8,alignment:1.1,cohesion:1,neighborRadius:2.9,separationRadius:1.05,visionAngle:Math.PI*1.5,maxNeighbors:7,minSpeed:6.9,maxSpeed:15.2,maxForce:14,maxTurnAccel:12,scale:.2,bankStrength:.55,flapAmplitude:.45,ambient:.38});function Y(e){return new W(`unsupported`,`${e} See https://margoengine.com/errors#flocking`)}function Vc(e){return Math.max(e.neighborRadius,e.separationRadius)}function Hc(e){let t=Math.imul(e>>>0,747796405)+2891336453>>>0,n=Math.imul((t>>>(t>>>28)+4^t)>>>0,277803737)>>>0;return(n>>>22^n)>>>0}var Uc=new Float32Array(1),Wc=new Uint32Array(Uc.buffer);function Gc(e){return Uc[0]=e,Wc[0]}var Kc=[.8,.6,0,0,.8,.6,.6,0,.8,-.6,.8,0,0,-.6,.8,.8,0,-.6];function qc(e){let t=Math.abs((e-Math.floor(e))*2-1);return 2*t*t*(3-2*t)-1}function Jc(e,t,n,r,i,a){let o=n*e.wanderInvScale,s=r*e.wanderInvScale,c=i*e.wanderInvScale,l=Hc((t^e.seedHash)>>>0);for(let e=0;e<3;e++){let t=0;for(let n=0;n<2;n++){let r=e*2+n,i=r*3,a=Hc(l+r>>>0)/4294967296;t+=qc(o*Kc[i]+s*Kc[i+1]+c*Kc[i+2]+a)}a[e]=.5*t}}var Yc=[0,0,0];function Xc(e,t,n,r,i){let{points:a,count:o,loop:s,length:c}=e,l=s?o:o-1,u=1/0,d=0;for(let e=0;e<l;e++){let i=e*4,s=(e+1)%o*4,c=a[s]-a[i],l=a[s+1]-a[i+1],f=a[s+2]-a[i+2],p=c*c+l*l+f*f,m=p>0?((t-a[i])*c+(n-a[i+1])*l+(r-a[i+2])*f)/p:0;m=m<0?0:m>1?1:m;let h=t-a[i]-c*m,g=n-a[i+1]-l*m,_=r-a[i+2]-f*m,v=h*h+g*g+_*_;v<u&&(u=v,d=a[i+3]+m*Math.sqrt(p))}if(u<=e.radius*e.radius)return!1;let f=d+e.lookahead;f=s?f-Math.floor(f/c)*c:Math.min(f,c);for(let e=0;e<l;e++){let t=e*4,n=(e+1)%o*4,r=e+1===o?c:a[n+3];if(f<=r||e===l-1){let e=r-a[t+3],o=e>0?Math.min(1,Math.max(0,(f-a[t+3])/e)):0;i[0]=a[t]+(a[n]-a[t])*o,i[1]=a[t+1]+(a[n+1]-a[t+1])*o,i[2]=a[t+2]+(a[n+2]-a[t+2])*o;break}}return!0}var Zc=[0,0,0];function Qc(e){return e>32768?65536:e>12288?32768:16384}function $c(e,t,n,r){let i=Math.imul(e|0,73856093),a=Math.imul(t|0,19349663),o=Math.imul(n|0,83492791);return(i^a^o)>>>0&r}var X=(e,t,n,r,i=1/0)=>{let a=e===void 0?t:e;if(typeof a!=`number`||!Number.isFinite(a)||a<r||a>i)throw Y(`Flock ${n} is ${String(a)}; pass a finite number from ${r} to ${i}.`);return a},el=(e,t,n,r,i)=>{let a=e===void 0?t:e;if(typeof a!=`number`||!Number.isInteger(a)||a<r||a>i)throw Y(`Flock ${n} is ${String(a)}; pass a whole number from ${r} to ${i}.`);return a},tl=(e,t)=>{let n=e;if(!n||n.length!==3||![0,1,2].every(e=>typeof n[e]==`number`&&Number.isFinite(n[e])))throw Y(`Flock ${t} must be three finite numbers [x, y, z].`);return n},nl=(e,t)=>{let n=new Float32Array(3);try{Rt(e,n,0)}catch(e){throw Y(`Flock ${t} is not a colour (${e.message}); pass a hex string or linear [r, g, b].`)}return[n[0],n[1],n[2]]},rl=(e,t,n)=>{let r=e??[];if(!Array.isArray(r)||r.length>t)throw Y(`Flock ${n} must be an array of at most ${t} items; pass fewer.`);return r.forEach((e,t)=>{if(!e||typeof e!=`object`)throw Y(`Flock ${n}[${t}] must be an object with a position.`)}),r};function il(e,t){if(e==null)return null;let n=typeof e==`object`?e.points:void 0;if(!Array.isArray(n)||n.length<2||n.length>16)throw Y(`Flock path.points must be an array of 2 to 16 points; pass e.g. [[0, 0, 0], [10, 0, 0]].`);let r=n.length,i=!!(e.loop??!1),a=new Float64Array(r*4),o=0;for(let e=0;e<r;e++){let t=tl(n[e],`path.points[${e}]`);e>0&&(o+=Math.hypot(t[0]-a[e*4-4],t[1]-a[e*4-3],t[2]-a[e*4-2])),a.set([t[0],t[1],t[2],o],e*4)}if(i&&(o+=Math.hypot(a[0]-a[r*4-4],a[1]-a[r*4-3],a[2]-a[r*4-2])),!(o>1e-6))throw Y(`Flock path has zero length; pass at least two different points.`);return{points:a,count:r,loop:i,radius:X(e.radius,t,`path.radius`,0),lookahead:X(e.lookahead,2*t,`path.lookahead`,1e-6),predictSeconds:X(e.predictSeconds,.5,`path.predictSeconds`,0),strength:X(e.strength,2.5,`path.strength`,0),length:o}}var al=new WeakMap;function ol(e){let t=e??[];if(!Array.isArray(t)||t.length>4)throw Y(`Flock fields must be an array of at most 4 items; pass fewer.`);let n=0;return t.map((e,t)=>{let r=`fields[${t}]`;if(!e||typeof e!=`object`||!e.field||typeof e.field!=`object`)throw Y(`Flock ${r} must be an object with a field (a MeshSDF from bakeSDF of @margoengine/bvh/sdf).`);let i=e.field,a=i.size;if(!a||a.length!==3||![0,1,2].every(e=>Number.isInteger(a[e])&&a[e]>=2&&a[e]<=512))throw Y(`Flock ${r}.field.size must be three whole numbers from 2 to 512.`);let o=tl(i.min,`${r}.field.min`),s=tl(i.max,`${r}.field.max`);if(![0,1,2].every(e=>s[e]>o[e]))throw Y(`Flock ${r}.field.max must be above its min on every axis.`);let c=a[0]*a[1]*a[2];if(n+=c,n>1048576)throw Y(`Flock fields hold more than ${Pc} samples in all; bake a lower resolution.`);if(!i.data||i.data.length!==c)throw Y(`Flock ${r}.field.data must hold size[0] * size[1] * size[2] = ${c} samples.`);if(al.get(i)!==i.data){for(let e=0;e<c;e++)if(!Number.isFinite(i.data[e]))throw Y(`Flock ${r}.field.data[${e}] is not finite; bake it again.`);al.set(i,i.data)}let l=e.body?wl(e.body.position,`${r}.body.position`):tl(e.position??[0,0,0],`${r}.position`),u=e.body?.rotation??e.rotation??[0,0,0,1];if(!u||u.length!==4||![0,1,2,3].every(e=>Number.isFinite(u[e])))throw Y(`Flock ${r}.rotation must be four finite numbers [x, y, z, w].`);let d=Math.hypot(u[0],u[1],u[2],u[3]);if(!(d>1e-6))throw Y(`Flock ${r}.rotation must not be zero; pass [0, 0, 0, 1].`);return{data:i.data,size:[a[0],a[1],a[2]],min:o,spacing:[0,1,2].map(e=>(s[e]-o[e])/(a[e]-1)),position:[l[0],l[1],l[2]],rotation:[u[0]/d,u[1]/d,u[2]/d,u[3]/d],margin:e.margin===void 0?0:X(e.margin,0,`${r}.margin`,.001),strength:X(e.strength,8,`${r}.strength`,0)}})}function sl(e,t,n,r,i,a){let o=e[0]*t,s=e[1]*t,c=e[2]*t,l=e[3],u=2*(s*i-c*r),d=2*(c*n-o*i),f=2*(o*r-s*n);a[0]=n+l*u+(s*f-c*d),a[1]=r+l*d+(c*u-o*f),a[2]=i+l*f+(o*d-s*u)}function cl(e,t,n,r,i){let a=ll;sl(e.rotation,-1,t-e.position[0],n-e.position[1],r-e.position[2],a);let o=e.size[0],s=o*e.size[1],c=e.data,l=0;for(let t=0;t<3;t++){let n=e.min[t]+e.spacing[t]*(e.size[t]-1),r=Math.min(Math.max(a[t],e.min[t]),n);ul[t]=a[t]-r,l+=ul[t]*ul[t];let i=(r-e.min[t])/e.spacing[t],o=Math.min(Math.floor(i),e.size[t]-2);dl[t]=o,fl[t]=i-o}let u=dl[0]+dl[1]*o+dl[2]*s,d=fl[0],f=fl[1],p=fl[2],m=c[u],h=c[u+1],g=c[u+o],_=c[u+o+1],v=c[u+s],y=c[u+s+1],b=c[u+s+o],x=c[u+s+o+1],S=m+(h-m)*d,C=g+(_-g)*d,w=v+(y-v)*d,T=b+(x-b)*d,E=S+(C-S)*f,D=w+(T-w)*f,O=E+(D-E)*p,k=Math.sqrt(l),A=((1-p)*((1-f)*(h-m)+f*(_-g))+p*((1-f)*(y-v)+f*(x-b)))/e.spacing[0],j=((1-p)*(C-S)+p*(T-w))/e.spacing[1],M=(D-E)/e.spacing[2];k>0&&(ul[0]!==0&&(A=ul[0]/k),ul[1]!==0&&(j=ul[1]/k),ul[2]!==0&&(M=ul[2]/k));let N=Math.hypot(A,j,M);return N>1e-12?sl(e.rotation,1,A/N,j/N,M/N,i):(i[0]=0,i[1]=1,i[2]=0),O+k}var ll=[0,0,0],ul=[0,0,0],dl=[0,0,0],fl=[0,0,0];function pl(e){if(e==null)return null;if(typeof e!=`object`)throw Y(`Flock lit must be an object; pass {} for the sun, or { lights, shadows }.`);for(let t of[`lights`,`shadows`]){let n=e[t];if(n!==void 0&&(!n||typeof n.pbr!=`function`||typeof n.bindings!=`function`))throw Y(`Flock lit.${t} must be ${t===`lights`?`Clustered`:`Shadows`} or have pbr and bindings.`)}return e}function Z(e={},t){if(typeof e!=`object`||!e)throw Y(`GPUFlock options must be an object; pass {} or a GPUFlockOptions literal.`);let n=t??el(e.count,Bc.count,`count`,1,262144),r=el(e.seed,Bc.seed,`seed`,-2147483648,2147483647),i=e.preset??Bc.preset;if(i!==`bird`&&i!==`fish`)throw Y(`Flock preset is ${String(i)}; pass 'bird' or 'fish'.`);let a=zc[i],o=e.bounds??{shape:`box`,halfSize:a.boundsHalfSize};if(!o||typeof o!=`object`||o.shape!==`box`&&o.shape!==`sphere`)throw Y(`Flock bounds must have shape 'box' or 'sphere'; pass { shape: 'box', halfSize: [18, 10, 18] }.`);let s=tl(o.center??[0,0,0],`bounds.center`),c,l;if(o.shape===`box`){let e=tl(o.halfSize,`bounds.halfSize`);if(!(e[0]>0&&e[1]>0&&e[2]>0))throw Y(`Flock bounds.halfSize components must be above 0; pass positive half-extents.`);c=[e[0],e[1],e[2]],l=Math.hypot(e[0],e[1],e[2])}else l=X(o.radius,a.boundsHalfSize[0],`bounds.radius`,.001),c=[l,l,l];let u=X(e.separationRadius,a.separationRadius,`separationRadius`,.005),d=e.fidelity===`high`&&i!==`fish`,f=X(e.neighborRadius,d?Math.max(a.neighborRadius,4*u):a.neighborRadius,`neighborRadius`,.01),p=X(e.visionAngle,Bc.visionAngle,`visionAngle`,.05,Math.PI*2),m=el(e.maxNeighbors,Bc.maxNeighbors,`maxNeighbors`,1,128),h=X(e.minSpeed,a.minSpeed,`minSpeed`,.01),g=X(e.maxSpeed,Math.max(a.maxSpeed,h),`maxSpeed`,h),_=X(e.maxForce,a.maxForce,`maxForce`,.01),v=X(e.maxTurnAccel,a.maxTurnAccel,`maxTurnAccel`,.01),y=rl(e.attractors,16,`attractors`);y.forEach((e,t)=>{tl(e.position,`attractors[${t}].position`),X(e.strength,2.5,`attractors[${t}].strength`,0),X(e.radius,0,`attractors[${t}].radius`,0)});let b=rl(e.predators,16,`predators`).map((e,t)=>({...e,radius:e.radius??a.predatorRadius,...e.body?{position:wl(e.body.position,`predators[${t}].body.position`),velocity:e.body.linearVelocity?wl(e.body.linearVelocity,`predators[${t}].body.linearVelocity`):e.velocity}:{}}));b.forEach((e,t)=>{tl(e.position,`predators[${t}].position`),X(e.radius,6,`predators[${t}].radius`,.01),X(e.strength,12,`predators[${t}].strength`,0),e.velocity!==void 0&&tl(e.velocity,`predators[${t}].velocity`)});let x=e.fidelity??`fast`;if(x!==`fast`&&x!==`high`)throw Y(`Flock fidelity is ${String(x)}; pass 'fast' or 'high'.`);if(u>f&&x===`high`)throw Y(`Flock separationRadius is above neighborRadius; the high tier needs it at or below.`);let S=X(e.orientationRadius,Math.max(Math.min(u,f),Math.min(f,a.orientationRadius??(u+f)*.5)),`orientationRadius`,Math.min(u,f),f),C=rl(e.obstacles,32,`obstacles`).map((e,t)=>e.body?{...e,position:wl(e.body.position,`obstacles[${t}].body.position`)}:e),w=e.flow??null;if(w!==null&&(typeof w!=`object`||typeof w.sample!=`function`))throw Y(`Flock flow must be a FlowField with a sample(x, y, z, t, out) method, or null for still air.`);C.forEach((e,t)=>{tl(e.position,`obstacles[${t}].position`),X(e.radius,NaN,`obstacles[${t}].radius`,.01),X(e.strength,8,`obstacles[${t}].strength`,0)});let T=tl(e.lightDirection??[.45,1,.35],`lightDirection`),E=Math.hypot(T[0],T[1],T[2]);if(!(E>1e-6))throw Y(`Flock lightDirection must not be zero; pass e.g. [0.45, 1, 0.35].`);let D=e.debug??{};if(typeof D!=`object`||!D)throw Y(`Flock debug must be an object; pass { enabled, velocities?, grid?, perception?, vectors? }.`);let O=el(D.selectedIndex,0,`debug.selectedIndex`,0,Math.max(0,n-1));return{count:n,seed:r,preset:i,boundsShape:+(o.shape===`sphere`),boundsCenter:[s[0],s[1],s[2]],boundsHalf:c,boundsRadius:l,boundsMargin:X(e.boundsMargin,a.boundsMargin,`boundsMargin`,0),boundsStrength:X(e.boundsStrength,Bc.boundsStrength,`boundsStrength`,0),separation:X(e.separation,Bc.separation,`separation`,0),alignment:X(e.alignment,Bc.alignment,`alignment`,0),cohesion:X(e.cohesion,Bc.cohesion,`cohesion`,0),neighborRadius:f,separationRadius:u,visionAngle:p,cosHalfVision:Math.cos(p*.5),maxNeighbors:m,fidelity:x,orientationRadius:S,cruiseSpeed:X(e.cruiseSpeed,Math.min(g,Math.max(h,a.cruiseSpeed)),`cruiseSpeed`,h,g),responseSeconds:X(e.responseSeconds,a.responseSeconds,`responseSeconds`,.001),predictionSeconds:X(e.predictionSeconds,1,`predictionSeconds`,0),minSpeed:h,maxSpeed:g,maxForce:_,maxTurnAccel:v,scale:X(e.scale,a.scale,`scale`,.001),bankStrength:X(e.bankStrength,Bc.bankStrength,`bankStrength`,0),flapFrequency:X(e.flapFrequency,i===`bird`?5.5:7,`flapFrequency`,0),flapAmplitude:X(e.flapAmplitude,Bc.flapAmplitude,`flapAmplitude`,0),color:nl(e.color??(i===`bird`?`#e8eef8`:`#38c6e8`),`color`),accentColor:nl(e.accentColor??(i===`bird`?`#4c7cc2`:`#f0a83c`),`accentColor`),lightDirection:[T[0]/E,T[1]/E,T[2]/E],lightColor:nl(e.lightColor??[1,1,1],`lightColor`),ambient:X(e.ambient,Bc.ambient,`ambient`,0,1),lit:pl(e.lit),paused:!!(e.paused??!1),wander:X(e.wander,0,`wander`,0,8),wanderInvScale:1/X(e.wanderScale,4*f,`wanderScale`,.001),seedHash:Hc(r>>>0),path:il(e.path,f),attractors:y,predators:b,obstacles:C,fields:ol(e.fields),flow:w,debug:{enabled:!!(D.enabled??!1),velocities:!!(D.velocities??!0),grid:!!(D.grid??!0),perception:!!(D.perception??!0),vectors:!!(D.vectors??!0),selectedIndex:O}}}function ml(){let e=new Float32Array([0,.04,.95,0,.16,.25,0,-.1,.2,0,.02,-.55,-.42,.08,.12,-1,.02,-.18,.42,.08,.12,1,.02,-.18,-.28,.07,-.92,.28,.07,-.92,-.16,.01,-.25,.16,.01,-.25]),t=new Float32Array([0,0,0,0,.45,1,.45,1,.18,.18,.15,.15]);return{positions:e,indices:new Uint32Array([0,4,1,0,1,6,0,2,4,0,6,2,1,10,3,1,3,11,2,3,10,2,11,3,1,4,10,4,5,10,2,10,4,4,10,5,1,11,6,6,11,7,2,6,11,6,7,11,3,8,9,3,9,8]),weights:t}}function hl(){let e=new Float32Array([0,0,.92,0,.24,.25,0,-.2,.22,-.22,.02,.22,.22,.02,.22,0,.12,-.35,0,-.1,-.35,0,.36,-.12,0,.32,-.95,0,-.28,-.95,0,.02,-.68,-.46,-.08,.02,.46,-.08,.02]),t=new Float32Array([0,.12,.12,.12,.12,.55,.55,.38,1,1,.8,.22,.22]);return{positions:e,indices:new Uint32Array([0,3,1,0,1,4,0,2,3,0,4,2,1,3,5,1,5,4,2,5,3,2,4,5,3,6,5,4,5,6,2,6,3,2,4,6,1,7,5,1,5,7,5,8,10,5,10,8,6,10,9,6,9,10,5,10,6,5,6,10,3,11,2,3,2,11,4,2,12,4,12,2]),weights:t}}var gl=(e,t)=>{for(let n=0;n<e.length;n++)if(typeof e[n]!=`number`||!Number.isFinite(e[n]))throw Y(`Flock geometry ${t}[${n}] is not finite; pass finite numbers.`)};function _l(e){let t=e.vertices;if(!t||typeof t.length!=`number`||t.length%6!=0)throw Y(`Flock geometry vertices must hold six floats a vertex (x, y, z, nx, ny, nz).`);let n=t.length/6,r=new Float32Array(n*3),i=new Float32Array(n*3);for(let e=0;e<n;e++)for(let n=0;n<3;n++)r[e*3+n]=t[e*6+n],i[e*3+n]=t[e*6+3+n];return{positions:r,normals:i,indices:e.indices}}function vl(e,t){if(!e||typeof e!=`object`)throw Y(`Flock geometry must be an object; pass { positions, indices? } or a glTF mesh geometry.`);let n=`vertices`in e?_l(e):e,r=n.positions;if(!r||typeof r.length!=`number`||r.length<9||r.length%3!=0)throw Y(`Flock geometry positions must be xyz triples with at least one triangle.`);gl(r,`positions`);let i=r.length/3,a=n.indices,o=a?a.length:i;if(o<3||o%3!=0||o/3>16384)throw Y(`Flock geometry must have 1 to ${Fc} whole triangles.`);if(a)for(let e=0;e<a.length;e++){let t=a[e];if(!Number.isInteger(t)||t<0||t>=i)throw Y(`Flock geometry indices[${e}] is ${String(t)}; pass integers from 0 to ${i-1}.`)}let s=n.normals;if(s!==void 0){if(typeof s.length!=`number`||s.length!==r.length)throw Y(`Flock geometry normals must match the positions in length.`);gl(s,`normals`)}let c=n.weights;if(c!==void 0){if(typeof c.length!=`number`||c.length!==i)throw Y(`Flock geometry weights must hold one number a vertex.`);for(let e=0;e<c.length;e++)if(typeof c[e]!=`number`||!(c[e]>=0&&c[e]<=1))throw Y(`Flock geometry weights[${e}] must be from 0 to 1.`)}let l=0;for(let e=0;e<i;e++)l=Math.max(l,Math.hypot(r[e*3],r[e*3+1],r[e*3+2]));if(!(l>1e-6))throw Y(`Flock geometry positions all sit at the origin; pass a mesh with a size.`);let u=new Float32Array(o*8),d=[0,0,0];for(let e=0;e<o;e+=3){d[0]=a?a[e]:e,d[1]=a?a[e+1]:e+1,d[2]=a?a[e+2]:e+2;let[n,i,o]=d,f=r[i*3]-r[n*3],p=r[i*3+1]-r[n*3+1],m=r[i*3+2]-r[n*3+2],h=r[o*3]-r[n*3],g=r[o*3+1]-r[n*3+1],_=r[o*3+2]-r[n*3+2],v=p*_-m*g,y=m*h-f*_,b=f*g-p*h,x=Math.hypot(v,y,b)||1;v/=x,y/=x,b/=x;for(let n=0;n<3;n++){let i=d[n],a=r[i*3]/l,o=r[i*3+1]/l,f=r[i*3+2]/l,p=v,m=y,h=b;if(s){let e=Math.hypot(s[i*3],s[i*3+1],s[i*3+2])||1;p=s[i*3]/e,m=s[i*3+1]/e,h=s[i*3+2]/e}let g=c?c[i]:t===`bird`?Math.min(1,Math.abs(a)):Math.min(1,Math.max(0,(.5-f)*.7)),_=t===`bird`?Math.min(1,Math.abs(a)*.9+Math.max(0,-f)*.25):Math.min(1,Math.max(0,o*1.4+.35)),x=(e+n)*8;u[x]=a,u[x+1]=o,u[x+2]=f,u[x+3]=g,u[x+4]=p,u[x+5]=m,u[x+6]=h,u[x+7]=_}}return{corners:u,vertexCount:o}}function yl(e={}){let t=Z(e),n=hc(t.seed),r=new Float32Array(t.count*8),i=Qc(t.count),a=.72,o=(t.minSpeed+t.maxSpeed)*.5;for(let e=0;e<t.count;e++){let i,s,c;if(t.boundsShape===1){let e=n(),r=n()*2-1,o=Math.sqrt(Math.max(0,1-r*r)),l=n()*Math.PI*2,u=t.boundsRadius*a*Math.cbrt(e);i=t.boundsCenter[0]+u*o*Math.cos(l),s=t.boundsCenter[1]+u*r,c=t.boundsCenter[2]+u*o*Math.sin(l)}else i=t.boundsCenter[0]+(n()*2-1)*t.boundsHalf[0]*a,s=t.boundsCenter[1]+(n()*2-1)*t.boundsHalf[1]*a,c=t.boundsCenter[2]+(n()*2-1)*t.boundsHalf[2]*a;let l=(n()*2-1)*.4,u=Math.sqrt(Math.max(0,1-l*l)),d=n()*Math.PI*2,f=o*(.85+n()*.3),p=e*8;r[p]=i,r[p+1]=s,r[p+2]=c,r[p+3]=n()*Math.PI*2,r[p+4]=Math.cos(d)*u*f,r[p+5]=l*f,r[p+6]=Math.sin(d)*u*f,r[p+7]=0}return{count:t.count,boids:r,debugData:new Float32Array(32),scratch:{next:new Float32Array(t.count*8),cellCounts:new Uint32Array(i),cellOffsets:new Uint32Array(i),cellCursor:new Uint32Array(i),boidCell:new Uint32Array(t.count),sortedIdx:new Uint32Array(t.count),seen:new Uint32Array(27),gridCells:i}}}function bl(e){if(typeof e!=`number`||!Number.isFinite(e)||e<0||e>1)throw Y(`Flock step dt is ${String(e)}; pass seconds from 0 to 1, and call step again for more.`);return e===0?0:Math.ceil(e/Ic-1e-9)}function xl(e,t,n){let r=bl(n);if(!r)return 0;let i=Z(t,e.count),a=e.time??0,o=i.flow?Tl(i,a,Sl??=new Float32Array(264)):void 0;for(let t=0;t<r;t++)jl(e,i,n/r,o);return e.time=a+n,r}var Sl,Cl={velocity:[0,0,0],density:0,temperature:0};function wl(e,t){if(!e||!(e.length>=3))throw Y(`Flock ${t} must hold three numbers; pass a body with a position.`);return tl([e[0],e[1],e[2]],t)}function Tl(e,t,n){if(n.fill(0,0,264),!e.flow)return n;let r=e.boundsShape===1?[e.boundsRadius,e.boundsRadius,e.boundsRadius]:e.boundsHalf,i=[0,1,2].map(t=>e.boundsCenter[t]-r[t]),a=[0,1,2].map(e=>Math.max(2*r[e]/3,1e-6));n.set([i[0],i[1],i[2],0,a[0],a[1],a[2],1],0);for(let r=0;r<64;r++){let{velocity:o}=e.flow.sample(i[0]+(r&3)*a[0],i[1]+(r>>2&3)*a[1],i[2]+(r>>4)*a[2],t,Cl);for(let e=0;e<3;e++){if(!Number.isFinite(o[e]))throw Y(`Flock flow sampled a non-finite velocity; return a finite velocity triple from sample.`);n[8+r*4+e]=o[e]}}return n}function El(e,t,n,r,i){let a=[t,n,r].map((t,n)=>Math.min(3,Math.max(0,(t-e[n])/e[4+n]))),o=a.map(e=>Math.min(2,Math.floor(e))),s=a.map((e,t)=>e-o[t]);i[0]=i[1]=i[2]=0;for(let t=0;t<8;t++){let n=[t&1,t>>1&1,t>>2],r=n.reduce((e,t,n)=>e*(t?s[n]:1-s[n]),1),a=8+4*(o[0]+n[0]+4*(o[1]+n[1])+16*(o[2]+n[2]));for(let t=0;t<3;t++)i[t]+=e[a+t]*r}}var Dl,Ol,kl=[0,0,0],Q=Object.freeze({mass:.08,hardSphere:.2,ws:1,wa:2,wc:1,wRandom:.01,tau:10,drag0:.24,rollRate:10,cosHalfView:Math.cos(Math.PI-36*Math.PI/360),gravity:9.81});function Al(e,t,n,r,i,a,o,s,c){let l=1/0;for(let u of e.predators){if((u.strength??12)<=0)continue;let d=u.velocity??[0,0,0],f=n-u.position[0],p=r-u.position[1],m=i-u.position[2],h=a-d[0],g=o-d[1],_=s-d[2],v=h*h+g*g+_*_,y=v>0?Math.min(Math.max(-(f*h+p*g+m*_)/v,0),e.predictionSeconds):0,b=f+h*y,x=p+g*y,S=m+_*y,C=Math.hypot(b,x,S);if(C<(u.radius??6)&&C<l){if(l=C,C>0)c[0]=b/C,c[1]=x/C,c[2]=S/C;else{let[e,n,r]=Math.abs(h)>Math.abs(g)?[-_,0,h]:[0,_,-g],i=Math.hypot(e,n,r);i>0?(c[0]=e/i,c[1]=n/i,c[2]=r/i):(c[0]=+(t%3==0),c[1]=+(t%3==1),c[2]=+(t%3==2))}}}return l<1/0}function jl(e,t,n,r){let i=[0,0,0],a=[0,0,0],{count:o,boids:s,debugData:c,scratch:l}=e,{next:u,cellCounts:d,cellOffsets:f,cellCursor:p,boidCell:m,sortedIdx:h,seen:g,gridCells:_}=l,v=_-1,y=Vc(t),b=Math.fround(1/y),x=e=>Math.floor(Math.fround(Math.fround(e)*b)),S=t.neighborRadius*t.neighborRadius,C=t.separationRadius,w=t.maxNeighbors,T=t.fidelity===`high`&&t.preset!==`fish`,E=t.fidelity===`high`&&!T,D=T?1/0:E?C:C*.5,O=Dl??=new Float64Array(128),k=Ol??=new Uint32Array(128);d.fill(0);for(let e=0;e<o;e++){let t=e*8,n=$c(x(s[t]),x(s[t+1]),x(s[t+2]),v);m[e]=n,d[n]++}let A=0;for(let e=0;e<_;e++)f[e]=A,p[e]=A,A+=d[e];for(let e=0;e<o;e++)h[p[m[e]]++]=e;let[j,M,N]=t.boundsCenter,[ee,P,te]=t.boundsHalf,ne=Math.max(t.boundsMargin,.001),re=Math.PI*2,ie=t.preset===`fish`?.25:1;for(let e=0;e<o;e++){let o=e*8,l=s[o],p=s[o+1],m=s[o+2],_=s[o+3],b=s[o+4],A=s[o+5],F=s[o+6],ae=s[o+7],oe=Math.hypot(b,A,F),I=oe>1e-5?b/oe:0,L=oe>1e-5?A/oe:0,se=oe>1e-5?F/oe:1,ce=x(l),le=x(p),ue=x(m),de=0,fe=0,pe=0,me=0,he=0,ge=0,_e=0,ve=0,ye=0,be=0,xe=0,Se=0,Ce=0,we=0,Te=0,Ee=0,De=0;for(let n=-1;n<=1;n++)for(let r=-1;r<=1;r++)for(let i=-1;i<=1;i++){let a=$c(ce+i,le+r,ue+n,v),o=!1;for(let e=0;e<Se;e++)g[e]===a&&(o=!0);if(o)continue;g[Se++]=a;let c=f[a],u=d[a];for(let n=0;n<u;n++){let r=h[c+n];if(r===e)continue;let i=r*8,a=s[i]-l,o=s[i+1]-p,u=s[i+2]-m,d=a*a+o*o+u*u;if(d<=1e-8||d>S)continue;let f=Math.sqrt(d);if(we+=Math.floor(a/f*4096+.5),Te+=Math.floor(o/f*4096+.5),Ee+=Math.floor(u/f*4096+.5),De++,a/f*I+o/f*L+u/f*se<t.cosHalfVision&&f>=D||Ce===w&&!(d<O[w-1]||d===O[w-1]&&r<k[w-1]))continue;let g=Ce===w?w-1:Ce++;for(;g>0&&(d<O[g-1]||d===O[g-1]&&r<k[g-1]);)O[g]=O[g-1],k[g]=k[g-1],g--;O[g]=d,k[g]=r}}for(let e=0;e<Ce;e++){let n=k[e]*8,r=s[n]-l,i=s[n+1]-p,a=s[n+2]-m,o=Math.sqrt(O[e]),c=r/o,u=i/o,d=a/o;if(o<C){let e=(C-o)/(C*Math.max(o,.05));de-=c*e,fe-=u*e,pe-=d*e,me++}c*I+u*L+d*se>=t.cosHalfVision&&(he+=s[n+4],ge+=s[n+5],_e+=s[n+6],ve+=s[n],ye+=s[n+1],be+=s[n+2],xe++)}let Oe=0,ke=0,Ae=0,je=!1;if(T){let n=Math.max(C-Q.hardSphere,1e-6),r=0,i=0,a=0,o=0,c=0,u=0,_=0,v=0,y=0,x=0;for(let e=0;e<Ce;e++){let t=k[e]*8,d=s[t]-l,f=s[t+1]-p,h=s[t+2]-m,g=Math.sqrt(O[e]),b=d/g,S=f/g,C=h/g,w=Math.min(1,Math.max(0,(g-Q.hardSphere)/n)),T=w*w*w*(w*(6*w-15)+10);if(e===0&&(v=-b*(1-T),y=-S*(1-T),x=-C*(1-T)),b*I+S*L+C*se>=Q.cosHalfView){c+=b*T,u+=S*T,_+=C*T;let e=s[t+4],n=s[t+5],l=s[t+6],d=Math.hypot(e,n,l);d>0&&(i+=e/d,a+=n/d,o+=l/d),r++}}let S=Q.ws/Q.mass;if(Oe=v*S,ke=y*S,Ae=x*S,r>0){let n=Math.min(2*Math.sqrt(O[Ce-1]),t.neighborRadius),v=n*n,y=0,b=0,x=0,S=0;for(let t=0;t<Se;t++){let n=f[g[t]],r=d[g[t]];for(let t=0;t<r;t++){let r=h[n+t];if(r===e)continue;let i=r*8,a=s[i]-l,o=s[i+1]-p,c=s[i+2]-m,u=a*a+o*o+c*c;if(u<=1e-8||u>v)continue;let d=Math.sqrt(u);y+=Math.floor(a/d*4096+.5),b+=Math.floor(o/d*4096+.5),x+=Math.floor(c/d*4096+.5),S++}}let C=S?Math.min(Math.hypot(y,b,x)/(4096*S),1):0,w=C*C*Q.wc/(Q.mass*r),T=Q.wa/(Q.mass*r);Oe+=c*w+(i-I*r)*T,ke+=u*w+(a-L*r)*T,Ae+=_*w+(o-se*r)*T}let w=(t.cruiseSpeed-oe)/Q.tau;Oe+=I*w,ke+=L*w,Ae+=se*w;let T=Hc((t.seedHash^Math.imul(e,2654435769)^Gc(l))>>>0),E=Hc((T^Gc(m))>>>0),D=T/4294967296*2-1,j=E/4294967296*re,M=Math.sqrt(Math.max(0,1-D*D)),N=Q.wRandom/Q.mass;Oe+=M*Math.cos(j)*N,ke+=D*N,Ae+=M*Math.sin(j)*N,Al(t,e,l,p,m,b,A,F,kl)&&(je=!0,Oe+=kl[0]*t.maxForce,ke+=kl[1]*t.maxForce,Ae+=kl[2]*t.maxForce)}else if(E){let n=0,r=0,i=0,a=0,o=0,c=0,u=0,d=0,f=0,h=!1;for(let e=0;e<Ce;e++){let g=k[e]*8,_=Math.sqrt(O[e]),v=(s[g]-l)/_,y=(s[g+1]-p)/_,b=(s[g+2]-m)/_;if(_<C)h=!0,n-=v,r-=y,i-=b;else if(v*I+y*L+b*se>=t.cosHalfVision){if(_<=t.orientationRadius){let e=s[g+4],t=s[g+5],n=s[g+6],r=Math.hypot(e,t,n);r>0&&(a+=e/r,o+=t/r,c+=n/r)}else u+=v,d+=y,f+=b}}let g=I,_=L,v=se;if(h){let e=Math.hypot(n,r,i);e>0&&(g=n/e,_=r/e,v=i/e)}else if(Al(t,e,l,p,m,b,A,F,kl))je=!0,g=kl[0],_=kl[1],v=kl[2];else{let e=Math.hypot(a,o,c),t=Math.hypot(u,d,f),n=(e>0?a/e:0)+(t>0?u/t:0),r=(e>0?o/e:0)+(t>0?d/t:0),i=(e>0?c/e:0)+(t>0?f/t:0),s=Math.hypot(n,r,i);s>0&&(g=n/s,_=r/s,v=i/s)}let y=1/t.responseSeconds;Oe=(g*t.cruiseSpeed-b)*y,ke=(_*t.cruiseSpeed-A)*y,Ae=(v*t.cruiseSpeed-F)*y}else if(me>0&&t.separation>0){let e=Math.hypot(de,fe,pe);if(e>1e-5){let n=t.maxSpeed/e;Oe=(de*n-b)*t.separation,ke=(fe*n-A)*t.separation,Ae=(pe*n-F)*t.separation}}let Me=0,Ne=0,Pe=0,Fe=0,Ie=0,Le=0;if(!E&&!T&&xe>0){if(t.alignment>0){let e=Math.hypot(he,ge,_e);if(e>1e-5){let n=t.maxSpeed/e;Me=(he*n-b)*t.alignment,Ne=(ge*n-A)*t.alignment,Pe=(_e*n-F)*t.alignment}}if(t.cohesion>0){let e=ve/xe-l,n=ye/xe-p,r=be/xe-m,i=Math.hypot(e,n,r);if(i>1e-5){let a=Math.min(Math.hypot(we,Te,Ee)/(4096*De),1),o=t.maxSpeed/i;Fe=(e*o-b)*t.cohesion*a,Ie=(n*o-A)*t.cohesion*a,Le=(r*o-F)*t.cohesion*a}}}let Re=0,ze=0,Be=0;for(let e of t.attractors){let n=e.strength??2.5;if(n<=0)continue;let r=e.radius??0,i=e.position[0]-l,a=e.position[1]-p,o=e.position[2]-m,s=Math.hypot(i,a,o);if(s>1e-4&&(r<=0||s<r)){let e=r>0?1-s/r:1,c=t.maxSpeed/s;Re+=(i*c-b)*n*e,ze+=(a*c-A)*n*e,Be+=(o*c-F)*n*e}}let Ve=0,He=0,Ue=0;if(!E&&!T)for(let e of t.predators){let t=e.strength??12,n=e.radius??6;if(t<=0)continue;let r=l-e.position[0],i=p-e.position[1],a=m-e.position[2],o=Math.hypot(r,i,a);if(o<n&&o>1e-5){let e=1-o/n,s=t*(1+2*e*e)/o;Ve+=r*s,He+=i*s,Ue+=a*s,je=!0}}let We=0,Ge=0,Ke=0,qe=!1,Je=Math.max(ne*.6,C);for(let e of t.obstacles){let n=e.strength??8,r=e.radius+Je,i=l-e.position[0],a=p-e.position[1],o=m-e.position[2],s=Math.hypot(i,a,o);if(s<r&&s>1e-5){let e=1-s/r,c=n*e*e*t.maxForce/s;We+=i*c,Ge+=a*c,Ke+=o*c,qe=!0}}for(let e of t.fields){let n=cl(e,l,p,m,a),r=e.margin>0?e.margin:Je;if(n<r){let i=Math.min(1,1-n/r),o=e.strength*i*i*t.maxForce;We+=a[0]*o,Ge+=a[1]*o,Ke+=a[2]*o,qe=!0}}let Ye=0,Xe=0,Ze=0,Qe=t.boundsStrength*t.maxForce;if(t.boundsShape===1){let e=l-j,n=p-M,r=m-N,i=Math.hypot(e,n,r),a=Math.max(0,t.boundsRadius-ne);if(i>a&&i>1e-5){let t=Math.min(2,(i-a)/ne),o=t*t*Qe/i;Ye=-e*o,Xe=-n*o,Ze=-r*o}}else{let e=(e,t)=>{let n=Math.max(0,t-ne);return e>n?-(Math.min(2,(e-n)/ne)**2)*Qe:e<-n?Math.min(2,(-n-e)/ne)**2*Qe:0};Ye=e(l-j,ee),Xe=e(p-M,P),Ze=e(m-N,te)}let $e=0,et=0,tt=0;if(t.wander>0){Jc(t,e,l,p,m,Yc);let n=t.wander*t.maxForce;$e=Yc[0]*n,et=Yc[1]*n,tt=Yc[2]*n}if(t.path){let e=t.path.predictSeconds;if(Xc(t.path,l+b*e,p+A*e,m+F*e,Zc)){let e=Zc[0]-l,n=Zc[1]-p,r=Zc[2]-m,i=Math.hypot(e,n,r);if(i>1e-4){let a=t.maxSpeed/i;Re+=(e*a-b)*t.path.strength,ze+=(n*a-A)*t.path.strength,Be+=(r*a-F)*t.path.strength}}}let R=Oe+Me+Fe+Re+$e+Ye,nt=ke+Ne+Ie+ze+et+Xe,rt=Ae+Pe+Le+Be+tt+Ze,it=Math.hypot(R,nt,rt);if(!T&&it>t.maxForce){let e=t.maxForce/it;R*=e,nt*=e,rt*=e}R+=Ve+We,nt+=He+Ge,rt+=Ue+Ke;let at=je||qe?t.maxForce*2.5:t.maxForce,ot=Math.hypot(R,nt,rt);if(!T&&ot>at){let e=at/ot;R*=e,nt*=e,rt*=e}let st=R*I+nt*L+rt*se,ct=R-I*st,lt=nt-L*st,ut=rt-se*st,dt=Math.hypot(ct,lt,ut),ft=je||qe?t.maxTurnAccel*2:t.maxTurnAccel;if(!T&&dt>ft){let e=ft/dt;ct*=e,lt*=e,ut*=e}R=I*st+ct,nt=L*st+lt,rt=se*st+ut;let pt=0;if(T){let e=se,r=-I,i=Math.hypot(e,r);i>1e-4?(e/=i,r/=i):(e=1,r=0);let a=-L*I,o=1-L*L,s=-L*se,c=Math.hypot(a,o,s);c>1e-4?(a/=c,o/=c,s/=c):(a=0,o=0,s=1);let l=(oe/t.cruiseSpeed)**2,u=Q.gravity*l,d=R*e+rt*r;R-=d*e,rt-=d*r,pt=ae+(Math.max(-1.4,Math.min(1.4,Math.atan2(-d,Math.max(u,.001))))-ae)*Math.min(1,Q.rollRate*n);let f=Math.cos(pt),p=Math.sin(pt),m=Q.drag0*(1-l)/Q.mass;R+=(f*a-p*e)*u+I*m,nt+=f*o*u+L*m-Q.gravity,rt+=(f*s-p*r)*u+se*m}let z=b+R*n,B=A+nt*n,V=F+rt*n,mt=Math.hypot(z,B,V),ht=je?t.maxSpeed*1.35:t.maxSpeed;if(mt<1e-5)z=I*t.minSpeed,B=L*t.minSpeed,V=se*t.minSpeed,mt=t.minSpeed;else if(mt<t.minSpeed||mt>ht){let e=mt<t.minSpeed?t.minSpeed:ht,n=e/mt;z*=n,B*=n,V*=n,mt=e}r&&El(r,l,p,m,i);let H=l+(z+i[0])*n,gt=p+(B+i[1])*n,_t=m+(V+i[2])*n;for(let e of t.obstacles){let n=H-e.position[0],r=gt-e.position[1],i=_t-e.position[2],a=Math.hypot(n,r,i),o=e.radius+t.scale*.35;if(a<o){let t=a>1e-5?n/a:0,s=a>1e-5?r/a:1,c=a>1e-5?i/a:0;H=e.position[0]+t*o,gt=e.position[1]+s*o,_t=e.position[2]+c*o;let l=z*t+B*s+V*c;l<0&&(z-=1.5*l*t,B-=1.5*l*s,V-=1.5*l*c)}}for(let e of t.fields){let n=t.scale*.35,r=cl(e,H,gt,_t,a);if(r>=n)continue;let i=a[0],o=a[1],s=a[2];for(let t=0;t<3&&r<n;t++)H+=a[0]*(n-r),gt+=a[1]*(n-r),_t+=a[2]*(n-r),r=cl(e,H,gt,_t,a);let c=z*i+B*o+V*s;c<0&&(z-=1.5*c*i,B-=1.5*c*o,V-=1.5*c*s)}if(t.boundsShape===1){let e=H-j,n=gt-M,r=_t-N,i=Math.hypot(e,n,r);if(i>t.boundsRadius){let a=e/i,o=n/i,s=r/i;H=j+a*t.boundsRadius,gt=M+o*t.boundsRadius,_t=N+s*t.boundsRadius;let c=z*a+B*o+V*s;c>0&&(z-=1.5*c*a,B-=1.5*c*o,V-=1.5*c*s)}}else H>j+ee?(H=j+ee,z>0&&(z=-z*.6)):H<j-ee&&(H=j-ee,z<0&&(z=-z*.6)),gt>M+P?(gt=M+P,B>0&&(B=-B*.6)):gt<M-P&&(gt=M-P,B<0&&(B=-B*.6)),_t>N+te?(_t=N+te,V>0&&(V=-V*.6)):_t<N-te&&(_t=N-te,V<0&&(V=-V*.6));let vt=1/Math.max(Math.hypot(z,B,V),1e-5),yt=z*vt,bt=V*vt,xt=-yt,St=Math.hypot(bt,xt);St>1e-4?(bt/=St,xt/=St):(bt=1,xt=0);let Ct=ct*bt+ut*xt,wt=ae+(Math.max(-1.1,Math.min(1.1,-Ct*t.bankStrength*ie*.12))-ae)*Math.min(1,n*6),Tt=Math.max(0,Math.min(1,(mt-t.minSpeed)/Math.max(t.maxSpeed-t.minSpeed,.001))),Et=_+n*t.flapFrequency*(.75+.55*Tt)*re,Dt=Et-Math.floor(Et/re)*re;u[o]=H,u[o+1]=gt,u[o+2]=_t,u[o+3]=Dt,u[o+4]=z,u[o+5]=B,u[o+6]=V,u[o+7]=T?pt:wt,e===t.debug.selectedIndex&&(c.set([H,gt,_t,wt,z,B,V,xe,Oe,ke,Ae,me],0),c.set([Me,Ne,Pe,0,Fe,Ie,Le,0,Ve,He,Ue,0,ce,le,ue,y,0,0,0,1],12))}s.set(u)}var Ml=(e,t)=>vl(e??(t===`fish`?hl():ml()),t),Nl=.25,Pl=0,Fl=class e{coreRequirement=Pe(`1.0.0`,import.meta.url);constructor(e={}){this.disposed=!1,this.compat=!1,this.ping=0,this.meshVertexCount=0,this.meshDirty=!0,this.needsInit=!0,this.cpuDirty=!1,this.clocked=!1,this.owed=[],this.owned=[],this.states=[],this.fieldData=[],this.renderModules=new Map,this.litGroups=new WeakMap,this.renderPipelines=new Map,this.debugPipelines=new Map,this.simData=new ArrayBuffer(3904),this.time=0,this.simU32=new Uint32Array(this.simData),this.simF32=new Float32Array(this.simData),this.renderData=new Float32Array(40),this.debugUniformData=new Float32Array(40),this.attachments=_c(),this.colorAttachment=this.attachments.color,this.depthAttachment=this.attachments.depth,this.renderPassDesc={colorAttachments:[this.colorAttachment],depthStencilAttachment:this.depthAttachment},this.debugDepthAttachment={view:void 0,depthReadOnly:!0},this.debugPassDesc={colorAttachments:[this.colorAttachment],depthStencilAttachment:this.debugDepthAttachment};let t=Z(e);this.options={...e,count:t.count,debug:{...t.debug}},this.count=t.count,this.gridCells=Qc(this.count),this.mesh=Ml(this.options.geometry,t.preset),this.name=`vfx:flocking:${++Pl}`,this.stats={count:this.count,backend:`webgpu`,drawCalls:0,gridCells:this.gridCells,steps:0,debugEnabled:t.debug.enabled}}static attach(t,n={}){Fe(t,Pe(`1.0.0`,import.meta.url));let r=new e(n);return gc(t).use(r),r}assertAlive(e){if(this.disposed)throw new W(`disposed`,`GPUFlock.${e} cannot run after dispose(); attach a new GPUFlock; see https://margoengine.com/errors#disposed`)}setDebug(e){if(this.assertAlive(`setDebug`),!e||typeof e!=`object`)throw Y(`GPUFlock.setDebug takes an object; pass { enabled, velocities?, grid?, perception?, vectors? }.`);let t={...this.options.debug,...e};this.stats.debugEnabled=Z({...this.options,debug:t},this.count).debug.enabled,this.options.debug=t}getDebug(){return{...Z(this.options,this.count).debug}}setPreset(e,t){if(this.assertAlive(`setPreset`),e!==`bird`&&e!==`fish`)throw Y(`GPUFlock.setPreset takes 'bird' or 'fish', not ${String(e)}.`);let n=Ml(t===void 0?this.options.geometry:t,e);this.options.preset=e,t!==void 0&&(this.options.geometry=t),this.mesh=n,this.meshDirty=!0}setAttractors(e){this.assertAlive(`setAttractors`),Z({...this.options,attractors:e},this.count),this.options.attractors=e}setPredators(e){this.assertAlive(`setPredators`),Z({...this.options,predators:e},this.count),this.options.predators=e}setObstacles(e){this.assertAlive(`setObstacles`),Z({...this.options,obstacles:e},this.count),this.options.obstacles=e}setFields(e){this.assertAlive(`setFields`),Z({...this.options,fields:e},this.count),this.options.fields=e}setPath(e){this.assertAlive(`setPath`),Z({...this.options,path:e},this.count),this.options.path=e}reset(e){this.assertAlive(`reset`),Z({...this.options,seed:e??this.options.seed},this.count),e!==void 0&&(this.options.seed=e),this.pending=void 0,this.needsInit=!0,this.owed.length=0,this.stats.steps=0,this.time=0}step(e){this.assertAlive(`step`);let t=bl(e),n=this.device;if(!n)throw new W(`state`,`GPUFlock.step needs the flock attached; call GPUFlock.attach(engine) first.`);if(!t)return;let r=Z(this.options,this.count);if(this.ensureResources(n,r),this.compat){this.stepTwin(e);return}let i=n.createCommandEncoder();this.encodeSteps(i,n,r,e/t,t),n.queue.submit([i.finish()])}async snapshot(){this.assertAlive(`snapshot`);let e=this.device;if(!e)throw new W(`state`,`GPUFlock.snapshot needs the flock attached; call GPUFlock.attach(engine) first.`);let t=Z(this.options,this.count);this.ensureResources(e,t);let n=this.stats.steps,r=this.time;if(this.compat)return{count:this.count,steps:n,time:r,boids:this.cpuState.boids.slice()};let i=this.count*8*4,a=e.createBuffer({size:i,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});try{let t=e.createCommandEncoder();return t.copyBufferToBuffer(this.states[this.ping],0,a,0,i),e.queue.submit([t.finish()]),await a.mapAsync(GPUMapMode.READ),{count:this.count,steps:n,time:r,boids:new Float32Array(a.getMappedRange().slice(0))}}finally{a.destroy()}}restore(e){if(this.assertAlive(`restore`),!e||e.count!==this.count||!(e.boids instanceof Float32Array)||e.boids.length!==this.count*8||!Number.isSafeInteger(e.steps)||e.steps<0||!((e.time??0)>=0&&Number.isFinite(e.time??0)))throw Y(`GPUFlock.restore takes a snapshot of a flock of ${this.count} boids, from flock.snapshot().`);for(let t=0;t<e.boids.length;t++)if(!Number.isFinite(e.boids[t]))throw Y(`GPUFlock.restore: snapshot value ${t} is not finite.`);this.pending=e.boids.slice(),this.needsInit=!0,this.stats.steps=e.steps,this.time=e.time??0}stepTwin(e){let t=this.cpuState;t.time=this.time,this.stats.steps+=xl(t,this.options,e),this.time=t.time,this.cpuDirty=!0}setup(e){fc(e,`GPUFlock`);let t=e.gpu,n=Math.floor(Math.min(t.limits.maxStorageBufferBindingSize,t.limits.maxBufferSize)/32),r=t.limits.maxComputeWorkgroupsPerDimension*256,i=Math.min(Nc,n,r);if(this.count>i)throw new W(`unsupported`,`GPUFlock count ${this.count} is more than this device holds (${i}); pass a smaller count; see https://margoengine.com/errors#unsupported`);this.engine=e,this.device=t,this.compat=dc(this.stats,t)}registerPasses(e){e.add({name:this.name+`:simulate`,order:-8,execute:e=>e.backend===`webgpu`&&this.simulate(e)}),e.add({name:this.name+`:draw`,order:2,execute:e=>e.backend===`webgpu`&&this.draw(e)}),e.add({name:this.name+`:debug`,order:8,execute:e=>e.backend===`webgpu`&&this.drawDebug(e)})}advanceTime(e){this.disposed||(this.clocked=!0,e>0&&Number.isFinite(e)&&!Z(this.options,this.count).paused&&this.owed.push(Math.min(e,Nl)))}onPreUpdate(e){this.advanceTime(e)}buffer(e,t,n){let r=e.createBuffer({size:t,usage:n});return this.owned.push(r),r}ensureResources(e,t){if(!this.renderUniform){let t=this.count,n=this.gridCells,r=t*8*4,i=GPUBufferUsage.STORAGE,a=i|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC;if(this.states=[this.buffer(e,r,a)],this.debugBuf=this.buffer(e,128,i|GPUBufferUsage.COPY_DST),this.renderUniform=this.buffer(e,this.renderData.byteLength,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),this.debugUniform=this.buffer(e,this.debugUniformData.byteLength,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),!this.compat){this.states.push(this.buffer(e,r,a));let o=this.simUniform=this.buffer(e,this.simData.byteLength,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),s=this.buffer(e,(2*n+512)*4,i),c=this.buffer(e,4*t*4,i),l=this.buffer(e,r,i),[u,d]=this.states,f=t=>e.createComputePipeline({layout:`auto`,compute:{module:e.createShaderModule({code:t}),entryPoint:`main`}}),p=(t,n)=>[t,e.createBindGroup({layout:t.getBindGroupLayout(0),entries:n.map((e,t)=>({binding:t,resource:{buffer:e}}))})],m=f(bc),h=f(Tc),g=f(Ec);this.compute={clear:p(f(yc),[o,s]),count:[p(m,[o,u,s,c]),p(m,[o,d,s,c])],scanBlocks:p(f(xc),[o,s]),scanSums:p(f(Sc),[o,s]),addOffsets:p(f(Cc),[o,s]),scatter:p(f(wc),[o,s,c]),rank:[p(h,[o,u,s,c,l]),p(h,[o,d,s,c,l])],step:[]},this.bindStep=()=>{let e=this.fieldBuf;this.compute.step=[p(g,[o,u,l,c,s,d,this.debugBuf,e]),p(g,[o,d,l,c,s,u,this.debugBuf,e])]},this.fieldBuf=this.buffer(e,16,i|GPUBufferUsage.COPY_DST),this.fieldData=[],this.bindStep()}this.needsInit=!0,this.meshDirty=!0}if(this.meshDirty){let{corners:t,vertexCount:n}=this.mesh;this.meshBuf&&(this.meshBuf.destroy(),this.owned.splice(this.owned.indexOf(this.meshBuf),1)),this.meshBuf=this.buffer(e,t.byteLength,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),e.queue.writeBuffer(this.meshBuf,0,t),this.meshVertexCount=n,this.meshDirty=!1,this.renderPipelines.clear()}if(this.needsInit){let n=yl(this.options);this.pending&&n.boids.set(this.pending),this.pending=void 0,e.queue.writeBuffer(this.states[0],0,n.boids),this.cpuState=this.compat?n:void 0,this.cpuDirty=!1;let r=t.debug.selectedIndex*8,i=Vc(t),a=new Float32Array(32);a.set(n.boids.subarray(r,r+8),0),a[7]=0;for(let e=0;e<3;e++)a[24+e]=Math.floor(a[e]/i);a[27]=i,a[31]=1,e.queue.writeBuffer(this.debugBuf,0,a),this.ping=0,this.needsInit=!1}}writeSimUniforms(e,t,n){let r=this.simU32,i=this.simF32,a=Vc(t);r.set([t.count,this.gridCells,this.gridCells-1,t.maxNeighbors],0),i.set([...t.boundsCenter,t.boundsShape,...t.boundsHalf,t.boundsRadius],4),i.set([t.neighborRadius,t.separationRadius,t.cosHalfVision,1/a],12),i.set([t.separation,t.alignment,t.cohesion,t.boundsStrength],16),i.set([t.minSpeed,t.maxSpeed,t.maxForce,t.maxTurnAccel],20),i.set([n,t.boundsMargin,t.scale,a],24),i.set([t.bankStrength,t.flapFrequency,t.preset===`fish`?.25:1,0],28),r.set([t.attractors.length,t.predators.length,t.obstacles.length,t.fidelity===`high`?t.preset===`fish`?1:2:0],32),r.set([+!!t.debug.enabled,t.debug.selectedIndex,0,t.seedHash],36),t.attractors.forEach((e,t)=>i.set([...e.position,e.strength??2.5,e.radius??0],40+t*8)),t.predators.forEach((e,t)=>i.set([...e.position,e.radius??6,e.strength??12,...e.velocity??[0,0,0]],168+t*8)),t.obstacles.forEach((e,t)=>i.set([...e.position,e.radius,e.strength??8],296+t*8)),i.set([t.orientationRadius,t.cruiseSpeed,1/t.responseSeconds,t.predictionSeconds],552),Tl(t,this.time,i.subarray(556,820)),r[38]=t.fields.length,i.set([t.wander,t.wanderInvScale,0,0],900);let o=t.path;i.fill(0,904,912),o&&(i.set([o.count,+!!o.loop,o.radius,o.lookahead],904),i.set([o.strength,o.predictSeconds,o.length,0],908),i.set(o.points,912));let s=0;t.fields.forEach((e,t)=>{let n=820+t*20;i.set([...e.min,s,...e.size,e.margin,...e.spacing,e.strength,...e.position,0,...e.rotation],n),s+=e.data.length}),this.writeFields(e,t),e.queue.writeBuffer(this.simUniform,0,this.simData)}writeFields(e,t){let n=t.fields.map(e=>e.data);if(n.length===this.fieldData.length&&n.every((e,t)=>e===this.fieldData[t]))return;let r=n.reduce((e,t)=>e+t.length,0);r*4>this.fieldBuf.size&&(this.fieldBuf.destroy(),this.owned.splice(this.owned.indexOf(this.fieldBuf),1),this.fieldBuf=this.buffer(e,r*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST),this.bindStep());let i=new Float32Array(Math.max(r,1)),a=0;for(let e of n)i.set(e,a),a+=e.length;e.queue.writeBuffer(this.fieldBuf,0,i),this.fieldData=n}encodeSteps(e,t,n,r,i){let a=this.compute;this.writeSimUniforms(t,n,r),this.time+=r*i;let o=Math.ceil(this.count/256),s=this.gridCells>>8,c=e.beginComputePass(),l=([e,t],n)=>{c.setPipeline(e),c.setBindGroup(0,t),c.dispatchWorkgroups(n)};for(let e=0;e<i;e++){let e=this.ping;l(a.clear,s),l(a.count[e],o),l(a.scanBlocks,s),l(a.scanSums,1),l(a.addOffsets,s),l(a.scatter,o),l(a.rank[e],o),l(a.step[e],o),this.ping=1-e}c.end(),this.stats.steps+=i}simulate(e){if(this.disposed)return;let t=Z(this.options,this.count);this.stats.debugEnabled=t.debug.enabled,this.ensureResources(e.device,t);let n=this.owed;if(this.clocked)this.owed=[];else{let r=Math.min(Math.max(e.delta,0),Nl);n=!t.paused&&r>0&&Number.isFinite(r)?[r]:[]}if(this.compat){for(let e of n)bl(e)&&this.stepTwin(e);this.cpuDirty&&=(e.device.queue.writeBuffer(this.states[0],0,this.cpuState.boids),e.device.queue.writeBuffer(this.debugBuf,0,this.cpuState.debugData),!1);return}let r=[];for(let e of n){let t=bl(e);if(!t)continue;let n=e/t,i=r[r.length-1];i&&i[0]===n?i[1]+=t:r.push([n,t])}if(r.length===1)this.encodeSteps(e.encoder,e.device,t,r[0][0],r[0][1]);else for(let[n,i]of r){let r=e.device.createCommandEncoder();this.encodeSteps(r,e.device,t,n,i),e.device.queue.submit([r.finish()])}}draw(e){if(this.disposed)return;let t=Z(this.options,this.count);this.ensureResources(e.device,t);let n=!e.format.includes(`float`)&&!e.format.endsWith(`-srgb`),r=this.renderData;r.set(e.camera.matrix,0),r.set([...e.camera.position,t.scale],16),r.set([...t.color,t.flapAmplitude],24),r.set([...t.accentColor,+(t.preset===`fish`)],28);let i=t.lit;if(i&&this.engine){let{direction:e,radiance:t,ambient:n}=this.engine.lighting,i=Math.hypot(e[0],e[1],e[2]),a=i>0?Math.max(0,e[3]):0;for(let o=0;o<3;o++)r[20+o]=a?e[o]/i:0,r[32+o]=t[o]*a,r[36+o]=t[3]*n[o];r[39]=.2}else r.set([...t.lightDirection,t.ambient],20),r.set(t.lightColor,32);r[35]=+!!n,e.device.queue.writeBuffer(this.renderUniform,0,r);let a=e.descriptor.depthStencil.format,o=Dc;if(i){let e=`${+!!i.lights}${+!!i.shadows}${i.lights?.pbr(1).declarations??``}${i.shadows?.pbr(1).declarations??``}`;this.litCode?.[0]!==e&&(this.litCode=[e,kc(e.slice(2),!!i.lights,!!i.shadows)]),o=this.litCode[1]}let s=this.renderModules.get(o);s||(s=e.device.createShaderModule({code:o}),this.renderModules.set(o,s));let c=`${e.format}:${a}:${e.descriptor.multisample?.count??1}:${i?o:``}`,l=this.renderPipelines.get(c);if(!l){let t=e.device.createRenderPipeline({layout:`auto`,vertex:{module:s,entryPoint:`vertex`},fragment:{module:s,entryPoint:`fragment`,targets:[{format:e.format}]},primitive:{topology:`triangle-list`,cullMode:`none`},multisample:e.descriptor.multisample,depthStencil:{format:a,depthWriteEnabled:!0,depthCompare:`greater`}}),n=n=>e.device.createBindGroup({layout:t.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:this.renderUniform}},{binding:1,resource:{buffer:n}},{binding:2,resource:{buffer:this.meshBuf}}]}),r=n(this.states[0]);l=[t,r,this.states[1]?n(this.states[1]):r],this.renderPipelines.set(c,l)}this.colorAttachment.view=e.color,this.depthAttachment.view=e.depth;let u=a.includes(`stencil`);this.depthAttachment.stencilLoadOp=u?`load`:void 0,this.depthAttachment.stencilStoreOp=u?`store`:void 0;let d=e.encoder.beginRenderPass(this.renderPassDesc);if(lc(d,e),d.setPipeline(l[0]),d.setBindGroup(0,this.ping===0?l[1]:l[2]),i&&(i.lights||i.shadows)){let t=i.lights?.bindings(),n=i.shadows?.bindings(),r=this.litGroups.get(l[0]);(!r||r.lights!==t||r.shadows!==n)&&(r={lights:t,shadows:n,group:e.device.createBindGroup({layout:l[0].getBindGroupLayout(1),entries:[...t??[],...n??[]]})},this.litGroups.set(l[0],r)),d.setBindGroup(1,r.group)}d.draw(this.meshVertexCount,this.count),d.end(),this.stats.drawCalls=1,this.engine&&this.engine.stats.drawCalls++}drawDebug(e){if(this.disposed||!this.debugBuf)return;let t=Z(this.options,this.count),n=t.debug,r=n.grid||n.perception||n.vectors;if(!n.enabled||!(n.velocities||r))return;let i=!e.format.includes(`float`)&&!e.format.endsWith(`-srgb`),a=this.debugUniformData;a.set(e.camera.matrix,0),a.set([...t.boundsCenter,t.boundsShape,...t.boundsHalf,t.boundsRadius],16),a.set([t.neighborRadius,t.separationRadius,t.visionAngle*.5,0],24),a.set([+!!n.grid,+!!n.perception,+!!n.vectors,+!!i],28),a.set([.15,t.maxSpeed,0,0],32),e.device.queue.writeBuffer(this.debugUniform,0,a);let o=e.descriptor.depthStencil.format,s=`${e.format}:${o}:${e.descriptor.multisample?.count??1}`,c=this.debugPipelines.get(s);if(!c){let t=t=>e.device.createRenderPipeline({layout:`auto`,vertex:{module:t,entryPoint:`vertex`},fragment:{module:t,entryPoint:`fragment`,targets:[{format:e.format}]},primitive:{topology:`line-list`},multisample:e.descriptor.multisample,depthStencil:{format:o,depthWriteEnabled:!1,depthCompare:`greater-equal`}});this.debugModule??=e.device.createShaderModule({code:Mc}),this.velocityModule??=e.device.createShaderModule({code:jc});let n=t(this.debugModule),r=t(this.velocityModule),i=(t,n)=>e.device.createBindGroup({layout:t.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:this.debugUniform}},{binding:1,resource:{buffer:n}}]}),a=i(r,this.states[0]);c=[n,i(n,this.debugBuf),r,a,this.states[1]?i(r,this.states[1]):a],this.debugPipelines.set(s,c)}this.colorAttachment.view=e.color,this.debugDepthAttachment.view=e.depth,this.debugDepthAttachment.stencilReadOnly=o.includes(`stencil`)?!0:void 0;let l=e.encoder.beginRenderPass(this.debugPassDesc);lc(l,e),n.velocities&&(l.setPipeline(c[2]),l.setBindGroup(0,this.ping===0?c[3]:c[4]),l.draw(2,this.count),this.stats.drawCalls++,this.engine&&this.engine.stats.drawCalls++),r&&(l.setPipeline(c[0]),l.setBindGroup(0,c[1]),l.draw(548),this.stats.drawCalls++,this.engine&&this.engine.stats.drawCalls++),l.end()}release(){for(let e of this.owned)e.destroy();this.owned=[],this.states=[],this.meshBuf=this.simUniform=this.debugBuf=this.renderUniform=this.debugUniform=void 0,this.compute=void 0,this.renderModules.clear(),this.debugModule=this.velocityModule=void 0,this.renderPipelines.clear(),this.debugPipelines.clear(),this.meshDirty=!0,this.needsInit=!0}onDeviceRestored(e){this.release(),this.stats.steps=0,this.time=0,this.setup(e)}dispose(){this.disposed||(this.disposed=!0,this.engine?.sceneOf(this)?.removePlugin(this.name),this.release(),this.cpuState=void 0,this.engine=void 0,this.device=void 0)}[Symbol.dispose??Symbol()](){this.dispose()}},Il=Ye,Ll=async()=>{let{gpu:e}=globalThis.navigator;return!!e&&await e.requestAdapter().catch(()=>null)!=null},Rl=async(e,t)=>{try{return await t(e),e}catch(t){throw e.dispose(),t}},zl=async(e,t,{loadCompat:n,...r}={})=>{let i=r.backend===`webgl2`||r.backend!==`webgpu`&&!await Ll()?(await R(async()=>{let{webglRenderer:e}=await import(`./preview-C7Njg7zQ.js`);return{webglRenderer:e}},__vite__mapDeps([0,1]),import.meta.url)).webglRenderer:void 0,a;try{let n=await Il.create(e,{...r,fallback:i});return a=n.backend,await Rl(n,t)}catch(e){if(!n||a!==`webgl2`||e.code!==`unsupported`)throw e}r.signal?.throwIfAborted(),await(await n()).install();let o=e.cloneNode(!1);return e.replaceWith(o),Rl(await Il.create(o,{...r,backend:`webgpu`}),t)},Bl=e=>e instanceof Error?e.message:String(e);function Vl(e,t,n){let r=!1,i=(e,t)=>{e&&t!==void 0&&(e.textContent=t)};return{get failed(){return r},ready(n,a=`true`){return!r&&(i(t,n),e.dataset.ready=a,!0)},pending(n){r||(i(t,n),delete e.dataset.ready)},error(a){let o=Bl(a);r||i(n??t,o),r=!0,delete e.dataset.ready,e.dataset.error=e.dataset.error??o}}}var Hl=16384,Ul=[0,11.4,0],Wl=551524,Gl={count:Hl,seed:Wl,preset:`bird`,bounds:{shape:`box`,center:Ul,halfSize:[30,10.4,12.2]},boundsMargin:3.4,boundsStrength:8.1,neighborRadius:2.05,separationRadius:.68,visionAngle:5.08,maxNeighbors:16,separation:1.7,alignment:1.84,cohesion:1.22,minSpeed:4.5,maxSpeed:9,maxForce:15,maxTurnAccel:12,bankStrength:.72,flapAmplitude:.47,flapFrequency:7.6};function Kl(e){let t=e*.27;return[{position:[10.5*Math.cos(t),Ul[1]+2.2*Math.sin(t),4.2*Math.sin(t)],strength:1.6,radius:22},{position:[-9*Math.cos(t*.88),Ul[1]-.5*Math.sin(t),-3.5*Math.sin(t)],strength:1.4,radius:22},{position:Ul,strength:.8,radius:0}]}function ql(e){let t=e>>>0;return()=>(t=Math.imul(t,1664525)+1013904223>>>0,t/4294967296)}function Jl(e){let t=ql(e),n=new Float32Array(Hl*8),r=()=>t()+t()+t()-1.5;for(let e=0;e<Hl;e++){let i=t()*Math.PI*2,a=e<8683.52?-1:1,o=Math.sin(i),s=Math.cos(i),c=Math.sin(i*2)*3.3,l=e*8;n[l]=18*s+r()*3.4,n[l+1]=Ul[1]+c+o*2.7+a*1.5+r()*3.3,n[l+2]=7*o+r()*4.1,n[l+3]=t()*Math.PI*2;let u=[-18*o,6.6*Math.cos(i*2)+2.7*s,7*s],d=(5.1+t()*3.7)/Math.hypot(...u);for(let e=0;e<3;e++)n[l+4+e]=u[e]*d}return{count:Hl,steps:0,boids:n}}function Yl(){let e=[],t=[],n=[],r=[];function i(i,a,o,s=0,c=0,l=0){let u=a[0]-i[0],d=a[1]-i[1],f=a[2]-i[2],p=o[0]-i[0],m=o[1]-i[1],h=o[2]-i[2],g=[d*h-f*m,f*p-u*h,u*m-d*p],_=Math.hypot(...g),v=n.length;e.push(...i,...a,...o);for(let e=0;e<3;e++)t.push(...g.map(e=>e/_));n.push(v,v+1,v+2),r.push(s,c,l)}let a=[0,.1,.5],o=[0,-.12,.2],s=[0,.13,-.18],c=[0,.02,-.6];for(let e of[-1,1]){let t=[e*.14,.018,.18],n=[e*.085,.02,-.28],r=[e*.53,.033,.1],l=[e,0,-.24],u=[e*.72,-.016,-.3],d=[e*.3,-.025,-.19],f=(t,n,r,a=0,o=0,s=0)=>{e>0?i(t,n,r,a,o,s):i(t,r,n,a,s,o)};f(t,a,s),f(t,s,n),f(o,t,n),f(o,n,c),f(t,r,d,0,.58,.26),f(r,u,d,.58,.76,.26),f(r,l,u,.58,1,.76),f(n,c,[e*.16,0,-.55])}return{positions:new Float32Array(e),normals:new Float32Array(t),weights:new Float32Array(r),indices:new Uint32Array(n)}}var Xl=-11.5,Zl=(e,t=.84)=>new O({color:e,roughness:t,metalness:0}),Ql=()=>({points:[],normals:[],indices:[]});function $l(e,t,n,r,i=[0,1,0]){let a=e.points.length/3;e.points.push(...t,...n,...r),e.normals.push(...i,...i,...i),e.indices.push(a,a+1,a+2)}function eu(e,t,n,r){let i=new E(t.points,t.normals,t.indices);e.createMesh().setGeometry(i).setMaterial(Zl(n,r))}var tu=(e,t,n,r,i)=>({x:e,z:t,l:n,w:r,a:i}),nu=[tu(-42,18,45,9,.21),tu(35,3,52,8,-.13),tu(-36,-21,53,11,-.08),tu(29,-35,40,10,.11),tu(3,-52,89,8,-.04),tu(-65,-66,52,18,.05),tu(35,-85,102,10,-.08),tu(-43,-105,98,15,.03)];function ru(e){let t=ql(433819),n=Ql(),r=[Ql(),Ql(),Ql()];for(let e of nu){let i=[],a=Math.cos(e.a),o=Math.sin(e.a),s=(t,n,r)=>[e.x+t*a-n*o,r,e.z+t*o+n*a];for(let n=0;n<27;n++){let r=n*2*Math.PI/27,a=.84+t()*.22;i.push(s(Math.cos(r)*e.l*.5*a,Math.sin(r)*e.w*.5*a,-11.32))}let c=[e.x,-10.88,e.z];for(let e=0;e<i.length;e++)$l(n,c,i[(e+1)%i.length],i[e]);for(let n=0;n<160;n++){let i=e.l*(t()-.5)*.94,a=n%2*2-1,[o,c,l]=s(i,a*e.w*(.26+t()*.19),-11.28),u=.28+t()*.86,d=(t()-.25)*.47,f=r[Math.floor(t()*r.length)],p=.018+t()*.019,m=[o+d*.3,c+u*.61,l+.04],h=[o+d,c+u,l+.06];$l(f,[o-p,c,l],[o+p,c,l],m,[0,.25,1]),$l(f,[m[0]-p*.72,m[1],m[2]],[m[0]+p*.72,m[1],m[2]],h,[0,.25,1]);let g=[m[0]+a*.17,m[1]+.21,m[2]-.025];$l(f,m,[m[0]+a*.04,m[1]+.08,m[2]+.012],g,[0,.25,1])}}eu(e,n,`#403b45`,.94);let i=[`#504744`,`#62554f`,`#73584c`];for(let[t,n]of r.entries())eu(e,n,i[t],.9);let a=D(.19,3.2,.18),o=Zl(`#4b3c42`);for(let[n,r]of[[-27,7],[-24,0],[-21,-7],[-18,-14],[-15,-21],[-12,-28]])e.createMesh().setGeometry(a).setMaterial(o).setPosition([n,-10.71+t()*.24,r])}var $=document.querySelector(`#view`),iu=document.querySelector(`#status`),au=document.querySelector(`#help`),ou=Vl($,iu,document.querySelector(`#error-reason`)),su=document.querySelector(`#disturb`),cu=document.querySelector(`#pause`),lu=document.querySelector(`#reset`),uu=document.querySelector(`#disturbance`),du=[su,cu,lu],fu=new AbortController,{signal:pu}=fu,mu=new URLSearchParams(location.search).get(`backend`)===`webgl2`,hu=2.9,gu=4.6,_u=59,vu=9.5;ft();var yu,bu,xu,Su,Cu,wu,Tu,Eu=0,Du=!1,Ou=!1,ku,Au,ju=0,Mu=0,Nu,Pu=!1,Fu=!1,Iu,Lu=0,Ru=0,zu=0,Bu=``;function Vu(e){if(!(pu.aborted||ou.failed)){ou.error(e),iu.hidden=!1,iu.querySelector(`strong`).textContent=`The flock could not be opened.`,au.hidden=!1;for(let e of du)e.disabled=!0;wu!==void 0&&cancelAnimationFrame(wu)}}function Hu(){Ru=$.clientWidth,zu=$.clientHeight;let e=Math.max(1,Math.min(1.4,devicePixelRatio)),t=Math.max(1,Math.round(Ru*e)),n=Math.max(1,Math.round(zu*e));$.width!==t&&($.width=t),$.height!==n&&($.height=n),yu.camera.fov=2*Math.atan(Math.max(.39,.515*n/t))*180/Math.PI}function Uu(){Au=void 0,uu.hidden=!0,Nu||bu.setPredators([])}function Wu(e,t){if(!bu||ou.failed)return;let n=Math.tan(yu.camera.fov*Math.PI/360),r=Math.hypot(_u,1.6999999999999997),i=1.6999999999999997/r,a=_u/r,o=(2*e/Ru-1)*n*Ru/zu,s=(1-2*t/zu)*n,c=_u/(a-i*s),l={position:[o*c,hu+(i+a*s)*c,0],radius:vu,strength:36};Au={influence:l,expiry:performance.now()+1050},Nu||bu.setPredators([l]),ju++,uu.style.left=e+`px`,uu.style.top=t+`px`,uu.hidden=!1,Ou&&Xu()}function Gu(e){let t=$.getBoundingClientRect();Wu(e.clientX-t.left,e.clientY-t.top)}function Ku(){wu===void 0&&!ou.failed&&(wu=requestAnimationFrame(Ju))}function qu(){let e=bu.stats,t=[e.steps,Au?`true`:`false`,Ou,Mu].join(`;`);t!==Bu&&(Bu=t,Object.assign($.dataset,{steps:e.steps,disturbing:String(!!Au),paused:String(Ou),input:Mu}))}function Ju(e){if(wu=void 0,pu.aborted||document.hidden||ou.failed)return;if(Du){Ku();return}if(Au&&Mu===ju&&e>=Au.expiry&&Uu(),Nu&&!Ou&&Fu&&!Pu){let e=.046;Eu+=e,Pu=!0,Nu.postMessage({generation:Lu,record:Au?ju:0,delta:e,time:Eu,predator:Au?.influence})}let t=Ou?0:Math.min(.046,Math.max(0,Tu===void 0?1/60:(e-Tu)/1e3));Tu=e;let n=0;Nu?Iu&&!Ou&&(bu.restore(Iu),n=Iu.record,Iu=void 0):t>0&&(Eu+=t,bu.setAttractors(Kl(Eu)),n=Au?ju:0);try{yu.render({delta:t}),qu(),Du=!0,yu.gpu.queue.onSubmittedWorkDone().then(()=>{Du=!1,!pu.aborted&&(n>Mu&&(Mu=n,performance.getEntriesByName(`murmuration-first-disturbance`).length||performance.mark(`murmuration-first-disturbance`),qu()),!Ou&&(!Nu||Iu)&&Ku())}).catch(Vu)}catch(e){Vu(e);return}!Ou&&!Nu&&Ku()}function Yu(){Nu=new Worker(new URL(new URL(`flight-worker-CM75rn_X.js`,import.meta.url).href,``+import.meta.url),{type:`module`}),Nu.addEventListener(`error`,e=>Vu(e.error??Error(`The flock worker could not start.`)),{signal:pu}),Nu.addEventListener(`message`,e=>{e.data.ready?Fu=!0:(Pu=!1,e.data.generation===Lu&&(Iu=e.data)),bu&&yu&&!Ou&&Ku()},{signal:pu})}function Xu(){Ou=!Ou,bu.options.paused=!!Nu||Ou,cu.setAttribute(`aria-pressed`,String(Ou)),cu.textContent=Ou?`Resume`:`Pause`,Tu=void 0,qu(),Ku()}function Zu(){$.addEventListener(`pointerdown`,e=>{e.isPrimary&&(ku=e.pointerId,$.setPointerCapture(ku),Gu(e))},{signal:pu}),$.addEventListener(`pointermove`,e=>{(e.pointerId===ku||e.pointerType===`mouse`&&!Ou)&&Gu(e)},{signal:pu});for(let e of[`pointerup`,`pointercancel`,`lostpointercapture`])$.addEventListener(e,e=>{e.pointerId===ku&&(ku=void 0)},{signal:pu});su.addEventListener(`click`,()=>Wu(Ru*.52,zu*.38),{signal:pu}),cu.addEventListener(`click`,Xu,{signal:pu}),lu.addEventListener(`click`,()=>{Uu(),bu.restore(Jl(Wl)),Nu&&(Lu++,Iu=void 0,Nu.postMessage({reset:!0})),xu.resetTime(),Su.setTime(0),Eu=0,Tu=void 0,Ku()},{signal:pu}),document.addEventListener(`visibilitychange`,()=>{Tu=void 0,document.hidden||Ku()},{signal:pu}),Cu=new ResizeObserver(()=>{Hu(),Ku()}),Cu.observe($)}async function Qu(){let e=mu||!navigator.gpu,t=e?R(()=>import(`./dist-x8KH_9Ki.js`).then(e=>({module:e}),e=>({error:e})),[],import.meta.url):void 0,n=async()=>{let e=await t;if(e?.error)throw e.error;let n=e?.module??await R(()=>import(`./dist-x8KH_9Ki.js`),[],import.meta.url);return{install:()=>n.install({force:mu,signal:pu})}};e&&(Yu(),await(await n()).install()),yu=await zl($,async e=>{if(!e.gpu)throw r(`unsupported`,`The flock requires the Margo GPU frame graph`,`flocking`);yu=e,$=e.canvas,ou=Vl($,iu,document.querySelector(`#error-reason`)),Hu(),e.lighting.direction.set([...Tr,1.08]),e.lighting.radiance.set([1,.63,.53,.28]),e.lighting.ambient.set([.38,.33,.43]),xu=Er(e),ru(e),Su=sc(e,xu,Xl);let t=e.gpu.adapterInfo?.vendor===`margo-webgl2`;bu=Fl.attach(e,{...Gl,geometry:Yl(),paused:t,color:`#362a37`,accentColor:`#593f49`,ambient:.61,lightDirection:Tr,lightColor:`#f4a78b`,scale:.207}),bu.restore(Jl(Wl)),e.render({delta:0}),await e.gpu.queue.onSubmittedWorkDone()},{loadCompat:n,backend:e?`webgpu`:void 0,signal:pu,exactSize:!0,antialias:!1,capacity:96,startupTimeout:8500,camera:{position:[0,hu,_u],target:[0,gu,0],near:.15,far:1150,fov:52}}),pu.throwIfAborted(),yu.onError=Vu,bu.stats.backend===`webgl2-compat`&&!Nu&&Yu(),$.dataset.renderer=bu.stats.backend,$.dataset.birds=String(bu.count);for(let e of du)e.disabled=!1;iu.hidden=!0,qu(),ou.ready(),performance.mark(`margo-first-usable-frame`),Zu(),Ku()}window.addEventListener(`pagehide`,e=>{e.persisted||(fu.abort(),Cu?.disconnect(),wu!==void 0&&cancelAnimationFrame(wu),Nu?.terminate(),bu?.dispose(),yu?.dispose())}),Qu().catch(Vu);export{R as n,W as t};