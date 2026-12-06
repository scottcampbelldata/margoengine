// The `margo:` custom properties a Blender object carries (FORMAT.md of @margoengine/blender, "Components") become
// KHR_implicit_shapes, KHR_physics_rigid_bodies, KHR_lights_punctual, glTF cameras and Margo contact declarations in a
// glTF document. One resolver serves both routes: `.margo` scenes (@margoengine/blender/components) and `.glb`/`.gltf`
// files whose objects carry the tags as flat `margo:` extras (Blender's glTF exporter, Include > Custom Properties),
// which `GLTFAsset.decode` resolves before any model is built. Contact conventions:
// docs/architecture/film-contact-coverage.md.
import type { GLTFDocument } from './asset.js';

type Json = Record<string, unknown>;
type Vec3 = [number, number, number];
/** The `margo:` properties of one object, as exported (a contact target list holds strings at run time). */
export type MargoTagProperties = Readonly<Record<string, string | number | boolean | readonly number[]>>;
/** One primitive's vertex positions: `stride` floats a vertex (default 20, Margo's packed layout), position first. */
export interface MargoTagPrimitive {
  readonly vertices: ArrayLike<number>;
  readonly stride?: number;
}
/** The primitives of glTF mesh `mesh`, in document order, or undefined for a missing mesh. */
export type MargoTagGeometry = (mesh: number) => readonly MargoTagPrimitive[] | undefined;
/** One `margo:script` use, found without a GPU. */
export interface MargoScriptUse {
  readonly name: string;
  readonly nodeIndex: number;
  readonly properties: MargoTagProperties;
}
/** What {@link resolveMargoTags} found. */
export interface MargoTagResult {
  readonly scripts: readonly MargoScriptUse[];
  /** True when any object has a collider, body or trigger. */
  readonly hasPhysics: boolean;
  /** True when any object is a light. */
  readonly hasLights: boolean;
  /** The node index of the camera the scene opens with (the one tagged `margo:active`, else the first), if any. */
  readonly camera?: number;
}

const bodies = new Set(['static', 'dynamic', 'kinematic']),
  shapes = new Set(['box', 'sphere', 'capsule', 'cylinder', 'hull', 'mesh', 'decomposition']),
  /** Shapes taken from the mesh itself rather than fitted to its box (PA-87). */
  meshShapes = new Set(['hull', 'mesh', 'decomposition']),
  lights = new Set(['point', 'spot', 'directional']),
  cameraTypes = new Set(['perspective', 'orthographic']),
  known = new Set([
    'margo:collider',
    'margo:contact',
    'margo:contactTarget',
    'margo:contactPoints',
    'margo:contactTargetModel',
    'margo:contactTargetInstance',
    'margo:contactTargetSurface',
    'margo:contactCount',
    'margo:joint',
    'margo:jointAxis',
    'margo:jointRange',
    'margo:jointGuide',
    'margo:option',
    'margo:stretch',
    'margo:shift',
    'margo:surface',
    'margo:contactSurface',
    'margo:treads',
    'margo:axle',
    'margo:body',
    'margo:trigger',
    'margo:mass',
    'margo:density',
    'margo:ccd',
    'margo:ccdEveryStep',
    'margo:linearVelocity',
    'margo:angularVelocity',
    'margo:friction',
    'margo:restitution',
    'margo:size',
    'margo:light',
    'margo:color',
    'margo:intensity',
    'margo:range',
    'margo:inner_cone',
    'margo:outer_cone',
    'margo:script',
    'margo:camera',
    'margo:yfov',
    'margo:ymag',
    'margo:aspect',
    'margo:znear',
    'margo:zfar',
    'margo:active',
  ]);
/** Edit distance, to catch a misspelt tag (`margo:colider`) that would otherwise stay a plain property. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const record = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

function componentMetadata(node: Json, bad: (key: string, need: string) => never): Json | undefined {
  if (!record(node.extras)) return undefined;
  const extras = node.extras;
  const flat = Object.entries(extras).filter(([key]) => key.startsWith('margo:'));
  const metadata = record(extras.margo) ? extras.margo : undefined;
  if (!flat.length) return metadata;
  if (extras.margo !== undefined && !metadata) bad('extras.margo', 'an object');
  const nested = metadata?.properties;
  if (nested !== undefined && !record(nested)) bad('extras.margo.properties', 'an object');
  const properties = { ...nested };
  for (const [key, value] of flat) {
    if (Object.hasOwn(properties, key)) {
      const other = properties[key];
      const identical =
        value === other ||
        (Array.isArray(value) &&
          Array.isArray(other) &&
          value.length === other.length &&
          value.every((item, i) => item === other[i]));
      if (!identical) bad(key, 'in agreement with the copy in extras.margo.properties');
    }
    properties[key] = value;
    delete extras[key];
  }
  return (extras.margo = { ...metadata, properties });
}

/** The tags a level-of-detail member takes from its group when it has no `margo:contact` of its own. */
const lodInherited = [
  'margo:collider',
  'margo:contact',
  'margo:contactTarget',
  'margo:contactTargetModel',
  'margo:contactTargetInstance',
  'margo:contactTargetSurface',
  'margo:contactCount',
  'margo:joint',
  'margo:jointAxis',
  'margo:jointRange',
  'margo:jointGuide',
  'margo:contactSurface',
  'margo:treads',
  'margo:axle',
];
/**
 * Level-of-detail members (`<name>_lod1`, `<name>_lod2`, ...) with no `margo:contact` of their own take their group's
 * contact intent (KB-CONTACT-INTENT-REST1): from `<name>_lod0`, else from a mesh-less parent holding the group (whose
 * own contact tags are then removed: it draws nothing to check). Points authored on `_lod0` are vertices of its mesh,
 * not of a lower level's, so a member takes them as intent: their receivers and their number, its own points derived.
 */
