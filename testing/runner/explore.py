"""生成、隔离执行、缩减和重放同一份动作。入口返回标准报告，由命令行统一保存。"""

import hashlib
import json
import re
import secrets
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from testing.runner import executor, pages, report
from testing.runner import plan as planning
from testing.runner.case import BadCase, read_case
from testing.runner.explore_gen import GENERATOR, MAX_CALLS, generate, validate
from testing.runner.explore_reduce import Exhausted, Steps, minimize, signature
from testing.runner.journal import Journal, now, read
from testing.runner.registry import find
from testing.runner.sandbox import Blocked, check_root, inside

ATTEMPTS = 20
ALLOWED = {
    "region.create", "region.select", "region.addRoot", "node.select", "node.rename", "node.delete", "branch.create",
    "chat.send", "chat.start", "chat.stop", "chat.retry", "abstract.preview", "abstract.apply", "graph.move",
    "capsule.create", "capsule.adopt", "capsule.return", "context.estimate", "replay.open", "replay.seek", "replay.close",
    "storage.upgradeTwice", "storage.backup", "storage.restore", "storage.verifySnapshot", "test.checkpoint", "test.reached",
    "test.fault", "test.concurrent", "page.reload",
}


def plan(
    seed: int, steps: int = 50, platform: str = "api", illegal_rate: float = .12, max_seconds: int = 900,
) -> dict[str, Any]:
    validate(seed, steps, platform, illegal_rate, max_seconds)
    return {
        "suite": "explore", "mode": "fake", "generator": GENERATOR, "seed": seed, "platform": platform,
        "steps": steps, "illegalRate": illegal_rate, "maxSeconds": max_seconds,
        "instances": [{"caseId": f"EXPLORE-{seed}", "platform": platform, "attempt": "a1"}],
        "tasks": [], "leftOut": [], "missingPlatforms": [], "app": planning.version(),
        "blocked": planning.missing_tools(platform == "browser"),
        "budget": {"logicalCalls": MAX_CALLS, "externalCalls": 0, "scenarioActions": steps, "seconds": max_seconds,
                   "totalActions": min(1200, steps * (ATTEMPTS + 1)), "shrinkAttempts": ATTEMPTS, "shrinkSeconds": 600},
    }


