"""一份可丢弃的节点理解。原始问题、原回答和分叉始终以消息为准。"""
from dataclasses import asdict, dataclass, replace
from typing import Protocol

from domain.context_policy import Turn, without_html
from domain.figure_blocks import for_context
from domain.message import OFFLINE_NOTE
from domain.node import Node
from domain.node_digest import Topic, clean, digest, update_topics, validated
from domain.node_drift import Drift
from domain.node_overview import Overview, maintain
from domain.inspiration import Step, trail
from domain.operation import fingerprint_of
from domain.study import LearningSignal


def recipient(revision: str | None, profile_id: str, version: int | None) -> str:
    # 本机选择号和 API 接收方分别隔离。配置变更不主动把旧模型的摘要交给另一家。
    value = ["embedded", revision] if revision else ["api", profile_id, version]
    return ("local:" if revision else "api:") + fingerprint_of({"receiver": value})


def scope_of(node: Node) -> str:
    return fingerprint_of({"node": node.id, "region": node.region_id, "adoption": node.adoption_version,
                           "sources": [asdict(link) for link in node.sources], "merge": node.merge_id})


def branch_key(node: Node, message: str, revision: str, selection: str) -> str:
    return fingerprint_of({"scope": scope_of(node), "message": message, "revision": revision,
                           "selection": selection.strip()})


def stamp(turn: Turn) -> str:
    trace = turn.answer.context
    study = {}
    if trace and (trace.study_seqs or (trace.audit or {}).get("studyLinked")):
        study = {"study": [trace.study_seqs, trace.study_policy, trace.study_cutoff,
                           (trace.audit or {}).get("receiverKey")]}
    return fingerprint_of({**turn.origin(), "constraints": trace and trace.restrictions,
                           "inputs": (trace.audit or {}).get("items", []) if trace else [], **study})


def visible_body(answer) -> str:
    return without_html(for_context(answer).content.removesuffix(OFFLINE_NOTE)).strip()


@dataclass(frozen=True)
class Origin:
    node: str
    message: str
    revision: str
    excerpt: str = ""       # 空表示整条回答，按原消息取回，不另存一份长文。
    background: str = ""
    receiver: str = ""
    proof: str = ""


@dataclass(frozen=True)
class Basis:
    scope: str
    receiver: str
    seq: int
    message: str
    references: tuple[str, ...]
    initial: str
    question: str
    answer: str
    overview: Overview
    topics: tuple[Topic, ...]
    background: str
    fork: str
    drift: Drift = Drift()
    trail: tuple[Step, ...] = ()

    @property
    def summary(self) -> str:
        return self.overview.render()

    @classmethod
    def decode(cls, raw: dict) -> "Basis":
        topics = tuple(Topic(**row) for row in raw["topics"])
        data = dict(raw)
        # 旧版只有一段进展。兼容读取，不在升级时访问或改写原对话。
        overview = Overview.load(data.pop("overview", {"known": data.pop("summary", "")}))
        drift = Drift.load(data.pop("drift", {}))
        steps = Step.load(data.pop("trail", ()))
        value = cls(**{**data, "topics": topics, "references": tuple(raw["references"]), "overview": overview,
                       "drift": drift, "trail": steps})
        if len(topics) > 5 or len({t.id for t in topics}) != len(topics) or not value.references:
            raise ValueError
        for entry in topics:
            if not entry.id or type(entry.merges) is not int or entry.merges < 0:
                raise ValueError
            clean(entry.text, 50)
        for item in (value.question, value.initial, value.answer):
            clean(item, 200)
        if value.background:
            clean(value.background, 100)
        if value.summary:
            clean(value.summary, 150)
        if type(value.seq) is not int or value.seq < 1 or not all(isinstance(t, str) for t in value.references):
            raise ValueError
        return value


