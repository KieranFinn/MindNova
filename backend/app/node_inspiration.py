"""本机筛选机会，当前对话模型生成一条临时灵感。只读接口不触发推理。"""
import json
import logging
from dataclasses import dataclass

import anyio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.light_tasks import once
from domain.evidence import content_revision
from domain.inspiration import GUIDES, RULES, checked, checked_practice, opportunity, practice_topic
from domain.model_profiles import ModelProfiles
from domain.node_basis import Basis, recipient, visible_body
from domain.node_digest import digest
from infra.inspiration_schema import DBInsightPolicy
from infra.repositories import MessageRepository, NodeRepository
from infra.repositories.node_basis import BasisRepository
from infra.repositories.study import StudyRepository
from services.embedded_intent import EmbeddedIntent
from services.errors import ConflictError
from services.inference_timing import measure
from services.insight_service import InsightService
from services.node_context import snapshot
from services.study_context import StudyContext
from services.tokens import CharTokenEstimator

log = logging.getLogger(__name__)


async def eligible(db, item, plan):
    if not (plan.get("inspiration") and item.prior and len(item.prior.trail) >= 2
            and not item.personal and not item.node.merge_id):
        return False
    policy = (await db.execute(select(DBInsightPolicy.observe, DBInsightPolicy.enabled).where(
        DBInsightPolicy.region_id == item.node.region_id))).first()
    return not policy or all(policy)


@dataclass(frozen=True)
class Offer:
    message: str
    receiver: str
    version: int
    identity: str
    revision: str | None


@dataclass(frozen=True)
class Source:
    answer: str
    kind: str
    basis: Basis | None = None
    token: str | None = None
    topic: str = ""
    history: tuple[tuple[str, str], ...] = ()

    def prompt(self):
        # 练习只允许给出考点，不带题干、选择、分数、证据、个人笔记或标识。
        context = ({"最近问答": [{"问题": q, "回答节选": a} for q, a in self.history]}
                   if self.basis else {"考点": self.topic})
        return [{"role": "system", "content": "INSPIRATION_JSON\n" + RULES + GUIDES[self.kind] +
                 '只输出 JSON {"title":"短标题","question":"一句追问？"}，不合适则输出 {"skip":true}。'},
                {"role": "user", "content": json.dumps(context, ensure_ascii=False, separators=(",", ":"))}]


def _keep(cache, key, value):
    cache[key] = value
    if len(cache) > 128:
        cache.pop(next(iter(cache)))


class Sparks:
    def __init__(self):
        self.entries = {}
        self.results = {}

    def publish(self, bind, item, basis, plan, profiles):
        key = bind, item.node.id
        self.entries.pop(key, None)
        if opportunity(basis):
            _keep(self.entries, key, Offer(basis.message, basis.receiver, profiles.version, item.identity,
                                           plan.get("local_revision")))

    async def source(self, db, node_id, result, profiles, local):
        if not result["enabled"]:
            return
        practice = result["candidate"]
        entry = self.entries.get((db.bind, node_id))
        if not practice and (not entry or profiles.version != entry.version):
            return
        nodes, messages = NodeRepository(db), MessageRepository(db)
        node = await nodes.get_by_id(node_id)
        answer = await messages.latest_completed_assistant(node_id)
        if not node or node.has_references or not answer or node.locked_by or node.virtual:
            return
        audit = answer.context and answer.context.audit
        if (not audit or audit.get("modelVersion") != profiles.version or
                audit.get("receiverKey") != StudyContext(StudyRepository(db), profiles).receiver):
            return
        key = answer.id + "/" + content_revision(answer.content)
        if practice:
            if (answer.context.restrictions or {}).get("skipStudy"):
                return
            if practice_topic(practice["topic"]) and practice["kind"] in ("contrast", "transfer"):
                return Source(key, practice["kind"], token=practice["token"], topic=practice["topic"])
            return
        if answer.id != entry.message:
            return
        if entry.revision:
            if not local or not local.check(entry.revision):
                return
        else:
            profile = profiles.for_task("nodeContext")
            if not profile or recipient(None, profile.id, profiles.version) != entry.receiver:
                return
        item = await snapshot(nodes, messages, BasisRepository(db), node, answer, entry.receiver)
        if not item.current or item.personal or item.identity != entry.identity:
            return
        if kind := opportunity(item.prior):
            # 历史仅取本轮聊天实际获准的完整轮次，不能把本机压缩保留的旧内容转给 API。
            turns = (*item.history[-4:], item.target)
            if len(turns) < (3 if kind == "reframe" else 5):
                return
            history = tuple((digest(t.question.content), digest(visible_body(t.answer), limit=150)) for t in turns)
            return Source(key, kind, basis=item.prior, history=history)

    def practice_prompt(self, bind, version, node_id, token):
        idea = self.results.get((bind, version, "inspiration/" + node_id + "/" + token))
        return idea.question if idea else None

    async def generate(self, db, node_id, region, src, profiles, settings, client, operations):
        # 同一依据只登记一次，即使切换模型、重启或缓存被淘汰，也不自动再次扣费。
        scope = "inspiration/" + node_id + "/" + (src.token or src.answer)
        key = db.bind, profiles.version, scope
        if key in self.results:
            return self.results[key]
        prompt = src.prompt()
        if CharTokenEstimator().estimate_messages(prompt) > (profiles.chat.input_budget or 16000):
            return
        idea = None

        async def create(model):
            nonlocal idea
            with measure(node_id, src.answer.split("/")[0], "灵感追问", profile=model.profile):
                with anyio.fail_after(20):
                    raw = await model.ask(prompt, "灵感")
            if raw.get("skip") is not True:
                idea = checked(raw, src.basis) if src.basis else checked_practice(raw, src.topic)
            return bool(idea)

        await db.rollback()
        try:
            if await once("chat", scope, region, profiles.version, profiles, settings, client, operations, create):
                _keep(self.results, key, idea)
                return idea
        except Exception as exc:
            log.info("跳过本次灵感 (%s)", type(exc).__name__)


@dataclass(frozen=True)
class Suggestions:
    """同一次请求里先核对授权和依据，生成后再确认资格仍然有效。"""
    db: AsyncSession
    service: InsightService
    sparks: Sparks | None
    profiles: ModelProfiles
    local: EmbeddedIntent | None

    async def read(self, node_id: str, region_id: str):
        result = await self.service.read(node_id, region_id)
        if result["enabled"] and not result["candidate"] and self.sparks:
            try:
                if source := await self.sparks.source(self.db, node_id, result, self.profiles, self.local):
                    result["eligible"] = source.answer
            except ConflictError:
                pass
        return result

    async def suggest(self, node_id: str, region_id: str, answer: str, token: str | None, model_version: int,
                      settings, client, operations):
        if not self.sparks or self.profiles.version != model_version:
            return {}
        result = await self.service.read(node_id, region_id)
        source = await self.sparks.source(self.db, node_id, result, self.profiles, self.local)
        if not source or source.answer != answer or source.token != token:
            return {}
        idea = await self.sparks.generate(self.db, node_id, region_id, source, self.profiles, settings,
                                          client, operations)
        if not idea or settings.load_profiles() != self.profiles:
            return {}
        # 请求期间可能答了新题、移动了节点、关闭了观察或切换了模型。
        await self.db.rollback()
        current = await self.service.read(node_id, region_id)
        if source != await self.sparks.source(self.db, node_id, current, self.profiles, self.local):
            return {}
        return {"answer": source.answer, "token": source.token, "title": idea.title, "question": idea.question}
