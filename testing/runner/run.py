"""一次尝试进行到哪了：编号对照、小账本、界面停在哪个节点、还有哪些调用等着核对。"""

import copy
import time
from pathlib import Path
from typing import Any

from testing.drivers.http_driver import Api, Talk
from testing.drivers.ui_rpc import Ui
from testing.oracles.observe import Tables, read
from testing.oracles.world import World
from testing.runner.bindings import BindingError, Bindings
from testing.runner.journal import Journal
from testing.runner.sandbox import Engine, Sandbox


class Run:
    def __init__(self, box: Sandbox, engine: Engine, journal: Journal, api: Api, page: Ui | None):
        self.box = box
        self.engine = engine
        self.journal = journal
        self.api = api
        self.page = page
        self.b = Bindings()
        self.b.names["capsules"] = "capsules"  # 灵感胶囊共用的、并不存在的那个区域
        self.world = World()
        self.tables: Tables = read(box.database)
        self.focused: str | None = None
        self.region: str | None = None
        # （节点，问题，原文，内容是不是少到应当全带上）：每一项都要有一次提问的调用对得上
        self.talks: list[tuple[str, str, str, bool]] = []
        # 已经看过的调用数；提问的调用先记着，等对应的消息存好了再逐句核对
        self.calls_seen = 0
        self.calls_total = 0  # 引擎重启只归零当前游标，总次数仍属同一场景
        self.waiting: list[dict[str, Any]] = []
        self.owed: dict[str, int] = {}
        self.started = engine.starts
        self.draft: dict[str, Any] = {}
        self.asking: tuple[str, str, str, str] = ("", "", "", "")
        self.talk: Talk | None = None
        self.whole = False
        self.came_from: str | None = None
        # 案例的每一步做完时，各区域的时间轴走到了第几步
        self.marks: dict[str, dict[str, int]] = {}
        self.kept: dict[str, World] = {}

    def n(self, value: str | None) -> str | None:
        """这一次的编号 → 逻辑名字。没登记过的编号说明测试自己漏了，不能当没看见。"""
        if value is None:
            return None
        if value not in self.b.names:
            raise BindingError(f"出现了一个没登记的编号 {value}")
        return self.b.names[value]

    def focus(self, node: str | None) -> None:
        self.focused = node
        if node and self.world.nodes[node]["region"] != "capsules":
            self.region = self.world.nodes[node]["region"]

    def focus_region(self, region: str) -> None:
        """回到一个区域，界面会停在上次看的节点；记不得了就不核对标题。"""
        self.region = region
        if not self.focused or self.world.nodes[self.focused]["region"] != region:
            self.focused = None

    def expect_talk(self, node: str, question: str, text: str, whole: bool) -> None:
        self.talks.append((node, question, text, whole))

    def text_of(self, message: str) -> str:
        real = self.b.of(message)
        return next(row["content"] for row in read(self.box.database)["messages"] if row["id"] == real)

    def wait_idle(self, node: str, seconds: float) -> None:
        """等到这个节点真的收尾：锁放开了，也没有停在“正在生成”的消息。"""
        deadline = time.monotonic() + seconds
        while True:
            tables = read(self.box.database)
            busy = any(row["node_id"] == node for row in tables["generations"])
            half = any(row["node_id"] == node and row["status"] == "generating" for row in tables["messages"])
            if not busy and not half:
                return
            if time.monotonic() > deadline:
                raise TimeoutError("停了很久，节点还锁着")
            time.sleep(0.05)

    def folded(self, region: str) -> list[dict[str, Any]]:
        """时间轴上连着拖动的几下算一步，取最后的样子。"""
        result: list[dict[str, Any]] = []
        for frame in self.world.frames.get(region, []):
            if frame["kind"] == "move" and result and result[-1]["kind"] == "move":
                result[-1] = frame
            else:
                result.append(frame)
        return result

    def remember(self, name: str, _: Path) -> None:
        self.kept[name] = copy.deepcopy(self.world)

    def recall(self, name: str) -> None:
        self.world = copy.deepcopy(self.kept[name])
        self.focused = None
