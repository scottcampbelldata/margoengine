// Last Train's asset explainers (shots.md C4a to C20): the stone-and-timber and machines lanes' Blender exports, each a
// moving shot of its own footage. Those that belong in the landscape play inside the film's own valley (last-train.html
// ?explainer=<id>: the real terrain, sky, sun and structures, placed by each asset's `root_gltf` or on our line); the
// studio ones (C15's machine room, C16's silhouette) play on last-train-explainers.html?explainer=<id> before a dark
// house-look backdrop. last-train-full.js EXPLAINER_IDS splices them into the full cut. Every member is wired by the
// name the assets document (alpine-railway/explainers/stone-timber/LABEL.md, source/viaduct-fit.json and gallery-fit.json,
// the machines lane's notes); the simulations are the physics and weather packages' own: C4f and C5 on masonryArch and
// sandBox, C9's inrush on the shallow-water solver with sediment, C10's avalanche over the gallery, C12's plume on the
// GPU particles, C20's snow cover and snowfall; C15's shell an x-ray (gltf/ghost). The timing is engine-free and
// tested (last-train-motion.js); the scenes
// are not yet seen on a render (the dev PC), so each needs its first look.
import { loadMargo } from '@margoengine/blender';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { bindGLTFCollisionSurfaces } from '@margoengine/gltf/physics';
import { Physics } from '@margoengine/physics';
import { bindTerrainContacts } from '@margoengine/terrain/contact';
import { hideInstances, instancing } from '@margoengine/gltf/pbr-instancing';
import { NodeRig, getSceneBounds, getSceneExtent, nodeOrigin } from '@margoengine/gltf/scene';
import {
  axisAngleToQuaternion,
  conjugateQuaternion,
  multiplyQuaternions,
  rotateByQuaternion,
} from '@margoengine/math/quat';
import { Material, createMesh } from '@margoengine/materials';
import { loadLibraryAsset } from '@margoengine/scenes/library';
import { HOUSE, houseLabels } from './last-train-graphics.js';
import { buildSchedule, clockHands, galleryGround, inrushDischarge, picked, rootPose } from './last-train-motion.js';

const LIBRARY = new URL('/asset-library/', globalThis.location?.href ?? 'http://localhost/');
const STONE = 'alpine-railway/explainers/stone-timber/',
  MACHINES = 'alpine-railway/explainers/machines/',
  TRAIN = 'showcase-films/last-tram-2/train/train-film/train-lod0.glb',
  STUDIO_SET = 'showcase-films/last-train/studio/studio-set.glb';
const file = (path) => new URL(path, LIBRARY).href;

/** Span 06 of viaduct_0, the arch C4f closes and C5 drops (stone-timber/source/viaduct-fit.json `arch`), metres. */
export const ARCH = Object.freeze({ intrados: 6.492, ring: 0.85, width: 5.0, courses: 23, keystone: 11 });
/**
 * The C10 gallery on our line (LABEL.md: chainage 100 to 160, an uphill wall, a roof falling 1:6 to the valley, earth
 * cover graded into the slope): its across-track reach from the centreline (+ uphill) and its roof's height over the rail.
 * The roof's figures are read off the description; check them against the asset on its first look.
 */
export const GALLERY = Object.freeze({ from: 100, to: 160, inner: -2.5, outer: 6.5, roof: 6.8, fall: 1 / 6 });

/**
 * Each explainer: its footage length (seconds, at least what the full cut takes of it); `where` it plays ('valley' in
 * the film, 'studio' on its own page); the assets it loads (`[lane, id]`: the asset's own folder `<lane><id>/`, whose
 * asset.json manifest lists its parts and data, @margoengine/scenes/library); where it
 * stands (`anchor`: 'root' its JSON's root_gltf, or a place on our line or in the valley); valley structures it hides;
 * the camera's orbit about the members `focus` picks (start angle, turn a second, distance and height in focus radii,
 * fov); and `play`, its motion. Names in RegExps are the assets' node names.
 */
