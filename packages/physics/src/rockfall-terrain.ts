import type { Mesh } from '@margoengine/core';
import { MargoError } from '@margoengine/math/errors';
import type { BedGrid } from '@margoengine/math/fields';
import type { BodyOptions, PhysicsBody } from './body.js';
import type { Physics } from './physics.js';
import type { ColliderSettings } from './shapes.js';

type ContactSettings = Pick<ColliderSettings, 'friction' | 'restitution' | 'frictionCombine' | 'restitutionCombine'>;

/** A static elevation grid in the physics scene's metre coordinates, with TerrainBed's vertex order. */
export interface RockfallTerrain
  extends Pick<BedGrid, 'rows' | 'columns' | 'width' | 'depth' | 'centre'>,
    ContactSettings {
  /** Heights in metres, rows along Z and columns along X. Use a finite grid with no missing elevations. */
  readonly elevations: ArrayLike<number>;
  /** Scene Y of the elevation datum. Default zero. */
  readonly datumY?: number;
}

/** One rock block. Points are [x, y, z] triples in the block's local frame and in metres. */
export interface TerrainRock
  extends Pick<BodyOptions, 'position' | 'rotation' | 'linearVelocity' | 'angularVelocity'>,
    ContactSettings {
  /** At least four noncoplanar points for the rigid kernel's convex hull. */
  readonly points: ArrayLike<number>;
  /** Density in kg/m³. Default 2,650, representative of granite. */
  readonly density?: number;
  /** Optional positive mass in kg, taking precedence over density. */
  readonly mass?: number;
  /** Optional mesh in the same local frame, with its scale applied to the points. Physics owns its pose. */
  readonly mesh?: Mesh;
}

/** The fixed terrain and the simulated bodies in the order the rocks were supplied. */
export interface TerrainRockfall {
  readonly ground: PhysicsBody;
  readonly rocks: readonly PhysicsBody[];
}

/**
 * Starts convex rocks on a finite terrain tile using Margo's rigid-body CCD and heightfield contacts.
 * Step or attach the supplied Physics world as usual. The grid is captured at setup.
 */
export function addTerrainRockfall(
  physics: Physics,
  terrain: RockfallTerrain,
  blocks: readonly TerrainRock[],
): TerrainRockfall {
  if (blocks.length === 0)
    throw new MargoError(
      'unsupported',
      'Supply at least one rock block. See https://margoengine.com/errors#physics-rockfall',
    );
  for (const { mass, density = 2650 } of blocks) {
    const measure = mass ?? density;
    if (!(Number.isFinite(measure) && measure > 0))
      throw new MargoError(
        'unsupported',
        'Give each rock a finite positive mass or density. See https://margoengine.com/errors#physics-rockfall',
      );
  }

  const {
    rows,
    columns,
    width,
    depth,
    centre,
    elevations,
    datumY = 0,
    friction,
    restitution,
    frictionCombine,
    restitutionCombine,
  } = terrain;
  const ground = physics.addBody(null, {
    type: 'fixed',
    position: [centre[0], datumY, centre[1]],
    colliders: {
      shape: 'heightfield',
      rows,
      columns,
      heights: elevations,
      scale: [width, 1, depth],
      fixInternalEdges: true,
      friction,
      restitution,
      frictionCombine,
      restitutionCombine,
    },
  });
  const rocks: PhysicsBody[] = [];
  try {
    for (const {
      points,
      mesh,
      density = 2650,
      mass,
      position,
      rotation,
      linearVelocity,
      angularVelocity,
      friction,
      restitution,
      frictionCombine,
      restitutionCombine,
    } of blocks) {
      rocks.push(
        physics.addBody(mesh ?? null, {
          position,
          rotation,
          linearVelocity,
          angularVelocity,
          ccd: true,
          ccdEveryStep: true,
          colliders: {
            shape: 'convexHull',
            points,
            density,
            mass,
            friction,
            restitution,
            frictionCombine,
            restitutionCombine,
          },
        }),
      );
    }
  } catch (error) {
    for (const rock of rocks) physics.removeBody(rock);
    physics.removeBody(ground);
    throw error;
  }
  return { ground, rocks };
}
