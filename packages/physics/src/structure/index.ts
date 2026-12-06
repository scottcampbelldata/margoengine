// Structural collapse and load path (BREAK-02 of docs/physics-solvers.md), a framework solver: a building of masonry,
// timber or steel members as rigid elements joined across every face they share by the springs of the applied element
// method (Tagel-Din and Meguro 2000), as compliant fixed joints of the rigid world, normal stiffness E A / L and bending
// stiffness E I / L over the face of area A and second moments I between centres L apart. The load path is the joints'
// forces: gravity, wind, blast and impact reach the ground through them. After each step every live interface's force and
// couple are read as the stresses over its face: the normal stress with the bending at its edges (sigma = N / A +- M / S),
// the shear with the torsion (tau = V / A + T / (0.208 a b^2)). It cracks when its edge is pulled past the tensile strength
// f_t, slides when its shear passes Coulomb's c + mu sigma (Mohr-Coulomb, sigma the compression across it), crushes when
// its edge is pressed past f_c (a member given a bending strength f_m, timber, fails by EN 1995-1-1's interactions of its
// axial stress and bending instead: sigma_t / f_t + sigma_m / f_m or (sigma_c / f_c)^2 + sigma_m / f_m reaching 1); a
// steel member's interface yields to a plastic hinge at its plastic moment and holds that
// moment as it turns, until it has turned its rotation capacity. A failed joint breaks (the kernel's break, so snapshots and
// replays keep it) and the elements meet as bodies from then on: collapse, debris and rubble are the rigid world's.
//
// It publishes its exposed faces (the parts of the elements' faces no other element covers) for an envelope blast load
// (FIRE-04): `facesField`, twelve f64 words a face (layout 2): the rigid body row, the face's centre's offset from its
// body's origin x y z and its outward normal nx ny nz, both in the body's own frame (the blast places them from the body's
// pose as it steps), its area, the envelope (the structure) id, and the envelope's height and its extents along x and z (m).
import type { Physics } from '../physics.js';
import type { PhysicsBody } from '../body.js';
import type { PhysicsJoint } from '../joints.js';
import type { Vec3, Quat } from '../math.js';
import {
  type FieldDescriptor,
  type Port,
  RATE_LEVELS,
  type RateLevel,
  type Region,
  type Solver,
  type SolverDescription,
  type SolverHost,
  type StepContext,
} from '../world/solver.js';
import { hypot } from '@margoengine/math/pinned';
import { invalidStructure } from './errors.js';
import { envelopesField, ventsField } from '../explosive/room.js';

export { invalidStructure } from './errors.js';
export { type ArchHinge, type MasonryArch, type MasonryArchOptions, masonryArch } from './arch.js';
export { axisSeparation, fixedAxisSweepBounds, type FixedAxisBounds } from './hinge-sweep.js';
export { type SandBox, type SandBoxOptions, type SandGrain, sandBox } from './sand-box.js';
export {
  type BrickHouseOptions,
  brickHouse,
  brickHouseConnections,
  brickHouseEnclosure,
  type MasonryWallOptions,
  masonryWall,
  nailedJoint,
  type WallOpening,
  type WallToothing,
} from './buildings.js';
export {
  FITZGERALD_HATCH_COVER,
  HATCH_COVER_STEEL,
  HATCH_COVER_WORDS,
  type HatchCoverCapacity,
  hatchCover,
  hatchCoverCapacity,
  type HatchCoverModel,
  type HatchCoverOptions,
  type HatchCoverParams,
  type HatchCoverPlacement,
  HatchCoverSolver,
  type HatchCoverState,
  type HatchCoverStiffener,
  stiffenedSection,
} from './hatch-cover.js';
export {
  deckWaterPressure,
  type DeckWaterGrid,
  FRESH_WATER,
  headPressure,
  type LateralPressure,
  rampPressure,
  sumPressures,
  uniformPressure,
} from './pressure-loads.js';

/** What an element is made of, and how the faces between elements hold. */
export interface StructuralMaterial {
  readonly name: string;
  /** kg/m^3. */
  readonly density: number;
  /** Young's modulus, Pa. */
  readonly youngs: number;
  /** Tensile strength across a face (a mortar joint's bond, a member's own), Pa. */
  readonly tensile: number;
  /**
   * For a member that bends (timber): its bending strength, the modulus of rupture f_m, Pa. A face of it fails when its
   * axial and bending stresses reach sigma_t / f_t + sigma_m / f_m = 1 pulled (cracked), or (sigma_c / f_c)^2 +
   * sigma_m / f_m = 1 pressed (cracked where the bending's share is the larger, crushed where the push's is), EN 1995-1-1
   * 6.2.3 and 6.2.4, in place of its edges' checks: a wood's pressed side yields, so it bends to f_m, past f_t and f_c.
   * Omit it for masonry, whose bed joint cracks at its edge at `tensile`. A ductile member (`yield`) bends by its plastic
   * hinge instead.
   */
  readonly bending?: number;
  /** Cohesion c of the face in shear, Pa. */
  readonly cohesion: number;
  /** Friction coefficient mu of the face, and of the elements' surfaces once apart. */
  readonly friction: number;
  /** Compressive strength, Pa. */
  readonly compressive: number;
  /** For a ductile member (steel): the yield stress, Pa, and the rotation a plastic hinge takes before it breaks, rad. Omit for brittle. */
  readonly yield?: number;
  readonly rotationCapacity?: number;
  /**
   * For a ductile fastener (nails, screws or bolts in timber: `yield` on a connection's `section`): how far it slips before it
   * parts, m. Past its strength it slips at that strength and goes on holding it, as a nail bends and crushes the wood under
   * it (the load-slip plateau of EN 26891's tests), its pull capped at its withdrawal (`tensile` over the section's area), its
   * shear at its lateral strength (`cohesion` over its shear area) and its bending at its plastic moment; it parts once it
   * has slipped this far across the face or pulled this far out. Omit it for a fastener that shears through at its strength.
   */
  readonly slip?: number;
  /**
   * A slipping fastener's slip modulus over its section's area, N/m per m^2 (a fastener's K_ser over its own area): its joint
   * gives along each axis at this times the section's area, and turns at this times its second moments, up to its strength
   * (with `slip`, the elastic branch of its load-slip curve). Omit it for a joint as stiff as its section's steel.
   */
  readonly slipModulus?: number;
  /**
   * For a window pane: the pressure it breaks at, Pa, across its face (the push its edges take over its area). A pane that
   * breaks lets go of its frame and opens its vent (`StructureEnclosure.vents`) for the blast to fill the room through.
   */
  readonly glazing?: { readonly breaks: number };
  /** The joints' damping ratio (default 0.05). */
  readonly damping?: number;
  /** Where the values come from. */
  readonly source: string;
}

const SHIP_STEEL_SOURCE = (grade: string): string =>
  `IACS UR W11 Rev.9 (2017) Tables 6 and 7, grade ${grade}; means by the JCSS Probabilistic Model Code Part 3 (2001) Table A, u = -1.75, C = 20 MPa; shear 0.58 f_u; EN 1993-1-1 class 1 rotation`;

/**
 * Materials with their sources. Mean values, not design values: a collapse needs what the material does, not what a code
 * lets it be designed for.
 */
