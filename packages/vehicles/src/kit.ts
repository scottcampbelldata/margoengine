// The shared base of Margo's vehicle generators (`vehicle-rail`, `vehicle-ship`, `vehicle-road`, `vehicle-air`,
// `vehicle-site`; docs/vehicle-library.md, "Generators"). It knows no vehicle: a class module builds a body (its parts'
// geometry, the sockets parts mount on, the panels lettering goes on, the wear causes it carries and its physical spec)
// and the kit does the rest the same way for every class:
// - reads the vehicle spec (every dimension with its provenance: measured, geometry, typical or assumed, as the rail
//   spec does), failing closed by name;
// - places library parts by id at sockets, along paths or over areas, using each part's sockets and footprint from its
//   part.json (shape-grammar style placement after Mueller et al. 2006: split, repeat and component rules), with the
//   seeded misalignment of fitted parts;
// - applies the livery (colours by role), lettering and numbers (`@margoengine/text/lettering`) and a few patched
//   panels in mismatched paint;
// - weathers everything with `./wear` (sag, dents, then the masks) seeded by the asset id plus its livery;
// - builds LOD0 to LOD2 per part (`<part>_lod<n>`, so contact intent on `_lod0` reaches every level) and an LOD3 proxy,
//   each level under the vehicle's group `<id>_lod<n>` so a level switch hands the whole car over;
// - writes the library output: the glTF (contact intent as `margo:` extras on the nodes, wear masks in COLOR_0, UVs in
//   metres for the scanned layers), asset.json, the generator input and the class's spec.
// Deterministic for a spec: the same spec gives the same bytes.
//
// Sources: P. Mueller, P. Wonka, S. Haegler, A. Ulmer, L. Van Gool, "Procedural modeling of buildings", ACM TOG 25(3),
// SIGGRAPH 2006, 614-623, https://doi.org/10.1145/1141911.1141931 (rule-based placement by repeat and component split);
// the wear sources are listed in ./wear.ts.
import { MargoError } from '@margoengine/math/errors';
import type { ExportNode, ExportScene, MaterialData } from '@margoengine/exporters';
import { exportGLB } from '@margoengine/exporters/gltf';
import { MeshBVH } from '@margoengine/bvh';
import { letterPanel, type LetteringOptions, type LetteringPanel } from '@margoengine/text/lettering';
import {
  deformForWear,
  refineForWear,
  measureWear,
  solveWear,
  WEAR_PRESETS,
  WEAR_SCANS,
  wearRandom,
  wearSeed,
  type Maintenance,
  type WearCauses,
  type WearClass,
  type WearMesh,
  type WearRecord,
  type WearSubstrate,
} from './wear.js';

type Vec3 = readonly [number, number, number];
type Mat = number[]; // 3x3 rotation, row major
const HELP = 'See https://margoengine.com/errors#vehicle-kit';
const kitError = (message: string) => new MargoError('unsupported', `${message} ${HELP}`);

/** Where a number came from, as in `margo-rail-spec` v2: measured, read off geometry, typical of the type, or assumed. */
export type SpecKind = 'measured' | 'geometry' | 'typical' | 'assumed';
/** One dimension with its provenance. `source` names an entry of the spec's `sources`. */
export interface SpecValue {
  readonly value: number | readonly number[];
  readonly unit: string;
  readonly kind: SpecKind;
  /** For measured and typical values: the key of the source it was read from. */
  readonly source?: string;
  /** For geometry values: the drawing or part it was read off. */
  readonly from?: string;
  /** For assumed values: the reasoning. */
  readonly assumed?: string;
}
/** The vehicle classes the generators cover. */
export type VehicleClass = 'rail' | 'ship' | 'road' | 'air' | 'site';
/** Colours by role, `#rrggbb` (sRGB), plus the lettering and numbers. */
export interface Livery {
  /** A name for this livery (a railway's scheme and year): part of every instance's seed. */
  readonly name: string;
  /** The road or fleet number: different numbers give different wear. */
  readonly number?: string;
  /** Role colours: `base` is required; others (`trim`, `roof`, `underframe`, `ironwork`, `lettering`, ...) as used. */
  readonly colors: Readonly<Record<string, string>>;
  /** Lines of lettering, each on a named panel of the body. */
  readonly lettering?: readonly LetteringLine[];
}
/** One line of lettering on a body panel. `{number}` in the text becomes the livery's number. */
export interface LetteringLine {
  readonly text: string;
  readonly panel: string;
  /** Letter height, metres. Default 0.8 of the panel's height. */
  readonly height?: number;
  readonly align?: 'left' | 'center' | 'right';
  /** The livery role of its colour. Default 'lettering'. */
  readonly color?: string;
}
/** How the vehicle has lived: the wear preset row, its climate and its speed in service. */
export interface VehicleWearSpec {
  readonly class: WearClass;
  readonly maintenance: Maintenance;
  /** ISO 9223 climate (temperature K, relativeHumidity 0..1, sulphurDioxide and chloride mg/(m2 day)). */
  readonly climate?: { temperature?: number; relativeHumidity?: number; sulphurDioxide?: number; chloride?: number };
  readonly speed?: number;
}
/** How a part is used: at a socket, repeated along a path, or over an area. */
export type PartUse =
  | {
      readonly part: string;
      readonly at: string;
      readonly mount?: string;
      readonly mirror?: boolean;
      readonly name?: string;
    }
  | {
      readonly part: string;
      readonly along: readonly Vec3[];
      readonly spacing: number;
      readonly mirror?: boolean;
      readonly name?: string;
    }
  | {
      readonly part: string;
      readonly fill: { readonly from: Vec3; readonly to: Vec3 };
      readonly spacing: readonly [number, number];
      readonly mirror?: boolean;
      readonly name?: string;
    };
/** The generator input (`<id>.vehicle.json`): everything needed to rebuild the asset. */
export interface VehicleSpec {
  readonly format: 'margo-vehicle-spec';
  readonly version: 1;
  readonly class: VehicleClass;
  /** Library id: letters, digits, dot, dash and underscore. */
  readonly id: string;
  readonly name: string;
  readonly modelledOn: string;
  readonly era: readonly [number, number];
  readonly region: string;
  readonly operator?: string;
  readonly sources: Readonly<Record<string, { readonly title: string; readonly url?: string; readonly read?: string }>>;
  readonly dims: Readonly<Record<string, SpecValue>>;
  readonly parts: readonly PartUse[];
  readonly livery: Livery;
  readonly wear: VehicleWearSpec;
  /** Override of the seed; default `wearSeed(id, livery name + number)`. */
  readonly seed?: number;
}

const KINDS: readonly SpecKind[] = ['measured', 'geometry', 'typical', 'assumed'];
const CLASSES: readonly VehicleClass[] = ['rail', 'ship', 'road', 'air', 'site'];
const MAINTENANCE: readonly Maintenance[] = ['well-kept', 'average', 'worn'];
const SAFE_ID = /^[A-Za-z0-9._-]+$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const vec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';

/**
 * Reads and checks a vehicle spec. Fails closed: every missing or unsourced value is named.
 * @throws MargoError (`unsupported`, with a help link) naming the field and the fix.
 */
export function parseVehicleSpec(json: unknown): VehicleSpec {
  const bad = (field: string, need: string): never => {
    throw kitError(`Vehicle spec ${field} ${need}.`);
  };
  if (!obj(json) || json.format !== 'margo-vehicle-spec' || json.version !== 1)
    bad('format', "must be { format: 'margo-vehicle-spec', version: 1, ... }");
  const s = json as Record<string, unknown>;
  if (!CLASSES.includes(s.class as VehicleClass)) bad('class', `must be one of ${CLASSES.join(', ')}`);
  if (typeof s.id !== 'string' || !SAFE_ID.test(s.id)) bad('id', 'must be letters, digits, dot, dash and underscore');
  for (const f of ['name', 'modelledOn', 'region']) if (!text(s[f])) bad(f, 'is missing; name it');
  const era = s.era;
  if (!Array.isArray(era) || era.length !== 2 || !era.every(Number.isInteger) || era[0] > era[1])
    bad('era', 'must be [first year, last year]');
  if (!obj(s.sources) || !Object.keys(s.sources).length)
    bad('sources', 'must list at least one source { title, url? }');
  for (const [k, src] of Object.entries(s.sources as Record<string, unknown>))
    if (!obj(src) || !text(src.title)) bad(`sources.${k}`, 'needs a title');
  if (!obj(s.dims)) bad('dims', 'must be an object of { value, unit, kind, source | from | assumed }');
  for (const [k, raw] of Object.entries(s.dims as Record<string, unknown>)) {
    if (!obj(raw)) bad(`dims.${k}`, 'must be { value, unit, kind }');
    const d = raw as Record<string, unknown>;
    const value = d.value;
    const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
    if (!(finite(value) || (Array.isArray(value) && value.length && value.every(finite))))
      bad(`dims.${k}.value`, 'must be a number or numbers');
    if (!text(d.unit)) bad(`dims.${k}.unit`, 'is missing');
    if (!KINDS.includes(d.kind as SpecKind)) bad(`dims.${k}.kind`, `must be one of ${KINDS.join(', ')}`);
    if (
      (d.kind === 'measured' || d.kind === 'typical') &&
      !(text(d.source) && Object.hasOwn(s.sources as object, d.source as string))
    )
      bad(`dims.${k}.source`, 'must name an entry of sources');
    if (d.kind === 'geometry' && !text(d.from)) bad(`dims.${k}.from`, 'must name the drawing or part it was read off');
    if (d.kind === 'assumed' && !text(d.assumed)) bad(`dims.${k}.assumed`, 'must give the reasoning');
  }
  if (!Array.isArray(s.parts)) bad('parts', 'must be a list (empty for none)');
  for (const [i, u] of (s.parts as unknown[]).entries()) {
    if (!obj(u) || !text(u.part)) bad(`parts[${i}].part`, 'must name a library part id');
    const rules = ['at', 'along', 'fill'].filter((r) => (u as Record<string, unknown>)[r] !== undefined);
    if (rules.length !== 1) bad(`parts[${i}]`, 'must use exactly one of at, along, fill');
    const use = u as Record<string, unknown>;
    if (use.at !== undefined && !text(use.at)) bad(`parts[${i}].at`, 'must name a body socket');
    if (
      use.along !== undefined &&
      (!Array.isArray(use.along) || use.along.length < 2 || !use.along.every(vec3) || !(Number(use.spacing) > 0))
    )
      bad(`parts[${i}].along`, 'must be two or more points with a spacing above 0');
    if (
      use.fill !== undefined &&
      (!obj(use.fill) ||
        !vec3(use.fill.from) ||
        !vec3(use.fill.to) ||
        !Array.isArray(use.spacing) ||
        use.spacing.length !== 2 ||
        !use.spacing.every((n) => n > 0))
    )
      bad(`parts[${i}].fill`, 'must be { from, to } with spacing [a, b] above 0');
  }
  const livery = s.livery;
  if (!obj(livery) || !text(livery.name) || !obj(livery.colors))
    bad('livery', 'must be { name, colors: { base, ... } }');
  const colors = (livery as Record<string, unknown>).colors as Record<string, unknown>;
  if (!HEX.test(String(colors.base))) bad('livery.colors.base', 'must be #rrggbb');
  for (const [k, c] of Object.entries(colors)) if (!HEX.test(String(c))) bad(`livery.colors.${k}`, 'must be #rrggbb');
  const lettering = (livery as Record<string, unknown>).lettering;
  if (
    lettering !== undefined &&
    (!Array.isArray(lettering) || !lettering.every((l) => obj(l) && typeof l.text === 'string' && text(l.panel)))
  )
    bad('livery.lettering', 'must be a list of { text, panel }');
  const wear = s.wear;
  if (!obj(wear) || !Object.hasOwn(WEAR_PRESETS, wear.class as string))
    bad('wear.class', `must be one of ${Object.keys(WEAR_PRESETS).join(', ')}`);
  if (!MAINTENANCE.includes((wear as Record<string, unknown>).maintenance as Maintenance))
    bad('wear.maintenance', `must be one of ${MAINTENANCE.join(', ')}`);
  if (s.seed !== undefined && !Number.isInteger(s.seed)) bad('seed', 'must be an integer');
  return s as unknown as VehicleSpec;
}

