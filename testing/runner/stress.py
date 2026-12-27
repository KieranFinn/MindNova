"""离线压力测试入口。串行运行独立实例，记录硬预算、完整采样和可重复的动作前缀。"""

import json
import math
import os
import re
import secrets
import shutil
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from testing.runner import report
from testing.runner import plan as planning
from testing.runner.journal import Journal, now
from testing.runner.sandbox import Blocked, Sandbox, check_root, inside
from testing.runner.stress_fixture import SHAPE
from testing.runner.stress_resources import device, ram_mib, summary, watch
from testing.runner.stress_worker import fail, initial

VERSION = "stress-v1"
# 含 Chromium 多进程、视频编码器和两个 Python 进程的整棵树，仍受主机内存四分之一约束。
LIMITS = {"small": 1536, "medium": 1792, "large": 2304}
HISTORICAL = {"baselineLayoutMs": "随机树排版", "baselineSwitchMs": "20 次切换的上中位数"}


def plan(size: str = "small", seed: int = 73, times: int = 3, max_seconds: int = 900) -> dict[str, Any]:
    size = {str(nodes): name for name, (nodes, _) in SHAPE.items()}.get(str(size), str(size))
    if size not in SHAPE:
        raise ValueError("压力档案只接受 small、medium、large 或 20、200、1000")
    if type(seed) is not int or not 0 <= seed < 2**32 or type(times) is not int or not 3 <= times <= 10:
        raise ValueError("使用非负 32 位种子，每个压力档案独立运行 3–10 次")
    if type(max_seconds) is not int or not 1 <= max_seconds <= 3600:
        raise ValueError("压力测试的时间上限是 1–3600 秒")
    nodes, depth = SHAPE[size]
    max_memory = min(LIMITS[size], ram_mib() // 4 or LIMITS[size])
    return {
        "suite": "stress", "mode": "fake", "size": size, "seed": seed, "times": times, "maxSeconds": max_seconds,
        "nodes": nodes, "depth": depth, "generator": VERSION, "platform": "browser", "workers": 1,
        "concurrency": [2, 4, 8] if size == "large" else [], "fakeChunkDelayMs": 5, "build": "vite production",
        "instances": [{"caseId": f"STRESS-{nodes}", "platform": "browser", "attempt": f"a{i + 1}"} for i in range(times)],
        "tasks": [], "leftOut": [], "missingPlatforms": [], "app": planning.version(), "blocked": planning.missing_tools(True),
        "budget": {"logicalCalls": 40 * times, "perAttemptCalls": 40, "externalCalls": 0, "seconds": max_seconds, "maxRssMiB": max_memory},
    }


def thresholds(metrics: dict) -> list[str]:
    return [
        f"200 节点{label}需低于 100 ms，实际 {metrics[name]:.2f} ms"
        for name, label in HISTORICAL.items() if metrics.get(name, 0) >= 100
    ]


def regressed(actual: float, baseline: list[float]) -> bool:
    if len(baseline) < 5:
        return False
    prior = summary(baseline)["p95"]
    return actual > 1.2 * prior and actual > prior + 50


def _observations(data: dict) -> dict[str, list[float]]:
    """每个独立进程只计一次。一个进程的 20 次切换使用其 p95，不能充作 20 个基线样本。"""
    times = data["plan"]["times"]
    if type(times) is not int or not 3 <= times <= 10 or len(data["cases"]) != times:
        raise ValueError("压力报告缺少独立尝试")
    if {case["attempt"] for case in data["cases"]} != {f"a{i + 1}" for i in range(times)}:
        raise ValueError("压力尝试重复或缺失")
    result: dict[str, list[float]] = {}
    for case in data["cases"]:
        if case["status"] != "passed":
            raise ValueError("不能拿未通过的样本比较性能")
        for key, value in case["metrics"].items():
            if not key.endswith("Ms") or key == "sampledCpuMs":
                continue
            points = value if isinstance(value, list) else [value]
            if not points or any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in points):
                raise ValueError("压力报告存在无效耗时")
            result.setdefault(key, []).append(summary(points)["p95"])
    if any(len(samples) != times for samples in result.values()):
        raise ValueError("压力报告缺少部分观测值")
    return result


