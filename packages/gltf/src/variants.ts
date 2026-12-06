// Families and variants as data: one base asset declares what may change (FORMAT.md, Variants), and a selection, given
// as data (a library manifest's named variant, a schedule, a scene file), configures it. Never film code.
//
// The model is the configurable product of knowledge-based configuration: a fixed set of components, option slots with a
// finite choice each, numeric parameters within declared bounds, and named complete configurations (presets) for the
// products that were actually built. Felfernig, Hotz, Bagley and Tiihonen, "Knowledge-Based Configuration: From Research
// to Business Cases", Morgan Kaufmann, 2014 (ISBN 978-0-12-415817-7), chapter 6 on configuration knowledge; the option slots
// are the alternative and optional features of a feature model, Kang, Cohen, Hess, Novak and Peterson, "Feature-Oriented
// Domain Analysis (FODA) Feasibility Study", CMU/SEI-90-TR-21, 1990 (https://sei.cmu.edu/library/feature-oriented-domain-analysis-foda-feasibility-study).
// Selection mirrors the variant sets of OpenUSD (OpenUSD glossary, VariantSet: https://openusd.org/release/glossary.html): each
// slot has exactly one selected choice, the parts of the other choices take no part in the scene (here: hidden, so they
// are neither drawn nor bound as collision surfaces), and an unselected slot takes its default. Material variants stay
// KHR_materials_variants (`model.selectVariant`).
//
// A parameter lengthens the sections an asset marks as stretchable and moves the parts beyond them, the way a resizing
// keeps rigid details rigid and lets plain spans take up the change: Kraevoy, Sheffer, Shamir and Cohen-Or,
// "Non-homogeneous resizing of complex models", ACM Transactions on Graphics 27(5), 2008
// (https://doi.org/10.1145/1409060.1409064). Here the split is declared, not solved: a stretched node scales along one
// local axis by the share of the added length it takes, a shifted node moves along its parent's axis by a fraction of it.
// Every pose is a function of the selection alone, from the file's rest pose.
import type { Mesh } from '@margoengine/core';

type Json = Record<string, unknown>;
const record = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The scene-level declaration, the default scene's (or the document's) `extras['margo:variants']`. */
export interface VariantDeclaration {
  /** Option slots: each a list of its choices, the first the default (`{ chimney: ['straight', 'diamond'] }`). */
  readonly options?: Readonly<Record<string, readonly string[]>>;
  /**
   * Length parameters, metres added to the asset along `axis` (0, 1 or 2: X, Y or Z), from `min` to `max` (`min` may be
   * below 0: shorter than modelled), `default` 0 held inside the range.
   */
  readonly parameters?: Readonly<Record<string, { readonly axis: 0 | 1 | 2; readonly min: number; readonly max: number; readonly default?: number }>>;
  /** Named complete or partial selections: the vehicles that were built (`{ 'No. 4014 (1941)': { chimney: 'straight' } }`). */
  readonly presets?: Readonly<Record<string, VariantSelection>>;
}
/** A selection: a choice for some option slots and a value for some parameters; the rest take their defaults. */
export type VariantSelection = Readonly<Record<string, string | number>>;
/** The whole configuration {@link AssetVariants} applies: every slot's choice and every parameter's value. */
export interface VariantConfiguration {
  readonly options: Readonly<Record<string, string>>;
  readonly parameters: Readonly<Record<string, number>>;
}
/** A model {@link AssetVariants} reads: its node handles and its glTF JSON (as `loadGLTF` gives both). */
export interface VariantModel {
  readonly nodes: readonly Mesh[];
  readonly asset?: { readonly doc?: unknown };
}

interface Part {
  readonly name: string;
  /** slot -> the choices it is shown for (any of them); every slot listed must match. */
  readonly when: ReadonlyMap<string, ReadonlySet<string>>;
  readonly stretch?: { readonly parameter: string; readonly share: number; readonly extent: number };
  readonly shift?: { readonly parameter: string; readonly fraction: number };
  readonly translation: readonly [number, number, number];
  readonly scale: readonly [number, number, number];
}