/** A frame parts mount on: a point, the part's forward and its up. */
export interface Socket {
  readonly at: Vec3;
  /** Default [1, 0, 0]. */
  readonly forward?: Vec3;
  /** Default [0, 1, 0]. */
  readonly up?: Vec3;
  /**
   * The outward normal of the body face the part mounts on (a wall's, a roof's [0, 1, 0], a floor underside's
   * [0, -1, 0]). The kit slides the part along it, up to {@link FACE_REACH}, until it meets the body face to face:
   * touching, never passing into it. Without it a part is seated along the axis its mount lies on the edge of, up to
   * {@link SEAT_REACH}.
   */
  readonly face?: Vec3;
}
/** Plain triangle geometry in metres. */
export interface KitGeometry {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}
/** What a part or body piece is drawn as: a livery role (its colour) or an explicit colour. */
export interface KitMaterial {
  /** A livery role (`base`, `roof`, `ironwork` ...) or `#rrggbb`. */
  readonly color: string;
  readonly roughness: number;
  readonly metalness?: number;
}
/** Detail class: `body` is kept at every LOD, `detail` dropped at LOD2, `fine` (rivets, bolts) dropped at LOD1. */
export type DetailClass = 'body' | 'detail' | 'fine';
/** Wear causes a part carries, in its own frame (they move with it). */
export interface PartCauses {
  readonly touch?: readonly { readonly at: Vec3; readonly radius: number }[];
  readonly wheels?: readonly { readonly at: Vec3; readonly radius: number }[];
  readonly stacks?: readonly { readonly at: Vec3; readonly width: number; readonly strength?: number }[];
}
/** A library part: its part.json and its geometry per LOD (LOD0 first; missing levels reuse the last). */
export interface PartDefinition {
  readonly id: string;
  readonly sockets: Readonly<Record<string, Socket>>;
  /** Length (forward), height (up) and width of its envelope, metres. */
  readonly footprint: Vec3;
  readonly detail: DetailClass;
  readonly substrate: WearSubstrate;
  readonly material: KitMaterial;
  readonly wear?: PartCauses;
  /** Contact intent and joints: `margo:` tags for the part's LOD0 node. */
  readonly intent?: Readonly<Record<string, string | number | boolean | readonly number[]>>;
  readonly lods: readonly KitGeometry[];
  /**
   * A part of several materials (a wooden step on iron hangers, a brass lamp with glass) split by material, each worn as
   * its own substrate. The first is the part's own `substrate` and `material` and carries its intent; together they
   * cover `lods`. A level a material is absent from has empty geometry. Absent: the whole part is one material.
   */
  readonly materials?: readonly PartMaterial[];
  /**
   * Wheelsets that turn on their own axles (a truck's): each is drawn as a child node of the part's node at its axle
   * centre, the part's node at the part's origin (its pivot), so the truck swivels and each wheelset spins
   * ({@link bindRailPose}). Their treads are also in `intent` (the part's frame), so the part still rolls as a whole for
   * the kit. Absent: the wheels, if any, are welded into `lods`.
   */
  readonly wheelsets?: readonly PartWheelset[];
}
/** A wheelset of a part: drawn as a child node of the part's node, turning on its axle. */
export interface PartWheelset {
  /** Its name (`front_axle`); drawn as `<part name>-<name>`. */
  readonly name: string;
  /** The axle's centre in the part's frame, metres: the wheelset node's origin. */
  readonly at: Vec3;
  /** The unit axle direction in the part's frame. */
  readonly axle: Vec3;
  /** Its treads as groups of four: a tread circle's centre from `at` (the part's axes) and its rolling radius. */
  readonly treads: readonly number[];
  readonly substrate: WearSubstrate;
  readonly material: KitMaterial;
  /** Geometry per LOD (LOD0 first; missing levels reuse the last), in the part's axes about `at`. */
  readonly lods: readonly KitGeometry[];
}
/** One material of a part: its substrate, how it is drawn, and its geometry per LOD (LOD0 first). */
export interface PartMaterial {
  readonly substrate: WearSubstrate;
  readonly material: KitMaterial;
  readonly lods: readonly KitGeometry[];
}
const SUBSTRATES: readonly WearSubstrate[] = [
  'painted-wood',
  'painted-steel',
  'bare-iron',
  'canvas',
  'glass',
  'brass',
  'rubber',
];
const goodMaterial = (m: unknown): m is KitMaterial =>
  obj(m) &&
  typeof m.color === 'string' &&
  typeof m.roughness === 'number' &&
  m.roughness >= 0 &&
  m.roughness <= 1 &&
  (m.metalness === undefined || (typeof m.metalness === 'number' && m.metalness >= 0 && m.metalness <= 1));
const goodGeometry = (g: KitGeometry) =>
  !!g && g.positions.length % 3 === 0 && g.normals.length === g.positions.length && g.indices.length % 3 === 0;
/**
 * Reads a part's `part.json` (`{ format: 'margo-part', version: 1, id, sockets, footprint, detail, substrate, material,
 * wear?, intent? }`) and joins its geometry (loaded from its glTF by the caller, LOD0 first).
 * @throws MargoError naming the field.
 */
export function parsePart(json: unknown, lods: readonly KitGeometry[]): PartDefinition {
  const bad = (field: string, need: string): never => {
    throw kitError(`Part ${obj(json) ? String(json.id) : '?'} ${field} ${need}.`);
  };
  if (!obj(json) || json.format !== 'margo-part' || json.version !== 1)
    bad('format', "must be { format: 'margo-part', version: 1 }");
  const p = json as Record<string, unknown>;
  if (typeof p.id !== 'string' || !SAFE_ID.test(p.id)) bad('id', 'must be letters, digits, dot, dash and underscore');
  if (!obj(p.sockets) || !Object.keys(p.sockets).length) bad('sockets', 'must name at least one socket (mount)');
  for (const [k, so] of Object.entries(p.sockets as Record<string, unknown>))
    if (
      !obj(so) ||
      !vec3(so.at) ||
      (so.forward !== undefined && !vec3(so.forward)) ||
      (so.up !== undefined && !vec3(so.up))
    )
      bad(`sockets.${k}`, 'must be { at: [x, y, z], forward?, up? }');
  if (!vec3(p.footprint) || !(p.footprint as Vec3).every((n) => n > 0))
    bad('footprint', 'must be [length, height, width] above 0');
  if (!['body', 'detail', 'fine'].includes(p.detail as string)) bad('detail', 'must be body, detail or fine');
  if (!SUBSTRATES.includes(p.substrate as WearSubstrate)) bad('substrate', 'must be a wear substrate');
  if (!goodMaterial(p.material)) bad('material', 'must be { color, roughness, metalness? }');
  if (p.intent !== undefined && (!obj(p.intent) || Object.keys(p.intent).some((k) => !k.startsWith('margo:'))))
    bad('intent', "must hold only 'margo:' tags");
  if (!Array.isArray(lods) || !lods.length) bad('geometry', 'is missing; pass its LOD0 geometry');
  for (const g of lods)
    if (!goodGeometry(g)) bad('geometry', 'must have positions and normals of equal length and whole triangles');
  if (p.materials !== undefined) {
    const list = p.materials as PartMaterial[];
    if (!Array.isArray(list) || !list.length) bad('materials', 'must list at least one material when given');
    list.forEach((m, k) => {
      if (!obj(m) || !SUBSTRATES.includes(m.substrate) || !goodMaterial(m.material))
        bad(`materials[${k}]`, 'must be { substrate, material, lods }');
      if (!Array.isArray(m.lods) || !m.lods.length || !m.lods.every(goodGeometry))
        bad(`materials[${k}].lods`, 'must be geometry per LOD, LOD0 first');
      if (!m.lods[0].indices.length) bad(`materials[${k}].lods`, 'must have triangles at LOD0');
      if (list.findIndex((o) => o.substrate === m.substrate) !== k)
        bad(`materials[${k}]`, `repeats substrate ${m.substrate}; merge them`);
    });
    if (list[0].substrate !== p.substrate) bad('materials[0]', "must be the part's own substrate");
  }
  if (p.wheelsets !== undefined) {
    const list = p.wheelsets as PartWheelset[];
    if (!Array.isArray(list) || !list.length) bad('wheelsets', 'must list at least one wheelset when given');
    list.forEach((w, k) => {
      if (
        !obj(w) ||
        typeof w.name !== 'string' ||
        !SAFE_ID.test(w.name) ||
        !vec3(w.at) ||
        !vec3(w.axle) ||
        Math.abs(Math.hypot(...w.axle) - 1) > 1e-3 ||
        !Array.isArray(w.treads) ||
        !w.treads.length ||
        w.treads.length % 4 !== 0 ||
        !w.treads.every(Number.isFinite) ||
        !SUBSTRATES.includes(w.substrate) ||
        !goodMaterial(w.material) ||
        !Array.isArray(w.lods) ||
        !w.lods.length ||
        !w.lods.every(goodGeometry) ||
        !w.lods[0].indices.length
      )
        bad(`wheelsets[${k}]`, 'must be { name, at, axle (unit), treads (groups of four), substrate, material, lods }');
      if (list.findIndex((o) => o.name === w.name) !== k) bad(`wheelsets[${k}]`, `repeats the name ${w.name}`);
    });
  }
  return { ...(p as unknown as Omit<PartDefinition, 'lods'>), lods };
}

/** Options of {@link libraryPart}: what a library part.json leaves out. Each wins over what the part says or implies. */
export interface LibraryPartOptions {
  /** Default: the part's `substrate`, else read from its glTF material names (iron, forge, steel, brass, glass, wood, paint...), the substrate with most triangles. */
  readonly substrate?: WearSubstrate;
  /** Default: the part's `material`, else a livery role by substrate (`ironwork` for metal, `base` for painted wood). */
  readonly material?: KitMaterial;
  /** Default: the part's `detail`, else `fine` under 5 cm, `detail` otherwise. */
  readonly detail?: DetailClass;
  /** Default: the part's `wear`, else a 15 cm touch zone at each socket named grip, handle, step or tread. */
  readonly wear?: PartCauses;
}
// First match wins: wood names before paint (paint_red_wood is painted wood), paint before metal (paint_cast is painted
// cast iron), bare metal names (spring, tyre) before steel. A name that matches none wears as the part's main material.
const SUBSTRATE_WORDS: readonly [RegExp, WearSubstrate][] = [
  [/wood|oak|pine|mahogany|walnut|ash|plank|timber/i, 'painted-wood'],
  [/glass|lens|pane/i, 'glass'],
  [/paint/i, 'painted-steel'],
  [/iron|forge|cast|spring|tire|tyre/i, 'bare-iron'],
  [/steel|sheet/i, 'painted-steel'],
  [/brass|bronze|copper/i, 'brass'],
  [/canvas|tarp/i, 'canvas'],
  [/rubber|hose/i, 'rubber'],
];
const ROLE: Record<WearSubstrate, KitMaterial> = {
  'painted-wood': { color: 'base', roughness: 0.55 },
  'painted-steel': { color: 'base', roughness: 0.5, metalness: 0.1 },
  'bare-iron': { color: 'ironwork', roughness: 0.7, metalness: 0.3 },
  canvas: { color: 'roof', roughness: 0.9 },
  glass: { color: 'glass', roughness: 0.08 },
  brass: { color: 'brass', roughness: 0.35, metalness: 1 },
  rubber: { color: 'ironwork', roughness: 0.9 },
};
/**
 * A part from the asset library as the generators write it: its `part.json` (`id`, `footprint: { min, max }` in metres,
 * `sockets: { name: { position, orientation } }` with orientation a unit quaternion [x, y, z, w], `placement.source`
 * naming the socket it mounts by) and its `.glb`, whose root nodes `<name>_lod0` to `_lod3` hold its levels. Primitives
 * are merged per level, node transforms applied; the `margo:` tags on `_lod0` become its intent. The part's own
 * textures are not taken: the kit paints the livery and weathers it (`@margoengine/vehicles/wear`).
 * @throws MargoError naming what is missing or cannot be read (compressed or sparse geometry, no `_lod0`, no substrate).
 */
