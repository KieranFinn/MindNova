"""仅供合成样本的真实模型测试。请求出站前原子预留，超时和取消保留未知费用。"""
import json
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import httpx2 as httpx

from testing.recording.cassette import Recording

MODEL = "deepseek-flash"
ORIGIN = "https://api.deepseek.com"
# 2026-12-26 的最高价（每百万 token 人民币元）。不依赖折扣和缓存命中。
# https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
INPUT, OUTPUT = 2, 8
MAX_CALLS, MAX_INPUT, MAX_OUTPUT, MAX_MICRO = 45, 24000, 7200, 4_000_000


class Budget:
    def __init__(self, ledger: Path, run: str = ''):
        self.ledger = ledger
        self.run = run
        with closing(sqlite3.connect(ledger)) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS attempts (
                id INTEGER PRIMARY KEY, task TEXT NOT NULL, at REAL NOT NULL,
                reserved INTEGER NOT NULL, tokens_in INTEGER, tokens_out INTEGER, code INTEGER)""")
            db.execute("""CREATE TABLE IF NOT EXISTS owners (request INTEGER PRIMARY KEY, run TEXT NOT NULL)""")

    def reserve(self, task: str, incoming: int, limit: int) -> int:
        if not (0 < incoming <= MAX_INPUT and 0 < limit <= MAX_OUTPUT):
            raise ValueError("单次 token 预留不符合限制")
        cost = incoming * INPUT + limit * OUTPUT
        with closing(sqlite3.connect(self.ledger)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            count, previous, first = db.execute("SELECT count(*),coalesce(sum(reserved),0),min(at) FROM attempts").fetchone()
            if count >= MAX_CALLS or previous + cost > MAX_MICRO:
                raise ValueError("真实调用预算已用完")
            now = time.time()
            if first is not None and (now < first or now - first > 86400):
                raise ValueError("本次测试预算已过期")
            cursor = db.execute("INSERT INTO attempts(task,at,reserved) VALUES(?,?,?)", (task, now, cost))
            db.execute("INSERT INTO owners VALUES(?,?)", (cursor.lastrowid, self.run))
            print(f"真实请求 {cursor.lastrowid} · {task} · 预留输入 {incoming} / 输出 {limit}", flush=True)
            return cursor.lastrowid

    def finish(self, id_: int, code: int, usage: object) -> None:
        data = usage if isinstance(usage, dict) else {}
        a, b = data.get("prompt_tokens"), data.get("completion_tokens")
        if code != 200 or not all(isinstance(n, int) and n >= 0 for n in (a, b)):
            a = b = None
        with closing(sqlite3.connect(self.ledger)) as db, db:
            db.execute(
                "UPDATE attempts SET code=?,tokens_in=?,tokens_out=? WHERE id=? AND code IS NULL",
                (code, a, b, id_),
            )
        note = f"输入 {a} / 输出 {b}" if a is not None else "未取得用量，保留预留值"
        print(f"请求 {id_} · HTTP {code} · {note}", flush=True)

    def summary(self, after: int = 0, *, own: bool = False) -> dict:
        with closing(sqlite3.connect(self.ledger)) as db:
            db.row_factory = sqlite3.Row
            items = [dict(row) for row in db.execute(
                "SELECT * FROM attempts WHERE id>? AND (?=0 OR id IN (SELECT request FROM owners WHERE run=?)) ORDER BY id",
                (after, int(own), self.run),
            )]
        reserved = sum(item["reserved"] for item in items if item["tokens_in"] is None)
        incoming = sum(item["tokens_in"] or 0 for item in items)
        output = sum(item["tokens_out"] or 0 for item in items)
        return dict(
            model=MODEL, currency="CNY", calls=len(items), pending=sum(item["tokens_in"] is None for item in items),
            input=incoming, output=output, ceiling=(incoming * INPUT + output * OUTPUT + reserved) / 1e6,
            items=items,
        )


def _task(messages: list) -> str:
    system = "\n".join(item["content"] for item in messages if item["role"] == "system")
    for tag in ("ABSTRACTION", "FOLLOW_UPS", "KNOWLEDGE", "BIGBANG", "MERGE_POINTS", "MERGE", "DIAGRAM", "RELATION_JUDGE", "RELATION", "GROUP"):
        if tag + "_JSON" in system:
            return tag.lower()
    return "chat"


class _Measure(httpx.AsyncByteStream):
    def __init__(self, response, budget, index, recording=None):
        self.recording = recording
        self.res, self.budget, self.index = response, budget, index
        self.done = False

    def measure(self, usage=None):
        if not self.done:
            self.budget.finish(self.index, self.res.status_code, usage)
            self.done = True
            if self.recording:
                self.recording.store(self.res.status_code, usage)

    async def __aiter__(self):
        pending, usage = b"", None
        async for piece in self.res.aiter_bytes():
            pending += piece
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                if line.startswith(b"data:") and (self.recording or b'"usage"' in line):
                    try:
                        value = json.loads(line[5:])
                        usage = value.get("usage") or usage
                        if self.recording:
                            self.recording.observe(value)
                    except (ValueError, AttributeError):
                        pass
                if line.strip() in (b"data: [DONE]", b"data:[DONE]"):
                    # 模型客户端 见到 [DONE] 会立即关流，未必还会向我们索取下一块。
                    if self.recording:
                        self.recording.done = True
                    self.measure(usage)
            yield piece
        self.measure(usage)

    async def aclose(self):
        self.measure()
        await self.res.aclose()


class _Guarded(httpx.AsyncBaseTransport):
    def __init__(self, budget: Budget, upstream, folder):
        self.folder = folder
        self.budget = budget
        self.upstream = upstream

    async def handle_async_request(self, request: httpx.Request):
        if request.method != "POST" or str(request.url) != ORIGIN + "/chat/completions":
            raise ValueError("拒绝未授权的供应商或路径")
        data = json.loads(await request.aread())
        allowed = {"model", "stream", "messages", "response_format", "max_tokens"}
        if set(data) - allowed or data.get("model") != MODEL or data.get("stream") is not True:
            raise ValueError("仅验证指定对话模型，不能加工具或更换型号")
        if not data.get("messages") or any(m.get("role") not in {"system", "user", "assistant"}
                                           or not isinstance(m.get("content"), str) for m in data["messages"]):
            raise ValueError("只允许文本合成案例")
        original = dict(data)
        data["stream_options"] = {"include_usage": True}
        data["max_tokens"] = min(MAX_OUTPUT, data.get("max_tokens", MAX_OUTPUT))
        encoded = json.dumps(data, ensure_ascii=False).encode()
        # 用 UTF-8 字节数加逐条协议余量保守预留。用量统计只来自供应商最后一块。
        incoming = len(encoded) + len(data["messages"]) * 128 + 512
        idx = self.budget.reserve(_task(data["messages"]), incoming, data["max_tokens"])
        headers = {name: request.headers[name] for name in ("authorization", "content-type") if name in request.headers}
        upstream = httpx.Request("POST", request.url, headers=headers | {"accept-encoding": "identity"},
                                 content=encoded, extensions=request.extensions)
        recording = Recording(self.folder, original, idx) if self.folder else None
        response = await self.upstream.handle_async_request(upstream)
        response.request = upstream
        return httpx.Response(
            response.status_code, headers={"content-type": response.headers.get("content-type", "text/event-stream")},
            stream=_Measure(response, self.budget, idx, recording),
        )

    async def aclose(self):
        await self.upstream.aclose()


def guard(budget: Budget, upstream=None, folder: Path | None = None) -> httpx.AsyncBaseTransport:
    return _Guarded(budget, upstream or httpx.AsyncHTTPTransport(retries=0, trust_env=False), folder)
