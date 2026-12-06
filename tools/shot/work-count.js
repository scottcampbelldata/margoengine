// The GPU work one frame asks for, counted in the page as the commands are encoded (no GPU timing, the same on any
// machine for the same frame): draw calls, instances, vertices or indices times instances, the texels of every texture
// bound to each draw, indirect draws (their counts live on the GPU, so they are counted, not their instances) and
// compute dispatches. render.mjs installs it before the shot's page loads; shotStep reads it around the last sub-frame
// of a kept frame, so a still's record holds the work of drawing it (a before and after for a speed change, which the
// build phase allows as a deterministic work count). The patch only wraps the encoders' methods: every call still goes
// through unchanged.

/**
 * Patches the WebGPU prototypes of this realm to count encoded work into `globalThis.__margoWork`, whose `take()`
 * returns the counts since the last take and starts again from zero. A second call does nothing.
 */
export function installWorkCount() {
  if (globalThis.__margoWork || typeof globalThis.GPURenderPassEncoder !== 'function') return;
  const zero = () => ({
    draws: 0,
    instances: 0,
    vertices: 0,
    indirect: 0,
    texels: 0,
    bundles: 0,
    dispatches: 0,
    workgroups: 0,
  });
  let counts = zero();
  const viewTexels = new WeakMap(),
    groupTexels = new WeakMap(),
    bound = new WeakMap(),
    bundleCounts = new WeakMap(),
    recording = new WeakMap();
  const textureProto = globalThis.GPUTexture?.prototype;
  if (textureProto?.createView) {
    const createView = textureProto.createView;
    textureProto.createView = function (descriptor) {
      const view = createView.call(this, descriptor),
        mip = descriptor?.baseMipLevel ?? 0,
        layers =
          descriptor?.arrayLayerCount ??
          (descriptor?.dimension === '2d' ||
          (!descriptor?.dimension && this.dimension === '2d' && this.depthOrArrayLayers === 1)
            ? 1
            : this.dimension === '3d'
              ? Math.max(1, this.depthOrArrayLayers >> mip)
              : this.depthOrArrayLayers);
      viewTexels.set(view, Math.max(1, this.width >> mip) * Math.max(1, this.height >> mip) * layers);
      return view;
    };
  }
  const deviceProto = globalThis.GPUDevice?.prototype;
  if (deviceProto?.createBindGroup) {
    const createBindGroup = deviceProto.createBindGroup;
    deviceProto.createBindGroup = function (descriptor) {
      const group = createBindGroup.call(this, descriptor);
      let texels = 0;
      for (const entry of descriptor?.entries ?? []) texels += viewTexels.get(entry.resource) ?? 0;
      groupTexels.set(group, texels);
      return group;
    };
  }
  // A render bundle's draws count when a pass executes it, with the texels bound as it recorded them.
  const target = (encoder) => recording.get(encoder) ?? counts;
  const boundTexels = (encoder) => {
    let texels = 0;
    for (const group of bound.get(encoder)?.values() ?? []) texels += groupTexels.get(group) ?? 0;
    return texels;
  };
  const wrap = (proto) => {
    if (!proto) return;
    const { setBindGroup, draw, drawIndexed, drawIndirect, drawIndexedIndirect } = proto;
    proto.setBindGroup = function (index, group, ...rest) {
      let groups = bound.get(this);
      if (!groups) bound.set(this, (groups = new Map()));
      if (group) groups.set(index, group);
      else groups.delete(index);
      return setBindGroup.call(this, index, group, ...rest);
    };
    proto.draw = function (vertexCount, instanceCount = 1, ...rest) {
      const c = target(this);
      c.draws++;
      c.instances += instanceCount;
      c.vertices += vertexCount * instanceCount;
      c.texels += boundTexels(this);
      return draw.call(this, vertexCount, instanceCount, ...rest);
    };
    proto.drawIndexed = function (indexCount, instanceCount = 1, ...rest) {
      const c = target(this);
      c.draws++;
      c.instances += instanceCount;
      c.vertices += indexCount * instanceCount;
      c.texels += boundTexels(this);
      return drawIndexed.call(this, indexCount, instanceCount, ...rest);
    };
    for (const [name, original] of [
      ['drawIndirect', drawIndirect],
      ['drawIndexedIndirect', drawIndexedIndirect],
    ])
      proto[name] = function (...args) {
        const c = target(this);
        c.draws++;
        c.indirect++;
        c.texels += boundTexels(this);
        return original.apply(this, args);
      };
    // The multi-draw-indirect proposal: one call, up to `maxDrawCount` draws.
    for (const name of ['multiDrawIndirect', 'multiDrawIndexedIndirect'])
      if (typeof proto[name] === 'function') {
        const original = proto[name];
        proto[name] = function (...args) {
          const c = target(this),
            n = typeof args[2] === 'number' ? args[2] : 1;
          c.draws += n;
          c.indirect += n;
          c.texels += boundTexels(this) * n;
          return original.apply(this, args);
        };
      }
  };
  wrap(globalThis.GPURenderPassEncoder.prototype);
  const bundleProto = globalThis.GPURenderBundleEncoder?.prototype;
  wrap(bundleProto);
  if (deviceProto?.createRenderBundleEncoder) {
    const createRenderBundleEncoder = deviceProto.createRenderBundleEncoder;
    deviceProto.createRenderBundleEncoder = function (descriptor) {
      const encoder = createRenderBundleEncoder.call(this, descriptor);
      recording.set(encoder, zero());
      return encoder;
    };
  }
  if (bundleProto?.finish) {
    const finish = bundleProto.finish;
    bundleProto.finish = function (descriptor) {
      const bundle = finish.call(this, descriptor);
      bundleCounts.set(bundle, recording.get(this) ?? zero());
      return bundle;
    };
  }
  const passProto = globalThis.GPURenderPassEncoder.prototype;
  if (passProto.executeBundles) {
    const executeBundles = passProto.executeBundles;
    passProto.executeBundles = function (bundles) {
      for (const bundle of bundles) {
        const b = bundleCounts.get(bundle);
        counts.bundles++;
        if (b) for (const key of ['draws', 'instances', 'vertices', 'indirect', 'texels']) counts[key] += b[key];
      }
      // A pass's bind groups are reset by executeBundles (WebGPU: the pass's state is cleared after it).
      bound.get(this)?.clear();
      return executeBundles.call(this, bundles);
    };
  }
  const computeProto = globalThis.GPUComputePassEncoder?.prototype;
  if (computeProto?.dispatchWorkgroups) {
    const { dispatchWorkgroups, dispatchWorkgroupsIndirect } = computeProto;
    computeProto.dispatchWorkgroups = function (x, y = 1, z = 1) {
      counts.dispatches++;
      counts.workgroups += x * y * z;
      return dispatchWorkgroups.call(this, x, y, z);
    };
    if (dispatchWorkgroupsIndirect)
      computeProto.dispatchWorkgroupsIndirect = function (...args) {
        counts.dispatches++;
        return dispatchWorkgroupsIndirect.apply(this, args);
      };
  }
  globalThis.__margoWork = {
    take() {
      const out = counts;
      counts = zero();
      return out;
    },
  };
}
