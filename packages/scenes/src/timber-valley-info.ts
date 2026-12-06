// Catalogue data of the timber-valley scene, shared by the catalogue root and the scene entry (no imports: listing the
// catalogue loads no package).
import type { SceneInfo } from './index.js';

/** The catalogue entry of this scene. */
export const timberValleyInfo: SceneInfo = {
  name: 'timber-valley',
  title: 'Timber valley (the 1910 Big Burn, northern Rockies, 20 August 1910)',
  about:
    'A steep conifer mountain valley of the Idaho and Montana panhandle with a creek and a rail grade on its floor and a mining and railway town laid out along the line; western white pine, larch, cedar, Douglas-fir and grand fir on the walls; a wildfire that spreads by wind, slope and fuel with smoke columns, flames and embers. The town is laid out as lots (fuel and fire obstacles) and draws no buildings until its models exist.',
  entry: '@margoengine/scenes/timber-valley',
  settings: {
    date: { default: '1910-08-20', about: 'calendar date, YYYY-MM-DD' },
    hour: { default: 16, range: [0, 24], unit: 'h', about: 'local solar time' },
    latitude: { default: 47.47, range: [-90, 90], unit: 'deg', about: 'latitude north (Wallace, Idaho)' },
    longitude: {
      default: -115.93,
      range: [-180, 180],
      unit: 'deg',
      about: 'longitude east (Wallace, Idaho, is west, so negative): places the moon for the date and hour',
    },
    look: { default: 'animatedFeature', options: ['animatedFeature', 'natural'], about: 'picture style family' },
    weather: {
      default: 'blowup',
      options: ['calm', 'redFlag', 'blowup', 'smoke'],
      about: 'calm August day, red-flag afternoon, the 20 August blowup gale, or a smoke-filled day',
    },
    windFrom: { default: 225, range: [0, 360], unit: 'deg', about: 'compass direction the wind blows from' },
    fire: {
      default: 'running',
      options: ['none', 'running', 'burnt'],
      about: 'no fire, a fire burning since `fireTime`, or the burned valley after it',
    },
    fireTime: {
      default: 1800,
      range: [0, 21600],
      unit: 's',
      about: 'seconds the fire has burned when the scene opens',
    },
    grassMoisture: {
      default: 0.3,
      range: [0.3, 2.5],
      unit: 'fraction',
      about: 'live moisture of the grass (dry weight): 0.3 cured straw (the 1910 drought) up to 2.5 at green-up',
    },
    houses: {
      default: 48,
      range: [0, 256],
      about: 'town lots along the rail line (no buildings drawn until models exist)',
    },
    quality: { default: 'film', options: ['film', 'preview'], about: 'draw distance, shadow map and fire detail' },
    seed: { default: 1910, about: 'seed of the valley, forest, town and embers' },
    standSeed: {
      default: 0,
      range: [0, 4294967295],
      about:
        'restocks the forest on the same valley: 1 or more reseeds where trees stand and their meshes; 0 the valley own',
    },
  },
  presets: {
    blowup: {},
    'calm-august': { weather: 'calm', fire: 'none', hour: 11 },
    'red-flag': { weather: 'redFlag', fireTime: 600, hour: 15 },
    aftermath: { weather: 'smoke', fire: 'burnt', date: '1910-08-22', hour: 10 },
  },
  anchors: [
    'aerial-west',
    'aerial-east',
    'town',
    'town-up',
    'rail',
    'rail-far',
    'creek',
    'creek-up',
    'ridge',
    'ridge-pan',
    'fire-line',
    'fire-line-near',
    'blowup',
    'blowup-push',
    'aftermath',
    'aftermath-crane',
  ],
  views: ['aerial-west', 'town', 'rail', 'creek', 'ridge', 'fire-line', 'blowup', 'aftermath'],
  looks: ['animatedFeature', 'natural'],
  shots: [
    {
      name: 'valley-aerial',
      seconds: 12,
      camera: ['aerial-west', 'aerial-east'],
      probes: ['ridges', 'valley-floor', 'sky'],
      about: 'slow aerial push up the valley over the creek, the rail line and the town lots, forest on both walls',
    },
    {
      name: 'town-street',
      seconds: 10,
      camera: ['town', 'town-up'],
      probes: ['lots', 'walls', 'smoke'],
      about: 'eye-level dolly along the town lots by the rail line, the smoke over the south ridge',
    },
    {
      name: 'rail-line',
      seconds: 10,
      camera: ['rail', 'rail-far'],
      probes: ['grade', 'forest', 'sky'],
      about: 'low track along the rail grade up the valley, timber close on the north wall',
    },
    {
      name: 'creek',
      seconds: 8,
      camera: ['creek', 'creek-up'],
      probes: ['water', 'banks', 'forest'],
      about: 'low pan up the creek on the valley floor',
    },
    {
      name: 'ridge-smoke',
      seconds: 12,
      camera: ['ridge', 'ridge-pan'],
      settings: {
        weather: {
          wind: {
            keys: [
              { time: 0, value: 12 },
              { time: 12, value: 16, ease: 'inOut' },
            ],
          },
        },
      },
      probes: ['column', 'sun', 'far-ridges'],
      about: 'wide pan from the north ridge across the valley to the smoke columns leaning in the wind',
    },
    {
      name: 'fire-line',
      seconds: 10,
      camera: ['fire-line', 'fire-line-near'],
      probes: ['flames', 'smoke', 'unburnt'],
      about: 'long-lens side track on the front running up the wall',
    },
    {
      name: 'blowup',
      seconds: 12,
      camera: ['blowup', 'blowup-push'],
      settings: {
        weather: {
          wind: {
            keys: [
              { time: 0, value: 16 },
              { time: 12, value: 24, ease: 'in' },
            ],
          },
        },
      },
      probes: ['crown-fire', 'embers', 'town'],
      about: 'push in from the valley floor as the gale drives the fire down the wall toward the town',
    },
    {
      name: 'aftermath',
      seconds: 12,
      camera: ['aftermath', 'aftermath-crane'],
      probes: ['scar', 'snags', 'haze'],
      about: 'crane up over the burned walls in the smoke haze two days later',
    },
  ],
  targets: {
    weather: '@margoengine/weather/settings',
    sky: '@margoengine/sky/settings',
    fire: '@margoengine/vfx/settings',
  },
};