export const STRUCTURAL_MATERIALS = Object.freeze({
  /**
   * Solid clay brick in lime mortar, as British houses were built before the war: the tensile bond and cohesion of lime
   * mortar joints and their friction from the shear tests van der Pluijm reported and Lourenco used, and Eurocode 6's
   * E = 1000 f_k for a masonry of f_k 4 MPa.
   */
  brickLime: Object.freeze<StructuralMaterial>({
    name: 'solid brick in lime mortar',
    density: 1800,
    youngs: 4e9,
    tensile: 0.15e6,
    cohesion: 0.22e6,
    friction: 0.75,
    compressive: 6e6,
    damping: 0.05,
    source:
      'R. van der Pluijm (1993) shear behaviour of bed joints; P. B. Lourenco (1996) PhD thesis, TU Delft, table 6.2; EN 1996-1-1 (Eurocode 6) 3.7.2',
  }),
  /** Softwood of strength class C24 (EN 338): mean stiffness, characteristic strengths. */
  timberC24: Object.freeze<StructuralMaterial>({
    name: 'softwood C24',
    density: 420,
    youngs: 11e9,
    tensile: 14.5e6,
    bending: 24e6,
    cohesion: 4e6,
    friction: 0.5,
    compressive: 21e6,
    damping: 0.05,
    source: 'EN 338:2016, strength class C24',
  }),
  /**
   * Baltic redwood and whitewood (Scots pine and Norway spruce from Finland, the Baltic states and north-west Russia), the
   * carcassing timber of British houses before the war, imported ungraded: mean values of ungraded structural-size timber
   * tested to EN 408 at 12 percent moisture, bending adjusted to a 150 mm depth (A. Ranta-Maunus, Strength of European
   * timber, Part 1, VTT Publications 706, 2009, Tables 2, 4 and 6). Bending f_m: 43 MPa, the mean of 6,040 spruce and pine
   * pieces from Finland, Estonia, Latvia and Russia (spruce 37.9 to 47.8 MPa by region, pine 31.3 to 45.8, COV 0.23 to
   * 0.35); tension 32 MPa, the mean of 797 Finnish and Russian spruce pieces; stiffness 11.9 GPa and density 450 kg/m^3
   * their means. Shear and compression have no ungraded means there: they keep C24's characteristic 4 and 21 MPa, which
   * are low. The slow-grown wood of the period was, if anything, stronger than the faster-grown forest tested.
   */
  timberBaltic: Object.freeze<StructuralMaterial>({
    name: 'Baltic redwood and whitewood, ungraded',
    density: 450,
    youngs: 11.9e9,
    tensile: 32e6,
    bending: 43e6,
    cohesion: 4e6,
    friction: 0.5,
    compressive: 21e6,
    damping: 0.05,
    source:
      'A. Ranta-Maunus (2009) Strength of European timber, Part 1, VTT Publications 706, Tables 2, 4 and 6 (ungraded spruce and pine, EN 408, 12 % moisture, 150 mm depth); shear and compression EN 338:2016 C24',
  }),
  /** A nailed or pegged timber connection: its strength, not the wood's (a fraction of the member's). */
  timberJoint: Object.freeze<StructuralMaterial>({
    name: 'nailed timber connection',
    density: 420,
    youngs: 11e9,
    tensile: 0.6e6,
    cohesion: 0.6e6,
    friction: 0.5,
    compressive: 21e6,
    damping: 0.05,
    source: 'EN 1995-1-1 (Eurocode 5) 8.3: a row of 3.1 mm nails across a 50 mm member, per face area',
  }),
  /** Structural steel S275 (EN 10025): yields and forms plastic hinges; 0.1 rad rotation capacity. */
  steelS275: Object.freeze<StructuralMaterial>({
    name: 'structural steel S275',
    density: 7850,
    youngs: 210e9,
    tensile: 430e6,
    cohesion: 250e6,
    friction: 0.4,
    compressive: 430e6,
    yield: 275e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source:
      'EN 10025-2 (S275 yield 275 MPa, tensile 430 MPa); EN 1993-1-1 plastic hinge rotation capacity of class 1 sections',
  }),
  /**
   * Hull structural steels: the four normal-strength grades of IACS UR W11 (Rev.9, 2017, Table 6: yield at least 235 MPa,
   * tensile 400 to 520 MPa) and its higher-strength AH32 (Table 7: 315 MPa, 440 to 570) and AH36 (355 MPa, 490 to 630),
   * the grades ABS, DNV and the other IACS societies all certify. A, B, D and E differ only in their Charpy test
   * temperature (+20, 0, -20 and -40 C), which this solver does not model: it has no brittle fracture of cold steel.
   * Mean values, as this table holds: the JCSS Probabilistic Model Code, Part 3, "Static Properties of Structural Steel
   * (Rolled Sections)" (2001), Table A, gives the mean yield as f_y,sp exp(-u v) - C, with v = 0.07, u from -1.5 to -2.0
   * (-1.75 here) and C = 20 MPa from a mill test's rate down to static; the tensile mean is the specified minimum at the
   * same -1.75 fractile of its own v = 0.04 (Table A). Shear strength 0.58 f_u (von Mises); the plastic hinge's 0.1 rad
   * is EN 1993-1-1's class 1 section; E = 210 GPa (EN 1993-1-1 3.2.6; JCSS: the mean is the nominal).
   */
  shipGradeA: Object.freeze<StructuralMaterial>({
    name: 'hull steel, IACS normal strength grade A',
    density: 7850,
    youngs: 210e9,
    tensile: 429e6,
    cohesion: 249e6,
    friction: 0.4,
    compressive: 429e6,
    yield: 246e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source: SHIP_STEEL_SOURCE('A: yield 235 MPa, tensile 400 to 520 MPa, no Charpy test up to 50 mm'),
  }),
  /** Grade B: grade A's strength, Charpy tested at 0 C (IACS UR W11 Table 6). */
  shipGradeB: Object.freeze<StructuralMaterial>({
    name: 'hull steel, IACS normal strength grade B',
    density: 7850,
    youngs: 210e9,
    tensile: 429e6,
    cohesion: 249e6,
    friction: 0.4,
    compressive: 429e6,
    yield: 246e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source: SHIP_STEEL_SOURCE('B: yield 235 MPa, tensile 400 to 520 MPa, Charpy 27 J at 0 C'),
  }),
  /** Grade D: grade A's strength, Charpy tested at -20 C (IACS UR W11 Table 6). */
  shipGradeD: Object.freeze<StructuralMaterial>({
    name: 'hull steel, IACS normal strength grade D',
    density: 7850,
    youngs: 210e9,
    tensile: 429e6,
    cohesion: 249e6,
    friction: 0.4,
    compressive: 429e6,
    yield: 246e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source: SHIP_STEEL_SOURCE('D: yield 235 MPa, tensile 400 to 520 MPa, Charpy 27 J at -20 C'),
  }),
  /** Grade E: grade A's strength, Charpy tested at -40 C (IACS UR W11 Table 6). */
  shipGradeE: Object.freeze<StructuralMaterial>({
    name: 'hull steel, IACS normal strength grade E',
    density: 7850,
    youngs: 210e9,
    tensile: 429e6,
    cohesion: 249e6,
    friction: 0.4,
    compressive: 429e6,
    yield: 246e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source: SHIP_STEEL_SOURCE('E: yield 235 MPa, tensile 400 to 520 MPa, Charpy 27 J at -40 C'),
  }),
  /** Higher-strength AH32 (DH32, EH32 the same strength, colder Charpy tests; IACS UR W11 Table 7). */
  shipAH32: Object.freeze<StructuralMaterial>({
    name: 'hull steel, IACS higher strength AH32',
    density: 7850,
    youngs: 210e9,
    tensile: 472e6,
    cohesion: 274e6,
    friction: 0.4,
    compressive: 472e6,
    yield: 336e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source: SHIP_STEEL_SOURCE('AH32: yield 315 MPa, tensile 440 to 570 MPa, Charpy 31 J at 0 C'),
  }),
  /** Higher-strength AH36 (DH36, EH36 the same strength, colder Charpy tests; IACS UR W11 Table 7). */
  shipAH36: Object.freeze<StructuralMaterial>({
    name: 'hull steel, IACS higher strength AH36',
    density: 7850,
    youngs: 210e9,
    tensile: 526e6,
    cohesion: 305e6,
    friction: 0.4,
    compressive: 526e6,
    yield: 381e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source: SHIP_STEEL_SOURCE('AH36: yield 355 MPa, tensile 490 to 630 MPa, Charpy 34 J at 0 C'),
  }),
  /**
   * Mild structural steel of the 1940s to the 1960s, ASTM A7: yield at least half the tensile and at least 33 ksi
   * (227.5 MPa), tensile 60 to 72 ksi (414 to 496 MPa), as the Canadian Institute of Steel Construction's "Historical
   * Listing of Selected Structural Steels" gives it; ASTM A36 (36 ksi) superseded it from 1960. For the structures, and as
   * a stand-in for the hulls, of the period whose grade no source names. Mean values as the hull steels above (JCSS,
   * u = -1.75; North American mill data spread about half as wide again, which this does not take).
   */
  steelA7: Object.freeze<StructuralMaterial>({
    name: 'mild structural steel, ASTM A7 (1940s to 1960s)',
    density: 7850,
    youngs: 210e9,
    tensile: 444e6,
    cohesion: 258e6,
    friction: 0.4,
    compressive: 444e6,
    yield: 237e6,
    rotationCapacity: 0.1,
    damping: 0.02,
    source:
      'ASTM A7 (yield at least 33 ksi and half the tensile, tensile 60 to 72 ksi): CISC, Historical Listing of Selected Structural Steels; means by the JCSS Probabilistic Model Code Part 3 (2001) Table A, u = -1.75, C = 20 MPa; shear 0.58 f_u; EN 1993-1-1 class 1 rotation',
  }),
  /**
   * A house's window pane: annealed float glass 4 mm thick (soda-lime, 2,500 kg/m^3, 70 GPa), 1.2 by 1.2 m, breaking at its
   * mean (half the panes) pressure across it. That is Reed's (1992) window survey of the Medina accidental explosion in
   * Gilbert's probit, Y = -4.77 + 1.09 ln p_e, scaled to the pane's area and thickness, p_e = p (A / 0.372 m^2) / (t / 2 mm):
   * 4.0 kPa side-on for this pane, so 8.1 kPa across a pane facing the blast, whose reflected pressure is twice the side-on
   * below 10 kPa. Its frame's joints are the glass's own, held far past it: the pane goes by its pressure, not its putty.
   */
  glassAnnealed: Object.freeze<StructuralMaterial>({
    name: 'annealed float glass, 4 mm',
    density: 2500,
    youngs: 70e9,
    tensile: 40e6,
    cohesion: 40e6,
    friction: 0.5,
    compressive: 1e9,
    glazing: { breaks: 8070 },
    source:
      'Reed (1992) and Gilbert (1994) via Gi, Brown and Aftosmis (2018), arXiv:1802.07299; Baker et al. (1977) NASA CR-134906 3-1.1',
  }),
});

/** One element: a box of `halfExtents` m at `position`, turned by `rotation`, of `material`; `fixed` holds it (a footing). */
export interface StructuralElement {
  readonly position: Vec3;
  readonly halfExtents: Vec3;
  readonly rotation?: Quat;
  readonly material: StructuralMaterial;
  readonly fixed?: boolean;
}

/**
 * The section a connection carries, when it is not the solid rectangle of its `size`: a stiffener with its plate, a
 * bolt, an I beam. Axes are the connection's own: u is the world's up laid into the face (x where the face is level), v
 * is the normal crossed with u. Bending about u stresses the section along v.
 */
export interface StructuralSection {
  /** The steel area across the face, m^2: axial stiffness E A / L and the normal stress N / A. */
  readonly area: number;
  /** Second moments of area about u and about v, m^4: the bending stiffness E I / L. */
  readonly inertia: readonly [number, number];
  /** Elastic section moduli about u and about v (to the farther fibre), m^3: the edge stress M / S. */
  readonly elastic: readonly [number, number];
  /** Plastic section moduli about u and about v, m^3: a ductile member's hinge holds f_y Z of the smaller. */
  readonly plastic: readonly [number, number];
  /** The area that carries shear, m^2 (default `area`): a ductile section slides once V / A_s passes its cohesion. */
  readonly shearArea?: number;
  /** Torque over peak shear stress, m^3 (default the rectangle of `size`, 0.208 a b^2). */
  readonly torsion?: number;
}

/** A face between two elements that are not face to face (a rafter on a wall plate): where, which way and how big. */
export interface StructuralConnection {
  readonly a: number;
  readonly b: number;
  readonly point: Vec3;
  /** From element a toward element b. */
  readonly normal: Vec3;
  /** The face's two sides, m (a along the first in-plane axis, b the second). */
  readonly size: readonly [number, number];
  /** The material whose strength the connection has (default the weaker of the two elements'). */
  readonly material?: StructuralMaterial;
  /** Its section, where it is not the solid rectangle of `size` (default that rectangle). */
  readonly section?: StructuralSection;
}

/** What a {@link StructureSolver} is made from. */
export interface StructureParams {
  /** The rigid world the elements live in (the Physics a RigidSolver steps). */
  readonly physics: Physics;
  readonly elements: readonly StructuralElement[];
  /** Faces between elements that do not lie face to face, joined explicitly (default none). */
  readonly connections?: readonly StructuralConnection[];
  /** The ground's elevation, m: elements whose bottom face lies on it are joined to the ground (default none). */
  readonly ground?: number;
  /** The material of the joints to the ground (default each element's own). */
  readonly groundMaterial?: StructuralMaterial;
  /** How far apart two faces may be and still be one interface, m (default 1 mm). */
  readonly tolerance?: number;
  /**
   * Seconds the structure takes up its own weight before its interfaces can fail (default 1): a building stands carrying
   * its dead load before any event, while the elements here start unloaded and would ring as gravity takes them.
   */
  readonly settle?: number;
  /** Strength scale for film direction: every interface's strengths times this (default 1). */
  readonly strength?: number;
  /**
   * The rate, Hz, the structure's elements step at, at least (default 1920: 32 substeps of a 60 Hz step): each element asks
   * its island for the substeps on top of the world's that take it there (`PhysicsBody.additionalSubsteps`), and its faces'
   * joints reach a quarter of it (the soft step's bound). A brick wall struck by a short pulse rings at its own stiffness only
   * when its joints are that stiff: at 240 Hz joints the wall in `structure.test.js` stays whole at 1.25 times the impulse
   * that cracks it; at 480 Hz it stands at 0.8 times and cracks at 1.25 times, as the cantilever's modes say.
   */
  readonly substepRate?: number;
  /** Its rate level (default 0). */
  readonly rate?: RateLevel;
  /**
   * Where a blast comes from, [x, z] m (a charge's place): the faces field gives the building's width across that way and
   * its depth along it, as FIRE-04's face loads read them (default the building's x extent across and z extent along).
   */
  readonly blastFrom?: readonly [number, number];
  /** The building's envelope id in the faces field, so a blast tells two buildings apart (default 0). */
  readonly envelope?: number;
  /**
   * The room the walls enclose, for a blast to fill through its openings (UFC 3-340-02's leakage): the box inside the walls
   * (an inner face whose centre looks into it is published as the room's), its volume and its vents. Default none: only the
   * envelope's outer faces are loaded.
   */
  readonly enclosure?: StructureEnclosure;
  /**
   * A flow of mud or debris the walls stand in (EARTH-02, made with `new StructureSolver(id, { flow })`): its grid (the
   * granular flow's own), its bulk density, kg/m^3, and the drag of a face square to the flow (default 1, the stagnation
   * pressure: a face takes Ãƒâ€šÃ‚Â½ ÃƒÂÃ‚Â C uÃƒâ€šÃ‚Â² of the flow's speed into it). Required with `flow`.
   */
  readonly flow?: {
    readonly grid: {
      readonly columns: number;
      readonly rows: number;
      readonly width: number;
      readonly depth: number;
      readonly centre: readonly [number, number];
    };
    readonly density: number;
    readonly drag?: number;
  };
}

