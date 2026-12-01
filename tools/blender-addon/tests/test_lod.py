import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("margo_lod", Path(__file__).parents[1] / "lod.py")
lod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lod)


class Groups(unittest.TestCase):
    def test_levels_group_by_name_in_number_order(self):
        # Node ids are in export order, which need not be level order.
        groups, hidden = lod.lod_groups([("Pine_LOD2", 5, 0.05), ("Rock", 0, None), ("Pine_LOD0", 3, 0.5), ("Pine_LOD1", 4, 0.2)])
        self.assertEqual(groups, {3: ([4, 5], [0.5, 0.2, 0.05])})
        self.assertEqual(hidden, {4, 5})

    def test_coverage_is_optional_and_two_groups_stay_apart(self):
        groups, hidden = lod.lod_groups([("A_LOD0", 0, None), ("A_LOD1", 1, None), ("B_LOD0", 2, None), ("B_LOD1", 3, None), ("B_LOD2", 4, None)])
        self.assertEqual(groups, {0: ([1], None), 2: ([3, 4], None)})
        self.assertEqual(hidden, {1, 3, 4})

    def test_a_lone_lod0_and_plain_names_are_ordinary_objects(self):
        self.assertEqual(lod.lod_groups([("Solo_LOD0", 0, None), ("Tree.001", 1, None), ("X_LODa", 2, None)]), ({}, set()))

    def test_bad_groups_say_what_to_fix(self):
        for levels, message in (
            ([("A_LOD0", 0, None), ("A_LOD2", 1, None)], "no gap"),
            ([("A_LOD1", 0, None), ("A_LOD2", 1, None)], "no gap"),
            ([("A_LOD0", 0, 0.5), ("A_LOD1", 1, None)], "every level or on none"),
            ([("A_LOD0", 0, 0.2), ("A_LOD1", 1, 0.5)], "decrease"),
            ([("A_LOD0", 0, 1.5), ("A_LOD1", 1, 0.5)], "decrease"),
            ([("A_LOD0", 0, 0.5), ("A_LOD1", 1, 0.5)], "decrease"),
            ([("A_LOD0", 0, 0.5), ("A_LOD1", 1, float("nan"))], "decrease"),
        ):
            with self.assertRaisesRegex(ValueError, message):
                lod.lod_groups(levels)


if __name__ == "__main__":
    unittest.main()
