"""MGL 2.0 的声明式规则、MEL 模板和现场往返。只用隔离输入。"""
import json
from copy import deepcopy

import pytest

from domain.figure_review import initial
from domain.figure_specs import parse_body
from domain.figures import valid_state
from domain.machine import execute, make_walk
from services.answer_illustration import _attach, _assemble
from domain.figure_review import outline


def example(space=False):
    data = dict(title="状态实验", goal="改变输入观察条件变化", guide="调整输入并比较分支", review="逐步检查边界、状态和终点",
                controls=[dict(key="limit", label="输入", min=0, max=10, initial=4, step=1)])
    if space:
        data.update(kind="scene", duration=8, objects=[dict(type="sphere", id="ball", name="位置",
                    pos=["pos", 0, 0])], readings=[dict(label="位置", value="pos")],
                    logic=dict(state={"pos": 0}, rules=[
                        dict(id="end", when="pos>=limit", stop=True),
                        dict(id="move", set={"pos":"pos+1"}, repeat=2)]))
    else:
        data.update(kind="chart", logic=dict(series=[1,3,6,8], ordered=True, state={"idx":0},
                    markers={"idx":"当前位置"}, rules=[
                        dict(id="end", when="idx>=length", stop=True),
                        dict(id="hit", when="at(idx)>=limit", stop=True),
                        dict(id="move", set={"idx":"idx+1"})]))
    return data


def finish(data):
    verified = initial(data, "1,3,6,8")
    assert "code" not in outline(verified.spec)["logic"]
    name = "pos" if data["kind"] == "scene" else "idx"
    rules = {r["id"]:dict(title=r["id"], clue="当前{"+name+"}", why="按输入{limit}判断",
             result=r["id"]+"结果{after."+name+"}", otherwise="排除未满足的条件",
             focus=["ball"]) for r in data["logic"]["rules"]}
    story = dict(given="输入{limit}", aim="观察变化", rules=rules)
    return _assemble({**data, "mel": story}, "", None, False, {})[1].spec


@pytest.mark.parametrize("space", [False, True])
def test_roundtrip(space):
    spec = finish(example(space))
    assert parse_body(json.dumps(spec)) == spec
    for limit, expected in [(0,1),(4,3),(10,6 if space else 5)]:
        params = {"limit":limit}
        walk = make_walk(spec,spec["narration"],"重新核对",params)
        assert len(walk["steps"]) == expected and walk["given"] == "输入"+str(limit)
        assert walk["steps"][-1]["title"] == ("end" if space or limit == 10 else "hit")
        valid_state(spec, dict(params=params, tour=dict(index=0,path=list(range(expected)),
                    mode="guide", elapsed=0, scripted=True, manual=False)))
    with pytest.raises(ValueError):
        valid_state(spec, dict(series=[2,1]))


def test_series_and_recompile():
    spec = finish(example())
    spec["logic"]["code"] = {"idx+1":[-50]}
    saved = parse_body(json.dumps(spec))
    assert saved and len(execute(saved["logic"], {"limit":4}, [2,5])) == 2
    valid_state(saved, {"params":{"limit":4},"series":[1,2,4,8,9]})
    with pytest.raises(ValueError):
        _attach(initial(example(), ""),dict(given="输入",aim="观看",rules={}))


def test_parallel_update_and_bounds():
    data = example()
    data["controls"] = []
    data["logic"].update(ordered=False,state={"a":1,"b":2},markers={},rules=[
        {"id":"swap","set":{"a":"b","b":"a"},"swap":[0,1],"stop":True}])
    logic = initial(data, "").spec["logic"]
    _, first, last = execute(logic, {"limit":2})[0]
    assert last["a"] == first["b"] and last["b"] == first["a"]
    assert first["@"][:2]==[1,3] and last["@"][:2]==[3,1]
    for bad in ["at(200)", "unknown", "1/0", "bad.call(2)"]:
        model = deepcopy(data)
        model["logic"]["rules"][0]["set"]["a"] = bad
        with pytest.raises((ValueError,ArithmeticError)):
            initial(model,"")
    data["logic"]["rules"].insert(0,{"id":"loop","set":{"a":"a"}})
    with pytest.raises(ValueError,match="步数"):
        initial(data,"")

