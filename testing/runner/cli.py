"""统一入口。退出码：0 全部通过，1 有失败，2 没测全，3 测试程序自己出错，4 中途停了。"""

import argparse
import json
import secrets
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

from testing.runner import plan as planning
from testing.runner import report as reporting
from testing.runner.case import all_cases, read_case
from testing.runner.coverage import measure
from testing.runner.executor import run_case
from testing.runner.journal import now
from testing.runner.page import render
from testing.runner.pages import build as build_pages
from testing.runner.sandbox import Blocked, check_root, default_root
from testing.runner.tasks import TASKS, run_task

CODES = {"passed": 0, "failed": 1, "incomplete": 2, "cancelled": 4}


def _say(text: str = "") -> None:
    print(text, flush=True)


def run_plan(plan: dict[str, Any], root: Path, jobs: int = 2) -> dict[str, Any]:
    run_id = f"{datetime.now():%Y%m%d-%H%M%S}-{secrets.token_hex(2)}"
    base = check_root(root)
    folder = base / run_id
    folder.mkdir(parents=True, mode=0o700)
    started, clock = now(), time.monotonic()
    results: list[dict[str, Any]] = []
    tasks: list[dict[str, Any]] = []
    cancelled = False
    paths = all_cases()
    try:
        if not plan["blocked"]:
            pages = build_pages(base) if any(item["platform"] == "browser" for item in plan["instances"]) else None

            def one(item: dict[str, Any]) -> dict[str, Any]:
                return run_case(read_case(paths[item["caseId"]]), item["platform"], base, run_id, item["attempt"], pages)

            with ThreadPoolExecutor(jobs) as pool:
                for result in pool.map(one, plan["instances"]):
                    results.append(result)
                    mark = "✓" if result["status"] == "passed" else "✗"
                    _say(f"{mark} {result['title']}（{result['platform']}，{result['durationMs'] / 1000:.1f} 秒）")
                    if result["failure"]:
                        _say(f"    {result['failure']['actionId']} {result['failure']['all'][0]}")
            _again(results)
            together = [name for name in plan["tasks"] if not TASKS[name].alone]
            with ThreadPoolExecutor(3) as pool:
                tasks += pool.map(lambda name: run_task(name, folder / "tasks"), together)
            tasks += [run_task(name, folder / "tasks") for name in plan["tasks"] if TASKS[name].alone]
            for item in tasks:
                mark = {"passed": "✓", "failed": "✗"}.get(item["status"], "－")
                _say(f"{mark} {item['title']}  {item['count'] or item.get('reason', '')}")
    except KeyboardInterrupt:
        cancelled = True
    except Blocked as error:
        plan["blocked"].append(str(error))
    report = reporting.build(run_id, plan, results, tasks, started, round((time.monotonic() - clock) * 1000), True, cancelled, measure(results, tasks))
    return save(report, base)


def _again(results: list[dict[str, Any]]) -> None:
    """同一个案例换了新库再跑，结果必须一样，编号除外。"""
    from testing.oracles.compare import differences

    first: dict[tuple[str, str], dict[str, Any]] = {}
    for result in results:
        key = (result["caseId"], result["platform"])
        if result["status"] != "passed":
            continue
        if key not in first:
            first[key] = result
        elif found := differences("again", first[key]["final"], result["final"]):
            result["status"] = "failed"
            result["failure"] = {
                "actionId": "最后", "type": "again", "layer": "determinism", "checkId": "again", "path": found[0].path, "expected": repr(found[0].expected)[:400],
                "actual": repr(found[0].actual)[:400], "all": [str(item)[:300] for item in found[:20]], "evidence": [], "lastGoodAction": None,
            }


def save(report: dict[str, Any], base: Path) -> dict[str, Any]:
    folder = base / report["runId"]
    (folder / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    (folder / "report.html").write_text(render(report), encoding="utf-8")
    return report


def _close(report: dict[str, Any], base: Path) -> int:
    word = {"passed": "全部通过", "failed": "有没通过的", "incomplete": "没测全", "cancelled": "中途停了"}[report["overall"]]
    _say(f"\n{word}：案例 {report['scenarios']['passed']}/{report['scenarios']['planned']}，动作 {report['actions']['passed']}/{report['actions']['planned']}，真的发出去 {report['model']['externalCalls']} 次")
    for name in [*report["plan"]["missingPlatforms"], *report["plan"]["blocked"]]:
        _say(f"没测：{name}")
    _say(f"报告：{base / report['runId'] / 'report.html'}")
    return CODES[report["overall"]]


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="test_system.py", description="MindNova 自动化测试。默认离线，不联网，不花钱，不碰正式的对话。")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, note in (("plan", "只列出要跑什么、跑不了什么，不启动任何东西"), ("run", "跑起来，留下报告")):
        sub = commands.add_parser(name, help=note)
        sub.add_argument("--suite", default="", help="smoke、regression 或 full-offline")
        sub.add_argument("--case", action="append", default=[])
        sub.add_argument("--feature", default="", help="只跑这几项功能，用逗号隔开")
        sub.add_argument("--platform", default="", help="api、browser，用逗号隔开")
        sub.add_argument("--times", type=int, default=1, help="换几个新库重跑，结果要一样")
        sub.add_argument("--jobs", type=int, default=2)
    for name, note in (("report", "重新生成报告，可以和另一次比"), ("reproduce", "单独再跑某个失败，看是不是同一个毛病"), ("rerun", "把没通过的再跑一遍")):
        sub = commands.add_parser(name, help=note)
        sub.add_argument("--run", required=True)
        sub.add_argument("--compare", default="")
        sub.add_argument("--failure", type=int, default=1)
    for sub in commands.choices.values():
        sub.add_argument("--root", type=Path, default=default_root(), help="测试目录，不能在正式数据旁边")
        sub.add_argument("--mode", default="fake", choices=["fake"], help="录制回放和真实模型还没有开放")
    options = parser.parse_args(arguments)
    split = lambda text: [item.strip() for item in text.split(",") if item.strip()]  # noqa: E731
    try:
        base = check_root(options.root)
        if options.command in ("plan", "run"):
            plan = planning.build(options.suite, options.case, split(options.feature), split(options.platform), options.times)
            if options.command == "plan":
                _say(json.dumps({**plan, "capabilities": planning.capabilities()}, ensure_ascii=False, indent=1))
                return 2 if plan["blocked"] else 0
            return _close(run_plan(plan, options.root, options.jobs), base)
        old = reporting.find(base, options.run)
        if options.command == "report":
            old["comparison"] = reporting.compare(old, reporting.find(base, options.compare) if options.compare else None)
            return _close(save(old, base), base)
        if options.command == "rerun":
            plan = planning.build(cases=[item["caseId"] for item in old["failures"]], platforms=sorted({item["platform"] for item in old["failures"]}))
            return _close(run_plan(plan, options.root), base)
        failure = old["failures"][options.failure - 1]
        report = run_plan(planning.build(cases=[failure["caseId"]], platforms=[failure["platform"]]), options.root, 1)
        again = report["failures"][0] if report["failures"] else None
        _say("同一个毛病，复现了" if reporting.same_failure(failure, again) else "没有复现出同一个毛病")
        return _close(report, base)
    except (ValueError, IndexError) as error:
        _say(f"没法开始：{error}")
        return 3
    except Blocked as error:
        _say(f"环境不满足：{error}")
        return 2
