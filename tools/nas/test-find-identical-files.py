import importlib.util
from pathlib import Path
import tempfile
import unittest

path = Path(__file__).with_name("find-identical-files.py")
spec = importlib.util.spec_from_file_location("nas_deduplication", path)
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)


class DedupeTest(unittest.TestCase):
    def test_matches_nested_duplicate_by_content(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            library = root / "library"
            library.mkdir()
            (library / "a").mkdir()
            (library / "z").mkdir()
            source = root / "outside"
            source.write_bytes(b"abc")
            new = root / "new"
            new.write_bytes(b"xyz")
            (library / "same_size").write_bytes(b"000")
            (library / "a" / "old").write_bytes(b"abc")
            (library / "z" / "late").write_bytes(b"abc")
            seen = scanner.find_identical(library, [{"source": str(source)}, {"source": str(new), "matched": "stale"}], 3)
            self.assertEqual(seen[0]["matched"], str(library / "a" / "old"))
            self.assertEqual(seen[0]["size"], 3)
            self.assertNotIn("matched", seen[1])

    def test_invalid_or_unavailable_inventory_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "source"
            source.write_bytes(b"abc")
            with self.assertRaises(FileNotFoundError):
                scanner.find_identical(root / "missing", [{"source": str(source)}], 2)
            with self.assertRaises(ValueError):
                scanner.find_identical(root, [], 2)


if __name__ == "__main__":
    unittest.main()