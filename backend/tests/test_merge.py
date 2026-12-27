"""融合：原来的两段都在，没挑中的一个字也不带过去，不多花一次钱。"""

import asyncio
from datetime import datetime

import pytest

from app import deps
from app.deps import get_llm_client
from app.main import app
from domain.evidence import Turn
from domain.merge import local_options, plain
from domain.message import Message
from infra.llm_client import FakeLLMClient
from tests.http_helpers import ask, new_region, post_and_hang_up
from tests.merge_helpers import call, everything, forbid, merge, new_id, nodes_of, pick, preview, two, watch

AT = datetime(2026, 1, 1)


# ── 挑选 ──

async def test_choosing_is_free_and_changes_nothing(client):
    region, a, b = await two(client)
    forbid("挑选不该用到模型")
    before = await everything()
    draft = await preview(client, region, a, b)
    assert await everything() == before
    assert {option["nodeId"] for option in draft["options"]} == {a, b}
    assert [source["turns"] for source in draft["sources"]] == [2, 2]
    for option in draft["options"]:
        quote, = option["quotes"]
        messages = {item["id"]: item for item in await call(client, "GET", f"/nodes/{option['nodeId']}/messages")}
        assert messages[quote["messageId"]]["content"][quote["start"]:quote["end"]] == quote["quote"] == option["text"]


def test_excerpts_are_clean_and_not_all_the_same():
    steps = "。\n".join(f"- **第 {number} 步**：记下`这一轮`的数值，和上一轮比一比" for number in "一二三四五六")
    question, answer = (
        Message(f"m{seq}", "n", role, content, AT, seq=seq, request_id="r")
        for seq, role, content in ((1, "user", "怎么调？"), (2, "assistant", f"{steps}。\n步长太大会反复越过最低点。\n先热身，再逐步衰减。"))
    )
    options = local_options("n", "a", [Turn("m1", question, answer)], [])
    assert [option.text for option in options] == [
        "第 一 步：记下这一轮的数值，和上一轮比一比。", "步长太大会反复越过最低点。", "先热身，再逐步衰减。",
    ]
    for option in options:
        quote, = option.quotes
        assert plain(answer.content[quote.start:quote.end]) == option.text


async def test_knowledge_cards_come_first(client):
    region, a, b = await two(client)
    answer = next(item for item in await call(client, "GET", f"/nodes/{a}/messages") if item["role"] == "assistant")
    await call(client, "POST", f"/nodes/{a}/knowledge", message_id=answer["id"])
    options = [item for item in (await preview(client, region, a, b))["options"] if item["nodeId"] == a]
    assert [item["kind"] for item in options][:2] == ["knowledge", "excerpt"]


async def test_the_model_only_picks_from_numbered_lines(client):
    region, a, b = await two(client)
    points = {
        "a": [{"kind": "limit", "text": "步长有上限", "refs": ["a1", "a99"]}, {"text": "没有出处", "refs": ["b1"]}],
        "b": [{"kind": "编的", "text": "样本少噪声大", "refs": ["b1"]}],
    }
    llm = watch({"MERGE_POINTS_JSON": points})
    draft = await preview(client, region, a, b, mode="model")
    assert len(llm.seen) == 1
    assert [(item["id"], item["kind"], item["text"], len(item["quotes"])) for item in draft["options"]] == [
        ("a1", "limit", "步长有上限", 1), ("b1", "conclusion", "样本少噪声大", 1),
    ]
    watch({"MERGE_POINTS_JSON": {"a": points["a"], "b": []}})
    await preview(client, region, a, b, status=422, mode="model")


async def test_who_can_and_cannot_be_merged(client):
    region, a, b = await two(client)
    other = await new_region(client, "别的")
    await ask(client, other["rootNodeId"], "别处的问题")
    empty = (await call(client, "POST", f"/regions/{region}/roots", title="空的"))["id"]
    await preview(client, region, a, a, status=422)
    await preview(client, region, a, other["rootNodeId"], status=422)
    await preview(client, region, a, "没有", status=404)
    assert "还没有完整的问答" in (await preview(client, region, a, empty, status=409))["detail"]
    capsule = (await call(client, "POST", "/capsules", title="灵感"))["id"]
    await preview(client, region, a, capsule, status=422)


