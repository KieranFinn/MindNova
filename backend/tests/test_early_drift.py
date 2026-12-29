"""用阻塞的主回答验证发问即判断、未保存不分离。"""
import asyncio
from uuid import uuid4

import pytest

from app.deps import get_llm_client
from app.deps_study import get_embedded_intent
from app.main import app
from tests.test_node_basis import LOCAL, ROOT, new_region, read, send, settled
from tests.test_node_drift import Review


class Early(Review):
    def __init__(self):
        super().__init__()
        self.prompts = []

    async def predict_drift(self, request, rev, memory, idle):
        fields = request()
        assert fields["mode"] == "drift"
        self.prompts.append(fields["user"])
        if len(self.prompts) == 1:
            return dict(drift="偏移", cue="海水", direction="海水盐度")
        return dict(drift="同向偏移", cue="盐度", direction="")


class BlockedChat:
    def __init__(self):
        self.busy = asyncio.Event()
        self.release = asyncio.Event()

    async def chat_stream(self, messages, json_output=False):
        self.busy.set()
        await self.release.wait()
        yield "这是一条回答"


@pytest.mark.parametrize("stop", [False, True])
async def test_drift_is_visible_before_first_token_but_not_actionable(client, stop):
    local = Early()
    app.dependency_overrides[get_embedded_intent] = lambda:local
    root = (await new_region(client))["rootNodeId"]
    path = ROOT + root
    await send(client, root, "怎么区分动词和名词？", "词性说明")
    await settled()
    assert not local.prompts
    for stage, question in enumerate(("海水为什么是咸的？", "河口的盐度如何变化？"), 1):
        chat = BlockedChat()
        app.dependency_overrides[get_llm_client] = lambda:chat
        request_id = str(uuid4())
        before = await read(root)
        post = asyncio.create_task(client.post(path+"/messages?stream=v2",json={
            "requestId":request_id, "content":question, "modelVersion":0, "nodeReview":LOCAL}))
        try:
            await asyncio.wait_for(chat.busy.wait(), 3)
            async with asyncio.timeout(3):
                while True:
                    status = (await client.get(path+"/drift/live/"+request_id)).json()
                    if "stage" in status:
                        break
                    assert status.get("waiting"), (status, local.prompts, before)
                    await asyncio.sleep(.01)
            assert status["stage"] == stage and set(status) == {"stage", "event"}
            assert not post.done() and await read(root) == before
            assert "这是一条回答" not in local.prompts[-1] and question in local.prompts[-1]
            if stop:
                post.cancel()
        finally:
            chat.release.set()
            await asyncio.gather(post, return_exceptions=True)
        await settled()
        assert not app.state.node_reviews.previews
        if stop:
            assert await read(root) == before
            return
        assert "event: done" in post.result().text
        report = (await client.get(path+"/drift", params={"message":status["event"]})).json()
        assert report["stage"] == stage and report["proof"]
    assert len(local.calls) == 1 and len(local.prompts) == 2


async def test_delayed_or_failed_preview_does_not_hold_chat_or_replace_review(client):
    started, resume = asyncio.Event(), asyncio.Event()

    class Slow(Review):
        async def predict_drift(self, request, rev, memory, idle):
            started.set()
            await resume.wait()
            raise TimeoutError

    local = Slow()
    app.dependency_overrides[get_embedded_intent] = lambda:local
    root = (await new_region(client))["rootNodeId"]
    await send(client, root, "如何学习词性？", "先区分名词和动词")
    await settled()
    key = str(uuid4())
    try:
        answer = await asyncio.wait_for(send(client, root, "自行车如何换挡？", "改变传动比", key=key), 3)
        await asyncio.wait_for(started.wait(), 3)
        assert (await client.get(ROOT+root+"/drift/live/"+key)).json() == {"waiting":True}
        assert (await read(root))[0].drift.first == ""
    finally:
        resume.set()
        await settled()
    assert len(local.calls) == 2 and not app.state.node_reviews.previews
    assert (await read(root))[0].drift.first == answer["id"]
