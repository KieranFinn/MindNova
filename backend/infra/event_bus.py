import logging
from typing import Any, Callable

logger = logging.getLogger(__name__)


class InMemoryEventBus:
    """单机内存事件总线。

    只承载可有可无的后续处理：某个消费者失败会记日志，但不影响其他消费者，
    也不影响发布方已经完成的写入。
    """

    def __init__(self):
        self._subscribers: dict[str, list[Callable[..., Any]]] = {}

    def subscribe(self, event_type: str, handler: Callable[..., Any]) -> None:
        """订阅某个类型的事件。"""
        self._subscribers.setdefault(event_type, []).append(handler)

    async def publish(self, event: Any) -> None:
        """发布事件，依次通知所有订阅者。"""
        event_type = event.__class__.__name__
        for handler in self._subscribers.get(event_type, []):
            try:
                await handler(event)
            except Exception:
                logger.exception("Handler failed for event %s", event_type)
