"""本地意图只认识已审核的文本权重。下载和推理都不接受外部路径或任意网址。"""
from dataclasses import dataclass
from typing import Literal

Variant = Literal["Q4_K_M", "Q4_K_S"]
Command = Literal["install", "pause", "remove", "use", "configured", "unload"]
RELEASE = "f6d5376be1edb4d416d56da11e5397a961aca8ae"


@dataclass(frozen=True)
class Weight:
    variant: Variant
    size: int
    digest: str

    @property
    def name(self) -> str:
        return f"Qwen3.5-2B-{self.variant}.gguf"

    @property
    def url(self) -> str:
        return f"https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/{RELEASE}/{self.name}"


WEIGHTS = {
    w.variant: w for w in (
        Weight("Q4_K_M", 1280835840, "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223"),
        Weight("Q4_K_S", 1217757440, "56eee7b85a2023ba393c5f9a5a5e372e3645e7925a13adb4d13723fc5bc14124"),
    )
}


@dataclass(frozen=True)
class Choice:
    # 没有偏好记录才沿用原任务模型。用户选过本地后，缺少文件也不回退。
    selected: Variant | None = None
    revision: str | None = None


@dataclass(frozen=True)
class WeightState:
    variant: Variant
    size: int
    installed: bool
    partial: int


@dataclass(frozen=True)
class InferenceUsage:
    startup_ms: int
    load_ms: int
    first_ms: int
    elapsed_ms: int
    input_tokens: int
    output_tokens: int
    peak_resident: int
    peak_footprint: int
    peak_metal: int
    allocated: int = 4096
    capacity: int = 4096
    reused_tokens: int = 0


@dataclass(frozen=True)
class LocalState:
    selected: Variant | None
    revision: str | None
    choices: tuple[WeightState, ...]
    stage: Literal["idle", "downloading", "verifying", "loading", "running", "loaded"]
    target: Variant | None
    problem: str | None
    usage: InferenceUsage | None = None
    invalid: bool = False


class LocalFailure(Exception):
    """只带可显示的固定消息。底层异常可能含授权跳转地址或推理原文。"""


class ReviewInterrupted(Exception):
    """低优先级本机整理为用户操作让出序列，稍后仍可继续。"""
