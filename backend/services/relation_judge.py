"""关系判断只有一次、小批量、明示过模型和材料的调用。模型给的是可撤回的建议。"""

from dataclasses import dataclass

from domain.model_profiles import ModelProfiles
from domain.ports import LLMClient
from domain.relation_judge import MAX_PAIRS, SYSTEM, Finding, Selection, findings, materials
from domain.semantic import Interpretation
from services.ask_json import ask_json
from services.drafts import Drafts
from services.errors import AnalysisValidationError, ConflictError, ContextBudgetExceeded
from services.operations import Settle
from services.relation_service import Proposal, RelationPreview
from services.semantic_service import SemanticService
from services.tokens import CharTokenEstimator


@dataclass(frozen=True)
class Suggestion:
    proposal_id: str
    idea: Interpretation
    strength: float | None


@dataclass(frozen=True)
class Item:
    proposal_id: str
    reason: str
    relations: list[Suggestion]


@dataclass(frozen=True)
class Judgment:
    draft_id: str
    revision: str
    total: int
    judged: int
    calls: int
    items: list[Item]


_completed: Drafts[Judgment] = Drafts()


class RelationJudge:
    def __init__(self, semantic: SemanticService, profiles: ModelProfiles, client: LLMClient):
        self.semantic = semantic
        self.profiles = profiles
        self.client = client

    async def analyze(
        self, region_id: str, draft_id: str, proposal_ids: list[str],
        model_profile_id: str, expected_version: int, settle: Settle,
    ) -> Judgment:
        profile = self.profiles.for_task("relation")
        if not profile or profile.id != model_profile_id or self.profiles.version != expected_version:
            raise ConflictError("关系判断使用的模型已改动，请重新核对再发送", "profiles_changed")
        if not 1 <= len(proposal_ids) <= MAX_PAIRS or len(set(proposal_ids)) != len(proposal_ids):
            raise ValueError(f"每次请选择 1 至 {MAX_PAIRS} 对不同的候选")
        original = self.semantic.drafts.find(region_id, draft_id)
        chosen = await self.semantic.proposals(region_id, draft_id, proposal_ids)
        # 一对节点可能有多种已有解释，各自的提案编号都不同，仍只能作为一对送审。
        if len({frozenset((item.from_id, item.to_id)) for item in chosen}) != len(chosen):
            raise ValueError("同一对节点只需选择一次")
        pairs = [Selection(p.id, p.from_evidence, p.to_evidence) for p in chosen]
        if profile.settings.provider == "fake":
            rows = [Finding(pair.id, False, "离线演示不会代你判断，请对照原话选择联系", []) for pair in pairs]
            calls = 0
        else:
            if "structured" not in profile.capabilities:
                raise ValueError("请为关系判断选择支持结构化输出的模型")
            if not profile.settings.ready:
                raise ValueError("请先补齐关系判断所用模型的密钥")
            batch = materials(pairs)
            estimate = CharTokenEstimator().estimate_messages([
                {"role": "system", "content": SYSTEM}, {"role": "user", "content": batch},
            ])
            if estimate > (profile.input_budget or 16_000):
                raise ContextBudgetExceeded("这批材料超过关系模型的输入预算，请少选几对或调整模型设置")
            # 请求号在 Operations.run 中已提交。等待外部回答期间不持有读事务。
            await self.semantic.unit_of_work.rollback()
            try:
                rows = findings(pairs, await ask_json(self.client, SYSTEM, batch))
            except AnalysisValidationError:
                rows = findings(pairs, {})
            calls = 1
            # 不发布在等待期间已经作废的建议。
            await self.semantic.proposals(region_id, draft_id, proposal_ids)
        proposals, items = _suggestions(rows)
        key = self.semantic.remember(region_id, RelationPreview(original.revision, eligible=0, items=proposals))
        result = Judgment(key, original.revision, len(pairs), sum(row.judged for row in rows), calls, items)
        _completed.keep(region_id, key, result)
        await settle(key)
        return result

    async def recall(self, region_id: str, key: str | None) -> Judgment:
        self.semantic.drafts.recall(region_id, key)
        return _completed.recall(region_id, key)

    async def evidence(self, region_id: str, result: Judgment) -> dict[str, Proposal]:
        ids = [label.proposal_id for item in result.items for label in item.relations]
        if not ids:
            return {}
        proposals = await self.semantic.proposals(region_id, result.draft_id, ids)
        return {p.id: p for p in proposals}


def _suggestions(rows: list[Finding]) -> tuple[list[Proposal], list[Item]]:
    """每种解释都有自己的编号。保留时只关联该条引用的片段，不混入别条。"""
    proposals, items = [], []
    for index, row in enumerate(rows, 1):
        labels = []
        for ordinal, label in enumerate(row.labels, 1):
            key = f"p{index}-{ordinal}"
            idea = label.idea
            proposals.append(Proposal(
                key, idea.from_id, idea.to_id, 0, [], idea.reason, label.left, label.right, method="model-v1",
            ))
            labels.append(Suggestion(key, idea, label.strength))
        items.append(Item(row.id, row.reason, labels))
    return proposals, items
