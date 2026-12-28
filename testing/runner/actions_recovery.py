"""收纳回撤、旧库升级及融合中断。只操作本次专用引擎和它创建的合成测试库。"""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx

from testing.drivers.http_driver import Refused
from testing.oracles.compare import NONEMPTY, differences
from testing.oracles.observe import read
from testing.runner.actions import new
from testing.runner.actions_tools import backup
from testing.runner.registry import Step, action
from testing.runner.run import Run
from testing.runner.sandbox import ROOT


@action("capsule.return")
class ReturnCapsule:
    def api(run: Run, step: Step):
        region = run.b.of(run.world.nodes[step.target]["region"])
        rows = run.api.call("GET", f"/regions/{region}/nodes")
        actual = next(row for row in rows if row["id"] == step.real)
        history = [row for row in run.tables["region_steps"] if row["kind"] == "capsule" and row["node_id"] == step.real]
        version = max((row["seq"] for row in history), default=0)
        if actual.get("adoptionVersion") != version:
            raise ValueError("收纳凭证与实际步骤号不符")
        body = {"requestId": new(), "expectedVersion": version + step.data.get("offset", 0)}
        moved = run.api.call("POST", f"/nodes/{step.real}/return-to-capsules", body)
        if moved["id"] != step.real or moved["regionId"] != "capsules":
            raise ValueError("撤回丢失编号或归属")
        try:
            run.api.call("GET", f"/nodes/{step.real}/messages", regionId=region)
        except Refused as error:
            if error.status != 404:
                raise
        else:
            raise ValueError("旧区域还能读取已撤回的正文")
        return {"version": version}

    def settle(run: Run, step: Step, result: dict[str, Any]):
        version = max((row["seq"] for row in run.tables["region_steps"]
                       if row["kind"] == "capsule" and row["node_id"] == step.real), default=0)
        if not version or result["version"] != version:
            raise ValueError("撤回没有核对最新的收纳版本")
        run.world.withdraw(step.target, version)
        if run.focused == step.target:
            run.focus(step.target)


@action("test.concurrent", drivers=("runner",), pending=True)
class Concurrent:
    """首个请求停在指定段落时，向同一节点提交第二个请求，应立即拒绝。"""

    def api(run: Run, step: Step):
        if run.asking[1] != step.real:
            raise ValueError("并发尝试没有对应的首个请求")
        body = {"content": step.data["text"], "requestId": new()}
        run.api.call("POST", f"/nodes/{step.real}/messages?stream=v2", body)


def _schema(path: Path) -> list[tuple]:
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True)) as db:
        return db.execute("SELECT type,name,sql FROM sqlite_master ORDER BY type,name").fetchall()


def _legacy_sample(run: Run, step: Step) -> Path:
    """用 V1 原表构造旧格式，另保留样本已有的请求、小票和演化记录。旧库没有新版本触发器。"""
    source = run.box.path("snapshots", f"{step.id}-source.db")
    sample = run.box.path("snapshots", f"{step.id}-legacy.db")
    backup(run, "--to", str(source))
    with closing(sqlite3.connect(sample, uri=True)) as db, db:
        db.executescript((ROOT / "backend/scripts/v1_schema.sql").read_text(encoding="utf-8"))
        db.executescript("""
            ALTER TABLE messages ADD COLUMN request_id VARCHAR(64);
            ALTER TABLE messages ADD COLUMN context_trace TEXT;
            CREATE TABLE node_summaries (
                id VARCHAR PRIMARY KEY, node_id VARCHAR NOT NULL, content TEXT NOT NULL,
                message_count INTEGER NOT NULL, created_at DATETIME NOT NULL
            );
            CREATE TABLE region_steps (
                seq INTEGER PRIMARY KEY AUTOINCREMENT, region_id VARCHAR NOT NULL, kind VARCHAR(16) NOT NULL,
                node_id VARCHAR, data TEXT NOT NULL, inferred BOOLEAN NOT NULL, created_at DATETIME NOT NULL
            );
            CREATE INDEX ix_region_steps_region_id ON region_steps(region_id);
        """)
        # 仅从本次专用引擎的只读备份投影旧列，入口、深度、消息顺序、状态和摘要边界交给真实升级补齐。
        db.execute("ATTACH DATABASE ? AS original", (f"{source.as_uri()}?mode=ro",))
        for table in ("regions", "nodes", "messages", "region_steps", "edges", "knowledge_points", "llm_cache"):
            columns = ", ".join(row[1] for row in db.execute(f"PRAGMA main.table_info({table})"))
            db.execute(f"INSERT INTO main.{table} ({columns}) SELECT {columns} FROM original.{table}")
        db.execute("INSERT INTO node_summaries(id,node_id,content,message_count,created_at) VALUES(?,?,?,2,CURRENT_TIMESTAMP)",
                   (new(), step.real, "旧库合成摘要，保存第一轮对话。"))
    return sample


