// Run after building Physics: node packages/physics/scripts/aero04-wellborn-measured.mjs
// S. R. Wellborn and T. H. Okiishi, Effects of Shrouded Stator Cavity Flows on
// Multistage Axial Compressor Aerodynamic Performance, NASA CR-198536 (1996).
// https://ntrs.nasa.gov/citations/19970001608 (NASA: public use permitted).
// Table III.1 (printed p. 11) provides the annulus and normalization speed.
// Fig. III.6 (p. 15), solid NASA curve, gives the installed rotor's trailing-edge
// metal angle at 50% span. This is geometry, independent of the probe surveys.
// Figs. VI.15 and VI.17 (pp. 41 and 45), open-circle no-cavity/no-leakage case,
// supply upstream axial (a) and relative tangential (c) velocity. Outlet relative
// tangential velocity (d) and angle (f) are held out. Values are approximate
// readings of overlapping plotted symbols. Fig. VI.11's baseline-leakage work
// data above midspan have a probe error identified by the authors (p. 38).
// Appendix A, Table A.5 (p. 106) gives 1.5 degrees of typical probe angle
// uncertainty. The digitization allowances are separate, and Appendix A notes
// that the instrument analysis does not fully account for unsteady probe effects.

import assert from 'node:assert/strict';
import { TurbomachinerySolver } from '../dist/turbomachinery.js';
import { PhysicsWorld } from '../dist/world.js';

const source = 'https://ntrs.nasa.gov/citations/19970001608';
const hubRadius = 0.488;
const casingRadius = 0.6096;
const midspanRadius = (hubRadius + casingRadius) / 2;
const tipSpeed = 61.15;
const shaftSpeed = tipSpeed / casingRadius;
const bladeSpeed = shaftSpeed * midspanRadius;
const annulusArea = Math.PI * (casingRadius ** 2 - hubRadius ** 2);
const radians = Math.PI / 180;
const exitMetalAngle = -37.3;
const inletAir = { pressure: 101325, temperature: 288.15 };
const relativePressureRetention = 1;
const uncertainty = {
  probeAngleDegrees: 1.5,
  exitAnglePlotDegrees: 0.6,
  exitMetalPlotDegrees: 0.3,
  upstreamVelocityPlotOverTipSpeed: 0.004,
  downstreamVelocityPlotOverTipSpeed: 0.006,
};
const angleAllowance =
  uncertainty.probeAngleDegrees + uncertainty.exitAnglePlotDegrees + uncertainty.exitMetalPlotDegrees;

// The source plots relative tangential speed opposite positive rotor rotation.
// Use signed velocities in the solver, with Cθ = Wθ + Ωr.
const cases = [
  {
    figure: 'VI.15',
    flowCoefficient: 0.395,
    inletAxial: 0.438,
    inletRelativeSwirl: -0.745,
    exitRelativeSwirl: -0.436,
    exitAngle: -45.6,
  },
  {
    figure: 'VI.17',
    flowCoefficient: 0.35,
    inletAxial: 0.383,
    inletRelativeSwirl: -0.747,
    exitRelativeSwirl: -0.404,
    exitAngle: -47.6,
  },
];

const results = cases.map((observation) => {
  const { figure, flowCoefficient, inletAxial, inletRelativeSwirl, exitRelativeSwirl, exitAngle } = observation;
  const inlet = {
    ...inletAir,
    axialVelocity: inletAxial * tipSpeed,
    swirlVelocity: bladeSpeed + inletRelativeSwirl * tipSpeed,
  };
  const machine = new TurbomachinerySolver();
  new PhysicsWorld({ rate: { num: 60, den: 1 } })
    .add(machine, {
      inlet,
      inletArea: annulusArea,
      shaftSpeed,
      rows: [
        {
          radius: midspanRadius,
          area: annulusArea,
          exitAngle: exitMetalAngle * radians,
          speedRatio: 1,
          relativePressureRetention,
        },
      ],
    })
    .advance(1);

  const exit = machine.station(1);
  const shaft = machine.shaft();
  const modelRelativeSwirl = exit.swirlVelocity - bladeSpeed;
  const measuredRelativeSwirl = exitRelativeSwirl * tipSpeed;
  const modeledExitAngle = Math.atan2(modelRelativeSwirl, exit.axialVelocity) / radians;
  assert.ok(Math.abs(modeledExitAngle - exitMetalAngle) < 1e-10 && modelRelativeSwirl < 0);
  const specificWork = shaft.power / shaft.massFlow;
  const measuredVelocityWork = bladeSpeed * (exitRelativeSwirl - inletRelativeSwirl) * tipSpeed;
  assert.ok(Math.abs(specificWork - bladeSpeed * (exit.swirlVelocity - inlet.swirlVelocity)) < 1e-9);

  const exitAngleError = modeledExitAngle - exitAngle;
  return {
    figure,
    flowCoefficient,
    inletAxialMps: inlet.axialVelocity,
    inletAbsoluteSwirlMps: inlet.swirlVelocity,
    modeledExitAxialMps: exit.axialVelocity,
    modeledExitRelativeMach: exit.relativeMach,
    modeledExitAngleDegrees: modeledExitAngle,
    measuredExitAngleDegrees: exitAngle,
    exitAngleErrorDegrees: exitAngleError,
    exceedsAngleAllowance: Math.abs(exitAngleError) > angleAllowance,
    modeledExitRelativeSwirlMps: modelRelativeSwirl,
    measuredExitRelativeSwirlMps: measuredRelativeSwirl,
    modeledSpecificWorkJPerKg: specificWork,
    traverseDerivedSpecificWorkJPerKg: measuredVelocityWork,
  };
});

console.log(
  JSON.stringify(
    {
      source,
      hubRadiusM: hubRadius,
      casingRadiusM: casingRadius,
      midspanRadiusM: midspanRadius,
      tipSpeedMps: tipSpeed,
      shaftSpeedRadPerSecond: shaftSpeed,
      bladeSpeedMps: bladeSpeed,
      equalAreaM2: annulusArea,
      exitMetalAngleDegrees: exitMetalAngle,
      inletAir,
      relativePressureRetention,
      uncertainty,
      angleAllowanceDegrees: angleAllowance,
      scope:
        'A one-row, constant-radius comparison at 50% span with equal axial area and standard-day dry air. Lossless relative pressure and a blade-following exit are imposed. Radial redistribution, loss and blade deviation are unresolved.',
      workReference:
        'Euler work reconstructed from the same two velocity traverses is secondary. No independent torque, temperature or pressure is scored.',
      results,
    },
    null,
    2,
  ),
);
