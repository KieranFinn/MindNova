"""离线短对话的发送回执。只归一化每次运行都会改变的耗时和路径指纹。"""

import hashlib
import math
import re
from typing import Any

from testing.oracles.compare import Say


def observed(trace: dict[str, Any]) -> dict[str, Any]:
    audit = trace.get("audit")
    if not isinstance(audit, dict):
        return trace
    for key in ("scope", "receiverKey"):
        if isinstance(audit.get(key), str) and re.fullmatch("[0-9a-f]{32}", audit[key]):
            audit[key] = "有效指纹"
    clocks = ["prepareMs", "beforeSendMs", "elapsedMs"]
    if audit.get("status") in ("completed", "partial"):
        clocks.extend(["firstTokenMs", "modelWaitMs"])
    times = [audit.get(key) for key in clocks]
    if all(type(x) in (int, float) and math.isfinite(x) and x >= 0 for x in times):
        prepare, sent, end, *tokens = times
        if not (prepare <= sent <= end):
            return trace
        if tokens and not (sent <= tokens[0] <= end and abs(tokens[0] - sent - tokens[1]) < 0.021):
            return trace
        for key in clocks:
            del audit[key]
        audit["timing"] = "顺序正确"
    return trace


def expected(turns: list[tuple[str, dict, dict]], openings: list[tuple[str, str]], status: str, prompt: str) -> dict[str, Any]:
    revision = Say("十六位内容版本", lambda v: isinstance(v, str) and bool(re.fullmatch("[0-9a-f]{16}", v)))
    items = [
        {"kind": "turn", "nodeId": node, "messageId": a["id"], "questionId": q["id"],
         "seq": a["seq"], "revision": revision, "questionRevision": revision}
        for node, q, a in turns
    ]
    items.extend({"kind": "opening", "nodeId": node, "mergeId": key, "revision": revision} for node, key in openings)
    return {
        "strategy": "local-turns-2", "task": "continue", "receiver": "本机离线演示", "receiverKey": "有效指纹",
        "modelVersion": 0, "outputLimit": None, "items": items, "taskAnchor": turns[0][2]["id"] if turns else None,
        "scope": "有效指纹", "summaryCalls": 0, "localHits": 0, "localMisses": 0, "omittedSources": 0,
        "omittedItems": 0, "filteredTurns": 0, "protocolTokens": 0, "timing": "顺序正确",
        "status": status, "chatCalls": 1, "promptRevision": hashlib.sha256(prompt.encode()).hexdigest()[:16],
        **({"outputEstimate": Say("正整数", lambda v: type(v) is int and v > 0)} if status == "completed" else {}),
    }