export const EXPLAINERS = {
  'c4a-centring': {
    seconds: 42,
    where: 'valley',
    assets: [[STONE, 'c4a-centring']],
    anchor: 'root',
    hide: [/^viaduct_0_spans/],
    orbit: [0.6, 0.012, 1.7, 0.35, 40],
    play: 'build',
  },
  'c4b-hat': {
    seconds: 34,
    where: 'valley',
    assets: [
      [STONE, 'c4a-centring'],
      [STONE, 'c4b-felt-hat'],
    ],
    anchor: 'root',
    hide: [/^viaduct_0_spans/],
    focus: [/^hat_rest$/],
    orbit: [0.4, 0.02, 4, 0.5, 35],
    play: 'hat',
  },
  'c4c-curved-viaduct': {
    seconds: 21,
    where: 'valley',
    assets: [[STONE, 'c4c-curved-viaduct-portal']],
    anchor: { gorge: 520 },
    orbit: [2.2, 0.01, 1.4, 0.3, 40],
  },
  'c4d-pier': {
    seconds: 15,
    where: 'valley',
    assets: [[STONE, 'c4d-pier-in-progress']],
    anchor: { gorge: 140 },
    orbit: [1, 0.015, 1.6, 0.45, 40],
    play: 'pier',
  },
  'c4e-timber-yard': {
    seconds: 18,
    where: 'valley',
    assets: [[STONE, 'c4e-timber-yard']],
    anchor: { line: 790, out: 22 },
    orbit: [0.3, 0.02, 1.5, 0.5, 40],
    play: 'yard',
  },
  'c4f-arch-stones': {
    seconds: 27,
    where: 'valley',
    assets: [
      [STONE, 'c4a-centring'],
      [STONE, 'c4f-arch-stones'],
    ],
    anchor: 'root',
    hide: [/^viaduct_0_spans/],
    focus: [/^arch_ring$|^centring_upper$/],
    orbit: [0.8, 0.012, 1.8, 0.3, 40],
    play: 'arch',
  },
  'c5-arch-collapse': {
    seconds: 23,
    where: 'valley',
    assets: [[STONE, 'c4f-arch-stones']],
    anchor: 'root',
    hide: [/^viaduct_0_spans/],
    orbit: [1.3, 0.01, 2, 0.2, 40],
    play: 'collapse',
  },
  'c7-church': {
    seconds: 19,
    where: 'valley',
    assets: [[STONE, 'c7-village-church']],
    anchor: { station: [-70, 45] },
    orbit: [0, 0.03, 2.2, 0.3, 40],
    play: 'levels',
  },
  'c8-tunnelling': {
    seconds: 71,
    where: 'valley',
    assets: [[MACHINES, 'c8-tunnelling-rig']],
    anchor: { line: 1320, out: 0 },
    hide: [/^tunnel_0_(lining|rock)$/],
    portal: 4,
    orbit: [0.5, 0.01, 1.3, 0.2, 45],
    play: 'drills',
  },
  'c9-summit-tunnel': {
    seconds: 53,
    where: 'valley',
    assets: [[MACHINES, 'c9-fault-timbering']],
    anchor: { line: 1320, out: 0 },
    hide: [/^tunnel_0_(lining|rock)$/],
    portal: 4,
    focus: [/^C9_InrushSource$/],
    orbit: [0.4, 0.01, 10, 0.25, 50],
    play: 'inrush',
  },
  'c10-gallery': {
    seconds: 13,
    where: 'valley',
    assets: [[STONE, 'c10-avalanche-gallery']],
    anchor: 'root',
    masts: true,
    orbit: [1.4, 0.015, 1.3, 0.45, 40],
    play: 'avalanche',
  },
  'c12-plough': {
    seconds: 26,
    where: 'valley',
    assets: [[MACHINES, 'c12-rotary-plough']],
    anchor: { line: 230, out: 0 },
    focus: [/^C12_Chute_Exit$/, /wheel/i],
    orbit: [0.9, 0.015, 2.5, 0.25, 40],
    play: 'plough',
  },
  'c14-hydro': {
    seconds: 23,
    where: 'valley',
    assets: [[MACHINES, 'c14-hydro-chain']],
    anchor: { station: [520, -260] },
    hideAsset: [/808/],
    orbit: [0.2, 0.01, 1.2, 0.5, 40],
    play: 'hydro',
  },
  'c15-machine-room': {
    seconds: 10,
    where: 'studio',
    assets: [[MACHINES, 'c15-loco-equipment']],
    train: true,
    shadows: { colored: true },
    orbit: [1.2, 0.03, 2.2, 0.35, 38],
  },
  'c16-articulated': {
    seconds: 31,
    where: 'studio',
    assets: [[MACHINES, 'c16-articulated-loco']],
    orbit: [0.4, 0.02, 1.6, 0.6, 38],
  },
  'c17-clock': {
    seconds: 14,
    where: 'valley',
    assets: [[STONE, 'c17-station-clock']],
    anchor: { station: [4, 7.5], lift: 3.4 },
    orbit: [0.3, 0.008, 3, 0.05, 30],
    play: 'clock',
  },
  // C20: no asset of its own but the gallery (a shelter for the cover): our line by the gallery under deep snow, snow
  // falling, the train coming through.
  'c20-winter': {
    seconds: 34,
    where: 'valley',
    assets: [[STONE, 'c10-avalanche-gallery']],
    anchor: 'root',
    masts: true,
    train: (t) => -66 + t,
    play: 'winter',
  },
};
// C15's x-ray (@margoengine/gltf/ghost): the locomotive's shell fades to the XRAY look over 1.5 to 3.5 s, showing the
// machine room inside. The shell is what train-lod0.glb names Loco_Body (the body, roof and cab, the simple cab desk
// merged in it, so it fades with the body), Loco_CabDoor_LF/LR/RF/RR_geo and Loco_louvre_black and _livL (LOG 22:
// separate objects the x-ray must ghost too); the pantographs and insulator stay solid. The bogie frames
// (Loco_Bogie_F_geo, _R_geo) carry the placeholder motor cylinders merged in, so they are hidden and the machine
// room's own motors stand on the wheelsets, as the machines lane staged them (LOG 16).
export const C15_SHELL = /^Loco_(Body|CabDoor_|louvre_)/;
/**
 * The primitives C15 ghosts: every primitive of the shell's nodes, its glass among them. The GLB has no glass node of
 * its own: the windows, windscreens and lamp lenses are Loco_Body's `glass`, `glass_ws` and `lens` primitives and the
 * cab doors' `glass`, which gltf/ghost fades with the paint since 380078b133. The studio page makes its shadows
 * coloured for C15 (EXPLAINERS shadows), so the fading shell lets the light in smoothly rather than in grain.
 */