/** One interface as it stands. */
/** An opening in a structure's envelope: its centre on the outer face, its outward normal and its size, m. */
export interface StructureVent {
  readonly centre: Vec3;
  readonly normal: Vec3;
  readonly width: number;
  readonly height: number;
}

/** A room a structure encloses: the box inside its walls, its volume, m^3, and its openings. */
export interface StructureEnclosure {
  readonly interior: { readonly min: Vec3; readonly max: Vec3 };
  readonly volume: number;
  readonly vents: readonly StructureVent[];
}

/**
 * Words of a row of a structure's `envelopesField`: envelope id, the room's volume, its vent count, -1 (the room is fixed
 * in the world) and its interior box's least and greatest corners (all 0 without an `enclosure`): FIRE-04's
 * `ENVELOPE_WORDS`.
 */
export const STRUCTURE_ENVELOPE_WORDS = 10;
/**
 * Words of a row of a structure's `ventsField`: envelope id, the body row it moves with (-1: fixed in the world), its centre
 * and outward normal in that body's frame (the world's for -1), its open area now.
 */
export const STRUCTURE_VENT_WORDS = 9;

export interface StructuralInterface {
  readonly a: number;
  /** The other element, or -1 for the ground. */
  readonly b: number;
  readonly area: number;
  /** 'intact', 'cracked' (tension), 'slid' (shear), 'crushed', 'hinge' (yielding steel), 'broken' (a hinge past its rotation). */
  readonly state: 'intact' | 'cracked' | 'slid' | 'crushed' | 'hinge' | 'broken';
  /** Its last normal stress (compression positive), shear and most tensile edge stress, Pa. */
  readonly normal: number;
  readonly shear: number;
  readonly edge: number;
  /** Its last bending moment across the face, N m, and the plastic moment a ductile one holds (0 for a brittle one). */
  readonly moment: number;
  readonly plasticMoment: number;
  /**
   * The share of the face's bending stiffness its joint keeps, 1 or less: the rigid world's soft step bounds a joint's
   * springs at a quarter of its substep rate (Catto 2011), so a slender element turns more than its steel would. More
   * substeps (Physics `substeps`) or longer elements raise it.
   */
  readonly stiffness: number;
}

/** A failure: which interface, how, and when (the solver's step count). */
export interface StructuralFailure {
  readonly index: number;
  readonly mode: 'cracked' | 'slid' | 'crushed' | 'broken';
  readonly step: number;
}

/** Words of a face row of `facesField`. */
export const STRUCTURE_FACE_WORDS = 12;
const LAYOUT = 1;
/** The layout of the faces field: FIRE-04's FACE_LAYOUT, each face in its body's frame. */
const FACES_LAYOUT = 2;
const F64 = 8;
// Interface state words: state code, normal, shear, edge, hinge rotation, hinge reference twist (3), failed step, moment.
const IWORDS = 10;
const INTACT = 0;
const CRACKED = 1;
const SLID = 2;
const CRUSHED = 3;
const HINGE = 4;
const BROKEN = 5;
const STATES = ['intact', 'cracked', 'slid', 'crushed', 'hinge', 'broken'] as const;
/** The break limit a failed joint is given: it breaks at its next substep. */
const SNAP = 1e-30;

interface Interface {
  a: number;
  b: number;
  joint: PhysicsJoint;
  /** Normal from a to b, and the face's in-plane axes, world at the start; the bodies' turn carries them. */
  normal: Vec3;
  u: Vec3;
  v: Vec3;
  sizeU: number;
  sizeV: number;
  area: number;
  material: StructuralMaterial;
  /** A ductile interface's turning stiffness as the joint has it, N m/rad (0 for a brittle one). */
  turning: number;
  /** The share of the face's bending stiffness its joint keeps (1, or less where the soft step's bound caps it). */
  share: number;
  /** Its section: elastic moduli about u and v, the plastic modulus its hinge holds, shear area, torsion modulus. */
  elastic: readonly [number, number];
  plastic: number;
  shearArea: number;
  torsion: number;
  /** Whether a connection gave it a section (then a ductile one is checked in shear too). */
  sectioned: boolean;
  /** The frame the normal and axes are in: body a's rotation at the start (its inverse carries world to a's frame). */
  local: { normal: Vec3; u: Vec3; v: Vec3 };
  /** A slipping fastener's slip capacity, m, and where its joint holds each body (body frames); undefined otherwise. */
  slip?: { capacity: number; anchorA: Vec3; anchorB: Vec3 };
}

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const scale = (a: readonly number[], k: number): Vec3 => [a[0]! * k, a[1]! * k, a[2]! * k];
function rotate(q: readonly number[], v: readonly number[]): Vec3 {
  const [x, y, z, w] = q as [number, number, number, number],
    tx = 2 * (y * v[2]! - z * v[1]!),
    ty = 2 * (z * v[0]! - x * v[2]!),
    tz = 2 * (x * v[1]! - y * v[0]!);
  return [v[0]! + w * tx + (y * tz - z * ty), v[1]! + w * ty + (z * tx - x * tz), v[2]! + w * tz + (x * ty - y * tx)];
}
const conjugate = (q: readonly number[]): Quat => [-q[0]!, -q[1]!, -q[2]!, q[3]!];
const multiplyQuat = (a: readonly number[], b: readonly number[]): Quat => {
  const [x1, y1, z1, w1] = a as Quat,
    [x2, y2, z2, w2] = b as Quat;
  return [
    w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
    w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
    w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
    w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
  ];
};
/** The turn taking x, y and z to `x`, `y` and x cross y (two unit vectors at right angles). */
function basisQuat(x: readonly number[], y: readonly number[]): Quat {
  const z = [x[1]! * y[2]! - x[2]! * y[1]!, x[2]! * y[0]! - x[0]! * y[2]!, x[0]! * y[1]! - x[1]! * y[0]!],
    m00 = x[0]!,
    m10 = x[1]!,
    m20 = x[2]!,
    m01 = y[0]!,
    m11 = y[1]!,
    m21 = y[2]!,
    m02 = z[0]!,
    m12 = z[1]!,
    m22 = z[2]!,
    trace = m00 + m11 + m22;
  let q: Quat;
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1);
    q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s];
  }
  // These quaternion components are bounded by the orthonormal basis, so the ordered squares stay finite.
  const n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}
const IDENTITY: Quat = [0, 0, 0, 1];

/** The structure's faces between elements found from the boxes: aligned faces that touch and overlap. */
function findInterfaces(
  elements: readonly StructuralElement[],
  tolerance: number,
): { a: number; b: number; point: Vec3; normal: Vec3; u: Vec3; v: Vec3; sizeU: number; sizeV: number }[] {
  // Each element's six faces: centre, normal and in-plane axes with their half sizes.
  const faces = elements.map((e) => {
    const q = e.rotation ?? IDENTITY,
      axes = [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])];
    const out: { centre: Vec3; normal: Vec3; u: Vec3; v: Vec3; hu: number; hv: number }[] = [];
    for (let k = 0; k < 3; k++)
      for (const s of [-1, 1]) {
        const i = (k + 1) % 3,
          j = (k + 2) % 3;
        out.push({
          centre: add(e.position, scale(axes[k]!, s * e.halfExtents[k]!)),
          normal: scale(axes[k]!, s),
          u: axes[i]!,
          v: axes[j]!,
          hu: e.halfExtents[i]!,
          hv: e.halfExtents[j]!,
        });
      }
    return out;
  });
  // Neighbours by a grid of cells as large as the largest element.
  const size = Math.max(...elements.map((e) => 2 * Math.max(...e.halfExtents))) + tolerance,
    key = (p: readonly number[]) =>
      `${Math.floor(p[0]! / size)},${Math.floor(p[1]! / size)},${Math.floor(p[2]! / size)}`,
    cells = new Map<string, number[]>();
  elements.forEach((e, i) => {
    const k = key(e.position);
    cells.set(k, [...(cells.get(k) ?? []), i]);
  });
  const found: ReturnType<typeof findInterfaces> = [];
  elements.forEach((e, a) => {
    const [cx, cy, cz] = [0, 1, 2].map((k) => Math.floor(e.position[k]! / size));
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const b of cells.get(`${cx! + dx},${cy! + dy},${cz! + dz}`) ?? []) {
            if (b <= a) continue;
            for (const fa of faces[a]!)
              for (const fb of faces[b]!) {
                if (dot(fa.normal, fb.normal) > -0.9999) continue;
                if (Math.abs(dot(sub(fb.centre, fa.centre), fa.normal)) > tolerance) continue;
                // B's face in A's in-plane axes: its axes must line up with A's (either way round).
                const along = Math.abs(dot(fb.u, fa.u)) > 0.9999,
                  across = Math.abs(dot(fb.u, fa.v)) > 0.9999;
                if (!along && !across) continue;
                const bu = along ? fb.hu : fb.hv,
                  bv = along ? fb.hv : fb.hu,
                  rel = sub(fb.centre, fa.centre),
                  cu = dot(rel, fa.u),
                  cv = dot(rel, fa.v),
                  lowU = Math.max(-fa.hu, cu - bu),
                  highU = Math.min(fa.hu, cu + bu),
                  lowV = Math.max(-fa.hv, cv - bv),
                  highV = Math.min(fa.hv, cv + bv);
                if (!(highU - lowU > tolerance && highV - lowV > tolerance)) continue;
                const point = add(add(fa.centre, scale(fa.u, (lowU + highU) / 2)), scale(fa.v, (lowV + highV) / 2));
                found.push({
                  a,
                  b,
                  point,
                  normal: fa.normal,
                  u: fa.u,
                  v: fa.v,
                  sizeU: highU - lowU,
                  sizeV: highV - lowV,
                });
              }
          }
  });
  return found;
}

/** A face's section: the connection's own, or the solid rectangle of its two sides. */
function sectionOf(f: { sizeU: number; sizeV: number; section?: StructuralSection }): {
  area: number;
  inertia: readonly [number, number];
  elastic: readonly [number, number];
  plastic: number;
  hinge: number;
  shearArea: number;
  torsion: number;
} {
  const a = Math.max(f.sizeU, f.sizeV),
    b = Math.min(f.sizeU, f.sizeV),
    torsion = 0.208 * a * b * b;
  if (f.section) {
    const s = f.section;
    return {
      area: s.area,
      inertia: s.inertia,
      elastic: s.elastic,
      plastic: Math.min(s.plastic[0], s.plastic[1]),
      hinge: s.plastic[0] <= s.plastic[1] ? s.inertia[0] : s.inertia[1],
      shearArea: s.shearArea ?? s.area,
      torsion: s.torsion ?? torsion,
    };
  }
  const u = f.sizeU,
    v = f.sizeV;
  return {
    area: u * v,
    inertia: [(u * v * v * v) / 12, (v * u * u * u) / 12],
    elastic: [(u * v * v) / 6, (v * u * u) / 6],
    plastic: (a * b * b) / 4,
    hinge: Math.min((u * v * v * v) / 12, (v * u * u * u) / 12),
    shearArea: u * v,
    torsion,
  };
}

