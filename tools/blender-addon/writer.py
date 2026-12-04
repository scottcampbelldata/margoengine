"""Dependency-free .margo writer (version 1, or version 2 above 256 MiB); see packages/blender/FORMAT.md."""
from array import array
import json
import os
import struct
import sys
import tempfile
import zlib

V1_MAX_BYTES = 256 * 1024 * 1024  # version 1 (32-bit offsets) keeps older readers working up to here
MAX_BYTES = 8 * 1024 ** 3  # version 2 (64-bit offsets) up to here; the loader's own bound is the same
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def image_mime(data):
    """The MIME type of image bytes the loader decodes (PNG or JPEG), or None."""
    if data[:8] == PNG_SIGNATURE:
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    return None


def jpeg_size(data):
    """(width, height) of a JPEG from its first frame header, or None when it has none."""
    at = 2
    while at + 9 < len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        if marker == 0xFF:
            at += 1
        elif 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack_from(">HH", data, at + 5)
            return width, height
        elif marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            at += 2
        else:
            at += 2 + struct.unpack_from(">H", data, at + 2)[0]
    return None


def png_rgba8(data):
    """(width, height) when `data` is the non-interlaced 8-bit RGBA PNG the loader reads, else None."""
    if len(data) < 33 or data[:8] != PNG_SIGNATURE or data[12:16] != b"IHDR":
        return None
    width, height, depth, kind, _, _, interlace = struct.unpack_from(">IIBBBBB", data, 16)
    return (width, height) if (depth, kind, interlace) == (8, 6, 0) else None


def source_size(data):
    """(width, height) of an image the loader decodes as is (RGBA8 PNG or JPEG, at most 4096 a side), else None."""
    kind = image_mime(data)
    size = png_rgba8(data) if kind == "image/png" else jpeg_size(data) if kind else None
    return size if size and 0 < size[0] <= 4096 and 0 < size[1] <= 4096 else None


