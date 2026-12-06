import {
  closestSurfacePoint,
  hitsDrawnSolverContact,
  hitsPosedSurface,
  surfacesWithin,
  verifyPosedOverlap,
  witnessTouchesFacingSurface,
} from './posed-overlap.js';
import { embedOf } from './embed-media.js';
import {
  contactDirection,
  contactWitnessBack,
  contactWitnessDistance,
  contactWitnessFacesSource,
  contactWitnessOrigin,
  localContactDirection,
} from './contact-witness.js';
import { GROUND_EMBED_MAX, groundClaim } from './ground-claim.js';
import { engineRegistry, isEngineRecord } from '@margoengine/math/registry';
import { composeMatrix, invertMatrix, multiplyMatrices } from '@margoengine/math/mat4';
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
  const exact = [],
    members = [];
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
  let lo = 0,
    hi = 2 * AUDIT_REACH;
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) / 2;
    if (hitWithin(start, mid)) hi = mid;
    else lo = mid;
  }
  return hi - AUDIT_REACH;
}
const formatGap = (gap) => (gap === null ? 'no receiver within 1 m' : `gap ${gap.toFixed(4)} m`);
/**
 * A terrain miss's reason: the gap, or, where the drawn ground under the point is steeper than the 60 degrees a downward
 * witness can prove contact on (its normal must face the cast within 60 degrees), that slope.
 */
