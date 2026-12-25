"""案例里额外写明的检查。统一核对已经管到的不用重复写，这里放只有某一步才说得清的事。"""

from typing import Any, Callable

from testing.oracles.compare import Mismatch, differences
from testing.oracles.observe import project, read, steps_of
from testing.runner.registry import Step
from testing.runner.run import Run

Check = Callable[[Run, dict[str, Any], Step], list[Mismatch]]
CHECKS: dict[str, Check] = {}


def check(name: str) -> Callable[[Check], Check]:
    def register(function: Check) -> Check:
        CHECKS[name] = function
        return function
    return register


def _state(run: Run) -> dict[str, Any]:
    return project(read(run.box.database), run.b)


@check("db.count")
def count(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    return differences("db.count", args["equals"], len(read(run.box.database)[args["table"]]), args["table"])


@check("api.region_exists")
def region_exists(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    found = run.api.call("GET", f"/regions/{args['region']}")
    return differences("api.region_exists", args["region"], found["id"], "区域编号")


@check("history.append")
def history(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    """最后几步正好是这几种，而且都不是推算出来的。"""
    steps = steps_of(read(run.box.database), run.b)
    if region := args.get("region"):
        steps = [item for item in steps if item["region"] == run.n(region)]
    last = steps[-len(args["kinds"]):]
    return differences("history.append", args["kinds"], [item["kind"] for item in last], "最后几步") + differences(
        "history.append", args.get("inferred", False), any(item["inferred"] for item in last), "是不是推算的")


@check("generation.idle")
def idle(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    return differences("generation.idle", False, run.n(args["node"]) in _state(run)["generating"], "正在生成")


@check("message.completed_assistant")
def completed(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    wanted = run.n(args["message"])
    said = next((item for items in _state(run)["messages"].values() for item in items if item["id"] == wanted), {})
    return differences("message.completed_assistant", ["assistant", "completed"], [said.get("role"), said.get("status")], wanted or "")


@check("graph.branch")
def branch(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    node = _state(run)["nodes"][run.n(args["child"])]
    parent, through = run.n(args["parent"]), run.n(args["through"])
    return differences("graph.branch", [parent, [[parent, "branch", through]]], [node["parent"], node["sources"]], "来处")


@check("model.sees")
def sees(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    """这一步发给模型的内容里，一定有哪些字、一定没有哪些字。"""
    calls = run.engine.control("GET", "seen")["calls"]
    text = "\n".join(item["content"] for item in calls[-1]["messages"])
    found = [Mismatch("model.sees", "应当带上", word, "没有") for word in args.get("all", []) if word not in text]
    return found + [Mismatch("model.sees", "不该带上", word, "带了") for word in args.get("none", []) if word in text]


@check("ui.text")
def ui_text(run: Run, args: dict[str, Any], step: Step) -> list[Mismatch]:
    """界面上某一处现在的样子，例如输入框里的草稿。"""
    if not run.page:
        return []
    look = run.page.look()
    return differences("ui.text", args["equals"], look[args["part"]], args["part"])


def run_checks(run: Run, items: list[dict[str, Any]], step: Step) -> list[Mismatch]:
    found: list[Mismatch] = []
    for item in items:
        if item["check"] not in CHECKS:
            raise ValueError(f"没有这个检查：{item['check']}")
        found += CHECKS[item["check"]](run, run.b.resolve(item.get("args", {})), step)
    return found
