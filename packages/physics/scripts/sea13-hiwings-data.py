"""Extract collocated measured HiWinGS whitecap and environmental records.

Run from the repository root to reproduce the checked-in test fixture:
python packages/physics/scripts/sea13-hiwings-data.py > packages/physics/tests/fixtures/sea13-hiwings-hourly.csv

NOAA Physical Sciences Laboratory, High Wind Gas Exchange Study (HiWinGS)
2013 Collective Archive, _HOURLY_ALL_VARIABLES. Whitecap observations are
hourly averages from video analysis described by Brumer et al. (2017),
https://doi.org/10.1175/JPO-D-17-0005.1. Wind-sea wave height and peak
period come from the same Datawell WaveRider partition release. Neutral
10 m wind and air density are COARE 3.5 reductions of the ship data.
WaveWatch III estimates and the older wave-height column beside Wf are unused.
"""

import sys
from hashlib import sha256
from math import isfinite
from urllib.request import urlopen


ARCHIVE = "https://downloads.psl.noaa.gov/psd3/cruises/HIWINGS_2013/Collective_Archive/_HOURLY_ALL_VARIABLES/"
WHITECAPS = (
    "WHITECAP_FRACTION/2014_12_HiWinGS_Wf_Hourly.txt",
    "264652ea09e86778b268650ea47cc96fa35d2ce9844b25a4f7256cbe1c06e1a4",
)
WAVES = (
    "WR_WW3_WAVES/2016_06_HiWinGS_WR_Stats_Hourly.txt",
    "5d013c82c39d500e966bf84d50b21378c459d182474abdc5f1729366dacb8cc4",
)
MET = (
    "MET_CO2_DMS/2017_01_HiWinGS_COARE35_Hourly_Results.txt",
    "21ecf0f56266da491699be85736e5671ace03a0c00ffb1683499f10f258c6ef6",
)
COLUMNS = (
    "dayOfYear2013",
    "neutralWindMetresPerSecond",
    "windSeaHeightMetres",
    "windSeaPeakPeriodSeconds",
    "airDensityKilogramsPerCubicMetre",
    "observedWhitecapPercent",
)


def read_table(source):
    relative_path, digest = source
    with urlopen(ARCHIVE + relative_path, timeout=15) as response:
        raw = response.read()
    if sha256(raw).hexdigest() != digest:
        raise ValueError(f"Archive file changed: {relative_path}. Verify its version and recorded checksum.")
    lines = raw.decode("utf-8").splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("jd\t"))
    cols = lines[start].split()
    observations = [dict(zip(cols, row.split(), strict=True)) for row in lines[start + 1 :] if row.strip()]
    if len(observations) != 816 or len({float(row["jd"]) for row in observations}) != 816:
        raise ValueError(f"Expected the 816 distinct archive hours in {relative_path}. Check the input release.")
    return observations


def main():
    records = []
    for cap, wave, met in zip(read_table(WHITECAPS), read_table(WAVES), read_table(MET), strict=True):
        # The COARE file expands each same binary64 time key in scientific notation.
        if len({float(source["jd"]) for source in (cap, wave, met)}) != 1:
            raise ValueError("Source tables are not on the same hourly axis. Align the data before scoring.")
        row = (cap["jd"], met["U10N"], wave["windsea_HS"], wave["windsea_Tp"], met["rhoa"], cap["Wf"])
        _, wind, height, period, density, coverage = map(float, row)
        # Keep complete environmental and camera records, including a recorded zero Wf.
        if (
            all(map(isfinite, (wind, height, period, density, coverage)))
            and min(wind, height, period, density) > 0
            and coverage >= 0
        ):
            records.append(row)
    if len(records) != 108:
        raise ValueError("Expected 108 complete coincident observations. Verify the source release and selection.")
    sys.stdout.reconfigure(newline="\n")
    print(",".join(COLUMNS))
    for row in records:
        print(",".join(row))


if __name__ == "__main__":
    main()
