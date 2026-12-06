import type { EngineKernel } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { Reflector } from '@margoengine/environment/reflector';
import { SSR, type SSROptions } from '@margoengine/post/ssr';
import { PostStack } from '@margoengine/post/stack';
import { contactWitnessDistance, contactWitnessFacesSource } from '../../shared/contact-witness.js';
import { fault } from '../../shared/errors.js';
import { engineFunction, engineRegistry } from '@margoengine/math/registry';
import { Water, type WaterOptions } from './index.js';
import { WaterExclusions, type WaterExclusionVolume } from './exclusions.js';
import { uniformSiltShader } from './flood-silt.js';
import { WaveQuery, type WaveSample } from './query.js';
import { WaterReflection } from './reflector.js';
import { surfacePass } from './surface-pass.js';
import { addSurfaceEffect } from './surface-effects.js';

/** Open Water uses built-in waves and optics in production. Defaults are Water's. */
export interface ProductionWaterOptions
  extends Pick<
    WaterOptions,
    | 'size'
    | 'height'
    | 'segments'
    | 'waves'
    | 'wind'
    | 'color'
    | 'foamDistance'
    | 'contactFoam'
    | 'refractionEdgeFade'
    | 'whitecaps'
    | 'streaks'
    | 'chop'
    | 'horizon'
    | 'far'
  > {
  /** Built-in screen-space reflection and opaque HDR refraction. Omit for sky reflections and blended transmission. */
  screenSpaceReflection?: SSROptions;
}

/** Borrowed reflection texture from an attached Sky. */
export interface ProductionWaterSky {
  readonly reflectionTexture: GPUTexture | undefined;
  /** A horizon surface lends its live depth to Sky fog when the caller has not supplied a depth source. */
  readonly options?: { fog?: { depth?: () => GPUTexture | undefined } };
}

/** A loaded glTF model whose metadata names the immersed faces of its bed. */
export interface ProductionWaterBed {
  readonly asset: { readonly doc: { readonly extras?: unknown } };
  readonly primitives: readonly { readonly nodeIndex: number }[];
}

type Vec3 = [number, number, number];
interface BedBoundary {
  positions: Float32Array;
  indices: Uint32Array;
  body: { enabled: boolean; colliders: readonly { isEnabled(): boolean }[] };
  physics: {
    raycast(
      origin: Vec3,
      direction: Vec3,
      options: { maxDistance: number; solid: boolean; excludeSensors: boolean },
    ): { body: object; point: Vec3; normal: Vec3 } | null;
  };
}

// Fixed on globalThis when this module loads (@margoengine/math/registry), before any film code runs.
const bedBindings = engineRegistry<readonly BedBoundary[]>(Symbol.for('margoengine.model-collision-surfaces.v2'));
const checks = new WeakMap<EngineKernel, Set<(signal?: AbortSignal) => Promise<void>>>();
const downward: Vec3 = [0, -1, 0];
const fail = (detail: string) => fault('state', detail, 'ocean');
let nextPass = 0;

function bedFaces(model: ProductionWaterBed) {
  const extras = model.asset.doc.extras as { margo?: { waterBed?: unknown } } | undefined;
  const samples = extras?.margo?.waterBed;
  if (!Array.isArray(samples) || samples.length === 0)
    throw fail('Production Water needs authored extras.margo.waterBed faces on its glTF bed model.');
  return samples.map((sample: { node?: number; primitive?: number; triangle?: number } | null) => {
    if (
      !sample ||
      ![sample.node, sample.primitive, sample.triangle].every((value) => Number.isSafeInteger(value) && value! >= 0)
    )
      throw fail('A production Water bed witness needs nonnegative integer node, primitive and triangle indices.');
    const part = model.primitives.filter((entry) => entry.nodeIndex === sample.node)[sample.primitive!];
    if (!part) throw fail('A production Water witness names a bed primitive the model did not draw.');
    return { part, triangle: sample.triangle! };
  });
}

