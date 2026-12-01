import importlib.util
from pathlib import Path
import unittest

import numpy as np

spec = importlib.util.spec_from_file_location("margo_meshdata", Path(__file__).parents[1] / "meshdata.py")
meshdata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(meshdata)


class Tangents(unittest.TestCase):
    def check(self, tangents, normals, signs):
        t, w = meshdata.unit_tangents(tangents, normals, signs)
        self.assertTrue(np.isfinite(t).all())
        np.testing.assert_allclose(np.linalg.norm(t, axis=1), 1, atol=1e-6)
        np.testing.assert_allclose(np.einsum("ij,ij->i", t, np.asarray(normals, dtype=np.float64)), 0, atol=1e-6)
        self.assertTrue(np.isin(w, (-1, 1)).all())
        return t, w

    def test_zero_tangents_become_unit_orthogonal_vectors(self):
        normals = [(0, 1, 0), (1, 0, 0), (0, 0, 1), (0.6, 0.8, 0), (0.57735, 0.57735, 0.57735)]
        self.check([(0, 0, 0)] * 5, normals, [0] * 5)

    def test_a_good_tangent_is_kept_and_a_skewed_one_is_made_orthogonal(self):
        t, w = self.check([(1, 0, 0), (1, 1, 0), (0, 3, 0)], [(0, 1, 0), (0, 1, 0), (0, 1, 0)], [1, -1, 0])
        np.testing.assert_allclose(t[0], (1, 0, 0), atol=1e-7)
        np.testing.assert_allclose(t[1], (1, 0, 0), atol=1e-7)
        self.assertEqual(w.tolist(), [1, -1, 1])
        self.assertLess(abs(np.dot(t[2], (0, 1, 0))), 1e-6)  # parallel to the normal: any orthogonal unit vector

    def test_non_finite_and_tiny_tangents_are_replaced(self):
        self.check([(np.nan, 0, 0), (np.inf, 1, 0), (1e-9, 0, 0)], [(0, 1, 0)] * 3, [1, 1, 1])

    def test_input_is_not_modified(self):
        tangents = np.zeros((2, 3), dtype=np.float32)
        meshdata.unit_tangents(tangents, [(0, 1, 0)] * 2, [0, 0])
        self.assertEqual(tangents.sum(), 0)


class Colors(unittest.TestCase):
    def test_point_colors_follow_each_corners_vertex(self):
        values = [(1, 0, 0, 1), (0, 1, 0, 0.5), (0, 0, 1, 1)]
        out = meshdata.vertex_colors(values, "POINT", np.array([2, 0, 1, 1]))
        np.testing.assert_array_equal(out, [values[2], values[0], values[1], values[1]])

    def test_corner_colors_are_kept_per_corner(self):
        values = np.arange(8, dtype=np.float32).reshape(2, 4) / 8
        np.testing.assert_array_equal(meshdata.vertex_colors(values.ravel(), "CORNER", np.array([0, 0])), values)

    def test_values_are_clamped_and_made_finite(self):
        out = meshdata.vertex_colors([(2, -1, np.nan, np.inf)], "CORNER", None)
        self.assertEqual(out.tolist(), [[1, 0, 0, 1]])


if __name__ == "__main__":
    unittest.main()
