// Edmund Fitzgerald film, place 2: Lake Superior in the storm of 10 November 1975 (channel-films
// Docs/fitzgerald-plan.md). One page draws every storm-lake and night-sinking shot by its shot-list row:
//   ?shot=fz001 (the row; its camera from tools/shot/shots/fitzgerald-fzNNN.json), t (seconds into the shot, default
//   its mid), w and h (pixels). window.fitz drives it for tools/shot.
// Everything is a Margo package; the ship is the asset library's Blender model, loaded through gltf/pbr.
import { createStage } from '@margoengine/stage';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { PostStack } from '@margoengine/post/stack';
import { Bloom } from '@margoengine/post/bloom';
import { DOF } from '@margoengine/dof';
import { Tonemap } from '@margoengine/tonemap';
import { NightVision } from '@margoengine/tonemap/night';
import { TAA } from '@margoengine/taa';
import { Sky, SUN_ILLUMINANCE } from '@margoengine/sky/base';
import { preetham } from '@margoengine/sky/preetham';
import { night } from '@margoengine/sky/night';
import { ExposureMeter, NIGHT_COMPENSATION } from '@margoengine/sky/scenes';
import { reflection } from '@margoengine/sky/reflection';
import { lighting } from '@margoengine/sky/lighting';
import { Weather } from '@margoengine/sky/weather';
import { VolumetricClouds } from '@margoengine/sky/volumetric-clouds';
import { sunPosition, moonPosition } from '@margoengine/sky/astro';
import { degrees } from '@margoengine/sky/sun';
import { Clustered } from '@margoengine/clustered';
import { VolumetricFog } from '@margoengine/environment/volumetric';
import { Water } from '@margoengine/water';
import { streakCoverage } from '@margoengine/water/sea-state';
import { SpectralSea } from '@margoengine/physics/sea';
import { jonswap, tobaPeriod } from '@margoengine/physics/waves';
import { Floater, ShipSplash, ShipWakes } from '@margoengine/water/ships';
import { DeckWater } from '@margoengine/water/deck-water';
import { Physics } from '@margoengine/physics';
import { ShipRide, decodeRideBake, readHull, rideBakeKey } from '@margoengine/physics/ship-ride';
import { FilmClock } from '@margoengine/math/clock';
import { Spindrift } from '@margoengine/water/spindrift';
import { VFX } from '@margoengine/vfx';
import { lit } from '@margoengine/vfx/lit';
import { Material, createMesh, install } from '@margoengine/materials';
import { macroVariation } from '@margoengine/materials/macro';
import { sphereGeometry } from '@margoengine/geometry';
import {
  ANDERSON,
  FITZ,
  PLACE,
  SHOTS,
  STATES,
  WIND,
  forward,
  hindcastAt,
  inShip,
  shipAngle,
  starboard,
} from './course.js';
import { SEA0, bakeOptions, bakePath, lakeSea, rideOptions, wakeShip } from './ride.js';
import { duskStops, meterOptions } from './exposure.js';
import { demoStatus } from '../demo-status.ts';

const q = new URLSearchParams(location.search),
  viewport = document.querySelector('#viewport'),
  status = document.querySelector('#status'),
  errors = [];
const page = demoStatus(viewport, status);
const fail = (e) => {
  const text = String(e?.message ?? e);
  errors.push(text);
  page.error(text);
};
const shot = SHOTS.find((s) => s.id === (q.get('shot') ?? 'fz001')) ?? SHOTS[0],
  state = { ...STATES[q.get('state') ?? shot.state], ...shot.weather },
  library = q.get('library') ?? '/asset-library/';
const w = Number(q.get('w') ?? innerWidth),
  h = Number(q.get('h') ?? innerHeight);
viewport.style.width = `${w}px`;
viewport.style.height = `${h}px`;

// Sun and moon for the date and place (sky/astro), in the page's own frame since round 14 (course.js: east +X, north -Z,
// KB-FITZ-HANDED1); until then the page turned each direction's z over to fit its mirrored map. At 7:10 pm EST (00:10 UTC)
// the sun is 20.2 degrees down at 266 degrees: past the end of astronomical twilight (-18 degrees, 6:57 pm), so no
// twilight is left in the west. The moon, 52% lit, stands 32 degrees up at 187 degrees (S by W), above the overcast.
const when = new Date(state.date),
  observer = { latitude: degrees(PLACE.latitude), longitude: degrees(PLACE.longitude) },
  sun = sunPosition(when, observer),
  moon = moonPosition(when, observer);
