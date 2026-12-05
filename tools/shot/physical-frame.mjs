/** Runs in the render realm. Check the actual capture target and invoke the installed package solver. */
export function checkPhysicalFrame(engine, canvasSelector, elapsed) {
  if (canvasSelector !== undefined && (!engine?.canvas || document.querySelector(canvasSelector) !== engine.canvas))
    throw Error('Captured canvas does not belong to the solver-checked engine');
  const verify = globalThis[Symbol.for('margoengine.verify-scene-contacts.v1')];
  if (typeof verify !== 'function') {
    // No physical model bound: only a frame whose every drawn mesh a package registered as visual-only (an explainer
    // graphic, packages/shared/visual-mesh.js) passes, counted by those meshes; anything else is unverified.
    const visuals = globalThis[Symbol.for('margoengine.visual-meshes.v1')];
    let graphics = 0;
    for (const mesh of engine?.scene?.meshes?.values() ?? []) {
      let index = mesh.id;
      while (index >= 0 && !engine.store.hidden[index]) index = engine.store.parents?.[index] ?? -1;
      if (index >= 0) continue;
      if (!mesh.geometry && !globalThis[Symbol.for('margoengine.mesh-sources.v1')]?.get(mesh)) continue;
      if (visuals?.has(mesh)) graphics++;
      else
        throw Error('Missing solver boundary verifier for this scene (drawn mesh ' + mesh.name + ')');
    }
    if (!graphics) throw Error('Missing solver boundary verifier for this scene');
    return graphics;
  }
  const solids = verify(engine, elapsed);
  const verifyWater = globalThis[Symbol.for('margoengine.verify-production-water.v1')];
  return verifyWater ? verifyWater(engine).then((water) => solids + water) : solids;
}
