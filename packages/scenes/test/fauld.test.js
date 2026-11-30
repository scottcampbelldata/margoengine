// The Fauld places on the CPU: both entries share one world (places, slots, size), every place and building slot lies
// inside the 6.4 km square, the building and cattle slots are named and empty, and every Fauld shot file under
// tools/shot/shots names its place, era and sky, keeps its camera inside the world and looks at its subject.
// The drawing is proved on a real GPU by fauld-still.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as countryside from '@margoengine/scenes/fauld-countryside';
import * as crater from '@margoengine/scenes/fauld-crater';
import * as blast from '@margoengine/scenes/fauld-blast';
import { scenes } from '@margoengine/scenes';
import { SURFACES } from '@margoengine/materials/presets';

const shots = new URL('../../../tools/shot/shots/', import.meta.url);

test('both entries share one world: the same size, centre, places and slots', () => {
  assert.equal(countryside.FAULD_SIZE, 6400);
  assert.equal(crater.FAULD_PLACES, countryside.FAULD_PLACES);
  assert.equal(crater.FAULD_SLOTS, countryside.FAULD_SLOTS);
  assert.deepEqual(countryside.FAULD_CENTRE, { easting: 418225, northing: 327725 });
  assert.equal(typeof countryside.attach, 'function');
  assert.equal(typeof crater.attach, 'function');
});

test('every place and slot is inside the world; the crater is the origin', () => {
  const half = countryside.FAULD_SIZE / 2;
  assert.deepEqual([...countryside.FAULD_PLACES.crater], [0, 0]);
  for (const [name, at] of Object.entries(countryside.FAULD_PLACES))
    assert.ok(Math.abs(at[0]) < half && Math.abs(at[1]) < half, `${name} at ${at}`);
  for (const name of ['church', 'inn', 'cottages', 'farmhouse', 'kilnWorks', 'guardHut', 'cattle']) {
    const slot = countryside.FAULD_SLOTS[name];
    assert.ok(slot, `${name} slot`);
    assert.ok(Math.abs(slot.at[0]) < half && Math.abs(slot.at[1]) < half);
    assert.ok(Number.isFinite(slot.turn));
  }
  assert.ok(Object.isFrozen(countryside.FAULD_SLOTS) && Object.isFrozen(countryside.FAULD_PLACES));
});

test('the slot models are the Tripo set, each standing only in its eras (no cattle on the 1944 crater day)', () => {
  const tripo = new Set([
    'church_st_werburgh',
    'cock_inn',
    'cottage_row',
    'kiln_works',
    'guard_hut',
    'nfs_tender',
    'wvs_van',
    'cattle',
  ]);
  for (const [name, slot] of Object.entries(countryside.FAULD_SLOTS)) {
    if (slot.model !== undefined) assert.ok(tripo.has(slot.model), `${name} model ${slot.model}`);
    assert.ok(slot.eras.length > 0 && slot.eras.every((e) => ['before', '1944', 'today'].includes(e)), name);
  }
  assert.ok(!countryside.FAULD_SLOTS.cattle.eras.includes('1944'));
  assert.deepEqual([...countryside.FAULD_SLOTS.nfsTender.eras], ['1944']);
});

// The tunnel rows share the fr numbering; they are read by the next test.
const tunnelRow = (s) => s.shot.scene === 'fauld-tunnels';
const FAULD_TUNNEL_STATES = scenes.find((scene) => scene.name === 'fauld-tunnels').settings.state.options;

test('every Fauld shot file names its place, era and sky and keeps its camera in the world, looking at its subject', () => {
  const files = readdirSync(shots).filter((f) => /^fauld-fr\d{3}\.json$/.test(f));
  const outdoor = files.filter((f) => !tunnelRow(JSON.parse(readFileSync(new URL(f, shots), 'utf8'))));
  assert.equal(outdoor.length, 102);
  const half = countryside.FAULD_SIZE / 2;
  for (const f of outdoor) {
    const s = JSON.parse(readFileSync(new URL(f, shots), 'utf8'));
    assert.equal(s.format, 'margo-cutscene', f);
    // The tool's page with its query; the tool adds the page's ground under the camera and target (page.ground).
    assert.equal(s.shot.page.path, 'packages/scenes/test/fauld-still.html', f);
    const q = new URLSearchParams(s.shot.page.query);
    assert.ok(['crater', 'countryside', 'blast'].includes(q.get('place')), `${f} place`);
    assert.ok(['before', '1944', 'today'].includes(q.get('era')), `${f} era`);
    assert.ok(
      ['dawn', 'lowSun', 'overcast', 'grey', 'dusk', 'night', 'snow', 'rain', 'mist'].includes(q.get('sky')),
      `${f} sky`,
    );
    assert.equal(s.shot.page.ground, 'fauldStill.height', f);
    assert.ok(s.shot.probes.mid > 0 && s.shot.probes.mid < s.duration, `${f} mid probe`);
    assert.ok(s.shot.subject.target.every(Number.isFinite) && s.shot.subject.size > 0, `${f} subject`);
    const cam = s.tracks.find((t) => t.type === 'camera');
    for (const k of cam.keys) {
      assert.ok(
        k.position.every(Number.isFinite) && Math.abs(k.position[0]) < half && Math.abs(k.position[2]) < half,
        f,
      );
      assert.ok(k.position[1] >= 0.3, `${f} camera ${k.position[1]} m above the ground`);
      assert.ok(k.fov > 1 && k.fov < 120, `${f} fov ${k.fov}`);
      const d = Math.hypot(k.target[0] - k.position[0], k.target[2] - k.position[2]);
      assert.ok(d > 1, `${f} camera stands on its target`);
    }
  }
});