const isNight = sun.elevation.degrees < -6;
// Dusk is metered as night is, by sky/scenes ExposureMeter: an incident reading of the light the drawn frame was shaded
// with on level ground (the sky's diffuse light under the deck plus the sun's beam), the meter the scene presets use.
// Round 14 metered the measured daylight table instead (about 480 lux at 2.1 degrees, USNO and Kasten and Czeplak)
// while the drawn turbidity-8 sky and sun lit level ground with about 7,800 lux (KB-SKY-TURBIDLEVEL1): every dusk frame
// stood about four stops over and the storm read as a white haze (KB-FITZ-DUSKWHITE1). An incident meter also keys an
// overcast dusk to a mid grey, so the film's dusk is printed DUSK_STOPS under it, as dusk and night exteriors are shot
// under the meter so they read dark and keep their shapes (American Cinematographer Manual, day-for-night; the night's
// NIGHT_COMPENSATION is the same practice): a stated choice, judged on fz001 to fz006 (round 15).
const DUSK_STOPS = duskStops(q);
const lampScale = Number(q.get('lamps') ?? 1);
// Stage marks on the console (`fitz stage <name>`): the shot driver holds the page's clock still, so whoever reads the
// console stamps them with the wall clock (where a slow load spends its time).
const mark = (name) => console.info(`fitz stage ${name}`);

