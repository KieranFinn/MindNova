"""一份响应内分离绘图、讲解与题目路径，逐层核验后才能提交。"""
import json
import re

from anyio import to_thread

from domain.casewalk import WalkError
from domain.figure_review import issues, original_decisions, outline, parameters
from domain.figures import Figure
from domain.graphic_parts import PartLibrary
from domain.practice_case import Task
from services.answer_context import AnswerModel, Material
from services.errors import InvalidReferenceError
from services.learning import lesson_input
from services.learning_prompt import FRAME_PLAN
from services.machine_prompt import LOGIC
from services.scene_prompt import REVIEW_PROMPT, SCENE_PROMPT, combined_case
from services.trace_prompt import TRACE_PROMPT, trace_steps


_RECURRENCE = re.compile(
    r"(?:[a-zα-ω]\w{0,20}_\{?[a-z]\+1\}?|[a-z]\[[a-z]\+1\]|[a-z]\([a-z]\+1\)|"
    r"[a-z][a-z0-9]{0,20}[₀-₉ₖₙᵢₜ]₊₁)(?:=|←|:=)(?!=)", re.I)
_ITERATION = re.compile(
    r"(?:迭代|递推)\s*(?:计算|轨迹|公式|[0-9一二三四五六七八九十几多]+\s*[轮次步])|"
    r"(?:每一?[轮步次]|逐[步轮]).{0,12}(?:更新|重算|递推).{0,16}(?:初值|状态变量|变量|数值|参数|[a-z]\s*[=←])|"
    r"\b(?:iterate|iterations?)\s+(?:from|for|\d+)\b", re.I)


def requires_logic(material: Material) -> bool:
    """只对目标问答里明确的逐次更新收紧协议，不从历史话题推断。"""
    if re.search(r"[只仅](?:需要|需|要|看|画|做)?(?:一张)?(?:静态|关系图|层级图)|不(?:需要|用|要)动态", material.question):
        return False
    text = material.question + "\n" + material.answer
    compact = re.sub(r"[ \t]|\\(?:left|right)", "", text)
    return bool(_RECURRENCE.search(compact) or _ITERATION.search(text))


def separate(raw: dict) -> tuple[dict, dict]:
    """只分离已知的包装形式。绝不从模型接收预编译执行表或审校结果。"""
    if not isinstance(raw, dict):
        raise WalkError("图解格式不完整")
    drawing = dict(raw)
    if isinstance(drawing.get("figure"), dict):
        inner = drawing.pop("figure")
        if drawing.keys() & inner.keys():
            raise WalkError("图解字段重复，无法核实讲解对应版本")
        drawing.update(inner)
    choices = [drawing.pop(k) for k in ("mel", "narration", "walk") if k in drawing]
    if not choices and {"given", "aim"} <= drawing.keys():
        choices.append({k: drawing.pop(k) for k in ("given", "aim", "steps", "rules", "predictions") if k in drawing})
    if len(choices) != 1 or not isinstance(choices[0], dict):
        if drawing.get("supported") is False or drawing.get("status") == "uncertain":
            raise WalkError("模型未能确认可以可靠演示这条回答")
        raise WalkError("模型没有返回与图解对应的完整讲解")
    return drawing, choices[0]


async def prepare_diagram(material: Material, model: AnswerModel, previous: Figure | None, tasks: list[Task],
                   rebuild: bool, library: PartLibrary | None):
    if model.profile.settings.provider == "fake" or not model.profile.settings.ready:
        raise InvalidReferenceError("图解需要已连接的聊天模型。可以在「设置」里配置当前对话。")
    extra = {}
    parts = {}
    need_logic = rebuild or (previous is None and requires_logic(material))
    count = trace_steps(material.question) if need_logic else None
    if count:
        prompt = TRACE_PROMPT.replace("@COUNT@", str(count))
    elif previous is None or rebuild:
        prompt = SCENE_PROMPT + FRAME_PLAN + LOGIC + combined_case(None, True if need_logic else None)
        if need_logic:
            prompt += (
                "\n本题必须包含 logic 和 mel.rules。根据原问答提取初值、可调输入、单次状态更新及终止条件。"
                "每次有独立意义的更新是一个事件。固定轮数用 tick 表示已完成轮数，先判断是否到达轮数再更新。"
                "画面和讲解均引用本轮状态。初值、参数边界和不同分支都要可执行。"
                "不要给固定时间脚本、预列结果或 mel.steps。无法可靠描述则返回 supported:false。")
        if library:
            parts = await to_thread.run_sync(library.snapshot)
    else:
        spec = previous.spec
        extra = {"figure": outline(spec), "flags": issues(spec), "current": parameters(spec, previous.state)}
        if choices := original_decisions(spec):
            extra["decisions"] = choices
        if spec.get("lesson"):
            extra["previous"] = [{k: row[k] for k in ("focus", "choices", "next", "at", "title") if k in row}
                                 for row in spec["lesson"]]
        prompt = REVIEW_PROMPT + combined_case(spec["kind"], bool(spec.get("logic")))
        if tasks and not spec.get("logic"):
            prompt += "\n可用 companions 补充至多四张同类型独立图，每项必须完整，含自己的 review 和 mel，不能嵌套。"
    if tasks:
        prompt += "\n不要提前泄露练习答案。"
        if not need_logic:
            prompt += "主图 view=0，补图从1开始。只为无 logic 的适用视角给 routes。"
    # 资源清单可省略。优先保留问题和完整协议，不为补图、补讲解或校验失败追加请求。
    if parts:
        extra["parts"] = {key: value["label"] for key, value in parts.items()}
        prompt += """
有 parts 时仅在合适的三维部件使用 {"id":"单独编号","part":"清单中的键","size":[宽,高,深]} 代替 type，按需加 name、info、parent、pos、rot、pivot、scale、color、material、opacity。局部原点居中，默认单位尺寸，轴向 Z，运动写在变换上，讲解 focus 用外层 id。仅标注 pieces 的部件可加 pieces 给定重复单元数或控件变量。多件分开写，不给组合部件加 count、path 或子结构。没有匹配项照常用原语。"""
    try:
        messages = lesson_input(material, model.profile, prompt, extra, tasks,
                                paths=not need_logic and not (previous and previous.spec.get("logic")))
    except InvalidReferenceError:
        if not tasks:
            raise
        tasks.clear()
        messages = lesson_input(material, model.profile, prompt, extra, tasks)
    if parts and "parts" not in json.loads(messages[1]["content"]):
        parts = {}
    return messages, parts, need_logic
