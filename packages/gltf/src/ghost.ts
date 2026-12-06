// Ghosted views of loaded models: parts of a glTF PBR model fade, at run time, from their own opaque look to a
// see-through shell, so the parts inside read at full shading (a locomotive's body ghosted over its machine room).
//
// The look follows the illustration literature. Transparency in technical illustrations keeps a surface opaque near
// its outline and clear in its middle (Diepstraten, Weiskopf and Ertl, "Transparency in Interactive Technical
// Illustrations", Computer Graphics Forum 21(3), 2002, after Hodges' rules in "The Guild Handbook of Scientific
// Illustration"); silhouettes sit where the view and normal turn perpendicular (Kruger, Schneider and Westermann,
// "ClearView", IEEE TVCG 12(5), 2006), so the shell's opacity runs from `opacity` face on to `edge` at the silhouette
// along (1 - |n.v|)^power, the shape of Schlick's Fresnel term ("An Inexpensive BRDF Model for Physically-based
// Rendering", Computer Graphics Forum 13(3), 1994). The context is kept, faded and desaturated, rather than cut away
// (Feiner and Seligmann, "Cutaways and ghosting", The Visual Computer 8(5-6), 1992; Viola, Kanitsar and Groller,
// "Importance-Driven Feature Enhancement in Volume Visualization", IEEE TVCG 11(4), 2005; Bruckner, Grimm, Kanitsar and
// Groller, "Illustrative Context-Preserving Exploration of Volume Data", IEEE TVCG 12(6), 2006). The outline is also
// drawn as light, `rim`, by the same silhouette weight, so it does not depend on the paint: technical illustration
// draws edges in a tone of their own whatever the surface's shade (Gooch, Gooch, Shirley and Cohen, "A Non-Photorealistic
// Lighting Model for Automatic Technical Illustration", SIGGRAPH 1998). Every material kind becomes one plain blended
// surface, transmission and volume included. The shell's shadow stops the share of light its face-on opacity does:
// smoothly, as fractional visibility (Lokovic and Veach, "Deep Shadow Maps", SIGGRAPH 2000; coverage passes the rest
// unfiltered, Enderton, Sintorn, Shirley and Luebke, "Stochastic Transparency", I3D 2010) in a coloured shadow map's tint
// pass, and as hashed coverage in a plain depth map (Wyman and McGuire, "Hashed Alpha Testing", I3D 2017).
import { hashedDepth } from '../../shared/alpha-hash.js';
import type { Mesh } from '@margoengine/core';
import type { MaterialExtension, MaterialSide, PBRMaterial, PBRModel, PBRPrimitive } from './model.js';

/** How the shell looks at full fade. Every number is from 0 to 1 except `power`. */
export interface GhostLook {
  /** Opacity where the surface faces the camera. Default 0: the shell fades out. */
  opacity?: number;
  /** Opacity at the silhouette, where the surface turns edge on. Default `opacity` (a plain fade). */
  edge?: number;
  /** How fast opacity runs from `opacity` to `edge` toward the silhouette, (1 - |n.v|)^power. Above 0; default 3. */
  power?: number;
  /** Colour saturation of the shell: 1 keeps the surface colours, 0 greys them. Default 1. */
  saturation?: number;
  /** Linear RGB the shell is tinted toward. Default [1, 1, 1]. */
  color?: readonly number[];
  /** How far the shell's colour moves to `color`. Default 0. */
  tint?: number;
  /**
   * Light the silhouette gives off in `color`, linear and 0 or more, weighted by (1 - |n.v|)^power: a rim that does not
   * depend on the paint, so a near-black shell still shows its outline. Default 0.
   */
  rim?: number;
}
/** `ghost()` options: the look, how far it is applied, and the shell's faces. */
export interface GhostOptions extends GhostLook {
  /** 0 draws the parts exactly as loaded (the override is removed), 1 the full ghost; animate it. Default 1. */
  fade?: number;
  /** Faces the shell draws, in place of its materials' own ('front' hides the shell's far wall). Default their own. */
  side?: MaterialSide;
}
/** A technical-cutaway x-ray: a nearly clear, cool-tinted grey shell with bright silhouettes. Spread it into options. */
export const XRAY: Readonly<Required<GhostLook>> = Object.freeze({
  opacity: 0.06,
  edge: 0.7,
  power: 2.5,
  saturation: 0.15,
  color: Object.freeze([0.45, 0.75, 1]),
  tint: 0.4,
  rim: 0.6,
});

/** Which primitives a ghost takes: these nodes' or these materials' primitives, or those a test picks. */
export type GhostTargets = Iterable<Mesh | PBRMaterial> | ((primitive: PBRPrimitive) => boolean);

