// @margoengine/blender/components: tagged `margo:` custom properties of a static .margo scene become glTF PBR colliders,
// physics bodies, punctual lights and named scripts on load, as Godot's and Unity's import pipelines read tagged
// objects. The tags become KHR_implicit_shapes, KHR_physics_rigid_bodies, KHR_lights_punctual and glTF cameras in the
// decoded document, so glTF PBR's own readers (`applyGLTFPhysics`, `applyGLTFLights`, `viewGLTFCamera`) do the rest.
// The add-on writes the tags itself for Blender's lights and cameras, so a lit, framed scene opens as authored.
import type { EngineKernel } from '@margoengine/core';
import {
  parsePreparedPBR,
  type GLTFDocument,
  type GLTFLightReceiver,
  type PBRModel,
} from '@margoengine/gltf/pbr-model';
import type { GLTFPhysics, GLTFPhysicsOptions } from '@margoengine/gltf/physics';
import { readResponse } from '../../shared/loading.js';
import { captureScene } from '../../shared/scene-scope.js';
import { decodeImages, maxBytes } from './container.js';
import { decodeMargo, type MargoAsset, type MargoOptions } from './index.js';

type Json = Record<string, unknown>;
type Vec3 = [number, number, number];
type Properties = Readonly<Record<string, string | number | boolean | readonly number[]>>;

/** What a script is given for one tagged object. */
export interface MargoScriptContext {
  /** The object's scene node in the model. */
  readonly node: PBRModel['nodes'][number];
  /** Its index in `model.asset.doc.nodes`. */
  readonly nodeIndex: number;
  /** Every `margo:` property of the object, as exported. */
  readonly properties: Properties;
  readonly model: PBRModel;
  /** The physics of the scene, when any object has a collider or body. */
  readonly physics?: GLTFPhysics;
}
/** A script: runs once per object that names it, after physics and lights; may return a cleanup that `dispose` calls. */
export type MargoScript = (context: MargoScriptContext) => void | (() => void);
/** One `margo:script` use, found without a GPU. */
export interface MargoScriptUse {
  readonly name: string;
  readonly nodeIndex: number;
  readonly properties: Properties;
}
/** The document with the components as glTF extensions, and the scripts it names. */
export interface MargoComponentsDocument {
  /** A copy of the asset's document: tagged nodes carry KHR_physics_rigid_bodies and KHR_lights_punctual; added
   * collider nodes (one per offset collider) follow the exported nodes. */
  readonly document: GLTFDocument;
  readonly scripts: readonly MargoScriptUse[];
  /** True when any object has a collider, body or trigger. */
  readonly hasPhysics: boolean;
  /** True when any object is a light. */
  readonly hasLights: boolean;
  /** The node index of the camera the scene opens with (the one tagged `margo:active`, else the first), if any. */
  readonly camera?: number;
}
/** Options of {@link parseMargoComponents} and {@link loadMargoComponents}. */
export interface MargoComponentsOptions extends MargoOptions {
  signal?: AbortSignal;
  /** Scripts by the names `margo:script` uses. A name not here is an error. */
  scripts?: Readonly<Record<string, MargoScript>>;
  /** Passed to `applyGLTFPhysics`: the world to add to (default a new one on the engine). */
  physics?: GLTFPhysicsOptions['physics'];
  /** Passed to `applyGLTFLights`: the @margoengine/clustered instance for point and spot lights, and the exposure. */
  clustered?: GLTFLightReceiver;
  exposure?: number;
  /** Views through the scene's camera ({@link MargoComponentsDocument.camera}) when it has one (default true). */
  view?: boolean;
}
/** A loaded scene with its components. */
export interface MargoScene {
  readonly model: PBRModel;
  /** The scene's physics, when any object has a collider, body or trigger. */
  readonly physics?: GLTFPhysics;
  /** Runs the scripts' cleanups, removes the lights from `clustered`, the bodies, then the model. */
  dispose(): void;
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
      const identical = value === other || (
        Array.isArray(value) && Array.isArray(other) && value.length === other.length &&
        value.every((item, i) => item === other[i])
      );
      if (!identical) bad(key, 'in agreement with the copy in extras.margo.properties');
    }
    properties[key] = value;
    delete extras[key];
  }
  return extras.margo = { ...metadata, properties };
}

/** The local box of a mesh's decoded vertices (80-byte layout: position at float 0). */
function meshBounds(geometry: MargoAsset['geometry'][number]): [Vec3, Vec3] {
  const min: Vec3 = [Infinity, Infinity, Infinity],
    max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { vertices } of geometry)
    for (let i = 0; i < vertices.length; i += 20)
      for (let axis = 0; axis < 3; axis++) {
        const v = vertices[i + axis];
        if (v < min[axis]) min[axis] = v;
        if (v > max[axis]) max[axis] = v;
      }
  return [min, max];
}

