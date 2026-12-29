from dataclasses import dataclass
from datetime import datetime
from typing import Literal, TypedDict

MessageRole = Literal["user", "assistant", "system"]
MessageStatus = Literal["generating", "completed", "interrupted", "failed"]

# 离线演示的回答都以这句结尾。它只是把问题重复一遍，不能拿来说明两个节点有关
OFFLINE_NOTE = "这是离线演示的占位内容，不是大模型的回答。在「设置」里接入模型后，就能得到真正的回答。"


class LLMMessage(TypedDict):
    role: MessageRole
    content: str


@dataclass(frozen=True)
class MessageHit:
    """在当前归属里定位原消息。搜索不返回上下文、草稿或图示数据。"""
    node_id: str
    message_id: str
    region_id: str | None
    region_name: str | None
    title: str
    seq: int
    role: str
    before: str
    match: str
    after: str
    start: int
    node_created_at: datetime


@dataclass(frozen=True)
class ContextTrace:
    """一条回答的“小票”：生成它的时候，模型到底看到了什么。

    只记数量和 ID，不复制正文，这样界面能如实展示，测试也能直接断言。
    """

    own_messages: int = 0
    inherited_messages: int = 0
    summarized_nodes: tuple[str, ...] = ()
    knowledge_ids: tuple[str, ...] = ()
    # 带上了哪几次融合的摘要
    merge_ids: tuple[str, ...] = ()
    # 估算占了多少、上限多少。以前的小票没有记，就是空，不能当成零
    used: int | None = None
    limit: int | None = None
    # 较早内容没能全带上的节点：连摘要也放不下，或者摘要只放得下一部分
    shortened: tuple[str, ...] = ()
    # 胶囊本轮手动勾选的参考卡。旧回答和普通提问均为空，不能据此再次读取卡片。
    reference_ids: tuple[str, ...] = ()
    # 本轮显式指定的追问目标。编号与修订号只在本地使用。
    figure_id: str | None = None
    figure_revision: int | None = None
    study_seqs: tuple[int, ...] = ()
    study_cutoff: int | None = None
    study_policy: int | None = None
    knowledge_versions: tuple[int, ...] = ()
    # 核对发送范围，只留版本、字符区间、接收对象和代价等元数据，不复制资料。
    audit: dict | None = None
    # 中断后重试保留原排除，不把限制材料重新交出去。仅服务端读取。
    restrictions: dict | None = None


@dataclass(frozen=True)
class Message:
    id: str
    node_id: str
    role: MessageRole
    content: str
    created_at: datetime
    seq: int = 0
    status: MessageStatus = "completed"
    request_id: str | None = None
    context: ContextTrace | None = None

    def __post_init__(self):
        if not self.id or not self.id.strip():
            raise ValueError("Message id cannot be empty")
        if not self.node_id or not self.node_id.strip():
            raise ValueError("Message must belong to a node")
        if self.role not in ("user", "assistant", "system"):
            raise ValueError(f"Invalid message role: {self.role}")
        if not self.content.strip() and not (
            self.role == "assistant" and self.status in ("generating", "interrupted", "failed")
        ):
            raise ValueError("Message content cannot be empty")
        if self.seq < 0:
            raise ValueError("Message seq cannot be negative")


def format_messages(messages: list[Message]) -> list[LLMMessage]:
    return [LLMMessage(role=message.role, content=message.content) for message in messages]
