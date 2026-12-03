import { applyView, viewLoadOp } from './view-rect.js';
import { retire } from './frame-resources.js';
import { compatibilityLevel } from './compat.js';
const fullscreen = `@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);}`;
const group = (device, pipeline, view) =>
  device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }] });

const owner = Symbol.for('margoengine.optional.msaa');
const depthShader =
  fullscreen +
  `
@group(0) @binding(0) var source:texture_depth_multisampled_2d;
@fragment fn fragment(@builtin(position) p:vec4f)->@builtin(frag_depth) f32 {
 let q=vec2i(p.xy);
 return max(max(textureLoad(source,q,0),textureLoad(source,q,1)),max(textureLoad(source,q,2),textureLoad(source,q,3)));
}`;

/** The draws and pass descriptor that copy `count`-sample depth into a `format` attachment, made once per pair. */
function depthCopy(device, source, view, count, format, single = false, farthest = false) {
  // Preserve each reversed-Z coverage sample when returning to an outer scene.
  const load = (sample) => depthShader.replace(/return max[^;]+;/, `return textureLoad(source,q,${sample});`),
    draw = (code, multisample) => {
      const module = device.createShaderModule({ code }),
        pipeline = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module, entryPoint: 'vertex' },
          fragment: { module, entryPoint: 'fragment', targets: [] },
          depthStencil: { format, depthWriteEnabled: true, depthCompare: 'always' },
          multisample,
        });
      return { pipeline, group: group(device, pipeline, source) };
    };
  return {
    // The compatibility level has no sample_index: one draw per sample, the pipeline's mask writing that sample alone.
    // A single-sample target's depth is a plain 2D depth texture, read at mip level 0.
    draws: single
      ? [draw(load(0).replace('_multisampled', ''), { count })]
      : count !== 4
        ? [draw(farthest ? depthShader.replaceAll('max(', 'min(') : depthShader, { count })]
        : compatibilityLevel(device)
          ? [0, 1, 2, 3].map((sample) => draw(load(sample), { count, mask: 1 << sample }))
          : [draw(load('i32(sample)').replace('p:vec4f)', 'p:vec4f,@builtin(sample_index) sample:u32)'), { count })],
    descriptor: {
      colorAttachments: [],
      depthStencilAttachment: {
        view,
        depthLoadOp: 'clear',
        depthClearValue: 0,
        depthStoreOp: 'store',
        stencilReadOnly: true,
      },
    },
  };
}

/** Records `source`'s depth into `view`, inside the rectangle of `place.view` and keeping earlier views' depth. */
function copyInto(source, encoder, view, count, format, place, farthest = false) {
  const pipelines = farthest ? (source.farthestPipelines ??= new Map()) : source.pipelines;
  let formats = pipelines.get(count);
  if (!formats) pipelines.set(count, (formats = new Map()));
  let cached = formats.get(format);
  if (!cached) {
    const single = source.samples === 1;
    formats.set(format, (cached = depthCopy(source.device, source.depthSource, view, count, format, single, farthest)));
  }
  cached.descriptor.depthStencilAttachment.view = view;
  cached.descriptor.depthStencilAttachment.depthLoadOp = place?.view ? 'load' : 'clear';
  const pass = encoder.beginRenderPass(cached.descriptor);
  if (place) applyView(pass, place);
  // An indexed loop, and the pipeline setup outside this function: it runs up to three times a frame, and a for-of
  // iterator or a context for the setup's closures cost 92 B a call wherever V8 does not optimize them away
  // (Chrome 156 on macOS arm64; tests/frame-alloc.test.js).
  const draws = cached.draws;
  for (let i = 0; i < draws.length; i++) {
    pass.setPipeline(draws[i].pipeline);
    pass.setBindGroup(0, draws[i].group);
    pass.draw(3);
  }
  pass.end();
}

/**
 * For a pass that redirects only the scene's depth attachment: copies the private `depth` (sampleable, `samples` per
 * texel) back into the attachment it replaced, so what follows, and an XR eye's AR coverage, sees the scene.
 */
export class DepthCopy {
  constructor(device, depth, samples) {
    this.device = device;
    this.samples = samples;
    this.pipelines = new Map();
    this.depthSource = depth.createView({ aspect: 'depth-only' });
  }
  /** Writes the depth into `view` (`count` samples, `format`), within `context.view` where there is one. */
  copy(context, view, count, format) {
    copyInto(this, context.encoder, view, count, format, context);
  }
}

