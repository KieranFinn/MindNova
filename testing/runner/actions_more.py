"""知识、报告、灵感胶囊、图谱、寻找联系、融合、回放，以及测试自己的开关。"""

import subprocess
from typing import Any

from testing.drivers.http_driver import Refused
from testing.oracles.compare import NONEMPTY
from testing.runner.actions import answered, new
from testing.runner.registry import Step, action
from testing.runner.run import Run
from testing.runner.sandbox import PYTHON, ROOT


# ── 知识和报告 ──

@action("knowledge.extract", calls={"knowledge": 1})
class Extract:
    """target 是节点，source 是它的哪条回答。只算新出来的卡片。"""

    def api(run: Run, step: Step):
        return {"cards": [card["id"] for card in run.api.call("POST", f"/nodes/{step.real}/knowledge", {"messageId": step.data["source"]})]}

    def ui(run: Run, step: Step):
        return run.page.act("knowledge.extract", step.data["source"])

    def settle(run: Run, step: Step, result: dict[str, Any]):
        fresh = [run.n(card) for card in result["cards"] if run.n(card) not in run.world.cards]
        expected = step.data.get("fresh", 1)
        if len(fresh) != expected:
            raise ValueError(f"应当新增 {expected} 张，实际 {len(fresh)} 张")
        run.world.know(step.target, run.n(step.data["source"]), fresh)


@action("knowledge.search", drivers=("api",))
class Search:
    def api(run: Run, step: Step):
        return {"found": run.api.call("GET", f"/nodes/{step.real}/knowledge", query=step.data["query"])}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        found = sorted(run.n(card["id"]) for card in result["found"])
        wanted = sorted(run.n(card) for card in step.data["cards"])
        if found != wanted:
            raise ValueError(f"应当查到 {wanted}，实际 {found}")


@action("knowledge.delete")
class Forget:
    def api(run: Run, step: Step):
        run.api.call("DELETE", f"/nodes/{step.real}/knowledge/{step.data['card']}")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.forget(run.n(step.data["card"]))


