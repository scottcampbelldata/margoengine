/// <reference lib="esnext.disposable" preserve="true" />
// The Fauld explosion of 27 November 1944, 11:11, as a scene on film time: the countryside of ./fauld-world.ts (the real
// OS Terrain 50 hills, the hedged farm quilt, an overcast late morning) with the blast drawn into it by the engine's
// packages. Two releases a breath apart rise as one merging mushroom cloud (`BlastCloud` of @margoengine/weather/eruption,
// drawn into `Clouds` of @margoengine/vfx/clouds, lit by the scene's own sun, the fire inside it in a second, unlit
// `Clouds`); earth clods and white gypsum blocks fly on ballistic paths and land with dust (`Debris` of
// @margoengine/vfx/debris, drawn as instances of a library rock); the incendiary dump burns on the surface (`Fire` of
// @margoengine/vfx/fire); the ground heaves and the crater opens, its size, formation time, ejecta and launch speed by
// the crater physics (./fauld-dig.ts: EARTH-06's scaling for soft rock, drawn by the terrain's GroundChange); and with
// `mud` the burst reservoir's mud pours down the slope to Ford's works (./fauld-mud.ts:
// the reservoir's breach, HYDRO-05, and its mud as a granular flow, EARTH-02, drawn by Water's shallow-surface renderer).
// Every part is a function of the film time: `seek(t)` shows the same frame from any order, the mud included, and each
// engine frame moves the film on by its delta.
// History (channel-films Docs/fauld-reference-bible.md): about 3,700 tonnes of bombs went up in two explosions seconds
// apart; the column rose about 3 km and was seen 30 km away; the reservoir above Ford's plaster works burst and its water,
// about six million gallons, swept down onto the works with the blast's debris (./fauld-mud.ts gives the sources).
import type { EngineKernel, Vec3 } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { BlastCloud, type BlastSource } from '@margoengine/weather/eruption';
import { Clouds } from '@margoengine/vfx/clouds';
import { Debris } from '@margoengine/vfx/debris';
import { Fire } from '@margoengine/vfx/fire';
import { loadGLTF } from '@margoengine/gltf/pbr';
import { PBRInstances } from '@margoengine/gltf/pbr-instancing';
import type { GroundChange } from '@margoengine/terrain/ground-change';
import { Water } from '@margoengine/water';
import { ShallowWaterSurface } from '@margoengine/water/shallow-surface';
import { type FauldDig, fauldDig } from './fauld-dig.js';
import { type FauldMudFlow, fauldMud } from './fauld-mud.js';
import { type FauldSurgeFlow, fauldSurge } from './fauld-surge.js';

export {
  FAULD_SURGE,
  type FauldSurgeBlast,
  type FauldSurgeFlow,
  type FauldSurgeSample,
  fauldSurge,
} from './fauld-surge.js';
import { attachFauldWorld, FAULD_PLACES, type FauldWorld, type FauldWorldSettings } from './fauld-world.js';

export { FAULD_STORE, type FauldDig, fauldDig } from './fauld-dig.js';

export {
  FAULD_MUD,
  FAULD_RESERVOIR,
  type FauldMudFlow,
  type FauldMudGrid,
  type FauldMudSurface,
  fauldMud,
} from './fauld-mud.js';

export {
  FAULD_CENTRE,
  FAULD_CLOUD_DECK,
  FAULD_PLACES,
  FAULD_SIZE,
  FAULD_SLOTS,
  type FauldEra,
  type FauldSky,
} from './fauld-world.js';