export function libraryPart(json: unknown, glb: Uint8Array, options: LibraryPartOptions = {}): PartDefinition {
  const id = obj(json) && typeof json.id === 'string' ? json.id : '?';
  const bad = (what: string): never => {
    throw kitError(`Library part ${id}: ${what}.`);
  };
  if (!obj(json)) bad('part.json is not an object');
  const p = json as Record<string, unknown>;
  const fp = p.footprint;
  if (!obj(fp) || !vec3(fp.min) || !vec3(fp.max) || (fp.units !== undefined && fp.units !== 'm'))
    bad('footprint must be { min, max } in metres');
  const size = [0, 1, 2].map((k) => (fp as { max: Vec3 }).max[k] - (fp as { min: Vec3 }).min[k]) as unknown as Vec3;
  if (!obj(p.sockets)) bad('sockets are missing');
  const sockets: Record<string, Socket> = {};
  for (const [name, s] of Object.entries(p.sockets as Record<string, unknown>)) {
    const q =
      obj(s) && Array.isArray(s.orientation) && s.orientation.length === 4 ? (s.orientation as number[]) : [0, 0, 0, 1];
    if (!obj(s) || !vec3(s.position) || !q.every(Number.isFinite) || Math.abs(Math.hypot(...q) - 1) > 1e-3)
      bad(`socket ${name} must be { position: [x, y, z], orientation: unit [x, y, z, w] }`);
    const [x, y, z, w] = q,
      turn = (v: Vec3): Vec3 => {
        // v + 2w (q x v) + 2 q x (q x v)
        const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
        return [
          v[0] + w * t[0] + (y * t[2] - z * t[1]),
          v[1] + w * t[1] + (z * t[0] - x * t[2]),
          v[2] + w * t[2] + (x * t[1] - y * t[0]),
        ];
      };
    sockets[name] = { at: (s as { position: Vec3 }).position, forward: turn([1, 0, 0]), up: turn([0, 1, 0]) };
  }
  const source = obj(p.placement) && typeof p.placement.source === 'string' ? p.placement.source : 'mount';
  if (!sockets[source]) bad(`it mounts by socket '${source}', which it does not declare`);
  sockets.mount ??= sockets[source];
  // The glb: JSON and BIN chunks, then each `_lod<n>` root node's mesh, merged.
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (glb.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a)
    bad('its .glb is not a binary glTF');
  const jsonLength = view.getUint32(12, true),
    doc = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength))) as Record<string, any>,
    at = 20 + jsonLength,
    bin =
      at + 8 <= glb.length && view.getUint32(at + 4, true) === 0x004e4942
        ? glb.subarray(at + 8, at + 8 + view.getUint32(at, true))
        : bad('its .glb has no BIN chunk');
  if (doc.extensionsRequired?.length)
    bad(`its .glb requires ${doc.extensionsRequired.join(', ')}; export it uncompressed`);
  const read = (index: number, width: number, float: boolean): number[] => {
    const a = doc.accessors?.[index],
      v = doc.bufferViews?.[a?.bufferView];
    if (!a || !v || a.sparse) bad(`accessor ${index} cannot be read (missing, sparse or without a buffer view)`);
    const sizes: Record<number, number> = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 },
      bytes = sizes[a.componentType];
    if (!bytes || (float && a.componentType !== 5126) || (!float && a.componentType === 5126))
      bad(`accessor ${index} has component type ${a.componentType}`);
    const data = new DataView(bin.buffer, bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0)),
      stride = v.byteStride ?? width * bytes,
      out: number[] = [];
    for (let i = 0; i < a.count; i++)
      for (let c = 0; c < width; c++) {
        const o = i * stride + c * bytes;
        out.push(
          bytes === 4
            ? float
              ? data.getFloat32(o, true)
              : data.getUint32(o, true)
            : bytes === 2
              ? data.getUint16(o, true)
              : data.getUint8(o),
        );
      }
    return out;
  };
  type Group = { positions: number[]; normals: number[]; indices: number[] };
  const levels: KitGeometry[] = [],
    weight = new Map<WearSubstrate, number>(),
    // Per level, the geometry of each substrate its material names name ('' for names that name none).
    grouped: Map<WearSubstrate | '', Group>[] = [];
  let intent: Record<string, string | number | boolean | readonly number[]> | undefined,
    main: string | undefined,
    rolling: Record<string, unknown> | undefined,
    axle: number[] | undefined;
  const treads: number[] = [];
  // Each node's transform in the file's frame (its parents' applied), column-major. A part is often several nodes per
  // level (a truck's frame and its two wheelsets, a brake staff and its wheel): every `_lod<n>` mesh node is merged.
  const nodes: Record<string, any>[] = doc.nodes ?? [],
    parent = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c: number) => parent.set(c, i)));
  const localOf = (n: Record<string, any>): number[] => {
    if (Array.isArray(n.matrix)) return n.matrix;
    const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1],
      [a, b, c] = n.scale ?? [1, 1, 1],
      [tx, ty, tz] = n.translation ?? [0, 0, 0];
    return [
      (1 - 2 * (y * y + z * z)) * a,
      2 * (x * y + z * w) * a,
      2 * (x * z - y * w) * a,
      0,
      2 * (x * y - z * w) * b,
      (1 - 2 * (x * x + z * z)) * b,
      2 * (y * z + x * w) * b,
      0,
      2 * (x * z + y * w) * c,
      2 * (y * z - x * w) * c,
      (1 - 2 * (x * x + y * y)) * c,
      0,
      tx,
      ty,
      tz,
      1,
    ];
  };
  const mul4 = (p: number[], q: number[]) =>
    Array.from({ length: 16 }, (_, k) =>
      [0, 1, 2, 3].reduce((sum, j) => sum + p[j * 4 + (k % 4)] * q[Math.floor(k / 4) * 4 + j], 0),
    );
  const worldOf = (i: number, seen = 0): number[] => {
    if (seen > nodes.length) bad('its node hierarchy has a cycle');
    const up = parent.get(i);
    return up === undefined ? localOf(nodes[i]) : mul4(worldOf(up, seen + 1), localOf(nodes[i]));
  };
  // Wheelsets beside a frame (a truck's `_front_axle_lod<n>` beside its `_lod<n>`) stay their own geometry, about their
  // axle centres, so the truck can swivel and each wheelset spin; a part that is only wheelsets stays one piece.
  const lod0Mesh = nodes.filter((n) => n.mesh !== undefined && /_lod0$/.test(n.name ?? ''));
  const wheelNames = new Set(
    lod0Mesh.filter((n) => n.extras?.['margo:contact'] === 'rolling').map((n) => String(n.name).slice(0, -5)),
  );
  if (!lod0Mesh.some((n) => !wheelNames.has(String(n.name).slice(0, -5)))) wheelNames.clear();
  const wheels = new Map<
    string,
    { at: Vec3; axle: Vec3; treads: number[]; weight: Map<WearSubstrate, number>; levels: Group[] }
  >();
  for (let level = 0; level < 4; level++) {
    const found = nodes
      .map((n, i) => [n, i] as const)
      .filter(([n]) => n.mesh !== undefined && new RegExp(`_lod${level}$`).test(n.name ?? ''));
    if (!found.length) {
      if (level === 0) bad('its .glb has no node named <name>_lod0 with a mesh');
      break;
    }
    const positions: number[] = [],
      normals: number[] = [],
      indices: number[] = [],
      groups = new Map<WearSubstrate | '', Group>();
    grouped.push(groups);
    for (const [node, nodeIndex] of found) {
      const m = worldOf(nodeIndex);
      if (!m.every(Number.isFinite)) bad(`node ${node.name} has a transform that is not finite`);
      // Normals by the inverse transpose; a mirroring transform (negative determinant) reverses the winding.
      const c00 = m[5] * m[10] - m[6] * m[9],
        c01 = m[6] * m[8] - m[4] * m[10],
        c02 = m[4] * m[9] - m[5] * m[8];
      const c10 = m[2] * m[9] - m[1] * m[10],
        c11 = m[0] * m[10] - m[2] * m[8],
        c12 = m[1] * m[8] - m[0] * m[9];
      const c20 = m[1] * m[6] - m[2] * m[5],
        c21 = m[2] * m[4] - m[0] * m[6],
        c22 = m[0] * m[5] - m[1] * m[4];
      const det = m[0] * c00 + m[1] * c01 + m[2] * c02;
      if (!(Math.abs(det) > 1e-12)) bad(`node ${node.name} has a degenerate (zero-scale) transform`);
      const wheelName = String(node.name).replace(/_lod\d+$/, '');
      let wheel = wheelNames.has(wheelName) ? wheels.get(wheelName) : undefined;
      if (wheelNames.has(wheelName) && !wheel) {
        if (level !== 0) bad(`wheelset ${wheelName} has no _lod0`);
        wheels.set(wheelName, (wheel = { at: [m[12], m[13], m[14]], axle: [1, 0, 0], treads: [], weight: new Map(), levels: [] }));
      }
      // A wheelset's geometry is about its axle centre (its LOD0 node's origin), in the part's axes.
      const own = wheel ? (wheel.levels[level] ??= { positions: [], normals: [], indices: [] }) : undefined,
        shift = wheel ? wheel.at : [0, 0, 0];
      for (const prim of doc.meshes?.[node.mesh]?.primitives ?? []) {
        if ((prim.mode ?? 4) !== 4) bad(`a primitive of ${node.name} is not triangles`);
        if (prim.attributes?.POSITION === undefined || prim.attributes?.NORMAL === undefined)
          bad(`a primitive of ${node.name} has no POSITION or NORMAL`);
        const pos = read(prim.attributes.POSITION, 3, true),
          nrm = read(prim.attributes.NORMAL, 3, true),
          idx =
            prim.indices === undefined
              ? Array.from({ length: pos.length / 3 }, (_, i) => i)
              : read(prim.indices, 1, false),
          name = String(doc.materials?.[prim.material]?.name ?? ''),
          found = SUBSTRATE_WORDS.find(([re]) => re.test(name))?.[1] ?? '';
        let group = own ? undefined : groups.get(found);
        if (!own && !group) groups.set(found, (group = { positions: [], normals: [], indices: [] }));
        const outs: Group[] = own ? [own] : [{ positions, normals, indices }, group!],
          bases = outs.map((o) => o.positions.length / 3);
        for (let i = 0; i < pos.length; i += 3) {
          const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]],
            [a, b, c] = [nrm[i], nrm[i + 1], nrm[i + 2]];
          const n = [
              (c00 * a + c01 * b + c02 * c) / det,
              (c10 * a + c11 * b + c12 * c) / det,
              (c20 * a + c21 * b + c22 * c) / det,
            ], // float division: inverse transpose
            l = Math.hypot(n[0], n[1], n[2]) || 1;
          for (const o of outs) {
            o.positions.push(
              m[0] * x + m[4] * y + m[8] * z + m[12] - shift[0],
              m[1] * x + m[5] * y + m[9] * z + m[13] - shift[1],
              m[2] * x + m[6] * y + m[10] * z + m[14] - shift[2],
            );
            o.normals.push(n[0] / l, n[1] / l, n[2] / l);
          }
        }
        for (let t = 0; t < idx.length; t += 3) {
          const tri = det < 0 ? [idx[t], idx[t + 2], idx[t + 1]] : [idx[t], idx[t + 1], idx[t + 2]];
          for (const i of tri) outs.forEach((o, j) => o.indices.push(i + bases[j]));
        }
        const tally = wheel ? wheel.weight : weight;
        if (level === 0 && found) tally.set(found, (tally.get(found) ?? 0) + idx.length / 3);
      }
      if (level === 0 && obj(node.extras)) {
        const tags = Object.fromEntries(Object.entries(node.extras).filter(([k]) => k.startsWith('margo:')));
        if (tags['margo:contact'] === 'rolling') {
          // A wheelset welded into the part: its treads and axle in the part's frame.
          const t = tags['margo:treads'] as number[],
            a = Array.isArray(tags['margo:axle']) ? (tags['margo:axle'] as number[]) : [1, 0, 0];
          if (!Array.isArray(t) || !t.length || t.length % 4 || !t.every(Number.isFinite))
            bad(`rolling node ${node.name} needs margo:treads as groups of four numbers`);
          for (let k = 0; k < t.length; k += 4)
            treads.push(
              ...[0, 1, 2].map((r) => m[r] * t[k] + m[4 + r] * t[k + 1] + m[8 + r] * t[k + 2] + m[12 + r]),
              t[k + 3],
            );
          const turned = [0, 1, 2].map((r) => m[r] * a[0] + m[4 + r] * a[1] + m[8 + r] * a[2]),
            l = Math.hypot(...turned);
          axle = turned.map((x) => Math.round((x / l) * 1e6) / 1e6);
          rolling = tags;
          if (wheel) {
            wheel.axle = axle as unknown as Vec3;
            for (let k = 0; k < t.length; k += 4)
              wheel.treads.push(
                ...[0, 1, 2].map((r) => Math.round((m[r] * t[k] + m[4 + r] * t[k + 1] + m[8 + r] * t[k + 2]) * 1e6) / 1e6),
                t[k + 3],
              );
          }
        } else if (!main || String(node.name).length < main.length) {
          // The part's own node (the shortest name: arch_bar_truck_lod0 before its _front_axle_lod0 and joints).
          main = String(node.name);
          intent = Object.keys(tags).length ? (tags as typeof intent) : undefined;
        }
      }
    }
    if (!indices.length) bad(`${found[0][0].name} has no triangles`);
    levels.push({ positions, normals, indices });
  }
  const ranked = [...weight].sort((a, b) => b[1] - a[1]).map(([s]) => s),
    given = options.substrate ?? (p.substrate as WearSubstrate | undefined);
  const substrate =
    given ?? ranked[0] ?? bad('no substrate: none in part.json, none in its material names; pass options.substrate');
  const material = options.material ?? (p.material as KitMaterial | undefined) ?? ROLE[substrate];
  // Several substrates by name and none given: each wears as its own (names that name none go with the main one).
  let materials: PartMaterial[] | undefined;
  if (!given && ranked.length > 1) {
    // Appends by loop: a spread of a whole truck's arrays overflows the call stack.
    const append = (into: Group, g: Group) => {
      const base = into.positions.length / 3;
      for (const v of g.positions) into.positions.push(v);
      for (const v of g.normals) into.normals.push(v);
      for (const i of g.indices) into.indices.push(i + base);
    };
    const pick = (groups: Map<WearSubstrate | '', Group>, s: WearSubstrate): KitGeometry => {
      const own = [groups.get(s), ...(s === substrate ? [groups.get('')] : [])].filter((g): g is Group => !!g),
        out: Group = { positions: [], normals: [], indices: [] };
      for (const g of own) append(out, g);
      return out;
    };
    // A level's substrate that LOD0 does not have goes with the main one.
    for (const groups of grouped.slice(1))
      for (const [s, g] of [...groups])
        if (s && !ranked.includes(s)) {
          const into = groups.get('') ?? { positions: [], normals: [], indices: [] };
          append(into, g);
          groups.set('', into), groups.delete(s);
        }
    materials = ranked.map((s) => ({
      substrate: s,
      material: s === substrate ? material : ROLE[s],
      lods: grouped.map((g) => pick(g, s)),
    }));
  }
  // Wheelsets welded into the part (a truck's frame and axles merged): the whole part rolls on their treads, so its
  // own contact gives way to theirs; its other tags (mass, collider) stay.
  if (rolling) {
    const kept = Object.entries(intent ?? {}).filter(([k]) => !/^margo:(contact|treads$|axle$|joint)/.test(k));
    intent = {
      ...Object.fromEntries(kept),
      'margo:collider': 'mesh',
      'margo:contact': 'rolling',
      'margo:contactSurface':
        typeof rolling['margo:contactSurface'] === 'string' ? rolling['margo:contactSurface'] : 'rail',
      ...(typeof rolling['margo:contactTargetModel'] === 'string'
        ? { 'margo:contactTargetModel': rolling['margo:contactTargetModel'] }
        : {}),
      'margo:treads': treads.map((x) => Math.round(x * 1e6) / 1e6),
      'margo:axle': axle!,
    } as typeof intent;
  }
  // Each wheelset wears as the substrate with most of its triangles, named without the part's own prefix.
  const prefix = main ? main.replace(/_lod0$/, '') + '_' : '';
  const wheelsets: PartWheelset[] = [...wheels].map(([name, w]) => {
    const own = [...w.weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'bare-iron';
    return {
      name: prefix && name.startsWith(prefix) ? name.slice(prefix.length) : name,
      at: w.at.map((x) => Math.round(x * 1e6) / 1e6) as unknown as Vec3,
      axle: w.axle,
      treads: w.treads,
      substrate: own,
      material: ROLE[own],
      lods: w.levels.filter((g): g is Group => !!g),
    };
  });
  const touch = Object.entries(sockets)
    .filter(([name]) => name !== 'mount' && /grip|handle|step|tread/i.test(name))
    .map(([, s]) => ({ at: s.at, radius: 0.15 }));
  return parsePart(
    {
      format: 'margo-part',
      version: 1,
      id: p.id,
      sockets,
      footprint: size.map((n) => Math.max(n, 0.001)),
      detail: options.detail ?? p.detail ?? (Math.max(...size) < 0.05 ? 'fine' : 'detail'),
      substrate,
      material,
      ...((options.wear ?? p.wear) ? { wear: options.wear ?? p.wear } : touch.length ? { wear: { touch } } : {}),
      ...(intent ? { intent } : {}),
      ...(materials ? { materials } : {}),
      ...(wheelsets.length ? { wheelsets } : {}),
    },
    levels,
  );
}

