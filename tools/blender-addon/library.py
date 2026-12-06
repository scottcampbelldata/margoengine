"""Library assets from Blender: the pure Python of the add-on's library export (no Blender needed, so
tests/test_library.py runs it anywhere).

An asset folder holds its .glb parts, its ``asset.json`` (``@margoengine/scenes/library`` ``parseAssetManifest``: the
manifest and its ``meta``) and, for a rail vehicle, its ``rail-spec.json`` (``@margoengine/physics/rail``
``readRailSpec``). Contact intent and joints travel as ``margo:`` custom properties on the objects, which Blender's glTF
exporter writes as node extras (packages/blender/FORMAT.md, "Contact intent"). Nothing here derives contact points,
bakes motion or picks one film's values: the engine does that from the declarations (FORMAT.md, "Library assets").

The export gate is ``tools/asset-gate.mjs`` in the Margo checkout, run by ``run_gate``; a gate that cannot run is a
refusal, never a pass (AGENTS.md, "Every mandatory gate fails closed").
"""
import json
import os
import re
import struct
import subprocess

CONTACT_MODES = ("fixed", "supported", "attached", "embedded", "rolling", "dynamic")
JOINTS = ("slide", "hinge")
# @margoengine/physics/soft FABRICS: the woven fabrics a cloth part may name.
FABRICS = ("cottonShirting", "woolGabardine", "silk", "canvas", "sailcloth")
# @margoengine/scenes/library RAIL_KINDS, MAINTENANCE_PRESETS and ASSET_LICENCES (the gate checks the same lists).
RAIL_KINDS = ("locomotive", "tender", "railcar", "tram", "coach", "sleeper", "dining", "baggage", "mail", "caboose",
              "boxcar", "hopper", "gondola", "flatcar", "tank-car", "stock-car")
MAINTENANCE_PRESETS = ("derelict", "poor", "fair", "good", "museum")
LICENCES = ("CC0-1.0", "CC-BY-4.0", "CC-BY-3.0")
# Every intent tag the export writes, cleared before it writes the current ones so a removed setting leaves nothing.
INTENT_TAGS = ("margo:collider", "margo:contact", "margo:contactTarget", "margo:contactTargetModel",
               "margo:contactTargetSurface", "margo:contactSurface", "margo:contactFaces", "margo:joint",
               "margo:jointAxis", "margo:jointRange", "margo:jointGuide", "margo:cloth")
SAFE_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def lod_name(base, level):
    """The name of level ``level`` of ``base``: ``<base>_lod<level>``, the names ``lodSwitch`` groups."""
    return f"{base}_lod{int(level)}"


def default_seed(asset_id):
    """The imperfection seed of an asset id: FNV-1a 32-bit over its UTF-8 bytes (Fowler, Noll and Vo,
    http://www.isthe.com/chongo/tech/comp/fnv/), so one id always gives one seed and two ids almost never share one."""
    h = 0x811C9DC5
    for byte in asset_id.encode("utf-8"):
        h = ((h ^ byte) * 0x01000193) & 0xFFFFFFFF
    return h


def slug(text):
    """A library id from any name: lower case, runs of other characters as one dash, no dash at either end."""
    s = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")
    if not s:
        raise ValueError(f"'{text}' gives no library id: use letters or digits")
    return s


