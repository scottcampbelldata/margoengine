// @margoengine/vehicles/track: the visible railway track built from the route the rail physics runs on, so no film
// hand-builds track again. It reads one `RailTrack` (@margoengine/physics/rail, the authoritative alignment: the
// solver's wheel contacts, the posing, the sound and the cameras read the same object) and an era preset, and writes a
// library asset like the vehicle kit's: one glTF with contact intent as `margo:` extras, wear masks in COLOR_0, LOD
// groups `<name>_lod<n>`, plus asset.json and its wear record for the too-clean gate.
//
// What it builds, per chunk of the route (default 60 m, so long routes stay cheap and LODs switch per chunk):
// - rails: the era's rail cross-section (flat-bottom or bullhead) swept continuously along the route's frames, so
//   curves, grades and cant come from the track itself and chunks meet on the same vertices (no seam). The rail-head
//   centres stand at +-(gauge + RAIL_HEAD_OFFSET) / 2 on the banked frame, the wheel contact base the rail solver uses;
//   rail joints at the era's rail length (staggered or square), with joint bars and bolts, or welded with weld collars;
// - sleepers (ties) at the era's spacing, each seeded per instance (yaw, offset, hewn surface, wear, rot, cracks);
// - fastenings: cut spikes, tie plates, cast chairs with keys, or clips with pads, an occasional missing spike;
// - ballast: the bed under the sleepers, the shoulder and its slope down to the ground, with seeded irregularity, a
//   skirt buried 0.2 m in the ground for the `embedded` contact, and the crib between the sleepers;
// - LODs: lod0 everything, lod1 plain sleepers and a simple rail on them, lod2 coarse ballast, boxes and bars.
// `trackGround` grades the terrain to the formation with cut and fill side slopes, the ground the ballast toe meets,
// and `trackCorridor` gives the band for @margoengine/terrain/corridor. `trackFindings` is the fail-closed gate.
//
// Sources (cited in docs/vehicle-library.md, "Track"):
// - W. M. Camp, "Notes on Track: Construction and Maintenance", Chicago, 1903, https://catalog.hathitrust.org/Record/012296058
//   (ties per rail, spiking, staggered joints, angle bars, ballast sections of US practice c. 1880-1900).
// - ASCE, "Final report of the committee on standard rail sections", Transactions of the ASCE, 1893 (ASCE tee-rail
//   sections, height equal to base), as tabulated at https://kimessteel.com/blog/engineering-6/asce-rail-section-dimensions-data-2.
// - British Standards Institution, BS 9 "Bull-headed railway rails" (95 lb/yd R.B.S.), 1905 and revisions; G. A. Hart and
//   others; UK chaired track: 60 ft rails, 24 sleepers 9 ft x 10 in x 5 in per length, see H. Raynar Wilson, "Permanent
//   Way" (1920s), summarised by the Permanent Way Institution, https://www.permanentwayinstitution.com.
// - C. Esveld, "Modern Railway Track", 2nd ed., MRT-Productions, 2001, ISBN 90-800324-3-3 (ballast bed depth 0.25-0.35 m,
//   shoulder 0.4-0.5 m, side slope 1:1.5, sleeper spacing 0.6 m, rail inclination 1:40, CWR).
// - EN 13674-1:2011+A1:2017, "Railway applications - Track - Rail - Part 1: Vignole railway rails of 46 kg/m and above"
//   (60E1: height 172 mm, head 72 mm, foot 150 mm, web 16.5 mm).
// - EN 13230-2:2016, "Railway applications - Track - Concrete sleepers and bearers - Part 2: Prestressed monoblock
//   sleepers" (B70 type 2.6 m).
import { MargoError } from '@margoengine/math/errors';
import type { ExportNode, ExportScene, MaterialData } from '@margoengine/exporters';
import { exportGLB } from '@margoengine/exporters/gltf';
import { RAIL_GAUGES, RAIL_HEAD_OFFSET, type RailGauge, type RailTrack } from '@margoengine/physics/rail';
import { measureWear, wearSeed, type Maintenance, type WearRecord } from './wear.js';

const HELP = 'See https://margoengine.com/errors#vehicle-track';
const trackError = (message: string) => new MargoError('unsupported', `${message} ${HELP}`);

/** Where a number came from, as in `margo-rail-spec` v2. */
export type TrackValueKind = 'measured' | 'geometry' | 'typical' | 'assumed';
/** One era number: its value (metres, radians or a fraction), where it came from, and the source key or the reason. */
export interface TrackValue {
  readonly value: number;
  readonly kind: TrackValueKind;
  /** A key of the era's `sources` (measured, geometry, typical). */
  readonly source?: string;
  /** Why this value was assumed (assumed). */
  readonly assumed?: string;
}
/** A railway's track as built in one era and region: every number with its provenance. */
export interface TrackEra {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly years: readonly [number, number];
  readonly gauge: RailGauge;
  readonly rail: {
    readonly profile: 'flat-bottom' | 'bullhead';
    /** Height, head width and depth, web thickness, foot width and depth, metres. */
    readonly height: TrackValue;
    readonly headWidth: TrackValue;
    readonly headDepth: TrackValue;
    readonly web: TrackValue;
    readonly footWidth: TrackValue;
    readonly footDepth: TrackValue;
    /** Rail length between joints, metres; absent for continuous welded rail. */
    readonly length?: TrackValue;
    /** Welded rail: metres between welds (factory lengths), shown as weld collars. */
    readonly weldSpacing?: TrackValue;
    /** Joints of the two rails opposite each other (square) or half a rail apart (staggered, broken). */
    readonly joints: 'square' | 'staggered';
    /** Joint bar (fishplate, angle bar) length, metres, and bolts per joint. */
    readonly barLength: TrackValue;
    readonly bolts: number;
    /** Rail inclination toward the track centre, radians (1:40 = 0.025). */
    readonly inclination: TrackValue;
  };
  readonly sleeper: {
    readonly material: 'hewn-timber' | 'sawn-timber' | 'concrete';
    readonly length: TrackValue;
    readonly width: TrackValue;
    readonly depth: TrackValue;
    /** Centre to centre, metres. */
    readonly spacing: TrackValue;
  };
  readonly fastening: {
    /** Cut spikes straight into the tie, spikes through tie plates, cast chairs with keys, or clips on pads. */
    readonly kind: 'spike' | 'plate' | 'chair' | 'clip';
    /** Rail seat above the sleeper top (plate, chair seat or pad thickness), metres. */
    readonly seat: TrackValue;
    /** Plate or chair base length (across the track) and width (along it), metres. */
    readonly baseLength: TrackValue;
    readonly baseWidth: TrackValue;
  };
  readonly ballast: {
    readonly material: 'earth' | 'cinders' | 'gravel' | 'stone';
    /** Below the sleeper bottom at the rail, metres. */
    readonly depth: TrackValue;
    /** Beyond the sleeper end, metres. */
    readonly shoulder: TrackValue;
    /** Side slope, horizontal per vertical. */
    readonly slope: TrackValue;
    /** Crib fill between the sleepers as a fraction of the sleeper depth. */
    readonly crib: TrackValue;
  };
  /** Seeded variation at average upkeep (scaled by `maintenance`). */
  readonly condition: {
    /** Sleeper yaw spread, radians, and placement spread along and across, metres. */
    readonly twist: TrackValue;
    readonly offset: TrackValue;
    /** Mean wear and rot (0 to 1), and the share of cracked sleepers and of missing spikes. */
    readonly wear: TrackValue;
    readonly rot: TrackValue;
    readonly cracked: TrackValue;
    readonly missingSpike: TrackValue;
  };
  /** Source key to citation (title, author, year, link). */
  readonly sources: Readonly<Record<string, string>>;
}

const IN = 0.0254;
const FT = 0.3048;
const t = (value: number, source: string): TrackValue => ({ value, kind: 'typical', source });
const m = (value: number, source: string): TrackValue => ({ value, kind: 'measured', source });
const a = (value: number, assumed: string): TrackValue => ({ value, kind: 'assumed', assumed });
const CAMP =
  'W. M. Camp, "Notes on Track: Construction and Maintenance", Chicago, 1903, https://catalog.hathitrust.org/Record/012296058';
const ASCE =
  'ASCE, "Final report of the committee on standard rail sections", Transactions of the ASCE, 1893; table at https://kimessteel.com/blog/engineering-6/asce-rail-section-dimensions-data-2';
const BS9 =
  'British Standards Institution, BS 9 "Bull-headed railway rails" (95 lb R.B.S.), 1905 and revisions; Permanent Way Institution, https://www.permanentwayinstitution.com';
const ESVELD = 'C. Esveld, "Modern Railway Track", 2nd ed., MRT-Productions, 2001, ISBN 90-800324-3-3';
const EN13674 =
  'EN 13674-1:2011+A1:2017, "Railway applications - Track - Rail - Part 1: Vignole railway rails of 46 kg/m and above"';
const EN13230 = 'EN 13230-2:2016, "Railway applications - Track - Concrete sleepers and bearers - Part 2"';

const usCondition = {
  twist: a(0.035, 'hand-laid ties, about 2 degrees of yaw spread (Camp 1903 on lining ties is qualitative)'),
  offset: a(0.04, 'hand-spaced ties, a few centimetres either way'),
  wear: a(0.55, 'average upkeep of a busy line'),
  rot: a(0.35, 'untreated ties lasted 5 to 8 years (Camp 1903), so a share are late in life'),
  cracked: a(0.12, 'checked and split ties are common on untreated timber'),
  missingSpike: a(0.03, 'an occasional spike pulled or not re-driven'),
};

