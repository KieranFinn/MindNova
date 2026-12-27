"""知识层级、关系网的持久状态。探索路径仍用真实的归属和 node_layouts。"""
from dataclasses import asdict, dataclass, field, replace
from typing import Literal, Protocol

ViewName = Literal["hierarchy", "network"]
Template = Literal["all", "study", "cause", "debate", "community", "analogy"]


@dataclass(frozen=True)
class TopicGroup:
    id: str
    name: str
    # 下级组和真实节点的编号不重叠。一个成员只出现一次。
    members: list[str]
    # 用户采纳建议时只保存出处，不复制消息
    refs: dict[str, str] = field(default_factory=dict)
    reasons: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Parent:
    id: str
    parent: str
    child: str
    score: float
    direct: bool
    similarity: float | None = None


@dataclass(frozen=True)
class GraphView:
    region_id: str
    view: ViewName
    version: int = 0
    template: Template = "all"
    primary: list[Parent] = field(default_factory=list)
    pinned: dict[str, str | None] = field(default_factory=dict)
    groups: list[TopicGroup] = field(default_factory=list)
    positions: dict[str, tuple[float, float]] = field(default_factory=dict)
    roots: list[str] = field(default_factory=list)

    def outline(self) -> dict:
        return {
            "view": self.view, "version": self.version, "template": self.template,
            "primary": [asdict(edge) for edge in self.primary], "pinned": self.pinned,
            "groups": [asdict(group) for group in self.groups], "roots": self.roots,
        }

    def refers(self, node: str) -> bool:
        return (
            node in self.pinned or node in self.pinned.values()
            or any(node in (edge.parent, edge.child) for edge in self.primary)
            or any(node in group.members for group in self.groups)
        )

    def without(self, removed: set[str], edges: set[str] | None = None) -> "GraphView":
        """删除或撤回节点、撤下一条主边时，同步清理受影响的视图。不会自动另选父节点。"""
        lost = [item for item in self.primary if item.id in (edges or ())
                or item.parent in removed or item.child in removed]
        children = {item.child for item in lost}
        roots = sorted((set(self.roots) | children) - removed)
        pinned = {key: value for key, value in self.pinned.items()
                  if key not in removed and key not in children and value not in removed}
        primary = [item for item in self.primary if item.child not in children]
        groups = supported_groups(pruned_groups(self.groups, removed), primary)
        return replace(
            self, primary=primary, roots=roots, pinned=pinned, groups=groups,
            positions={key: point for key, point in self.positions.items() if key not in removed},
        )


def pruned_groups(groups: list[TopicGroup], removed: set[str]) -> list[TopicGroup]:
    """只剩一个成员的组解散，留下的成员提到上一层。"""
    if not removed or not groups:
        return groups
    children = {group.id: group.members for group in groups}

    def expand(key: str) -> list[str]:
        if key in removed:
            return []
        if key not in children:
            return [key]
        members = [sub for child in children[key] for sub in expand(child)]
        return [key] if len(members) >= 2 else members

    result = []
    for group in groups:
        remaining = [child for key in group.members for child in expand(key)]
        if len(remaining) >= 2:
            result.append(replace(group, members=remaining))
    return result


def supported_groups(groups: list[TopicGroup], primary: list[Parent]) -> list[TopicGroup]:
    """证据覆盖的是整棵子树。节点脱离后不再列出它的出处，成员变化后旧解释失效。"""
    children = {group.id: group.members for group in groups}
    for edge in primary:
        children.setdefault(edge.parent, []).append(edge.child)
    virtual = {group.id for group in groups}

    def current(group: TopicGroup) -> TopicGroup:
        if not group.refs and not group.reasons:
            return group
        reached = set()
        stack = list(group.members)
        while stack:
            key = stack.pop()
            if key not in reached:
                reached.add(key)
                stack.extend(children.get(key, ()))
        real = reached - virtual
        if real == group.refs.keys() and group.reasons.keys() <= real:
            return group
        refs = {key: value for key, value in group.refs.items() if key in real}
        return replace(group, refs=refs, reasons={})

    return [current(group) for group in groups]


class ViewRepository(Protocol):
    async def get(self, region_id: str, view: ViewName) -> GraphView: ...
    async def save(self, state: GraphView) -> None: ...