test('every Fauld tunnel shot file names its place, era and lighting state and keeps its camera off the floor, looking at its subject', () => {
  const files = readdirSync(shots).filter((f) => /^fauld-fr\d{3}\.json$/.test(f));
  const tunnels = files
    .map((f) => [f, JSON.parse(readFileSync(new URL(f, shots), 'utf8'))])
    .filter(([, s]) => tunnelRow(s));
  assert.equal(tunnels.length, 56);
  for (const [f, s] of tunnels) {
    assert.equal(s.format, 'margo-cutscene', f);
    assert.equal(s.shot.page.path, 'examples/fauld/index.html', f);
    const q = s.shot.page.query;
    assert.equal(q.place, 'tunnels', f);
    assert.equal(q.era, '1944', f);
    assert.ok(FAULD_TUNNEL_STATES.includes(q.state), `${f} state ${q.state}`);
    assert.equal(`fauld-${q.shot}.json`, f);
    assert.ok(s.shot.probes.mid > 0 && s.shot.probes.mid < s.duration, `${f} mid probe`);
    assert.ok(s.shot.subject.target.every(Number.isFinite) && s.shot.subject.size > 0, `${f} subject`);
    const cam = s.tracks.find((t) => t.type === 'camera');
    for (const k of cam.keys) {
      assert.ok(k.position.every(Number.isFinite), f);
      assert.ok(k.position[1] >= 0.1, `${f} camera ${k.position[1]} m above the floor`);
      assert.ok(k.fov > 1 && k.fov < 120, `${f} fov ${k.fov}`);
      const d = Math.hypot(...k.target.map((v, i) => v - k.position[i]));
      assert.ok(d > 0.1, `${f} camera stands on its target`);
    }
  }
});

// Fauld recut round 5: the volumetric stratus default (300 to 900 m) put the 400 to 700 m drone cameras inside the
// cloud, so fr074 and every aerial row read as thick haze. The grey deck's base clears every camera over the highest
// ground of the height grid (176.2 m, OS Terrain 50 tiles SK12, SK13, SK22, SK23).
test('the overcast deck stands above every Fauld camera', () => {
  const { bottom, top } = countryside.FAULD_CLOUD_DECK;
  assert.equal(crater.FAULD_CLOUD_DECK, countryside.FAULD_CLOUD_DECK);
  assert.ok(top > bottom);
  let highest = 0;
  for (const name of readdirSync(shots).filter((f) => /^fauld-fr\d+\.json$/.test(f))) {
    const json = JSON.parse(readFileSync(new URL(name, shots), 'utf8'));
    if (json.shot.scene === 'fauld-tunnels') continue;
    for (const k of json.tracks[0].keys) highest = Math.max(highest, k.position[1]);
  }
  assert.ok(highest >= 400, `the drone rows fly at ${highest} m`);
  assert.ok(bottom > highest + 176.2, `deck base ${bottom} m over a camera ${highest} m above ground up to 176.2 m`);
});

