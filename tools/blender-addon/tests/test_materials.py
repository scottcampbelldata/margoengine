import importlib.util
import math
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("margo_gltfmat", Path(__file__).parents[1] / "gltfmat.py")
gltfmat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gltfmat)


class EmissionTests(unittest.TestCase):
    def test_ldr_emission_has_no_strength_extension(self):
        self.assertEqual(gltfmat.emission([0.5, 0.25, 0], 1), ([0.5, 0.25, 0], None))

    def test_hdr_emission_keeps_hue_in_factor_and_overshoot_in_strength(self):
        for color, strength in (([1, 0.8, 0.2], 40), ([6, 3, 0], 1), ([0.5, 0.5, 0.5], 12)):
            factor, extension = gltfmat.emission(color, strength)
            self.assertLessEqual(max(factor), 1)
            self.assertAlmostEqual(max(factor), 1)
            radiance = [f * extension["emissiveStrength"] for f in factor]
            for got, want in zip(radiance, (c * strength for c in color)):
                self.assertAlmostEqual(got, want)

    def test_negative_emission_is_refused(self):
        with self.assertRaises(ValueError):
            gltfmat.emission([-1, 0, 0], 1)


class TransformTests(unittest.TestCase):
    def test_identity_mapping_writes_nothing(self):
        self.assertIsNone(gltfmat.texture_transform((0, 0, 0), 0, (1, 1, 1)))

    def test_matches_blender_point_mapping_through_the_v_flip(self):
        for location, rotation, scale in (((0.25, -0.5), 0, (3, 2)), ((0.1, 0.2), 0.7, (2, 4)), ((0, 0), -1.2, (0.5, 1))):
            transform = gltfmat.texture_transform(location, rotation, scale)
            offset, size = transform["offset"], transform["scale"]
            angle = transform.get("rotation", 0)
            for u, v in ((0, 0), (1, 0), (0.3, 0.8), (1, 1)):
                # Blender: location + Rz(rotation) * (scale * uv), v up.
                x, y = u * scale[0], v * scale[1]
                want = (location[0] + x * math.cos(rotation) - y * math.sin(rotation), location[1] + x * math.sin(rotation) + y * math.cos(rotation))
                # glTF: v flipped on the way in and out; uv' = offset + R(rotation) * (scale * uv).
                gu, gv = u * size[0], (1 - v) * size[1]
                got = (offset[0] + gu * math.cos(angle) + gv * math.sin(angle), offset[1] - gu * math.sin(angle) + gv * math.cos(angle))
                self.assertAlmostEqual(got[0], want[0])
                self.assertAlmostEqual(1 - got[1], want[1])


if __name__ == "__main__":
    unittest.main()
