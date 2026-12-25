"""预览只在本次引擎运行期间有效。界面采用时只传编号，不能手动指定父主题。"""

import uuid
from dataclasses import dataclass

from domain.abstraction import Abstraction
from domain.node import Node
from services.analysis_service import AnalysisService
from services.errors import ConflictError, assert_unlocked
from services.node_service import NodeService


@dataclass(frozen=True)
class Draft:
    id: str | None
    # 采用后各节点的编号，先是上层，后面依次是建议的方向。预览时就定下，界面点“采用”的那一刻就能画出来
    node_ids: list[str]
    roots: list[Node]
    proposal: Abstraction


class AbstractionDrafts:
    def __init__(self):
        self.pending: dict[str, Draft] = {}

    async def preview(self, region_id: str, nodes: NodeService, analysis: AnalysisService) -> Draft:
        roots = await nodes.roots(region_id)
        for root in roots:
            assert_unlocked(root)  # 反正采用不了，先说，别白花钱
        proposal = await analysis.abstract_roots(roots)
        self.pending.pop(region_id, None)
        titles = [proposal.parent, *proposal.siblings] if proposal.parent else []
        draft = Draft(str(uuid.uuid4()) if proposal.parent else None, [str(uuid.uuid4()) for _ in titles], roots, proposal)
        if draft.id:
            # 每个区域只保留最近的预览，不缓存对话正文。
            if len(self.pending) >= 16:
                self.pending.pop(next(iter(self.pending)))
            self.pending[region_id] = draft
        return draft

    async def apply(self, region_id: str, draft_id: str, nodes: NodeService) -> Node:
        draft = self.pending.get(region_id)
        if not draft or draft.id != draft_id:
            raise ConflictError("预览已失效，请重新抽象")
        parent = await nodes.apply_abstraction(region_id, draft.roots, draft.proposal, draft.node_ids)
        if self.pending.get(region_id) is draft:
            del self.pending[region_id]
        return parent
