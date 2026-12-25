"""抽象的预览。界面采用时只传编号，不能手动指定父主题。"""

import uuid
from dataclasses import dataclass

from domain.abstraction import Abstraction
from domain.node import Node
from services.analysis_service import AnalysisService
from services.drafts import Drafts
from services.errors import ConflictError, assert_unlocked
from services.node_service import NodeService


@dataclass(frozen=True)
class AbstractionDraft:
    id: str
    # 采用后各节点的编号，先是上层，后面依次是建议的方向。预览时就定下，界面点“采用”的那一刻就能画出来
    node_ids: list[str]
    roots: list[Node]
    proposal: Abstraction


class AbstractionDrafts(Drafts[AbstractionDraft]):
    async def preview(self, region_id: str, nodes: NodeService, analysis: AnalysisService) -> AbstractionDraft:
        roots = await nodes.roots(region_id)
        for root in roots:
            assert_unlocked(root)  # 反正采用不了，先说，别白花钱
        proposal = await analysis.abstract_roots(roots)
        count = 1 + len(proposal.siblings) if proposal.parent else 0
        draft = AbstractionDraft(str(uuid.uuid4()), [str(uuid.uuid4()) for _ in range(count)], roots, proposal)
        return self.keep(region_id, draft.id, draft)

    async def apply(self, region_id: str, draft_id: str, nodes: NodeService) -> Node:
        try:
            with self.using(region_id, draft_id) as draft:
                return await nodes.apply_abstraction(region_id, draft.roots, draft.proposal, draft.node_ids)
        except ConflictError as error:
            raise ConflictError("预览已失效，请重新抽象") from error if error.code else error
