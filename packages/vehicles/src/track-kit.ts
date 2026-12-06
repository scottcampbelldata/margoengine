// Draws a generated track's library parts (buildTrack's `kit` placements) as GPU instances of the parts' loaded models,
// in place of the generated sleepers, which stay in the track model as its collision and contact geometry.
import type { EngineKernel, Mesh } from '@margoengine/core';
import { PBRInstances } from '@margoengine/gltf/pbr-instancing';
import { MargoError } from '@margoengine/math/errors';
import { invertMatrix, multiplyMatrices } from '@margoengine/math/mat4';
import { meshWorldMatrix } from '@margoengine/math/mesh';
import type { TrackKitPlacement } from './track.js';

const HELP = 'See https://margoengine.com/errors#vehicle-track';
type Node = Mesh & { name?: string; visible: boolean };
/** A loaded glTF PBR model (`@margoengine/gltf/pbr`), as far as placeTrackKit reads it. */
export interface TrackKitModel {
  readonly nodes: readonly Mesh[];
  readonly primitives: readonly { readonly node: Mesh; instances?: PBRInstances }[];
}
/** What {@link placeTrackKit} placed; `dispose()` takes the instances off and shows the generated sleepers again. */
export interface TrackKitInstallation {
  /** Instances drawn, by part id. */
  readonly instances: Readonly<Record<string, number>>;
  dispose(): void;
  [Symbol.dispose](): void;
}

/**
 * Draws `placements` (a {@link TrackBuild}'s `kit`, or `readTrackKit` of its kit.json) on the loaded track `model`: each
 * part's model (`parts[id]`, loaded once, its root left where it loads) draws its level 0 (nodes named `*_lod0`, or
 * every node when none is) once per placement, through one `PBRInstances` per node, at the chunk node's world place;
 * its lower-level nodes are hidden, and so are the track's generated sleepers of every chunk that has placements. Call
 * it after `lodSwitch`, which shows every enclosed level group when it starts.
 * @throws MargoError when a placement names a part not in `parts` or a chunk the model does not have.
 */
export function placeTrackKit(
  engine: EngineKernel,
  model: TrackKitModel,
  placements: readonly TrackKitPlacement[],
  parts: Readonly<Record<string, TrackKitModel>>,
): TrackKitInstallation {
  if (!model || !Array.isArray(model.nodes))
    throw new TypeError('placeTrackKit needs the loaded track model; pass the model gltf/pbr loaded from track.glb');
  const named = (m: TrackKitModel, name: string) => m.nodes.find((n) => (n as Node).name === name) as Node | undefined;
  const byPart = new Map<string, { chunk: Float32Array; matrices: Float32Array }[]>();
  for (const p of placements) {
    if (!parts[p.part])
      throw new MargoError('unsupported', `Track kit part ${p.part} is not loaded; pass its model in parts. ${HELP}`);
    const chunk = named(model, p.chunk);
    const world = chunk && meshWorldMatrix(engine, chunk);
    if (!world) throw new MargoError('unsupported', `Track chunk ${p.chunk} is not a shown node of the model. ${HELP}`);
    (byPart.get(p.part) ?? byPart.set(p.part, []).get(p.part)!).push({ chunk: world, matrices: p.matrices });
  }
  const hidden: Node[] = [],
    placed: { primitive: TrackKitModel['primitives'][number]; was?: PBRInstances }[] = [],
    instances: Record<string, number> = {};
  const hide = (n: Node) => {
    if (!n.visible) return;
    n.visible = false;
    hidden.push(n);
  };
  for (const [id, list] of byPart) {
    const part = parts[id],
      count = list.reduce((s, l) => s + l.matrices.length / 16, 0);
    const levelled = part.nodes.some((n) => /_lod\d+$/.test((n as Node).name ?? ''));
    for (const n of part.nodes) if (/_lod[1-9]\d*$/.test((n as Node).name ?? '')) hide(n as Node);
    const shown = part.primitives.filter((p) => !levelled || /_lod0$/.test((p.node as Node).name ?? ''));
    const byNode = new Map<Mesh, typeof shown>();
    for (const p of shown) (byNode.get(p.node) ?? byNode.set(p.node, []).get(p.node)!).push(p);
    for (const [node, prims] of byNode) {
      // Instance rows are in the node's space: world = node world x row, so row = inverse(node world) x placement.
      const inverse = invertMatrix(meshWorldMatrix(engine, node) ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      if (!inverse) throw new MargoError('unsupported', `Track kit part ${id} has a node with no inverse. ${HELP}`);
      const rows = new Float32Array(count * 16),
        w = new Float64Array(16),
        r = new Float64Array(16);
      let k = 0;
      for (const { chunk, matrices } of list)
        for (let i = 0; i < matrices.length; i += 16, k++) {
          multiplyMatrices(chunk, matrices.subarray(i, i + 16), w);
          multiplyMatrices(inverse, w, r);
          r[3] = r[7] = r[11] = 0;
          r[15] = 1;
          rows.set(r, k * 16);
        }
      const inst = new PBRInstances(count).setMatrices(0, rows);
      for (const primitive of prims) {
        placed.push({ primitive, was: primitive.instances });
        primitive.instances = inst;
      }
    }
    instances[id] = count;
  }
  const chunks = new Set(placements.map((p) => p.chunk));
  for (const n of model.nodes) {
    const m = /^(.*)_sleepers_lod\d+$/.exec((n as Node).name ?? '');
    if (m && chunks.has(m[1])) hide(n as Node);
  }
  const dispose = () => {
    for (const { primitive, was } of placed.splice(0)) primitive.instances = was;
    for (const n of hidden.splice(0)) n.visible = true;
  };
  return { instances, dispose, [Symbol.dispose]: dispose };
}