// Fauld recut round 6 (fr072): a 900 m drone row put its lens 100 m under the deck, in the wisps. The deck is a world
// setting shared by about 20 overcast shots, so cameras come down instead: every fauld-blast camera key stays 150 m or
// more under the deck's base in world height (its height above the ground plus the OS Terrain 50 ground under it,
// fauld-blast-ground.json, written with the shot files by tools/shot/fauld-shots.mjs).
test('every fauld-blast camera stays 150 m under the cloud deck in world height', () => {
  const { bottom } = countryside.FAULD_CLOUD_DECK;
  const ground = JSON.parse(readFileSync(new URL('./fauld-blast-ground.json', import.meta.url), 'utf8'));
  let checked = 0;
  for (const name of readdirSync(shots).filter((f) => /^fauld-fr\d+\.json$/.test(f))) {
    const json = JSON.parse(readFileSync(new URL(name, shots), 'utf8'));
    if (json.shot.scene !== 'fauld-blast') continue;
    const id = name.slice('fauld-'.length, -'.json'.length),
      keys = json.tracks.find((t) => t.type === 'camera').keys,
      under = ground[id];
    assert.ok(under, `${name}: no ground record; run node tools/shot/fauld-shots.mjs`);
    assert.equal(under.length, keys.length, `${name}: ground record out of date; run node tools/shot/fauld-shots.mjs`);
    keys.forEach((k, i) => {
      const [x, z, g] = under[i];
      assert.deepEqual([x, z], [k.position[0], k.position[2]], `${name}: ground record out of date`);
      const world = k.position[1] + g;
      assert.ok(world <= bottom - 150, `${name} key ${i}: camera at ${world.toFixed(1)} m, deck base ${bottom} m`);
      checked++;
    });
  }
  assert.ok(checked > 0);
});

test("fauld-blast's crater is sized by the crater physics: the releases as one charge in the store, its rim 245 m across", async () => {
  const dig = await blast.fauldDig(blast.FAULD_BLASTS);
  // The survey's rim, 220 by 270 m (Fielder and Guest), against the lip's crest, within the scaling's 26 percent
  // scatter in a length (H. F. Cooper 1976: identical shots differ by a factor of 2 in volume).
  assert.ok(Math.abs((2 * dig.lip) / 245 - 1) < 0.26, `${2 * dig.lip} m across its rim`);
  const e = dig.event;
  assert.equal(e.kind, 'crater');
  assert.equal(e.start, 0);
  assert.equal(e.radius, dig.radius);
  assert.equal(e.depth, dig.depth);
  // The time it takes to form, 0.8 sqrt(V^(1/3) / g), a few seconds; the bulked share thrown beyond the rim.
  assert.ok(Math.abs(e.duration - 0.8 * Math.sqrt(Math.cbrt(dig.volume) / 9.80665)) < 1e-9);
  assert.ok(Math.abs(e.ejecta - 0.6 * 1.09) < 1e-12);
  // The energy-weighted centre of the two releases, near the store's middle; the launch 0.78 sqrt(g R) at the rim.
  assert.ok(Math.hypot(e.center[0], e.center[1]) < 10, `${e.center}`);
  assert.ok(Math.abs(dig.launch - 1.32 * Math.sqrt(9.80665 * dig.radius)) < 1e-9);
  await assert.rejects(blast.fauldDig([]), RangeError);
  await assert.rejects(blast.fauldDig([{ at: 0, at_: [0, 0], tnt: 0 }]), RangeError);
});

test("given the ground, fauld-blast's crater throws its blocks: secondaries where its missiles land, rays from every fragment's mass", async () => {
  const plain = await blast.fauldDig(blast.FAULD_BLASTS);
  assert.equal(plain.secondaries, null);
  assert.equal(plain.event.rays, undefined, 'without the ground the crater keeps its noise rays and pits');
  const dig = await blast.fauldDig(blast.FAULD_BLASTS, 9.80665, { height: () => 0 }),
    pits = dig.secondaries.craters,
    vent = Math.sqrt((2 * 0.4 * dig.depth) / 9.80665);
  assert.equal(dig.secondaries.kind, 'craters');
  // Its coherent missiles (EARTH-06, fitted to Sedan): a few hundred, each digging a pit, under Fielder and Guest's few
  // thousand, many of which live bombs dug.
  assert.ok(
    dig.blocks > 100 && dig.blocks < 1000 && pits.length > 50 && pits.length <= dig.blocks,
    `${pits.length} of ${dig.blocks}`,
  );
  // Every pit after the dome vents, beyond the bowl's centre, at least the smallest kept (0.75 m) and no deeper than wide.
  for (const p of pits) {
    assert.ok(p.start > vent && p.radius >= 0.75 && p.depth < p.radius);
    assert.ok(Math.hypot(p.center[0] - dig.event.center[0], p.center[1] - dig.event.center[1]) > 0.5 * dig.radius);
  }
  // The rays: 32 sectors of landed mass, none empty; the crater leaves its noise pits to the real ones.
  assert.equal(dig.event.rays.length, 32);
  assert.ok(dig.event.rays.every((m) => m > 0));
  assert.equal(dig.event.pits, false);
  // Its noise blocks too: the real ones lie where they came to rest, every block thrown.
  assert.equal(dig.event.blocks, false);
  assert.equal(dig.landed.length, dig.blocks);
  for (const b of dig.landed)
    assert.ok(b.diameter >= 0.25 && Number.isFinite(b.height) && Math.hypot(...b.at) > 0.5 * dig.radius);
  // The broken ejecta's spoil round it, its ledger closed: missiles + spoil + fines = what was thrown.
  const { ejected, coherent, spoil, fines } = dig.spoil.ledger;
  assert.ok(spoil > 0.5 * ejected && Math.abs(coherent + spoil + fines - ejected) < 1e-9 * ejected);
  assert.equal(plain.spoil, null);
  // The same ground for the same releases (seeded).
  const again = await blast.fauldDig(blast.FAULD_BLASTS, 9.80665, { height: () => 0 });
  assert.deepEqual(again.secondaries.craters, pits);
  // One block in five is the store's white gypsum, drawn with the library's gypsum blocks (rock_07's dark scan cannot be
  // tinted white).
  const white = dig.landed.filter((_, i) => blast.fauldGypsum(i)).length;
  assert.equal(white, Math.ceil(dig.landed.length / 5));
});