function groundGap(terrain, point, gap) {
  const slope = terrain.slopeAt?.(point[0], point[2]);
  return slope > 60
    ? `the ground there is ${slope.toFixed(1)} degrees steep, past the 60 degrees a contact can be proven on; put the sample on gentler ground` +
        (gap === null ? '' : ` (gap ${gap.toFixed(4)} m)`)
    : formatGap(gap);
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
  const more =
    misses.length > 20
      ? `; and ${misses.length - 20} more. By node: ` +
        families
          .slice(0, 60)
          .map(([family, count]) => `${count} ${family}`)
          .join(', ') +
        (families.length > 60 ? `, and ${families.length - 60} more families` : '')
      : '';
  return Object.assign(
    Error(
      `${misses.length} contact${misses.length === 1 ? '' : 's'} missed on this frame: ` +
        misses
          .slice(0, 20)
          .map((m) => m.message)
          .join('; ') +
        more,
    ),
    { misses },
  );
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
 * targets it (`terrain`, the contact terrain's name), and of every part whose contact intent bears on it (embedded, or
 * supported on the terrain) its ground line (groundLine), within `merge` of each other kept once, as a corridor band
 * region (`@margoengine/terrain/corridor`: discs of `radius`), so a streamed terrain keeps its source grid's ground
 * there at every distance. Read before `bindTerrainContacts`: with a terrain bound its contacts resolve and are not listed.
 */
export function terrainContactRegion(engine, { radius = 2, merge = 0.25, terrain = 'terrain' } = {}) {
  if (!(radius > 0 && Number.isFinite(radius)) || !(merge > 0 && Number.isFinite(merge)))
    throw new RangeError('A terrain contact region needs a radius and a merge distance above 0');
  const points = new Map();
  for (const m of checkSceneContacts(engine, undefined, true).misses) {
    if (!(m.target === terrain || m.target?.model === terrain)) continue;
    for (const p of m.ground ?? (m.point ? [m.point] : [])) {
      const key = Math.round(p[0] / merge) + ',' + Math.round(p[2] / merge);
      if (!points.has(key)) points.set(key, [p[0], p[2]]);
    }
  }
  return { points: [...points.values()], radius };
}

const CONTACT_MODES = ['fixed', 'supported', 'attached', 'embedded', 'rolling'];
/** The one mesh node of a code-built model (a materials `createMesh` mesh): its document, node index and parts. */
function meshNodeOf(model, what) {
  const doc = model?.asset?.doc;
  const indices = (doc?.nodes ?? []).flatMap((node, i) => (node?.mesh === undefined ? [] : [i]));
  if (!model?.primitives?.length || indices.length !== 1)
    throw new TypeError(
      `Invalid ${what}; pass a mesh with one mesh node, such as a @margoengine/materials createMesh mesh`,
    );
  const node = indices[0];
  const parts = model.primitives
    .filter((p) => p.nodeIndex === node)
    .map((part) => ({
      part,
      primitive: doc.meshes[doc.nodes[node].mesh].primitives.indexOf(part.definition),
      vertex: (local) => part.part?.vertexMap?.[local] ?? local,
    }));
  return { doc, node, parts };
}
/** Up to `count` of `points` ({ at: [x, y, z] }) spread over their extent: farthest-point sampling, duplicates folded. */
function spread(points, count) {
  const receiver = (p) => JSON.stringify(p.target ?? null);
  const unique = [...new Map(points.map((p) => [p.at.map((v) => v.toFixed(6)).join(',') + receiver(p), p])).values()];
  if (unique.length <= count) return unique;
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const centre = [0, 1, 2].map((a) => unique.reduce((s, p) => s + p.at[a], 0) / unique.length);
  // Each receiver's point farthest from the centre first: a part keeps a witness on every receiver it meets, even past
  // `count`, so the support graph holds each one. A spread over all points kept the walls' 8 corners on the roof and
  // trim of a kit car body and dropped the underframe, its one path to the world anchor (KB-CONTACT-ANCHORNAME1).
  const firsts = new Map();
  for (const p of unique) {
    const best = firsts.get(receiver(p));
    if (!best || d2(p.at, centre) > d2(best.at, centre)) firsts.set(receiver(p), p);
  }
  const chosen = [],
    gap = unique.map(() => Infinity);
  const take = (next) => {
    chosen.push(next);
    unique.forEach((p, i) => (gap[i] = Math.min(gap[i], d2(p.at, next.at))));
  };
  for (const p of firsts.values()) take(p);
  while (chosen.length < count) {
    let far = 0;
    gap.forEach((g, i) => g > gap[far] && (far = i));
    if (!(gap[far] > 0)) break;
    take(unique[far]);
  }
  return chosen;
}
/** A contact target: 'terrain', a tagged mesh (its contact name and mesh node), or a glTF target ({ model, name }). */
function targetOf(on) {
  if (on === 'terrain') return { model: 'terrain' };
  const named = on?.asset?.doc?.extras?.margo?.contactModel;
  if (typeof named === 'string') return { model: named, node: meshNodeOf(on, 'contact receiver').node };
  if (on && typeof on === 'object' && typeof on.surface === 'string' && on.surface.trim()) return { ...on };
  if (on && typeof on === 'object' && typeof on.model === 'string' && on.model.trim()) return { ...on };
  throw new TypeError(
    "Invalid contact receiver; pass 'terrain', a mesh tagged with tagMeshContact, { surface } or { model, name }",
  );
}

/**
 * Tags a mesh built in code (a @margoengine/materials `createMesh` mesh, or any gltf/pbr model with one mesh node) with
 * contact intent, the same model a glTF `margo:contact` tag declares (packages/blender/FORMAT.md, Contact intent):
 * `fixed` (the scene's one world anchor), `supported` or `attached` on a receiver (`on`: a tagged mesh, 'terrain',
 * `{ surface }` or `{ model, name }`), `embedded` in the contact terrain, or `rolling` on a surface class (`rollsOn`).
 * The frame check derives the contact points from the drawn geometry, its pose and its receiver the first time it
 * meets the mesh (deriveSceneContacts derives them again after a placement); `points` gives them instead, as
 * `margo:contactPoints` does. `surface` names the surface class the mesh is. Tag before binding with
 * `bindGLTFCollisionSurfaces(mesh, world)`.
 * @returns the mesh.
 */
export function tagMeshContact(
  mesh,
  { name, mode, on, points, count = 8, surface, rollsOn, treads, axle = [1, 0, 0] } = {},
) {
  const { doc, node, parts } = meshNodeOf(mesh, 'contact mesh');
  if (typeof name !== 'string' || !name.trim() || name === 'terrain')
    throw new TypeError("Invalid contact name; pass a name other than 'terrain', unique in the scene");
  if (!CONTACT_MODES.includes(mode))
    throw new TypeError(`Invalid contact mode; pass one of ${CONTACT_MODES.join(', ')}`);
  if (!Number.isInteger(count) || count < 1 || count > 4096)
    throw new RangeError('A contact point count must be 1 to 4096');
  const bindings = engineRegistry(Symbol.for('margoengine.model-collision-surfaces.v2'));
  if (parts.some(({ part }) => bindings.get(part)))
    throw new TypeError('Tag a contact mesh before binding its collision surfaces');
  if (surface !== undefined && (typeof surface !== 'string' || !surface.trim()))
    throw new TypeError('Invalid surface class; pass a name such as rail');
  let contact;
  if (mode === 'fixed') contact = { mode };
  else if (mode === 'rolling') {
    if (typeof rollsOn !== 'string' || !rollsOn.trim())
      throw new TypeError('A rolling contact needs rollsOn, the surface class it rolls on');
    if (
      !Array.isArray(treads) ||
      !treads.length ||
      treads.some((t) => !Array.isArray(t) || t.length !== 4 || !t.every(Number.isFinite) || !(t[3] > 0))
    )
      throw new TypeError('A rolling contact needs treads: [x, y, z, radius] mesh-local circles');
    const model = on === undefined ? undefined : targetOf(on).model;
    contact = {
      mode,
      surface: rollsOn,
      ...(model === undefined ? {} : { model }),
      treads: treads.map((t) => [...t]),
      axle: [...axle],
    };
  } else {
    const target =
      Array.isArray(on) && mode !== 'embedded' ? on.map(targetOf) : targetOf(mode === 'embedded' ? 'terrain' : on);
    if (mode === 'embedded' && on !== undefined && on !== 'terrain')
      throw new TypeError('An embedded contact is rooted in the terrain; leave on unset');
    if ([target].flat().some((t) => t.model === name)) throw new TypeError('A contact mesh cannot rest on itself');
    let found;
    if (points !== undefined) {
      if (!Array.isArray(points) || !points.length || points.length % 6 || !points.every(Number.isFinite))
        throw new TypeError('Invalid contact points; pass mesh-local positions and unit directions, six numbers each');
      found = [];
      for (let k = 0; k < points.length; k += 6) {
        const direction = points.slice(k + 3, k + 6);
        if (Math.abs(Math.hypot(...direction) - 1) > 1e-5)
          throw new TypeError('Invalid contact points; directions must be unit vectors');
        let hit;
        for (const p of parts) {
          const v = p.part.vertices;
          for (let i = 0; i < v.length && !hit; i += 20)
            if (
              Math.abs(v[i] - points[k]) <= 1e-6 &&
              Math.abs(v[i + 1] - points[k + 1]) <= 1e-6 &&
              Math.abs(v[i + 2] - points[k + 2]) <= 1e-6
            )
              hit = { primitive: p.primitive, vertex: p.vertex(i / 20) };
          if (hit) break;
        }
        if (!hit) throw new TypeError(`Contact point ${k / 6} is not a vertex of ${name}`);
        found.push({ ...hit, direction });
      }
      if (Array.isArray(target)) throw new TypeError('Explicit contact points name one receiver');
      contact = {
        mode,
        samples: found.map(({ primitive, vertex, direction }) => ({
          primitive,
          vertex,
          target: { ...target },
          direction: direction.map((x) => x + 0),
        })),
      };
    } else contact = { mode, target, ...(count === 8 ? {} : { count }) };
  }
  const nodeDoc = doc.nodes[node];
  nodeDoc.extensions = {
    ...nodeDoc.extensions,
    KHR_physics_rigid_bodies: { collider: { geometry: { mesh: nodeDoc.mesh } } },
  };
  const own = nodeDoc.extras?.margo ?? {};
  nodeDoc.extras = { ...nodeDoc.extras, margo: { ...own, contact, ...(surface === undefined ? {} : { surface }) } };
  const margo = { ...doc.extras?.margo, contactModel: name };
  if (mode === 'fixed') margo.worldAnchor = node;
  else if (margo.worldAnchor === node) delete margo.worldAnchor;
  doc.extras = { ...doc.extras, margo };
  return mesh;
}

// Points derived from intent, per bound surface (its first record), with the generation of its engine they were derived in.
const derivedSamples = new WeakMap(),
  generations = new WeakMap(),
  // A moving part's surface-to-surface sweep verdict (sweepTravel), per bound surface, with its engine's generation.
  travelVerdicts = new WeakMap();
/**
 * Drops the contact points derived from intent for `engine`'s meshes, so the next frame check derives them again at the
 * current pose and terrain: call it after placing or moving an object, changing its receiver or rebuilding the ground.
 */
export function deriveSceneContacts(engine) {
  generations.set(engine, (generations.get(engine) ?? 0) + 1);
}
/**
 * Seats a placed model onto what its supported parts bear on, along gravity, before their points are sampled
 * (packages/blender/FORMAT.md, What the engine derives): the gap along gravity from each candidate vertex of each of
 * its `supported` parts with intent (its contact face set, else all) to its receivers outside the model (drawn faces no
 * steeper than 60 degrees, facing the vertex) or to the drawn terrain, searched `maxDistance` (default 0.5 m) above and
 * below the vertex; the model's root moves along gravity by the smallest, so the first vertex to meet its receiver rests
 * on it, as scatter's grounding sets a root on its ground. Then deriveSceneContacts. Returns the travel along gravity,
 * m (negative lifts it). Moving parts and parts on receivers in the same model are left to their own intent.
 * @throws Error naming the model when no supported part meets a receiver within `maxDistance`.
 */
export function seatSceneContacts(model, { maxDistance = 0.5 } = {}) {
  if (!(maxDistance > 0 && Number.isFinite(maxDistance))) throw new RangeError('Seating needs a maxDistance above 0 m');
  const engine = model?.engine; // a PBRModel keeps its engine (protected in its type)
  if (!engine || !model.root?.setPosition)
    throw new TypeError('seatSceneContacts needs a loaded model with its engine');
  const { obligations, scene } = checkSceneContacts(engine, undefined, true, true);
  const { terrain } = scene;
  let best = Infinity,
    down = null;
  for (const obligation of obligations) {
    const { records, intent, target } = obligation;
    if (obligation.model !== model || intent.mode !== 'supported' || intent.travel) continue;
    const g = records[0].physics.gravity,
      glen = Math.hypot(...g);
    down = glen > 0 ? g.map((v) => v / glen) : [0, -1, 0];
    const onTerrain = !Array.isArray(target) && target?.model === (terrain?.name ?? 'terrain');
    if (onTerrain && !terrain) continue;
    const receivers = onTerrain ? [] : receiversOf(obligation, scene);
    if (typeof receivers === 'string') continue;
    // Receivers in the same model move with it; only those outside it set the seat.
    const drawn = receivers.flatMap(({ target: t, records: rs }) =>
      t.model !== undefined && scene.names.get(t.model) !== model ? rs : [],
    );
    for (const r of records)
      for (let v = 0; v < r.positions.length / 3; v++) {
        if (r.contactFaces && !r.contactFaces[v]) continue;
        const p = [r.positions[3 * v], r.positions[3 * v + 1], r.positions[3 * v + 2]],
          origin = p.map((x, k) => x - maxDistance * down[k]);
        if (onTerrain) {
          // The smallest cast that meets the drawn ground (on ground no steeper than 60 degrees), by bisection.
          if (!terrain.witness(origin, down, 2 * maxDistance) || terrain.slopeAt?.(p[0], p[2]) > 60) continue;
          let lo = 0,
            hi = 2 * maxDistance;
          while (hi - lo > 1e-5) {
            const mid = (lo + hi) / 2;
            if (terrain.witness(origin, down, mid)) hi = mid;
            else lo = mid;
          }
          best = Math.min(best, hi - maxDistance);
          continue;
        }
        for (const rr of drawn)
          for (const c of rr.body.colliders) {
            const hit = r.physics.raycastCollider(c, origin, down, { maxDistance: 2 * maxDistance, solid: false });
            if (
              hit &&
              contactWitnessFacesSource(hit.normal, down) &&
              -dot3(hit.normal, down) >= STEEPEST &&
              hitsPosedSurface(rr, origin, down, 2 * maxDistance)
            )
              best = Math.min(best, hit.distance - maxDistance);
          }
      }
  }
  if (!(best < Infinity))
    throw Error(
      `No supported part of ${model.root.name || 'the model'} meets its receiver within ${maxDistance} m along gravity`,
    );
  // Along gravity in the root's parent frame.
  const travel = down.map((x) => x * best),
    parentId = engine.store.parents?.[model.root.id] ?? -1,
    parent = parentId >= 0 ? model.root.scene?.meshes.get(parentId)?.matrix : undefined,
    inverse = parent ? invertMatrix(parent) : undefined;
  if (parent && !inverse) throw Error('Seating: the parent transform of the root is singular');
  const local = inverse
    ? [0, 1, 2].map((i) => inverse[i] * travel[0] + inverse[4 + i] * travel[1] + inverse[8 + i] * travel[2])
    : travel;
  const { x, y, z } = model.root.position;
  model.root.setPosition([x + local[0], y + local[1], z + local[2]]);
  deriveSceneContacts(engine);
  return best;
}
/** Seating windows (packages/blender/FORMAT.md): each derived point lies 2 mm inside its check's window. */
const SEAT = 0.001,
  EMBED_SEAT = 0.002,
  STEEPEST = 0.5; // cos 60 degrees
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/**
 * The direction of the witness cast from world point `p` to the drawn surface of `record`, or undefined: toward the
 * surface's closest point (Ericson 2004, 5.1.5) when that lies in the contact band (2 mm into it to 3 mm off it) and the
 * cast, the one the frame check makes, meets a drawn face turned toward it (witnessTouchesFacingSurface). The cast
 * follows the closest point, not one face's normal, so a vertex beside a convex edge or corner of a faceted curve (a
 * label on a bottle, a collar on a chimney, a cushion edge on a frame's edge) holds as well as one over a face's middle.
 */
function castToSurface(p, record) {
  const near = closestSurfacePoint(record, p, contactWitnessDistance - contactWitnessBack);
  if (!near) return undefined;
  const I = record.indices,
    Q = record.positions,
    f = 3 * near.faceIndex;
  const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((j) => Q[3 * I[f + k] + j]));
  const u = b.map((x, k) => x - a[k]),
    w = c.map((x, k) => x - a[k]);
  const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]],
    area = Math.hypot(...n);
  if (!(area > 0)) return undefined;
  const toward = [0, 1, 2].map((k) => near.point[k] - p[k]),
    d = Math.hypot(...toward);
  // Inside the receiver the cast runs on inward, away from the closest point, and no deeper than the band allows.
  const outside = dot3(toward, n) <= 0;
  if (!outside && d > contactWitnessBack) return undefined;
  const dir = d > 1e-9 ? toward.map((x) => (outside ? x : -x) / d) : n.map((x) => -x / area);
  return witnessTouchesFacingSurface(
    record,
    p.map((x, k) => x - contactWitnessBack * dir[k]),
    dir,
    contactWitnessDistance,
  )
    ? dir
    : undefined;
}
/** The vertices of `points` (world xyz triples, by vertex) in contact with `record`'s drawn surface (castToSurface), each with the contact's outward direction: [[vertex, outward], ...]. */
function onFaces(points, record) {
  const out = [];
  for (let i = 0; i < points.length; i += 3) {
    const dir = castToSurface([points[i], points[i + 1], points[i + 2]], record);
    if (dir) out.push([i / 3, dir.map((x) => -x)]);
  }
  return out;
}
/** The drawn receivers an intent names: [{ target, records }], one per receiving instance; or a reason it names none. */
function receiversOf({ model, target: named, records: own }, scene) {
  if (Array.isArray(named)) {
    const all = [];
    for (const one of named) {
      const found = receiversOf({ model, target: one, records: own }, scene);
      if (typeof found === 'string') return found;
      all.push(...found);
    }
    return all.length ? all : 'it names no receiver';
  }
  const { models, names, keys } = scene,
    target = named ?? {};
  if (typeof target.surface === 'string') {
    const owners = target.model === undefined ? [...models.keys()] : [names.get(target.model)].filter(Boolean);
    const found = [];
    for (const owner of owners)
      for (const [node, entry] of models.get(owner) ?? [])
        if (owner.asset.doc.nodes[node]?.extras?.margo?.surface === target.surface)
          // A part offering the class it is attached to (a body panel on any `rail_mount`) is not its own receiver.
          for (const [instance, records] of entry.groups.entries())
            if (records !== own)
              found.push({
                target: {
                  ...(owner === model ? {} : { model: keys.get(owner) }),
                  node,
                  ...(entry.instanced ? { instance } : {}),
                },
                records,
              });
    return found.length ? found : `no drawn ${target.surface} surface${target.model ? ' in ' + target.model : ''}`;
  }
  const other = target.model === undefined ? model : names.get(target.model);
  const receiver = receiverOf(models.get(other), other, target);
  if (!receiver) return `its receiver ${JSON.stringify(target)} is not drawn`;
  if (!receiver.instanced)
    return target.instance === undefined || target.instance === 0
      ? [{ target, records: receiver.groups[0] }]
      : `its receiver has no instance ${target.instance}`;
  const rows = target.instance === undefined ? [...receiver.groups.keys()] : [target.instance];
  return rows
    .filter((i) => receiver.groups[i])
    .map((instance) => ({ target: { ...target, instance }, records: receiver.groups[instance] }));
}
/**
 * The candidates of a moving part (`intent.travel`: a `slide` in metres or `hinge` in radians about one local axis, from
 * `min` to `max` about the rest pose; FORMAT.md, Contact intent) that hold their contact at every step of the travel:
 * both ends and evenly between, no step longer than 1 cm or 1 degree. The part's world pose at travel value v is
 * parent * authored local * joint(v), whatever pose it is drawn at now; each candidate is moved there and must still
 * meet its receiver (the guide, `travel.guide`, when named): supported, a cast along its turned direction within the
 * seating window on a face no steeper than 60 degrees; attached, a point on a face of the guide. A string is the reason.
 */