/** Era presets as data; every number carries its kind and source or the reason it is assumed. */
export const TRACK_ERAS: Readonly<Record<string, TrackEra>> = Object.freeze({
  'us-1880-narrow-gauge': {
    id: 'us-1880-narrow-gauge',
    name: 'US narrow gauge, 1880s (3 ft, light iron or steel rail, hewn ties, spiked)',
    region: 'US',
    years: [1871, 1900],
    gauge: 'three-foot',
    rail: {
      profile: 'flat-bottom',
      height: t(3.5 * IN, 'asce'),
      headWidth: t(1.875 * IN, 'asce'),
      headDepth: a(1.0 * IN, 'ASCE 40 lb head depth, read off the section drawing proportions'),
      web: a(0.375 * IN, 'ASCE 40 lb web, read off the section drawing proportions'),
      footWidth: t(3.5 * IN, 'asce'),
      footDepth: a(0.4 * IN, 'ASCE 40 lb base thickness, read off the section drawing proportions'),
      length: t(30 * FT, 'camp'),
      joints: 'staggered',
      barLength: t(24 * IN, 'camp'),
      bolts: 4,
      inclination: t(0, 'camp'),
    },
    sleeper: {
      material: 'hewn-timber',
      length: t(6 * FT, 'camp'),
      width: a(6 * IN, '6 in face for narrow gauge ties, by proportion to Camp 1903 standard gauge 8 in'),
      depth: a(6 * IN, '6 in thickness for narrow gauge ties'),
      spacing: t(24 * IN, 'camp'),
    },
    fastening: {
      kind: 'spike',
      seat: t(0, 'camp'),
      baseLength: a(0, 'no tie plates'),
      baseWidth: a(0, 'no tie plates'),
    },
    ballast: {
      material: 'earth',
      depth: a(0.12, 'light lines were often laid on the earth grade with a little gravel'),
      shoulder: a(0.25, 'narrow earth shoulder'),
      slope: t(1.5, 'camp'),
      crib: a(0.55, 'crib filled about half way up the tie on earth-ballasted lines'),
    },
    condition: usCondition,
    sources: { camp: CAMP, asce: ASCE },
  },
  'us-1880-standard-light': {
    id: 'us-1880-standard-light',
    name: 'US standard gauge light rail, 1880s (56 lb steel, hewn ties, spiked, gravel)',
    region: 'US',
    years: [1875, 1900],
    gauge: 'standard',
    rail: {
      profile: 'flat-bottom',
      height: t((4 + 1 / 16) * IN, 'asce'),
      headWidth: t((2 + 7 / 32) * IN, 'asce'),
      headDepth: a(1.2 * IN, 'ASCE 56 lb head depth, read off the section drawing proportions'),
      web: a(0.45 * IN, 'ASCE 56 lb web, read off the section drawing proportions'),
      footWidth: t(4 * IN, 'asce'),
      footDepth: a(0.45 * IN, 'ASCE 56 lb base thickness, read off the section drawing proportions'),
      length: t(30 * FT, 'camp'),
      joints: 'staggered',
      barLength: t(24 * IN, 'camp'),
      bolts: 4,
      inclination: t(0, 'camp'),
    },
    sleeper: {
      material: 'hewn-timber',
      length: t(8 * FT, 'camp'),
      width: t(8 * IN, 'camp'),
      depth: t(7 * IN, 'camp'),
      spacing: t(22 * IN, 'camp'),
    },
    fastening: {
      kind: 'spike',
      seat: t(0, 'camp'),
      baseLength: a(0, 'no tie plates'),
      baseWidth: a(0, 'no tie plates'),
    },
    ballast: {
      material: 'gravel',
      depth: t(0.2, 'camp'),
      shoulder: t(0.3, 'camp'),
      slope: t(1.5, 'camp'),
      crib: a(0.75, 'crib filled most of the way up the tie'),
    },
    condition: usCondition,
    sources: { camp: CAMP, asce: ASCE },
  },
  'eu-1920-bullhead': {
    id: 'eu-1920-bullhead',
    name: 'European mainline, 1920s (UK 95 lb bullhead in cast chairs, sawn sleepers, stone ballast)',
    region: 'GB',
    years: [1905, 1950],
    gauge: 'standard',
    rail: {
      profile: 'bullhead',
      height: t((5 + 23 / 32) * IN, 'bs9'),
      headWidth: t(2.75 * IN, 'bs9'),
      headDepth: a(1.5 * IN, 'BS 95 lb head depth, read off the section drawing proportions'),
      web: t(0.75 * IN, 'bs9'),
      footWidth: a(2.65 * IN, 'bottom head slightly narrower than the head on BS bullhead'),
      footDepth: a(1.3 * IN, 'bottom head depth, read off the section drawing proportions'),
      length: t(60 * FT, 'bs9'),
      joints: 'square',
      barLength: t(18 * IN, 'bs9'),
      bolts: 4,
      inclination: t(1 / 20, 'bs9'),
    },
    sleeper: {
      material: 'sawn-timber',
      length: t(9 * FT, 'bs9'),
      width: t(10 * IN, 'bs9'),
      depth: t(5 * IN, 'bs9'),
      spacing: t((60 * FT) / 24, 'bs9'),
    },
    fastening: {
      kind: 'chair',
      seat: a(0.04, 'cast chair seat about 40 mm above the sleeper top'),
      baseLength: t(14 * IN, 'bs9'),
      baseWidth: a(7.5 * IN, 'chair base about 7.5 in along the rail'),
    },
    ballast: {
      material: 'stone',
      depth: t(0.23, 'esveld'),
      shoulder: t(0.3, 'esveld'),
      slope: t(1.5, 'esveld'),
      crib: a(0.85, 'UK practice boxed the crib up near the sleeper top'),
    },
    condition: {
      twist: a(0.015, 'gauged and boxed-in sleepers, about 1 degree'),
      offset: a(0.02, 'spaced by gauge stick'),
      wear: a(0.45, 'average upkeep of a main line'),
      rot: a(0.15, 'creosoted sleepers lasted 20 years or more'),
      cracked: a(0.06, 'occasional split sleeper ends'),
      missingSpike: a(0.01, 'an occasional loose key'),
    },
    sources: { bs9: BS9, esveld: ESVELD },
  },
  'modern-concrete-cwr': {
    id: 'modern-concrete-cwr',
    name: 'Modern main line (60E1 continuous welded rail, concrete monoblock sleepers, clips, crushed stone)',
    region: 'EU',
    years: [1970, 2030],
    gauge: 'standard',
    rail: {
      profile: 'flat-bottom',
      height: m(0.172, 'en13674'),
      headWidth: m(0.072, 'en13674'),
      headDepth: m(0.0515, 'en13674'),
      web: m(0.0165, 'en13674'),
      footWidth: m(0.15, 'en13674'),
      footDepth: a(0.0125, '60E1 foot edge thickness, read off the section drawing'),
      weldSpacing: a(120, 'factory rail lengths of 120 m, welded in track'),
      joints: 'square',
      barLength: a(0, 'welded rail has no joint bars'),
      bolts: 0,
      inclination: t(0.025, 'esveld'),
    },
    sleeper: {
      material: 'concrete',
      length: m(2.6, 'en13230'),
      width: t(0.3, 'en13230'),
      depth: t(0.214, 'en13230'),
      spacing: t(0.6, 'esveld'),
    },
    fastening: {
      kind: 'clip',
      seat: t(0.01, 'esveld'),
      baseLength: a(0.38, 'cast-in shoulders either side of the rail seat'),
      baseWidth: a(0.16, 'rail pad width along the rail'),
    },
    ballast: {
      material: 'stone',
      depth: t(0.3, 'esveld'),
      shoulder: t(0.4, 'esveld'),
      slope: t(1.5, 'esveld'),
      crib: a(0.9, 'crib filled to just under the sleeper top'),
    },
    condition: {
      twist: a(0.004, 'machine-laid sleepers'),
      offset: a(0.008, 'machine-laid sleepers'),
      wear: a(0.3, 'average upkeep'),
      rot: a(0.0, 'concrete does not rot'),
      cracked: a(0.01, 'rare rail-seat cracking'),
      missingSpike: a(0.003, 'an occasional missing clip'),
    },
    sources: { esveld: ESVELD, en13674: EN13674, en13230: EN13230 },
  },
} satisfies Record<string, TrackEra>);

/** An era preset id. */
export type TrackEraId = keyof typeof TRACK_ERAS;

/** Options of {@link buildTrack}. */
export interface TrackOptions {
  /** The era: a preset id or a {@link TrackEra} of your own. */
  readonly era: TrackEraId | TrackEra;
  /** The asset id, also the scene's contact model name (`margo:contactModel`) that rolling wheels target. Default `track-<era id>`. */
  readonly id?: string;
  /** Seed of every per-instance choice. Default `wearSeed(id)`. */
  readonly seed?: number;
  /** The stretch of the route to build, metres along it. Default the whole route. */
  readonly from?: number;
  readonly to?: number;
  /**
   * The ground the ballast toe meets, world (x, z) to height: the same function the terrain is drawn from, normally
   * {@link trackGround}'s. Default the formation level under the route (no terrain).
   */
  readonly ground?: (x: number, z: number) => number;
  /** Chunk length, metres: each chunk is one LOD group. Default 60. */
  readonly chunk?: number;
  /** Upkeep: scales the era's variation (well-kept 0.6, average 1, worn 1.5). Default average. */
  readonly maintenance?: Maintenance;
  /** Steam traction: cinders and soot between the rails. Default true before 1960. */
  readonly steam?: boolean;
  /**
   * How hard the line is worked, which sets the polished running band down the middle of each rail head: heavy (55 % of
   * the head's half width each side of its centre), regular (40 %), light (25 %) or disused (none: the whole head
   * rusts). Default regular.
   */
  readonly traffic?: TrackTraffic;
  /**
   * Library parts to draw in place of the generated sleepers, as their part.json files describe them (the track kit,
   * `track/kit/<family>/<id>` in the asset library): each sleeper takes a part of this era whose `state` matches its
   * seeded condition (cracked, rotted or chipped, worn, new), one of them by its seed, scaled to the era's sleeper. The
   * placements come back in `kit` (and `kit.json`) for {@link placeTrackKit}; the generated sleepers stay in the
   * glb as the collision and lower-level geometry. Parts of other eras or families are ignored; with none for this era
   * the generated sleepers are drawn. Default none.
   */
  readonly kit?: readonly TrackKitPart[];
}
/** A library track part as its part.json describes it. */
export interface TrackKitPart {
  readonly id: string;
  /** 'sleeper', 'fastening', 'joint', 'profile' or 'hero'; buildTrack places sleepers. */
  readonly family: string;
  /** The track era it was built for ({@link TRACK_ERAS} id). */
  readonly era: string;
  /** A sleeper's condition: new, worn, cracked, rotted (timber) or chipped (concrete). */
  readonly state?: string;
  /** The part's bounds in its own frame: metres, +Y up, +X along a sleeper's length, the bearing face at the bottom. */
  readonly footprint: { readonly min: readonly number[]; readonly max: readonly number[] };
  /** Named points; a sleeper's `rail-seat-left` height is its top, where the rail seats bear. */
  readonly sockets?: Readonly<Record<string, { readonly position?: readonly number[] }>>;
}
/** One library part's instances in one chunk: column-major 4 x 4 matrices (16 floats each) in the chunk node's space. */
export interface TrackKitPlacement {
  readonly part: string;
  readonly chunk: string;
  readonly matrices: Float32Array;
}
/** How hard a track is worked: the width of the polished running band on its rail heads ({@link TrackOptions.traffic}). */
export type TrackTraffic = 'heavy' | 'regular' | 'light' | 'disused';
/**
 * The running band's half width as a share of the rail head's half width, by traffic. Wheels polish the band of the head
 * they roll on; its width follows the spread of wheel profiles and hunting on the line, from about a quarter of the head
 * on a lightly used line to most of the crown under heavy mixed traffic (E. E. Magel, "Rolling Contact Fatigue: A
 * Comprehensive Review", US DOT FRA report DOT/FRA/ORD-11/24, 2011,
 * https://railroads.dot.gov/elibrary/rolling-contact-fatigue-comprehensive-review; E. Magel and J. Kalousek, "The
 * application of contact mechanics to rail profile design and rail grinding", Wear 253, 2002, 308-316,
 * https://doi.org/10.1016/S0043-1648(02)00123-4). A disused line has no band: the head rusts over in weeks.
 */
export const TRACK_RUNNING_BAND: Readonly<Record<TrackTraffic, number>> = Object.freeze({
  heavy: 0.55,
  regular: 0.4,
  light: 0.25,
  disused: 0,
});

/** One sleeper as placed: distance along the route, yaw and offsets, and its seeded condition. */
export interface TrackSleeper {
  readonly at: number;
  readonly yaw: number;
  readonly lateral: number;
  readonly wear: number;
  readonly rot: number;
  readonly cracked: boolean;
  /** Missing fastenings: bit k set for fastening k (left rail first). */
  readonly missing: number;
  readonly variant: number;
}
/** One rail joint (or weld) on the left or right rail. */
export interface TrackJoint {
  readonly at: number;
  readonly side: 'left' | 'right';
  readonly welded: boolean;
}
/** A chunk: its LOD group name and stretch of route. */
export interface TrackChunk {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}
/** The track's cross-section heights below top of rail, metres. */
export interface TrackSection {
  /** Gauge (between running edges) and the wheel contact base (rail-head centres), metres. */
  readonly gauge: number;
  readonly contactBase: number;
  readonly railHeight: number;
  readonly seat: number;
  /** Below top of rail: sleeper top, sleeper bottom (the bed) and the formation. */
  readonly sleeperTop: number;
  readonly bed: number;
  readonly formation: number;
  /** Half width of the formation the ballast stands on (to the ballast toe), metres. */
  readonly halfWidth: number;
}
/** What {@link buildTrack} returns: the library asset and what it placed. */
export interface TrackBuild {
  readonly id: string;
  readonly era: TrackEra;
  /** The route's content key ({@link RailTrack.key}): the track is built from exactly this alignment. */
  readonly route: string;
  readonly from: number;
  readonly to: number;
  readonly section: TrackSection;
  /** The traffic the rail heads' running band was drawn for. */
  readonly traffic: TrackTraffic;
  /** The library parts placed ({@link TrackOptions.kit}), by part and chunk; empty when none was given or matched. */
  readonly kit: readonly TrackKitPlacement[];
  readonly sleepers: readonly TrackSleeper[];
  readonly joints: readonly TrackJoint[];
  readonly chunks: readonly TrackChunk[];
  readonly scene: ExportScene;
  readonly glb: Uint8Array;
  readonly asset: Readonly<Record<string, unknown>>;
  readonly wear: WearRecord;
  /** asset.json and the .glb, by file name. */
  readonly files: Readonly<Record<string, Uint8Array | string>>;
  readonly report: { readonly triangles: readonly [number, number, number]; readonly vertices: number };
}

type Era = TrackEra;
const eraOf = (era: TrackOptions['era']): Era => {
  const e = typeof era === 'string' ? (TRACK_ERAS as Record<string, Era>)[era] : era;
  if (!e || typeof e !== 'object')
    throw trackError(`Unknown track era '${String(era)}'; choose one of ${Object.keys(TRACK_ERAS).join(', ')}.`);
  return e;
};
const val = (v: TrackValue | undefined, name: string, min = 0) => {
  const x = v?.value;
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || !v?.kind)
    throw trackError(`Track era value '${name}' is missing or not a number of ${min} or more with its kind.`);
  return x;
};

/** The cross-section of an era's track: gauge, contact base and the heights below top of rail. */
export function trackSection(era: TrackEraId | TrackEra): TrackSection {
  const e = eraOf(era);
  const gauge = RAIL_GAUGES[e.gauge];
  if (!gauge) throw trackError(`Unknown gauge '${e.gauge}'; choose one of ${Object.keys(RAIL_GAUGES).join(', ')}.`);
  const railHeight = val(e.rail.height, 'rail.height', 0.03),
    seat = val(e.fastening.seat, 'fastening.seat'),
    depth = val(e.sleeper.depth, 'sleeper.depth', 0.05),
    sleeperTop = railHeight + seat,
    bed = sleeperTop + depth,
    formation = bed + val(e.ballast.depth, 'ballast.depth'),
    cribTop = bed - depth * val(e.ballast.crib, 'ballast.crib'),
    shoulder = val(e.sleeper.length, 'sleeper.length', 0.5) / 2 + val(e.ballast.shoulder, 'ballast.shoulder');
  return {
    gauge,
    contactBase: gauge + RAIL_HEAD_OFFSET,
    railHeight,
    seat,
    sleeperTop,
    bed,
    formation,
    halfWidth: shoulder + (formation - cribTop) * val(e.ballast.slope, 'ballast.slope', 0.5),
  };
}

// ---- small geometry helpers -------------------------------------------------------------------------------------