test('regression: fr062 and fr065 are framed on the physics crater, inside its bowl and at a gypsum block it landed', () => {
  // Framed on the old crater model, fr062 looked from 2 m into the bowl's floor and fr065 at bare floor where no block lands.
  const shot = (id) =>
    JSON.parse(readFileSync(new URL(`../../../tools/shot/shots/fauld-${id}.json`, import.meta.url), 'utf8'));
  const inside = shot('fr062'),
    gypsum = shot('fr065'),
    [p0] = inside.tracks[0].keys,
    centre = [2.75, -1.25];
  // The camera stands in the bowl (radius 131 m) and looks across it at its far wall, past the centre.
  const r = (p) => Math.hypot(p[0] - centre[0], p[2] - centre[1]);
  assert.ok(r(p0.position) < 60 && r(p0.target) > 80 && r(p0.target) < 131, `${r(p0.position)} m, ${r(p0.target)} m`);
  // fr065 looks at a gypsum block of about a tonne (0.7 to 1.3 m) out on the fields, from 6 of its widths.
  const [g0] = gypsum.tracks[0].keys,
    d = Math.hypot(g0.position[0] - g0.target[0], g0.position[2] - g0.target[2]);
  assert.ok(gypsum.shot.subject.size >= 0.7 && gypsum.shot.subject.size <= 1.3, `${gypsum.shot.subject.size} m`);
  assert.ok(r(gypsum.shot.subject.target) > 131, 'outside the bowl');
  assert.ok(Math.abs(d / (6 * gypsum.shot.subject.size) - 1) < 0.1, `${d} m off`);
});

test('fauld-blast shares the world, holds the two releases 1.6 s apart and checks its film time before building', async () => {
  assert.equal(blast.FAULD_PLACES, countryside.FAULD_PLACES);
  assert.ok(Object.isFrozen(blast.FAULD_BLASTS));
  assert.deepEqual(
    blast.FAULD_BLASTS.map((b) => b.at),
    [0, 1.6],
  );
  // 4,000 t of TNT equivalent in all.
  assert.equal(
    blast.FAULD_BLASTS.reduce((s, b) => s + b.tnt, 0),
    4e6,
  );
  // A bad time rejects before the world is built, so an engine with nothing on it is never touched.
  await assert.rejects(blast.attach({}, { time: -1 }), RangeError);
  await assert.rejects(blast.attach({}, { time: 3601 }), RangeError);
  assert.ok(scenes.some((s) => s.name === 'fauld-blast' && s.entry === '@margoengine/scenes/fauld-blast'));
});

test('regression: before the blast the ground has no crater, though the modern survey under it holds the hollow', async () => {
  // A survey of flat ground at 120 m with today's hollow, 30 m deep and about 100 m across, at the crater's centre.
  const { FAULD_CENTRE } = countryside,
    dem = (e, n) => {
      const dx = e - FAULD_CENTRE.easting,
        dn = n - FAULD_CENTRE.northing;
      return 120 - 30 * Math.exp(-(dx * dx + dn * dn) / (2 * 50 * 50));
    },
    ground = await countryside.layFauldGround({ dem, era: 'before' });
  try {
    for (const [x, z] of [
      [0, 0],
      [40, -30],
      [-90, 60],
      [150, 0],
    ])
      assert.ok(Math.abs(ground.height(x, z) - 120) < 0.5, `the ridge at ${x}, ${z}: ${ground.height(x, z)} m`);
    // Beyond the filled disc the survey is the ground.
    assert.ok(Math.abs(ground.height(400, 0) - dem(FAULD_CENTRE.easting + 400, FAULD_CENTRE.northing)) < 1e-3);
  } finally {
    ground.dispose();
  }
  // 1944's ground under the physics crater is the same filled ridge: its crater is dug by fauldDig, not the survey's pit.
  const fresh = await countryside.layFauldGround({ dem, era: '1944' });
  try {
    assert.ok(Math.abs(fresh.height(0, 0) - 120) < 0.5, `1944 under its crater: ${fresh.height(0, 0)} m`);
  } finally {
    fresh.dispose();
  }
  // The blast's releases live with the crater's physics and are the same object through the blast entry.
  const dig = await import('@margoengine/scenes/fauld-blast');
  assert.equal(dig.FAULD_BLASTS, blast.FAULD_BLASTS);
});