def contact_tags(intent):
    """The ``margo:`` custom properties of one object's intent (a dict: mode, target, target_model, target_surface,
    faces, joint, axis, range, guide, cloth). Raises ValueError naming what to fix, as the engine would at load."""
    mode = intent.get("mode")
    if mode not in CONTACT_MODES:
        raise ValueError(f"contact mode '{mode}' is not one of {', '.join(CONTACT_MODES)}")
    tags = {"margo:collider": "mesh", "margo:contact": mode}
    receivers = [k for k in ("target", "target_surface") if intent.get(k)] + (["terrain"] if intent.get("target_model") == "terrain" else [])
    if mode in ("supported", "attached"):
        if len(receivers) != 1:
            raise ValueError(f"a {mode} part names exactly one receiver (an object, a surface class or the terrain), not {len(receivers)}")
    elif mode == "embedded":
        if intent.get("target") or intent.get("target_surface"):
            raise ValueError("an embedded part is rooted in the terrain and names no other receiver")
        tags["margo:contactTargetModel"] = "terrain"
    elif mode == "rolling":
        if not intent.get("surface"):
            raise ValueError("a rolling part names the surface class it rolls on (margo:contactSurface, for example rail)")
        tags["margo:contactSurface"] = intent["surface"]
    elif receivers:
        raise ValueError(f"a {mode} part names no receiver")
    if intent.get("target"):
        tags["margo:contactTarget"] = intent["target"]
    if intent.get("target_surface"):
        tags["margo:contactTargetSurface"] = intent["target_surface"]
    if intent.get("target_model"):
        tags["margo:contactTargetModel"] = intent["target_model"]
    if intent.get("faces"):
        tags["margo:contactFaces"] = intent["faces"]
    joint = intent.get("joint")
    if joint:
        if joint not in JOINTS:
            raise ValueError(f"joint '{joint}' is not slide or hinge")
        if mode not in ("supported", "attached"):
            raise ValueError(f"a moving part keeps a supported or attached contact over its travel, not {mode}")
        axis, (low, high) = intent.get("axis"), intent.get("range", (0, 0))
        if axis not in (0, 1, 2):
            raise ValueError("a joint axis is 0, 1 or 2: the part's local X, Y or Z (glTF axes)")
        if not low < high:
            raise ValueError(f"a joint range runs from a lower to a higher value, not {low} to {high}")
        tags.update({"margo:joint": joint, "margo:jointAxis": axis, "margo:jointRange": [float(low), float(high)]})
        if intent.get("guide"):
            tags["margo:jointGuide"] = intent["guide"]
    if intent.get("cloth"):
        if intent["cloth"] not in FABRICS:
            raise ValueError(f"cloth '{intent['cloth']}' is not a fabric of FABRICS ({', '.join(FABRICS)})")
        tags["margo:cloth"] = intent["cloth"]
    return tags


def words(text):
    """A comma-separated list as distinct trimmed entries, in order."""
    out = []
    for w in str(text or "").split(","):
        w = w.strip()
        if w and w not in out:
            out.append(w)
    return out


def manifest(asset_id, parts, kind, cls="", power="", era=(0, 0), region="", owner="", gauge="", coupler="",
             skins="", tags="", spec=None, source=None, seed=None, maintenance="fair", service_years=None):
    """The ``asset.json`` of an exported asset. ``era`` is (from, to) years, 0 for unset; ``skins`` and ``tags`` are
    comma lists; a rail ``kind`` needs ``gauge``, ``coupler`` and ``spec`` (the spec file's name in the folder).
    ``seed`` defaults to ``default_seed(asset_id)``. Raises ValueError for what ``parseAssetManifest`` would refuse."""
    if not SAFE_ID.match(asset_id or ""):
        raise ValueError(f"asset id '{asset_id}' must be lower-case letters, digits and dashes")
    kind = (kind or "").strip()
    if not kind or kind != kind.lower():
        raise ValueError("give the asset a lower-case kind (prop, coach, locomotive, ...)")
    meta = {"kind": kind}
    for key, value in (("class", cls), ("power", power), ("region", region), ("owner", owner), ("coupler", coupler)):
        if str(value or "").strip():
            meta[key] = str(value).strip()
    start, end = (int(era[0] or 0), int(era[1] or 0))
    if start or end:
        start, end = start or end, end or start
        if start > end:
            raise ValueError(f"era runs from {start} to {end}: give the earlier year first")
        meta["era"] = start if start == end else [start, end]
    if str(gauge or "").strip():
        g = str(gauge).strip()
        try:
            meta["gauge"] = float(g)
        except ValueError:
            meta["gauge"] = g
    if words(skins):
        meta["skins"] = words(skins)
    if words(str(tags or "").lower()):
        meta["tags"] = words(str(tags).lower())
    if kind in RAIL_KINDS:
        missing = [n for n, v in (("gauge", meta.get("gauge")), ("coupler", meta.get("coupler")), ("spec", spec)) if not v]
        if missing:
            raise ValueError(f"a rail vehicle ({kind}) needs its {', '.join(missing)}")
    if spec:
        meta["spec"] = spec
    if source:
        if source.get("licence") not in LICENCES:
            raise ValueError(f"licence '{source.get('licence')}' is not one the library accepts ({', '.join(LICENCES)})")
        meta["source"] = {k: source[k] for k in ("title", "author", "url", "licence")}
    if maintenance not in MAINTENANCE_PRESETS:
        raise ValueError(f"maintenance '{maintenance}' is not one of {', '.join(MAINTENANCE_PRESETS)}")
    meta["imperfection"] = {"seed": default_seed(asset_id) if seed is None else int(seed) & 0xFFFFFFFF, "maintenance": maintenance}
    if service_years is not None:
        meta["imperfection"]["serviceYears"] = float(service_years)
    return {"format": "margo-asset", "version": 1, "id": asset_id, "parts": list(parts), "meta": meta}