function inheritLodIntent(nodes: Json[]): void {
  const propsOf = (node: Json | undefined): Json | undefined => {
    if (!node) return undefined;
    const name = typeof node.name === 'string' ? node.name : 'a node';
    const margo = componentMetadata(node, (key, need) => {
      throw Object.assign(
        new TypeError(`Object '${name}': '${key}' must be ${need}; fix the custom property in Blender and re-export`),
        { code: 'margo-tag' },
      );
    });
    return record(margo?.properties) ? margo.properties : undefined;
  };
  const byName = new Map<string, number>(),
    parentOf = new Map<number, number>();
  for (const [index, node] of nodes.entries()) {
    if (typeof node.name === 'string' && typeof node.mesh === 'number')
      byName.set(node.name, byName.has(node.name) ? -1 : index);
    if (Array.isArray(node.children))
      for (const child of node.children) if (Number.isSafeInteger(child)) parentOf.set(child as number, index);
  }
  const holders = new Set<Json>();
  for (const [index, node] of nodes.entries()) {
    const match =
      typeof node.name === 'string' && typeof node.mesh === 'number' ? /^(.+)_lod(\d+)$/.exec(node.name) : null;
    if (!match) continue;
    const own = propsOf(node) ?? {};
    if (own['margo:contact'] !== undefined) continue;
    const first = byName.get(match[1] + '_lod0'),
      holder = nodes[parentOf.get(index) ?? -1];
    let source = first !== undefined && first >= 0 && first !== index ? propsOf(nodes[first]) : undefined;
    if (source?.['margo:contact'] === undefined) {
      source = holder && holder.mesh === undefined ? propsOf(holder) : undefined;
      if (source?.['margo:contact'] === undefined) continue;
      holders.add(holder);
    }
    const taken: Json = {};
    for (const key of lodInherited) if (source[key] !== undefined && own[key] === undefined) taken[key] = source[key];
    const points = source['margo:contactPoints'];
    if (Array.isArray(points) && points.length && own['margo:contactCount'] === undefined)
      taken['margo:contactCount'] = Math.min(Math.floor(points.length / 6), MAX_CONTACT_POINTS);
    const extras: Json = record(node.extras) ? node.extras : {},
      margo = record(extras.margo) ? extras.margo : {};
    node.extras = { ...extras, margo: { ...margo, properties: { ...own, ...taken } } };
  }
  for (const holder of holders) {
    const props = ((holder.extras as Json).margo as Json).properties as Json;
    for (const key of [...lodInherited, 'margo:contactPoints']) delete props[key];
  }
}

/** Most contact points (`margo:contactPoints` groups of six) or tread circles (`margo:treads` groups of four) one object may declare. */
export const MAX_CONTACT_POINTS = 4096;
/** An exact float32 position as a map key. */
const pointKey = (x: number, y: number, z: number) => `${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`;

/** The local box of a mesh's decoded vertices (80-byte layout: position at float 0). */
function meshBounds(geometry: readonly MargoTagPrimitive[]): [Vec3, Vec3] {
  const min: Vec3 = [Infinity, Infinity, Infinity],
    max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { vertices, stride = 20 } of geometry)
    for (let i = 0; i < vertices.length; i += stride)
      for (let axis = 0; axis < 3; axis++) {
        const v = vertices[i + axis];
        // A NaN or infinite position makes the box non-finite, which the caller refuses.
        if (!Number.isFinite(v)) min[axis] = max[axis] = NaN;
        else if (v < min[axis]) min[axis] = v;
        if (v > max[axis]) max[axis] = v;
      }
  return [min, max];
}

/**
 * Turns the `margo:` tags of a glTF document into glTF extensions and Margo contact declarations, in place and without
 * a GPU. `geometry` gives each mesh's primitive positions, so contact points resolve to exported vertices (at most
 * {@link MAX_CONTACT_POINTS} an object). Throws a TypeError (code `margo-tag`) naming the object for a tag it cannot
 * read, a RangeError (code `margo-tag-limit`) past the point limit, and `signal`'s reason once it aborts.
 *
 * @example
 * const doc = { nodes: [{ name: 'Crate', mesh: 0, extras: { 'margo:collider': 'mesh' } }] };
 * resolveMargoTags(doc, () => [{ vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], stride: 3 }]);
 * console.log(doc.extensionsUsed); // ['KHR_physics_rigid_bodies']
 */