for (const file of ['fauld-dustfall-grid', 'fauld-dustfall-fines-grid'])
  test(`the 1944 ${file} holds what the column laid: its integral is the generator's total`, async () => {
    // The generated module is bundled into the 1944 places' lazy chunk; read its source.
    const header = readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8'),
      field = (name) => Number(header.match(new RegExp(`${name}: (-?[\\d.]+)`))[1]),
      g = {
        columns: field('columns'),
        rows: field('rows'),
        width: field('width'),
        depth: field('depth'),
        low: field('low'),
        decades: field('decades'),
        data: header.match(/data: '([^']+)'/)[1],
      },
      down = Number(header.match(/Down (\d+) t/)[1]) * 1000,
      bytes = Buffer.from(g.data, 'base64'),
      n = g.rows + 1,
      cell = (g.width / g.columns) * (g.depth / g.rows);
    assert.equal(bytes.length, (g.columns + 1) * (g.rows + 1));
    // The bed's vertex areas: a quarter cell at a corner, a half on an edge, a whole inside (the triangles' sixths summed).
    let total = 0;
    for (let k = 0; k < bytes.length; k++) {
      const b = bytes[k];
      if (!b) continue;
      const r = k % n,
        c = Math.floor(k / n),
        edge = (r === 0 || r === g.rows ? 0.5 : 1) * (c === 0 || c === g.columns ? 0.5 : 1);
      total += 10 ** (g.low + (g.decades * (b - 1)) / 254) * cell * edge;
    }
    // One byte a vertex on a log scale: each value within half a step, 7 / 254 / 2 of a decade (3.2 %).
    assert.ok(Math.abs(total / down - 1) < 0.033, `${total} kg against ${down}`);
  });

test("fauld explosion's dust: the lofted sand is all on the ground, in the air or gone, to the gram", async () => {
  const boom = await blast.fauldExplosion({
    height: () => 120,
    blasts: blast.FAULD_BLASTS,
    wind: [2.8, 0, 1],
    dust: true,
  });
  boom.seek(20);
  const d = boom.dustfall(),
    budget = boom.sand.budget,
    supplied = budget.initial + budget.supplied;
  assert.ok(d.ground >= 0 && d.airborne > 0, `${d.ground} kg down, ${d.airborne} kg aloft`);
  assert.ok(Math.abs(d.ground + d.airborne + d.outflow + budget.evaporated - supplied) < 1e-9 * supplied);
  assert.equal((await blast.fauldExplosion({ height: () => 120, blasts: blast.FAULD_BLASTS })).dustfall(), null);
});

for (const dust of ['sand', 'fines'])
  test(`regression: the column's ${dust} is all in the air once the crater has fed it, none waiting to leave late`, async () => {
    // At 240 Hz a parcel a step from each source filled the 8,192 rows in two seconds; the rest of the feed (71 % of
    // the silt) waited at the sources and left minutes later, in a few lumps of hundreds of tonnes, near the ground.
    const boom = await blast.fauldExplosion({
      height: () => 120,
      blasts: blast.FAULD_BLASTS,
      wind: [0.4, 0, 1.4],
      dust,
    });
    boom.seek(20);
    const budget = boom.sand.budget;
    assert.ok(budget.supplied > 0);
    assert.equal(budget.waiting, 0, `${budget.waiting} kg waiting of ${budget.supplied} kg`);
  });

test('regression: the ploughed fields are furrowed clay, not wind-rippled sand (fr064)', () => {
  // At the farmland's bump 0.7 over the pale dry-mud scan the plough read as desert ripples; it takes the raked soil scan
  // (parallel furrow lines) at half that relief, and the dark red-brown of wet Mercia clay.
  const plough = countryside.FAULD_GROUND_LOOKS.plough;
  assert.equal(plough.file, 'raked_dirt');
  assert.ok(plough.bump !== undefined && plough.bump <= 0.35);
  assert.ok(plough.color[0] > plough.color[1] && plough.color[1] > plough.color[2] && plough.color[0] < 0.35);
});

