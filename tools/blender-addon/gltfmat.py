"""Pure glTF material maths of the exporter (no Blender needed, so tests/test_materials.py runs it anywhere)."""
import math


def emission(color, strength):
    """(emissiveFactor in [0,1], KHR_materials_emissive_strength dict or None) for linear `color` times `strength`.
    A bright lamp keeps its hue in the factor and its overshoot in emissiveStrength, so factor * strength is the radiance."""
    radiance = [c * strength for c in color[:3]]
    peak = max(radiance)
    if min(radiance) < 0 or not math.isfinite(peak):
        raise ValueError("emission must be finite and not negative")
    if peak <= 1:
        return radiance, None
    return [c / peak for c in radiance], {"emissiveStrength": peak}


def texture_transform(location, rotation_z, scale):
    """The KHR_texture_transform dict of a Blender Mapping node (Point type, UV in, Z rotation in radians), or None for
    the identity. Blender's v runs up and glTF's down; with that flip, uv' = offset + R(rotation) * (scale * uv)
    holds with the same rotation and scale, and offset = (x - sin(r) * sy, 1 - y - cos(r) * sy)."""
    (x, y), (sx, sy), s, c = location[:2], scale[:2], math.sin(rotation_z), math.cos(rotation_z)
    offset = [x - s * sy, 1 - y - c * sy]
    if max(abs(offset[0]), abs(offset[1]), abs(rotation_z), abs(sx - 1), abs(sy - 1)) < 1e-9:
        return None
    result = {"offset": offset, "scale": [sx, sy]}
    if rotation_z:
        result["rotation"] = rotation_z
    return result