def rail_spec_template(gauge, vehicles):
    """A margo-rail-spec version 2 skeleton for ``vehicles`` (node names) to fill in: every value needs its value, unit,
    kind (measured, geometry, typical or assumed) and source or reasoning (docs/vehicle-library.md, the spec file)."""
    return {"format": "margo-rail-spec", "version": 2, "railway": "", "fictional": False, "statement": "",
            "gauge": {"value": gauge, "unit": "", "kind": "measured", "source": ""},
            "sources": {}, "vehicles": {v: {"modelledOn": "", "values": {}, "missing": []} for v in vehicles}}


def gate_command(repo, folder, node="node", certify=True):
    """The command line of the export gate on ``folder``."""
    return [node, os.path.join(repo, "tools", "asset-gate.mjs"), folder, *(["--certify"] if certify else [])]


def run_gate(repo, folder, node="node", timeout=600, run=subprocess.run):
    """Runs the gate on ``folder``: returns (passed, report text). Fails closed: no checkout, no node, a timeout, a
    signal or any exit but 0 is a refusal with the reason."""
    if not repo or not os.path.isfile(os.path.join(repo, "tools", "asset-gate.mjs")):
        return False, f"NOT RUN: no Margo checkout with tools/asset-gate.mjs at '{repo}'; set the add-on's Margo checkout or MARGO_REPO"
    try:
        done = run(gate_command(repo, folder, node), cwd=repo, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError:
        return False, f"NOT RUN: node ('{node}') was not found; install Node.js or set MARGO_NODE"
    except subprocess.TimeoutExpired:
        return False, f"NOT RUN: the gate did not finish within {timeout} s"
    text = (done.stdout or "") + (done.stderr or "")
    if done.returncode == 0:
        return True, text
    verdict = {1: "FAIL", 2: "NOT RUN"}.get(done.returncode, f"NOT RUN (exit {done.returncode})")
    return False, f"{verdict}\n{text}"


def write_json(path, data):
    with open(path, "w", encoding="utf-8", newline="\n") as file:
        json.dump(data, file, indent=2)
        file.write("\n")


def strip_extras(glb_path, keys):
    """Removes `keys` from every extras object of the .glb at `glb_path` (nodes, meshes, materials, scenes, the file):
    the add-on's own settings, which the glTF exporter writes with export_extras because Blender keeps them as ID
    properties. Returns how many it removed. The binary chunk is kept byte for byte."""
    data = bytearray(open(glb_path, "rb").read())
    magic, version, _ = struct.unpack_from("<4sII", data, 0)
    length, kind = struct.unpack_from("<I4s", data, 12)
    if magic != b"glTF" or version != 2 or kind != b"JSON":
        raise ValueError(f"{glb_path} is not a glTF 2.0 binary")
    doc = json.loads(data[20:20 + length])
    removed = 0

    def walk(value):
        nonlocal removed
        if isinstance(value, dict):
            extras = value.get("extras")
            if isinstance(extras, dict):
                for key in keys:
                    removed += extras.pop(key, None) is not None
                if not extras:
                    del value["extras"]
            for child in value.values():
                walk(child)
        elif isinstance(value, list):
            for child in value:
                walk(child)

    walk(doc)
    if removed:
        text = json.dumps(doc, separators=(",", ":")).encode("utf-8")
        text += b" " * (-len(text) % 4)
        rest = bytes(data[20 + length:])
        out = struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + len(rest)) + struct.pack("<I4s", len(text), b"JSON") + text + rest
        with open(glb_path, "wb") as file:
            file.write(out)
    return removed
