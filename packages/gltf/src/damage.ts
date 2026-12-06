// Damage intent as data: an asset declares where and how it can be damaged (FORMAT.md, Damage), and the engine's own
// solvers do the damage. The asset never holds an event's size, time or place: a schedule's `damage` names a declared
// intent, its time and its cause, and the solvers take it from there. Read here, from the tags the Blender add-on writes:
//
// - watertight compartments and their openings, in exactly the shape `ShipRide` takes (`compartments`, `openings`), the
//   breaches bound to the damage that opens them, hatch covers to the head at which they give way: progressive flooding
//   by the hull solver (P. Ruponen, Progressive Flooding of a Damaged Passenger Ship, doctoral thesis, Helsinki University
//   of Technology, 2007; permeability as SOLAS chapter II-1 regulation 7-3 and the explanatory notes of IMO resolution
//   MSC.429(98)/Rev.2 give it). The Edmund Fitzgerald is the case this was built for: the NTSB found the sudden flooding
//   of her cargo hold through one or more collapsed hatch covers the probable cause (Marine Accident Report
//   NTSB-MAR-78-3, 1978), so a hold, its covers and their collapse head are asset data, and the storm is the solver's.
// - breakable parts, as Voronoi cells or as the artist's own pre-cut pieces, with break lines the cells must split along:
//   the fracture-pattern approach of M. Mueller, N. Chentanez and T.-Y. Kim, "Real Time Dynamic Fracture with Volumetric
//   Approximate Convex Decompositions", ACM Transactions on Graphics 32(4), 115, 2013 (https://doi.org/10.1145/2461912.2461934),
//   in `@margoengine/physics/breakable`'s options. A break line is a plane: its cells are generated in pairs mirrored
//   across it, and the face between a mirrored pair is their bisector, the plane itself, so the part always parts there.
//   Pre-fractured pieces with per-bond strength are also how Unreal's Chaos geometry collections and Houdini's glue
//   constraint networks declare destruction (Epic Games, "Geometry Collections User Guide"; SideFX, Houdini "Constraint
//   Network" documentation); here the strength is a physical one the solver tests.
// - crumple zones, a plane on the face that meets the obstacle with its measured loading curve (stiffness, yield force,
//   stroke), as `@margoengine/physics/crush` ground patches: the progressive folding of thin-walled members
//   (T. Wierzbicki and W. Abramowicz, "On the Crushing Mechanics of Thin-Walled Structures", Journal of Applied Mechanics
//   50(4a), 727-734, 1983, https://doi.org/10.1115/1.3167137) reduced to the member's measured curve.
// - detachable parts joined to their parent across a face of a declared material, as `@margoengine/physics/structure`
//   elements and connections: the join fails where its material fails.
// - pre-damaged swaps: parts shown only before, or only after, a damage (a dented plate, a bent mast), for a film that
//   starts after the damage or cuts to it.
import { composeMatrix, multiplyMatrices } from '@margoengine/math/mat4';
import { normalizeQuaternion, rotationToQuaternion } from '@margoengine/math/quat';
import type { Mesh } from '@margoengine/core';
import type { BreakableBodyOptions, BreakableFracturePattern, FractureMaterialName } from '@margoengine/physics/breakable';
import type { CrushGroundPatch, CrushMaterial } from '@margoengine/physics/crush';
import type { RideCompartment, RideDamage, RideOpening } from '@margoengine/physics/ship-ride';
import type { HatchCoverOptions, StructuralConnection, StructuralElement, StructuralMaterial } from '@margoengine/physics/structure';
import { record, nodeTag, type Json } from './node-tags.js';

type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

/** A model {@link AssetDamage} reads: its node handles and its glTF asset (as `loadGLTF` gives both). */
export interface DamageModel {
  readonly nodes: readonly Mesh[];
  readonly asset?: { readonly doc?: unknown; accessor?(id: unknown, type?: string): ArrayLike<number> };
}

/** A breakable part: its transform in the model's frame and its `BreakableBody` options (geometry or pieces, cells, test). */
export interface DamageFracture {
  readonly name: string;
  /** The damage intent that breaks it on a schedule (with `breaks`), or null: it breaks only by what strikes it. */
  readonly damage: string | null;
  readonly position: Vec3;
  readonly rotation: Quat;
  readonly options: BreakableBodyOptions;
}
/** A crumple zone: its face's centre and outward normal in the model's frame, and its loading curve. */
export interface DamageCrumple {
  readonly name: string;
  readonly anchor: Vec3;
  readonly normal: Vec3;
  readonly material: CrushMaterial;
}
/** A detachable part: the face it is joined across, in the model's frame, and the join's material by name. */
export interface DamageDetach {
  readonly name: string;
  /** The object it is joined to: its nearest ancestor with a mesh. */
  readonly parent: string;
  readonly material: string;
  /** The damage intent that tears it off on a schedule, or null: only its load parts it. */
  readonly damage: string | null;
  readonly point: Vec3;
  /** From the parent into the part. */
  readonly normal: Vec3;
  readonly size: readonly [number, number];
}
/**
 * A steel hatch cover over a level opening, in `HatchCoverSolver`'s terms: its options (the steel resolved), its
 * underside's middle in the model's frame, and the model-frame directions of the solver's x (across the span) and z
 * (along the width). The cover gives way when its own steel fails under the pressure on it, never at a set head.
 */
