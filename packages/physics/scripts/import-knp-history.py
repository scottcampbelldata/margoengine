"""Build the KNP documentary raster from the GOFER-Combined shape records."""

import argparse
from datetime import datetime
from hashlib import file_digest
import json
import math
from pathlib import Path
import struct
from zipfile import ZipFile


BASE = "GOFER/GOFER_Combined/GOFERC_fireProg"
MD5 = "870769c90169d95157b6580bcd9b591a"
CELL_METRES = 375
EPOCH = datetime.fromisoformat("2021-09-10T00:00:00+00:00")
SURVEYS = (
    "2021-09-11 00:00:00",
    "2021-09-15 00:00:00",
    "2021-09-21 00:00:00",
    "2021-09-27 00:00:00",
    "2021-10-04 00:00:00",
    "2021-10-07 02:00:00",
)


def observation_records(table):
    count, start, stride = struct.unpack_from("<IHH", table, 4)
    fields = {}
    offset = 1
    for position in range(32, start - 1, 32):
        name = table[position : position + 11].split(b"\0")[0].decode("ascii")
        width = table[position + 16]
        fields[name] = slice(offset, offset + width)
        offset += width

    rounds = {}
    for index in range(count):
        record = table[start + index * stride : start + (index + 1) * stride]
        if record[0] != 0x20 or record[fields["fname"]].strip() != b"KNP Complex":
            continue
        if record[fields["fyear"]].strip() != b"2021":
            continue
        date = record[fields["tUTC"]].strip().decode("ascii")
        if date in SURVEYS:
            if date in rounds:
                raise ValueError(f"Duplicate observation at {date}")
            rounds[date] = index, float(record[fields["farea"]])
    if set(rounds) != set(SURVEYS):
        raise ValueError("Use the pinned GOFER-Combined archive containing all chosen KNP observations.")
    return [rounds[date] for date in SURVEYS]


def projection(longitude, latitude):
    # Spherical Lambert azimuthal equal-area, Snyder 1987 equations 24-1 to 24-3.
    radius = 6371007.18
    centre_latitude = math.radians(36.60)
    delta_longitude = math.radians(longitude + 118.82)
    latitude = math.radians(latitude)
    sin_centre, cos_centre = math.sin(centre_latitude), math.cos(centre_latitude)
    sin_latitude, cos_latitude = math.sin(latitude), math.cos(latitude)
    scale = radius * math.sqrt(
        2 / (1 + sin_centre * sin_latitude + cos_centre * cos_latitude * math.cos(delta_longitude))
    )
    east = scale * cos_latitude * math.sin(delta_longitude)
    north = scale * (cos_centre * sin_latitude - sin_centre * cos_latitude * math.cos(delta_longitude))
    return east, -north  # Margo X to the east, Z to the south.


def polygon(stream, index, offsets):
    start, size = struct.unpack_from(">II", offsets, 100 + 8 * index)
    stream.seek(2 * start + 8)
    record = stream.read(2 * size)
    if len(record) != 2 * size or struct.unpack_from("<I", record)[0] != 5:
        raise ValueError("Use GOFER-Combined Polygon shape records.")
    parts, vertices = struct.unpack_from("<II", record, 36)
    begins = list(struct.unpack_from(f"<{parts}I", record, 44)) + [vertices]
    points = [
        projection(*struct.unpack_from("<dd", record, 44 + 4 * parts + 16 * i))
        for i in range(vertices)
    ]
    return [points[left:right] for left, right in zip(begins, begins[1:])]


def add_observation(grid, columns, rows, left, top, parts, date_index):
    edges = [(a, b) for ring in parts for a, b in zip(ring, ring[1:] + ring[:1]) if a[1] != b[1]]
    for row in range(rows):
        line = top + (row + 0.5) * CELL_METRES
        crossings = sorted(
            x0 + (x1 - x0) * ((line - z0) / (z1 - z0))
            for (x0, z0), (x1, z1) in edges
            if min(z0, z1) <= line < max(z0, z1)
        )
        if len(crossings) % 2:
            raise ValueError("Selected polygon has an unmatched scanline crossing.")
        for start, end in zip(crossings[::2], crossings[1::2]):
            first = max(0, math.ceil((start - left) / CELL_METRES - 0.5))
            stop = min(columns, math.ceil((end - left) / CELL_METRES - 0.5))
            for col in range(first, stop):
                cell = row * columns + col
                if grid[cell] < 0:
                    grid[cell] = date_index


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with args.archive.open("rb") as data:
        if file_digest(data, "md5").hexdigest() != MD5:
            raise ValueError("Archive checksum differs from the pinned GOFER data record.")
    with ZipFile(args.archive) as records:
        attributes = observation_records(records.read(BASE + ".dbf"))
        offsets = records.read(BASE + ".shx")
        with records.open(BASE + ".shp") as geometry:
            polygons = [polygon(geometry, index, offsets) for index, _ in attributes]

    xs, zs = zip(*(point for parts in polygons for ring in parts for point in ring))
    left = CELL_METRES * (math.floor(min(xs) / CELL_METRES) - 2)
    top = CELL_METRES * (math.floor(min(zs) / CELL_METRES) - 2)
    columns = math.ceil((max(xs) - left) / CELL_METRES) + 2
    rows = math.ceil((max(zs) - top) / CELL_METRES) + 2
    first_seen = [-1] * (columns * rows)
    dates = []
    for i, (parts, date, (_, area)) in enumerate(zip(polygons, SURVEYS, attributes)):
        add_observation(first_seen, columns, rows, left, top, parts, i)
        utc = datetime.fromisoformat(date + "+00:00")
        dates.append({
            "utc": utc.isoformat().replace("+00:00", "Z"),
            "sourceTime": int((utc - EPOCH).total_seconds()),
            "reportedAreaKm2": area,
            "observedCells": len(first_seen) - first_seen.count(-1),
        })

    metadata = {
        "columns": columns,
        "rows": rows,
        "spacing": CELL_METRES,
        "epoch": EPOCH.isoformat().replace("+00:00", "Z"),
        "source": "https://doi.org/10.5281/zenodo.10442843",
        "surveys": dates,
    }
    rows_text = [
        "    " + ",".join(map(str, first_seen[row * columns : (row + 1) * columns]))
        for row in range(rows)
    ]
    args.output.write_text(
        json.dumps(metadata, indent=2).removesuffix("\n}") + ',\n  "surveyIndex": [\n'
        + ",\n".join(rows_text) + "\n  ]\n}\n",
        encoding="utf-8",
        newline="\n",
    )


if __name__ == "__main__":
    main()
