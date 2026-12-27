"""一行一个 UTF-8 JSON 请求。输入只选动作和计划，永远不成为路径、程序、页面内容或断言。"""

import json
import os
import queue
import re
import signal
import sys
import threading
import time
from pathlib import Path

from testing.agent.menu import Denied
from testing.agent.session import Session
from testing.runner.sandbox import Blocked, default_root

MAX_LINE = 4096
MAX_REQUESTS = 64
FIELDS = {
    "list_capabilities": set(), "inspect_state": {"runId"}, "capture": {"runId"}, "checkpoint": {"runId"},
    "execute_action": {"runId", "action"}, "run_case": {"runId", "phrase"},
    "minimize": {"runId"}, "report": {"runId"},
}


def _unique(items: list) -> dict:
    obj = dict(items)
    if len(items) != len(obj):
        raise Denied("duplicate_key")
    return obj


def _invalid(_: str) -> None:
    raise Denied("number")


def parse(line: bytes) -> dict:
    if len(line) > MAX_LINE:
        raise Denied("line_limit")
    try:
        request = json.loads(line.decode("utf-8"), object_pairs_hook=_unique, parse_constant=_invalid, parse_float=_invalid)
    except Denied:
        raise
    except (ValueError, RecursionError):
        raise Denied("invalid_json") from None
    if not isinstance(request, dict) or set(request) != {"id", "method", "params"}:
        raise Denied("request")
    key = request["id"]
    if not isinstance(key, str) or not re.fullmatch("[A-Za-z][A-Za-z0-9_-]{0,31}", key):
        raise Denied("id")
    return request


class Connection:
    def __init__(self, session: Session):
        self.session = session
        self.used: set[str] = set()
        self.requests = 0
        self.denied = False

    def _invoke(self, method: str, params: dict) -> dict:
        session = self.session
        if not isinstance(method, str) or method not in FIELDS:
            raise Denied("method")
        if not isinstance(params, dict) or set(params) != FIELDS[method]:
            raise Denied("params")
        if method == "list_capabilities":
            return {"runId": session.id, "methods": list(FIELDS), "requestLimit": MAX_REQUESTS,
                    "maxLineBytes": MAX_LINE, **session.capability}
        if params["runId"] != session.id:
            raise Denied("scope")
        if method == "run_case":
            session.choose(params["phrase"])
        elif method == "execute_action":
            session.execute(params["action"])
        elif method == "checkpoint":
            item = next((item for item in session.available() if item["type"] == "test.checkpoint"), None)
            if not item:
                raise Denied("not_available")
            session.execute(item)
        elif method == "capture":
            # 每步结束就已截图。只返回最后一张，失败时也不再接触原场景。
            shots = [path for path in session.summary()["evidence"] if path.endswith(".png")]
            if not shots:
                raise Denied("no_capture")
            return {"runId": session.id, "status": session.status, "image": shots[-1]}
        elif method == "minimize":
            session.minimize()
        elif method == "report":
            session.report()
        return {**session.summary(), "choices": session.available()}

    def answer(self, line: bytes) -> dict:
        self.requests += 1
        key = method = None
        try:
            if self.requests > MAX_REQUESTS:
                raise Denied("request_limit")
            request = parse(line)
            key = request["id"]
            if key in self.used:
                raise Denied("duplicate_id")
            self.used.add(key)
            method = request["method"]
            response = {"id": key, "ok": True, "result": self._invoke(method, request["params"])}
        except Denied as error:
            response = {"id": key, "ok": False, "error": str(error)}
        except Exception as error:
            # 模型输出、页面和驱动异常均不可信，不回显，也不让下一次请求继续写原场景。
            self.session.close()
            response = {"id": key, "ok": False, "error": "unavailable" if isinstance(error, Blocked) else "runner_error"}
        self.denied |= not response["ok"]
        name = method if isinstance(method, str) and method in FIELDS else None
        self.session.journal.write("requests.jsonl", method=name, ok=response["ok"], error=response.get("error"))
        return response


def _lines(inbox: queue.Queue) -> None:
    # 无缓冲、逐块限长，防止超长输入和拆包绕过限制。主线程定时收回闲置进程。
    rest = b""
    while True:
        block = os.read(0, MAX_LINE + 1)
        if not block:
            if rest:
                inbox.put(rest)
            inbox.put(None)
            return
        *lines, rest = (rest + block).split(b"\n")
        for item in lines:
            inbox.put(item)
            if len(item) > MAX_LINE:
                return
        if len(rest) > MAX_LINE:
            inbox.put(rest)
            return


def serve(connection: Connection) -> None:
    inbox: queue.Queue = queue.Queue(1)
    threading.Thread(target=_lines, args=(inbox,), daemon=True).start()
    for _ in range(MAX_REQUESTS):
        try:
            item = inbox.get(timeout=max(0, connection.session.deadline - time.monotonic()))
        except queue.Empty:
            print('{"id":null,"ok":false,"error":"budget"}', flush=True)
            connection.denied = True
            return
        if item is None:
            return
        print(json.dumps(connection.answer(item), ensure_ascii=False), flush=True)
        if len(item) > MAX_LINE:
            return


class Deadline(BaseException):
    """由独立命令进程接收，越过动作层的超时重试，交给 finally 回收本次引擎。"""


def _stop(*_) -> None:
    raise Deadline


def main(args: list[str]) -> int:
    if not args or args[0] not in ("browser", "api") or len(args) > 2:
        print('{"id":null,"ok":false,"error":"usage"}')
        return 2
    try:
        root = Path(os.environ.get("MINDNOVA_RECORD_DIR") or default_root())
        os.environ["MINDNOVA_RECORD_DIR"] = str(root)
        session = Session(root, args[0])
        connection = Connection(session)
        timed = hasattr(signal, "setitimer")
        if timed:
            previous = signal.signal(signal.SIGALRM, _stop)
        try:
            if timed:
                signal.setitimer(signal.ITIMER_REAL, max(.01, session.deadline - time.monotonic()))
            if len(args) == 2:
                raw = {"id": "run", "method": "run_case", "params": {"runId": session.id, "phrase": args[1]}}
                print(json.dumps(connection.answer(json.dumps(raw).encode()), ensure_ascii=False), flush=True)
            else:
                serve(connection)
        finally:
            if timed:
                signal.setitimer(signal.ITIMER_REAL, 0)
                signal.signal(signal.SIGALRM, previous)
            session.close()
        if session.status == "failed":
            return 1
        return 0 if session.status == "passed" and not connection.denied else 2
    except KeyboardInterrupt:
        return 4
    except Deadline:
        print('{"id":null,"ok":false,"error":"budget"}')
        return 2
    except Blocked:
        print('{"id":null,"ok":false,"error":"unavailable"}')
        return 2
    except Exception:
        print('{"id":null,"ok":false,"error":"runner_error"}')
        return 3


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
