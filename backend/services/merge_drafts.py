"""融合前挑内容的草稿。"""

import uuid
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Iterator

from domain.merge import Option
from domain.model_profiles import ModelProfiles
from services.drafts import Drafts
from services.errors import ConflictError


@dataclass(frozen=True)
class MergeRecipient:
    """仅保留授权所需的配置标识与展示信息，草稿不保存密钥。"""

    profile_id: str
    version: int
    profile_name: str
    label: str
    offline: bool
    remote: bool
    ready: bool

    @classmethod
    def from_profiles(cls, profiles: ModelProfiles) -> "MergeRecipient":
        profile = profiles.for_task("merge")
        assert profile is not None
        model = profile.settings
        offline = model.provider == "fake"
        return cls(
            profile.id, profiles.version, profile.name, model.recipient, offline, not offline and not model.is_local,
            model.ready and "structured" in profile.capabilities,
        )


@dataclass(frozen=True)
class MergeDraft:
    region_id: str
    source_ids: tuple[str, str]
    # 打开时两边聊到了哪里。之后又变了，就不能拿旧的来融合
    revision: str
    options: list[Option]
    # 每个来源共几轮、模型读了几轮。本地摘录总是读全部
    turns: dict[str, tuple[int, int]]
    recipient: MergeRecipient
    id: str = field(default_factory=lambda: str(uuid.uuid4()))


class MergeDrafts(Drafts[MergeDraft]):
    @contextmanager
    def using(self, region_id: str, draft_id: str) -> Iterator[MergeDraft]:
        """两个窗口可各自选材料，但同一个来源不能同时付费生成两个结果。"""
        # 沿用草稿的 busy 标记；检查到占用之间没有 await，停止或失败时由父类一并释放。
        # 不等待、不合并不同的意图。先提交的若成功，另一组必须等消解后重选。
        with super().using(region_id, draft_id) as draft:
            for key, other in self.kept.items():
                if key == draft_id or not other.busy or other.region_id != region_id:
                    continue
                if not set(draft.source_ids).isdisjoint(other.value.source_ids):
                    raise ConflictError("另一份融合正在使用这里的来源。本次未调用模型，请稍后再试", "merge_source_busy")
            yield draft