def compare(current: dict, baseline: dict | None) -> dict:
    if not baseline:
        return {"status": "no_comparable_baseline"}

    def environment(data: dict) -> tuple:
        meta, hardware = data["plan"], data["performance"]["device"]
        return (
            tuple(meta[k] for k in ("size", "seed", "mode", "generator", "build", "fakeChunkDelayMs", "concurrency", "recordVideo")),
            tuple(hardware[k] for k in ("os", "cpu", "ramMiB", "cores", "shell", "node", "python")),
            data["environment"]["browser"],
        )

    result: dict[str, Any] = {}
    try:
        result["baselineRun"] = baseline["runId"]
        if any(data["plan"]["suite"] != "stress" for data in (current, baseline)):
            return {**result, "status": "no_comparable_baseline"}
        if current["overall"] != "passed" or baseline["overall"] != "passed":
            return {**result, "status": "incomplete"}
        if environment(current) != environment(baseline):
            return {**result, "status": "no_comparable_baseline"}
        before, after = _observations(baseline), _observations(current)
    except (KeyError, TypeError, AttributeError, ValueError, OverflowError):
        return {**result, "status": "incomplete"}
    samples = min(map(len, before.values()), default=0)
    if samples < 5 or min(map(len, after.values()), default=0) < 3:
        return {**result, "status": "insufficient_samples", "baselineSamples": samples}
    metrics = {}
    for key in sorted(before.keys() & after.keys()):
        p95 = summary(after[key])["p95"]
        metrics[key] = {"baselineP95": summary(before[key])["p95"], "p95": p95, "regressed": regressed(p95, before[key])}
    return {
        **result, "status": "compared", "baselineSamples": samples, "metrics": metrics,
        "regressions": [name for name, values in metrics.items() if values["regressed"]],
        "improvements": [key for key, item in metrics.items() if item["p95"] < .8 * item["baselineP95"] and item["baselineP95"] - item["p95"] > 50],
        "added": sorted(after.keys() - before.keys()), "missing": sorted(before.keys() - after.keys()), "changedCases": [],
    }


def _attempt(base: Path, options: dict, config: dict, deadline: float) -> dict:
    instance = config["instance"]
    box = Sandbox.create(base, config["runId"], instance["caseId"], "browser-fake", instance["attempt"])
    started = time.monotonic()
    named = initial(box, config)
    if started < deadline:
        usage = watch(box, config, deadline)
        saved = box.path("evidence", "progress.json")
        if saved.is_file():
            named = json.loads(saved.read_text(encoding="utf-8"))
        named["metrics"].update(usage["metrics"])
        if usage["limit"]:
            fail(named, "budget", "performance", usage["limit"])
    else:
        named["cleaned"] = True
        fail(named, "budget", "performance", "超过整次压力测试时间上限")
    metrics = named["metrics"]
    if not named["failure"]:
        if options["size"] == "medium" and not HISTORICAL.keys() <= metrics.keys():
            fail(named, "thresholds", "performance", "缺少历史排版或切换指标")
        elif errors := thresholds(metrics):
            fail(named, "thresholds", "performance", "；".join(errors))
        elif not named["cleaned"]:
            fail(named, "cleanup", "cleanup", "压力测试进程未正常清理")
    named["finishedAt"] = now()
    named["durationMs"] = round((time.monotonic() - started) * 1000)
    metrics["artifactBytes"] = sum(file.stat().st_size for file in box.folder.rglob("*") if file.is_file())
    Journal(box.path("evidence")).keep("result.json", named)
    return named


def _stats(results: list[dict]) -> dict[str, Any]:
    observations: dict[str, list[float]] = {}
    for item in results:
        for name, value in item["metrics"].items():
            values = value if isinstance(value, list) else [value]
            observations.setdefault(name, []).extend(round(v, 3) for v in values)
    return {key: summary(values) for key, values in sorted(observations.items()) if values}


def _repro(result: dict, options: dict, run_dir: Path):
    item = result["cases"][-1]
    command = (f"python3 scripts/test_system.py run --suite stress --size {options['size']} --seed {options['seed']} "
               f"--times {options['times']} --max-duration-s {options['maxSeconds']}")
    if options.get("recordVideo"):
        command += " --record"
    result["failures"][0]["rerun"] = command
    Journal(run_dir).keep("repro.json", {
        "mode": "fake", "generator": VERSION, "app": options["app"], "seed": options["seed"], "size": options["size"],
        "attempt": item["attempt"], "prefix": [entry["id"] for entry in item["actions"]],
        "signature": result["failures"][0], "resources": "resources.jsonl", "dispatch": "dispatch.jsonl",
        "schedule": "schedule.json", "command": command,
    })


def _build(base: Path, run_id: str, options: dict, deadline: float, results: list[dict]) -> tuple[Path | None, dict]:
    """构建也受整次时间和内存上限约束。单独计量，避免污染第一次业务测量。"""
    box = Sandbox.create(base, run_id, "prepare", "browser-fake", "a1")
    config = {key: options[key] for key in ("mode", "seed", "size", "nodes", "budget")}
    config.update(buildOnly=True, runId=run_id, version=VERSION, instance=options["instances"][0])
    started = time.monotonic()
    result = initial(box, config)
    watched = watch(box, config, deadline)
    metrics = {**watched["metrics"], "durationMs": round((time.monotonic() - started) * 1000)}
    output = box.path("evidence", "build.json")
    if watched["limit"] or not output.is_file():
        fail(result, "build", "performance", watched["limit"] or "没有构建产物")
        result.update(durationMs=metrics["durationMs"], finishedAt=now(), cleaned=True)
        results.append(result)
        Journal(box.path("evidence")).keep("result.json", result)
        return None, metrics
    fingerprint = json.loads(output.read_text(encoding="utf-8"))["fingerprint"]
    folder = inside(box.folder.parents[2] / "pages" / fingerprint, box.folder.parents[2])
    return folder, {**metrics, "fingerprint": fingerprint}