/** Optional scene capture: 4x raster attachments, with sampleable 1x outputs. */
export class SceneTarget {
  constructor(device, color, depth, samples = 4) {
    if (samples !== 1 && samples !== 4) throw new RangeError('Scene samples must be 1 or 4');
    this.samples = samples;
    this.device = device;
    this.resolvedColor = color;
    this.resolvedDepth = depth;
    this.textures = [];
    this.pipelines = new Map();
    try {
      if (samples === 1) {
        this.color = color.createView();
        this.depth = depth.createView();
        return;
      }
      for (const texture of [color, depth])
        this.textures.push(
          device.createTexture({
            size: [texture.width, texture.height],
            format: texture.format,
            sampleCount: 4,
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
          }),
        );
      this.color = this.textures[0].createView();
      this.depth = this.textures[1].createView();
      this.resolution = {
        colorAttachments: [{ view: this.color, resolveTarget: color.createView(), loadOp: 'load', storeOp: 'store' }],
      };
      this.finalResolution = {
        colorAttachments: [{ ...this.resolution.colorAttachments[0], storeOp: 'discard' }],
        depthStencilAttachment: {
          view: this.depth,
          depthLoadOp: 'load',
          depthStoreOp: 'discard',
          stencilReadOnly: true,
        },
      };
      this.depthSource = this.textures[1].createView({ aspect: 'depth-only' });
      this.resolvedDepthView = depth.createView();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  begin(c) {
    // The view being captured: depth copies stay inside its rectangle and keep earlier views' depth.
    (this.viewContext ??= {}).view = c.view;
    Object.assign((this.original ??= {}), {
      color: c.color,
      depth: c.depth,
      format: c.format,
      descriptor: c.descriptor,
      owner: sceneTarget(c),
    });
    c.color = this.color;
    c.depth = this.depth;
    c.format = this.resolvedColor.format;
    if (this.baseDescriptor !== c.descriptor) {
      this.baseDescriptor = c.descriptor;
      this.descriptor = {
        ...c.descriptor,
        depthStencil: { ...c.descriptor.depthStencil, format: this.resolvedDepth.format },
        multisample: { count: this.samples },
      };
    }
    c.descriptor = this.descriptor;
    c[owner] = this;
    this.retired = false;
    // The outer depth takes a copy of the capture's only where both have one size. An upscaling capture draws smaller
    // (its owner sets the size after begin) and writes the outer depth itself.
    this.resized =
      c.width !== undefined && (c.width !== this.resolvedDepth.width || c.height !== this.resolvedDepth.height);
  }
  copyDepth(encoder, view, count, format = this.resolvedDepth.format, farthest = false) {
    // With one sample the scene's depth is the resolved depth itself; its view is made on the first copy only.
    this.depthSource ??= this.resolvedDepth.createView({ aspect: 'depth-only' });
    copyInto(this, encoder, view, count, format, this.viewContext, farthest);
  }
  resolve(encoder, final = false, depth = true) {
    if (this.samples === 1) {
      // The capture's depth is complete: the outer depth gets it now, as at 4 samples, before the owner presents.
      if (final) this.give(encoder);
      return;
    }
    // depth false: the caller reads no 1x depth after this resolve (only a final one may skip it).
    if (depth) this.copyDepth(encoder, this.resolvedDepthView, 1);
    if (final) {
      // A later view loads these samples before resolving the full HDR target.
      // Standalone captures still retire both attachments after their final use.
      const store = this.viewContext?.view ? 'store' : 'discard';
      this.finalResolution.colorAttachments[0].storeOp = store;
      this.finalResolution.depthStencilAttachment.depthStoreOp = store;
      this.give(encoder);
    }
    encoder.beginRenderPass(final ? this.finalResolution : this.resolution).end();
  }
  /**
   * Copies the capture's depth into the attachment it replaced, once a frame: what follows tests against the scene's
   * depth, and an XR eye's depth is its AR coverage (KB-XR-AREFFECTS1).
   */
  give(encoder) {
    const original = this.original;
    if (this.retired || !original || this.resized) return;
    this.copyDepth(
      encoder,
      original.depth,
      original.descriptor.multisample?.count ?? 1,
      original.descriptor.depthStencil.format,
    );
    this.retired = true;
  }
  restore(c) {
    const original = this.original;
    // A final resolve has given the depth back already.
    this.give(c.encoder);
    Object.assign(c, {
      color: original.color,
      depth: original.depth,
      format: original.format,
      descriptor: original.descriptor,
    });
    c[owner] = original.owner;
  }
  present(c) {
    this.resolve(c.encoder, true);
    this.restore(c);
    const samples = c.descriptor.multisample?.count ?? 1;
    if (!this.presentation || this.presentationFormat !== c.format || this.presentationSamples !== samples) {
      const module = this.device.createShaderModule({
        code:
          fullscreen +
          '@group(0) @binding(0) var source:texture_2d<f32>;@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f{return textureLoad(source,vec2i(p.xy),0);}',
      });
      this.presentation = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format }] },
        multisample: c.descriptor.multisample,
      });
      this.presentationGroup = group(this.device, this.presentation, this.resolvedColor.createView());
      this.presentationFormat = c.format;
      this.presentationSamples = samples;
    }
    const descriptor = (this.presentationPass ??= {
      colorAttachments: [{ view: c.color, loadOp: 'clear', storeOp: 'store' }],
    });
    descriptor.colorAttachments[0].view = c.color;
    descriptor.colorAttachments[0].loadOp = viewLoadOp(c, 'clear');
    const pass = c.encoder.beginRenderPass(descriptor);
    pass.setPipeline(this.presentation);
    pass.setBindGroup(0, this.presentationGroup);
    applyView(pass, c);
    pass.draw(3);
    pass.end();
  }
  dispose() {
    for (const texture of this.textures) retire(this.device, texture);
    this.textures = [];
    this.pipelines.clear();
  }
}
export function sceneTarget(c) {
  const target = c[owner];
  // A context with no scene target and no colour (gltf/pbr compile()) has none: undefined === undefined is no match.
  return target && target.color === c.color && target.depth === c.depth ? target : undefined;
}
/**
 * The samples a per-sample pass draws one at a time on `device`, for a `count`-sample target: `[null]` where the
 * fragment shader can take `@builtin(sample_index)` (one draw), and every sample index where it cannot. The WebGPU
 * compatibility level has no `sample_index` (and no sample interpolation), so there a pass draws once per sample with
 * that sample's index as a constant and the pipeline's `multisample.mask` writing that sample alone.
 */
export function perSample(device, count) {
  return count > 1 && compatibilityLevel(device) ? Array.from({ length: count }, (_, i) => i) : [null];
}
export function resolveMSAA(c) {
  sceneTarget(c)?.resolve(c.encoder);
}

export { sceneSamples } from './quality.js';