export function resolveMargoTags(
  document: GLTFDocument,
  geometry: MargoTagGeometry,
  signal?: AbortSignal,
): MargoTagResult {
  const doc = document as GLTFDocument & Json,
    nodes = (doc.nodes ?? []) as Json[],
    count = nodes.length,
    existing = record(doc.extensions) ? doc.extensions : {},
    shapesRoot = record(existing.KHR_implicit_shapes) ? existing.KHR_implicit_shapes : {},
    physicsRoot = record(existing.KHR_physics_rigid_bodies) ? existing.KHR_physics_rigid_bodies : {},
    shapeList: Json[] = Array.isArray(shapesRoot.shapes) ? [...shapesRoot.shapes] : [],
    materialList: Json[] = Array.isArray(physicsRoot.physicsMaterials) ? [...physicsRoot.physicsMaterials] : [],
    lightList: Json[] = [],
    cameraList: Json[] = [],
    scripts: MargoScriptUse[] = [];
  const contactRoles = new Set(['fixed', 'supported', 'attached', 'dynamic', 'rolling', 'embedded']);
  const namedMeshes = new Map<string, number | null>();
  for (const [index, entry] of nodes.entries()) {
    if (typeof entry.name === 'string' && typeof entry.mesh === 'number')
      namedMeshes.set(entry.name, namedMeshes.has(entry.name) ? null : index);
  }
  const lodGroups = new Set<string>();
  for (const name of namedMeshes.keys()) {
    const base = /^(.+)_lod\d+$/.exec(name)?.[1];
    if (base) lodGroups.add(base);
  }
  inheritLodIntent(nodes);
  // The model's contact name: a scene custom property (Blender's exporter writes it to the scene's extras).
  for (const holder of [doc, ...((doc.scenes as Json[] | undefined) ?? [])]) {
    if (!record(holder?.extras) || !('margo:contactModel' in holder.extras)) continue;
    const name = holder.extras['margo:contactModel'];
    if (typeof name !== 'string' || !name.trim() || name === 'terrain')
      throw new TypeError(
        "Scene: 'margo:contactModel' must be a model name other than 'terrain' (reserved for the drawn terrain); fix the custom property in Blender and re-export",
      );
    const extras = record(doc.extras) ? doc.extras : {},
      metadata = record(extras.margo) ? extras.margo : {};
    if (metadata.contactModel !== undefined && metadata.contactModel !== name)
      throw new TypeError("Scene: 'margo:contactModel' must be one name for the whole model");
    delete holder.extras['margo:contactModel'];
    doc.extras = { ...(record(doc.extras) ? doc.extras : {}), margo: { ...metadata, contactModel: name } };
  }
  const cameraBase = Array.isArray(doc.cameras) ? doc.cameras.length : 0;
  let activeCamera: number | undefined, firstCamera: number | undefined;
  // Each mesh's vertices indexed once by exact float32 position, the first in primitive then vertex order, so resolving
  // contact points is linear in the vertices and points of an untrusted file.
  const indexes = new Map<number, Map<string, readonly [number, number]>>();
  const vertexIndex = (mesh: number) => {
    let index = indexes.get(mesh);
    if (index) return index;
    indexes.set(mesh, (index = new Map()));
    for (const [primitive, { vertices, stride = 20 }] of (geometry(mesh) ?? []).entries()) {
      signal?.throwIfAborted();
      for (let j = 0; j + 2 < vertices.length; j += stride) {
        const key = pointKey(vertices[j], vertices[j + 1], vertices[j + 2]);
        if (!index.has(key)) index.set(key, [primitive, j / stride]);
      }
    }
    return index;
  };
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    const node = nodes[i],
      name = typeof node.name === 'string' ? node.name : `node ${i}`,
      bad = (key: string, need: string): never => {
        throw Object.assign(
          new TypeError(`Object '${name}': '${key}' must be ${need}; fix the custom property in Blender and re-export`),
          { code: 'margo-tag' },
        );
      },
      margo = componentMetadata(node, bad),
      props = (record(margo?.properties) ? margo.properties : {}) as MargoTagProperties,
      text = (key: string, allowed: Set<string>) => {
        const v = props[key];
        if (v === undefined) return undefined;
        if (typeof v !== 'string' || !allowed.has(v)) bad(key, `one of ${[...allowed].join(', ')}`);
        return v as string;
      },
      number = (key: string, min: number, fallback?: number) => {
        const v = props[key];
        if (v === undefined) return fallback;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min) bad(key, `a number of at least ${min}`);
        return v as number;
      },
      list = (key: string, length: number) => {
        const v = props[key];
        if (v === undefined) return undefined;
        if (!Array.isArray(v) || v.length !== length || v.some((x) => !(Number.isFinite(x) && x > 0)))
          bad(key, `${length} positive numbers`);
        return [...(v as number[])];
      };
    for (const key of Object.keys(props))
      if (!known.has(key))
        for (const tag of known)
          if (distance(key, tag) <= 2) bad(key, `spelt as a component tag (did you mean '${tag}'?)`);
    const extensions: Json = record(node.extensions) ? { ...node.extensions } : {};
    // Physics: a body without a collider gets a box; a trigger is a collider that only reports.
    const body = text('margo:body', bodies),
      trigger = props['margo:trigger'],
      ccd = props['margo:ccd'],
      ccdEveryStep = props['margo:ccdEveryStep'];
    const worldVelocity = (key: string) => {
      const value = props[key];
      if (value === undefined) return undefined;
      if ((body !== 'dynamic' && body !== 'kinematic') || trigger === true)
        bad(key, 'on a dynamic or kinematic body with a solid collider');
      if (
        !Array.isArray(value) ||
        value.length !== 3 ||
        !value.every((v) => typeof v === 'number' && Number.isFinite(Math.fround(v)))
      )
        bad(key, 'three finite components in Blender world axes');
      const [x, y, z] = value as Vec3;
      return [x, z, -y];
    };
    const linearVelocity = worldVelocity('margo:linearVelocity'),
      angularVelocity = worldVelocity('margo:angularVelocity');
    if (trigger !== undefined && typeof trigger !== 'boolean') bad('margo:trigger', 'true or false');
    if (ccd !== undefined && (typeof ccd !== 'boolean' || body !== 'dynamic' || trigger === true))
      bad('margo:ccd', 'true or false on a dynamic body with a solid collider');
    if (ccdEveryStep !== undefined && (typeof ccdEveryStep !== 'boolean' || ccd !== true))
      bad('margo:ccdEveryStep', 'true or false on a body with margo:ccd enabled');
    let shape = text('margo:collider', shapes);
    if (!shape && (body || trigger)) shape = 'box';
    const convexParts = margo?.convexParts;
    if (
      convexParts !== undefined &&
      (shape !== 'decomposition' ||
        trigger ||
        !Array.isArray(convexParts) ||
        !convexParts.length ||
        convexParts.length > 1024 ||
        new Set(convexParts).size !== convexParts.length ||
        convexParts.some((mesh) => !Number.isSafeInteger(mesh) || !geometry(mesh) || mesh === node.mesh))
    )
      bad('margo:convexPartOf', 'hidden mesh cells of a solid decomposition collider');
    if (shape) {
      if (typeof node.mesh !== 'number') bad('margo:collider', 'on a mesh object (the collider is sized by the mesh)');
      const fromMesh = meshShapes.has(shape);
      if (fromMesh && props['margo:size'] !== undefined)
        bad(
          'margo:size',
          'on a box, sphere, capsule or cylinder collider (a hull, mesh or decomposition is the mesh itself)',
        );
      if (shape === 'mesh' && body === 'dynamic')
        bad(
          'margo:collider',
          'hull or decomposition on a dynamic body (a mesh collider is for static and kinematic bodies)',
        );
      const parts = geometry(node.mesh as number);
      if (!parts?.length || !parts.some((part) => part.vertices.length))
        bad('margo:collider', 'on an object with mesh geometry (its mesh has no vertex positions)');
      const [min, max] = meshBounds(parts!),
        extent = [0, 1, 2].map((a) => max[a] - min[a]) as Vec3,
        center = [0, 1, 2].map((a) => (max[a] + min[a]) / 2) as Vec3;
      if (![...extent, ...center].every(Number.isFinite) || extent.some((v) => v < 0))
        bad('margo:collider', 'on a mesh with finite vertex positions');
      const size = list('margo:size', shape === 'box' ? 3 : shape === 'sphere' ? 1 : 2);
      let implicit: Json = {};
      if (fromMesh) implicit = {};
      else if (shape === 'box') implicit = { size: size ?? extent };
      else if (shape === 'sphere') implicit = { radius: size?.[0] ?? Math.max(...extent) / 2 };
      else {
        const radius = size?.[0] ?? Math.max(extent[0], extent[2]) / 2,
          height = size?.[1] ?? (shape === 'capsule' ? Math.max(extent[1] - 2 * radius, 0) : extent[1]);
        implicit = { radiusTop: radius, radiusBottom: radius, height };
      }
      const shapeIndex = fromMesh ? -1 : shapeList.push({ type: shape, [shape]: implicit }) - 1,
        physicsData: Json = {};
      const friction = number('margo:friction', 0),
        restitution = number('margo:restitution', 0);
      let material: number | undefined;
      if (friction !== undefined || restitution !== undefined)
        material =
          materialList.push({
            staticFriction: friction ?? 0.6,
            dynamicFriction: friction ?? 0.6,
            restitution: restitution ?? 0,
          }) - 1;
      // A hull, mesh or decomposition is the object's own mesh, in its own frame (KHR_physics_rigid_bodies geometry.mesh).
      const part: Json = {
        geometry: fromMesh
          ? { mesh: node.mesh, ...(shape === 'hull' ? { convexHull: true } : {}) }
          : { shape: shapeIndex },
      };
      if (material !== undefined && !trigger) part.physicsMaterial = material;
      // Margo's own settings ride in the collider's extras: a density (kg/m³ or a material name) and a decomposition.
      const density = props['margo:density'];
      if (density !== undefined) {
        if (!(typeof density === 'string' ? density.length > 0 : Number.isFinite(density) && (density as number) > 0))
          bad('margo:density', 'kilograms a cubic metre above 0, or a material name such as steel, oak or water');
        if (body !== 'dynamic') bad('margo:density', 'on a dynamic body (margo:body = dynamic)');
        if (props['margo:mass'] !== undefined) bad('margo:density', 'or margo:mass, not both');
      }
      if (density !== undefined || shape === 'decomposition')
        part.extras = {
          margo: {
            ...(density !== undefined ? { density } : {}),
            ...(shape === 'decomposition' ? { decomposition: true } : {}),
            ...(convexParts === undefined ? {} : { convexParts }),
          },
        };
      // Off centre by more than float noise in the exported vertices.
      const offset = !fromMesh && center.some((v) => Math.abs(v) > 1e-5 * Math.max(...extent));
      let holder = physicsData;
      if (offset) {
        // A shape is centred on its node: an off-centre mesh gets a child node at its box's centre for the shape.
        const child: Json = { name: `${name} collider`, translation: center, extensions: {} },
          childData: Json = {};
        (child.extensions as Json).KHR_physics_rigid_bodies = childData;
        node.children = [...((node.children as number[] | undefined) ?? []), nodes.push(child) - 1];
        holder = childData;
      }
      holder[trigger ? 'trigger' : 'collider'] = part;
      if (body === 'dynamic' || body === 'kinematic') {
        const mass = number('margo:mass', Number.MIN_VALUE);
        physicsData.motion = {
          ...(linearVelocity === undefined ? {} : { linearVelocity }),
          ...(angularVelocity === undefined ? {} : { angularVelocity }),
          ...(body === 'kinematic'
            ? { isKinematic: true }
            : {
                ...(mass === undefined ? {} : { mass }),
                ...(ccd === undefined
                  ? {}
                  : {
                      extras: { margo: { ccd, ...(ccdEveryStep === undefined ? {} : { ccdEveryStep }) } },
                    }),
              }),
        };
      } else if (props['margo:mass'] !== undefined) bad('margo:mass', 'on a dynamic body (margo:body = dynamic)');
      if (Object.keys(physicsData).length) extensions.KHR_physics_rigid_bodies = physicsData;
    } else
      for (const key of ['margo:mass', 'margo:density', 'margo:friction', 'margo:restitution', 'margo:size'])
        if (props[key] !== undefined) bad(key, 'on an object with margo:collider or margo:body');
    // Lights: the object's node carries it, pointing down its -Z (Blender's -Z of the object, after Y-up).
    const light = text('margo:light', lights);
    if (light) {
      const color = props['margo:color'];
      if (
        color !== undefined &&
        (!Array.isArray(color) || color.length !== 3 || color.some((c) => !(c >= 0 && Number.isFinite(c))))
      )
        bad('margo:color', '3 numbers of at least 0 (linear RGB)');
      const def: Json = {
        type: light,
        intensity: number('margo:intensity', 0, 1),
        ...(color ? { color: [...(color as number[])] } : {}),
      };
      const range = number('margo:range', Number.MIN_VALUE);
      if (range !== undefined) {
        if (light === 'directional') bad('margo:range', 'on a point or spot light');
        def.range = range;
      }
      if (light === 'spot') {
        const outer = number('margo:outer_cone', 0, Math.PI / 4)!,
          inner = number('margo:inner_cone', 0, 0)!;
        if (outer > Math.PI / 2 || inner >= outer)
          bad('margo:outer_cone', 'above margo:inner_cone and at most pi/2 radians');
        def.spot = { innerConeAngle: inner, outerConeAngle: outer };
      } else
        for (const key of ['margo:inner_cone', 'margo:outer_cone'])
          if (props[key] !== undefined) bad(key, 'on a spot light');
      extensions.KHR_lights_punctual = { light: lightList.push(def) - 1 };
    } else
      for (const key of ['margo:color', 'margo:intensity', 'margo:range', 'margo:inner_cone', 'margo:outer_cone'])
        if (props[key] !== undefined) bad(key, 'on an object with margo:light');
    // Cameras: the node carries a glTF camera looking down its -Z; the scene's active camera comes first.
    const camera = text('margo:camera', cameraTypes);
    if (camera) {
      if (light) bad('margo:camera', 'on an object without margo:light');
      // glTF 2.0 (5.13): a perspective znear is above 0, an orthographic one at least 0.
      const znear = number('margo:znear', camera === 'orthographic' ? 0 : Number.MIN_VALUE, 0.1)!,
        zfar = number('margo:zfar', Number.MIN_VALUE),
        aspect = number('margo:aspect', Number.MIN_VALUE);
      if (zfar !== undefined && zfar <= znear) bad('margo:zfar', 'above margo:znear');
      let def: Json;
      if (camera === 'perspective') {
        const yfov = number('margo:yfov', Number.MIN_VALUE, Math.PI / 3)!;
        if (yfov >= Math.PI) bad('margo:yfov', 'below pi radians');
        def = {
          type: camera,
          perspective: {
            yfov,
            znear,
            ...(zfar !== undefined ? { zfar } : {}),
            ...(aspect ? { aspectRatio: aspect } : {}),
          },
        };
        if (props['margo:ymag'] !== undefined) bad('margo:ymag', 'on an orthographic camera');
      } else {
        const ymag = number('margo:ymag', Number.MIN_VALUE, 1)!;
        if (zfar === undefined) bad('margo:zfar', 'set on an orthographic camera');
        def = { type: camera, orthographic: { xmag: ymag * (aspect ?? 1), ymag, znear, zfar } };
        if (props['margo:yfov'] !== undefined) bad('margo:yfov', 'on a perspective camera');
      }
      const active = props['margo:active'];
      if (active !== undefined && typeof active !== 'boolean') bad('margo:active', 'true or false');
      if (active && activeCamera === undefined) activeCamera = i;
      firstCamera ??= i;
      node.camera = cameraBase + cameraList.push(def) - 1;
    } else
      for (const key of ['margo:znear', 'margo:zfar', 'margo:aspect', 'margo:yfov', 'margo:ymag', 'margo:active'])
        if (props[key] !== undefined) bad(key, 'on an object with margo:camera');
    const script = props['margo:script'];
    if (script !== undefined) {
      if (typeof script !== 'string' || !script.trim())
        bad('margo:script', 'a script name, or names separated by commas');
      for (const one of (script as string).split(','))
        if (one.trim()) scripts.push({ name: one.trim(), nodeIndex: i, properties: props });
    }
    const role = text('margo:contact', contactRoles);
    const target = props['margo:contactTarget'],
      points = props['margo:contactPoints'],
      targetModel = props['margo:contactTargetModel'],
      targetInstance = props['margo:contactTargetInstance'];
    if (role) {
      const ownBoundary = role === 'dynamic' ? shape === 'hull' || shape === 'decomposition' : shape === 'mesh';
      if (trigger || node.mesh === undefined || !margo || !ownBoundary)
        bad(
          'margo:contact',
          role === 'dynamic'
            ? 'on an object with its own hull or decomposition collider'
            : 'on an object with its own mesh collider',
        );
      if (role === 'rolling') {
        // A wheelset rolls on any drawn receiver of a surface class (a train crosses many rail objects); each tread
        // circle is its centre (mesh-local glTF coordinates) and rolling radius, the axle a mesh-local unit vector.
        const surfaceClass = props['margo:contactSurface'],
          treads = props['margo:treads'],
          axle = props['margo:axle'] ?? [1, 0, 0];
        if (typeof surfaceClass !== 'string' || !surfaceClass.trim())
          bad('margo:contactSurface', 'the surface class the object rolls on, such as rail');
        if (
          targetModel !== undefined &&
          (typeof targetModel !== 'string' || !targetModel.trim() || targetModel === 'terrain')
        )
          bad('margo:contactTargetModel', 'the contact name of the model holding the rolling surfaces');
        if (Array.isArray(treads) && treads.length / 4 > MAX_CONTACT_POINTS)
          throw Object.assign(
            new RangeError(
              `Object '${name}': 'margo:treads' holds ${Math.ceil(treads.length / 4)} treads, more than ${MAX_CONTACT_POINTS}; author fewer tread circles`,
            ),
            { code: 'margo-tag-limit' },
          );
        if (
          !Array.isArray(treads) ||
          !treads.length ||
          treads.length % 4 ||
          !treads.every(Number.isFinite) ||
          treads.some((v, k) => k % 4 === 3 && !(v > 0 && v < 2))
        )
          bad('margo:treads', 'one or more groups of a tread centre and a rolling radius above 0 and below 2 m');
        if (
          !Array.isArray(axle) ||
          axle.length !== 3 ||
          !axle.every(Number.isFinite) ||
          Math.abs(Math.hypot(...axle) - 1) > 1e-5
        )
          bad('margo:axle', 'a unit axle direction');
        if (points !== undefined || target !== undefined || targetInstance !== undefined)
          bad('margo:contactTarget', 'unset on a rolling object (it rolls on a surface class)');
        const list = treads as readonly number[];
        margo!.contact = {
          mode: role,
          surface: surfaceClass,
          ...(targetModel === undefined ? {} : { model: targetModel }),
          treads: Array.from({ length: list.length / 4 }, (_, k) => list.slice(4 * k, 4 * k + 4)),
          axle: [...(axle as number[])],
        };
      } else if (role === 'dynamic') {
        if (body !== 'dynamic' || ccdEveryStep !== true)
          bad('margo:contact', 'dynamic on a dynamic body with CCD on every step');
        margo!.contact = { mode: role };
      } else if (role === 'fixed') {
        if (body && body !== 'static') bad('margo:contact', 'fixed on a static structure');
        const extras = record(doc.extras) ? doc.extras : {};
        const metadata = record(extras.margo) ? extras.margo : {};
        if (metadata.worldAnchor !== undefined && metadata.worldAnchor !== i)
          bad('margo:contact', 'fixed on a single world reference');
        doc.extras = { ...extras, margo: { ...metadata, worldAnchor: i } };
        margo!.contact = { mode: role };
      } else {
        // Points to samples: `points`, `target`, `targetModel` and `targetInstance` as the flat tags hold them; `row`
        // names an instance row in errors.
        const badTag = bad;
        const decode = (
          points: unknown,
          target: unknown,
          targetModel: unknown,
          targetInstance: unknown,
          row: string,
        ) => {
          const bad = (key: string, need: string): never => badTag(key, need + row);
          if (!Array.isArray(points) || !points.length || points.length % 6 || !points.every(Number.isFinite))
            bad(
              'margo:contactPoints',
              'one or more position and direction triples' +
                (row ? '' : ', or per-row tags in extras.margo.contact.instances on an instanced object'),
            );
          const values = points as readonly number[],
            count = values.length / 6;
          if (count > MAX_CONTACT_POINTS)
            throw Object.assign(
              new RangeError(
                `Object '${name}'${row}: 'margo:contactPoints' holds ${count} points, more than ${MAX_CONTACT_POINTS}; author fewer bearing points`,
              ),
              { code: 'margo-tag-limit' },
            );
          // A target tag is one value for every point, or a list with one entry per point (a body on two bogies).
          const each = (key: string, value: unknown) => {
            if (Array.isArray(value) && value.length !== count)
              bad(key, `one value, or a list of ${count} (one per contact point)`);
            return (p: number) => (Array.isArray(value) ? value[p] : value);
          };
          const nameAt = each('margo:contactTarget', target),
            modelAt = each('margo:contactTargetModel', targetModel),
            instanceAt = each('margo:contactTargetInstance', targetInstance);
          const samples = [];
          for (let k = 0; k < values.length; k += 6) {
            const p = k / 6,
              name = nameAt(p),
              model = modelAt(p),
              instance = instanceAt(p);
            if (model !== undefined && (typeof model !== 'string' || !model.trim()))
              bad('margo:contactTargetModel', 'the contact name of another loaded model');
            if (instance !== undefined && !(Number.isSafeInteger(instance) && (instance as number) >= 0))
              bad('margo:contactTargetInstance', 'an instance index of at least 0');
            let goal: Json;
            // An embedded object (a buried boulder base, a footing) is rooted in the drawn terrain at its ground-line
            // vertices, met straight down within the engine's one embed band (GROUND_EMBED_MAX), never a per-asset depth.
            if (
              role === 'embedded' &&
              (model !== 'terrain' || values[k + 3] !== 0 || values[k + 4] !== -1 || values[k + 5] !== 0)
            )
              bad(
                'margo:contactPoints',
                'ground-line vertices with the direction [0, -1, 0] and margo:contactTargetModel = terrain on an embedded object',
              );
            if (model === 'terrain') {
              if (name !== undefined || instance !== undefined)
                bad('margo:contactTarget', 'unset on a contact with the terrain (it has no objects)');
              goal = { model };
            } else {
              if (typeof name !== 'string' || !name.trim())
                bad('margo:contactTarget', 'the unique name of the receiving mesh object');
              const index = model === undefined ? namedMeshes.get(name as string) : undefined;
              if (model !== undefined) goal = { model, name };
              else if (index != null && index !== i) goal = { node: index };
              // A level-of-detail group (`<name>_lod0`, `<name>_lod1`, ...) resolves to its drawn member on each frame.
              else if (index === undefined && lodGroups.has(name as string)) goal = { name };
              else return bad('margo:contactTarget', 'the unique name of another mesh in the model');
              if (instance !== undefined) goal.instance = instance;
            }
            const direction = values.slice(k + 3, k + 6);
            if (Math.abs(Math.hypot(...direction) - 1) > 1e-5) bad('margo:contactPoints', 'unit contact directions');
            const at = vertexIndex(node.mesh as number).get(pointKey(values[k], values[k + 1], values[k + 2]));
            if (!at) return bad('margo:contactPoints', 'positions of exported mesh vertices');
            samples.push({ primitive: at[0], vertex: at[1], target: goal, direction });
          }
          return samples;
        };
        // An instanced fitting merged from several objects keeps each object's own contact tags per instance row, in
        // EXT_mesh_gpu_instancing accessor order: each row is checked on its own receiver (film-contact-coverage.md).
        // Intent without points (FORMAT.md, Contact intent): the receiver only, one or a list (a body on two bogies);
        // the engine derives the points. `row` names an instance row in errors.
        const intentGoal = (
          target: unknown,
          targetModel: unknown,
          targetInstance: unknown,
          surfaceTag: unknown,
          row: string,
        ): Json | Json[] => {
          const bad = (key: string, need: string): never => badTag(key, need + row);
          const lists = [target, targetModel, targetInstance].filter(Array.isArray) as unknown[][];
          if (lists.length) {
            const n = lists[0].length;
            if (!n || lists.some((l) => l.length !== n)) bad('margo:contactTarget', 'lists of one length');
            const at = (v: unknown, k: number) => (Array.isArray(v) ? v[k] : v);
            const goals = Array.from(
              { length: n },
              (_, k) => intentGoal(at(target, k), at(targetModel, k), at(targetInstance, k), surfaceTag, row) as Json,
            );
            return [...new Map(goals.map((g) => [JSON.stringify(g), g])).values()];
          }
          if (
            targetInstance !== undefined &&
            !(Number.isSafeInteger(targetInstance) && (targetInstance as number) >= 0)
          )
            bad('margo:contactTargetInstance', 'an instance index of at least 0');
          let goal: Json;
          if (role === 'embedded' || targetModel === 'terrain') {
            if (targetModel !== undefined && targetModel !== 'terrain')
              bad('margo:contactTargetModel', 'terrain, or unset, on an embedded object');
            if (target !== undefined || surfaceTag !== undefined || targetInstance !== undefined)
              bad('margo:contactTarget', 'unset on a contact with the terrain (it has no objects)');
            return { model: 'terrain' };
          }
          if (targetModel !== undefined && (typeof targetModel !== 'string' || !targetModel.trim()))
            bad('margo:contactTargetModel', 'the contact name of another loaded model');
          if (surfaceTag !== undefined) {
            if (typeof surfaceTag !== 'string' || !surfaceTag.trim() || target !== undefined)
              bad(
                'margo:contactTargetSurface',
                'a surface class name (margo:surface of the receivers), without margo:contactTarget',
              );
            return { surface: surfaceTag, ...(targetModel === undefined ? {} : { model: targetModel }) };
          }
          if (typeof target !== 'string' || !target.trim())
            bad(
              'margo:contactTarget',
              'the unique name of the receiving mesh object, a margo:contactTargetSurface, or margo:contactTargetModel = terrain',
            );
          const index = targetModel === undefined ? namedMeshes.get(target as string) : undefined;
          if (targetModel !== undefined) goal = { model: targetModel, name: target };
          else if (index != null && index !== i) goal = { node: index };
          else if (index === undefined && lodGroups.has(target as string)) goal = { name: target };
          else return bad('margo:contactTarget', 'the unique name of another mesh in the model');
          if (targetInstance !== undefined) goal.instance = targetInstance;
          return goal;
        };
        const listed = record(margo?.contact) ? margo!.contact.instances : undefined;
        if (listed !== undefined) {
          const gpu = record(extensions.EXT_mesh_gpu_instancing) ? extensions.EXT_mesh_gpu_instancing : undefined;
          const attributes = record(gpu?.attributes) ? Object.values(gpu!.attributes as Json) : [];
          const rows = attributes.length
            ? (doc.accessors as Json[] | undefined)?.[attributes[0] as number]?.count
            : undefined;
          if (!Array.isArray(listed) || !Number.isSafeInteger(rows) || listed.length !== rows)
            bad(
              'extras.margo.contact.instances',
              `one entry per EXT_mesh_gpu_instancing row (${rows ?? 'the object is not instanced'})`,
            );
          const entries = listed as unknown[];
          const own = (entry: unknown) =>
            record(entry) && record((entry as Json).properties) ? ((entry as Json).properties as Json) : undefined;
          if (
            props['margo:contactPoints'] === undefined &&
            entries.every((entry) => own(entry) && own(entry)!['margo:contactPoints'] === undefined)
          ) {
            // Rows of intent: each row's receiver; the engine derives each row's points at its own pose.
            const rowTargets = entries.map((entry, at) => {
              const p = own(entry)!;
              if ((entry as Json).instance !== at || p['margo:contact'] !== role)
                bad(
                  'extras.margo.contact.instances',
                  `rows in instance order, each with its index and margo:contact = ${role} (row ${at})`,
                );
              return intentGoal(
                p['margo:contactTarget'],
                p['margo:contactTargetModel'],
                p['margo:contactTargetInstance'],
                p['margo:contactTargetSurface'],
                ` on instance ${at}`,
              );
            });
            margo!.contact = { mode: role, rowTargets };
          } else {
            const instances = entries.map((entry, at) => {
              const own = record(entry) && record(entry.properties) ? entry.properties : undefined;
              if (!own || (entry as Json).instance !== at || own['margo:contact'] !== role)
                bad(
                  'extras.margo.contact.instances',
                  `rows in instance order, each with its index and margo:contact = ${role} (row ${at})`,
                );
              return decode(
                own!['margo:contactPoints'],
                own!['margo:contactTarget'],
                own!['margo:contactTargetModel'],
                own!['margo:contactTargetInstance'],
                ` on instance ${at}`,
              );
            });
            // Flat contact tags kept from the first merged object must agree with instance 0.
            const first = (entries[0] as Json).properties as Json;
            for (const key of [
              'margo:contactPoints',
              'margo:contactTarget',
              'margo:contactTargetModel',
              'margo:contactTargetInstance',
            ])
              if (props[key] !== undefined && JSON.stringify(props[key]) !== JSON.stringify(first[key]))
                bad(key, 'unset, or in agreement with instance 0 of extras.margo.contact.instances');
            margo!.contact = { mode: role, instances };
          }
        } else if (points === undefined) {
          const count = props['margo:contactCount'];
          if (
            count !== undefined &&
            !(Number.isSafeInteger(count) && (count as number) >= 1 && (count as number) <= MAX_CONTACT_POINTS)
          )
            bad('margo:contactCount', `a whole number of contact points from 1 to ${MAX_CONTACT_POINTS}`);
          margo!.contact = {
            mode: role,
            target: intentGoal(target, targetModel, targetInstance, props['margo:contactTargetSurface'], ''),
            ...(count === undefined ? {} : { count }),
          };
        } else margo!.contact = { mode: role, samples: decode(points, target, targetModel, targetInstance, '') };
      }
    }
    // A moving part's travel (FORMAT.md, Contact intent): the KHR/OMI joint-limit vocabulary, one local axis and a range.
    const joint = props['margo:joint'];
    if (
      joint !== undefined ||
      props['margo:jointAxis'] !== undefined ||
      props['margo:jointRange'] !== undefined ||
      props['margo:jointGuide'] !== undefined
    ) {
      const axis = props['margo:jointAxis'] ?? 0,
        range = props['margo:jointRange'],
        guide = props['margo:jointGuide'];
      if (!record(margo?.contact) || (joint !== 'slide' && joint !== 'hinge'))
        bad('margo:joint', 'slide or hinge, on an object with margo:contact');
      if (axis !== 0 && axis !== 1 && axis !== 2) bad('margo:jointAxis', '0, 1 or 2 (the local X, Y or Z axis)');
      if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || !(range[0] < range[1]))
        bad('margo:jointRange', 'a [min, max] pair, min below max (metres for slide, radians for hinge)');
      if (guide !== undefined && (typeof guide !== 'string' || !guide.trim()))
        bad('margo:jointGuide', 'the name of the guide the part keeps its contact with');
      const [min, max] = range as number[];
      (margo!.contact as Json).travel = { type: joint, axis, min, max, ...(guide === undefined ? {} : { guide }) };
    }
    // No asset carries its own embed depth: an embedded object is met within the engine's one band (GROUND_EMBED_MAX).
    if (props['margo:embed'] !== undefined)
      bad('margo:embed', "unset: the engine's one embed band applies to every embedded object");
    if (
      role !== 'supported' &&
      role !== 'attached' &&
      role !== 'rolling' &&
      role !== 'embedded' &&
      (points !== undefined || target !== undefined || targetModel !== undefined || targetInstance !== undefined)
    )
      bad('margo:contactTarget', 'on a supported, attached or embedded object');
    if (role !== 'rolling')
      for (const key of ['margo:contactSurface', 'margo:treads', 'margo:axle'])
        if (props[key] !== undefined) bad(key, 'on an object with margo:contact = rolling');
    const surface = props['margo:surface'];
    if (surface !== undefined) {
      if (typeof surface !== 'string' || !surface.trim() || node.mesh === undefined)
        bad('margo:surface', 'a surface class name such as rail, floor or deck, on a mesh object');
      margo!.surface = surface;
    }
    if (Object.keys(extensions).length) node.extensions = extensions;
  }
  const used: string[] = [],
    root: Json = record(doc.extensions) ? { ...doc.extensions } : {};
  if (shapeList.length) {
    root.KHR_implicit_shapes = { ...shapesRoot, shapes: shapeList };
    used.push('KHR_implicit_shapes');
  }
  const hasPhysics = nodes.some((node) => record(node.extensions) && node.extensions.KHR_physics_rigid_bodies);
  if (hasPhysics) {
    root.KHR_physics_rigid_bodies = {
      ...physicsRoot,
      ...(materialList.length ? { physicsMaterials: materialList } : {}),
    };
    used.push('KHR_physics_rigid_bodies');
  }
  if (lightList.length) {
    root.KHR_lights_punctual = { lights: lightList };
    used.push('KHR_lights_punctual');
  }
  if (cameraList.length)
    doc.cameras = [...((doc.cameras as Json[] | undefined) ?? []), ...cameraList] as GLTFDocument['cameras'];
  if (used.length) {
    doc.extensions = root;
    doc.extensionsUsed = [...new Set([...((doc.extensionsUsed as string[] | undefined) ?? []), ...used])];
  }
  return {
    scripts,
    hasPhysics,
    hasLights: lightList.length > 0,
    ...(cameraList.length ? { camera: activeCamera ?? firstCamera } : {}),
  };
}

