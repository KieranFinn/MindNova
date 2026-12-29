"""每个动作之后的核对。先看原始记录，再读接口：接口会顺手补记，先读它就看不出漏了哪一步。"""

import json
import subprocess
import time
from typing import Any

from testing.oracles import context
from testing.oracles.compare import Mismatch, differences
from testing.oracles.observe import dangling, project, read, steps_of
from testing.oracles.observe_knowledge import replay_knowledge
from testing.runner.registry import Action, Step
from testing.runner.run import Run
from testing.runner.sandbox import ROOT

# 这几样里的先后没有意义
UNORDERED = ("nodes", "children")


def _plain(step: dict[str, Any]) -> dict[str, Any]:
    data = {key: sorted(value) if key in UNORDERED else value for key, value in step["data"].items()}
    return {**{key: value for key, value in step.items() if key != "seq"}, "data": data}


def after(run: Run, step: Step, action: Action) -> list[Mismatch]:
    """动作做完之后，从里到外查一遍。返回所有对不上的地方，第一条就是首个偏差。"""
    expected = step.raw.get("calls", action.calls)
    if action.pending:  # 还没做完，欠着的调用等下一个说好的位置一起核对
        for task, count in expected.items():
            run.owed[task] = run.owed.get(task, 0) + count
        return []
    expected = {task: expected.get(task, 0) + run.owed.pop(task, 0) for task in [*expected, *(key for key in run.owed if key not in expected)]}
    found = _calls(run, step, expected)
    run.tables = read(run.box.database)
    found += differences("history.raw", [_plain(item) for item in run.world.steps], [_plain(item) for item in steps_of(run.tables, run.b)])
    found += differences("db.state", run.world.project(), project(run.tables, run.b))
    found += [Mismatch("db.dangling", "引用", "没有悬空", text) for text in dangling(run.tables)]
    if not found and run.page and action.page:
        found += _page(run, step.raw.get("allows", []))
    if not found and run.whole:
        run.whole = False
        found += _replay(run)
    return found


def _calls(run: Run, step: Step, expected: dict[str, int]) -> list[Mismatch]:
    if run.engine.starts != run.started:  # 换了一个引擎进程，从头数
        run.started, run.calls_seen = run.engine.starts, 0
    seen = run.engine.control("GET", f"seen?since={run.calls_seen}")
    run.calls_seen += len(seen["calls"])
    run.calls_total += len(seen["calls"])
    if seen["calls"]:
        run.journal.keep(f"model/{step.id}.json", seen["calls"])
    counts: dict[str, int] = {}
    for call in seen["calls"]:
        counts[call["task"]] = counts.get(call["task"], 0) + 1
    found = differences("model.calls", expected, counts, "调用次数")
    found += differences("network", step.raw.get("blocked", []), seen["blocked"], "想连外面")
    found += differences("network", 0, sum(call["physical"] for call in seen["calls"]), "真正发出去的请求")

    run.waiting += [call for call in seen["calls"] if call["task"] == "chat"]
    if run.talks:
        rows = read(run.box.database)["messages"]
        texts = {run.b.names[row["id"]]: row["content"] for row in rows if row["id"] in run.b.names}
        asked = {run.b.names.get(row["id"]): row["request_id"] for row in rows}
        # 首字前中断的用户消息只有审计信息。用量核对需要回答本身的回执。
        receipts = {row["request_id"]: json.loads(row["context_trace"]) for row in rows
                    if row["role"] == "assistant" and row["context_trace"]}
        merges = {run.b.names[row["id"]]: row["content"] for row in read(run.box.database).get("merges", []) if row["id"] in run.b.names}
        for node, question, text, whole in run.talks:
            call = next((item for item in run.waiting if item["messages"][-1]["content"].endswith(text)), None)
            if call is None:
                found.append(Mismatch("model.calls", f"对「{text[:20]}」的调用", "有一次", "没有"))
                continue
            run.waiting.remove(call)
            opening = [merges[name] for name in run.world.openings(node)]
            found += context.check(run.world, call, node, question, texts, opening, whole, receipts.get(asked[question]))
    run.talks = []
    return found