/** A body piece from a class module. */
export interface BodyPiece {
  readonly name: string;
  readonly geometry: KitGeometry;
  /** Lower levels, LOD1 then LOD2; missing levels reuse the last given. */
  readonly lods?: readonly KitGeometry[];
  readonly material: KitMaterial;
  readonly substrate: WearSubstrate;
  readonly detail?: DetailClass;
  /**
   * Sags with the body, each vertex by the sag where it is. Default true: a piece's trim, glass, doors and ironwork sit
   * on the shell along the whole car, so dropping one by the sag at its centre moved the car-end details by the
   * mid-span sag into the walls and frame they sit on (KB-KIT-OVERLAP1). `false` keeps a piece rigid, dropped by the sag
   * at its centre, as parts are.
   */
  readonly flex?: boolean;
  /**
   * Bears on the trucks: supported on their `bogie` surface (the frame of a car whose truss rods hang lower). Default:
   * the body's lowest piece.
   */
  readonly bears?: boolean;
  readonly intent?: Readonly<Record<string, string | number | boolean | readonly number[]>>;
}
/** What a class module hands the kit. */
export interface VehicleBody {
  readonly pieces: readonly BodyPiece[];
  readonly sockets: Readonly<Record<string, Socket>>;
  /** Flat panels for lettering and patches, named (`letterboard_left`, `tender_side`, `side_left_lower` ...). */
  readonly panels: Readonly<Record<string, LetteringPanel & { readonly substrate?: WearSubstrate }>>;
  /** Wear causes the body itself carries (a stack on the body, steps moulded in). */
  readonly causes?: PartCauses & { readonly forward?: Vec3; readonly up?: Vec3 };
  /** The class's physical spec (`margo-rail-spec` for rail), written as `<id>.spec.json`. */
  readonly spec?: unknown;
}
/** Options of {@link buildVehicle}. */
export interface BuildVehicleOptions {
  readonly body: VehicleBody;
  /** Looks up a library part by id. */
  readonly parts: (id: string) => PartDefinition | undefined;
  /** The font the livery's lettering is painted in. Required when the livery has lettering. */
  readonly font?: LetteringOptions['font'];
  /** Longest edge on LOD0, metres, so wear masks have vertices to live on. Default 0.08. */
  readonly detail?: number;
  readonly signal?: AbortSignal;
}
/** What {@link buildVehicle} made. */
export interface VehicleBuild {
  readonly id: string;
  readonly scene: ExportScene;
  readonly glb: Uint8Array;
  /** asset.json */
  readonly asset: Record<string, unknown>;
  readonly wear: WearRecord;
  readonly report: {
    readonly instances: number;
    readonly triangles: readonly [number, number, number, number];
    readonly condensed: readonly { readonly panel: string; readonly factor: number }[];
    readonly patches: number;
    readonly dents: number;
  };
  /** The files of the asset's library folder, by name. */
  readonly files: Readonly<Record<string, Uint8Array | string>>;
  /** The vehicle's running gear, for posing it ({@link bindRailPose}): present when a part has its own wheelsets. */
  readonly rig?: VehicleRig;
}
/** The nodes a pose moves, in the vehicle's frame (metres; the kit's +x forward, +y up, +z right). */
export interface VehicleRig {
  /** Each truck, front first: its node name (drawn `<node>_lod0` to `_lod2`), at its pivot. */
  readonly trucks: readonly {
    readonly node: string;
    readonly pivot: Vec3;
    /** Its wheelsets, children of its node: node name, axle centre (the vehicle's frame), unit axle, wheel radius. */
    readonly wheelsets: readonly { readonly node: string; readonly at: Vec3; readonly axle: Vec3; readonly radius: number }[];
  }[];
  /** The point of the vehicle at rail level midway between its end trucks' pivots: a rail pose's body origin. */
  readonly origin: Vec3;
}

// --- small maths -------------------------------------------------------------------------------------------------
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crs = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > 0)) throw kitError('A socket direction is zero; give forward and up as non-zero vectors.');
  return [a[0] / l, a[1] / l, a[2] / l];
};
/** Rows of the frame (forward, up, side) with up made square to forward. */
function frame(s: Socket): Mat {
  const f = unit(s.forward ?? [1, 0, 0]);
  const u0 = s.up ?? [0, 1, 0],
    u = unit([u0[0] - f[0] * dot(u0, f), u0[1] - f[1] * dot(u0, f), u0[2] - f[2] * dot(u0, f)]),
    z = crs(f, u);
  // Columns are f, u, z: R maps local (x forward, y up, z side) to the frame.
  return [f[0], u[0], z[0], f[1], u[1], z[1], f[2], u[2], z[2]];
}
const mul = (a: Mat, b: Mat): Mat => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
};
const transpose = (a: Mat): Mat => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
const apply = (m: Mat, v: ArrayLike<number>, i = 0): Vec3 => [
  m[0] * v[i] + m[1] * v[i + 1] + m[2] * v[i + 2],
  m[3] * v[i] + m[4] * v[i + 1] + m[5] * v[i + 2],
  m[6] * v[i] + m[7] * v[i + 1] + m[8] * v[i + 2],
];
const rotAbout = (axis: Vec3, deg: number): Mat => {
  const [x, y, z] = unit(axis),
    a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a),
    t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
  ];
};
const MIRROR: Mat = [1, 0, 0, 0, 1, 0, 0, 0, -1];
/** One placed part: rotation (with any mirror) and translation, vehicle space. */
interface Placement {
  readonly part: PartDefinition;
  readonly name: string;
  readonly r: Mat;
  readonly t: Vec3;
  /** The part's mount point, in its own frame. */
  readonly mount: Vec3;
  /** Its socket's face normal, in vehicle space. */
  readonly face?: Vec3;
}
/**
 * The axis a part's mount sits on the edge of (a grab iron's feet plane, a smokejack's base): the axis, how far in from
 * the edge the mount lies as a share of the part's extent on it, and the side of the mount its geometry lies on.
 */
function mountAxis(p: PartDefinition, mount: Vec3): { axis: number; edge: number; side: 1 | -1 } {
  const g = p.lods[0].positions,
    lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < g.length; k += 3)
    for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], g[k + c])), (hi[c] = Math.max(hi[c], g[k + c]));
  let axis = 1,
    edge = Infinity;
  for (let c = 0; c < 3; c++) {
    const e = Math.min(Math.abs(mount[c] - lo[c]), Math.abs(hi[c] - mount[c])) / Math.max(hi[c] - lo[c], 1e-6);
    if (e < edge) (edge = e), (axis = c);
  }
  return { axis, edge, side: (lo[axis] + hi[axis]) / 2 >= mount[axis] ? 1 : -1 };
}
/** How far a fitted part with no socket face is moved onto the body face it mounts to, at most, metres. */
export const SEAT_REACH = 0.05;
/** How far a part on a socket with a `face` is moved along it to meet the body, at most, metres. */
export const FACE_REACH = 0.3;
/** A mount within this share of its part's extent from the part's edge is a mounting face the part is seated on. */
const SEAT_EDGE = 0.1;
/** Whether triangles a and b (corners as 9 numbers) pass through each other, not merely touch (Moller 1997 interval test). */
function trianglesCross(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  const corner = (t: ArrayLike<number>, i: number): Vec3 => [t[3 * i], t[3 * i + 1], t[3 * i + 2]];
  const A = [0, 1, 2].map((i) => corner(a, i)),
    B = [0, 1, 2].map((i) => corner(b, i));
  const sub3 = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const na = crs(sub3(A[1], A[0]), sub3(A[2], A[0])),
    nb = crs(sub3(B[1], B[0]), sub3(B[2], B[0]));
  const span = (face: Vec3[], plane: Vec3, n: Vec3, axis: number): [number, number] | null => {
    const d = face.map((p) => dot(sub3(p, plane), n));
    if (Math.min(...d) >= 0 || Math.max(...d) <= 0) return null;
    const hits: number[] = [];
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      if (d[i] === 0) hits.push(face[i][axis]);
      if (d[i] * d[j] < 0) hits.push(face[i][axis] + ((face[j][axis] - face[i][axis]) * d[i]) / (d[i] - d[j]));
    }
    return [Math.min(...hits), Math.max(...hits)];
  };
  const line = crs(na, nb).map(Math.abs),
    largest = Math.max(...line);
  if (!(largest > 0)) return false;
  const axis = line.indexOf(largest),
    s = span(A, B[0], nb, axis),
    t = span(B, A[0], na, axis);
  return !!s && !!t && Math.min(s[1], t[1]) > Math.max(s[0], t[0]);
}
/**
 * Seats each fitted part on the body face to face (KB-RAILBODY-SOCKETS1, KB-KIT-OVERLAP1): along its socket's `face`
 * (up to FACE_REACH), else along the axis its mount lies on the edge of (SEAT_EDGE, up to SEAT_REACH), the part is
 * slid to where its geometry meets the body's without passing into it: the boundary between passing in and standing
 * clear, found by bisection on the exact triangle test (Moller, "A Fast Triangle-Triangle Intersection Test", JGT 2(2),
 * 1997) over a bounding volume hierarchy. A part that meets nothing within its reach is left where its socket put it,
 * so the contact check still refuses a wrong socket; one that cannot be cleared of the body within its reach throws.
 * Fine and rolling parts are not moved. `body` is the sagged body (its pieces, lettering and patches), `parts` each
 * placement's drawn geometry in vehicle space, moved in place. Returns each placement's move.
 */