def _digest(case: dict) -> str:
    return hashlib.sha256(json.dumps(case, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _registry(case: dict) -> dict[str, int]:
    names = {step["type"] for step in case["steps"]}
    if not names <= ALLOWED:
        raise ValueError("重放含有未获许可的探索动作")
    return {name: find(name).version for name in sorted(names)}


def _check_replay(record: dict[str, Any], options: dict) -> None:
    case = record["case"]
    limits = case["limits"]
    if (record["mode"] != "fake" or record["generator"] != GENERATOR or case["modelModes"] != ["fake"] or case["fixture"] != "empty-v1"
            or case["platforms"] != [options["platform"]] or case["seed"] != options["seed"]
            or case["caseId"] != options["instances"][0]["caseId"] or limits["maxExternalCalls"] != 0
            or limits["maxLogicalCalls"] > MAX_CALLS or limits["maxActions"] > options["steps"]
            or len(case["steps"]) > limits["maxActions"] or limits["wallMs"] > options["maxSeconds"] * 1000):
        raise ValueError("重放只允许原有离线测试范围和预算")
    if _digest(case) != record["caseDigest"] or _registry(case) != record["registry"]:
        raise ValueError("重放文件内容或已注册动作版本发生变化")
    if ([tick["action"] for tick in record["schedule"]] != [step["id"] for step in case["steps"]]
            or not isinstance(record["app"], dict)):
        raise ValueError("重放调度与操作清单不符")
    for step in case["steps"]:
        data = step.get("input", {})
        if step["type"] in ("storage.backup", "storage.restore", "storage.verifySnapshot") and data.get("name") != "walk":
            raise ValueError("只能使用本次探索的快照")
        if step["type"] == "test.fault" and (
            data.get("point") not in ("model.start", "model.chunk") or data.get("action") not in ("hold", "error")
            or data.get("task") != "chat"
        ):
            raise ValueError("重放中有未登记的故障注入")


def _record(data: dict, options: dict) -> dict[str, Any]:
    case = data["case"]
    return {
        "mode": "fake", "generator": data["generator"], "seed": options["seed"], "platform": options["platform"],
        "steps": options["steps"], "illegalRate": options["illegalRate"], "maxSeconds": options["maxSeconds"],
        "app": options["app"], "case": case, "original": case, "registry": _registry(case), "caseDigest": _digest(case),
        "choices": data["choices"], "schedule": data["schedule"], "clock": "logical-action-index",
        "osSchedule": "加载和线程时序由操作系统决定，模型输出和取消位置由屏障控制。",
    }


def _describe_failure(record: dict, result: dict) -> None:
    failure = result["failure"]
    if not failure:
        return
    steps = record["original"]["steps"]
    index = next(i for i, step in enumerate(steps) if step["id"] == failure["actionId"])
    events = read(Path(result["evidence"]) / "actions.jsonl")
    tick = next((item["n"] for item in events if item.get("action") == failure["actionId"] and item["state"] == "failed"), None)
    record["failure"] = {
        **failure, "index": index + 1, "eventSeq": tick, "signature": signature(failure),
        "lastCheckpoint": next((step["id"] for step in reversed(steps[:index]) if step["type"] == "test.checkpoint"), None),
    }


class Session:
    """一次完整探索共用预算，原始尝试与每次缩减都用独立的新数据库和引擎。"""

    def __init__(self, options: dict, root: Path, record: dict):
        self.options, self.record = options, record
        self.platform = options["platform"]
        self.root = check_root(root)
        self.run_id = f"{datetime.now():%Y%m%d-%H%M%S}-explore-{secrets.token_hex(3)}"
        self.folder = self.root / self.run_id
        self.folder.mkdir(parents=True, mode=0o700)
        self.journal = Journal(self.folder)
        self.started_at, self.start = now(), time.monotonic()
        self.deadline = self.start + options["budget"]["seconds"]
        self.attempts: list[dict] = []
        self.used = self.calls = 0
        self.pages: Path | None = None

    def save(self) -> None:
        self.record["attempts"] = self.attempts
        self.record["reproduce"] = f"python3 scripts/test_system.py reproduce --run {self.run_id} --failure 1"
        self.journal.keep("repro.json", self.record)

    def attempt(self, case: dict) -> dict:
        number = len(self.attempts)
        attempt = f"s{number:02}" if number else "a1"
        if number:
            budget = self.options["budget"]
            required = sum(sum(find(step["type"]).calls.values()) for step in case["steps"])
            left = int(1000 * (self.deadline - time.monotonic()))
            if left < 1000 or self.used + len(case["steps"]) > budget["totalActions"] or self.calls + required > MAX_CALLS:
                raise Exhausted
            case = {**case, "limits": {**case["limits"], "wallMs": min(left, case["limits"]["wallMs"])}}
        path = f"attempts/{attempt}.json"
        self.journal.keep(path, case)
        parsed = read_case(self.folder / path)
        result = executor.run_case(parsed, self.platform, self.root, self.run_id, attempt, self.pages)
        count = sum(item["status"] in ("passed", "failed") for item in result["actions"])
        calls = result["model"]["logicalCalls"]
        self.used += count
        self.calls += calls
        failure = result["failure"]
        if failure:
            raw = next(step for step in case["steps"] if step["id"] == failure["actionId"])
            failure["logicalObject"] = raw.get("target", {}).get("$ref") or failure["path"]
        self.attempts.append({
            "attempt": attempt, "path": path, "digest": parsed["digest"], "actions": count, "calls": calls,
            "status": result["status"], "signature": signature(failure), "durationMs": result["durationMs"],
            "evidence": str(Path(result["evidence"]).relative_to(self.folder)),
        })
        self.save()
        return result

    def shrink(self, result: dict) -> None:
        original = self.record["original"]
        # 每个候选都受两道期限约束，接近缩减上限时不能再领一整次探索的时长。
        self.deadline = min(self.deadline, time.monotonic() + self.options["budget"]["shrinkSeconds"])

        def replay(steps: Steps) -> dict | None:
            try:
                return self.attempt({**original, "steps": steps})["failure"]
            except BadCase:
                # 缺失绑定的候选没有执行，更不能算作复现。
                return None

        reduction = minimize(original["steps"], result["failure"], replay, max_tries=ATTEMPTS)
        case = {**original, "steps": reduction.pop("steps")}
        retained = {step["id"] for step in case["steps"]}
        self.record["originalSchedule"] = self.record["schedule"]
        self.record["schedule"] = [row for row in self.record["originalSchedule"] if row["action"] in retained]
        self.record.update(case=case, caseDigest=_digest(case), registry=_registry(case), reduction=reduction)
        self.save()

    def execute(self, reproducing: bool = False) -> dict:
        cancelled = False
        results: list[dict] = []
        self.save()
        try:
            if not self.options["blocked"]:
                if self.platform == "browser":
                    self.pages = pages.build(self.root)
                result = self.attempt(self.record["case"])
                results.append(result)
                self.record["actions"] = result["actions"]
                _describe_failure(self.record, result)
                self.save()
                if result["failure"] and not reproducing and result["failure"]["layer"] != "budget":
                    self.shrink(result)
        except Blocked as error:
            self.options["blocked"].append(str(error))
        except KeyboardInterrupt:
            cancelled = True
        self.save()
        reduction = self.record.get("reduction", {})
        self.options["exploration"] = {
            "reproRef": "repro.json", "attempts": len(self.attempts), "actionsIncludingReduction": self.used,
            "callsIncludingReduction": self.calls, "shortest": len(self.record["case"]["steps"]),
            "reduction": {key: reduction[key] for key in ("status", "matches", "repeats") if key in reduction},
        }
        output = report.build(self.run_id, self.options, results, [], self.started_at,
                              round((time.monotonic() - self.start) * 1000), True, cancelled)
        output["model"]["logicalCalls"] = self.calls
        for failure in output["failures"]:
            failure["reproRef"] = "repro.json"
        return output


def run(options: dict[str, Any], root: Path) -> dict[str, Any]:
    if options.get("mode") != "fake" or options.get("suite") != "explore":
        raise ValueError("只支持离线随机探索")
    data = generate(options["seed"], options["steps"], options["platform"], options["illegalRate"], options["maxSeconds"])
    return Session(dict(options), root, _record(data, options)).execute()


def reproduce(run_id: str, root: Path) -> dict[str, Any]:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", run_id):
        raise ValueError("运行编号无效")
    base = check_root(root)
    folder = inside(base / run_id, base)
    path = inside(folder / "repro.json", folder)
    if not path.is_file() or path.stat().st_size > 5_000_000:
        raise ValueError("找不到有效的随机探索记录")
    try:
        old = json.loads(path.read_text(encoding="utf-8"))
        options = plan(old["seed"], old["steps"], old["platform"], old["illegalRate"], old["maxSeconds"])
        _check_replay(old, options)
        record = _record(old, options)
        previous = (old.get("failure") or {}).get("signature")
        if previous is not None and (not isinstance(previous, list) or len(previous) != 5 or not all(isinstance(part, str) for part in previous)):
            raise ValueError("随机探索错误签名格式不完整")
    except (KeyError, TypeError, AttributeError, json.JSONDecodeError) as error:
        raise ValueError("随机探索记录格式错误") from error
    record.update(reproducedFrom=run_id, originalApp=old["app"])
    output = Session(options, base, record).execute(reproducing=True)
    actual = signature(output["failures"][0]) if output["failures"] else None
    status = "matched" if previous and tuple(previous) == actual else "different" if actual else "not_reproduced" if previous else "passed"
    output["comparison"] = {"status": status if output["cases"] else "incomplete", "baselineRun": run_id,
                            "sourceChanged": old["app"] != options["app"]}
    return output
