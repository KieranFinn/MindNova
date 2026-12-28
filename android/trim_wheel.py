"""只清理本次编译的 Android 依赖。用 wheels.sh 固定的 wheel 版本核对并重建 RECORD。"""

import argparse
import json
import re
from copy import copy
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from urllib.parse import quote

from wheel.wheelfile import WheelFile

BUILD_INPUTS = {".c", ".cpp", ".h", ".hpp", ".asm", ".obj", ".cmd"}
CORE_REF = re.compile(r"^path\+file:///[^#]+#(?=pydantic[-_]core(?:@|$))")


def greenlet_build_file(name: str, namever: str) -> bool:
    path = PurePosixPath(name)
    if path.name.upper().startswith(("LICENSE", "COPYING", "NOTICE")):
        return False
    return (
        name.startswith("greenlet/tests/")
        or (path.parent.as_posix() in {"greenlet", "greenlet/platform"} and path.suffix in BUILD_INPUTS)
        or name == f"{namever}.data/headers/greenlet.h"
    )


def clean_sbom(data: bytes) -> bytes:
    """组件编号与依赖边使用同一个本机 file URI。只替换构建目录，保留包名、版本和目标后缀。"""
    def relocate(value):
        if isinstance(value, str):
            return CORE_REF.sub("path+file:///build/pydantic-core#", value)
        if isinstance(value, list):
            return [relocate(item) for item in value]
        if isinstance(value, dict):
            return {key: relocate(item) for key, item in value.items()}
        return value

    original = json.loads(data)
    cleaned = relocate(original)
    if cleaned == original:
        return data
    return (json.dumps(cleaned, ensure_ascii=False, indent=2) + "\n").encode()


def rebuild(source: Path, target: Path) -> bool:
    changed = False
    with WheelFile(source) as old, WheelFile(target, "w") as new:
        namever = old.parsed_filename.group("namever")
        greenlet = old.parsed_filename.group("name") == "greenlet"
        if len(old.namelist()) != len(set(old.namelist())):
            raise ValueError("duplicate entries")
        for info in old.infolist():
            name = info.filename
            if name in {old.record_path + ".jws", old.record_path + ".p7s"}:
                raise ValueError("signed wheel")
            if name == old.record_path or info.is_dir():
                continue
            data = old.read(info)
            if greenlet and greenlet_build_file(name, namever):
                changed = True
                continue
            if not greenlet and name == f"{old.dist_info_path}/sboms/pydantic-core.cyclonedx.json":
                cleaned = clean_sbom(data)
                changed |= cleaned != data
                data = cleaned
            new.writestr(copy(info), data)
    return changed


def verify(path: Path) -> None:
    home = str(Path.home())
    markers = {home.encode(), quote(home).encode(), home.replace("/", r"\/").encode()}
    with WheelFile(path) as archive:
        for info in archive.infolist():
            # 读取时 WheelFile 也会核对每个成员与新 RECORD 中的摘要是否相符。
            data = archive.read(info)
            if any(marker in part for marker in markers for part in (data, info.filename.encode(), info.extra, info.comment)):
                member = PurePosixPath(info.filename).name
                raise SystemExit(f"{path.name} 内的 {member} 仍含构建者 HOME，已停止打包。")


def trim(directory: Path) -> None:
    wheels = sorted(path for path in directory.glob("*.whl")
                    if path.name.startswith(("greenlet-", "pydantic_core-")) and "-android_" in path.name)
    if not wheels:
        raise SystemExit("未找到本次编译的 Android wheel。")
    with TemporaryDirectory(dir=directory, prefix=".trim-") as staging:
        prepared = []
        for source in wheels:
            target = Path(staging) / source.name
            try:
                changed = rebuild(source, target)
                verify(target if changed else source)
            except Exception as error:
                # 构建工具的原始错误可能包含本机路径。日志只保留文件名和错误类型。
                raise SystemExit(f"{source.name} 清理失败（{type(error).__name__}）。") from None
            if changed:
                prepared.append((target, source))
        # 所有 ABI 通过校验才替换输入。重复调用不改写已清理的 wheel。
        for target, source in prepared:
            target.replace(source)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    trim(parser.parse_args().directory)
