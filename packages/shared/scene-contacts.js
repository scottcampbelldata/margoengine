import { hitsPosedSurface, verifyPosedOverlap } from './posed-overlap.js';
import { contactWitnessDistance, contactWitnessFacesSource, contactWitnessOrigin } from './contact-witness.js';

/** Verify model-authored contacts on the actual currently posed surfaces in this engine's active scene. */
export function verifyGLTFSceneContacts(engine) {
  if (!engine?.scene?.meshes || !engine.store?.hidden) throw Error('No Margo scene for frame collision verification');
  const sources = globalThis[Symbol.for('margoengine.mesh-sources.v1')];
  const bindings = globalThis[Symbol.for('margoengine.model-collision-surfaces.v1')];
  const synced = new Set(),
    models = new Map(),
    names = new Map(),
    bodies = new Map(),
    supportedBy = new Map(),
    fixed = new Set(),
    obligations = [];
  let surfaces = 0;
  let physics;
  for (const mesh of engine.scene.meshes.values()) {
    let index = mesh.id;
    while (index >= 0 && !engine.store.hidden[index]) index = engine.store.parents?.[index] ?? -1;
    if (index >= 0) continue;
    const source = sources?.get(mesh);
    if (!source && !mesh.geometry) continue;
    if (!source?.primitives?.length || source.model?.disposed)
      throw Error('Missing model-owned collision for drawn mesh ' + mesh.name);
    const { model } = source;
    if (!models.has(model)) {
      models.set(model, new Map());
      const key = model.root.name;
      names.set(key, names.has(key) ? null : model);
    }
    const node = source.primitives[0].nodeIndex;
    const intent = model.asset.doc.nodes[node].extras?.margo?.contact;
    const records = [];
    for (const part of source.primitives) {
      const record = bindings?.get(part);
      if (!record) throw Error('Missing solver boundary for ' + mesh.name);
      physics ??= record.physics;
      if (record.physics !== physics) throw Error('Physical surfaces in the same scene use separate solver worlds');
      if (!synced.has(record.sync)) {
        record.sync();
        synced.add(record.sync);
      }
      if (!record.body.enabled || !record.body.colliders.length || !record.body.colliders.every((c) => c.isEnabled()))
        throw Error('Inactive solver boundary for ' + mesh.name);
      records.push(record);
      bodies.set(record.body, { record, name: mesh.name });
      surfaces++;
    }
    models.get(model).set(node, records);
    if (intent?.mode === 'fixed') {
      const { doc } = model.asset;
      if (doc.extras?.margo?.worldAnchor !== node || fixed.size)
        throw Error('A fixed object must be the model-authored reference for this physics world: ' + mesh.name);
      fixed.add(records);
      if (records.some((r) => r.simulated || r.changed())) throw Error('A declared fixed structure moved or is dynamic: ' + mesh.name);
    } else if (
      ['supported', 'attached'].includes(intent?.mode) &&
      Array.isArray(intent.samples) &&
      intent.samples.length
    ) {
      obligations.push({ model, records, intent, name: mesh.name });
    } else throw Error('Missing supported model contact mode for ' + mesh.name);
  }
  if (!surfaces) throw Error('No physical surfaces verified on this frame');
  for (const { model, records, intent, name } of obligations)
    for (const sample of intent.samples) {
      const { primitive, vertex, target, direction } = sample;
      const record = records[primitive];
      const other = target?.model === undefined ? model : names.get(target.model);
      const receivers = models.get(other)?.get(target?.node);
      if (
        !Number.isInteger(primitive) ||
        !record ||
        !Number.isInteger(vertex) ||
        vertex < 0 ||
        3 * vertex + 2 >= record.positions.length ||
        !Array.isArray(direction) ||
        direction.length !== 3 ||
        !direction.every(Number.isFinite) ||
        Math.abs(Math.hypot(...direction) - 1) > 1e-5 ||
        !receivers?.length ||
        receivers.some((r) => r.physics !== record.physics || records.includes(r))
      )
        throw Error('Unresolved physical contact for ' + name);
      const origin = contactWitnessOrigin(record.positions, vertex, direction);
      const touching = receivers.some((r) =>
        r.body.colliders.some((c) => {
          const hit = record.physics.raycastCollider(c, origin, direction, { maxDistance: contactWitnessDistance, solid: false });
          return hit && contactWitnessFacesSource(hit.normal, direction) &&
            (!r.simulated || hitsPosedSurface(r, origin, direction, contactWitnessDistance));
        }),
      );
      if (!touching) throw Error('Missing ' + intent.mode + ' contact at ' + name + ' vertex ' + vertex);
      let dependents = supportedBy.get(receivers);
      if (!dependents) {
        dependents = new Set();
        supportedBy.set(receivers, dependents);
      }
      dependents.add(records);
    }
  // Reachability starts at the actual world reference; two floating objects cannot certify one another.
  const reached = new Set(fixed);
  for (const support of reached) for (const dependent of supportedBy.get(support) ?? []) reached.add(dependent);
  if (!fixed.size || reached.size !== obligations.length + fixed.size)
    throw Error('An assembly has no verified contact path to its world anchor');
  verifyPosedOverlap(bodies);
  return surfaces;
}