export const c15Shell = (primitive) => C15_SHELL.test(primitive.node?.name ?? '');
export const C15_HIDE = [/^Loco_Bogie_[FR]_geo$/];

const params = new URLSearchParams(globalThis.location?.search ?? '');
/** The explainer the page plays (?explainer=), or null. */
export const EXPLAINER = params.get('explainer');
export const DURATION = Number(params.get('seconds')) || EXPLAINERS[EXPLAINER]?.seconds || 10;

// ---- quaternions ([x, y, z, w], @margoengine/math/quat) and small vector helpers
const qmul = multiplyQuaternions;
const qinv = (q) => conjugateQuaternion(q);
const qrot = (q, v) => rotateByQuaternion(v, q);
const axisAngle = (axis, a) => axisAngleToQuaternion(axis, a);
const yaw = (a) => axisAngle([0, 1, 0], a);
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const scale = (a, s) => a.map((x) => x * s);
const norm = (a) => scale(a, 1 / (Math.hypot(...a) || 1));
const mid = ({ min, max }) => min.map((x, i) => (x + max[i]) / 2);

const contactWorlds = new WeakMap();
/**
 * Hands the scene to the engine's per-frame contact check (docs/architecture/film-contact-coverage.md): `terrain` (a
 * TerrainStream) becomes the contact terrain, and every loaded glTF model's authored collision surfaces are bound in
 * the engine's one contact world. The film names the surfaces; the packages own every check.
 */
export async function bindContacts(engine, { models = [], terrain = null } = {}) {
  let world = contactWorlds.get(engine);
  if (!world) {
    await Physics.load();
    world = new Physics(null);
    contactWorlds.set(engine, world);
  }
  if (terrain) bindTerrainContacts(engine, terrain);
  for (const model of models) bindGLTFCollisionSurfaces(model, world);
}

/** The library folder of each asset the explainers load, `<lane><id>/` under the asset library, sorted. */
export function explainerAssetFolders(explainers = EXPLAINERS) {
  return [...new Set(Object.values(explainers).flatMap((e) => e.assets.map(([lane, id]) => `${lane}${id}/`)))].sort();
}

/** Loads one asset from its folder by its manifest (@margoengine/scenes/library): every part, and the lane's JSON. */
async function loadAsset(engine, [lane, id], signal) {
  const part = (url, options) =>
    url.endsWith('.margo')
      ? loadMargo(engine, url, options)
      : loadGLTF(engine, url, { decoders: { instancing }, maxDownloadBytes: 2 ** 31, ...options });
  const asset = await loadLibraryAsset(file(`${lane}${id}/`), part, { signal });
  return { id, models: asset.models, json: asset.data ?? {} };
}

/**
 * Loads and stages explainer `id`. In the valley `film` is the film's scene (last-train.js buildTrain: `height`, `track`,
 * `s2w`, `onViaduct`, `valleyByName`, `models`); in the studio it is null. Returns the models to light, `story(t)` (the
 * story time the film places its train at, or null to keep the train away) and `apply(t, frames)`, the camera.
 */