function checkSection(s: StructuralSection): void {
  const positive = (x: unknown) => typeof x === 'number' && x > 0 && Number.isFinite(x);
  if (
    !s ||
    !positive(s.area) ||
    ![s.inertia, s.elastic, s.plastic].every(
      (pair) => Array.isArray(pair) && pair.length === 2 && pair.every(positive),
    ) ||
    (s.shearArea !== undefined && !positive(s.shearArea)) ||
    (s.torsion !== undefined && !positive(s.torsion))
  )
    throw invalidStructure(
      'A connection section has an area, two second moments, two elastic and two plastic moduli, all finite and above 0.',
    );
}

function checkMaterial(m: StructuralMaterial, at: string): void {
  if (!m || typeof m !== 'object')
    throw invalidStructure(`Give ${at} a material, one of STRUCTURAL_MATERIALS or your own.`);
  for (const key of ['density', 'youngs', 'tensile', 'cohesion', 'compressive'] as const)
    if (!(m[key] > 0 && Number.isFinite(m[key])))
      throw invalidStructure(`The ${key} of ${at}'s material is a finite number above 0 (got ${m[key]}).`);
  if (!(m.friction >= 0 && Number.isFinite(m.friction)))
    throw invalidStructure(`The friction of ${at}'s material is a finite number of 0 or more (got ${m.friction}).`);
  if (m.bending !== undefined && !(m.bending > 0 && Number.isFinite(m.bending)))
    throw invalidStructure(`A member's bending strength is a finite number above 0 Pa (got ${m.bending}).`);
  if (m.yield !== undefined && !(m.yield > 0 && Number.isFinite(m.yield)))
    throw invalidStructure(`A ductile material's yield stress is above 0 Pa (got ${m.yield}).`);
  if (m.slip !== undefined && !(m.slip > 0 && Number.isFinite(m.slip) && m.yield !== undefined))
    throw invalidStructure(
      `A fastener's slip is a finite number above 0 m, on a ductile (yield) material (got ${m.slip}).`,
    );
  if (m.slipModulus !== undefined && !(m.slipModulus > 0 && Number.isFinite(m.slipModulus) && m.slip !== undefined))
    throw invalidStructure(
      `A fastener's slip modulus is a finite number above 0, with its slip (got ${m.slipModulus}).`,
    );
  if (m.rotationCapacity !== undefined && !(m.rotationCapacity > 0))
    throw invalidStructure(`A hinge's rotation capacity is above 0 rad (got ${m.rotationCapacity}).`);
}

const weaker = (a: StructuralMaterial, b: StructuralMaterial): StructuralMaterial => (a.tensile <= b.tensile ? a : b);
/** A face's material: a pane's own where it meets its frame (it breaks by its pressure, not its joints), else the weaker. */
const framed = (a: StructuralMaterial, b: StructuralMaterial): StructuralMaterial =>
  a.glazing ? a : b.glazing ? b : weaker(a, b);

/**
 * A building as rigid elements joined by the applied element method's springs, a framework solver: add it to the world
 * before the `RigidSolver` of its `physics` (its bodies must exist when the rigid world sizes itself) and before a FIRE-04
 * `BlastSolver` that loads its faces. Its elements become rigid bodies of that world (`bodies`), joined across every
 * face they share (`interfaces`); each step it reads their loads and breaks the ones that fail (`failures`).
 */
export class StructureSolver implements Solver<StructureParams> {
  /** The exposed faces for an envelope blast load: {@link STRUCTURE_FACE_WORDS} words a face. */
  readonly facesField: FieldDescriptor;
  private host?: SolverHost;
  private params?: StructureParams;
  private state?: Region;
  private facesRegion?: Region;
  private rate: RateLevel = 0;
  /** The length of a substep of the structure's islands, s (`StructureParams.substepRate`). */
  private substepLength = 1 / 240;
  private items: Interface[] = [];
  private elementBodies: PhysicsBody[] = [];
  private groundBody?: PhysicsBody;
  /** Each face row: its element, its centre and normal in the element's frame, its area, and whether it faces into the room. */
  private faceRows: { element: number; local: Vec3; normal: Vec3; area: number; inside: boolean }[] = [];
  /** The room's openings: their geometry and the pane that glazes each (-1 for an open one). */
  /**
   * The room's vents: a window (its frame element, its centre and normal in that element's frame, its area, the pane that
   * glazes it or -1) or a breach (an envelope element's place in the world, open once it has failed or been thrown).
   */
  private ventList: {
    body: number;
    local: Vec3;
    normal: Vec3;
    area: number;
    pane: number;
    breach: number;
  }[] = [];
  /** Each element's interfaces, by index. */
  private elementFaces: number[][] = [];
  private envelopesRegion?: Region;
  private ventsRegion?: Region;
  /** The structure's room (`enclosure`): its volume and open vent area, one row of {@link STRUCTURE_ENVELOPE_WORDS} words. */
  readonly envelopesField: FieldDescriptor;
  /** The room's openings, {@link STRUCTURE_VENT_WORDS} words each, a pane's open area 0 until it breaks. */
  readonly ventsField: FieldDescriptor;
  /** The envelope's id, height, width across the blast and depth along it, m, as the faces field gives them. */
  private envelope: [number, number, number, number] = [0, 0, 0, 0];
  /** The structure's clock, in the snapshot: its steps and its seconds (the settling time is measured on it). */
  private clock?: Region;
  private listeners = new Set<(failure: StructuralFailure) => void>();

  /** A granular flow's `flowField` and `obstacleField` the walls stand in (EARTH-02), or none. */
  private readonly flow?: { readonly field: FieldDescriptor; readonly obstacles: FieldDescriptor };
  /** The reaction handed the flow, two f64 words a cell, and the flow's impulse on the elements so far and in the last step. */
  private flowOut?: Region;
  private flowLedger?: Region;

  /**
   * @param id The structure's id (default 'structure').
   * @param options `flow`: a `GranularFlowSolver` loaded with `obstacles` whose mud loads the walls standing in it, its
   * `flowField` read and its `obstacleField` handed the reaction (give the flow's grid and density in the params).
   */
  constructor(
    readonly id = 'structure',
    options: { readonly flow?: { readonly flowField: FieldDescriptor; readonly obstacleField: FieldDescriptor } } = {},
  ) {
    if (typeof id !== 'string' || !id.trim() || id !== id.trim())
      throw invalidStructure('Give the structure an id: a nonempty name without outer whitespace.');
    if (options.flow !== undefined && !(options.flow.flowField?.name && options.flow.obstacleField?.name))
      throw invalidStructure(
        'Give the structure a GranularFlowSolver loaded with `obstacles`, for its flowField and obstacleField.',
      );
    if (options.flow) this.flow = { field: options.flow.flowField, obstacles: options.flow.obstacleField };
    // FIRE-04's faces field (`facesField(id)` of @margoengine/physics/explosive), described here so the entry loads none of it.
    this.facesField = {
      name: `${id}:faces`,
      kind: 'surfaceSampleSet',
      quantity:
        "face body row, centre and outward normal in the body's frame, area, envelope id (-1 - id facing into its room), height, width and depth",
      unit: '1, m, 1, m^2, 1, m, m, m',
      centring: 'particle',
    };
    this.envelopesField = envelopesField(id);
    this.ventsField = ventsField(id);
  }

  describe(): SolverDescription {
    return {
      id: this.id,
      rate: this.rate,
      stableRate: () => this.rate,
      fields: [
        { field: this.facesField, access: 'write' },
        { field: this.envelopesField, access: 'write' },
        { field: this.ventsField, access: 'write' },
        ...(this.flow
          ? [
              { field: this.flow.field, access: 'read' as const },
              { field: this.flow.obstacles, access: 'accumulate' as const },
            ]
          : []),
      ],
    };
  }

