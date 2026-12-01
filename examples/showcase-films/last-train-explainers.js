// Last Train's asset explainers (shots.md C4a to C17): the stone-and-timber and machines lanes' Blender exports, played
// in Margo under the film's own sky and sun, each a moving shot of its own footage (?explainer=<id>, last-train-
// explainers.html; last-train-full.js EXPLAINER_IDS splices them into the full cut). Every member is wired by the name
// the assets document (alpine-railway/explainers/stone-timber/LABEL.md and the machines lane's notes): build orders
// from each asset's JSON, the C4f arch on the physics kernel's masonryArch struck by sandBox, the clock's hands,
// the hides and cut-aways. The timing is engine-free and tested (last-train-motion.js); the scenes are not yet seen on
// a render (the assets are on the dev PC until the NAS copy is done), so each needs its first look.
import { boxGeometry, applyMatrix4 } from '@margoengine/geometry';
import { loadMargo } from '@margoengine/blender';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { instancing } from '@margoengine/gltf/pbr-instancing';
import { getSceneBounds } from '@margoengine/gltf/scene';
import { Material, createMesh } from '@margoengine/materials';
import { houseLabels } from './last-train-graphics.js';
import { buildSchedule, clockHands, mastsInSpan, picked } from './last-train-motion.js';
import { railway } from './last-train.js';

const LIBRARY = new URL('/asset-library/', globalThis.location?.href ?? 'http://localhost/');
const STONE = 'alpine-railway/explainers/stone-timber/',
  MACHINES = 'alpine-railway/explainers/machines/',
  TRAIN = 'showcase-films/last-tram-2/train/train-film/train-lod0.glb',
  VALLEY = 'alpine-railway/valley/valley-film/';
const file = (path) => new URL(path, LIBRARY).href;

/**
 * Each explainer: its footage length (seconds, at least what the full cut takes of it), the assets it loads (`stem`
 * under its lane's margo/ and json/ folders), a ground under it unless the asset brings its own, the camera's orbit
 * about the members `focus` picks (start angle, turn a second, distance and height in focus radii, fov) and `play`,
 * the motion. Names in RegExps are the assets' node names.
 */
