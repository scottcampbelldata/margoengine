import assert from 'node:assert/strict';
import { TracerSolver } from '../dist/tracers.js';
import { PhysicsWorld } from '../dist/world.js';

// Payne et al. (1984), volume I, Table 5-13, naphthalene from three tanks in July 1982.
// Hours after release, mean and sample standard deviation in micrograms per litre.
const observations = [
  [1, 9.2, 5.4],
  [2, 10.2, 4.0],
  [4, 21.3, 7.6],
  [8, 16.8, 5.6],
  [12, 13.4, 3.0],
  [48, 6.22, 2.4],
  [144, 3.82, 1.5],
  [288, 0.111, 0.14],
];
const waterVolume = 2.8;
const oilVolume = 0.016;
const oilDensity = 880;
// Section 5.4.2 delivery range is 15–16 L/min. Use its midpoint in m³/s.
const waterFlowRate = 0.0155 / 60;
// Separate La Jolla chamber, Table 5-18. The transfer rate is the published
// chamber input, and is used here as a sensitivity case for a different flow.
const massFraction = 520e-6;
const chamberTransfer = 0.03 / 3600;
// Section 5.5.2.1 prescribes a nominal 1 cm film. Figure 5-43 bounds its area by tank dimensions.
const modelArea = oilVolume / 0.01;
const fullTank = 16 * 0.3048 * 0.9144;
// Klopffer, Kaufmann, Rippen and Poremski (1982), doi:10.1016/0147-6513(82)90036-7.
// Their 11 warm stirred-water runs at 0.225 m depth report 380 ± 52 min half-residence.
// Use the mean and both reported scatter limits as a sensitivity case. The stirred-water
// apparatus does not reproduce the seawater temperature and paddle forcing at Kasitsna.
const aqueousTransfer = (minutes) => (Math.LN2 * 0.225) / (minutes * 60);
// The two partition endpoints are from independent equilibration in Table 5-6 at 3 and 23 °C.
const scenarios = [
  ['closed pool', modelArea, 5570, chamberTransfer, 0],
  ['flow-through, cooler partition', modelArea, 5570, chamberTransfer, waterFlowRate],
  ['flow-through, warmer partition', modelArea, 6900, chamberTransfer, waterFlowRate],
  ['flow-through, whole tank area', fullTank, 5570, chamberTransfer, waterFlowRate],
  ['flow-through, pond transfer rate', modelArea, 5570, 2.36e-6, waterFlowRate],
  // Tables 5-18 and 5-24 give overall oil-side transfer at 3 and 21 °C in the separate chamber.
  ['flow-through with air loss, 3 °C chamber rate', modelArea, 5570, chamberTransfer, waterFlowRate, 9.807e-6 / 3600],
  ['flow-through with air loss, 21 °C chamber rate', modelArea, 6900, chamberTransfer, waterFlowRate, 4.474e-5 / 3600],
  ...[432, 380, 328].map((minutes) => [
    'flow-through, 3 °C oil-air rate and ' + minutes + ' min aqueous analogue',
    modelArea,
    5570,
    chamberTransfer,
    waterFlowRate,
    9.807e-6 / 3600,
    aqueousTransfer(minutes),
  ]),
];
const sampleSeconds = 900;
const concentrationScale = 1e6 / waterVolume;
for (const [
  label,
  transferArea,
  oilWaterPartition,
  transferVelocity,
  rate,
  oilAirTransferVelocity = 0,
  waterAirTransferVelocity = 0,
] of scenarios) {
  const tracer = new TracerSolver();
  new PhysicsWorld().add(tracer, {
    capacity: 2,
    horizontalDiffusivity: 0,
    verticalDiffusivity: 0,
    oilSpills: [
      {
        mass: oilVolume * oilDensity,
        material: { density: oilDensity, floats: true, colour: [0.1, 0.1, 0.1] },
        position: [0, 0],
        spreadingCoefficient: 0,
        parcels: 2,
        dissolution: {
          waterVolume,
          waterFlowRate: rate,
          transferArea,
          waterAirArea: Math.max(0, fullTank - transferArea),
          solutes: [
            { massFraction, oilWaterPartition, transferVelocity, oilAirTransferVelocity, waterAirTransferVelocity },
          ],
        },
      },
    ],
  });
  const context = { tick: 0, level: 0, seed: 0, inputs: new Map(), cell: [0, 0, 0] };
  const samples = observations.map(([hour, measured, scatter]) => {
    // Use the solver's exact reservoir step directly. The field and coefficients are constant.
    for (; context.tick < (hour * 3600) / sampleSeconds; context.tick++) tracer.step(context, sampleSeconds);
    const { released, water, surface, bed } = tracer.budget;
    const total = water + surface + bed + tracer.flushedOilMass + tracer.evaporatedMass;
    assert.ok(Math.abs(released - total) <= 64 * Number.EPSILON * released);
    const predicted = tracer.oilSolute(0, 0).dissolved * concentrationScale;
    return { hour, measured, scatter, predicted };
  });
  const residualSquared = samples.reduce((sum, { measured, predicted }) => sum + (predicted - measured) ** 2, 0);
  console.log(`${label}. RMS error ${Math.sqrt(residualSquared / samples.length).toFixed(2)} µg/L.`);
  console.table(samples);
}