  init(host: SolverHost, params: StructureParams): void {
    if (this.state)
      throw invalidStructure('This structure is already in a world; make a new StructureSolver for another.');
    if (!params?.physics) throw invalidStructure('Give the structure the Physics its RigidSolver steps.');
    if (!Array.isArray(params.elements) || params.elements.length === 0)
      throw invalidStructure('Give the structure one element or more.');
    const tolerance = params.tolerance ?? 1e-3;
    if (!(tolerance > 0 && Number.isFinite(tolerance))) throw invalidStructure('The interface tolerance is above 0 m.');
    const settle = params.settle ?? 1;
    if (!(settle >= 0 && Number.isFinite(settle))) throw invalidStructure('The settling time is 0 s or more.');
    if (params.blastFrom !== undefined && !(params.blastFrom.length === 2 && params.blastFrom.every(Number.isFinite)))
      throw invalidStructure('Give where the blast comes from as [x, z], two finite metres.');
    if (params.envelope !== undefined && !Number.isFinite(params.envelope))
      throw invalidStructure('The envelope id is a finite number.');
    const strength = params.strength ?? 1;
    if (!(strength > 0 && Number.isFinite(strength)))
      throw invalidStructure('The strength scale is a finite number above 0.');
    const rate = params.rate ?? 0;
    if (!Number.isInteger(rate) || rate < 0 || rate >= RATE_LEVELS)
      throw invalidStructure(`Choose a rate level from 0 to ${RATE_LEVELS - 1}.`);
    if (params.ground !== undefined && !Number.isFinite(params.ground))
      throw invalidStructure('The ground is a finite elevation.');
    params.elements.forEach((e, i) => {
      if (!e?.position || e.position.length !== 3 || !e.position.every(Number.isFinite))
        throw invalidStructure(`Element ${i}'s position is three finite metres.`);
      if (
        !e.halfExtents ||
        e.halfExtents.length !== 3 ||
        !e.halfExtents.every((h: number) => h > 0 && Number.isFinite(h))
      )
        throw invalidStructure(`Element ${i}'s half extents are three sizes above 0 m.`);
      checkMaterial(e.material, `element ${i}`);
    });
    if (params.groundMaterial) checkMaterial(params.groundMaterial, 'the ground');
    const physics = params.physics;
    this.elementBodies = params.elements.map((e) =>
      physics.addBody(null, {
        type: e.fixed ? 'fixed' : 'dynamic',
        position: [e.position[0], e.position[1], e.position[2]],
        rotation: [...(e.rotation ?? IDENTITY)] as unknown as Quat,
        colliders: {
          shape: 'box',
          halfExtents: [e.halfExtents[0], e.halfExtents[1], e.halfExtents[2]],
          density: e.material.density,
          friction: e.material.friction,
          restitution: 0,
        },
      }),
    );
    // The structure's own substep rate: each element asks its island for the substeps that reach it, and the joints' springs
    // are bounded by a quarter of the island's substep rate, not the world's.
    const rateHz = params.substepRate ?? 3840;
    if (!(rateHz > 0 && Number.isFinite(rateHz)))
      throw invalidStructure(`A structure's substep rate is a finite number of hertz above 0 (got ${rateHz}).`);
    const worldSubsteps = physics.substeps,
      needed = Math.ceil(rateHz * physics.fixedTimestep - 1e-9),
      extra = Math.min(1024, Math.max(0, needed - worldSubsteps));
    if (extra > 0) for (const body of this.elementBodies) if (body.type === 'dynamic') body.additionalSubsteps = extra;
    this.substepLength = physics.fixedTimestep / (worldSubsteps + extra);
    const faces = findInterfaces(params.elements, tolerance).map((f) => ({
      ...f,
      material: framed(params.elements[f.a]!.material, params.elements[f.b]!.material),
    }));
    for (const c of params.connections ?? []) {
      if (
        !(
          Number.isInteger(c.a) &&
          Number.isInteger(c.b) &&
          c.a >= 0 &&
          c.b >= 0 &&
          c.a < params.elements.length &&
          c.b < params.elements.length &&
          c.a !== c.b
        )
      )
        throw invalidStructure('A connection joins two different elements by their indices.');
      const n = c.normal,
        length = Math.sqrt(dot(n, n));
      if (!(length > 0) || !c.point?.every(Number.isFinite) || !(c.size?.[0] > 0 && c.size?.[1] > 0))
        throw invalidStructure(
          'A connection has a finite point, a normal that is not zero and a size above 0 m each way.',
        );
      const normal = scale(n, 1 / length),
        helper: Vec3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0],
        uRaw = sub(helper, scale(normal, dot(helper, normal))),
        u = scale(uRaw, 1 / Math.sqrt(dot(uRaw, uRaw))),
        v: Vec3 = [
          normal[1] * u[2] - normal[2] * u[1],
          normal[2] * u[0] - normal[0] * u[2],
          normal[0] * u[1] - normal[1] * u[0],
        ];
      if (c.material) checkMaterial(c.material, 'a connection');
      if (c.section !== undefined) checkSection(c.section);
      faces.push({
        a: c.a,
        b: c.b,
        point: [...c.point] as Vec3,
        normal,
        u,
        v,
        sizeU: c.size[0],
        sizeV: c.size[1],
        material: c.material ?? weaker(params.elements[c.a]!.material, params.elements[c.b]!.material),
        ...(c.section ? { section: c.section } : {}),
      });
    }
    // The ground: one fixed body, joined to every element whose bottom lies on it.
    if (params.ground !== undefined) {
      const ground = params.ground;
      this.groundBody = physics.addBody(null, { type: 'fixed', position: [0, ground, 0] });
      params.elements.forEach((e, i) => {
        if (e.fixed) return;
        const q = e.rotation ?? IDENTITY,
          down = rotate(q, [0, -1, 0]),
          // The element's face that points down.
          axes = [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])],
          k = axes.findIndex((a) => Math.abs(a[1]) > 0.9999);
        if (k < 0) return;
        const s = axes[k]![1] > 0 ? -1 : 1,
          centre = add(e.position, scale(axes[k]!, s * e.halfExtents[k]!));
        if (Math.abs(centre[1] - ground) > tolerance) return;
        void down;
        faces.push({
          a: -1,
          b: i,
          point: centre,
          normal: [0, 1, 0],
          u: axes[(k + 1) % 3]!,
          v: axes[(k + 2) % 3]!,
          sizeU: 2 * e.halfExtents[(k + 1) % 3]!,
          sizeV: 2 * e.halfExtents[(k + 2) % 3]!,
          material: params.groundMaterial ?? e.material,
        });
      });
    }
    this.items = faces.map((f) => this.join(physics, params, f, strength));
    this.exposed(params, faces);
    this.state = host.allocate(`${this.id}:interfaces`, Math.max(1, this.items.length) * IWORDS * F64, 'f64', LAYOUT);
    this.clock = host.allocate(`${this.id}:clock`, 2 * F64, 'f64', LAYOUT);
    if (this.flow) {
      const g = params.flow?.grid;
      if (
        !g ||
        !(
          Number.isInteger(g.columns) &&
          g.columns > 0 &&
          Number.isInteger(g.rows) &&
          g.rows > 0 &&
          g.width > 0 &&
          g.depth > 0
        )
      )
        throw invalidStructure(
          'Give the flow the walls stand in its grid: whole columns and rows above 0 and a width and depth above 0 m.',
        );
      if (!(params.flow!.density > 0 && Number.isFinite(params.flow!.density)))
        throw invalidStructure('Give the flow its bulk density, a finite number of kg/m^3 above 0.');
      if (params.flow!.drag !== undefined && !(params.flow!.drag >= 0 && Number.isFinite(params.flow!.drag)))
        throw invalidStructure('A face drag is a finite number of 0 or more.');
      this.flowOut = host.allocate(`${this.id}:flow-reaction`, 2 * g.columns * g.rows * F64, 'f64', 1);
      this.flowLedger = host.allocate(`${this.id}:flow-impulse`, 6 * F64, 'f64', LAYOUT);
    } else if (params.flow) throw invalidStructure('Make the structure with `{ flow }` to give it a flow to stand in.');
    this.facesRegion = host.allocate(
      `${this.id}:faces`,
      Math.max(1, this.faceRows.length) * STRUCTURE_FACE_WORDS * F64,
      'f64',
      FACES_LAYOUT,
    );
    this.host = host;
    this.params = params;
    this.rate = rate;
    this.measureEnvelope(params);
    // A ductile interface remembers the turn it was built with, to measure its hinge's rotation from.
    const w = this.words();
    this.items.forEach((it, i) => {
      if (it.material.yield === undefined) return;
      const rel = this.relative(it.a < 0 ? this.groundBody! : this.elementBodies[it.a]!, this.elementBodies[it.b]!);
      w.set(rel, i * IWORDS + 5);
    });
    this.publishFaces();
    this.elementFaces = params.elements.map(() => []);
    this.items.forEach((it, k) => {
      if (it.a >= 0) this.elementFaces[it.a]!.push(k);
      this.elementFaces[it.b]!.push(k);
    });
    // The room's vents: its windows, each moving with the wall element it is cut in and glazed by the pane standing in it, and
    // a breach where each element of its envelope stands, open once that element has failed or been thrown.
    const enclosure = params.enclosure;
    if (enclosure) {
      if (!(enclosure.volume > 0 && Number.isFinite(enclosure.volume)))
        throw invalidStructure("Give the enclosure's volume, a finite number of m^3 above 0.");
      for (const vent of enclosure.vents) {
        if (!(vent.width > 0 && vent.height > 0 && vent.centre?.length === 3 && vent.normal?.length === 3))
          throw invalidStructure('A vent has a centre, an outward normal and a width and height above 0 m.');
        const reach = Math.max(vent.width, vent.height) / 2 + 0.5,
          pane = params.elements.findIndex(
            (e) => e.material.glazing !== undefined && hypot(...sub(e.position, vent.centre)) < reach,
          );
        let frame = -1,
          nearest = Infinity;
        params.elements.forEach((e, i) => {
          const d = hypot(...sub(e.position, vent.centre));
          if (e.material.glazing === undefined && d < nearest) [frame, nearest] = [i, d];
        });
        const body = frame >= 0 ? this.elementBodies[frame]! : undefined,
          q = body ? conjugate(body.rotation) : IDENTITY;
        this.ventList.push({
          body: frame,
          local: body ? rotate(q, sub(vent.centre, body.position)) : [...vent.centre],
          normal: body ? rotate(q, vent.normal) : [...vent.normal],
          area: vent.width * vent.height,
          pane,
          breach: -1,
        });
      }
      params.elements.forEach((e, i) => {
        if (e.material.glazing) return;
        const rows = this.faceRows.filter((r) => r.element === i && !r.inside && r.area > 0);
        if (rows.length === 0) return;
        const q = e.rotation ?? IDENTITY,
          area = rows.reduce((sum, r) => sum + r.area, 0),
          centre = rows.reduce((c, r) => add(c, scale(add(e.position, rotate(q, r.local)), r.area / area)), [
            0, 0, 0,
          ] as Vec3),
          sum = rows.reduce((n, r) => add(n, scale(rotate(q, r.normal), r.area)), [0, 0, 0] as Vec3),
          size = hypot(...sum);
        this.ventList.push({
          body: -1,
          local: centre,
          normal: size > 0 ? scale(sum, 1 / size) : rotate(q, rows[0]!.normal),
          area,
          pane: -1,
          breach: i,
        });
      });
    }
    this.envelopesRegion = host.allocate(`${this.id}:envelopes`, STRUCTURE_ENVELOPE_WORDS * F64, 'f64', LAYOUT);
    this.ventsRegion = host.allocate(
      `${this.id}:vents`,
      Math.max(1, this.ventList.length) * STRUCTURE_VENT_WORDS * F64,
      'f64',
      LAYOUT,
    );
    this.publishVents();
  }

  /** Joins two elements (or one and the ground) across a face by a compliant fixed joint of the face's stiffness. */
  private join(
    physics: Physics,
    params: StructureParams,
    f: {
      a: number;
      b: number;
      point: Vec3;
      normal: Vec3;
      u: Vec3;
      v: Vec3;
      sizeU: number;
      sizeV: number;
      material: StructuralMaterial;
      section?: StructuralSection;
    },
    strength: number,
  ): Interface {
    const bodyA = f.a < 0 ? this.groundBody! : this.elementBodies[f.a]!,
      bodyB = this.elementBodies[f.b]!,
      section = sectionOf(f),
      area = section.area,
      ea = f.a < 0 ? undefined : params.elements[f.a]!,
      eb = params.elements[f.b]!,
      // The spring length: centre to centre along the normal (the ground: the element's own half height).
      length = ea
        ? Math.abs(dot(sub(eb.position, ea.position), f.normal))
        : 2 * Math.abs(dot(sub(eb.position, f.point), f.normal)),
      m = f.material,
      k = (m.youngs * area) / Math.max(length, 1e-6),
      massOf = (e: StructuralElement | undefined, body: PhysicsBody) =>
        !e || e.fixed ? Number.POSITIVE_INFINITY : body.mass,
      // The box's least moment of inertia about an axis the face bends it on, m (b^2 + c^2) / 3 of its half extents for each
      // box axis lying in the face (the axis along the normal is its twist): the face's bending spring turns it about
      // those, so the quicker of them bounds it. (A mean over the axes, 2 m |h|^2 / 9, is the same for a cube but
      // overstates a plate's bending inertia threefold, and its springs then ring past the soft step and grow.)
      inertiaOf = (e: StructuralElement | undefined, mass: number) => {
        if (!e || e.fixed) return Number.POSITIVE_INFINITY;
        const [x, y, z] = e.halfExtents.map((h) => h * h) as [number, number, number],
          n = e.rotation ? rotate(conjugate(e.rotation), f.normal) : f.normal,
          about = [y + z, x + z, x + y];
        let least = Number.POSITIVE_INFINITY;
        for (let i = 0; i < 3; i++) if (Math.abs(n[i]!) < 0.5) least = Math.min(least, about[i]!);
        return (mass * (least === Number.POSITIVE_INFINITY ? Math.min(...about) : least)) / 3;
      },
      ma = massOf(ea, bodyA),
      mb = massOf(eb, bodyB),
      inverseMass = 1 / ma + 1 / mb,
      // The face's bending stiffness: a rectangle's mean E (I_u + I_v) / 2 L (E (a b^3 + b a^3) / 24 L); a section's E I / L
      // about the axis its hinge turns on (that of its smaller plastic modulus), as a plate or a stiffener bends.
      bend =
        (m.youngs * (f.section ? section.hinge : (section.inertia[0] + section.inertia[1]) / 2)) /
        Math.max(length, 1e-6),
      inverseInertia = 1 / inertiaOf(ea, ma) + 1 / inertiaOf(eb, mb),
      // The springs' own frequencies, held to a quarter of the rigid world's substep rate: stiffer than that the soft step
      // cannot follow them, and a face that rings would read loads it does not carry (the soft-step bound of Catto 2011).
      // A joint held there is stiffer per mass than the material; the stresses are its loads over its face all the same.
      limit = 0.25 / this.substepLength,
      hertz = Math.min(limit, Math.sqrt(k * inverseMass) / (2 * Math.PI)),
      angular = Math.min(limit, Math.sqrt(bend * inverseInertia) / (2 * Math.PI)),
      // Damped critically for the step: the material's own few percent are below what the substeps resolve at that rate.
      damping = Math.max(1, m.damping ?? 0.05);
    const local = (body: PhysicsBody, point: Vec3) => rotate(conjugate(body.rotation), sub(point, body.position));
    let joint: PhysicsJoint,
      turning = 0,
      // The share of the face's bending stiffness the joint keeps under the soft step's bound.
      omega = angular * 2 * Math.PI,
      share = (omega * omega) / Math.max(bend * inverseInertia, 1e-300);
    let slip: Interface['slip'];
    if (m.yield !== undefined && m.slip !== undefined) {
      // A fastener that slips: every axis of the face (its frame on the face, held at the turn the two were built with) a
      // spring capped at the fastener's strength along it, so past its strength it slides, pulls or turns at that strength
      // and goes on holding it, until it has slipped `slip` (checked each step).
      const toA = conjugate(bodyA.rotation),
        face = basisQuat(rotate(toA, f.normal), rotate(toA, f.u)),
        frameB = multiplyQuat(multiplyQuat(conjugate(bodyB.rotation), bodyA.rotation), face),
        omega = 2 * Math.PI * limit,
        effective = 1 / Math.max(inverseInertia, 1e-30),
        reduced = 1 / Math.max(inverseMass, 1e-30),
        // The fastener's own slip modulus where it has one (K_ser), else its section's steel.
        modulus = m.slipModulus,
        turn = Math.min(
          modulus ? (modulus * (section.inertia[0] + section.inertia[1])) / 2 : bend,
          omega * omega * effective,
        ),
        pull = Math.min(modulus ? modulus * area : k, omega * omega * reduced),
        spring = (stiffness: number, mass: number, cap: number) => ({
          model: 'force' as const,
          targetPosition: 0,
          stiffness,
          damping: 2 * damping * Math.sqrt(stiffness * mass),
          maxForce: cap * strength,
        }),
        plastic = m.yield * section.plastic,
        anchorA = local(bodyA, f.point),
        anchorB = local(bodyB, f.point);
      turning = turn;
      share = turn / bend;
      slip = { capacity: m.slip, anchorA, anchorB };
      joint = physics.addJoint(bodyA, bodyB, {
        type: 'generic',
        anchorA,
        anchorB,
        frameA: face,
        frameB,
        motors: {
          linX: spring(pull, reduced, m.tensile * area),
          linY: spring(pull, reduced, m.cohesion * section.shearArea),
          linZ: spring(pull, reduced, m.cohesion * section.shearArea),
          angX: spring(turn, effective, m.cohesion * section.torsion),
          angY: spring(turn, effective, plastic),
          angZ: spring(turn, effective, plastic),
        },
      });
    } else if (m.yield !== undefined) {
      // A ductile member: a ball joint holding the faces together, and a spring of the face's bending stiffness toward the
      // turn it was built with, capped at the plastic moment f_y Z (Z = a b^2 / 4 of the solid rectangle about its weaker
      // axis, or the section's smaller plastic modulus): elastic, then perfectly plastic, a plastic hinge (Neal 1977).
      joint = physics.addJoint(bodyA, bodyB, {
        type: 'spherical',
        anchorA: local(bodyA, f.point),
        anchorB: local(bodyB, f.point),
        softness: { hertz, damping },
      });
      const plastic = m.yield * strength * section.plastic,
        effective = 1 / Math.max(inverseInertia, 1e-30),
        relative = this.relativeQuat(bodyA, bodyB),
        // The same bound as the springs': no stiffer than the soft step follows at a quarter of the substep rate.
        omega = 2 * Math.PI * limit,
        stiffness = Math.min(bend, omega * omega * effective);
      turning = stiffness;
      share = stiffness / bend;
      joint.setRotationMotor(relative, {
        model: 'force',
        stiffness,
        damping: 2 * damping * Math.sqrt(stiffness * effective),
        maxForce: plastic,
      });
    } else {
      // Held at the turn the two were built with: B's turn in A's frame, where they are turned to each other (a rafter on
      // its wall plate). Without it the joint held them to one turn and wrenched them round to it.
      // Its frame lies on the face (x along its normal, y along u, z across), held at the turn the two were built with, so
      // its six rows are the face's normal force, its two shears, its twist and its two bending moments, and their least and
      // greatest over a step's substeps (`stepPeaks`) are the face's own. (Without the turn it held a rafter on its wall
      // plate to one turn and wrenched them round to it.)
      const toA = conjugate(bodyA.rotation),
        face = basisQuat(rotate(toA, f.normal), rotate(toA, f.u)),
        frameB = multiplyQuat(multiplyQuat(conjugate(bodyB.rotation), bodyA.rotation), face);
      joint = physics.addJoint(bodyA, bodyB, {
        type: 'fixed',
        anchorA: local(bodyA, f.point),
        anchorB: local(bodyB, f.point),
        frameA: face,
        frameB,
        softness: { hertz, damping, angular: { hertz: angular, damping } },
      });
    }
    const qa = conjugate(bodyA.rotation);
    const scaled: StructuralMaterial =
      strength === 1
        ? m
        : {
            ...m,
            tensile: m.tensile * strength,
            ...(m.bending ? { bending: m.bending * strength } : {}),
            cohesion: m.cohesion * strength,
            compressive: m.compressive * strength,
            ...(m.yield ? { yield: m.yield * strength } : {}),
          };
    return {
      a: f.a,
      b: f.b,
      joint,
      normal: f.normal,
      u: f.u,
      v: f.v,
      sizeU: f.sizeU,
      sizeV: f.sizeV,
      area,
      material: scaled,
      turning,
      share: Math.min(1, share),
      elastic: section.elastic,
      plastic: section.plastic,
      shearArea: section.shearArea,
      torsion: section.torsion,
      sectioned: f.section !== undefined,
      local: { normal: rotate(qa, f.normal), u: rotate(qa, f.u), v: rotate(qa, f.v) },
      ...(slip ? { slip } : {}),
    };
  }

  /** The parts of the elements' faces no interface covers: one row each, for the blast. */
  private exposed(
    params: StructureParams,
    faces: { a: number; b: number; point: Vec3; normal: Vec3; sizeU: number; sizeV: number }[],
  ): void {
    // Each face's covered area and the area moment of its covered parts (the interfaces on it, which do not overlap), so its
    // open part's area and centroid are the whole face's less theirs.
    const covered = new Map<string, { area: number; moment: Vec3 }>();
    const faceKey = (element: number, normal: readonly number[]) =>
      `${element}:${Math.round(normal[0]!)},${Math.round(normal[1]!)},${Math.round(normal[2]!)}`;
    const cover = (key: string, area: number, point: Vec3) => {
      const c = covered.get(key) ?? { area: 0, moment: [0, 0, 0] as Vec3 };
      covered.set(key, { area: c.area + area, moment: add(c.moment, scale(point, area)) });
    };
    for (const f of faces) {
      const area = f.sizeU * f.sizeV;
      if (f.a >= 0)
        cover(faceKey(f.a, rotate(conjugate(params.elements[f.a]!.rotation ?? IDENTITY), f.normal)), area, f.point);
      const qb = conjugate(params.elements[f.b]!.rotation ?? IDENTITY);
      cover(faceKey(f.b, rotate(qb, scale(f.normal, -1))), area, f.point);
    }
    // Each element's box in the world (a turned one by its bounding cube), for the line of sight out of a face.
    const boxes = params.elements.map((e) => {
      const h =
        e.rotation && (e.rotation[0] !== 0 || e.rotation[1] !== 0 || e.rotation[2] !== 0)
          ? [hypot(...e.halfExtents), hypot(...e.halfExtents), hypot(...e.halfExtents)]
          : e.halfExtents;
      return [
        e.position[0] - h[0]!,
        e.position[1] - h[1]!,
        e.position[2] - h[2]!,
        e.position[0] + h[0]!,
        e.position[1] + h[1]!,
        e.position[2] + h[2]!,
      ];
    });
    // A face is the envelope's only if the open air outside it reaches it: a ray from its centre along its normal meets
    // no other element, and it does not look down at the ground. An inner face (a wall's inside, a ceiling, a joist's
    // underside) is inside the building, where the blast does not load it (no leak of pressure through openings).
    const outside = (i: number, centre: Vec3, normal: Vec3): boolean => {
      if (params.ground !== undefined && normal[1] < -0.5) return false;
      for (let j = 0; j < boxes.length; j++) {
        if (j === i) continue;
        const b = boxes[j]!;
        let near = 1e-4,
          far = Infinity;
        for (let k = 0; k < 3 && near <= far; k++) {
          const o = centre[k]!,
            d = normal[k]!;
          if (d === 0) {
            // A ray along a box's face or edge meets it: one along the joint between two touching units meets both.
            if (o < b[k]! || o > b[k + 3]!) far = -1;
          } else {
            const t0 = (b[k]! - o) / d,
              t1 = (b[k + 3]! - o) / d;
            near = Math.max(near, Math.min(t0, t1));
            far = Math.min(far, Math.max(t0, t1));
          }
        }
        if (near <= far) return false;
      }
      return true;
    };
    // The room's inner faces: those the open air does not reach whose centre looks into the room's box.
    const room = params.enclosure?.interior,
      inRoom = (p: Vec3) => !!room && [0, 1, 2].every((k) => p[k]! > room.min[k]! && p[k]! < room.max[k]!);
    this.faceRows = [];
    params.elements.forEach((e, i) => {
      const q = e.rotation ?? IDENTITY;
      for (let k = 0; k < 3; k++)
        for (const s of [-1, 1]) {
          const normal = [0, 0, 0] as [number, number, number];
          normal[k] = s;
          const i1 = (k + 1) % 3,
            i2 = (k + 2) % 3,
            whole = 4 * e.halfExtents[i1]! * e.halfExtents[i2]!,
            hidden = covered.get(faceKey(i, normal)),
            open = whole - (hidden?.area ?? 0);
          if (!(open > 1e-6 * whole)) continue;
          // The open part's centroid: where the air loads it, and where its line of sight and room are judged from.
          const middle = add(e.position, rotate(q, scale(normal, e.halfExtents[k]!))),
            centre = hidden ? scale(sub(scale(middle, whole), hidden.moment), 1 / open) : middle,
            local = rotate(conjugate(q), sub(centre, e.position)),
            world = rotate(q, normal);
          if (outside(i, centre, world)) this.faceRows.push({ element: i, local, normal, area: open, inside: false });
          else if (room && inRoom(add(centre, scale(world, 0.01))))
            this.faceRows.push({ element: i, local, normal, area: open, inside: true });
        }
    });
    // An element with no face on the envelope (a joist, a floorboard, an inner course) still has a row, of no area: it says
    // the element is the structure's, shielded, so a blast loads it through no face and not as a bare box either.
    const faced = new Set(this.faceRows.map((r) => r.element));
    params.elements.forEach((_, i) => {
      if (!faced.has(i))
        this.faceRows.push({ element: i, local: [0, 0, 0], normal: [0, 1, 0], area: 0, inside: false });
    });
  }

  /** The undamaged building's envelope: its height and its extents across and along the way the blast comes from. */
  private measureEnvelope(params: StructureParams): void {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (const e of params.elements) {
      // A turned element by its bounding sphere, an upright one by its box.
      const h: Vec3 = e.rotation
        ? [hypot(...e.halfExtents), hypot(...e.halfExtents), hypot(...e.halfExtents)]
        : [e.halfExtents[0], e.halfExtents[1], e.halfExtents[2]];
      minX = Math.min(minX, e.position[0] - h[0]);
      maxX = Math.max(maxX, e.position[0] + h[0]);
      minY = Math.min(minY, e.position[1] - h[1]);
      maxY = Math.max(maxY, e.position[1] + h[1]);
      minZ = Math.min(minZ, e.position[2] - h[2]);
      maxZ = Math.max(maxZ, e.position[2] + h[2]);
    }
    const ex = maxX - minX,
      ez = maxZ - minZ;
    let dx = 0,
      dz = 1;
    if (params.blastFrom) {
      const rx = params.blastFrom[0] - (minX + maxX) / 2,
        rz = params.blastFrom[1] - (minZ + maxZ) / 2,
        r = hypot(rx, rz);
      if (r > 0) {
        dx = rx / r;
        dz = rz / r;
      }
    }
    // The box's extent along the way (|d . x| ex + |d . z| ez) and across it.
    this.envelope = [
      params.envelope ?? 0,
      maxY - minY,
      Math.abs(dz) * ex + Math.abs(dx) * ez,
      Math.abs(dx) * ex + Math.abs(dz) * ez,
    ];
  }

  /**
   * Writes the face rows (FIRE-04's faces layout 2): each face's centre and outward normal in its element's own frame, so a
   * blast places it from the element's pose as it reads it, and the moment of its push is about that same pose. A row facing
   * into the room carries -1 - the envelope id and no envelope sizes. The rows do not change as the elements move.
   */
  private publishFaces(): void {
    if (!this.host || !this.facesRegion) return;
    const out = new Float64Array(
        this.host.memory.buffer,
        this.facesRegion.byteOffset,
        this.faceRows.length * STRUCTURE_FACE_WORDS,
      ),
      [id, height, width, depth] = this.envelope;
    this.faceRows.forEach((row, k) => {
      out.set(
        [
          this.elementBodies[row.element]!.row,
          ...row.local,
          ...row.normal,
          row.area,
          row.inside ? -1 - id : id,
          row.inside ? 0 : height,
          row.inside ? 0 : width,
          row.inside ? 0 : depth,
        ],
        k * STRUCTURE_FACE_WORDS,
      );
    });
  }

  /** Writes the room's row and its vents' open areas: a pane's 0 until it breaks, a breach's 0 until its element goes. */
  private publishVents(): void {
    if (!this.host || !this.envelopesRegion || !this.ventsRegion) return;
    const env = new Float64Array(this.host.memory.buffer, this.envelopesRegion.byteOffset, STRUCTURE_ENVELOPE_WORDS),
      rows = new Float64Array(
        this.host.memory.buffer,
        this.ventsRegion.byteOffset,
        Math.max(1, this.ventList.length) * STRUCTURE_VENT_WORDS,
      ),
      id = this.envelope[0],
      w = this.words();
    this.ventList.forEach((v, k) => {
      const open = v.breach >= 0 ? this.breached(v.breach, w) : v.pane < 0 || this.paneBroken(v.pane, w);
      rows.set(
        [id, v.body >= 0 ? this.elementBodies[v.body]!.row : -1, ...v.local, ...v.normal, open ? v.area : 0],
        k * STRUCTURE_VENT_WORDS,
      );
    });
    const room = this.params?.enclosure;
    env.set([
      id,
      room?.volume ?? 0,
      this.ventList.length,
      -1,
      ...(room?.interior.min ?? [0, 0, 0]),
      ...(room?.interior.max ?? [0, 0, 0]),
    ]);
  }

  /** True once an element of the envelope leaves a hole: nothing holds it any more, or it has moved its own size from its place. */
  private breached(i: number, w: Float64Array): boolean {
    const e = this.params!.elements[i]!,
      moved = hypot(...sub(this.elementBodies[i]!.position, e.position));
    if (moved > Math.max(...e.halfExtents)) return true;
    const faces = this.elementFaces[i]!;
    return faces.length > 0 && faces.every((k) => w[k * IWORDS] !== INTACT && w[k * IWORDS] !== HINGE);
  }

  /** True once a pane has let go of its frame: every face it has is failed. */
  private paneBroken(pane: number, w: Float64Array): boolean {
    const faces = this.elementFaces[pane]!;
    return faces.length > 0 && faces.every((k) => w[k * IWORDS] !== INTACT);
  }

  /** The room's row as published (a copy): {@link STRUCTURE_ENVELOPE_WORDS} words, its volume 0 without an `enclosure`. */
  room(): Float64Array {
    if (!this.host || !this.envelopesRegion)
      throw invalidStructure('Add the structure to a PhysicsWorld before reading it.');
    return new Float64Array(this.host.memory.buffer, this.envelopesRegion.byteOffset, STRUCTURE_ENVELOPE_WORDS).slice();
  }

  /** The room's vents as published (a copy): {@link STRUCTURE_VENT_WORDS} words a vent. */
  ventRows(): Float64Array {
    if (!this.host || !this.ventsRegion)
      throw invalidStructure('Add the structure to a PhysicsWorld before reading it.');
    return new Float64Array(
      this.host.memory.buffer,
      this.ventsRegion.byteOffset,
      this.ventList.length * STRUCTURE_VENT_WORDS,
    ).slice();
  }

  private ticks(): Float64Array {
    if (!this.host || !this.clock) throw invalidStructure('Add the structure to a PhysicsWorld before reading it.');
    return new Float64Array(this.host.memory.buffer, this.clock.byteOffset, 2);
  }

  private words(): Float64Array {
    if (!this.host || !this.state) throw invalidStructure('Add the structure to a PhysicsWorld before reading it.');
    return new Float64Array(this.host.memory.buffer, this.state.byteOffset, this.items.length * IWORDS);
  }

  /**
   * The mud's push on the walls standing in it, this step: on each envelope face that looks sideways and stands below the
   * flow's surface, the stagnation pressure of the flow's speed into the face (Ãƒâ€šÃ‚Â½ ÃƒÂÃ‚Â C uÃƒâ€šÃ‚Â², the face toward the flow only) and
   * the flow's own weight above the submerged part's middle (ÃƒÂÃ‚Â g d), over the submerged area. Its impulse goes to the
   * element at the submerged part's middle; the reaction goes to the flow's cell, so momentum passes from one to the other.
   */
  private loadByFlow(context: StepContext, dt: number): void {
    const flow = this.params!.flow!,
      port = context.inputs.get(this.flow!.field.name)?.region,
      out = new Float64Array(this.host!.memory.buffer, this.flowOut!.byteOffset, this.flowOut!.byteLength / F64),
      ledger = new Float64Array(this.host!.memory.buffer, this.flowLedger!.byteOffset, 6);
    out.fill(0);
    ledger[3] = ledger[4] = ledger[5] = 0;
    if (!port) return;
    const { grid, density } = flow,
      drag = flow.drag ?? 1,
      words = new Float64Array((port.memory ?? this.host!.memory).buffer, port.byteOffset, port.byteLength / F64),
      dx = grid.width / grid.columns,
      dz = grid.depth / grid.rows,
      x0 = grid.centre[0] - grid.width / 2,
      z0 = grid.centre[1] - grid.depth / 2,
      g = 9.80665,
      elements = this.params!.elements;
    if (words.length < 4 * grid.columns * grid.rows)
      throw invalidStructure(
        `The flow ${this.flow!.field.name} is smaller than the grid given; give the granular flow's own grid.`,
      );
    for (const row of this.faceRows) {
      const body = this.elementBodies[row.element]!,
        q = body.rotation,
        n = rotate(q, row.normal);
      if (Math.abs(n[1]) >= 0.5) continue;
      const c = add(body.position, rotate(q, row.local)),
        i = Math.floor((c[0] - x0) / dx),
        j = Math.floor((c[2] - z0) / dz);
      if (i < 0 || j < 0 || i >= grid.columns || j >= grid.rows) continue;
      const at = 4 * (i + j * grid.columns),
        depth = words[at]!;
      if (!(depth > 1e-4)) continue;
      const surface = depth + words[at + 3]!,
        height = 2 * elements[row.element]!.halfExtents[1]!,
        bottom = c[1] - height / 2,
        wet = Math.min(1, Math.max(0, (surface - bottom) / height));
      if (wet === 0) continue;
      const ux = words[at + 1]! / depth,
        uz = words[at + 2]! / depth,
        into = -(ux * n[0] + uz * n[2]),
        middle = bottom + (wet * height) / 2,
        pressure = (into > 0 ? 0.5 * density * drag * into * into : 0) + density * g * Math.max(0, surface - middle),
        j1 = pressure * row.area * wet * dt,
        jx = -n[0] * j1,
        jz = -n[2] * j1;
      if (!(j1 > 0)) continue;
      body.applyImpulseAtPoint([jx, 0, jz], [c[0], middle, c[2]]);
      out[2 * (i + j * grid.columns)] = out[2 * (i + j * grid.columns)]! - jx;
      out[2 * (i + j * grid.columns) + 1] = out[2 * (i + j * grid.columns) + 1]! - jz;
      ledger[0] = ledger[0]! + jx;
      ledger[2] = ledger[2]! + jz;
      ledger[3] = ledger[3]! + jx;
      ledger[5] = ledger[5]! + jz;
    }
  }

  /**
   * The flow's impulse on the elements, N s: `total` so far and `last` in the step just taken (its reaction reaches the flow
   * at the flow's next step), X, Y, Z. Zero without a flow.
   */
  get flowImpulse(): { readonly total: Vec3; readonly last: Vec3 } {
    if (!this.flowLedger) return { total: [0, 0, 0], last: [0, 0, 0] };
    const l = new Float64Array(this.host!.memory.buffer, this.flowLedger.byteOffset, 6);
    return { total: [l[0]!, l[1]!, l[2]!], last: [l[3]!, l[4]!, l[5]!] };
  }

  step(context: StepContext, dt: number): void {
    if (this.flow) this.loadByFlow(context, dt);
    const clock = this.ticks();
    clock[0] = clock[0]! + 1;
    clock[1] = clock[1]! + dt;
    const w = this.words(),
      checking = clock[1]! > (this.params!.settle ?? 1);
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i]!,
        at = i * IWORDS,
        code = w[at]!;
      if (code === CRACKED || code === SLID || code === CRUSHED || code === BROKEN) continue;
      if (it.joint.broken) continue;
      const bodyA = it.a < 0 ? this.groundBody! : this.elementBodies[it.a]!,
        q = bodyA.rotation,
        n = rotate(q, it.local.normal),
        u = rotate(q, it.local.u),
        v = rotate(q, it.local.v),
        force = it.joint.stepForce,
        torque = it.joint.stepTorque,
        // The joint's force on b: along n pushes b off a (compression across the face).
        compression = dot(force, n) / it.area,
        shearForce = sub(force, scale(n, dot(force, n))),
        shear = Math.sqrt(dot(shearForce, shearForce)) / it.shearArea,
        torsion = Math.abs(dot(torque, n)) / it.torsion,
        // Bending about u varies the stress along v: the rectangle's modulus sizeU sizeV^2 / 6; about v, sizeV sizeU^2 / 6.
        bending = Math.abs(dot(torque, u)) / it.elastic[0] + Math.abs(dot(torque, v)) / it.elastic[1],
        edge = compression - bending,
        m = it.material;
      w[at + 1] = compression;
      w[at + 2] = shear + torsion;
      w[at + 3] = edge;
      w[at + 9] = hypot(dot(torque, u), dot(torque, v));
      // A pane's edges hold until its pressure breaks it (below): a 4 mm section's own bending stress says nothing of that.
      if (!checking || it.material.glazing) continue;
      if (m.yield !== undefined) {
        // A plastic hinge: yielding once its moment reaches the cap (the motor's), broken once it has turned its capacity.
        const plastic = m.yield * it.plastic,
          tu = dot(torque, u),
          tv = dot(torque, v),
          moment = Math.sqrt(tu * tu + tv * tv);
        if (code === INTACT && moment >= 0.999 * plastic) w[at] = HINGE;
        // The hinge's plastic rotation: its turn less the elastic turn its moment holds.
        const plasticTurn = Math.max(0, this.hingeTurn(it, at, w) - moment / it.turning);
        if (w[at] === HINGE && plasticTurn > (m.rotationCapacity ?? 0.1)) this.fail(i, BROKEN, 'broken');
        else if (it.slip) {
          // A slipping fastener holds its strength (its joint's caps) and parts once slipped or pulled out its capacity.
          const bodyB = this.elementBodies[it.b]!,
            gap = sub(
              add(bodyB.position, rotate(bodyB.rotation, it.slip.anchorB)),
              add(bodyA.position, rotate(bodyA.rotation, it.slip.anchorA)),
            ),
            opening = dot(gap, n),
            across = Math.sqrt(Math.max(0, dot(gap, gap) - opening * opening));
          if (opening > it.slip.capacity) this.fail(i, CRACKED, 'cracked');
          else if (across > it.slip.capacity) this.fail(i, SLID, 'slid');
        } else if (-compression > m.tensile) this.fail(i, CRACKED, 'cracked');
        // A section (a bolt, a stiffener's web) shears through once its shear passes the steel's shear strength.
        else if (it.sectioned && shear + torsion > m.cohesion) this.fail(i, SLID, 'slid');
        continue;
      }
      // A brittle face is judged on its joint's least and greatest loads over the step, each a mean over a quarter of it, in
      // the face's own axes: its most tensile and most compressive normal stress, and its greatest shear, twist and bending,
      // each its worst in the step (a load ringing slower than about 60 Hz reads at its peak, where the step's mean halves
      // a ring of the step's own length, and a joint's dashpot spike as a blow strikes is spread over its quarter).
      const peaks = it.joint.stepPeaks,
        worst = (k: number) => Math.max(Math.abs(peaks.low[k]!), Math.abs(peaks.high[k]!)),
        pulled = peaks.low[0]! / it.area,
        pressed = peaks.high[0]! / it.area,
        sheared = hypot(worst(1), worst(2)) / it.shearArea + worst(3) / it.torsion,
        bent = worst(4) / it.elastic[0] + worst(5) / it.elastic[1];
      if (m.bending !== undefined) {
        // A member that bends (timber): tension with bending (EN 1995-1-1 6.2.3) cracks it; compression with bending
        // (6.2.4, (sigma_c / f_c)^2 + sigma_m / f_m) breaks it, cracked where the bending's share is the larger, crushed
        // where the push's is. Its edges alone say nothing: its pressed side yields, so it holds f_m, past f_t and f_c.
        const tension = pulled < 0 ? -pulled / m.tensile : 0,
          compression = Math.max(0, pressed) / m.compressive,
          push = compression * compression,
          bending = bent / m.bending,
          cracks = tension > 0 || bending >= push;
        if (Math.max(tension, push) + bending >= 1)
          this.fail(i, cracks ? CRACKED : CRUSHED, cracks ? 'cracked' : 'crushed');
        else if (sheared > m.cohesion + m.friction * Math.max(0, pulled)) this.fail(i, SLID, 'slid');
        continue;
      }
      if (bent - pulled > m.tensile) this.fail(i, CRACKED, 'cracked');
      else if (sheared > m.cohesion + m.friction * Math.max(0, pulled)) this.fail(i, SLID, 'slid');
      else if (pressed + bent > m.compressive) this.fail(i, CRUSHED, 'crushed');
    }
    // A pane breaks when the push its frame holds it against, along the vent's normal, passes its breaking pressure over its
    // area; it lets go of its frame and its vent opens.
    for (const v of this.ventList) {
      const pane = v.pane,
        breaks = pane >= 0 ? this.params!.elements[pane]!.material.glazing?.breaks : undefined;
      if (breaks === undefined || !checking || this.paneBroken(pane, w)) continue;
      const q = this.elementBodies[v.body]?.rotation ?? IDENTITY,
        normal = rotate(q, v.normal);
      let push = 0;
      for (const k of this.elementFaces[pane]!) {
        const it = this.items[k]!;
        if (w[k * IWORDS] !== INTACT || it.joint.broken) continue;
        push += (it.b === pane ? 1 : -1) * dot(it.joint.stepForce, normal);
      }
      if (!(Math.abs(push) > breaks * v.area)) continue;
      for (const k of this.elementFaces[pane]!) if (w[k * IWORDS] === INTACT) this.fail(k, CRACKED, 'cracked');
    }
    this.publishVents();
  }

  /** How far a ductile interface has turned from how it was built, rad. */
  private hingeTurn(it: Interface, at: number, w: Float64Array): number {
    const bodyA = it.a < 0 ? this.groundBody! : this.elementBodies[it.a]!,
      rel = this.relative(bodyA, this.elementBodies[it.b]!),
      d = [rel[0] - w[at + 5]!, rel[1] - w[at + 6]!, rel[2] - w[at + 7]!];
    const turned = Math.sqrt(d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!);
    w[at + 4] = turned;
    return turned;
  }

  /** The rotation of b in a's frame, a unit quaternion. */
  private relativeQuat(a: PhysicsBody, b: PhysicsBody): Quat {
    const [x1, y1, z1, w1] = conjugate(a.rotation),
      [x2, y2, z2, w2] = b.rotation;
    const x = w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
      y = w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
      z = w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
      w = w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
      n = Math.sqrt(x * x + y * y + z * z + w * w);
    return [x / n, y / n, z / n, w / n];
  }

  /** The turn of b relative to a as a rotation vector (small-angle: twice the relative quaternion's vector part). */
  private relative(a: PhysicsBody, b: PhysicsBody): Vec3 {
    const qa = conjugate(a.rotation),
      qb = b.rotation,
      [x1, y1, z1, w1] = qa,
      [x2, y2, z2, w2] = qb as [number, number, number, number],
      x = w1! * x2 + x1! * w2 + y1! * z2 - z1! * y2,
      y = w1! * y2 - x1! * z2 + y1! * w2 + z1! * x2,
      z = w1! * z2 + x1! * y2 - y1! * x2 + z1! * w2,
      s = w1! * w2 - x1! * x2 - y1! * y2 - z1! * z2 >= 0 ? 2 : -2;
    return [s * x, s * y, s * z];
  }

  private fail(i: number, code: number, mode: StructuralFailure['mode']): void {
    const w = this.words();
    w[i * IWORDS] = code;
    const step = this.ticks()[0]!;
    w[i * IWORDS + 8] = step;
    this.items[i]!.joint.setBreakLimits(SNAP, SNAP);
    const failure = { index: i, mode, step };
    for (const listener of [...this.listeners]) listener(failure);
  }

  /** Calls `listener` with each interface that fails. Returns a function that stops it. */
  onFailure(listener: (failure: StructuralFailure) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The exposed faces where the elements stand now, in world axes: {@link STRUCTURE_FACE_WORDS} words a face, as published
   * but with each centre and normal placed by its body's pose (the field holds them in the bodies' frames).
   */
  faces(): Float64Array {
    if (!this.host || !this.facesRegion)
      throw invalidStructure('Add the structure to a PhysicsWorld before reading it.');
    const out = new Float64Array(
      this.host.memory.buffer,
      this.facesRegion.byteOffset,
      this.faceRows.length * STRUCTURE_FACE_WORDS,
    ).slice();
    this.faceRows.forEach((row, k) => {
      const body = this.elementBodies[row.element]!,
        q = body.rotation,
        centre = add(body.position, rotate(q, row.local)),
        normal = rotate(q, row.normal),
        o = k * STRUCTURE_FACE_WORDS;
      out.set([...centre, ...normal], o + 1);
    });
    return out;
  }

  /** The elements' rigid bodies, in the order of the params' elements. */
  get bodies(): readonly PhysicsBody[] {
    return this.elementBodies;
  }

  /** Every interface as it stands. */
  get interfaces(): readonly StructuralInterface[] {
    const w = this.words();
    return this.items.map((it, i) => ({
      a: it.a,
      b: it.b,
      area: it.area,
      state: STATES[w[i * IWORDS]!]!,
      normal: w[i * IWORDS + 1]!,
      shear: w[i * IWORDS + 2]!,
      edge: w[i * IWORDS + 3]!,
      moment: w[i * IWORDS + 9]!,
      plasticMoment: it.material.yield === undefined ? 0 : it.material.yield * it.plastic,
      stiffness: it.share,
    }));
  }

  /** The share of the interfaces that have failed. */
  get damage(): number {
    const w = this.words();
    let failed = 0;
    for (let i = 0; i < this.items.length; i++) if (w[i * IWORDS] !== INTACT && w[i * IWORDS] !== HINGE) failed++;
    return this.items.length ? failed / this.items.length : 0;
  }

  /** Deterministic work counts: steps, interfaces checked a step, exposed faces published, failures so far. */
  get work(): {
    readonly steps: number;
    readonly interfaces: number;
    readonly faces: number;
    readonly failures: number;
  } {
    const w = this.words();
    let failures = 0;
    for (let i = 0; i < this.items.length; i++) if (w[i * IWORDS] !== INTACT) failures++;
    return { steps: this.ticks()[0]!, interfaces: this.items.length, faces: this.faceRows.length, failures };
  }

  exportPorts(tick: number): readonly Port[] {
    if (!this.facesRegion || !this.envelopesRegion || !this.ventsRegion)
      throw invalidStructure('Add the structure to a PhysicsWorld before exporting it.');
    return [
      { field: this.facesField.name, region: this.facesRegion, tick, cell: [0, 0, 0] },
      { field: this.envelopesField.name, region: this.envelopesRegion, tick, cell: [0, 0, 0] },
      { field: this.ventsField.name, region: this.ventsRegion, tick, cell: [0, 0, 0] },
      ...(this.flow && this.flowOut
        ? [{ field: this.flow.obstacles.name, region: this.flowOut, tick, cell: [0, 0, 0] as [number, number, number] }]
        : []),
    ];
  }

  importPorts(): void {}

  stateRegions(): readonly Region[] {
    if (!(this.state && this.facesRegion && this.clock)) return [];
    return [
      this.state,
      this.facesRegion,
      this.clock,
      ...(this.envelopesRegion && this.ventsRegion ? [this.envelopesRegion, this.ventsRegion] : []),
      ...(this.flowOut && this.flowLedger ? [this.flowOut, this.flowLedger] : []),
    ];
  }

  extraState(): readonly Region[] {
    return [];
  }
}
