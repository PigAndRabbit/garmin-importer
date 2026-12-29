"""Generate synthetic records and a nested ZIP in memory. No user files required."""
from io import BytesIO
import struct
import sys
from zipfile import ZipFile, ZIP_DEFLATED


def fit(kind, serial):
    # Minimal File ID message for the classifier, not a real uploadable activity.
    body = bytes([64, 0, 0, 0, 0, 2, 4, 4, 134, 0, 1, 0, 0])
    body += struct.pack("<IB", serial, kind)
    return struct.pack("<BBHI", 14, 32, 0, len(body)) + b".FIT00" + body + b"00"


def archive():
    inner, outer = BytesIO(), BytesIO()
    with ZipFile(inner, "w", ZIP_DEFLATED) as z:
        for i in range(3):
            z.writestr(f"{i}.fit", fit(4, i))
        for i in range(4):
            z.writestr(f"batch/{i}.FIT", fit(32, i))
        z.writestr("体重.fit", fit(9, 12))
        z.writestr("tracking.txt", fit(15, 14))
        z.writestr("big.fit", fit(4, 444) + bytes(3200000))
        z.writestr("plan.fit", fit(5, 1))
        z.writestr("misc.txt", b"ordinary text")
        z.writestr("bad.zip", b"incomplete")
    with ZipFile(outer, "w") as z:
        z.writestr("DI_CONNECT/DI-Connect-Uploaded-Files/files.zip", inner.getvalue())
        z.writestr("test.gpx", '<gpx version="1.1"></gpx>')
        z.writestr("test.tcx", "<TrainingCenterDatabase></TrainingCenterDatabase>")
        z.writestr("duplicate.fit", fit(4, 1))
    return outer.getvalue()


if __name__ == "__main__":
    sys.stdout.buffer.write(archive())
