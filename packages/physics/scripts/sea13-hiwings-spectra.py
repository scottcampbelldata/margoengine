"""Freeze every complete near-16 m/s HiWinGS hour with a directional spectrum.

Run python packages/physics/scripts/sea13-hiwings-spectra.py from the repo.
The output is a lossless gzip of the original Leeds/NOC Datawell spectrum
tables, each prefixed by the coincident archive hour and ship wind bearing.
The 2013-10-11 20:30 UTC record is absent from the BODC spectrum archive.
Eligibility depends on the measured wind, wave age and complete inputs.
All reported camera Wf values, including a measured zero, remain eligible.
"""

from concurrent.futures import ThreadPoolExecutor
import csv
from datetime import datetime, timedelta
from gzip import compress
from hashlib import sha256
from math import isfinite, pi
from pathlib import Path
from urllib.request import urlopen


ARCHIVE = "https://downloads.psl.noaa.gov/psd3/cruises/HIWINGS_2013/Collective_Archive/"
SPECTRA = "LEEDS_NOC_WAVES/BODC-waverider-2D_spectra_and_stats_ascii/2D-spectra/"
MET = "_HOURLY_ALL_VARIABLES/MET_CO2_DMS/2017_10_HiWinGS_Met_flux_Hourly_Results_v4_hdr.txt"
MET_SHA256 = "12713d1d00dcf8d22d5d749386ef93d2622444cfce2d16291a650c31b4da1bee"
FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
MISSING_MIDPOINT = "20131011_203000"
SPECTRUM_SHA256 = {
    "20131011_193000": "8f6a594acfc5775a74bc561f929dc6477f2bbf72b8fba15834289717c5b0c4ad",
    "20131028_153000": "30625c91921a1468ff4a2711d90a7a1733d4547672c40ffc7fdfcd3cea3da2d5",
    "20131030_043000": "85cd516d17ca1e5d3c63d38238ff640282e05dd166da327756896bbbbf2a2e55",
    "20131030_053000": "16fdc4e712095b3e5c9ecd13afb13b9ec6ffe4ef5f8aba89a0c06464ef9f1e42",
    "20131030_063000": "6451e31e71b832562c5c1f63dbd6773ea5b50bc547c88fe4feebb7a69077a4d2",
    "20131030_103000": "c2814a723d69dd9de37eae41f7bc9328a31519efe152c6c9312265f84bdfca45",
    "20131030_113000": "4a8ec1befe2cb58f2f755d1c9a706f06d69c70db29b1ccd11c1b667c49703f50",
    "20131030_143000": "a9ae5ed0645b76e25fea951aa4d14f8314583ab7e99c540734e95b070dcb2278",
    "20131030_153000": "3292e5d310a2e90ba07fd2aa8ea98fb7cb3ea19be80970a337cabbb8f5229517",
    "20131030_173000": "f234535ccb5a603875df760418d10f72e5e2e30755077bdef7e8ef6c65ff5e55",
    "20131030_183000": "a73286a87d5813e7937bb38c043e5146672b9ed356808bf254005473ef01f77e",
    "20131102_163000": "e20e45639ba610435ea0f389494affc7daafe732a9764213b23a947591aa94bf",
    "20131102_183000": "c4777ce9a3f5bbc2f5177c2447465d75283c1c175eee03b8cd56f9a81aa5d2a4",
    "20131102_193000": "91a058841c564d933cbb3585c3b88f5d330c8eadbca740cd19a493bd3e94c617",
}


def download(path, expected):
    with urlopen(ARCHIVE + path, timeout=15) as response:
        raw = response.read()
    if sha256(raw).hexdigest() != expected:
        raise ValueError(f"Archive file changed: {path}. Verify the source version and checksum.")
    return raw


def wind_bearings():
    lines = download(MET, MET_SHA256).decode("ascii").splitlines()
    header = next(i for i, line in enumerate(lines) if line.startswith("jd\t") and "wdir_best" in line.split())
    fields = lines[header].split()
    stamp, bearing = fields.index("jd"), fields.index("wdir_best")
    records = [line.split() for line in lines[header + 1 :] if line.strip()]
    bearings = {float(record[stamp]): record[bearing] for record in records}
    if len(records) != 816 or len(bearings) != 816:
        raise ValueError("Expected 816 distinct wind hours. Verify the joined met release.")
    return bearings


def record(day, bearing, midpoint):
    name = f"{midpoint:%Y%m%d_%H%M%S}"
    raw = download(f"{SPECTRA}2D-wavespectrum-{name}.txt", SPECTRUM_SHA256[name])
    lines = raw.splitlines()
    timestamp = datetime(*map(int, lines[0].split()))
    shape = (len(lines[2].split()), len(lines[3].split()))
    if timestamp != midpoint or shape != (121, 360) or len(lines) != 125 or not raw.endswith(b"\n"):
        raise ValueError(f"Unexpected spectrum timestamp or shape at {name}. Check archive provenance.")
    return f"{day},{bearing}\n".encode("ascii") + raw


def main():
    bearings = wind_bearings()
    records = []
    skipped = []
    with (FIXTURES / "sea13-hiwings-hourly.csv").open(encoding="ascii", newline="") as source:
        for day, wind_text, _, period_text, _, _ in list(csv.reader(source))[1:]:
            wind, period = float(wind_text), float(period_text)
            inverse_age = 2 * pi * wind / (9.80665 * period)
            if not (15.5 <= wind < 16.5 and 0.8 <= inverse_age <= 3):
                continue
            midpoint = datetime(2013, 1, 1) + timedelta(hours=round((float(day) - 1) * 24), minutes=30)
            name = f"{midpoint:%Y%m%d_%H%M%S}"
            if name == MISSING_MIDPOINT:
                skipped.append(name)
                continue
            bearing = bearings[float(day)]
            if not isfinite(float(bearing)):
                raise ValueError(f"Expected valid ship wind bearing at {day}. Verify the met archive.")
            records.append((day, bearing, midpoint))
    if len(records) != len(SPECTRUM_SHA256) or skipped != [MISSING_MIDPOINT]:
        raise ValueError("Unexpected set of near-16 m/s hours. Verify the source fixtures and time join.")
    with ThreadPoolExecutor(max_workers=5) as pool:
        output = b"".join(pool.map(lambda fields: record(*fields), records))
    (FIXTURES / "sea13-hiwings-spectra.txt.gz").write_bytes(compress(output, compresslevel=9, mtime=0))
    print(f"{len(records)} hourly spectra, uncompressed SHA-256 {sha256(output).hexdigest()}")


if __name__ == "__main__":
    main()
