"""抽象的预览。界面采用时只传编号，不能手动指定父主题。"""

import uuid
from dataclasses import dataclass

from domain.abstraction import Abstraction, ExpectedRoot
from domain.node import Node
from services.analysis_service import AnalysisService
from services.drafts import Drafts
from services.errors import ConflictError, NotFoundError
from services.node_service import NodeService


@dataclass(frozen=True)
class AbstractionDraft:
    id: str
    # 采用后各节点的编号，先是上层，后面依次是建议的方向。预览时就定下，界面点“采用”的那一刻就能画出来
    node_ids: list[str]
    roots: list[Node]
    proposal: Abstraction
    revision: str


class AbstractionDrafts(Drafts[AbstractionDraft]):
    async def preview(
        self, region_id: str, nodes: NodeService, analysis: AnalysisService, expected: list[ExpectedRoot] | None = None,
    ) -> AbstractionDraft:
        source = await nodes.abstraction_source(region_id, expected=expected)
        proposal = await analysis.abstract_roots(source.roots, source.messages)
        count = 1 + len(proposal.siblings) if proposal.parent else 0
        draft = AbstractionDraft(
            str(uuid.uuid4()), [str(uuid.uuid4()) for _ in range(count)], source.roots, proposal, source.revision,
        )
        return self.keep(region_id, draft.id, draft)

    async def recheck(self, region_id: str, draft: AbstractionDraft, nodes: NodeService) -> None:
        try:
            await nodes.abstraction_source(region_id, revision=draft.revision)
        except NotFoundError:
            # 模型返回前原区域已删除时，删除流程已清过一次，迟到的结果不能重新留在内存里。
            self.kept.pop(draft.id, None)
            raise

    async def apply(self, region_id: str, draft_id: str, nodes: NodeService) -> Node:
        try:
            with self.using(region_id, draft_id) as draft:
                return await nodes.apply_abstraction(region_id, draft.roots, draft.proposal, draft.node_ids, draft.revision)
        except ConflictError as error:
            if error.code != "draft_expired":
                raise
            raise ConflictError("预览已失效，重新抽象会再次调用模型", "preview_expired") from error
