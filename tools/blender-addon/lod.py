"""Level-of-detail groups for the .margo export: objects named `<name>_LOD0`, `<name>_LOD1`, ... become one MSFT_lod node.

Convention (packages/blender/README.md, "Levels of detail"): LOD0 is the finest. An optional custom property
`margo:lod_coverage` on every level of a group (a number from above 0 to 1, decreasing) is the screen coverage below
which that level hands over to the next coarser one; the last level's value is where the object stops drawing. Written
as `extensions.MSFT_lod.ids` on the LOD0 node and `extras.MSFT_screencoverage` (KhronosGroup glTF, extensions/2.0/Vendor/MSFT_lod).
Pure Python, no Blender: the exporter passes in names, node ids and property values.
"""
import math
import re

PATTERN = re.compile(r"^(.+)_LOD(\d+)$")


def lod_groups(levels):
    """levels: (object name, node id, `margo:lod_coverage` or None) per exported mesh node.

    Returns (groups, hidden): groups maps each LOD0 node id to ([ids of LOD1, LOD2, ...], coverage list or None); hidden
    is the set of the level nodes that are not LOD0 (the file keeps them out of the scene roots, the loader hides them).
    A name without `_LOD<n>` is no level; a lone `_LOD0` is a plain object.
    """
    found = {}
    for name, node, coverage in levels:
        match = PATTERN.match(name)
        if match:
            found.setdefault(match.group(1), []).append((int(match.group(2)), name, node, coverage))
    groups, hidden = {}, set()
    for base, members in sorted(found.items()):
        members.sort()
        numbers = [m[0] for m in members]
        if len(members) == 1 and numbers == [0]:
            continue
        if numbers != list(range(len(members))):
            raise ValueError(f"LOD group '{base}': levels must be _LOD0, _LOD1, ... with no gap or repeat (found {', '.join(m[1] for m in members)})")
        given = [m[3] for m in members]
        coverage = None
        if any(v is not None for v in given):
            if any(v is None for v in given):
                raise ValueError(f"LOD group '{base}': set margo:lod_coverage on every level or on none")
            coverage = [float(v) for v in given]
            if any(not math.isfinite(v) or not 0 < v <= 1 for v in coverage) or any(b >= a for a, b in zip(coverage, coverage[1:])):
                raise ValueError(f"LOD group '{base}': margo:lod_coverage must decrease from LOD0 down, each above 0 and at most 1 (got {coverage})")
        ids = [m[2] for m in members[1:]]
        groups[members[0][2]] = (ids, coverage)
        hidden.update(ids)
    return groups, hidden