export async function mountExplainer(engine, id, film = null, { signal } = {}) {
  const spec = EXPLAINERS[id];
  if (!spec) throw new RangeError(`?explainer= must be one of ${Object.keys(EXPLAINERS).join(', ')}`);
  const loaded = await Promise.all(spec.assets.map((a) => loadAsset(engine, a, signal)));
  const models = loaded.flatMap((l) => l.models);
  const nodes = new Map();
  for (const model of models)
    for (const node of model.nodes) if (node.name && !nodes.has(node.name)) nodes.set(node.name, node);
  const names = [...nodes.keys()];
  // Each member's rest pose in its file (@margoengine/gltf/scene NodeRig).
  const rig = new NodeRig(models);
  const restOf = (name) => {
    const { position, rotation } = rig.rest(name);
    return { p: position, q: rotation };
  };
  const bounds = (list, measure = getSceneBounds) => {
    const b = measure(engine, list, { visibleOnly: false });
    return { min: b.min ?? [b[0], b[1], b[2]], max: b.max ?? [b[3], b[4], b[5]] };
  };
  for (const name of picked(names, spec.hideAsset ?? [])) nodes.get(name).visible = false;

  // Where it stands: every loaded model's root moved to the anchor (an asset made in a frame of its own, the centring's
  // span frame for instance, keeps its members' poses under the root).
  if (film) {
    const pose = anchorPose(spec.anchor, loaded, film);
    for (const model of models) model.root.setPosition(pose.p).setQuaternion(pose.q);
    const valleyNodes = Object.values(film.valleyByName).flatMap((m) => m.nodes);
    for (const node of valleyNodes) if (spec.hide?.some((p) => p.test(node.name ?? ''))) node.visible = false;
    if (spec.masts) {
      // The masts on the gallery's 100 to 160 m of line are taken away, one instance at a time (each masts node is an
      // instanced group of many): its roof stands there.
      hideInstances(engine, film.valleyByName.line, ({ node, position: [x, , z] }) => {
        if (!/mast/i.test(node)) return false;
        const chainage = film.track.chainageAt(film.track.nearest([x, 0, z]));
        return chainage >= GALLERY.from && chainage <= GALLERY.to;
      });
    }
  }

  // C15: the locomotive round its machine room (studio), its shell ghosted; the rest of the consist left out.
  let shell = null;
  if (spec.train === true) {
    const train = await loadGLTF(engine, file(TRAIN), { decoders: { instancing }, signal, maxDownloadBytes: 2 ** 31 });
    models.push(train);
    for (const node of new Set(train.primitives.map((p) => p.node))) {
      const name = node.name ?? '';
      if (!name.startsWith('Loco_') || C15_HIDE.some((p) => p.test(name))) node.visible = false;
    }
    const [{ ghost, XRAY }, { OIT }] = await Promise.all([
      import('@margoengine/gltf/ghost'),
      import('@margoengine/oit'),
    ]);
    shell = ghost(train, c15Shell, { ...XRAY, fade: 0 });
    OIT.attach(engine).add(train);
  }

  // The camera: an orbit about the focus that never stops, kept above the ground in the valley.
  const all = models.flatMap((m) => m.nodes);
  const focusNodes = spec.focus ? picked(names, spec.focus).map((n) => nodes.get(n)) : all;
  // A focus may be a marker alone (C9's inrush source, an empty): its origin is the point to circle.
  const fb = bounds(focusNodes.length ? focusNodes : all, getSceneExtent);
  const centre = mid(fb),
    radius = Math.max(0.5, Math.hypot(...sub(fb.max, fb.min)) / 2);
  // The loaded assets (and C15's train) are physical: bound before the studio set is added (KB-LT-EXPLAINER-CONTACT1).
  if (!film) models.push(await studio(engine, bounds(all), centre, signal));
  await bindContacts(engine, { models });
  const ground = (p) => (film ? Math.max(p[1], film.height(p[0], p[2]) + 1.5) : p[1]);
  const [a0, spin, distance, lift, fov] = spec.orbit ?? [0, 0.02, 2, 0.3, 40];
  const orbit = (t) => {
    const a = a0 + spin * t,
      d = distance * radius * (1 - 0.004 * t);
    const p = add(centre, [Math.cos(a) * d, lift * d + 1.6, Math.sin(a) * d]);
    return { position: [p[0], ground(p), p[2]], target: centre, fov, reach: Math.max(60, 4 * d) };
  };
  // C8 and C9 open on our own tunnel's lower portal (chainage 1070), then go inside the heading.
  const portal = spec.portal && film ? portalCamera(film) : null;

  const motion = await play(spec.play, {
    engine,
    film,
    loaded,
    models,
    nodes,
    names,
    restOf,
    bounds,
    centre,
    radius,
    signal,
  });
  const labels =
    spec.play === 'hydro' && picked(names, [/penstock/i]).length
      ? await houseLabels(
          engine,
          [
            {
              label: 'c14-head',
              at: mid(bounds(picked(names, [/penstock/i]).map((n) => nodes.get(n)))),
              from: 2,
              to: spec.seconds,
            },
          ],
          { signal },
        )
      : null;
  const winter = spec.play === 'winter' ? motion : null;
  return {
    models,
    story: typeof spec.train === 'function' ? spec.train : null,
    apply(time, frames) {
      const t = Math.max(0, time);
      motion?.(t, frames);
      if (shell) shell.fade = Math.min(1, Math.max(0, (t - 1.5) / 2));
      const view = winter
        ? winter.camera(t, frames)
        : portal && t < spec.portal
          ? portal(t)
          : (spec.play === 'levels' ? levels(orbit, centre, radius) : orbit)(t);
      labels?.apply(view, t);
      return view;
    },
    dispose: () => shell?.dispose(),
  };
}

/** Where an explainer stands in the valley: its JSON's root, a point of our line (yawed along it) or of the station frame. */
function anchorPose(anchor, loaded, film) {
  if (anchor === 'root') return rootPose(loaded.find((l) => l.json?.root_gltf)?.json);
  const onGround = (p) => [p[0], film.height(p[0], p[2]), p[2]];
  if (anchor.line !== undefined) {
    const at = film.track.at(film.track.distanceAt(anchor.line)),
      t = norm([at.forward[0], 0, at.forward[2]]),
      side = [-t[2], 0, t[0]];
    const p = add(Array.from(at.position), scale(side, anchor.out ?? 0));
    return { p: anchor.out ? onGround(p) : p, q: yaw(Math.atan2(t[0], t[2])) };
  }
  if (anchor.gorge !== undefined) return { p: onGround(film.onViaduct(anchor.gorge, 0, 0)), q: [0, 0, 0, 1] };
  const [u, v] = anchor.station;
  const p = film.s2w(u, v);
  return { p: anchor.lift ? add(p, [0, anchor.lift, 0]) : p, q: [0, 0, 0, 1] };
}

/** The dark house-look studio round C15 and C16: an ink floor and a curved backdrop the orbiting camera slides across. */
/**
 * The studio set (asset library showcase-films/last-train/studio/studio-set.glb: its plinth the scene's fixed anchor, the
 * backdrop panels supported on it), authored at unit scale and scaled uniformly to the machines. A missing set stops the
 * explainer: there is no untagged stand-in.
 */
async function studio(engine, all, centre, signal) {
  engine.scene.background = HOUSE.ink;
  const s = Math.max(all.max[0] - all.min[0], all.max[2] - all.min[2], 12);
  const url = file(STUDIO_SET);
  let set;
  try {
    set = await loadGLTF(engine, url, { signal });
  } catch (error) {
    throw new Error(`The studio set did not load from ${url}; install ${STUDIO_SET} in the asset library`, {
      cause: error,
    });
  }
  set.root.setScale([s, s, s]).setPosition([centre[0], all.min[1], centre[2]]);
  return set;
}