function sweepTravel({ model, records, intent, mesh, node, instanced }, scene, candidates, receivers, down) {
  const { type, axis, min, max, guide } = intent.travel,
    mode = intent.mode;
  if (instanced) return 'a moving part must not be instanced';
  if (
    !(type === 'slide' || type === 'hinge') ||
    ![0, 1, 2].includes(axis) ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    !(min <= max)
  )
    return 'its travel is not a slide or hinge with an axis 0 to 2 and a range';
  if (mode !== 'supported' && mode !== 'attached') return `a ${mode} part cannot travel`;
  const guides = guide === undefined ? receivers : receiversOf({ model, target: { name: guide } }, scene);
  if (typeof guides === 'string') return `its travel guide ${guide}: ${guides}`;
  const { engine } = scene,
    parentId = engine.store.parents?.[mesh.id] ?? -1;
  const parent =
    parentId < 0 ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : engine.scene.meshes.get(parentId)?.matrix;
  if (!parent) return 'its parent pose is not drawn, so its rest pose is unknown';
  const authored = model.asset.doc.nodes[node];
  const local =
    authored.matrix ??
    composeMatrix(
      authored.translation ?? [0, 0, 0],
      authored.rotation ?? [0, 0, 0, 1],
      authored.scale ?? [1, 1, 1],
      new Float64Array(16),
    );
  const rest = multiplyMatrices(parent, local),
    now = invertMatrix(records[0].matrix);
  if (!now) return 'its pose is singular';
  const steps = Math.max(1, Math.ceil((max - min) / (type === 'slide' ? 0.01 : Math.PI / 180)));
  const poses = [];
  for (let k = 0; k <= steps; k++) {
    const v = min + ((max - min) * k) / steps,
      joint = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    if (type === 'slide') joint[12 + axis] = v;
    else {
      // A right-handed turn by v about the local axis (column-major).
      const a = (axis + 1) % 3,
        b = (axis + 2) % 3,
        c = Math.cos(v),
        sn = Math.sin(v);
      joint[5 * a] = c;
      joint[4 * a + b] = sn;
      joint[4 * b + a] = -sn;
      joint[5 * b] = c;
    }
    // From the pose drawn now to the pose at travel value v.
    poses.push(multiplyMatrices(multiplyMatrices(rest, joint), now));
  }
  const apply = (m, p, w) => [0, 1, 2].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + w * m[12 + i]);
  const holds = (c, m) => {
    const q = apply(m, c.at, 1);
    if (mode === 'attached') return guides.some(({ records: rs }) => rs.some((rr) => onFaces(q, rr).length));
    const d = apply(m, apply(c.record.matrix, c.direction, 0), 0),
      len = Math.hypot(...d);
    if (!(len > 0)) return false;
    const dir = d.map((x) => x / len),
      origin = q.map((v, k) => v - contactWitnessBack * dir[k]);
    // A point on its guide's edge, where the exact cast rounds to either side of it, holds as at the frame check: its
    // witness segment passes a facing face within the float32 tolerance (witnessTouchesFacingSurface, KB-CONTACT-EDGE1).
    const edge = (rs) => rs.some((rr) => witnessTouchesFacingSurface(rr, origin, dir, contactWitnessDistance));
    return guides.some(
      ({ records: rs }) =>
        edge(rs) ||
        rs.some((rr) =>
          rr.body.colliders.some((col) => {
            const hit = c.record.physics.raycastCollider(col, origin, dir, {
              maxDistance: contactWitnessDistance,
              solid: false,
            });
            return (
              hit &&
              contactWitnessFacesSource(hit.normal, dir) &&
              -dot3(hit.normal, down) >= STEEPEST &&
              hitsPosedSurface(rr, origin, dir, contactWitnessDistance)
            );
          }),
        ),
    );
  };
  const kept = candidates.filter((c) => poses.every((m) => holds(c, m)));
  if (kept.length) return kept;
  // A slide or turn carries different sections of the part through its guide (a coupling pin through its link, a
  // valve rod through its gland), so no one point need stay on it. The rule is then surface to surface: at every step
  // the part's surface meets a guide's within the contact band, triangle to triangle (surfacesWithin). The sweep's
  // verdict holds for the engine's generation; the points are those that hold at the pose drawn, derived again whenever
  // it moves (`posed`), and where no vertex of the part lies on the guide there, the guide that meets its surface is the
  // witness (`bearing`).
  const band = contactWitnessDistance;
  const meets = (m, rs) => records.some((r) => rs.some((rr) => surfacesWithin(r, rr, m, band)));
  const generation = generations.get(engine) ?? 0,
    verdict = travelVerdicts.get(records[0]);
  if (verdict?.generation !== generation) {
    let reason = null;
    for (let k = 0; k <= steps && !reason; k++)
      if (!guides.some(({ records: rs }) => meets(poses[k], rs)))
        reason = `its surface leaves its guide at ${type} ${+(min + ((max - min) * k) / steps).toFixed(4)} of ${min} to ${max}`;
    travelVerdicts.set(records[0], { generation, reason });
    if (reason) return reason;
  } else if (verdict.reason) return verdict.reason;
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const bearing = guides.find(({ records: rs }) => meets(identity, rs))?.records;
  if (!bearing) return 'its surface does not meet its guide at the pose drawn';
  return Object.assign([...candidates], { posed: true, bearing });
}
/**
 * A part's ground line before any terrain is drawn: its candidate vertices (the contact face set, else all), world xyz,
 * that stand within the embedding band (0.5 m) of its lowest along gravity: where an embedded or terrain-supported part
 * will meet the ground, for terrainContactRegion. Instance rows each give their own.
 */