@action("report.generate", calls={"report": 1})
class Report:
    def api(run: Run, step: Step):
        *_, (kind, data) = run.api.events(f"/regions/{step.real}/analysis/bigbang")
        if kind != "report":
            raise Refused(502, data)
        return {"reportId": data["id"]}

    def ui(run: Run, step: Step):
        run.page.act("report.generate", step.real)
        return {"reportId": run.api.call("GET", f"/regions/{step.real}/analysis/bigbang")["id"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.report(step.target, run.n(result["reportId"]))
        report = run.api.call("GET", f"/regions/{run.b.of(step.target)}/analysis/bigbang")
        nodes = {key: node for key, node in run.world.nodes.items() if node["region"] == step.target and not node["virtual"]}
        rounds = sum(item["role"] == "assistant" and item["status"] == "completed" for key in nodes for item in run.world.messages.get(key, []))
        stats = report["content"]["stats"]
        if (stats["nodes"], stats["rounds"]) != (len(nodes), rounds):
            raise ValueError(f"报告应当统计 {len(nodes)} 个节点、{rounds} 轮，实际 {stats['nodes']} 个、{stats['rounds']} 轮")
        known = {run.b.of(item["id"]) for said in run.world.messages.values() for item in said}
        if strange := [source["messageId"] for source in report["sources"] if source["messageId"] not in known]:
            raise ValueError(f"报告引用了不存在的消息：{strange}")


def home_of(run: Run, message: str) -> str:
    return next(node for node, said in run.world.messages.items() if any(run.b.of(item["id"]) == message for item in said))


@action("report.jump", drivers=("ui",))
class Jump:
    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.focus(home_of(run, result["messageId"]))


# ── 灵感胶囊 ──

@action("capsule.create", calls={"chat": 1})
class Capsule:
    def api(run: Run, step: Step):
        text = step.data["text"]
        made = run.api.call("POST", "/capsules", {"id": new(), "title": text[:20]})
        talk = run.api.ask(made["id"], text).finish(step.seconds)
        return {"capsuleId": made["id"], "title": made["title"], **talk}

    def ui(run: Run, step: Step):
        made = run.page.act("capsule.create", None, text=step.data["text"])
        return {**made, **run.api.settled(made["capsuleId"], made["requestId"])}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        node = run.n(result["capsuleId"])
        run.world.capsule(node, step.data["text"][:20])
        answered(run, step, node, step.data["text"], result, "completed")
        run.focus(node)


@action("capsule.cancelDrag", drivers=("ui",))
class CancelDrag:
    pass


@action("capsule.adopt")
class Adopt:
    def api(run: Run, step: Step):
        place = step.data.get("place")
        body = {"regionId": step.data["region"], **({"x": place[0], "y": place[1]} if place else {})}
        run.api.call("POST", f"/capsules/{step.real}/adopt", body)
        return {"place": place}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        place = result["place"]
        run.world.adopt(step.target, run.n(step.data["region"]), [float(value) for value in place] if place else None)


@action("capsule.delete")
class DropCapsule:
    def api(run: Run, step: Step):
        run.api.call("DELETE", f"/capsules/{step.real}")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.drop_capsule(step.target)
        if run.focused == step.target:
            run.focus(None)


# ── 图谱 ──

@action("graph.move")
class Move:
    def api(run: Run, step: Step):
        positions = [{"nodeId": step.real, "x": step.data["dx"], "y": step.data["dy"]}]
        run.api.call("PUT", f"/regions/{step.data['region']}/layout", {"positions": positions})
        return {"positions": positions}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        places = {run.n(item["nodeId"]): [float(item["x"]), float(item["y"])] for item in result["positions"]}
        if list(places) != [step.target]:
            raise ValueError(f"挪的是 {step.target}，存下的却是 {list(places)}")
        run.world.move(run.n(step.data["region"]), places)


@action("graph.zoom", drivers=("ui",))
class Zoom:
    pass


@action("graph.tidy")
class Tidy:
    def api(run: Run, step: Step):
        run.api.call("DELETE", f"/regions/{step.real}/layout")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.tidy(step.target)


# ── 寻找联系 ──

@action("relations.preview")
class Relations:
    """只看不改：前后整个库一样，由统一的核对来保证。"""

    def api(run: Run, step: Step):
        return run.api.call("POST", f"/regions/{step.data['region']}/relations/preview", {"focusId": step.real, "limit": 50})

    def settle(run: Run, step: Step, result: dict[str, Any]):
        region = run.n(step.data["region"])
        for item in result["items"]:
            for side in ("from", "to"):
                for quote in item["evidence"][side]:
                    node, message = run.n(quote["nodeId"]), run.n(quote["messageId"])
                    said = next((entry for entry in run.world.messages.get(node, []) if entry["id"] == message), None)
                    if run.world.nodes[node]["region"] != region or said is None or said["status"] != "completed":
                        raise ValueError(f"原话的出处不对：{node} {message}")
                    text = run.text_of(message)
                    if quote["quote"] not in text or not text[quote["start"]:quote["end"]].strip():
                        raise ValueError(f"原话在 {message} 里找不到")
        wanted = step.data.get("finds")
        if wanted is not None and wanted not in [run.n(item["toId"]) for item in result["items"]]:
            raise ValueError(f"应当找到 {wanted}")


@action("relations.jump", drivers=("ui",))
class RelationJump:
    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.came_from = run.focused
        run.focus(home_of(run, result["messageId"]))


@action("relations.close", drivers=("ui",))
class RelationClose:
    """关掉清单，回到出发的节点。"""

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.focus(run.came_from or run.focused)


# ── 融合 ──

@action("merge.preview")
class MergePreview:
    def api(run: Run, step: Step):
        return run.api.call("POST", f"/regions/{step.data['region']}/merges/preview", {"sourceIds": [step.real, step.data["targetId"]]})

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.draft = {**result, "sources": [step.target, run.n(step.data["targetId"])], "region": step.data["region"]}


@action("merge.choose")
class MergeChoose:
    """挑哪几条，用看得见的文字说。勾选不发请求。"""

    def api(run: Run, step: Step):
        pass

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.draft["texts"] = step.data["texts"]
        run.draft["question"] = step.data.get("question", "")


@action("merge.apply", calls={"merge": 1})
class MergeApply:
    def api(run: Run, step: Step):
        draft = run.draft
        chosen = [item["id"] for item in draft["options"] if any(text in item["text"] for text in draft["texts"])]
        body = {"id": new(), "nodeId": new(), "draftId": draft["draftId"], "selectedIds": chosen, "question": draft["question"]}
        made = run.api.call("POST", f"/regions/{draft['region']}/merges/apply", body)
        return {"mergeId": made["id"], "nodeId": made["resultId"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        node = run.n(result["nodeId"])
        run.world.merge(run.n(result["mergeId"]), node, NONEMPTY, run.draft["sources"])
        run.focus(node)


@action("merge.dissolve")
class MergeDissolve:
    def api(run: Run, step: Step):
        run.api.call("POST", f"/regions/{step.data['region']}/merges/{step.data['merge']}/dissolve")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.dissolve(run.n(step.data["merge"]))


@action("node.extend")
class Extend:
    def api(run: Run, step: Step):
        body = {"id": new(), "sourceId": step.data["referenceId"], "targetId": step.real, "forkMessageId": step.data["anchorId"], "title": step.data["title"]}
        return {"nodeId": run.api.call("POST", f"/regions/{step.data['region']}/extensions", body)["id"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        node = run.n(result["nodeId"])
        run.world.extend(step.target, node, step.data["title"], run.n(step.data["anchorId"]), run.n(step.data["referenceId"]))
        run.focus(node)


# ── 回放和存取 ──

@action("replay.open", drivers=("ui",))
class ReplayOpen:
    pass


@action("replay.seek", drivers=("ui",))
class ReplaySeek:
    """停在某一步做完之后：图上有哪些节点，要和小账本当时的样子一样；删掉的正文不能再出现。"""

    def ui(run: Run, step: Step):
        count = len(run.folded(step.target))
        index = run.marks[step.data["after"]][step.target] - 1 if "after" in step.data else count - 1
        return {**run.page.act("replay.seek", None, index=index), "index": index}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        shown = sorted(run.n(node) for node in result["nodes"])
        wanted = sorted(run.folded(step.target)[result["index"]]["nodes"])
        if shown != wanted:
            raise ValueError(f"第 {result['index'] + 1} 步应有 {wanted}，实际 {shown}")
        if leaked := [text for text in step.data.get("without", []) if text in result["text"]]:
            raise ValueError(f"删掉的正文又出现了：{leaked}")


@action("replay.play", drivers=("ui",))
class ReplayPlay:
    pass


@action("replay.close", drivers=("ui",))
class ReplayClose:
    pass


@action("page.reload", drivers=("ui",))
class Reload:
    pass


@action("region.export", drivers=("api",))
class Export:
    def api(run: Run, step: Step):
        return {"text": run.api.call("GET", f"/regions/{step.real}/export")}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.journal.keep("export.md", result["text"].encode())
        if lost := [text for text in step.data.get("has", []) if text not in result["text"]]:
            raise ValueError(f"导出里缺了：{lost}")
        if leaked := [text for text in step.data.get("without", []) if text in result["text"]]:
            raise ValueError(f"导出里不该有：{leaked}")


def backup(run: Run, *arguments: str) -> None:
    subprocess.run(
        [str(PYTHON), "-m", "app.backup", *arguments], cwd=ROOT / "backend", env=run.box.environment(), check=True, capture_output=True, timeout=30,
    )


@action("storage.backup", drivers=("runner",))
class Backup:
    def api(run: Run, step: Step):
        target = run.box.path("snapshots", f"{step.data['name']}.db")
        backup(run, "--to", str(target))
        run.remember(step.data["name"], target)


@action("storage.restore", drivers=("runner",), page=False)
class Restore:
    """停下引擎，用备份换回去，再启动。小账本也回到备份那一刻。"""

    def api(run: Run, step: Step):
        run.engine.stop()
        backup(run, "--restore", str(run.box.path("snapshots", f"{step.data['name']}.db")))
        run.engine.start()

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.recall(step.data["name"])


@action("app.restart", drivers=("runner",), page=False)
class Restart:
    def api(run: Run, step: Step):
        run.engine.stop()
        run.engine.start()


# ── 测试自己的开关 ──

@action("test.fault", drivers=("runner",), pending=True)
class Arm:
    def api(run: Run, step: Step):
        run.engine.control("POST", "fault", step.data)


@action("test.reached", drivers=("runner",), pending=True)
class Reached:
    def api(run: Run, step: Step):
        if not run.engine.control("GET", f"reached?name={step.data['name']}&wait={step.seconds}", timeout=step.seconds + 5)["reached"]:
            raise TimeoutError(f"没有走到 {step.data['name']}")


@action("test.open", drivers=("runner",), pending=True)
class Open:
    def api(run: Run, step: Step):
        run.engine.control("POST", "open", {"name": step.data["name"]})


@action("test.checkpoint", drivers=("runner",))
class Checkpoint:
    """什么都不做，只是把该核对的都核对一遍，包括回放的每一帧。"""

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.whole = True
