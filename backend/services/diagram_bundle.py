"""组成一次图解请求，并把模型的一份回复拆成画面和讲解两部分。"""
import json
import re

from anyio import to_thread

from domain.graphic_parts import PartLibrary
from domain.message import LLMMessage
from services.answer_context import AnswerModel, Material, model_input
from services.draw_prompt import drawing
from services.errors import InvalidReferenceError

_RECURRENCE = re.compile(
    r"(?:[a-zα-ω]\w{0,20}_\{?[a-z]\+1\}?|[a-z]\[[a-z]\+1\]|[a-z]\([a-z]\+1\)|"
    r"[a-z][a-z0-9]{0,20}[₀-₉ₖₙᵢₜ]₊₁)(?:=|←|:=)(?!=)", re.I)
_ITERATION = re.compile(
    r"(?:迭代|递推)\s*(?:计算|轨迹|公式|[0-9一二三四五六七八九十几多]+\s*[轮次步])|"
    r"(?:每一?[轮步次]|逐[步轮]).{0,12}(?:更新|重算|递推).{0,16}(?:初值|状态变量|变量|数值|参数|[a-z]\s*[=←])|"
    r"\b(?:iterate|iterations?)\s+(?:from|for|\d+)\b", re.I)
_STORY = ("mel", "narration", "walk")


def requires_logic(material: Material) -> bool:
    """目标问答里明确要逐次更新时，提示模型写规则。不从历史话题推断。"""
    if re.search(r"[只仅](?:需要|需|要|看|画|做)?(?:一张)?(?:静态|关系图|层级图)|不(?:需要|用|要)动态", material.question):
        return False
    text = material.question + "\n" + material.answer
    compact = re.sub(r"[ \t]|\\(?:left|right)", "", text)
    return bool(_RECURRENCE.search(compact) or _ITERATION.search(text))


def trace_steps(question: str) -> int | None:
    """只有明确的固定次数数值迭代才走轨迹写法，由本机生成时序和画面。"""
    if re.search(r"3[dD]|三维|空间模型|流程图|数组|排序|查找|矩阵|向量|仿真|每秒|每帧|可调.*(?:步数|轮数)", question):
        return None
    counts = re.findall(r"(?<![\d.])([1-9]\d?)\s*(?:次|步|轮)(?!方|幂|函数|曲线|元)", question)
    if len(counts) == 1 and int(counts[0]) <= 31 and re.search(r"[a-zA-Zα-ω]\s*(?:[=＝]|[₀-₉])|初值|递推|迭代|数列", question):
        return int(counts[0])
    return None


def usable(model: AnswerModel) -> None:
    if model.profile.settings.provider == "fake" or not model.profile.settings.ready:
        raise InvalidReferenceError("图解需要已连接的聊天模型。可以在「设置」里配置当前对话。")


def evidence_of(messages: list[LLMMessage]) -> str:
    """只用真正发送的原始问答核实数值，排除附加图形中的下标、参数和机器字段。"""
    data = json.loads(messages[1]["content"])
    return "\n".join(text for turn in [*data["history"], data["target"]] for text in turn.values())


async def drawing_request(material: Material, model: AnswerModel, library: PartLibrary | None, *,
                          rebuild: bool = False) -> tuple[list[LLMMessage], dict, int | None]:
    """返回要发送的内容、本机部件和固定迭代次数。"""
    need_logic = rebuild or requires_logic(material)
    count = trace_steps(material.question) if need_logic else None
    parts = await to_thread.run_sync(library.snapshot) if library and not count else {}
    prompt = drawing(need_logic=need_logic, parts=bool(parts), count=count)
    extra = {"parts": {key: value["label"] for key, value in parts.items()}} if parts else {}
    return model_input(material, model.profile, prompt, extra), parts, count


def separate(raw: dict) -> tuple[dict, object]:
    """把画面和讲解分开。讲解缺了或写在别处都不影响画面。"""
    drawing = dict(raw)
    if isinstance(drawing.get("figure"), dict):
        drawing = {**drawing, **drawing.pop("figure")}
    story = [drawing.pop(k) for k in _STORY if k in drawing]
    if not story and {"given", "aim"} & drawing.keys():
        story = [{k: drawing.pop(k) for k in ("given", "aim", "steps", "rules") if k in drawing}]
    return drawing, story[0] if story else None