const unit = (name: string, value: unknown): number => {
  if (typeof value !== 'number' || !(value >= 0 && value <= 1))
    throw new RangeError(`ghost ${name} must be a number from 0 to 1; pass for example 0.5`);
  return value;
};
// The shell's surface edit, after the surface is read; `k` is its first factor (the material's own come first).
const shellCode = (
  k: number,
) => `{let margoGa=materialFactors[${k}];let margoGb=materialFactors[${k + 1}];let margoGc=materialFactors[${k + 2}];
if(margoGc.y>0.0){if(s.base.a<margoGc.y){discard;}s.base.a=1.0;}
let margoGv=pow(1.0-clamp(abs(dot(s.n,normalize(f.eye.xyz-i.position))),0.0,1.0),margoGa.w);
let margoGs=mix(vec3f(dot(s.base.rgb,vec3f(0.2126,0.7152,0.0722))),s.base.rgb,margoGc.x);
s.base=vec4f(mix(s.base.rgb,mix(margoGs,margoGb.xyz,margoGb.w),margoGa.x),s.base.a*mix(1.0,mix(margoGa.y,margoGa.z,margoGv),margoGa.x));
s.emissive+=margoGb.xyz*(margoGc.z*margoGv*margoGa.x);}
`;

/**
 * A run-time ghost over parts of a loaded model. While `fade` is above 0 each part draws a copy of its material that
 * blends (glTF BLEND) with the edit above; the model's own materials are never written, and `fade = 0` or `dispose()`
 * puts them back, so the parts draw exactly as before.
 */
export class Ghost {
  /** The primitives the ghost takes. */
  readonly primitives: readonly PBRPrimitive[];
  private readonly model: PBRModel;
  private look: Required<GhostLook> & { fade: number; side?: MaterialSide } = {
    opacity: 0,
    edge: 0,
    power: 3,
    saturation: 1,
    color: [1, 1, 1],
    tint: 0,
    rim: 0,
    fade: 1,
  };
  private edgeSet = false;
  /** While applied: each primitive's own material and extension, its shell material, and every shell factor block. */
  private applied?: {
    own: Map<PBRPrimitive, { material: PBRMaterial; extension?: MaterialExtension; had: boolean }>;
    shells: Map<PBRMaterial, PBRMaterial>;
    blocks: { factors: Float32Array; k: number }[];
  };

  constructor(model: PBRModel, targets: GhostTargets, options: GhostOptions = {}) {
    if (model?.disposed !== false) throw new TypeError('ghost needs a loaded, undisposed glTF PBR model');
    let test: (p: PBRPrimitive) => boolean;
    if (typeof targets === 'function') test = targets;
    else {
      const set = new Set<unknown>(targets);
      test = (p) => set.has(p.node) || set.has(p.material);
    }
    this.model = model;
    this.primitives = model.primitives.filter((p) => !p.topology && test(p));
    this.set(options);
  }

  /** How far the ghost is applied, 0 (the model's own look) to 1. */
  get fade(): number {
    return this.look.fade;
  }
  set fade(value: number) {
    this.set({ fade: value });
  }

  /** Changes any of the options; the shell follows on the next frame. Returns the ghost. */
  set(options: GhostOptions): this {
    const next = { ...this.look };
    for (const key of ['opacity', 'edge', 'saturation', 'tint', 'fade'] as const)
      if (options[key] !== undefined) next[key] = unit(key, options[key]);
    if (options.power !== undefined) {
      if (typeof options.power !== 'number' || !(options.power > 0) || !Number.isFinite(options.power))
        throw new RangeError('ghost power must be a finite number above 0; pass for example 3');
      next.power = options.power;
    }
    if (options.rim !== undefined) {
      if (typeof options.rim !== 'number' || !(options.rim >= 0) || !Number.isFinite(options.rim))
        throw new RangeError('ghost rim must be a finite number of 0 or more; pass for example 0.6');
      next.rim = options.rim;
    }
    if (options.color !== undefined) {
      const c = options.color;
      if (!c || c.length !== 3 || [...c].some((v) => typeof v !== 'number' || !(v >= 0) || !Number.isFinite(v)))
        throw new RangeError('ghost color must be three finite linear RGB numbers of 0 or more, such as [0.5, 0.8, 1]');
      next.color = [c[0], c[1], c[2]];
    }
    if (options.side !== undefined) {
      if (!['front', 'back', 'double'].includes(options.side))
        throw new RangeError("ghost side must be 'front', 'back' or 'double'");
      next.side = options.side;
    }
    if (options.edge !== undefined) this.edgeSet = true;
    if (!this.edgeSet) next.edge = next.opacity;
    const sideChanged = next.side !== this.look.side;
    this.look = next;
    if (next.fade === 0) this.remove();
    else {
      if (sideChanged) this.remove();
      this.apply();
    }
    return this;
  }