function seatParts(
  placements: readonly Placement[],
  body: readonly { positions: ArrayLike<number>; indices: ArrayLike<number> }[],
  parts: readonly (readonly { positions: Float32Array; indices: ArrayLike<number> }[])[],
): Vec3[] {
  const merge = (list: readonly { positions: ArrayLike<number>; indices: ArrayLike<number> }[]) => {
    let n = 0,
      m = 0;
    for (const g of list) (n += g.positions.length), (m += g.indices.length);
    const positions = new Float32Array(n),
      indices = new Uint32Array(m);
    n = m = 0;
    for (const g of list) {
      positions.set(g.positions, n);
      for (let k = 0; k < g.indices.length; k++) indices[m + k] = g.indices[k] + n / 3;
      (n += g.positions.length), (m += g.indices.length);
    }
    return { positions, indices };
  };
  const shell = merge(body),
    tree = MeshBVH.build(shell);
  const tri = (g: { positions: ArrayLike<number>; indices: ArrayLike<number> }, f: number, o: Vec3, out: Float64Array) => {
    for (let j = 0; j < 3; j++)
      for (let c = 0; c < 3; c++) out[3 * j + c] = g.positions[3 * g.indices[3 * f + j] + c] + o[c];
  };
  return placements.map((pl, i) => {
    const part = pl.part,
      contact = part.intent?.['margo:contact'];
    const none: Vec3 = [0, 0, 0];
    if (part.detail === 'fine' || (contact !== undefined && contact !== 'attached') || !parts[i].length) return none;
    let d: Vec3, reach: number;
    if (pl.face) (d = [-pl.face[0], -pl.face[1], -pl.face[2]]), (reach = FACE_REACH);
    else {
      const { axis, edge, side } = mountAxis(part, pl.mount);
      if (edge > SEAT_EDGE) return none;
      // d: the seating direction in vehicle space, from the part's bulk towards its mount and on into the body.
      d = unit(apply(pl.r, [0, 1, 2].map((c) => (c === axis ? -side : 0))));
      reach = SEAT_REACH;
    }
    const mine = merge(parts[i]),
      own = MeshBVH.build(mine),
      a = new Float64Array(9),
      b = new Float64Array(9);
    // Whether the part, moved s metres along d, passes into the body.
    const crosses = (s: number) => {
      const o: Vec3 = [d[0] * s, d[1] * s, d[2] * s];
      return tree.intersectsBVH(own, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, o[0], o[1], o[2], 1], (fa, fb) => {
        tri(shell, fa, none, a);
        tri(mine, fb, o, b);
        return trianglesCross(a, b);
      });
    };
    // Stepping from the socket: out to the nearest place it stands clear (it may pass into the body there), or in to
    // the first place it meets the body (a hollow body can lie behind its face); then the boundary between the two.
    const step = reach / 60;
    let clear = NaN,
      into = NaN;
    if (crosses(0)) {
      for (let k = 1; k <= 60 && !(clear === clear); k++) if (!crosses(-step * k)) (clear = -step * k), (into = clear + step);
      if (!(clear === clear))
        throw kitError(
          `Part ${part.id} (${pl.name}) passes into the body wherever it is slid within ${reach} m out from its socket; move the socket.`,
        );
    } else {
      for (let k = 1; k <= 60 && !(into === into); k++) if (crosses(step * k)) (into = step * k), (clear = into - step);
      if (!(into === into)) return none; // meets nothing within reach
    }
    for (let k = 0; k < 24; k++) {
      const mid = (clear + into) / 2;
      if (crosses(mid)) into = mid;
      else clear = mid;
    }
    const s = clear - 1e-5;
    const move: Vec3 = [d[0] * s, d[1] * s, d[2] * s];
    for (const g of parts[i])
      for (let k = 0; k < g.positions.length; k += 3) for (let c = 0; c < 3; c++) g.positions[k + c] += move[c];
    return move;
  });
}
/**
 * Splits a mesh's triangles at the planes `forward . p = origin + k h` (every integer k), so no triangle spans one: each
 * triangle's part in each slab, in its boundary order and winding, fanned (it is convex). A cut point is made once per
 * edge and plane and shared by the triangles on that edge, so the result has no T-junctions. Normals and UVs are
 * interpolated along the cut edge.
 */
function sliceAlong<G extends { positions: ArrayLike<number>; normals: ArrayLike<number>; uvs?: ArrayLike<number>; indices: ArrayLike<number> }>(
  g: G,
  forward: Vec3,
  origin: number,
  h: number,
): G {
  const pos = Array.from(g.positions),
    nor = Array.from(g.normals),
    U = g.uvs,
    uv = U ? Array.from(U) : [],
    idx: number[] = [],
    cuts = new Map<string, number>();
  const at = (v: number) => (pos[3 * v] * forward[0] + pos[3 * v + 1] * forward[1] + pos[3 * v + 2] * forward[2] - origin) / h; // float division: in slab widths
  const cut = (a: number, b: number, plane: number) => {
    const key = a < b ? `${a},${b},${plane}` : `${b},${a},${plane}`;
    let m = cuts.get(key);
    if (m === undefined) {
      const sa = at(a),
        t = (plane - sa) / (at(b) - sa); // float division: edge parameter
      m = pos.length / 3;
      for (let c = 0; c < 3; c++)
        pos.push(pos[3 * a + c] + (pos[3 * b + c] - pos[3 * a + c]) * t), nor.push(nor[3 * a + c] + (nor[3 * b + c] - nor[3 * a + c]) * t);
      if (U) for (let c = 0; c < 2; c++) uv.push(uv[2 * a + c] + (uv[2 * b + c] - uv[2 * a + c]) * t);
      cuts.set(key, m);
    }
    return m;
  };
  for (let f = 0; f < g.indices.length; f += 3) {
    const v = [g.indices[f], g.indices[f + 1], g.indices[f + 2]],
      s = v.map(at),
      lo = Math.floor(Math.min(...s)),
      hi = Math.ceil(Math.max(...s));
    if (hi - lo <= 1) {
      idx.push(...v);
      continue;
    }
    for (let k = lo; k < hi; k++) {
      const ring: number[] = [];
      for (let e = 0; e < 3; e++) {
        const a = v[e],
          b = v[(e + 1) % 3],
          sa = s[e],
          sb = s[(e + 1) % 3];
        if (sa >= k && sa <= k + 1) ring.push(a);
        // The slab's planes this edge passes strictly through, in order from a to b.
        const planes = (sb > sa ? [k, k + 1] : [k + 1, k]).filter((q) => (q - sa) * (q - sb) < 0);
        for (const q of planes) ring.push(cut(a, b, q));
      }
      for (let i = 1; i + 1 < ring.length; i++) if (ring[0] !== ring[i] && ring[i] !== ring[i + 1] && ring[0] !== ring[i + 1]) idx.push(ring[0], ring[i], ring[i + 1]);
    }
  }
  return {
    ...g,
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nor),
    ...(U ? { uvs: Float32Array.from(uv) } : {}),
    indices: Uint32Array.from(idx),
  };
}
function transformGeometry(
  g: KitGeometry,
  r: Mat,
  t: Vec3,
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const n = g.positions.length / 3,
    positions = new Float32Array(n * 3),
    normals = new Float32Array(n * 3),
    det = r[0] * (r[4] * r[8] - r[5] * r[7]) - r[1] * (r[3] * r[8] - r[5] * r[6]) + r[2] * (r[3] * r[7] - r[4] * r[6]);
  for (let i = 0; i < n; i++) {
    const p = apply(r, g.positions, i * 3),
      q = apply(r, g.normals, i * 3);
    positions.set([p[0] + t[0], p[1] + t[1], p[2] + t[2]], i * 3);
    normals.set(q, i * 3);
  }
  const indices = Uint32Array.from(g.indices);
  if (det < 0)
    for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions, normals, indices };
}

/** Places every part use of `spec` on `body` (sockets, paths, areas), checking footprints. */
export function placeParts(
  spec: Pick<VehicleSpec, 'parts'>,
  body: Pick<VehicleBody, 'sockets'>,
  parts: (id: string) => PartDefinition | undefined,
  options: { seed: number; misalign: number },
): Placement[] {
  const random = wearRandom(options.seed ^ 0x68e31da4),
    out: Placement[] = [];
  // A worn fitting is turned on its mounting face, never lifted off it: the twist is about the face's normal, the part's
  // axis on which its mount sits at the edge of its geometry (a grab iron's feet plane, a smokejack's base).
  const jitter = (p: PartDefinition, r: Mat, mount: Vec3): Mat => {
    if (p.detail !== 'detail' || !(options.misalign > 0)) return r;
    const twist = (random() * 2 - 1) * options.misalign;
    random(); // the tilt this once drew, kept so later parts draw as before
    const { axis } = mountAxis(p, mount);
    const normal = apply(
      r,
      [0, 1, 2].map((c) => (c === axis ? 1 : 0)),
    );
    return mul(rotAbout(normal, twist), r);
  };
  for (const [i, use] of spec.parts.entries()) {
    const part = parts(use.part);
    if (!part) throw kitError(`Part ${use.part} (parts[${i}]) is not in the part library; add it or fix the id.`);
    const mount = part.sockets[('mount' in use && use.mount) || 'mount'];
    if (!mount)
      throw kitError(
        `Part ${part.id} has no socket '${('mount' in use && use.mount) || 'mount'}'; declare it in its part.json.`,
      );
    const local = frame(mount),
      base = use.name ?? `${part.id}-${i}`;
    const put = (host: Socket, suffix: string) => {
      const hf = frame(host);
      const r = jitter(part, mul(hf, transpose(local)), mount.at),
        m = apply(r, mount.at),
        t: Vec3 = [host.at[0] - m[0], host.at[1] - m[1], host.at[2] - m[2]];
      const face = host.face && unit(host.face);
      out.push({ part, name: base + suffix, r, t, mount: mount.at, ...(face ? { face } : {}) });
      if (use.mirror)
        out.push({
          part,
          name: `${base + suffix}-mirror`,
          r: mul(MIRROR, r),
          t: [t[0], t[1], -t[2]],
          mount: mount.at,
          ...(face ? { face: [face[0], face[1], -face[2]] as Vec3 } : {}),
        });
    };
    if ('at' in use) {
      const host = body.sockets[use.at];
      if (!host)
        throw kitError(`Body socket '${use.at}' (parts[${i}]) does not exist; the class module declares its sockets.`);
      put(host, '');
    } else if ('along' in use) {
      if (use.spacing < part.footprint[0])
        throw kitError(
          `parts[${i}] spaces ${part.id} every ${use.spacing} m, closer than its ${part.footprint[0]} m footprint.`,
        );
      let k = 0,
        carry = 0;
      for (let s = 0; s + 1 < use.along.length; s++) {
        const a = use.along[s],
          b = use.along[s + 1],
          d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
          len = Math.hypot(d[0], d[1], d[2]);
        if (!(len > 0)) continue;
        const f = unit(d);
        for (let x = carry; x <= len + 1e-9; x += use.spacing)
          put({ at: [a[0] + f[0] * x, a[1] + f[1] * x, a[2] + f[2] * x], forward: f }, `-${k++}`);
        carry = (use.spacing - ((len - carry) % use.spacing)) % use.spacing;
      }
    } else {
      const [sa, sb] = use.spacing;
      if (sa < part.footprint[0] || sb < part.footprint[2])
        throw kitError(
          `parts[${i}] fills ${part.id} at ${sa} by ${sb} m, closer than its ${part.footprint[0]} by ${part.footprint[2]} m footprint.`,
        );
      const { from, to } = use.fill;
      let k = 0;
      for (let x = from[0]; x <= to[0] + 1e-9; x += sa)
        for (let z = from[2]; z <= to[2] + 1e-9; z += sb)
          put(
            { at: [x, from[1] + ((to[1] - from[1]) * (x - from[0])) / Math.max(1e-9, to[0] - from[0]), z] },
            `-${k++}`,
          );
    }
  }
  return out;
}

