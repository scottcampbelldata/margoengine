// The Fitzgerald storm page (examples/fitzgerald/main.js), round 13 of the film's look (2026-11-30):
// - KB-FITZ-WAKECLOCK1: the page stepped ShipWakes' clock by film deltas from 0 (`advanceTime`), while each ship's path
//   reads that clock as the wave clock (film time plus SEA0), so the paths were read an hour before the shot and her
//   wake, waterline foam and turbulent trail were drawn where she had been, not under her. The wakes now read the
//   sea's own clock (ShipWakes `clock: 'surface'`, packages/water/test/ships.test.js).
// - KB-FITZ-LUXUNITS1: the sky lit the scene with its sun at 1 while her lamps are in candela and the moon in lux, so at
//   dusk the 2,500 cd deck lamps stood about 100,000 times too strong against the daylight (hard, blown pools on the
//   hatch covers, lamp-lit spray veils). The sky now lights in lux (`intensity: SUN_ILLUMINANCE`).
// The page's choices are checked by what they do (ride.js wakeShip, exposure.js meterOptions, called here) and its
// wiring on the parsed page (TypeScript's parser, compared node by node with whitespace dropped), never on main.js's
// text: a reformat of main.js broke three regular expressions here while the page did the same thing (2026-12-06).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { SEA0, wakeShip } from '../examples/fitzgerald/ride.js';
import { DUSK_STOPS, duskStops, meterOptions } from '../examples/fitzgerald/exposure.js';

// A node's code with comments, spaces, line breaks and trailing commas dropped: the same for any layout of the same code.
const canon = (text) =>
  text
    .replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, '')
    .replace(/,([)\]}])/g, '$1');
const parse = (text) => {
  const nodes = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;
    nodes.push(node);
    for (const [key, value] of Object.entries(node))
      if (key !== 'type' && value && typeof value === 'object') walk(value);
  })(parseAst(text, { lang: 'js', sourceType: 'module' }));
  return { nodes, code: (node) => canon(text.slice(node.start, node.end)) };
};
const page = parse(readFileSync(new URL('../examples/fitzgerald/main.js', import.meta.url), 'utf8')),
  { nodes, code } = page;
const forms = new Set(nodes.map(code));
// The page holds this expression or statement somewhere, however it is laid out.
const has = (snippet) => forms.has(canon(snippet));
// The calls (or `new`s) of `callee` as written, e.g. 'ShipWakes.attach', and an object literal's property value as code.
const calls = (callee, type = 'CallExpression') => nodes.filter((n) => n.type === type && code(n.callee) === callee);
const property = (object, key) => {
  assert.equal(object?.type, 'ObjectExpression', `an object literal holding ${key}`);
  const found = object.properties.find((p) => p.type === 'Property' && code(p.key) === key);
  return found && code(found.value);
};
const first = (snippet) => {
  const at = nodes.find((n) => code(n) === canon(snippet));
  assert.ok(at, `the page holds ${snippet}`);
  return at.start;
};

test('the layout-free reading of the page sees through a reformat', () => {
  const a = parse('f({ path: ((track) => (t) => track(t - SEA0))(bake.path(0)), });'),
    b = parse(
      'f({\n  path: (\n    (track) => (t) =>\n      track(t - SEA0) // the wave clock\n  )(bake.path(0)),\n});',
    );
  assert.equal(a.code(a.nodes[0]), b.code(b.nodes[0]));
});

