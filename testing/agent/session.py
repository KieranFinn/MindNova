"""复用测试器的动作、核对和证据。一次连接只拥有一个初始场景。"""

import copy
import hashlib
import json
import secrets
import time
from contextlib import ExitStack
from pathlib import Path

from testing.agent import menu
from testing.agent.menu import Denied
from testing.agent.replay import MAX_ACTIONS, MAX_ATTEMPTS, MAX_TOTAL_CALLS, SECONDS, Replay, evidence, fingerprint, label, verify
from testing.drivers.http_driver import Api
from testing.drivers.ui_rpc import Ui
from testing.oracles.observe import project
from testing.runner import executor, pages, plan
from testing.runner.case import CASES
from testing.runner.journal import Journal
from testing.runner.run import Run
from testing.runner.sandbox import Engine, Sandbox, check_root, inside


def _objects(state: dict, steps: list[dict]) -> dict:
    """节点、父子关系和轮次来自真实库；仅投影已绑定的对象，不把任何正文回传。"""
    known = {name for step in steps for name in step.get("bind", {})}
    nodes = {
        key: {"virtual": bool(item["virtual"]), "parent": item["parent"] if item["parent"] in known else None,
              "messages": len(state["messages"].get(key, []))}
        for key, item in state["nodes"].items() if key in known
    }
    return {"regions": sorted(known.intersection(state["regions"])), "nodes": nodes}


