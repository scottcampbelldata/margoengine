/**
 * Runs in the render realm. Check the actual capture target and invoke the installed package solver. `graphicsOnly`
 * comes from the shot file (trusted configuration, outside film source): such a shot (a title or chapter card) must
 * draw nothing in the world, so every visible scene mesh with geometry or a model source fails it, and it proves 0
 * physical surfaces. Any other shot needs the package verifier, which a film cannot install or skip.
 */
export function checkPhysicalFrame(engine, canvasSelector, elapsed, graphicsOnly = false) {
  if (canvasSelector !== undefined && (!engine?.canvas || document.querySelector(canvasSelector) !== engine.canvas))
    throw Error('Captured canvas does not belong to the solver-checked engine');
  if (graphicsOnly === true) {
    if (!engine?.scene?.meshes || !engine.store?.hidden) throw Error('No Margo scene for frame collision verification');
    const sources = globalThis[Symbol.for('margoengine.mesh-sources.v1')];
    for (const mesh of engine.scene.meshes.values()) {
      let index = mesh.id;
      while (index >= 0 && !engine.store.hidden[index]) index = engine.store.parents?.[index] ?? -1;
      if (index < 0 && (mesh.geometry || sources?.get(mesh)))
        throw Error('A graphics-only shot draws a world mesh: ' + mesh.name);
    }
    return 0;
  }
  const verify = globalThis[Symbol.for('margoengine.verify-scene-contacts.v1')];
  if (typeof verify !== 'function') throw Error('Missing solver boundary verifier for this scene');
  const solids = verify(engine, elapsed);
  const verifyWater = globalThis[Symbol.for('margoengine.verify-production-water.v1')];
  return verifyWater ? verifyWater(engine).then((water) => solids + water) : solids;
}
