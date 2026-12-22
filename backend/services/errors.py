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