# ── 融合 ──

async def test_merging_grows_a_new_node_and_keeps_both(client):
    region, a, b = await two(client)
    before = await nodes_of(client, region)
    talk = {key: await call(client, "GET", f"/nodes/{key}/messages") for key in (a, b)}
    llm = watch()
    done = await merge(client, region, a, b, question="怎么区分两种震荡？")
    assert len(llm.seen) == 1 and "怎么区分两种震荡？" in llm.seen[0]
    assert "秘密甲" not in llm.seen[0] and "秘密乙" not in llm.seen[0] and "先随便聊聊" not in llm.seen[0]

    after = await nodes_of(client, region)
    node = after.pop(done["resultId"])
    assert (node["parentId"], node["depth"], node["rounds"], node["mergeId"]) == (None, 0, 0, done["id"])
    assert node["sources"] == [{"sourceId": key, "kind": "merge", "through": None} for key in (a, b)]
    assert [after[key]["lockedBy"] for key in (a, b)] == [done["id"]] * 2
    # 除了被占着，原来的节点什么都没变
    assert {key: {**item, "lockedBy": None} for key, item in after.items()} == before
    assert {key: await call(client, "GET", f"/nodes/{key}/messages") for key in (a, b)} == talk
    assert done["active"] and [source["title"] for source in done["sources"]] == ["学习率", "小批量"]
    assert {quote["nodeId"] for section in done["sections"] for quote in section["quotes"]} == {a, b}
    assert await call(client, "GET", f"/regions/{region}/merges/{done['id']}") == done


async def test_the_new_node_and_its_branches_see_only_the_summary(client):
    region, a, b = await two(client)
    done = await merge(client, region, a, b)
    llm = watch()
    answer = await ask(client, done["resultId"], "接着往下想")
    child = (await call(client, "POST", f"/nodes/{done['resultId']}/children", title="再分", forkMessageId=answer["id"]))["id"]
    deeper = await ask(client, child, "分支里再问")
    for sent in llm.seen:
        assert sent.count("步长太大会来回震荡吗") == 1 and "梯度噪声" in sent
        assert "秘密" not in sent and "先随便聊聊" not in sent
    assert answer["context"]["mergeIds"] == deeper["context"]["mergeIds"] == [done["id"]]
    assert (answer["context"]["ownMessages"], answer["context"]["inheritedMessages"]) == (0, 0)


async def test_nothing_chosen_is_lost_and_nothing_is_made_up(client):
    region, a, b = await two(client)
    watch({"MERGE_JSON": {"title": "这个标题实在是太长了超过了二十个字的上限要截短才行", "disputes": "不是列表", "sections": [
        {"text": "有依据的", "refs": ["a1", "z9"]}, {"text": "没依据的", "refs": []}, {"text": "", "refs": ["a1"]},
    ]}})
    draft = await preview(client, region, a, b)
    chosen = pick(draft, "步长", "梯度噪声")
    done = await call(client, "POST", f"/regions/{region}/merges/apply", id=new_id(), nodeId=new_id(), draftId=draft["draftId"], selectedIds=chosen)
    assert [section["text"] for section in done["sections"]] == ["有依据的", "样本太少梯度噪声会变大吗"]
    assert len((await nodes_of(client, region))[done["resultId"]]["title"]) == 20


@pytest.mark.parametrize("answer", ["不是 JSON", {"title": "好", "sections": []}, {"sections": [{"text": "x", "refs": ["a1"]}]}])
async def test_a_bad_answer_changes_nothing_and_can_be_tried_again(client, answer):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    before = await everything()
    llm = watch({"MERGE_JSON": answer})
    body = {"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声")}
    await call(client, "POST", f"/regions/{region}/merges/apply", 422, **body)
    assert len(llm.seen) == 1 and await everything() == before
    watch()
    await call(client, "POST", f"/regions/{region}/merges/apply", **body)