function groundLine({ records }) {
  const g = records[0].physics.gravity,
    glen = Math.hypot(...g),
    down = glen > 0 ? g.map((v) => v / glen) : [0, -1, 0];
  let deepest = -Infinity;
  const each = (visit) => {
    for (const r of records)
      for (let v = 0; v < r.positions.length / 3; v++)
        if (!r.contactFaces || r.contactFaces[v])
          visit([r.positions[3 * v], r.positions[3 * v + 1], r.positions[3 * v + 2]]);
  };
  each((p) => (deepest = Math.max(deepest, dot3(p, down))));
  const out = [];
  each((p) => dot3(p, down) >= deepest - GROUND_EMBED_MAX && out.push(p));
  return out;
}
/**
 * The contact points of an intent without points, from the drawn geometry, its pose and its receiver (packages/blender/
 * FORMAT.md, Contact intent): supported, the vertices whose cast along gravity meets the receiver in the contact band the
 * frame check certifies (2 mm into it to 3 mm off it, contact-witness.js) on a face
 * no steeper than 60 degrees, or else whose cast toward the receiver's closest point (castToSurface) is within 60 degrees
 * of gravity; attached, the vertices in contact with the receiver's surface in that band (castToSurface); embedded, the vertices at
 * which the drawn terrain stands 2 to 498 mm above. At most `intent.count` (default 8), spread by farthest-point
 * sampling. A string is the reason none was found.
 */
