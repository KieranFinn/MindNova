"""重放只接受本进程生成并冻结的内存对象，不读取代理提供的文件或过去的运行。"""

import copy
import hashlib
import json
import time
from pathlib import Path

from testing.agent.menu import Denied, price
from testing.runner import executor
from testing.runner.case import BadCase, read_case
from testing.runner.explore_reduce import Exhausted, minimize, signature
from testing.runner.journal import Journal
from testing.runner.sandbox import inside

MAX_ATTEMPTS = 12
MAX_ACTIONS = 120
MAX_TOTAL_CALLS = 40
SECONDS = 180


def fingerprint(failure: dict | None) -> str | None:
    if failure:
        return hashlib.sha256(json.dumps(signature(failure)).encode()).hexdigest()
    return None


def label(failure: dict | None, steps: list[dict]) -> None:
    """不同对象上的同类错误不能顶替原错误。与离线探索共用同一种五元签名。"""
    if failure:
        step = next(item for item in steps if item["id"] == failure["actionId"])
        if target := step.get("target", {}).get("$ref"):
            failure["logicalObject"] = target


def verify(journal: Journal, name: str, case: dict) -> dict:
    """与固定用例共用同一个校验器。落盘内容万一变了，不拿来执行。"""
    file = inside(journal.folder / name, journal.folder)
    receipt = journal.keep(name, case)
    parsed = read_case(file)
    if parsed != {**case, "digest": receipt["sha256"]}:
        raise Denied("changed")
    return parsed


def evidence(folder: Path, directory: Path) -> list[str]:
    """只给出本次实际有的证据，数据库副本、请求内容、环境等不进协议。"""
    base = inside(directory, folder)
    paths = [base / name for name in ("actions.jsonl", "main.webm", "observation.json")]
    paths.extend(sorted(base.glob("shots/A*.png")))
    paths.extend(sorted(base.glob("failure/A*.png")))
    return [path.relative_to(folder).as_posix() for path in paths
            if inside(path, base) == path and path.is_file() and not path.is_symlink()]


class Replay:
    def __init__(self, journal: Journal, pages: Path | None, first: dict, case: dict, deadline: float):
        self.journal, self.pages, self.deadline = journal, pages, deadline
        self.platform, self.case = first["platform"], copy.deepcopy(case)
        self.failure = copy.deepcopy(first["failure"])
        self.actions = sum(item["status"] in ("passed", "failed") for item in first["actions"])
        self.calls = first["model"]["logicalCalls"]
        self.attempts: list[dict] = []
        self.reduction: dict | None = None
        self.retried = False

    def _attempt(self, steps: list[dict]) -> dict | None:
        remaining = int(1000 * (self.deadline - time.monotonic()))
        if (remaining < 1000 or len(self.attempts) >= MAX_ATTEMPTS or self.actions + len(steps) > MAX_ACTIONS
                or self.calls + price(steps) > MAX_TOTAL_CALLS):
            raise Exhausted
        key = f"r{len(self.attempts) + 1:02}"
        folder = self.journal.folder
        limits = self.case["limits"]
        raw = {**self.case, "steps": steps, "limits": {**limits, "wallMs": min(remaining, limits["wallMs"])}}
        item = {"attempt": key, "status": "incomplete", "matches": False}
        self.attempts.append(item)
        try:
            parsed = verify(self.journal, f"attempts/{key}.json", raw)
        except BadCase:
            item["status"] = "invalid"
            self.journal.write("replay.jsonl", state="terminal", **item)
            return None
        self.journal.write("replay.jsonl", attempt=key, state="prepared", digest=parsed["digest"])
        result = executor.run_case(parsed, self.platform, folder.parent, folder.name, key, self.pages)
        self.actions += sum(item["status"] in ("passed", "failed") for item in result["actions"])
        self.calls += result["model"]["logicalCalls"]
        failure = result["failure"]
        label(failure, steps)
        ref = fingerprint(failure)
        item.update({
            "status": result["status"], "signature": ref, "matches": ref == fingerprint(self.failure),
            "evidence": evidence(folder, Path(result["evidence"])),
        })
        self.journal.write("replay.jsonl", state="terminal", **item)
        if time.monotonic() >= self.deadline:
            raise Exhausted
        return failure

    def again(self) -> None:
        if self.retried:
            raise Denied("retry_limit")
        self.retried = True
        try:
            self._attempt(self.case["steps"])
        except Exhausted:
            raise Denied("budget") from None

    def shrink(self) -> None:
        if self.reduction is not None:
            raise Denied("already_minimized")
        self.reduction = {"status": "incomplete", "confirmed": False}
        reduced = minimize(self.case["steps"], self.failure, self._attempt, max_tries=9, repeats=2,
                           max_seconds=self.deadline - time.monotonic())
        self.reduction = {key: reduced[key] for key in ("status", "matches", "repeats", "failureIndex")}
        # 缩减过程中只跑过一遍的候选还不能提交审核。再拿两个新库核实，原草案始终不改。
        self.reduction["confirmed"] = False
        if reduced["status"] not in ("unchanged", "reduced"):
            return
        steps = reduced["steps"]
        try:
            if steps != self.case["steps"] and not all(
                signature(self._attempt(steps)) == signature(self.failure) for _ in range(2)
            ):
                self.reduction["status"] = "flaky"
                return
        except Exhausted:
            self.reduction["status"] = "budget"
            return
        name = "case.reduced.json"
        parsed = verify(self.journal, name, {**self.case, "steps": steps})
        self.reduction.update(confirmed=True, steps=len(steps), draft=name, digest=parsed["digest"])