test('the Fitzgerald wakes read her path and heading on the wave clock their paths are written on', () => {
  const track = (t) => [t, -t],
    bake = { path: (index) => (assert.equal(index, 0), track), hullAt: (index, t) => ({ heading: index + t / 10 }) },
    ship = wakeShip('hull', bake);
  assert.equal(ship.hull, 'hull');
  assert.deepEqual(ship.path(SEA0 + 12), [12, -12], 'the wake clock is film time plus SEA0');
  assert.equal(ship.heading(SEA0 + 12), 1.2, 'her heading is the ride bake at the same film time');
  const [attach] = calls('ShipWakes.attach');
  assert.ok(attach, 'the page attaches ShipWakes');
  const options = attach.arguments[1];
  assert.equal(property(options, 'surface'), 'water');
  assert.equal(property(options, 'clock'), "'surface'", "the wakes read the water's clock");
  assert.ok(has('wakeShip(FITZ.hull, bake)'), "her wake is the ride's");
  assert.ok(has('water.setTime(T + SEA0)'), 'the water is set to the wave clock at each frame');
  assert.ok(
    !nodes.some(
      (n) =>
        n.type === 'MemberExpression' &&
        /wakes/i.test(code(n.object)) &&
        /^(advanceTime|setTime)$/.test(code(n.property)),
    ),
    'no separate wake clock to drift',
  );
});

test('the Fitzgerald page lights its sky in lux, the units of its lamps and moon', () => {
  const sky = nodes.find((n) => n.type === 'ImportDeclaration' && n.source.value === '@margoengine/sky/base');
  const names = sky?.specifiers.map((e) => e.imported?.name) ?? [];
  assert.ok(names.includes('Sky') && names.includes('SUN_ILLUMINANCE'), 'Sky and SUN_ILLUMINANCE from sky/base');
  const lighting = nodes.find((n) => n.type === 'Property' && code(n.key) === 'lighting');
  assert.ok(lighting, 'the sky has its lighting');
  assert.equal(property(lighting.value, 'intensity'), 'SUN_ILLUMINANCE');
});

// KB-FITZ-HANDED1 (round 14): course.js took +Z as north, a mirrored frame in the engine's right-handed Y-up world, so
// starboard() pointed at her port side (preview-ship-4 showed the red port sidelight to a camera "to starboard"), the
// sun stood in the wrong quarter and the seas came at her port quarter. North is -Z, as @margoengine/sky/astro has it.
import { forward, starboard, shipAngle } from '../examples/fitzgerald/course.js';
import { sunPosition } from '@margoengine/sky/astro';
import { degrees, compassDirection, compassRight, compassToAzimuth } from '@margoengine/sky/sun';

const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-12);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

test("the Fitzgerald course frame is the sky's: north -Z, east +X, the noon sun to the south", () => {
  assert.ok(near(forward(0), [0, 0, -1]), 'compass 0 is -Z, north');
  assert.ok(near(forward(90), [1, 0, 0]), 'compass 90 is +X, east');
  const noon = sunPosition(new Date('1975-11-10T17:40:00Z'), { latitude: degrees(47), longitude: degrees(-85.1) });
  assert.ok(noon.direction[2] > 0.5, 'the sun at local noon in November stands to the south, +Z');
});

test('starboard is her right hand: forward x up, and the engine ship angle turns her body the same way', () => {
  for (const h of [0, 39, 141, 225, 300]) {
    assert.ok(near(starboard(h), cross(forward(h), [0, 1, 0])), `starboard is forward x up at ${h}`);
    // ShipRide headingRotation: the body's bow (+X) turned to the engine angle a (0 toward +Z, 90 toward +X), its
    // starboard (+Z) a quarter turn on, by the yaw (a - 90) about +Y.
    const a = ((shipAngle(h) - 90) * Math.PI) / 180,
      yaw = (v) => [v[0] * Math.cos(a) + v[2] * Math.sin(a), v[1], -v[0] * Math.sin(a) + v[2] * Math.cos(a)];
    assert.ok(near(yaw([1, 0, 0]), forward(h)), `her bow runs along compass ${h}`);
    assert.ok(near(yaw([0, 0, 1]), starboard(h)), `her starboard side faces starboard at ${h}`);
  }
});

test("the course's compass helpers are the sky's, so the page cannot map a heading its own way", () => {
  assert.equal(forward, compassDirection);
  assert.equal(starboard, compassRight);
  assert.equal(shipAngle, compassToAzimuth);
});

