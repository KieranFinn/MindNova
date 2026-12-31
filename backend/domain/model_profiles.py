"""单次请求里的模型配置快照。只记任务的显式选择，未指定的跟随当前对话。"""

import re
from dataclasses import dataclass, field, replace
from types import MappingProxyType
from typing import Literal, Mapping, get_args

from domain.model_settings import ModelSettings

Capability = Literal["chat", "stream", "structured", "embedding"]
IntentSource = Literal["local", "api"]
Task = Literal["chat", "summary", "intent", "nodeContext", "illustration", "practice", "coach", "abstract", "followUps", "report", "merge", "relation", "diagram", "embedding"]
CAPABILITIES = get_args(Capability)
TASKS = get_args(Task)
CHAT: tuple[Capability, ...] = ("chat", "stream", "structured")
MAX_PROFILES = 32
ID = r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$"
Effort = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]


@dataclass(frozen=True)
class ChatChoice:
    """模板内按型号记住的正式对话偏好，不携带连接凭据。"""
    model: str
    effort: Effort | None = None
    input_budget: int | None = None
    context_window: int | None = None
    max_output_tokens: int | None = None

    def __post_init__(self):
        if not isinstance(self.model, str) or not self.model.strip() or len(self.model) > 200 or not self.model.isprintable():
            raise ValueError("请检查对话型号")
        if self.effort is not None and self.effort not in get_args(Effort):
            raise ValueError("请检查思考程度")
        for limit in (self.context_window, self.max_output_tokens):
            if limit is not None and (type(limit) is not int or not 0 < limit < 2**53):
                raise ValueError("请检查模型窗口或输出上限")
        if self.input_budget is not None and (type(self.input_budget) is not int or not 128 <= self.input_budget <= 2_000_000):
            raise ValueError("输入预算应在 128 至 2,000,000 之间")


def required(task: Task) -> Capability:
    if task == "embedding":
        return "embedding"
    return "chat" if task in ("chat", "summary") else "structured"