def branching():
    return dict(kind="flow",title="分流",goal="切换条件，观察路径",guide="比较两侧的去向",review="核对入口和两个出口",
                nodes=["入口","向内","向外"],edges=[[0,1],[0,2]],
                controls=[dict(key="mode",label="方向",options=["内","外"],initial=0)],
                logic={"state":{"phase":0},"rules":[
                    dict(id="first",when="phase==0",set={"phase":1},node=0),
                    dict(id="inner",when="mode==0",stop=True,node=1),
                    dict(id="outer",stop=True,node=2)]})


def test_routes_match_edges_and_live_question():
    from domain.figures import Figure
    from services.figure_prompt import for_focus

    data = branching()
    checked = initial(data, "")
    story = dict(given="选择{mode}",aim="观察方向",
                 rules={row["id"]:dict(title=row["id"],clue="当前方向{mode}",why="按{mode}判断",
                         result="切换到{mode}",otherwise="另一路缺少必要条件") for row in data["logic"]["rules"]})
    spec = _attach(checked, story)
    fresh = parse_body(json.dumps(spec))
    assert fresh == spec
    walk = make_walk(spec, spec["narration"], "核对连线", {"mode":1})
    assert walk["steps"][-1]["focus"] == [2] and walk["given"] == "选择外"
    state = valid_state(spec, dict(params={"mode":1},tour=dict(index=1,path=[0,1],mode="guide",
                       elapsed=0,scripted=True,manual=False)))
    assert "选择外" in for_focus("当前条件是什么？", Figure("f","n",1,1,spec,state,())).text
    with pytest.raises(ValueError):
        valid_state(spec, {"params":{"mode":.5}})
    spec["edges"].pop()
    with pytest.raises(ValueError):
        valid_state(spec, state)


def readings_model():
    return dict(kind="scene", title="观测记录", goal="逐项读取", guide="修改观测值",
                review="逐项验证读数和区间", duration=6, controls=[],
                objects=[dict(id="marks", name="采样点", type="sphere", repeat="series",
                              pos=["index-(n-1)/2","value",0])],
                logic=dict(series=[2,5,4], state={"cursor":0}, derive={"reading":"at(cursor)"},
                           rules=[dict(id="last",when="cursor>=length-1",stop=True),
                                  dict(id="next",set={"cursor":"cursor+1"})]),
                mel=dict(given="读数 {series}", aim="观察全部 {length} 项",
                         rules={k:dict(title="采样 {cursor}", clue="当前 {reading}", why="共 {length} 项",
                                       result="观测到 {reading}", otherwise="检查 {cursor}", focus=["marks"])
                                for k in ("last","next")}))


def test_series_template_geometry_and_mel():
    from domain.scene_math import Compiler
    raw = readings_model()
    spec = _assemble(raw,"",None,False,{})[1].spec
    assert parse_body(json.dumps(spec)) == spec
    model = spec["objects"][0]
    assert model["count"] == "length"
    calc = Compiler(programs=spec["programs"])
    for data in [[-2], [12,3,3], list(range(32))]:
        env = execute(spec["logic"],{},data)[0][1]
        walk = make_walk(spec,spec["narration"],"已核对",{},data)
        assert len(walk["steps"]) == calc.calculate(model["count"],env) == len(data)
        for i, value in enumerate(data):
            assert calc.calculate(model["pos"][1],dict(env,i=i,n=len(data))) == value
            assert walk["steps"][i]["clue"] == f"当前 {value}"


@pytest.mark.parametrize("pos", [["index","value*0",0], ["index","at(0)+i*0",0], [0,0,0]])
def test_collection_rejects_unlinked_geometry(pos):
    raw = readings_model()
    raw["objects"][0]["pos"] = pos
    with pytest.raises(ValueError,match="数列未驱动"):
        _assemble(raw,"",None,False,{})


