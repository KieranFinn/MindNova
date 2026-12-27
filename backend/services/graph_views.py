"""可撤销的展示层操作。选父和分组从不调用真实起点的抽象写入口。"""
import uuid
from dataclasses import asdict, dataclass, replace

from domain.evidence import revision_of
from domain.group_suggestions import MAX_SIZE
from domain.graph_view import GraphView, Parent, Template, TopicGroup, ViewName, ViewRepository, supported_groups
from domain.history import StepKind, positions_data
from domain.operation import fingerprint_of
from domain.ports import History, MessageRepository, NodeRepository, RegionRepository, RelationRepository
from domain.semantic import Originals
from domain.topic_forest import Circle, choose_parents, classify
from domain.topic_groups import validate_groups
from services.discovery_service import DiscoveryService
from services.drafts import Drafts
from services.errors import ConflictError, NotFoundError


@dataclass(frozen=True)
class TreePreview:
    id: str
    revision: str
    state: GraphView
    secondary: list[Parent]
    scope: list[str]
    note: str = ""


def check_version(state: GraphView, expected_version: int) -> None:
    if expected_version != state.version:
        raise ConflictError("这张图刚刚有变化，请刷新后再试", "view_changed")


def check_groups(groups: list[TopicGroup], nodes: set[str], primary: list[Parent]) -> None:
    validate_groups(groups, nodes)
    nested = {edge.child for edge in primary}
    if any(nested.intersection(group.members) for group in groups):
        raise ConflictError("下级主题会随上级一起分组，请选择整棵子树或先把它设为独立主题", "split_subtree")