export interface DamageHatchCover {
  readonly name: string;
  /** The opening it closes, in `ShipRide`'s shape (from, to, centre, normal, axis, width, height). */
  readonly opening: RideOpening;
  /**
   * Its row in a `HatchCoverSolver` built from `hatchCovers()` in this order, and so the `girderJoint` of the hull
   * opening it closes, with the cover solver's `coversField` as the HullSolver's girder seams.
   */
  readonly index: number;
  readonly cover: HatchCoverOptions;
  readonly centre: Vec3;
  /** Model-frame unit vectors of the cover's span (the solver's x) and its width (the solver's z). */
  readonly span: Vec3;
  readonly along: Vec3;
}
/** What a damage fires on this asset, from a schedule's damage events. */
export interface DamageFired {
  readonly what: string;
  readonly time: number;
  readonly kind: 'opening' | 'fracture' | 'detach' | 'swap';
  readonly name: string;
  /** Where it acts, in the model's frame (an opening's or a join's centre, a breakable part's origin). */
  readonly point: Vec3;
}

interface Placed {
  readonly node: Json;
  readonly name: string;
  readonly index: number;
  readonly world: Float64Array;
  readonly model: DamageModel;
  /** The model's glTF nodes, each node's parent, and each node's matrix in the model's frame. */
  readonly nodes: readonly Json[];
  readonly parentOf: (i: number) => number | undefined;
  readonly worldOf: (i: number) => Float64Array;
}

const TAGS = [
  'margo:compartment',
  'margo:opening',
  'margo:fracture',
  'margo:breakLine',
  'margo:crumple',
  'margo:detach',
  'margo:detachFace',
  'margo:swap',
  'margo:hatchCover',
] as const;
const COVER_KEYS = ['opening', 'plate', 'material', 'stiffener', 'edges', 'clamps', 'bearing', 'coaming', 'gasket', 'mass', 'segments', 'strips'];

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];
const unit = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};
const apply = (m: ArrayLike<number>, p: readonly number[]): Vec3 => [
  m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + m[12]!,
  m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + m[13]!,
  m[2]! * p[0]! + m[6]! * p[1]! + m[10]! * p[2]! + m[14]!,
];

/**
 * One loaded asset's declared damage, in the inputs of the engine's damage solvers: `ship()` gives the compartments and
 * openings `ShipRide` floods (a schedule's `damage` opens the bound breaches), `fractures()` the `BreakableBody` options
 * of each breakable part, `crushPatches(body)` the crush solver's ground patches, `structure(materials)` the elements and
 * connections of the detachable parts, and `apply(damage)` swaps the pre-damaged parts in. Compartments, openings, break
 * lines and the faces of crumple zones and joins are data, never picture: their objects are hidden.
 *
 * Node tags (FORMAT.md, Damage): `margo:compartment` `"name"` on a closed mesh (with `margo:permeability`, 0 to 1);
 * `margo:opening` `["from", "to"]` on a plane whose face points from `from` into `to` (`"outside"` for the sea or air),
 * with `margo:damage`, `margo:collapse` (m of water) and `margo:discharge`; `margo:fracture`, a cell count (2 to 256) or
 * `"pieces"` (its child meshes are the pre-cut pieces), with `margo:fracturePattern`, `margo:fractureMaterial` or
 * `margo:bondStrength`, `margo:density` and `margo:damage`; `margo:breakLine` on a plane under a breakable part;
 * `margo:crumple` `[stiffness N/m, yield force N, stroke m]` (and hardening N/m) on a plane facing outward;
 * `margo:detach` `"material"` on a part, with a `margo:detachFace` plane under it facing from its parent into it, and
 * `margo:damage`; `margo:swap` `["damage", "intact" | "damaged"]`.
 * @example
 * const ship = await loadGLTF(engine, '/made-up-hull.gltf');
 * const damage = new AssetDamage([ship]);
 * const ride = await ShipRide.create({ physics, sea, ships: [{ model, draft: 4, schedule, ...damage.ship(STRUCTURAL_MATERIALS) }] });
 * damage.apply(schedule.damage(time)); // the dented plates of every damage fired so far
 */
export class AssetDamage {
  private readonly placed: Placed[] = [];
  private readonly handles = new Map<string, Mesh[]>();
  private readonly compartmentList: RideCompartment[] = [];
  private readonly openingList: RideOpening[] = [];
  private readonly fractureList: DamageFracture[] = [];
  private readonly crumpleList: DamageCrumple[] = [];
  private readonly detachList: (DamageDetach & { partBox: Box; parentBox: Box })[] = [];
  private readonly swaps: { name: string; what: string; damaged: boolean }[] = [];
  private readonly coverTags: { p: Placed; tag: Json }[] = [];
  private readonly coverList: { name: string; opening: string; cover: Omit<HatchCoverOptions, 'material'>; material: string; centre: Vec3; span: Vec3; along: Vec3 }[] = [];
  private readonly fired = new Map<string, { kind: DamageFired['kind']; name: string; point: Vec3 }[]>();

  /** @throws TypeError naming the object for a tag it cannot read. */
  constructor(models: readonly DamageModel[]) {
    if (!Array.isArray(models) || !models.length) throw new TypeError('AssetDamage needs loaded models, as loadGLTF returns them');
    for (const model of models) {
      if (!model || !Array.isArray(model.nodes)) throw new TypeError('AssetDamage needs loaded models, each with its nodes; pass what loadGLTF returned');
      for (const node of model.nodes) {
        const name = (node as { name?: string }).name;
        if (name) (this.handles.get(name) ?? this.handles.set(name, []).get(name)!).push(node);
      }
      this.place(model);
    }
    for (const p of this.placed) this.read(p);
    // An opening leads from one of the asset's compartments into another or outside (ShipRide's rule, read here so the
    // refusal names the object).
    const spaces = this.compartmentList.map((c) => c.name);
    for (const o of this.openingList)
      if (!spaces.includes(o.from) || (o.to !== 'outside' && !spaces.includes(o.to)))
        throw new TypeError(
          `Object '${o.name}': 'margo:opening' must be ["from", "to"], from one of the asset's compartments (${spaces.join(', ') || 'none'}) into another or "outside"; fix the custom property in Blender and re-export`,
        );
    for (const c of this.coverTags) this.cover(c.p, c.tag);
    // Compartments, openings, break lines and the faces of crumple zones and joins are data, never picture.
    for (const p of this.placed)
      if (['margo:compartment', 'margo:opening', 'margo:breakLine', 'margo:crumple', 'margo:detachFace'].some((t) => nodeTag(p.node, t) !== undefined))
        for (const h of this.handles.get(p.name) ?? []) h.visible = false;
  }

