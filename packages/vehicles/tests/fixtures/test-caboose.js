// A kit-built test vehicle with no film data: a small 1880s-style wooden cupola caboose body with arch-bar trucks, grab
// irons, steps, a stove smokejack and rivets from a made-up part library. It exists to exercise @margoengine/vehicles
// (kit, wear, gate) and the whole-scene integration job; the rail class generator replaces its hand-made body.
import { parsePart } from '../../dist/kit.js';
import { exportGLB } from '@margoengine/exporters/gltf';

/** An axis-aligned box: 24 vertices with face normals, outward winding. */
export function box([x0, y0, z0], [x1, y1, z1]) {
  const positions = [],
    normals = [],
    indices = [];
  const faces = [
    [
      [1, 0, 0],
      [
        [x1, y0, z1],
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y1, z1],
      ],
    ],
    [
      [-1, 0, 0],
      [
        [x0, y0, z0],
        [x0, y0, z1],
        [x0, y1, z1],
        [x0, y1, z0],
      ],
    ],
    [
      [0, 1, 0],
      [
        [x0, y1, z1],
        [x1, y1, z1],
        [x1, y1, z0],
        [x0, y1, z0],
      ],
    ],
    [
      [0, -1, 0],
      [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
      ],
    ],
    [
      [0, 0, 1],
      [
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
      ],
    ],
    [
      [0, 0, -1],
      [
        [x1, y0, z0],
        [x0, y0, z0],
        [x0, y1, z0],
        [x1, y1, z0],
      ],
    ],
  ];
  for (const [n, quad] of faces) {
    const b = positions.length / 3;
    for (const p of quad) positions.push(...p), normals.push(...n);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { positions, normals, indices };
}
/** Several boxes as one geometry. */
export function merge(...parts) {
  const out = { positions: [], normals: [], indices: [] };
  for (const g of parts) {
    const b = out.positions.length / 3;
    out.positions.push(...g.positions);
    out.normals.push(...g.normals);
    out.indices.push(...g.indices.map((i) => i + b));
  }
  return out;
}
/** A wheel as a 16-sided prism on an axle along z: centre c, radius r, width w. */
export function wheel([cx, cy, cz], r, w, sides = 16) {
  const positions = [],
    normals = [],
    indices = [];
  for (let k = 0; k < sides; k++) {
    const a0 = (2 * Math.PI * k) / sides,
      a1 = (2 * Math.PI * (k + 1)) / sides,
      am = (a0 + a1) / 2,
      b = positions.length / 3;
    const p = (a, z) => [cx + r * Math.cos(a), cy + r * Math.sin(a), z];
    positions.push(...p(a0, cz - w / 2), ...p(a1, cz - w / 2), ...p(a1, cz + w / 2), ...p(a0, cz + w / 2));
    for (let i = 0; i < 4; i++) normals.push(Math.cos(am), Math.sin(am), 0);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
    for (const [z, nz] of [
      [cz + w / 2, 1],
      [cz - w / 2, -1],
    ]) {
      const c = positions.length / 3;
      positions.push(cx, cy, z, ...p(a0, z), ...p(a1, z));
      for (let i = 0; i < 3; i++) normals.push(0, 0, nz);
      indices.push(...(nz > 0 ? [c, c + 1, c + 2] : [c, c + 2, c + 1]));
    }
  }
  return { positions, normals, indices };
}

const GAUGE = 1.435,
  WHEEL = 0.42;
