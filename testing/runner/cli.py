"""统一入口。退出码：0 全部通过，1 有失败，2 没测全，3 测试程序自己出错，4 中途停了。"""

import argparse
import json
import os
import secrets
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

from testing.recording.transcript import active, transcript
from testing.runner import explore, recorded, stress
from testing.runner import plan as planning
from testing.runner import report as reporting
from testing.runner.case import all_cases, read_case
from testing.runner.coverage import measure
from testing.runner.executor import run_case
from testing.runner.journal import now
from testing.runner.page import render
from testing.runner.pages import build as build_pages
from testing.runner.sandbox import Blocked, check_root, default_root, inside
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
    folder = inside(base / report["runId"], base)
    inside(folder / "report.json", folder).write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    inside(folder / "report.html", folder).write_text(render(report, folder), encoding="utf-8")
    return report


def _close(report: dict[str, Any], base: Path, *, new: bool = True) -> int:
    word = {"passed": "全部通过", "failed": "有没通过的", "incomplete": "没测全", "cancelled": "中途停了"}[report["overall"]]
    _say(f"\n{word}：案例 {report['scenarios']['passed']}/{report['scenarios']['planned']}，动作 {report['actions']['passed']}/{report['actions']['planned']}，真的发出去 {report['model']['externalCalls']} 次")
    for name in [*report["plan"]["missingPlatforms"], *report["plan"]["blocked"]]:
        _say(f"没测：{name}")
    _say(f"报告：{base / report['runId'] / 'report.html'}")
    code = CODES[report["overall"]]
    if new and (recorder := active.get()):
        recorder.save(inside(base / report["runId"], base), report, code)
    return code


def _split(text: str) -> list[str]:
    return [item.strip() for item in text.split(",") if item.strip()]


def _plan(opts: argparse.Namespace) -> dict[str, Any]:
    if opts.command == "explore":
        return explore.plan(opts.seed, opts.steps, opts.platform, opts.illegal_rate, opts.max_duration_s)
    filtered = opts.case or opts.feature or opts.platform
    if opts.mode == "replay":
        if opts.size or opts.jobs not in (None, 1) or opts.seed != 73 or opts.max_duration_s != 900:
            raise ValueError("模型回放一次只用一个样本场景，不能设置压力或并行参数")
        if not opts.cassette or opts.suite not in ("", "model-smoke") or filtered or opts.times not in (None, 1):
            raise ValueError("模型回放请单独用 --mode replay --cassette <场景目录>，每次在新库走一遍")
        return recorded.plan(opts.cassette, opts.rate)
    if opts.cassette or opts.rate:
        raise ValueError("样本路径与回放速度只用于 --mode replay")
    if opts.suite == "stress":
        if filtered or opts.jobs not in (None, 1):
            raise ValueError("压力测试独占一个进程，不能筛选案例或平台")
        times = 3 if opts.times is None else opts.times
        return stress.plan(opts.size or "small", opts.seed, times, opts.max_duration_s)
    if opts.size or opts.seed != 73 or opts.max_duration_s != 900:
        raise ValueError("规模、种子与限时用于压力或探索测试")
    if opts.jobs is not None and not 1 <= opts.jobs <= 8:
        raise ValueError("并行数应在 1 到 8 之间")
    return planning.build(opts.suite, opts.case, _split(opts.feature), _split(opts.platform), 1 if opts.times is None else opts.times)


def _start(opts: argparse.Namespace, base: Path) -> int:
    plan = _plan(opts)
    if opts.command == "plan" or (opts.command == "explore" and opts.plan_only):
        _say(json.dumps({**plan, "capabilities": planning.capabilities()}, ensure_ascii=False, indent=1))
        return 2 if plan["blocked"] else 0
    _say(f"MindNova {plan['app']['version']} · {plan['suite']} · {plan['mode']} · {len(plan['instances'])} 个实例 · 外发预算 0 次")
    if plan["missingPlatforms"]:
        _say("没有验证的平台　" + "、".join(plan["missingPlatforms"]))
    if plan["mode"] == "replay":
        result = recorded.run(plan, base, opts.cassette)
    elif plan["suite"] == "explore":
        result = explore.run(plan, base)
    elif plan["suite"] == "stress":
        result = stress.run(plan, base)
    else:
        return _close(run_plan(plan, base, opts.jobs or 2), base)
    return _close(save(result, base), base)


def _retry_plan(old: dict[str, Any]) -> dict[str, Any] | None:
    """只补跑实际失败的组合和已登记子套件，报告里不能指定新命令。"""
    pairs = list(dict.fromkeys((i["caseId"], i["platform"]) for i in old["failures"]))
    failed = [t["task"] for t in old["tasks"] if t.get("status") == "failed"]
    if not failed and not pairs:
        return None
    if failed:
        if old["plan"]["suite"] not in ("full-offline", "retry"):
            raise ValueError("原计划没有这些子检查")
        allowed = set(TASKS) & set(old["plan"].get("tasks", []))
        if not set(failed) <= allowed or len(set(failed)) != len(failed):
            raise ValueError("子检查未登记或重复")
    if pairs:
        plan = planning.build(cases=list(dict.fromkeys(name for name, _ in pairs)), platforms=sorted({p for _, p in pairs}))
        plan["instances"] = [item for item in plan["instances"] if (item["caseId"], item["platform"]) in pairs]
    else:
        plan = planning.build("full-offline")
        plan.update(instances=[], missingPlatforms=[], blocked=[], leftOut=[])
    plan["tasks"] = [name for name in TASKS if name in failed]
    plan.update(suite="retry", originalRun=old["runId"])
    paths = all_cases()
    plan["budget"]["logicalCalls"] = sum(read_case(paths[item["caseId"]])["limits"]["maxLogicalCalls"] for item in plan["instances"])
    return plan


