// Independent size and hydrophone frequency for periodic radial oscillation after bubble release.
// Run from the root:
// node scripts/run-with-timeout.mjs --max=1 -- node packages/physics/scripts/sound05-bubble-measured.mjs
//
// Leighton & Walton (1987), An experimental study of the sound emitted from gas bubbles in a liquid,
// pp. 99–101, §§2, 3.1, 3.3 and Figs. 3, 5. https://doi.org/10.1088/0143-0807/8/2/005
// https://www.researchgate.net/publication/231129797_An_experimental_study_of_the_sound_emitted_from_gas_bubbles_in_a_liquid
// The authors obtained the equivalent radius from collected gas volume per counted bubble, with a
// hydrostatic correction. The acoustical measurement is independent of that radius.
//
// Gourmandie, Chauris, Fechter, Leroy, Derec & Pierre (2026), Origin of the sound produced
// by a detaching bubble, §II.B Fig. 1/B1 and Appendix A/Table I, CC BY 4.0.
// https://doi.org/10.1103/xshn-mnb8
// https://hal.science/hal-05723533/document
// B1's radius is measured optically from volume; the FFT frequency and damping are hydrophone
// measurements. Its radius oscillates by about 0.5 µm; the acoustically inverted Table I radius is
// excluded. The independently measured nozzle immersion is the bold B1 row, 54.4 mm below the surface.
//
// Oku, Hirahara, Akimoto & Tsuchida (2020), Numerical Simulation of Breathing Mode Oscillation
// on Bubble Detachment, §2.1 and Fig. 3, CC BY 4.0. https://doi.org/10.3390/fluids5020096
// https://mdpi-res.com/fluids/fluids-05-00096/article_deploy/html/images/fluids-05-00096-g003-550.jpg
// Fig. 3 shows the measured size/frequency relation for detached bubbles in ion-exchanged water.
// Size was evaluated optically at 2000 frames/s and frequencies from 40 kHz hydrophone records.
// The authors do not specify what statistic the plotted bar lengths represent. The 550×299 raster
// has axis scales of 468 pixels/10 mm horizontally and 233 pixels/2000 Hz vertically.

import { bubbleAcousticMode } from '../dist/fluid-sound.js';

const atmospherePa = 101325;
const density = 1000;
const gravity = 9.81;
const gasExponent = 1.4;
const pressureAtDepth = (depthM) => atmospherePa + density * gravity * depthM;
const calculate = (radiusMm, pressure) =>
  bubbleAcousticMode({ radius: radiusMm * 0.001, pressure, density, gasExponent });
const rounded = (value) => Number(value.toFixed(3));

function printed({ study, radiusMm, pressurePa, observedHz, observedDecayPerS, precision }) {
  const { frequency, decay } = calculate(radiusMm, pressurePa);
  return {
    study,
    radiusMm,
    pressurePa: rounded(pressurePa),
    observedHz,
    predictedHz: rounded(frequency),
    residualHz: rounded(frequency - observedHz),
    observedDecayPerS: rounded(observedDecayPerS),
    predictedDecayPerS: rounded(decay),
    precision,
  };
}

// Q is evaluated from the independent decay data. The observed amplitude decay is πf/Q.
// No measured frequency or damping value enters the model; thermalDecay remains at its default zero.
// Atmospheric pressure is an assumption for Gourmandie and Oku, where local atmospheric pressure
// was not supplied. Freshwater density and gas exponent are nominal; other liquid fields are defaults.
const printedCases = [
  {
    study: 'Leighton and Walton, Fig. 3',
    radiusMm: 1.7,
    pressurePa: 106000,
    observedHz: 2070,
    observedDecayPerS: (Math.PI * 2070) / 37,
    precision: 'Printed radius 1.7 mm and frequency 2.07 kHz. No numerical uncertainty stated for this pair.',
  },
  {
    study: 'Gourmandie et al., B1',
    radiusMm: 1.616,
    pressurePa: pressureAtDepth(0.0544),
    observedHz: 2000,
    observedDecayPerS: 180,
    precision: 'Optical radius approximately 1.616 mm and FFT approximately 2 kHz. No numerical uncertainty stated.',
  },
];

// Independent size is diameter, so convert to radius both for the center and the size endpoints.
// Plotted bar lengths and precision of reading the raster are separate quantities.
const okuPressurePa = pressureAtDepth(0.25);
const okuReadout = [
  { diameterMm: 6.6, diameterBarMm: 0.7, observedHz: 1090, frequencyBarHz: 130 },
  { diameterMm: 7.22, diameterBarMm: 0.54, observedHz: 985, frequencyBarHz: 75 },
  { diameterMm: 9.93, diameterBarMm: 0.43, observedHz: 720, frequencyBarHz: 40 },
  { diameterMm: 10.6, diameterBarMm: 0.36, observedHz: 665, frequencyBarHz: 40 },
];
const okuCases = okuReadout.map(({ diameterMm, diameterBarMm, observedHz, frequencyBarHz }) => {
  const predictedHz = calculate(diameterMm * 0.5, okuPressurePa).frequency;
  const lowerHz = calculate((diameterMm + diameterBarMm) * 0.5, okuPressurePa).frequency;
  const upperHz = calculate((diameterMm - diameterBarMm) * 0.5, okuPressurePa).frequency;
  return {
    diameterMm,
    diameterBarMm,
    observedHz,
    frequencyBarHz,
    predictedHz: rounded(predictedHz),
    residualHz: rounded(predictedHz - observedHz),
    frequencyFromSizeBarHz: [rounded(lowerHz), rounded(upperHz)],
    differenceFromPlottedFrequencyBarHz: rounded(Math.max(0, Math.abs(predictedHz - observedHz) - frequencyBarHz)),
  };
});

console.log(
  JSON.stringify(
    {
      density,
      gasExponent,
      assumedAtmosphericPressurePa: atmospherePa,
      printed: printedCases.map(printed),
      okuFigure3: {
        pressurePa: rounded(okuPressurePa),
        approximateDigitizationHalfWidth: { diameterMm: 0.04, frequencyHz: 20 },
        cases: okuCases,
      },
    },
    null,
    2,
  ),
);
