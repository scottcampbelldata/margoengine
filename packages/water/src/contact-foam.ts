// Recover the opaque hit from its perspective depth along the same ray as the water fragment. Use the local opaque
// tangent plane, so looking along a hull cannot turn a long ray into a false contact by projecting it onto world Y.
export const surfaceContact = /* wgsl */ `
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
 // Near a silhouette the quad may span different objects, and a nearly parallel plane has no reliable contact.
 // Require a nearby hit even when its tangent plane could extend into the band.
 if(opaqueDepth<=0.0||area<1e-12||sine<0.1||span>max(radius,8.0*pixel)||length(separation)>radius+2.0*span){
  return 2.0*radius+0.08;
 }
 return abs(dot(separation,normal))/sine;
}
`;
