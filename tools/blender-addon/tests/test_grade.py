import importlib.util
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("margo_grade", Path(__file__).parents[1] / "grade.py")
grade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(grade)

GRANITE = np.array([0.75 * 0.2709, 0.75 * 0.224, 0.75 * 0.1869])


def atlas(width=96, height=96, empty=1 / 3, seed=7):
    """A scan-like atlas: one rectangular island of brown, uneven rock, the rest black gutter."""
    rng = np.random.default_rng(seed)
    island = int(round(width * (1 - empty)))
    tri = np.array([[[0, 0], [island / width, 0], [island / width, 1]], [[0, 0], [island / width, 1], [0, 1]]])
    y, x = np.mgrid[0:height, 0:width]
    light = 0.5 + 0.45 * np.sin(x / 9.0) * np.cos(y / 11.0)  # blotches: slow, strong changes
    grain = rng.uniform(0.85, 1.15, (height, width))
    lin = (light * grain)[..., None] * np.array([0.048, 0.032, 0.015]) * 4
    px = np.zeros((height * width, 4), dtype=np.float32)
    px[:, :3] = grade.to_srgb(lin).reshape(-1, 3)
    px[:, 3] = 1
    mask = grade.uv_coverage(tri, width, height)
    px[~mask, :3] = 0
    return px, mask, tri


def block_cv(px, mask, width, height, size=16):
    lum = grade.to_linear(px[:, :3]) @ grade.LUMA
    means = []
    for by in range(0, height, size):
        for bx in range(0, width, size):
            idx = (np.arange(by, by + size)[:, None] * width + np.arange(bx, bx + size)).ravel()
            if mask[idx].all():
                means.append(lum[idx].mean())
    means = np.array(means)
    return means.std() / means.mean()


class CoverageTests(unittest.TestCase):
    def test_texel_centres_inside_a_triangle_are_covered(self):
        # Half of a 4 x 4 image under the diagonal (v below u): centres (x+0.5, y+0.5) with y <= x count, edge included.
        mask = grade.uv_coverage([[[0, 0], [1, 0], [1, 1]]], 4, 4).reshape(4, 4)
        expected = np.array([[x >= y for x in range(4)] for y in range(4)])
        np.testing.assert_array_equal(mask, expected)

    def test_winding_does_not_matter_and_degenerate_covers_nothing(self):
        a = grade.uv_coverage([[[0, 0], [1, 0], [1, 1]]], 8, 8)
        b = grade.uv_coverage([[[0, 0], [1, 1], [1, 0]]], 8, 8)
        np.testing.assert_array_equal(a, b)
        self.assertFalse(grade.uv_coverage([[[0, 0], [0.5, 0.5], [1, 1]]], 8, 8).any())

    def test_coordinates_outside_zero_to_one_repeat(self):
        shifted = grade.uv_coverage([[[1, 0], [1.5, 0], [1.5, 1]]], 8, 8)
        base = grade.uv_coverage([[[0, 0], [0.5, 0], [0.5, 1]]], 8, 8)
        np.testing.assert_array_equal(shifted, base)

    def test_bad_input_is_refused(self):
        with self.assertRaises(ValueError):
            grade.uv_coverage([[[0, 0], [1, 0], [np.nan, 1]]], 8, 8)
        with self.assertRaises(ValueError):
            grade.uv_coverage([[[0, 0], [1, 0], [1, 1]]], 0, 8)


class GradeTests(unittest.TestCase):
    def test_covered_texels_meet_the_target_with_a_third_of_the_atlas_empty(self):
        # KB-TREELINE-ROCKGRADE1: a whole-image mean left the covered rock 1.5 times its target.
        px, mask, _ = atlas()
        self.assertAlmostEqual(mask.mean(), 2 / 3, delta=0.02)
        out = grade.grade_albedo(px, 96, 96, GRANITE, mask, desaturate=0.5)
        np.testing.assert_allclose(grade.covered_mean(out, mask), GRANITE, rtol=2e-3)
        # The gutters are untouched.
        np.testing.assert_array_equal(out[~mask], px[~mask])

    def test_the_whole_image_mean_would_have_been_wrong(self):
        # The cause, kept as a check that the fixture shows it: the same grade over every texel overshoots.
        px, mask, _ = atlas()
        everything = np.ones_like(mask)
        out = grade.grade_albedo(px, 96, 96, GRANITE, everything, desaturate=0.5)
        ratio = grade.covered_mean(out, mask) / GRANITE
        self.assertTrue(np.all(ratio > 1.4), ratio)

    def test_flatten_evens_out_blotches_and_keeps_the_mean(self):
        px, mask, _ = atlas()
        plain = grade.grade_albedo(px, 96, 96, GRANITE, mask, desaturate=0.5)
        flat = grade.grade_albedo(px, 96, 96, GRANITE, mask, desaturate=0.5, flatten=0.6, radius=6)
        np.testing.assert_allclose(grade.covered_mean(flat, mask), GRANITE, rtol=2e-3)
        before, after = block_cv(plain, mask, 96, 96), block_cv(flat, mask, 96, 96)
        self.assertLess(after, 0.6 * before, (before, after))
        # Fine grain stays: neighbouring texels still differ.
        lum = grade.to_linear(flat[:, :3]) @ grade.LUMA
        row = lum.reshape(96, 96)[40, 2:60]
        self.assertGreater(np.abs(np.diff(row)).mean() / row.mean(), 0.04)

    def test_desaturate_zero_keeps_hue_ratios(self):
        px, mask, _ = atlas()
        out = grade.grade_albedo(px, 96, 96, GRANITE, mask)
        np.testing.assert_allclose(grade.covered_mean(out, mask), GRANITE, rtol=2e-3)

    def test_bad_input_is_refused(self):
        px, mask, _ = atlas()
        for kwargs in ({"target": (0, 0.2, 0.2)}, {"target": (0.2, 0.2)}, {"desaturate": 1.5}, {"flatten": -0.1}):
            args = {"target": GRANITE, **kwargs}
            with self.assertRaises(ValueError):
                grade.grade_albedo(px, 96, 96, args.pop("target"), mask, **args)
        with self.assertRaises(ValueError):
            grade.grade_albedo(px, 96, 96, GRANITE, np.zeros_like(mask))
        with self.assertRaises(ValueError):
            grade.grade_albedo(px[:-1], 96, 96, GRANITE, mask)