// KB-SCENES-FAULDSTILLS1: the 1944 crater floor drew near white (fr005): its spoil look was a pale grey 0.55, 0.5, 0.44.
// The spoil is the red-brown Mercia Mudstone, so it takes the measured reddish brown soil of the materials library.
test('regression: the crater spoil is measured red-brown mudstone soil, not pale grey (fr005)', () => {
  const marl = countryside.FAULD_GROUND_LOOKS['crater-marl'];
  assert.deepEqual([...marl.color], [...SURFACES.redSand.color]);
  assert.equal(SURFACES.redSand.provenance, 'measured');
  const luminance = 0.2126 * marl.color[0] + 0.7152 * marl.color[1] + 0.0722 * marl.color[2];
  assert.ok(
    luminance < 0.25 && marl.color[0] > marl.color[1] && marl.color[1] > marl.color[2],
    `luminance ${luminance}`,
  );
});

// KB-SCENES-MUDDOF1: the mud shots asked for the 1944 world, whose settled crater's GroundChange then sat under the
// blast's own on one terrain (a shader that would not compile, and a crater dug twice). The blast digs its crater into
// the ground as it was before: every blast shot asks for that era, and the scene refuses any other before building.
test('every blast shot draws on the ground before the blast, and fauld-blast refuses another era', async () => {
  const files = readdirSync(shots).filter((f) => /^fauld-fr\d{3}\.json$/.test(f));
  let mud = 0;
  for (const f of files) {
    const q = new URLSearchParams(JSON.parse(readFileSync(new URL(f, shots), 'utf8')).shot.page.query);
    if (q.get('place') !== 'blast') continue;
    assert.equal(q.get('era'), 'before', `${f} era`);
    mud += +(q.get('mud') === '1');
  }
  assert.equal(mud, 7, 'fr006 and fr078 to fr083 keep their mud');
  for (const era of ['1944', 'today'])
    await assert.rejects(
      blast.attach({}, { era }),
      (error) => error instanceof RangeError && /digs its own crater/.test(error.message),
    );
});

// KB-SCENES-FAULDSTILLS1: the burning dump's smoke stood straight up the blast frames as a rod (fr058 to fr060): the
// scene gave its Fire no wind, so the column never bent over or widened as a column in the day's wind does.
test("the burning dump's fire and its smoke take the day's wind", async () => {
  const { fauldDumpFire, FAULD_WIND, FAULD_FIRE_AT, FAULD_DUMP } = await import('../dist/fauld-blast.js'),
    o = fauldDumpFire(FAULD_FIRE_AT + 42, () => 7, [0.01, 0.01, 0.01]),
    toward = (FAULD_WIND.toward * Math.PI) / 180;
  assert.deepEqual(o.position, [FAULD_DUMP[0], 7, FAULD_DUMP[1]]);
  assert.ok(Math.abs(Math.hypot(...o.wind) - FAULD_WIND.speed) < 1e-12, 'the day wind speed');
  assert.ok(Math.abs(o.wind[0] - FAULD_WIND.speed * Math.sin(toward)) < 1e-12, 'toward its bearing (x)');
  assert.ok(Math.abs(o.wind[1] - FAULD_WIND.speed * Math.cos(toward)) < 1e-12, 'toward its bearing (z)');
  assert.equal(o.smoke.wind, undefined, 'the column follows its fire wind (Smoke takes the fire one)');
  assert.equal(o.smoke.prewarm, 42);
});

// KB-VFX-PUFFSIZES1: every puff of the Fauld fires' smoke was the eddy's size, so the dump's column in fr057 and fr060
// read as a pile of equal lumps. Both fires' smoke spreads its puffs over the billow sizes, an eighth to one.
test("the Fauld fires' smoke spreads its puffs over the billow sizes", async () => {
  const { fauldDumpFire, fauldCraterFire, FAULD_FIRE_AT, FAULD_SMOKE_SIZES } = await import('../dist/fauld-blast.js');
  assert.equal(FAULD_SMOKE_SIZES, 1 / 8);
  assert.equal(fauldDumpFire(FAULD_FIRE_AT + 42, () => 7, [0.01, 0.01, 0.01]).smoke.sizeRange, 1 / 8);
  assert.equal(fauldCraterFire([0, 90, 0], 60).smoke.sizeRange, 1 / 8);
});