/** The made-up part library (part.json and geometry), by id. */
export function testParts() {
  const truckWheels = [];
  for (const x of [-0.76, 0.76]) for (const z of [-GAUGE / 2 - 0.03, GAUGE / 2 + 0.03]) truckWheels.push([x, WHEEL, z]);
  const parts = [
    parsePart(
      {
        format: 'margo-part',
        version: 1,
        id: 'arch-bar-truck',
        footprint: [2.3, 0.95, 2.2],
        detail: 'body',
        substrate: 'bare-iron',
        material: { color: 'ironwork', roughness: 0.75, metalness: 0.2 },
        sockets: { mount: { at: [0, 0.9, 0] } },
        wear: { wheels: truckWheels.map((at) => ({ at, radius: WHEEL })) },
        // Its wheels roll on the rails of the model `rail_track`: each tread's centre and radius, the axles across.
        intent: {
          'margo:mass': 1800,
          'margo:collider': 'mesh',
          'margo:contact': 'rolling',
          'margo:contactSurface': 'rail',
          'margo:contactTargetModel': 'rail_track',
          'margo:treads': truckWheels.flatMap((c) => [...c, WHEEL]),
          'margo:axle': [0, 0, 1],
        },
      },
      [
        merge(
          box([-1.15, 0.55, -1.0], [1.15, 0.72, -0.86]),
          box([-1.15, 0.55, 0.86], [1.15, 0.72, 1.0]),
          box([-0.25, 0.7, -1.05], [0.25, 0.9, 1.05]),
          ...truckWheels.map((c) => wheel(c, WHEEL, 0.13)),
          box([-0.79, WHEEL - 0.04, -0.85], [-0.73, WHEEL + 0.04, 0.85]),
          box([0.73, WHEEL - 0.04, -0.85], [0.79, WHEEL + 0.04, 0.85]),
        ),
        // Lower down, the side frames as one block and eight-sided wheels: the treads still stand on the rails.
        merge(box([-1.15, 0.55, -1.0], [1.15, 0.9, 1.0]), ...truckWheels.map((c) => wheel(c, WHEEL, 0.13, 8))),
      ],
    ),
    parsePart(
      {
        format: 'margo-part',
        version: 1,
        id: 'grab-iron',
        footprint: [0.04, 0.7, 0.08],
        detail: 'detail',
        substrate: 'bare-iron',
        material: { color: 'ironwork', roughness: 0.6, metalness: 0.4 },
        sockets: { mount: { at: [0, 0, 0] } },
        wear: { touch: [{ at: [0, 0, 0.05], radius: 0.3 }] },
      },
      [
        merge(
          box([-0.015, -0.35, 0.04], [0.015, 0.35, 0.07]),
          box([-0.015, 0.32, 0], [0.015, 0.35, 0.07]),
          box([-0.015, -0.35, 0], [0.015, -0.32, 0.07]),
        ),
      ],
    ),
    parsePart(
      {
        format: 'margo-part',
        version: 1,
        id: 'step',
        footprint: [0.45, 0.35, 0.3],
        detail: 'detail',
        substrate: 'bare-iron',
        material: { color: 'ironwork', roughness: 0.7, metalness: 0.3 },
        sockets: { mount: { at: [0, 0, 0] } },
        wear: { touch: [{ at: [0, -0.33, 0.12], radius: 0.25 }] },
      },
      [
        merge(
          box([-0.22, -0.35, 0.0], [0.22, -0.32, 0.28]),
          box([-0.22, -0.35, 0.0], [-0.2, 0, 0.03]),
          box([0.2, -0.35, 0], [0.22, 0, 0.03]),
        ),
      ],
    ),
    parsePart(
      {
        format: 'margo-part',
        version: 1,
        id: 'smokejack',
        footprint: [0.2, 0.65, 0.2],
        detail: 'detail',
        substrate: 'bare-iron',
        material: { color: 'ironwork', roughness: 0.85, metalness: 0.1 },
        sockets: { mount: { at: [0, 0, 0] } },
        wear: { stacks: [{ at: [0, 0.62, 0], width: 0.18 }] },
      },
      [merge(box([-0.08, 0, -0.08], [0.08, 0.55, 0.08]), box([-0.1, 0.55, -0.1], [0.1, 0.62, 0.1]))],
    ),
    parsePart(
      {
        format: 'margo-part',
        version: 1,
        id: 'rivet',
        footprint: [0.025, 0.025, 0.012],
        detail: 'fine',
        substrate: 'bare-iron',
        material: { color: 'ironwork', roughness: 0.6, metalness: 0.3 },
        sockets: { mount: { at: [0, 0, 0] } },
      },
      [box([-0.011, -0.011, 0], [0.011, 0.011, 0.01])],
    ),
  ];
  const byId = new Map(parts.map((p) => [p.id, p]));
  return (id) => byId.get(id);
}

