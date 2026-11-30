// Scott, 2026-11-16: every existing default and preset renders exactly as it did before the slider options (look,
// atmosphere, settings) existed. defaults-fingerprint.js hashes every shader a sky compiles and every buffer write it
// makes over a dusk; the figures in fixtures/defaults-fingerprint.json were recorded from 3050f3bcc6, before the change,
// and recorded again with the KB-SKY-NU-EDGE1 fix (single scattering kept without its phases): every configuration
// of the full Sky compiles the Bruneton table passes, so each figure moved, but only bruneton, brunetonAlbedo and
// sunDirection draw differently; the others send the same render programs and buffer writes as before.
// Recorded again with KB-SKY-SUNUNITS1 (2026-11-17): the six configurations that light the scene (lighting,
// environment, day-*) scale the sky light map into the sun's units (Sky.lightScale in the light buffer's last float and
// skyLighting's WGSL), an intended change of their light; every other configuration is unchanged.
// Recorded again with KB-SKY-OVERCAST1 (2026-11-17): every full Sky compiles the cloud sheet's WGSL, which gained the
// overcast deck (cloudSky split into cloudSheet and cloudDeck), so every figure moved. Checked that day by hashing the
// buffer writes alone against the parent build: the same for every configuration, except the deck's transmission in
// float 35 (moonColor.w) where clouds are set (clouds, environment, sunDirection, day-goldenHour, day-overcast,
// day-dawn). Only cover above 0.8 draws differently (day-overcast, whose exposure and sun were retuned with it).
// Recorded again with KB-SCENES-SKYOCC1 (2026-11-17): the six configurations that light the scene declare skyRadiance
// beside skyLighting (for LightProbes' `sky`); skyLighting's text and every buffer write are unchanged, so none draws
// differently; every other configuration is unchanged.
// Recorded again with KB-GLTFA B1 (2026-11-19): core's vertex stage keeps a finite normal at a zero determinant
// (select on the determinant's sign and a +Y fallback), so every shader that composes core's vertex stage changed text;
// no buffer write changed and no configuration with a nonzero scale draws differently.
// Recorded again with the fog's cloud haze (2026-11-24, Fauld recut): the fog WGSL mixes in the light under a cloud cover
// (cloudHaze), so fog and fogColour changed text; no buffer write changed, and without clouds they draw as before.
// Recorded again with KB-SKY-OVERCAST2 (2026-11-24, Fauld recut): the overcast deck's top takes the clear sky's own
// light (the cloud WGSL gained clearSkyLevel, a 15-direction quadrature of daySky, and the fog reads the same
// overcastLight), so every configuration of the full Sky, whose code carries the cloud WGSL, changed text; no command
// and no buffer write changed, and only a sky at 80 percent cover or more, or fog under clouds, draws differently.
// Recorded again with KB-SKY-HOLES-KH1 (2026-11-26): the broken cloud sheet's optical depth goes as its depth to the 5/3
// (Brenguier et al. 2000) and its own depth shades its sunlight, so every configuration of the full Sky changed text; no
// buffer write changed, and only skies with cloud cover between 0 and 1 draw differently (sheet-check.html).
// Recorded again with the fog's exponential height falloff (2026-11-27, scaleHeight and base): the fog WGSL gained the
// closed-form term (run only with a scaleHeight) and its uniform one vec4; the same commands in every trace.
// Recorded again with KB-SKY-PALLFALLOFF1 (2026-11-27): the fog WGSL gained the fire spots' haze (run only with
// fog.fireSpots) and its uniform sixteen zero vec4s, so fog and fogColour changed; nothing else draws differently.
// Recorded again with KB-SKY-SANDGREY1 (2026-11-27): a sky that lights the scene draws in the engine light's units
// (Sky.pictureScale in the exposure float and the light buffer's last float divided by it), an intended change of the
// five that light it (lighting, day-*); the same WGSL and commands, and every other configuration is unchanged.
// Recorded again with KB-SKY-HAZEBELOW1 (2026-11-27): the fog WGSL gained fogBelowLight (the haze's light below the
// eye, fog.lightDecay) and its uniform one vec4, so fog and fogColour changed; at the default [0, 0, 0] the factor is
// exactly 1 and nothing draws differently.
// Recorded again with KB-SKY-OBLIQUE1 (2026-11-27): the sky's view rays take the sign of their point's clip w, so a
// planar reflection's oblique capture camera sees the sky above the mirror; under any ordinary camera the factor is
// exactly 1 and nothing draws differently, so only the WGSL text moved.
// Recorded again with KB-GPUMAIN1 (2026-11-28): the moon glow takes the moon's tint over its brightest channel above 1,
// so the night WGSL changed text; no command and no buffer write changed, and only a night whose moon colour passes 1
// (the default among them) draws its glow differently, at the level it had before the 2026-11-20 disc radiance.
// Recorded again with KB-SKY-ENVBELOW1 (2026-11-28): skyEnvironment hands the clouds the ray held at the horizon and
// mixes toward the ground after them, so every configuration whose code carries the environment WGSL changed text; no
// command and no buffer write changed, and only the environment's rows below the horizon draw differently (the deck
// under clouds, the ground at night).
// Recorded again with KB-SKY-BAREBELOW1 (2026-11-28, Above the Treeline): a pixel nothing was drawn on below the
// horizon takes the fog to infinity (the ground past the scene's end, hidden), so fog and fogColour changed text; no
// command and no buffer write changed, and only those pixels draw differently.
// Recorded again with KB-SKY-HAZETINT1 (2026-11-28, Above the Treeline round 6): a sky-coloured haze holds the clear
// air's Rayleigh share (fog.rayleigh), so fog and fogColour changed text and fog's buffer writes gained the two tint
// floats; fogColour (a fixed colour) writes zeros there and draws as before, and fog at its density of 0.01 per metre
// moves each channel by under 0.2 percent.
// Recorded again 2026-11-30 for bb0f7cac50 (height fog integrated from its near distance, 2026-11-29), which changed the
// fog WGSL text and the meaning of its scaleHeight float without recording: built from that commit's parent fog.ts the
// old figures pass. Only fog and fogColour moved; with no scaleHeight (both here) the float is 0 as before and the
// optical depth is the same expression, so neither draws differently (measured: bit-identical HDR pixels, docs/known-bugs.md
// KB-SKY-FOGSTART1).
// Recorded again with KB-SKY-BARECLOUD1 (2026-11-30): under a cloud sheet the fog's fill below the horizon takes the
// sheet at the horizon and not the cloud underside's share, so the fog WGSL moved; the same commands and uploads, and
// only bare pixels below the horizon under a sky-coloured haze draw differently.
// Recorded again with KB-SKY-MIPLOBE1 (2026-11-30): the light map's mips 1 to 3 are prefiltered with the GGX lobe of
// roughness 1/3, 2/3 and 1 (prefilter.ts) after the harmonics read the box level, so the six that light the scene
// (lighting, environment, day-*) compile one more program and dispatch three more groups; their reflections at
// roughness above 0 read wider blurs, and no buffer write changed. Every other configuration is unchanged.
// Recorded again with KB-SKY-BRUNETONAEROSOL1 (2026-11-30, manager ruling A): turbidity sets the haze as Preetham et
// al. 1999 define it, AOD550 = (T - 1) x 0.108 (hazeScattering, about 40 times the old max(0.25, (T - 1) / 2) x 0.003996
// at T 2), and the transmittance and Bruneton single-scattering marches take 256 and 128 steps so they count that haze;
// every configuration changed text and every sky with turbidity above 1.0123 draws differently, an intended change of
// light proven against measured clear skies (haze-measured.test.js).
// Recorded again with KB-SKY-LEVELNIGHT1 (2026-11-30): the Preetham level in clouds.w (KB-SKY-LOWSUNLEVEL1) is 1 at full
// night, as a sky without the Preetham feature writes, so the eight Preetham configurations whose dusk reaches full
// night (default, turbid, clouds, fog, fogColour, lighting, environment, night) upload 1 there in their night frames;
// every program weights the day sky by 0 at full night, so none draws differently. The others are unchanged.
// Recorded again with KB-SKY-DECKAUREOLE1 (2026-11-30): every full Sky compiles the deck's hooks (aureole.ts), and
// Bruneton's phaseSky reads the cone the deck's quadrature sets, so every configuration but skyMoon changed text; no
// buffer write changed. Only the deck and the fog under it draw differently, under Bruneton (Preetham's hooks do
// nothing): its clear-sky light no longer reads the haze's peak at a node.
// Recorded again with KB-SKY-NIGHTGAIN1 step 3 (2026-11-30): the moon takes the sky's lux scale, the night is drawn at
// pictureScale = lightScale as the day is, and the night's colours (cd/m2) take Sky.nightScale into the sky's units, so
// the configurations whose dusk reaches night with lighting (lighting, day-dawn) upload a different moon strength,
// exposure float and night colours in their night frames. The fallback night gradient moved from WGSL constants to the
// night uniforms it shares with the stylized night, and the environment's ground below the horizon takes a fifth of
// the night horizon at night, so every configuration changed text; a sky that only draws a backdrop draws its night
// sky as before (nightScale 1), and only its environment's ground below the horizon at night differs.
// Recorded again with KB-SKY-DAWNFLOOR1 (2026-11-30): day-goldenHour and day-dawn upload their lower diffuse floors
// (lighting.ambient.day) in the light buffer; no WGSL changed and every other configuration is unchanged.
// Recorded again with KB-FILMS-TREELINESTILLS1 (2026-11-30): the fog's uniform gained the aerosol row (fog[20], 336 B)
// and its WGSL the haze's own light, so fog and fogColour changed; fogColour writes zeros there and draws as before, and
// fog at its density of 0.01 per metre (D = e^-12) moves each channel by under 1e-5. Nothing else changed.
// Recorded again with KB-SKY-NIGHTGAIN1 step 4 (2026-11-30): a sky that lights the scene draws the measured night
// (Krisciunas and Schaefer 1991: the dark sky, the moonlit sky and a disc carrying the moon's lux) where it was given
// design colours, so `lighting` and the day presets upload new night colours and glow in their night frames, and the
// stylized night's WGSL gained the moonlit-sky branch, so every configuration with the night entry (night, skyMoon and
// the day presets) changed text. A backdrop's night (night, skyMoon) uploads and draws as before.
// Recorded again with KB-SKY-NIGHTGAIN1 step 4, the floors (2026-11-30): a day preset's night floor is the dark sky's
// zenith luminance at its scale, so day-dawn, whose dusk reaches night, uploads a lower night floor; nothing else changed.
// Recorded again with KB-SKY-AUTOSCALE1 (2026-11-30): lighting.intensity defaults to 'auto', the sky's scale following
// the measured twilight curve (autoIntensity) from the day's units into the lux scale at night. Every recorded
// configuration sets a number or lights nothing, so none changed; lightingAuto, the default 'auto' lit from dusk into
// the night, was added and recorded.
// Recorded again with KB-SKY-DUSKDOME1 (2026-11-30): the Frame struct gains two vec4s (twilight, twilightShape; the
// uniform is 288 bytes and the look's block follows at 288) and nightSky adds twilightSky, so every configuration
// changed text and uniform size. The twilight floats are 0, and nothing draws differently, except in the frames where
// a sky that lights the scene with lighting.twilight is in its night blend (lighting, lightingAuto and the day presets
// whose dusk reaches it): those draw the measured twilight sky in the dome, and their engine light leaves the
// directional twilight out.
// Recorded again with KB-SKY-CLOUDFLOOR1 (2026-11-30): the cloud sheet, the overcast deck and the fog under a night
// overcast take half the night horizon as their floor of light in place of the constant (0.006, 0.01, 0.02), so every
// configuration with clouds or fog changed text. Under the fallback night they draw the same within 5%; under a sky
// that lights the scene at the lux scale the floor is the measured night's, about 5,000 times lower.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { configurations, fingerprint } from './defaults-fingerprint.js';

test('every sky configuration without the new options sends the GPU what it did before them', async () => {
  const recorded = JSON.parse(await readFile(new URL('./fixtures/defaults-fingerprint.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(recorded), Object.keys(configurations));
  for (const [name, make] of Object.entries(configurations)) assert.equal(fingerprint(make), recorded[name], name);
});
