"""上下文窗口的纯函数：决定沿途每个节点带多少原文，剩下的交给摘要。

不读库、不调模型，所以能单独测试。分配顺序来自设计文档“分支记忆”一节：
先保本轮输入，再给近期完整轮次、近祖先，最后才是远祖先。
"""

from dataclasses import dataclass
from typing import Callable, Sequence

from domain.message import Message
from domain.node_summary import NodeSummary

MessageCost = Callable[[Message], int]

# 折叠时，原文窗口里最旧的四成也一并压进摘要。
# 这样接下来几轮都不用再调一次模型去更新摘要。
KEEP_RATIO = 0.6
DIGEST_QUESTIONS = 6
DIGEST_CHARS = 40


@dataclass(frozen=True)
class WindowLimits:
    max_messages: int
    max_tokens: int


def group_turns(messages: Sequence[Message]) -> list[list[Message]]:
    """按一问一答分组，避免只带回答、不带它回答的问题。"""
    turns: list[list[Message]] = []
    for message in messages:
        if message.role == "assistant" and turns and turns[-1][-1].role == "user":
            turns[-1].append(message)
        else:
            turns.append([message])
    return turns


def plan_recent(
    segments: Sequence[Sequence[Message]],
    limits: WindowLimits,
    cost: MessageCost,
) -> list[list[Message]]:
    """从当前节点往根走，近的先拿预算；返回每个节点保留的原文。

    同一个节点内保留的原文总是连续的一段，中间不会缺一轮。
    """
    remaining = limits.max_tokens
    kept: list[list[Message]] = []
    for messages in reversed(segments):
        chosen: list[Message] = []
        for turn in reversed(group_turns(messages)):
            tokens = sum(cost(message) for message in turn)
            over_count = bool(chosen) and len(chosen) + len(turn) > limits.max_messages
            if over_count or tokens > remaining:
                break
            chosen[:0] = turn
            remaining -= tokens
        kept.append(chosen)
    kept.reverse()
    return kept


def covering_summary(
    summaries: Sequence[NodeSummary], upto_seq: int, anchor_seq: int
) -> NodeSummary | None:
    """找一条现成摘要：盖得住被省略的部分，又不越过分支锚点。

    越过锚点的摘要写进了分叉之后的内容，用了就是泄露，所以必须排除。
    """
    usable = [item for item in summaries if upto_seq <= item.through_seq <= anchor_seq]
    return min(usable, key=lambda item: item.through_seq, default=None)


def base_summary(summaries: Sequence[NodeSummary], upto_seq: int) -> NodeSummary | None:
    """没有现成的就找最近一条更早的，在它上面增量更新。"""
    earlier = [item for item in summaries if 0 < item.through_seq < upto_seq]
    return max(earlier, key=lambda item: item.through_seq, default=None)


def fold_boundary(
    visible: Sequence[Message], kept: Sequence[Message], cost: MessageCost
) -> int:
    """摘要应该写到第几条。见 KEEP_RATIO 的说明。"""
    omitted = visible[: len(visible) - len(kept)]
    boundary = omitted[-1].seq
    remaining = sum(cost(message) for message in kept)
    target = remaining * KEEP_RATIO
    for turn in group_turns(kept):
        if remaining <= target:
            break
        boundary = turn[-1].seq
        remaining -= sum(cost(message) for message in turn)
    return boundary


def digest(messages: Sequence[Message]) -> str:
    """模型摘要不可用时的摘录：只列问过什么，不替模型编结论。"""
    questions = [
        " ".join(message.content.split())[:DIGEST_CHARS]
        for message in messages
        if message.role == "user"
    ]
    if not questions:
        return ""
    skipped = len(questions) - DIGEST_QUESTIONS
    prefix = f"更早还有 {skipped} 个问题；" if skipped > 0 else ""
    return f"（摘录，未经模型整理）{prefix}此前依次问过：" + "；".join(questions[-DIGEST_QUESTIONS:])
