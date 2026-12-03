"""Pack sampled scalar maps into the physical material's glTF channels."""
import numpy as np


def metallic_roughness_pixels(width, height, roughness, metalness):
    """Pack two grayscale float RGBA sources, or leave an absent channel at one."""
    rgba = np.full((height, width, 4), 255, dtype=np.uint8)
    for source, channel in ((roughness, 1), (metalness, 2)):
        if source is None:
            continue
        pixels = np.asarray(source, dtype=np.float32).reshape(height, width, 4)
        rgb = pixels[::-1, :, :3]
        if not np.isfinite(rgb).all() or rgb.min() < -1e-5 or rgb.max() > 1.00001:
            raise ValueError("Use bounded, finite grayscale data for scalar material maps")
        encoded = np.rint(np.clip(rgb, 0, 1) * 255).astype(np.uint8)
        if np.any(encoded[:, :, 0] != encoded[:, :, 1]) or np.any(encoded[:, :, 2] != encoded[:, :, 1]):
            raise ValueError("Direct scalar material textures require grayscale RGB, or use a Separate Color output")
        rgba[:, :, channel] = encoded[:, :, 1]
    return rgba.tobytes()
