// The library asset rule (FORMAT.md of @margoengine/blender, "Library assets: what an asset may and may not hold"). It
// lives apart from the tag resolver (margo-tags.ts) so `@margoengine/gltf/asset` loads the rule alone: the resolver
// stays the lazy chunk `GLTFAsset.decode` imports only for a file that carries `margo:` tags (scripts/lazy-files.js,
// LAZY_SPLITS).
import type { GLTFDocument } from './asset.js';

type Json = Record<string, unknown>;
const record = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * What a library asset may hold beyond its geometry, materials and levels of detail (FORMAT.md of @margoengine/blender,
 * "Library assets: what an asset may and may not hold"): the `margo:` tags of contact intent, declared joint travel,
 * colliders and physical properties, lamps, and export hints. Every other `margo:` tag fails.
 */
export const ASSET_ALLOWED_TAGS: readonly string[] = Object.freeze([
  'margo:collider',
  'margo:contact',
  'margo:contactTarget',
  'margo:contactTargetModel',
  'margo:contactTargetInstance',
  'margo:contactTargetSurface',
  'margo:contactCount',
  'margo:contactFaces',
  'margo:contactSurface',
  'margo:treads',
  'margo:axle',
  'margo:surface',
  'margo:medium',
  'margo:embedsIn',
  'margo:embedDepth',
  'margo:cloth',
  'margo:joint',
  'margo:jointAxis',
  'margo:jointRange',
  'margo:jointGuide',
  'margo:body',
  'margo:trigger',
  'margo:mass',
  'margo:density',
  'margo:friction',
  'margo:restitution',
  'margo:size',
  'margo:light',
  'margo:color',
  'margo:intensity',
  'margo:range',
  'margo:inner_cone',
  'margo:outer_cone',
  'margo:lod_coverage',
  'margo:lightmapSize',
  'margo:convexPartOf',
  'margo:option',
  'margo:stretch',
  'margo:shift',
  'margo:compartment',
  'margo:permeability',
  'margo:opening',
  'margo:collapse',
  'margo:discharge',
  'margo:damage',
  'margo:fracture',
  'margo:fracturePattern',
  'margo:fractureMaterial',
  'margo:bondStrength',
  'margo:breakLine',
  'margo:crumple',
  'margo:detach',
  'margo:detachFace',
  'margo:swap',
  'margo:hatchCover',
]);
/** The tags a library asset must not hold, each with the finding code it raises (FORMAT.md, as above). */
export const ASSET_FORBIDDEN_TAGS: Readonly<Record<string, AssetRuleCode>> = Object.freeze({
  'margo:contactPoints': 'asset-contact-points',
  'margo:embed': 'asset-seating-nudge',
  'margo:ccd': 'asset-solver-tuning',
  'margo:ccdEveryStep': 'asset-solver-tuning',
  'margo:linearVelocity': 'asset-per-film-value',
  'margo:angularVelocity': 'asset-per-film-value',
  'margo:script': 'asset-per-film-value',
  'margo:camera': 'asset-per-film-value',
  'margo:yfov': 'asset-per-film-value',
  'margo:ymag': 'asset-per-film-value',
  'margo:aspect': 'asset-per-film-value',
  'margo:znear': 'asset-per-film-value',
  'margo:zfar': 'asset-per-film-value',
  'margo:active': 'asset-per-film-value',
});
/** Why a library asset fails {@link assetRuleFindings}. */
export type AssetRuleCode =
  | 'asset-unknown-tag'
  | 'asset-contact-points'
  | 'asset-seating-nudge'
  | 'asset-solver-tuning'
  | 'asset-per-film-value'
  | 'asset-keyframed-motion'
  | 'asset-sim-bake'
  | 'asset-lod-receiver';
