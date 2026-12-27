"""压力档案实际动作。合成输入后只经产品接口改动，原始 SQLite 只读核对。"""

import hashlib
import json
import sqlite3
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

from testing.drivers.http_driver import Api, Refused
from testing.runner.actions_tools import backup
from testing.runner.run import Run
from testing.runner.sandbox import ROOT
from testing.runner.stress_fixture import Region, identifier


def elapsed(started: float) -> float:
    return round((time.monotonic() - started) * 1000, 3)


def require(ok: bool, reason: str) -> None:
    if not ok:
        raise ValueError(reason)


def _read(path: Path):
    return closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True))


def _digest(path: Path) -> str:
    result = hashlib.sha256()
    with _read(path) as db:
        require(db.execute("PRAGMA quick_check").fetchall() == [("ok",)], "数据库完整性检查失败")
        for table in ("regions", "nodes", "links", "messages", "node_summaries", "node_layouts", "region_steps", "generations"):
            result.update(table.encode())
            for row in db.execute(f"SELECT * FROM {table} ORDER BY rowid"):
                result.update(repr(row).encode())
    return result.hexdigest()


def graph(run: Run, region: Region, baseline: bool) -> dict[str, float]:
    started = time.monotonic()
    prefix = f"/regions/{region.id}"
    nodes = run.api.call("GET", prefix + "/nodes")
    ms = {"loadNodesMs": elapsed(started)}
    require(sorted(node["id"] for node in nodes) == sorted(region.nodes), "节点清单不符")
    started = time.monotonic()
    steps = run.api.call("GET", prefix + "/timeline")
    ms["timelineMs"] = elapsed(started)
    require(len(steps) == region.steps and not any(s.get("inferred") for s in steps), "演化步骤缺失或由读取时推测补齐")
    with run.box.path("logs", "frames.log").open("ab") as log:
        process = subprocess.run(
            ["node", "--max-old-space-size=512", "testing/drivers/stress_graph.mjs"], cwd=ROOT, env=run.box.environment(),
            input=json.dumps({"nodes": nodes, "steps": steps, "baseline": baseline}, ensure_ascii=False).encode(),
            stdout=subprocess.PIPE, stderr=log, timeout=75,
        )
    require(process.returncode == 0, f"排版或回放校验失败，退出码 {process.returncode}，详见 logs/frames.log")
    payload = json.loads(process.stdout)
    run.journal.keep("scene.json", payload["scene"])
    return {**ms, **payload["metrics"]}


def relation(run: Run, region: Region) -> dict[str, float]:
    started = time.monotonic()
    found = run.api.call("POST", f"/regions/{region.id}/relations/preview", {"focusId": region.nodes[-1], "limit": 5})
    ms = elapsed(started)
    require(found["coverage"]["eligible"] == len(region.nodes), "寻找联系漏掉了有内容的节点")
    require(0 < len(found["items"]) <= 5, "没有取回同主题联系，或超过条数限制")
    for item in found["items"]:
        require(item["fromId"] == region.nodes[-1] and item["toId"] in region.nodes[:-1], "候选联系越界")
    return {"relationPreviewMs": ms}


def chat(run: Run, node: str, request: str, question: str, interrupted: bool = False) -> dict[str, float]:
    events: list[str] = []
    times: dict[str, float] = {}
    started = time.monotonic()
    for kind, _ in run.api.events(f"/nodes/{node}/messages?stream=v2", {"content": question, "requestId": request}):
        events.append(kind)
        if kind == "delta":
            times.setdefault("firstDeltaMs", elapsed(started))
        if kind in ("error", "done"):
            times["endMs"] = elapsed(started)
    require(bool(events) and events[-1] == ("error" if interrupted else "done"), f"流式终态不符：{events[-3:]}")
    saved = run.api.settled(node, request)
    times["saveMs"] = elapsed(started)
    expected = "interrupted" if interrupted else "completed"
    require("firstDeltaMs" in times and saved["userId"] and saved["status"] == expected, f"落库状态错误：{saved}")
    with _read(run.box.database) as db:
        require(not db.execute("SELECT 1 FROM generations WHERE node_id=?", (node,)).fetchone(), "回答结束仍占用生成锁")
    return times


def retry(run: Run, node: str, seed: int) -> dict[str, float]:
    started = time.monotonic()
    request = identifier(seed, "retry")
    question = "用同一请求恢复上次中断"
    run.engine.control("POST", "fault", {"point": "model.chunk", "action": "error", "task": "chat", "after": 2})
    chat(run, node, request, question, interrupted=True)
    chat(run, node, request, question)
    calls = len(run.engine.control("GET", "seen")["calls"])
    repeated = run.api.ask(node, question, request).finish(12)
    require(repeated["status"] == "completed", "重复请求没有取回完成的回答")
    require(len(run.engine.control("GET", "seen")["calls"]) == calls, "重复请求又调用了模型")
    with _read(run.box.database) as db:
        messages = db.execute("SELECT role, status FROM messages WHERE node_id=? AND request_id=? ORDER BY seq", (node, request)).fetchall()
        require(messages == [("user", "completed"), ("assistant", "completed")], "重试重复写入或丢失消息")
    return {"retryRecoveryMs": elapsed(started)}