/**
 * What a library asset may hold beyond its geometry, materials and levels of detail (FORMAT.md of @margoengine/blender,
 * "Library assets: what an asset may and may not hold"): the `margo:` tags of contact intent, declared joint travel,
 * colliders and physical properties, lamps, and export hints. Every other `margo:` tag fails.
 */
export const ASSET_ALLOWED_TAGS: readonly string[] = Object.freeze([
  'margo:collider',
  'margo:contact',
  'margo:contactTarget',
  'margo:contactTargetModel',
  'margo:contactTargetInstance',
  'margo:contactTargetSurface',
  'margo:contactCount',
  'margo:contactFaces',
  'margo:contactSurface',
  'margo:treads',
  'margo:axle',
  'margo:surface',
  'margo:cloth',
  'margo:joint',
  'margo:jointAxis',
  'margo:jointRange',
  'margo:jointGuide',
  'margo:body',
  'margo:trigger',
  'margo:mass',
  'margo:density',
  'margo:friction',
  'margo:restitution',
  'margo:size',
  'margo:light',
  'margo:color',
  'margo:intensity',
  'margo:range',
  'margo:inner_cone',
  'margo:outer_cone',
  'margo:lod_coverage',
  'margo:lightmapSize',
  'margo:convexPartOf',
  'margo:option',
  'margo:stretch',
  'margo:shift',
]);
/** The tags a library asset must not hold, each with the finding code it raises (FORMAT.md, as above). */
export const ASSET_FORBIDDEN_TAGS: Readonly<Record<string, AssetRuleCode>> = Object.freeze({
  'margo:contactPoints': 'asset-contact-points',
  'margo:embed': 'asset-seating-nudge',
  'margo:ccd': 'asset-solver-tuning',
  'margo:ccdEveryStep': 'asset-solver-tuning',
  'margo:linearVelocity': 'asset-per-film-value',
  'margo:angularVelocity': 'asset-per-film-value',
  'margo:script': 'asset-per-film-value',
  'margo:camera': 'asset-per-film-value',
  'margo:yfov': 'asset-per-film-value',
  'margo:ymag': 'asset-per-film-value',
  'margo:aspect': 'asset-per-film-value',
  'margo:znear': 'asset-per-film-value',
  'margo:zfar': 'asset-per-film-value',
  'margo:active': 'asset-per-film-value',
});
/** Why a library asset fails {@link assetRuleFindings}. */
export type AssetRuleCode =
  | 'asset-unknown-tag'
  | 'asset-contact-points'
  | 'asset-seating-nudge'
  | 'asset-solver-tuning'
  | 'asset-per-film-value'
  | 'asset-keyframed-motion'
  | 'asset-sim-bake'
  | 'asset-lod-receiver';