/** Our tunnel's lower portal, a slow walk up to it. */
const portalCamera = (film) => {
  const at = film.track.at(film.track.distanceAt(1070)),
    back = film.track.at(film.track.distanceAt(1030));
  return (t) => {
    const p = add(Array.from(back.position), scale(sub(Array.from(at.position), Array.from(back.position)), 0.15 * t));
    return {
      position: [p[0], film.height(p[0], p[2]) + 3, p[2]],
      target: add(Array.from(at.position), [0, 3, 0]),
      fov: 45,
      reach: 200,
    };
  };
};

/** C7: the camera at three levels of a line winding round the church, the church seen from each. */
const levels = (orbit, centre, radius) => (t) => {
  const k = Math.min(2, Math.floor(t / 6.3)),
    view = orbit(t);
  return {
    ...view,
    position: [view.position[0], Math.max(view.position[1], centre[1] + radius * (0.2 + 0.7 * k)), view.position[2]],
  };
};

/** Each explainer's motion: a function of the footage's seconds (and the film's train frames), or null. */
async function play(kind, ctx) {
  const { engine, film, loaded, nodes, names, restOf, bounds } = ctx;
  const turn = (pattern, axis, angle) => {
    for (const name of picked(names, [pattern]))
      nodes.get(name).setQuaternion(qmul(restOf(name).q, axisAngle(axis, angle)));
  };
  // A build: each member drops its last metre into place in the JSON's build order, unseen until it starts.
  const build = (order, from, to) => {
    const at = buildSchedule(order, from, to);
    return (t) => {
      for (const [name, k] of at(t)) {
        const node = nodes.get(name);
        if (!node) continue;
        node.visible = k > 0;
        node.setPosition(add(restOf(name).p, [0, 1 - k, 0]));
      }
    };
  };
  // Every loaded asset's build order, in load order (C4f: the centring's, then the arch stones').
  const order = loaded.flatMap((l) => l.json?.build_order ?? []);
  // Where a marker the lane placed stands (an empty: C9's inrush source, C12's chute exit), in the world.
  const worldOf = (pattern) => {
    const list = picked(names, [pattern]).map((n) => nodes.get(n));
    if (!list.length) throw new Error(`The explainer's assets have no node ${pattern}`);
    return scale(list.map((n) => nodeOrigin(engine, n)).reduce(add), 1 / list.length);
  };
  switch (kind) {
    case 'build':
      return build(order, 0, 30);
    case 'hat': {
      // The centring stands finished; the hat rests on its beam (hat_rest), its cloth proxy left out.
      const at = restOf('hat_rest').p;
      for (const name of picked(names, [/hat_cloth_proxy/])) nodes.get(name).visible = false;
      for (const name of picked(names, [/^hat(?!_rest|_cloth)/i])) nodes.get(name).setPosition(at);
      return null;
    }
    case 'pier': {
      const rise = build(picked(names, [/course/i]), 0, 11);
      return (t) => {
        rise(t);
        turn(/^crane_mast$/, [0, 1, 0], 0.5 * Math.sin(t * 0.4));
        turn(/^crane_jib$/, [1, 0, 0], 0.08 * Math.sin(t * 0.3));
        nodes.get('crane_hook')?.setPosition(add(restOf('crane_hook').p, [0, 2 + 2 * Math.sin(t * 0.5), 0]));
      };
    }
    case 'yard': {
      // The working log: round, then two faces hewn, then squared; the long saw rocking at its kerf.
      const stages = [/log.*round/i, /log.*hewn/i, /log.*squar/i].map((p) => picked(names, [p]));
      return (t) => {
        const k = Math.min(2, Math.floor(t / 6));
        stages.forEach((list, i) => list.forEach((n) => (nodes.get(n).visible = i === k)));
        turn(/saw/i, [1, 0, 0], 0.12 * Math.sin(t * 5));
      };
    }
    case 'arch':
    case 'collapse':
      return archMotion(kind, { ...ctx, build, order });
    case 'drills':
      return (t) => turn(/drill/i, [0, 0, 1], t * 25);
    case 'inrush':
      return inrush({ ...ctx, build, worldOf });
    case 'avalanche':
      return avalanche(ctx);
    case 'plough':
      return plough({ ...ctx, turn, worldOf });
    case 'hydro':
      return (t) => turn(/pelton|runner/i, [1, 0, 0], t * 12);
    case 'clock':
      return (t) => {
        const h = clockHands(t);
        for (const [hand, angle] of Object.entries(h)) turn(new RegExp(hand, 'i'), [0, 0, -1], angle);
      };
    case 'winter':
      return winter(ctx);
    default:
      return null;
  }
}

/**
 * C4f and C5 on the physics kernel, in the span's own frame (the centring's root: the springing line's middle at its
 * origin, the chord along x, the barrel along z; viaduct-fit.json). C4f: the 92 voussoirs laid course by course (key
 * course last, 0 to 12 s), then masonryArch's 23 courses on a centring sandBox lowers as its sand runs out (12 to
 * 20 s, the grains drawn falling from each pot's hole), then the timber taken away, last built first (20 to 27 s).
 * C5: the same courses with the key course left out and no centring: both halves fall. Each stone follows its course's
 * body; stones are grouped into courses by their angle about the arch's centre.
 */