export const EXPLAINERS = {
  'c4a-centring': { seconds: 42, assets: [[STONE, 'c4a-centring']], ground: true, orbit: [0.6, 0.012, 1.7, 0.35, 40], play: 'build' },
  'c4b-hat': { seconds: 34, assets: [[STONE, 'c4a-centring'], [STONE, 'c4b-felt-hat']], ground: true, focus: [/^hat_rest$/], orbit: [0.4, 0.02, 4, 0.5, 35], play: 'hat' },
  'c4c-curved-viaduct': { seconds: 21, assets: [[STONE, 'c4c-curved-viaduct-portal']], orbit: [2.2, 0.01, 1.4, 0.3, 40] },
  'c4d-pier': { seconds: 15, assets: [[STONE, 'c4d-pier-in-progress']], ground: true, orbit: [1, 0.015, 1.6, 0.45, 40], play: 'pier' },
  'c4e-timber-yard': { seconds: 18, assets: [[STONE, 'c4e-timber-yard']], orbit: [0.3, 0.02, 1.5, 0.5, 40], play: 'yard' },
  'c4f-arch-stones': { seconds: 27, assets: [[STONE, 'c4a-centring'], [STONE, 'c4f-arch-stones']], ground: true, focus: [/^arch_ring$|^centring_upper$/], orbit: [0.8, 0.012, 1.8, 0.3, 40], play: 'arch' },
  'c5-arch-collapse': { seconds: 23, assets: [[STONE, 'c4f-arch-stones']], ground: true, orbit: [1.3, 0.01, 2, 0.2, 40], play: 'collapse' },
  'c7-church': { seconds: 19, assets: [[STONE, 'c7-village-church']], ground: true, orbit: [0, 0.03, 2.2, 0.3, 40], play: 'levels' },
  'c8-tunnelling': { seconds: 71, assets: [[MACHINES, 'c8-tunnelling-rig']], orbit: [0.5, 0.01, 1.3, 0.2, 45], play: 'drills' },
  'c9-summit-tunnel': { seconds: 53, assets: [[MACHINES, 'c9-fault-timbering']], focus: [/^C9_InrushSource$/], orbit: [0.4, 0.01, 10, 0.25, 50], play: 'timbering' },
  'c10-gallery': { seconds: 13, assets: [[STONE, 'c10-avalanche-gallery']], valleyLine: true, orbit: [1.4, 0.015, 1.3, 0.45, 40] },
  'c12-plough': { seconds: 26, assets: [[MACHINES, 'c12-rotary-plough']], ground: true, focus: [/^C12_Chute_Exit$/, /wheel/i], orbit: [0.9, 0.015, 2.5, 0.25, 40], play: 'plough' },
  'c14-hydro': { seconds: 23, assets: [[MACHINES, 'c14-hydro-chain']], hide: [/808/], orbit: [0.2, 0.01, 1.2, 0.5, 40], play: 'hydro' },
  'c15-machine-room': { seconds: 10, assets: [[MACHINES, 'c15-loco-equipment']], train: true, ground: true, orbit: [1.2, 0.03, 2.2, 0.35, 38], play: 'xray' },
  'c16-articulated': { seconds: 31, assets: [[MACHINES, 'c16-articulated-loco']], ground: true, orbit: [0.4, 0.02, 1.6, 0.6, 38] },
  'c17-clock': { seconds: 14, assets: [[STONE, 'c17-station-clock']], orbit: [0.3, 0.008, 3, 0.05, 30], play: 'clock' },
};
// C15's cut-away (LOG 22: the train's louvres and doors are separate objects the x-ray must also ghost; the bogies still
// carry placeholder motor cylinders and the cab a simple desk, which the machine room replaces). Margo's glTF
// materials take no opacity at run time, so the body's near side is cut away rather than ghosted.
export const C15_HIDE = [/^Loco_.*(Louvre|Louver)/i, /^Loco_.*Door/i, /^Loco_Bogie.*(Motor|Cylinder)/i, /^Loco_.*(CabDesk|Desk)/i];

const params = new URLSearchParams(globalThis.location?.search ?? '');
export const EXPLAINER = params.get('explainer') ?? 'c4a-centring';
export const DURATION = Number(params.get('seconds')) || EXPLAINERS[EXPLAINER]?.seconds || 10;

// ---- small quaternion and vector helpers ([x, y, z, w])
const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
const qrot = (q, v) => qmul(qmul(q, [...v, 0]), qinv(q)).slice(0, 3);
const axisAngle = (axis, a) => [axis[0] * Math.sin(a / 2), axis[1] * Math.sin(a / 2), axis[2] * Math.sin(a / 2), Math.cos(a / 2)];
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);

/** Loads one asset: its .margo and, when the lane wrote one, its JSON (placement, build order, motion). */
async function loadAsset(engine, [lane, stem], signal) {
  const [model, json] = await Promise.all([
    loadMargo(engine, file(`${lane}margo/${stem}.margo`), { signal }),
    fetch(file(`${lane}json/${stem}.json`), { signal }).then((r) => (r.ok ? r.json() : {})),
  ]);
  return { model, json };
}