type V3 = [number, number, number];
/** Seeded uniform in [0, 1) from integers (a 32-bit avalanche hash). */
const hash = (seed: number, a: number, b = 0, c = 0) => {
  let h = Math.imul(seed ^ Math.imul(a | 0, 0x27d4eb2d), 0x165667b1) ^ Math.imul(b | 0, 0x9e3779b1);
  h = Math.imul(h ^ Math.imul(c | 0, 0x85ebca77), 0xc2b2ae3d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Seeded, roughly normal (sum of three uniforms), mean 0, standard deviation 1. */
const gauss = (seed: number, a: number, b: number) =>
  (hash(seed, a, b, 1) + hash(seed, a, b, 2) + hash(seed, a, b, 3) - 1.5) * 2;

class Mesh {
  p: number[] = [];
  n: number[] = [];
  c: number[] = [];
  i: number[] = [];
  get count() {
    return this.p.length / 3;
  }
  v(p: ArrayLike<number>, n: ArrayLike<number>, c: ArrayLike<number>) {
    this.p.push(p[0], p[1], p[2]);
    this.n.push(n[0], n[1], n[2]);
    this.c.push(c[0], c[1], c[2], c[3]);
    return this.count - 1;
  }
  quad(a: number, b: number, c: number, d: number) {
    this.i.push(a, b, c, a, c, d);
  }
  /** A flat quad from four corners (counter-clockwise seen from outside) with one colour. */
  face(q: readonly V3[], col: ArrayLike<number>) {
    const e1 = sub(q[1], q[0]),
      e2 = sub(q[3], q[0]),
      nn = norm(cross(e1, e2));
    const b = this.count;
    for (const x of q) this.v(x, nn, col);
    this.quad(b, b + 1, b + 2, b + 3);
  }
  /** A box from its eight corners: bottom 0-3 and top 4-7, each going round the same way (either way). */
  box(corners: readonly V3[], col: ArrayLike<number>, bottom = true) {
    // Faces look out when (k1 - k0) x (k3 - k0) points from the bottom to the top; else go round the other way.
    const k =
      dot3(cross(sub(corners[1], corners[0]), sub(corners[3], corners[0])), sub(corners[4], corners[0])) >= 0
        ? corners
        : [0, 3, 2, 1, 4, 7, 6, 5].map((q) => corners[q]);
    if (bottom) this.face([k[0], k[3], k[2], k[1]], col);
    this.face([k[4], k[5], k[6], k[7]], col);
    for (let s = 0; s < 4; s++) {
      const s1 = (s + 1) % 4;
      this.face([k[s], k[s1], k[s1 + 4], k[s + 4]], col);
    }
  }
  /** A flat cap over a ring of points, facing `n`. */
  fan(ring: readonly V3[], n: V3, col: ArrayLike<number>) {
    const b = this.count;
    for (const p of ring) this.v(p, n, col);
    const out = dot3(cross(sub(ring[1], ring[0]), sub(ring[2], ring[0])), n) >= 0;
    for (let k = 1; k + 1 < ring.length; k++)
      if (out) this.i.push(b, b + k, b + k + 1);
      else this.i.push(b, b + k + 1, b + k);
  }
  /** A quad from four corners whose front faces the side `toward` points to. */
  facing(q: readonly V3[], toward: V3, cols: readonly ArrayLike<number>[]) {
    const n0 = norm(cross(sub(q[1], q[0]), sub(q[3], q[0])));
    const flip = dot3(n0, toward) < 0;
    const n: V3 = flip ? [-n0[0], -n0[1], -n0[2]] : n0;
    const b = this.count;
    q.forEach((p, i) => this.v(p, n, cols[i]));
    if (flip) this.quad(b, b + 3, b + 2, b + 1);
    else this.quad(b, b + 1, b + 2, b + 3);
  }
}
const dot3 = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The route's banked frame at a distance, relative to `origin`. */
interface Frame {
  readonly o: V3;
  readonly f: V3;
  readonly u: V3;
  readonly r: V3;
  /** Level right (horizontal, no cant). */
  readonly lr: V3;
}
function frameAt(route: RailTrack, s: number, origin: V3): Frame {
  const fr = route.at(s);
  const f: V3 = [fr.forward[0], fr.forward[1], fr.forward[2]];
  const l = Math.hypot(f[0], f[2]) || 1;
  return {
    o: [fr.position[0] - origin[0], fr.position[1] - origin[1], fr.position[2] - origin[2]],
    f,
    u: [fr.up[0], fr.up[1], fr.up[2]],
    r: [fr.right[0], fr.right[1], fr.right[2]],
    lr: [-f[2] / l, 0, f[0] / l],
  };
}
/** A point of the banked frame: `x` right, `y` up, `z` forward (metres). */
const at = (F: Frame, x: number, y: number, z = 0): V3 => [
  F.o[0] + F.r[0] * x + F.u[0] * y + F.f[0] * z,
  F.o[1] + F.r[1] * x + F.u[1] * y + F.f[1] * z,
  F.o[2] + F.r[2] * x + F.u[2] * y + F.f[2] * z,
];
const dir = (F: Frame, x: number, y: number, z = 0): V3 =>
  norm([
    F.r[0] * x + F.u[0] * y + F.f[0] * z,
    F.r[1] * x + F.u[1] * y + F.f[1] * z,
    F.r[2] * x + F.u[2] * y + F.f[2] * z,
  ]);

/**
 * A closed 2D section (x right, y up; counter-clockwise seen looking along +forward... vertices in order around it)
 * swept through `frames` with flat normals per section edge and smooth along the route. `colour(k, j)` gives each
 * vertex's wear masks, `place(j, x, y)` maps a section point at frame j (default the banked frame).
 */
function sweep(
  mesh: Mesh,
  section: readonly (readonly [number, number])[],
  frames: readonly Frame[],
  colour: (edge: number, frame: number) => ArrayLike<number>,
  place: (j: number, x: number, y: number) => V3 = (j, x, y) => at(frames[j], x, y),
  closed = true,
) {
  const K = section.length,
    edges = closed ? K : K - 1;
  for (let k = 0; k < edges; k++) {
    const p0 = section[k],
      p1 = section[(k + 1) % K];
    // Outward normal of a counter-clockwise section edge (x right, y up) is (dy, -dx).
    const ex = p1[0] - p0[0],
      ey = p1[1] - p0[1],
      el = Math.hypot(ex, ey) || 1;
    const nx = ey / el,
      ny = -ex / el;
    const base = mesh.count;
    for (let j = 0; j < frames.length; j++) {
      const n = dir(frames[j], nx, ny),
        col = colour(k, j);
      mesh.v(place(j, p0[0], p0[1]), n, col);
      mesh.v(place(j, p1[0], p1[1]), n, col);
    }
    for (let j = 0; j + 1 < frames.length; j++) {
      const a0 = base + j * 2;
      // Winding so the face looks out along the section normal when the frames run along +forward.
      mesh.quad(a0, a0 + 2, a0 + 3, a0 + 1);
    }
  }
}

/** The rail cross-section, top of rail at y = 0, centred at x = 0, counter-clockwise from the crown's right. */
function railSection(e: Era, simple = 0): [number, number][] {
  const H = e.rail.height.value,
    hw = e.rail.headWidth.value / 2,
    hd = e.rail.headDepth.value,
    w = e.rail.web.value / 2,
    fw = e.rail.footWidth.value / 2,
    fd = e.rail.footDepth.value;
  // Every level's crown is at the top of rail, where the wheels run (KB-TRACK-CONTACTMODEL1: a chamfered LOD1 head
  // 3 mm low left every tread on it unresolved).
  if (simple === 2)
    return [
      [hw, 0],
      [hw, -H],
      [-hw, -H],
      [-hw, 0],
    ].reverse() as [number, number][];
  let right: [number, number][];
  if (e.rail.profile === 'bullhead')
    right =
      simple === 1
        ? [
            [0.6 * hw, 0],
            [hw, -0.25 * hd],
            [hw, -hd],
            [w, -hd - 0.1 * hd],
            [w, -H + fd + 0.1 * fd],
            [fw, -H + fd],
            [fw, -H + 0.3 * fd],
            [0.6 * fw, -H],
          ]
        : [
            [0.55 * hw, 0],
            [0.95 * hw, -0.12 * hd],
            [hw, -0.4 * hd],
            [hw, -0.85 * hd],
            [0.75 * hw, -hd],
            [w, -hd - 0.25 * hd],
            [w, -H + fd + 0.25 * fd],
            [0.75 * fw, -H + fd],
            [fw, -H + 0.85 * fd],
            [fw, -H + 0.3 * fd],
            [0.9 * fw, -H + 0.05 * fd],
            [0.55 * fw, -H],
          ];
  else
    right =
      simple === 1
        ? [
            [0.6 * hw, 0],
            [hw, -0.2 * hd],
            [hw, -hd],
            [w, -hd - 0.15 * hd],
            [w, -H + fd + 0.3 * fd],
            [fw, -H + fd * 0.5],
            [fw, -H],
          ]
        : [
            [0.55 * hw, 0],
            [0.93 * hw, -0.08 * hd],
            [hw, -0.35 * hd],
            [hw, -0.9 * hd],
            [0.8 * hw, -hd],
            [w * 1.4, -hd - 0.12 * (H - hd - fd)],
            [w, -hd - 0.3 * (H - hd - fd)],
            [w, -H + fd + 0.3 * (H - hd - fd)],
            [w * 1.6, -H + fd + 0.1 * (H - hd - fd)],
            [fw, -H + fd * 0.6],
            [fw, -H],
          ];
  // Clockwise down the right side, across the bottom, up the left side: reverse for counter-clockwise.
  const loop: [number, number][] = [...right, ...right.map(([x, y]) => [-x, y] as [number, number]).reverse()];
  const ccw = loop.reverse();
  // The flat-bottom foot underside must be exact at y = -H (the seat), already so; close at the crown.
  return ccw;
}

/** Mask colours: r grime, g wear, b soot, a fade (the vehicle wear channels). */
const col = (r: number, g: number, b: number, f: number) => [clamp01(r), clamp01(g), clamp01(b), clamp01(f)];
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * How a scanned material shows its COLOR_0 masks (`extras.tint` and `extras.masks`, read by installWear): the tint
 * multiplies the scan, and each channel's layer overrides installWear's default (a fade, r grime, g wear, b soot).
 */
interface TrackLook {
  readonly tint?: readonly [number, number, number];
  readonly masks?: Readonly<
    Partial<
      Record<
        'r' | 'g' | 'b' | 'a',
        {
          readonly color?: readonly [number, number, number];
          readonly opacity?: number;
          readonly roughness?: number;
          readonly metalness?: number;
          readonly textured?: boolean;
        }
      >
    >
  >;
}
// Ballast in service is never the quarry's clean grey: fines from its own breakdown, blown soil and spilled load foul it
// from the bottom up and dust its top brown (E. T. Selig and J. M. Waters, "Track Geotechnology and Substructure
// Management", Thomas Telford, 1994, chapter 8, ballast fouling, https://doi.org/10.1680/tgasm.20139), and iron oxide
// from the wheels, rails, brake blocks and fastenings stains the stone under and beside each rail red-brown. Its fade
// mask (a) is those fines, darkest at the toe where the bed meets the cess, and its wear mask (g) that rust stain.
const BALLAST_LOOK: TrackLook = {
  masks: {
    a: { color: [0.22, 0.19, 0.15], opacity: 0.9 },
    g: { color: [0.62, 0.36, 0.2], roughness: 0.95, metalness: 0, textured: true },
  },
};
// Steel the wheels polish is bare iron: F0 about (0.56, 0.57, 0.58) (N. Hoffman, "Background: Physics and Math of
// Shading", SIGGRAPH 2013 Physically Based Shading course, https://blog.selfshadow.com/publications/s2013-shading-course/),
// smoothed to roughness 0.25 by rolling and slip; the wear mask (g) of a rail is its running band.
const RAIL_LOOK: TrackLook = {
  masks: { g: { color: [0.56, 0.57, 0.58], roughness: 0.25, metalness: 1, textured: false } },
};
// Abraded wood and concrete stay dielectric (installWear's default wear is a lightly metallic polish for paint on iron).
const ABRADED: TrackLook = { masks: { g: { roughness: 0.75, metalness: 0 } } };
const MATERIALS: Record<string, { color: string; roughness: number; metalness: number; scan: string; look?: TrackLook }> = {
  rail: { color: '#4b3d33', roughness: 0.55, metalness: 0.35, scan: 'polyhaven:rust_coarse_01', look: RAIL_LOOK },
  fastening: { color: '#3d3530', roughness: 0.7, metalness: 0.3, scan: 'polyhaven:rust_coarse_01' },
  'hewn-timber': { color: '#5b4a3a', roughness: 0.9, metalness: 0, scan: 'polyhaven:rough_wood', look: ABRADED },
  'sawn-timber': { color: '#3a2e25', roughness: 0.85, metalness: 0, scan: 'polyhaven:weathered_brown_planks', look: ABRADED },
  concrete: { color: '#a19d95', roughness: 0.85, metalness: 0, scan: 'polyhaven:concrete_floor_worn_001', look: ABRADED },
  earth: { color: '#6b5a46', roughness: 0.95, metalness: 0, scan: 'polyhaven:brown_mud_dry', look: BALLAST_LOOK },
  cinders: { color: '#3c3835', roughness: 0.95, metalness: 0, scan: 'polyhaven:gravel_floor', look: BALLAST_LOOK },
  // The gravel and stone scans are photographed clean and bright; in service the stone reads about 0.6 of that.
  gravel: { color: '#857c70', roughness: 0.92, metalness: 0, scan: 'polyhaven:gravel_floor_02', look: { ...BALLAST_LOOK, tint: [0.6, 0.57, 0.53] } },
  stone: { color: '#7b7770', roughness: 0.9, metalness: 0, scan: 'polyhaven:rocky_gravel', look: { ...BALLAST_LOOK, tint: [0.6, 0.58, 0.55] } },
};
const srgb = (h: string) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
/** The scanned CC0 sets the track's materials show (Poly Haven, https://polyhaven.com/license), by material. */
export const TRACK_SCANS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(MATERIALS).map(([k, v]) => [k, v.scan])),
);
const material = (key: string): MaterialData => {
  const x = MATERIALS[key];
  return {
    name: `track-${key}`,
    color: [...srgb(x.color), 1],
    roughness: x.roughness,
    metalness: x.metalness,
    extras: { scan: x.scan, uvMetres: 1, ...(x.look as Record<string, unknown> | undefined) },
  };
};

