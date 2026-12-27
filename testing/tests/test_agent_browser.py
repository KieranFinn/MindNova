"""每种组合真正点击浏览器，保存每步截图和整个窗口的录像。"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from testing.agent import menu
from testing.runner.case import read_case
from testing.runner.sandbox import ROOT


@pytest.mark.parametrize("phrase", ["测试分支拖动", "测试同级起点", "测试虚转实"])
def test_agent_browser_combinations(tmp_path, phrase):
    base = Path(os.environ.get("MINDNOVA_RECORD_DIR") or tmp_path) / "browser" / phrase
    done = subprocess.run([sys.executable, "scripts/test_agent.py", "browser", phrase], cwd=ROOT,
                          capture_output=True, encoding="utf-8", timeout=220,
                          env={**os.environ, "MINDNOVA_RECORD_DIR": str(base)})
    response = json.loads(done.stdout)
    assert done.returncode == 0 and response["ok"], response
    data = response["result"]
    assert data["status"] == "passed" and data["business"] == "unverified"
    assert data["externalCalls"] == 0 and data["platform"] == "browser"
    assert [item["type"] for item in data["checks"]] == menu.ROUTES[menu.PLANS[phrase]]
    assert all(item["driver"] == "ui" or item["type"] == "test.checkpoint" for item in data["checks"])
    folder = base / data["runId"]
    refs = [folder / item for item in data["evidence"]]
    assert all(path.resolve().is_relative_to(folder.resolve()) and path.stat().st_size > 0 for path in refs)
    assert sum(path.name == "main.webm" for path in refs) == 1
    assert sum(path.suffix == ".png" for path in refs) == len(data["checks"])
    draft = read_case(folder / data["draft"]["path"])
    assert draft["digest"] == data["draft"]["sha256"]
    if phrase == "测试虚转实":
        nodes = data["objects"]["nodes"]
        assert nodes["node.w"]["virtual"] and not nodes["node.v"]["virtual"]
        assert nodes["node.v"]["messages"] == 2 and nodes["node.v"]["parent"] == "node.parent"