class GraphViews:
    def __init__(
        self, regions: RegionRepository, nodes: NodeRepository, relations: RelationRepository,
        messages: MessageRepository, views: ViewRepository, drafts: Drafts[TreePreview], history: History,
    ):
        self.regions = regions
        self.nodes = nodes
        self.relations = relations
        self.messages = messages
        self.views = views
        self.drafts = drafts
        self.history = history

    async def read(self, region: str, view: ViewName, lock: bool = False) -> GraphView:
        if not await self.regions.get_by_id(region, for_update=lock):
            raise NotFoundError("区域已被删除")
        return await self.views.get(region, view)

    async def _snapshot(self, region: str, state: GraphView, scope: list[str] | None):
        available = {n.id: n.title for n in await self.nodes.get_by_region(region) if not n.virtual}
        keys = set(available) if scope is None else set(scope)
        if not keys or not keys <= available.keys() or (scope and len(keys) != len(scope)):
            raise ValueError("请选择当前区域的正式节点，每个节点只选一次")
        relations = [
            item for item in await self.relations.get_by_region(region)
            if item.kind == "hierarchy" and item.status == "active" and {item.from_id, item.to_id} <= keys
        ]
        ends = {node for item in relations for node in (item.from_id, item.to_id)}
        messages = await self.messages.get_by_nodes(sorted(ends)) if ends else []
        originals = Originals(keys, messages)
        edges = [(item.id, item.from_id, item.to_id) for item in relations
                 if originals.covers(item.from_id, item.to_id, item.refs)]
        revision = fingerprint_of({
            "nodes": available, "edges": sorted(edges), "view": state.version, "scope": sorted(keys),
            "versions": {edge.id: edge.version for edge in relations}, "sources": revision_of([], messages),
        })
        return keys, available, edges, revision

    async def preview(
        self, region: str, pins: dict[str, str | None] | None, threshold: float, scope: list[str] | None,
        discovery: DiscoveryService | None = None,
    ) -> TreePreview:
        state = await self.read(region, "hierarchy")
        keys, titles, edges, revision = await self._snapshot(region, state, scope)
        locked = pins if pins is not None else {k: p for k, p in state.pinned.items() if k in keys and (p is None or p in keys)}
        similarities = {}
        note = ""
        if discovery and edges:
            ends = {key for _, a, b in edges for key in (a, b)}
            if len(ends) > MAX_SIZE:
                raise ValueError(f"向量一次最多比较 {MAX_SIZE} 个节点，请缩小范围，或使用已确认的包含关系")
            if discovery.embedding is not None:
                scores = await discovery.analyze(region, ends)
                for item, a, b in edges:
                    score = scores.get(tuple(sorted((a, b))))
                    if score and score.s is not None:
                        similarities[item] = score.s
            if len(similarities) < len(edges):
                note = f"{len(edges) - len(similarities)} 条关系缺少向量支持，已按包含关系和直接性计算。"
        try:
            choices = classify(keys, edges, similarities)
            selected = choose_parents(keys, choices, threshold, locked, {edge.id for edge in state.primary})
        except Circle as error:
            raise ConflictError("包含关系成环：" + " → ".join(titles.get(k, k) for k in error.path), "hierarchy_cycle") from error
        by_id = {edge.id for edge in selected}
        remaining = [edge for edge in choices if edge.id not in by_id]
        roots = sorted(keys - {edge.child for edge in selected})
        changed = replace(state, primary=selected, pinned=locked, roots=roots)
        draft = TreePreview(str(uuid.uuid4()), revision, changed, remaining, sorted(keys), note)
        return self.drafts.keep(region, draft.id, draft)

    async def apply(self, region: str, version: int, draft_id: str) -> GraphView:
        state = await self.read(region, "hierarchy", True)
        check_version(state, version)
        draft = self.drafts.find(region, draft_id)
        try:
            keys, titles, _, revision = await self._snapshot(region, state, draft.scope)
        except ValueError as error:
            raise ConflictError("预览中的节点已变动，请重新生成分类树", "view_changed") from error
        if draft.revision != revision:
            raise ConflictError("可用节点或包含关系有变化，请重新生成分类树", "view_changed")
        primary, pinned = list(draft.state.primary), dict(draft.state.pinned)
        # 局部调整只替换选中子节点的入边，其他节点保持原样。
        primary += [edge for edge in state.primary if edge.child not in keys]
        pinned.update({k: p for k, p in state.pinned.items() if k not in keys})
        roots = sorted(set(titles) - {edge.child for edge in primary})
        check_groups(state.groups, set(titles), primary)
        return await self.save(replace(state, primary=primary, pinned=pinned, roots=roots), "view_tree")

    async def change(
        self, region: str, view: ViewName, version: int, positions: dict[str, tuple[float, float]] | None = None,
        groups: list[TopicGroup] | None = None, template: Template | None = None, tidy: bool = False,
    ) -> GraphView:
        state = await self.read(region, view, True)
        check_version(state, version)
        if sum([positions is not None, groups is not None, template is not None, tidy]) != 1:
            raise ValueError("每次只修改位置、分组或模板中的一项")
        if tidy:
            return await self.save(replace(state, positions={}), "view_tidy")
        if template is not None:
            if view != "network":
                raise ValueError("只有关系网可以切换网状模板")
            return await self.save(replace(state, template=template), "view_tree")
        nodes = {n.id for n in await self.nodes.get_by_region(region) if not n.virtual}
        if groups is not None:
            if view != "hierarchy":
                raise ValueError("请在知识层级里编辑主题组")
            check_groups(groups, nodes, state.primary)
            old = {g.id: g for g in state.groups}
            # 只改组名时保留出处。修改成员后不能把原先的证据套在新成员上。
            preserved = []
            for group in groups:
                known = old.get(group.id)
                if known and known.members == group.members:
                    group = replace(group, refs=known.refs, reasons=known.reasons if known.name == group.name else {})
                preserved.append(group)
            return await self.save(replace(state, groups=preserved), "group")
        if not positions or not positions.keys() <= nodes:
            raise ValueError("只能移动本区域中已有的正式节点")
        return await self.save(replace(state, positions=state.positions | positions), "view_move", positions)

    async def save(self, state: GraphView, kind: StepKind, delta: dict | None = None) -> GraphView:
        if kind in ("group", "view_tree"):
            state = replace(state, groups=supported_groups(state.groups, state.primary))
        new = replace(state, version=state.version + 1)
        data = {"view": state.view, "version": new.version}
        if kind == "view_move":
            data.update(positions_data(delta or {}))
        elif kind != "view_tidy":
            data.update(new.outline())
        await self.history.record(new.region_id, kind, **data)
        await self.views.save(new)
        return new