const tag = (node: Json, key: string): unknown => {
  const extras = record(node.extras) ? node.extras : {};
  if (key in extras) return extras[key];
  const margo = record(extras.margo) ? extras.margo : {};
  return record(margo.properties) ? margo.properties[key] : undefined;
};

/**
 * One loaded asset's declared variants, applied by selection: `select(selection or preset name)` shows the parts of each
 * slot's chosen option and hides the others, scales every stretched section and moves every shifted part for the
 * parameters' values, from the file's rest pose each time, and returns the whole configuration.
 *
 * Node tags (FORMAT.md, Variants): `margo:option` `"slot=choice"` or a list of them (shown when, for each slot it names,
 * one of its choices for that slot is selected); `margo:stretch` `"parameter"` or `["parameter", share]` (its extent
 * along the parameter's axis, its own local axis, grows by share x value; share defaults to 1); `margo:shift`
 * `["parameter", fraction]` (its rest translation moves fraction x value along the parent's axis). A part with levels of
 * detail is tagged on the group's parent, never on a `_lodN` member. A declared joint is never stretched or shifted
 * itself; tag its parent group, which carries it.
 * @example
 * const coach = await loadGLTF(engine, '/variant-coach.gltf');
 * const variants = new AssetVariants([coach]);
 * variants.select('Series B (1931)'); // a preset the asset declares
 * variants.select({ roof: 'clerestory', length: 1.5 });
 */
export class AssetVariants {
  private readonly declared: Required<VariantDeclaration>;
  private readonly parts: Part[] = [];
  private readonly handles = new Map<string, Mesh[]>();
  private current: VariantConfiguration;
  /** @throws TypeError naming the node or declaration for a tag or declaration it cannot read. */
  constructor(models: readonly VariantModel[]) {
    if (!Array.isArray(models) || !models.length) throw new TypeError('AssetVariants needs loaded models, as loadGLTF returns them');
    let declaration: unknown;
    for (const model of models) {
      if (!model || !Array.isArray(model.nodes))
        throw new TypeError('AssetVariants needs loaded models, each with its nodes; pass what loadGLTF returned');
      for (const node of model.nodes) {
        const name = (node as { name?: string }).name;
        if (name) (this.handles.get(name) ?? this.handles.set(name, []).get(name)!).push(node);
      }
      const doc = record(model.asset?.doc) ? model.asset!.doc as Json : {};
      const scenes = Array.isArray(doc.scenes) ? doc.scenes : [];
      const scene = scenes[typeof doc.scene === 'number' ? doc.scene : 0];
      const here = (record(scene) && record(scene.extras) ? scene.extras['margo:variants'] : undefined) ??
        (record(doc.extras) ? doc.extras['margo:variants'] : undefined);
      if (here !== undefined) {
        if (declaration !== undefined) throw new TypeError('AssetVariants: one variant declaration per asset; two models declare one');
        declaration = here;
      }
    }
    this.declared = readDeclaration(declaration);
    for (const model of models) this.bind(model);
    this.current = this.resolve({});
  }