  /** Every damage intent the asset declares (on an opening, a breakable or detachable part, or a swap). */
  intents(): string[] {
    return [...this.fired.keys()];
  }
  /**
   * The compartments, openings and steel hatch covers in `ShipRide`'s shape, in the model's frame: spread them into the
   * ship's options. Every opening is listed, covered ones too, and each cover (`hatchCovers(materials)`) keeps its
   * opening shut in the ride until its own steel gives way. An asset with covers needs `materials` (`STRUCTURAL_MATERIALS`,
   * with your own added): without its cover, the ride would take a covered opening as open from the start.
   * @throws RangeError naming the cover when the asset has covers and no `materials` are given, or a steel they lack.
   */
  ship(materials?: Readonly<Record<string, StructuralMaterial>>): {
    compartments: RideCompartment[];
    openings: RideOpening[];
    hatchCovers?: DamageHatchCover[];
  } {
    const first = this.coverList[0];
    if (first && !materials)
      throw new RangeError(
        `ship: opening '${first.opening}' is closed by the steel hatch cover '${first.name}'; pass ship(STRUCTURAL_MATERIALS) (@margoengine/physics/structure) so the cover rides with it`,
      );
    return {
      compartments: [...this.compartmentList],
      openings: [...this.openingList],
      ...(first ? { hatchCovers: this.hatchCovers(materials!) } : {}),
    };
  }
  /**
   * Each steel hatch cover (`margo:hatchCover`), in the order a `HatchCoverSolver`'s covers take: place each as
   * `{ cover, centre, pressure }`, its pressure in the cover's frame (x along `span`, z along `along`), and give the
   * hull opening it closes `girderJoint: index`. Its steel's name is resolved in `materials` (`STRUCTURAL_MATERIALS`,
   * with your own added).
   * @throws RangeError naming the cover for a steel `materials` does not hold.
   */
  hatchCovers(materials: Readonly<Record<string, StructuralMaterial>>): DamageHatchCover[] {
    return this.coverList.map((c, index) => {
      const m = materials[c.material];
      if (!m) throw new RangeError(`hatchCovers: '${c.name}' is of '${c.material}', which materials does not hold (${Object.keys(materials).join(', ')})`);
      return { name: c.name, opening: this.openingList.find((o) => o.name === c.opening)!, index, cover: { ...c.cover, material: m }, centre: c.centre, span: c.span, along: c.along };
    });
  }
  /** Each breakable part's transform and `BreakableBody` options. */
  fractures(): DamageFracture[] {
    return [...this.fractureList];
  }
  /** Each crumple zone, in the model's frame. */
  crumples(): DamageCrumple[] {
    return [...this.crumpleList];
  }
  /**
   * The crumple zones as the crush solver's ground patches of rigid body `body` (its row in the RigidSolver), anchors and
   * normals in the body's frame: the model's frame, or that of the object `relativeTo` names when the body is one part.
   */
  crushPatches(body: number, relativeTo?: string): CrushGroundPatch[] {
    let to: Float64Array | undefined;
    if (relativeTo !== undefined) {
      const at = this.placed.find((p) => p.name === relativeTo);
      if (!at) throw new RangeError(`crushPatches: no object '${relativeTo}' in the asset`);
      to = invertRigid(at.world);
    }
    return this.crumpleList.map((c) => ({
      body,
      anchor: to ? apply(to, c.anchor) : c.anchor,
      normal: to ? unit(sub(apply(to, c.normal), apply(to, [0, 0, 0]))) : c.normal,
      material: c.material,
    }));
  }
  /** Each detachable part and the face it is joined across. */
  detachable(): DamageDetach[] {
    return this.detachList.map(({ partBox: _a, parentBox: _b, ...d }) => d);
  }
  /**
   * The detachable parts as `StructureSolver` elements and connections, in the model's frame: each parent once (`fixed`
   * unless `fixedParents` is false), each part, and a connection across each join of the join's material, every material
   * name resolved in `materials` (`STRUCTURAL_MATERIALS`, with your own added).
   */
  structure(materials: Readonly<Record<string, StructuralMaterial>>, fixedParents = true): { elements: StructuralElement[]; connections: StructuralConnection[]; names: string[] } {
    const elements: StructuralElement[] = [],
      connections: StructuralConnection[] = [],
      names: string[] = [];
    const material = (name: string, who: string) => {
      const m = materials[name];
      if (!m) throw new RangeError(`structure: '${who}' is joined in '${name}', which materials does not hold (${Object.keys(materials).join(', ')})`);
      return m;
    };
    const element = (box: Box, name: string, m: StructuralMaterial, fixed: boolean) => {
      const at = names.indexOf(name);
      if (at >= 0) return at;
      names.push(name);
      elements.push({ position: box.centre, halfExtents: box.half, rotation: box.rotation, material: m, ...(fixed ? { fixed } : {}) });
      return names.length - 1;
    };
    for (const d of this.detachList) {
      const m = material(d.material, d.name);
      const a = element(d.parentBox, d.parent, m, fixedParents),
        b = element(d.partBox, d.name, m, false);
      connections.push({ a, b, point: d.point, normal: d.normal, size: d.size, material: m });
    }
    return { elements, connections, names };
  }
  /**
   * What each damage of `damage` (a schedule's `damage(time)`, or `{ what, time }` rows) fires on this asset, in time
   * order: the openings it opens (ShipRide opens them itself), the parts it breaks (give each to the breakable solver's
   * `breakAt(time, { point, impulse })` with the event's own impulse) or tears off, and the parts it swaps.
   * @throws RangeError for a damage the asset does not declare, naming the ones it does.
   */
  fire(damage: readonly RideDamage[]): DamageFired[] {
    const out: DamageFired[] = [];
    for (const d of [...damage].sort((a, b) => a.time - b.time)) {
      const hits = this.fired.get(d.what);
      if (!hits)
        throw new RangeError(`AssetDamage: damage "${d.what}" is not declared by the asset (it declares ${this.intents().join(', ') || 'none'})`);
      for (const h of hits) out.push({ what: d.what, time: d.time, ...h });
    }
    return out;
  }
  /**
   * Shows the pre-damaged parts of every damage in `damage` and hides their intact counterparts; the rest stay intact.
   * Each call starts from the intact asset, so `apply(schedule.damage(t))` is the asset at film time `t`. Returns the
   * damages applied.
   */
  apply(damage: readonly { readonly what: string }[]): string[] {
    const done = new Set(damage.map((d) => d.what));
    for (const what of done)
      if (!this.fired.has(what)) throw new RangeError(`AssetDamage: damage "${what}" is not declared by the asset (it declares ${this.intents().join(', ') || 'none'})`);
    for (const s of this.swaps) for (const h of this.handles.get(s.name) ?? []) h.visible = done.has(s.what) === s.damaged;
    return [...done];
  }