// The record's blaze at the foot of the column lasted minutes (21 MU leaflet); the burst's fire lasted 6 s. Each release
// leaves a bed of the store's magnesium incendiaries burning on the crater floor, and every fire the scene keeps follows
// the film second it is sought to: a seek back before the dump caught left it burning before.
test('the crater fires burn their bed of incendiaries, and each fire follows a seek in any order', async () => {
  const { FAULD_CRATER_FIRE, fauldCraterBed, fauldCraterFire, fauldFireStep } = await import('../dist/fauld-blast.js'),
    { INCENDIARY_4LB } = await import('@margoengine/vfx/flame'),
    bed = fauldCraterBed(),
    full =
      (FAULD_CRATER_FIRE.bombs * INCENDIARY_4LB.itemMass * INCENDIARY_4LB.heatOfCombustion) / INCENDIARY_4LB.burnTime;
  assert.equal(bed.duration, FAULD_CRATER_FIRE.spread + INCENDIARY_4LB.burnTime);
  assert.ok(Math.abs(bed.power(300) / full - 1) < 1e-12, 'every bomb alight mid-burn');
  assert.equal(fauldCraterFire([0, 90, 0], -1), undefined, 'nothing before the crater has formed');
  assert.equal(fauldCraterFire([0, 90, 0], bed.duration), undefined, 'out once the last bomb has burned');
  const o = fauldCraterFire([1, 90, 2], 300);
  assert.ok(o.flameLength > 10 && o.flameLength < 16, `flames ${o.flameLength} m`);
  assert.deepEqual(o.position, [1, 90, 2]);
  assert.equal(o.width, bed.diameter);
  assert.deepEqual(o.smoke.color, [...INCENDIARY_4LB.smoke], 'white MgO smoke');
  assert.equal(o.smoke.prewarm, 300);
  // Lit by the blast's own fire, the bed burns from the moment the crater forms: fr060 (film 8.5 s) shows fire at the
  // columns' foot once the burst's fireball is out.
  const { FAULD_FIREBALL_SECONDS, fauldCraterFormed } = await import('../dist/fauld-blast.js'),
    formed = fauldCraterFormed(await blast.fauldDig(blast.FAULD_BLASTS));
  assert.equal(FAULD_CRATER_FIRE.spread, FAULD_FIREBALL_SECONDS);
  assert.ok(formed > 2 && formed < 8, `formed at ${formed} s`);
  assert.ok(fauldCraterFire([0, 90, 0], 8.5 - formed)?.flameLength > 5, 'flames at the foot at film 8.5 s');
  // The step: made once, sized after, out on a seek back, made again on a seek forward.
  const log = [],
    make = (options) => {
      const fire = { length: options.flameLength, at: options.position, out: false };
      fire.setLength = (l) => (fire.length = l);
      fire.setPosition = (p) => (fire.at = p);
      fire.dispose = () => (fire.out = true);
      log.push(fire);
      return fire;
    };
  let fire = fauldFireStep(undefined, { flameLength: 5, position: [0, 1, 0] }, make);
  assert.equal(fauldFireStep(fire, { flameLength: 7, position: [0, 4.7, 0] }, make), fire);
  assert.equal(fire.length, 7);
  // Regression (KB-SCENES-FAULDSTILLS1, fr057): the step only sized a fire, so one made before the crater's thrown earth
  // fell stayed on the ground as it was, buried 3.7 m under the new surface. It stands on the surface it is given.
  assert.deepEqual(fire.at, [0, 4.7, 0], 'stood on the ground that second');
  assert.equal(fauldFireStep(fire, undefined, make), undefined);
  assert.ok(fire.out, 'a seek back before it caught puts it out');
  fire = fauldFireStep(undefined, { flameLength: 3, position: [0, 1, 0] }, make);
  assert.equal(log.length, 2);
  assert.equal(fauldFireStep(undefined, undefined, make), undefined);
});

// Regression (KB-SCENES-FAULDSTILLS1, fr057): the dump stood 181 m from the crater, where its thrown earth fell 3.7 m deep,
// so its fire burned under the new ground. The record has it burn itself out, unsmothered: it stands where the blanket
// stays under 0.3 m all film long.
test('the incendiary dump stands where the crater throws under 0.3 m of earth on it', async () => {
  const { FAULD_DUMP } = await import('../dist/fauld-blast.js'),
    { resolveEvent, sampleEvent } = await import('@margoengine/terrain/ground-change'),
    dig = await blast.fauldDig(blast.FAULD_BLASTS, 9.80665, { height: () => 0 }),
    events = (dig.secondaries ? [dig.event, dig.secondaries] : [dig.event]).map((e, i) => resolveEvent(e, i, 0)),
    out = new Float64Array(8),
    rise = (x, z, t) => {
      out.fill(0);
      for (const e of events) sampleEvent(e, x, z, t, out[0], out);
      return out[0];
    };
  for (const t of [3, 5, 30, 600]) {
    const h = rise(FAULD_DUMP[0], FAULD_DUMP[1], t);
    assert.ok(h >= 0 && h < 0.3, `${h.toFixed(2)} m of earth on the dump at ${t} s`);
  }
  assert.ok(rise(-150, 95, 30) > 3, 'its first place took over 3 m (the probe sees the blanket)');
});

