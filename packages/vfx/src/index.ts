import type { EngineKernel } from '@margoengine/core';
import { engineRuntime } from '@margoengine/core/extension';
import { VFX as VFXBase, type VFXOptions } from './base.js';
import { obstacles } from './obstacles.js';
import { wrap } from './wrap.js';
import { sort } from './sort.js';
import { textureFeature } from './texture.js';
import { curves } from './curves.js';
import { shapes as emitter } from './shapes.js';
export type { VFXShape } from './shapes.js';
import { soft } from './soft.js';
import { ribbons } from './ribbons.js';
import { mesh } from './mesh.js';
import { events } from './events.js';
import { lit } from './lit.js';
import { depthCollide } from './depth-collide.js';
import { stretch } from './stretch.js';
import { fields } from './fields.js';
import { skinned } from './skinned.js';
import { flipbook } from './flipbook.js';
import { shadows } from './shadows.js';
import { nodes } from './nodes.js';
import { space } from './space.js';
import { overLife } from './over-life.js';
import { detail } from './detail.js';
import { schedule } from './schedule.js';
export type { VFXSchedule, VFXScheduledBurst } from './schedule.js';
export type { VFXOverLife } from './over-life.js';
export type { VFXSpace } from './space.js';
export type { BurstSpawn } from './base.js';
export { VFX_TICK_RATE } from './base.js';
export type {
  VFXOptions,
  VFXWind,
  VFXObstacle,
  VFXTexture,
  VFXCurves,
  VFXEmitter,
  ParticleAtlas,
  VFXFeatures,
  FogLike,
  VFXRibbons,
  VFXMeshParticles,
  VFXEvents,
  VFXLit,
  VFXLightSource,
  VFXLamps,
  VFXDepthCollide,
  VFXStretch,
  VFXFields,
  VFXAttractor,
  VFXVectorField,
  VFXSkinned,
  VFXSkinnedPrimitive,
  VFXFlipbook,
  VFXShadows,
  VFXParticleLight,
  VFXNodes,
  VFXNode,
  VFXNodeSample,
} from './base.js';
const features = {
  obstacles,
  wrap,
  sort,
  texture: textureFeature,
  curves,
  emitter,
  soft,
  ribbons,
  mesh,
  events,
  lit,
  depthCollide,
  stretch,
  fields,
  skinned,
  flipbook,
  shadows,
  nodes,
  space,
  overLife,
  schedule,
  detail,
};
/**
 * GPU particles with every optional feature (obstacles, wrap, sort, texture, curves, emitter, soft, ribbons, mesh, events, lit, depthCollide, stretch, fields, skinned, flipbook, shadows, nodes, space, overLife, schedule, detail). Effects that use none of them load
 * less with `VFX` from `@margoengine/vfx/base`, adding only the feature entries they use.
 */
export class VFX extends VFXBase {
  constructor(options: VFXOptions = {}) {
    super(options, features);
  }
  static override attach(instance: EngineKernel, options: VFXOptions = {}): VFX {
    const effect = new VFX(options);
    engineRuntime(instance).use(effect);
    return effect;
  }
}
