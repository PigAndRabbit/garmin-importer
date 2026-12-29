"""Build or verify the flat Chromium extension ZIP with Python 3.9+."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
DOWNLOAD = ROOT / "downloads" / "GarminImport.zip"
FILES = (
    "manifest.json", "common.js", "bridge.js", "open.js",
    "panel.html", "panel.js", "style.css", "zip.js",
)


def verify(path):
    """Check the unpacked contents, independent of platform or zlib version."""
    with ZipFile(path) as archive:
        if tuple(archive.namelist()) != FILES or archive.testzip():
            raise ValueError(f"Unexpected files or corrupt ZIP: {path}")
        for name in FILES:
            if archive.read(name) != (ROOT / name).read_bytes():
                raise ValueError(f"Outdated {name} in {path}. Run scripts/package.py")
    print(f"Verified {path}")


def build():
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf8"))["version"]
    target = ROOT / "dist" / f"GarminImport-{version}.zip"
    target.parent.mkdir(exist_ok=True)
    with ZipFile(target, "w") as archive:
        for name in FILES:
            path = ROOT / name
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing or linked extension asset: {name}")
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
    verify(target)
    DOWNLOAD.parent.mkdir(exist_ok=True)
    DOWNLOAD.write_bytes(target.read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify the existing download only")
    if not parser.parse_args().check:
        build()
    verify(DOWNLOAD)