/** The film shell's `build` (film.js openFilm) for the explainer ?explainer= names. */
export async function buildExplainer(engine) {
  const spec = EXPLAINERS[EXPLAINER];
  if (!spec) throw new RangeError(`?explainer= must be one of ${Object.keys(EXPLAINERS).join(', ')}`);
  const controller = new AbortController(),
    signal = controller.signal;
  const loaded = await Promise.all(spec.assets.map((a) => loadAsset(engine, a, signal)));
  const models = loaded.map((l) => l.model);
  const nodes = new Map(),
    rest = new Map();
  for (const model of models) {
    for (const node of model.nodes) if (node.name && !nodes.has(node.name)) nodes.set(node.name, node);
    for (const node of model.asset?.doc?.nodes ?? [])
      if (node.name && !rest.has(node.name)) rest.set(node.name, { p: [...(node.translation ?? [0, 0, 0])], q: [...(node.rotation ?? [0, 0, 0, 1])] });
  }
  const names = [...nodes.keys()];
  const restOf = (name) => rest.get(name) ?? { p: [0, 0, 0], q: [0, 0, 0, 1] };
  const bounds = (list) => {
    const b = getSceneBounds(engine, list, { visibleOnly: false });
    return { min: b.min ?? [b[0], b[1], b[2]], max: b.max ?? [b[3], b[4], b[5]] };
  };
  const hide = (patterns) => {
    for (const name of picked(names, patterns)) nodes.get(name).visible = false;
  };
  if (spec.hide) hide(spec.hide);

  // C15: the locomotive itself round its machine room, the near side cut away; the equipment outlined through it.
  let xray = null;
  if (spec.train) {
    const train = await loadGLTF(engine, file(TRAIN), { decoders: { instancing }, signal, maxDownloadBytes: 2 ** 31 });
    models.push(train);
    for (const node of train.nodes) if (node.name && !node.name.startsWith('Loco')) node.visible = !/^(Car|Van)/.test(node.name);
    for (const node of train.nodes) if (C15_HIDE.some((p) => p.test(node.name ?? ''))) node.visible = false;
    const { XRaySelection } = await import('@margoengine/selection/xray');
    xray = XRaySelection.attach(engine, { color: [1, 0.72, 0.3], xray: { color: [0.55, 0.8, 1], dash: 4, opacity: 0.8 } });
    xray.set(models[0].nodes.filter((n) => n.name));
  }
  // C10: our line round the gallery, its masts on the gallery's 100 to 160 m taken away (the roof stands there).
  if (spec.valleyLine) {
    const [line, centreline] = await Promise.all([
      loadGLTF(engine, file(`${VALLEY}gltf/line.gltf`), { decoders: { instancing }, signal, maxDownloadBytes: 2 ** 31 }),
      fetch(file(`${VALLEY}track-centreline.json`), { signal }).then((r) => r.json()),
    ]);
    models.push(line);
    const track = railway(centreline);
    const masts = line.nodes.filter((n) => /mast/i.test(n.name ?? '')).map((n) => {
      const b = bounds([n]);
      return { name: n.name, x: (b.min[0] + b.max[0]) / 2, z: (b.min[2] + b.max[2]) / 2 };
    });
    const gone = new Set(mastsInSpan(masts, track.nearest));
    for (const n of line.nodes) if (gone.has(n.name)) n.visible = false;
  }

  // The focus and its size: what the camera orbits.
  const focusNodes = spec.focus ? picked(names, spec.focus).map((n) => nodes.get(n)) : models.flatMap((m) => m.nodes);
  const fb = bounds(focusNodes.length ? focusNodes : models.flatMap((m) => m.nodes));
  const centre = fb.min.map((x, i) => (x + fb.max[i]) / 2),
    radius = Math.max(0.5, Math.hypot(...sub(fb.max, fb.min)) / 2);
  const all = bounds(models.flatMap((m) => m.nodes));
  if (spec.ground) {
    const size = 4 * Math.max(all.max[0] - all.min[0], all.max[2] - all.min[2], 20);
    const geometry = applyMatrix4(boxGeometry(size, 0.05, size), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, centre[0], all.min[1] - 0.025, centre[2], 1]);
    models.push(createMesh(engine, geometry, new Material({ color: '#6f6a5c', roughness: 0.95 })));
  }
  const [a0, spin, distance, lift, fov] = spec.orbit;
  const orbit = (t) => {
    const a = a0 + spin * t, d = distance * radius * (1 - 0.004 * t);
    return { position: add(centre, [Math.cos(a) * d, lift * d + 1.6, Math.sin(a) * d]), target: centre, fov };
  };

  const motion = await play(spec.play, { engine, loaded, nodes, names, restOf, bounds, centre, radius, signal });
  // C14: the house label 'about 800 m' at the penstock's middle (last-train-graphics.js LABELS c14-head).
  const penstock = spec.hide?.some((p) => p.test('808')) ? picked(names, [/penstock/i]).map((n) => nodes.get(n)) : [];
  const cards = penstock.length
    ? await houseLabels(engine, [{ label: 'c14-head', at: (({ min, max }) => min.map((x, i) => (x + max[i]) / 2))(bounds(penstock)), from: 2, to: DURATION }], { signal })
    : null;
  return {
    models,
    cues: [],
    apply(time) {
      const t = Math.max(0, time);
      motion?.(t);
      const view = (spec.play === 'levels' ? levels(orbit, centre, radius) : orbit)(t);
      cards?.apply(view, t);
      return view;
    },
    inspection: { explainer: EXPLAINER, explainers: EXPLAINERS, nodes: names.length },
    dispose: () => {
      controller.abort();
      xray?.dispose();
    },
  };
}