function bedExclusions(model: ProductionWaterBed): readonly WaterExclusionVolume[] | undefined {
  const extras = model.asset.doc.extras as { margo?: { waterExclusions?: unknown } } | undefined;
  const volumes = extras?.margo?.waterExclusions;
  if (volumes === undefined) return;
  if (!Array.isArray(volumes) || !volumes.length)
    throw fail('Production Water exclusions must be authored as a nonempty array of dry volumes on the bed.');
  return volumes as WaterExclusionVolume[];
}

function planarReflection(model: ProductionWaterBed): boolean {
  const extras = model.asset.doc.extras as { margo?: { waterReflection?: unknown } } | undefined;
  const mode = extras?.margo?.waterReflection;
  if (mode !== undefined && mode !== 'planar') throw fail("An authored waterReflection must be 'planar', or omitted.");
  return mode === 'planar';
}

function waterSediment(model: ProductionWaterBed): number {
  const extras = model.asset.doc.extras as { margo?: { waterSedimentKgM3?: unknown } } | undefined;
  const concentration = extras?.margo?.waterSedimentKgM3;
  if (concentration === undefined) return 0;
  if (typeof concentration !== 'number' || concentration < 0 || !Number.isFinite(Math.fround(concentration)))
    throw fail('waterSedimentKgM3 must be a nonnegative suspended concentration in kg/m³.');
  return Math.fround(concentration);
}

/** Check a submitted finite Water draw against the current rigid colliders of its authored bed. */
engineFunction(Symbol.for('margoengine.verify-production-water.v1'), verifyProductionWater);

export async function verifyProductionWater(
  engine: EngineKernel,
  options: { signal?: AbortSignal } = {},
): Promise<number> {
  const attached = checks.get(engine);
  if (!attached) return 0;
  for (const check of attached) await check(options.signal);
  return attached.size;
}