async function archMotion(kind, { engine, nodes, names, restOf, bounds, build, order }) {
  const [{ Physics }, { masonryArch, sandBox }] = await Promise.all([
    import('@margoengine/physics'),
    import('@margoengine/physics/structure'),
  ]);
  await Physics.load();
  const physics = new Physics(null, { fidelity: 'high' });
  const stones = picked(names, [/voussoir|stone/i]).filter((n) => n !== 'arch_ring');
  const angle = (p) => Math.atan2(p[1], -p[0]);
  const ranked = stones.map((n) => [n, angle(restOf(n).p)]).sort((a, b) => a[1] - b[1]);
  const courseOf = new Map(
    ranked.map(([n], r) => [n, Math.min(ARCH.courses - 1, Math.floor((r * ARCH.courses) / ranked.length))]),
  );
  const box = kind === 'arch' ? sandBox({ open: 1 }) : null;
  const start = kind === 'arch' ? 12 : 1;
  const arch = masonryArch(physics, {
    radius: ARCH.intrados + ARCH.ring / 2,
    thickness: ARCH.ring,
    width: ARCH.width,
    voussoirs: ARCH.courses,
    position: [0, 0, 0],
    ...(kind === 'collapse' ? { omit: [ARCH.keystone], centring: false } : { centring: { lowering: box.drop } }),
  });
  const initial = arch.voussoirs.map((b) => (b ? { p: [...b.position], q: [...b.rotation] } : null));
  const laid = order.filter((n) => courseOf.has(n));
  const lay = kind === 'arch' ? build(laid.length ? laid : ranked.map(([n]) => n), 0, 12) : null;
  const timber =
    kind === 'arch'
      ? build(
          order.filter((n) => !courseOf.has(n)),
          20,
          27,
        )
      : null;
  if (kind === 'collapse') for (const [n, c] of courseOf) if (c === ARCH.keystone) nodes.get(n).visible = false;
  // The sand running out of each pot's hole once its plug is drawn: GPU particles at each plug, at the box's exit speed.
  let sand = null;
  if (box) {
    const { VFX } = await import('@margoengine/vfx');
    const plugs = picked(names, [/_plug$/]).map((n) => mid(bounds([nodes.get(n)])));
    sand = plugs.map((p) =>
      VFX.attach(engine, {
        capacity: 4000,
        rate: 0,
        position: p,
        velocity: [box.exitSpeed, 0, 0],
        spread: 0.2,
        lifetime: [0.6, 1.2],
        size: 0.012,
        color: [0.78, 0.7, 0.55, 1],
        gravity: [0, -9.81, 0],
        ground: p[1] - 0.3,
        bounce: 0,
      }),
    );
  }
  let frame = 0;
  const motion = (t) => {
    if (lay && t < start) return lay(t);
    for (; frame < (t - start) * 60; frame++) physics.advance(frame, 60);
    for (const [name, c] of courseOf) {
      const body = arch.voussoirs[c],
        from = initial[c];
      if (!body || !from) continue;
      // The stone's pose: the course body's motion since it was made, applied to the stone's rest pose.
      const dq = qmul(body.rotation, qinv(from.q)),
        r = restOf(name);
      nodes
        .get(name)
        .setPosition(add(body.position, qrot(dq, sub(r.p, from.p))))
        .setQuaternion(qmul(dq, r.q));
    }
    if (box) {
      const s = t - start;
      nodes.get('centring_upper')?.setPosition(add(restOf('centring_upper').p, [0, -box.drop(s), 0]));
      for (const name of picked(names, [/_piston$/]))
        nodes.get(name).setPosition(add(restOf(name).p, [0, -box.drop(s), 0]));
      for (const name of picked(names, [/_plug$/])) nodes.get(name).visible = s < 1;
      for (const v of sand) v.options.rate = s >= 1 && box.discharged(s) < 1 ? 400 : 0;
    }
    if (timber && t >= 20) timber(47 - t);
  };
  return motion;
}

/**
 * C9: the heading breaks into the fault and ice-cold water pours in at C9_InrushSource (inrushDischarge, a trickle once
 * the front has passed), washing the fault's fine dolomite sand (a 1 m mobile layer within 8 m of the face) over the
 * rails: the shallow-water solver with sediment on the heading's floor, 2.4 s of simulation a second of footage from
 * 16 s; the water drawn by Water's shallow surface, the sand laid as a mesh on the bed it built up. Then the timber
 * sets and bays advance through the fault from 41.5 s.
 */