// ---- the generator ----------------------------------------------------------------------------------------------

const SCALE: Record<Maintenance, number> = { 'well-kept': 0.6, average: 1, worn: 1.5 };
/**
 * The clearance between a part and the part it rests on (sleeper on ballast, plate on sleeper, rail on its seat): 0.5 mm,
 * inside the 1 mm a `supported` contact allows and above what the route's cant and grade change across one seat (well
 * under 0.2 mm on any laid curve), so a part bears on its support and never passes into it (KB-TRACK-OVERLAP1).
 */
const SEAT_GAP = 0.0005,
  /** The plan clearance of the crib's stone fill from each sleeper face and from the ballast trough. */
  CRIB_CLEAR = 0.005;

/**
 * Builds the visible track along `route` (the same {@link RailTrack} the rail solver runs on) for an era: rails swept
 * continuously through curves, grades and cant at the era's gauge; sleepers, fastenings and joints at the era's
 * spacing, each seeded per instance; the ballast bed, shoulder, slope and crib down to the ground; three LODs per
 * chunk; contact intent so the frame check, the wheels and the collision-ownership check accept it.
 * Deterministic: the same route, era, options and seed give the same bytes.
 * @throws MargoError for an unknown era, a bad era value or a stretch outside the route.
 */
export function buildTrack(route: RailTrack, options: TrackOptions): TrackBuild {
  if (!route || typeof route.at !== 'function' || !(route.length > 0) || typeof route.key !== 'string')
    throw trackError('buildTrack needs the RailTrack the rail physics runs on (@margoengine/physics/rail railTrack).');
  const e = eraOf(options?.era);
  const sec = trackSection(e);
  const id = options.id ?? `track-${e.id}`;
  // The id is the scene's contact model name (KB-TRACK-CONTACTMODEL1), which 'terrain' is reserved from.
  if (typeof id !== 'string' || !id.trim() || id === 'terrain')
    throw trackError("Track id must be a name other than 'terrain' (the drawn terrain's contact model).");
  const seed = (options.seed ?? wearSeed(id)) >>> 0;
  const from = options.from ?? 0,
    to = options.to ?? route.length;
  if (!(from >= 0 && to <= route.length + 1e-9 && to - from >= 1))
    throw trackError(`Track stretch ${from} to ${to} m is not inside the route (0 to ${route.length.toFixed(2)} m).`);
  const chunkLength = options.chunk ?? 60;
  if (!(chunkLength >= 5)) throw trackError('Track chunk must be 5 m or more.');
  const scale = SCALE[options.maintenance ?? 'average'];
  if (scale === undefined) throw trackError('Track maintenance must be well-kept, average or worn.');
  const steam = options.steam ?? e.years[0] < 1960;
  const band = TRACK_RUNNING_BAND[options.traffic ?? 'regular'];
  if (band === undefined) throw trackError('Track traffic must be heavy, regular, light or disused.');
  const half = sec.contactBase / 2;
  const sleeperLength = val(e.sleeper.length, 'sleeper.length'),
    sleeperWidth = val(e.sleeper.width, 'sleeper.width', 0.05),
    sleeperDepth = val(e.sleeper.depth, 'sleeper.depth'),
    spacing = val(e.sleeper.spacing, 'sleeper.spacing', 0.2),
    shoulder = val(e.ballast.shoulder, 'ballast.shoulder'),
    slope = val(e.ballast.slope, 'ballast.slope', 0.5),
    cribTop = -sec.bed + sleeperDepth * val(e.ballast.crib, 'ballast.crib'),
    incline = val(e.rail.inclination, 'rail.inclination');
  if (sleeperWidth >= spacing) throw trackError('Track era sleepers are wider than their spacing.');
  const c = e.condition;
  const twist = val(c.twist, 'condition.twist') * scale,
    offset = val(c.offset, 'condition.offset') * scale,
    wearMean = clamp01(val(c.wear, 'condition.wear') * scale),
    rotMean = clamp01(val(c.rot, 'condition.rot') * scale),
    cracked = clamp01(val(c.cracked, 'condition.cracked') * scale),
    missingShare = clamp01(val(c.missingSpike, 'condition.missingSpike') * scale);

  // Sleepers: evenly spaced from the start, each nudged and turned by its own seeded draw.
  const sleepers: TrackSleeper[] = [];
  const count = Math.floor((to - from - sleeperWidth) / spacing) + 1;
  const fastenings = e.fastening.kind === 'spike' ? 4 : e.fastening.kind === 'clip' ? 4 : 2;
  // A sleeper's end stays 10 mm inside the ballast bed's trough (bed half-width sleeperLength / 2 + 0.06), whatever its
  // seeded turn and shift, so no part passes into another (KB-TRACK-OVERLAP1).
  const reach = (yaw: number) => (sleeperLength / 2) * Math.cos(yaw) + (sleeperWidth / 2) * Math.abs(Math.sin(yaw));
  for (let i = 0; i < count; i++) {
    const g = (k: number) => gauss(seed, i, k);
    const along = Math.max(-0.3, Math.min(0.3, g(1) * offset)) * spacing;
    const yaw = Math.max(-3, Math.min(3, g(2))) * twist,
      room = Math.max(0, sleeperLength / 2 + 0.05 - reach(yaw));
    let missing = 0;
    for (let k = 0; k < fastenings; k++) if (hash(seed, i, 100 + k) < missingShare) missing |= 1 << k;
    sleepers.push({
      at: from + sleeperWidth / 2 + i * spacing + Math.max(-spacing * 0.2, Math.min(spacing * 0.2, along)),
      yaw,
      lateral: Math.max(-room, Math.min(room, Math.max(-3, Math.min(3, g(3))) * offset)),
      wear: clamp01(wearMean + (hash(seed, i, 4) - 0.5) * 0.6),
      rot: clamp01(rotMean * (0.3 + 1.4 * hash(seed, i, 5) ** 1.5)),
      cracked: hash(seed, i, 6) < cracked,
      missing,
      variant: Math.floor(hash(seed, i, 7) * 4),
    });
  }
  // Library sleepers: one per sleeper, of the era and the state its seeded condition calls for (any of the era's when
  // none has that state), one of the candidates by its seed.
  const kitSleepers = (options.kit ?? []).filter((p) => p?.family === 'sleeper' && p.era === e.id);
  for (const p of kitSleepers) {
    const lo = p.footprint?.min,
      hi = p.footprint?.max;
    if (!lo || !hi || ![0, 1, 2].every((k) => Number.isFinite(lo[k]) && Number.isFinite(hi[k]) && hi[k] - lo[k] > 0.01))
      throw trackError(`Track kit part ${p.id} needs a footprint {min, max} at least 10 mm deep on every axis.`);
  }
  const concreteSleeper = e.sleeper.material === 'concrete';
  const kitOf = sleepers.map((sl, i) => {
    if (!kitSleepers.length) return undefined;
    const wanted = sl.cracked ? 'cracked' : sl.rot > 0.5 ? (concreteSleeper ? 'chipped' : 'rotted') : sl.wear > 0.55 ? 'worn' : 'new';
    const pool = kitSleepers.some((p) => p.state === wanted) ? kitSleepers.filter((p) => p.state === wanted) : kitSleepers;
    return pool[Math.min(pool.length - 1, Math.floor(hash(seed, i, 8) * pool.length))];
  });
  const kit: TrackKitPlacement[] = [];
  // Joints: every rail length from the start (staggered: the right rail half a length on), or welds.
  const joints: TrackJoint[] = [];
  const welded = !e.rail.length;
  const jointLength = welded ? val(e.rail.weldSpacing, 'rail.weldSpacing', 10) : val(e.rail.length, 'rail.length', 3);
  for (const side of ['left', 'right'] as const) {
    const shift = side === 'right' && e.rail.joints === 'staggered' ? jointLength / 2 : 0;
    for (let s = from + jointLength * (0.5 + hash(seed, 900) * 0.25) + shift; s < to; s += jointLength)
      joints.push({ at: s, side, welded });
  }
  joints.sort((x, y) => x.at - y.at || (x.side < y.side ? -1 : 1));
  const indexOf = new Map(sleepers.map((s, i) => [s, i]));

  const ground = options.ground;
  const nodes: ExportNode[] = [];
  const lod0Colors: Float32Array[] = [];
  const triangles: [number, number, number] = [0, 0, 0];
  let vertices = 0;
  const mats = {
    rail: material('rail'),
    fastening: material('fastening'),
    sleeper: material(e.sleeper.material),
    ballast: material(e.ballast.material),
  };
  const footY = -sec.railHeight,
    topY = -sec.sleeperTop,
    bedY = -sec.bed;
  const formY = -sec.formation;
  const sideSign = (side: 'left' | 'right') => (side === 'left' ? -1 : 1);

  // A rail's section as swept: inclined toward the track centre about the crown, its foot bottom kept flat; lower levels
  // have no fastenings, so their foot reaches down to the sleeper top.
  // The running band's half width on the head, and the level's section with the band's edges on its flat crown (lod0),
  // so the band's faces carry the polish and the crown beside it the rust; railOutline turns it as laid.
  const bw = band * (e.rail.headWidth.value / 2);
  const railCrown = (level: 0 | 1 | 2): [number, number][] => {
    let section = railSection(e, level);
    if (level === 0 && bw > 0) {
      const k = section.findIndex(([x, y], i) => {
        const [nx, ny] = section[(i + 1) % section.length];
        return y === 0 && ny === 0 && Math.min(x, nx) < -bw && Math.max(x, nx) > bw;
      });
      if (k >= 0) {
        const edge = section[k][0] < section[(k + 1) % section.length][0] ? [-bw, bw] : [bw, -bw];
        section = [...section.slice(0, k + 1), [edge[0], 0], [edge[1], 0], ...section.slice(k + 1)] as [number, number][];
      }
    }
    return section;
  };
  const railOutline = (level: 0 | 1 | 2, sg: number): [number, number][] => {
    const drop = level === 0 ? 0 : sec.seat;
    return railCrown(level).map(([x, y]) => {
      const yy = y <= -sec.railHeight + 1e-9 ? y - drop : y;
      const ang = -sg * incline,
        cx = x * Math.cos(ang) - yy * Math.sin(ang),
        cy = x * Math.sin(ang) + yy * Math.cos(ang);
      return [cx, yy <= -sec.railHeight - drop + 1e-9 ? yy : cy] as [number, number];
    });
  };
  // How far the LOD0 rail reaches across from its centre toward side `s` (+1 right) within heights y0..y1, and its
  // highest point within x0..x1 (rail-centre coordinates): what a fastening beside or over the foot must clear.
  const railReach = (sg: number, s: number, y0: number, y1: number) => {
    const o = railOutline(0, sg);
    let best = -Infinity;
    for (let i = 0; i < o.length; i++) {
      const [ax, ay] = o[i],
        [bx, by] = o[(i + 1) % o.length];
      for (const t of [0, 1, (y0 - ay) / (by - ay || 1e-12), (y1 - ay) / (by - ay || 1e-12)]) {
        if (!(t >= 0 && t <= 1)) continue;
        const x = ax + (bx - ax) * t,
          y = ay + (by - ay) * t;
        if (y >= y0 - 1e-9 && y <= y1 + 1e-9) best = Math.max(best, s * x);
      }
    }
    return best;
  };
  const railTop = (sg: number, x0: number, x1: number) => {
    const o = railOutline(0, sg);
    let best = -Infinity;
    for (let i = 0; i < o.length; i++) {
      const [ax, ay] = o[i],
        [bx, by] = o[(i + 1) % o.length];
      for (const t of [0, 1, (x0 - ax) / (bx - ax || 1e-12), (x1 - ax) / (bx - ax || 1e-12)]) {
        if (!(t >= 0 && t <= 1)) continue;
        const x = ax + (bx - ax) * t,
          y = ay + (by - ay) * t;
        if (x >= Math.min(x0, x1) - 1e-9 && x <= Math.max(x0, x1) + 1e-9) best = Math.max(best, y);
      }
    }
    return best;
  };
  // Where a sleeper crosses rail `sg`: its own across coordinate there, and the route station (a turned sleeper meets
  // the two rails at different stations).
  const crossing = (sl: TrackSleeper, sg: number) => {
    const x = (sg * half - sl.lateral) / Math.cos(sl.yaw);
    return { x, at: sl.at - x * Math.sin(sl.yaw) };
  };
  // The across reach of everything a rail seat carries, from the rail centre: the plate or chair base, or the spikes,
  // clips and jaws beside the foot; the sleeper top is flat over it, so whatever rests there bears on a plane.
  const seatReach = Math.max(val(e.fastening.baseLength, 'fastening.baseLength') / 2, e.rail.footWidth.value / 2 + 0.07),
    seatAlong = Math.max(val(e.fastening.baseWidth, 'fastening.baseWidth') / 2, sleeperWidth / 2);
  // Where a sleeper face (side `z` = +1 forward) stands along the route at across `x`.
  const face = (sl: TrackSleeper, z: number, x: number) => {
    const zz = (z * sleeperWidth) / 2,
      xl = (x - sl.lateral - zz * Math.sin(sl.yaw)) / Math.cos(sl.yaw);
    return sl.at - xl * Math.sin(sl.yaw) + zz * Math.cos(sl.yaw);
  };

  // Chunks, cut between sleepers: lodSwitch can show two neighbouring chunks at different levels, and a seat (plate,
  // chair, spikes, clips) or joint bar of one chunk that ran on past the cut would pass into the other chunk's simpler
  // rail. So each inner cut sits in the middle of the crib gap nearest its even share whose seats, at either rail and
  // with each sleeper's turn, and joint bars all stay at least 10 mm off it (KB-TRACK-OVERLAP1).
  const barHalf = welded ? 0.02 : val(e.rail.barLength, 'rail.barLength') / 2;
  const cut = (b: number) => {
    // A clear gap is always within a rail length or two; look 10 m either way.
    const near = joints.filter((j) => Math.abs(j.at - b) < 12);
    let best = NaN;
    for (let i = 0; i + 1 < sleepers.length; i++) {
      const m = (sleepers[i].at + sleepers[i + 1].at) / 2;
      if (Math.abs(m - b) > 10 || Math.abs(m - b) >= Math.abs(best - b)) continue;
      const seats = [sleepers[i], sleepers[i + 1]].flatMap((sl) =>
        [-1, 1].map((sg) => Math.abs(m - crossing(sl, sg).at) - seatAlong - seatReach * Math.abs(Math.sin(sl.yaw))),
      );
      if (Math.min(...seats, ...near.map((j) => Math.abs(m - j.at) - barHalf)) >= 0.01) best = m;
    }
    if (best !== best) throw trackError('No crib gap within 10 m is clear of every seat and joint bar to cut a chunk at.');
    return best;
  };
  const nChunks = Math.max(1, Math.round((to - from) / chunkLength));
  const cuts = [from, ...Array.from({ length: nChunks - 1 }, (_, k) => cut(from + ((to - from) * (k + 1)) / nChunks)), to];
  const chunks: TrackChunk[] = [];
  for (let k = 0; k < nChunks; k++) chunks.push({ name: `c${k}`, from: cuts[k], to: cuts[k + 1] });

  for (const [ci, ch] of chunks.entries()) {
    const o0 = route.at(ch.from).position;
    const origin: V3 = [o0[0], o0[1], o0[2]];
    const mine = sleepers.filter((s) => s.at >= ch.from && s.at < ch.to);
    const myJoints = joints.filter((j) => j.at >= ch.from && j.at < ch.to);
    // Stations: the chunk ends, every sleeper centre (so rail feet stand over every seat; at most 0.8 m apart, a
    // chord error under 1 mm on a 100 m radius) and every joint; never closer than 2 cm.
    const stationSet = [ch.from, ch.to];
    for (const s of mine) stationSet.push(s.at);
    for (const j of myJoints) stationSet.push(j.at);
    const stations = [...new Set(stationSet.filter((s) => s >= ch.from && s <= ch.to))].sort((x, y) => x - y);
    const st: number[] = [];
    for (const s of stations) if (!st.length || s - st[st.length - 1] > 0.02 || s === ch.to) st.push(s);
    if (st.length > 1 && st[st.length - 1] - st[st.length - 2] <= 0.02 && st.length > 2) st.splice(st.length - 2, 1);
    const frames = st.map((s) => frameAt(route, s, origin));
    const sleeperStations = [ch.from, ...mine.map((s) => s.at), ch.to];
    const rowStations = sleeperStations.filter((s, i, a) => i === 0 || i === a.length - 1 || (s - a[i - 1] > 0.02 && a[a.length - 1] - s > 0.02));
    const sleeperFrames = sleeperStations.map((s) => frameAt(route, s, origin));

    // ---- rails -------------------------------------------------------------------------------------------------
    const railMesh = (level: 0 | 1 | 2) => {
      const mesh = new Mesh();
      const fr = level === 0 ? frames : sleeperFrames;
      const ss = level === 0 ? st : sleeperStations;
      for (const side of ['left', 'right'] as const) {
        const sg = sideSign(side);
        const section = railOutline(level, sg),
          raw = railCrown(level);
        const nearJoint = (s: number) => joints.some((j) => j.side === side && Math.abs(j.at - s) < 0.004);
        sweep(
          mesh,
          section,
          fr,
          (k, j) => {
            const [x0, y0] = raw[k],
              [x1, y1] = raw[(k + 1) % raw.length];
            const y = (y0 + y1) / 2;
            const top = y > -0.15 * sec.railHeight,
              crown = y0 === 0 && y1 === 0;
            // The running band polished bright (lod0 draws its edges; a lower level's one crown face carries its share),
            // the crown beside it and the head's sides rusted, the web and foot dull with grime and soot.
            const polish = !crown ? 0 : level === 0 ? (Math.abs(x0 + x1) / 2 < bw - 1e-9 ? 1 : 0) : band;
            const seam = nearJoint(ss[j]) ? 0.5 : 0;
            return col(
              (top ? 0.1 + 0.15 * (1 - polish) : 0.45) + seam + 0.15 * hash(seed, ci, j, k + (side === 'left' ? 0 : 50)),
              top ? 0.95 * polish : 0.15,
              steam && !top ? 0.25 : 0,
              top ? 0 : 0.35,
            );
          },
          (j, x, y) => at(fr[j], sg * half + x, y),
        );
        // The track's own ends get caps.
        for (const [j, cap] of [
          [0, ch.from <= from + 1e-9],
          [fr.length - 1, ch.to >= to - 1e-9],
        ] as const)
          if (cap) {
            const F = fr[j];
            mesh.fan(
              section.map(([x, y]) => at(F, sg * half + x, y)),
              dir(F, 0, 0, j === 0 ? -1 : 1),
              col(0.4, 0.2, 0, 0.3),
            );
          }
        if (level !== 0) continue;
        // Joint bars and bolts (or weld collars), straight pieces in the joint's frame.
        for (const jt of myJoints.filter((j) => j.side === side)) {
          const F = frameAt(route, jt.at, origin);
          const hd = e.rail.headDepth.value,
            fd = e.rail.footDepth.value,
            yTop = -hd - 0.004,
            yBot = -sec.railHeight + fd + 0.004,
            // The bar's inner face clears the inclined rail between its top and foot by a seat gap, so a bar that runs
            // on past a chunk seam stays out of the next chunk's rail.
            w = (s: number) => railReach(sg, s, yBot, yTop) + SEAT_GAP;
          if (jt.welded) {
            // A thermite weld collar: a band round the web and foot, 40 mm long, proud of the rail by a few mm.
            for (const s of [-1, 1])
              mesh.box(
                [
                  at(F, sg * half + s * w(s), yBot, -0.02),
                  at(F, sg * half + s * (w(s) + 0.01), yBot, -0.02),
                  at(F, sg * half + s * (w(s) + 0.01), yBot, 0.02),
                  at(F, sg * half + s * w(s), yBot, 0.02),
                  at(F, sg * half + s * w(s), yTop, -0.02),
                  at(F, sg * half + s * (w(s) + 0.008), yTop, -0.02),
                  at(F, sg * half + s * (w(s) + 0.008), yTop, 0.02),
                  at(F, sg * half + s * w(s), yTop, 0.02),
                ],
                col(0.5, 0.3, 0, 0.2),
              );
            continue;
          }
          const L = val(e.rail.barLength, 'rail.barLength') / 2,
            th = 0.018;
          for (const s of [-1, 1]) {
            const x0 = sg * half + s * w(s),
              x1 = sg * half + s * (w(s) + th);
            const k: V3[] = [
              at(F, x0, yBot, -L),
              at(F, x1, yBot, -L),
              at(F, x1, yBot, L),
              at(F, x0, yBot, L),
              at(F, x0, yTop, -L),
              at(F, x1, yTop, -L),
              at(F, x1, yTop, L),
              at(F, x0, yTop, L),
            ];
            mesh.box(s > 0 ? k : [k[3], k[2], k[1], k[0], k[7], k[6], k[5], k[4]], col(0.55, 0.25, 0, 0.3));
            // Bolt heads and nuts along the bar.
            const n = e.rail.bolts;
            for (let b = 0; b < n; b++) {
              const z = -L + ((b + 0.5) * 2 * L) / n,
                hb = 0.014,
                ym = (yTop + yBot) / 2;
              const xa = x1,
                xb = x1 + s * 0.012;
              const q: V3[] = [
                at(F, xa, ym - hb, z - hb),
                at(F, xb, ym - hb, z - hb),
                at(F, xb, ym - hb, z + hb),
                at(F, xa, ym - hb, z + hb),
                at(F, xa, ym + hb, z - hb),
                at(F, xb, ym + hb, z - hb),
                at(F, xb, ym + hb, z + hb),
                at(F, xa, ym + hb, z + hb),
              ];
              mesh.box(s > 0 ? q : [q[3], q[2], q[1], q[0], q[7], q[6], q[5], q[4]], col(0.6, 0.35, 0, 0.3));
            }
          }
        }
      }
      return mesh;
    };

    // ---- sleepers ----------------------------------------------------------------------------------------------
    const sleeperFrame = (sl: TrackSleeper) => {
      const F = frameAt(route, sl.at, origin);
      const cy = Math.cos(sl.yaw),
        sy = Math.sin(sl.yaw);
      // Turned about the banked up axis by the yaw, shifted across by the lateral offset.
      const r: V3 = norm([F.r[0] * cy - F.f[0] * sy, F.r[1] * cy - F.f[1] * sy, F.r[2] * cy - F.f[2] * sy]);
      const f: V3 = norm(cross(F.u, r));
      return { o: at(F, sl.lateral, 0), f, u: F.u, r, lr: F.lr } as Frame;
    };
    // The library sleepers of this chunk: each part's footprint scaled to the era's sleeper, its bearing face on the bed
    // and its rail seats at the sleeper top, turned and shifted as the generated one.
    {
      const rows = new Map<string, number[]>();
      for (const sl of mine) {
        const part = kitOf[indexOf.get(sl)!];
        if (!part) continue;
        const F = sleeperFrame(sl),
          lo = part.footprint.min,
          hi = part.footprint.max,
          seatTop = part.sockets?.['rail-seat-left']?.position?.[1],
          top = typeof seatTop === 'number' && seatTop > lo[1] + 0.01 ? seatTop : hi[1];
        const sx = sleeperLength / (hi[0] - lo[0]),
          sy = (topY - SEAT_GAP - (bedY + SEAT_GAP)) / (top - lo[1]),
          sz = sleeperWidth / (hi[2] - lo[2]);
        const X = F.r.map((v) => v * sx),
          Y = F.u.map((v) => v * sy),
          Z = cross(F.r, F.u).map((v) => v * sz),
          base = at(F, 0, bedY + SEAT_GAP),
          cx = (lo[0] + hi[0]) / 2,
          cz = (lo[2] + hi[2]) / 2;
        const o = [0, 1, 2].map((k) => base[k] - X[k] * cx - Y[k] * lo[1] - Z[k] * cz);
        const list = rows.get(part.id) ?? rows.set(part.id, []).get(part.id)!;
        list.push(X[0], X[1], X[2], 0, Y[0], Y[1], Y[2], 0, Z[0], Z[1], Z[2], 0, o[0], o[1], o[2], 1);
      }
      for (const [part, list] of [...rows].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
        kit.push({ part, chunk: ch.name, matrices: Float32Array.from(list) });
    }
    const sleeperMesh = (level: 0 | 1 | 2) => {
      const mesh = new Mesh();
      for (const sl of mine) {
        const F = sleeperFrame(sl);
        const gi = indexOf.get(sl)!;
        const L = sleeperLength / 2,
          W = sleeperWidth / 2,
          D = sleeperDepth;
        const masks = (x: number, y: number) => {
          const nearRail = Math.abs(Math.abs(x) - half) < 0.15;
          const centre = Math.abs(x) < half - 0.2;
          return col(
            0.25 + 0.45 * sl.wear * (nearRail ? 1.3 : 0.8) + 0.1 * hash(seed, gi, 20),
            (nearRail && y > topY - 0.01 ? 0.6 : 0.1) * (0.5 + sl.wear),
            steam && centre && y > topY - 0.01 ? 0.35 + 0.3 * hash(seed, gi, 21) : 0.03,
            (e.sleeper.material === 'concrete' ? 0.15 : 0.35) + 0.55 * sl.rot,
          );
        };
        // A sleeper stands SEAT_GAP above the ballast bed, and its top SEAT_GAP below what rests on it.
        const sBot = bedY + SEAT_GAP,
          sTop = topY - SEAT_GAP;
        if (level > 0) {
          const k: V3[] = [
            at(F, -L, sBot, -W),
            at(F, L, sBot, -W),
            at(F, L, sBot, W),
            at(F, -L, sBot, W),
            at(F, -L, sTop, -W),
            at(F, L, sTop, -W),
            at(F, L, sTop, W),
            at(F, -L, sTop, W),
          ];
          mesh.box([k[0], k[3], k[2], k[1], k[4], k[7], k[6], k[5]], masks(0, topY), level === 1);
          continue;
        }
        // LOD0: a section across the sleeper's width swept along its length, so the top can be hewn, rotted at the
        // ends, cracked along the middle and, for concrete, thinner between the rail seats.
        const hewn = e.sleeper.material === 'hewn-timber',
          concrete = e.sleeper.material === 'concrete';
        // The rail seats: flat at sTop over everything a seat carries, the seat turned with the sleeper.
        const seats = [-1, 1].map((sg) => crossing(sl, sg).x),
          zone = seatReach + seatAlong * Math.abs(Math.sin(sl.yaw)) + 0.01,
          inSeat = (x: number) => seats.some((c) => Math.abs(x - c) <= zone + 1e-9);
        const segs = 6;
        // The seat edges always stay; an even section within 2 mm of one gives way to it (a dropped edge would let the
        // hewn top slope up into the seat).
        const edges = seats.flatMap((c) => [c - zone, c + zone]).filter((x) => x > -L && x < L);
        const xs = [
          ...Array.from({ length: segs + 1 }, (_, q) => -L + (2 * L * q) / segs).filter(
            (x, q) => q === 0 || q === segs || edges.every((g) => Math.abs(x - g) > 0.002),
          ),
          ...edges,
        ].sort((a, b) => a - b);
        const cham = concrete ? 0.012 : 0.008;
        const top = (x: number, z: number, q: number) => {
          let y = sTop;
          if (inSeat(x)) return sl.cracked && Math.abs(z) < 0.2 * W && (sl.variant & 1 ? x > -L * 0.2 : x < L * 0.3) ? y - 0.012 : y;
          if (hewn) y += (hash(seed, gi, 30 + q, z > 0 ? 1 : 0) - 0.5) * 0.012;
          if (concrete) y -= 0.035 * Math.max(0, 1 - Math.abs(x) / (half - 0.25)) ** 0.5;
          // Rot rounds and lowers the ends.
          const endDist = L - Math.abs(x);
          if (endDist < 0.25) y -= sl.rot * 0.035 * (1 - endDist / 0.25) ** 2;
          // A crack: a groove along the middle of the top over the cracked part.
          if (sl.cracked && Math.abs(z) < 0.2 * W && (sl.variant & 1 ? x > -L * 0.2 : x < L * 0.3)) y -= 0.012;
          return y;
        };
        const zs = [-W, -W + cham, -0.2 * W, 0, 0.2 * W, W - cham, W];
        const sectionAt = (x: number, q: number): V3[] => {
          const w = hewn ? W * (0.92 + 0.08 * hash(seed, gi, 60 + q)) : W;
          return [
            at(F, x, sBot, -W),
            ...zs.map((z) => at(F, x, top(x, z, q) - (Math.abs(z) > w - cham ? cham : 0), Math.max(-w, Math.min(w, z)))),
            at(F, x, sBot, W),
          ];
        };
        const sections = xs.map((x, q) => sectionAt(x, q));
        const K = sections[0].length;
        // Faces between neighbouring sections; bottom closes back to the first point.
        for (let q = 0; q + 1 < sections.length; q++) {
          for (let k = 0; k < K; k++) {
            const k1 = (k + 1) % K;
            const A = sections[q][k],
              B = sections[q][k1],
              C = sections[q + 1][k1],
              Dd = sections[q + 1][k];
            mesh.face([A, Dd, C, B], masks((xs[q] + xs[q + 1]) / 2, (A[1] + B[1]) / 2 - (F.o[1] - 0)));
          }
        }
        // End caps.
        mesh.fan(sections[0], dir(F, -1, 0, 0), masks(xs[0], topY));
        mesh.fan(sections[sections.length - 1], dir(F, 1, 0, 0), masks(xs[xs.length - 1], topY));
      }
      return mesh;
    };

    // ---- fastenings (LOD0 only) ----------------------------------------------------------------------------------
    const fasteningMesh = () => {
      const mesh = new Mesh();
      const fw = e.rail.footWidth.value / 2,
        fd = e.rail.footDepth.value;
      // Seats rest SEAT_GAP above the sleeper top and SEAT_GAP below the rail foot; anything beside the rail clears its
      // inclined section by 2 mm, and a chair's jaws stop under a joint bar that spans the sleeper.
      const seatTop = footY - SEAT_GAP;
      for (const sl of mine) {
        const gi = indexOf.get(sl)!;
        const m0 = col(0.45 + 0.3 * sl.wear, 0.3, steam ? 0.2 : 0, 0.3);
        let slot = 0;
        for (const side of ['left', 'right'] as const) {
          const sg = sideSign(side),
            xr = sg * half;
          // Each seat sits where this sleeper crosses this rail, square to the rail.
          const F = frameAt(route, crossing(sl, sg).at, origin);
          const barred = joints.some(
            (j) => j.side === side && !j.welded && Math.abs(j.at - crossing(sl, sg).at) < val(e.rail.barLength, 'rail.barLength') / 2 + seatAlong + 0.02,
          );
          // A seat block (plate, chair base, pad) from the sleeper top up to the rail seat.
          if (e.fastening.kind !== 'spike') {
            const bl = val(e.fastening.baseLength, 'fastening.baseLength') / 2,
              bw = val(e.fastening.baseWidth, 'fastening.baseWidth') / 2;
            const ytop = seatTop;
            const k: V3[] = [
              at(F, xr - bl, topY, -bw),
              at(F, xr + bl, topY, -bw),
              at(F, xr + bl, topY, bw),
              at(F, xr - bl, topY, bw),
              at(F, xr - bl, e.fastening.kind === 'chair' ? topY + 0.02 : ytop, -bw),
              at(F, xr + bl, e.fastening.kind === 'chair' ? topY + 0.02 : ytop, -bw),
              at(F, xr + bl, e.fastening.kind === 'chair' ? topY + 0.02 : ytop, bw),
              at(F, xr - bl, e.fastening.kind === 'chair' ? topY + 0.02 : ytop, bw),
            ];
            mesh.box([k[0], k[3], k[2], k[1], k[4], k[7], k[6], k[5]], m0);
            if (e.fastening.kind === 'chair') {
              // The seat pedestal up to the rail seat, and the two jaws up the bullhead's web; a key on the field side.
              const ps = fw + 0.01,
                pz = bw * 0.7;
              const ped: V3[] = [
                at(F, xr - ps, topY + 0.02, -pz),
                at(F, xr + ps, topY + 0.02, -pz),
                at(F, xr + ps, topY + 0.02, pz),
                at(F, xr - ps, topY + 0.02, pz),
                at(F, xr - ps, seatTop, -pz),
                at(F, xr + ps, seatTop, -pz),
                at(F, xr + ps, seatTop, pz),
                at(F, xr - ps, seatTop, pz),
              ];
              mesh.box([ped[0], ped[3], ped[2], ped[1], ped[4], ped[7], ped[6], ped[5]], m0);
              for (const s of [-1, 1]) {
                // Under a joint bar the jaws stop below the bar's foot.
                const y1 = barred ? footY + fd + 0.002 : footY + fd + 0.04,
                  inner = railReach(sg, s, seatTop, y1) + 0.002,
                  x0 = xr + s * inner,
                  x1 = xr + s * (inner + (s === sg ? 0.043 : 0.018));
                const j: V3[] = [
                  at(F, x0, seatTop, -pz),
                  at(F, x1, seatTop, -pz),
                  at(F, x1, seatTop, pz),
                  at(F, x0, seatTop, pz),
                  at(F, x0, y1, -pz),
                  at(F, x1, y1, -pz),
                  at(F, x1, y1, pz),
                  at(F, x0, y1, pz),
                ];
                const keyMissing = s === sg && (sl.missing >> slot) & 1;
                if (!keyMissing)
                  mesh.box(s > 0 ? [j[0], j[3], j[2], j[1], j[4], j[7], j[6], j[5]] : [j[1], j[2], j[3], j[0], j[5], j[6], j[7], j[4]], m0);
              }
              slot++;
              continue;
            }
          }
          // Spikes (US, through plates or straight into the tie) or clips (modern): one each side of the foot, the
          // gauge-side and field-side ones offset along the rail as driven.
          for (const s of [-1, 1]) {
            const k = slot++;
            if ((sl.missing >> k) & 1) continue;
            const footReach = railReach(sg, s, footY, footY + fd + 0.02);
            const x = xr + s * (footReach + 0.008 + 0.002),
              z = (s * sg > 0 ? 1 : -1) * sleeperWidth * 0.22 + (hash(seed, gi, 70 + k) - 0.5) * 0.01;
            if (e.fastening.kind === 'clip') {
              // A clip: a toe on the foot, a heel in its cast-in shoulder, the shoulder housing on the sleeper top.
              const hx = xr + s * Math.max(fw + 0.04, footReach + 0.027);
              // The toe rests SEAT_GAP over the highest point of the foot it spans.
              const toeY = Math.max(railTop(sg, s * (fw - 0.02), hx - xr), footY + fd) + SEAT_GAP;
              const housing: V3[] = [
                at(F, hx - 0.025, topY, z - 0.03),
                at(F, hx + 0.025, topY, z - 0.03),
                at(F, hx + 0.025, topY, z + 0.03),
                at(F, hx - 0.025, topY, z + 0.03),
                at(F, hx - 0.025, footY + fd, z - 0.03),
                at(F, hx + 0.025, footY + fd, z - 0.03),
                at(F, hx + 0.025, footY + fd, z + 0.03),
                at(F, hx - 0.025, footY + fd, z + 0.03),
              ];
              mesh.box([housing[0], housing[3], housing[2], housing[1], housing[4], housing[7], housing[6], housing[5]], m0);
              const toe: V3[] = [
                at(F, xr + s * (fw - 0.02), toeY, z - 0.008),
                at(F, hx, toeY, z - 0.008),
                at(F, hx, toeY, z + 0.008),
                at(F, xr + s * (fw - 0.02), toeY, z + 0.008),
                at(F, xr + s * (fw - 0.02), toeY + 0.016, z - 0.008),
                at(F, hx, toeY + 0.03, z - 0.008),
                at(F, hx, toeY + 0.03, z + 0.008),
                at(F, xr + s * (fw - 0.02), toeY + 0.016, z + 0.008),
              ];
              mesh.box(s > 0 ? [toe[0], toe[3], toe[2], toe[1], toe[4], toe[7], toe[6], toe[5]] : [toe[1], toe[2], toe[3], toe[0], toe[5], toe[6], toe[7], toe[4]], col(0.3, 0.45, 0, 0.2));
              continue;
            }
            // A cut spike: square shank from 0.12 m into the tie, with a ring at the tie top, up to its head over the
            // rail foot (the head overhangs the foot edge toward the rail).
            // Beside a joint bar the head stops 2 mm short of the bar's bolts (its inner face + 18 mm bar + 12 mm nut).
            const r = 0.008,
              barOuter = railReach(sg, s, footY + fd + 0.004, -e.rail.headDepth.value - 0.004) + SEAT_GAP + 0.03,
              overhang = barred ? Math.min(0.02, Math.abs(x - xr) - barOuter - 0.002) : 0.02,
              hx0 = x - s * overhang,
              hx1 = x + s * 0.012,
              headY = Math.max(footY + fd + 0.003, railTop(sg, hx0 - xr, hx1 - xr) + SEAT_GAP);
            const ring = (y: number): V3[] => [
              at(F, x - r, y, z - r),
              at(F, x + r, y, z - r),
              at(F, x + r, y, z + r),
              at(F, x - r, y, z + r),
            ];
            // Only what shows: the shank from the tie top (the part driven into the wood is not drawn, so it never
            // passes into the sleeper) up to the head.
            const mid = ring(topY),
              hi = ring(headY);
            mesh.box([...mid, ...hi], m0, false);
            const head: V3[] = [
              at(F, Math.min(hx0, hx1), headY, z - 0.012),
              at(F, Math.max(hx0, hx1), headY, z - 0.012),
              at(F, Math.max(hx0, hx1), headY, z + 0.012),
              at(F, Math.min(hx0, hx1), headY, z + 0.012),
              at(F, Math.min(hx0, hx1), headY + 0.012, z - 0.012),
              at(F, Math.max(hx0, hx1), headY + 0.012, z - 0.012),
              at(F, Math.max(hx0, hx1), headY + 0.012, z + 0.012),
              at(F, Math.min(hx0, hx1), headY + 0.012, z + 0.012),
            ];
            mesh.box([head[0], head[3], head[2], head[1], head[4], head[7], head[6], head[5]], col(0.4, 0.5, 0, 0.2));
          }
        }
      }
      return mesh;
    };

    // ---- ballast and crib ----------------------------------------------------------------------------------------
    const ballastMesh = (level: 0 | 1 | 2) => {
      const mesh = new Mesh();
      // Rows at the chunk ends and every sleeper centre, the stations the rails and the crib use too, so the bed under
      // each sleeper and crib cell is no chord away from the route (every level: a coarse chord sags millimetres on a
      // vertical curve).
      const bs = rowStations;
      const bf = bs.map((s) => frameAt(route, s, origin));
      const bed = sleeperLength / 2 + 0.06,
        sh = sleeperLength / 2 + shoulder;
      // Across the section, right to left would be clockwise; build left to right as points (x, y) in the banked
      // frame for the top, then the slope and toe placed on the ground in the level frame.
      const rows = bf.map((F, j) => {
        const sj = bs[j];
        // No seeded lumps on a chunk's end rows: a neighbouring chunk may be drawn at another level, and both share
        // the row (KB-TRACK-OVERLAP1).
        const noise = (k: number) =>
          level === 2 || j === 0 || j === bf.length - 1 ? 0 : (hash(seed, Math.round(sj * 4), k, 77) - 0.5) * 0.05;
        const pts: { p: V3; c: number[] }[] = [];
        const toe = (sg: number): { p: V3; c: number[] }[] => {
          // The shoulder edge, then down the slope on the level frame to where it meets the ground, then the skirt.
          const edge = at(F, sg * sh, cribTop + noise(sg * 9));
          const out = [];
          let x = 0,
            y = edge[1],
            px = edge[0],
            pz = edge[2];
          const g = (qx: number, qz: number) => (ground ? ground(qx + origin[0], qz + origin[2]) - origin[1] : F.o[1] + formY);
          for (let q = 0; q < 400; q++) {
            const nx = px + F.lr[0] * sg * 0.05 * slope,
              nz = pz + F.lr[2] * sg * 0.05 * slope,
              ny = y - 0.05;
            if (ny <= g(nx, nz) || q === 399) {
              x = Math.max(0, Math.min(1, (y - g(px, pz)) / Math.max(1e-6, y - ny)));
              px += (nx - px) * x;
              pz += (nz - pz) * x;
              y = g(px, pz);
              break;
            }
            px = nx;
            pz = nz;
            y = ny;
          }
          const midP: V3 = [(edge[0] + px) / 2, (edge[1] + y) / 2 + noise(sg * 11), (edge[2] + pz) / 2];
          // Fines gather down the slope and the toe meets the cess as soil (Selig and Waters 1994), so the bed blends
          // into the ground it stands on instead of ending in a clean grey line.
          out.push({ p: midP, c: col(0.08, 0, 0, 0.6) });
          out.push({ p: [px, y, pz] as V3, c: col(0.3, 0, 0, 0.85) });
          const kx = px + F.lr[0] * sg * 0.06,
            kz = pz + F.lr[2] * sg * 0.06;
          out.push({ p: [kx, g(kx, kz) - 0.2, kz] as V3, c: col(0.5, 0, 0, 1) });
          return out;
        };
        const left = toe(-1).reverse(),
          right = toe(1);
        pts.push(...left);
        pts.push({ p: at(F, -sh, cribTop + noise(-9)), c: col(0.06, 0, 0, 0.4) });
        pts.push({ p: at(F, -bed - 0.02, cribTop), c: col(0.1, 0, 0, 0.4) });
        pts.push({ p: at(F, -bed, bedY), c: col(0.3, 0, steam ? 0.15 : 0, 0.3) });
        pts.push({ p: at(F, bed, bedY), c: col(0.3, 0, steam ? 0.15 : 0, 0.3) });
        pts.push({ p: at(F, bed + 0.02, cribTop), c: col(0.1, 0, 0, 0.4) });
        pts.push({ p: at(F, sh, cribTop + noise(9)), c: col(0.06, 0, 0, 0.4) });
        pts.push(...right);
        return pts;
      });
      const K = rows[0].length;
      // Flat-shaded strips between rows: each section edge its own pair of columns.
      for (let k = 0; k + 1 < K; k++) {
        for (let j = 0; j + 1 < rows.length; j++) {
          const A = rows[j][k].p,
            B = rows[j][k + 1].p,
            C = rows[j + 1][k + 1].p,
            D = rows[j + 1][k].p;
          // Every ballast face looks up and out (the skirt's outer face too): toward the sky, away from the centre.
          const out = bf[j].lr,
            side = k < K / 2 ? -1 : 1;
          mesh.facing([A, B, C, D], [out[0] * side * 0.5, 1, out[2] * side * 0.5], [
            rows[j][k].c,
            rows[j][k + 1].c,
            rows[j + 1][k + 1].c,
            rows[j + 1][k].c,
          ]);
        }
      }
      return mesh;
    };
    const cribMesh = () => {
      // Stone fill between the sleepers: one cell per gap, from CRIB_CLEAR off one sleeper's face to CRIB_CLEAR off the
      // next one's, a lumpy top at the crib level and walls down to SEAT_GAP over the bed; beyond the sleeper ends the
      // cells meet on the sleeper's centre line (turned with it: KB-TRACK-CRIBSEAM1, where the cells met on the line
      // through its middle square to the track, a turned sleeper's face crossed that line near the trough and the two
      // cells beside it passed 1 mm into each other), so the fill runs on to CRIB_CLEAR inside the trough. A cell belongs
      // to the chunk of the sleeper in front of it (the first cell to the first chunk) and may run on past the chunk's
      // end, so the fill is whole across chunk seams (KB-TRACK-OVERLAP1).
      const mesh = new Mesh();
      const bed = sleeperLength / 2 + 0.06,
        B = bed - CRIB_CLEAR,
        bottom = bedY + SEAT_GAP,
        // Lumps stay under the sleeper top less a seat gap, where a plate or chair base may overhang the cell.
        lump = Math.min(0.035, 0.8 * (topY - SEAT_GAP - cribTop));
      const extent = (sl: TrackSleeper) => Math.abs(sl.lateral) + reach(sl.yaw) + CRIB_CLEAR;
      const cell = (prev: TrackSleeper | undefined, next: TrackSleeper | undefined, key: number) => {
        // Within 1 cm of the trough the cell keeps to the sleeper faces right out to its side walls.
        let E = Math.min(B, Math.max(prev ? extent(prev) : 0, next ? extent(next) : 0));
        if (B - E < 0.01) E = B;
        const xs = [-B, -E, -half - 0.12, -half + 0.12, -0.25, 0, 0.25, half - 0.12, half + 0.12, E, B]
          .filter((x) => Math.abs(x) <= E || Math.abs(x) === B)
          .sort((p, q) => p - q)
          .filter((x, i, l) => i === 0 || x - l[i - 1] > 1e-3);
        const front = (x: number) => (!prev ? from : Math.abs(x) > E ? face(prev, 0, x) : face(prev, 1, x) + CRIB_CLEAR),
          back = (x: number) => (!next ? to : Math.abs(x) > E ? face(next, 0, x) : face(next, -1, x) - CRIB_CLEAR);
        if (xs.some((x) => back(x) - front(x) < 0.01)) return;
        const ts = [0, 0.5, 1];
        const point = (x: number, t: number, y: number) => {
          const sAt = front(x) + (back(x) - front(x)) * t;
          return at(frameAt(route, Math.min(route.length, Math.max(0, sAt)), origin), x, y);
        };
        const topAt = (k: number, t: number) =>
          k === 0 || k === xs.length - 1 || t !== 0.5 ? cribTop : cribTop + (hash(seed, key, k, 33) - 0.6) * lump;
        const grid = ts.map((t) => xs.map((x, k) => point(x, t, topAt(k, t))));
        for (let j = 0; j + 1 < ts.length; j++)
          for (let k = 0; k + 1 < xs.length; k++) {
            const mid = Math.abs(xs[k] + xs[k + 1]) / 2,
              centre = mid < half - 0.15,
              underRail = Math.abs(mid - half) < 0.13;
            // Oil and brake dust drop between the rails; rust from the rails and fastenings stains the stone under and
            // beside each rail; the field sides stay cleaner.
            const cc = col(
              centre ? 0.15 + 0.45 * hash(seed, key * 4 + j, k, 34) ** 2 : 0.05 + 0.1 * hash(seed, key * 4 + j, k, 35),
              underRail ? 0.35 + 0.45 * hash(seed, key * 4 + j, k, 36) : centre ? 0.12 * hash(seed, key * 4 + j, k, 37) : 0,
              steam && centre ? 0.45 : 0.02,
              0.35,
            );
            mesh.facing([grid[j][k], grid[j][k + 1], grid[j + 1][k + 1], grid[j + 1][k]], [0, 1, 0], [cc, cc, cc, cc]);
          }
        const wall = col(0.1, 0, 0, 0.4);
        const F0 = frameAt(route, Math.min(route.length, Math.max(0, (front(0) + back(0)) / 2)), origin);
        // Front and back walls, then the two side walls inside the trough.
        for (const [t, z] of [
          [0, -1],
          [1, 1],
        ] as const)
          for (let k = 0; k + 1 < xs.length; k++)
            mesh.facing(
              [point(xs[k], t, bottom), point(xs[k + 1], t, bottom), point(xs[k + 1], t, topAt(k + 1, t)), point(xs[k], t, topAt(k, t))],
              dir(F0, 0, 0, z),
              [wall, wall, wall, wall],
            );
        for (const [k, x] of [
          [0, -1],
          [xs.length - 1, 1],
        ] as const)
          for (let j = 0; j + 1 < ts.length; j++)
            mesh.facing(
              [point(xs[k], ts[j], bottom), point(xs[k], ts[j + 1], bottom), point(xs[k], ts[j + 1], cribTop), point(xs[k], ts[j], cribTop)],
              dir(F0, x, 0, 0),
              [wall, wall, wall, wall],
            );
      };
      if (ci === 0) cell(undefined, sleepers[0], 0);
      for (const sl of mine) {
        const gi = indexOf.get(sl)!;
        cell(sl, sleepers[gi + 1], gi + 1);
      }
      return mesh;
    };

    // ---- nodes -----------------------------------------------------------------------------------------------------
    const name = ch.name;
    const seatTarget = e.fastening.kind === 'spike' ? `${name}_sleepers` : `${name}_fastenings`;
    const intent: Record<string, Record<string, string | number>> = {
      // The bed and crib are ballast, the medium a sleeper is bedded in to its top (packages/shared/embed-media.js): a
      // library sleeper drawn over this one (placeTrackKit) may sit in the crib's stone without being an overlap.
      ballast: {
        'margo:collider': 'mesh',
        'margo:contact': 'embedded',
        'margo:contactTargetModel': 'terrain',
        'margo:medium': 'ballast',
      },
      crib: {
        'margo:collider': 'mesh',
        'margo:contact': 'supported',
        'margo:contactTarget': `${name}_ballast`,
        'margo:medium': 'ballast',
      },
      sleepers: {
        'margo:collider': 'mesh',
        'margo:contact': 'supported',
        'margo:contactTarget': `${name}_ballast`,
        'margo:embedsIn': 'ballast',
        'margo:embedDepth': Math.round(sleeperDepth * 1e4) / 1e4,
      },
      fastenings: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': `${name}_sleepers` },
      rails: { 'margo:collider': 'mesh', 'margo:contact': 'supported', 'margo:contactTarget': seatTarget, 'margo:surface': 'rail' },
    };
    const levels: [string, () => Mesh, MaterialData][][] = [
      [
        ['ballast', () => ballastMesh(0), mats.ballast],
        ['crib', cribMesh, mats.ballast],
        ['sleepers', () => sleeperMesh(0), mats.sleeper],
        ['fastenings', fasteningMesh, mats.fastening],
        ['rails', () => railMesh(0), mats.rail],
      ],
      [
        ['ballast', () => ballastMesh(1), mats.ballast],
        ['crib', cribMesh, mats.ballast],
        ['sleepers', () => sleeperMesh(1), mats.sleeper],
        ['rails', () => railMesh(1), mats.rail],
      ],
      [
        ['ballast', () => ballastMesh(2), mats.ballast],
        ['sleepers', () => sleeperMesh(2), mats.sleeper],
        ['rails', () => railMesh(2), mats.rail],
      ],
    ];
    const groups: ExportNode[] = [];
    for (const [level, parts] of levels.entries()) {
      const children: ExportNode[] = [];
      for (const [part, make, mat] of parts) {
        const mesh = make();
        if (!mesh.i.length) continue;
        const positions = Float32Array.from(mesh.p),
          normals = Float32Array.from(mesh.n),
          colors = Float32Array.from(mesh.c);
        const uvs = new Float32Array((positions.length / 3) * 2);
        for (let q = 0, w = 0; q < positions.length; q += 3, w += 2) {
          // Metre UVs on the world position (no seam where chunks meet), projected on the normal's main plane.
          const X = (positions[q] + origin[0]) % 1000,
            Y = (positions[q + 1] + origin[1]) % 1000,
            Z = (positions[q + 2] + origin[2]) % 1000;
          const ny = Math.abs(normals[q + 1]);
          if (ny > 0.7) (uvs[w] = X), (uvs[w + 1] = Z);
          else if (Math.abs(normals[q]) > Math.abs(normals[q + 2])) (uvs[w] = Z), (uvs[w + 1] = -Y);
          else (uvs[w] = X), (uvs[w + 1] = -Y);
        }
        triangles[level as 0 | 1 | 2] += mesh.i.length / 3;
        vertices += positions.length / 3;
        if (level === 0) lod0Colors.push(colors);
        children.push({
          name: `${name}_${part}_lod${level}`,
          geometry: { positions, normals, uvs, colors, indices: Uint32Array.from(mesh.i) },
          material: mat,
          // Lower levels inherit the lod0 intent, except rails: with no fastenings drawn at those levels their feet
          // bear on the sleepers, and every level carries the rail running surface, so a rolling wheel resolves on
          // whichever level a chunk draws (KB-TRACK-CONTACTMODEL1).
          ...(level === 0
            ? { extras: { ...intent[part] } }
            : part === 'rails'
              ? { extras: { ...intent.rails, 'margo:contactTarget': `${name}_sleepers` } }
              : {}),
        });
      }
      groups.push({ name: `${name}_lod${level}`, children });
    }
    nodes.push({ name, translation: origin, children: groups });
  }

  const wear: WearRecord = {
    format: 'margo-wear',
    version: 1,
    masks: 'COLOR_0',
    channels: { r: 'grime', g: 'wear', b: 'soot', a: 'fade' },
    class: steam ? 'rail-steam' : 'rail-modern',
    maintenance: options.maintenance ?? 'average',
    seed,
    corrosion: 0,
    patches: 0,
    dents: 0,
    scans: TRACK_SCANS,
    stats: measureWear(lod0Colors),
  } as unknown as WearRecord;
  const scene: ExportScene = {
    nodes: [{ name: id, children: nodes }],
    // The contact model rolling wheels name (`margo:contactTargetModel`), as Blender writes a scene property.
    scene: { name: id, extras: { 'margo:contactModel': id } },
    asset: { extras: { generator: '@margoengine/vehicles/track', track: id, route: route.key } },
  };
  const glb = exportGLB(scene, {
    onWarning: (w) => {
      throw trackError(`Exporting ${id} warned: ${w.message}`);
    },
  });
  const asset = {
    format: 'margo-asset',
    version: 1,
    id,
    parts: [`${id}.glb`],
    kind: 'track',
    name: e.name,
    era: e.years,
    region: e.region,
    gauge: e.gauge,
    sources: Object.values(e.sources),
    lods: ['lod0', 'lod1', 'lod2'],
    imperfections: wear,
    ...(kit.length ? { kit: 'kit.json' } : {}),
    meta: {
      kind: 'track',
      class: e.id,
      era: [e.years[0], e.years[1]],
      region: e.region,
      gauge: e.gauge,
      tags: ['track', 'railway', e.sleeper.material, e.rail.profile, e.fastening.kind, welded ? 'welded' : 'jointed'],
      imperfection: {
        seed,
        maintenance: { 'well-kept': 'good', average: 'fair', worn: 'poor' }[options.maintenance ?? 'average'],
      },
    },
    generator: { name: '@margoengine/vehicles/track', version: 1, seed, era: e.id, route: route.key, from, to },
  };
  return {
    id,
    era: e,
    route: route.key,
    from,
    to,
    section: sec,
    traffic: options.traffic ?? 'regular',
    kit,
    sleepers,
    joints,
    chunks,
    scene,
    glb,
    asset,
    wear,
    files: {
      'asset.json': JSON.stringify(asset, null, 2) + '\n',
      [`${id}.glb`]: glb,
      ...(kit.length ? { 'kit.json': JSON.stringify(trackKitFile(id, kit)) + '\n' } : {}),
    },
    report: { triangles, vertices },
  };
}

/**
 * The ground graded for the track: the formation level (the era's depth below top of rail) out to the ballast toe and
 * a cess of `cess` metres, then cut or fill side slopes of `sideSlope` (horizontal per vertical, default 1.5) back to
 * the natural ground. Draw the terrain from it and pass it to {@link buildTrack} as `ground`, so the ballast toe meets
 * the very ground that is drawn. Points past the route's ends keep the natural ground.
 */
export function trackGround(
  route: RailTrack,
  era: TrackEraId | TrackEra,
  natural: (x: number, z: number) => number,
  options: { readonly cess?: number; readonly sideSlope?: number } = {},
): (x: number, z: number) => number {
  const sec = trackSection(era);
  const cess = options.cess ?? 0.5,
    side = options.sideSlope ?? 1.5;
  if (typeof natural !== 'function') throw trackError('trackGround needs the natural ground, (x, z) to height.');
  const W = sec.halfWidth + cess;
  return (x, z) => {
    const h = natural(x, z);
    const s = route.nearest([x, h, z]);
    const F = route.at(s);
    const dx = x - F.position[0],
      dz = z - F.position[2];
    const fl = Math.hypot(F.forward[0], F.forward[2]) || 1;
    const along = (dx * F.forward[0] + dz * F.forward[2]) / fl;
    if ((s <= 1e-3 && along < -0.01) || (s >= route.length - 1e-3 && along > 0.01)) return h;
    const d = Math.abs((dx * -F.forward[2] + dz * F.forward[0]) / fl);
    const y = F.position[1] - sec.formation;
    if (d <= W) return y;
    const g = (d - W) / side;
    return h > y ? Math.min(h, y + g) : Math.max(h, y - g);
  };
}

/** The band of ground the track stands on, for `@margoengine/terrain/corridor` `corridorBand` regions. */
export function trackCorridor(
  route: RailTrack,
  era: TrackEraId | TrackEra,
  options: { readonly from?: number; readonly to?: number; readonly step?: number; readonly margin?: number } = {},
): { readonly centreline: readonly (readonly [number, number])[]; readonly halfWidth: number } {
  const sec = trackSection(era);
  const from = options.from ?? 0,
    to = options.to ?? route.length,
    step = options.step ?? 2;
  const centreline: [number, number][] = [];
  for (let s = from; s < to; s += step) {
    const p = route.at(s).position;
    centreline.push([p[0], p[2]]);
  }
  const p = route.at(to).position;
  centreline.push([p[0], p[2]]);
  return { centreline, halfWidth: sec.halfWidth + (options.margin ?? 1) };
}

/** Why a track fails {@link trackFindings}. */
export type TrackFindingCode =
  | 'track-route'
  | 'track-gauge'
  | 'track-spacing'
  | 'track-repeat'
  | 'track-clean'
  | 'track-seam'
  | 'track-joints';
/** One finding of {@link trackFindings}. */
export interface TrackFinding {
  readonly code: TrackFindingCode;
  readonly message: string;
}

/**
 * The fail-closed gate on a built track against the route the physics runs: built from another route, rails off the
 * contact base or off the curve, sleeper spacing off the era, a sleeper repeating another within `window` sleepers
 * (default 50), no seeded variation at all, chunks whose rails do not meet, joints off the era's rail length.
 * An empty list is a pass; a track with nothing to check fails.
 */
export function trackFindings(
  build: TrackBuild,
  route: RailTrack,
  options: { readonly window?: number; readonly tolerance?: number } = {},
): TrackFinding[] {
  const out: TrackFinding[] = [];
  const add = (code: TrackFindingCode, message: string) => out.push({ code, message: `${build?.id}: ${message}` });
  if (!build || !route || !build.sleepers?.length || !build.scene) {
    add('track-route', 'nothing to check: no build, no route or no sleepers');
    return out;
  }
  if (build.route !== route.key)
    add('track-route', `was built from route ${build.route}, not the route the physics runs (${route.key})`);
  const tol = options.tolerance ?? 0.002;
  const e = build.era;
  const half = build.section.contactBase / 2;
  // Rails: every crown vertex of the LOD0 rails (a face looking straight up, at the top), measured in the route's
  // banked frame at its nearest distance: across, it stands half the contact base +- the crown's half width out;
  // up, at the top of rail (the inclination tips the crown by under a millimetre).
  const hw = e.rail.headWidth.value / 2;
  const crown = rails(build).filter((v) => v.n[1] > 0.95);
  const flat = Math.cos(e.rail.inclination.value + 0.02);
  const step = Math.max(1, Math.floor(crown.length / 3000));
  let worst = 0,
    measured = 0;
  for (let i = 0; i < crown.length; i += step) {
    const p = crown[i].p;
    const F = route.at(route.nearest(p));
    if (dot3(crown[i].n, F.up) < flat) continue; // the head's rounded corners, not the crown
    const d = [p[0] - F.position[0], p[1] - F.position[1], p[2] - F.position[2]];
    const up = dot3(d, F.up);
    if (up < -0.01) continue; // a joint bar or bolt top, below the crown
    measured++;
    const across = Math.abs(dot3(d, F.right));
    // A crown vertex is a crown edge (+-0.55 of the head's half width) or a running band edge.
    const bw = TRACK_RUNNING_BAND[build.traffic] * hw;
    const off = Math.min(
      ...[0.55 * hw, -0.55 * hw, ...(bw > 0 ? [bw, -bw] : [])].map((x) => Math.abs(across - half - x)),
    );
    worst = Math.max(worst, off, Math.max(0, Math.abs(up) - 0.55 * hw * e.rail.inclination.value));
  }
  if (!measured) add('track-gauge', 'has no rail crowns to measure');
  else if (worst > tol)
    add('track-gauge', `rail crowns stray ${(worst * 1000).toFixed(1)} mm from the contact base on the route's banked frame (tolerance ${tol * 1000} mm)`);
  // Spacing.
  const spacing = e.sleeper.spacing.value;
  const gaps = build.sleepers.slice(1).map((s, i) => s.at - build.sleepers[i].at);
  const mean = gaps.reduce((x, y) => x + y, 0) / Math.max(1, gaps.length);
  if (gaps.length && (Math.abs(mean - spacing) > 0.05 * spacing || gaps.some((g) => g < e.sleeper.width.value)))
    add('track-spacing', `sleepers average ${mean.toFixed(3)} m apart (era ${spacing.toFixed(3)} m) or overlap`);
  // Repeats and cleanliness.
  const window = options.window ?? 50;
  const sig = (s: TrackSleeper) =>
    [s.yaw, s.lateral, s.wear, s.rot].map((x) => Math.round(x * 1e4)).join(',') +
    `|${+s.cracked}|${s.missing}`;
  const seen = new Map<string, number>();
  for (const [i, s] of build.sleepers.entries()) {
    const k = sig(s);
    const j = seen.get(k);
    if (j !== undefined && i - j <= window) {
      add('track-repeat', `sleeper ${i} repeats sleeper ${j} (${i - j} apart, within ${window})`);
      break;
    }
    seen.set(k, i);
  }
  const vary = (f: (s: TrackSleeper) => number) => {
    const v = build.sleepers.map(f);
    return Math.max(...v) - Math.min(...v);
  };
  if (build.sleepers.length > 2 && vary((s) => s.yaw) + vary((s) => s.lateral) < 1e-6 && vary((s) => s.wear) < 1e-6)
    add('track-clean', 'every sleeper is laid and worn the same; seed the track (no variation)');
  // Seams: where two chunks meet, every rail vertex of one has its twin in the other (no gap, no step).
  const all = rails(build);
  for (let i = 0; i + 1 < build.chunks.length; i++) {
    const F = route.at(build.chunks[i].to);
    const onPlane = (c: number) =>
      all.filter((v) => v.chunk === c && Math.abs(dot3(sub(v.p, F.position), F.forward)) < 1e-3).map((v) => v.p);
    const A = onPlane(i),
      B = onPlane(i + 1);
    const miss = !A.length || A.some((p) => !B.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 2e-4));
    if (miss) {
      add('track-seam', `the rails of chunks ${i} and ${i + 1} do not meet`);
      break;
    }
  }
  // Joints at the era's rail length.
  const length = e.rail.length?.value ?? e.rail.weldSpacing?.value ?? 0;
  for (const side of ['left', 'right'] as const) {
    const js = build.joints.filter((j) => j.side === side);
    for (let i = 1; i < js.length; i++)
      if (Math.abs(js[i].at - js[i - 1].at - length) > 0.01) {
        add('track-joints', `${side} rail joints ${i - 1} and ${i} are ${(js[i].at - js[i - 1].at).toFixed(2)} m apart, not ${length.toFixed(2)} m`);
        break;
      }
  }
  return out;
}