/** One thing a library asset holds that it must not. */
export interface AssetRuleFinding {
  readonly code: AssetRuleCode;
  /** The node (or `scene`) holding it. */
  readonly node: string;
  /** The tag, or the animated path (`translation`, `weights`). */
  readonly what: string;
  readonly message: string;
}
const ruleAllowed = new Set(ASSET_ALLOWED_TAGS);
const ruleReason: Record<AssetRuleCode, string> = {
  'asset-unknown-tag': 'is not in the asset vocabulary; remove it or add it to the format with its engine reader',
  'asset-contact-points': 'bakes contact points; declare contact intent and the engine derives the points',
  'asset-seating-nudge': 'nudges the seating; the engine seats every part along gravity with one embed band',
  'asset-solver-tuning': 'tunes the solver; solver settings belong to the scene, not the asset',
  'asset-per-film-value': "is one film's value (a shot, a start state or a script); the film's data sets it",
  'asset-keyframed-motion':
    'moves a part by keyframes; declare a joint and the engine drives it from the vehicle state',
  'asset-sim-bake': 'is a baked simulation; the engine simulates it',
  'asset-lod-receiver':
    'is a receiver drawn at one level of detail only, named from outside that level: whenever the two parts draw different levels it is not drawn; name its levels <name>_lod0, <name>_lod1, ... and target <name>',
};

/**
 * The library asset rule (FORMAT.md of @margoengine/blender, "Library assets"): everything `document` holds that a
 * library asset must not, as coded findings, empty when it passes. It reads the tags as exported (flat `margo:`
 * extras) or as `resolveMargoTags` (`@margoengine/gltf/model`) left them, so it checks a file before load and a loaded model's `asset.doc`
 * alike. Forbidden: a `margo:` tag outside {@link ASSET_ALLOWED_TAGS}, baked contact points, seating nudges, solver
 * tuning, one film's values (shots, start velocities, scripts), keyframes moving a part (translation, rotation or
 * scale of any node but a skin's joints: a rigid-body bake included) and morph weights animated on a mesh without a
 * skin (a cloth or fluid bake), and a contact receiver inside one level of a level-of-detail group (`<base>_lod0`,
 * `<base>_lod1`, ...) named from outside that level, which is not drawn whenever the two draw different levels
 * (`asset-lod-receiver`; target the receiver's own levels by their `<name>` instead). A character's skeletal and facial
 * clips pass.
 *
 * @example
 * const doc = { nodes: [{ name: 'Door', extras: { 'margo:contactPoints': [0, 0, 0, 0, -1, 0] } }] };
 * console.log(assetRuleFindings(doc).map((f) => f.code)); // ['asset-contact-points']
 */