/**
 * Turns the `margo:` tags of a decoded static scene into glTF extensions, without a GPU (FORMAT.md, "Components").
 * Throws a TypeError naming the object for a tag it cannot read.
 *
 * @example
 * const { document, scripts } = margoComponents(decodeMargo(bytes));
 * console.log(document.extensions?.KHR_implicit_shapes, scripts.map((s) => s.name));
 */
export function margoComponents(asset: MargoAsset): MargoComponentsDocument {
  const doc = structuredClone(asset.document) as GLTFDocument & Json,
    nodes = doc.nodes as Json[],
    count = nodes.length,
    existing = record(doc.extensions) ? doc.extensions : {},
    shapesRoot = record(existing.KHR_implicit_shapes) ? existing.KHR_implicit_shapes : {},
    physicsRoot = record(existing.KHR_physics_rigid_bodies) ? existing.KHR_physics_rigid_bodies : {},
    shapeList: Json[] = Array.isArray(shapesRoot.shapes) ? [...shapesRoot.shapes] : [],
    materialList: Json[] = Array.isArray(physicsRoot.physicsMaterials) ? [...physicsRoot.physicsMaterials] : [],
    lightList: Json[] = [],
    cameraList: Json[] = [],
    scripts: MargoScriptUse[] = [];
  const contactRoles = new Set(['fixed', 'supported', 'attached', 'dynamic']);
  const namedMeshes = new Map<string, number | null>();
  for (const [index, entry] of nodes.entries()) {
    if (typeof entry.name === 'string' && typeof entry.mesh === 'number')
      namedMeshes.set(entry.name, namedMeshes.has(entry.name) ? null : index);
  }
  const cameraBase = Array.isArray(doc.cameras) ? doc.cameras.length : 0;
  let activeCamera: number | undefined, firstCamera: number | undefined;
  for (let i = 0; i < count; i++) {
    const node = nodes[i],
      name = typeof node.name === 'string' ? node.name : `node ${i}`,
      bad = (key: string, need: string): never => {
        throw new TypeError(
          `Object '${name}': '${key}' must be ${need}; fix the custom property in Blender and re-export`,
        );
      },
      margo = componentMetadata(node, bad),
      props = (record(margo?.properties) ? margo.properties : {}) as Properties,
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
      if (!Array.isArray(value) || value.length !== 3 || !value.every(v => typeof v === 'number' && Number.isFinite(Math.fround(v))))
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
    if (convexParts !== undefined &&
        (shape !== 'decomposition' || trigger || !Array.isArray(convexParts) ||
          !convexParts.length || convexParts.length > 1024 || new Set(convexParts).size !== convexParts.length ||
          convexParts.some(mesh => !Number.isSafeInteger(mesh) || !asset.geometry[mesh] || mesh === node.mesh)))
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
      const [min, max] = meshBounds(asset.geometry[node.mesh as number]),
        extent = [0, 1, 2].map((a) => max[a] - min[a]) as Vec3,
        center = [0, 1, 2].map((a) => (max[a] + min[a]) / 2) as Vec3,
        size = list('margo:size', shape === 'box' ? 3 : shape === 'sphere' ? 1 : 2);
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
          ...(body === 'kinematic' ? { isKinematic: true } : {
              ...(mass === undefined ? {} : { mass }),
              ...(ccd === undefined ? {} : {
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
    const target = props['margo:contactTarget'], points = props['margo:contactPoints'];
    if (role) {
      const ownBoundary = role === 'dynamic' ? shape === 'hull' || shape === 'decomposition' : shape === 'mesh';
      if (trigger || node.mesh === undefined || !margo || !ownBoundary)
        bad('margo:contact', role === 'dynamic' ? 'on an object with its own hull or decomposition collider' : 'on an object with its own mesh collider');
      if (role === 'dynamic') {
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
        const targetIndex = typeof target === 'string' && target ? namedMeshes.get(target) : undefined;
        if (targetIndex == null || targetIndex === i)
          bad('margo:contactTarget', 'the unique name of another mesh in the model');
        if (!Array.isArray(points) || !points.length || points.length % 6 || !points.every(Number.isFinite))
          bad('margo:contactPoints', 'one or more position and direction triples');
        const values = points as readonly number[];
        const samples = [];
        for (let k = 0; k < values.length; k += 6) {
          const direction = values.slice(k + 3, k + 6);
          if (Math.abs(Math.hypot(...direction) - 1) > 1e-5) bad('margo:contactPoints', 'unit contact directions');
          let sample;
          for (const [primitive, part] of asset.geometry[node.mesh as number].entries()) {
            const { vertices } = part;
            for (let j = 0; j < vertices.length; j += 20) {
              if (vertices[j] === Math.fround(values[k]) && vertices[j+1] === Math.fround(values[k+1]) && vertices[j+2] === Math.fround(values[k+2])) {
                sample = { primitive, vertex: j / 20, target: { node: targetIndex }, direction };
                break;
              }
            }
            if (sample) break;
          }
          if (!sample) bad('margo:contactPoints', 'positions of exported mesh vertices');
          samples.push(sample);
        }
        margo!.contact = { mode: role, samples };
      }
    }
    if (role !== 'supported' && role !== 'attached' && (points !== undefined || target !== undefined))
      bad('margo:contactTarget', 'on a supported or attached object');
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
    root.KHR_physics_rigid_bodies = { ...physicsRoot, ...(materialList.length ? { physicsMaterials: materialList } : {}) };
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
    document: doc,
    scripts,
    hasPhysics,
    hasLights: lightList.length > 0,
    ...(cameraList.length ? { camera: activeCamera ?? firstCamera } : {}),
  };
}

/**
 * Decodes static `.margo` bytes, attaches the scene (WebGPU only) and its components: bodies and colliders through
 * `applyGLTFPhysics` (loads @margoengine/physics, only when an object has one), lights through `applyGLTFLights` (the
 * first directional light becomes the engine's light; point and spot lights need `clustered`), then each named script.
 * A script name missing from `scripts` fails before any GPU work. Aborting `signal` rejects with its reason.
 *
 * @example
 * const scene = await parseMargoComponents(engine, bytes, { scripts: { spin: ({ node }) => void node } });
 * scene.physics?.physics.step();
 */
export async function parseMargoComponents(
  engine: EngineKernel,
  input: ArrayBuffer | ArrayBufferView,
  { signal, maxNodes, scripts = {}, physics, clustered, exposure, view = true }: MargoComponentsOptions = {},
): Promise<MargoScene> {
  signal?.throwIfAborted();
  // The model, its lights and what its scripts make are built after the awaits below: they go in the scene this call
  // started in (KB-OWN-BLEND2). The physics world follows the model's scene.
  const scope = captureScene(engine),
    asset = decodeMargo(input, { maxNodes }),
    parts = margoComponents(asset);
  for (const use of parts.scripts)
    if (typeof scripts[use.name] !== 'function')
      throw new TypeError(
        `Object '${(parts.document.nodes![use.nodeIndex] as Json).name}': script '${use.name}' is not registered; pass it in the scripts option`,
      );
  const images = await decodeImages(asset.images, signal),
    cleanups: (() => void)[] = [];
  let model: PBRModel | undefined, world: GLTFPhysics | undefined;
  const dispose = () => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    world?.dispose();
    model?.dispose();
  };
  try {
    signal?.throwIfAborted();
    try {
      model = scope.run(() => parsePreparedPBR(engine, parts.document, asset.geometry, images, { maxNodes }));
    } catch (error) {
      for (const image of images) image.close();
      throw error;
    }
    if (parts.hasPhysics) {
      const { applyGLTFPhysics } = await import('@margoengine/gltf/physics');
      world = await applyGLTFPhysics(model, { physics });
      signal?.throwIfAborted();
    }
    if (parts.hasLights) {
      const { applyGLTFLights } = await import('@margoengine/gltf/pbr');
      const lit = model;
      cleanups.push(scope.run(() => applyGLTFLights(lit, { clustered, exposure })));
      signal?.throwIfAborted();
    }
    if (view && parts.camera !== undefined) {
      const { viewGLTFCamera } = await import('@margoengine/gltf/pbr');
      signal?.throwIfAborted();
      viewGLTFCamera(model, model.cameras.find((camera) => camera.nodeIndex === parts.camera)!);
    }
    const built = model;
    for (const use of parts.scripts) {
      const cleanup = scope.run(() =>
        scripts[use.name]({
          node: built.nodes[use.nodeIndex],
          nodeIndex: use.nodeIndex,
          properties: use.properties,
          model: built,
          physics: world,
        }),
      );
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return { model, physics: world, dispose };
}

/**
 * Fetches a static .margo file over HTTP(S) through `fetch` (default `globalThis.fetch`) and loads it like
 * parseMargoComponents.
 *
 * @example
 * const scene = await loadMargoComponents(engine, '/level.margo', { scripts: { door: openOnTouch } });
 */
export async function loadMargoComponents(
  engine: EngineKernel,
  url: string | URL,
  { fetch: get = globalThis.fetch, ...options }: MargoComponentsOptions & { fetch?: typeof fetch } = {},
): Promise<MargoScene> {
  options.signal?.throwIfAborted();
  const scope = captureScene(engine),
    target = new URL(url, globalThis.location?.href);
  if (!['http:', 'https:'].includes(target.protocol))
    throw new TypeError(
      '.margo URL must use HTTP(S); pass an http: or https: URL, or read the file yourself and call parseMargoComponents',
    );
  const bytes = await readResponse(await get(target, { signal: options.signal }), {
    maxBytes,
    signal: options.signal,
    label: '.margo download',
  });
  // Parsed in the scene this call started in, not the one active once the download is done.
  return scope.run(() => parseMargoComponents(engine, bytes, options));
}
