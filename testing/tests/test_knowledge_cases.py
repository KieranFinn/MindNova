"""这些测试故意篡改观察到的证据，验证独立账本能捕获故障。"""

import copy
import json

from testing.oracles.compare import differences
from testing.oracles.observe_knowledge import inspect_knowledge, project_knowledge
from testing.runner.bindings import Bindings
from testing.runner.case import all_cases, read_case
from testing.runner.executor import run_case


def test_broken_refs_and_untracked_diagrams_cannot_hide():
    tables = {
        "nodes": [{"id": "a", "region_id": "r"}, {"id": "b", "region_id": "r"}],
        "messages": [{"id": "m", "node_id": "b", "content": "不同节点的答案", "status": "completed"}],
        "relation_evidence": [{"relation_id": "orphan", "message_id": "m", "side": "from", "start": 0, "end": 3}],
        "diagrams": [{
            "id": "d", "node_id": "a", "region_id": "r", "schema_version": 1, "template": "flow",
            "source_refs": json.dumps([{"node_id": "a", "message_id": "m", "start": 0, "end": 3, "revision": "stale"}]),
            "spec": json.dumps({"items": [{"label": "误用", "refs": ["m1"]}]}),
        }],
        "graph_positions": [{"node_id": "not-a-node", "region_id": "r", "view": "network", "x": 0, "y": 1}],
    }
    problems = inspect_knowledge(tables)
    for part in ("联系", "图示", "坐标"):
        assert any(part in problem for problem in problems)
    without = copy.deepcopy(tables)
    without["diagrams"].clear()
    assert differences("db", project_knowledge(without, Bindings()), project_knowledge(tables, Bindings()))


def test_fixed_diagram_journey_saves_reproducible_evidence(root):
    case = read_case(all_cases()["GRAPH-P01"])
    result = run_case(case, "api", root, "independent", "one")
    assert result["status"] == "passed", result["failure"]
    assert result["model"]["externalCalls"] == 0
    assert result["final"]["state"]["diagrams"] == {}
    assert [row["kind"] for row in result["final"]["history"]].count("diagram") == 1
    files = sorted(root.rglob("*.html"))
    assert len(files) == 2 and files[0].read_bytes() == files[1].read_bytes()
