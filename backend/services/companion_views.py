"""出题时补充的独立视角。先核画面，再按同一套规则收讲解，讲不完整的视角不采用。"""
from domain.figure_review import Reviewed
from domain.practice_case import catalog
from services.figure_mend import Drawn
from services.figure_story import tell
from services.figure_words import BAD
from services.learning_prompt import MORE_WALKS
from services.scene_prompt import DATA_CASE, DECISION_CASE, GRAPH_CASE, SCENE_CASE


def companion_input(others: dict[int, Reviewed]) -> tuple[str, list[dict]]:
    kinds = {v.spec["kind"] for v in others.values()}
    descriptions = [{**catalog(v.spec, v.params, n), "review": v.review, "decisions": v.decisions}
                    for n, v in others.items()]
    extra = MORE_WALKS + (DECISION_CASE if any(v.decisions for v in others.values()) else "")
    if kinds - {"chart", "scene"}:
        extra += GRAPH_CASE
    if "scene" in kinds:
        extra += SCENE_CASE
    if "chart" in kinds:
        extra += DATA_CASE
    return extra, descriptions


def companion_specs(others: dict[int, Reviewed], raw: object) -> dict[int, dict]:
    specs = {}
    for item in raw[:4] if isinstance(raw, list) else []:
        key = item.get("view") if isinstance(item, dict) else None
        if type(key) is int and key in others:
            try:
                told = tell(Drawn(others[key].spec), item)
            except BAD:
                continue
            if told.state == "complete":
                specs[key] = told.spec
    return specs