def png(width, height, rgba):
    if not 0 < width <= 4096 or not 0 < height <= 4096 or len(rgba) != width * height * 4:
        raise ValueError("Texture must be bounded RGBA8")

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b"".join(b"\0" + rgba[y * width * 4:(y + 1) * width * 4] for y in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def plan(document, geometry, images=(), animation=b"", data=b"", vdbs=()):
    """`animation` holds the animated scene's skins, morph targets and keyframes; bufferViews name it as `section: "data"`.
    `data` holds the Float32 curve and point attributes the manifest's `curves` and `pointClouds` view, and `vdbs` the
    OpenVDB file of each of its `volumes`, by the index each volume's `section` gives."""
    sections = [(1, b"", 0)]
    shared = {}

    def add(kind, data, flags=0):
        data = bytes(data)
        key = (kind, flags, data)
        if key not in shared:
            shared[key] = len(sections)
            sections.append((kind, data, flags))
        return shared[key]

    doc = dict(document)
    doc["asset"] = {"version": "2.0", "generator": "margo-blender 1.0.0"}
    fields = doc.pop("meshes", None) or [{}] * len(geometry)
    if len(fields) != len(geometry):
        raise ValueError("Mesh fields must match the geometry")
    doc["meshes"] = []
    for mesh, field in zip(geometry, fields):
        primitives = []
        for primitive in mesh:
            vertex, index = primitive["vertices"], primitive["indices"]
            stride = primitive.get("stride", 80)
            if stride not in (24, 80) or len(vertex) < 3 * stride or len(vertex) % stride or not index or len(index) % 12:
                raise ValueError("Expected packed compact/PBR triangle geometry")
            vertex_count = len(vertex) // stride
            values = array("I")
            values.frombytes(index)
            if sys.byteorder != "little":
                values.byteswap()
            max_index = max(values)
            if vertex_count > 1_000_000 or max_index >= vertex_count:
                raise ValueError("Index exceeds bounded vertex count")
            index_format = 1 if max_index < 65536 else 2
            if index_format == 1:
                values = array("H", values)
                if sys.byteorder != "little":
                    values.byteswap()
                index = values.tobytes()
            record = {k: v for k, v in primitive.items() if k not in ("vertices", "indices", "stride")}
            record.update(vertices=add(2, vertex, int(stride == 24)), indices=add(3, index, index_format))
            primitives.append(record)
        if not primitives:
            raise ValueError("Mesh has no triangles")
        doc["meshes"].append(dict(field, primitives=primitives))
    # Sharing the binary section alone still makes readers budget and decode each image entry.
    # Textures can share a source image while keeping their own sampler and material references.
    unique_images = []
    section_sources = {}
    image_sources = []
    for image in images:
        section = add(4, image)
        if section not in section_sources:
            section_sources[section] = len(unique_images)
            unique_images.append({"section": section, "mimeType": image_mime(image) or "image/png"})
        image_sources.append(section_sources[section])
    doc["images"] = unique_images
    if len(unique_images) != len(image_sources) and "textures" in doc:
        textures = []
        for texture in doc["textures"]:
            if "source" in texture:
                source = texture["source"]
                if type(source) is not int or not 0 <= source < len(image_sources):
                    raise ValueError("Texture source outside the embedded image table")
                texture = dict(texture, source=image_sources[source])
            textures.append(texture)
        doc["textures"] = textures
    if animation:
        data_section = len(sections)
        sections.append((5, bytes(animation), 0))
        views = []
        for view in doc.get("bufferViews", ()):
            if view.get("section") != "data" or view.get("byteOffset", 0) + view["byteLength"] > len(animation):
                raise ValueError("Animation buffer view outside the data section")
            views.append(dict(view, section=data_section))
        doc["bufferViews"] = views
    elif any(key in doc for key in ("bufferViews", "accessors", "skins", "animations")):
        raise ValueError("Animated scene without a data section")
    shapes = any(doc.get(key) for key in ("curves", "pointClouds", "volumes"))
    if shapes and animation:
        raise ValueError("Curves, point clouds and volumes cannot share a file with animation data")
    if data or vdbs or shapes:
        if not shapes or len(data) % 4:
            raise ValueError("Curve and point data must come with the manifest records that view it")
        data_section = None
        if data:
            data_section = len(sections)
            sections.append((6, bytes(data), 0))
        for kind in ("curves", "pointClouds"):
            records = []
            for record in doc.get(kind, ()):
                count = record["count"]
                for view in record["attributes"].values():
                    if data_section is None or view["byteOffset"] % 4 or view["byteOffset"] + count * view["components"] * 4 > len(data):
                        raise ValueError("Curve or point attribute outside the data section")
                records.append(dict(record, section=data_section))
            if records:
                doc[kind] = records
        volumes = []
        for record in doc.get("volumes", ()):
            if not 0 <= record["section"] < len(vdbs) or not vdbs[record["section"]]:
                raise ValueError("Volume without its OpenVDB file")
            volumes.append(dict(record, section=len(sections)))
            sections.append((7, bytes(vdbs[record["section"]]), 0))
        if volumes:
            doc["volumes"] = volumes
    manifest = json.dumps(doc, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    if len(manifest) > 1024 * 1024 or not 3 <= len(sections) <= 4096:
        raise ValueError(".margo manifest/section budget exceeded")
    sections[0] = (1, manifest, 0)
    # Version 1 while the file fits 256 MiB; version 2 widens each table row to 24 bytes with 64-bit offset and size.
    padded = [-(-len(data) // 4) * 4 for _, data, _ in sections]
    version = 1 if 64 + 16 * len(sections) + sum(padded) <= V1_MAX_BYTES else 2
    row = 16 if version == 1 else 24
    total = 64 + row * len(sections) + sum(padded)
    if total > MAX_BYTES:
        raise ValueError(".margo exceeds 8 GiB; split the scene")
    offset = 64 + row * len(sections)
    table = []
    for (kind, data, flags), size in zip(sections, padded):
        table.append(struct.pack("<4I", kind, offset, len(data), flags) if version == 1
                     else struct.pack("<2I2Q", kind, flags, offset, len(data)))
        offset += size
    flag = 1 if animation else 2 if shapes else 0
    header = struct.pack("<16I", 0x4F47524D, version, total & 0xFFFFFFFF, len(sections), 64, flag, 80, total >> 32, *([0] * 8))
    return [header, *table], [data for _, data, _ in sections]


def encode(document, geometry, images=(), animation=b"", data=b"", vdbs=()):
    """The whole file as bytes (tests and small scenes); `write` streams it instead."""
    head, payload = plan(document, geometry, images, animation, data, vdbs)
    return b"".join(head) + b"".join(p + b"\0" * (-len(p) % 4) for p in payload)


def write(path, document, geometry, images=(), animation=b"", data=b"", vdbs=()):
    """Writes atomically, section by section, so a multi-GiB file never exists twice in memory."""
    head, payload = plan(document, geometry, images, animation, data, vdbs)
    destination = os.path.abspath(path)
    temporary = None
    size = 0
    try:
        with tempfile.NamedTemporaryFile(dir=os.path.dirname(destination), delete=False) as output:
            temporary = output.name
            for part in head:
                size += output.write(part)
            for part in payload:
                size += output.write(part)
                size += output.write(b"\0" * (-len(part) % 4))
        os.replace(temporary, destination)
    finally:
        if temporary and os.path.exists(temporary):
            os.unlink(temporary)
    return size
