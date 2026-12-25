"""灵感胶囊：不属于任何区域的临时会话。

它就是一个节点，只是归在一个并不存在的区域下面，所以提问、停止、重试都和普通节点一样；
放进区域时改一下归属，对话原样跟过去。区域列表里没有这个编号，旧版本打开也只是看不见它。
"""

from datetime import datetime

from domain.node import Node

CAPSULES = "capsules"
CAPSULE_LIMIT = 20


def in_queue_order(capsules: list[Node]) -> list[Node]:
    """最近聊过的排在前面，超出数量时从队尾开始消失。"""

    def active(node: Node) -> datetime:
        return max(node.created_at, node.last_active_at or node.created_at)

    return sorted(capsules, key=active, reverse=True)