/** Attach Water and require current surface and bed solver evidence at each production subframe. */
export function addProductionWater(
  engine: EngineKernel,
  bed: ProductionWaterBed,
  options: ProductionWaterOptions = {},
  sky?: ProductionWaterSky,
): Water {
  const faces = bedFaces(bed),
    exclusions = bedExclusions(bed);
  const planar = planarReflection(bed);
  const sediment = waterSediment(bed);
  if (planar && options.horizon) throw fail('Water planar reflection requires a finite surface.');
  const planeSize = planar ? (options.size ?? ([100, 100] as const)) : undefined;
  const reflection = options.screenSpaceReflection;
  const ssr = planar ? new SSR({ ...reflection, enabled: false }) : reflection ? new SSR(reflection) : undefined;
  const stack = ssr ? PostStack.attach(engine, [ssr]) : undefined;
  let water: Water | undefined;
  let reflector: Reflector | undefined;
  try {
    water = Water.attach(engine, {
      size: planeSize ?? options.size,
      height: options.height,
      segments: options.segments,
      waves: options.waves,
      wind: options.wind,
      color: options.color,
      foamDistance: options.foamDistance,
      contactFoam: options.contactFoam,
      refractionEdgeFade: options.refractionEdgeFade,
      whitecaps: options.whitecaps,
      streaks: options.streaks,
      chop: options.chop,
      horizon: options.horizon,
      far: options.far,
      reflection: sky && (() => sky.reflectionTexture),
      depth: stack && (() => stack.depthTexture),
      sceneColor: stack && (() => stack.sceneTexture),
    });
    if (exclusions) WaterExclusions.attach(engine, { surface: water, volumes: exclusions });
    if (sediment) {
      const resources: readonly GPUBindingResource[] = [];
      const detach = addSurfaceEffect(water, {
        key: 'production-sediment',
        vertex: false,
        count: 0,
        shader: (code) => uniformSiltShader(code, sediment),
        prepare: () => resources,
      });
      water.onDispose(detach);
    }
    if (planeSize) {
      // Capture the neighboring rays used by the distorted lookup and its blur footprint. Matching the capture
      // resolution to the wider frustum keeps the original texel density in the visible part of the reflection.
      const overscan = 1.2;
      reflector = Reflector.attach(engine, {
        width: planeSize[0],
        height: planeSize[1],
        captureOnly: true,
        roughness: 1,
        overscan,
        resolution: overscan,
      });
      reflector.node.setPosition([0, options.height ?? 0, 0]);
      reflector.node.setRotation([-Math.PI / 2, 0, 0]);
      WaterReflection.attach(engine, { surface: water, reflector, contactHardening: true, distortion: 0.03 });
      const capture = reflector;
      water.onDispose(() => capture.dispose());
    } else ssr?.add(water);
  } catch (error) {
    water?.dispose();
    reflector?.dispose();
    stack?.dispose();
    throw error;
  }
  let drawn = false;
  const skyOptions = options.horizon ? sky?.options : undefined;
  const fog = skyOptions?.fog;
  if (skyOptions && fog && !fog.depth) {
    const surface = water;
    const joinedFog = { ...fog, depth: () => surface.depthTexture ?? stack?.depthTexture };
    skyOptions.fog = joinedFog;
    surface.onDispose(() => {
      if (skyOptions.fog === joinedFog) skyOptions.fog = fog;
    });
  }
  const removeStart = engineRuntime(engine).frameGraph.add({
    name: `production-water:${nextPass++}`,
    order: -1e6,
    execute: () => {
      drawn = false;
    },
  });
  const removeDraw = surfacePass(water, 0, (context) => {
    drawn = !context.view || context.view.count === 1;
  });
  const check = async (signal?: AbortSignal) => {
    if (!drawn) throw fail('Missing a current single-view production Water draw.');
    drawn = false;
    const bindings = bedBindings;
    const query = await WaveQuery.capture(water, { signal });
    if (!Number.isFinite(query.time)) throw fail('Missing the submitted production Water time.');
    for (const { part, triangle } of faces) {
      const records = bindings?.get(part);
      const record = records?.[0];
      if (
        records?.length !== 1 ||
        !record?.body.enabled ||
        !record.body.colliders.length ||
        !record.body.colliders.every((collider) => collider.isEnabled())
      )
        throw fail('Missing the active solver boundary of a production Water bed face.');
      const offset = 3 * triangle;
      if (offset + 2 >= record.indices.length) throw fail('A production Water witness names a missing bed triangle.');
      const point: Vec3 = [0, 0, 0];
      for (const vertex of record.indices.subarray(offset, offset + 3))
        for (let axis = 0; axis < 3; axis++) point[axis] += record.positions[vertex * 3 + axis]! / 3;
      const wave = query.sample(point[0], point[2]);
      if (!wet(wave, point[1])) throw fail('Authored bed face is outside or above the drawn production Water.');
      const origin: Vec3 = [point[0], wave.height, point[2]];
      const hit = record.physics.raycast(origin, downward, {
        maxDistance: wave.height - point[1] + contactWitnessDistance,
        solid: true,
        excludeSensors: true,
      });
      if (
        hit?.body !== record.body ||
        Math.abs(hit.point[1] - point[1]) > contactWitnessDistance ||
        !contactWitnessFacesSource(hit.normal, downward)
      )
        throw fail('The rigid solver did not reach the authored bed face first from the drawn Water.');
    }
  };
  const attached = checks.get(engine) ?? new Set();
  attached.add(check);
  checks.set(engine, attached);
  water.onDispose(() => {
    removeDraw();
    removeStart();
    // Retain the requirement. Disposing Water midway through a shot must fail its next capture.
    drawn = false;
  });
  return water;
}

function wet(sample: WaveSample | undefined, bed: number): sample is WaveSample {
  return (
    !!sample &&
    Number.isFinite(sample.height) &&
    sample.height > bed &&
    sample.normal.every(Number.isFinite) &&
    sample.normal[1] > 0 &&
    sample.velocity.every(Number.isFinite)
  );
}
