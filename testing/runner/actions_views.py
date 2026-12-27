"""三种视图的固定交互。账本从测试指定的候选边编号推导父子关系，预览结果只参与比较。"""

from testing.oracles.compare import differences
from testing.oracles.knowledge import view_content
from testing.runner.actions import new
from testing.runner.registry import Step, action
from testing.runner.run import Run


def mutation(run: Run, step: Step, view: str) -> dict:
    version = run.world.knowledge.views.get(step.target, {}).get(view, {}).get("version", 0)
    return {"expectedVersion": step.data.get("version", version), "requestId": new()}


def check(data: dict, result: dict):
    if errors := differences("view", data, {key: result[key] for key in data}):
        raise ValueError(str(errors[0]))


@action("views.tree")
class Tree:
    """小场景均为直接包含、无向量，直接边应为 1 分。更复杂的父边选择另有固定矩阵单测。"""

    def api(run: Run, step: Step):
        path = f"/regions/{step.real}/views/hierarchy"
        body = {
            "pinnedParents": {item["child"]: item["parent"] for item in step.data.get("pins", [])},
            "useVectors": step.data.get("vectors", False),
        }
        draft = run.api.call("POST", path + "/preview", body)
        if step.data.get("cancel"):
            return {"preview": draft}
        body = {**mutation(run, step, "hierarchy"), "draftId": draft["draftId"]}
        return {"preview": draft, "saved": run.api.call("POST", path + "/apply", body)}

    def settle(run: Run, step: Step, result: dict):
        book = run.world.knowledge
        fields = run.b.named(step.data)
        draft = run.b.named(result["preview"])
        nodes = {key for key, node in run.world.nodes.items() if node["region"] == step.target and not node["virtual"]}
        chosen = []
        for key in fields["parents"]:
            edge = book.edges[key]
            if edge["status"] != "active" or edge["kind"] != "hierarchy":
                raise ValueError("案例给了非包含关系作为主边")
            chosen.append({
                "id": key, "child": edge["toId"], "parent": edge["fromId"], "score": 1.0, "direct": True, "similarity": None,
            })
        roots = sorted(nodes - {item["child"] for item in chosen})
        fixed = {item["child"]: item["parent"] for item in fields.get("pins", [])}
        choices = {"primary": chosen, "roots": roots, "pinned": fixed}
        actual = {"primary": draft["primaryEdges"], "roots": draft["roots"], "pinned": draft["pinnedParents"]}
        check(view_content(choices), view_content(actual))
        if not fields.get("cancel"):
            content = book.change_view(step.target, "hierarchy", choices)
            check(content, view_content(run.b.named(result["saved"])))
            run.world.record_knowledge(step.target, "view_tree", **content)


@action("views.template")
class Template:
    def api(run: Run, step: Step):
        body = {**mutation(run, step, "network"), "template": step.data["template"]}
        return run.api.call("PUT", f"/regions/{step.real}/views/network", body)

    def settle(run: Run, step: Step, result: dict):
        content = run.world.knowledge.change_view(step.target, "network", {"template": step.data["template"]})
        check(content, view_content(run.b.named(result)))
        run.world.record_knowledge(step.target, "view_tree", **content)


@action("views.location", drivers=("api",))
class Location:
    """固定坐标可在多次运行间逐帧比较。鼠标拖拽和取消整理由 views.spec.ts 驱动。"""

    def api(run: Run, step: Step):
        data = step.data
        view = data["view"]
        path = f"/regions/{step.real}/views/{view}"
        body = mutation(run, step, view)
        if data.get("tidy"):
            return run.api.call("DELETE", path, **body)
        return run.api.call("PUT", path, {**body, "positions": [data["position"]]})

    def settle(run: Run, step: Step, result: dict):
        data = run.b.named(step.data)
        view = data["view"]
        current = run.world.knowledge.views.get(step.target, {}).get(view, {}).get("positions", [])
        if data.get("tidy"):
            positions, delta, kind = [], {}, "view_tidy"
        else:
            place = {**data["position"], "x": float(data["position"]["x"]), "y": float(data["position"]["y"])}
            positions = sorted([p for p in current if p["nodeId"] != place["nodeId"]] + [place], key=lambda p: p["nodeId"])
            delta, kind = {"positions": [place]}, "view_move"
        content = run.world.knowledge.change_view(step.target, view, {"positions": positions})
        present = view_content(run.b.named(result))
        present["positions"].sort(key=lambda p: p["nodeId"])
        check({**content, "positions": positions}, present)
        run.world.record_knowledge(step.target, kind, view=view, version=content["version"], **delta)


@action("views.group")
class Group:
    """相同问题只有一轮印证，词项分 0.8，距离 0.2。先看再取消，重新预览后自行命名。"""

    def api(run: Run, step: Step):
        data = step.data
        path = f"/regions/{step.real}/groups"
        body = {"nodeIds": data["members"], "method": data.get("method", "terms"), "threshold": .60, "depth": 3}
        draft = run.api.call("POST", path + "/preview", body)
        if data.get("cancel"):
            return {"preview": draft}
        idea, = draft["items"]
        body = {**mutation(run, step, "hierarchy"), "draftId": draft["draftId"], "names": {idea["id"]: data["name"]}}
        saved = run.api.call("POST", path + "/apply", body)
        return {"preview": draft, "groupId": idea["id"], "saved": saved}

    def settle(run: Run, step: Step, result: dict):
        draft, fields = run.b.named(result["preview"]), run.b.named(step.data)
        idea, = draft["items"]
        nodes = sorted(fields["members"])
        if sorted(idea["leaves"]) != nodes or not idea["final"] or abs(idea["distance"] - .20) > 1e-6:
            raise ValueError(f"单轮相同原话应得到距离 0.20、覆盖选中成员的合并候选，实际为 {idea}")
        refs = dict(zip(fields["members"], fields["messages"], strict=True))
        for node, message in refs.items():
            check({"messageId": message, "text": run.text_of(message)}, draft["sources"][node])
        if fields.get("cancel"):
            return
        group = {"id": run.n(result["groupId"]), "name": fields["name"], "members": nodes, "refs": refs, "reasons": {}}
        content = run.world.knowledge.change_view(step.target, "hierarchy", {"groups": [group]})
        check(content, view_content(run.b.named(result["saved"])))
        run.world.record_knowledge(step.target, "group", **content)
