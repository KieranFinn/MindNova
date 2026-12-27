"""按用户选择使用本机向量。词项版保持独立，不具备调用在线模型的入口。"""

import asyncio
import threading
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Iterable

from domain.evidence import TERMS_VERSION, Evidence, Fragment, completed_turns, content_revision, fragments_of, revision_of
from domain.match_features import Directions, Features, Measures, Proof, features_of, vector_texts
from domain.match_ranking import Pick, candidates
from domain.matching import VERSION, MatchScore, PairKey, Template
from domain.message import Message
from domain.node import Node
from domain.ports import EmbeddingClient, LLMError
from domain.relation_search import Pair, RelationIndex, Stopped
from domain.semantic import signature
from services.errors import InvalidReferenceError, NotFoundError
from services.relation_service import FOCUS_LIMIT, REGION_LIMIT, Proposal, RelationPreview, RelationService, _on_one_path, _proposal
from services.vector_cache import VectorCache, embeddings


@dataclass(frozen=True)
class ScoredProposal(Proposal):
    dimensions: dict[str, float | None] = field(default_factory=dict)
    missing: dict[str, str] = field(default_factory=dict)
    channels: list[str] = field(default_factory=list)
    coverage_weight: float = 0
    topic_weight: float = 0
    s: float | None = None
    s_topic: float | None = None
    x: float | None = None
    sources: dict[str, dict[str, list[Evidence]]] = field(default_factory=dict)
    score_version: str = VERSION


@dataclass
class Corpus:
    nodes: dict[str, Node]
    messages: dict[str, Message]
    fragments: dict[str, list[Fragment]]
    features: dict[str, Features]
    spoken: set[str]
    left_out: int


def materials(
    nodes: dict[str, Node], messages: list[Message], selected: set[str], stopped: threading.Event,
) -> Corpus:
    own: dict[str, list[Message]] = defaultdict(list)
    for message in messages:
        own[message.node_id].append(message)
    corpus = Corpus(nodes, {m.id: m for m in messages}, {}, {}, set(), 0)
    for node_id in sorted(selected):
        if stopped.is_set():
            raise Stopped
        turns, missing = completed_turns(own[node_id])
        pieces = fragments_of(node_id, turns)
        if turns:
            corpus.spoken.add(node_id)
            corpus.left_out += missing
        corpus.fragments[node_id] = pieces
        corpus.features[node_id] = features_of(nodes[node_id].title, pieces, corpus.messages)
    return corpus


class DiscoveryService:
    def __init__(
        self, local: RelationService, embedding: EmbeddingClient | None, version: int, input_budget: int | None = None,
        cache: VectorCache = embeddings,
    ):
        self.local = local
        self.embedding = embedding
        self.version = version
        self.input_budget = input_budget
        self.cache = cache

    async def _collect(
        self, region_id: str, stopped: threading.Event, node_ids: Iterable[str] | None = None,
        focus: str | None = None,
    ) -> tuple[Corpus, Measures]:
        if not await self.local.region_repo.get_by_id(region_id):
            raise NotFoundError("区域不存在，可能已被删除")
        nodes = {n.id: n for n in await self.local.node_repo.get_by_region(region_id)}
        if focus and focus not in nodes:
            if await self.local.node_repo.get_by_id(focus):
                raise InvalidReferenceError("这个节点不在当前区域里")
            raise NotFoundError("节点不存在，可能已被删除")
        formal = {node.id for node in nodes.values() if not node.virtual}
        selected = set(node_ids) if node_ids is not None else formal
        if not selected <= formal:
            raise InvalidReferenceError("只能比较本区域内已经确认的节点")
        messages = await self.local.message_repo.get_by_nodes(sorted(selected))
        data = await asyncio.to_thread(materials, nodes, messages, selected, stopped)
        texts = vector_texts(data.features)
        vectors = {}
        if self.embedding and texts and len(selected) > 1:
            vectors = await self.cache.get(region_id, self.embedding, self.version, texts, stopped, self.input_budget)
        return data, Measures(data.features, vectors)

    async def analyze(self, region_id: str, node_ids: Iterable[str] | None = None) -> dict[PairKey, MatchScore]:
        """分组和分类树显式请求的全量上三角矩阵。没有证据的维度一律留空。"""
        stopped = threading.Event()
        try:
            _, measures = await self._collect(region_id, stopped, node_ids)
            return await asyncio.to_thread(dict, measures.all_pairs(stop=stopped.is_set))
        finally:
            stopped.set()

    async def preview(
        self, region_id: str, focus: str | None, template: Template, limit: int | None, offset: int, stopped: threading.Event,
    ) -> tuple[RelationPreview, str | None]:
        if self.embedding is None:
            note = "没有选择本机向量模型，当前按原文中的共同词项查找。"
        else:
            try:
                data, metrics = await self._collect(region_id, stopped, focus=focus)
                hidden = await self.local.hidden_versions(region_id)
                result = await asyncio.to_thread(_rank, data, metrics, hidden, template, focus, limit, offset, stopped)
                return result, None
            except LLMError as error:
                note = f"{error}。当前展示词项结果。"
        return await self.local.preview(region_id, focus, limit, stopped, offset=offset), note


