"""一次压力尝试的有限动作表。独立运行，进程树由外层看守，异常优先保存最早偏差。"""

import hashlib
import json
import os
import signal
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any, Callable

from testing.drivers.http_driver import Api
from testing.drivers.ui_rpc import Ui
from testing.runner import stress_actions as act
from testing.runner import pages
from testing.runner.journal import Journal, now
from testing.runner.run import Run
from testing.runner.sandbox import OWNER, Engine, Sandbox, inside
from testing.runner.stress_fixture import Region, identifier, prepare


def initial(box: Sandbox, config: dict) -> dict[str, Any]:
    return {
        **config["instance"], "title": f"{config['nodes']} 节点 · 离线负载与故障恢复", "mode": "fake",
        "digest": hashlib.sha256(repr((config["version"], config["size"], config["seed"])).encode()).hexdigest(),
        "startedAt": now(), "status": "passed", "actions": [], "failure": None, "evidence": str(box.path("evidence")),
        "metrics": {}, "model": {"logicalCalls": 0, "physicalCalls": 0, "externalCalls": 0}, "cleaned": False,
    }


def fail(result: dict, name: str, layer: str, reason: str) -> None:
    if result["failure"]:
        return
    result["status"] = "failed"
    actions = result["actions"]
    if actions and actions[-1]["id"] == name:
        actions[-1]["status"] = "failed"
    else:
        actions.append({"id": name, "type": name, "status": "failed", "ms": 0, "calls": 0})
    result["failure"] = {
        "actionId": name, "type": name, "layer": layer, "checkId": name, "path": name,
        "expected": "满足场景断言和资源预算", "actual": reason[:500], "all": [reason[:500]], "evidence": [],
        "lastGoodAction": next((item["id"] for item in reversed(actions) if item["status"] == "passed"), None),
    }


