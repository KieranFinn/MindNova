"""直接走应用自己的接口。请求和回答都记下来，正文只进本次的证据目录。"""

import json
import socket
import threading
import time
import uuid
from typing import Any, Callable, Iterator

import httpx

from testing.runner.journal import Journal


class Refused(RuntimeError):
    """应用拒绝了这次操作。是不是该拒绝，由案例说了算。"""

    def __init__(self, status: int, body: Any):
        super().__init__(f"{status} {body}")
        self.status = status
        self.body = body


class Api:
    def __init__(self, base: str, journal: Journal, seconds: float = 90):
        self.journal = journal
        self.client = httpx.Client(base_url=f"{base}/api/v1", timeout=seconds, trust_env=False)

    def close(self) -> None:
        self.client.close()

    def call(self, method: str, path: str, body: Any = None, **params: Any) -> Any:
        started = time.monotonic()
        response = self.client.request(method, path, json=body, params=params or None)
        self.journal.write("api.jsonl", method=method, path=path, status=response.status_code, bytes=len(response.content), ms=_ms(started))
        value = response.json() if "json" in response.headers.get("content-type", "") else response.text
        if response.status_code >= 400:
            raise Refused(response.status_code, value.get("detail", value) if isinstance(value, dict) else value)
        return value

    def events(self, path: str, body: Any = None, opened: Callable[[socket.socket], None] | None = None) -> Iterator[tuple[str, dict[str, Any]]]:
        """逐条读推送。opened 拿到底下的连接，用来从别处把它掐断。"""
        started = time.monotonic()
        with self.client.stream("POST", path, json=body) as response:
            if response.status_code >= 400:
                response.read()
                value = response.json()
                self.journal.write("api.jsonl", method="POST", path=path, status=response.status_code, ms=_ms(started))
                raise Refused(response.status_code, value.get("detail", value))
            if opened:
                opened(response.extensions["network_stream"].get_extra_info("socket"))
            kind = "message"
            for line in response.iter_lines():
                if line.startswith("event:"):
                    kind = line[6:].strip()
                elif line.startswith("data:"):
                    data = json.loads(line[5:])
                    if kind != "delta":
                        self.journal.write("api.jsonl", method="POST", path=path, status=200, event=kind, ms=_ms(started))
                    yield kind, data

    def ask(self, node: str, text: str, request: str | None = None) -> "Talk":
        return Talk(self, node, text, request or str(uuid.uuid4()))

    def settled(self, node: str, request: str) -> dict[str, Any]:
        """这个请求最后存下了什么。"""
        said = {item["role"]: item for item in self.call("GET", f"/nodes/{node}/requests/{request}")}
        answer = said.get("assistant")
        return {
            "requestId": request, "userId": said["user"]["id"] if "user" in said else None, "answerId": answer and answer["id"],
            "status": answer["status"] if answer else "interrupted",
        }


class Talk:
    """一次提问。可以等它说完，也可以说到一半断开。"""

    def __init__(self, api: Api, node: str, text: str, request: str):
        self.api = api
        self.node = node
        self.request = request
        self.outcome = "running"
        self.detail: dict[str, Any] = {}
        self.refused: Refused | None = None
        self.line: socket.socket | None = None
        self.thread = threading.Thread(target=self._listen, args=(text,), daemon=True)
        self.thread.start()

    def _listen(self, text: str) -> None:
        def opened(line: socket.socket) -> None:
            self.line = line

        stream = self.api.events(f"/nodes/{self.node}/messages?stream=v2", {"content": text, "request_id": self.request}, opened)
        try:
            for kind, data in stream:
                if kind in ("done", "error"):
                    self.outcome, self.detail = kind, data
        except Refused as error:
            self.outcome, self.refused = "refused", error
        except httpx.HTTPError as error:
            self.outcome, self.detail = "lost", {"message": type(error).__name__}
        finally:
            stream.close()

    def finish(self, seconds: float) -> dict[str, Any]:
        self.thread.join(seconds)
        if self.thread.is_alive():
            raise TimeoutError("回答一直没有结束")
        if self.refused:
            raise self.refused
        return {**self.api.settled(self.node, self.request), "outcome": self.outcome, "code": self.detail.get("code")}

    def hang_up(self) -> None:
        """像关掉窗口那样断开：不等它，直接掐断连接。正等着下一段时也一样。"""
        assert self.line, "还没连上"
        self.line.shutdown(socket.SHUT_RDWR)
        self.thread.join(5)


def _ms(started: float) -> float:
    return round((time.monotonic() - started) * 1000, 1)
