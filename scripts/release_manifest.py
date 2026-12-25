"""做出应用检查更新时读的清单。发布时由 GitHub 的机器运行。

    python scripts/release_manifest.py <放安装包的文件夹>    在里面写好 latest.json 和 notes.md
"""

import hashlib
import json
import re
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
RELEASES = "https://github.com/KieranFinn/DeepMind_Query/releases/download"
PACKAGES = {"mac": "DeepMind-Query-Mac.zip", "windows": "DeepMind-Query-Windows.exe"}


def notes_for(version: str) -> str:
    text = (PROJECT / "docs" / "release-notes.md").read_text(encoding="utf-8")
    for section in re.split(r"^## ", text, flags=re.MULTILINE)[1:]:
        title, _, body = section.partition("\n")
        if title.strip() == version and body.strip():
            return body.strip()
    raise SystemExit(f"docs/release-notes.md 里还没写 {version} 改了什么")


def make(folder: Path, version: str) -> str:
    packages = {}
    for platform, name in PACKAGES.items():
        content = (folder / name).read_bytes()
        packages[platform] = {
            "url": f"{RELEASES}/v{version}/{name}", "size": len(content), "sha256": hashlib.sha256(content).hexdigest(),
        }
    return json.dumps({"version": version, "notes": notes_for(version), "packages": packages}, ensure_ascii=False, indent=2)


def main() -> None:
    folder = Path(sys.argv[1])
    version = (PROJECT / "VERSION").read_text(encoding="utf-8").strip()
    (folder / "latest.json").write_text(make(folder, version), encoding="utf-8")
    (folder / "notes.md").write_text(notes_for(version), encoding="utf-8")


if __name__ == "__main__":
    main()
