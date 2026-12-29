"""只读当前可见事件。热缓存只存递增事件编号对应的分组指纹，使用时再次核对来源。"""
from collections import OrderedDict, defaultdict
from dataclasses import replace
import json
from weakref import WeakKeyDictionary

from sqlalchemy import func, or_, select

from domain.evidence import content_revision
from domain.insights import KINDS, TurnHint, assess, measured
from domain.practice_evidence import canonical, group
from domain.study import StudyFact
from infra.db import DBMessage, DBStep
from infra.repositories.base import SQLiteRepository
from infra.repositories.practice import PracticeRepository
from infra.repositories.study import _scope, _unpack
from infra.schema import DBStudy as Row

# 按数据库分开，连接池回收时一起释放。历史正文不进入缓存。
_GROUPS = WeakKeyDictionary()
_MAX_EVENTS = 144
_TOPICS = 6


def _valid(fact: StudyFact) -> bool:
    e = fact.evidence
    if fact.kind == "figure.experiment":
        return measured(e)
    if not all(isinstance(e.get(k), str) and e[k] for k in ("questionId", "concept", "prompt")):
        return False
    if fact.kind != "practice.answered":
        return True
    options = e.get("options")
    return (isinstance(options, list) and 2 <= len(options) <= 12
            and all(isinstance(value, str) for value in options)
            and all(type(e.get(k)) is int and 0 <= e[k] < len(options) for k in ("choice", "correct"))
            and isinstance(e.get("assistance"), str))