/**
 * The test truck as the asset library writes it (part.json and a .glb, `libraryPart`): the frame `fx_truck_lod<n>` and
 * two wheelsets `fx_truck_front_axle_lod<n>` and `_rear_axle_lod<n>` at their axle centres, rolling on the rails. Each
 * axle's journal ends carry a bearing brass of the frame, which rests on the journal's top, touching it and never
 * crossing (a journal in its bearing with clearance), so the wheelsets can be drawn on their own and spin.
 */
export function testLibraryTruck({ sink = 0 } = {}) {
  const iron = { name: 'iron', color: [0.2, 0.2, 0.2, 1], roughness: 0.7, metalness: 0.3 };
  // `sink` (metres) lowers the brasses into the journals: a planted crossing for the gates.
  const brass = (x, z) => box([x - 0.04, WHEEL + 0.03 - sink, z - 0.04], [x + 0.04, WHEEL + 0.08, z + 0.04]);
  const frame = merge(
    box([-1.15, 0.5, -1.0], [1.15, 0.72, -0.86]),
    box([-1.15, 0.5, 0.86], [1.15, 0.72, 1.0]),
    box([-0.25, 0.7, -1.05], [0.25, 0.9, 1.05]),
    ...[-0.76, 0.76].flatMap((x) => [brass(x, -0.9), brass(x, 0.9)]),
  );
  const tread = GAUGE / 2 + 0.03;
  const wheelset = (sides) =>
    merge(
      wheel([0, 0, -tread], WHEEL, 0.13, sides),
      wheel([0, 0, tread], WHEEL, 0.13, sides),
      box([-0.06, -0.03, -0.95], [0.06, 0.03, 0.95]),
    );
  const axle = (name, x, level) => ({
    name: `fx_truck_${name}_lod${level}`,
    translation: [x, WHEEL, 0],
    geometry: wheelset(level ? 8 : 16),
    material: iron,
    ...(level
      ? {}
      : {
          extras: {
            'margo:collider': 'mesh',
            'margo:contact': 'rolling',
            'margo:contactSurface': 'rail',
            'margo:contactTargetModel': 'rail_track',
            'margo:treads': [0, 0, -tread, WHEEL, 0, 0, tread, WHEEL],
            'margo:axle': [0, 0, 1],
          },
        }),
  });
  const nodes = [0, 1].flatMap((level) => [
    { name: `fx_truck_lod${level}`, geometry: frame, material: iron, ...(level ? {} : { extras: { 'margo:mass': 1800 } }) },
    axle('front_axle', 0.76, level),
    axle('rear_axle', -0.76, level),
  ]);
  return {
    json: {
      id: 'arch-bar-truck',
      footprint: { min: [-1.18, 0, -1.05], max: [1.18, 0.9, 1.05], units: 'm' },
      sockets: { mount: { position: [0, 0.9, 0], orientation: [0, 0, 0, 1] } },
      placement: { source: 'mount' },
      detail: 'body',
    },
    glb: exportGLB({ nodes }),
  };
}
const L = 4.5, // half length of the car body
  W = 1.35, // half width
  FLOOR = 1.12,
  EAVE = 3.45,
  wood = 'painted-wood';
