"""MTL 0.1。只接收声明式的外部研究资料，链接是证据关系，不触发业务动作。"""
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
import re

MAX_FILE = 512 * 1024
MAX_REQUEST = 768 * 1024
MAX_BATCHES = 64
MAX_ITEMS = 512
MAX_STREAM = 4096
MAX_TOTAL = 4 * 1024 * 1024
ROLES = {"user", "assistant", "author", "reviewer"}
KINDS = {
    "direction", "idea", "proposal", "question", "hypothesis", "decision", "observation",
    "correction", "evidence", "counterexample", "implementation", "verification", "rejection", "open",
}
RELATIONS = {
    "extends", "relates", "responds", "refines", "questions", "corrects", "adopts", "applies",
    "replaces", "rejects", "supports", "contradicts", "verifies", "reopens", "depends",
}
TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}")
TIMESTAMP = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)")


class Invalid(ValueError):
    def __init__(self, path: str, reason: str, code: str = "invalid"):
        super().__init__(f"{path} · {reason}")
        self.code = code


def insist(condition, path: str, reason: str, code: str = "invalid"):
    if not condition:
        raise Invalid(path, reason, code)


def canonical(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def digest(value) -> str:
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def _pairs(pairs):
    table = {}
    for key, value in pairs:
        insist(key not in table, "JSON", "同一字段重复出现")
        table[key] = value
    return table


def _bounded(value, level: int = 0):
    insist(level <= 14, "JSON", "嵌套层数过多")
    if isinstance(value, dict):
        for key, item in value.items():
            insist(len(key) <= 128, "JSON", "字段名过长")
            _bounded(item, level + 1)
    elif isinstance(value, list):
        for item in value:
            _bounded(item, level + 1)
    elif isinstance(value, str):
        value.encode()
    elif type(value) not in (bool, int, type(None)):
        raise Invalid("JSON", "数值须为整数")


def decode(raw: bytes) -> dict:
    return decode_object(raw, MAX_REQUEST, "超过 768 KiB")


def decode_object(raw: bytes, limit: int, oversize: str) -> dict:
    """请求和研究区域投影沿用相同的 JSON 结构限制，各入口单独限定字节数。"""
    insist(len(raw) <= limit, "请求", oversize)
    try:
        data = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_pairs)
        _bounded(data)
        insist(isinstance(data, dict), "请求", "需要对象")
        return data
    except Invalid:
        raise
    except (ValueError, RecursionError, OverflowError, UnicodeError):
        raise Invalid("请求", "无法解析为完整的 UTF-8 JSON")


def fields(obj, required: str, path: str = "请求", optional: str = ""):
    insist(isinstance(obj, dict), path, "需要对象")
    needed = set(required.split())
    insist(needed <= obj.keys(), path, "缺少字段 " + "、".join(sorted(needed - obj.keys())))
    insist(obj.keys() <= needed | set(optional.split()), path, "含未支持的字段")
    return obj


def word(s, path: str, limit: int = 96):
    insist(isinstance(s, str) and s.strip() and len(s) <= limit, path, f"需要 1–{limit} 字的文本")
    insist(all(c >= " " or c in "\n\r\t" for c in s), path, "包含控制字符")
    return s


def key(s, path: str):
    insist(isinstance(s, str) and TOKEN.fullmatch(s)
            and s not in ("__proto__", "constructor", "prototype"), path, "标识格式无效")
    return s


def integer(value, path, low=0, high=2**31-1):
    insist(type(value) is int and low <= value <= high, path, f"需要 {low}–{high} 的整数")
    return value


def header(document) -> dict:
    fields(document, "format version streamId title sourceType mode visibility language topics batches", "文档")
    insist(len(canonical(document).encode()) <= MAX_FILE, "文件", "单次最多 512 KiB")
    for name, value in (("format", "mindnova-mtl"), ("version", "0.1"), ("sourceType", "external-dialogue"),
                        ("visibility", "private")):
        insist(document[name] == value, name, "不支持该值")
    insist(document["mode"] in ("retrospective", "incremental"), "mode", "未知来源整理方式")
    key(document["streamId"], "streamId")
    word(document["title"], "title", 120)
    key(document["language"], "language")
    topics = document["topics"]
    insist(isinstance(topics, dict) and 1 <= len(topics) <= 64, "topics", "需要 1–64 个主题")
    for tid, title in topics.items():
        key(tid, "topics")
        word(title, "topics", 96)
    batches = document["batches"]
    insist(isinstance(batches, list) and 1 <= len(batches) <= MAX_BATCHES, "batches", "需要 1–64 个批次")
    return {k: v for k, v in document.items() if k not in ("topics", "batches")}