class InsightRead(SQLiteRepository):
    async def _facts(self, region: str, node: str, seqs) -> dict[int, StudyFact]:
        if not seqs:
            return {}
        rows = await self.db.execute(_scope(region).where(Row.node_id == node, Row.seq.in_(list(seqs)),
                                                         Row.actor == "user", Row.kind.in_(KINDS)))
        return {row.seq: item for row, at in rows if (item := _unpack(row, at)) and _valid(item)}

    async def _earlier(self, region: str, node: str, first: StudyFact, before: int, used: int):
        """当前概念可能被大量无关活动隔开。仅向同一出处、同一版本回查，不扩大其他主题的取材。"""
        topic = first.evidence["concept"]
        # 旧库没有独立的概念列。先限定候选范围，再只取匹配的少量编号。
        scope = (_scope(region).where(Row.node_id == node, Row.message_id == first.message_id,
                                      Row.source_revision == first.source_revision, Row.seq < before,
                                      Row.actor == "user", Row.schema_version == 1, Row.kind.in_(KINDS))
                 .with_only_columns(Row.seq, Row.kind, Row.evidence, maintain_column_froms=True)
                 .order_by(Row.seq.desc()).limit(1024).subquery())
        text = json.dumps(topic, ensure_ascii=False)
        query = (select(scope.c.seq).where(or_(scope.c.kind == "figure.experiment",
                       func.instr(scope.c.evidence, text) > 0)).order_by(scope.c.seq.desc()).limit(32))
        rows = await self._facts(region, node, list(await self.db.scalars(query)))
        current = group(first)
        result, count = {}, 0
        for seq in sorted(rows, reverse=True):
            fact = rows[seq]
            if fact.kind == "figure.experiment":
                if count >= 8:
                    continue
                count += 1
            elif group(fact) == current and used < 16:
                used += 1
            else:
                continue
            result[seq] = fact
        return result

    async def _index(self, region: str, node: str, through: int):
        query = (_scope(region).where(Row.node_id == node, Row.actor == "user", Row.kind.in_(KINDS),
                                      Row.seq <= through)
                 .with_only_columns(Row.seq, Row.source_revision, Row.adoption, Row.operation_id, Row.kind,
                                    maintain_column_froms=True).order_by(Row.seq.desc()).limit(_MAX_EVENTS))
        batch = list(await self.db.execute(query))
        index = _GROUPS.setdefault(self.db.get_bind(), OrderedDict())
        keys = {r.seq: (region, node, r.seq, r.source_revision, r.adoption, r.operation_id) for r in batch}
        incoming = await self._facts(region, node, [seq for seq, key in keys.items() if key not in index])
        wanted, experiments = {}, []
        for r in batch:
            key = keys[r.seq]
            if r.seq in incoming:
                index[key] = group(incoming[r.seq])
            if r.kind == "figure.experiment":
                if len(experiments) < 8:
                    experiments.append(r.seq)
            elif scope := index.get(key):
                if scope in wanted or len(wanted) < _TOPICS:
                    bag = wanted.setdefault(scope, [])
                    if len(bag) < 16:
                        bag.append(r.seq)
        while len(index) > 2048:
            index.popitem(last=False)
        targets = {seq for bag in wanted.values() for seq in bag} | set(experiments) if wanted else set()
        facts = {seq: f for seq, f in incoming.items() if seq in targets}
        facts.update(await self._facts(region, node, targets - facts.keys()))
        if wanted and len(batch) == _MAX_EVENTS and (first := facts.get(batch[0].seq)):
            primary = wanted.get(group(first))
            if primary and len(primary) < 16 and first.kind == "practice.answered":
                facts.update(await self._earlier(region, node, first, batch[-1].seq, len(primary)))
        return facts, (batch[0].seq if batch else 0)

    async def turns(self, region: str, node: str, through: int, adoption: int):
        rows = await self.db.execute(select(DBStep.seq, DBStep.data).where(
            DBStep.node_id == node, DBStep.region_id == region, DBStep.kind == "ask", DBStep.seq > adoption,
            DBStep.seq <= through, DBStep.inferred.is_(False)).order_by(DBStep.seq.desc()).limit(4))
        pairs = []
        for seq, body in rows:
            try:
                data = json.loads(body)
                if (isinstance(data, dict) and data.get("status") == "completed"
                        and all(isinstance(data.get(k), str) for k in ("question", "answer"))):
                    pairs.append((seq, data["question"], data["answer"]))
            except (ValueError, TypeError, RecursionError):
                continue
        if not pairs:
            return []
        ids = {k for _, a, b in pairs for k in (a, b)}
        messages = {key: (role, text) for key, role, text in await self.db.execute(
            select(DBMessage.id, DBMessage.role, func.substr(DBMessage.content, 1, 420)).where(
                DBMessage.node_id == node, DBMessage.id.in_(ids), DBMessage.status == "completed"))}
        return [TurnHint(seq, messages[q][1], a, messages[a][1]) for seq, q, a in reversed(pairs)
                if messages.get(q, ("",))[0] == "user" and messages.get(a, ("",))[0] == "assistant"]

    async def read(self, region: str, node: str, adoption: int, through: int):
        facts, latest = await self._index(region, node, through)
        if not facts:
            return [], {}
        revisions = {key: content_revision(text) for key, text in await self.db.execute(
            select(DBMessage.id, DBMessage.content).where(DBMessage.node_id == node,
                DBMessage.id.in_({f.message_id for f in facts.values()}), DBMessage.status == "completed",
                DBMessage.role == "assistant"))}
        turns = await self.turns(region, node, through, adoption)
        groups, experiments = defaultdict(list), []
        live = {}
        for seq in sorted(facts):
            fact = facts[seq]
            if revisions.get(fact.message_id) != fact.source_revision:
                continue
            live[seq] = fact
            if fact.kind == "figure.experiment":
                experiments.append(fact)
            else:
                groups[group(fact)].append(fact)
        assessments = []
        for attempts in groups.values():
            try:
                if item := assess(attempts, experiments, turns if attempts[-1].seq == latest else []):
                    # 最新资料无法读懂或已被修订时，不能把上一项旧建议当成此刻的新问题。
                    assessments.append(item if item.latest == latest else replace(item, title="", prompt=""))
            except (ValueError, TypeError, IndexError, KeyError, AttributeError):
                continue
        return sorted(assessments, key=lambda a: -a.latest), live

    async def queued(self, node: str, item) -> bool:
        """仅看同一套题接下来是否已有直接复验，不将未做的题目或答案送到客户端。"""
        try:
            practice = await PracticeRepository(self.db).get(node, item.support[-1].subject_id)
            if practice and practice.cursor < len(practice.order):
                next_item = practice.items[practice.order[practice.cursor]]
                return canonical(next_item["topic"]) == canonical(item.support[-1].evidence["concept"])
        except (ValueError, IndexError, KeyError, TypeError):
            return True
        return False