/** Settings of {@link attach}: the shared Fauld settings plus the film time and the mud. */
export interface FauldBlastSettings extends FauldWorldSettings {
  /** Film seconds since the first explosion at attach, 0 to 3,600. Default 0. */
  readonly time?: number;
  /** Whether the burst reservoir's mud flows (the breach and its mud as physics, drawn by Water). Default false (it costs a solver). */
  readonly mud?: boolean;
  /**
   * Whether the blast's base surge runs (the store's charge, its column falling back over the crater and pouring out as
   * a dusty gravity current over the ground, laying its dust; EARTH-03). Default false (it costs a solver). Its physics is
   * on the film clock and in `surge`; it is not drawn yet.
   */
  readonly surge?: boolean;
  /**
   * Whether each engine frame moves the film on by its delta. Default true; false leaves the film where `seek` puts it
   * (a shot tool that seeks every frame from its own clock).
   */
  readonly clock?: boolean;
  /** Puffs of each cap and each stem (`BlastCloud.draw`). Default 2,040 and 1,020. */
  readonly puffs?: { readonly cap?: number; readonly stem?: number };
}

/** The scene handle: the world plus the blast's parts and its film clock. */
export interface FauldBlast extends FauldWorld {
  readonly blast: BlastCloud;
  readonly smoke: Clouds;
  readonly fire: Clouds;
  readonly debris: readonly Debris[];
  /** The crater the releases dig (EARTH-06's size, formation time, ejecta and launch speed) and the terrain drawing it. */
  readonly dig: FauldDig;
  readonly crater: GroundChange;
  /** The reservoir's breach and its mud with `mud: true`: their world, solvers and film time. */
  readonly mud: FauldMudFlow | undefined;
  /** The base surge with `surge: true`: its world, solvers, film time and views. */
  readonly surge: FauldSurgeFlow | undefined;
  /** Film seconds since the first explosion. */
  readonly time: number;
  /** Sets the film time; every part shows that moment. */
  seek(t: number): void;
}

/**
 * The two releases: 3,700 tonnes of bombs, a share of it high explosive, given as 4,000 t of TNT equivalent split
 * 55 / 45 between two explosions 1.6 s apart (a model choice from the two shocks the witnesses heard), the second
 * 95 m east of the first along the crater's long axis.
 */
export const FAULD_BLASTS = Object.freeze([
  { at: 0, at_: [-40, 10] as const, tnt: 2.2e6, speed: 120 },
  { at: 1.6, at_: [55, -15] as const, tnt: 1.8e6, speed: 110 },
]);
/** Film second a mud without the blast has its bank cut (`fauldMud`'s `at`); the scene's own bank is broken by the blast. */
export const FAULD_MUD_AT = 20;
/** Film second the incendiary dump on the surface catches. */
export const FAULD_FIRE_AT = 3;
/** The incendiary dump on the surface, [x, z] metres from the crater. */
export const FAULD_DUMP = Object.freeze([-150, 95] as const);

/** The mud's ground: a patch from the reservoir down to the works, 5 m cells. */
const MUD = { origin: [-200, -1000] as const, size: [800, 800] as const, cells: 160 };

/**
 * Builds the countryside with the explosion into `engine`, at film time `settings.time`.
 * @example
 * const scene = await attach(engine, { sky: 'overcast', time: 30 });
 * scene.look([-1800, 150, 900], [0, 900, 0], 30);
 * scene.seek(60); // the column a minute after the first explosion
 */