def _source(source, path, last):
    fields(source, "turn turnStartedAt role excerpt", path)
    turn = integer(source["turn"], path + ".turn", 1)
    word(source["excerpt"], path + ".excerpt", 1000)
    insist(key(source["role"], path + ".role") in ROLES, path + ".role", "作者身份无效")
    raw = word(source["turnStartedAt"], path + ".turnStartedAt", 36)
    try:
        time = datetime.fromisoformat(raw)
    except ValueError:
        raise Invalid(path + ".turnStartedAt", "时间格式有误")
    insist(TIMESTAMP.fullmatch(raw), path + ".turnStartedAt", "请使用 UTC 时间")
    if last:
        previous, then = last
        insist(turn >= previous and time >= then and (turn != previous or time == then),
                path, "来源轮次或时间与前序不符", "conflict")
    return turn, time


@dataclass(frozen=True)
class Plan:
    meta: dict
    new: list[dict]
    changes: list[dict]
    added: int
    skipped: int
    links: int


def plan(document: dict, previous: dict | None) -> Plan:
    meta = header(document)
    before = previous or {"batches": [], "topics": {}}
    if previous:
        for name, val in meta.items():
            if name != "mode":
                insist(before.get(name) == val, name, "与已绑定的来源流不一致", "conflict")
    for name, title in document["topics"].items():
        insist(before["topics"].get(name, title) == title, "topics", "同一标识的主题名称不同", "conflict")
    topics = {**before["topics"], **document["topics"]}
    insist(len(topics) <= 64, "topics", "超过主题上限")
    batches = {b["batchId"]: b for b in before["batches"]}
    existing = {c["id"]: c for b in batches.values() for c in b["changes"]}
    last = None
    if existing:
        tail = list(existing.values())[-1]["source"]
        last = (tail["turn"], datetime.fromisoformat(tail["turnStartedAt"]))
    head = next(reversed(batches), None)
    new, changes, seen = [], [], set()
    added = skipped = count = links = 0
    for i, batch in enumerate(document["batches"]):
        p = f"batches[{i}]"
        fields(batch, "batchId previous title changes", p)
        bid = key(batch["batchId"], p + ".batchId")
        insist(bid not in seen, p, "同一批次重复出现", "conflict")
        seen.add(bid)
        if i:
            insist(batch["previous"] == document["batches"][i-1]["batchId"], p, "批次不连续", "conflict")
        word(batch["title"], p + ".title", 160)
        records = batch["changes"]
        insist(isinstance(records, list) and len(records) <= 64, p, "一批最多 64 项")
        count += len(records)
        insist(count <= MAX_ITEMS, p, "单次最多 512 项")
        if bid in batches:
            insist(canonical(batches[bid]) == canonical(batch), p, "同一批次有不同内容", "conflict")
            skipped += len(records)
            changes.append({"batchId": bid, "added": 0, "skipped": len(records)})
            continue
        insist(batch["previous"] == head, p + ".previous", "需要衔接最新批次", "conflict")
        for j, row in enumerate(records):
            pos = f"{p}.changes[{j}]"
            fields(row, "id topic kind title summary source links", pos)
            uid = key(row["id"], pos + ".id")
            insist(uid not in existing, pos, "已有这一条，修订应使用新标识指向原条目", "conflict")
            insist(key(row["topic"], pos + ".topic") in topics, pos, "未知主题")
            kind = key(row["kind"], pos + ".kind")
            insist(kind in KINDS, pos, "未知条目类型")
            word(row["title"], pos + ".title", 160)
            word(row["summary"], pos + ".summary", 2400)
            last = _source(row["source"], pos + ".source", last)
            if kind in ("decision", "rejection"):
                insist(row["source"]["role"] == "user", pos, "决定需要用户来源")
            edges = row["links"]
            insist(isinstance(edges, list) and len(edges) <= 32, pos, "一项最多 32 个关联")
            used = set()
            for k, edge in enumerate(edges):
                ref = f"{pos}.links[{k}]"
                fields(edge, "rel to", ref)
                rel, target = key(edge["rel"], ref), key(edge["to"], ref)
                insist(rel in RELATIONS, ref, "未知关联类型")
                insist(target in existing, ref, "关联目标不可见或尚未出现", "conflict")
                insist((rel, target) not in used, ref, "关联重复")
                if rel in ("adopts", "rejects"):
                    insist(row["source"]["role"] == "user", ref, "采纳或否决需要用户来源")
                used.add((rel, target))
            links += len(edges)
            existing[uid] = row
        if records:
            new.append(batch)
            head = bid
        added += len(records)
        changes.append({"batchId": bid, "added": len(records), "skipped": 0})
    insist(len(existing) <= MAX_STREAM and len(batches) + len(new) <= 512 and
            len(canonical([*batches.values(), *new]).encode()) <= MAX_TOTAL, "研究范围", "请分成独立研究")
    return Plan(meta, new, changes, added, skipped, links)
