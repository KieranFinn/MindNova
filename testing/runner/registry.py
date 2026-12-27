"""登记过的动作。案例只能用这里有的，名字和版本都要对得上；没登记的动作一律拒绝，不会去猜。"""

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from testing.runner.run import Run

# 结果里的这些字段是新编号，没写 bind 也会自动起名：类别.步骤.字段
KIND_OF = {
    "regionId": "region", "rootNodeId": "node", "nodeId": "node", "parentId": "node", "nodeIds": "node", "capsuleId": "node",
    "userId": "message", "answerId": "message", "requestId": "request", "cards": "card", "reportId": "report", "mergeId": "merge",
    "draftId": "draft",
    "relationId": "relation", "dismissalId": "dismissal", "diagramId": "diagram", "groupId": "group",
}


@dataclass
class Step:
    """案例里的一步，编号已经换成这一次的。"""

    id: str
    type: str
    driver: str
    raw: dict[str, Any]
    target: str | None = None  # 逻辑名字
    real: str | None = None
    data: dict[str, Any] = field(default_factory=dict)
    seconds: float = 15


@dataclass(frozen=True)
class Action:
    type: str
    version: int
    drivers: tuple[str, ...]
    calls: dict[str, int]
    # 没结束的动作（开始提问、装上故障）不核对整个库，等下一个说好的位置再核对
    pending: bool
    # 从外面换掉了引擎或数据，页面要等刷新之后才是新的，这一步先不核对页面
    page: bool
    api: Callable[["Run", Step], dict[str, Any] | None] | None
    ui: Callable[["Run", Step], dict[str, Any] | None] | None
    settle: Callable[["Run", Step, dict[str, Any]], None] | None

    def run(self, run: "Run", step: Step) -> dict[str, Any]:
        act = self.ui if step.driver == "ui" else self.api
        if act:
            return act(run, step) or {}
        if step.driver == "ui":
            assert run.page
            return run.page.act(step.type, step.real, **step.data)
        if step.driver == "runner":
            return {}
        raise ValueError(f"{step.type} 不能用 {step.driver} 来做")


ACTIONS: dict[str, Action] = {}


def action(type_: str, *, calls: dict[str, int] | None = None, drivers: tuple[str, ...] = ("api", "ui"), version: int = 1, pending: bool = False, page: bool = True):
    """类里写 api、ui、settle 三个函数：怎么用接口做、怎么在界面上做（不写就交给浏览器驱动）、做完小账本怎么记。"""

    def register(cls: type) -> type:
        parts = {name: cls.__dict__.get(name) for name in ("api", "ui", "settle")}
        ACTIONS[type_] = Action(type_, version, drivers, calls or {}, pending, page, **parts)
        return cls

    return register


def find(type_: str, version: int = 1) -> Action:
    found = ACTIONS.get(type_)
    if found is None:
        raise ValueError(f"没有登记过这个动作：{type_}")
    if found.version != version:
        raise ValueError(f"{type_} 现在是第 {found.version} 版，案例写的是第 {version} 版，先迁移案例")
    return found
