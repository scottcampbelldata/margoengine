import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("margo_library", Path(__file__).parents[1] / "library.py")
library = importlib.util.module_from_spec(spec)
spec.loader.exec_module(library)


class ContactTags(unittest.TestCase):
    def test_each_mode_writes_the_format_tags(self):
        self.assertEqual(library.contact_tags({"mode": "supported", "target": "floor"}),
                         {"margo:collider": "mesh", "margo:contact": "supported", "margo:contactTarget": "floor"})
        self.assertEqual(library.contact_tags({"mode": "supported", "target_model": "terrain"})["margo:contactTargetModel"], "terrain")
        self.assertEqual(library.contact_tags({"mode": "embedded"})["margo:contactTargetModel"], "terrain")
        self.assertEqual(library.contact_tags({"mode": "rolling", "surface": "rail"})["margo:contactSurface"], "rail")
        self.assertEqual(library.contact_tags({"mode": "fixed"}), {"margo:collider": "mesh", "margo:contact": "fixed"})

    def test_a_joint_and_a_cloth(self):
        tags = library.contact_tags({"mode": "attached", "target": "frame", "joint": "slide", "axis": 1, "range": (-0.45, 0), "guide": "runner", "cloth": ""})
        self.assertEqual((tags["margo:joint"], tags["margo:jointAxis"], tags["margo:jointRange"], tags["margo:jointGuide"]), ("slide", 1, [-0.45, 0.0], "runner"))
        self.assertEqual(library.contact_tags({"mode": "attached", "target": "rod", "cloth": "woolGabardine"})["margo:cloth"], "woolGabardine")

    def test_what_the_engine_would_refuse_is_refused_here(self):
        for intent, text in (
            ({"mode": "resting"}, "not one of"),
            ({"mode": "supported"}, "exactly one receiver"),
            ({"mode": "attached", "target": "a", "target_surface": "floor"}, "exactly one receiver"),
            ({"mode": "embedded", "target": "rock"}, "rooted in the terrain"),
            ({"mode": "rolling"}, "surface class"),
            ({"mode": "fixed", "target": "x"}, "names no receiver"),
            ({"mode": "attached", "target": "f", "joint": "twist"}, "slide or hinge"),
            ({"mode": "fixed", "joint": "hinge", "axis": 0, "range": (0, 1)}, "supported or attached"),
            ({"mode": "attached", "target": "f", "joint": "hinge", "axis": 3, "range": (0, 1)}, "axis is 0, 1 or 2"),
            ({"mode": "attached", "target": "f", "joint": "hinge", "axis": 2, "range": (1, 0)}, "lower to a higher"),
            ({"mode": "attached", "target": "rod", "cloth": "denim"}, "FABRICS"),
        ):
            with self.assertRaisesRegex(ValueError, text):
                library.contact_tags(intent)


class Manifest(unittest.TestCase):
    def test_a_prop_gets_its_seed_from_its_id(self):
        m = library.manifest("crate-a", ["crate-a.glb"], "prop", tags="Crate, wood, crate", era=(1890, 0))
        self.assertEqual(m["meta"], {"kind": "prop", "era": 1890, "tags": ["crate", "wood"],
                                     "imperfection": {"seed": library.default_seed("crate-a"), "maintenance": "fair"}})
        self.assertEqual(library.default_seed("a"), 0xE40C292C)  # FNV-1a 32 test vector for "a"

    def test_a_rail_vehicle_needs_gauge_coupler_and_spec(self):
        m = library.manifest("rhb-b", ["rhb-b.glb"], "coach", gauge="metre", coupler="buffers-chain", spec="rail-spec.json", era=(1929, 1960), skins="green,red")
        self.assertEqual((m["meta"]["gauge"], m["meta"]["spec"], m["meta"]["era"], m["meta"]["skins"]), ("metre", "rail-spec.json", [1929, 1960], ["green", "red"]))
        self.assertEqual(library.manifest("x", ["x.glb"], "coach", gauge="1.435", coupler="knuckle", spec="s.json")["meta"]["gauge"], 1.435)
        with self.assertRaisesRegex(ValueError, "needs its coupler, spec"):
            library.manifest("x", ["x.glb"], "coach", gauge="metre")

    def test_refusals_name_the_field(self):
        for kwargs, text in (
            ({"asset_id": "Crate A"}, "lower-case"),
            ({"kind": "Prop"}, "lower-case kind"),
            ({"era": (1960, 1929)}, "earlier year first"),
            ({"maintenance": "shiny"}, "maintenance"),
            ({"source": {"title": "t", "author": "a", "url": "u", "licence": "CC-BY-SA-4.0"}}, "licence"),
        ):
            args = {"asset_id": "crate", "parts": ["crate.glb"], "kind": "prop", **kwargs}
            with self.assertRaisesRegex(ValueError, text):
                library.manifest(**args)

    def test_lod_names_and_slugs(self):
        self.assertEqual(library.lod_name("crate", 2), "crate_lod2")
        self.assertEqual(library.slug("Old Barrel (CC0) v2"), "old-barrel-cc0-v2")
        with self.assertRaises(ValueError):
            library.slug("---")