/** One thing a library asset holds that it must not. */
export interface AssetRuleFinding {
  readonly code: AssetRuleCode;
  /** The node (or `scene`) holding it. */
  readonly node: string;
  /** The tag, or the animated path (`translation`, `weights`). */
  readonly what: string;
  readonly message: string;
}
const ruleAllowed = new Set(ASSET_ALLOWED_TAGS);
const ruleReason: Record<AssetRuleCode, string> = {
  'asset-unknown-tag': 'is not in the asset vocabulary; remove it or add it to the format with its engine reader',
  'asset-contact-points': 'bakes contact points; declare contact intent and the engine derives the points',
  'asset-seating-nudge': 'nudges the seating; the engine seats every part along gravity with one embed band',
  'asset-solver-tuning': 'tunes the solver; solver settings belong to the scene, not the asset',
  'asset-per-film-value': "is one film's value (a shot, a start state or a script); the film's data sets it",
  'asset-keyframed-motion':
    'moves a part by keyframes; declare a joint and the engine drives it from the vehicle state',
  'asset-sim-bake': 'is a baked simulation; the engine simulates it',
  'asset-lod-receiver':
    'is a receiver drawn at one level of detail only, named from outside that level: whenever the two parts draw different levels it is not drawn; name its levels <name>_lod0, <name>_lod1, ... and target <name>',
};

