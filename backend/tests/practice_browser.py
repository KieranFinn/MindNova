"""浏览器练习用合成模型。其余路径使用真实服务、事务、取消和回执。"""
import json
import re

from app.deps_study import get_embedded_intent
from domain.local_intent import LocalState, WeightState


class Local:
    def status(self):
        return LocalState("Q4_K_M", "a"*32, (WeightState("Q4_K_M", 1, True, 0),), "idle", None, None)

    def check(self, revision):
        assert revision == "a"*32

    async def practice(self, request, revision, memory_gb, idle_seconds):
        self.check(revision)
        data = json.loads(request(1)["user"])
        return {"focus": 1, "direction": "变式", "next": min(3, len(data["候选"]))}


class Questions:
    index = 0

    async def chat_stream(self, messages, json_output=False):
        head = messages[0]["content"]
        size = int(re.search(r"给出 (\d+) 道题", head).group(1))
        assert head.startswith("PRACTICE_JSON") and 2 <= size <= 5
        data = json.loads(messages[-1]["content"])
        assert set(data) <= {"target", "history", "topics", "focus", "avoid"}
        items = []
        for i in range(self.index, self.index+size):
            items.append({"topic": "增加二", "mode": "巩固", "prompt": f"开始有 {i} 个，再加两个，现在有几个？",
                          "clue": "再加两个", "answer": {"text": str(i+2), "why": "在原有数量上增加二。"},
                          "others": [{"text": str(i), "why": "没有计入新增数量。"},
                                     {"text": str(i+1), "why": "仅增加了一个。"}]})
        self.index += size
        yield json.dumps({"title": "数量变化", "items": items}, ensure_ascii=False)


def install(app):
    app.dependency_overrides[get_embedded_intent] = Local
    return Questions()
