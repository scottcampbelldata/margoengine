import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitGLB, joinGLB, readAccessor } from '@margoengine/exporters';
import { createHash } from 'node:crypto';
import { GLTFAsset } from '@margoengine/gltf/asset';
import { margoComponents } from '@margoengine/blender/components';
import { jointHulls } from '@margoengine/rigging/hulls';

const hash = (data) => createHash('sha256').update(data).digest('hex');
// Blender landmarks name rendered vertices, so pass all positions, including interior ones.
export function blenderGeometry(parts) {
  return parts.json.meshes.map((mesh) =>
    mesh.primitives.map((primitive) => {
      const { values, count, width } = readAccessor(parts, primitive.attributes.POSITION);
      if (width !== 3 || !count) throw Error('Expected nonempty VEC3 positions');
      const vertices = new Float32Array(count * 20);
      for (let i = 0; i < count; i++) vertices.set(values.subarray(i * 3, i * 3 + 3), i * 20);
      return { vertices };
    }),
  );
}

export function bakeModelBoundaries(bytes) {
  const parts = splitGLB(bytes);
  const doc = parts.json;
  const asset = new GLTFAsset(doc, [], parts.bin);
  const geometry = blenderGeometry(parts);
  let count = 0,
    skinNodes = 0,
    morphNodes = 0;
  for (const node of doc.nodes) {
    if (node.mesh === undefined) continue;
    count++;
    const mesh = doc.meshes[node.mesh];
    const skin = doc.skins?.[node.skin];
    const morph = mesh.primitives.some((p) => p.targets?.length);
    const policy = { surfaceMesh: node.mesh, skin: node.skin, morph, surfaces: [] };
    for (const prim of mesh.primitives) {
      const surface = { material: prim.material, positions: prim.attributes.POSITION, indices: prim.indices };
      if (skin) {
        const a = prim.attributes;
        if (a.JOINTS_1 !== undefined || a.WEIGHTS_1 !== undefined)
          throw Error('Second weight set requires explicit inclusion: ' + node.name);
        const hulls = jointHulls(
          {
            positions: asset.accessor(a.POSITION, 'VEC3'),
            skin: {
              joints: asset.accessor(a.JOINTS_0, 'VEC4'),
              weights: asset.accessor(a.WEIGHTS_0, 'VEC4'),
              influences: 4,
            },
          },
          { inverseBindMatrices: asset.accessor(skin.inverseBindMatrices, 'MAT4'), minWeight: 0.25, maxPoints: 64 },
        );
        surface.jointHulls = hulls.map((h) => ({ node: skin.joints[h.joint], points: Array.from(h.points) }));
      }
      policy.surfaces.push(surface);
    }
    node.extras ??= {};
    node.extras.margo ??= {};
    node.extras.margo.surface = policy;
    if (!Object.hasOwn(node.extras, 'margo:collider'))
      node.extras.margo.properties = { ...node.extras.margo.properties, 'margo:collider': 'mesh' };
    skinNodes += Number(!!skin);
    morphNodes += Number(morph);
  }
  if (!count) throw Error('Model has no physical surfaces');
  const converted = margoComponents({ document: doc, geometry }).document;
  for (const node of converted.nodes)
    if (node.mesh !== undefined && node.extensions?.KHR_physics_rigid_bodies?.collider?.geometry?.mesh !== node.mesh)
      throw Error('Missing authored boundary: ' + node.name);
  return { bytes: joinGLB({ ...parts, json: converted }), meshNodes: count, skinned: skinNodes, morphed: morphNodes };
}

export function bakeModelInventory(source, destination, manifest) {
  const report = [];
  for (const [file, digest] of Object.entries(JSON.parse(readFileSync(manifest)))) {
    const path = resolve(source, file);
    const rel = relative(resolve(source), path);
    if (isAbsolute(file) || isAbsolute(rel) || rel.split(/[\\/]/).includes('..') || !file.endsWith('.glb'))
      throw Error('Expected a relative GLB inventory path: ' + file);
    const input = readFileSync(path);
    if (hash(input) !== digest) throw Error('Source checksum changed: ' + file);
    const { bytes, ...counts } = bakeModelBoundaries(input);
    const out = join(destination, rel);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    report.push({ file, source: digest, sha256: hash(bytes), ...counts });
  }
  if (!report.length) throw Error('Empty model inventory');
  writeFileSync(join(destination, 'model-boundaries.json'), JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  bakeModelInventory(...process.argv.slice(2));
