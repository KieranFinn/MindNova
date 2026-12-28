"""模型输出和本地手动修改都不可信，只允许图示协议中的有限数据。"""

import json

import pytest

from domain.datetime_utils import utc_now
from domain.diagram_candidates import sources
from domain.evidence import Turn, fragments_of
from domain.figure_blocks import MAX_BYTES, blocks, excerpt, for_context, prose
from domain.figure_specs import parse_body, parse_patch, normalize
from domain.figures import valid_state
from domain.message import Message
from tests.graphics_examples import quantitative
from tests.test_inline_figures import VIEW


def spec(**fields):
    return parse_body(json.dumps(fields))


def scene(key):
    model = quantitative(key)
    del model["review"]
    return model


@pytest.mark.parametrize("eol", ["\r", "\n", "\r\n"])
def test_independent_slots_ordinary_code_unfinished_and_multibyte_limit(eol):
    raw = eol.join([
        "前文", "````python", "```mindnova", "隐藏样例", "```", "````",
        "~~~md", "```mindnova", "普通代码", "```", "~~~",
        "    ```mindnova", "缩进代码", "    ```",
        "   ```   mInDnOVA  ", '{"kind": "chart", "values": [1, 2]}', "   ````",
        "```mindnova", "{坏数据", "```",
        "```mindnova", "中文" * (MAX_BYTES // 4), "```",
        "```mindnova", '{"kind": "flow", "nodes": ["起点", "终点"], "edges": [[0, 1]]}', "```",
        "后文", "```mindnova", "未完成",
    ])
    found = list(blocks(raw))
    assert [item.slot for item in found] == list(range(5))
    assert [parse_body(b.body) for b in found] == [{"kind": "chart", "values": [1, 2]}, None, None, {"kind": "flow", "nodes": ["起点", "终点"], "edges": [[0, 1]]}, None]
    assert found[2].body is None and found[4].body is None
    visible = prose(raw)
    assert all(piece in visible for piece in ("前文", "隐藏样例", "普通代码", "缩进代码", "后文"))
    assert all(piece not in visible for piece in ("chart", "坏数据", "中文", "flow", "未完成"))
    masked = prose(raw, preserve_offsets=True)
    assert len(masked) == len(raw) and masked.index("后文") == raw.index("后文")


def test_redaction_preserves_source_ranges_and_never_modifies_user_code():
    text = '梯度下降需要设置初始参数。\n```mindnova\n{"kind":"custom","js":"隐私脚本。重要数据"}\n```\n学习率影响收敛速度。'
    question = Message("q", "n", "user", "什么是梯度下降？", utc_now(), seq=1)
    answer = Message("a", "n", "assistant", text, utc_now(), seq=2)
    turn = Turn("q", question, answer)
    assert for_context(Message("u", "n", "user", text, utc_now())).content == text
    assert "隐私" not in for_context(answer).content
    fragments = [f for f in fragments_of("n", [turn]) if f.message_id == answer.id]
    assert [text[f.start:f.end] for f in fragments] == ["梯度下降需要设置初始参数。", "学习率影响收敛速度。"]
    assert not excerpt(answer, text.index("隐私"), text.index("重要"))
    assert "隐私" not in sources([turn], [answer.id])[0].text
    with pytest.raises(ValueError):
        sources([turn], selection=(answer.id, "隐私脚本"))


@pytest.mark.parametrize("body", [
    "", "[]", "null", "{}", '{"kind":"flow","kind":"chart","values":[1]}', '{"kind":"unknown"}',
    '{"kind":"chart","values":[1],"params":{"scale":1,"scale":2}}', '{"kind":"chart","values":[NaN]}',
    '{"kind":"chart","values":[1e999999]}', '{"kind":"chart","values":[1],"params":{"scale":true}}',
    '{"kind":"patch","params":{"bias":2}}', '{"kind":"chart","values":[1],"params":null}',
    '{"kind":"chart","values":[0],"labels":["\\ud802"]}', '{"kind":"chart","values":[1],"__proto__":{}}',
    '{"kind":"custom","js":"circle(a,b,c,1);"}', '{"kind":"chart","values":[1],"title":"a\\nforged"}',
    '{"kind":"flow","nodes":["a","b"],"edges":[[0,0]]}',
    "[" * 5000 + "]" * 5000, '{"kind":"chart","values":[' + "1" * 9000 + "]}",
])
def test_malformed_data_has_no_effect(body):
    assert parse_body(body) is None


@pytest.mark.parametrize("invalid", [
    {**scene("fourier"), "controls": [{**scene("fourier")["controls"][0], "step": -.5}, scene("fourier")["controls"][1]]},
    {**scene("gradient"), "controls": [*scene("gradient")["controls"][:2], {**scene("gradient")["controls"][2], "initial": -7}]},
    {"kind": "network", "nodes": ["a", "b"], "edges": [[1, 2]]},
    {"kind": "network", "nodes": ["a" * 49, "b"], "edges": [[0, 1]]},
    {"kind": "network", "nodes": ["a", "b"], "edges": [[0, 1]] * 65},
    {"kind": "tree", "nodes": ["a", "b", "c"], "edges": [[0, 1], [1, 0]]},
    {"kind": "tree", "nodes": ["a", "b", "c"], "edges": [[0, 1], [2, 1]]},
    {"kind": "flow", "nodes": ["a", "b"], "edges": [[0, True]]},
    {"kind": "chart", "values": [1, 3], "labels": ["x"]},
    {"kind": "chart", "values": [1_000_001]},
    {"kind": "chart", "values": []},
    {"kind": "chart", "values": [1, 3], "params": {"scale": 0}},
    {**scene("solar"), "js": "alert()"},
    {**scene("solar"), "time": 2},
    {**scene("gradient"), "vars": {"factor": "rate+rate2"}},
])
def test_invalid_scene_fields(invalid):
    assert not spec(**invalid)


def test_patch_permission_and_limits():
    update = '{"kind":"patch","params":{"rate":2}}'
    model = normalize(scene("gradient"))
    assert not parse_body(update)
    assert not parse_patch(update, normalize(scene("neural")))
    assert parse_patch(update, model) == {"rate": 2}
    assert not parse_patch('{"kind":"patch","params":{"rate":3}}', model)
    assert not parse_patch('{"kind":"patch","params":{"rate":1,"rate":2}}', model)
    assert not parse_patch('{"kind":"patch","params":{}}', model)
    assert not parse_patch('{"kind":"patch","id":"other","params":{"rate":1}}', model)
    assert not parse_patch(update.ljust(1025), model)
    assert parse_patch(update.ljust(1024), model) == {"rate": 2}


def curve(expr):
    data = scene("function")
    data["controls"].extend(dict(key=k, label=k, min=1, max=3, initial=2) for k in "bc")
    data["vars"] = {"x": ".1+t/10"}
    data["objects"][1]["pos"] = [expr, "a*t+b+c", 0]
    return data


@pytest.mark.parametrize("expr", [
    "a*sin(b*x)+c", "pow(-.25e+2,2)^x", "max(2,sqrt(abs(x)))", "-pi+π/exp(1)", "2**3**2",
    "atan2(a,b)+log(sqrt(x*x+c*c))/log(10)+(exp(x)-exp(-x))/2", "min(1,ceil(x)) % 2",
    "Math.sin(x)", 2, "x".ljust(161), "(" * 25 + "x" + ")" * 25,
])
def test_supported_functions(expr):
    data = spec(**curve(expr))
    assert data and data["objects"][1]["pos"][0] == (expr.strip() if isinstance(expr, str) else expr)


@pytest.mark.parametrize("expr", [
    "constructor(x)", "x.y", "sin()", "tan(x, 1)", "2x", "4***3", "", True, "abs(x)alert(1)", "x;x",
    "(x", "x =", "[x]", "((x))**", "1+" * 96 + "2", "1+" * 60 + "2", "(" * 250 + "x" + ")" * 250, "1e999",
    "Math.random()", "function(){ return x; }", "x=>x", "x || 2", "x^" * 25 + "2", "window.open('...')",
    "sinh(x)+tanh(x)", "hypot(x,c)", "log10(x)", "-pi+π/e",
])
def test_untrusted_functions(expr):
    assert not spec(**curve(expr))


_DRAW = "circle(w/2,h/2,5+3*cos(t),1);"
_LOOP = "for(let i=0;i<256;i++){%s}"


def test_valid_and_bounded_custom():
    data = scene("custom")
    marker = data["objects"][1]
    marker.update(count=80, pos=["cos(tau*i/n)*(2+sin(a*t+t))", "sin(tau*i/n)*(2+sin(a*t+t))", 0])
    assert spec(**data)["objects"][1]["count"] == 80
    marker.update(count=96)
    assert spec(**data)
    marker.update(count=97)
    assert not spec(**data)
    marker.update(count=90)
    data["objects"] = [{**marker, "id": f"circle{i}"} for i in range(8)]
    assert len(spec(**data)["objects"]) == 8
    data["objects"].append({**marker, "id": "overflow", "count": 1})
    assert not spec(**data)


@pytest.mark.parametrize("html,css,js", [
    ("<script>BAD</script>", "", _DRAW),
    ("<h3 onclick=evil()>x</h3>", "", _DRAW),
    ("<canvas></canvas><canvas></canvas>", "", _DRAW),
    ("<img src='https://invalid'/>", "", _DRAW),
    ("<p>" + "x" * 1020 + "</p>", "", _DRAW),
    ("", "h3{background:url(https://invalid/)}", _DRAW),
    ("", "@import url(invalid);", _DRAW),
    ("", "h3{color:red}", _DRAW),
    ("", "p{color:var(--accent);position:absolute}", _DRAW),
    ("", "", _LOOP % (_DRAW * 3)), ("", "", _LOOP % (_LOOP % _DRAW)),
    ("", "", "while(1){}"), ("", "", "fetch('https://invalid')"), ("", "", "window.webkit.messageHandlers.app()"),
    ("", "", "eval(1)"), ("", "", "for(let i=0;i<257;i++){" + _DRAW + "}"),
    ("", "", "for(let i=0;i<a;i++){" + _DRAW + "}"), ("", "", "const a=1;" + _DRAW),
    ("", "", "const constructor=1;" + _DRAW), ("", "", "const e=2;" + _DRAW),
    ("", "", _LOOP % ("circle(" + ",".join(["1+" * 34 + "1"] * 4) + ");")),
    ("", "", "const q=q;" + _DRAW), ("", "", "line(a,b,c,3);"),
    ("", "", "const d=1;const d=2;" + _DRAW),
    ("", "", "const d=" + "3".ljust(165) + "+1;" + _DRAW),
    ("", "", "".join(f"const v{i}=0;" for i in range(27)) + _DRAW),
    ("", "", "const w1=4;"), ("", "", "const u=1;" * 500 + _DRAW),
])
def test_custom_rejects_unsafe_or_costly_content(html, css, js):
    model = scene("custom")
    assert spec(**model)
    assert not spec(kind="custom", html=html, css=css, js=js)
    for key, value in (("html", html), ("css", css), ("js", js)):
        if value:
            assert not spec(**model, **{key: value})
    assert not spec(**curve(js))


@pytest.mark.parametrize("state", [
    None, [], {"view": {}}, {"state": {}}, {"params": []}, {"params": {"rate": False}}, {"params": {"a": 1}},
    {"time": -1}, {"step": 1.5}, {"step": 1_000_001}, {"view": {**VIEW, "selected": -2}},
    {"view": {**VIEW, "zoom": .01}}, {"view": {**VIEW, "x": float("inf")}},
])
def test_untrusted_manual_state(state):
    with pytest.raises(ValueError):
        valid_state(normalize(scene("gradient")), state)
