import { hitsDrawnSolverContact, hitsPosedSurface, verifyPosedOverlap, witnessTouchesFacingSurface } from './posed-overlap.js';
import { contactDirection, contactWitnessDistance, contactWitnessFacesSource, contactWitnessOrigin } from './contact-witness.js';
import { GROUND_EMBED_MAX, groundClaim } from './ground-claim.js';
import { engineRegistry, isEngineRecord } from '@margoengine/math/registry';
// Scene meshes hung on a one-instance stem scatter (@margoengine/scatter/contact-check attachToScatter): that entry's
// verifier meets them against the stem instance it reads back; this check defers them to it.
const scatterAttachments = engineRegistry(Symbol.for('margoengine.scatter-attachments.v1'));

/**
 * The drawn receiving node a contact target names: `node` by index, or `name` by unique object name, a level-of-detail
 * group (`<name>_lod0`, `<name>_lod1`, ...) resolving to its one drawn member.
 */
function receiverOf(drawn, model, target) {
  if (!drawn) return undefined;
  if (target?.node !== undefined) return target.name === undefined ? drawn.get(target.node) : undefined;
  if (typeof target?.name !== 'string') return undefined;
  const nodes = model.asset.doc.nodes ?? [];
  const prefix = target.name + '_lod';
  const lod = { test: (name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)) };
  let exact = [], members = [];
  for (const [index, node] of nodes.entries()) {
    if (node?.name === target.name) exact.push(index);
    else if (typeof node?.name === 'string' && lod.test(node.name)) members.push(index);
  }
  const found = exact.length ? exact : members.filter((index) => drawn.has(index));
  return found.length === 1 ? drawn.get(found[0]) : undefined;
}

/** Verify currently posed model contacts and, with elapsed shot time, the full expected solver history. */
const boxes = new WeakMap();
/** A geometry's local box [minX, minY, minZ, maxX, maxY, maxZ] from its stored vertices (stride 6). */
function localBox(geometry) {
  let box = boxes.get(geometry);
  if (box) return box;
  const v = geometry?.vertices;
  if (!v?.length) throw Error('A ground-claimed mesh has no geometry');
  box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 6)
    for (let a = 0; a < 3; a++) {
      box[a] = Math.min(box[a], v[i + a]);
      box[a + 3] = Math.max(box[a + 3], v[i + a]);
    }
  boxes.set(geometry, box);
  return box;
}

/** Each found gap, signed along the contact direction: positive leaves a gap, negative sinks in; null finds nothing. */
const AUDIT_REACH = 1;
function gapAlong(point, direction, hitWithin) {
  const start = point.map((v, i) => v - AUDIT_REACH * direction[i]);
  if (!hitWithin(start, 2 * AUDIT_REACH)) return null;
  let lo = 0, hi = 2 * AUDIT_REACH;
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) / 2;
    if (hitWithin(start, mid)) hi = mid;
    else lo = mid;
  }
  return hi - AUDIT_REACH;
}
const formatGap = (gap) => gap === null ? 'no receiver within 1 m' : `gap ${gap.toFixed(4)} m`;
/**
 * A terrain miss's reason: the gap, or, where the drawn ground under the point is steeper than the 60 degrees a downward
 * witness can prove contact on (its normal must face the cast within 60 degrees), that slope.
 */
function groundGap(terrain, point, gap) {
  const slope = terrain.slopeAt?.(point[0], point[2]);
  return slope > 60 ? `the ground there is ${slope.toFixed(1)} degrees steep, past the 60 degrees a contact can be proven on; put the sample on gentler ground` +
    (gap === null ? '' : ` (gap ${gap.toFixed(4)} m)`) : formatGap(gap);
}
const formatVector = (v) => `[${Array.from(v, (x) => +x.toFixed(4)).join(', ')}]`;
/**
 * Counts of `misses` by node family (instance and numbered segments folded: `line_#_ballast_#_lod1`) and kind, largest
 * first: `[label, count]`.
 */
