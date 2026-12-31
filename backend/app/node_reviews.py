"""发问时提前判别，回答保存后核实归属并整理。推理期间不占用 SQLite 事务。"""
import asyncio
import logging
from dataclasses import dataclass, replace

from sqlalchemy.ext.asyncio import async_sessionmaker

from app.answer_reading import AnswerReading
from app.deps import get_operations
from app.light_tasks import once
from app.node_inspiration import Sparks, eligible as allow_inspiration
from domain.context_policy import STRATEGY, pairs
from domain.evidence import content_revision
from domain.local_intent import ReviewInterrupted
from domain.node_basis import recipient, scope_of, stamp
from domain.node_drift import Drift
from domain.operation import fingerprint_of
from infra.repositories import MessageRepository, NodeRepository
from app.drift import eligible
from infra.repositories.node_basis import BasisRepository
from infra.repositories.study import StudyRepository
from infra.sqlite_session import SQLiteSession
from services.basis_prompt import ReviewPrompt
from services.drift_prompt import DriftPrompt, local_decision
from services.errors import ConflictError
from services.inference_timing import measure
from services.node_context import private, snapshot
from services.review_join import ReviewJoin
from services.study_context import StudyContext

log = logging.getLogger(__name__)


def _ticket(node, turn):
    return fingerprint_of({"scope": scope_of(node), "turn":stamp(turn)})


async def _defer(db, event, plan):
    """完成通知只核对本次两条记录。完整历史和分叉由后台按需读取。"""
    node = await NodeRepository(db).get_by_id(event.node_id)
    messages = MessageRepository(db)
    answer = await messages.get_by_id(event.message_id)
    if (not node or not answer or not answer.request_id or private(answer, check_study=True) or node.has_references
            or node.virtual or node.locked_by):
        return False
    turns = pairs([(node, await messages.get_by_request(node.id, answer.request_id))])
    if len(turns) != 1 or turns[0].key != answer.id:
        return False
    await BasisRepository(db).defer(node.id, answer.id, answer.seq, _ticket(node, turns[0]), plan)
    await db.commit()
    return True


async def _read(db, node_id, message_id, receiver, *, write=False, study=None):
    nodes, messages = NodeRepository(db), MessageRepository(db)
    node = await nodes.get_by_id(node_id, for_update=write)
    answer = await messages.get_by_id(message_id)
    if (not node or node.virtual or node.locked_by or node.has_references or not answer
            or private(answer, check_study=study is not None)
            or answer.status != "completed" or answer.role != "assistant" or answer.node_id != node_id):
        return None
    store = BasisRepository(db)
    item = await snapshot(nodes, messages, store, node, answer, receiver, study)
    # 自动切题会截断对话上下文。仅供同一本机整理器比较短基线，绝不恢复被排除的原文或传给预测/API。
    trace = answer.context
    audit = trace and trace.audit or {}
    if (not item.prior and receiver.startswith("local:") and audit.get("strategy") == STRATEGY
            and not trace.restrictions and not audit.get("omittedSources") and not audit.get("omittedItems")
            and not item.personal and not private(answer)):
        prior, _ = await store.read(node.id)
        if (prior and prior.seq < answer.seq and prior.receiver == receiver and prior.scope == scope_of(node)
                and prior.fork == (item.origin.proof if item.origin else "") and prior.drift.baseline):
            rows = await messages.completed_in({node.id: answer.seq})
            valid = {stamp(t) for t in pairs([(node, rows[node.id])]) if not private(t.answer)}
            if set(prior.references) <= valid:
                item = replace(item, monitor=prior.drift)
    return item


async def _apply(db, original, data, study=None):
    if original.current:
        return False
    updated = original.advance(data)
    current = await _read(db, original.node.id, original.target.key, original.receiver, write=True, study=study)
    if (not current or current.identity != original.identity or current.prior != original.prior or current.monitor != original.monitor
            or current.history != original.history):
        return False
    return updated if await BasisRepository(db).advance(original.node.id, updated) else False


@dataclass(frozen=True)
class _Preview:
    event: str
    question_revision: str
    state: Drift
    stage: int
    decision: dict

    def matches(self, item):
        state = item.prior.drift if item.prior else item.monitor
        return (self.event == item.target.key and self.state == state
                and self.question_revision == content_revision(item.target.question.content))