/** C7: the camera at three levels of a line winding round the church, the church seen from each. */
const levels = (orbit, centre, radius) => (t) => {
  const k = Math.min(2, Math.floor(t / 6.3)), view = orbit(t);
  return { ...view, position: [view.position[0], centre[1] + radius * (0.2 + 0.7 * k), view.position[2]] };
};

/** Each explainer's motion: a function of the footage's seconds, or null for a camera move alone. */
async function play(kind, { loaded, nodes, names, restOf, centre }) {
  const set = (name, p, q) => nodes.get(name)?.setPosition(p).setQuaternion(q);
  const turn = (pattern, axis, angle) => {
    for (const name of picked(names, [pattern])) {
      const r = restOf(name);
      nodes.get(name).setQuaternion(qmul(r.q, axisAngle(axis, angle)));
    }
  };
  // A build: each member drops its last metre into place in the JSON's build order, unseen until it starts.
  const build = (order, from, to) => {
    const at = buildSchedule(order, from, to);
    return (t) => {
      for (const [name, k] of at(t)) {
        const node = nodes.get(name);
        if (!node) continue;
        node.visible = k > 0;
        const r = restOf(name);
        node.setPosition(add(r.p, [0, 1 - k, 0]));
      }
    };
  };
  // Every loaded asset's build order, in load order (C4f: the centring's, then the arch stones').
  const order = loaded.flatMap((l) => l.json?.build_order ?? []);
  switch (kind) {
    case 'build':
      return build(order, 0, 30);
    case 'hat': {
      // The centring stands finished; the hat rests on its beam (hat_rest), its cloth proxy left out.
      const at = nodes.get('hat_rest') ? restOf('hat_rest').p : centre;
      for (const name of picked(names, [/hat_cloth_proxy/])) nodes.get(name).visible = false;
      for (const name of picked(names, [/^hat(?!_rest|_cloth)/i])) set(name, at, restOf(name).q);
      return null;
    }
    case 'pier': {
      const courses = picked(names, [/course/i]);
      const rise = build(courses, 0, 11);
      return (t) => {
        rise(t);
        turn(/^crane_mast$/, [0, 1, 0], 0.5 * Math.sin(t * 0.4));
        turn(/^crane_jib$/, [1, 0, 0], 0.08 * Math.sin(t * 0.3));
        const hook = nodes.get('crane_hook');
        if (hook) hook.setPosition(add(restOf('crane_hook').p, [0, 2 + 2 * Math.sin(t * 0.5), 0]));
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
      return archMotion(kind, { loaded, nodes, names, restOf, build, order });
    case 'drills':
      return (t) => turn(/drill/i, [0, 0, 1], t * 25);
    case 'timbering': {
      // The fault crossed in about a year: the timber sets and bays advance one by one from 41.5 s.
      const sets = picked(names, [/set_?\d+|bay_?\d+/i]);
      return build(sets, 41.5, 50.5);
    }
    case 'plough':
      return (t) => turn(/wheel/i, [0, 0, 1], t * 6);
    case 'hydro':
      return (t) => turn(/pelton|runner/i, [1, 0, 0], t * 12);
    case 'clock':
      return (t) => {
        const h = clockHands(t);
        for (const [hand, angle] of Object.entries(h)) turn(new RegExp(hand, 'i'), [0, 0, -1], angle);
      };
    default:
      return null;
  }
}

/**
 * C4f and C5 on the physics kernel. C4f: the 92 voussoirs laid on the centring course by course (key course last, 0 to
 * 12 s), then masonryArch's 23 courses on a centring that sandBox lowers (12 to 20 s), then the timber taken away in
 * reverse build order (20 to 27 s). C5: the same courses with the key course left out and no centring: both halves
 * fall. Each stone follows its course's body (stones are grouped into courses by their angle about the arch's centre).
 */
async function archMotion(kind, { loaded, nodes, names, restOf, build, order }) {
  const [{ Physics }, { masonryArch, sandBox }] = await Promise.all([import('@margoengine/physics'), import('@margoengine/physics/structure')]);
  await Physics.load();
  const physics = new Physics(null, { fidelity: 'high' });
  const stones = picked(names, [/voussoir|stone/i]).filter((n) => !/^arch_ring$/.test(n));
  const pos = stones.map((n) => restOf(n).p);
  const springY = Math.min(...pos.map((p) => p[1])),
    cx = pos.reduce((s, p) => s + p[0], 0) / pos.length,
    cz = pos.reduce((s, p) => s + p[2], 0) / pos.length;
  const intrados = Math.max(...pos.map((p) => p[1])) - springY;
  // The ring's depth and the barrel's width as the stones' JSON gives them (names to confirm against the file).
  const dims = loaded.map((l) => l.json?.dimensions).find(Boolean) ?? {};
  const courses = 23,
    thickness = dims.ring_depth ?? 0.9,
    width = dims.barrel_width ?? 4.6;
  // Course of each stone: its rank by angle from the left springing, four stones a course.
  const angle = (p) => Math.atan2(p[1] - springY, -(p[0] - cx));
  const ranked = stones.map((n, i) => [n, angle(pos[i])]).sort((a, b) => a[1] - b[1]);
  const courseOf = new Map(ranked.map(([n], r) => [n, Math.min(courses - 1, Math.floor((r * courses) / ranked.length))]));
  const box = kind === 'arch' ? sandBox({ open: 1 }) : null;
  const start = kind === 'arch' ? 12 : 1;
  let arch = null,
    frame = 0,
    initial = null;
  const make = () => {
    arch = masonryArch(physics, {
      radius: intrados + thickness / 2,
      thickness,
      width,
      voussoirs: courses,
      position: [cx, springY, cz],
      ...(kind === 'collapse' ? { omit: [11], centring: false } : { centring: { lowering: box.drop } }),
    });
    initial = arch.voussoirs.map((b) => (b ? { p: [...b.position], q: [...b.rotation] } : null));
  };
  const laid = order.filter((n) => courseOf.has(n));
  const lay = kind === 'arch' ? build(laid.length ? laid : ranked.map(([n]) => n), 0, 12) : null;
  // Struck, the timber comes away last built first: the centring's build played backwards over 20 to 27 s.
  const timber = kind === 'arch' ? build(order.filter((n) => !courseOf.has(n)), 20, 27) : null;
  if (kind === 'collapse') for (const [n, c] of courseOf) if (c === 11) nodes.get(n).visible = false;
  return (t) => {
    if (lay && t < start) return lay(t);
    if (!arch) make();
    for (; frame < (t - start) * 60; frame++) physics.advance(frame, 60);
    for (const [name, c] of courseOf) {
      const body = arch.voussoirs[c], from = initial[c];
      if (!body || !from) continue;
      // The stone's pose: the course body's motion since it was made, applied to the stone's rest pose.
      const dq = qmul(body.rotation, qinv(from.q)), r = restOf(name);
      nodes.get(name).setPosition(add(body.position, qrot(dq, sub(r.p, from.p)))).setQuaternion(qmul(dq, r.q));
    }
    if (box) {
      const drop = box.drop(t - start);
      const upper = nodes.get('centring_upper');
      if (upper) upper.setPosition(add(restOf('centring_upper').p, [0, -drop, 0]));
    }
    if (timber && t >= 20) timber(47 - t);
  };
}
