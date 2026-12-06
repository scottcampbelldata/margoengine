// The draw shared by the particle overlays of rain, snow and hail (packages/sky and packages/weather).
import { alphaBlend, overlayBlend, overlayPass } from './pass.js';
import { applyView } from './view-rect.js';

// The layer's composite: its premultiplied colour over the frame, the frame's alpha kept as `overlayBlend` keeps it.
const layerBlend = /* @__PURE__ */ Object.freeze({
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
});
const layerShader = `@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);}
@group(0) @binding(0) var overlayLayer:texture_2d<f32>;
@fragment fn fragment(@builtin(position) p:vec4f)->@location(0) vec4f {return textureLoad(overlayLayer,vec2i(p.xy),0);}`;
/** The binding of group 0 that holds the scene depth in a layered draw's shader (see {@link layeredShader}). */
export const OVERLAY_DEPTH_BINDING = 15;

/**
 * The particle shader `code` for a layered draw (KB-WEATHER-RAINREPEAT1): its fragment entry `fragment` is kept whole
 * as a function and wrapped by one that tests the fragment's depth against each of the scene depth's `samples`
 * (reversed depth, `greater-equal`, as the direct draw's depth test does) and scales its alpha by the share of samples
 * it is in front of, discarding it in front of none. That is the coverage the multisampled depth test would give the
 * fragment there, so the layer, drawn at one sample, keeps the particles' soft meeting with what stands in front of
 * them. The position is the fragment's `@builtin(position)`, a parameter or a member of its parameter struct.
 * `fixed`, for a frame of a normalized format, first clamps the fragment's colour and alpha to 0 to 1, as the direct
 * draw's blend clamps its source for such a target (W3C WebGPU, "Color Target State"), so colour above 1 adds no light
 * the direct draw would not (KB-SKY-LAYERCLAMP1).
 * @throws TypeError when the code has no such fragment entry or position.
 */
export function layeredShader(code, samples, fixed = false) {
  const head = /@fragment fn fragment\(((?:[^()]|\([^()]*\))*)\)->@location\(0\) vec4f \{/.exec(code);
  if (!head) throw new TypeError('A layered particle overlay needs a fragment entry `fragment` returning one colour');
  const params = head[1]
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  const plain = params.map((x) => x.replace(/@\w+(\([^)]*\))?\s*/g, '').trim()),
    names = plain.map((x) => x.split(':')[0].trim());
  let position;
  params.forEach((x, i) => {
    if (/@builtin\(position\)/.test(x)) position = names[i];
  });
  if (!position)
    plain.forEach((x, i) => {
      const type = x.split(':')[1]?.trim(),
        struct = type && new RegExp(`struct ${type}\\s*\\{([^}]*)\\}`).exec(code),
        field = struct && /@builtin\(position\)\s*(\w+)\s*:/.exec(struct[1]);
      if (field && !position) position = `${names[i]}.${field[1]}`;
    });
  if (!position) throw new TypeError('A layered particle overlay needs the fragment position (@builtin(position))');
  const depth =
    samples === 1
      ? `var overlayDepth:texture_depth_2d;\nfn overlayDepthAt(q:vec2i,s:i32)->f32 {return textureLoad(overlayDepth,q,0);}`
      : `var overlayDepth:texture_depth_multisampled_2d;\nfn overlayDepthAt(q:vec2i,s:i32)->f32 {return textureLoad(overlayDepth,q,s);}`;
  return (
    `@group(0) @binding(${OVERLAY_DEPTH_BINDING}) ${depth}\n` +
    code.replace(head[0], `fn overlayShade(${plain.join(',')})->vec4f {`) +
    `\n@fragment fn fragment(${head[1]})->@location(0) vec4f {` +
    `let c=${fixed ? 'saturate' : ''}(overlayShade(${names.join(',')}));` +
    `let p=${position};let q=vec2i(p.xy);var k=0;` +
    `for(var s=0;s<${samples};s++){if(p.z>=overlayDepthAt(q,s)){k++;}}` +
    `if(k==0){discard;}return vec4f(c.rgb,c.a*f32(k)/${samples}.0);}\n`
  );
}

/**
 * A particle overlay drawn over the frame as one instanced draw of quads (6 vertices each): straight alpha blending
 * ({@link overlayBlend}), a read-only depth test against the scene (`greater-equal`, reversed depth) and one uniform
 * buffer at binding 0 of group 0, plus any `extra` entries of that group. The pipeline is made again when the shader
 * code or the frame's colour format, sample count or depth format changes, the bind group when `extra` is another
 * array. Rain, snow, hail and the rain effects use it.
 *
 * Layered (KB-WEATHER-RAINREPEAT1): given the scene's readable depth on a multisampled frame, the draw blends into a
 * cleared one-sample rgba16float layer instead (colour by over, its alpha accumulating coverage, so the layer holds the
 * premultiplied over of every particle in draw order), testing depth in its shader ({@link layeredShader}), and one
 * full-screen triangle then lays the layer over the frame (one, one minus source alpha). Over is associative, so the
 * frame gets the over of the particles in the order the direct draw blends them (Porter and Duff, "Compositing Digital
 * Images", SIGGRAPH 1984). The direct draw, blended into a multisampled target with the particles overlapping one
 * another in one draw, differs from render to render on NVIDIA (KB5700f, docs/limits.md); a blended draw at one sample,
 * and a draw that covers each pixel once, repeat (scripts/reference-rendering/overlay-layer-repeat.html).
 */