async def _classify(sessions, settings, profiles, local, plan, question, answer, answered=None):
    """只读上次许可的基线。临时结果没有移动凭据，也没有写库权限。"""
    trace = answer.context
    audit = trace and trace.audit or {}
    if (private(answer) or not trace or trace.restrictions or audit.get("omittedSources")
            or audit.get("omittedItems") or audit.get("strategy") != STRATEGY):
        return
    try:
        rev = plan["local_revision"]
        async with sessions() as db:
            node = await NodeRepository(db).get_by_id(question.node_id)
            if not eligible(node):
                return
            prior, origin = await BasisRepository(db).read(node.id)
            if (not prior or not prior.drift.baseline or prior.seq >= question.seq
                    or prior.receiver != recipient(rev, "", profiles.version)
                    or prior.scope != scope_of(node) or prior.fork != (origin.proof if origin else "")):
                return
            rows = await MessageRepository(db).completed_in({node.id:question.seq})
            valid = {stamp(t) for t in pairs([(node, rows.get(node.id, []))]) if not private(t.answer)}
            if not set(prior.references) <= valid:
                return
        if answered is not None:
            # 短回答已经落库时，改由同次整理判断话题。长回答仍在首字前进行独立预判。
            try:
                await asyncio.wait_for(answered.wait(), timeout=.08)
                return
            except TimeoutError:
                pass
        if settings.load_profiles() != profiles or not local.check(rev):
            return
        prompt = DriftPrompt(prior.drift, question.content, plan["window"])
        with measure(question.node_id, answer.id, "话题判断", local=local):
            raw = await local.predict_drift(prompt.request, rev, plan["memory_gb"], plan["idle_seconds"])
        result = prompt.validate(raw, answer.id)
        if result and settings.load_profiles() == profiles and local.check(rev):
            return _Preview(answer.id, content_revision(question.content), prior.drift, *result)
    except Exception as exc:
        log.info("本机提前判断跳过，改用回答后的整理 (%s)", type(exc).__name__)


