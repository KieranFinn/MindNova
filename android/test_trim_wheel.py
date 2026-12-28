"""python3.14 -m unittest discover -s android -p test_trim_wheel.py"""

import csv
import json
import os
import unittest
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from wheel.wheelfile import WheelFile

if __package__:
    from .trim_wheel import trim
else:
    from trim_wheel import trim


class TrimWheelTest(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {"HOME": "/build/private account"}))

    def package(self, name: str, abi: str, *, leaked: bytes = b"") -> Path:
        wheel = self.folder / f"{name}-1.0-cp314-cp314-android_24_{abi}.whl"
        with WheelFile(wheel, "w") as archive:
            archive.writestr(f"{name}/__init__.py", b"")
            archive.writestr(f"{name}/_{name}.so", b"native" + leaked)
            archive.writestr(f"{archive.dist_info_path}/licenses/LICENSE", b"keep")
            archive.writestr(f"{archive.dist_info_path}/METADATA", b"metadata")
            archive.writestr(f"{archive.dist_info_path}/WHEEL", b"Wheel-Version: 1.0\n")
            if name == "greenlet":
                for member in ("greenlet/tests/test.py", "greenlet/tests/_test_extension.so", "greenlet/Foo.cpp",
                               "greenlet/platform/switch.h", "greenlet-1.0.data/headers/greenlet.h"):
                    archive.writestr(member, b"build input")
                archive.writestr("greenlet/platform/__init__.py", b"keep")
            else:
                ref = "path+file:///build/private%20account/src#pydantic-core@1.0"
                sbom = {"metadata": {"component": {"bom-ref": ref, "name": "pydantic-core"}},
                        "dependencies": [{"ref": ref, "dependsOn": [ref + " bin-target-0", "pkg:cargo/idna@1"]}]}
                archive.writestr(f"{archive.dist_info_path}/sboms/pydantic-core.cyclonedx.json", json.dumps(sbom))
        return wheel

    def snapshot(self):
        return {path.name: path.read_bytes() for path in self.folder.glob("*.whl")}

    def test_both_abis_and_repeated_run(self):
        for abi in ("arm64_v8a", "x86_64"):
            self.package("greenlet", abi)
            self.package("pydantic_core", abi)
        trim(self.folder)
        for path in self.folder.glob("*.whl"):
            with WheelFile(path) as wheel:
                info = wheel.dist_info_path
                self.assertEqual(wheel.read(f"{info}/licenses/LICENSE"), b"keep")
                self.assertEqual(wheel.read(f"{info}/METADATA"), b"metadata")
                record = csv.reader(StringIO(wheel.read(wheel.record_path).decode()))
                rows = {name: (digest, size) for name, digest, size in record}
                self.assertEqual(set(rows), set(wheel.namelist()))
                for member, (digest, size) in rows.items():
                    if member != wheel.record_path:
                        self.assertTrue(digest.startswith("sha256="))
                        self.assertEqual(len(wheel.read(member)), int(size))
                if path.name.startswith("greenlet-"):
                    keep = {"greenlet/__init__.py", "greenlet/_greenlet.so", "greenlet/platform/__init__.py"}
                    self.assertEqual({name for name in rows if not name.startswith(info + "/")}, keep)
                else:
                    data = json.loads(wheel.read(f"{info}/sboms/pydantic-core.cyclonedx.json"))
                    ref = data["metadata"]["component"]["bom-ref"]
                    self.assertEqual(ref, "path+file:///build/pydantic-core#pydantic-core@1.0")
                    self.assertEqual(data["dependencies"], [{"ref": ref, "dependsOn": [ref + " bin-target-0", "pkg:cargo/idna@1"]}])
        before = self.snapshot()
        trim(self.folder)
        self.assertEqual(before, self.snapshot())

    def test_residual_path_fails_the_batch_without_disclosure(self):
        self.package("greenlet", "arm64_v8a")
        self.package("pydantic_core", "arm64_v8a", leaked=os.fsencode(Path.home() / "source"))
        before = self.snapshot()
        with self.assertRaises(SystemExit) as error:
            trim(self.folder)
        self.assertIn("_pydantic_core.so", str(error.exception))
        self.assertNotIn("private", str(error.exception))
        self.assertNotIn(str(self.folder), str(error.exception))
        self.assertEqual(before, self.snapshot())

    def test_invalid_record_is_never_replaced(self):
        path = self.package("greenlet", "x86_64")
        with ZipFile(BytesIO(path.read_bytes())) as original, ZipFile(path, "w") as changed:
            for member in original.namelist():
                changed.writestr(member, b"altered" if member.endswith(".so") else original.read(member))
        before = self.snapshot()
        with self.assertRaises(SystemExit):
            trim(self.folder)
        self.assertEqual(before, self.snapshot())


if __name__ == "__main__":
    unittest.main()
