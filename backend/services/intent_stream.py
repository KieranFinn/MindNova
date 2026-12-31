"""只把允许显示的字段投影到临时预览，不把模型原始流直接交给输入框。"""
from collections.abc import Callable

from pydantic_core import from_json

from domain.intent import INVALID, MAX_CANDIDATES, intent_key, one_question


def _text(value, limit: int) -> str:
    if (not isinstance(value, str) or len(value) > limit or "<" in value or ">" in value
            or "`" in value or INVALID.search(value)):
        return ""
    return " ".join(value.split()).lstrip(" :：,，{}[]")


class IntentStream:
    def __init__(self, publish: Callable, *, mode: str, first=False, directions=False, limit=4):
        self.publish = publish
        self.mode = mode
        self.first = first
        self.directions = directions or mode == "branches"
        self.limit = limit
        self.buffer = ""
        self.last = None
        self.exclude((), ())

    def exclude(self, questions, titles):
        # 这些键只在本机比对，绝不把其他子节点的正文加入模型请求。
        self.asked = {intent_key(q) for q in questions}
        self.titles = {intent_key(t) for t in titles}

    def __call__(self, chunk: str):
        if not chunk or len(self.buffer) > 16384:
            return
        self.buffer += chunk
        # 不搜索任意嵌套对象。思考、代码块和其他不符合协议的前缀只等待最终校验。
        if not self.buffer.lstrip().startswith("{"):
            return
        try:
            partial = from_json(self.buffer, allow_partial="trailing-strings")
            closed = from_json(self.buffer, allow_partial=True)
        except (ValueError, TypeError):
            return
        if not isinstance(partial, dict) or not isinstance(closed, dict):
            return
        view = {}
        known, titles = self.asked.copy(), self.titles.copy()

        def question(row, done, field):
            text = one_question(_text(row.get(field), 20 if self.mode == "name" else 240))
            complete = isinstance(done.get(field), str)
            # 模型可能逐字复述上轮提问。在出现不同的正文前，不把将被去重的前缀闪给用户。
            if not complete and self.mode == "chat" and field == "completion" and text:
                prefix = intent_key(text)
                if not prefix or any(old.startswith(prefix) for old in self.asked):
                    return "", False
            if complete:
                key = intent_key(text)
                if not key or key in known or key in titles:
                    return "", True
                known.add(key)
            return text, complete

        if self.mode != "branches":
            text, complete = question(partial, closed, "completion")
            if text:
                view["completion"] = text
                view["complete"] = complete
        if self.first:
            text, complete = question(partial, closed, "first")
            if text:
                view["first"] = text
                view["firstComplete"] = complete
        ready = closed.get("branches")
        rows = partial.get("branches")
        if self.directions and isinstance(ready, list) and isinstance(rows, list):
            result = []
            items = ready if self.limit is None else ready[:MAX_CANDIDATES]
            for index, (item, row) in enumerate(zip(items, rows)):
                if not isinstance(item, dict) or not isinstance(row, dict):
                    continue
                title = _text(item.get("title"), 20)
                key = intent_key(title)
                if not key or key in titles:
                    continue
                text, complete = question(row, item, "question")
                if complete and not text:
                    continue
                titles.add(key)
                result.append(dict(index=index, title=title, question=text, complete=complete))
                if len(result) == self.limit:
                    break
            if result:
                view["branches"] = result
        if (view or self.last) and view != self.last:
            self.last = view
            self.publish(view)