  private bind(model: VariantModel): void {
    const doc = record(model.asset?.doc) ? model.asset!.doc as Json : {};
    const nodes = Array.isArray(doc.nodes) ? (doc.nodes as Json[]) : [];
    const { options, parameters } = this.declared;
    for (const node of nodes) {
      const name = typeof node.name === 'string' ? node.name : '';
      const option = tag(node, 'margo:option'), stretch = tag(node, 'margo:stretch'), shift = tag(node, 'margo:shift');
      if (option === undefined && stretch === undefined && shift === undefined) continue;
      const bad = (key: string, want: string): never => {
        throw new TypeError(`Object '${name || 'a node'}': '${key}' must be ${want}; fix the custom property in Blender and re-export`);
      };
      if (!name) bad('margo:option', 'on a named object');
      if (/_lod\d+$/.test(name)) bad('margo:option', "on the level-of-detail group's parent, not on a _lodN member");
      if (this.parts.some((p) => p.name === name)) bad('margo:option', 'on one object of that name');
      const when = new Map<string, Set<string>>();
      if (option !== undefined)
        for (const entry of Array.isArray(option) ? option : [option]) {
          const [slot, choice, extra] = typeof entry === 'string' ? entry.split('=') : [];
          if (!slot || !choice || extra !== undefined || !options[slot]?.includes(choice))
            bad('margo:option', `"slot=choice" with a slot and choice the asset declares in margo:variants options (got ${JSON.stringify(entry)})`);
          (when.get(slot!) ?? when.set(slot!, new Set()).get(slot!)!).add(choice!);
        }
      const travel = record(node.extras) && record((node.extras as Json).margo) && record(((node.extras as Json).margo as Json).contact)
        ? (((node.extras as Json).margo as Json).contact as Json).travel : undefined;
      if ((stretch !== undefined || shift !== undefined) && (tag(node, 'margo:joint') !== undefined || travel !== undefined))
        bad('margo:stretch', "on a part that is not a declared joint (tag the joint's parent group, which carries it)");
      if ((stretch !== undefined || shift !== undefined) && node.matrix !== undefined)
        bad('margo:stretch', 'on an object posed by translation, rotation and scale, not a matrix');
      let stretched: Part['stretch'];
      if (stretch !== undefined) {
        const [parameter, share = 1] = Array.isArray(stretch) ? stretch : [stretch];
        const p = typeof parameter === 'string' ? parameters[parameter] : undefined;
        if (!p || typeof share !== 'number' || !(share > 0 && share <= 1))
          bad('margo:stretch', '"parameter" or ["parameter", share], a declared parameter and a share above 0 up to 1');
        const extent = meshExtent(doc, node, p!.axis);
        if (!(extent > 0)) bad('margo:stretch', 'on a mesh object with extent along the parameter\'s axis');
        const rest = (Array.isArray(node.scale) ? node.scale[p!.axis] : 1) as number;
        if (!(rest * extent + (share as number) * p!.min > 0))
          bad('margo:stretch', `on a section longer than its share of the parameter's least value (${p!.min} m) takes away`);
        stretched = { parameter: parameter as string, share: share as number, extent };
      }
      let shifted: Part['shift'];
      if (shift !== undefined) {
        const [parameter, fraction] = Array.isArray(shift) ? shift : [];
        if (typeof parameter !== 'string' || !parameters[parameter] || typeof fraction !== 'number' || !Number.isFinite(fraction))
          bad('margo:shift', '["parameter", fraction], a declared parameter and a finite fraction of its added length');
        shifted = { parameter: parameter as string, fraction: fraction as number };
      }
      const t = Array.isArray(node.translation) ? node.translation : [0, 0, 0];
      const s = Array.isArray(node.scale) ? node.scale : [1, 1, 1];
      this.parts.push({
        name, when, ...(stretched ? { stretch: stretched } : {}), ...(shifted ? { shift: shifted } : {}),
        translation: [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0], scale: [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1],
      });
    }
  }

