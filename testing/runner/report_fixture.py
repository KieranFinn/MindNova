"""只替换隔离引擎的报告回答。两侧来源、模型版本与授权令牌均由本次预览提供。"""

import json
from typing import Callable

from testing.runner.sandbox import Engine


def prepare_report(engine: Engine, get: Callable[[str], dict], path: str, answers: list[str]) -> dict:
    settings = get("/settings/model?includeVersion=true")
    target = settings.get("taskModels", {}).get("report", settings)
    if settings["provider"] != "fake" or target["provider"] != "fake":
        raise ValueError("合成报告只允许在离线引擎运行")
    offer = get(f"{path}/opportunity")["opportunity"]
    if not offer or not offer["fits"] or offer["hasStudy"]:
        raise ValueError("没有可核对的纯问答对照，停止生成")
    if len(set(answers)) != 2 or [row["messageId"] for row in offer["evidence"]] != answers:
        raise ValueError("预览引用的不是指定的两条回答")
    left, right = offer["data"]["先后两侧"]
    reply = {
        "overview": "对照两次控制变量的验证。",
        "insight": {
            "discovery": "分别固定一个变量，可以辨认另一个变量的作用。",
            "known": left["回答节选"],
            "added": "另一处说明了不同的条件。" + right["回答节选"],
            "limit": "同时改变多个量时，不能直接归因。",
            "verify": "只改变其中一个量，比较两组结果。",
            "source_ids": [left["回答编号"], right["回答编号"]],
        },
    }
    engine.control("POST", "fault", {
        "point": "model.answer", "action": "answer", "task": "report",
        "contains": json.dumps(offer["data"], ensure_ascii=False, separators=(",", ":")),
        "text": json.dumps(reply, ensure_ascii=False),
    })
    return {"opportunity": offer["token"], "modelVersion": settings["version"], "includeStudy": False}