class NodeReviews:
    """每个节点串行提交。被手动操作打断时只重排本机任务，远端永不自动补发。"""
    def __init__(self):
        self.tasks: dict[tuple, asyncio.Task] = {}
        self.joins: dict[tuple, ReviewJoin] = {}
        self.previews: dict[tuple, asyncio.Task[_Preview | None]] = {}
        self.readers: set[asyncio.Task] = set()
        self.sparks = Sparks()
        self.closed = False

    def preview(self, bind, node_id, request_id):
        task = self.previews.get((bind, node_id, request_id))
        if not task or not task.done():
            return {"waiting":True}
        result = None if task.cancelled() else task.result()
        if not result or not result.stage:
            return {}
        return {"stage":result.stage, "event":result.event}

    def dispatch(self, db, settings, profiles, client, local, version: int | None, plan: dict, *, service=None):
        sessions = async_sessionmaker(db.bind, class_=SQLiteSession, expire_on_commit=False)
        plan = dict(plan)
        expect_prediction = plan.pop("join_prediction", False)
        reading = plan.pop("read_ahead", None)
        is_api = plan["source"] == "api"
        profile = profiles.for_task("nodeContext")
        # 接收方不同就独立处理，避免本机整理等待远端补全。
        if profiles.intent_source and profiles.intent_source != plan["source"]:
            expect_prediction = False
        if is_api and profile != profiles.for_task("intent"):
            expect_prediction = False
        answered = asyncio.Event() if expect_prediction else None
        early_key = None
        probe = None
        reader = None
        transferred = False

        def discard():
            if reader:
                reader.close()
            if probe is None:
                return
            if self.previews.get(early_key) is probe:
                self.previews.pop(early_key)
            if not probe.done():
                probe.cancel()

        def submitted(question, answer):
            nonlocal early_key, probe, reader
            if self.closed or version != profiles.version or not plan["local_revision"]:
                return
            early_key = db.bind, answer.node_id, answer.request_id
            probe = asyncio.create_task(
                _classify(sessions, settings, profiles, local, plan, question, answer, answered))
            self.previews[early_key] = probe
            if (expect_prediction and reading and any(reading[k] for k in ("chat", "first", "directions"))
                    and hasattr(getattr(local, "runtime", None), "prepare") and not private(answer)
                    and (db.bind, answer.node_id) not in self.tasks):
                reader = AnswerReading(sessions, settings, profiles, local, plan, reading, question, answer,
                                       probe, self.readers)
                service.on_delta = reader.feed
            return lambda: None if transferred else discard()

        if service and not is_api and not profile and hasattr(local, "predict_drift"):
            service.on_question = submitted

        async def completed(event):
            nonlocal transferred
            if reader:
                reader.finish()
            if answered is not None:
                answered.set()
            if (self.closed or version != profiles.version or is_api != bool(profile)
                    or not is_api and (not local or not plan["local_revision"])):
                return
            if is_api and (profile.settings.provider != "openai" or not profile.settings.ready
                           or "structured" not in profile.capabilities):
                return
            key = db.bind, event.node_id
            # 同一节点的上一轮仍在处理时，本机先落下待办。API 仅在本次授权内处理一次。
            if not is_api:
                async with sessions() as pending:
                    local.check(plan["local_revision"])
                    if not await _defer(pending, event, {**plan, "version":version}):
                        return
            previous = self.tasks.get(key)
            join = None
            if expect_prediction and not previous:
                resources = None if is_api else (plan["memory_gb"], plan["idle_seconds"])
                self.joins[key] = join = ReviewJoin(event.message_id, version, resources=resources,
                                                    read_id=reader.key if reader else None,
                                                    classifying=probe is not None and not probe.done())

            async def work():
                try:
                    if previous:
                        await previous
                    if self.closed or settings.load_profiles() != profiles:
                        return
                    if is_api:
                        await self._remote(sessions, event, profiles, settings, client, plan, join)
                    else:
                        await self._drain(sessions, event.node_id, settings, profiles, local, join)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    log.info("节点整理跳过，保留原记录 (%s)", type(exc).__name__)
                finally:
                    discard()
                    if join and self.joins.get(key) is join:
                        join.decline()
                        self.joins.pop(key)
                    if self.tasks.get(key) is asyncio.current_task():
                        self.tasks.pop(key, None)

            self.tasks[key] = asyncio.create_task(work())
            transferred = True
        return completed

    async def _drain(self, sessions, node_id, settings, profiles, local, join=None):
        while not self.closed:
            async with sessions() as db:
                store = BasisRepository(db)
                pending = await store.pending(node_id)
                if not pending:
                    return
                message_id, identity, plan = pending
                updated = None
                inspire = False
                rev = plan["local_revision"]
                try:
                    if settings.load_profiles() != profiles:
                        return
                    if plan["version"] == profiles.version and local.check(rev):
                        study = StudyContext(StudyRepository(db), profiles)
                        item = await _read(db, node_id, message_id, recipient(rev, "", profiles.version), study=study)
                        if item and not item.current and _ticket(item.node, item.target) == identity:
                            inspire = await allow_inspiration(db, item, plan)
                            await db.rollback()
                            task = self.previews.get((db.bind, node_id, item.target.answer.request_id))
                            early = await task if task else None
                            decision = early.decision if early and early.matches(item) else None
                            prompt = ReviewPrompt(item, plan["window"], decided=bool(decision))
                            if decision and decision["drift"] != "主线" and not prompt.compress and not prompt.inherit:
                                # 非主线不改写进展。用原文的有界摘录保存这一轮，不必再排队生成整份笔记。
                                data = {**decision, "answer":None}
                            else:
                                data = await join.offer(prompt) if join and join.message_id == message_id else None
                                if data is None:
                                    with measure(node_id, message_id, "节点整理", local=local):
                                        data = await local.understand(prompt.request, rev, plan["memory_gb"], plan["idle_seconds"])
                                    data = local_decision(data)
                                if decision:
                                    data = {**data, "drift":decision["drift"], "direction":decision["direction"]}
                                    if early.stage:
                                        data["cue"] = decision["cue"]
                            if settings.load_profiles() == profiles and local.check(rev):
                                updated = await _apply(db, item, data, study)
                except ReviewInterrupted:
                    # 让已在队列中的前台请求先运行。复用刚刚核验过的权重。
                    continue
                except (ConflictError, ValueError, TypeError, KeyError) as exc:
                    await db.rollback()
                    log.info("跳过失效或不完整的本机节点整理 (%s)", type(exc).__name__)
                await store.finish(node_id, message_id)
                should_offer = updated and inspire and not await store.pending(node_id)
                await db.commit()
                if should_offer and not self.closed:
                    self.sparks.publish(db.bind, item, updated, plan, profiles)

    async def _remote(self, sessions, event, profiles, settings, client, plan, join=None):
        profile = profiles.for_task("nodeContext")
        target = recipient(None, profile.id, profiles.version)

        async with sessions() as db:
            item = await _read(db, event.node_id, event.message_id, target)
            if not item or item.current:
                return
            inspire = await allow_inspiration(db, item, plan)
            await db.rollback()
            prompt = ReviewPrompt(item, min(plan["window"], 16384))
            if join:
                data = await join.offer(prompt)
                if join.claimed:
                    # 这次请求已经使用意图任务的回执。失败、取消或缺少 note 都不另行收费。
                    if data and settings.load_profiles() == profiles and (updated := await _apply(db, item, data)):
                        await db.commit()
                        if inspire:
                            self.sparks.publish(db.bind, item, updated, plan, profiles)
                    return

            result = updated = None
            async def create(model):
                nonlocal result, updated
                with measure(event.node_id, event.message_id, "节点整理", profile=model.profile):
                    result = await prompt.ask(model)
                model.guard()
                updated = await _apply(db, item, result)
                return bool(updated)

            saved = await once("nodeContext", event.message_id, item.node.region_id, profiles.version,
                       profiles, settings, client, await get_operations(db), create)
            if saved and updated and inspire and not self.closed:
                self.sparks.publish(db.bind, item, updated, plan, profiles)

    async def close(self):
        self.closed = True
        self.sparks.entries.clear()
        self.sparks.results.clear()
        running = [*self.tasks.values(), *self.previews.values(), *self.readers]
        self.previews.clear()
        for task in running:
            task.cancel()
        await asyncio.gather(*running, return_exceptions=True)
