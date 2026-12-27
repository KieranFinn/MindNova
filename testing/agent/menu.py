"""从已核对的步骤生成下一步菜单。所有输入、绑定和断言由测试器产生。"""

from typing import Any

from testing.runner.explore_gen import ref
from testing.runner.registry import find

MAX_STEPS = 12
MAX_CALLS = 4
SEED = 73
REGION = "region.r"
ROOT = "node.root"
FIXED = "CORE-BRANCH-001"
# 固定案例经过人工审核才能进协议；改过文件需要连同这份白名单一起复审。
FIXED_SHA256 = "40dfae7bfafb74b908db42c5bd2f8b972e272bda25167d10e84bc0c6236a8817"
PLANS = {
    "只测分支": FIXED,
    "测试分支拖动": "branch",
    "测试同级起点": "peers",
    "测试虚转实": "virtual",
    "完整自动化测试": "full-offline",
    "重新执行上次失败": "retry",
}
ROUTES = {
    "branch": ["region.create", "chat.send", "branch.create", "graph.move", "chat.send", "test.checkpoint"],
    "peers": ["region.create", "region.addRoot", "chat.send", "graph.move", "node.rename", "test.checkpoint"],
    "virtual": ["region.create", "chat.send", "abstract.preview", "abstract.apply", "node.select",
                "virtual.fill", "chat.send", "virtual.confirm", "test.checkpoint"],
}
BROWSER_ONLY = {"node.select", "virtual.fill"}
ACTIONS = frozenset(item for route in ROUTES.values() for item in route) | {"abstract.cancel"}


class Denied(ValueError):
    """仅使用固定代号回复。不得在消息中拼接请求内容或应用数据。"""


def price(steps: list[dict]) -> int:
    return sum(sum(find(step["type"]).calls.values()) for step in steps)


def public(step: dict) -> dict:
    return {key: step[key] for key in ("id", "type", "version", "target", "input") if key in step}


def choices(steps: list[dict], platform: str) -> list[dict]:
    """引用名只来自测试器的绑定。pending、按钮可用性等条件由先前动作决定。"""
    n = len(steps) + 1
    if n > MAX_STEPS:
        return []
    result: list[dict] = []
    can_call = price(steps) < MAX_CALLS
    browser = platform == "browser"

    def offer(kind: str, target: str = "", data: dict | None = None, bind: dict | None = None, **fixed: Any) -> None:
        if kind not in ACTIONS or (find(kind).calls and not can_call):
            return
        item = {"id": f"A{n:02}", "type": kind, "version": 1, "timeoutMs": 15_000, **fixed}
        if target:
            item["target"] = ref(target)
        if data:
            item["input"] = data
        if bind:
            item["bind"] = {name: f"result.{field}" for name, field in bind.items()}
        result.append(item)

    if not steps:
        offer("region.create", data={"name": "梯度下降"}, bind={REGION: "regionId", ROOT: "rootNodeId"},
              preconditions=[{"check": "db.count", "args": {"table": "regions", "equals": 0}}],
              expect=[{"check": "api.region_exists", "args": {"region": ref(REGION)}}])
        return result
    if steps[-1]["type"] == "abstract.preview":
        offer("abstract.apply", REGION)
        if browser:
            offer("abstract.cancel", REGION)
        return result

    focus, nodes, answers = ROOT, [ROOT], {}
    virtual, filled = set(), set()
    kinds = set()
    for item in steps:
        kind = item["type"]
        kinds.add(kind)
        if kind == "node.select":
            focus = item["target"]["$ref"]
        elif kind in ("branch.create", "region.addRoot"):
            focus = next(iter(item["bind"]))
            nodes.append(focus)
        elif kind == "chat.send":
            answers[focus] = next(iter(item["bind"]))
        elif kind == "abstract.apply":
            focus = "node.parent"
            nodes += [focus, "node.v", "node.w"]
            virtual.update(("node.v", "node.w"))
        elif kind == "virtual.confirm":
            virtual.remove(focus)
        elif kind == "virtual.fill":
            filled.add(focus)

    if browser:
        for node in sorted(nodes, key=lambda name: name not in virtual):
            if node != focus:
                offer("node.select", node)
    if browser and focus in virtual and focus not in answers and focus not in filled:
        for key in ("Tab", "Enter"):
            offer("virtual.fill", focus, {"key": key})
    question = "请比较牛顿法与步长调节" if focus in virtual else f"第 {n} 次提问，如何确定步长？"
    offer("chat.send", focus, {"text": question}, {f"message.a{n}": "answerId"},
          expect=[{"check": "history.append", "args": {"kinds": ["ask"]}}])
    if focus in virtual and focus in answers:
        offer("virtual.confirm", focus)
    if focus not in virtual:
        offer("node.rename", focus, {"title": f"步长策略 {n}"})
        offer("region.addRoot", REGION, {"title": f"训练稳定性 {n}"}, {f"node.peer{n}": "nodeId"})
        if focus in answers:
            child, anchor = f"node.b{n}", ref(answers[focus])
            offer("branch.create", focus, {"anchorId": anchor, "title": f"收敛条件 {n}"}, {child: "nodeId"},
                  preconditions=[{"check": "message.completed_assistant", "args": {"message": anchor}}],
                  expect=[{"check": "graph.branch", "args": {"child": ref(child), "parent": ref(focus), "through": anchor}}])
    if len(nodes) == 1 and focus in answers and not kinds.intersection({"abstract.preview", "node.rename"}) and n < MAX_STEPS:
        offer("abstract.preview", REGION, {"parent": "优化方法"},
              {"node.parent": "nodeIds.0", "node.v": "nodeIds.1", "node.w": "nodeIds.2"})
    offer("graph.move", focus, {"region": ref(REGION), "dx": 24, "dy": 60})
    offer("test.checkpoint")
    return result


def route(name: str, platform: str) -> list[dict]:
    steps: list[dict] = []
    for kind in ROUTES[name]:
        if kind in BROWSER_ONLY and platform != "browser":
            raise Denied("browser_required")
        found = next((step for step in choices(steps, platform) if step["type"] == kind), None)
        if not found:
            raise Denied("not_available")
        steps.append(found)
    return steps


def draft(steps: list[dict], platform: str) -> dict:
    return {
        "schemaVersion": "1.0", "caseId": "AGENT-DRAFT", "title": "离线探索草案，业务语义待审核",
        "featureIds": sorted({step["type"].split(".")[0] for step in steps if step["type"] != "test"}),
        "requires": sorted({step["type"] + "@1" for step in steps}), "platforms": [platform],
        "fixture": "empty-v1", "seed": SEED, "modelModes": ["fake"], "steps": steps,
        "limits": {"wallMs": 120000, "maxActions": MAX_STEPS, "maxLogicalCalls": MAX_CALLS, "maxExternalCalls": 0},
    }