export function missFamilies(misses) {
  const families = new Map();
  for (const m of misses) {
    const family = `${m.name.replace(/ instance \d+$/, '').replace(/_\d+(?=_|$)/g, '_#')} ${m.mode}${m.target === 'terrain' ? ' on terrain' : ''}`;
    families.set(family, (families.get(family) ?? 0) + 1);
  }
  return [...families].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

/** One error for every contact that missed on this frame: the first 20, each with its gap, a count and every miss by node family. */
function missesError(misses) {
  const families = missFamilies(misses);
  const more = misses.length > 20 ? `; and ${misses.length - 20} more. By node: ` +
    families.slice(0, 60).map(([family, count]) => `${count} ${family}`).join(', ') +
    (families.length > 60 ? `, and ${families.length - 60} more families` : '') : '';
  return Object.assign(Error(`${misses.length} contact${misses.length === 1 ? '' : 's'} missed on this frame: ` +
    misses.slice(0, 20).map((m) => m.message).join('; ') + more), { misses });
}

export function verifyGLTFSceneContacts(engine, elapsed) {
  return checkSceneContacts(engine, elapsed, false).surfaces;
}

/**
 * The contact check without its stops: every sample, tread and ground point that misses on this frame, each with its
 * point, direction, target and gap to the nearest receiver along the contact direction, for auditing an asset before a
 * render (tools/shot/contact-audit.mjs). A target that does not resolve (its model is not loaded) is listed, not thrown,
 * and the world-anchor path is not required.
 */
export function auditGLTFSceneContacts(engine) {
  return checkSceneContacts(engine, undefined, true);
}

/**
 * Where a scene's models meet the terrain, before a terrain is bound: the world [x, z] of every contact sample that
 * targets it (`terrain`, the contact terrain's name), within `merge` of each other kept once, as a corridor band region
 * (`@margoengine/terrain/corridor`: discs of `radius`), so a streamed terrain keeps its source grid's ground there at
 * every distance. Read before `bindTerrainContacts`: with a terrain bound its contacts resolve and are not listed.
 */
export function terrainContactRegion(engine, { radius = 2, merge = 0.25, terrain = 'terrain' } = {}) {
  if (!(radius > 0 && Number.isFinite(radius)) || !(merge > 0 && Number.isFinite(merge)))
    throw new RangeError('A terrain contact region needs a radius and a merge distance above 0');
  const points = new Map();
  for (const m of checkSceneContacts(engine, undefined, true).misses) {
    if (!(m.target === terrain || m.target?.model === terrain) || !m.point) continue;
    const key = Math.round(m.point[0] / merge) + ',' + Math.round(m.point[2] / merge);
    if (!points.has(key)) points.set(key, [m.point[0], m.point[2]]);
  }
  return { points: [...points.values()], radius };
}

function checkSceneContacts(engine, elapsed, audit) {
  if (!engine?.scene?.meshes || !engine.store?.hidden) throw Error('No Margo scene for frame collision verification');
  if (elapsed !== undefined && (!Number.isFinite(elapsed) || elapsed < 0)) throw Error('Invalid physical frame time');
  // Each slot through the registry: one it did not define (a forged map seeded before any package loaded) throws.
  const sources = engineRegistry(Symbol.for('margoengine.mesh-sources.v1'));
  // Meshes a package rooted in the terrain (shared/ground-claim.js): each issued claim is met against the contact terrain.
  const claimed = [];
  const bindings = engineRegistry(Symbol.for('margoengine.model-collision-surfaces.v2'));
  // The drawn terrain bound by @margoengine/terrain/contact: the world anchor, met by samples that target its name.
  const terrain = engineRegistry(Symbol.for('margoengine.scene-terrain-contacts.v1')).get(engine);
  const ground = terrain ? [] : undefined;
  const synced = new Set(),
    models = new Map(),
    names = new Map(),
    bodies = new Map(),
    visibleGroups = new Map(),
    dynamic = [],
    supportedBy = new Map(),
    fixed = new Set(),
    obligations = [],
    rolling = [];
  let surfaces = 0;
  let physics;
  const misses = [];
  const miss = (entry) => misses.push(entry);
  for (const mesh of engine.scene.meshes.values()) {
    let index = mesh.id;
    while (index >= 0 && !engine.store.hidden[index]) index = engine.store.parents?.[index] ?? -1;
    if (index >= 0) continue;
    const source = sources?.get(mesh);
    if (!source && !mesh.geometry) continue;
    const attached = scatterAttachments.get(mesh);
    if (attached) {
      if (!isEngineRecord(attached)) throw Error('An attachment was not issued by its package: ' + mesh.name);
      if (source || groundClaim(mesh)) throw Error('An attached mesh also has a model mesh source or ground claim: ' + mesh.name);
      if (typeof globalThis[Symbol.for('margoengine.verify-scatter-contacts.v1')] !== 'function')
        throw Error('An attached mesh needs the scatter contact verifier: ' + mesh.name);
      continue;
    }
    const claim = groundClaim(mesh);
    if (claim) {
      if (!isEngineRecord(claim)) throw Error('A ground claim was not issued by its package: ' + mesh.name);
      if (source) throw Error('A ground-claimed mesh also has a model mesh source: ' + mesh.name);
      claimed.push({ mesh, claim });
      continue;
    }
    if (!source?.primitives?.length || source.model?.disposed)
      throw Error('Missing model-owned collision for drawn mesh ' + mesh.name);
    const { model } = source;
    if (!models.has(model)) {
      models.set(model, new Map());
      const authoredName = model.asset.doc.extras?.margo?.contactModel;
      if (authoredName !== undefined && (typeof authoredName !== 'string' || !authoredName.trim()))
        throw Error('Invalid authored contact model name');
      const key = authoredName ?? model.root.name;
      if (terrain && key === terrain.name) throw Error('A model uses the name of the contact terrain: ' + key);
      names.set(key, names.has(key) ? null : model);
    }
    const node = source.primitives[0].nodeIndex;
    const intent = model.asset.doc.nodes[node].extras?.margo?.contact;
    const groups = [];
    const instanced = source.primitives.some((part) => part.instances);
    const nameAt = (index) => instanced ? `${mesh.name} instance ${index}` : mesh.name;
    for (const part of source.primitives) {
      const bound = bindings?.get(part);
      if (!bound?.length) throw Error('Missing solver boundary for ' + mesh.name);
      const sync = bound[0].sync;
      if (!synced.has(sync)) {
        sync();
        synced.add(sync);
      }
      if ((groups.length && bound.length !== groups.length) || bound.length !== (part.instances?.count ?? 1))
        throw Error('Missing solver boundary for an instance of ' + mesh.name);
      for (const [index, record] of bound.entries()) {
        physics ??= record.physics;
        if (record.physics !== physics) throw Error('Physical surfaces in the same scene use separate solver worlds');
        if (!record.body.enabled || !record.body.colliders.length || !record.body.colliders.every((c) => c.isEnabled()))
          throw Error('Inactive solver boundary for ' + nameAt(index));
        (groups[index] ??= []).push(record);
        bodies.set(record.body, { record, name: nameAt(index) });
        surfaces++;
      }
    }
    models.get(model).set(node, { instanced, groups });
    for (const group of groups) for (const record of group) visibleGroups.set(record.body, group);
    if (intent?.mode === 'fixed') {
      if (terrain) throw Error('Two world anchors: the terrain and ' + mesh.name);
      const { doc } = model.asset;
      if (instanced || doc.extras?.margo?.worldAnchor !== node || fixed.size)
        throw Error('A fixed object must be the model-authored reference for this physics world: ' + mesh.name);
      const [records] = groups;
      if (records.some((r) => r.simulated || r.changed())) throw Error('A declared fixed structure moved or is dynamic: ' + mesh.name);
      fixed.add(records);
    } else if (intent?.mode === 'dynamic') {
      const [records] = groups;
      if (instanced || records.length !== 1 || intent.samples !== undefined || !records[0].simulated ||
        !records[0].body.ccdEveryStep)
        throw Error('Expected a committed swept dynamic body for ' + mesh.name);
      const { fixedTimestep, stepCount } = records[0].physics;
      // The time-zero pose has no elapsed interval. The binding still checks the authored collider and rendered pose.
      // Later frames must prove every expected step, including steps between capture times and during pre-roll.
      const expected = elapsed === undefined ? null : Math.floor(elapsed / fixedTimestep + 1e-6);
      if (expected === null ? stepCount === 0 : stepCount !== expected)
        throw Error(`Missing committed sweep coverage at ${mesh.name}: got ${stepCount} steps, expected ${expected ?? 'at least 1'}`);
      dynamic.push({ records, name: mesh.name });
    } else if (
      ['supported', 'attached', 'embedded'].includes(intent?.mode) &&
      (Array.isArray(intent.instances)
        // Per-instance contacts (an instanced fitting, each on its own receiver): one non-empty list per drawn row.
        ? instanced && intent.samples === undefined && intent.instances.length === groups.length &&
          intent.instances.every((list) => Array.isArray(list) && list.length)
        : Array.isArray(intent.samples) && intent.samples.length)
    ) {
      for (const [index, records] of groups.entries())
        obligations.push({ model, records, intent, samples: intent.instances?.[index] ?? intent.samples, name: nameAt(index) });
    } else if (intent?.mode === 'rolling') {
      if (instanced) throw Error('A rolling object must not be instanced: ' + mesh.name);
      rolling.push({ model, records: groups[0], intent, name: mesh.name, matrix: source.primitives[0].node.matrix });
    } else throw Error('Missing supported model contact mode for ' + mesh.name);
  }
  // Rooted meshes: the ring lies on the mesh's own lowest level and inside its footprint, the mesh stands upright, and
  // from each ring point GROUND_EMBED_MAX up, down GROUND_EMBED_MAX, the drawn terrain is met: the ground stands 0 to
  // GROUND_EMBED_MAX above the point. A floating mesh misses, as does a buried one. Each counts only once met.
  for (const { mesh, claim } of claimed) {
    if (!terrain) throw Error('Unresolved ground claim for ' + mesh.name + ': the scene has no contact terrain');
    const box = localBox(mesh.geometry), m = mesh.matrix, ring = claim.ring, down = [0, -1, 0];
    const scale = Math.hypot(m[4], m[5], m[6]);
    if (!(scale > 0) || Math.abs(m[4]) > 1e-4 * scale || Math.abs(m[6]) > 1e-4 * scale || m[5] <= 0)
      throw Error('A ground-claimed mesh is not upright: ' + mesh.name);
    for (let k = 0; k < ring.length; k += 3) {
      const x = ring[k], y = ring[k + 1], z = ring[k + 2];
      const slack = 1e-5 * Math.max(box[3] - box[0], box[4] - box[1], box[5] - box[2], 1e-6);
      if (y > box[1] + slack || x < box[0] - slack || x > box[3] + slack || z < box[2] - slack || z > box[5] + slack)
        throw Error('A ground claim point lies off the bottom of ' + mesh.name + ': point ' + k / 3);
      const origin = [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13] + GROUND_EMBED_MAX,
        m[2] * x + m[6] * y + m[10] * z + m[14],
      ];
      if (!terrain.witness(origin, down, GROUND_EMBED_MAX))
        throw Error('Missing embedded contact with the terrain at ' + mesh.name + ' ground point ' + k / 3);
    }
    surfaces++;
  }
  if (!surfaces) throw Error('No physical surfaces verified on this frame');
  if (ground) fixed.add(ground);
  function connect(receiver, dependent) {
    let dependents = supportedBy.get(receiver);
    if (!dependents) supportedBy.set(receiver, dependents = new Set());
    dependents.add(dependent);
  }
  for (const { model, records, intent, samples, name } of obligations)
    for (const sample of samples) {
      const { primitive, vertex, target, direction } = sample;
      // Samples name the glTF primitive and its vertex; a split primitive's part holds the vertex under a local index.
      let record, local = -1;
      if (Number.isInteger(vertex) && vertex >= 0)
        for (const [at, r] of records.entries())
          if ((r.primitive ?? at) === primitive && (local = r.vertexAt ? r.vertexAt(vertex) : vertex) >= 0) {
            record = r;
            break;
          }
      const valid = Number.isInteger(primitive) && record && 3 * local + 2 < record.positions.length &&
        Array.isArray(direction) && direction.length === 3 && direction.every(Number.isFinite) &&
        Math.abs(Math.hypot(...direction) - 1) <= 1e-5;
      // Authored directions are mesh-local, like the vertex they start from; the cast runs along the mesh's current
      // posed world direction (contactDirection). An embedded sample is the one exception: rooted straight down in the
      // world, whatever the pose, as its ground claim is.
      const world = valid && intent.mode !== 'embedded' ? (record.matrix ? contactDirection(record.matrix, direction) : undefined) : direction;
      if (intent.mode === 'embedded') {
        // Rooted in the drawn ground at a ground-line vertex, each instance at its own posed vertex: the ground stands
        // 0 to GROUND_EMBED_MAX above it, as for a package's ground claim. Only the terrain receives an embedded object.
        if (!terrain && audit) {
          if (valid) miss({ name, vertex, mode: intent.mode, target: 'terrain', point: Array.from(record.positions.slice(3 * local, 3 * local + 3)),
            direction, gap: null, message: `Unresolved embedded contact at ${name} vertex ${vertex}: the scene has no contact terrain` });
          continue;
        }
        if (!terrain) throw Error('Unresolved ground claim for ' + name + ': the scene has no contact terrain');
        if (!valid || target?.model !== terrain.name || target.node !== undefined || target.name !== undefined ||
          target.instance !== undefined || direction[0] !== 0 || direction[1] !== -1 || direction[2] !== 0)
          throw Error('Unresolved physical contact for ' + name);
        const p = record.positions;
        if (!terrain.witness([p[3 * local], p[3 * local + 1] + GROUND_EMBED_MAX, p[3 * local + 2]], direction, GROUND_EMBED_MAX)) {
          const point = Array.from(p.slice(3 * local, 3 * local + 3));
          const gap = gapAlong(point, direction, (start, d) => terrain.witness(start, direction, d));
          miss({ name, vertex, mode: intent.mode, target: 'terrain', point, direction, gap,
            message: `Missing embedded contact with the terrain at ${name} vertex ${vertex} (${groundGap(terrain, point, gap)}; the band is 0 to -${GROUND_EMBED_MAX} m)` });
          continue;
        }
        connect(ground, records);
        continue;
      }
      if (terrain && target?.model === terrain.name) {
        if (!valid || !world || target.node !== undefined || target.name !== undefined || target.instance !== undefined)
          throw Error('Unresolved physical contact for ' + name);
        if (!terrain.witness(contactWitnessOrigin(record.positions, local, world), world, contactWitnessDistance)) {
          const point = Array.from(record.positions.slice(3 * local, 3 * local + 3));
          const gap = gapAlong(point, world, (start, d) => terrain.witness(start, world, d));
          miss({ name, vertex, mode: intent.mode, target: 'terrain', point, direction: world, gap,
            message: `Missing ${intent.mode} contact with the terrain at ${name} vertex ${vertex} (${groundGap(terrain, point, gap)})` });
          continue;
        }
        connect(ground, records);
        continue;
      }
      const other = target?.model === undefined ? model : names.get(target.model);
      const receiver = receiverOf(models.get(other), other, target);
      const index = receiver?.instanced ? target?.instance : target?.instance === undefined ? 0 : undefined;
      const receivers = Number.isInteger(index) && index >= 0 ? receiver?.groups[index] : undefined;
      if (
        !Number.isInteger(primitive) ||
        !record ||
        3 * local + 2 >= record.positions.length ||
        !valid ||
        !world ||
        !receivers?.length ||
        receivers.some((r) => r.physics !== record.physics || records.includes(r))
      ) {
        if (audit && record && 3 * local + 2 < record.positions.length) {
          miss({ name, vertex, mode: intent.mode, target, point: Array.from(record.positions.slice(3 * local, 3 * local + 3)), direction: world ?? direction, gap: null,
            message: `Unresolved ${intent.mode} contact at ${name} vertex ${vertex}: target ${JSON.stringify(target)} is not a drawn receiver` });
          continue;
        }
        throw Error('Unresolved physical contact for ' + name);
      }
      const origin = contactWitnessOrigin(record.positions, local, world);
      const touching = receivers.some((r) =>
        r.body.colliders.some((c) => {
          const hit = record.physics.raycastCollider(c, origin, world, { maxDistance: contactWitnessDistance, solid: false });
          // Ray queries return a normal facing the ray when they leave a solid. The modeled outward face must also
          // face the origin, otherwise a plank could claim bearing from the underside of a board above it.
          return hit && contactWitnessFacesSource(hit.normal, world) &&
            hitsPosedSurface(r, origin, world, contactWitnessDistance);
        }),
      ) ||
        // A vertex on its receiver's edge or corner, or a cast that meets the receiver on an edge between a facing face
        // and one turned away: rounding sends the ray to either side, so the verdict is taken from the faces the
        // witness segment passes within the float32 tolerance of, facing the source (KB-CONTACT-EDGE1, KB-CONTACT-KERNELFAR1).
        receivers.some((r) => witnessTouchesFacingSurface(r, origin, world, contactWitnessDistance));
      if (!touching) {
        const point = Array.from(record.positions.slice(3 * local, 3 * local + 3));
        const gap = gapAlong(point, world, (start, d) => receivers.some((r) => r.body.colliders.some((c) => {
          const hit = record.physics.raycastCollider(c, start, world, { maxDistance: d, solid: false });
          return hit && contactWitnessFacesSource(hit.normal, world);
        })));
        miss({ name, vertex, mode: intent.mode, target, point, direction: world, gap,
          message: `Missing ${intent.mode} contact at ${name} vertex ${vertex} (point ${formatVector(point)}, direction ${formatVector(world)}, ${formatGap(gap)})` });
        continue;
      }
      connect(receivers, records);
    }
  // A wheel rolls where its tread circle meets a drawn receiver of its surface class: the point of the circle straight
  // down (gravity, square to the axle) lies on the drawn tread at the declared radius and on the rail head beneath it.
  for (const { model, records, intent, name, matrix } of rolling) {
    const { surface, treads, axle } = intent;
    const other = intent.model === undefined ? model : names.get(intent.model);
    const rails = [];
    for (const [node, entry] of models.get(other) ?? [])
      if (other.asset.doc.nodes[node]?.extras?.margo?.surface === surface) rails.push(...entry.groups);
    const unit = (v) => {
      const length = Math.hypot(...v);
      return length > 1e-9 && Number.isFinite(length) ? v.map((x) => x / length) : undefined;
    };
    const { physics: world } = records[0];
    const a = Array.isArray(axle) && axle.length === 3 ? unit([0, 1, 2].map((i) => matrix[i] * axle[0] + matrix[4 + i] * axle[1] + matrix[8 + i] * axle[2])) : undefined;
    const g = unit(world.gravity);
    const along = a && g ? g.reduce((sum, v, i) => sum + v * a[i], 0) : 0;
    const down = a && g ? unit(g.map((v, i) => v - along * a[i])) : undefined;
    if (typeof surface !== 'string' || !rails.length || !down || !Array.isArray(treads) || !treads.length ||
      treads.some((t) => !Array.isArray(t) || t.length !== 4 || !t.every(Number.isFinite) || !(t[3] > 0))) {
      if (audit) {
        miss({ name, mode: 'rolling', target: { model: intent.model, surface }, gap: null,
          message: `Unresolved rolling contact for ${name}: no drawn ${surface} surface${intent.model ? ' in ' + intent.model : ''}` });
        continue;
      }
      throw Error('Unresolved rolling contact for ' + name);
    }
    for (const [k, [x, y, z, r]] of treads.entries()) {
      const c = [0, 1, 2].map((i) => matrix[i] * x + matrix[4 + i] * y + matrix[8 + i] * z + matrix[12 + i]);
      const outside = c.map((v, i) => v + (r + 0.002) * down[i]);
      const up = down.map((v) => -v);
      if (!records.some((record) => hitsPosedSurface(record, outside, up, contactWitnessDistance))) {
        miss({ name, tread: k, mode: 'rolling', point: c, direction: down, gap: null,
          message: `Rolling radius does not meet the drawn tread of ${name} tread ${k}` });
        continue;
      }
      const origin = c.map((v, i) => v + (r - 0.002) * down[i]);
      const group = rails.find((receivers) => receivers.some((rail) => rail.physics === world &&
        rail.body.colliders.some((collider) => {
          const hit = world.raycastCollider(collider, origin, down, { maxDistance: contactWitnessDistance, solid: false });
          return hit && contactWitnessFacesSource(hit.normal, down) && hitsPosedSurface(rail, origin, down, contactWitnessDistance);
        })));
      if (!group) {
        const point = c.map((v, i) => v + r * down[i]);
        const gap = gapAlong(point, down, (start, d) => rails.some((receivers) => receivers.some((rail) => rail.physics === world &&
          rail.body.colliders.some((collider) => {
            const hit = world.raycastCollider(collider, start, down, { maxDistance: d, solid: false });
            return hit && contactWitnessFacesSource(hit.normal, down);
          }))));
        miss({ name, tread: k, mode: 'rolling', target: { surface }, point, direction: down, gap,
          message: `Missing rolling contact on ${surface} at ${name} tread ${k} (${formatGap(gap)})` });
        continue;
      }
      connect(group, records);
    }
  }
  for (const { records, name } of dynamic) {
    const [record] = records;
    const gravity = record.physics.gravity;
    const length = Math.hypot(...gravity);
    const down = length > 0 ? gravity.map(v => v / length) : [0, 0, 0];
    const collider = record.body.colliders[0];
    for (const contact of record.physics.contactPairsWith(collider)) {
      const receivers = visibleGroups.get(contact.body);
      if (!receivers || receivers === records) throw Error('Unverified solver contact for ' + name);
      const receiver = receivers.find(r => r.body === contact.body);
      let onSurface = false;
      let bears = false;
      for (const { normal, points } of record.physics.contactPair(collider, contact, contactWitnessDistance)) {
        const reverse = normal.map(v => -v);
        for (const { pointA, pointB } of points) {
          if (!hitsDrawnSolverContact(record, records, pointA, reverse, contactWitnessDistance) ||
            !hitsDrawnSolverContact(receiver, receivers, pointB, normal, contactWitnessDistance)) continue;
          onSurface = true;
          bears ||= contactWitnessFacesSource(reverse, down);
        }
      }
      // A strike can end before this frame, so a query at the committed pose can find no manifold. Require the same
      // authored faces to witness that solver event. Earlier contact never supplies present support.
      if (!onSurface && !record.witnessedContact?.(record, records, receiver, receivers, contact))
        throw Error('Solver contact does not meet the drawn surfaces of ' + name + ' against ' + bodies.get(contact.body).name +
          ' at rigid step ' + record.physics.stepCount);
      if (bears) connect(receivers, records);
    }
  }
  if (audit) return { surfaces, misses };
  if (misses.length) throw missesError(misses);
  // Reachability starts at the actual world reference; two floating objects cannot certify one another.
  const reached = new Set(fixed);
  for (const support of reached) for (const dependent of supportedBy.get(support) ?? []) reached.add(dependent);
  if (!fixed.size || [...obligations, ...rolling].some(({ records }) => !reached.has(records)))
    throw Error('An assembly has no verified contact path to its world anchor');
  for (const { records, name } of dynamic) {
    const [{ body, physics }] = records;
    if (!reached.has(records) && (body.sleeping || !(body.gravityScale > 0) ||
      !(Math.hypot(...physics.gravity) > 0) || !body.linearVelocity.every(Number.isFinite)))
      throw Error('A dynamic body has neither active flight nor verified support: ' + name);
  }
  verifyPosedOverlap(bodies);
  return { surfaces, misses };
}
