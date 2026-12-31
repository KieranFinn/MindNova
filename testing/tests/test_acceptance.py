"""验收条件只绑定本次真实执行的内容，未跑过、同名前缀歧义和没有画面的记录不得冒充通过。"""
from testing.recording.acceptance import Evidence, render
from testing.recording.criteria import CRITERIA


def observed(lines="", state="passed"):
    run = {
        "items": [
            {"kind": "video", "title": "查看说明", "state": state, "id": "video"},
            {"kind": "native", "state": "passed", "id": "mac", "chapters": [{"name": "第一次打开", "time": 3}]},
        ],
        "logs": [{"name": "backend", "key": "unit", "events": [[0, lines]]}],
    }
    raw = dict(runId="sample", startedAt="2026-12-26", app={"version": "1.12", "worktreeDigest": "abc"},
               cases=[dict(caseId="C", platform="api", attempt="a1", title="创建", status="passed")],
               scenarios={"passed": 1, "planned": 1}, actions={"passed": 1, "planned": 1}, model={"externalCalls": 0},
               plan={"missingPlatforms": ["android"]}, tasks=[], overall="incomplete")
    return Evidence(run, raw, "run.html")


def test_graph_has_complete_nonempty_checks_for_each_section():
    ids = [row[0] for row in CRITERIA]
    assert len(ids) == len(set(ids)) == 20
    for prefix, count in {"A": 4, "G": 3, "M": 5, "C": 3, "P": 3, "S": 2}.items():
        assert [k for k in ids if k.startswith(prefix)] == [f"{prefix}{i:02d}" for i in range(1, count + 1)]
    for _, _, *proof in CRITERIA:
        assert proof and all(item.split()[0] in {"n", "b", "a", "r", "v"} for item in proof)


def test_command_status_and_all_parameters_are_required_and_ambiguous_matches_are_rejected():
    data = "test_s.py::test_go[one] PASSED [ 1%]\ntest_s.py::test_go[two] "
    assert observed(data + "PASSED").row("x", "demo", "b go")["status"] == "passed"
    assert observed(data + "SKIPPED").row("x", "demo", "b go")["status"] == "unverified"
    assert observed(data + "FAILED").row("x", "demo", "b go")["status"] == "failed"
    ambiguous = observed(data + "PASSED\ntest_s.py::test_go_fast PASSED")
    assert ambiguous.row("x", "demo", "b go")["status"] == "unverified"
    assert observed(state="failed").row("x", "demo", "v 查看说明")["status"] == "failed"
    assert observed().row("x", "demo", "v 查看说明", "b missing")["status"] == "unverified"
    assert observed().row("x", "demo")["status"] == "unverified"


def test_links_target_the_correct_recording_log_line_native_chapter_and_case():
    data = observed("source::test_a_b PASSED")
    row = data.row("x", "demo", "v 查看说明", "b a_b", "n 第一次", "a C")
    assert row["status"] == "passed"
    assert [p["url"] for p in row["evidence"]] == [
        "测试回放.html#id=video&view=all", "测试回放.html#id=unit&view=all&find=%3A%3Atest_a_b",
        "测试回放.html#id=mac&view=all&t=2.75", "run.html#C-api-a1",
    ]
    report = data.assemble()
    report["coverage"] = "输入<script>bad</script>"
    html = render(report)
    assert "<script" not in html and "0/16</strong><span>图谱验收" in html and "未验证 Android" in html
    assert "default-src 'none'" in html
