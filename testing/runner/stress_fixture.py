"""合成历史只负责搭台。请求、回放、写入、故障恢复都在实际应用上验证。"""

import json
import random
import sqlite3
import uuid
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta

from testing.runner.sandbox import OWNER, Sandbox

SHAPE = {"small": (20, 3), "medium": (200, 10), "large": (1000, 50)}


@dataclass(frozen=True)
class Node:
    parent: int | None
    depth: int
    rounds: int


@dataclass(frozen=True)
class Region:
    id: str
    nodes: list[str]
    first_answer: str
    steps: int


def sample(size: str, seed: int) -> list[Node]:
    """先长出指定深度，再从未到达层数上限的节点中选择父节点。"""
    rng = random.Random(seed)
    count, depth = SHAPE[size]
    nodes: list[Node] = []
    available: list[int] = []
    if size == "large":
        # 根节点长对话，其他节点均分剩下的轮数，连同节点创建正好 10000 步。
        base, extra = divmod(10000 - count - 80, count - 1)
        rounds = [80] + [base + (index < extra) for index in range(count - 1)]
    else:
        rounds = [4 if size == "medium" else rng.randint(2, 4) for _ in range(count)]
    for index in range(count):
        parent = None if not index else index - 1 if index <= depth else rng.choice(available)
        level = nodes[parent].depth + 1 if parent is not None else 0
        nodes.append(Node(parent, level, rounds[index]))
        if level < depth:
            available.append(index)
    return nodes


def identifier(seed: int, *parts: object) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, ":".join(map(str, ("mindnova-stress", seed, *parts)))))


def _fill(db: sqlite3.Connection, size: str, seed: int, specs: list[Node]) -> Region:
    # 历史切换门槛用根节点一轮问答和 200 个空分支，另建区域，不混入 200 个有内容的节点。
    baseline = size == "baseline"
    region = identifier(seed, size, "region")
    ids = [identifier(seed, size, n) for n in range(len(specs))]
    name = "两百个节点" if baseline else f"学习曲线 · {len(specs)} 个主题"
    start = datetime(2025, 1, 1 if baseline else 2)
    steps = sum(1 + spec.rounds for spec in specs)

    def at(tick: int) -> str:
        return (start + timedelta(milliseconds=tick)).isoformat(" ", timespec="microseconds")

    db.execute("INSERT INTO regions(id, name, root_node_id, created_at, last_active_at) VALUES (?,?,?,?,?)",
               (region, name, ids[0], at(0), at(steps)))
    tick = 0
    anchors: list[str] = []
    for index, (node, spec) in enumerate(zip(ids, specs)):
        parent = ids[spec.parent] if spec.parent is not None else None
        anchor = anchors[spec.parent] if spec.parent is not None else None
        title = name if not index else f"节点 {index - 1}" if baseline else f"学习率实验 {index}"
        db.execute(
            "INSERT INTO nodes(id, region_id, parent_id, fork_message_id, legacy_unanchored, virtual, title, depth, created_at, last_active_at)"
            " VALUES (?,?,?,?,0,0,?,?,?,?)", (node, region, parent, anchor, title, spec.depth, at(tick), at(tick + spec.rounds)),
        )
        if parent:
            db.execute("INSERT INTO links(source_id, target_id, region_id, kind, through) VALUES (?,?,?,'branch',?)",
                       (parent, node, region, anchor))
        data = {"title": title, "parent": parent, "fork": anchor} if parent else {"title": title, "name": name}
        sql = "INSERT INTO region_steps(region_id, kind, node_id, data, inferred, created_at) VALUES (?,?,?,?,0,?)"
        db.execute(sql, (region, "branch" if parent else "start", node, json.dumps(data, ensure_ascii=False), at(tick)))
        tick += 1
        for turn in range(spec.rounds):
            question, answer, request = [identifier(seed, size, index, turn, part) for part in ("user", "assistant", "request")]
            if not turn:
                anchors.append(answer)
            ask = "根问题" if baseline else f"第 {index} 组第 {turn + 1} 轮，调整学习率后损失曲线为何震荡？"
            reply = f"第 {index} 组，比较不同步长的影响。"
            if size == "large" and not index and turn:
                reply += "这一轮保持批量大小不变，记录训练集和验证集误差的差异。📈" * 48
            db.executemany(
                "INSERT INTO messages(id, node_id, seq, role, content, status, request_id, created_at) VALUES (?,?,?,?,?,'completed',?,?)",
                [(question, node, 2 * turn + 1, "user", ask, request, at(tick)),
                 (answer, node, 2 * turn + 2, "assistant", reply, request, at(tick))],
            )
            data = {"question": question, "answer": answer, "status": "completed"}
            db.execute(sql, (region, "ask", node, json.dumps(data), at(tick)))
            tick += 1
    return Region(region, ids, anchors[0], steps)


def prepare(box: Sandbox, size: str, seed: int) -> tuple[Region, Region | None]:
    """仅能填充由本次引擎初始化过的空沙箱，整批一次提交。"""
    if box.path(OWNER).read_text(encoding="utf-8") != box.owner:
        raise ValueError("沙箱不属于本次运行")
    specs = sample(size, seed)
    with closing(sqlite3.connect(f"{box.database.as_uri()}?mode=rw", uri=True)) as db, db:
        if any(db.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() for table in ("regions", "nodes", "messages", "region_steps")):
            raise ValueError("合成数据只能写入全新沙箱")
        baseline = None
        if size == "medium":
            baseline = _fill(db, "baseline", seed, [Node(None, 0, 1)] + [Node(0, 1, 0)] * 200)
        return _fill(db, size, seed, specs), baseline
