/**
 * One Direct3D 11 pixel shader compile for a program with several colour targets (KB-FF-COMPOSETIME1). ANGLE's Direct3D
 * 11 back end compiles a program's pixel shader at link for the output at location 0 only, and compiles it again,
 * synchronously on the browser's GPU thread, at the first draw into the program's draw buffers. For several targets the
 * link's compile is never drawn with. A constant at location 0 leaves the compiler nothing else to compile there, so on
 * that back end the layer keeps location 0 for a constant, draws nothing into draw buffer 0, and moves target 0 to the
 * first draw buffer past the last target. Measured on one 7-output voxel path tracer program (native Firefox 161.0 and
 * Edge 158, RTX A6000): link 1,950 to 2,240 ms before, 600 to 650 ms after, the first draw 2.0 to 2.3 s either way.
 * WebGL2 ties fragment output location i to draw buffer i (WebGL 2.0, "Fragment shader output locations"), so the
 * target's texture, blend state, clear and discard move with it. A pipeline and a pass that may draw with each other
 * have the same targets (WebGPU, GPURenderPass attachment state), so both find the same place from their own list.
 */
import type { GLSLStage } from '../glsl.js';

/** The dummy output's name (the translator's own names for outputs are `_o<location>`). */
const CONSTANT = '_lo0';

/**
 * The draw buffer target 0 moves to for a pipeline's targets or a pass's colour attachments `list`, or 0 when every
 * target stays at its own index: with one target (the link's compile is then the one the draw uses), with no target 0,
 * or with no draw buffer left past the last target. `buffers` is the context's draw buffer count, 0 where the back end
 * compiles a program once (not Direct3D).
 */
export function movedTarget(list: ArrayLike<unknown>, buffers: number): number {
  let top = list.length;
  while (top > 0 && !list[top - 1]) top--;
  return top > 1 && top < buffers && list[0] ? top : 0;
}

/** The draw buffer of target `i` when target 0 sits at draw buffer `moved` (0: in place). Its own inverse. */
export function drawBufferOf(i: number, moved: number): number {
  if (!moved) return i;
  return i === 0 ? moved : i === moved ? 0 : i;
}

/**
 * `stage` with a constant at location 0, for a pipeline with `targets` whose location 0 is not drawn: target 0 has moved
 * (movedTarget), or there is no target 0. Any other pipeline's stage is returned as it is. An output with no target at
 * a location this takes becomes a plain global (WebGPU discards it).
 */
export function linkOutput(stage: GLSLStage, targets: ArrayLike<unknown>, buffers: number): GLSLStage {
  const moved = movedTarget(targets, buffers);
  // With no target 0 the constant takes the free location 0, beside at most `buffers - 1` outputs of the other targets.
  const free = buffers > 0 && !targets[0] && Array.prototype.some.call(targets, Boolean);
  if (!moved && !free) return stage;
  const declaration = (at: number) => new RegExp(`^layout\\(location = ${at}\\) out `, 'm');
  let source = stage.source;
  if (moved) {
    // The output at the new place has no target (it is past the last one), so it is dropped before target 0 takes it.
    source = source.replace(declaration(moved), '').replace(declaration(0), `layout(location = ${moved}) out `);
  } else source = source.replace(declaration(0), '');
  // The last `void main` is the stage's entry point (a lower tier wraps the emitter's).
  const main = source.lastIndexOf('void main() {');
  source =
    `${source.slice(0, main)}layout(location = 0) out highp vec4 ${CONSTANT};\n` +
    `void main() { ${CONSTANT} = vec4(0.0);${source.slice(main + 'void main() {'.length)}`;
  const outputs = stage.outputs
    .filter((o) => (moved ? o.location !== moved : o.location !== 0))
    .map((o) => (moved && o.location === 0 ? { ...o, location: moved } : o));
  return { ...stage, source, outputs };
}