  /** Puts every part back on its own material and extension, as loaded. The ghost can be applied again with `set`. */
  dispose(): void {
    this.remove();
    this.look.fade = 0;
  }
  [Symbol.dispose](): void {
    this.dispose();
  }

  private apply(): void {
    const { look, model } = this;
    if (!this.applied) {
      const own: NonNullable<Ghost['applied']>['own'] = new Map(),
        shells = new Map<PBRMaterial, PBRMaterial>(),
        blocks: { factors: Float32Array; k: number }[] = [];
      // The material's (or the primitive's) own extension keeps its factors first; the shell's three follow.
      const compose = (extension: MaterialExtension | undefined, cutoff: number): MaterialExtension => {
        const k = (extension?.factors?.length ?? 0) / 4,
          factors = new Float32Array(4 * k + 12);
        if (extension?.factors) factors.set(extension.factors);
        factors[4 * k + 9] = cutoff;
        blocks.push({ factors, k });
        return { ...extension, factors, wgsl: (extension?.wgsl ?? '') + shellCode(k) };
      };
      const changes: { primitive: PBRPrimitive; material: PBRMaterial }[] = [];
      for (const p of this.primitives) {
        const m = p.material;
        let shell = shells.get(m);
        if (!shell) {
          // MASK keeps its cut-out in the shell's edit; the shell itself blends.
          const cutoff = m.settings[0] === 1 ? Math.max(m.settings[1], 1e-6) : 0;
          shell = { ...m, settings: [...m.settings], extension: compose(m.extension, cutoff) };
          shell.settings[0] = 2;
          // Every loaded kind becomes one plain blended surface. Transmission (KHR_materials_transmission, with its
          // volume and dispersion) would show what is behind through its own pass, whatever the shell's opacity; a
          // render state's blend or depth write would override the shell's. Clearcoat, sheen, specular and the rest
          // keep shading the shell.
          if (m.physical) (shell.physical = [...m.physical])[3] = 0;
          delete shell.tint;
          delete shell.attenuation;
          delete shell.opticalDepth;
          delete shell.volume;
          if (shell.dispersion) shell.dispersion = 0;
          if (m.renderState) {
            const { blend: _blend, depthWrite: _depthWrite, ...state } = m.renderState;
            if (Object.values(state).some((v) => v !== undefined)) shell.renderState = state;
            else delete shell.renderState;
          }
          if (look.side) shell.side = look.side;
          shells.set(m, shell);
        }
        own.set(p, { material: m, extension: p.extension, had: 'extension' in p });
        if (p.extension) p.extension = compose(p.extension, m.settings[0] === 1 ? Math.max(m.settings[1], 1e-6) : 0);
        changes.push({ primitive: p, material: shell });
      }
      model.setPrimitiveMaterials(changes);
      this.applied = { own, shells, blocks };
    }
    const { shells, blocks } = this.applied;
    for (const { factors, k } of blocks) {
      factors.set([look.fade, look.opacity, look.edge, look.power, ...look.color, look.tint, look.saturation], 4 * k);
      factors[4 * k + 10] = look.rim;
    }
    // The shadow stops the share of light the face-on shell does: smoothly through a coloured shadow map's tint pass
    // (gltf/pbr tintPrimitives), else hashed in the depth map.
    const share = 1 - look.fade * (1 - look.opacity);
    for (const shell of shells.values()) {
      shell.castShare = share;
      if (share > 0) shell.castHashed = hashedDepth as (code: string) => string;
      else delete shell.castHashed;
    }
  }

  private remove(): void {
    const applied = this.applied;
    this.applied = undefined;
    if (!applied || this.model.disposed) return;
    const changes: { primitive: PBRPrimitive; material: PBRMaterial }[] = [];
    for (const [p, { material, extension, had }] of applied.own) {
      // A part another owner gave a new material since (a variant, a LOD level) keeps it.
      if (applied.shells.get(material) === p.material) changes.push({ primitive: p, material });
      if (had) p.extension = extension;
      else delete p.extension;
    }
    if (changes.length) this.model.setPrimitiveMaterials(changes);
  }
}

/**
 * Ghosts parts of a loaded glTF PBR model: the primitives of the given nodes or materials, or those `targets` picks.
 * Animate `ghost.fade` (or `set({opacity, edge, ...})`) each frame; `fade = 0` and `dispose()` restore the parts
 * exactly. Pass `XRAY` for a cutaway x-ray. Add the model to `@margoengine/oit` so overlapping shells blend in any order.
 * @example
 * const body = ghost(train, train.nodes.filter((n) => /^Loco_Body/.test(n.name)), { ...XRAY, fade: 0 });
 * body.fade = Math.min(1, t / 2); // two seconds from paint to x-ray
 */
export function ghost(model: PBRModel, targets: GhostTargets, options: GhostOptions = {}): Ghost {
  return new Ghost(model, targets, options);
}