async function inrush({ engine, names, bounds, nodes, build, worldOf }) {
  const [
    { TerrainBed },
    { ShallowWaterSolver },
    { SedimentTransport },
    { PhysicsWorld },
    { Water },
    { ShallowWaterSurface },
  ] = await Promise.all([
    import('@margoengine/physics/earth'),
    import('@margoengine/physics/hydro'),
    import('@margoengine/physics/sediment'),
    import('@margoengine/physics/world'),
    import('@margoengine/water'),
    import('@margoengine/water/shallow-surface'),
  ]);
  const source = worldOf(/^C9_InrushSource$/);
  const floors = picked(names, [/floor|invert/i]).map((n) => nodes.get(n));
  const fb = bounds(floors.length ? floors : [...nodes.values()]);
  const width = fb.max[0] - fb.min[0],
    depth = fb.max[2] - fb.min[2],
    cell = 0.25;
  const grid = {
    columns: Math.ceil(width / cell),
    rows: Math.ceil(depth / cell),
    width,
    depth,
    centre: [(fb.min[0] + fb.max[0]) / 2, (fb.min[2] + fb.max[2]) / 2],
  };
  const floorY = fb.max[1];
  const terrain = new TerrainBed();
  const water = new ShallowWaterSolver();
  const sediment = await SedimentTransport.load();
  const near = (x, z) => Math.hypot(x - source[0], z - source[2]) < 8;
  // The fault's sand: a 1 m mobile layer in the cells within 8 m of the inrush, none on the rest of the floor.
  const mobile = new Float64Array(grid.columns * grid.rows).map((_, k) => {
    const i = k % grid.columns,
      j = Math.floor(k / grid.columns);
    return near(fb.min[0] + (i + 0.5) * cell, fb.min[2] + (j + 0.5) * cell) ? 1 : 0;
  });
  const world = new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(terrain, { ...grid, elevations: () => floorY })
    .add(water, {
      bed: terrain.bed,
      inflows: [{ position: [source[0], source[2]], discharge: inrushDischarge }],
      sides: { minX: 'open', maxX: 'open' },
    })
    .add(sediment, { grid, mobileDepth: mobile, grainDiameter: 0.0002, open: { minX: true, maxX: true } });
  const heights = engine.gpu.createTexture({
    size: [grid.columns, grid.rows],
    format: 'r32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  engine.gpu.queue.writeTexture(
    { texture: heights },
    new Float32Array(grid.columns * grid.rows).fill(floorY),
    { bytesPerRow: grid.columns * 4 },
    [grid.columns, grid.rows],
  );
  const surface = Water.attach(engine, {
    height: floorY - 1,
    size: [width, depth],
    terrain: { heightmap: () => heights, origin: [fb.min[0], fb.min[2]], size: [width, depth] },
  });
  ShallowWaterSurface.attach(engine, { surface, source: water, sediment });
  const base = terrain.elevations().slice();
  const sandMaterial = new Material({ color: '#cbbf9f', roughness: 0.95 });
  let sand = null,
    last = -1,
    simulated = 0;
  const timbering = build(picked(names, [/set_?\d+|bay_?\d+/i]), 41.5, 50.5);
  const motion = (t) => {
    const target = Math.max(0, (t - 16) * 2.4);
    if (target > simulated) {
      world.advance(Math.round((target - simulated) * 60));
      simulated = target;
    }
    // The sand the flow laid, a mesh on the bed every quarter second.
    if (Math.floor(t * 4) !== last && t >= 16) {
      last = Math.floor(t * 4);
      const now = terrain.elevations(),
        cols = grid.columns + 1,
        positions = [],
        indices = [];
      for (let k = 0; k < now.length; k++)
        positions.push(fb.min[0] + (k % cols) * cell, now[k] + 0.002, fb.min[2] + Math.floor(k / cols) * cell);
      for (let j = 0; j < grid.rows; j++)
        for (let i = 0; i < grid.columns; i++) {
          const a = j * cols + i;
          if (now[a] - base[a] > 0.005 || now[a + 1] - base[a + 1] > 0.005)
            indices.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
        }
      const geometry = { positions, normals: positions.map((_, k) => (k % 3 === 1 ? 1 : 0)), indices };
      if (!sand && indices.length) sand = createMesh(engine, geometry, sandMaterial);
      else if (sand && indices.length) sand.setGeometry(geometry);
    }
    timbering(t);
  };
  return motion;
}

/**
 * C10: an avalanche over the gallery, on the weather package's Avalanche: a 512 m grid of our terrain round the gallery
 * with its roof (GALLERY) and a 10 m gully above it (galleryGround, as the simulation lane found it needs, LOG 11), a slab
 * released 2 s in high in the gully, the snow drawn by Snow from the avalanche's field and its powder cloud by Clouds.
 */
async function avalanche({ engine, film }) {
  const [{ Avalanche }, { WeatherMachine }, { Snow }, { Clouds }] = await Promise.all([
    import('@margoengine/weather/avalanche'),
    import('@margoengine/weather'),
    import('@margoengine/weather/snow'),
    import('@margoengine/vfx/clouds'),
  ]);
  const { track, height } = film;
  const middle = (GALLERY.from + GALLERY.to) / 2,
    at = track.at(track.distanceAt(middle)),
    rail = Array.from(at.position);
  const t = norm([at.forward[0], 0, at.forward[2]]),
    up = [-t[2], 0, t[0]];
  const uphill = height(rail[0] + up[0] * 30, rail[2] + up[2] * 30) > rail[1] ? up : scale(up, -1);
  const N = 129,
    cell = 4,
    origin = [rail[0] - 256, rail[2] - 256];
  const raw = new Float32Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) raw[j * N + i] = height(origin[0] + i * cell, origin[1] + j * cell);
  const roof = (x, z) => {
    const s = track.nearest([x, 0, z]),
      c = track.chainageAt(s),
      p = track.at(s),
      d = [x - p.position[0], 0, z - p.position[2]];
    const across = d[0] * uphill[0] + d[2] * uphill[2];
    if (c < GALLERY.from || c > GALLERY.to || across < GALLERY.inner || across > GALLERY.outer) return null;
    return p.position[1] + GALLERY.roof - (GALLERY.outer - across) * GALLERY.fall;
  };
  const ground = galleryGround(
    { ground: raw, N, cell, origin },
    {
      roof,
      gully: {
        from: [rail[0] + uphill[0] * 12, rail[2] + uphill[2] * 12],
        dir: [uphill[0], uphill[2]],
        length: 230,
        depth: 10,
        width: 9,
      },
    },
  );
  const weather = new WeatherMachine('snow', { seed: 2 });
  const head = add(rail, scale(uphill, 190));
  const slide = new Avalanche({
    width: N,
    depth: N,
    cellSize: cell,
    origin,
    ground,
    weather,
    cover: 1.2,
    release: { at: [head[0], head[2]], size: [30, 20] },
    releaseDepth: 1.4,
    releaseTime: 2,
  });
  Snow.attach(engine, { field: slide });
  const clouds = Clouds.attach(engine, { limit: 400 });
  return (time) => {
    slide.seek(time);
    slide.drawCloud(clouds);
  };
}

