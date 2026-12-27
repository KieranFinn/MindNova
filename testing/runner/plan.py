"""先排好要跑什么、跑不了什么，再动手。跑不了的如实列出来，不当作通过。"""

import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from testing.runner.case import all_cases, read_case
from testing.runner.sandbox import PYTHON, ROOT

CATALOG = ROOT / "testing" / "catalog.json"
# 核心流程该在这几端都走一遍；这台电脑没有的，报告里写明没测
PLATFORMS = ("api", "browser", "mac", "windows", "android")


def catalog() -> dict[str, Any]:
    return json.loads(CATALOG.read_text(encoding="utf-8"))


def _git(*arguments: str) -> str:
    done = subprocess.run(["git", *arguments], cwd=ROOT, capture_output=True, text=True, encoding="utf-8")
    return done.stdout.strip() if done.returncode == 0 else ""


def version() -> dict[str, str]:
    """提交号一样、工作区不一样，就不是同一个版本，所以另算一份指纹。"""
    changed = _git("diff", "HEAD") + "".join(
        name + hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
        for name in sorted(_git("ls-files", "--others", "--exclude-standard").splitlines()) if (ROOT / name).is_file()
    )
    return {
        "version": (ROOT / "VERSION").read_text(encoding="utf-8").strip(), "commit": _git("rev-parse", "HEAD")[:12],
        "worktreeDigest": hashlib.sha256(changed.encode()).hexdigest()[:16] if changed else "clean",
    }


def suites_of(name: str) -> tuple[set[str], list[str]]:
    """一个套件连同它包含的，合起来有哪些；要跑哪些现成的检查。"""
    known = catalog()["suites"]
    if name not in known:
        raise ValueError(f"没有这个套件：{name}，只有 {'、'.join(known)}")
    names, tasks, waiting = set(), [], [name]
    while waiting:
        current = waiting.pop()
        names.add(current)
        tasks += [task for task in known[current]["tasks"] if task not in tasks]
        waiting += [item for item in known[current].get("includes", []) if item not in names]
    return names, tasks


def build(suite: str = "", cases: list[str] | None = None, features: list[str] | None = None, platforms: list[str] | None = None, times: int = 1) -> dict[str, Any]:
    if type(times) is not int or not 1 <= times <= 50:
        raise ValueError("每次请运行 1 到 50 遍")
    if platforms and set(platforms) - {"api", "browser"}:
        raise ValueError("固定案例只支持 api、browser")
    if cases and len(set(cases)) != len(cases):
        raise ValueError("案例编号重复，请用 --times 指定重跑次数")
    if cases and suite:
        raise ValueError("请按套件或按案例选择其中一种")
    paths, listed = all_cases(), catalog()["cases"]
    tasks: list[str] = []
    if cases:
        if unknown := [name for name in cases if name not in paths]:
            raise ValueError(f"没有这个案例：{'、'.join(unknown)}")
        chosen = cases
    else:
        names, tasks = suites_of(suite or "regression")
        chosen = [name for name, item in listed.items() if names & set(item["suites"])]
    wanted = set(platforms or ("api", "browser"))
    instances, left_out = [], []
    for name in chosen:
        case = read_case(paths[name])
        if features and not set(features) & set(case["featureIds"]):
            continue
        for platform in case["platforms"]:
            if platform in wanted:
                instances += [{"caseId": name, "platform": platform, "attempt": f"a{number}"} for number in range(1, times + 1)]
            else:
                left_out.append(f"{name} 没有在 {platform} 上跑")
    if features or platforms:
        tasks = []  # 已显式限制功能或平台，不把全部检查带进来。
    if not instances and not tasks:
        raise ValueError("当前条件没有匹配任何案例")
    here = {"api", "browser"} | ({"mac"} if sys.platform == "darwin" and "native" in tasks else set())
    return {
        "suite": suite or ("custom" if cases else "regression"), "mode": "fake", "instances": instances, "tasks": tasks, "leftOut": left_out,
        "missingPlatforms": [name for name in PLATFORMS if name not in here] if "native" in tasks else [],
        "budget": {"externalCalls": 0, "logicalCalls": sum(read_case(paths[item["caseId"]])["limits"]["maxLogicalCalls"] for item in instances)},
        "blocked": missing_tools(any(item["platform"] == "browser" for item in instances)), "app": version(),
    }


def missing_tools(browser: bool) -> list[str]:
    """缺什么就说缺什么。测试不会替人安装。"""
    found = [] if PYTHON.exists() else ["backend/.venv 没装好"]
    if browser:
        found += [] if shutil.which("node") else ["没有 Node"]
        found += [] if (ROOT / "frontend" / "node_modules" / "@playwright").is_dir() else ["frontend/node_modules 没装好"]
    return found


def capabilities() -> dict[str, Any]:
    """现在有哪些接口和数据表，从代码里读，不启动任何东西。"""
    routes = sorted({
        line.split('"')[1] for path in (ROOT / "backend" / "web").glob("*.py") for line in path.read_text(encoding="utf-8").splitlines()
        if line.startswith("@router.") and '"' in line
    })
    tables = [line.split('"')[1] for line in Path(ROOT / "backend/infra/db.py").read_text(encoding="utf-8").splitlines() if "__tablename__" in line]
    return {"routes": len(routes), "tables": tables}