/**
 * The library asset rule (FORMAT.md of @margoengine/blender, "Library assets"): everything `document` holds that a
 * library asset must not, as coded findings, empty when it passes. It reads the tags as exported (flat `margo:`
 * extras) or as {@link resolveMargoTags} left them, so it checks a file before load and a loaded model's `asset.doc`
 * alike. Forbidden: a `margo:` tag outside {@link ASSET_ALLOWED_TAGS}, baked contact points, seating nudges, solver
 * tuning, one film's values (shots, start velocities, scripts), keyframes moving a part (translation, rotation or
 * scale of any node but a skin's joints: a rigid-body bake included) and morph weights animated on a mesh without a
 * skin (a cloth or fluid bake), and a contact receiver inside one level of a level-of-detail group (`<base>_lod0`,
 * `<base>_lod1`, ...) named from outside that level, which is not drawn whenever the two draw different levels
 * (`asset-lod-receiver`; target the receiver's own levels by their `<name>` instead). A character's skeletal and facial
 * clips pass.
 *
 * @example
 * const doc = { nodes: [{ name: 'Door', extras: { 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } }] };
 * console.log(assetRuleFindings(doc).map((f) => f.code)); // ['asset-contact-points']
 */
export function assetRuleFindings(document: GLTFDocument): AssetRuleFinding[] {
  const doc = document as GLTFDocument & Json,
    nodes = (Array.isArray(doc.nodes) ? doc.nodes : []) as Json[],
    findings: AssetRuleFinding[] = [];
  const add = (code: AssetRuleCode, node: string, what: string) =>
    findings.push({ code, node, what, message: `${node}: '${what}' ${ruleReason[code]}` });
  const tags = (holder: Json, node: string, scene = false) => {
    const extras = record(holder.extras) ? holder.extras : {};
    const margo = record(extras.margo) ? extras.margo : {};
    const rows = record(margo.contact) && Array.isArray(margo.contact.instances) ? margo.contact.instances : [];
    const sets = [
      extras,
      record(margo.properties) ? margo.properties : {},
      ...rows.map((r) => (record(r) && record(r.properties) ? r.properties : {})),
    ];
    const seen = new Set<string>();
    for (const set of sets)
      for (const key of Object.keys(set)) {
        if (!key.startsWith('margo:') || seen.has(key)) continue;
        seen.add(key);
        const forbidden = ASSET_FORBIDDEN_TAGS[key];
        if (forbidden) add(forbidden, node, key);
        else if (scene ? key !== 'margo:contactModel' && key !== 'margo:variants' : !ruleAllowed.has(key)) add('asset-unknown-tag', node, key);
      }
    if (!seen.has('margo:contactPoints') && record(margo.contact) && margo.contact.samples !== undefined)
      add('asset-contact-points', node, 'margo:contactPoints');
  };
  tags(doc, 'scene', true);
  for (const [i, scene] of ((Array.isArray(doc.scenes) ? doc.scenes : []) as Json[]).entries())
    tags(scene, typeof scene.name === 'string' ? `scene '${scene.name}'` : `scene ${i}`, true);
  const nameOf = (i: number) => (typeof nodes[i]?.name === 'string' ? (nodes[i].name as string) : `node ${i}`);
  const skinJoints = new Set<number>();
  for (const skin of (Array.isArray(doc.skins) ? doc.skins : []) as Json[])
    for (const j of Array.isArray(skin.joints) ? skin.joints : []) if (typeof j === 'number') skinJoints.add(j);
  for (const [i, node] of nodes.entries()) {
    tags(node, nameOf(i));
    if (typeof node.camera === 'number') add('asset-per-film-value', nameOf(i), 'camera');
  }
  // A receiver inside one member of a level-of-detail group (`<base>_lod0`, `<base>_lod1`, ...: lodSwitch draws one at
  // a time), named by a contact from outside that member (a wire of one track part on a mast of the next): unresolved
  // whenever the two draw different levels (FORMAT.md, Receivers across levels). A target naming the group, `{ name }`,
  // follows the drawn level and passes.
  const parentOf = new Map<number, number>(),
    byName = new Map<string, number>(),
    levels = new Map<string, Set<number>>();
  for (const [i, node] of nodes.entries()) {
    for (const c of Array.isArray(node.children) ? node.children : []) if (typeof c === 'number') parentOf.set(c, i);
    if (typeof node.name !== 'string') continue;
    byName.set(node.name, byName.has(node.name) ? -1 : i);
    const lod = /^(.+)_lod(\d+)$/.exec(node.name);
    if (lod) (levels.get(lod[1]) ?? levels.set(lod[1], new Set()).get(lod[1])!).add(Number(lod[2]));
  }
  const member = (i: number) => {
    const lod = typeof nodes[i]?.name === 'string' ? /^(.+)_lod(\d+)$/.exec(nodes[i].name as string) : null;
    return !!lod && levels.get(lod[1])!.has(0) && levels.get(lod[1])!.has(1);
  };
  const within = (i: number, ancestor: number) => {
    for (let at: number | undefined = i; at !== undefined; at = parentOf.get(at)) if (at === ancestor) return true;
    return false;
  };
  const receivers = (value: unknown, into: unknown[]) => {
    if (Array.isArray(value)) for (const v of value) receivers(v, into);
    else if (record(value)) {
      if (value.model !== undefined) return into;
      if (value.node !== undefined) into.push(value.node);
      else for (const v of Object.values(value)) receivers(v, into);
    }
    return into;
  };
  for (const [i, node] of nodes.entries()) {
    const extras = record(node.extras) ? node.extras : {},
      margo = record(extras.margo) ? extras.margo : {};
    const flat = extras['margo:contactTarget'],
      models = extras['margo:contactTargetModel'];
    const named = (Array.isArray(flat) ? flat : [flat]).filter(
      (n, k) => (Array.isArray(models) ? models[k] : models) === undefined,
    );
    const seen = new Set<number>();
    for (const ref of [...named, ...receivers(margo.contact, [])]) {
      const t = typeof ref === 'number' ? ref : typeof ref === 'string' ? (byName.get(ref) ?? -1) : -1;
      if (t < 0 || seen.has(t)) continue;
      seen.add(t);
      for (let at: number | undefined = t; at !== undefined; at = parentOf.get(at))
        if (member(at)) {
          if (!within(i, at)) add('asset-lod-receiver', nameOf(i), nameOf(t));
          break;
        }
    }
  }
  const reported = new Set<string>();
  for (const animation of (Array.isArray(doc.animations) ? doc.animations : []) as Json[])
    for (const channel of (Array.isArray(animation.channels) ? animation.channels : []) as Json[]) {
      const target = record(channel.target) ? channel.target : {};
      const i = target.node, path = String(target.path);
      // A channel with no node (KHR_animation_pointer drives any property by a JSON pointer: a transform, a light, a
      // material) is keyframed motion the node check cannot see; it fails closed rather than passing unread.
      if (typeof i !== 'number') {
        const ext = record(target.extensions) && record(target.extensions.KHR_animation_pointer) ? target.extensions.KHR_animation_pointer : {},
          pointer = typeof ext.pointer === 'string' ? ext.pointer : path,
          key = `pointer ${pointer}`;
        if (!reported.has(key)) reported.add(key), add('asset-keyframed-motion', 'scene', pointer);
        continue;
      }
      const code: AssetRuleCode | undefined =
        path === 'weights'
          ? typeof nodes[i]?.skin === 'number'
            ? undefined
            : 'asset-sim-bake'
          : skinJoints.has(i)
            ? undefined
            : 'asset-keyframed-motion';
      const key = `${code} ${i} ${path}`;
      if (code && !reported.has(key)) reported.add(key), add(code, nameOf(i), path);
    }
  return findings;
}