def rollback(run: Run, region: Region, seed: int) -> dict[str, float]:
    child = identifier(seed, "rollback-branch")
    path = f"/nodes/{region.nodes[0]}/children"
    body = {"id": child, "title": "写入中断后再试", "forkMessageId": region.first_answer}
    before = _digest(run.box.database)
    started = time.monotonic()
    run.engine.control("POST", "fault", {"point": "db.history", "action": "error", "task": "branch"})
    try:
        # 未处理的存储异常响应后，ASGI 服务器会关闭该连接。恢复时重新连接。
        with closing(Api(run.engine.base, run.journal)) as interrupted:
            interrupted.call("POST", path, body)
    except Refused as error:
        if error.status != 500:
            raise
    else:
        raise ValueError("写入历史时注入的故障没有生效")
    require(_digest(run.box.database) == before, "失败分支留下部分写入")
    saved = run.api.call("POST", path, body)
    require(saved["id"] == child and saved["forkMessageId"] == region.first_answer, "重做分支时丢失原锚点")
    run.api.call("DELETE", f"/nodes/{child}")
    require(not run.engine.control("GET", "faults")["left"], "故障注入没有命中")
    return {"rollbackRecoveryMs": elapsed(started)}


def capsules(run: Run, seed: int) -> list[str]:
    ids = []
    for index in range(21):
        item = run.api.call("POST", "/capsules", {"id": identifier(seed, "capsule", index), "title": f"并发灵感 {index}"})
        ids.append(item["id"])
        if len(ids) in (19, 20, 21):
            queue = run.api.call("GET", "/capsules")
            require([item["id"] for item in queue] == ids[::-1][:20], "胶囊队列在 20 条边界丢失或误删")
    return ids[1:]


def concurrent(run: Run, ids: list[str], seed: int, count: int) -> dict[str, float]:
    # 所有任务在同一个屏障后放行，实际的到达和完成次序另存，不能假定线程调度确定。
    barrier = threading.Barrier(count, timeout=10)

    def one(index: int) -> float:
        node = ids[index]
        request = identifier(seed, count, index)
        barrier.wait()
        run.journal.write("dispatch.jsonl", width=count, slot=index, node=node, request=request, state="started")
        times = chat(run, node, request, f"同一时刻的 {count} 条问题，第 {index} 条。")
        run.journal.write("dispatch.jsonl", width=count, slot=index, state="done", **times)
        return times["saveMs"]

    # 仅让线程同时开始，不能证明引擎里也有同样多的在途请求。到模型入口再等齐一次。
    gate = f"stress-{count}"
    before = len(run.engine.control("GET", "seen")["calls"])
    run.engine.control("POST", "fault", {"point": "model.start", "task": "chat", "name": gate, "action": "hold", "times": count})
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=count) as pool:
        futures = [pool.submit(one, index) for index in range(count)]
        try:
            while True:
                calls = run.engine.control("GET", f"seen?since={before}")["calls"]
                active = sum(call["task"] == "chat" and call["status"] == "running" for call in calls)
                if active == count:
                    break
                for task in futures:
                    if task.done():
                        task.result()
                        raise ValueError("模型屏障放行前已经收到回答")
                require(time.monotonic() - started < 10, f"{count} 个请求只有 {active} 个进入模型")
                time.sleep(.01)
            run.journal.write("dispatch.jsonl", width=count, active=active, state="release")
        finally:
            run.engine.control("POST", "open", {"name": gate})
        times = [task.result() for task in futures]
    return {f"barrier{count}Ms": elapsed(started), f"slowest{count}Ms": max(times), f"simultaneous{count}": active}


def restore(run: Run, region: Region, seed: int) -> dict[str, float]:
    file = run.box.path("snapshots", "stress.db")
    before = _digest(run.box.database)
    started = time.monotonic()
    backup(run, "--to", str(file))
    save_ms = elapsed(started)
    require(_digest(file) == before, "备份与写入快照不同")
    run.api.call("POST", f"/regions/{region.id}/roots", {"title": "快照之后", "id": identifier(seed, "after")})
    require(_digest(run.box.database) != before, "快照后没有发生预期改动")
    started = time.monotonic()
    run.engine.stop()
    backup(run, "--restore", str(file))
    run.engine.start()
    require(_digest(run.box.database) == before, "恢复后区域、对话、锁或历史出现差异")
    current = run.api.call("GET", f"/regions/{region.id}/nodes")
    require(sorted(row["id"] for row in current) == sorted(region.nodes), "恢复重启后接口读出的节点集合不符")
    return {"backupMs": save_ms, "restoreMs": elapsed(started)}