@action("storage.upgradeTwice", drivers=("runner",), page=False)
class UpgradeTwice:
    """保留旧对话和演化记录，退回缺少摘要截止序号等列的旧格式，再交给两次真实启动升级。"""

    def api(run: Run, step: Step):
        before = read(run.box.database)
        if len(before["nodes"]) != 1 or len(before["messages"]) != 2 or before["node_summaries"]:
            raise ValueError("旧库样本需要一个起点和一轮完整对话")
        if any(row["node_id"] != step.real or row["status"] != "completed" for row in before["messages"]):
            raise ValueError("旧库样本目标或轮次无效")
        triggers = [item for item in _schema(run.box.database) if item[0] == "trigger"]
        sample = _legacy_sample(run, step)
        [summary] = read(sample)["node_summaries"]
        run.engine.stop()
        backup(run, "--restore", str(sample))
        run.engine.start()
        first = read(run.box.database)
        schema = _schema(run.box.database)
        if set(first) != set(before) or first["node_summaries"] != [{**summary, "through_seq": 2}]:
            raise ValueError("没有补齐新表、保留摘要或恢复摘要截止序号")
        if [item for item in schema if item[0] == "trigger"] != triggers:
            raise ValueError("第一次升级没有完整恢复触发器")
        if any(first[table] != rows for table, rows in before.items() if table != "node_summaries"):
            raise ValueError("第一次升级改写了旧样本")
        run.engine.stop()
        run.engine.start()
        if _schema(run.box.database) != schema or read(run.box.database) != first:
            raise ValueError("第二次升级又改变了表结构或数据")
        run.journal.keep(f"recovery/{step.id}.json", {"throughSeq": 2, "tables": sorted(first), "starts": 2})


@action("storage.verifySnapshot", drivers=("runner",), page=False)
class VerifySnapshot:
    def api(run: Run, step: Step):
        name = step.data["name"]
        if name not in run.kept:
            raise ValueError("没有本次创建的快照")
        wanted = read(run.box.path("snapshots", f"{name}.db"))
        actual = read(run.box.database)
        if wrong := differences("backup.content", wanted, actual):
            raise ValueError(f"恢复后与备份不符，首处 {wrong[0].path}")
        run.journal.keep(f"recovery/{step.id}.json", {
            "summaryCount": len(actual["node_summaries"]), "rows": {name: len(rows) for name, rows in actual.items()},
        })


def _interrupt(run: Run, step: Step, path: str, body: dict[str, Any]) -> None:
    point = step.data["point"]
    if point not in ("model.chunk", "db.commit", "db.committed"):
        raise ValueError("不是可中断的融合阶段")
    process = run.engine.process
    if not process or process.poll() is not None:
        raise ValueError("本次专用引擎已经退出")
    control = run.engine.control
    control("POST", "fault", {"point": "model.chunk", "action": "hold", "name": step.id, "task": "merge"})
    with ThreadPoolExecutor(1) as pool:
        pending = pool.submit(run.api.client.post, path, json=body, timeout=20)
        try:
            if not control("GET", f"reached?name={step.id}&wait=10", timeout=15)["reached"]:
                raise TimeoutError("融合没有到达首段输出")
            seen = control("GET", f"seen?since={run.calls_seen}")
            run.journal.keep(f"model/{step.id}-before-crash.json", seen["calls"])
            run.calls_total += len(seen["calls"])
            if seen["blocked"] or [(call["task"], call["physical"]) for call in seen["calls"]] != [("merge", 0)]:
                raise ValueError("中断前应只有一次离线融合")
            if point == "model.chunk":
                process.kill()
            else:
                control("POST", "fault", {"point": point, "action": "crash"})
                control("POST", "open", {"name": step.id})
            try:
                pending.result(timeout=15)
            except httpx.HTTPError:
                pass
            else:
                raise ValueError("本应中断的请求收到了完整响应")
            if process.wait(timeout=5) == 0:
                raise ValueError("没有在预设边界中断引擎")
        finally:
            if process.poll() is None:
                run.engine.stop()
    run.engine.start()


@action("recovery.crashMerge", drivers=("api",), page=False)
class CrashMerge:
    """只重放原请求编号。已提交应读回同一结果，未确认结果应如实报告，两个分支都不能再调模型。"""

    def api(run: Run, step: Step):
        region, sources = step.data["region"], step.data["sources"]
        path = f"/regions/{region}/merges"
        draft = run.api.call("POST", f"{path}/preview", {"sourceIds": sources})
        selected = [next(option["id"] for option in draft["options"] if option["nodeId"] == node) for node in sources]
        body = {"id": new(), "nodeId": new(), "draftId": draft["draftId"], "selectedIds": selected}
        _interrupt(run, step, f"{path}/apply", body)
        state = run.api.call("GET", f"/operations/{body['id']}")["state"]
        wanted = "committed" if step.data["point"] == "db.committed" else "unknown"
        if wanted != state:
            raise ValueError(f"重启后操作状态应为 {wanted}，实际为 {state}")
        run.journal.keep(f"recovery/{step.id}.json", {"point": step.data["point"], "state": state})
        if state == "committed":
            made = run.api.call("POST", f"{path}/apply", body)
            if made["id"] != body["id"] or made["resultId"] != body["nodeId"]:
                raise ValueError("读回的融合编号被换掉了")
            return {"mergeId": made["id"], "nodeId": made["resultId"]}
        try:
            run.api.call("POST", f"{path}/apply", body)
        except Refused as error:
            if error.status == 409 and "outcome_unknown" in str(error):
                return {}
            raise
        raise ValueError("结果未知的请求被静默重新提交")

    def settle(run: Run, step: Step, result: dict[str, Any]):
        run.world.pay("merge", run.n(step.data["region"]), "committed" if result else "unknown")
        if result:
            node = run.n(result["nodeId"])
            run.world.merge(run.n(result["mergeId"]), node, NONEMPTY, [run.n(source) for source in step.data["sources"]])
            run.focus(node)