  private place(model: DamageModel): void {
    const doc = record(model.asset?.doc) ? (model.asset!.doc as Json) : {};
    const nodes = Array.isArray(doc.nodes) ? (doc.nodes as Json[]) : [];
    const parent = new Map<number, number>();
    nodes.forEach((n, i) => {
      for (const c of Array.isArray(n.children) ? n.children : []) if (typeof c === 'number') parent.set(c, i);
    });
    const worlds = new Map<number, Float64Array>();
    const world = (i: number): Float64Array => {
      const known = worlds.get(i);
      if (known) return known;
      const n = nodes[i]!;
      const local = Array.isArray(n.matrix)
        ? Float64Array.from(n.matrix as number[])
        : composeMatrix((n.translation as number[]) ?? [0, 0, 0], (n.rotation as number[]) ?? [0, 0, 0, 1], (n.scale as number[]) ?? [1, 1, 1], new Float64Array(16));
      const p = parent.get(i);
      const m = p === undefined ? local : multiplyMatrices(world(p), local, new Float64Array(16));
      worlds.set(i, m);
      return m;
    };
    const parentOf = (i: number) => parent.get(i);
    nodes.forEach((node, index) => {
      if (!TAGS.some((t) => nodeTag(node, t) !== undefined) && nodeTag(node, 'margo:damage') === undefined) return;
      this.placed.push({ node, index, model, world: world(index), name: typeof node.name === 'string' ? node.name : '', nodes, parentOf, worldOf: world });
    });
  }

