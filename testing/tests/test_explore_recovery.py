"""恢复场景走和测试套件相同的动作登记、账本、成帧和隔离引擎。"""

import json
from pathlib import Path

import pytest

from testing.runner.case import all_cases, read_case
from testing.runner.executor import run_case


@pytest.mark.parametrize("name, calls", [("FAULT-S01", 8), ("FAULT-S02", 4)])
def test_registered_recovery_cases(root, name, calls):
    case = read_case(all_cases()[name])
    result = run_case(case, "api", root, "recovery", "a1")
    assert result["status"] == "passed", result["failure"]
    assert result["model"] == {"logicalCalls": calls, "physicalCalls": 0, "externalCalls": 0}
    evidence = Path(result["evidence"])
    if name == "FAULT-S01":
        assert [item[2] for item in result["final"]["state"]["paid"]] == ["unknown", "unknown", "committed"]
        assert len(list((evidence / "recovery").glob("*.json"))) == 3
    else:
        assert json.loads((evidence / "recovery" / "A03.json").read_text())["throughSeq"] == 2
        assert json.loads((evidence / "recovery" / "A21.json").read_text())["summaryCount"] == 1
        steps = result["final"]["history"]
        assert sum(step["kind"] == "capsule_return" for step in steps) == 1
        assert all(not step["inferred"] for step in steps)
