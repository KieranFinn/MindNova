"""让唯一的本机推理序列利用聊天流的空隙。只预填充，不采样，不写入研究数据。"""
import asyncio
import logging
from dataclasses import replace
from time import perf_counter
from uuid import uuid4

from domain.intent import Plan
from domain.local_intent import ReviewInterrupted
from domain.node_basis import recipient, visible_body
from infra.repositories import MessageRepository, NodeRepository
from services.node_drift import eligible
from infra.repositories.node_basis import BasisRepository
from services.basis_prompt import ReviewPrompt
from services.inference_timing import record_reading
from services.intent_service import intent_material
from services.local_prompt import LocalPrompt
from services.node_context import reading_snapshot
from services.review_join import fits_local

log = logging.getLogger(__name__)


class AnswerReading:
    def __init__(self, sessions, settings, profiles, local, budget, options, question, answer, probe, tasks):
        self.key = uuid4().hex
        self.sessions, self.settings, self.profiles = sessions, settings, profiles
        self.local, self.generation = local, local.runtime.generation
        self.revision = budget["local_revision"]
        self.question, self.answer, self.probe = question, answer, probe
        self.mode = "chat" if options["chat"] else "branch" if options["first"] else "branches"
        self.plan = Plan(automatic=True, with_first=options["chat"] and options["first"],
                         with_directions=options["directions"] and self.mode != "branches",
                         limit=options["limit"], capsule=options["capsule"], window=budget["window"],
                         memory_gb=budget["memory_gb"], idle_seconds=budget["idle_seconds"])
        self.tasks = tasks
        self.chunks = []
        self.size = self.notified = 0
        self.changed, self.released = asyncio.Event(), asyncio.Event()
        self.ended = False

    def feed(self, chunk: str):
        # 不在聊天循环中分词、查库或等待 GPU。多次到达只唤醒同一个读者。
        if self.ended:
            return
        self.size += len(chunk)
        if self.size > min(self.plan.window * 4, 420000):
            self.close()
            return
        self.chunks.append(chunk)
        if self.size < 320 or self.size - self.notified < 160:
            return
        if not self.notified:
            task = asyncio.create_task(self._run())
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
        self.notified = self.size
        self.changed.set()

    def finish(self):
        self.ended = True
        self.chunks.clear()
        self.changed.set()

    def close(self):
        self.finish()
        self.released.set()

    async def _source(self):
        early = await asyncio.shield(self.probe)
        if self.ended or self.settings.load_profiles() != self.profiles:
            return None
        async with self.sessions() as db:
            nodes = NodeRepository(db)
            node = await nodes.get_by_id(self.question.node_id)
            if not eligible(node):
                return None
            snap = await reading_snapshot(nodes, MessageRepository(db), BasisRepository(db), node, self.question,
                                          self.answer, recipient(self.revision, "", self.profiles.version))
        if not snap or snap.current:
            return None
        decided = bool(early and early.matches(snap))
        if decided and early.decision["drift"] != "主线":
            return None
        return ReviewPrompt(snap, self.plan.window, decided)

    def _prompt(self, review, text):
        snap = review.snapshot
        answer = replace(self.answer, content=text)
        body = visible_body(answer)
        if len(body) <= 200:
            return None
        snap = replace(snap, target=replace(snap.target, answer=answer))
        material, fields = intent_material(snap, self.question.content.strip(), body, self.mode, local=True)
        request = LocalPrompt(self.mode, material, None, self.plan.capsule, self.plan, basis=fields, read_id=self.key)
        return fits_local(request, replace(review, snapshot=snap))

    async def _fill(self):
        elapsed = inference = prepared = 0
        try:
            review = await self._source()
            if not review:
                return
            while not self.ended:
                await self.changed.wait()
                self.changed.clear()
                if self.ended:
                    break
                prompt = await asyncio.to_thread(self._prompt, review, "".join(self.chunks))
                if not prompt:
                    return
                while not self.ended:
                    if self.settings.load_profiles() != self.profiles:
                        return
                    start = perf_counter()
                    result = await self.local.prepare(prompt, self.revision, self.generation, bool(prepared),
                                                      lambda: self.ended)
                    elapsed += (perf_counter() - start) * 1000
                    if "prepared" not in result:
                        return
                    prepared = result["prepared"]
                    inference += result["elapsedMs"]
                    if self.changed.is_set() or not result["more"]:
                        break
        except ReviewInterrupted:
            pass
        finally:
            if prepared:
                record_reading(self.answer.node_id, self.answer.id, self.local, elapsed, inference)
        return prepared

    async def _run(self):
        try:
            try:
                # 已有的完整批次交给同轮请求。等待时不再持有临时正文或数据库连接。
                if await self._fill():
                    await self.released.wait()
            finally:
                self.finish()
                await self.local.runtime.discard(self.key)
        except Exception as exc:
            log.info("本机预读跳过 (%s)", type(exc).__name__)
