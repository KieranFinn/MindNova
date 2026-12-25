"""逻辑名字和这一次真实编号的对照。每次尝试的编号都不同，比对时只比名字。"""

import re
from typing import Any

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


class BindingError(ValueError):
    """名字没定义、重名，或者一个编号被认成了两样东西。"""


class Bindings:
    def __init__(self) -> None:
        self.real: dict[str, str] = {}
        self.names: dict[str, str] = {}

    def bind(self, name: str, value: str) -> None:
        if not value or not isinstance(value, str):
            raise BindingError(f"{name} 没有拿到编号")
        if self.real.get(name) == value:
            return
        if name in self.real:
            raise BindingError(f"{name} 已经指着别的东西了")
        if value in self.names:
            raise BindingError(f"{self.names[value]} 和 {name} 是同一个编号")
        self.real[name] = value
        self.names[value] = name

    def of(self, name: str) -> str:
        if name not in self.real:
            raise BindingError(f"还没有 {name}")
        return self.real[name]

    def resolve(self, value: Any) -> Any:
        """把 {"$ref": "node.b"} 换成真实编号。只认这种写法，不在普通文字里找。"""
        if isinstance(value, dict):
            if value.keys() == {"$ref"}:
                return self.of(value["$ref"])
            return {key: self.resolve(item) for key, item in value.items()}
        if isinstance(value, list):
            return [self.resolve(item) for item in value]
        return value

    def named(self, value: Any) -> Any:
        """反过来：整个值正好是一个认识的编号，就换成名字；是编号却不认识，标出来。"""
        if isinstance(value, dict):
            return {self.named(key): self.named(item) for key, item in value.items()}
        if isinstance(value, (list, tuple)):
            return [self.named(item) for item in value]
        if isinstance(value, str):
            return self.names.get(value) or ("?没登记的编号" if UUID.match(value) else value)
        return value


def refs(value: Any) -> set[str]:
    if isinstance(value, dict):
        return {value["$ref"]} if value.keys() == {"$ref"} else {name for item in value.values() for name in refs(item)}
    if isinstance(value, list):
        return {name for item in value for name in refs(item)}
    return set()