function deriveSamples(obligation, scene) {
  const { records, intent } = obligation,
    { terrain } = scene,
    mode = intent.mode;
  const count = intent.count ?? 8;
  if (!Number.isInteger(count) || count < 1 || count > 4096) return 'its point count is not 1 to 4096';
  const aim = obligation.target;
  const onTerrain =
    mode === 'embedded' ||
    (terrain && !Array.isArray(aim) && aim?.model === terrain.name) ||
    (!terrain && aim?.model === 'terrain');
  if (onTerrain && !terrain) return 'the scene has no contact terrain';
  if (mode === 'embedded' && aim?.model !== terrain.name) return 'an embedded contact must target the terrain';
  const receivers = onTerrain ? [] : receiversOf(obligation, scene);
  if (typeof receivers === 'string') return receivers;
  const g = records[0].physics.gravity,
    glen = Math.hypot(...g);
  const down = glen > 0 ? g.map((v) => v / glen) : [0, -1, 0];
  const candidates = [];
  for (const r of records) {
    const P = r.positions,
      faces = r.contactFaces,
      add = (local, direction, target) => {
        // Only the contact face set bears, when the asset declares one (margo:contactFaces, _MARGO_CONTACT).
        if (faces && !faces[local]) return;
        const local3 = mode === 'embedded' ? direction : localContactDirection(r.matrix, direction);
        if (local3)
          candidates.push({
            record: r,
            at: [P[3 * local], P[3 * local + 1], P[3 * local + 2]],
            primitive: r.primitive,
            vertex: r.vertexOf ? r.vertexOf(local) : local,
            direction: local3,
            target,
          });
      };
    if (mode === 'attached') {
      for (const { target, records: rs } of receivers)
        for (const rr of rs)
          for (const [local, normal] of onFaces(P, rr))
            add(
              local,
              normal.map((x) => -x),
              target,
            );
      continue;
    }
    for (let local = 0; local < P.length / 3; local++) {
      if (faces && !faces[local]) continue;
      const p = [P[3 * local], P[3 * local + 1], P[3 * local + 2]];
      if (mode === 'embedded') {
        if (
          terrain.witness(
            [p[0], p[1] + GROUND_EMBED_MAX - EMBED_SEAT, p[2]],
            [0, -1, 0],
            GROUND_EMBED_MAX - 2 * EMBED_SEAT,
          )
        )
          add(local, [0, -1, 0], { model: terrain.name });
        continue;
      }
      const origin = p.map((v, k) => v - (onTerrain ? SEAT : contactWitnessBack) * down[k]);
      if (onTerrain) {
        if (terrain.witness(origin, down, 2 * SEAT) && !(terrain.slopeAt?.(p[0], p[2]) > 60))
          add(local, down, { model: terrain.name });
        continue;
      }
      const target = receivers.find(({ records: rs }) =>
        rs.some((rr) =>
          rr.body.colliders.some((c) => {
            const hit = r.physics.raycastCollider(c, origin, down, {
              maxDistance: contactWitnessDistance,
              solid: false,
            });
            return (
              hit &&
              contactWitnessFacesSource(hit.normal, down) &&
              -dot3(hit.normal, down) >= STEEPEST &&
              hitsPosedSurface(rr, origin, down, contactWitnessDistance)
            );
          }),
        ),
      )?.target;
      if (target) {
        add(local, down, target);
        continue;
      }
      // A vertex beside the edge of the face it bears on (a cushion's edge on a frame's edge, a case on a rack tube) is
      // missed by the cast along gravity; it bears there when the cast toward its closest point is within 60 degrees of
      // gravity.
      for (const { target: to, records: rs } of receivers) {
        const dir = rs.map((rr) => castToSurface(p, rr)).find((d) => d && dot3(d, down) >= STEEPEST);
        if (dir) {
          add(local, dir, to);
          break;
        }
      }
    }
  }
  const swept = intent.travel ? sweepTravel(obligation, scene, candidates, receivers, down) : candidates;
  if (typeof swept === 'string') return swept;
  const found = spread(swept, count);
  // A slider whose surface meets its guide here with no vertex on it (mid-travel over a short bearing): the guide is
  // the witness.
  if (!found.length && swept.posed) return Object.assign([], { posed: true, bearing: swept.bearing });
  if (!found.length && candidates.length)
    return `no point holds its contact over the whole ${intent.travel.type} travel ${intent.travel.min} to ${intent.travel.max}`;
  if (!found.length)
    return mode === 'attached'
      ? 'no vertex lies on a face of its receiver within the contact band (2 mm into it to 3 mm off it)'
      : mode === 'embedded'
        ? 'the drawn terrain stands 2 to 498 mm above none of its vertices'
        : 'no vertex rests on its receiver within the contact band (2 mm into it to 3 mm above) on ground no steeper than 60 degrees';
  const samples = found.map(({ primitive, vertex, direction, target }) => ({
    primitive,
    vertex,
    target: { ...target },
    direction: direction.map((x) => x + 0),
  }));
  return swept.posed ? Object.assign(samples, { posed: true, bearing: swept.bearing }) : samples;
}

/** A receiver target's name for a miss message: its node's name, else its surface class, model or node index. */
function receiverLabel({ model }, { names }, target) {
  const owner = target.model === undefined ? model : names.get(target.model);
  const node = target.node === undefined ? undefined : owner?.asset.doc.nodes[target.node]?.name;
  const name = target.name ?? node ?? target.surface ?? target.model ?? `node ${target.node}`;
  return target.instance === undefined ? name : `${name} instance ${target.instance}`;
}

/**
 * For an audit of an intent that found no points: the smallest distance from any of its drawn vertices to a drawn
 * receiver (`{ gap, receiver, why }` in metres, or null for a terrain or unresolved receiver), so a miss says how far
 * the part stands from what it should touch, and `why`: which derivation condition its vertices within 3 mm of a
 * receiver fail (supported: the cast along gravity misses the receiver, meets its underside, meets a face steeper than
 * 60 degrees or a collider face that is not drawn; attached: how many lie on a drawn face of it). At most 4,096 vertices
 * a record are tried, evenly spaced.
 */
