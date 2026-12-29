"""同一份合成材料走真实编译、入库、个人观测和离线导出。"""
import json
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from domain.figure_specs import parse_body
from domain.probes import measure, progress
from services.answer_illustration import _assemble
from tests.test_figure_storage import source, illustrate, new_region, route, key
from tests.test_mgl_machine import example


def pendulums():
    objects = [dict(id="bar", type="box", pos=[0,2,0], size=[8,.10,.18], color="muted")]
    variables = {}
    for side, x, color, mass in (("A", -2, "accent", ".4"),("B", 2, "secondary", ".4*mass^(1/3)")):
        angle = "angle"+side
        variables[angle] = "swing*pi/180*cos(tau*t/period"+side+")"
        point = [f"{x}+2.5*len{side}*sin({angle})", f"2-2.5*len{side}*cos({angle})",0]
        objects.extend([dict(id="rod"+side, type="tube", path=[[x,2,0],point], radius=.025, color="muted"),
            dict(id="bob"+side, name="甲" if side=="A" else "乙", type="sphere", color=color, pos=point, size=[mass]*3)])
    def question(prompt, reasons, tips):
        return dict(prompt=prompt, labels=["甲周期","乙周期"], reasons=dict(zip(("lt","eq","gt"),reasons)),
                    reflect=dict(zip(("lt","eq","gt"),tips)))
    def probe(name, length, mass):
        return dict(id=name, rule="period", left="periodA", right="periodB", drag="swing", unit="s", timed=True,
                    inputs={"lenA":1,"lenB":length,"mass":mass})
    return dict(kind="scene",title="单摆 · 谁先回来？",duration=4,camera=[0,0],objects=objects,vars=variables,
        goal="通过对照实验分辨影响周期的因素", guide="小角度理想单摆，忽略摩擦和空气阻力。甲在左，乙在右。",
        review="在小角度近似下共用同一重力加速度，周期由摆长决定。",
        controls=[dict(key="swing",label="初始角",unit="°",min=2,max=12,initial=7,step=1),
            dict(key="mass",label="乙与甲的质量比",min=1,max=5,initial=2,step=1),
            *[dict(key="len"+s,label="甲摆长" if s=="A" else "乙摆长",unit="m",min=.4,max=1.6,initial=1,step=.1) for s in "AB"]],
        logic=dict(state={},derive={"periodA":"tau*sqrt(lenA/9.81)", "periodB":"tau*sqrt(lenB/9.81)",
            "energy":"mass*(1-cos(swing*pi/180))"},rules=[dict(id="period",stop=True)],
            probes=[probe("changeMass",1,4),probe("changeLength",.5,1)]),
        readings=[dict(label="甲周期",value="periodA",unit="秒"),dict(label="乙周期",value="periodB",unit="秒")],
        mel=dict(given="两摆从相同的 {swing} 度释放。",aim="比较回到原位置且运动方向相同所需时间。",
            rules={"period":dict(title="一个周期",clue="摆长分别为 {lenA} 米与 {lenB} 米。",
                why="小角度下重力和惯性都随质量增加，质量约去。周期与摆长的平方根成正比。",
                result="甲用时 {periodA} 秒，乙用时 {periodB} 秒。",otherwise="大角度时需重新考虑振幅。",
                focus=["bobA","bobB","bar"])},
            predictions=dict(changeMass=question("摆长相同，乙的质量变成甲的四倍。谁先回到起点？",
                ["甲更轻，也许更灵活","重力和惯性可能相互抵消","乙更重，可能加速更快"],
                ["甲的惯性更小，可它受到的回复力也更小，这两项能否抵消？",
                 "如果改动摆长，质量抵消还足以保证周期相同吗？","乙的回复力更大，但它的惯性是否也按同样比例增加？"]),
                changeLength=question("两球等重，乙的摆长减半。谁先回到起点？",
                ["甲的速度可能更大","相同重力加速度可能使周期相同","乙摆更短，可能更快回来"],
                ["甲经过最低点的速度较大，但它需要走过多长的弧线？","相同角度下，摆长会怎样影响角加速度？","如果摆长减为四分之一，周期还会怎样变？"]))))


def chart():
    data=example()
    data["logic"]["derive"]={"double":"2*idx"}
    data["logic"]["probes"]=[dict(id="first",rule="move",left="double",right="limit",inputs={"limit":4})]
    data["mel"]=dict(given="输入{limit}",aim="核对选择",rules={r["id"]:dict(title=r["id"],clue="当前{idx}",
        why="与{limit}比较",result="位置{after.idx}",otherwise="检查边界") for r in data["logic"]["rules"]},
        predictions={"first":dict(prompt="终点时比较",labels=["位置的两倍","输入值"],reasons=dict(lt="小",eq="相等",gt="大"))})
    return data


