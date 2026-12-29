"""会花钱的请求，发出去之前先登记一笔。断了线、程序退出，回来都说得清做到了哪一步。"""

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

Action = Literal[
    "model_test", "prevent_start",
    "abstract", "follow_ups", "intent", "knowledge", "report", "merge_points", "merge",
    "view_tree", "view_move", "view_tidy", "group", "group_name", "relation_judge", "diagram", "illustration", "practice",
    "relation_save", "relation_remove", "relation_dismiss", "relation_restore",
]
# unknown：发出去以后程序意外退出了，不知道模型有没有收费，所以绝不替人再发一次
State = Literal["running", "committed", "failed", "cancelled", "unknown"]

# 明确要求拦截迟到请求后，本次编号不再允许重用。旧的普通取消仍允许原号重试。
CANCELLED_FINAL = "cancelled_final"


@dataclass(frozen=True)
class Operation:
    request_id: str
    region_id: str
    action: Action
    # 内容的指纹，只用来认出“同一个编号换了内容”。不存内容本身
    fingerprint: str
    state: State
    created_at: datetime
    result_id: str | None = None
    error_code: str | None = None


def fingerprint_of(inputs: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(inputs, ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:32]
