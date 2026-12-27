"""测试系统自己的零件：格式、编号、对照、目录。查错的工具先得自己不出错。"""

import json
import os
from pathlib import Path

import pytest

from testing.oracles.compare import NONEMPTY, differences
from testing.runner.bindings import BindingError, Bindings, refs
from testing.runner.case import BadCase, all_cases, ordered, read_case
from testing.runner.sandbox import Blocked, Sandbox, check_root, inside
from testing.runner.schema import BadSchema, load, problems


def test_the_format_checker_catches_what_it_should():
    schema = load("case.schema.json")
    good = json.loads(all_cases()["CORE-BRANCH-001"].read_text(encoding="utf-8"))
    assert problems(good, schema) == []
    for change, words in (
        ({"seed": "一"}, "$.seed 应该是 integer"), ({"seed": True}, "$.seed 应该是 integer"), ({"更多": 1}, "不认识的字段 更多"),
        ({"caseId": "小写"}, "$.caseId 不符合"), ({"platforms": []}, "至少要有 1 项"), ({"fixture": "我的真实数据"}, "$.fixture 只能是"),
        ({"limits": {**good["limits"], "maxExternalCalls": 1}}, "不能大于 0"),
    ):
        assert any(words in text for text in problems({**good, **change}, schema)), change
    assert "$ 缺少 steps" in problems({key: value for key, value in good.items() if key != "steps"}, schema)
    with pytest.raises(BadSchema):  # 不认识的约束不能悄悄放过
        problems(1, {"type": "integer", "multipleOf": 2})


@pytest.mark.parametrize("change, words", [
    (lambda steps: steps[1].update(target={"$ref": "node.missing"}), "node.missing 还没有定义"),
    (lambda steps: steps[1].update(type="chat.shout"), "没有登记过这个动作"),
    (lambda steps: steps[2]["bind"].update({"node.root": "result.nodeId"}), "node.root 重复绑定"),
    (lambda steps: steps[0].update(next=["A02"]) or steps[7].update(next=["A01"]), "绕成了圈"),
    (lambda steps: steps[0].update(next=["A99"]), "指着没有的一步"),
    (lambda steps: steps[0]["expect"].append({"check": "db.magic"}), "没有这个检查"),
    (lambda steps: steps[1].update(id="A01"), "步骤编号重了"),
    (lambda steps: steps[1].update(refusedCode="request_reused"), "指定 refusedCode 时必须写出 refused"),
])
def test_a_broken_case_is_refused_before_anything_runs(tmp_path, change, words):
    case = json.loads(all_cases()["CORE-BRANCH-001"].read_text(encoding="utf-8"))
    change(case["steps"])
    path = tmp_path / "bad.json"
    path.write_text(json.dumps(case), encoding="utf-8")
    with pytest.raises(BadCase, match=words):
        read_case(path)


def test_every_case_in_the_library_is_well_formed():
    assert {read_case(path)["caseId"] for path in all_cases().values()} == set(all_cases())


def test_steps_follow_next_and_keep_the_written_order():
    steps = [{"id": "A1", "next": ["A3", "A2"]}, {"id": "A2", "next": ["A4"]}, {"id": "A3", "next": ["A4"]}, {"id": "A4"}]
    assert [step["id"] for step in ordered(steps)] == ["A1", "A3", "A2", "A4"]


def test_names_and_ids_never_get_mixed_up():
    names, one, two = Bindings(), "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
    names.bind("node.a", one)
    names.bind("node.a", one)  # 同一件事说两遍没关系
    for name, value in (("node.a", two), ("node.b", one), ("node.c", "")):
        with pytest.raises(BindingError):
            names.bind(name, value)
    assert names.resolve({"x": [{"$ref": "node.a"}], "话": "说到 node.a 不算"}) == {"x": [one], "话": "说到 node.a 不算"}
    assert names.named({"a": one, "b": two, "c": f"正文里的 {one}"}) == {"a": "node.a", "b": "?没登记的编号", "c": f"正文里的 {one}"}
    assert refs({"a": {"$ref": "node.a"}, "b": ["node.b"]}) == {"node.a"}


def test_differences_point_at_the_exact_place():
    left = {"nodes": {"a": {"title": "甲", "sources": [["b", None]]}}, "x": NONEMPTY}
    assert differences("t", left, {"nodes": {"a": {"title": "甲", "sources": [["b", None]]}}, "x": "有"}) == []
    found = differences("t", left, {"nodes": {"a": {"title": "乙", "sources": [["b", "m"]]}, "c": {}}, "x": ""})
    assert [item.path for item in found] == ["nodes.a.sources[0][1]", "nodes.a.title", "nodes.c", "x"]
    assert differences("t", 1, True) and differences("t", None, "") and not differences("t", 1.0, 1.01)


def test_nothing_reaches_outside_the_sandbox(tmp_path, monkeypatch):
    """合成的“正式数据”放在假的主目录里，直接指、绕着指、用链接指，都进不去。"""
    home = tmp_path / "home"
    treasure = home / ".deepmind-query"
    treasure.mkdir(parents=True)
    (treasure / "deep_mind.db").write_text("真的对话")
    monkeypatch.setattr(Path, "home", lambda: home)
    for bad in (treasure, treasure / "runs", home, home / "Desktop" / "x", tmp_path):
        with pytest.raises(Blocked):
            check_root(bad)
    box = Sandbox.create(tmp_path / "runs", "r1", "case", "a1")
    with pytest.raises(Blocked):
        Sandbox.create(tmp_path / "runs", "r1", "case", "a1")  # 有东西就不覆盖
    with pytest.raises(Blocked):
        box.path("..", "..", "..", "..", "home")
    (box.folder / "db" / "link").symlink_to(treasure)
    with pytest.raises(Blocked):
        inside(box.folder / "db" / "link" / "deep_mind.db", box.folder)
    assert (treasure / "deep_mind.db").read_text() == "真的对话"
    stranger = Sandbox(tmp_path / "runs", "r1")
    stranger.discard()
    assert box.folder.exists()  # 没有自己记号的目录不删
    box.discard()
    assert not box.folder.exists()


def test_the_engine_inherits_no_keys_or_proxies(tmp_path, monkeypatch):
    for name in ("OPENAI_API_KEY", "DEEPSEEK_API_KEY", "HTTPS_PROXY", "OPENAI_BASE_URL"):
        monkeypatch.setitem(os.environ, name, "不该带进去")
    given = Sandbox.create(tmp_path / "runs", "r1", "a1").environment()
    assert "不该带进去" not in given.values()
    assert given["ENV_FILE"] == "" and given["HOME"].startswith(str(tmp_path)) and str(tmp_path) in given["DATABASE_URL"]