  private read(p: Placed): void {
    const { node, name } = p;
    const bad = (key: string, want: string): never => {
      throw new TypeError(`Object '${name || 'a node'}': '${key}' must be ${want}; fix the custom property in Blender and re-export`);
    };
    const kinds = TAGS.filter((t) => t !== 'margo:breakLine' && t !== 'margo:detachFace' && nodeTag(node, t) !== undefined);
    const damage = nodeTag(node, 'margo:damage');
    if (!name) bad(kinds[0] ?? 'margo:damage', 'on a named object');
    if (/_lod\d+$/.test(name)) bad(kinds[0] ?? 'margo:damage', "on the level-of-detail group's parent, not on a _lodN member");
    if (kinds.length > 1) bad(kinds[1]!, `alone on its object, not beside '${kinds[0]}'`);
    if (damage !== undefined && (typeof damage !== 'string' || !damage)) bad('margo:damage', 'a damage name');
    const what = (damage as string | undefined) ?? null;
    const kind = kinds[0];
    if (damage !== undefined && kind !== 'margo:opening' && kind !== 'margo:fracture' && kind !== 'margo:detach')
      bad('margo:damage', 'on an opening, a breakable part or a detachable part');
    const mark = (k: DamageFired['kind'], point: Vec3, w: string | null = what) => {
      if (w !== null) (this.fired.get(w) ?? this.fired.set(w, []).get(w)!).push({ kind: k, name, point });
    };
    const number = (key: string, test: (v: number) => boolean, want: string): number | undefined => {
      const v = nodeTag(node, key);
      if (v === undefined) return undefined;
      if (typeof v !== 'number' || !Number.isFinite(v) || !test(v)) bad(key, want);
      return v as number;
    };
    const breakLine = nodeTag(node, 'margo:breakLine'), detachFace = nodeTag(node, 'margo:detachFace');
    if (breakLine !== undefined && breakLine !== true) bad('margo:breakLine', 'true');
    if (detachFace !== undefined && detachFace !== true) bad('margo:detachFace', 'true');
    if ((breakLine !== undefined || detachFace !== undefined) && kind) bad(kind, 'on its own object, not on a break line or join face');
    if (breakLine !== undefined && !this.ancestor(p, (q) => nodeTag(q, 'margo:fracture') !== undefined))
      bad('margo:breakLine', 'on a plane under a breakable part (margo:fracture)');
    if (detachFace !== undefined && !this.ancestor(p, (q) => nodeTag(q, 'margo:detach') !== undefined))
      bad('margo:detachFace', 'on a plane under a detachable part (margo:detach)');

    if (kind === 'margo:compartment') {
      const c = nodeTag(node, kind);
      if (typeof c !== 'string' || !c) bad(kind, 'its name');
      if (this.compartmentList.some((x) => x.name === c)) bad(kind, `a name no other compartment has ('${c}' is used twice)`);
      const permeability = number('margo:permeability', (v) => v > 0 && v <= 1, 'above 0 up to 1');
      const mesh = this.mesh(p, kind);
      this.compartmentList.push({ name: c as string, mesh, ...(permeability !== undefined ? { permeability } : {}) });
    } else if (kind === 'margo:opening') {
      const o = nodeTag(node, kind);
      if (!Array.isArray(o) || o.length !== 2 || !o.every((s) => typeof s === 'string' && s)) bad(kind, '["from", "to"], two compartment names or "outside"');
      const [from, to] = o as string[];
      if (from === to) bad(kind, 'two different spaces');
      const collapse = number('margo:collapse', (v) => v > 0, 'a head above 0, m of water');
      const discharge = number('margo:discharge', (v) => v > 0 && v <= 1, 'above 0 up to 1');
      const r = this.plane(p, kind);
      this.openingList.push({
        name,
        from: from!,
        to: to!,
        centre: r.centre,
        normal: r.normal,
        axis: r.axis,
        width: r.width,
        height: r.height,
        ...(discharge !== undefined ? { discharge } : {}),
        ...(what !== null ? { damage: what } : {}),
        ...(collapse !== undefined ? { collapse } : {}),
      });
      mark('opening', r.centre);
    } else if (kind === 'margo:fracture') {
      this.fracture(p, what, bad, number);
      mark('fracture', apply(p.world, [0, 0, 0]));
    } else if (kind === 'margo:crumple') {
      const c = nodeTag(node, kind);
      if (!Array.isArray(c) || (c.length !== 3 && c.length !== 4) || !c.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0) || !(c[0] > 0 && c[1] > 0 && c[2] > 0))
        bad(kind, '[stiffness N/m, yield force N, stroke m] or with hardening N/m, each above 0 (hardening 0 or more)');
      const [stiffness, yieldForce, stroke, hardening] = c as number[];
      const r = this.plane(p, kind);
      this.crumpleList.push({ name, anchor: r.centre, normal: r.normal, material: { stiffness: stiffness!, yieldForce: yieldForce!, stroke: stroke!, ...(hardening !== undefined ? { hardening } : {}) } });
    } else if (kind === 'margo:detach') {
      const m = nodeTag(node, kind);
      if (typeof m !== 'string' || !m) bad(kind, 'the name of the join\'s material');
      let up = p.parentOf(p.index);
      while (up !== undefined && typeof p.nodes[up]!.mesh !== 'number') up = p.parentOf(up);
      if (up === undefined) bad(kind, 'on a part under an object with a mesh, which it is joined to');
      const parentNode = p.nodes[up!]!;
      const faces = this.placed.filter((f) => nodeTag(f.node, 'margo:detachFace') !== undefined && this.ancestor(f, (n) => n === node, true));
      if (faces.length !== 1) bad(kind, 'on a part with one margo:detachFace plane under it, facing from its parent into it');
      const face = this.plane(faces[0]!, 'margo:detachFace');
      this.detachList.push({
        name,
        parent: typeof parentNode.name === 'string' ? parentNode.name : `node ${up}`,
        material: m as string,
        damage: what,
        point: face.centre,
        normal: face.normal,
        size: [face.width, face.height],
        partBox: this.box(p, kind),
        parentBox: this.box(this.at(p, up!), kind),
      });
      mark('detach', face.centre);
    } else if (kind === 'margo:hatchCover') {
      const tag = nodeTag(node, kind);
      if (!record(tag)) bad(kind, '{ opening, plate, material, ... }');
      this.coverTags.push({ p, tag: tag as Json });
    } else if (kind === 'margo:swap') {
      const s = nodeTag(node, kind) as unknown[];
      if (!Array.isArray(s) || s.length !== 2 || typeof s[0] !== 'string' || !s[0] || (s[1] !== 'intact' && s[1] !== 'damaged'))
        bad(kind, '["damage", "intact" or "damaged"]');
      this.swaps.push({ name, what: s[0] as string, damaged: s[1] === 'damaged' });
      mark('swap', apply(p.world, [0, 0, 0]), s[0] as string);
      for (const h of this.handles.get(name) ?? []) h.visible = s[1] === 'intact';
    }
  }

  /**
   * A steel hatch cover, read after the openings: it lies on a level opening and past all its edges, its span across
   * the shorter of its own two sides, its bearings (by default) the overlap beyond the opening's edges, up to 3 in.
   */
  private cover(p: Placed, tag: Json): void {
    const key = 'margo:hatchCover';
    const bad = (want: string): never => {
      throw new TypeError(`Object '${p.name}': '${key}' must be ${want}; fix the custom property in Blender and re-export`);
    };
    for (const k of Object.keys(tag)) if (!COVER_KEYS.includes(k)) bad(`an object of ${COVER_KEYS.join(', ')} ('${k}' is not one)`);
    const pos = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
    const opt = (k: string) => {
      const v = tag[k];
      if (v !== undefined && !pos(v)) bad(`{ ${k}: a number above 0 }`);
      return v as number | undefined;
    };
    if (typeof tag.opening !== 'string' || !tag.opening) bad('{ opening: the name of the opening it closes }');
    if (!pos(tag.plate)) bad('{ plate: its thickness above 0 m }');
    if (typeof tag.material !== 'string' || !tag.material) bad('{ material: its steel by name }');
    const s = tag.stiffener, c = tag.clamps, edges = tag.edges;
    if (s !== undefined && !(Array.isArray(s) && s.length === 3 && s.every(pos))) bad('{ stiffener: [height, thickness, spacing], each above 0 m }');
    if (c !== undefined && !(Array.isArray(c) && c.length === 2 && Number.isInteger(c[0]) && (c[0] as number) >= 0 && pos(c[1]))) bad('{ clamps: [count, bolt diameter m] }');
    if (edges !== undefined && edges !== 'resting' && edges !== 'clamped' && edges !== 'fixed') bad("{ edges: 'resting', 'clamped' or 'fixed' }");
    for (const k of ['segments', 'strips'] as const) {
      const v = tag[k];
      if (v !== undefined && !(Number.isInteger(v) && (v as number) >= (k === 'segments' ? 2 : 1) && (k === 'strips' || (v as number) % 2 === 0)))
        bad(k === 'segments' ? '{ segments: an even count, 2 or more }' : '{ strips: a count, 1 or more }');
    }
    const o = this.openingList.find((x) => x.name === tag.opening);
    if (!o) bad(`{ opening: the name of an opening the asset declares ('${tag.opening}' is not one) }`);
    if (o!.normal[1]! < 0.999) bad(`over a level opening ('${o!.name}' is not level)`);
    const n = o!.normal as Vec3, w = o!.axis as Vec3, h = cross(n, w);
    const { vertices: v } = this.mesh(p, key);
    const along = (d: Vec3) => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < v.length; i += 3) {
        const x = v[i]! * d[0] + v[i + 1]! * d[1] + v[i + 2]! * d[2];
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
      return [lo, hi] as const;
    };
    const [wl, wh] = along(w), [hl, hh] = along(h), [nl] = along(n);
    const ow = dot(o!.centre, w), oh = dot(o!.centre, h), tol = 1e-6;
    if (wl > ow - o!.width / 2 + tol || wh < ow + o!.width / 2 - tol || hl > oh - o!.height / 2 + tol || hh < oh + o!.height / 2 - tol)
      bad(`over all of its opening '${o!.name}', past its edges`);
    if (nl < dot(o!.centre, n) - 0.01) bad(`on its opening '${o!.name}', its underside not below it`);
    // The span runs across the cover's shorter side.
    const spanW = wh - wl <= hh - hl;
    const length = spanW ? wh - wl : hh - hl, width = spanW ? hh - hl : wh - wl, clear = spanW ? o!.width : o!.height;
    if (!(length > clear)) bad(`longer across its span than its opening '${o!.name}' is`);
    const span = spanW ? w : h, dir = cross(span, n) as Vec3;
    const mid = (a: number, b: number) => (a + b) / 2;
    const centre = [0, 1, 2].map((k) => w[k]! * mid(wl, wh) + h[k]! * mid(hl, hh) + n[k]! * nl) as Vec3;
    const bearing = opt('bearing') ?? Math.min(0.0762, (length - clear) / 2);
    const cover: Omit<HatchCoverOptions, 'material'> = {
      length,
      width,
      plate: tag.plate as number,
      opening: clear,
      bearing,
      ...(s !== undefined ? { stiffener: { height: (s as number[])[0]!, thickness: (s as number[])[1]!, spacing: (s as number[])[2]! } } : {}),
      ...(edges !== undefined ? { edges: edges as 'resting' | 'clamped' | 'fixed' } : {}),
      ...(c !== undefined ? { clamps: { count: (c as number[])[0]!, diameter: (c as number[])[1]! } } : {}),
      ...(opt('coaming') !== undefined ? { coaming: tag.coaming as number } : {}),
      ...(opt('gasket') !== undefined ? { gasket: tag.gasket as number } : {}),
      ...(opt('mass') !== undefined ? { mass: tag.mass as number } : {}),
      ...(tag.segments !== undefined ? { segments: tag.segments as number } : {}),
      ...(tag.strips !== undefined ? { strips: tag.strips as number } : {}),
    };
    if (this.coverList.some((x) => x.opening === o!.name)) bad(`the only cover over '${o!.name}'`);
    this.coverList.push({ name: p.name, opening: o!.name!, cover, material: tag.material as string, centre, span, along: dir });
  }

  /** True when an ancestor of `p` (or `p` itself, with `self`) passes `test`. */
  private ancestor(p: Placed, test: (node: Json) => boolean, self = false): boolean {
    for (let i: number | undefined = self ? p.index : p.parentOf(p.index); i !== undefined; i = p.parentOf(i)) if (test(p.nodes[i]!)) return true;
    return false;
  }
  /** Node `index` of the same model as `p`, placed. */
  private at(p: Placed, index: number): Placed {
    const node = p.nodes[index]!;
    return { ...p, node, index, world: p.worldOf(index), name: typeof node.name === 'string' ? node.name : `node ${index}` };
  }

  /** The node's mesh in the model's frame (every triangle primitive), refused without one. */
  private mesh(p: Placed, key: string, frame: ArrayLike<number> = p.world): { vertices: Float64Array; indices: Uint32Array } {
    const doc = p.model.asset!.doc as Json;
    const bad = (want: string): never => {
      throw new TypeError(`Object '${p.name}': '${key}' must be ${want}; fix the custom property in Blender and re-export`);
    };
    const meshes = Array.isArray(doc.meshes) ? (doc.meshes as Json[]) : [];
    const mesh = typeof p.node.mesh === 'number' ? meshes[p.node.mesh] : undefined;
    if (!mesh) bad('on an object with a mesh');
    if (typeof p.model.asset?.accessor !== 'function') bad('read from a loaded model (loadGLTF), whose asset reads its accessors');
    const vertices: number[] = [], indices: number[] = [];
    for (const prim of (Array.isArray(mesh!.primitives) ? mesh!.primitives : []) as Json[]) {
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      const attributes = record(prim.attributes) ? prim.attributes : {};
      const pos = p.model.asset!.accessor!(attributes.POSITION, 'VEC3');
      const base = vertices.length / 3;
      for (let i = 0; i < pos.length; i += 3) vertices.push(...apply(frame, [pos[i]!, pos[i + 1]!, pos[i + 2]!]));
      if (prim.indices !== undefined) for (const v of Array.from(p.model.asset!.accessor!(prim.indices, 'SCALAR'))) indices.push(base + v);
      else for (let i = 0; i < pos.length / 3; i++) indices.push(base + i);
    }
    if (!indices.length) bad('on an object with a triangle mesh');
    // A mirrored transform turns the winding inside out: put it back, so outward stays outward.
    const m = frame,
      det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
    if (det < 0) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2]!, indices[i + 1]!];
    return { vertices: Float64Array.from(vertices), indices: Uint32Array.from(indices) };
  }

  /**
   * A plane object as a rectangle in the model's frame: its normal from its faces' winding (area-weighted), its height
   * along the model's up laid into the plane (the longer side for a level plane), its width across, its centre the
   * middle of its extent.
   */
  private plane(p: Placed, key: string): { centre: Vec3; normal: Vec3; axis: Vec3; width: number; height: number } {
    const { vertices: v, indices: ix } = this.mesh(p, key);
    let n: Vec3 = [0, 0, 0];
    for (let i = 0; i < ix.length; i += 3) {
      const a = [v[ix[i]! * 3]!, v[ix[i]! * 3 + 1]!, v[ix[i]! * 3 + 2]!],
        b = [v[ix[i + 1]! * 3]!, v[ix[i + 1]! * 3 + 1]!, v[ix[i + 1]! * 3 + 2]!],
        c = [v[ix[i + 2]! * 3]!, v[ix[i + 2]! * 3 + 1]!, v[ix[i + 2]! * 3 + 2]!];
      const f = cross(sub(b, a), sub(c, a));
      n = [n[0] + f[0], n[1] + f[1], n[2] + f[2]];
    }
    if (!(Math.hypot(...n) > 0)) throw new TypeError(`Object '${p.name}': '${key}' must be on a flat plane with area, its face pointing the way it opens`);
    n = unit(n);
    const along = (d: Vec3) => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < v.length; i += 3) {
        const s = v[i]! * d[0] + v[i + 1]! * d[1] + v[i + 2]! * d[2];
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
      return [lo, hi] as const;
    };
    const lay = (d: readonly number[]): Vec3 => unit(sub(d, n.map((x) => x * dot(d, n))));
    let h: Vec3;
    if (Math.abs(n[1]) < 0.7) h = lay([0, 1, 0]);
    else {
      const a = lay(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]), b = cross(n, a);
      const [al, ah] = along(a), [bl, bh] = along(b);
      h = ah - al >= bh - bl ? a : b;
    }
    const w = cross(h, n);
    const [hl, hh] = along(h), [wl, wh] = along(w), [nl, nh] = along(n);
    const width = wh - wl, height = hh - hl;
    if (!(width > 0 && height > 0) || nh - nl > 0.01 * Math.max(width, height))
      throw new TypeError(`Object '${p.name}': '${key}' must be on a flat plane with area, its face pointing the way it opens`);
    const mid = (a: number, b: number) => (a + b) / 2;
    const centre: Vec3 = [0, 1, 2].map((k) => w[k]! * mid(wl, wh) + h[k]! * mid(hl, hh) + n[k]! * mid(nl, nh)) as Vec3;
    return { centre, normal: n, axis: w, width, height };
  }

  /** The object's mesh bounds as a box in the model's frame: centre, half extents (scaled) and rotation. */
  private box(p: Placed, key: string): Box {
    const r = rigidOf(p.world);
    const { vertices: v } = this.mesh(p, key, r.scaleOnly);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < v.length; i += 3)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, v[i + k]!);
        hi[k] = Math.max(hi[k]!, v[i + k]!);
      }
    const local: Vec3 = [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
    return { centre: apply(r.rigid, local), half: [(hi[0]! - lo[0]!) / 2, (hi[1]! - lo[1]!) / 2, (hi[2]! - lo[2]!) / 2], rotation: r.rotation };
  }

  private fracture(
    p: Placed,
    what: string | null,
    bad: (key: string, want: string) => never,
    number: (key: string, test: (v: number) => boolean, want: string) => number | undefined,
  ): void {
    const key = 'margo:fracture', f = nodeTag(p.node, key);
    if (f !== 'pieces' && !(Number.isInteger(f) && (f as number) >= 2 && (f as number) <= 256)) bad(key, 'a cell count from 2 to 256, or "pieces"');
    const pattern = nodeTag(p.node, 'margo:fracturePattern');
    if (pattern !== undefined && pattern !== 'uniform' && pattern !== 'brick' && pattern !== 'radial') bad('margo:fracturePattern', '"uniform", "brick" or "radial"');
    const material = nodeTag(p.node, 'margo:fractureMaterial');
    if (material !== undefined && (typeof material !== 'string' || !material)) bad('margo:fractureMaterial', 'the name of a measured material');
    const bond = number('margo:bondStrength', (v) => v > 0, 'an impulse above 0, N s');
    if (material !== undefined && bond !== undefined) bad('margo:bondStrength', "left out beside 'margo:fractureMaterial' (the energy test reads the material, not a bond strength)");
    const density = number('margo:density', (v) => v > 0, 'above 0, kg/m^3');
    const r = rigidOf(p.world);
    const children = (Array.isArray(p.node.children) ? p.node.children : []) as number[];
    const lines = this.placed.filter((l) => l.model === p.model && nodeTag(l.node, 'margo:breakLine') !== undefined && p.parentOf(l.index) === p.index);
    const options: Record<string, unknown> = {
      ...(pattern !== undefined ? { pattern } : {}),
      ...(material !== undefined ? { criterion: 'energy', fracture: material as FractureMaterialName } : {}),
      ...(bond !== undefined ? { bondStrength: bond } : {}),
      ...(density !== undefined ? { density } : {}),
    };
    if (f === 'pieces') {
      if (lines.length) bad('margo:breakLine', 'under a part broken into cells, not into its own pieces (the pieces are the cuts)');
      const pieces = children.filter((c) => typeof p.nodes[c]?.mesh === 'number');
      if (pieces.length < 2) bad(key, '"pieces" on a part with two or more pre-cut child meshes');
      const inv = invertRigid(r.rigid);
      options.parts = {
        shape: 'convexDecomposition',
        parts: pieces.map((c) => {
          const child = this.at(p, c);
          return { shape: 'convexHull', points: Float32Array.from(this.mesh(child, key, multiplyMatrices(inv, child.world, new Float64Array(16))).vertices) };
        }),
      };
    } else {
      const local = this.mesh(p, key, r.scaleOnly);
      options.geometry = { vertices: Float32Array.from(local.vertices), indices: local.indices };
      if (lines.length) options.sites = breakLineSites(this, lines, r, local.vertices, f as number);
      else options.cellCount = f as number;
    }
    this.fractureList.push({ name: p.name, damage: what, position: apply(r.rigid, [0, 0, 0]), rotation: r.rotation, options: options as BreakableBodyOptions });
  }

  /** @internal A break line's plane in the part's own (unscaled-rotation) frame. */
  linePlane(l: Placed, inv: ArrayLike<number>): { centre: Vec3; normal: Vec3; axis: Vec3; width: number; height: number } {
    const r = this.plane(l, 'margo:breakLine');
    const o = apply(inv, [0, 0, 0]);
    return {
      centre: apply(inv, r.centre),
      normal: unit(sub(apply(inv, r.normal), o)),
      axis: unit(sub(apply(inv, r.axis), o)),
      width: r.width,
      height: r.height,
    };
  }
}