/** The caboose body a class module would build: pieces, sockets, panels and the spec hook. */
export function testBody() {
  const windows = [],
    glass = [],
    trim = [];
  for (const x of [-2.6, -1.2, 1.2, 2.6])
    for (const z of [W, -W]) {
      const s = Math.sign(z);
      windows.push(box([x - 0.42, 2.12, s > 0 ? z : z - 0.05], [x + 0.42, 2.2, s > 0 ? z + 0.05 : z])); // sill
      windows.push(box([x - 0.42, 2.86, s > 0 ? z : z - 0.04], [x + 0.42, 2.92, s > 0 ? z + 0.04 : z])); // head
      glass.push(box([x - 0.34, 2.2, s > 0 ? z + 0.003 : z - 0.013], [x + 0.34, 2.86, s > 0 ? z + 0.013 : z - 0.003]));
    }
  for (const z of [W, -W]) {
    const s = Math.sign(z);
    trim.push(box([-L, 1.95, s > 0 ? z : z - 0.03], [L, 2.02, s > 0 ? z + 0.03 : z])); // belt rail
    trim.push(box([-L, FLOOR, s > 0 ? z : z - 0.04], [L, FLOOR + 0.12, s > 0 ? z + 0.04 : z])); // side sill
  }
  // Corner posts wrap the corner outside the walls, on both faces (KB-KIT-OVERLAP1: centred on it, half of each stood
  // inside the body).
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const x = sx * L,
        z = sz * W;
      trim.push(box([Math.min(x, x - sx * 0.08), FLOOR, Math.min(z, z + sz * 0.04)], [Math.max(x, x - sx * 0.08), EAVE, Math.max(z, z + sz * 0.04)]));
      trim.push(box([Math.min(x, x + sx * 0.04), FLOOR, Math.min(z + sz * 0.04, z - sz * 0.08)], [Math.max(x, x + sx * 0.04), EAVE, Math.max(z + sz * 0.04, z - sz * 0.08)]));
    }
  const pieces = [
    {
      name: 'carbody',
      geometry: box([-L, FLOOR, -W], [L, EAVE, W]),
      material: { color: 'base', roughness: 0.55 },
      substrate: wood,
    },
    {
      name: 'trim',
      geometry: merge(...trim, ...windows),
      material: { color: 'trim', roughness: 0.5 },
      substrate: wood,
      detail: 'detail',
    },
    {
      name: 'glass',
      geometry: merge(...glass),
      material: { color: 'glass', roughness: 0.08 },
      substrate: 'glass',
      detail: 'detail',
    },
    {
      name: 'roof',
      geometry: box([-L - 0.12, EAVE, -W - 0.12], [L + 0.12, EAVE + 0.1, W + 0.12]),
      material: { color: 'roof', roughness: 0.9 },
      substrate: 'canvas',
    },
    {
      name: 'cupola',
      geometry: merge(
        box([-1.0, EAVE + 0.1, -1.05], [1.0, EAVE + 0.95, 1.05]),
        box([-1.1, EAVE + 0.95, -1.15], [1.1, EAVE + 1.03, 1.15]),
      ),
      material: { color: 'base', roughness: 0.55 },
      substrate: wood,
    },
    {
      name: 'underframe',
      geometry: merge(
        box([-L - 0.2, FLOOR - 0.22, -W + 0.1], [L + 0.2, FLOOR, W - 0.1]),
        box([-L - 0.75, FLOOR - 0.06, -W + 0.15], [L + 0.75, FLOOR, W - 0.15]),
      ),
      material: { color: 'ironwork', roughness: 0.8, metalness: 0.15 },
      substrate: 'bare-iron',
      flex: true,
    },
  ];
  const sockets = {
    truck_front: { at: [3.0, FLOOR - 0.22, 0] },
    truck_rear: { at: [-3.0, FLOOR - 0.22, 0] },
    // On the side wall's face, clear of the corner posts and below the belt rail: a grab iron's feet bear on the wall.
    grab_front: { at: [L - 0.45, 1.6, W], forward: [1, 0, 0] },
    grab_rear: { at: [-L + 0.45, 1.6, W], forward: [1, 0, 0] },
    // The steps hang from the platform deck's underside (`face`, outward): a library step's hanger bracket stands
    // above its mount, so the step is slid down until the bracket meets the deck rather than passing into it.
    step_front: { at: [L + 0.45, FLOOR - 0.06, W - 0.4], face: [0, -1, 0] },
    step_rear: { at: [-L - 0.45, FLOOR - 0.06, W - 0.4], face: [0, -1, 0] },
    smokejack: { at: [-2.4, EAVE + 0.1, 0.5] },
  };
  const panels = {
    letterboard_left: { origin: [-3.4, 3.02, W], u: [6.8, 0, 0], v: [0, 0.38, 0] },
    letterboard_right: { origin: [3.4, 3.02, -W], u: [-6.8, 0, 0], v: [0, 0.38, 0] },
    number_left: { origin: [-0.6, 2.3, W], u: [1.2, 0, 0], v: [0, 0.4, 0] },
    // Between the side sill and the belt rail, so a patch never runs under the rail's trim.
    lower_left: { origin: [-L + 0.1, FLOOR + 0.14, W], u: [2 * L - 0.2, 0, 0], v: [0, 0.68, 0] },
    lower_right: { origin: [L - 0.1, FLOOR + 0.14, -W], u: [-(2 * L - 0.2), 0, 0], v: [0, 0.68, 0] },
  };
  return {
    pieces,
    sockets,
    panels,
    causes: { forward: [1, 0, 0], up: [0, 1, 0] },
    spec: { format: 'test-spec', note: 'the rail generator writes margo-rail-spec here' },
  };
}