/**
 * C12: the rotary plough's wheel spinning into a drift on our line under deep snow, the cut snow thrown clear from
 * C12_Chute_Exit as clods (heavy, falling soon) and powder (fine, drifting downwind): two GPU particle effects.
 */
async function plough({ engine, turn, worldOf }) {
  const [{ VFX }, { Snow }] = await Promise.all([import('@margoengine/vfx'), import('@margoengine/weather/snow')]);
  Snow.attach(engine, { cover: 1, depth: 0.6 });
  const exit = worldOf(/^C12_Chute_Exit$/);
  const out = [6, 9, 2];
  const clods = VFX.attach(engine, {
    capacity: 20000,
    rate: 1500,
    position: exit,
    velocity: out,
    spread: 2,
    lifetime: [1.2, 2],
    size: 0.12,
    color: [0.92, 0.94, 0.97, 1],
    gravity: [0, -9.81, 0],
    ground: exit[1] - 4,
    bounce: 0.05,
  });
  const powder = VFX.attach(engine, {
    capacity: 200000,
    rate: 30000,
    position: exit,
    velocity: scale(out, 0.8),
    spread: 3.5,
    lifetime: [2, 4],
    size: 0.05,
    color: [0.95, 0.97, 1, 0.35],
    gravity: [0, -1.2, 0],
    turbulence: 1.5,
    ground: exit[1] - 4,
    bounce: 0,
  });
  const effects = [clods, powder];
  const motion = (t) => {
    turn(/wheel/i, [0, 0, 1], t * 6);
    for (const e of effects) e.options.rate = t < 1 ? 0 : e === clods ? 1500 : 30000;
  };
  return motion;
}

/**
 * C20: the winter stretch by the gallery (chainage 100 to 160): deep snow over the line (Snow, 0.6 m on flat ground),
 * snow falling round the camera (the sky's Weather), the gallery a shelter the cover keeps the track under it bare
 * (PrecipitationCover), the train coming on through it; the camera low on the valley side, panning with the train.
 */
async function winter({ engine, film, models }) {
  const [{ Snow }, { Weather }, { WeatherFX }, { PrecipitationCover }] = await Promise.all([
    import('@margoengine/weather/snow'),
    import('@margoengine/sky/weather'),
    import('@margoengine/sky/weather-fx'),
    import('@margoengine/weather/cover'),
  ]);
  const weather = Weather.attach(engine, { precipitation: 'snow', intensity: 0.7, radius: 60 });
  PrecipitationCover.attach(engine, new WeatherFX({ weather, occluders: models, splashes: 0, lensDrops: 0 }));
  Snow.attach(engine, { cover: 1, depth: 0.6, variation: 0.6 });
  const { track, height } = film;
  const at = track.at(track.distanceAt(170)),
    t = norm([at.forward[0], 0, at.forward[2]]),
    side = [-t[2], 0, t[0]];
  const p0 = Array.from(at.position);
  const downhill = height(p0[0] + side[0] * 30, p0[2] + side[2] * 30) < p0[1] ? side : scale(side, -1);
  const motion = () => {};
  motion.camera = (time, frames) => {
    const p = add(add(p0, scale(downhill, 26)), scale(t, -0.4 * time));
    const loco = frames ? Array.from(frames[0].ride.origin) : Array.from(track.at(track.distanceAt(130)).position);
    return { position: [p[0], height(p[0], p[2]) + 2.2, p[2]], target: add(loco, [0, 2, 0]), fov: 42, reach: 300 };
  };
  return motion;
}

/** The studio page's `build` (film.js openFilm) for C15 and C16. */
export async function buildStudioExplainer(engine) {
  const controller = new AbortController();
  if (EXPLAINERS[EXPLAINER]?.where !== 'studio')
    throw new RangeError(`${EXPLAINER} plays in the valley: open last-train.html?explainer=${EXPLAINER}`);
  const shown = await mountExplainer(engine, EXPLAINER, null, { signal: controller.signal });
  return {
    models: shown.models,
    cues: [],
    apply: (t) => shown.apply(t, null),
    inspection: { explainer: EXPLAINER, explainers: EXPLAINERS },
    dispose: () => {
      controller.abort();
      shown.dispose();
    },
  };
}