interface Box {
  readonly centre: Vec3;
  readonly half: Vec3;
  readonly rotation: Quat;
}

/** A world matrix as its rigid part (rotation and translation), its rotation, and its scale alone (for local vertices). */
function rigidOf(m: Float64Array): { rigid: Float64Array; rotation: Quat; scaleOnly: Float64Array } {
  const s: Vec3 = [Math.hypot(m[0]!, m[1]!, m[2]!), Math.hypot(m[4]!, m[5]!, m[6]!), Math.hypot(m[8]!, m[9]!, m[10]!)];
  const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
  if (det < 0) s[0] = -s[0];
  const rotation: Quat = [0, 0, 0, 1];
  rotationToQuaternion(m, rotation, s[0], s[1], s[2]);
  normalizeQuaternion(rotation, rotation);
  return {
    rotation,
    rigid: composeMatrix([m[12]!, m[13]!, m[14]!], rotation, [1, 1, 1], new Float64Array(16)),
    scaleOnly: composeMatrix([0, 0, 0], [0, 0, 0, 1], s, new Float64Array(16)),
  };
}

/** The inverse of a rigid (rotation and translation) matrix. */
function invertRigid(m: ArrayLike<number>): Float64Array {
  const r = rigidOf(Float64Array.from(m)).rigid;
  const out = new Float64Array(16);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[i * 4 + j] = r[j * 4 + i]!;
  for (let i = 0; i < 3; i++) out[12 + i] = -(out[i]! * r[12]! + out[4 + i]! * r[13]! + out[8 + i]! * r[14]!);
  out[15] = 1;
  return out;
}

