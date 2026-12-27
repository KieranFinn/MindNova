"""展示层的回放。记录当时采用的父表和模板，不用今天的模型重新判断。"""
from dataclasses import replace
from datetime import datetime

from domain.graph_view import GraphView, Parent, TopicGroup
from domain.history import Step, positions_data


def _move(data: dict) -> dict:
    return {item["nodeId"]: (item["x"], item["y"]) for item in data.get("positions", [])}


def replay_view(views: dict[str, GraphView], step: Step) -> None:
    data = step.data
    if step.kind in ("view_tree", "view_move", "view_tidy", "group"):
        key = data["view"]
        view = views.get(key, GraphView(step.region_id, key))
        if step.kind == "view_move":
            view = replace(view, positions=view.positions | _move(data))
        elif step.kind == "view_tidy":
            view = replace(view, positions={})
        else:
            view = replace(
                view, template=data["template"], pinned=data["pinned"], roots=data["roots"],
                primary=[Parent(**edge) for edge in data["primary"]], groups=[TopicGroup(**g) for g in data["groups"]],
            )
        views[key] = replace(view, version=data["version"])
    elif step.kind in ("delete", "capsule_return"):
        for key, view in views.items():
            views[key] = view.without(set(data["nodes"]))
    elif step.kind in ("relation_save", "relation_remove") and "hierarchy" in views:
        view = views["hierarchy"]
        updated = {item["id"]: item for item in [data["relation"], *data.get("affected", [])]}
        removed = {data["relation"]["id"]} if step.kind == "relation_remove" else set()
        for edge in view.primary:
            item = updated.get(edge.id)
            if item and (item["status"] != "active" or item["kind"] != "hierarchy"
                         or item["fromId"] != edge.parent or item["toId"] != edge.child):
                removed.add(edge.id)
        if removed:
            views["hierarchy"] = view.without(set(), removed)


def missing_views(views: list[GraphView], known: dict[str, GraphView], at: datetime) -> list[Step]:
    result = []
    for state in views:
        old = known.get(state.view, GraphView(state.region_id, state.view))
        if replace(old, version=state.version, positions=state.positions) != state:
            result.append(Step(state.region_id, "view_tree", at, data=state.outline(), inferred=True))
        data = {"view": state.view, "version": state.version}
        previous = old.positions
        if previous.keys() - state.positions.keys():
            result.append(Step(state.region_id, "view_tidy", at, data=data, inferred=True))
            previous = {}
        delta = {k: point for k, point in state.positions.items() if point != previous.get(k)}
        if delta:
            result.append(Step(state.region_id, "view_move", at, data=data | positions_data(delta), inferred=True))
    return result