export async function attach(engine: EngineKernel, settings: FauldBlastSettings = {}): Promise<FauldBlast> {
  // Settings are checked before anything is built.
  const start = settings.time ?? 0;
  if (!(start >= 0 && start <= 3600))
    throw new RangeError(`fauld-blast time ${start} is outside 0 to 3,600 seconds; pass a film time in that range.`);
  const world = await attachFauldWorld(engine, { era: 'before', sky: 'overcast', ...settings }),
    disposers: (() => void)[] = [];
  try {
    const ground = (x: number, z: number) => world.height(x, z),
      base = ground(0, 0),
      lighting = (engine.scene as unknown as { lighting: { direction: Float32Array } }).lighting,
      sun: Vec3 = [lighting.direction[0]!, lighting.direction[1]!, lighting.direction[2]!];
    // The fire first, so the smoke draws over it.
    const fire = Clouds.attach(engine, { limit: 400, shading: 'unlit' });
    disposers.push(() => fire.dispose());
    // Overcast light: a weak, white sun through the deck and a strong sky light.
    const smoke = Clouds.attach(engine, {
      limit: 16000,
      relief: 1,
      lightDirection: sun,
      lightColor: [0.55, 0.55, 0.56],
      ambient: 0.75,
      density: 0.35,
    });
    disposers.push(() => smoke.dispose());
    const sources: BlastSource[] = FAULD_BLASTS.map((b) => ({
      at: b.at,
      tnt: b.tnt,
      speed: b.speed,
      position: [b.at_[0], ground(b.at_[0], b.at_[1]), b.at_[1]],
    }));
    const blast = new BlastCloud({ sources, altitude: base, wind: 3, windDirection: 70, fireDuration: 6, seed: 1944 });
    disposers.push(() => blast.clear());
    // The crater the releases dig, opening on the film clock in the terrain's own heightmap.
    let film = -1;
    const [dig, { GroundChange }] = await Promise.all([
        fauldDig(FAULD_BLASTS),
        import('@margoengine/terrain/ground-change'),
      ]),
      crater = GroundChange.attach(engine, world.view.terrain, {
        events: [dig.event],
        clock: () => Math.max(film, 0),
        shadows: world.shadows,
      });
    disposers.push(() => crater.dispose());
    // Earth clods and gypsum blocks out of the crater: the clods from its inner 70 percent, the gypsum from its deeper
    // half, both thrown at the crater law's launch speed at the rim.
    const debris = [
      new Debris({
        origin: [0, base, 0],
        radius: 0.7 * dig.radius,
        count: 1400,
        speed: dig.launch,
        size: [0.3, 2.4],
        density: 1800,
        ground,
        color: [0.2, 0.15, 0.1],
        puffColor: [0.34, 0.3, 0.26],
        seed: 27,
      }),
      new Debris({
        origin: [0, base, 0],
        radius: 0.52 * dig.radius,
        count: 260,
        start: 1.6,
        speed: dig.launch,
        size: [0.4, 2.8],
        density: 2300,
        ground,
        color: [0.78, 0.76, 0.7],
        puffColor: [0.6, 0.58, 0.54],
        seed: 44,
      }),
    ];
    // Each piece an instance of a library rock (Poly Haven rock_07, CC0, about 0.25 m across, scaled to a unit size).
    const rocks = await Promise.all(
      debris.map(async (d) => {
        const model = await loadGLTF(
            engine,
            `${settings.library ?? '/asset-library/'}big-burn-1910/rocks/rock_07/rock_07_2k.gltf`,
            settings.signal ? { signal: settings.signal } : {},
          ),
          inst = new PBRInstances(d.options.count ?? 300);
        for (const p of (model as unknown as { primitives: { instances?: PBRInstances }[] }).primitives)
          p.instances = inst;
        disposers.push(() => (model as unknown as { dispose(): void }).dispose());
        const unit = new Float32Array(16);
        return {
          capacity: inst.capacity,
          get count() {
            return inst.count;
          },
          set count(n: number) {
            inst.count = n;
          },
          setMatrixAt(i: number, m: ArrayLike<number>) {
            for (let k = 0; k < 16; k++) unit[k] = k < 12 && k % 4 !== 3 ? m[k]! * 4 : m[k]!;
            inst.setMatrixAt(i, unit);
          },
          setColorAt(i: number, c: ArrayLike<number>) {
            inst.setColorAt(i, [c[0]!, c[1]!, c[2]!, 1]);
          },
        };
      }),
    );
    // The incendiary dump burning on the surface, from FAULD_FIRE_AT on.
    let dump: Fire | undefined;
    // The mud: the reservoir's breach and the mud it lets down the slope to the works, as physics on the film clock.
    // The base surge: the store's charge pouring its column out over the ground as a dusty current, on the film clock.
    const surge = settings.surge ? await fauldSurge({ height: ground, blasts: FAULD_BLASTS }) : undefined;
    let mud: FauldMudFlow | undefined, water: Water | undefined;
    if (settings.mud) {
      const [rx, rz] = FAULD_PLACES.reservoir;
      mud = await fauldMud({
        height: ground,
        grid: MUD,
        outlet: [rx, rz - 40],
        toward: FAULD_PLACES.works,
        blasts: FAULD_BLASTS,
        pond: [rx, rz],
      });
      const n = MUD.cells,
        heights = new Float32Array(n * n);
      let low = Infinity;
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const h = ground(
            MUD.origin[0] + ((i + 0.5) * MUD.size[0]) / n,
            MUD.origin[1] + ((j + 0.5) * MUD.size[1]) / n,
          );
          heights[j * n + i] = h;
          low = Math.min(low, h);
        }
      const made = new Map<GPUDevice, GPUTexture>();
      const heightmap = () => {
        const device = (engine as unknown as { gpu: GPUDevice }).gpu;
        if (!made.has(device)) {
          const t = device.createTexture({
            size: [n, n],
            format: 'r32float',
            usage: 0x04 | 0x02, // GPUTextureUsage TEXTURE_BINDING | COPY_DST (no WebGPU globals in the types)
          });
          device.queue.writeTexture({ texture: t }, heights, { bytesPerRow: n * 4 }, [n, n]);
          made.set(device, t);
        }
        return made.get(device);
      };
      water = Water.attach(
        engine as never,
        {
          height: low - 5,
          size: [2400, 2400],
          segments: 512,
          waves: [{ direction: [1, 0], amplitude: 0, wavelength: 10 }],
          color: [0.11, 0.075, 0.045],
          terrain: { heightmap, origin: MUD.origin, size: MUD.size, heights: { data: heights, width: n, height: n } },
        } as never,
      );
      disposers.push(() => water?.dispose());
      const drawn = ShallowWaterSurface.attach(
        engine as never,
        {
          surface: water,
          source: mud.surface,
          sediment: mud.sediment,
        } as never,
      );
      disposers.push(() => drawn.dispose());
      disposers.push(() => made.forEach((t) => t.destroy()));
    }
    const show = (t: number) => {
      blast.seek(t);
      blast.draw(smoke, fire, settings.puffs ?? {});
      for (const [k, d] of debris.entries()) {
        d.seek(t);
        d.draw(rocks[k]!);
        d.drawPuffs(smoke);
      }
      if (!dump && t >= FAULD_FIRE_AT) {
        const [x, z] = FAULD_DUMP;
        dump = Fire.attach(engine as never, { position: [x, ground(x, z), z], flameLength: 14, width: 60 });
        disposers.push(() => dump?.dispose());
      }
      // The mud is physics on the film clock: any film second, in any order (snapshots every ten seconds).
      if (mud) mud.seek(t);
      if (surge) surge.seek(t);
      film = t;
    };
    show(start);
    // Each engine frame moves the film on by its delta.
    const runtime = engineRuntime(engine),
      clock = {
        name: 'fauld-blast-clock',
        onPreUpdate(delta: number) {
          if (delta > 0) show(film + delta);
        },
      };
    if (settings.clock ?? true) runtime.use(clock as never);
    const handle: FauldBlast = {
      ...world,
      blast,
      smoke,
      fire,
      debris,
      dig,
      crater,
      get mud() {
        return mud;
      },
      surge,
      get time() {
        return film;
      },
      seek(t: number) {
        if (!(t >= 0)) throw new RangeError(`fauld-blast seek ${t}: pass film seconds of 0 or more.`);
        show(t);
      },
      dispose() {
        (runtime as unknown as { sceneOf(p: object): { removePlugin(n: string): void } | undefined })
          .sceneOf(clock)
          ?.removePlugin(clock.name);
        for (const d of disposers.reverse()) d();
        disposers.length = 0;
        world.dispose();
      },
      [Symbol.dispose]() {
        this.dispose();
      },
    };
    return handle;
  } catch (error) {
    for (const d of disposers.reverse()) d();
    world.dispose();
    throw error;
  }
}