class BakedLightTests(unittest.TestCase):
    def test_light_that_follows_the_normal_is_removed_and_the_texture_kept(self):
        rng = np.random.default_rng(3)
        n = rng.normal(size=(4096, 3))
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        albedo = 0.3 * rng.uniform(0.8, 1.2, 4096)  # the material's own grain
        light = np.clip(0.35 + 0.65 * (n @ np.array([0.3, 0.4, 0.866])), 0, None) + 0.15  # a key light and fill, baked in
        px = np.ones((4096, 4), dtype=np.float32)
        px[:, :3] = grade.to_srgb((albedo * light)[:, None] * np.ones(3))
        mask = np.ones(4096, dtype=bool)
        mask[:64] = False  # gutter
        px[:64, :3] = 0
        out, strength, explained = grade.remove_baked_light(px, n, mask)
        lum = grade.to_linear(out[mask, :3]) @ grade.LUMA
        before = grade.to_linear(px[mask, :3]) @ grade.LUMA
        corr = lambda a: abs(np.corrcoef(a, n[mask] @ np.array([0.3, 0.4, 0.866]))[0, 1])  # noqa: E731
        self.assertGreater(corr(before), 0.8)
        self.assertLess(corr(lum), 0.15)
        self.assertGreater(strength, 3)
        self.assertGreater(explained, 0.9)
        # The grain survives: what is left is the albedo times one constant, up to the clamp at the dark side.
        ratio = lum / albedo[mask]
        self.assertLess(np.median(np.abs(ratio / np.median(ratio) - 1)), 0.08)
        self.assertAlmostEqual(lum.mean() / before.mean(), 1, delta=0.15)
        np.testing.assert_array_equal(out[:64], px[:64])

    def test_an_evenly_lit_map_is_left_alone_and_bad_input_refused(self):
        rng = np.random.default_rng(5)
        n = rng.normal(size=(512, 3))
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        px = np.full((512, 4), 0.5, dtype=np.float32)
        out, strength, explained = grade.remove_baked_light(px, n, np.ones(512, dtype=bool))
        self.assertAlmostEqual(strength, 1, places=5)
        self.assertEqual(explained, 1)
        np.testing.assert_allclose(out, px, atol=1e-5)
        with self.assertRaisesRegex(ValueError, "one entry per texel"):
            grade.remove_baked_light(px, n[:10], np.ones(512, dtype=bool))
        with self.assertRaisesRegex(ValueError, "fewer than 9"):
            grade.remove_baked_light(px, n, np.zeros(512, dtype=bool))

    def test_light_that_does_not_follow_the_normal_is_reported_as_left_in(self):
        # KB-ADDON-DELIGHT1: a glowing part lit its neighbour in the bake; the fit explained 23% of the light and the
        # cleanup still reported it removed. Light varying with position, not the normal, must show as unexplained.
        rng = np.random.default_rng(7)
        n = rng.normal(size=(4096, 3))
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        glow = np.repeat(rng.uniform(0.2, 1.0, 64), 64)  # 64 patches, each lit by what is beside it
        px = np.ones((4096, 4), dtype=np.float32)
        px[:, :3] = grade.to_srgb((0.3 * glow)[:, None] * np.ones(3))
        _, _, explained = grade.remove_baked_light(px, n, np.ones(4096, dtype=bool))
        self.assertLess(explained, 0.1)


if __name__ == "__main__":
    unittest.main()