def _rank(
    data: Corpus, metrics: Measures, hidden: dict[PairKey, set[str]], template: Template, focus: str | None,
    limit: int | None, offset: int, stopped: threading.Event,
) -> RelationPreview:
    together = _on_one_path(data.nodes)
    apart = lambda a, b: (a, b) not in together
    index = RelationIndex(data.fragments, apart=apart)
    terms = {(pair.left_id, pair.right_id): pair for pair in index.related(None, stopped.is_set)}
    scores = metrics.all_pairs(apart=apart, stop=stopped.is_set)
    pool = candidates(scores, {key: pair.score for key, pair in terms.items()}, template)
    total = 0
    shown: list[Proposal] = []
    count = limit or (FOCUS_LIMIT if focus else REGION_LIMIT)
    for row in pool:
        if stopped.is_set():
            raise Stopped
        if focus and focus not in row.pair:
            continue
        versions = hidden.get(row.pair)
        display = offset <= total < offset + count
        if versions or display:
            item = _explain(row, metrics, terms.get(row.pair), index, focus, template, data.messages)
            if item is None or (versions and signature(item.refs) in versions):
                continue
            if display:
                shown.append(item)
        total += 1
    virtual = sum(n.virtual for n in data.nodes.values())
    return RelationPreview(
        revision=revision_of(data.nodes.values(), data.messages.values(), TERMS_VERSION), eligible=len(data.spoken),
        unconfirmed=virtual, unanswered=len(data.nodes) - len(data.spoken) - virtual, left_out_questions=data.left_out,
        connected=sum(focus in pair and all(k in data.spoken for k in pair) for pair in together) if focus else 0,
        total=total, items=shown,
    )


_LABELS = {"T": "主题", "C": "完整概念", "M": "机制", "Q": "问题", "K": "局部知识", "cross": "互补线索"}


def _explain(
    row: Pick, metrics: Measures, terms: Pair | None, index: RelationIndex, focus: str | None, template: Template,
    messages: dict[str, Message],
) -> ScoredProposal | None:
    proof: Directions = {}
    score = metrics.compare(*row.pair, proof)
    a, b = row.pair
    reverse = focus == b
    if reverse:
        a, b = b, a

    def locate(piece: Fragment) -> Evidence:
        message = messages[piece.message_id]
        return Evidence(piece.node_id, message.id, message.seq, message.role, piece.start, piece.end,
                        content_revision(message.content), message.content[piece.start:piece.end])

    def citation(matches: Proof) -> dict[str, list[Evidence]]:
        return {"from": [locate(pair[int(reverse)]) for pair in matches], "to": [locate(pair[int(not reverse)]) for pair in matches]}

    sources = {key: citation(items) for key, items in proof.items() if key in _LABELS}
    missing = {d: f"缺少可比较的{_LABELS[d]}材料" for d, value in score.dimensions.items() if value is None}
    if row.fallback:
        if not terms:
            return None
        item = _proposal(index, terms.seen_from(a), messages)
    else:
        order = [dim for dim in _LABELS if dim in proof and dim != "cross"]
        if not order:
            return None
        primary = "M" if template == "analogy" else max(order, key=lambda dim: score.dimensions[dim] or 0.)
        if template == "topic":
            primary = max([key for key in ("T", "C", "K") if key in proof], key=lambda dim: score.dimensions[dim] or 0.)
        if template == "general" and "cross" in row.channels and (score.cross or 0.) > (score.dimensions[primary] or 0.):
            primary = "cross"
        evidence = sources[primary]
        reason = f"两侧的{_LABELS[primary]}值得对照，请核对原句"
        item = Proposal(f"{a}:{b}", a, b, round(row.rank_score, 6), [], reason, evidence["from"], evidence["to"], method=VERSION)
    return ScoredProposal(
        **vars(item), dimensions=score.dimensions, coverage_weight=score.coverage_weight, topic_weight=score.topic_weight,
        channels=list(row.channels), missing=missing, s=score.s, s_topic=score.s_topic, x=score.x, sources=sources,
    )
