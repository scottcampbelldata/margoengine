import assert from 'node:assert/strict';
import test from 'node:test';
import { PhysicsWorld, regionWords } from '@margoengine/physics/world';
import { Eruption, EruptionSolver } from '@margoengine/weather/eruption';
import { frameRateIndependent, seekEqualsContinuous } from '../../../physics/tests/coupling/harness.js';

const worldRate = { num: 60, den: 1 };
const settings = {
  vent: [64, 1300, -32],
  start: 12,
  rise: 4,
  duration: 3600,
  massRate: 1e7,
  wind: 7,
  windDirection: 30,
  seed: 25,
};

function join(eruption, timeScale, rate = worldRate, cell = [0, 0, 0]) {
  const solver = new EruptionSolver();
  const world = new PhysicsWorld({ rate }).add(solver, { eruption, timeScale }, cell);
  return { solver, world };
}

function receipt(reading) {
  const { time, massRate, eruptedMass, top, steadyTop, neutral, collapse, umbrellaRadius } = reading;
  return [time, massRate, eruptedMass, top, steadyTop, neutral ?? -1, Number(collapse), umbrellaRadius];
}

function observer(field, scale) {
  let host;
  let region;
  return {
    describe() {
      return {
        id: 'plume-reader',
        fields: [{ field, access: 'read' }],
        rate: 0,
        stableRate: () => 0,
        timeScale: () => scale,
      };
    },
    init(owner) {
      host = owner;
      region = host.allocate('received', 8 * Float64Array.BYTES_PER_ELEMENT, 'f64', 1);
    },
    step({ inputs }) {
      const source = inputs.get(field.name);
      assert.equal(source.region.layout, 1);
      assert.equal(source.region.type, 'f64');
      regionWords(host.memory, region).set(regionWords(host.memory, source.region));
    },
    exportPorts: () => [],
    importPorts() {},
    stateRegions: () => [region],
    extraState: () => [],
    received: () => Array.from(regionWords(host.memory, region)),
  };
}

test('the world drives the authored vent mass ramp and publishes the physical reading on a real coupling edge', () => {
  const source = new Eruption(settings);
  source.seek(12);
  const { solver, world } = join(source, 2);
  const reader = observer(solver.summaryField, 2);
  world.add(reader, {});
  assert.equal(solver.reading().time, 12);
  assert.equal(solver.reading().eruptedMass, 0);

  world.advance(60);
  const reading = solver.reading();
  assert.equal(reading.time, 14);
  // Halfway up a four-second linear ramp, its area is half a full-flow second.
  assert.equal(reading.massRate, settings.massRate / 2);
  assert.equal(reading.eruptedMass, settings.massRate / 2);
  assert.ok(reading.top > 0 && reading.steadyTop > reading.top);
  assert.equal(reading.umbrellaRadius, 0);
  assert.deepEqual(reader.received(), receipt(reading));

  source.seek(14);
  assert.deepEqual(solver.column(), source.column());
});

test('native eruption replay is frame-rate independent and a capped seek equals the continuous run', async () => {
  const source = await Eruption.load(settings);
  frameRateIndependent((rate) => join(source, 96, rate).world);
  seekEqualsContinuous(() => join(source, 64, { num: 24, den: 1 }).world);
});

test('restoring a signed origin restores the accepted vent, active umbrella and exact field words', async () => {
  const origin = [580000, -620000, 940000];
  const shift = [131, 70, -210];
  const source = await Eruption.load(settings);
  source.seek(1800);
  const { world, solver } = join(source, 16, worldRate, origin);
  const initial = world.takeSnapshot();
  const initialReceipt = solver.reading();
  const initialColumn = solver.column();
  const initialUmbrella = solver.umbrella();
  assert.ok(initialUmbrella.radius > 0 && initialReceipt.umbrellaRadius === initialUmbrella.radius);
  assert.deepEqual(initialColumn.samples[0].position, settings.vent);

  const run = () => {
    world.shiftOrigin(shift);
    world.advance(30);
    const port = world.fields.port(solver.summaryField.name);
    assert.deepEqual(
      port.cell,
      origin.map((index, at) => index - shift[at]),
    );
    assert.deepEqual(Array.from(regionWords(world.memory, port.region)), receipt(solver.reading()));
    assert.deepEqual(solver.column().samples[0].position, settings.vent);
    assert.ok(solver.umbrella().radius > initialUmbrella.radius);
    return world.takeSnapshot();
  };
  const continuous = run();
  world.restoreSnapshot(initial.bytes);
  assert.deepEqual(solver.reading(), initialReceipt);
  assert.deepEqual(solver.column(), initialColumn);
  assert.deepEqual(solver.umbrella(), initialUmbrella);
  assert.deepEqual(world.fields.port(solver.summaryField.name).cell, origin);
  const replay = run();
  assert.equal(replay.hash, continuous.hash);
  assert.deepEqual(replay.bytes, continuous.bytes);
});

test('live options are copied at add time and a late insertion starts from the source film clock', () => {
  const vent = [...settings.vent];
  const wind = { wind: 7, windDirection: Math.PI / 6 };
  const source = new Eruption({
    ...settings,
    vent,
    wind: undefined,
    windDirection: undefined,
    weather: { state: wind },
    timeScale: 2,
  });
  source.seek(70);
  const world = new PhysicsWorld({ rate: worldRate });
  world.advance(60);
  const solver = new EruptionSolver();
  world.add(solver, { eruption: source });
  assert.equal(solver.reading().time, 70);
  const reference = new Eruption({ ...source.options, vent: [...vent], weather: { state: { ...wind } } });

  wind.wind = 40;
  wind.windDirection = Math.PI;
  vent[0] = 900;
  source.options.massRate = 8e7;
  source.seek(500);
  world.advance(120);
  assert.equal(solver.reading().time, 72);
  reference.seek(72);
  assert.deepEqual(solver.column(), reference.column());
  assert.deepEqual(solver.umbrella(), reference.umbrella());
});

test('a paused column is physically held and invalid input errors name a repair', () => {
  const source = new Eruption(settings);
  source.seek(600);
  const { world, solver } = join(source, 0);
  const held = solver.reading();
  world.advance(60);
  assert.deepEqual(solver.reading(), held);

  function coded(repair) {
    return { name: 'MargoError', code: 'state', message: new RegExp(repair + '.*#weather-eruption') };
  }
  assert.throws(() => new EruptionSolver(''), coded('nonempty world ID'));
  assert.throws(() => new EruptionSolver().reading(), coded('Add the eruption solver'));
  assert.throws(() => new PhysicsWorld().add(new EruptionSolver(), {}), coded('Supply an Eruption model'));
  assert.throws(() => join(source, Infinity), coded('to 100'));
  const edited = new Eruption();
  edited.options.vent = 9;
  assert.throws(() => join(edited), coded('Supply three finite components'));
  const invalidWind = new Eruption({ weather: { state: { wind: NaN, windDirection: 0 } } });
  assert.throws(() => join(invalidWind), coded('finite weather wind'));
  assert.throws(() => world.add(observer(solver.summaryField, 1), {}), {
    name: 'MargoError',
    code: 'state',
    message: /give both the same timeScale/,
  });
});