// KB-SCENES-FAULDSTILLS1 (fr001): the column drew mid grey with a mauve cast, not black. Its load took 1 percent of the
// crater's mass as dust (33,000 t, a model choice), 28 times NRC 1985's 0.3 kg a kg of yield (physics/plume burstDust).
test("regression: Fauld's column carries the dust its yield lofts, and its sand and silt are that same share", async () => {
  const { burstDust } = await import('@margoengine/physics/plume'),
    tnt = blast.FAULD_BLASTS.reduce((sum, b) => sum + b.tnt, 0),
    mass = (await blast.fauldDig(blast.FAULD_BLASTS)).volume * blast.FAULD_ROCK.density,
    share = burstDust(tnt) / mass;
  assert.ok(
    Math.abs(blast.FAULD_LOAD.dust / share - 1) < 0.15,
    `FAULD_LOAD.dust ${blast.FAULD_LOAD.dust} against ${share}`,
  );
  // The sand and silt that fall from it (fauld-grains.ts, data bundled into the explosion's chunk; read its source).
  const grains = readFileSync(new URL('../src/fauld-grains.ts', import.meta.url), 'utf8');
  assert.equal(Number(grains.match(/fines: ([\d.]+),/)[1]), blast.FAULD_LOAD.dust);
  assert.match(grains, /fines: FAULD_SAND\.fines,/);
});

test("regression: the fields' albedo is measured, the soil wet at field capacity, not set by eye at twice the grass", async () => {
  // The pasture was 0.30, 0.38, 0.19 against the measured green grass's 0.13, 0.17, 0.07, so the ground read pale.
  const { SURFACES } = await import('@margoengine/materials/presets');
  const looks = countryside.FAULD_GROUND_LOOKS,
    wet = countryside.FAULD_WET_SOIL;
  assert.ok(Math.abs(wet - 0.6234) < 0.0001, `${wet}`);
  assert.deepEqual([...looks['winter-pasture'].color], [...SURFACES.grass.color]);
  assert.deepEqual([...looks.stubble.color], [...SURFACES.dryGrass.color]);
  for (const k of [0, 1, 2]) {
    assert.ok(Math.abs(looks.plough.color[k] - wet * SURFACES.redSand.color[k]) < 1e-12);
    assert.ok(Math.abs(looks.mud.color[k] - wet * SURFACES.redSand.color[k]) < 1e-12);
    // The earth both the blast and the 1944 places throw over the fields is the same wet marl (fr064 read as sand).
    assert.ok(Math.abs(countryside.FAULD_THROWN_SOIL[k] - wet * SURFACES.redSand.color[k]) < 1e-12);
  }
});

test('regression: every block and clod the 1944 places draw is a textured mesh with a normal map, never a bare slab', () => {
  // The spoil's clods were drawn with the untextured crater_gypsum_1 model: flat-shaded tan slabs at 6 m (fr065).
  const models = countryside.FAULD_ROCK_MODELS;
  assert.ok(models.mudstone.endsWith('rock_07_mudstone.gltf'));
  assert.equal(models.gypsum.length, 4);
  assert.ok(models.gypsum.every((f) => f.endsWith('_textured.gltf')));
  // At least twelve angular broken-marl shapes, so the spoil does not read as a few repeated lumps.
  assert.ok(models.clods.length >= 12 && models.clods.every((f) => /marl\/marl_\d+\.gltf$/.test(f)));
  assert.ok(
    ![models.mudstone, ...models.gypsum, ...models.clods].includes('margo-library/fauld/crater/crater_gypsum_1.gltf'),
  );
  // The guard every loaded block and clod passes through refuses a primitive without its base colour or normal map.
  const map = { index: 0 },
    textured = { primitives: [{ material: { maps: [map, undefined, map] } }] };
  assert.doesNotThrow(() => countryside.fauldRequireTextured(textured, 'clod'));
  for (const bare of [
    { primitives: [{ material: { maps: [] } }] },
    { primitives: [{ material: { maps: [map] } }] },
    { primitives: [{ material: { maps: [undefined, undefined, map] } }] },
    { primitives: [] },
  ])
    assert.throws(() => countryside.fauldRequireTextured(bare, 'slab'), /without a base colour map or a normal map/);
});