def compile_model(data):
    return _assemble(data, "", None, False, {})[1].spec


@pytest.mark.parametrize("factory",[pendulums,chart])
def test_roundtrip_and_mel_cannot_grade(factory):
    data=factory()
    spec=compile_model(data)
    assert parse_body(json.dumps(spec))==spec
    assert all(v["ruleId"] in spec["narration"]["rules"] for v in spec["walk"]["steps"])
    next(iter(data["mel"]["predictions"].values()))["correct"]="lt"
    with pytest.raises(ValueError):
        compile_model(data)


def test_comparisons_and_personal_schedule():
    data=pendulums()
    m=compile_model(data)["logic"]
    params={c["key"]:c["initial"] for c in data["controls"]}
    assert [measure(m,p,{**params,**p["inputs"]})["relation"] for p in m["probes"]]==["eq","gt"]
    data["mel"]["rules"]["period"]["result"]="{periodA} > {periodB}"
    with pytest.raises(ValueError,match="相反"):
        compile_model(data)
    now=datetime.now()
    event=SimpleNamespace(actor="user",mode="live",kind="figure.predicted",at=now,
        evidence=dict(probeId="a",matched=False,choice="lt",params={},framework="f"))
    assert not progress([event],"f",now)["a"]["due"]
    assert progress([event],"f",now+timedelta(days=3))["a"]["due"]
    assert not progress([event],"other",now)


async def test_submit(client):
    region=await new_region(client)
    node=region["rootNodeId"]
    body=await source(client,node,region["id"])
    class Plans:
        async def chat_stream(self, messages, json_output=False):
            assert "probes" in messages[0]["content"] and "predictions" in messages[0]["content"]
            yield json.dumps(pendulums(),ensure_ascii=False)
    response=await illustrate(client,node,body,Plans())
    assert response.status_code==200,response.text
    figure=response.json()
    base=route(node)+"/figures"
    url=base+"/"+figure["id"]+"/predictions"
    request=dict(version=1,framework=figure["framework"],probeId="changeMass",choice="gt",requestId=key(),
                 params=dict(lenA=1,lenB=1,mass=4,swing=9))
    assert (await client.post(url,json={**request,"matched":True})).status_code==422
    assert (await client.post(url,json={**request,"params":{**request["params"],"lenB":.5}})).status_code==422
    result=await client.post(url,json=request)
    assert result.status_code==200,result.text
    assert not result.json()["matched"] and result.json()["seq"]>0
    assert (await client.post(url,json=request)).json()==result.json()
    assert (await client.get(url)).json()["changeMass"]["choice"]=="gt"
    assert (await client.get(base)).json()==[figure]
    units=(await client.get(route(node)+"/knowledge/units?regionId="+region["id"])).json()["units"]
    assert len(units)==1 and "cardIds" not in units[0] and "period" in units[0]["claim"]
    assert units[0]["evidenceSeqs"]==[result.json()["seq"]]
    assert units[0]["law"]==dict(figureId=figure["id"],framework=figure["framework"],ruleId="period")
    assert (await client.post(url,json={**request, "framework":"0"*32})).status_code==409
    other={**request,"probeId":"changeLength","requestId":key(),"params":dict(lenA=1,lenB=.5,mass=1,swing=7)}
    result=await client.post(url,json=other)
    assert result.json()["matched"]
    rows=(await client.get(route(node)+"/knowledge/units?regionId="+region["id"])).json()["units"]
    assert len(rows)==1 and len(rows[0]["examples"])==2 and "relations" not in rows[0]


def test_disconnected_reading_and_opposite_labels():
    data=pendulums()
    data["logic"]["probes"][0]["left"]="energy"
    with pytest.raises(ValueError,match="驱动画面"):
        compile_model(data)
    data=pendulums()
    data["mel"]["rules"]["period"]["why"]="甲周期小于乙周期"
    with pytest.raises(ValueError,match="相反"):
        compile_model(data)


def test_bad_scene_diagnostic_does_not_copy_reply():
    from services.answer_illustration import _diagnosis, _invalid
    data=pendulums()
    data["objects"][0]["pos"][0]="private-marker()"
    with pytest.raises(ValueError) as problem:
        compile_model(data)
    report=_diagnosis(problem.value).details
    assert report["stage"] in ("objects","formula")
    assert "objects[0]" in str(_invalid(problem.value))
    assert "private-marker" not in json.dumps(report)
