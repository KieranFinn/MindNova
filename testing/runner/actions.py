"""区域、节点、对话、分支、待探索的方向。"""

import uuid
from typing import Any

from testing.oracles.compare import NONEMPTY
from testing.runner.registry import Step, action
from testing.runner.run import Run


def new() -> str:
    return str(uuid.uuid4())


@action("region.create")
class CreateRegion:
    def api(run: Run, step: Step):
        made = run.api.call("POST", "/regions", {"id": new(), "rootNodeId": new(), "name": step.data["name"]})
        return {"regionId": made["id"], "rootNodeId": made["rootNodeId"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        region, root = run.n(result["regionId"]), run.n(result["rootNodeId"])
        run.world.start(region, root, step.data["name"])
        run.focus(root)


@action("region.select", drivers=("ui",))
class SelectRegion:
    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.focus_region(step.target)


@action("region.rename")
class RenameRegion:
    def api(run: Run, step: Step):
        run.api.call("PATCH", f"/regions/{step.real}", {"name": step.data["name"]})

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.rename_region(step.target, step.data["name"])


@action("region.delete")
class DeleteRegion:
    def api(run: Run, step: Step):
        if step.data.get("confirm", True):
            run.api.call("DELETE", f"/regions/{step.real}")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        if step.data.get("confirm", True):
            run.world.delete_region(step.target)
            if run.region == step.target:
                run.region = None
                run.focus(None)


@action("region.addRoot")
class AddRoot:
    def api(run: Run, step: Step):
        return {"nodeId": run.api.call("POST", f"/regions/{step.real}/roots", {"id": new(), "title": step.data["title"]})["id"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        node = run.n(result["nodeId"])
        run.world.add_root(step.target, node, step.data["title"])
        run.focus(node)


@action("node.select", drivers=("ui",))
class SelectNode:
    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.focus(step.target)


@action("node.rename")
class RenameNode:
    def api(run: Run, step: Step):
        run.api.call("PATCH", f"/nodes/{step.real}", {"title": step.data["title"]})

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.rename(step.target, step.data["title"])


@action("node.delete")
class DeleteNode:
    def api(run: Run, step: Step):
        if step.data.get("confirm", True):
            run.api.call("DELETE", f"/nodes/{step.real}")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        if not step.data.get("confirm", True):
            return
        parent, gone = run.world.nodes[step.target]["parent"], run.world.subtree(step.target)
        run.world.delete(step.target)
        if run.focused in gone:
            run.focus(parent)


def answered(run: Run, step: Step, node: str, text: str, result: dict[str, Any], status: str) -> None:
    """把这一轮记进小账本，并登记：该有一次提问的调用，发出去的内容要逐句核对。"""
    question, answer = run.n(result["userId"]), run.n(result["answerId"])
    run.world.ask(node, run.n(result["requestId"]), question, answer, text, status, rejection=step.data.get("rejection"))
    run.expect_talk(node, question, text, whole=step.data.get("whole", True))


@action("chat.send", calls={"chat": 1})
class Send:
    def api(run: Run, step: Step):
        return run.api.ask(step.real, step.data["text"], step.data.get("requestId")).finish(step.seconds)

    def ui(run: Run, step: Step):
        sent = run.page.act("chat.send", step.real, text=step.data["text"], how=step.data.get("how", "button"))
        if sent["nodeId"] != step.real:
            raise ValueError("发到别的节点去了：先切到要问的那个节点")
        return run.api.settled(step.real, sent["requestId"])

    def settle(run: Run, step: Step, result: dict[str, Any]):
        outcome = step.data.get("outcome", "completed")
        if outcome != "nothing":
            answered(run, step, step.target, step.data["text"], result, outcome)
        elif result["userId"]:
            raise ValueError("应当什么都没存下，问题却在库里")


@action("chat.start", calls={"chat": 1}, pending=True)
class Start:
    def api(run: Run, step: Step):
        run.talk = run.api.ask(step.real, step.data["text"])
        return {"requestId": run.talk.request}

    def ui(run: Run, step: Step):
        sent = run.page.act("chat.start", step.real, text=step.data["text"])
        return {"requestId": sent["requestId"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.asking = (step.target, step.real, step.data["text"], result["requestId"])


@action("chat.stop")
class Stop:
    def api(run: Run, step: Step):
        run.talk.hang_up()
        run.wait_idle(step.real, step.seconds)
        return run.api.settled(step.real, run.asking[3])

    def ui(run: Run, step: Step):
        run.page.act("chat.stop", step.real)
        run.wait_idle(step.real, step.seconds)
        return run.api.settled(step.real, run.asking[3])

    def settle(run: Run, step: Step, result: dict[str, Any]):
        node, _, text, _ = run.asking
        answered(run, step, node, text, result, "interrupted")


@action("chat.retry", calls={"chat": 1})
class Retry:
    def api(run: Run, step: Step):
        return run.api.ask(step.real, step.data["text"], step.data["requestId"]).finish(step.seconds)

    def ui(run: Run, step: Step):
        sent = run.page.act("chat.retry", step.real)
        return run.api.settled(step.real, sent["requestId"])

    def settle(run: Run, step: Step, result: dict[str, Any]):
        answered(run, step, step.target, step.data["text"], result, "completed")


@action("chat.repeat", drivers=("api",))
class Repeat:
    """同一个请求编号再发一次。已经答完的直接取回，不再花钱，也不多一条。"""

    def api(run: Run, step: Step):
        found = run.api.ask(step.real, step.data["text"], step.data["requestId"]).finish(step.seconds)
        if found["outcome"] != step.data.get("outcome", "done"):
            raise ValueError(f"应当以 {step.data.get('outcome', 'done')} 结束，实际是 {found['outcome']} {found['code']}")
        return {}


@action("chat.type", drivers=("ui",))
class Type:
    pass


@action("branch.create")
class Branch:
    def api(run: Run, step: Step):
        body = {"id": new(), "title": step.data["title"], "forkMessageId": step.data["anchorId"]}
        return {"nodeId": run.api.call("POST", f"/nodes/{step.real}/children", body)["id"], "title": step.data["title"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        node = run.n(result["nodeId"])
        # 选中一句话分出去，标题就是那句话的开头
        title = step.data["quote"][:20] if step.data.get("how") == "selection" and step.driver == "ui" else step.data["title"]
        run.world.branch(step.target, node, title, run.n(step.data["anchorId"]))
        run.focus(node)


@action("abstract.preview", calls={"abstraction": 1})
class Preview:
    def api(run: Run, step: Step):
        return run.api.call("POST", f"/regions/{step.real}/abstract")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.draft = result
        run.world.pay("abstract", step.target)
        wanted = step.data.get("parent")
        if wanted and result["parent"] != wanted:
            raise ValueError(f"上层主题应为「{wanted}」，实际是「{result['parent']}」")


@action("abstract.cancel", drivers=("ui",))
class CancelPreview:
    pass


@action("abstract.apply")
class Apply:
    def api(run: Run, step: Step):
        return {"parentId": run.api.call("POST", f"/regions/{step.real}/abstract/apply", {"draftId": run.draft["draftId"]})["id"]}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        parent, *others = [run.n(node) for node in run.draft["nodeIds"]]
        siblings = [(node, title, NONEMPTY) for node, title in zip(others, run.draft["siblings"], strict=True)]
        run.world.abstract(step.target, parent, run.draft["parent"], run.draft["reason"], siblings)
        run.focus(parent)


@action("virtual.fill", drivers=("ui",))
class Fill:
    def settle(run: Run, step: Step, result: dict[str, Any]):
        if not result["filled"] or result["filled"] != result["ghost"]:
            raise ValueError(f"填进去的和虚影不一样：{result}")


@action("virtual.confirm")
class Confirm:
    def api(run: Run, step: Step):
        run.api.call("POST", f"/nodes/{step.real}/confirm")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.confirm(step.target)
