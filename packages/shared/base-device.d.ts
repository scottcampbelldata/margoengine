/** Key a GPUDevice stand-in answers with the device it wraps. */
export declare const BASE_DEVICE: unique symbol;
/** The device `device` wraps (a capture's shader-rewriting proxy), or `device` itself. */
export declare function baseDevice<T extends object | null | undefined>(device: T): T;