/** The test vehicle's spec, numbered `number`. */
export function testSpec(number = '17', maintenance = 'average') {
  return {
    format: 'margo-vehicle-spec',
    version: 1,
    class: 'rail',
    id: `test-caboose-${number}`,
    name: 'Test cupola caboose',
    modelledOn: 'a generic 1880s American four-wheel-truck wooden cupola caboose',
    era: [1880, 1895],
    region: 'North America',
    sources: {
      cbd: {
        title: "Master Car Builders' Association, Car Builder's Dictionary, 1895",
        url: 'https://archive.org/details/cu31924032183513',
      },
    },
    dims: {
      gauge: { value: 1.435, unit: 'm', kind: 'measured', source: 'cbd' },
      bodyLength: {
        value: 9.0,
        unit: 'm',
        kind: 'assumed',
        assumed: 'a short caboose body, to be read from the dictionary plates',
      },
      wheelRadius: { value: 0.42, unit: 'm', kind: 'typical', source: 'cbd' },
    },
    parts: [
      { part: 'arch-bar-truck', at: 'truck_front', name: 'truck-front' },
      { part: 'arch-bar-truck', at: 'truck_rear', name: 'truck-rear' },
      { part: 'grab-iron', at: 'grab_front', mirror: true, name: 'grab-front' },
      { part: 'grab-iron', at: 'grab_rear', mirror: true, name: 'grab-rear' },
      { part: 'step', at: 'step_front', mirror: true, name: 'step-front' },
      { part: 'step', at: 'step_rear', mirror: true, name: 'step-rear' },
      { part: 'smokejack', at: 'smokejack', name: 'smokejack' },
      {
        part: 'rivet',
        along: [
          [-L - 0.15, FLOOR - 0.12, W - 0.1],
          [L + 0.15, FLOOR - 0.12, W - 0.1],
        ],
        spacing: 0.3,
        mirror: true,
        name: 'rivets',
      },
    ],
    livery: {
      name: 'Test Railroad 1885',
      number,
      colors: {
        base: '#7a2e1f',
        trim: '#4a2a1c',
        roof: '#1e1c1a',
        ironwork: '#161514',
        lettering: '#e6d5a2',
        glass: '#1d2326',
      },
      lettering: [
        { text: 'TEST RAILROAD', panel: 'letterboard_left', height: 0.24 },
        { text: 'TEST RAILROAD', panel: 'letterboard_right', height: 0.24 },
        { text: '{number}', panel: 'number_left', height: 0.3 },
      ],
    },
    wear: { class: 'rail-steam', maintenance, climate: { temperature: 288, relativeHumidity: 0.65 } },
  };
}
