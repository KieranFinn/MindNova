"""做到一半，引擎当场退出，再打开：没有半个融合，没有锁死的节点，不自动再花一次钱，已经存好的找得回来。"""

import threading
import uuid

import httpx
import pytest

from testing.oracles.observe import dangling, read
from testing.runner.sandbox import Engine

MOMENTS = {"还在写": "unknown", "正要存": "unknown", "刚存好": "committed"}


class Desk:
    """一个区域、两个聊过的节点，和三种会花钱又会留下东西的请求。"""

    def __init__(self, engine: Engine):
        self.engine = engine
        self.client = httpx.Client(base_url=f"{engine.base}/api/v1", trust_env=False, timeout=20)
        region = self.post("/regions", name="训练")
        self.region, self.a = region["id"], region["rootNodeId"]
        self.b = self.post(f"/regions/{self.region}/roots", title="小批量")["id"]
        for node, text in ((self.a, "步长太大会来回震荡吗"), (self.b, "样本太少梯度噪声会变大吗"), (self.b, "批次多大合适")):
            assert "event: done" in self.client.post(f"/nodes/{node}/messages?stream=v2", json={"content": text}).text
        self.said = self.client.get(f"/nodes/{self.a}/messages").json()[1]["id"]

    def post(self, path: str, **body) -> dict:
        answer = self.client.post(path, json=body)
        assert answer.status_code == 200, answer.text
        return answer.json()

    def order(self, kind: str, number: str) -> tuple[str, dict]:
        if kind == "knowledge":
            return f"/nodes/{self.a}/knowledge", {"messageId": self.said, "requestId": number}
        if kind == "report":
            return f"/regions/{self.region}/analysis/bigbang", {"requestId": number}
        draft = self.post(f"/regions/{self.region}/merges/preview", sourceIds=[self.a, self.b])
        chosen = [next(item["id"] for item in draft["options"] if item["nodeId"] == node) for node in (self.a, self.b)]
        return f"/regions/{self.region}/merges/apply", {"id": number, "nodeId": str(uuid.uuid4()), "draftId": draft["draftId"], "selectedIds": chosen}

    def crash_during(self, kind: str, moment: str) -> tuple[str, dict]:
        """发出去，走到说好的那一刻，引擎当场没了。"""
        path, body = self.order(kind, str(uuid.uuid4()))
        control = self.engine.control
        control("POST", "fault", {"point": "model.chunk", "action": "hold", "name": "写着", "task": kind})

        def send() -> None:
            with pytest.raises(httpx.HTTPError):
                self.client.post(path, json=body)

        sending = threading.Thread(target=send)
        sending.start()
        assert control("GET", "reached?name=写着&wait=10", timeout=15)["reached"]
        if moment == "还在写":
            assert self.engine.process
            self.engine.process.kill()
        else:
            control("POST", "fault", {"point": "db.commit" if moment == "正要存" else "db.committed", "action": "crash"})
            control("POST", "open", {"name": "写着"})
        sending.join(15)
        assert self.engine.process and self.engine.process.wait(5) != 0
        self.engine.start()
        return path, body


@pytest.mark.parametrize("moment", MOMENTS)
@pytest.mark.parametrize("kind", ["merge", "knowledge", "report"])
def test_quitting_halfway_is_told_honestly_and_never_paid_twice(engines, kind, moment):
    desk = Desk(engines())
    before = read(desk.engine.sandbox.database)
    path, body = desk.crash_during(kind, moment)
    number, done = body.get("requestId") or body["id"], MOMENTS[moment] == "committed"

    found = desk.client.get(f"/operations/{number}").json()
    assert found["state"] == MOMENTS[moment]
    now = read(desk.engine.sandbox.database)
    assert dangling(now) == [] and now["generations"] == []
    made = {"merge": ("merges", "nodes", "merge_members", "links"), "knowledge": ("knowledge_cards",), "report": ("reports",)}[kind]
    for table in made:
        assert (len(now[table]) > len(before[table])) is done, table  # 要么全在，要么一点没有
    assert len(now["region_steps"]) == len(before["region_steps"]) + done

    # 同一个编号再问：存好的还回来，说不清的如实说。都不碰模型
    again = desk.client.post(path, json=body)
    if done:
        assert again.status_code == 200 and "error" not in again.text.split("event:")[-1]
    else:
        assert "outcome_unknown" in again.text and "收费" in again.text
    assert desk.engine.control("GET", "seen")["calls"] == []
    assert len(read(desk.engine.sandbox.database)[made[0]]) == len(now[made[0]])

    # 没有锁死：还能聊；没做成的，人决定再来一次就能成
    if not done:
        for node in (desk.a, desk.b):
            assert "event: done" in desk.client.post(f"/nodes/{node}/messages?stream=v2", json={"content": "接着聊"}).text
        path, body = desk.order(kind, str(uuid.uuid4()))
        assert desk.client.post(path, json=body).status_code == 200
        assert len(read(desk.engine.sandbox.database)[made[0]]) == len(before[made[0]]) + 1