class Session:
    def __init__(self, root: Path, platform: str):
        if platform not in ("api", "browser"):
            raise Denied("platform")
        self.root = check_root(root)
        self.id = "agent-" + secrets.token_hex(8)
        self.folder = inside(self.root / self.id, self.root)
        self.folder.mkdir(parents=True, mode=0o700)
        self.journal = Journal(self.folder)
        self.platform = platform
        self.deadline = time.monotonic() + SECONDS
        self.stack = ExitStack()
        self.run: Run | None = None
        self.pages: Path | None = None
        self.replay: Replay | None = None
        self.plan: dict = {}
        self.state = {"regions": [], "nodes": {}}
        self.steps: list[dict] = []
        self.status = "ready"
        self.entered = time.monotonic()
        self.result: dict = {"platform": platform, "status": "passed", "actions": [], "failure": None,
                             "model": {"logicalCalls": 0, "externalCalls": 0}}
        self.draft: dict | None = None
        self.fixed = False
        self.capability = {
            "platform": platform, "mode": "fake", "app": plan.version(), "phrases": list(menu.PLANS),
            "actions": sorted(menu.ACTIONS), "blocked": bool(plan.missing_tools(platform == "browser")),
            "limits": {"steps": menu.MAX_STEPS, "logicalCalls": menu.MAX_CALLS, "externalCalls": 0, "seconds": SECONDS,
                       "replays": MAX_ATTEMPTS, "totalSteps": MAX_ACTIONS, "totalLogicalCalls": MAX_TOTAL_CALLS},
        }
        self.journal.keep("capability.json", self.capability)

    def close(self, status: str = "incomplete") -> None:
        if self.status in ("ready", "running"):
            self.status = status
        self.stack.close()
        self.journal.keep("report.json", self.summary())

    def summary(self) -> dict:
        failure = self.result["failure"]
        output = {
            "runId": self.id, "platform": self.platform, "mode": "fake", "status": self.status, "plan": self.plan,
            "business": "reviewed" if self.fixed else "unverified", "objects": self.state,
            "checks": [{key: item[key] for key in ("id", "type", "status", "driver") if key in item}
                       for item in self.result["actions"]],
            "logicalCalls": self.result["model"]["logicalCalls"], "externalCalls": 0, "draft": self.draft,
            "evidence": evidence(self.folder, Path(self.result["evidence"])) if "evidence" in self.result else [],
        }
        if failure:
            output["failure"] = {key: failure.get(key) for key in ("actionId", "lastGoodAction", "type", "layer", "checkId")}
            output["failure"]["signature"] = fingerprint(failure)
        if self.replay:
            output.update(attempts=self.replay.attempts, reduction=self.replay.reduction,
                          totalSteps=self.replay.actions, totalLogicalCalls=self.replay.calls)
        return copy.deepcopy(output)

    def available(self) -> list[dict]:
        if self.status not in ("ready", "running") or self.fixed or self.capability["blocked"] or time.monotonic() >= self.deadline:
            return []
        return [menu.public(step) for step in menu.choices(self.steps, self.platform)]

    def _check(self) -> None:
        if time.monotonic() >= self.deadline:
            self.close()
            raise Denied("budget")
        if self.status not in ("ready", "running"):
            raise Denied("frozen")
        if self.capability["blocked"]:
            self.close()
            raise Denied("unavailable")

    def _begin(self, name: str, steps: list[dict], seed: int = menu.SEED) -> None:
        self._check()
        self.plan = {
            "suite": name, "seed": seed, "platform": self.platform, "mode": "fake",
            "steps": [step["type"] for step in steps], "logicalCalls": menu.price(steps), "externalCalls": 0,
        }
        self.journal.keep("plan.json", self.plan)
        self.status = "running"
        self.entered = time.monotonic()
        if self.platform == "browser":
            self.pages = pages.build(self.folder)
        self._check()

    def _open(self) -> Run:
        box = Sandbox.create(self.root, self.id, "AGENT-DRAFT", self.platform + "-fake", "a1")
        journal = Journal(box.path("evidence"))
        self.result.update(caseId="AGENT-DRAFT", evidence=str(journal.folder))
        engine = Engine(box, pages=self.pages)
        self.stack.callback(engine.stop)
        engine.start()
        api = Api(engine.base, journal, seconds=15)
        self.stack.callback(api.close)
        page = None
        if self.platform == "browser":
            page = Ui(box)
            self.stack.callback(page.close)
            page.send("open", url=engine.base)
        return Run(box, engine, journal, api, page)

    def _finish(self, case: dict) -> None:
        self.status = self.result["status"]
        if self.status == "passed" and (
            time.monotonic() >= self.deadline or not self.result["actions"]
            or self.result["actions"][-1]["type"] == "abstract.preview"
        ):
            self.status = "incomplete"
        if not self.fixed:
            self.draft = self.journal.keep("case.draft.json", case)
        self.stack.close()
        if self.platform == "browser":
            movie = inside(Path(self.result["evidence"]) / "main.webm", self.folder)
            if self.status == "passed" and (not movie.is_file() or movie.stat().st_size == 0):
                self.status = "incomplete"
        if self.status == "failed":
            label(self.result["failure"], case["steps"])
            self.replay = Replay(self.journal, self.pages, self.result, case, self.deadline)
        self.close()

    def execute(self, action: dict) -> None:
        self._check()
        options = menu.choices(self.steps, self.platform)
        if not options:
            raise Denied("budget")
        # JSON 序列化后比较，避免 Python 把 True 和 1、1.0 当成同一个值。
        request = json.dumps(action, sort_keys=True)
        for option in options:
            if json.dumps(menu.public(option), sort_keys=True) == request:
                if self.status == "ready":
                    self._begin("manual", [])
                self._step(option)
                return
        raise Denied("action")

    def _step(self, step: dict) -> None:
        self._check()
        case = menu.draft([*self.steps, step], self.platform)
        parsed = verify(self.journal, "decisions/" + step["id"] + ".json", case)
        if self.run is None:
            self.run = self._open()
        self._check()
        self.steps.append(step)
        if self.plan["suite"] == "manual":
            self.plan.update(steps=[item["type"] for item in self.steps], logicalCalls=menu.price(self.steps))
            self.journal.keep("plan.json", self.plan)
        # 原执行器登记 prepared / terminal、绑定、核对首个偏差并保留现场。
        executor._steps({**parsed, "steps": [step]}, self.platform, self.run, self.result, self.entered)
        self.result["model"]["logicalCalls"] = self.run.calls_total
        if self.result["failure"]:
            self._finish(case)
            return
        self.state = _objects(project(self.run.tables, self.run.b), self.steps)
        self.run.journal.keep("observation.json", self.state)
        if self.run.page:
            shot = self.run.box.path("evidence", "shots", step["id"] + ".png")
            shot.parent.mkdir(exist_ok=True)
            self.run.page.send("shot", seconds=10, path=str(shot))
        self._check()

    def _fixed(self) -> None:
        file = inside(CASES / "core/branch-001.json", CASES)
        if not file.is_file() or file.stat().st_size > 64_000:
            raise Denied("catalog")
        content = file.read_bytes().replace(b"\r\n", b"\n")
        if hashlib.sha256(content).hexdigest() != menu.FIXED_SHA256:
            raise Denied("catalog")
        raw = json.loads(content)
        steps = raw["steps"]
        if (raw["caseId"] != menu.FIXED or self.platform not in raw["platforms"] or "fake" not in raw["modelModes"]
                or not {step["type"] for step in steps} <= menu.ACTIONS or len(steps) > menu.MAX_STEPS
                or menu.price(steps) > menu.MAX_CALLS):
            raise Denied("catalog")
        self.fixed = True
        self._begin(menu.FIXED, steps, raw["seed"])
        parsed = verify(self.journal, "fixed.json", raw)
        self.result = executor.run_case(parsed, self.platform, self.root, self.id, "a1", self.pages)
        self.state = _objects(self.result["final"]["state"], steps)
        self._finish(raw)

    def choose(self, phrase: str) -> None:
        if not isinstance(phrase, str) or phrase not in menu.PLANS:
            raise Denied("phrase")
        name = menu.PLANS[phrase]
        if name == "retry":
            if not self.replay:
                raise Denied("no_failure")
            self.replay.again()
            return
        if self.status != "ready":
            raise Denied("frozen")
        if name == "full-offline":
            full = plan.build("full-offline")
            self.plan = {key: full[key] for key in ("suite", "instances", "tasks", "mode", "budget", "missingPlatforms")}
            self.plan.update(reason="outside_agent_budget", executed=False)
            self.journal.keep("plan.json", self.plan)
            self.close()
        elif name == menu.FIXED:
            self._fixed()
        else:
            steps = menu.route(name, self.platform)
            self._begin(name, steps)
            for step in steps:
                self._step(step)
                if self.status == "failed":
                    return
            self.report()

    def report(self) -> None:
        if self.status == "running" and self.steps:
            self._finish(menu.draft(self.steps, self.platform))
        else:
            self.close()

    def minimize(self) -> None:
        if not self.replay or self.fixed:
            raise Denied("no_draft_failure")
        self.replay.shrink()