def _page(run: Run, allowed: list[str]) -> list[Mismatch]:
    """界面最后要停在和小账本一样的样子。存完到画好有一小会儿，所以等它一下。"""
    assert run.page
    deadline = time.monotonic() + 4
    while True:
        look = run.page.send("inspectRegions") if len(run.world.regions) > 1 else run.page.look()
        found = _compare_page(run, look)
        if not found or time.monotonic() > deadline:
            break
        time.sleep(0.1)
    trouble = run.page.send("problems")
    found += [Mismatch("ui.errors", "页面", "没有报错", text[:300]) for text in trouble["errors"] if not any(part in text for part in allowed)]
    found += [Mismatch("network", "页面", "不连外面", origin) for origin in trouble["outside"]]
    return found


def _compare_page(run: Run, look: dict[str, Any]) -> list[Mismatch]:
    found: list[Mismatch] = []
    world = run.world
    if run.region in world.regions:
        inside = {run.b.of(key): item for key, item in world.nodes.items() if item["region"] == run.region}
        shape = {real: {"title": item["title"], "virtual": item["virtual"]} for real, item in inside.items()}
        for part in ("tree", "graph") if look["graph"] is not None else ("tree",):
            found += differences(f"ui.{part}", shape, {item["id"]: {"title": item["title"], "virtual": item["virtual"]} for item in look[part]}, "节点")
    regions = {run.b.of(key): value["name"] for key, value in world.regions.items()}
    if look.get("collapsed") and regions:
        active = [row["id"] for row in look["regions"] if row["active"]]
        expected = [run.b.of(run.region)] if run.region in world.regions else active
        found += differences("ui.regions", expected, active, "当前区域")
        found += differences("ui.regions", 1, len(look["regions"]), "收起时只显示当前区域")
        # 弹窗、移动端抽屉遮住开关时只核对可见行。可操作时驱动还会真实展开并检查全部区域。
        if "expandedRegions" not in look:
            regions = {key: regions[key] for key in active if key in regions}
    items = look.get("expandedRegions", look["regions"])
    found += differences("ui.regions", sorted(regions.items()), sorted((item["id"], item["name"]) for item in items), "区域与名称")
    if not world.regions and not run.focused:
        found += differences("ui.welcome", True, look.get("welcome"), "首问入口")
    found += differences("ui.capsules", [run.b.of(key) for key in world.queue[:20]], [item["id"] for item in look["capsules"]], "最近的灵感胶囊")
    if run.focused:
        found += differences("ui.title", world.nodes[run.focused]["title"], look["title"], "标题")
        wanted = [[run.b.of(item["id"]), item["status"]] for item in world.messages.get(run.focused, [])]
        found += differences("ui.messages", wanted, [[item["id"], item["status"]] for item in look["messages"]], "消息")
    return found


def _replay(run: Run) -> list[Mismatch]:
    """读一遍时间轴：不许多出推算的步骤，每一帧都要和小账本当时的样子一样。"""
    found: list[Mismatch] = []
    raw = read(run.box.database)["region_steps"]
    for region in run.world.regions:
        steps = run.api.call("GET", f"/regions/{run.b.of(region)}/timeline")
        frames = json.loads(subprocess.run(
            ["node", "testing/drivers/frames.mjs"], cwd=ROOT, input=json.dumps(steps), capture_output=True, text=True, encoding="utf-8", check=True,
        ).stdout)
        expected = run.folded(region)
        actual = [{
            "kind": frame["kind"],
            **replay_knowledge(frame, run.b),
            "nodes": {run.b.named(key): {**run.b.named(node), "sources": sorted(run.b.named(node["sources"]), key=str)} for key, node in frame["nodes"].items()},
        } for frame in frames]
        found += differences("replay.frames", expected, actual, region)
        if frames:
            wanted = run.world.graph(region)
            found += differences("replay.last", wanted, actual[-1]["nodes"], f"{region} 最后一帧")
            kept = {key.split("/")[1]: place for key, place in run.world.layout.items() if key.startswith(f"{region}/")}
            last = {run.b.named(item["nodeId"]): [item["x"], item["y"]] for item in frames[-1]["positions"]}
            found += differences("replay.last", kept, last, f"{region} 最后的位置")
    found += differences("history.read", len(raw), len(read(run.box.database)["region_steps"]), "读时间轴之后的记录数")
    return found
