from domain.node import Node


class NotFoundError(ValueError):
    pass


class InvalidReferenceError(ValueError):
    pass


class ConflictError(ValueError):
    pass


class ContextBudgetExceeded(ValueError):
    pass


class AnalysisValidationError(ValueError):
    pass


def assert_unlocked(node: Node) -> None:
    """正在参与融合的来源只能看。每个会改动它的入口都要先过这一关，界面拦不拦都一样。"""
    if node.locked_by:
        raise ConflictError(f"「{node.title}」正在参与融合，现在只能看。消解以后就能继续")
