"""合成对话的正文录制。只保留请求指纹、允许的回答字段、时间与用量。"""
import hashlib
import json
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

ID = re.compile(r"\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b")
ALIAS = re.compile(r"__sample_id_(\d+)__")
SOURCE = re.compile(r'^SOURCE_MESSAGE_ID=(' + ID.pattern + r')(?=\n|$)')
SLOT = re.compile(r'("source_message_id"\s*:\s*")([^"]+)(")')
SECRET = re.compile(r"""(?ix)(?:sk-[a-z\d_-]{12,}|bearer\s+\S{6,}|(?:api[_-]?key|authorization|password)["']?\s*[:=]\s*["']?\S{4,})""")
THINKING = re.compile(r"(?i)</?(?:think|thinking|reasoning)(?:>|\s)")
VERSION = 2


class NoRecording(ValueError):
    def __init__(self, message: str, code: str = "cassette_invalid"):
        super().__init__(message)
        self.code = code


def _encoded(data) -> str:
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def normalize(data: dict) -> tuple[str, list[str]]:
    """只绑定知识提取输入中的指定编号。自然语言中的 UUID 必须逐字相同。"""
    if not isinstance(data, dict) or not isinstance(data.get("model"), str):
        raise NoRecording("缺少模型标识")
    encoded = _encoded(data)
    if SECRET.search(encoded) or ALIAS.search(encoded):
        raise NoRecording("请求不适合录制")
    messages = data.get("messages")
    if not isinstance(messages, list) or not messages or not all(
        isinstance(m, dict) and m.get("role") in ("system", "user", "assistant")
        and isinstance(m.get("content"), str) and not SECRET.search(m["content"]) for m in messages
    ):
        raise NoRecording("消息格式无效")
    ids = []
    if (messages[0]["role"] == "system" and messages[0]["content"].startswith("KNOWLEDGE_JSON\n")
            and messages[-1]["role"] == "user" and (match := SOURCE.match(messages[-1]["content"]))):
        ids.append(match[1])
        user = dict(messages[-1], content=messages[-1]["content"].replace(match[1], "__sample_id_0__", 1))
        encoded = _encoded({**data, "messages": [*messages[:-1], user]})
    return hashlib.sha256(encoded.encode()).hexdigest(), ids


def _rebind(text: str, before: list[str], after: list[str]) -> str:
    def value(match: re.Match) -> str:
        if match[2] in before:
            return match[1] + after[before.index(match[2])] + match[3]
        return match[0]
    return SLOT.sub(value, text)


@dataclass
class Recording:
    folder: Path
    request: dict
    number: int
    content: list[str] = field(default_factory=list)
    finish: str | None = None
    times: list[int] = field(default_factory=list)
    started: float = field(default_factory=time.monotonic)
    done: bool = False

    def observe(self, chunk: dict) -> None:
        for choice in (chunk.get("choices") or [])[:1]:
            text = (choice.get("delta") or {}).get("content")
            if isinstance(text, str):
                self.content.append(text)
                self.times.append(round((time.monotonic() - self.started) * 1000))
            if choice.get("finish_reason") in ("stop", "length", "content_filter"):
                self.finish = choice["finish_reason"]

    def store(self, status: int, usage: object) -> None:
        if status != 200:
            return
        try:
            key, ids = normalize(self.request)
        except NoRecording:
            return
        text = "".join(self.content)
        if not text or SECRET.search(text) or ALIAS.search(text) or THINKING.search(text):
            return
        mapped = _rebind(text, ids, [f"__sample_id_{i}__" for i in range(len(ids))])
        if ID.search(mapped):
            return
        counted = {k: v for k, v in (usage or {}).items() if k in ("prompt_tokens", "completion_tokens")
                   and type(v) is int and v >= 0} if isinstance(usage, dict) else {}
        tape = dict(version=VERSION, fingerprint=key, text=mapped, status=status, finish=self.finish,
                    model=self.request["model"], usage=counted, recordedChunks=len(self.content), done=self.done,
                    chunks=[[at, len(piece)] for at, piece in zip(self.times, self.content)])
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = self.folder / f"{self.number:03d}-{key[:12]}.json"
        with path.open("x", encoding="utf-8") as stream:
            json.dump(tape, stream, ensure_ascii=False, indent=2)


def restore(tape: dict, payload: dict) -> str:
    fingerprint, ids = normalize(payload)
    if tape.get("version") not in (1, VERSION):
        raise NoRecording("不兼容的样本版本", "cassette_stale")
    if tape.get("fingerprint") != fingerprint or payload["model"] != tape.get("model"):
        raise NoRecording("请求、顺序或模板与当前录制不匹配", "cassette_miss")
    text = tape.get("text")
    if not isinstance(text, str) or len(text) > 200000 or SECRET.search(text) or THINKING.search(text) or ID.search(text):
        raise NoRecording("录制内容无效")
    decoded = _rebind(text, [f"__sample_id_{i}__" for i in range(len(ids))], ids)
    if ALIAS.search(decoded):
        raise NoRecording("录制中的来源编号无法绑定")
    return decoded
