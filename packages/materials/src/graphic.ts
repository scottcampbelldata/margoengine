// @margoengine/materials/graphic: meshes of explainer graphics (diagrams, charts, map models, cards, labels) that are
// drawn, lit and shadowed like any materials mesh but are not part of the physical world. Each is registered as a
// visual-only mesh with role `graphic` (docs/architecture/film-contact-coverage.md, section 4): the per-frame contact
// check skips it, and it can neither receive a contact nor anchor one, so a physical object placed on a graphic still
// fails the check for want of a physical receiver.
import type { EngineKernel } from '@margoengine/core';
import { setVisualMesh } from '../../shared/visual-mesh.js';
import { createMesh, type Material, type MaterialMesh, type MeshGeometry } from './built-material.js';

/**
 * `createMesh` for a mesh of an explainer graphic: the same mesh, marked as drawn with no physical surface.
 * @example
 * import { Material } from '@margoengine/materials';
 * import { createGraphicMesh } from '@margoengine/materials/graphic';
 * const bar = createGraphicMesh(engine, { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }, new Material({ color: '#c33' }));
 */
export function createGraphicMesh<M extends Material | readonly Material[]>(
  engine: EngineKernel,
  geometry: MeshGeometry,
  material: M,
  options?: { renderOrder?: number },
): MaterialMesh<M> {
  const mesh = createMesh(engine, geometry, material, options);
  for (const node of [mesh.root, ...mesh.nodes]) setVisualMesh(node, '@margoengine/materials/graphic', 'graphic');
  return mesh;
}
