import sys
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
for place in (ROOT, ROOT / "backend"):
    if str(place) not in sys.path:
        sys.path.insert(0, str(place))

from testing.runner.sandbox import Engine, Sandbox  # noqa: E402


@pytest.fixture
def root(tmp_path: Path) -> Path:
    return tmp_path / "runs"


@pytest.fixture
def engines(root: Path):
    """要几个引擎就开几个，测完全部关掉。"""
    started: list[Engine] = []

    def start(*load: str) -> Engine:
        box = Sandbox.create(root, f"t{uuid.uuid4().hex[:8]}", "x", "a1")
        engine = Engine(box, load)
        engine.start()
        started.append(engine)
        return engine

    yield start
    for engine in started:
        engine.stop()
