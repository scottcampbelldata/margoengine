// A GPUDevice stand-in (a proxy that rewrites shaders for a capture, environment/probes) answers BASE_DEVICE with the
// device it wraps. Resources keyed by device (vertex and instance buffers) key by the base, so drawing through the
// stand-in reuses the device's buffers instead of destroying them under a frame still being encoded.
export const BASE_DEVICE = Symbol.for('margoengine.baseDevice');
/** The device `device` wraps, or `device` itself. */
export function baseDevice(device) {
  return device?.[BASE_DEVICE] ?? device;
}
