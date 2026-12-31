"""只在已获准的节点整理与自动预测之间共享本轮，手动操作不等后台。"""
import asyncio
from dataclasses import replace

from domain.intent import Plan, intent_key
from domain.node_basis import Snapshot, visible_body
from domain.node_digest import digest, validated
from services.answer_context import Material
from services.basis_prompt import ReviewPrompt
from services.drift_prompt import local_decision
from services.tokens import CharTokenEstimator


def note_from(prompt: ReviewPrompt, output: dict) -> dict | None:
    """只把获准的原文和增量字段交还整理器。候选问题不能当作用户的思考轨迹。"""
    raw = output.get("note")
    if not isinstance(raw, dict) or not isinstance(raw.get("summary"), dict):
        return None
    turn = prompt.snapshot.target
    if prompt.snapshot.receiver.startswith("local:"):
        raw = local_decision(raw)
    question = turn.question.content.strip()
    proposed = [output.get("completion"), output.get("first")]
    if isinstance(raw.get("spark"), dict):
        proposed.append(raw["spark"].get("question"))
    for item in (output.get("branches"), [output.get("capsule")]):
        if isinstance(item, list):
            proposed.extend(i.get("question") for i in item if isinstance(i, dict))
    candidates = {intent_key(p) for p in proposed if isinstance(p, str) and p.strip()}

    def grounded(value):
        return (isinstance(value, str) and value.strip() and
                (intent_key(value) not in candidates or value in question or value in turn.answer.content))

    summary = {k:v for k,v in raw["summary"].items() if k in ("goal","shift","known","open") and grounded(v)}
    note = {k:raw[k] for k in ("cue","drift","direction","match","relation") if k in raw}
    if not prompt.snapshot.prior or not prompt.snapshot.prior.topics:
        note.update(match=0, relation="新问题")
        if note.get("drift") in ("同向偏移","偏移"):
            return None
    for key in ("topic","question","answer","background"):
        if grounded(raw.get(key)):
            note[key] = raw[key]
    if len(question) <= 50:
        note["topic"] = question
    elif "topic" not in note or (note.get("match") == 0 and not validated(note["topic"], 50, question)):
        # 合并时生成的下一问可能含有回答中的数值。新轨迹只从用户原话取证。
        note["topic"] = digest(question, limit=50)
    return {**note, "summary":summary}


class ReviewJoin:
    """由已排队的整理任务提供一次机会。超时仍独立执行，没有新的触发入口。"""
    def __init__(self, message_id: str, version: int, *, resources=None, classifying=False, read_id=None):
        self.message_id, self.version = message_id, version
        self.read_id = read_id
        self.resources, self.classifying = resources, classifying
        self.ready = asyncio.Event()
        self.selected = asyncio.Event()
        self.claimed = False
        self.done = asyncio.Event()
        self.prompt: ReviewPrompt | None = None
        self.note: dict | None = None

    async def offer(self, prompt: ReviewPrompt):
        if self.ready.is_set() or prompt.snapshot.target.key != self.message_id:
            return
        if prompt.snapshot.monitor:
            self.decline()
            return
        self.prompt = prompt
        self.ready.set()
        try:
            # 只等本机回读回答、派发自动预测，不阻塞正文或用户操作。
            await asyncio.wait_for(self.selected.wait(), timeout=2)
        except TimeoutError:
            self.decline()
        if not self.claimed:
            return
        await self.done.wait()
        return self.note

    async def eligible(self, snap: Snapshot, material: Material, plan: Plan, version: int | None):
        if not plan.automatic or self.message_id != snap.target.key or self.selected.is_set():
            return
        if (snap.current or self.version != version or snap.target.question.content.strip() != material.question.strip()
                or visible_body(snap.target.answer) != material.answer.strip()
                or self.resources and self.resources != (plan.memory_gb, plan.idle_seconds)):
            self.decline()
            return
        if not self.ready.is_set():
            try:
                # 本机短判别已经占用同一引擎时，等它交出结果再共用，手动请求仍可抢先。
                await asyncio.wait_for(self.ready.wait(), timeout=1.2 if self.classifying else .12)
            except TimeoutError:
                self.decline()
                return
        prompt = self.prompt
        if not prompt or self.selected.is_set():
            return
        other = prompt.snapshot
        if (other.identity != snap.identity or other.history != snap.history or other.prior != snap.prior
                or other.quote != snap.quote or prompt.window != plan.window):
            self.decline()
            return
        return prompt

    def decline(self):
        if not self.claimed:
            self.prompt = None
            self.ready.set()
            self.selected.set()

    def accept(self, prompt: ReviewPrompt) -> bool:
        if self.prompt is not prompt or self.selected.is_set():
            return False
        self.claimed = True
        self.selected.set()
        return True

    def finish(self, data: dict | None):
        try:
            if self.prompt and data is not None:
                self.note = note_from(self.prompt, data)
        finally:
            self.done.set()


def fits_local(request, prompt: ReviewPrompt):
    """先留足补全、方向和笔记的输出空间。合并不得挤掉原材料。"""
    joint = replace(request, review=prompt)
    plan = joint.plan
    if len(joint.material.answer) + len(joint.material.question) > plan.window * 4:
        return None
    fields = joint.request()
    cost = CharTokenEstimator()
    reserve = 896 + 192 + (96 if plan.with_first else 0)
    if plan.with_directions or joint.mode == "branches":
        reserve += 160 + 88 * plan.limit if plan.limit else min(2048, plan.window // 3)
    if cost.estimate(fields["system"]) + cost.estimate(fields["user"]) + reserve + 128 <= plan.window:
        return joint
