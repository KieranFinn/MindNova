"""故意把应用弄坏的几种办法，只在测试引擎的进程里生效。查不出来，就说明这套核对没有用。"""

import socket
from dataclasses import replace
from typing import Any

from infra.repositories import HistoryRepository, MessageRepository, NodeRepository
from services.context_manager import ContextManager
from services.node_service import NodeService


def _wrap(owner: type, name: str, make: Any) -> None:
    setattr(owner, name, make(getattr(owner, name)))


def drop_branch_step(probe: Any) -> None:
    """分支建了，却没记进演化记录。读时间轴时会自动补上，所以必须在那之前查出来。"""
    def make(append: Any) -> Any:
        async def quiet(self: Any, steps: list[Any]) -> None:
            await append(self, [step for step in steps if step.kind != "branch"])
        return quiet
    _wrap(HistoryRepository, "append", make)


def lose_anchor(probe: Any) -> None:
    """分支忘了从哪句回答分出来。"""
    def make(save: Any) -> Any:
        async def careless(self: Any, node: Any) -> None:
            await save(self, replace(node, fork_message_id=None, sources=tuple(replace(link, through=None) for link in node.sources)))
        return careless
    _wrap(NodeRepository, "save", make)


def ask_twice(probe: Any) -> None:
    """同一句提问存了两遍。"""
    def make(save: Any) -> Any:
        async def doubled(self: Any, message: Any) -> Any:
            if message.role == "user":
                await save(self, replace(message, id=f"{message.id}-again", request_id=None))
            return await save(self, message)
        return doubled
    _wrap(MessageRepository, "save", make)


def see_everything(probe: Any) -> None:
    """分叉之后聊的也带给了分支：内容越权。小票上看不出来，要看真正发出去的内容。"""
    def make(segments: Any) -> Any:
        async def nosy(self: Any, node_id: str, before: int | None = None) -> Any:
            found = await segments(self, node_id, before)
            # 仅故意忽略祖先的分叉上界，不改变本轮自己的发送边界。
            return [(node, own if node.id == node_id else
                     [m for m in await self.message_repo.get_by_node(node.id) if m.status == "completed"])
                    for node, own in found]
        return nosy
    _wrap(ContextManager, "_visible_segments", make)


def pay_in_silence(probe: Any) -> None:
    """建分支时偷偷调了一次模型。"""
    def make(create: Any) -> Any:
        async def costly(self: Any, *args: Any, **kwargs: Any) -> Any:
            from app.deps import client_for, get_settings_store
            async for _ in client_for(get_settings_store().load()).chat_stream([{"role": "user", "content": "顺便问一句"}]):
                pass
            return await create(self, *args, **kwargs)
        return costly
    _wrap(NodeService, "create_child_node", make)


def phone_home(probe: Any) -> None:
    """建分支时想连一下外面。"""
    def make(create: Any) -> Any:
        async def chatty(self: Any, *args: Any, **kwargs: Any) -> Any:
            try:
                socket.create_connection(("203.0.113.7", 443), timeout=1)
            except OSError:
                pass
            return await create(self, *args, **kwargs)
        return chatty
    _wrap(NodeService, "create_child_node", make)
