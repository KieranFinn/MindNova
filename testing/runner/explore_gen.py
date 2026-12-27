"""按种子走一遍合成研究流程。只根据前面动作的预期结果挑下一步，不向应用打听答案。"""

import random
from typing import Any

from testing.runner.case import driver_of
from testing.runner.registry import find

GENERATOR = "mindnova-walk-1"
MAX_CALLS = 30
TOPICS = ("梯度", "光谱", "海岸线", "同名起点", "边界" * 10)
QUESTIONS = ("为什么", "梯度与方向", "同一问题再问一次", "1 + 1", "可逆吗？\n请举一例", "两种解释 < > &")


def ref(name: str) -> dict[str, str]:
    return {"$ref": name}


def validate(seed: int, steps: int, platform: str, illegal_rate: float, max_seconds: int) -> None:
    for value, lo, hi, label in ((seed, 0, 2**63 - 1, "种子"), (steps, 12, 400, "动作数"), (max_seconds, 1, 1800, "时长")):
        if type(value) is not int or not lo <= value <= hi:
            raise ValueError(f"{label}需要在 {lo} 到 {hi} 之间")
    if platform not in ("api", "browser"):
        raise ValueError("随机探索只支持本机 api 和 browser")
    if type(illegal_rate) not in (float, int) or not 0 <= illegal_rate <= 1:
        raise ValueError("非法动作概率必须在 0 到 1 之间")


