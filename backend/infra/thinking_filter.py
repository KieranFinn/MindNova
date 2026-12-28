class ThinkingFilter:
    """去掉模型夹在正文开头的 <think>…</think>。

    有些模型（尤其是本机 Ollama 上的推理模型）把思考过程混在正文里返回。思考不算回答：
    留着会被存进对话、写进摘要，还会让报告的 JSON 解析认错括号。
    只处理开头那一段，正文里讨论这个标签时原样保留；标签可能被切在两个片段里。
    """

    OPEN, CLOSE = "<think>", "</think>"

    def __init__(self) -> None:
        self._state = "start"  # start → thinking → trim → answer
        self._pending = ""

    def feed(self, text: str) -> str:
        """收下一段，返回其中可以给用户看的部分。"""
        if self._state == "answer":
            return text
        self._pending += text
        if self._state == "start":
            head = self._pending.lstrip()
            if head.startswith(self.OPEN):
                self._state, self._pending = "thinking", head[len(self.OPEN):]
            elif self.OPEN.startswith(head):
                return ""  # 还不够长，分不清是不是标签
            else:
                return self._finish(self._pending)
        if self._state == "thinking":
            _, closed, rest = self._pending.partition(self.CLOSE)
            if not closed:
                # 只保留可能跨块的结束标签。越长的隐藏段，越不能逐块拼回并重扫全文。
                self._pending = self._pending[1 - len(self.CLOSE):]
                return ""
            self._state, self._pending = "trim", rest
        self._pending = self._pending.lstrip()
        return self._finish(self._pending) if self._pending else ""

    def flush(self) -> str:
        """流结束时，把还没来得及判断的几个字交出来。没写完的思考不算。"""
        return self._pending if self._state == "start" else ""

    def _finish(self, text: str) -> str:
        self._state, self._pending = "answer", ""
        return text
