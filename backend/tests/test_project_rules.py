"""工程规矩本身也要测：真项目要全部通过，而且每条规矩都确实抓得到违反它的代码。"""

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_rules", ROOT / "scripts" / "check_rules.py")
rules = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rules)

EVENTS = "backend/domain/events.py"
CASES = [
    ("file_length", "backend/services/big.py", "x = 1\n" * 401),
    ("architecture", "backend/domain/a.py", "from services.errors import ConflictError"),
    ("architecture", "backend/services/a.py", "from infra.db import engine"),
    ("architecture", "backend/services/a.py", "import sqlalchemy.exc"),
    ("architecture", "backend/web/a.py", "from infra.db import engine"),
    ("architecture", "backend/infra/a.py", "from app.deps import get_llm_client"),
    ("colors", "frontend/src/styles/tools.css", ".a { color: #0d6b5f; }"),
    ("colors", "frontend/src/a.tsx", "const s = { background: 'rgba(0, 0, 0, .5)' };"),
    ("colors", "frontend/src/a.css", ".a { background: white; }"),
    ("ruler", "frontend/src/a.css", ".a { padding: var(--s-8) 13px; }"),
    ("ruler", "frontend/src/a.css", ".a { margin: 0 -14px; }"),
    ("ruler", "frontend/src/a.css", ".a { font-size: 14px }"),
    ("ruler", "frontend/src/a.css", ".a { width: 40px; border-radius: 9px; }"),
    ("layers", "frontend/src/a.css", ".a { z-index: 100; }"),
    ("layers", "frontend/src/a.tsx", "const s = { zIndex: 3 };"),
    ("types", "frontend/src/a.ts", "const x: any = 1;"),
    ("types", "frontend/src/a.ts", "const x = y as any;"),
    ("types", "frontend/src/a.ts", "const x: Record<string, any> = {};"),
    ("dom", "frontend/src/a.tsx", "document.getElementById('x');"),
    ("dom", "frontend/src/a.tsx", "box.innerHTML = text;"),
    ("network", "frontend/src/features/a.tsx", "await fetch('/api/v1/regions');"),
    ("enter_key", "frontend/src/a.tsx", "if (event.key === 'Enter') send();"),
    ("paid_effects", "frontend/src/a.tsx", "useEffect(() => { void getFollowUps(a, b); }, [a]);"),
    ("paid_effects", "frontend/src/a.tsx", "useEffect(() => { void applyMerge(a, b, c); }, [a]);"),
    ("secrets", "README.md", "OPENAI_API_KEY=" + "sk-" + "a1b2c3d4" * 4),
]
CLEAN = [
    ("backend/infra/a.py", "from app.config import settings\nfrom domain.node import Node\nimport sqlalchemy"),
    ("backend/web/a.py", "from app.deps import get_db\nfrom fastapi import Depends"),
    ("frontend/src/a.css", "/* #fff */ .a { color: var(--ink); z-index: var(--z-toast); white-space: nowrap; width: 40px; padding: 0 var(--s-8) 1px; }"),
    ("frontend/src/a.ts", "// any fetch( document.\nconst many: string = 'https://example.com/#any';"),
    ("frontend/src/b.tsx", "useEffect(() => { load(); }, [load]);\nconst go = () => getFollowUps(a, b);"),
]


def write(root: Path, name: str, text: str) -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_this_project_follows_its_own_rules():
    assert rules.check(ROOT) == []


@pytest.mark.parametrize(("rule", "name", "text"), CASES)
def test_each_rule_catches_a_violation(tmp_path, rule, name, text):
    write(tmp_path, name, text)
    found = list(getattr(rules, rule)(tmp_path))
    assert [item[0] for item in found] == [name]


def test_events_need_both_a_publisher_and_a_consumer(tmp_path):
    write(tmp_path, EVENTS, "class Lonely:\n    pass\n")
    assert len(list(rules.events(tmp_path))) == 2
    write(tmp_path, "backend/services/a.py", "await bus.publish(Lonely())")
    assert [item[2] for item in rules.events(tmp_path)] == ["事件 Lonely 没有消费者"]
    write(tmp_path, "backend/app/deps.py", 'bus.subscribe("Lonely", handler)')
    assert list(rules.events(tmp_path)) == []


def test_a_component_may_not_reuse_the_name_of_a_color(tmp_path):
    """踩过：标签切换用了 --side，把侧栏底色盖掉，全屏图谱就成了透明的。"""
    write(tmp_path, "frontend/src/styles/tokens.css", ":root { --side: #f7faf8; }")
    write(tmp_path, "frontend/src/a.tsx", "const s = { '--tab': 1 };\nconst t = { '--side': 0 };")
    assert [item[:2] for item in rules.shadowed(tmp_path)] == [("frontend/src/a.tsx", 2)]


def test_correct_code_is_not_reported(tmp_path):
    for name, text in CLEAN:
        write(tmp_path, name, text)
    assert rules.check(tmp_path) == []


def test_every_rule_has_a_case():
    covered = {case[0] for case in CASES} | {"events", "shadowed"}
    assert {rule.__name__ for rule in rules.RULES} == covered


def test_every_endpoint_is_described_in_the_api_document():
    from app.config import ROOT_DIR
    from app.main import app

    document = (ROOT_DIR / "docs" / "API.md").read_text(encoding="utf-8")
    missing = [
        f"{method.upper()} {path}"
        for path, methods in app.openapi()["paths"].items()
        for method in methods
        if f"`{method.upper()} {path.removeprefix('/api/v1')}`" not in document
    ]
    assert missing == []


def test_documents_only_link_to_files_that_exist():
    import re

    from app.config import ROOT_DIR

    for name in ("README.md", "DESIGN.md", "docs/API.md", "docs/archive/README.md"):
        path = ROOT_DIR / name
        for link in re.findall(r"\]\((?!https?:|#)([^)#]+)", path.read_text(encoding="utf-8")):
            assert (path.parent / link).exists(), f"{name} 里的链接打不开：{link}"
