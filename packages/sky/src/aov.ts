/// <reference lib="esnext.disposable" preserve="true" />
import type { PassContext } from '@margoengine/core/extension';
import { sceneTarget } from '../../shared/msaa.js';
import type { SkyFogInput } from './base.js';
declare const GPUTextureUsage: { TEXTURE_BINDING: number; RENDER_ATTACHMENT: number };
type Context = Extract<PassContext, { backend: 'webgpu' }>;
/** The scene's colour as a sky's fog pass finds it each frame, before its haze and the tone map. */
export interface FogInputCapture extends SkyFogInput, Disposable {
  /**
   * Linear light, the scene capture's colour format and size, written each frame: a resolve of a 4x capture's samples
   * or a copy of a 1x capture's colour. Undefined before the first frame.
   */
  readonly texture: GPUTexture | undefined;
  /** Destroys the texture; the capture makes a new one on its next frame. */
  release(): void;
}
/**
 * A light image for checks (an AOV): give it to a sky as `fog.keepInput` and read `texture`. The capture's own
 * textures are left as they are, so the frame is the same with or without it (KB-LOOK-TV-HAZEBOUNCE1). Needs a scene
 * capture (a PostStack or another effect that captures the scene); without one `keep` throws a RangeError.
 *
 * ```js
 * import { fogInputCapture } from '@margoengine/sky/aov';
 * const capture = fogInputCapture();
 * sky.options.fog.keepInput = capture; // capture.texture then holds each frame's colour before the haze
 * ```
 */
export function fogInputCapture(): FogInputCapture {
  let input: GPUTexture | undefined,
    copy: { format: GPUTextureFormat; pipeline: GPURenderPipeline } | undefined,
    group: GPUBindGroup | undefined,
    copied: GPUTexture | undefined;
  const release = () => {
    input?.destroy();
    input = copied = undefined;
  };
  return {
    get texture() {
      return input;
    },
    release,
    [Symbol.dispose]: release,
    keep(c: Context) {
      const target = sceneTarget(c);
      if (!target)
        throw new RangeError(
          'Sky fog keepInput needs a scene capture: a PostStack or another effect that captures the scene.',
        );
      // The capture's own 1x colour is left as it is (passes after the fog may read it); `input` takes a resolve of
      // the 4x samples, or with one sample a copy of the colour.
      const source: GPUTexture = target.resolvedColor;
      if (input?.width !== source.width || input.height !== source.height || input.format !== source.format) {
        input?.destroy();
        input = c.device.createTexture({
          label: 'sky fog input',
          size: [source.width, source.height],
          format: source.format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
      }
      const out = input;
      if (target.samples !== 1) {
        c.encoder
          .beginRenderPass({
            colorAttachments: [
              { view: target.color, resolveTarget: out.createView(), loadOp: 'load', storeOp: 'store' },
            ],
          })
          .end();
        return;
      }
      if (copy?.format !== source.format) {
        const module = c.device.createShaderModule({
          code: '@group(0) @binding(0) var s:texture_2d<f32>;@vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{return vec4f(f32(i&1u)*4.0-1.0,f32(i&2u)*2.0-1.0,0.0,1.0);}@fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f{return textureLoad(s,vec2i(p.xy),0);}',
        });
        copy = {
          format: source.format,
          pipeline: c.device.createRenderPipeline({
            layout: 'auto',
            vertex: { module, entryPoint: 'v' },
            fragment: { module, entryPoint: 'f', targets: [{ format: source.format }] },
          }),
        };
        copied = undefined;
      }
      if (copied !== source)
        group = c.device.createBindGroup({
          layout: copy.pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: source.createView() }],
        });
      copied = source;
      const pass = c.encoder.beginRenderPass({
        colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      });
      pass.setPipeline(copy.pipeline);
      pass.setBindGroup(0, group!);
      pass.draw(3);
      pass.end();
    },
  };
}
