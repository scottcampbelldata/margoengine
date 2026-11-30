import test from 'node:test';
import assert from 'node:assert/strict';
import { DOF } from '../packages/dof/dist/index.js';
import { SSAO } from '../packages/post/dist/index.js';
import { acquireDepth } from '../packages/shared/gpu.js';
import { wgsl } from '../packages/core/dist/shaders.js';
import { optionalGPU } from './support/optional-gpu.js';

// KB-SCENES-MUDDOF1: a Fauld mud shot (shallow-surface Water, which leases the shared scene depth) with a lens stop
// (DOF) threw "Another effect owns scene capture" and drew nothing. The shared depth now reads the capture DOF or SSAO
// already makes, in either attachment order.
for (const [Effect, name] of [
  [DOF, 'DOF'],
  [SSAO, 'SSAO'],
]) {
  for (const leaseFirst of [false, true])
    test(`the shared scene depth reads ${name}'s capture when ${leaseFirst ? 'leased before' : 'leased after'} it`, () => {
      const h = optionalGPU(),
        effect = new Effect();
      let lease;
      try {
        if (leaseFirst) lease = acquireDepth(h.engine);
        h.engine.use(effect);
        lease ??= acquireDepth(h.engine);
        for (let i = 0; i < 2; i++) {
          Object.assign(h.context, {
            color: h.originalColor,
            depth: h.originalDepth,
            format: 'bgra8unorm',
            shader: wgsl,
          });
          h.engine.frameGraph.execute(h.context);
          assert.ok(effect.depthTexture, `${name} made its capture`);
          assert.equal(lease.texture(), effect.depthTexture, 'the lease samples the effect capture depth');
          assert.equal(h.context.color, h.originalColor, 'the frame ends on the outer colour target');
          assert.equal(h.context.depth, h.originalDepth, 'the frame ends on the outer depth');
        }
      } finally {
        lease?.release();
        effect.dispose();
        h.cleanup();
      }
    });
}