@dataclass(frozen=True)
class ModelProfile:
    id: str
    name: str
    settings: ModelSettings
    # 旧配置未单设时，沿用原有的上下文与报告预算。
    input_budget: int | None = None
    output_limit: int | None = None
    capabilities: tuple[Capability, ...] = CHAT
    verified: tuple[Capability, ...] = ()
    chat_choices: tuple[ChatChoice, ...] = ()

    def __post_init__(self) -> None:
        if len(self.chat_choices) > 64 or len({c.model for c in self.chat_choices}) != len(self.chat_choices):
            raise ValueError("对话偏好记录无效")
        if not re.fullmatch(ID, self.id):
            raise ValueError("模型编号格式不正确")
        if not self.name.strip() or len(self.name) > 64:
            raise ValueError("请填写不超过 64 个字的模板名称")
        if self.input_budget is not None and (type(self.input_budget) is not int or not 128 <= self.input_budget <= 2_000_000):
            raise ValueError("输入预算应在 128 至 2,000,000 之间")
        if self.output_limit is not None and (type(self.output_limit) is not int or not 1 <= self.output_limit <= 2_000_000):
            raise ValueError("输出上限应在 1 至 2,000,000 之间")
        if not self.capabilities or len(set(self.capabilities)) != len(self.capabilities):
            raise ValueError("请至少选择一种能力，并去掉重复项")
        # 旧连接和导入模板也按任务请求 JSON。能力声明不等于接口已通过测试。
        if "chat" in self.capabilities and "structured" not in self.capabilities:
            object.__setattr__(self, "capabilities", (*self.capabilities, "structured"))
        if not set(self.capabilities) <= set(CAPABILITIES) or not set(self.verified) <= set(self.capabilities):
            raise ValueError("模型能力不正确")
        if "embedding" in self.capabilities and (self.settings.provider != "openai" or not self.settings.is_local):
            raise ValueError("向量只允许使用本机的模型服务")
        if "chat" not in self.capabilities and self.capabilities != ("embedding",):
            raise ValueError("只有本机向量连接可以单独使用，其他连接需要对话能力")

    def connection(self) -> ModelSettings:
        return replace(self.settings, use_stream="stream" in self.capabilities, output_limit=self.output_limit)

    @property
    def choice(self) -> ChatChoice | None:
        return self.chat_choices[0] if self.chat_choices else None

    def for_chat(self) -> "ModelProfile":
        # 独立分配的任务仍拿原模板。只有对话与跟随它的任务使用刚选的型号。
        if not self.choice or self.choice.model == self.settings.model:
            return self
        return replace(self, settings=replace(self.settings, model=self.choice.model), verified=())

    def available_input(self) -> int | None:
        window = self.choice.context_window if self.choice else None
        if not window:
            return None
        reserve = self.output_limit or max(1, min(8192, window // 8))
        return window - reserve

    def default_budget(self, fallback: int) -> int:
        limit = self.available_input()
        budget = self.input_budget or fallback
        return min(budget, limit) if limit is not None else budget


@dataclass(frozen=True)
class ModelProfiles:
    profiles: tuple[ModelProfile, ...]
    default_id: str = "default"
    tasks: Mapping[Task, str] = field(default_factory=dict)
    version: int = 0
    locked: bool = False
    problem: str | None = None
    # 旧配置未选来源，延用当前本机选择。显式分配与任务、模型版本一起原子保存。
    intent_source: IntentSource | None = None

    def __post_init__(self) -> None:
        if not 1 <= len(self.profiles) <= MAX_PROFILES:
            raise ValueError(f"最多保存 {MAX_PROFILES} 套模型")
        if type(self.version) is not int or self.version < 0:
            raise ValueError("模型设置版本无效")
        if self.intent_source not in (None, "local", "api"):
            raise ValueError("意图识别模型来源无效")
        object.__setattr__(self, "tasks", MappingProxyType(dict(self.tasks)))
        if len({p.id for p in self.profiles}) != len(self.profiles):
            raise ValueError("模板编号重复")
        if len({p.name.casefold() for p in self.profiles}) != len(self.profiles):
            raise ValueError("已有同名模板，请换个名字")
        default = self.find(self.default_id)
        if default is None or "chat" not in default.capabilities:
            raise ValueError("默认模型必须能对话")
        for task, profile_id in self.tasks.items():
            profile = self.find(profile_id)
            if task not in TASKS or not profile or required(task) not in profile.capabilities:
                raise ValueError("这个模型缺少任务需要的能力，请先更改分配")

    @classmethod
    def single(cls, settings: ModelSettings, locked: bool = False, problem: str | None = None) -> "ModelProfiles":
        return cls((ModelProfile("default", "原有设置", settings),), locked=locked, problem=problem)

    def find(self, profile_id: str) -> ModelProfile | None:
        return next((profile for profile in self.profiles if profile.id == profile_id), None)

    @property
    def chat_template(self) -> ModelProfile:
        profile = self.find(self.tasks.get("chat", self.default_id))
        assert profile is not None
        return profile

    @property
    def chat(self) -> ModelProfile:
        return self.chat_template.for_chat()

    def answer(self, fallback: int) -> ModelProfile:
        profile = self.chat
        if not profile.choice:
            return profile
        budget = profile.choice.input_budget or profile.default_budget(fallback)
        return replace(profile, input_budget=budget)

    def for_task(self, task: Task) -> ModelProfile | None:
        if task not in TASKS:
            raise ValueError("不认识这项任务")
        if task == "chat":
            return self.chat
        if profile_id := self.tasks.get(task):
            return self.find(profile_id)
        return None if task in ("embedding", "nodeContext", "coach") else self.chat

    def with_profile(self, profile: ModelProfile) -> "ModelProfiles":
        if self.find(profile.id):
            return replace(self, profiles=tuple(profile if p.id == profile.id else p for p in self.profiles))
        return replace(self, profiles=(*self.profiles, profile))