/** Every vertex of the LOD0 rail meshes: world position, normal and chunk index. */
function rails(build: TrackBuild): { p: V3; n: V3; chunk: number }[] {
  const out: { p: V3; n: V3; chunk: number }[] = [];
  const top = build.scene.nodes[0];
  const t0 = (top?.translation ?? [0, 0, 0]) as V3;
  for (const [ci, chunk] of (top?.children ?? []).entries()) {
    const o = (chunk.translation ?? [0, 0, 0]) as V3;
    for (const lod of chunk.children ?? [])
      for (const node of lod.children ?? []) {
        if (!/_rails_lod0$/.test(node.name ?? '')) continue;
        const g = node.geometry as { positions: ArrayLike<number>; normals: ArrayLike<number> };
        for (let i = 0; i < g.positions.length; i += 3)
          out.push({
            p: [g.positions[i] + o[0] + t0[0], g.positions[i + 1] + o[1] + t0[1], g.positions[i + 2] + o[2] + t0[2]],
            n: [g.normals[i], g.normals[i + 1], g.normals[i + 2]],
            chunk: ci,
          });
      }
  }
  return out;
}

/** The placements file of a track's library parts (`kit.json`): {@link readTrackKit} reads it back. */
export function trackKitFile(track: string, kit: readonly TrackKitPlacement[]) {
  return {
    format: 'margo-track-kit',
    version: 1,
    track,
    placements: kit.map((p) => ({ part: p.part, chunk: p.chunk, matrices: Array.from(p.matrices, (v) => Math.round(v * 1e6) / 1e6) })),
  };
}
/**
 * A track's library part placements from its `kit.json` (as {@link trackKitFile} writes it).
 * @throws MargoError for a file of another format, or a placement without a part, a chunk or whole 4 x 4 matrices.
 */
export function readTrackKit(file: unknown): TrackKitPlacement[] {
  const f = file as { format?: unknown; version?: unknown; placements?: unknown };
  if (f?.format !== 'margo-track-kit' || f.version !== 1 || !Array.isArray(f.placements))
    throw trackError('A track kit file is {format: "margo-track-kit", version: 1, placements: [...]}; pass the kit.json buildTrack wrote.');
  return f.placements.map((p: { part?: unknown; chunk?: unknown; matrices?: unknown }, i: number) => {
    if (typeof p?.part !== 'string' || typeof p.chunk !== 'string' || !Array.isArray(p.matrices) || !p.matrices.length || p.matrices.length % 16)
      throw trackError(`Track kit placement ${i} needs a part, a chunk and 16 numbers per instance.`);
    return { part: p.part, chunk: p.chunk, matrices: Float32Array.from(p.matrices as number[]) };
  });
}