def test_restore_unnamed_affine_copies_without_mutating_source():
    from domain.figure_specs import limits_for, normalize
    raw = readings_model()
    raw.pop("review")
    raw.pop("mel")
    raw.update(controls=[dict(key="threshold",label="阈值",min=0,max=6,step=1,initial=4)],
               objects=[dict(id=f"dot{j}",type="sphere",pos=[2*x+1,1,2*j]) for j,x in enumerate([2,5,4])]
                       + [dict(id="gauge",type="box",name="位置",pos=["cursor",0,0])])
    raw["logic"]["derive"]["above"]="reading>threshold"
    original = deepcopy(raw)
    spec = normalize(raw,stored=True)
    assert spec["objects"][0]["count"]=="length" and raw == original
    assert limits_for(spec,[-8,10])["threshold"] == (-8,10,4)
    valid_state(spec,dict(series=[4,10],params={"threshold":10}))
    with pytest.raises(ValueError):
        valid_state(spec,dict(series=[4,10],params={"threshold":11}))
    raw["objects"][2]["pos"][0] += 1
    assert normalize(raw,stored=True)["objects"][0]["count"] == 1


@pytest.mark.parametrize("shadowed", [False, True])
def test_short_budget_and_guarded_stop_round_trip(shadowed):
    model = example(True)
    model["controls"][0].update(max=6, initial=3)
    move = dict(id="move", when="pos<=limit" if shadowed else "pos<limit", set={"pos":"min(pos+1,limit)"})
    end = dict(id="end", when="pos==limit", stop=True)
    model["logic"].update(limit=3, rules=[move, end])
    spec = finish(model)
    assert parse_body(json.dumps(spec)) == spec
    for n in range(7):
        params = {"limit": n}
        frames = execute(spec["logic"], params)
        assert [x[0] for x in frames] == ["move"]*n + ["end"]
        assert frames[-1][2]["pos"] == n and frames[-1][2]["tick"] == n + 1
        steps = make_walk(spec, spec["narration"], "路径", params)["steps"]
        assert len(steps) == n+1 and steps[-1]["result"] == f"end结果{n}"


def test_stop_snapshot_and_progress_by_series_or_time():
    from domain.machine import normalize_logic

    model = dict(series=[16,49], state={"idx":0}, derive={"reading":"at(idx)"}, rules=[
        dict(id="swap", when="at(0)<40", swap=[0,1]),
        dict(id="end", stop=True, set={"idx":1}, write=[1,50])])
    frames = execute(normalize_logic(model, []), {})
    assert frames[-1][1]["reading"] == 49 and frames[-1][2]["reading"] == 50
    timed = dict(state={}, derive={"clock":"tick"}, rules=[
        dict(id="wait", when="tick<4"), dict(id="end", stop=True)])
    frames = execute(normalize_logic(timed, []), {})
    assert len(frames) == 5 and frames[-1][2]["clock"] == 5


def test_conflicts_cycles_and_hard_limit_remain_blocked(tmp_path):
    from domain.machine import MachineBlocked, normalize_logic
    from services.answer_illustration import _save_blocked

    path = tmp_path / "last-mgl-failure.json"
    end = dict(id="end", when="pos==0", stop=True)
    stay = dict(id="stay", set={"pos":"pos"})
    for kind, rules in [
        ("stall", [stay, end, dict(end, id="also")]),
        ("stall", [stay, dict(id="fallback", stop=True)]),
        ("cycle", [dict(id="toggle", set={"pos":"1-pos"}), end]),
        ("limit", [dict(id="more", set={"pos":"pos+1"}), end])]:
        logic = normalize_logic(dict(state={"pos":0}, rules=rules, limit=2), [])
        with pytest.raises(MachineBlocked) as err:
            execute(logic, {})
        assert err.value.kind == kind
        _save_blocked(path, err.value)
        saved = json.loads(path.read_text())
        assert saved["kind"] == kind and "code" not in saved["logic"]
        assert len(saved["steps"]) == dict(stall=0, cycle=2, limit=96)[kind]
        assert list(tmp_path.iterdir()) == [path] and path.stat().st_mode & 0o077 == 0


def test_compacted_move_and_existing_stored_limits():
    from domain.machine import MachineBlocked, normalize_logic
    value = dict(state={"pos":0}, rules=[
        dict(id="advance", set={"pos":"min(2,pos+1)"}, repeat=8),
        dict(id="stop", when="pos==2", stop=True)], limit=1)
    events = execute(normalize_logic(value, []), {})
    assert [(name, after["tick"]) for name, _, after in events] == [("advance", 2), ("stop", 3)]
    with pytest.raises(MachineBlocked, match="步数"):
        execute(normalize_logic(value, [], stored=True), {})