def run(options: dict, root: Path) -> dict[str, Any]:
    run_id = f"{datetime.now():%Y%m%d-%H%M%S}-stress-{secrets.token_hex(3)}"
    base = check_root(root)
    target = inside(base / run_id, base)
    target.mkdir(mode=0o700, parents=True)
    started, at = now(), time.monotonic()
    expected = plan(options["size"], options["seed"], options["times"], options["maxSeconds"])
    if any(expected[key] != options[key] for key in ("suite", "mode", "instances", "workers", "budget", "concurrency", "nodes")):
        raise ValueError("压力测试只允许原定离线预算和动作")
    options["recordVideo"] = bool(os.environ.get("MINDNOVA_RECORD_DIR"))
    deadline = at + options["maxSeconds"]
    results: list[dict] = []
    cancelled = False
    hardware, build = {}, {}
    try:
        if not options["blocked"]:
            hardware = device()
            if shutil.disk_usage(target).free < 1024**3:
                raise Blocked("测试目录剩余空间不足 1 GiB")
            built, build = _build(base, run_id, options, deadline, results)
            for instance in options["instances"] if built else []:
                config = {key: options[key] for key in ("mode", "seed", "size", "nodes", "budget", "concurrency")}
                config.update(runId=run_id, version=VERSION, pages=str(built), instance=instance,
                              build=built.name, loadAvg=list(os.getloadavg()))
                current = _attempt(base, options, config, deadline)
                results.append(current)
                print(f"{instance['caseId']} {instance['attempt']} · {current['status']} · {current['durationMs']} ms", flush=True)
                if current["failure"]:
                    break
    except KeyboardInterrupt:
        cancelled = True
    except Blocked as exc:
        options["blocked"].append(str(exc))
    output = report.build(run_id, options, results, [], started, round((time.monotonic() - at) * 1000),
                          all(result["cleaned"] for result in results), cancelled)
    passed = sum(item["status"] == "passed" for item in results)
    output["performance"] = {
        "clock": "monotonic", "device": hardware, "build": build, "stats": _stats(results),
        "thresholds": {"historicalMsExclusive": 100, "minimumSamples": 5, "relative": .2, "absoluteMs": 50},
        "baseline": {"samples": passed, "status": "available" if output["overall"] == "passed" and passed >= 5 else "insufficient_samples"},
        "sampling": "独立空库和浏览器进程，进程树每 250 ms 取样，CPU 为观测累计值；saveMs 从发出到读回。",
    }
    if output["failures"]:
        _repro(output, options, target)
    return output


def reproduce(run_id: str, root: Path) -> dict[str, Any]:
    """从原档案重新生成，忽略报告中所有路径、动作和命令，始终在新的离线沙箱运行。"""
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", run_id):
        raise ValueError("压力测试运行编号无效")
    base = check_root(root)
    folder = inside(base / run_id, base)
    file = inside(folder / "report.json", folder)
    if not file.is_file() or file.stat().st_size > 5_000_000:
        raise ValueError("找不到有效压力测试报告")
    try:
        old = json.loads(file.read_text(encoding="utf-8"))
        spec = old["plan"]
        if old["runId"] != run_id or spec["suite"] != "stress" or spec["generator"] != VERSION or spec["mode"] != "fake":
            raise ValueError("需要同版本的离线压力测试报告")
        options = plan(spec["size"], spec["seed"], spec["times"], spec["maxSeconds"])
        previous = next(iter(old["failures"]), None)
        changed = old["app"] != options["app"]
        if previous and any(not isinstance(previous.get(key), str) for key in ("actionId", "checkId", "layer", "path")):
            raise ValueError("压力测试失败签名不完整")
    except (KeyError, TypeError, AttributeError, json.JSONDecodeError) as exc:
        raise ValueError("压力测试报告格式错误") from exc
    current = run(options, base)
    actual = next(iter(current["failures"]), None)
    if previous:
        status = "matched" if report.same_failure(previous, actual) else "different" if actual else "not_reproduced"
        current["comparison"] = {"status": status if current["cases"] else "incomplete", "baselineRun": run_id}
    else:
        current["comparison"] = compare(current, old)
    current["comparison"]["sourceChanged"] = changed
    return current
