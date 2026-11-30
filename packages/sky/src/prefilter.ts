// Sky's light map mips (lighting.ts), kept free of imports so a GPU proof can load the WGSL from source.
// Mip i (32 x 16, 16 x 8, 8 x 4) holds the sky map convolved with the GGX lobe of roughness i / 3, so that
// skyRadiance's level, roughness x 3, reads the blur its lobe has: the split sum's prefiltered radiance with n = v = r
// (Karis, "Real Shading in Unreal Engine 4", SIGGRAPH 2013; Lagarde and de Rousiers, "Moving Frostbite to PBR",
// SIGGRAPH 2014), each texel the weighted mean of all 2,048 texels of the map, weight D(r . h) (r . l) dw (GGX D,
// Walter, Marschner, Li and Torrance, EGSR 2007; Trowbridge and Reitz 1975), h halfway between r and l, so
// r . h = sqrt((1 + r . l) / 2). Box-filtered mips blurred a roughness 0.53 reflection to 13 degrees RMS where its lobe
// spreads 32 (KB-SKY-MIPLOBE1); the whole integral at this size costs 1.4 million terms a frame.
export const prefilter = `
@group(0) @binding(0) var finer:texture_2d<f32>;
@group(0) @binding(1) var coarser:texture_storage_2d<rgba16float,write>;
@compute @workgroup_size(8,4) fn main(@builtin(global_invocation_id) id:vec3u){
 let size=textureDimensions(coarser);if(any(id.xy>=size)){return;}
 let a=log2(64.0/f32(size.x))/3.0;let a2=a*a*a*a;
 let uv=(vec2f(id.xy)+0.5)/vec2f(size);let phi=(uv.x-0.5)*6.2831853;let theta=uv.y*3.14159265;
 let r=vec3f(sin(theta)*cos(phi),cos(theta),sin(theta)*sin(phi));var sum=vec3f(0.0);var weight=0.0;
 for(var y=0;y<32;y++){
  let t=(f32(y)+0.5)*0.09817477;let st=sin(t);let ct=cos(t);
  for(var x=0;x<64;x++){
   let p=(f32(x)+0.5)*0.09817477-3.14159265;let rl=dot(r,vec3f(st*cos(p),ct,st*sin(p)));
   if(rl>0.0){let d=(0.5+0.5*rl)*(a2-1.0)+1.0;let w=a2/(d*d)*rl*st;sum+=textureLoad(finer,vec2i(x,y),0).rgb*w;weight+=w;}
  }
 }
 textureStore(coarser,vec2i(id.xy),vec4f(sum/weight,1.0));
}`;
