"""先选完整子树，后按叶子的平均距离归组。建议没有节点、阅读或删除权限。"""
import re
import uuid
from collections import defaultdict
from dataclasses import dataclass, field, replace

from domain.graph_view import GraphView, TopicGroup
from domain.topic_groups import Cluster, Clustering

MAX_SIZE = 160
FILLER = frozenset("为何 如何 何时 何使 使用 通过 怎样 这样 主要 哪些 什么 么样 需要 解释 请用 请问 描述 分析 给出 讨论 总结".split())


def useful(term: str) -> bool:
    return term not in FILLER


GENERIC = {"知识", "相关内容", "内容", "主题", "研究主题", "学习", "未命名", "知识点", "其他", "共同主题", "其他内容", "综合", "方法", "讨论", "相关知识"}


@dataclass(frozen=True)
class Passage:
    message_id: str
    text: str


@dataclass(frozen=True)
class Suggestion:
    id: str
    members: list[str]
    leaves: list[str]
    depth: int
    distance: float
    final: bool
    terms: list[str]
    name: str = ""
    reasons: dict[str, str] = field(default_factory=dict)
    warning: str = ""
    excluded: list[str] = field(default_factory=list)


def clean_name(raw: object) -> str:
    value = raw.strip() if isinstance(raw, str) else ""
    key = re.sub(r"[\W_\d]+", "", value)
    if not key or key in GENERIC or len(value) > 40 or not value.isprintable():
        raise ValueError("请用 40 字以内的具体主题命名")
    return value


def branches(state: GraphView, nodes: set[str], selection: list[str] | None) -> dict[str, Cluster]:
    # 不能把一棵分类子树的上级和下级分到两个组。已有组也不被覆盖。
    children = defaultdict(list)
    for edge in state.primary:
        children[edge.parent].append(edge.child)
    free = nodes - {e.child for e in state.primary} - {m for g in state.groups for m in g.members}
    if selection is not None and (len(set(selection)) != len(selection) or not set(selection) <= free):
        raise ValueError("请只选择未分组的上层主题，下级随它一起比较")
    result = {}
    for root in sorted(free if selection is None else selection):
        stack = [root]
        for node in stack:
            stack.extend(children[node])
        result[root] = tuple(sorted(stack))
    if sum(map(len, result.values())) > MAX_SIZE:
        raise ValueError(f"一次最多比较 {MAX_SIZE} 个节点，请缩小选择范围")
    if len(result) < 2:
        raise ValueError("请至少选择两个未分组的上层主题")
    return result


def suggestions(
    result: Clustering, trees: dict[str, Cluster], terms: dict[str, set[str]], sources: dict[str, Passage],
) -> list[Suggestion]:
    proposals = []
    for step in result.steps:
        leaves = sorted(step.left + step.right)
        if not sources.keys() >= set(leaves):
            continue
        common = set.intersection(*(terms[key] for key in leaves))
        proposals.append(Suggestion(
            str(uuid.uuid4()), [key for key in trees if key in leaves], leaves, step.depth, step.distance,
            tuple(leaves) in result.clusters, sorted(common, key=lambda word: (-len(word), word))[:4],
        ))
    return proposals


def subset(idea: Suggestion, keep: list[str], trees: dict[str, Cluster]) -> Suggestion:
    """筛选上层主题，不能拆开下级、引入新节点，或让上次已排除的证据重新进入。"""
    wanted = set(keep)
    if len(keep) < 2 or len(keep) != len(wanted) or not wanted <= set(idea.members):
        raise ValueError("每组请保留至少两个不同的原始上层主题")
    if len(keep) == len(idea.members):
        return idea
    members = [key for key in idea.members if key in wanted]
    leaves = sorted(key for root in members for key in trees[root])
    return replace(idea, members=members, leaves=leaves,
                   reasons={key: idea.reasons[key] for key in leaves if key in idea.reasons})


def selections(
    choices: list[Suggestion], ids: set[str], members: dict[str, list[str]], trees: dict[str, Cluster],
) -> list[Suggestion]:
    if not members.keys() <= ids or not ids <= {idea.id for idea in choices}:
        raise ValueError("请只调整选中的候选组")
    groups = [subset(i, members[i.id], trees) if i.id in members else i for i in choices]
    chosen = [set(i.members) for i in groups if i.id in ids]
    for index, upper in enumerate(chosen):
        for lower in chosen[:index]:
            if lower & upper and not lower < upper:
                raise ValueError("所选分组重复或仅部分重合。请保留完整子组，或取消勾选其中一组")
    return groups


def arrange(choices: list[Suggestion], names: dict[str, str], sources: dict[str, Passage]) -> list[TopicGroup]:
    """只保留被勾选的层次。上层直接引用已采纳的最大子组，不会重复展开叶子。"""
    built = []
    parentless: dict[str, set[str]] = {}
    if not names or not names.keys() <= {item.id for item in choices}:
        raise ValueError("请选择预览中的分组")
    seen = set()
    for idea in choices:
        if idea.id not in names:
            continue
        name = clean_name(names[idea.id])
        if name in seen:
            raise ValueError("所选层次有重复名称，请换一个更具体的名字")
        seen.add(name)
        selected = set(idea.members)
        rest = set(selected)
        nested = []
        for key, members in list(parentless.items()):
            if members < selected:
                nested.append(key)
                rest -= members
                del parentless[key]
        refs = {key: sources[key].message_id for key in idea.leaves}
        reasons = idea.reasons if name == idea.name else {}
        built.append(TopicGroup(idea.id, name, nested + sorted(rest), refs, reasons))
        parentless[idea.id] = selected
    return built
