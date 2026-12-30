"""边收边看顶层字段。读到 mel 就说明画面已经写完，可以先画出来。text 始终是收到的全文。"""

_STORY = {"mel", "narration", "walk"}


class DrawingStream:
    def __init__(self) -> None:
        self.text = self.drawing = ""
        self.depth = 0
        self.quoted = self.escaped = self.done = False
        self.opened = 0
        self.name: int | None = None

    def feed(self, chunk: str) -> str | None:
        """画面部分收全时返回一次可单独解析的 JSON 文本，其余时候返回 None。"""
        start = len(self.text)
        self.text += chunk
        if self.done:
            return None
        for index in range(start, len(self.text)):
            char = self.text[index]
            if self.quoted:
                if self.escaped:
                    self.escaped = False
                elif char == "\\":
                    self.escaped = True
                elif char == '"':
                    self.quoted = False
                    self.name = self.opened if self.depth == 1 and self.text[self.opened + 1:index] in _STORY else None
            elif char == '"':
                self.quoted, self.opened, self.name = True, index, None
            elif char in "{[":
                self.depth += 1
            elif char in "}]":
                self.depth -= 1
            elif char == ":" and self.name is not None:
                self.done = True
                self.drawing = self.text[:self.name].rstrip().rstrip(",") + "}"
                return self.drawing
            elif not char.isspace():
                self.name = None
        return None