export class ParticleOverlay {
  presentation = overlayPass();
  pipeline = undefined;
  bind = undefined;
  key = '';
  code = '';
  extra = undefined;
  depthView = undefined;
  layer = undefined;
  layerPass = { colorAttachments: [{ view: undefined, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' }] };
  composite = undefined;
  compositeKey = '';
  compositeBind = undefined;

  /**
   * Writes `values` to `uniform` and draws `count` instances of the shader `code` (entry points `vertex` and
   * `fragment`); `extra` are further entries of bind group 0, kept as the same array while they do not change.
   * `depth`, the scene's depth as a pass reads it (`resource` a depth-only view, `samples` its sample count, as
   * `sceneDepth` of @margoengine/sky returns it), makes the draw layered on a multisampled frame.
   */
  draw(c, code, uniform, values, count, extra, depth) {
    const samples = c.descriptor.multisample?.count ?? 1,
      layered = samples > 1 && depth !== undefined;
    const key =
      c.format + ':' + samples + ':' + c.descriptor.depthStencil.format + (layered ? ':layer' + depth.samples : '');
    if (this.key !== key || this.code !== code) {
      const module = c.device.createShaderModule({
        code: layered ? layeredShader(code, depth.samples, c.format.includes('unorm')) : code,
      });
      this.pipeline = c.device.createRenderPipeline(
        layered
          ? {
              layout: 'auto',
              vertex: { module, entryPoint: 'vertex' },
              fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba16float', blend: alphaBlend }] },
            }
          : {
              layout: 'auto',
              vertex: { module, entryPoint: 'vertex' },
              fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format, blend: overlayBlend }] },
              multisample: c.descriptor.multisample,
              depthStencil: {
                format: c.descriptor.depthStencil.format,
                depthCompare: 'greater-equal',
                depthWriteEnabled: false,
              },
            },
      );
      this.bind = undefined;
      this.key = key;
      this.code = code;
    }
    const depthView = layered ? depth.resource : undefined;
    if (!this.bind || this.extra !== extra || this.depthView !== depthView) {
      const entries = [{ binding: 0, resource: { buffer: uniform } }, ...(extra ?? [])];
      if (depthView) entries.push({ binding: OVERLAY_DEPTH_BINDING, resource: depthView });
      this.bind = c.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries });
      this.extra = extra;
      this.depthView = depthView;
    }
    c.device.queue.writeBuffer(uniform, 0, values);
    if (layered) return this.drawLayered(c, count);
    this.presentation.colorAttachments[0].view = c.color;
    this.presentation.depthStencilAttachment.view = c.depth;
    const pass = c.encoder.beginRenderPass(this.presentation);
    applyView(pass, c);
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.draw(6, count);
    pass.end();
  }

  /** The layered draw: the particles into the cleared layer, then the layer over the frame. */
  drawLayered(c, count) {
    const { device } = c,
      width = c.width,
      height = c.height;
    if (!this.layer || this.layer.width !== width || this.layer.height !== height) {
      this.layer?.destroy();
      this.layer = device.createTexture({
        size: [width, height],
        format: 'rgba16float',
        // RENDER_ATTACHMENT | TEXTURE_BINDING
        usage: 0x10 | 0x04,
      });
      this.layerPass.colorAttachments[0].view = this.layer.createView();
      this.compositeBind = undefined;
    }
    const key = c.format + ':' + c.descriptor.multisample.count + ':' + c.descriptor.depthStencil.format;
    if (this.compositeKey !== key) {
      const module = device.createShaderModule({ code: layerShader });
      this.composite = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertex' },
        fragment: { module, entryPoint: 'fragment', targets: [{ format: c.format, blend: layerBlend }] },
        multisample: c.descriptor.multisample,
        depthStencil: { format: c.descriptor.depthStencil.format, depthCompare: 'always', depthWriteEnabled: false },
      });
      this.compositeKey = key;
      this.compositeBind = undefined;
    }
    this.compositeBind ??= device.createBindGroup({
      layout: this.composite.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: this.layerPass.colorAttachments[0].view }],
    });
    let pass = c.encoder.beginRenderPass(this.layerPass);
    applyView(pass, c);
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bind);
    pass.draw(6, count);
    pass.end();
    this.presentation.colorAttachments[0].view = c.color;
    this.presentation.depthStencilAttachment.view = c.depth;
    pass = c.encoder.beginRenderPass(this.presentation);
    applyView(pass, c);
    pass.setPipeline(this.composite);
    pass.setBindGroup(0, this.compositeBind);
    pass.draw(3);
    pass.end();
  }

  /** Forgets the pipelines and bind groups and frees the layer (after the device is lost or the uniform buffer is replaced). */
  release() {
    this.layer?.destroy();
    this.pipeline = this.bind = this.extra = this.depthView = this.layer = undefined;
    this.composite = this.compositeBind = undefined;
    this.key = this.code = this.compositeKey = '';
  }
}
