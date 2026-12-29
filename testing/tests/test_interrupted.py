"""做到一半，引擎当场退出，再打开：没有半个融合，没有锁死的节点，不自动再花一次钱，已经存好的找得回来。"""

import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from testing.oracles.observe import dangling, read
from testing.runner.report_fixture import prepare_report
from testing.runner.sandbox import Engine

MOMENTS = {"还在写": "unknown", "正要存": "unknown", "刚存好": "committed"}


class Desk:
    """一个区域、两个聊过的节点，和三种需要防止重复收费的请求。"""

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

    def report_pair(self) -> None:
        """引擎会排除默认的离线占位答复。用两次有实际内容的合成问答形成对照。"""
        self.answers = []
        for node, question, reply in (
            (self.a, "固定批量时，为什么减小学习率会影响梯度下降的步长？", "更新量与学习率成正比。"),
            (self.b, "固定学习率时，如何验证样本翻倍对梯度下降噪声的影响？", "独立样本的平均可以降低估计方差。"),
        ):
            self.engine.control("POST", "fault", {"point": "model.answer", "action": "answer", "task": "chat", "text": reply})
            path = f"/nodes/{node}/messages"
            assert "event: done" in self.client.post(f"{path}?stream=v2", json={"content": question}).text
            answer = self.client.get(path).json()[-1]
            assert answer["content"] == reply
            self.answers.append(answer["id"])

    def order(self, kind: str, number: str) -> tuple[str, dict]:
        if kind == "follow-ups":
            return f"/nodes/{self.a}/follow-ups", {"messageId": self.said, "requestId": number}
        if kind == "report":
            path = f"/regions/{self.region}/analysis/bigbang"
            consent = prepare_report(self.engine, lambda url: self.client.get(url).raise_for_status().json(), path, self.answers)
            return path, {"requestId": number, **consent}
        draft = self.post(f"/regions/{self.region}/merges/preview", sourceIds=[self.a, self.b])
        chosen = [next(item["id"] for item in draft["options"] if item["nodeId"] == node) for node in (self.a, self.b)]
        return f"/regions/{self.region}/merges/apply", {"id": number, "nodeId": str(uuid.uuid4()), "draftId": draft["draftId"], "selectedIds": chosen}

    def crash_during(self, kind: str, moment: str) -> tuple[str, dict]:
        """发出去，走到说好的那一刻，引擎当场没了。"""
        path, body = self.order(kind, str(uuid.uuid4()))
        control = self.engine.control
        since = len(control("GET", "seen")["calls"])
        control("POST", "fault", {"point": "model.chunk", "action": "hold", "name": "写着", "task": kind})

        with ThreadPoolExecutor(1) as pool:
            sending = pool.submit(self.client.post, path, json=body)
            if not control("GET", "reached?name=写着&wait=10", timeout=15)["reached"]:
                pytest.fail(f"请求未进入模型输出阶段：{sending.result(timeout=1).text}")
            assert self.engine.process
            seen = control("GET", f"seen?since={since}")
            assert not seen["blocked"] and not seen["requests"]
            assert [(call["task"], call["status"], call["physical"]) for call in seen["calls"]] == [(kind, "running", 0)]
            if moment == "还在写":
                self.engine.process.kill()
            else:
                control("POST", "fault", {"point": "db.commit" if moment == "正要存" else "db.committed", "action": "crash"})
                control("POST", "open", {"name": "写着"})
            with pytest.raises(httpx.HTTPError):
                sending.result(timeout=15)
        assert self.engine.process and self.engine.process.wait(5) != 0
        self.engine.start()
        return path, body


@pytest.mark.parametrize("moment", MOMENTS)
@pytest.mark.parametrize("kind", ["merge", "follow-ups", "report"])
def test_quitting_halfway_is_told_honestly_and_never_paid_twice(engines, kind, moment):
    desk = Desk(engines())
    if kind == "report":
        desk.report_pair()
    before = read(desk.engine.sandbox.database)
    path, body = desk.crash_during(kind, moment)
    number, done = body.get("requestId") or body["id"], MOMENTS[moment] == "committed"

    found = desk.client.get(f"/operations/{number}").json()
    assert found["state"] == MOMENTS[moment]
    now = read(desk.engine.sandbox.database)
    assert dangling(now) == [] and now["generations"] == []
    made = {"merge": ("merges", "nodes", "merge_members", "links"), "follow-ups": ("operation_requests",), "report": ("reports",)}[kind]
    for table in made:
        if kind == "follow-ups":
            assert len(now[table]) == len(before[table]) + 1
            continue
        assert (len(now[table]) > len(before[table])) is done, table  # 要么全在，要么一点没有
    assert len(now["region_steps"]) == len(before["region_steps"]) + (done and kind != "follow-ups")

    # 同一个编号再问：存好的还回来，说不清的如实说。都不碰模型
    again = desk.client.post(path, json=body)
    if done and kind == "follow-ups":
        # 预览只保存在进程内，重启后仍能查到凭据，不能把丢失的预览当成未执行。
        assert again.status_code == 409 and "preview_expired" in again.text
    elif done:
        assert again.status_code == 200 and "error" not in again.text.split("event:")[-1]
    else:
        assert "outcome_unknown" in again.text and "收费" in again.text
    if kind == "report":
        recovered = desk.client.get(path, params={"requestId": number})
        if done:
            assert "event: report" in again.text
            assert recovered.json()["id"] == found["resultId"] == now["reports"][0]["id"]
            assert recovered.json()["content"]["insight"]["source_ids"] == desk.answers
        else:
            assert recovered.status_code == 404 and found["resultId"] is None
    assert desk.engine.control("GET", "seen")["calls"] == []
    assert len(read(desk.engine.sandbox.database)[made[0]]) == len(now[made[0]])

    # 没有锁死：还能聊；没做成的，人决定再来一次就能成
    if not done:
        for node in (desk.a, desk.b):
            assert "event: done" in desk.client.post(f"/nodes/{node}/messages?stream=v2", json={"content": "接着聊"}).text
        path, body = desk.order(kind, str(uuid.uuid4()))
        retried = desk.client.post(path, json=body)
        assert retried.status_code == 200
        if kind == "report":
            assert "event: report" in retried.text
            seen = desk.engine.control("GET", "seen")
            assert not seen["blocked"] and not seen["requests"]
            assert [call["task"] for call in seen["calls"]] == ["chat", "chat", "report"]
        assert len(read(desk.engine.sandbox.database)[made[0]]) == len(now[made[0]]) + 1
