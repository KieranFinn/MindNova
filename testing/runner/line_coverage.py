"""用当前 CPython 的 LINE 事件测量后端测试主进程。没有安装依赖，不采集实参和局部变量。"""
import argparse
import dis
import json
import os
import sys
from pathlib import Path
from types import CodeType

ROOT = Path(__file__).resolve().parents[2] / "backend"
LAYERS = ("domain", "services", "web", "infra", "app")


def lines(code: CodeType) -> set[int]:
    # 与解释器共用行表。排除纯入口和缓存指令，保留未导入模块与未走到的路径。
    found = {op.positions.lineno for op in dis.get_instructions(code)
             if op.opname not in {"RESUME", "CACHE", "RETURN_GENERATOR", "EXTENDED_ARG"}
             and op.positions.lineno}
    for item in code.co_consts:
        if isinstance(item, CodeType):
            found.update(lines(item))
    return found


def sources(root: Path) -> dict[str, set[int]]:
    result = {}
    for name in LAYERS:
        for path in sorted((root / name).rglob("*.py")):
            content = path.read_text(encoding="utf-8")
            total = lines(compile(content, str(path), "exec", dont_inherit=True))
            if total:
                result[str(path)] = total
    return result


def measure(root: Path, expected: dict[str, set[int]], visited: dict[str, set[int]]) -> dict:
    grouped = {key: {"lines": 0, "covered": 0} for key in LAYERS}
    files = {}
    for filename, targets in expected.items():
        module = Path(filename).relative_to(root)
        covered = targets & visited.get(filename, set())
        grouped[module.parts[0]]["lines"] += len(targets)
        grouped[module.parts[0]]["covered"] += len(covered)
        files[module.as_posix()] = {"lines": len(targets), "covered": len(covered), "missing": sorted(targets - covered)}
    for section in grouped.values():
        section["percent"] = round(100 * section["covered"] / section["lines"], 2) if section["lines"] else None
    return {"python": sys.version.split()[0], "event": "sys.monitoring.LINE", "includesChildProcesses": False,
            "layers": grouped, "files": files}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="新生成的 JSON 文件，不覆盖原文件")
    dest = parser.parse_args().out.resolve()
    if dest.exists():
        parser.error("目标已存在，请换用新的文件名")
    if not hasattr(sys, "monitoring"):
        parser.error("需要 Python 3.12 或更新版本")
    import pytest
    dest.parent.mkdir(parents=True, exist_ok=True)
    expected = sources(ROOT)
    visits = {name: set() for name in expected}
    m = sys.monitoring
    tool = m.COVERAGE_ID

    def hit(code: CodeType, line: int):
        recorded = visits.get(code.co_filename)
        if recorded is not None:
            recorded.add(line)
        return m.DISABLE

    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    m.use_tool_id(tool, "MindNova lines")
    try:
        m.register_callback(tool, m.events.LINE, hit)
        m.set_events(tool, m.events.LINE)
        code = int(pytest.main(["-v", "--tb=short", "-p", "no:cacheprovider", "tests"]))
    finally:
        m.set_events(tool, 0)
        m.register_callback(tool, m.events.LINE, None)
        m.free_tool_id(tool)
    stats = measure(ROOT, expected, visits)
    stats["exit"] = code
    with dest.open("x", encoding="utf-8") as handle:
        json.dump(stats, handle, ensure_ascii=False, indent=1)
    for name, data in stats["layers"].items():
        print(f"{name:<12} {data['covered']}/{data['lines']} · {data['percent']}%")
    print("只统计直接运行 pytest 的 Python 进程，不统计子进程、原生窗口和其他工具。")
    return code


if __name__ == "__main__":
    sys.exit(main())