class Attempt:
    def __init__(self, box: Sandbox, config: dict):
        self.box = box
        self.config = config
        self.journal = Journal(box.path("evidence"))
        self.result = initial(box, config)
        self.metrics = self.result["metrics"]
        self.started = time.monotonic()
        self.seed = config["seed"]
        self.engine = Engine(box, pages=inside(Path(config["pages"]), box.folder.parents[2]), FAKE_CHUNK_DELAY="0.005")
        self.api = Api(self.engine.base, self.journal)
        self.ui: Ui | None = None
        self.call_index = 0

    def persist(self):
        self.result["durationMs"] = round(act.elapsed(self.started))
        self.result["finishedAt"] = now()
        self.journal.keep("progress.json", self.result)

    def step(self, name: str, layer: str, work: Callable[[], Any]):
        entry = {"id": name, "type": name, "status": "passed", "calls": 0}
        self.journal.write("actions.jsonl", action=name, type=name, state="prepared", layer=layer)
        self.result["actions"].append(entry)
        started = time.monotonic()
        try:
            result = work()
            if name in ("chat.send", "fault.retry") or name.startswith("concurrent."):
                entry["calls"] = len(self.engine.control("GET", f"seen?since={self.call_index}")["calls"])
                self.call_index += entry["calls"]
            return result
        except SystemExit:
            entry["status"] = "failed"
            raise
        except Exception as exc:
            fail(self.result, name, layer, f"{type(exc).__name__}：{exc}")
            self.journal.keep("failure/stack.txt", traceback.format_exc().encode())
            if self.ui and self.ui.process.poll() is None:
                try:
                    self.ui.send("shot", seconds=5, path=str(self.box.path("evidence", "failure", "page.png")))
                    self.journal.keep("failure/console.json", self.ui.send("problems"))
                except Exception:
                    pass
            raise
        finally:
            entry["ms"] = round(act.elapsed(started))
            self.sample_storage()
            self.journal.write("actions.jsonl", action=name, state=entry["status"], ms=entry["ms"])
            self.persist()

    def sample_storage(self):
        for key, path in (("dbBytes", self.box.database), ("walBytes", self.box.path("db", "main.db-wal"))):
            if path.is_file():
                self.metrics[key] = max(self.metrics.get(key, 0), path.stat().st_size)
            else:
                self.metrics.setdefault(key, 0)

    def browser(self, region: Region, baseline: Region | None):
        self.ui = Ui(self.box)
        before = time.monotonic()
        self.result["browser"] = self.ui.send("open", url=self.engine.base, seconds=65)["browser"]
        self.metrics["openBrowserMs"] = act.elapsed(before)
        if baseline:
            self.metrics.update(self.ui.act("stress.visit", region=baseline.id, ids=baseline.nodes, baseline=True))
        self.metrics.update(self.ui.act("stress.visit", region=region.id, ids=region.nodes, baseline=False))
        self.ui.send("shot", path=str(self.box.path("evidence", "graph.png")))

    def replay(self, region: Region):
        scene = json.loads(self.box.path("evidence", "scene.json").read_text(encoding="utf-8"))
        self.metrics.update(self.ui.act("stress.replay", ids=region.nodes, steps=region.steps, scene=scene))
        self.ui.send("shot", path=str(self.box.path("evidence", "replay.png")))
        self.ui.act("replay.close")
        if self.config["size"] == "large":
            self.metrics.update(self.ui.act("stress.viewport", scene=scene))
            self.ui.send("shot", path=str(self.box.path("evidence", "viewport.png")))
        problems = self.ui.send("problems")
        self.journal.keep("console.json", problems)
        act.require(not any(problems.values()), f"界面异常或外发：{problems}")
        self.ui.close()
        act.require(self.ui.process.poll() == 0, "浏览器驱动未正常退出")
        self.ui = None

    def check_calls(self) -> None:
        seen = self.engine.control("GET", "seen")
        self.journal.keep(f"model-{self.engine.starts}.json", seen)
        counts = self.result["model"]
        counts["logicalCalls"] += len(seen["calls"])
        counts["physicalCalls"] += sum(item["physical"] for item in seen["calls"])
        counts["externalCalls"] += len(seen["blocked"])
        act.require(not counts["physicalCalls"] and not counts["externalCalls"], "离线测试尝试发起外部请求")
        act.require(counts["logicalCalls"] <= self.config["budget"]["perAttemptCalls"], "离线模型调用超出预算")

    def execute(self):
        self.step("engine.start", "preflight", self.engine.start)
        run = Run(self.box, self.engine, self.journal, self.api, None)
        region, baseline = self.step("fixture.create", "storage", lambda: prepare(self.box, self.config["size"], self.seed))
        self.metrics["historySteps"] = region.steps
        self.metrics.update(self.step("graph.verify", "history", lambda: act.graph(run, region, bool(baseline))))
        self.step("ui.visit", "driver", lambda: self.browser(region, baseline))
        self.step("ui.replay", "history", lambda: self.replay(region))
        self.metrics.update(self.step("relations.preview", "business", lambda: act.relation(run, region)))
        self.metrics.update(self.step("chat.send", "business", lambda: act.chat(
            run, region.nodes[0], identifier(self.seed, "long-chat"), "继续分析最后一轮的损失曲线。",
        )))
        self.metrics.update(self.step("fault.retry", "storage", lambda: act.retry(run, region.nodes[-1], self.seed)))
        self.metrics.update(self.step("fault.rollback", "storage", lambda: act.rollback(run, region, self.seed)))
        if self.config["concurrency"]:
            ids = self.step("capsule.boundary", "storage", lambda: act.capsules(run, self.seed))
            for count in self.config["concurrency"]:
                result = self.step(f"concurrent.{count}", "business", lambda: act.concurrent(run, ids, self.seed, count))
                self.metrics.update(result)
        self.step("model.check", "model-fixture", self.check_calls)
        self.metrics.update(self.step("storage.restore", "storage", lambda: act.restore(run, region, self.seed)))
        self.step("restart.check", "model-fixture", self.check_calls)

    def close(self):
        before = time.monotonic()
        try:
            if self.ui:
                self.ui.close()
            self.api.close()
        finally:
            self.engine.stop()
        self.sample_storage()
        self.metrics["cleanupMs"] = act.elapsed(before)
        self.result["cleaned"] = not self.engine.alive() and (not self.ui or self.ui.process.poll() is not None)


def _terminate(*_args):
    raise SystemExit(124)


def _follow(parent: int):
    while os.getppid() == parent:
        time.sleep(.5)
    os.kill(os.getpid(), signal.SIGTERM)


def main():
    folder = Path(sys.argv[1]).resolve(strict=True)
    if Path.home() != folder / "home" or folder.name not in {f"a{i}" for i in range(1, 11)}:
        raise RuntimeError("只能由压力测试监视器在独立沙箱中启动")
    owner = (folder / OWNER).read_text(encoding="utf-8")
    box = Sandbox(folder, owner)
    config = json.loads(box.path("evidence", "schedule.json").read_text(encoding="utf-8"))
    if (owner != config["runId"] or folder.parents[2].name != owner or config["mode"] != "fake"
            or os.environ["MODEL_SETTINGS_PATH"] != str(box.path("settings", "model.json"))):
        raise RuntimeError("沙箱所有权或离线设置不符")
    signal.signal(signal.SIGTERM, _terminate)
    threading.Thread(target=_follow, args=(os.getppid(),), daemon=True).start()
    if config.get("buildOnly"):
        output = pages.build(folder.parents[2])
        Journal(box.path("evidence")).keep("build.json", {"fingerprint": output.name})
        return
    attempt = Attempt(box, config)
    try:
        attempt.execute()
    except Exception as exc:
        fail(attempt.result, "worker", "driver", f"{type(exc).__name__}：{exc}")
        traceback.print_exc()
    finally:
        try:
            attempt.close()
        finally:
            attempt.persist()


if __name__ == "__main__":
    main()