/**
 * Voronoi sites for a part that must split along its break lines: on each line's plane a grid of sample points, each
 * mirrored to both sides at half the grid spacing (held inside the part), so the bisector of every mirrored pair, the
 * face between their cells, lies on the plane. About `cells` sites in all, shared between the lines.
 */
function breakLineSites(reader: AssetDamage, lines: Placed[], r: ReturnType<typeof rigidOf>, body: Float64Array, cells: number): Vec3[] {
  const inv = invertRigid(r.rigid);
  const per = Math.max(1, Math.floor(cells / (2 * lines.length)));
  const sites: Vec3[] = [];
  for (const l of lines) {
    const pl = reader.linePlane(l, inv);
    const h = cross(pl.normal, pl.axis);
    // How far the part reaches from the plane on either side: the sites stay inside it.
    let front = 0, back = 0;
    for (let i = 0; i < body.length; i += 3) {
      const s = dot(sub([body[i]!, body[i + 1]!, body[i + 2]!], pl.centre), pl.normal);
      front = Math.max(front, s);
      back = Math.max(back, -s);
    }
    // The sampled rectangle: the line's plane where the part reaches.
    const span = (d: Vec3, half: number) => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < body.length; i += 3) {
        const s = dot(sub([body[i]!, body[i + 1]!, body[i + 2]!], pl.centre), d);
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
      return [Math.max(lo, -half), Math.min(hi, half)] as const;
    };
    const [al, ah] = span(pl.axis, pl.width / 2), [hl, hh] = span(h, pl.height / 2);
    const width = ah - al, height = hh - hl;
    if (!(width > 0 && height > 0)) throw new TypeError(`Object '${l.name}': 'margo:breakLine' must be on a plane that crosses its breakable part`);
    const across = Math.max(1, Math.round(Math.sqrt((per * width) / height))), up = Math.max(1, Math.round(per / across));
    const d = Math.min(width / across, height / up) / 2, off = Math.min(d, front / 2, back / 2);
    if (!(off > 0)) throw new TypeError(`Object '${l.name}': 'margo:breakLine' must be on a plane that crosses its breakable part`);
    for (let a = 0; a < across; a++)
      for (let b = 0; b < up; b++) {
        const u = al + ((a + 0.5) / across) * width, v = hl + ((b + 0.5) / up) * height;
        const p = [0, 1, 2].map((k) => pl.centre[k]! + pl.axis[k]! * u + h[k]! * v);
        for (const sgn of [1, -1]) sites.push([0, 1, 2].map((k) => p[k]! + sgn * off * pl.normal[k]!) as Vec3);
      }
  }
  if (sites.length > 256) throw new TypeError(`'margo:fracture': its break lines need ${sites.length} cells, more than 256`);
  return sites;
}