  /** The declared option slots and their choices, the first of each its default. */
  options(): Record<string, string[]> {
    return Object.fromEntries(Object.entries(this.declared.options).map(([k, v]) => [k, [...v]]));
  }
  /** The declared parameters: axis, range and default. */
  parameters(): Record<string, { axis: 0 | 1 | 2; min: number; max: number; default: number }> {
    return Object.fromEntries(Object.entries(this.declared.parameters).map(([k, p]) => [k, { axis: p.axis, min: p.min, max: p.max, default: p.default ?? 0 }]));
  }
  /** The declared presets by name. */
  presets(): Record<string, Record<string, string | number>> {
    return Object.fromEntries(Object.entries(this.declared.presets).map(([k, v]) => [k, { ...v }]));
  }
  /** The parts the asset tags, by name: the slots they belong to and whether they stretch or shift. */
  taggedParts(): { name: string; options: Record<string, string[]>; stretch?: string; shift?: string }[] {
    return this.parts.map((p) => ({
      name: p.name,
      options: Object.fromEntries([...p.when].map(([slot, set]) => [slot, [...set]])),
      ...(p.stretch ? { stretch: p.stretch.parameter } : {}),
      ...(p.shift ? { shift: p.shift.parameter } : {}),
    }));
  }
  /** The configuration last applied (the defaults before any `select`). */
  configuration(): VariantConfiguration {
    return { options: { ...this.current.options }, parameters: { ...this.current.parameters } };
  }
  /**
   * The whole configuration a selection (or a preset's name) stands for, without applying it: each slot not chosen and
   * each parameter not given takes its default. A preset may be refined: `{ preset: 'No. 4014 (1941)', length: 0.5 }`.
   * @throws RangeError for an unknown preset, slot, choice or parameter, or a value outside its range.
   */
  resolve(selection: VariantSelection | string): VariantConfiguration {
    const { options, parameters, presets } = this.declared;
    let wanted: Record<string, string | number> = {};
    if (typeof selection === 'string') selection = { preset: selection };
    if (!record(selection)) throw new RangeError('AssetVariants: a selection is a preset name or { slot: choice, parameter: value }');
    if ('preset' in selection) {
      const name = selection.preset;
      if (typeof name !== 'string' || !presets[name])
        throw new RangeError(`AssetVariants: no preset ${JSON.stringify(name)}; the asset declares ${Object.keys(presets).join(', ') || 'none'}`);
      wanted = { ...presets[name] };
    }
    for (const [k, v] of Object.entries(selection)) if (k !== 'preset') wanted[k] = v;
    const chosen: Record<string, string> = {}, values: Record<string, number> = {};
    for (const [slot, choices] of Object.entries(options)) chosen[slot] = choices[0]!;
    for (const [name, p] of Object.entries(parameters)) values[name] = p.default ?? 0;
    for (const [key, value] of Object.entries(wanted)) {
      if (options[key]) {
        if (typeof value !== 'string' || !options[key].includes(value))
          throw new RangeError(`AssetVariants: ${key} is one of ${options[key].join(', ')}; got ${JSON.stringify(value)}`);
        chosen[key] = value;
      } else if (parameters[key]) {
        const p = parameters[key];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < p.min || value > p.max)
          throw new RangeError(`AssetVariants: ${key} is ${p.min} to ${p.max} m; got ${JSON.stringify(value)}`);
        values[key] = value;
      } else
        throw new RangeError(`AssetVariants: ${key} is not an option or parameter the asset declares (${[...Object.keys(options), ...Object.keys(parameters)].join(', ') || 'none'})`);
    }
    return { options: chosen, parameters: values };
  }
  /** Applies a selection (or a preset's name) and returns the whole configuration. @throws RangeError as {@link resolve}. */
  select(selection: VariantSelection | string = {}): VariantConfiguration {
    const config = this.resolve(selection);
    const { parameters } = this.declared;
    for (const part of this.parts) {
      const handles = this.handles.get(part.name) ?? [];
      const shown = [...part.when].every(([slot, set]) => set.has(config.options[slot]!));
      const scale: [number, number, number] = [...part.scale];
      if (part.stretch) {
        const { parameter, share, extent } = part.stretch, axis = parameters[parameter]!.axis;
        scale[axis] = part.scale[axis] + (share * config.parameters[parameter]!) / extent;
      }
      const position: [number, number, number] = [...part.translation];
      if (part.shift) position[parameters[part.shift.parameter]!.axis] += part.shift.fraction * config.parameters[part.shift.parameter]!;
      for (const node of handles) {
        (node as { visible: boolean }).visible = shown;
        if (part.stretch) node.setScale(scale);
        if (part.shift) node.setPosition(position);
      }
    }
    this.current = config;
    return this.configuration();
  }
}