class Walk:
    def __init__(self, seed: int, steps: int, platform: str, illegal_rate: float):
        self.rng = random.Random(seed)
        self.max_steps = steps
        self.platform = platform
        self.browser = platform == "browser"
        self.illegal_rate = illegal_rate
        self.steps: list[dict[str, Any]] = []
        self.choices: list[dict[str, Any]] = []
        self.schedule: list[dict[str, Any]] = []
        self.calls = 0
        self.regions: dict[str, str] = {}
        self.owners: dict[str, str] = {}
        self.anchors: dict[str, str] = {}
        self.rounds: dict[str, int] = {}
        self.leaves: dict[str, str | None] = {}
        self.active = ""
        self.focus = ""
        self.tail = 6 + int(self.browser) + (3 if self.browser and steps >= 25 else 0)

    def room(self) -> int:
        return self.max_steps - len(self.steps) - self.tail

    def begin(self, kind: str, **choice: Any) -> None:
        self.choices.append({"kind": kind, "first": len(self.steps) + 1, **choice})

    def add(self, kind: str, target: str = "", data: dict | None = None, bind: dict | None = None, **extra: Any) -> None:
        index = len(self.steps) + 1
        step = {"id": f"A{index:03}", "type": kind, **extra}
        if target:
            step["target"] = ref(target)
        if data:
            step["input"] = data
        if bind:
            step["bind"] = {key: f"result.{field}" for key, field in bind.items()}
        self.steps.append(step)
        self.calls += sum(find(kind).calls.values())
        self.schedule.append({
            "tick": index, "action": step["id"], "choice": len(self.choices), "driver": driver_of(step, self.platform),
            "target": target, "barrier": (data or {}).get("name") if kind in ("test.fault", "test.reached") else None,
        })

    def topic(self) -> str:
        return self.rng.choice(TOPICS)

    def text(self) -> str:
        return self.rng.choice(QUESTIONS)

    def start(self, name: str, number: int) -> None:
        region, node = f"region.r{number}", f"node.root{number}"
        self.begin("region", name=name)
        self.add("region.create", data={"name": name}, bind={region: "regionId", node: "rootNodeId"})
        self.regions[region], self.owners[node] = node, region
        self.focus, self.active = node, region
        self.send(node, f"{self.text()} SAMPLE_R{number}")

    def send(self, node: str, text: str) -> None:
        answer = f"message.answer{len(self.steps)}"
        self.add("chat.send", node, {"text": text}, {answer: "answerId"})
        self.anchors[node] = answer
        self.rounds[node] = self.rounds.get(node, 0) + 1

    def branch(self, parent: str) -> None:
        node = f"node.leaf{len(self.steps)}"
        self.add("branch.create", parent, {"anchorId": ref(self.anchors[parent]), "title": self.topic()}, {node: "nodeId"})
        self.leaves.pop(parent, None)
        self.owners[node], self.leaves[node] = self.owners[parent], parent
        self.focus, self.active = node, self.owners[parent]

    def delete(self, node: str) -> None:
        self.add("node.delete", node)
        parent = self.leaves.pop(node)
        self.owners.pop(node)
        self.anchors.pop(node, None)
        if self.focus == node:
            self.focus = parent or ""

    def fault(self, node: str, cancel: bool) -> None:
        text, name = self.text(), f"gate{len(self.steps)}"
        key = f"request.q{len(self.steps)}"
        point = "model.chunk" if cancel else self.rng.choice(("model.start", "model.chunk"))
        after = self.rng.choice((1, 2)) if point == "model.chunk" else 0
        self.begin("cancel" if cancel else "retry", point=point, after=after, target=node)
        self.add("test.fault", data={"point": point, "task": "chat", "action": "hold" if cancel else "error", "after": after, "name": name})
        if cancel:
            self.add("chat.start", node, {"text": text}, {key: "requestId"})
            self.add("test.reached", data={"name": name})
            self.add("test.concurrent", node, {"text": self.text()}, refused=409)
            self.add("chat.stop", node)
        else:
            self.add("chat.send", node, {"text": text, "outcome": "interrupted"}, {key: "requestId"})
        self.add("chat.retry", node, {"text": text, "requestId": ref(key)})
        self.rounds[node] = self.rounds.get(node, 0) + 1

    def capsule(self, region: str) -> None:
        node = f"node.capsule{len(self.steps)}"
        coords = [self.rng.randint(-200, 200), self.rng.randint(-200, 200)]
        self.begin("capsule", destination=region, point=coords)
        # 左栏是单行输入框；多行问题留给中间的对话框。
        self.add("capsule.create", data={"text": self.text().replace("\n", " ")}, bind={node: "capsuleId"})
        self.add("capsule.adopt", node, {"region": ref(region), "place": coords, "x": self.rng.choice((.32, .53, .71)), "y": .78})
        self.add("capsule.return", node)
        self.focus = ""

    def milestones(self) -> None:
        title = self.topic()
        self.start(title, 1)
        self.begin("legacy")
        self.add("storage.upgradeTwice", self.focus)
        if self.browser:
            self.add("page.reload")
        if self.room() >= 2:
            self.start(self.rng.choice((title, self.topic())), 2)
        if self.room() >= 2:
            self.begin("branch-delete")
            self.branch(self.focus)
            self.delete(self.focus)
        if self.room() >= 6:
            self.fault(self.focus, True)
        if self.room() >= 3:
            self.capsule(self.active)
        if self.room() >= 2:
            self.begin("abstract", region=self.active)
            self.add("abstract.preview", self.active, bind={"node.parent": "nodeIds.0"})
            self.add("abstract.apply", self.active)
            self.focus = self.regions[self.active] = "node.parent"
            self.owners[self.focus] = self.active

    def more(self) -> None:
        remaining = self.room()
        candidates = [node for node, owner in self.owners.items() if not self.browser or owner == self.active]
        node = self.rng.choice(candidates)
        if self.rng.random() < self.illegal_rate:
            title = self.rng.choice(("过" * 21, " ", "超出" * 16))
            self.begin("refused", target=node, chars=len(title))
            # 过长由请求格式拒绝，纯空格通过格式后在旧版改名接口被拒绝。
            self.add("node.rename", node, {"title": title}, driver="api", refused=422 if title.strip() else 400)
            return
        paired = [item for item in candidates if item in self.anchors and (not self.browser or self.focus == item)]
        leaves = [item for item in candidates if item in self.leaves]
        talk = self.focus if self.browser else node
        moves = ["estimate", "new"]
        if paired:
            moves.append("branch")
        if leaves:
            moves.append("delete")
        if not self.browser:
            moves.append("move")
        if self.browser and remaining >= 2:
            moves.append("switch")
        if self.calls < MAX_CALLS:
            if remaining >= 3:
                moves.append("capsule")
            # 小规模探索按完整上下文逐句核对，每个节点最多四轮。长对话压缩另有专用场景。
            if talk and self.rounds.get(talk, 0) < 4:
                moves.extend(["send", "send"])
                if remaining >= 3 and self.calls + 2 <= MAX_CALLS:
                    moves.append("retry")
                if remaining >= 6 and self.calls + 2 <= MAX_CALLS:
                    moves.append("cancel")
        chosen = self.rng.choice(moves)
        if chosen in ("cancel", "retry"):
            self.fault(talk, chosen == "cancel")
        elif chosen == "capsule":
            self.capsule(self.active if self.browser else self.owners[node])
        else:
            self.begin(chosen, available=moves)
            if chosen == "new":
                root = f"node.r{len(self.steps)}"
                self.add("region.addRoot", self.active, {"title": self.topic()}, {root: "nodeId"})
                self.focus = root
                self.owners[root], self.leaves[root] = self.active, None
            elif chosen == "branch":
                self.branch(self.rng.choice(paired))
            elif chosen == "delete":
                self.delete(self.rng.choice(leaves))
            elif chosen == "send":
                self.send(talk, self.text())
            elif chosen == "switch":
                self.active = self.rng.choice(list(self.regions))
                self.focus = self.regions[self.active]
                self.add("region.select", self.active)
                self.add("node.select", self.focus)
            elif chosen == "move":
                self.add("graph.move", node, {"region": ref(self.owners[node]), "dx": self.rng.randint(-512, 512), "dy": self.rng.randint(-256, 256)})
            else:
                self.add("context.estimate", node, {"text": self.text()})

    def finish(self) -> None:
        self.begin("snapshot", region=self.active)
        if self.browser and self.tail == 10:
            self.add("replay.open", self.active)
            self.add("replay.seek", self.active)
            self.add("replay.close")
        self.add("test.checkpoint")
        self.add("storage.backup", data={"name": "walk"})
        self.add("region.addRoot", self.active, {"title": "恢复后不应保留"})
        self.add("storage.restore", data={"name": "walk"})
        self.add("storage.verifySnapshot", data={"name": "walk"})
        if self.browser:
            self.add("page.reload")
        self.add("test.checkpoint")


def generate(seed: int, steps: int, platform: str, illegal_rate: float, max_seconds: int) -> dict[str, Any]:
    validate(seed, steps, platform, illegal_rate, max_seconds)
    walk = Walk(seed, steps, platform, illegal_rate)
    walk.milestones()
    while walk.room() > 0:
        walk.more()
    walk.finish()
    if len(walk.steps) > steps or walk.calls > MAX_CALLS:
        raise ValueError("超出随机探索预算")
    return {
        "generator": GENERATOR, "choices": walk.choices, "schedule": walk.schedule,
        "case": {
            "schemaVersion": "1.0", "caseId": f"EXPLORE-{seed}", "title": f"随机探索 · 种子 {seed}",
            "featureIds": ["region", "chat", "branch", "capsule", "timeline", "backup"],
            "requires": sorted({f"{step['type']}@{find(step['type']).version}" for step in walk.steps}),
            "platforms": [platform], "modelModes": ["fake"], "fixture": "empty-v1", "seed": seed,
            "limits": {"wallMs": max_seconds * 1000, "maxActions": steps, "maxLogicalCalls": MAX_CALLS, "maxExternalCalls": 0},
            "steps": walk.steps,
        },
    }