@dataclass(frozen=True)
class Snapshot:
    node: Node
    target: Turn
    receiver: str
    history: tuple[Turn, ...]
    prior: Basis | None = None
    origin: Origin | None = None
    quote: str = ""
    feedback: tuple[LearningSignal, ...] = ()
    personal: bool = False
    study_revision: str = ""
    monitor: Drift | None = None

    @property
    def identity(self) -> str:
        return fingerprint_of({"scope": scope_of(self.node), "title": self.node.title, "receiver": self.receiver,
                               "target": stamp(self.target), "parent": asdict(self.origin) if self.origin else None,
                               "feedback": self.feedback, "personal": self.personal,
                               "study": self.study_revision})

    @property
    def current(self) -> bool:
        return bool(self.prior and self.prior.message == self.target.key)

    @property
    def study_proof(self) -> str | None:
        return self.identity if self.receiver.startswith("local:") else None

    @property
    def background(self) -> str:
        return (self.prior and self.prior.background) or (self.origin and self.origin.background) or ""

    def fields(self, *, include_latest=False, omit: tuple[str, ...] = ()) -> dict:
        """不含数据库标识。相同原文只用一次，保留每个认知问题的相对次序。"""
        data: dict = {}

        def normalized(text: str):
            return " ".join(text.split()).rstrip("。.!！?？")

        seen = {normalized(item) for item in omit}

        def add(key: str, text: str):
            value = normalized(text)
            if value and value not in seen:
                data[key] = text
                seen.add(value)

        add("标题", self.node.title)
        if self.origin:
            add("继承背景" if self.background else "分叉原文", self.background or self.quote)
        if self.prior:
            add("初始问题", self.prior.initial)
            add("进展", self.prior.summary)
            if not self.current or include_latest:
                add("上次提问", self.prior.question)
                add("上次回答摘要", self.prior.answer)
            # 轨迹是有次数、有顺序的记录，不能因为原问题也出现在当前问答里就丢掉计数。
            topics = {}
            for entry in self.prior.topics:
                key = normalized(entry.text)
                topics.pop(key, None)
                topics[key] = {"问题": entry.text, "合并次数": entry.merges}
            if topics:
                if normalized(data.get("上次提问", "")) in topics:
                    data.pop("上次提问", None)
                data["思考轨迹"] = list(topics.values())
        elif self.history:
            first = self.history[0].question.content
            add("初始问题", digest(first))
        if self.feedback:
            data["练习反馈"] = [{"考点":item.concept, "观察":item.observation, **({"变化":item.change} if item.change else {})}
                            for item in self.feedback]
        return data

    def advance(self, reply: dict) -> Basis:
        if self.prior and self.target.answer.seq <= self.prior.seq:
            raise ValueError("该轮已经处理")
        if not isinstance(reply, dict) or not reply.keys() & {"question", "answer", "topic", "summary", "background"}:
            raise ValueError("无效的整理结果")
        question = digest(self.target.question.content, reply.get("question"))
        text = visible_body(self.target.answer)
        if not question.strip() or not text:
            raise ValueError("本轮缺少可用问答")
        answer = digest(text, reply.get("answer"))
        previous = self.prior.topics if self.prior else ()
        prior = self.prior
        state = prior.drift if prior else self.monitor or Drift()
        if prior and not state.rounds:
            state = Drift(prior.initial.strip()[:100].strip(), len(prior.references))
        state, on_topic = state.observe(reply, self.target.key, self.target.question.content, stamp(self.target))
        topics = update_topics(previous, self.target.question.id, self.target.question.content, reply) if on_topic else previous
        revisiting = bool(topics and topics != previous and topics[-1].id != self.target.question.id)
        background = self.background
        if not background and self.origin and self.quote:
            background = validated(reply.get("background"), 100, self.quote)
        refs = self.prior.references if self.prior else ()
        initial = self.prior.initial if self.prior else question
        if not self.prior and self.history:
            initial = digest(self.history[0].question.content)
            refs = (stamp(self.history[0]),)
        # 校验四个方面使用获准原文。长回答里的未决事项可能没有被选进最近问答的短摘要。
        overview = prior.overview if prior else Overview()
        if on_topic:
            if prior and not prior.drift.baseline and prior.drift.rounds:
                initial = question  # 闲聊开场后的第一条学习问题
            overview = maintain(overview if prior else None, initial, self.target.question.content, text,
                                reply.get("summary"), revisiting=revisiting,
                                changed=bool(prior and topics != previous and not revisiting))
        if (not state.baseline and on_topic) or (state.rounds % 5 == 0 and (on_topic or overview.goal)):
            # 每五轮只从已经核对的主线中取目标和方向，不将待分离的问题写回基线。
            focus = " · ".join(x for x in (overview.goal or state.baseline or initial, overview.shift) if x)
            state = replace(state, baseline=" ".join(focus.split())[:100].strip())
            # 与新基线一起提交。恰在本轮首次确认的建议留到下一周期。
            if state.rounds % 5 == 0 and state.baseline and state.second and state.second != self.target.key:
                state = state.clear()
        steps = trail(prior.trail if prior else (), previous, topics, prior.overview if prior else Overview(),
                      overview, question, allowed=on_topic and not self.personal, question_id=self.target.question.id)
        return Basis(scope_of(self.node), self.receiver, self.target.answer.seq, self.target.key,
                     (*refs, stamp(self.target)), initial, question, answer, overview, topics,
                     background, self.origin.proof if self.origin else "", state, steps)


class BasisStore(Protocol):
    async def read(self, node_id: str) -> tuple[Basis | None, Origin | None]: ...
    async def at(self, node_id: str, seq: int) -> Basis | None: ...
    async def remember(self, node: Node, message: str, revision: str, selection: str,
                       receiver: str, background: str) -> None: ...
    async def inherit(self, node: Node, parent: Node, message: str, revision: str, selection: str,
                      note: tuple[str, str] | None = None) -> None: ...
