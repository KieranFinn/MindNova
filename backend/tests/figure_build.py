"""测试里建图的两条路：按完整协议编译（旧图仍这样存），和正式生成用的修补流程。"""
import json

from domain.figure_review import initial
from domain.graphic_parts import expand_parts
from domain.machine import make_walk, narration
from domain.probes import verify_inputs
from services.diagram_bundle import separate
from services.diagram_names import bind_names
from services.figure_mend import mend
from services.figure_story import tell


class Model:
    """依次给出预先写好的回答，记下每次收到的材料。"""
    def __init__(self, *answers):
        self.answers = iter(answers)
        self.calls = []
        self.prompts = []

    async def chat_stream(self, messages, json_output=False):
        self.prompts.append(messages[0]["content"])
        self.calls.append(json.loads(messages[1]["content"]))
        answer = next(self.answers)
        yield answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False)


def attach(checked, story):
    text = narration(checked.spec, story)
    verify_inputs(checked.spec, text)
    defaults = {c["key"]: c["initial"] for c in checked.spec["controls"]}
    return {**checked.spec, "narration": text, "walk": make_walk(checked.spec, text, checked.review, defaults)}


def compiled(raw, parts=None):
    """完整协议，任何一处不合格都报错。"""
    drawing, story = bind_names(*separate(raw))
    return attach(initial(expand_parts(drawing, parts or {}), ""), story)


def built(raw, parts=None, evidence=""):
    """正式生成的流程，返回结果和修补记录。"""
    drawing, story = separate(raw)
    drawn = mend(drawing, parts or {}, evidence)
    return tell(drawn, story), drawn.fixes