export function assetRuleFindings(document: GLTFDocument): AssetRuleFinding[] {
  const doc = document as GLTFDocument & Json,
    nodes = (Array.isArray(doc.nodes) ? doc.nodes : []) as Json[],
    findings: AssetRuleFinding[] = [];
  const add = (code: AssetRuleCode, node: string, what: string) =>
    findings.push({ code, node, what, message: `${node}: '${what}' ${ruleReason[code]}` });
  const tags = (holder: Json, node: string, scene = false) => {
    const extras = record(holder.extras) ? holder.extras : {};
    const margo = record(extras.margo) ? extras.margo : {};
    const rows = record(margo.contact) && Array.isArray(margo.contact.instances) ? margo.contact.instances : [];
    const sets = [
      extras,
      record(margo.properties) ? margo.properties : {},
      ...rows.map((r) => (record(r) && record(r.properties) ? r.properties : {})),
    ];
    const seen = new Set<string>();
    for (const set of sets)
      for (const key of Object.keys(set)) {
        if (!key.startsWith('margo:') || seen.has(key)) continue;
        seen.add(key);
        const forbidden = ASSET_FORBIDDEN_TAGS[key];
        if (forbidden) add(forbidden, node, key);
        else if (scene ? key !== 'margo:contactModel' && key !== 'margo:variants' : !ruleAllowed.has(key)) add('asset-unknown-tag', node, key);
      }
    if (!seen.has('margo:contactPoints') && record(margo.contact) && margo.contact.samples !== undefined)
      add('asset-contact-points', node, 'margo:contactPoints');
  };
  tags(doc, 'scene', true);
  for (const [i, scene] of ((Array.isArray(doc.scenes) ? doc.scenes : []) as Json[]).entries())
    tags(scene, typeof scene.name === 'string' ? `scene '${scene.name}'` : `scene ${i}`, true);
  const nameOf = (i: number) => (typeof nodes[i]?.name === 'string' ? (nodes[i].name as string) : `node ${i}`);
  const skinJoints = new Set<number>();
  for (const skin of (Array.isArray(doc.skins) ? doc.skins : []) as Json[])
    for (const j of Array.isArray(skin.joints) ? skin.joints : []) if (typeof j === 'number') skinJoints.add(j);
  for (const [i, node] of nodes.entries()) {
    tags(node, nameOf(i));
    if (typeof node.camera === 'number') add('asset-per-film-value', nameOf(i), 'camera');
  }
  // A receiver inside one member of a level-of-detail group (`<base>_lod0`, `<base>_lod1`, ...: lodSwitch draws one at
  // a time), named by a contact from outside that member (a wire of one track part on a mast of the next): unresolved
  // whenever the two draw different levels (FORMAT.md, Receivers across levels). A target naming the group, `{ name }`,
  // follows the drawn level and passes.
  const parentOf = new Map<number, number>(),
    byName = new Map<string, number>(),
    levels = new Map<string, Set<number>>();
  for (const [i, node] of nodes.entries()) {
    for (const c of Array.isArray(node.children) ? node.children : []) if (typeof c === 'number') parentOf.set(c, i);
    if (typeof node.name !== 'string') continue;
    byName.set(node.name, byName.has(node.name) ? -1 : i);
    const lod = /^(.+)_lod(\d+)$/.exec(node.name);
    if (lod) (levels.get(lod[1]) ?? levels.set(lod[1], new Set()).get(lod[1])!).add(Number(lod[2]));
  }
  const member = (i: number) => {
    const lod = typeof nodes[i]?.name === 'string' ? /^(.+)_lod(\d+)$/.exec(nodes[i].name as string) : null;
    return !!lod && levels.get(lod[1])!.has(0) && levels.get(lod[1])!.has(1);
  };
  const within = (i: number, ancestor: number) => {
    for (let at: number | undefined = i; at !== undefined; at = parentOf.get(at)) if (at === ancestor) return true;
    return false;
  };
  const receivers = (value: unknown, into: unknown[]) => {
    if (Array.isArray(value)) for (const v of value) receivers(v, into);
    else if (record(value)) {
      if (value.model !== undefined) return into;
      if (value.node !== undefined) into.push(value.node);
      else for (const v of Object.values(value)) receivers(v, into);
    }
    return into;
  };
  for (const [i, node] of nodes.entries()) {
    const extras = record(node.extras) ? node.extras : {},
      margo = record(extras.margo) ? extras.margo : {};
    const flat = extras['margo:contactTarget'],
      models = extras['margo:contactTargetModel'];
    const named = (Array.isArray(flat) ? flat : [flat]).filter(
      (n, k) => (Array.isArray(models) ? models[k] : models) === undefined,
    );
    const seen = new Set<number>();
    for (const ref of [...named, ...receivers(margo.contact, [])]) {
      const t = typeof ref === 'number' ? ref : typeof ref === 'string' ? (byName.get(ref) ?? -1) : -1;
      if (t < 0 || seen.has(t)) continue;
      seen.add(t);
      for (let at: number | undefined = t; at !== undefined; at = parentOf.get(at))
        if (member(at)) {
          if (!within(i, at)) add('asset-lod-receiver', nameOf(i), nameOf(t));
          break;
        }
    }
  }
  const reported = new Set<string>();
  for (const animation of (Array.isArray(doc.animations) ? doc.animations : []) as Json[])
    for (const channel of (Array.isArray(animation.channels) ? animation.channels : []) as Json[]) {
      const target = record(channel.target) ? channel.target : {};
      const i = target.node, path = String(target.path);
      // A channel with no node (KHR_animation_pointer drives any property by a JSON pointer: a transform, a light, a
      // material) is keyframed motion the node check cannot see; it fails closed rather than passing unread.
      if (typeof i !== 'number') {
        const ext = record(target.extensions) && record(target.extensions.KHR_animation_pointer) ? target.extensions.KHR_animation_pointer : {},
          pointer = typeof ext.pointer === 'string' ? ext.pointer : path,
          key = `pointer ${pointer}`;
        if (!reported.has(key)) reported.add(key), add('asset-keyframed-motion', 'scene', pointer);
        continue;
      }
      const code: AssetRuleCode | undefined =
        path === 'weights'
          ? typeof nodes[i]?.skin === 'number'
            ? undefined
            : 'asset-sim-bake'
          : skinJoints.has(i)
            ? undefined
            : 'asset-keyframed-motion';
      const key = `${code} ${i} ${path}`;
      if (code && !reported.has(key)) reported.add(key), add(code, nameOf(i), path);
    }
  return findings;
}