const srgb = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
// Roles a livery need not name because the material is not painted: brass as its measured specular colour (linear F0
// 0.910, 0.778, 0.423: Akenine-Moller, Haines, Hoffman et al., Real-Time Rendering 4th ed., 2018, table 9.2), glass as a
// dark pane (assumed: the interior behind it is unlit at the scale the kit works).
const NATURAL: Readonly<Record<string, string>> = { brass: '#f5e4ae', glass: '#1d2326' };
function colourOf(color: string, livery: Livery): [number, number, number] {
  const hex = HEX.test(color) ? color : (livery.colors[color] ?? NATURAL[color]);
  if (!hex) throw kitError(`Livery '${livery.name}' has no colour for role '${color}'; add it to livery.colors.`);
  return [1, 3, 5].map((i) => srgb(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
}
/** UVs in metres by each vertex's dominant normal axis, so scanned layers keep their real size. */
function metreUVs(positions: ArrayLike<number>, normals: ArrayLike<number>): Float32Array {
  const uv = new Float32Array((positions.length / 3) * 2);
  for (let i = 0, k = 0; i < positions.length; i += 3, k += 2) {
    const ax = Math.abs(normals[i]),
      ay = Math.abs(normals[i + 1]),
      az = Math.abs(normals[i + 2]);
    if (ax >= ay && ax >= az) (uv[k] = positions[i + 2]), (uv[k + 1] = -positions[i + 1]);
    else if (ay >= az) (uv[k] = positions[i]), (uv[k + 1] = positions[i + 2]);
    else (uv[k] = positions[i]), (uv[k + 1] = -positions[i + 1]);
  }
  return uv;
}
/** Nearest-vertex lookup of masks from a finer mesh set (for LOD1, LOD2 and the proxy). */
function maskSampler(sources: { positions: ArrayLike<number>; masks: Float32Array }[], cell = 0.15) {
  const map = new Map<string, number[]>(),
    key = (x: number, y: number, z: number) =>
      `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  sources.forEach((s, si) => {
    for (let i = 0; i < s.positions.length; i += 3) {
      const k = key(s.positions[i], s.positions[i + 1], s.positions[i + 2]);
      let list = map.get(k);
      if (!list) map.set(k, (list = []));
      list.push(si, i / 3);
    }
  });
  return (x: number, y: number, z: number): [number, number, number, number] => {
    let best = Infinity,
      out: [number, number, number, number] = [0, 0, 0, 0];
    for (let r = 0; r <= 3 && best === Infinity; r++)
      for (let a = -r; a <= r; a++)
        for (let b = -r; b <= r; b++)
          for (let c = -r; c <= r; c++) {
            const list = map.get(`${Math.floor(x / cell) + a},${Math.floor(y / cell) + b},${Math.floor(z / cell) + c}`);
            if (!list) continue;
            for (let j = 0; j < list.length; j += 2) {
              const s = sources[list[j]],
                v = list[j + 1],
                d =
                  (s.positions[v * 3] - x) ** 2 + (s.positions[v * 3 + 1] - y) ** 2 + (s.positions[v * 3 + 2] - z) ** 2;
              if (d < best) {
                best = d;
                out = [s.masks[v * 4], s.masks[v * 4 + 1], s.masks[v * 4 + 2], s.masks[v * 4 + 3]];
              }
            }
          }
    return out;
  };
}

/** A part's materials, each with the node-name suffix it is drawn under (none for the part's own). */
const materialsOf = (part: PartDefinition) =>
  part.materials?.length
    ? part.materials.map((m, k) => ({ ...m, suffix: k ? `-${m.substrate}` : '' }))
    : [{ substrate: part.substrate, material: part.material, lods: part.lods, suffix: '' }];
interface Drawn {
  name: string;
  lods: ({ positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null)[];
  colour: [number, number, number];
  roughness: number;
  metalness: number;
  substrate: WearSubstrate;
  flex: boolean;
  occluder: boolean;
  intent?: Readonly<Record<string, unknown>>;
  /** The part this is another material of: drawn as one more primitive of the part's node. */
  host?: string;
  /** A wheelset of the part `host`: drawn as a child of its node, at `at` (the vehicle's frame), with this intent. */
  wheel?: { host: string; at: Vec3; intent: Record<string, unknown> };
}

const COLLIDER = { 'margo:collider': 'mesh', 'margo:body': 'kinematic' } as const;
/** A part's intent where it is placed: its treads and axle (in the part's frame) moved into the vehicle's. */
function placedIntent(intent: Readonly<Record<string, unknown>>, r: Mat, t: Vec3): Record<string, unknown> {
  if (intent['margo:contact'] !== 'rolling') return { ...intent };
  const treads = intent['margo:treads'] as number[],
    out: number[] = [];
  for (let k = 0; k < treads.length; k += 4) {
    const c = apply(r, [treads[k], treads[k + 1], treads[k + 2]]);
    out.push(c[0] + t[0], c[1] + t[1], c[2] + t[2], treads[k + 3]);
  }
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    ...intent,
    'margo:surface': intent['margo:surface'] ?? 'bogie',
    'margo:treads': out.map(round),
    'margo:axle': apply(r, (intent['margo:axle'] as Vec3 | undefined) ?? [1, 0, 0]).map(round),
  };
}

/**
 * Builds a library vehicle from its spec and its class module's body: parts, livery, lettering, patches, wear, LODs
 * and the library files. Deterministic for a spec.
 * @throws MargoError (named field, help link) for a bad spec, part, socket or livery; AbortError on `signal`.
 */
export function buildVehicle(json: unknown, options: BuildVehicleOptions): VehicleBuild {
  const spec = parseVehicleSpec(json),
    { body, signal } = options;
  if (!body || !Array.isArray(body.pieces) || !body.pieces.length)
    throw kitError('buildVehicle needs a body with pieces from a class module.');
  if (typeof options.parts !== 'function')
    throw new TypeError('buildVehicle parts must look up a part by id; pass (id) => PartDefinition');
  signal?.throwIfAborted();
  const livery = spec.livery,
    seed = spec.seed ?? wearSeed(spec.id, `${livery.name}#${livery.number ?? ''}`),
    preset = WEAR_PRESETS[spec.wear.class][spec.wear.maintenance],
    random = wearRandom(seed ^ 0x1b873593),
    detail = options.detail ?? 0.08,
    steps = [detail, Math.max(detail, 0.3), Math.max(detail, 0.9)];
  const drawn: Drawn[] = [];
  // A level with no triangles (a material absent from a part's lower level) is not drawn.
  const lodsOf = (g: KitGeometry, lower: readonly KitGeometry[] | undefined, cls: DetailClass) =>
    [g, lower?.[0] ?? g, lower?.[1] ?? lower?.[0] ?? g].map((x, level) =>
      (cls === 'fine' && level > 0) || (cls === 'detail' && level > 1) || !x.indices.length ? null : x,
    );
  for (const p of body.pieces) {
    const cls = p.detail ?? 'body';
    drawn.push({
      name: p.name,
      lods: lodsOf(p.geometry, p.lods, cls).map((g) =>
        g ? transformGeometry(g, [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]) : null,
      ),
      colour: colourOf(p.material.color, livery),
      roughness: p.material.roughness,
      metalness: p.material.metalness ?? 0,
      substrate: p.substrate,
      flex: p.flex ?? true,
      occluder: true,
      ...(p.intent ? { intent: p.intent } : {}),
    });
  }
  // Parts, and the causes they carry, moved into vehicle space.
  const placements = placeParts(spec, body, options.parts, { seed, misalign: preset.misalign }),
    // Each placement's drawn entries (one per material), seated on the sagged body below.
    owned: Drawn[][] = placements.map(() => []),
    causes = {
      wheels: [] as { at: Vec3; radius: number }[],
      stacks: [] as { at: Vec3; width: number; strength?: number }[],
      touch: [] as { at: Vec3; radius: number }[],
    };
  const move = (r: Mat, t: Vec3, at: Vec3): Vec3 => {
    const q = apply(r, at);
    return [q[0] + t[0], q[1] + t[1], q[2] + t[2]];
  };
  const identity: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (const c of body.causes?.touch ?? []) causes.touch.push({ at: c.at, radius: c.radius });
  for (const c of body.causes?.wheels ?? []) causes.wheels.push({ at: c.at, radius: c.radius });
  for (const c of body.causes?.stacks ?? []) causes.stacks.push({ ...c, at: move(identity, [0, 0, 0], c.at) });
  const fine: Placement[] = [];
  for (const [pi, pl] of placements.entries()) {
    signal?.throwIfAborted();
    const part = pl.part;
    for (const c of part.wear?.touch ?? []) causes.touch.push({ at: move(pl.r, pl.t, c.at), radius: c.radius });
    for (const c of part.wear?.wheels ?? []) causes.wheels.push({ at: move(pl.r, pl.t, c.at), radius: c.radius });
    for (const c of part.wear?.stacks ?? []) causes.stacks.push({ ...c, at: move(pl.r, pl.t, c.at) });
    // Fine parts (rivets, bolts, nuts) are instances of one shared mesh: thousands cost one mesh in the file.
    if (part.detail === 'fine') {
      fine.push(pl);
      continue;
    }
    for (const m of materialsOf(part))
    {
      const entry: Drawn = {
        name: pl.name + m.suffix,
        lods: lodsOf(m.lods[0], m.lods.slice(1), part.detail).map((g) => (g ? transformGeometry(g, pl.r, pl.t) : null)),
        colour: colourOf(m.material.color, livery),
        roughness: m.material.roughness,
        metalness: m.material.metalness ?? 0,
        substrate: m.substrate,
        flex: false,
        occluder: true,
        ...(m.suffix ? { host: pl.name } : part.intent ? { intent: placedIntent(part.intent, pl.r, pl.t) } : {}),
      };
      drawn.push(entry);
      owned[pi].push(entry);
    }
    // Wheelsets on their own axles: drawn in the vehicle's frame like the rest, then written as children of the part's
    // node at their axle centres (below). Each rolls on the rails itself and offers `journal`, the surface its truck
    // frame bears on.
    for (const w of part.wheelsets ?? []) {
      const at = move(pl.r, pl.t, w.at).map((x) => Math.round(x * 1e6) / 1e6) as unknown as Vec3,
        treads: number[] = [];
      for (let k = 0; k < w.treads.length; k += 4)
        treads.push(...apply(pl.r, w.treads.slice(k, k + 3)).map((x) => Math.round(x * 1e6) / 1e6), w.treads[k + 3]);
      const entry: Drawn = {
        name: `${pl.name}-${w.name}`,
        lods: lodsOf(w.lods[0], w.lods.slice(1), part.detail).map((g) => (g ? transformGeometry(g, pl.r, at) : null)),
        colour: colourOf(w.material.color, livery),
        roughness: w.material.roughness,
        metalness: w.material.metalness ?? 0,
        substrate: w.substrate,
        flex: false,
        occluder: true,
        wheel: {
          host: pl.name,
          at,
          intent: {
            ...COLLIDER,
            'margo:contact': 'rolling',
            'margo:contactSurface': part.intent?.['margo:contactSurface'] ?? 'rail',
            ...(part.intent?.['margo:contactTargetModel'] !== undefined
              ? { 'margo:contactTargetModel': part.intent['margo:contactTargetModel'] }
              : {}),
            'margo:treads': treads,
            'margo:axle': apply(pl.r, w.axle).map((x) => Math.round(x * 1e6) / 1e6),
            'margo:surface': 'journal',
          },
        },
      };
      drawn.push(entry);
      owned[pi].push(entry);
    }
  }
  // Lettering and numbers.
  const condensed: { panel: string; factor: number }[] = [];
  for (const [i, line] of (livery.lettering ?? []).entries()) {
    const panel = body.panels[line.panel];
    if (!panel)
      throw kitError(
        `Lettering panel '${line.panel}' does not exist on this body; use one of ${Object.keys(body.panels).join(', ')}.`,
      );
    if (!options.font) throw kitError('The livery has lettering; pass the font to paint it in (options.font).');
    const words = line.text.replaceAll('{number}', livery.number ?? '');
    const l = letterPanel(words, panel, { font: options.font, height: line.height, align: line.align });
    if (l.condensed < 1) condensed.push({ panel: line.panel, factor: l.condensed });
    if (!l.indices.length) continue;
    const g = { positions: l.positions, normals: l.normals, indices: l.indices };
    drawn.push({
      name: `lettering-${i}`,
      lods: [g, g, null],
      colour: colourOf(line.color ?? 'lettering', livery),
      roughness: 0.45,
      metalness: 0,
      substrate: panel.substrate ?? 'painted-wood',
      flex: true,
      occluder: false,
    });
  }
  // Service history: a few patched or replaced panels in paint that no longer matches.
  const panelNames = Object.keys(body.panels).sort();
  let patches = 0;
  for (let k = 0; k < Math.round(preset.patches) && panelNames.length; k++) {
    const name = panelNames[Math.floor(random() * panelNames.length)],
      p = body.panels[name],
      w = Math.hypot(...p.u),
      h = Math.hypot(...p.v),
      pw = Math.min(w, 0.4 + 0.8 * random()),
      ph = Math.min(h, 0.3 + 0.6 * random()),
      s = random() * (w - pw),
      t = random() * (h - ph),
      ue = p.u.map((c) => c / w) as unknown as Vec3,
      ve = p.v.map((c) => c / h) as unknown as Vec3,
      n = unit(crs(ue, ve)),
      corner = (a: number, b: number): number[] =>
        [0, 1, 2].map((c) => p.origin[c] + ue[c] * a + ve[c] * b + n[c] * 0.0005);
    const g = {
      positions: Float32Array.from([
        ...corner(s, t),
        ...corner(s + pw, t),
        ...corner(s + pw, t + ph),
        ...corner(s, t + ph),
      ]),
      normals: Float32Array.from([...n, ...n, ...n, ...n]),
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    };
    const base = colourOf('base', livery),
      shift = 0.82 + 0.3 * random();
    drawn.push({
      name: `patch-${k}`,
      lods: [g, g, null],
      colour: [base[0] * shift * (0.95 + 0.1 * random()), base[1] * shift, base[2] * shift * (0.95 + 0.1 * random())],
      roughness: 0.35 + 0.4 * random(),
      metalness: 0,
      substrate: p.substrate ?? 'painted-wood',
      flex: true,
      occluder: false,
    });
    patches++;
  }
  // Physics-ready by default (docs/vehicle-library.md): every node a kinematic triangle-mesh collider with contact
  // intent. Wheelsets roll on the track (a truck's welded wheelsets, so the truck rolls) and offer `bogie`; the body's
  // lowest piece is supported on a `bogie`; every other body piece offers `rail_mount`, and everything else (pieces,
  // parts, lettering, patches) is attached to a `rail_mount`. Intent a piece or part declares itself is kept.
  const pieceNames = new Set(body.pieces.map((p) => p.name)),
    rolls = drawn.find((d) => d.intent?.['margo:contact'] === 'rolling')?.intent;
  let base: Drawn | undefined,
    baseY = Infinity;
  const marked = body.pieces.find((p) => p.bears)?.name;
  for (const d of drawn) {
    const g = d.lods[0];
    if (!g || !pieceNames.has(d.name) || (marked !== undefined && d.name !== marked)) continue;
    let y = Infinity;
    for (let k = 1; k < g.positions.length; k += 3) y = Math.min(y, g.positions[k]);
    if (y < baseY) (baseY = y), (base = d);
  }
  for (const d of drawn) {
    if (d.host || d.wheel) continue;
    const intent: Record<string, unknown> = { ...d.intent };
    if (pieceNames.has(d.name)) intent['margo:surface'] ??= 'rail_mount';
    if (intent['margo:contact'] === undefined)
      Object.assign(
        intent,
        d === base && rolls
          ? { 'margo:contact': 'supported', 'margo:contactTargetSurface': 'bogie' }
          : { 'margo:contact': 'attached', 'margo:contactTargetSurface': 'rail_mount' },
      );
    d.intent = { ...COLLIDER, ...intent };
  }
  // Refine LOD0 for the masks, deform, then weather. The piece bearing on the trucks keeps LOD1's density at LOD2, so a
  // vertex still stands over each bolster. The body (not its rigid parts) is then split at the sag's knots, every level
  // the same, so every level bends by the same piecewise-affine sag (deformForWear `knots`); split after refining, so a
  // panel is still gridded rather than halved into slivers.
  const up = body.causes?.up ?? [0, 1, 0],
    forward = body.causes?.forward ?? [1, 0, 0];
  // The body bears on its trucks and sags between them, level over each: from the inner end of the rearmost rolling
  // part to the inner end of the frontmost, over every level of each (a truck's frame is stiff over its length, so the
  // bolster and frame on it stay seated on it; KB-KIT-OVERLAP1: a span ending at the inner wheelsets let the body sag
  // into a coarser level's frame reaching past them). With one rolling part, its centre.
  const spans = drawn
    .filter((d) => d.intent?.['margo:contact'] === 'rolling')
    .map((d) => {
      let lo = Infinity,
        hi = -Infinity;
      for (const g of d.lods)
        if (g)
          for (let k = 0; k < g.positions.length; k += 3) {
            const along = g.positions[k] * forward[0] + g.positions[k + 1] * forward[1] + g.positions[k + 2] * forward[2];
            (lo = Math.min(lo, along)), (hi = Math.max(hi, along));
          }
      return { lo, hi, mid: (lo + hi) / 2 }; // float division: centre
    })
    .sort((a, b) => a.mid - b.mid);
  const supports =
    spans.length >= 2 && spans[0].hi < spans[spans.length - 1].lo
      ? [spans[0].hi, spans[spans.length - 1].lo]
      : spans.map((x) => x.mid);
  // Knots on the supports, about the far level's edge apart, so the sag is exactly none beyond them.
  const knots =
    supports.length >= 2 && Math.max(...supports) > Math.min(...supports)
      ? {
          origin: Math.min(...supports),
          step: (Math.max(...supports) - Math.min(...supports)) / Math.ceil((Math.max(...supports) - Math.min(...supports)) / steps[2]), // float division: even steps
        }
      : { origin: 0, step: steps[2] };
  const partOf = new Set(owned.flat());
  for (const d of drawn) {
    for (let level = 0; level < 3; level++) {
      const g = d.lods[level];
      if (!g) continue;
      const fine = refineForWear(g, steps[d === base && level === 2 ? 1 : level]) as typeof g;
      d.lods[level] = !partOf.has(d) && preset.sag > 0 ? sliceAlong(fine, unit(forward), knots.origin, knots.step) : fine;
    }
  }
  signal?.throwIfAborted();
  const lod0 = drawn.filter((d) => d.lods[0]);
  // Parts are rigid: each rides the sagged body at its socket and is then seated on it (below), so the body alone sags.
  const { dents, drop } = deformForWear(
    lod0.filter((d) => !partOf.has(d)).map((d) => ({
      positions: (d.lods[0] as { positions: Float32Array }).positions,
      normals: (d.lods[0] as { normals: Float32Array }).normals,
      substrate: d.substrate,
      flex: d.flex,
    })),
    preset,
    seed,
    { up, forward, supports, knots },
  );
  // LOD1 and LOD2 take the same sag, so the hand-over between levels does not jump; a geometry two levels share (or
  // LOD0's, sagged above) moves once.
  const moved = new Set<ArrayLike<number>>(lod0.map((d) => (d.lods[0] as { positions: Float32Array }).positions));
  for (const d of drawn)
    for (const level of [1, 2]) {
      const g = d.lods[level];
      if (!g || partOf.has(d) || moved.has(g.positions) || !(d.flex || supports.length >= 2)) continue;
      moved.add(g.positions);
      const p = g.positions,
        centre: [number, number, number] = [0, 0, 0];
      for (let k = 0; k < p.length; k += 3) for (let c = 0; c < 3; c++) centre[c] += (3 * p[k + c]) / p.length;
      for (let k = 0; k < p.length; k += 3) {
        const dy = drop(d.flex ? [p[k], p[k + 1], p[k + 2]] : centre);
        for (let c = 0; c < 3; c++) p[k + c] += up[c] * dy;
      }
    }
  // Each part rides the sagged body at its socket, at every level, then is seated on the sagged body face to face.
  placements.forEach((pl, i) => {
    const at = apply(pl.r, pl.mount),
      dy = supports.length >= 2 ? drop([at[0] + pl.t[0], at[1] + pl.t[1], at[2] + pl.t[2]]) : 0;
    if (dy && pl.part.intent?.['margo:contact'] !== 'rolling')
      for (const d of owned[i])
        for (const g of new Set(d.lods)) if (g) for (let k = 0; k < g.positions.length; k += 3) for (let c = 0; c < 3; c++) (g.positions as Float32Array)[k + c] += up[c] * dy;
  });
  const seated = seatParts(
    placements,
    lod0.filter((d) => !partOf.has(d)).map((d) => d.lods[0]!),
    owned.map((list) => list.flatMap((d) => (d.lods[0] ? [d.lods[0] as { positions: Float32Array; indices: Uint32Array }] : []))),
  );
  seated.forEach((move, i) => {
    if (move.every((v) => v === 0)) return;
    for (const d of owned[i])
      for (const g of new Set(d.lods.slice(1))) if (g && g !== d.lods[0]) for (let k = 0; k < g.positions.length; k += 3) for (let c = 0; c < 3; c++) (g.positions as Float32Array)[k + c] += move[c];
  });
  // Fine parts ride on the sagged body, each at its own place.
  fine.forEach((f, i) => {
    const dy = drop(f.t);
    fine[i] = { ...f, t: [f.t[0] + up[0] * dy, f.t[1] + up[1] * dy, f.t[2] + up[2] * dy] };
  });
  const wearMeshes: WearMesh[] = lod0.map((d) => ({
    name: d.name,
    positions: (d.lods[0] as { positions: Float32Array }).positions,
    normals: (d.lods[0] as { normals: Float32Array }).normals,
    indices: (d.lods[0] as { indices: Uint32Array }).indices,
    substrate: d.substrate,
    occluder: d.occluder,
  }));
  const solved = solveWear(wearMeshes, {
    preset,
    seed,
    causes: { ...causes, up, forward, ...(spec.wear.speed === undefined ? {} : { speed: spec.wear.speed }) },
    ...(spec.wear.climate ? { climate: spec.wear.climate } : {}),
    signal,
  });
  // Patches are fresh paint: less grime and fade than what is around them.
  lod0.forEach((d, i) => {
    if (!d.name.startsWith('patch-')) return;
    const m = solved.masks[i];
    for (let k = 0; k < m.length; k += 4) (m[k] *= 0.35), (m[k + 1] *= 0.3), (m[k + 3] *= 0.2);
  });
  const sample = maskSampler(
    lod0.map((d, i) => ({ positions: (d.lods[0] as { positions: Float32Array }).positions, masks: solved.masks[i] })),
  );
  signal?.throwIfAborted();
  // Materials: one per substrate, colour, roughness and metalness (the substrate decides how the material wears).
  const materials = new Map<string, MaterialData>(),
    materialOf = (d: Drawn): MaterialData => {
      const key = `${d.substrate}|${d.colour.map((c) => c.toFixed(4))}|${d.roughness}|${d.metalness}`;
      let m = materials.get(key);
      if (!m) {
        m = {
          name: `${d.substrate}-${materials.size}`,
          color: [...d.colour, 1],
          roughness: d.roughness,
          metalness: d.metalness,
          extras: { substrate: d.substrate },
        };
        materials.set(key, m);
      }
      return m;
    };
  // Each level's nodes, written under the vehicle's own group of that level (`<id>_lod0` to `_lod3`).
  const levelNodes: ExportNode[][] = [[], [], [], []],
    lod0Colors: Float32Array[] = [],
    triangles: [number, number, number, number] = [0, 0, 0, 0];
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (const d of lod0) {
    const g = d.lods[0] as { positions: Float32Array };
    for (let k = 0; k < g.positions.length; k += 3)
      for (let c = 0; c < 3; c++)
        (lo[c] = Math.min(lo[c], g.positions[k + c])), (hi[c] = Math.max(hi[c], g.positions[k + c]));
  }
  // The proxy wears as the body's main substrate: the one with most LOD0 triangles.
  const area = new Map<WearSubstrate, number>();
  for (const d of lod0)
    area.set(d.substrate, (area.get(d.substrate) ?? 0) + (d.lods[0] as { indices: Uint32Array }).indices.length);
  const bodySubstrate = [...area].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'painted-wood';
  // The vehicle's id names its level groups, so no piece may take it.
  const seen = new Set<string>([spec.id]);
  for (const d of [
    ...drawn.map((x) => x.name),
    ...fine.flatMap((x) => materialsOf(x.part).map((m) => x.name + m.suffix)),
  ]) {
    if (seen.has(d)) throw kitError(`Two pieces or parts are named '${d}'; give each a unique name.`);
    seen.add(d);
  }
  const byName = [new Map<string, ExportNode>(), new Map<string, ExportNode>(), new Map<string, ExportNode>()];
  for (const d of drawn) {
    for (let level = 0; level < 3; level++) {
      const g = d.lods[level];
      if (!g) continue;
      let colors: Float32Array;
      if (level === 0) lod0Colors.push((colors = solved.masks[lod0.indexOf(d)]));
      else {
        colors = new Float32Array((g.positions.length / 3) * 4);
        for (let k = 0, j = 0; k < g.positions.length; k += 3, j += 4)
          colors.set(sample(g.positions[k], g.positions[k + 1], g.positions[k + 2]), j);
      }
      triangles[level] += g.indices.length / 3;
      // LOD1 and LOD2 inherit the contact from LOD0 at load; each level is its own kinematic collider.
      // (the surface a level offers is its own: a receiver tag, not inherited).
      const own = d.wheel?.intent ?? d.intent,
        surface = own?.['margo:surface'],
        extras: Record<string, unknown> =
          level === 0 ? { ...own } : { ...COLLIDER, ...(surface ? { 'margo:surface': surface } : {}) };
      const primitive = {
        geometry: {
          positions: g.positions,
          normals: g.normals,
          uvs: metreUVs(g.positions, g.normals),
          colors,
          indices: g.indices,
        },
        material: materialOf(d),
      };
      // A part's other materials are more primitives of its own node: one part, one collider, one contact.
      const name = `${d.host ?? d.name}_lod${level}`,
        into = d.host ? byName[level].get(name) : undefined;
      if (into) {
        const node = into as { geometry?: unknown; material?: unknown; primitives?: unknown[] };
        node.primitives = [...(node.primitives ?? [{ geometry: node.geometry, material: node.material }]), primitive];
        delete node.geometry, delete node.material;
        continue;
      }
      const node: ExportNode = { name, ...primitive, ...(Object.keys(extras).length ? { extras } : {}) };
      levelNodes[level].push(node);
      byName[level].set(name, node);
    }
  }
  // A part with wheelsets (a truck) is written at its origin, its pivot, with its wheelsets as children at their axle
  // centres, so a pose can swivel the truck and spin each wheelset (bindRailPose). The wheelsets roll on the rails;
  // the truck frame bears on their journals and still offers the body its `bogie`.
  const relative = (node: ExportNode, by: ArrayLike<number>) => {
    const n = node as { geometry?: { positions: Float32Array }; primitives?: { geometry: { positions: Float32Array } }[] };
    for (const p of n.primitives ?? [n as { geometry: { positions: Float32Array } }]) {
      const q = Float32Array.from(p.geometry.positions);
      for (let k = 0; k < q.length; k += 3) for (let c = 0; c < 3; c++) q[k + c] -= by[c];
      p.geometry = { ...p.geometry, positions: q };
    }
  };
  const trucks: VehicleRig['trucks'][number][] = [];
  let railY = Infinity;
  placements.forEach((pl, i) => {
    const wheelsOf = owned[i].filter((d) => d.wheel);
    if (!wheelsOf.length || pl.part.detail === 'fine') return;
    const pivot = pl.t.map((x) => Math.round(x * 1e6) / 1e6) as unknown as Vec3;
    for (let level = 0; level < 3; level++) {
      const node = byName[level].get(`${pl.name}_lod${level}`) as (ExportNode & Record<string, unknown>) | undefined;
      if (!node) continue;
      relative(node, pivot);
      node.translation = pivot;
      if (level === 0) {
        const kept = Object.entries((node.extras ?? {}) as Record<string, unknown>).filter(
          ([k]) => !/^margo:(contact|treads$|axle$)/.test(k),
        );
        node.extras = {
          ...Object.fromEntries(kept),
          'margo:contact': 'supported',
          'margo:contactTargetSurface': 'journal',
        } as ExportNode['extras'];
      }
      const children: ExportNode[] = [];
      for (const d of wheelsOf) {
        const name = `${d.name}_lod${level}`,
          child = byName[level].get(name);
        if (!child) continue;
        levelNodes[level].splice(levelNodes[level].indexOf(child), 1);
        relative(child, d.wheel!.at);
        (child as { translation?: readonly number[] }).translation = d.wheel!.at.map(
          (x, c) => Math.round((x - pivot[c]) * 1e6) / 1e6,
        );
        children.push(child);
      }
      (node as { children?: readonly ExportNode[] }).children = children;
    }
    trucks.push({
      node: pl.name,
      pivot,
      wheelsets: wheelsOf.map((d) => {
        const t = d.wheel!.intent['margo:treads'] as number[];
        for (let k = 0; k < t.length; k += 4) railY = Math.min(railY, d.wheel!.at[1] + t[k + 1] - t[k + 3]);
        return { node: d.name, at: d.wheel!.at, axle: d.wheel!.intent['margo:axle'] as Vec3, radius: t[3] };
      }),
    });
  });
  trucks.sort((a, b) => dot(b.pivot, unit(forward)) - dot(a.pivot, unit(forward)));
  const rig: VehicleRig | undefined = trucks.length
    ? {
        trucks,
        origin: [0, 1, 2].map((c) =>
          c === 1 ? Math.round(railY * 1e6) / 1e6 : (trucks[0].pivot[c] + trucks[trucks.length - 1].pivot[c]) / 2, // float division: midway
        ) as unknown as Vec3,
      }
    : undefined;
  // Fine parts: one shared LOD0 mesh per part and material, its masks the vehicle's wear averaged where its instances sit.
  const shared = new Map<
    KitGeometry,
    { positions: Float32Array; normals: Float32Array; uvs: Float32Array; colors: Float32Array; indices: Uint32Array }
  >();
  for (const pl of fine)
    for (const m of materialsOf(pl.part)) {
      let g = shared.get(m.lods[0]);
      if (!g) {
        const local = refineForWear(transformGeometry(m.lods[0], identity, [0, 0, 0]), detail),
          mean = [0, 0, 0, 0],
          mine = fine.filter((f) => f.part === pl.part);
        for (const f of mine) sample(f.t[0], f.t[1], f.t[2]).forEach((x, c) => (mean[c] += x / mine.length));
        const colors = new Float32Array((local.positions.length / 3) * 4);
        for (let k = 0; k < colors.length; k += 4) colors.set(mean, k);
        g = {
          positions: local.positions,
          normals: local.normals,
          uvs: metreUVs(local.positions, local.normals),
          colors,
          indices: local.indices,
        };
        shared.set(m.lods[0], g);
      }
      triangles[0] += g.indices.length / 3;
      lod0Colors.push(g.colors);
      const r = pl.r;
      levelNodes[0].push({
        name: `${pl.name + m.suffix}_lod0`,
        matrix: [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, pl.t[0], pl.t[1], pl.t[2], 1],
        geometry: g,
        material: materialOf({
          name: pl.name,
          lods: [],
          colour: colourOf(m.material.color, livery),
          roughness: m.material.roughness,
          metalness: m.material.metalness ?? 0,
          substrate: m.substrate,
          flex: false,
          occluder: false,
        }),
        extras: {
          ...COLLIDER,
          ...(pl.part.intent && !m.suffix
            ? pl.part.intent
            : { 'margo:contact': 'attached', 'margo:contactTargetSurface': 'rail_mount' }),
        },
      });
    }
  // LOD3: one proxy box in the base colour with the wear averaged over each face's neighbourhood.
  {
    const b: number[] = [],
      nrm: number[] = [],
      ix: number[] = [];
    const faces: [Vec3, Vec3, Vec3][] = [
      [
        [1, 0, 0],
        [0, 0, -1],
        [0, 1, 0],
      ],
      [
        [-1, 0, 0],
        [0, 0, 1],
        [0, 1, 0],
      ],
      [
        [0, 1, 0],
        [1, 0, 0],
        [0, 0, -1],
      ],
      [
        [0, -1, 0],
        [1, 0, 0],
        [0, 0, 1],
      ],
      [
        [0, 0, 1],
        [1, 0, 0],
        [0, 1, 0],
      ],
      [
        [0, 0, -1],
        [-1, 0, 0],
        [0, 1, 0],
      ],
    ];
    // Its bottom is where the treads meet the rails, not the lowest vertex: a flanged wheel's flange reaches below the
    // rail head, and a proxy cut there stood that far into the rails (KB-RAILBODY-SOCKETS1, a 27 mm flange).
    const rolling = drawn.flatMap((d) =>
      d.intent?.['margo:contact'] === 'rolling' ? [d.intent['margo:treads'] as number[]] : [],
    );
    const bottom = [lo[0], lo[1], lo[2]];
    if (rolling.length) {
      bottom[1] = Infinity;
      for (const t of rolling) for (let k = 0; k < t.length; k += 4) bottom[1] = Math.min(bottom[1], t[k + 1] - t[k + 3]);
    }
    const c = [0, 1, 2].map((k) => (bottom[k] + hi[k]) / 2),
      e = [0, 1, 2].map((k) => (hi[k] - bottom[k]) / 2);
    // The bottom face is cut through every tread's contact point, so the proxy has a vertex standing on each rail.
    const treadAt: number[][] = [[], [], []];
    for (const t of rolling)
      for (let k = 0; k < t.length; k += 4) for (const a of [0, 2]) treadAt[a].push((t[k + a] - c[a]) / (e[a] || 1));
    const cuts = (axis: Vec3, bottom: boolean) => {
      const a = axis.findIndex((x) => x !== 0),
        inner = bottom ? treadAt[a].map((x) => x * axis[a]).filter((x) => x > -1 && x < 1) : [];
      return [...new Set([-1, ...inner, 1].map((x) => Math.round(x * 1e6) / 1e6))].sort((p, q) => p - q);
    };
    for (const [n, u, v] of faces) {
      const base = b.length / 3,
        us = cuts(u, n[1] === -1),
        vs = cuts(v, n[1] === -1);
      for (const sv of vs)
        for (const su of us)
          for (let k = 0; k < 3; k++) {
            b.push(c[k] + e[k] * (n[k] + u[k] * su + v[k] * sv));
            nrm.push(n[k]);
          }
      for (let j = 0; j + 1 < vs.length; j++)
        for (let i = 0; i + 1 < us.length; i++) {
          const a = base + j * us.length + i,
            next = a + us.length;
          ix.push(a, a + 1, next + 1, a, next + 1, next);
        }
    }
    const positions = Float32Array.from(b),
      normals = Float32Array.from(nrm),
      colors = new Float32Array((positions.length / 3) * 4);
    for (let k = 0; k < positions.length / 3; k++)
      colors.set(sample(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]), k * 4);
    triangles[3] = ix.length / 3;
    levelNodes[3].push({
      name: 'proxy_lod3',
      geometry: { positions, normals, uvs: metreUVs(positions, normals), colors, indices: Uint32Array.from(ix) },
      material: {
        name: 'proxy',
        color: [...colourOf('base', livery), 1],
        roughness: 0.8,
        metalness: 0,
        extras: { substrate: bodySubstrate },
      },
      // The far proxy stands on the rails its wheelsets roll on: its bottom is the treads' contact height.
      ...(rolls
        ? {
            extras: {
              ...COLLIDER,
              'margo:contact': 'supported',
              'margo:contactTargetSurface': rolls['margo:contactSurface'],
              ...(rolls['margo:contactTargetModel'] !== undefined
                ? { 'margo:contactTargetModel': rolls['margo:contactTargetModel'] }
                : {}),
            },
          }
        : {}),
    });
  }
  const wear: WearRecord = {
    format: 'margo-wear',
    version: 1,
    masks: 'COLOR_0',
    channels: { r: 'grime', g: 'wear', b: 'soot', a: 'fade' },
    class: spec.wear.class,
    maintenance: spec.wear.maintenance,
    seed,
    corrosion: Math.round(solved.corrosion * 100) / 100,
    patches,
    dents,
    scans: WEAR_SCANS,
    // Measured over exactly what the file carries (every LOD0 node's COLOR_0, in node order, patches repainted and
    // fine parts included), so the too-clean gate reading the .glb finds the same fingerprint.
    stats: measureWear(lod0Colors),
  };
  const scene: ExportScene = {
    // The pieces' levels sit under the vehicle's levels, the nested groups `lodSwitch` hands over as one: the vehicle's
    // group decides which level is drawn, so the far proxy replaces the whole car (KB-KIT-PROXYLOD1). The `_lod0` meshes
    // keep the order of `lod0Colors`, the order the too-clean gate reads them in.
    nodes: [
      { name: spec.id, children: levelNodes.map((children, level) => ({ name: `${spec.id}_lod${level}`, children })) },
    ],
    asset: { extras: { generator: '@margoengine/vehicles/kit', vehicle: spec.id } },
  };
  const glb = exportGLB(scene, {
    onWarning: (w) => {
      throw kitError(`Exporting ${spec.id} warned: ${w.message}`);
    },
  });
  const files: Record<string, Uint8Array | string> = {};
  const asset: Record<string, unknown> = {
    format: 'margo-asset',
    version: 1,
    id: spec.id,
    parts: [`${spec.id}.glb`],
    data: `${spec.id}.vehicle.json`,
    kind: spec.class,
    name: spec.name,
    modelledOn: spec.modelledOn,
    era: spec.era,
    region: spec.region,
    ...(spec.operator ? { operator: spec.operator } : {}),
    sources: spec.sources,
    livery: { name: livery.name, ...(livery.number ? { number: livery.number } : {}) },
    lods: ['lod0', 'lod1', 'lod2', 'lod3'],
    ...(body.spec !== undefined ? { spec: `${spec.id}.spec.json` } : {}),
    imperfections: wear,
    generator: { name: '@margoengine/vehicles/kit', version: 1, seed },
  };
  files['asset.json'] = JSON.stringify(asset, null, 2) + '\n';
  files[`${spec.id}.glb`] = glb;
  files[`${spec.id}.vehicle.json`] = JSON.stringify(spec, null, 2) + '\n';
  if (body.spec !== undefined) files[`${spec.id}.spec.json`] = JSON.stringify(body.spec, null, 2) + '\n';
  return {
    id: spec.id,
    scene,
    glb,
    asset,
    wear,
    report: { instances: placements.length, triangles, condensed, patches, dents },
    ...(rig ? { rig } : {}),
    files,
  };
}

/** A vehicle's pose from a rail simulation, as `@margoengine/cinematic/rail` `RailConsist.at` gives it (`RailVehiclePose`). */
export interface RailPoseInput {
  /** The body in the world: its origin at rail level, its model axes +x left, +y up, +z forward. */
  readonly body: { readonly position: ArrayLike<number>; readonly quaternion: ArrayLike<number> };
  /** Each bogie (truck) frame, front first, turned relative to the body (`local.quaternion`). */
  readonly bogies: readonly { readonly local: { readonly quaternion: ArrayLike<number> } }[];
  /** Each bogie's wheelsets, front first, turned relative to their bogie (spin included). */
  readonly wheelsets: readonly (readonly { readonly local: { readonly quaternion: ArrayLike<number> } }[])[];
}
/** A node's local transform: glTF translation and rotation `[x, y, z, w]`. */
export interface NodePose {
  readonly translation: [number, number, number];
  readonly rotation: [number, number, number, number];
}
type Quat = [number, number, number, number];
const qmul = (a: ArrayLike<number>, b: ArrayLike<number>): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qconj = (q: ArrayLike<number>): Quat => [-q[0], -q[1], -q[2], q[3]];
const qrot = (q: ArrayLike<number>, v: ArrayLike<number>): Vec3 => {
  const r = qmul(qmul(q, [v[0], v[1], v[2], 0]), qconj(q));
  return [r[0], r[1], r[2]];
};
/** The rail model's axes (+x left, +z forward) turned onto the kit's (+x forward, +z right): 90 degrees about +y. */
const RAIL_TO_KIT: Quat = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
/**
 * Poses a kit vehicle from its rail simulation, the one source of its motion (`@margoengine/cinematic/rail`
 * `RailConsist`): the vehicle's root from the body, each truck swivelled on its pivot and each wheelset spun on its
 * axle, their rotations turned from the rail model's axes into the kit's. Set `root` on the vehicle's top node and each
 * of `nodes` on `<name>_lod0` to `_lod2`. Trucks and wheelsets keep their built positions: the bogie's millimetre
 * heave and sway on its springs are not drawn.
 * @throws MargoError when the pose's bogies or wheelsets do not match the rig's trucks and wheelsets.
 */
export function bindRailPose(
  rig: VehicleRig,
  pose: RailPoseInput,
): { root: NodePose; nodes: Record<string, NodePose> } {
  if (
    pose.bogies.length !== rig.trucks.length ||
    rig.trucks.some((t, i) => pose.wheelsets[i]?.length !== t.wheelsets.length)
  )
    throw kitError(
      `The rail pose has ${pose.bogies.length} bogies (${pose.wheelsets.map((w) => w.length).join(', ')} wheelsets) where the vehicle has ${rig.trucks.length} trucks (${rig.trucks.map((t) => t.wheelsets.length).join(', ')}); give the rail vehicle the kit's running gear.`,
    );
  const kit = (q: ArrayLike<number>) => qmul(qmul(RAIL_TO_KIT, q), qconj(RAIL_TO_KIT));
  const rotation = qmul(pose.body.quaternion, qconj(RAIL_TO_KIT)),
    o = qrot(rotation, rig.origin);
  const nodes: Record<string, NodePose> = {};
  rig.trucks.forEach((t, i) => {
    nodes[t.node] = { translation: [...t.pivot], rotation: kit(pose.bogies[i].local.quaternion) };
    t.wheelsets.forEach((w, j) => {
      nodes[w.node] = {
        translation: [w.at[0] - t.pivot[0], w.at[1] - t.pivot[1], w.at[2] - t.pivot[2]],
        rotation: kit(pose.wheelsets[i][j].local.quaternion),
      };
    });
  });
  return {
    root: { translation: [0, 1, 2].map((c) => pose.body.position[c] - o[c]) as [number, number, number], rotation },
    nodes,
  };
}

export { WEAR_PRESETS, wearSeed } from './wear.js';
export type { Maintenance, WearClass, WearSubstrate, WearRecord } from './wear.js';