class Gate(unittest.TestCase):
    def test_the_gate_fails_closed(self):
        with tempfile.TemporaryDirectory() as repo:
            passed, report = library.run_gate(repo, "x")
            self.assertFalse(passed)
            self.assertIn("NOT RUN: no Margo checkout", report)
            (Path(repo) / "tools").mkdir()
            (Path(repo) / "tools" / "asset-gate.mjs").write_text("")

            def answer(code=None, error=None):
                def run(*args, **kwargs):
                    if error:
                        raise error
                    return subprocess.CompletedProcess(args, code, "out", "err")
                return run

            self.assertEqual(library.run_gate(repo, "x", run=answer(0)), (True, "outerr"))
            self.assertTrue(library.run_gate(repo, "x", run=answer(1))[1].startswith("FAIL"))
            self.assertTrue(library.run_gate(repo, "x", run=answer(2))[1].startswith("NOT RUN"))
            self.assertIn("exit -9", library.run_gate(repo, "x", run=answer(-9))[1])
            self.assertIn("not found", library.run_gate(repo, "x", run=answer(error=FileNotFoundError()))[1])
            self.assertIn("did not finish", library.run_gate(repo, "x", run=answer(error=subprocess.TimeoutExpired("node", 1)))[1])
            self.assertEqual(library.gate_command(repo, "f", "n")[-2:], ["f", "--certify"])


class StripExtras(unittest.TestCase):
    def test_the_add_ons_settings_leave_the_glb_and_nothing_else_does(self):
        doc = {"asset": {"version": "2.0"}, "scenes": [{"nodes": [0], "extras": {"margo_asset": {"kind": "prop"}}}],
               "nodes": [{"name": "crate_lod0", "extras": {"margo:contact": "supported", "margo_intent": {"mode": 2}}}]}
        text = json.dumps(doc).encode() + b"  "
        text += b" " * (-len(text) % 4)
        binary = struct.pack("<I4s", 8, b"BIN\0") + bytes(range(8))
        glb = struct.pack("<4sII", b"glTF", 2, 20 + len(text) + len(binary)) + struct.pack("<I4s", len(text), b"JSON") + text + binary
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "a.glb"
            path.write_bytes(glb)
            self.assertEqual(library.strip_extras(path, ("margo_intent", "margo_asset")), 2)
            data = path.read_bytes()
            total, length = struct.unpack_from("<I", data, 8)[0], struct.unpack_from("<I", data, 12)[0]
            self.assertEqual((total, length % 4), (len(data), 0))
            out = json.loads(data[20:20 + length])
            self.assertEqual(out["nodes"][0]["extras"], {"margo:contact": "supported"})
            self.assertNotIn("extras", out["scenes"][0])
            self.assertEqual(data[20 + length:], binary)
            self.assertEqual(library.strip_extras(path, ("margo_intent",)), 0)
            path.write_bytes(b"not a glb at all, twenty+ bytes")
            with self.assertRaises(ValueError):
                library.strip_extras(path, ("margo_intent",))


if __name__ == "__main__":
    unittest.main()