function readDeclaration(data: unknown): Required<VariantDeclaration> {
  const bad = (what: string, want: string): never => {
    throw new TypeError(`Scene: 'margo:variants' ${what} must be ${want}; fix the custom property in Blender and re-export`);
  };
  if (data === undefined) return { options: {}, parameters: {}, presets: {} };
  if (!record(data)) bad('', 'an object of options, parameters and presets');
  const d = data as Json;
  for (const key of Object.keys(d)) if (!['options', 'parameters', 'presets'].includes(key)) bad(key, 'unset (options, parameters and presets only)');
  const options: Record<string, string[]> = {};
  if (d.options !== undefined) {
    if (!record(d.options)) bad('options', 'an object of slots');
    for (const [slot, choices] of Object.entries(d.options as Json)) {
      if (slot.includes('=') || !slot.trim()) bad(`options slot ${JSON.stringify(slot)}`, 'a name without =');
      if (!Array.isArray(choices) || !choices.length || choices.some((c) => typeof c !== 'string' || !c.trim() || c.includes('=')) ||
        new Set(choices).size !== choices.length)
        bad(`options.${slot}`, 'a list of distinct choice names, the first the default');
      options[slot] = [...(choices as string[])];
    }
  }
  const parameters: Record<string, { axis: 0 | 1 | 2; min: number; max: number; default: number }> = {};
  if (d.parameters !== undefined) {
    if (!record(d.parameters)) bad('parameters', 'an object of parameters');
    for (const [name, p] of Object.entries(d.parameters as Json)) {
      if (options[name]) bad(`parameters.${name}`, 'a name no option slot uses');
      if (!record(p) || ![0, 1, 2].includes(p.axis as number) || typeof p.min !== 'number' || typeof p.max !== 'number' ||
        !Number.isFinite(p.min) || !Number.isFinite(p.max) || !(p.min < p.max))
        bad(`parameters.${name}`, '{ axis: 0, 1 or 2, min, max } with min below max, in metres');
      const q = p as { axis: 0 | 1 | 2; min: number; max: number; default?: unknown };
      const def = q.default === undefined ? Math.min(q.max, Math.max(q.min, 0)) : q.default;
      if (typeof def !== 'number' || !(def >= q.min && def <= q.max)) bad(`parameters.${name}.default`, 'inside its range');
      parameters[name] = { axis: q.axis, min: q.min, max: q.max, default: def as number };
    }
  }
  const presets: Record<string, Record<string, string | number>> = {};
  if (d.presets !== undefined) {
    if (!record(d.presets)) bad('presets', 'an object of named selections');
    for (const [name, sel] of Object.entries(d.presets as Json)) {
      if (!record(sel)) bad(`presets.${name}`, 'an object of slot choices and parameter values');
      for (const [k, v] of Object.entries(sel as Json)) {
        const ok = options[k] ? typeof v === 'string' && options[k].includes(v)
          : parameters[k] ? typeof v === 'number' && v >= parameters[k].min && v <= parameters[k].max : false;
        if (!ok) bad(`presets.${name}.${k}`, 'a declared slot with one of its choices or a declared parameter inside its range');
      }
      presets[name] = { ...(sel as Record<string, string | number>) };
    }
  }
  return { options, parameters, presets };
}

/** The extent of a node's mesh along its local `axis`: the widest POSITION accessor bounds of its primitives. */
function meshExtent(doc: Json, node: Json, axis: number): number {
  const meshes = Array.isArray(doc.meshes) ? (doc.meshes as Json[]) : [];
  const accessors = Array.isArray(doc.accessors) ? (doc.accessors as Json[]) : [];
  const mesh = typeof node.mesh === 'number' ? meshes[node.mesh] : undefined;
  let lo = Infinity, hi = -Infinity;
  for (const primitive of Array.isArray(mesh?.primitives) ? (mesh!.primitives as Json[]) : []) {
    const position = record(primitive.attributes) ? primitive.attributes.POSITION : undefined;
    const a = typeof position === 'number' ? accessors[position] : undefined;
    const min = Array.isArray(a?.min) ? (a!.min as number[])[axis] : undefined, max = Array.isArray(a?.max) ? (a!.max as number[])[axis] : undefined;
    if (typeof min === 'number' && typeof max === 'number') {
      lo = Math.min(lo, min);
      hi = Math.max(hi, max);
    }
  }
  return hi - lo;
}