try {
  const stage = await createStage(viewport, {
    backend: 'webgpu',
    controls: false,
    autoStart: false,
    label: 'Lake Superior in a November gale, a laker in the snow',
    camera: { position: [0, 8, -200], target: [0, 8, 0], fov: 32, near: 0.3, far: 30000 },
    onError: fail,
  });
  const engine = stage.engine;
  engine.gpu?.addEventListener?.('uncapturederror', (e) => fail(e.error.message));

  // Bloom felt, not noticed: strength 0.05 is a glow of 5% of the frame's light, Unreal BloomIntensity 0.38 by the
  // rules gate's measure (channel-films margo_audit UE_BLOOM_SHARE), under its post_bloom_max 0.4.
  const bloom = new Bloom({ strength: 0.05, threshold: 1.2, radius: 0.8 }),
    // A real lens: f/8 for a 222 m ship (rules section 18, f/8 to f/11 for subjects of 20 m or more), on the 14 mm
    // gauge the shot files' focal lengths assume (fov = 2 atan(7 / mm)); apply() focuses on each frame's target.
    dof = new DOF({ aperture: 8, focalDistance: 300, filmGauge: 14 }),
    // The camera balanced for the ships' tungsten lamps in the storm's grey light (about 4,300 K), as night film was.
    // Night is metered as dusk is, from the light there (KB-SKY-NIGHTGAIN1): an incident reading of what lights level
    // ground under the deck (the moon through the overcast and the dome's light, sky/scenes ExposureMeter, the meter the
    // scene presets use), set NIGHT_COMPENSATION (two stops) under it, the day-for-night practice (American
    // Cinematographer Manual, "Day-for-Night"). Until 2026-11-30 the night took ev 1.5 judged by eye with the sky drawn
    // 0.6 stops down and night vision keyed to 0.04 cd/m2 a unit by hand: three figures set by eye on one picture. The rod
    // blue stays NightVision's own (0.25, 0.25): the painting mean (0.29, 0.28) read lavender grey.
    nightVision = new NightVision({
      luminance: Number(q.get('nits') ?? 1),
      blue: q.get('blue')?.split(',').map(Number),
      fov: () => engine.camera.fov,
    }),
    tonemap = new Tonemap({
      curve: 'agx',
      exposure: Number(q.get('ev') ?? 0), // metered before the first frame unless `ev` holds it
      contrast: 1.08,
      temperature: Number(q.get('kelvin') ?? 4300),
      // What the eye sees at that light (@margoengine/tonemap/night: Jensen et al. 2000, Thompson, Shirley and Ferwerda
      // 2002), keyed to the luminance a scene unit stands for (1 cd/m2 on the lux scale): the lake under the overcast moon
      // goes to rod vision (one blue, the Purkinje shift, fine texture lost) and only her lamps keep colour.
      extensions: isNight ? [nightVision] : [],
    }),
    stack = PostStack.attach(engine, [dof, bloom, tonemap]);
  TAA.attach(engine, { depth: () => stack.depthTexture });

  const sky = Sky.attach(
    engine,
    {
      model: 'preetham',
      sunDirection: sun.direction,
      timeScale: 0,
      turbidity: 8,
      night: {
        zenithColor: [0.003, 0.004, 0.007],
        horizonColor: [0.012, 0.014, 0.018],
        hazeDensity: 1.6,
        moonDirection: moon.direction,
        moonPhase: moon.illumination,
        starIntensity: 0,
      },
      // Lit in lux, as her lamps are in candela and the moon in lux: the sun at noon gives SUN_ILLUMINANCE on level
      // ground. Until round 13 the sun was 1, so at dusk her 2,500 cd deck lamps stood about 100,000 times too strong
      // against the daylight: hard, blown pools on the hatches and a lamp-lit glow in every spray veil astern.
      lighting: {
        intensity: SUN_ILLUMINANCE,
        moon: { intensity: 0.05, color: [0.6, 0.68, 0.9], cloudCover: 1 },
        ambient: { day: [0.05, 0.055, 0.06], night: [0.004, 0.0045, 0.006] },
      },
    },
    { preetham, night, reflection, lighting },
  );
  // The meter, before every frame (an `ev` in the address holds the exposure instead, and `nits` night vision).
  const meter = q.has('ev')
    ? null
    : ExposureMeter.attach(
        engine,
        sky,
        tonemap,
        meterOptions({
          isNight,
          nightCompensation: NIGHT_COMPENSATION,
          nightVision,
          nits: q.has('nits'),
          dusk: DUSK_STOPS,
        }),
      );
  // Squall cells round the shot's opening view, 1.5 to 6 km out, 2 to 3 mm/h of melted snow at their cores (heavy snow, 260
  // to 400 m visibility inside them), each falling off over 250 to 600 m and ending at 1 mm/h, riding the 22 m/s wind of the deck.
  function squalls() {
    const c0 = shot.camera(shot.start, 0, shot.length),
      d = [c0.target[0] - c0.position[0], c0.target[2] - c0.position[2]],
      n = Math.hypot(d[0], d[1]) || 1,
      f = [d[0] / n, d[1] / n],
      r = [-f[1], f[0]],
      v = [forward(WIND.toward)[0] * 22, forward(WIND.toward)[2] * 22];
    return [
      [1500, -500, 250, 3],
      [3500, 1200, 400, 2.5],
      [6000, -2200, 600, 2],
    ].map(([a, b, radius, rate]) => ({
      x: c0.position[0] + f[0] * a + r[0] * b,
      z: c0.position[2] + f[1] * a + r[1] * b,
      radius,
      rate,
      velocity: v,
      // HYCELL cells (Feral et al. 2003): a Gaussian core as wide as the edge's e-fold and no snow under 1 mm/h, the
      // lowest rate its radar fits describe, so each squall hangs as a curtain with an edge and the lake between is clear.
      core: radius,
      edge: 1,
    }));
  }
  // A low November overcast, nearly closed: stratocumulus base about 400 m, snow showers under it.
  VolumetricClouds.attach(engine, {
    sky,
    coverage: 0.97,
    bottom: 420,
    top: 2400,
    density: 0.045,
    scale: 5000,
    wind: [forward(WIND.toward)[0] * 22, forward(WIND.toward)[2] * 22],
    evolution: 4,
    // Lake-effect snow squalls under the deck (the record has heavy snow all evening): snow shafts from cells that ride
    // the wind, so their curtains hang nearly upright as they pass, ahead of the camera and across the lake.
    rain: { precipitation: 'snow', cells: squalls(), streaks: 0.7, steps: 24 },
    steps: 96,
    lightSteps: 4,
    temporal: true,
    maxDistance: 25000,
    depth: () => stack.depthTexture,
  });
  const lights = Clustered.attach(engine);

  // The sea: the Water's fetch-limited JONSWAP sea of the gale, a gale's foam streaks and chop.
  const toward = forward(WIND.toward);
  // The waves: the published hindcast's sea for the shot's hour along her track (course.js HINDCAST: Hultquist, Dutter
  // and Schwab 2006, GLERL), a short-crested JONSWAP sea of that significant height with Toba's period for it (ride.js
  // lakeSea): at 0010 UTC 7.1 m and about 10.6 s, running east. Water draws it and the ships ride it (water.sample), so
  // a hull lifts on the crest the camera sees. The height is the record's, never raised for a look: whether a crest
  // cuts the horizon from a 5 m camera is what that sea does.
  const hindcast = hindcastAt(state.date),
    lake = lakeSea({ SpectralSea, jonswap, tobaPeriod }, state.date);
  // The drawn sea's grid: 1400 m square in 512 cells a side, 2.7 m between its vertices (the drawn-sea guard's spacing).
  const SEA_SIZE = 1400,
    SEA_SEGMENTS = 512;
  const water = Water.attach(engine, {
    sea: lake,
    size: [SEA_SIZE, SEA_SIZE],
    segments: SEA_SEGMENTS,
    horizon: true,
    height: 0,
    // Lake Superior's storm water reads grey-green in the gale photographs (R1, R2): the deep colour of open water with
    // the lake's fine sediment stirred up, about twice the clear-lake value in green.
    color: [0.012, 0.035, 0.03],
    wind: { speed: WIND.speed, fetch: WIND.fetch, direction: [toward[0], toward[2]] },
    // Whitecaps from the record: the Anderson logged northwest winds of 50 to 60 knots that evening (25.7 to 30.9 m/s,
    // Beaufort 10 to 11; USCG Marine Board report, 1977). Callaghan et al. (2008)'s coverage holds at its 7.6% upper
    // value past 23 m/s, which `whitecaps` 1 draws: the storm's foam, set by the logged wind, not the 24 m/s sea.
    whitecaps: 1,
    // The wind-blown streaks too follow the logged wind, not the sea's: the Anderson's 50 to 60 knots, 28.3 m/s at its
    // middle, lays streaks over about 19% of the lake past the crests' 7.6% (Holthuijsen, Powell and Pietrzak 2012).
    streaks: streakCoverage(28.3),
    chop: 0.85,
    // The sea's surface particles drawn where their orbits carry them (Gerstner crests, Tessendorf's lambda 1). The ride's
    // sea stays linear, so the ride bakes keep their keys: the drawn crest and trough heights are the ride's, the flanks
    // move by at most the waves' horizontal orbit, and the heights differ by Stokes's kA^2 / 2 (about 0.2 m at the peak).
    choppiness: 1,
    depth: () => stack.depthTexture,
    sceneColor: () => stack.sceneTexture,
    reflection: () => sky.reflectionTexture,
    lights: sky.lights,
  });

  // Spume and spindrift torn off the breaking crests by the gale, a function of the wave clock (seeks exactly).
  const spindrift = Spindrift.attach(engine, {
    sea: lake,
    // the hindcast's wind at the hour (23.5 m/s at 0000 UTC): spume leaves the crests at the record's wind
    wind: { speed: hindcast.wind, direction: [toward[0], toward[2]] },
    whitecaps: 1, // as the Water's, so spray leaves the crests it draws breaking
    lamps: lights, // her lamps light the spindrift flying past them
    radius: 220,
    cell: 3,
    visibility: state.visibility,
    reflection: () => sky.reflectionTexture, // lit by the overcast it flies under, as the foam is
  });

  // Snow squalls: blowing snow near the camera and the squall's air beyond it.
  Weather.attach(engine, {
    precipitation: 'snow',
    intensity: state.snow,
    // Flakes at their real size and measured number, about 207 a cubic metre at the package's 1 mm/h (KB-SNOW-SPARSE1),
    // in the 20 x 12 x 20 m round the lens where a 2 to 10 mm flake is still a tenth of a pixel or more; the snow past
    // it is the fog's. Until round 13 a fixed 500,000 in a 60 x 30 x 60 m box, 45 times too few, and the snow barely read.
    radius: 10,
    exposure: 1 / 48, // 24 fps at a 180 degree shutter, as the shot files: each flake streaks in the gale
    lamps: lights, // her lamps light the flakes round them
    height: 12,
    wind: [toward[0] * WIND.speed * 0.8, toward[2] * WIND.speed * 0.8],
    // Lit by the scene (Weather `light` 'scene', the default): the moon through the deck and the overcast's ambient,
    // reflected at fresh snow's 0.9, so the flakes are as dark as the night makes them and only lamps make them glow.
    opacity: 0.7,
    // The shot's lens on the pipeline's 24.89 mm filmback at f/4, focused on its subject (default 150 m): flakes near
    // the lens draw as the faint blur discs a real lens makes of them.
    lens: { focalDistance: shot.focus ?? 150, aperture: 4, filmGauge: 24.89 },
  });
  VolumetricFog.attach(engine, {
    density: 3 / state.visibility,
    heightFalloff: 0.004,
    height: 0,
    anisotropy: 0.2,
    color: [0.66, 0.71, 0.78],
    // No fixed `ambient`: the fog takes the sky's light in each view direction (its default with a sky), so at night it
    // glows with the moonlit deck over it and not a constant navy.
    noise: 0.5,
    noiseScale: 60,
    wind: [toward[0] * 20, 0, toward[2] * 20],
    range: 1500,
    grid: [160, 90, 96],
    temporal: 0.9,
    lights,
    depth: () => water.depthTexture ?? stack.depthTexture,
  });

  // The Fitzgerald: the Blender model (bow toward -X, port +Z), its root posed by the physics ride below.
  mark('glb start');
  const ship = await loadGLTF(
    engine,
    `${library}edmund-fitzgerald/${encodeURIComponent('SS Edmund Fitzgerald - exterior v2 (1971-75).glb')}`,
  );
  lights.add(ship);
  // Macro variation on the painted steel (@margoengine/materials/macro): the paint and plate maps repeat every few
  // metres, so a 40 m, 10 m and 2.5 m change of colour (12%) and roughness (0.08) breaks the stamp along the 222 m hull.
  // Glass, lit glow, lamp lenses, flags and the painted names keep their own look. It rides her frame (follow, below).
  const macro = macroVariation({ size: 40, colour: 0.12, roughness: 0.08 }),
    plain = /glow|glazing|glass|lens|lamp|flag|stencil|name/i,
    painted = [...new Set((ship.asset?.doc?.materials ?? []).map((m) => m.name).filter((n) => n && !plain.test(n)))];
  install(ship, { features: Object.fromEntries(painted.map((n) => [n, [macro]])) });
  const radars = ship.nodes
    .filter((n) => /Radar scanner .* pivot$/.test(n.name))
    .map((n) => ({ node: n, y: Number(n.rotation.y ?? n.rotation[1] ?? 0) }));
  const showFitz = shot.fitz !== false;
  ship.root.visible = showFitz;

  // The Anderson stands in as lights only: masthead, range, sidelights and stern light on her hull's frame.
  const lens = (color, k) => new Material({ color: '#111111', emissive: color, emissiveIntensity: k });
  const andersonLamps = [
    { at: [-100, 22, 0], color: '#fff3dc', kind: 'masthead' },
    { at: [95, 25, 0], color: '#fff3dc', kind: 'range' },
    { at: [-98, 13, 10], color: '#ff2a12', kind: 'port' },
    { at: [-98, 13, -10], color: '#27ff6a', kind: 'starboard' },
    { at: [100, 18, 0], color: '#fff3dc', kind: 'stern' },
    { at: [80, 9, 0], color: '#ffc27a', kind: 'cabin' },
  ].map((l) => ({
    ...l,
    mesh: createMesh(engine, sphereGeometry(0.35, 12, 8), lens(l.color, l.kind === 'cabin' ? 6 : 30)),
  }));

  // Each lamp's source radius is its fitting's, from the exterior's lamp build (blender-library edmund-fitzgerald
  // work/build_lights_v2.py): the masthead, range, stern and side lanterns light a 0.10 m globe, a deck lamp post's head
  // a 0.09 m globe, and a cabin's glow a bulb (the build's point radius, 0.08 m). The glTF carries no light size
  // (KHR_lights_punctual), so the page sets it; the floods (20,000 cd) stay off. The Anderson's stand-in lenses are
  // 0.35 m spheres.
  const LANTERN_RADIUS = 0.1,
    LAMP_HEAD_RADIUS = 0.09,
    BULB_RADIUS = 0.08,
    LENS_RADIUS = 0.35;
  // A deck lamp is the model's only spot left on; the cabin glows are its 130 cd points, the lanterns 94 and 12 cd.
  const fittingRadius = (l) =>
    'direction' in l ? LAMP_HEAD_RADIUS : Math.abs(l.intensity - 130) < 1 ? BULB_RADIUS : LANTERN_RADIUS;

  // Her motion is the physics (@margoengine/physics/ship-ride, SEA-08): the hull read off her model, floating at her
  // 8.2 m draught on the same JONSWAP sea the Water draws, held on course and speed from 40 s before the shot, with her
  // 21 hatch coamings on deck for the green water (ride.js). The ride is baked once per shot by bake-ride.mjs into the
  // asset library (about 0.7 s a 60 Hz step on this hull, so a 45 s ride takes half an hour) and filed by its key; the
  // page makes the same ride, works out the key without stepping it and reads that file, refusing one of other inputs.
  // The bake holds every film frame's pose and deck water, so a still at T is that frame, bit for bit. No list curve is
  // given: the record has her reporting a list in the afternoon, but no measured heel against time.
  // After the sinking (fz007, fz008: `fitz: false`) she is gone: no ride, no wake, no spray.
  let bake = null;
  if (showFitz) {
    await Physics.load();
    mark('physics loaded');
    const ride = await ShipRide.create(rideOptions({ Physics, readHull }, { sea: lake, model: ship, shot }));
    mark('ShipRide.create');
    const rideKey = rideBakeKey(ride, bakeOptions(shot)),
      baked = await fetch(`${library}${bakePath(rideKey)}`);
    if (!baked.ok)
      throw new Error(
        `No ride bake ${rideKey} for ${shot.id} in the asset library: run MARGO_ASSET_LIBRARY=<library> node examples/fitzgerald/bake-ride.mjs ${shot.id}`,
      );
    bake = decodeRideBake(new Uint8Array(await baked.arrayBuffer()), ride);
    mark(`ride bake ${rideKey} read`);
  }
  // The Anderson is lights only (no model yet): her lamps ride a Floater on the drawn sea.
  const anderson = new Floater({ hull: ANDERSON.hull, heading: shipAngle(ANDERSON.heading), position: [0, 0, 0] });
  // Green water on her deck (@margoengine/water/deck-water): the hull solver's deck surface of the frame, from the bake.
  const deckWater = DeckWater.attach(engine);

  // Wakes and bow seas on the water for both ships.
  // The wakes read the sea's wave clock (clock 'surface'), the time their paths are written on (film time plus SEA0), so
  // a seek of the water seeks them: until round 13 the page stepped their own clock by film deltas from 0 and her wake,
  // waterline foam and turbulent trail were drawn an hour behind her (KB-FITZ-WAKECLOCK1).
  const wakes = ShipWakes.attach(engine, {
    surface: water,
    clock: 'surface',
    ships: [
      ...(bake
        ? [
            // Her path and heading on the wave clock; her heading is the ride's, not her track's: in the gale she
            // crabs a few degrees off her course over the ground (KB-WATER-WAKECRAB1).
            wakeShip(FITZ.hull, bake),
          ]
        : []),
      {
        hull: ANDERSON.hull,
        path: (t) => {
          const p = inShip(ANDERSON, t - SEA0, 0, 0, 0);
          return [p[0], p[2]];
        },
      },
    ],
  });
  // Bow spray off the Fitzgerald: a VFX emitter ShipSplash places and feeds each frame.
  // The spray steps on a film clock (1/120 s ticks) from 4 s before the shot, longer than a droplet lives.
  const sprayStart = shot.start - 4,
    filmClock = new FilmClock({ fps: { num: 24, den: 1 } });
  const spray = VFX.attach(
    engine,
    {
      clock: filmClock,
      capacity: 60000,
      rate: 0,
      size: 0.18,
      lifetime: [1.2, 2.6],
      velocity: [0, 6, 0],
      spread: 4,
      color: [0.8, 0.84, 0.86, 0.5],
      gravity: [0, -9.81, 0],
      turbulence: 1.5,
      wind: [toward[0] * WIND.speed, 0, toward[2] * WIND.speed],
      // Her own lamps light the spray thrown past them (VFX lit, lamps); the pilothouse carries no lamp and stays dark.
      lit: { lamps: lights },
    },
    { lit },
  );
  // Spray where a sea face strikes her side (ShipSplash `sea`): the drawn sea's rise against her waterline at 12 stations
  // a side, read on the same wave clock her ride and the Water use.
  if (bake)
    new ShipSplash({
      hullAt: (t) => bake.hullAt(0, t + sprayStart),
      speed: FITZ.speed,
      particles: spray,
      sprayRate: 6000,
      slamBurst: 3000,
      sea: (x, z, t) => water.sample(x, z, t + sprayStart + SEA0).height,
    });

  // Rides a Floater on the drawn sea to film time `to`, deterministically: from rest 40 s before the shot starts, in
  // fixed 1/20 s steps on one grid, so the pose at T depends on T alone (a later frame carries on from the last grid
  // step; a seek back starts again from rest).
  const STEP = 1 / 120, // a 24 fps frame of any shot falls on this grid (its start is whole 1/120 s)
    origin = shot.start - 40;
  const rides = new Map();
  const ride = (floater, who, to) => {
    let r = rides.get(floater);
    if (!r || r.n * STEP + origin > to + 1e-9) {
      const p0 = inShip(who, origin, 0, 0, 0);
      floater.resetTime?.();
      floater.position = [p0[0], 0, p0[2]];
      r = { n: 0 };
      rides.set(floater, r);
    }
    const sample = (t) => ({ sample: (x, z) => water.sample(x, z, t + SEA0) });
    while ((r.n + 1) * STEP + origin <= to + 1e-9) {
      r.n++;
      const t = origin + r.n * STEP;
      floater.update(sample(t), STEP, { position: inShip(who, t, 0, 0, 0), heading: shipAngle(who.heading) });
    }
    // the part step past the grid, on a copy-free basis: ride it, then remember to start over if asked earlier
    const rest = to - (origin + r.n * STEP);
    if (rest > 1e-9) {
      floater.update(sample(to), rest, { position: inShip(who, to, 0, 0, 0), heading: shipAngle(who.heading) });
      rides.delete(floater); // the pose is now off the grid: the next call integrates again from rest
    }
  };
  // Her body's pose (waterline amidships, body rotation) for the deck water, which the hull solver gives in that frame.
  const modelBody = (hull) => ({ position: [...hull.position], rotation: [...hull.rotation] });
  // The column-major world matrix of a position and rotation quaternion [x, y, z, w] (macro variation follows it).
  const matrixOf = (p, [x, y, z, w]) => [
    1 - 2 * (y * y + z * z),
    2 * (x * y + z * w),
    2 * (x * z - y * w),
    0,
    2 * (x * y - z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z + x * w),
    0,
    2 * (x * z + y * w),
    2 * (y * z - x * w),
    1 - 2 * (x * x + y * y),
    0,
    p[0],
    p[1],
    p[2],
    1,
  ];
  const apply3 = (m, v) => [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
  ];
  const _qmul = (p, r) => [
    p[3] * r[0] + p[0] * r[3] + p[1] * r[2] - p[2] * r[1],
    p[3] * r[1] - p[0] * r[2] + p[1] * r[3] + p[2] * r[0],
    p[3] * r[2] + p[0] * r[1] - p[1] * r[0] + p[2] * r[3],
    p[3] * r[3] - p[0] * r[0] - p[1] * r[1] - p[2] * r[2],
  ];

  let filmTime = shot.start;
  // The scene at film time T: sea, ships, lamps, radars. `camera` (from the shot) is ridden on the ship for ride shots.
  const place = async (T, camera) => {
    water.setTime(T + SEA0);
    spindrift.setTime(T + SEA0);
    ride(anderson, ANDERSON, T);
    const pose = bake?.modelPose(0, T),
      hull = bake?.hullAt(0, T);
    if (pose) ship.root.setPosition(pose.position).setQuaternion(pose.rotation);
    if (pose) macro.follow(matrixOf(pose.position, pose.rotation));
    const f = (T - sprayStart) * 24,
      whole = Math.floor(f + 1e-9);
    filmClock.at(whole, { num: Math.round((f - whole) * 1000) % 1000, den: 1000 });
    // Radar scanners turn at about 22 rpm.
    for (const r of radars) r.node.setRotation([0, r.y + T * 2.3, 0]);
    const am = anderson.matrix();
    for (const l of andersonLamps) {
      // course.js's lamp places are model frame (+X aft, +Z port); the Floater frame is +Z forward, +X port.
      l.mesh.root.setPosition(apply3(am, [l.at[2], l.at[1], -l.at[0]]));
    }
    // Under way at night a laker runs her navigation lights, cabin lights and her deck lamps; the cargo floodlights on
    // the Texas deck and the aft house (20,000 cd spots) stay off, as they would blind the pilothouse, which is dark
    // (Scott's rule: no light in or on the wheelhouse). The model's lamps are photometric (masthead and range 94 cd,
    // sidelights and stern 12, deck lamps 2,500, cabin glow 130); `lampScale` (?lamps=) scales them for a test only.
    const shipLights = showFitz
      ? ship
          .clusteredLights()
          .filter((l) => !('direction' in l && l.intensity >= 1e4))
          .map((l) => ({
            ...l,
            radius: fittingRadius(l),
            intensity: l.intensity * lampScale,
            range: Math.max(1, (l.range ?? 100) * Math.sqrt(lampScale)),
          }))
      : [];
    const anderLights = andersonLamps
      .filter((l) => l.kind !== 'cabin')
      .map((l) => ({
        position: apply3(am, [l.at[2], l.at[1], -l.at[0]]),
        range: 1500,
        color: [1, 0.9, 0.75],
        intensity: 600,
        radius: LENS_RADIUS,
      }));
    lights.setLights([...shipLights, ...anderLights]);
    if (camera && shot.ride) {
      // The deck camera rides with her: the keys are in the world of her unlifted path; add her lift and tilt.
      const rest = inShip(FITZ, T, 0, 0, 0),
        rel = (p) => [p[0] - rest[0], p[1], p[2] - rest[2]],
        // heading-only frame of the unlifted ship, inverted, then her full matrix
        f = forward(FITZ.heading),
        s = starboard(FITZ.heading),
        local = (p) => {
          const r = rel(p);
          return [-(r[0] * s[0] + r[2] * s[2]), r[1], r[0] * f[0] + r[2] * f[2]];
        };
      // the Floater-style frame (+X port, +Z forward) to her body frame (x bow, y up, z starboard), then her pose
      const hm = matrixOf(hull.position, hull.rotation),
        body = (p) => {
          const l = local(p);
          return apply3(hm, [l[2], l[1], -l[0]]);
        };
      camera.position = body(camera.position);
      camera.target = body(camera.target);
    }
    if (showFitz) deckWater.update(bake.deck(0, T), modelBody(hull));
  };

  const keysFor = (s, u) => s.camera(s.start + u, u, s.length);
  const mid = Number(q.get('t') ?? shot.length / 2);
  // Opened on its own the page frames the shot at t; under tools/shot the driver moves the camera and calls apply.
  const apply = async (_state, { time } = {}) => {
    filmTime = shot.start + (time ?? 0);
    const cam = engine.camera;
    const c = { position: [...cam.position], target: [...cam.target] };
    await place(filmTime, c);
    cam.position = c.position;
    cam.target = c.target;
    dof.options.focalDistance = Math.max(1, Math.hypot(...c.target.map((v, i) => v - c.position[i])));
  };
  if (!globalThis.__margoShot) {
    const c = keysFor(shot, mid);
    engine.camera.fov = Number(q.get('fov') ?? (2 * Math.atan(7 / shot.mm) * 180) / Math.PI);
    engine.camera.position = c.position;
    engine.camera.target = c.target;
    await apply(null, { time: mid });
  }
  // One settled reading before the first shot frame, so no still is drawn at the starting exposure.
  if (meter) {
    for (let i = 0; i < 3; i++) engine.render({ delta: 0 });
    await sky.ready;
    engine.render({ delta: 0 });
    const stops = await meter.meter();
    mark(`metered exposure ${stops?.toFixed(2)}`);
  }
  window.fitz = {
    exposure: () => ({ applied: tonemap.options.exposure, metered: meter !== null }),
    engine,
    apply,
    errors,
    water,
    bake,
    ship,
    // Open water (Scott, 2026-11-30: "Sea counts as ground"): the sea's surface the measure samples under the cameras
    // and every piece (shot.page.sea), and the ships it floats (shot.page.ships).
    sea: (x, z) => water.sample(x, z).height,
    ships: () => (bake ? [{ name: 'Edmund Fitzgerald', floater: bake.hullAt(0, filmTime), key: bake.data.key }] : []),
    // The drawn-sea guard's depths (shot.page.seaDepth, tools/shot/sea-waterline.js): the scene before the water, the
    // scene with the water drawn in, the drawn sea's vertex spacing, and the wakes the Water draws on the sea.
    seaDepth: () => ({
      device: engine.gpu,
      opaque: stack.depthTexture,
      surface: water.depthTexture,
      spacing: SEA_SIZE / SEA_SEGMENTS,
      wake: (x, z) => wakes.sample(x, z).height,
    }),
    // The ride bake's key (MPB1 header, FNV-1a of its inputs): what the shot's still depends on.
    rideKey: () => bake?.data.key ?? null,
    async still(frames = 30) {
      engine.stop();
      for (let i = 0; i < frames; i++) {
        engine.render({ delta: 0 });
        if (i % 6 === 5) await engine.gpu.queue.onSubmittedWorkDone();
      }
      await engine.gpu.queue.onSubmittedWorkDone();
      const h = bake?.hullAt(0, filmTime);
      return {
        errors,
        sun: sun.elevation.degrees,
        filmTime,
        pose: h ? [...h.position] : null,
        pitch: h?.pitch,
        roll: h?.roll,
        bake: bake?.data.key ?? null,
      };
    },
  };
  status.hidden = true;
  engine.start();
  page.ready();
} catch (e) {
  fail(e);
  throw e;
}