async def test_choices_are_checked_on_the_server(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    forbid("没选对就不该花钱")
    one_side = [option["id"] for option in draft["options"] if option["nodeId"] == a]
    path = f"/regions/{region}/merges/apply"

    def order(**more) -> dict:
        return {"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": ["a1", "b1"], **more}

    await call(client, "POST", path, 422, **order(selectedIds=one_side))
    await call(client, "POST", path, 422, **order(selectedIds=["a1", "b9"]))
    await call(client, "POST", path, 409, **order(draftId="没有"))
    await call(client, "POST", path, 422, **order(id="不是编号"))


async def test_the_same_request_never_pays_twice(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    body = {"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声")}
    llm = watch()
    first = await call(client, "POST", f"/regions/{region}/merges/apply", **body)
    assert await call(client, "POST", f"/regions/{region}/merges/apply", **body) == first and len(llm.seen) == 1


async def test_two_windows_only_one_wins(client):
    region, a, b = await two(client)
    drafts = [await preview(client, region, a, b) for _ in range(2)]
    llm = watch()
    answers = await asyncio.gather(*(client.post(f"/api/v1/regions/{region}/merges/apply", json={
        "id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声"),
    }) for draft in drafts))
    assert sorted(answer.status_code for answer in answers) == [200, 409]
    assert len(llm.seen) == 1
    assert sum(node["mergeId"] is not None for node in (await nodes_of(client, region)).values()) == 1


async def test_a_source_that_changed_meanwhile_is_refused_before_paying(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    await ask(client, a, "又问了一句")
    forbid("来源变了就不该花钱")
    answer = await call(client, "POST", f"/regions/{region}/merges/apply", 409, id=new_id(), nodeId=new_id(),
                        draftId=draft["draftId"], selectedIds=pick(draft, "步长", "梯度噪声"))
    assert "又有了变化" in answer["detail"]


async def test_a_source_that_changed_while_the_model_was_writing(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)

    class Meddling(FakeLLMClient):
        async def chat_stream(self, messages, json_output=False):
            watch()
            await call(client, "PATCH", f"/nodes/{a}", title="改了名")
            async for chunk in super().chat_stream(messages, json_output):
                yield chunk

    app.dependency_overrides[get_llm_client] = lambda: Meddling(chunk_delay=0)
    await call(client, "POST", f"/regions/{region}/merges/apply", 409, id=new_id(), nodeId=new_id(),
               draftId=draft["draftId"], selectedIds=pick(draft, "步长", "梯度噪声"))
    nodes = await nodes_of(client, region)
    assert len(nodes) == 3 and not any(node["lockedBy"] for node in nodes.values())


async def test_stopping_cuts_the_model_off_and_leaves_no_half_node(client):
    region, a, b = await two(client)
    draft = await preview(client, region, a, b)
    before = await everything()
    started, closed = asyncio.Event(), []

    class Endless(FakeLLMClient):
        async def chat_stream(self, messages, json_output=False):
            try:
                started.set()
                await asyncio.sleep(30)
                yield ""
            finally:
                closed.append(True)

    app.dependency_overrides[get_llm_client] = lambda: Endless(chunk_delay=0)
    body = {"id": new_id(), "nodeId": new_id(), "draftId": draft["draftId"], "selectedIds": pick(draft, "步长", "梯度噪声")}
    await post_and_hang_up(f"/api/v1/regions/{region}/merges/apply", body, started)
    assert closed == [True] and await everything() == before
    watch()
    await call(client, "POST", f"/regions/{region}/merges/apply", **body)


async def test_drafts_expire(client, monkeypatch):
    region, a, b = await two(client)
    now = [0.0]
    monkeypatch.setattr(deps.merge_drafts, "clock", lambda: now[0])
    draft = await preview(client, region, a, b)
    now[0] = 15 * 60 + 1
    answer = await call(client, "POST", f"/regions/{region}/merges/apply", 409, id=new_id(), nodeId=new_id(),
                        draftId=draft["draftId"], selectedIds=pick(draft, "步长", "梯度噪声"))
    assert answer["detail"]["code"] == "draft_expired" and "过期" in answer["detail"]["message"]