def _previous(options: argparse.Namespace, base: Path) -> int:
    old = reporting.find(base, options.run)
    suite = old["plan"]["suite"]
    if options.command == "report":
        if options.compare:
            other = reporting.find(base, options.compare)
            compare = stress.compare if suite == "stress" else reporting.compare
            old["comparison"] = compare(old, other)
        return _close(save(old, base), base)
    special = {"explore": explore, "stress": stress, "model-smoke": recorded}
    if suite in special and (options.command == "reproduce" or old["failures"]):
        return _close(save(special[suite].reproduce(options.run, base), base), base)
    if options.command == "rerun":
        plan = _retry_plan(old)
        if not plan:
            _say("没有可补跑的失败案例或子检查。")
            return _close(old, base, new=False)
        return _close(run_plan(plan, base), base)
    if not 1 <= options.failure <= len(old["failures"]):
        raise ValueError("没有对应编号的失败记录")
    failure = old["failures"][options.failure - 1]
    report = run_plan(planning.build(cases=[failure["caseId"]], platforms=[failure["platform"]]), base, 1)
    again = report["failures"][0] if report["failures"] else None
    _say("同一个毛病，复现了" if reporting.same_failure(failure, again) else "没有复现出同一个毛病")
    return _close(report, base)


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="test_system.py", description="MindNova 自动化测试。默认离线，不联网，不花钱，不碰正式的对话。")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, note in (("plan", "只列出要跑什么、跑不了什么，不启动任何东西"), ("run", "跑起来，留下报告")):
        sub = commands.add_parser(name, help=note)
        sub.add_argument("--suite", default="", help="smoke、regression、full-offline、stress 或 model-smoke")
        sub.add_argument("--case", action="append", default=[])
        sub.add_argument("--feature", default="", help="只跑这几项功能，用逗号隔开")
        sub.add_argument("--platform", default="", help="api、browser，用逗号隔开")
        sub.add_argument("--times", type=int, help="换几个新库重跑，固定案例默认 1 次，压力默认 3 次")
        sub.add_argument("--jobs", type=int)
        sub.add_argument("--mode", choices=["fake", "replay"], default="fake")
        sub.add_argument("--cassette", type=Path, help="已封存的模型样本目录")
        sub.add_argument("--rate", type=float, default=0, help="回放速度，0 为即时")
        sub.add_argument("--size", help="压力规模，small、medium、large 或 20、200、1000")
        sub.add_argument("--seed", type=int, default=73)
        sub.add_argument("--max-duration-s", type=int, default=900)
    explore_cmd = commands.add_parser("explore", help="按种子组合业务动作，失败时在新库缩减")
    explore_cmd.add_argument("--seed", type=int, default=73)
    explore_cmd.add_argument("--steps", "--max-actions", type=int, default=50)
    explore_cmd.add_argument("--platform", choices=["api", "browser"], default="api")
    explore_cmd.add_argument("--illegal-rate", type=float, default=.12)
    explore_cmd.add_argument("--max-duration-s", type=int, default=900)
    explore_cmd.add_argument("--plan-only", action="store_true")
    explore_cmd.add_argument("--mode", choices=["fake"], default="fake")
    for name, note in (("report", "重新生成报告，可以和另一次比"), ("reproduce", "单独再跑某个失败，看是不是同一个毛病"), ("rerun", "把没通过的再跑一遍")):
        sub = commands.add_parser(name, help=note)
        sub.add_argument("--run", required=True)
        sub.add_argument("--compare", default="")
        sub.add_argument("--failure", type=int, default=1)
    for sub in commands.choices.values():
        sub.add_argument("--root", type=Path, default=default_root(), help="测试目录，不能在正式数据旁边")
        sub.add_argument("--record", action="store_true", help="保留全部浏览器窗口及原生自测画面")
    gallery = commands.add_parser("gallery", help="将带 --record 的测试整理成可在本机直接打开的回放目录")
    gallery.add_argument("--root", type=Path, default=default_root(), help="各次运行的上级目录")
    options = parser.parse_args(arguments)
    # 父进程的录制目录不能让普通冒烟检查也开始录屏。退出时恢复父进程设置。
    previous = os.environ.pop("MINDNOVA_RECORD_DIR", None)
    try:
        base = check_root(options.root)
        if options.command == "gallery":
            from testing.recording.theater import save as gallery_save
            dest = inside(base / "gallery", base)
            if not any(base.glob("*/status.json")):
                raise ValueError("还没有录制的测试，请在 run 或 explore 后加 --record")
            if not all(shutil.which(tool) for tool in ("ffmpeg", "ffprobe")):
                raise Blocked("导出视频回放需要本机的 ffmpeg 和 ffprobe")
            db = gallery_save(base, dest, {}, ready=False)
            return 2 if db["unfinished"] or db["pending"] else 0
        if options.record:
            os.environ["MINDNOVA_RECORD_DIR"] = str(base)
        enabled = options.record and options.command in ("run", "explore", "reproduce", "rerun")
        with transcript(arguments, enabled):
            if options.command in ("plan", "run", "explore"):
                return _start(options, base)
            return _previous(options, base)
    except (ValueError, IndexError) as error:
        _say(f"没法开始：{error}")
        return 3
    except Blocked as error:
        _say(f"环境不满足：{error}")
        return 2
    finally:
        if previous is None:
            os.environ.pop("MINDNOVA_RECORD_DIR", None)
        else:
            os.environ["MINDNOVA_RECORD_DIR"] = previous
