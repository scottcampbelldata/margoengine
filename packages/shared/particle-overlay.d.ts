/** A particle overlay drawn over the frame: one instanced draw of quads with straight alpha blending and a read-only depth test. */
/** The binding of group 0 that holds the scene depth in a layered draw's shader. */
export declare const OVERLAY_DEPTH_BINDING: 15;
/**
 * The particle shader for a layered draw: its fragment tests depth against each of `samples` and scales alpha by the
 * share it is in front of. `fixed` (a normalized frame format) clamps its colour and alpha to 0 to 1 first.
 */
export declare function layeredShader(code: string, samples: number, fixed?: boolean): string;
export class ParticleOverlay {
  /**
   * Writes `values` to `uniform` and draws `count` instances of the shader `code` (entry points `vertex` and
   * `fragment`); `extra` are further entries of bind group 0, kept as the same array while they do not change.
   * `depth`, the scene's multisampled depth (a depth-only view and its sample count), draws a multisampled frame's
   * particles into a one-sample layer laid over it once, so they repeat (KB-WEATHER-RAINREPEAT1).
   */
  draw(
    c: {
      device: GPUDevice;
      format: GPUTextureFormat;
      color: GPUTextureView;
      depth: GPUTextureView;
      encoder: GPUCommandEncoder;
      descriptor: { multisample?: GPUMultisampleState; depthStencil?: { format: GPUTextureFormat } };
      width?: number;
      height?: number;
    },
    code: string,
    uniform: GPUBuffer,
    values: Float32Array<ArrayBuffer>,
    count: number,
    extra?: readonly GPUBindGroupEntry[],
    depth?: { resource: GPUTextureView; samples: number },
  ): void;
  /** Forgets the pipeline and bind group (after the device is lost or the uniform buffer is replaced). */
  release(): void;
}