function nearestReceiverGap(obligation, scene) {
  const receivers = receiversOf(obligation, scene);
  if (typeof receivers === 'string') return null;
  const band = contactWitnessDistance - contactWitnessBack,
    supported = obligation.intent.mode === 'supported';
  const g = obligation.records[0].physics.gravity,
    glen = Math.hypot(...g),
    down = glen > 0 ? g.map((v) => v / glen) : [0, -1, 0];
  const drawn = receivers.flatMap(({ records: rs }) => rs),
    why = [0, 0, 0, 0, 0];
  let best = null,
    near = 0,
    outside = 0;
  for (const r of obligation.records) {
    const P = r.positions,
      n = P.length / 3,
      step = Math.max(1, Math.ceil(n / 4096));
    for (let v = 0; v < n; v += step) {
      const p = [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
      let close = false;
      for (const { target, records: rs } of receivers)
        for (const rr of rs)
          for (const c of rr.body.colliders) {
            const hit = r.physics.projectPointOnCollider(c, p, { solid: false });
            if (hit && hit.distance <= band) close = true;
            if (hit && (!best || hit.distance < best.gap))
              best = { gap: hit.distance, receiver: receiverLabel(obligation, scene, target) };
          }
      if (!close) continue;
      near++;
      if (r.contactFaces && !r.contactFaces[v]) {
        outside++;
        continue;
      }
      if (!supported) {
        if (drawn.some((rr) => onFaces(p, rr).length)) why[4]++;
        continue;
      }
      // How far the gravity cast of deriveSamples gets over every receiver collider: 0 misses, 1 meets an underside,
      // 2 meets a face steeper than 60 degrees, 3 meets a collider face that is not drawn, 4 holds.
      const origin = p.map((x, k) => x - contactWitnessBack * down[k]);
      let stage = 0;
      for (const rr of drawn)
        for (const c of rr.body.colliders) {
          const hit = r.physics.raycastCollider(c, origin, down, { maxDistance: contactWitnessDistance, solid: false });
          stage = Math.max(
            stage,
            !hit
              ? 0
              : !contactWitnessFacesSource(hit.normal, down)
                ? 1
                : !(-dot3(hit.normal, down) >= STEEPEST)
                  ? 2
                  : !hitsPosedSurface(rr, origin, down, contactWitnessDistance)
                    ? 3
                    : 4,
          );
        }
      why[stage]++;
    }
  }
  const faces = outside ? `${outside} of ${near} vertices within 3 mm of it lie outside its contact face set; ` : '';
  const text = !near
    ? 'no vertex lies within 3 mm of it'
    : outside === near
      ? `all ${near} vertices within 3 mm of it lie outside its contact face set`
      : faces +
        (supported
          ? `of ${near} vertices within 3 mm of it, the cast along gravity misses it for ${why[0]}, meets its underside for ${why[1]}, a face steeper than 60 degrees for ${why[2]} and a collider face that is not drawn for ${why[3]}`
          : `${why[4]} of ${near} vertices within 3 mm of it lie on a drawn face of it`);
  return best && { gap: +best.gap.toFixed(5), receiver: best.receiver, why: text };
}

/**
 * The contact groups of `members` (each `{ records, name }`) that no chain of verified supports joins to a world
 * anchor in `fixed`, by name, each with its nearest attempted path: the longest chain of receivers it does bear on,
 * ending where that chain bears on nothing or loops back on itself, and `closure`, every group its chains reach.
 * `supportedBy` maps a receiver group to the groups that bear on it.
 */
function anchorPaths(fixed, supportedBy, members, nameOf) {
  const reached = new Set(fixed);
  for (const support of reached) for (const dependent of supportedBy.get(support) ?? []) reached.add(dependent);
  const bearsOn = new Map();
  for (const [receiver, dependents] of supportedBy)
    for (const dependent of dependents) {
      if (!bearsOn.has(dependent)) bearsOn.set(dependent, []);
      bearsOn.get(dependent).push(receiver);
    }
  // The longest acyclic chain up from `group`, and the group it loops back to when every way up is a loop.
  const longest = (group, seen) => {
    let best = { chain: [group], loop: null };
    // ponytail: depth-capped search; support chains of a vehicle or a structure are a few links long.
    if (seen.size > 16) return best;
    for (const receiver of bearsOn.get(group) ?? []) {
      const up = seen.has(receiver) ? { chain: [], loop: receiver } : longest(receiver, new Set(seen).add(receiver));
      if (up.chain.length + 1 > best.chain.length || (best.chain.length === 1 && !best.loop))
        best = { chain: [group, ...up.chain], loop: up.loop };
    }
    return best;
  };
  const out = [],
    done = new Set();
  for (const { records, name } of members) {
    if (reached.has(records) || done.has(records)) continue;
    done.add(records);
    const closure = new Set([records]);
    for (const group of closure) for (const receiver of bearsOn.get(group) ?? []) closure.add(receiver);
    const { chain, loop } = longest(records, new Set([records]));
    const path = chain.map(nameOf),
      end = path[path.length - 1];
    out.push({
      name,
      path,
      closure: [...closure].map(nameOf),
      message:
        chain.length === 1 && !loop
          ? `${name} bears on nothing (no contact of it was verified on a receiver)`
          : `${path.join(' -> ')}${loop ? `, which loops back to ${nameOf(loop)}` : `, where ${end} bears on nothing`}`,
    });
  }
  return out;
}

function checkSceneContacts(engine, elapsed, audit, collect = false) {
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
    keys = new Map(),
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
      if (source || groundClaim(mesh))
        throw Error('An attached mesh also has a model mesh source or ground claim: ' + mesh.name);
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
    // The contact terrain's own drawn ground (@margoengine/terrain/contact heightfieldTerrain): the world anchor itself,
    // the very triangles every terrain contact is met against, so it owns its collision surface.
    if (!source && terrain?.draws?.(mesh)) continue;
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
      keys.set(model, key);
    }
    const node = source.primitives[0].nodeIndex;
    const intent = model.asset.doc.nodes[node].extras?.margo?.contact;
    const embed = embedOf(model.asset.doc, node);
    const groups = [];
    const instanced = source.primitives.some((part) => part.instances);
    const nameAt = (index) => (instanced ? `${mesh.name} instance ${index}` : mesh.name);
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
        // `part`: the node instance's primitive records, one rigid part split by material (KB-KIT-OVERLAP1).
        bodies.set(record.body, { record, name: nameAt(index), embed, part: groups[index] });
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
      if (records.some((r) => r.simulated || r.changed()))
        throw Error('A declared fixed structure moved or is dynamic: ' + mesh.name);
      fixed.add(records);
    } else if (intent?.mode === 'dynamic') {
      const [records] = groups;
      if (
        instanced ||
        records.length !== 1 ||
        intent.samples !== undefined ||
        !records[0].simulated ||
        !records[0].body.ccdEveryStep
      )
        throw Error('Expected a committed swept dynamic body for ' + mesh.name);
      const { fixedTimestep, stepCount } = records[0].physics;
      // The time-zero pose has no elapsed interval. The binding still checks the authored collider and rendered pose.
      // Later frames must prove every expected step, including steps between capture times and during pre-roll.
      const expected = elapsed === undefined ? null : Math.floor(elapsed / fixedTimestep + 1e-6);
      if (expected === null ? stepCount === 0 : stepCount !== expected)
        throw Error(
          `Missing committed sweep coverage at ${mesh.name}: got ${stepCount} steps, expected ${expected ?? 'at least 1'}`,
        );
      dynamic.push({ records, name: mesh.name });
    } else if (
      ['supported', 'attached', 'embedded'].includes(intent?.mode) &&
      intent.samples === undefined &&
      intent.instances === undefined
    ) {
      // Intent without points (packages/blender/FORMAT.md, Contact intent): the points are derived below.
      if (
        intent.rowTargets !== undefined &&
        (!instanced || !Array.isArray(intent.rowTargets) || intent.rowTargets.length !== groups.length)
      )
        throw Error('Expected one contact receiver per instance row of ' + mesh.name);
      for (const [index, records] of groups.entries())
        obligations.push({
          model,
          records,
          intent,
          target: intent.rowTargets?.[index] ?? intent.target,
          samples: null,
          name: nameAt(index),
          mesh,
          node,
          instanced,
        });
    } else if (
      ['supported', 'attached', 'embedded'].includes(intent?.mode) &&
      (Array.isArray(intent.instances)
        ? // Per-instance contacts (an instanced fitting, each on its own receiver): one non-empty list per drawn row.
          instanced &&
          intent.samples === undefined &&
          intent.instances.length === groups.length &&
          intent.instances.every((list) => Array.isArray(list) && list.length)
        : Array.isArray(intent.samples) && intent.samples.length)
    ) {
      for (const [index, records] of groups.entries())
        obligations.push({
          model,
          records,
          intent,
          samples: intent.instances?.[index] ?? intent.samples,
          name: nameAt(index),
        });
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
    const box = localBox(mesh.geometry),
      m = mesh.matrix,
      ring = claim.ring,
      down = [0, -1, 0];
    const scale = Math.hypot(m[4], m[5], m[6]);
    if (!(scale > 0) || Math.abs(m[4]) > 1e-4 * scale || Math.abs(m[6]) > 1e-4 * scale || m[5] <= 0)
      throw Error('A ground-claimed mesh is not upright: ' + mesh.name);
    for (let k = 0; k < ring.length; k += 3) {
      const x = ring[k],
        y = ring[k + 1],
        z = ring[k + 2];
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
  if (collect) return { obligations, scene: { models, names, keys, terrain, engine } };
  if (ground) fixed.add(ground);
  function connect(receiver, dependent) {
    let dependents = supportedBy.get(receiver);
    if (!dependents) supportedBy.set(receiver, (dependents = new Set()));
    dependents.add(dependent);
  }
  for (const obligation of obligations)
    if (!obligation.samples) {
      const { records, intent, name } = obligation;
      const cached = derivedSamples.get(records[0]);
      // Points of a part held surface to surface over its travel hold only at the pose they were derived at, and points
      // derived on one level of a receiver only while that level is drawn: a class target (`rail`) resolved to the
      // track's LOD2 rails named them after the track handed over to LOD0 (KB-CONTACT-PROXYTARGET1).
      if (
        cached?.generation === (generations.get(engine) ?? 0) &&
        (cached.version === undefined || cached.version === records[0].version()) &&
        cached.samples.every(({ target }) => {
          if (terrain && target?.model === terrain.name) return true;
          const owner = target?.model === undefined ? obligation.model : names.get(target.model);
          return !!receiverOf(models.get(owner), owner, target);
        })
      )
        obligation.samples = cached.samples;
      else {
        const found = deriveSamples(obligation, { models, names, keys, terrain, engine });
        if (typeof found === 'string') {
          if (!audit) throw Error(`No ${intent.mode} contact for ${name}: ${found}`);
          const near =
            intent.mode === 'embedded' ||
            (obligation.target?.model !== undefined && obligation.target.model === (terrain?.name ?? 'terrain'))
              ? null
              : nearestReceiverGap(obligation, { models, names, keys });
          const onGround =
            !terrain &&
            (intent.mode === 'embedded' ||
              (!Array.isArray(obligation.target) && obligation.target?.model === 'terrain'));
          miss({
            name,
            mode: intent.mode,
            target: obligation.target,
            ...(onGround ? { ground: groundLine(obligation) } : {}),
            gap: near?.gap ?? null,
            message: `No ${intent.mode} contact for ${name}: ${found}${near ? ` (${near.why}); its nearest vertex is ${near.gap} m from ${near.receiver}` : ''}`,
          });
          obligation.samples = [];
          continue;
        }
        derivedSamples.set(records[0], {
          generation: generations.get(engine) ?? 0,
          samples: found,
          ...(found.posed ? { version: records[0].version() } : {}),
        });
        obligation.samples = found;
      }
    }
  for (const { model, records, intent, samples, name } of obligations) {
    // A moving part held surface to surface (sweepTravel) bears on the guide its surface meets at this pose.
    if (samples.bearing) connect(samples.bearing, records);
    for (const sample of samples) {
      const { primitive, vertex, target, direction } = sample;
      // Samples name the glTF primitive and its vertex; a split primitive's part holds the vertex under a local index.
      let record,
        local = -1;
      if (Number.isInteger(vertex) && vertex >= 0)
        for (const [at, r] of records.entries())
          if ((r.primitive ?? at) === primitive && (local = r.vertexAt ? r.vertexAt(vertex) : vertex) >= 0) {
            record = r;
            break;
          }
      const valid =
        Number.isInteger(primitive) &&
        record &&
        3 * local + 2 < record.positions.length &&
        Array.isArray(direction) &&
        direction.length === 3 &&
        direction.every(Number.isFinite) &&
        Math.abs(Math.hypot(...direction) - 1) <= 1e-5;
      // Authored directions are mesh-local, like the vertex they start from; the cast runs along the mesh's current
      // posed world direction (contactDirection). An embedded sample is the one exception: rooted straight down in the
      // world, whatever the pose, as its ground claim is.
      const world =
        valid && intent.mode !== 'embedded'
          ? record.matrix
            ? contactDirection(record.matrix, direction)
            : undefined
          : direction;
      if (intent.mode === 'embedded') {
        // Rooted in the drawn ground at a ground-line vertex, each instance at its own posed vertex: the ground stands
        // 0 to GROUND_EMBED_MAX above it, as for a package's ground claim. Only the terrain receives an embedded object.
        if (!terrain && audit) {
          if (valid)
            miss({
              name,
              vertex,
              mode: intent.mode,
              target: 'terrain',
              point: Array.from(record.positions.slice(3 * local, 3 * local + 3)),
              direction,
              gap: null,
              message: `Unresolved embedded contact at ${name} vertex ${vertex}: the scene has no contact terrain`,
            });
          continue;
        }
        if (!terrain) throw Error('Unresolved ground claim for ' + name + ': the scene has no contact terrain');
        if (
          !valid ||
          target?.model !== terrain.name ||
          target.node !== undefined ||
          target.name !== undefined ||
          target.instance !== undefined ||
          direction[0] !== 0 ||
          direction[1] !== -1 ||
          direction[2] !== 0
        )
          throw Error('Unresolved physical contact for ' + name);
        const p = record.positions;
        if (
          !terrain.witness(
            [p[3 * local], p[3 * local + 1] + GROUND_EMBED_MAX, p[3 * local + 2]],
            direction,
            GROUND_EMBED_MAX,
          )
        ) {
          const point = Array.from(p.slice(3 * local, 3 * local + 3));
          const gap = gapAlong(point, direction, (start, d) => terrain.witness(start, direction, d));
          miss({
            name,
            vertex,
            mode: intent.mode,
            target: 'terrain',
            point,
            direction,
            gap,
            message: `Missing embedded contact with the terrain at ${name} vertex ${vertex} (${groundGap(terrain, point, gap)}; the band is 0 to -${GROUND_EMBED_MAX} m)`,
          });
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
          miss({
            name,
            vertex,
            mode: intent.mode,
            target: 'terrain',
            point,
            direction: world,
            gap,
            message: `Missing ${intent.mode} contact with the terrain at ${name} vertex ${vertex} (${groundGap(terrain, point, gap)})`,
          });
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
        // Listed with every other miss of the frame, by node, never only the first (a receiver hidden by its level of
        // detail while its dependent is drawn names every such contact at once); the frame still fails.
        if (record && 3 * local + 2 < record.positions.length && (audit || (valid && world && !receivers?.length))) {
          const called = target?.node !== undefined && other ? other.asset.doc.nodes?.[target.node]?.name : undefined;
          miss({
            name,
            vertex,
            mode: intent.mode,
            target,
            point: Array.from(record.positions.slice(3 * local, 3 * local + 3)),
            direction: world ?? direction,
            gap: null,
            message: `Unresolved ${intent.mode} contact at ${name} vertex ${vertex}: target ${JSON.stringify(target)}${called ? ` (${called})` : ''} is not a drawn receiver`,
          });
          continue;
        }
        throw Error('Unresolved physical contact for ' + name);
      }
      // A declared contact also declares the pair may meet inside a soft medium (embed-media.js): a cushion on its frame.
      for (const r of receivers) {
        const a = bodies.get(record.body),
          b = bodies.get(r.body);
        (a.declared ??= new Set()).add(r.body);
        (b.declared ??= new Set()).add(record.body);
      }
      const origin = contactWitnessOrigin(record.positions, local, world);
      const touching =
        receivers.some((r) =>
          r.body.colliders.some((c) => {
            const hit = record.physics.raycastCollider(c, origin, world, {
              maxDistance: contactWitnessDistance,
              solid: false,
            });
            // Ray queries return a normal facing the ray when they leave a solid. The modeled outward face must also
            // face the origin, otherwise a plank could claim bearing from the underside of a board above it.
            return (
              hit &&
              contactWitnessFacesSource(hit.normal, world) &&
              hitsPosedSurface(r, origin, world, contactWitnessDistance)
            );
          }),
        ) ||
        // A vertex on its receiver's edge or corner, or a cast that meets the receiver on an edge between a facing face
        // and one turned away: rounding sends the ray to either side, so the verdict is taken from the faces the
        // witness segment passes within the float32 tolerance of, facing the source (KB-CONTACT-EDGE1, KB-CONTACT-KERNELFAR1).
        receivers.some((r) => witnessTouchesFacingSurface(r, origin, world, contactWitnessDistance));
      if (!touching) {
        const point = Array.from(record.positions.slice(3 * local, 3 * local + 3));
        const gap = gapAlong(point, world, (start, d) =>
          receivers.some((r) =>
            r.body.colliders.some((c) => {
              const hit = record.physics.raycastCollider(c, start, world, { maxDistance: d, solid: false });
              return hit && contactWitnessFacesSource(hit.normal, world);
            }),
          ),
        );
        miss({
          name,
          vertex,
          mode: intent.mode,
          target,
          point,
          direction: world,
          gap,
          message: `Missing ${intent.mode} contact at ${name} vertex ${vertex} (point ${formatVector(point)}, direction ${formatVector(world)}, ${formatGap(gap)})`,
        });
        continue;
      }
      connect(receivers, records);
    }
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
    const a =
      Array.isArray(axle) && axle.length === 3
        ? unit([0, 1, 2].map((i) => matrix[i] * axle[0] + matrix[4 + i] * axle[1] + matrix[8 + i] * axle[2]))
        : undefined;
    const g = unit(world.gravity);
    const along = a && g ? g.reduce((sum, v, i) => sum + v * a[i], 0) : 0;
    const down = a && g ? unit(g.map((v, i) => v - along * a[i])) : undefined;
    if (
      typeof surface !== 'string' ||
      !rails.length ||
      !down ||
      !Array.isArray(treads) ||
      !treads.length ||
      treads.some((t) => !Array.isArray(t) || t.length !== 4 || !t.every(Number.isFinite) || !(t[3] > 0))
    ) {
      if (audit) {
        miss({
          name,
          mode: 'rolling',
          target: { model: intent.model, surface },
          gap: null,
          message: `Unresolved rolling contact for ${name}: no drawn ${surface} surface${intent.model ? ' in ' + intent.model : ''}`,
        });
        continue;
      }
      throw Error('Unresolved rolling contact for ' + name);
    }
    for (const [k, [x, y, z, r]] of treads.entries()) {
      const c = [0, 1, 2].map((i) => matrix[i] * x + matrix[4 + i] * y + matrix[8 + i] * z + matrix[12 + i]);
      const outside = c.map((v, i) => v + (r + 0.002) * down[i]);
      const up = down.map((v) => -v);
      if (!records.some((record) => hitsPosedSurface(record, outside, up, contactWitnessDistance))) {
        miss({
          name,
          tread: k,
          mode: 'rolling',
          point: c,
          direction: down,
          gap: null,
          message: `Rolling radius does not meet the drawn tread of ${name} tread ${k}`,
        });
        continue;
      }
      const origin = c.map((v, i) => v + (r - 0.002) * down[i]);
      const group = rails.find((receivers) =>
        receivers.some(
          (rail) =>
            rail.physics === world &&
            rail.body.colliders.some((collider) => {
              const hit = world.raycastCollider(collider, origin, down, {
                maxDistance: contactWitnessDistance,
                solid: false,
              });
              return (
                hit &&
                contactWitnessFacesSource(hit.normal, down) &&
                hitsPosedSurface(rail, origin, down, contactWitnessDistance)
              );
            }),
        ),
      );
      if (!group) {
        const point = c.map((v, i) => v + r * down[i]);
        const gap = gapAlong(point, down, (start, d) =>
          rails.some((receivers) =>
            receivers.some(
              (rail) =>
                rail.physics === world &&
                rail.body.colliders.some((collider) => {
                  const hit = world.raycastCollider(collider, start, down, { maxDistance: d, solid: false });
                  return hit && contactWitnessFacesSource(hit.normal, down);
                }),
            ),
          ),
        );
        miss({
          name,
          tread: k,
          mode: 'rolling',
          target: { surface },
          point,
          direction: down,
          gap,
          message: `Missing rolling contact on ${surface} at ${name} tread ${k} (${formatGap(gap)})`,
        });
        continue;
      }
      connect(group, records);
    }
  }
  for (const { records, name } of dynamic) {
    const [record] = records;
    const gravity = record.physics.gravity;
    const length = Math.hypot(...gravity);
    const down = length > 0 ? gravity.map((v) => v / length) : [0, 0, 0];
    const collider = record.body.colliders[0];
    for (const contact of record.physics.contactPairsWith(collider)) {
      const receivers = visibleGroups.get(contact.body);
      if (!receivers || receivers === records) throw Error('Unverified solver contact for ' + name);
      const receiver = receivers.find((r) => r.body === contact.body);
      let onSurface = false;
      let bears = false;
      for (const { normal, points } of record.physics.contactPair(collider, contact, contactWitnessDistance)) {
        const reverse = normal.map((v) => -v);
        for (const { pointA, pointB } of points) {
          if (
            !hitsDrawnSolverContact(record, records, pointA, reverse, contactWitnessDistance) ||
            !hitsDrawnSolverContact(receiver, receivers, pointB, normal, contactWitnessDistance)
          )
            continue;
          onSurface = true;
          bears ||= contactWitnessFacesSource(reverse, down);
        }
      }
      // A strike can end before this frame, so a query at the committed pose can find no manifold. Require the same
      // authored faces to witness that solver event. Earlier contact never supplies present support.
      if (!onSurface && !record.witnessedContact?.(record, records, receiver, receivers, contact))
        throw Error(
          'Solver contact does not meet the drawn surfaces of ' +
            name +
            ' against ' +
            bodies.get(contact.body).name +
            ' at rigid step ' +
            record.physics.stepCount,
        );
      if (bears) connect(receivers, records);
    }
  }
  // Reachability starts at the actual world reference; two floating objects cannot certify one another.
  const unanchored = anchorPaths(fixed, supportedBy, [...obligations, ...rolling], (group) =>
    group === ground ? 'the terrain' : (bodies.get(group[0]?.body)?.name ?? 'an unnamed part'),
  );
  if (audit) {
    // The audit lists parts that pass into each other too, not only parts that miss their receiver (KB-TRACK-OVERLAP1),
    // and the parts whose contacts all hold yet reach no world anchor, the frame check's last stop
    // (KB-CONTACT-ANCHORNAME1). A part on a missed contact's path is already listed by that miss.
    const overlaps = [];
    verifyPosedOverlap(bodies, undefined, overlaps);
    const missed = new Set(misses.map((m) => m.name));
    return {
      surfaces,
      misses,
      overlaps,
      anchored: fixed.size > 0,
      unanchored: unanchored.filter((u) => !u.closure.some((name) => missed.has(name))).map(({ closure, ...u }) => u),
    };
  }
  if (misses.length) throw missesError(misses);
  if (!fixed.size)
    throw Error(
      'An assembly has no verified contact path to its world anchor: the scene has no world anchor (bind a contact terrain or author one fixed model)',
    );
  if (unanchored.length)
    throw Object.assign(
      Error(
        `An assembly has no verified contact path to its world anchor: ${unanchored.length} part${unanchored.length === 1 ? '' : 's'} unreached; ` +
          unanchored
            .slice(0, 20)
            .map((u) => u.message)
            .join('; ') +
          (unanchored.length > 20 ? `; and ${unanchored.length - 20} more` : ''),
      ),
      { unanchored },
    );
  for (const { records, name } of dynamic) {
    const [{ body, physics }] = records;
    if (
      !reached.has(records) &&
      (body.sleeping ||
        !(body.gravityScale > 0) ||
        !(Math.hypot(...physics.gravity) > 0) ||
        !body.linearVelocity.every(Number.isFinite))
    )
      throw Error('A dynamic body has neither active flight nor verified support: ' + name);
  }
  verifyPosedOverlap(bodies);
  return { surfaces, misses };
}