test("the page takes the sun and moon in astro's frame, unturned, now that its course frame is the same", () => {
  assert.ok(![...forms].some((form) => form.includes('-b.direction[2]')), 'no z turned over');
  assert.ok(has('sun = sunPosition(when, observer)'), "the sun is astro's");
});

// KB-FITZ-DUSKEV1 then KB-FITZ-DUSKWHITE1: dusk was first set by eye, then by a reading of the measured daylight table
// (about 480 lux) while the drawn scene lit level ground with about 7,800 lux, so every dusk frame stood white. Dusk is
// now metered on the drawn light by the package meter (sky/scenes ExposureMeter), DUSK_STOPS under, before any frame.
test('dusk is metered on the drawn scene light by the package meter, not a daylight table', () => {
  assert.ok(!nodes.some((n) => n.type === 'Identifier' && /groundIlluminance|duskEv|duskLux/.test(n.name)));
  assert.equal(DUSK_STOPS, -2);
  assert.equal(duskStops(new URLSearchParams('')), -2);
  assert.equal(duskStops(new URLSearchParams('duskStops=-1.5')), -1.5);
  const nightVision = {};
  assert.deepEqual(meterOptions({ isNight: false, nightCompensation: -2, nightVision, nits: false, dusk: -2 }), {
    compensation: -2,
  });
  assert.ok(has('DUSK_STOPS = duskStops(q)'), 'the page takes its dusk stops from exposure.js');
  const [attach] = calls('ExposureMeter.attach');
  assert.ok(attach, 'the page meters with ExposureMeter');
  const options = attach.arguments[3];
  assert.ok(
    options?.type === 'CallExpression' && code(options.callee) === 'meterOptions',
    'with exposure.js meterOptions',
  );
  const given = options.arguments[0];
  assert.equal(property(given, 'isNight'), 'isNight');
  assert.equal(property(given, 'nightCompensation'), 'NIGHT_COMPENSATION');
  assert.equal(property(given, 'nightVision'), 'nightVision');
  assert.equal(property(given, 'nits'), "q.has('nits')");
  assert.equal(property(given, 'dusk'), 'DUSK_STOPS');
  const meter = nodes.find((n) => n.type === 'VariableDeclarator' && code(n.id) === 'meter');
  assert.equal(meter?.init.type, 'ConditionalExpression', 'an `ev` in the address holds the exposure instead');
  assert.equal(code(meter.init.test), "q.has('ev')");
  assert.equal(code(meter.init.consequent), 'null');
  // Metered once the sky is ready and a frame drawn, before the shot tool's hooks exist.
  assert.ok(first('await sky.ready') < first('await meter.meter()'));
  assert.ok(first('await meter.meter()') < first('window.fitz'));
});

test('the night is metered from the light under the deck, two under, with no sky gain or hand-set nits', () => {
  const nightVision = { rods: true };
  assert.deepEqual(meterOptions({ isNight: true, nightCompensation: -2, nightVision, nits: false, dusk: -2 }), {
    compensation: -2,
    nightVision,
  });
  assert.deepEqual(meterOptions({ isNight: true, nightCompensation: -2, nightVision, nits: true, dusk: -2 }), {
    compensation: -2,
    nightVision: undefined,
  });
  const [made] = calls('NightVision', 'NewExpression');
  assert.equal(property(made.arguments[0], 'luminance'), "Number(q.get('nits')??1)");
  const conditionals = nodes.filter((n) => n.type === 'ConditionalExpression' && code(n.test) === 'isNight');
  for (const c of conditionals) assert.ok(!['1.5', '-0.6'].includes(code(c.consequent)), 'no sky gain or ev by eye');
  assert.ok(![...forms].some((form) => form.endsWith('??0.04')), 'no hand-set night-vision nits');
});

test('her spray reads the drawn sea at her sides on the ride clock', () => {
  const [splash] = calls('ShipSplash', 'NewExpression');
  assert.equal(property(splash.arguments[0], 'sea'), '(x,z,t)=>water.sample(x,z,t+sprayStart+SEA0).height');
});
