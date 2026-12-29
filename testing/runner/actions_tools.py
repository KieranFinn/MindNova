"""回放、重启、备份和恢复，以及测试自己的开关。"""

import subprocess
from typing import Any

from testing.runner.registry import Step, action
from testing.runner.run import Run
from testing.runner.sandbox import PYTHON, ROOT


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
        if run.page:
            run.page.send("beforeRestart")
        run.engine.stop()
        backup(run, "--restore", str(run.box.path("snapshots", f"{step.data['name']}.db")))
        run.engine.start()

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.recall(step.data["name"])


@action("app.restart", drivers=("runner",), page=False)
class Restart:
    def api(run: Run, step: Step):
        if run.page:
            run.page.send("beforeRestart")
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


@action("test.loseReply", drivers=("ui",))
class LoseReply:
    """下一次发到这个地址的请求，引擎照做，但回应在路上丢了。界面不许再花一次钱。"""


@action("test.checkpoint", drivers=("runner",))
class Checkpoint:
    """什么都不做，只是把该核对的都核对一遍，包括回放的每一帧。"""

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.whole = True
