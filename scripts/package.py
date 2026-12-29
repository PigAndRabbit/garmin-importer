"""Create a deterministic, source-only Chromium extension archive (Python 3.9+)."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "extension"
FILES = ("manifest.json", "common.js", "bridge.js", "open.js", "panel.html",
         "panel.js", "style.css", "zip.js")


def build():
    version = json.loads((SOURCE / "manifest.json").read_text(encoding="utf8"))["version"]
    target = ROOT / "dist" / f"GarminImport-{version}.zip"
    target.parent.mkdir(exist_ok=True)
    with ZipFile(target, "w") as archive:
        for name in FILES:
            path = SOURCE / name
            if path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing or linked extension asset: {name}")
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
    with ZipFile(target) as archive:
        if archive.testzip() or tuple(archive.namelist()) != FILES:
            raise ValueError("Package verification failed")
    print(target)


if __name__ == "__main__":
    build()
