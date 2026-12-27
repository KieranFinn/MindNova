"""构建产品界面，启动临时数据库和离线引擎，对话中的图示压力与性能实测。"""
import argparse
import json
import os
import plistlib
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

import httpx

from testing.runner.pages import build
from testing.runner.sandbox import Engine, KEPT, ROOT, Sandbox, check_root

SPECS = [
    {"kind": "gradient"},
    {"kind": "function", "expression": "a*sin(b*x)+c"},
    {"kind": "neural"},
    {"kind": "fourier"},
    {"kind": "algorithm", "values": [7, 1, 6, 3, 5, 2]},
    {"kind": "network", "nodes": ["模型", "数据", "损失", "优化"], "edges": [[0, 2], [1, 0], [2, 3], [3, 0]]},
    {"kind": "solar"},
    {"kind": "custom", "js": "for(let i=0;i<80;i++){const u=2*pi*i/80;circle(w/2+85*cos(u),h/2+85*sin(u),5+2*cos(4*a*u+t),1);}"},
]


def varied_spec(spec: dict, n: int) -> dict:
    """模拟不同回答和参数的混合负载，避免跨轮复用同一自定义画面。"""
    scale = n / 100
    by_kind = {
        "gradient": {"params": {"rate": round(.08 + scale, 2)}},
        "function": {"params": {"b": round(.5 + 2 * scale, 2)}},
        "neural": {"params": {"bias": round(-1 + 2 * scale, 2)}},
        "fourier": {"params": {"frequency": round(.25 + 3 * scale, 2), "terms": n % 16 + 1}},
        "algorithm": {"values": [7, 1, 6, 3, 5, 2, n]},
        "network": {"nodes": ["模型", "数据", f"损失 {n + 1}", "优化"], "params": {"distance": round(.5 + scale, 2)}},
        "solar": {"params": {"velocity": round(.75 + .005 * n, 3)}},
        "custom": {"js": SPECS[-1]["js"].replace("4*a*u+t", f"4*a*u+t+{n}*0.1"), "params": {"a": round(1 + scale, 2)}},
    }
    return {**spec, **by_kind[spec["kind"]]}


def populate(engine: Engine, rounds: int, varied: bool) -> dict:
    """走正式对话服务逐轮写入。只有模型的响应由测试探针代替，不能绕过校验直接灌表。"""
    with httpx.Client(base_url=engine.base + "/api/v1", trust_env=False, timeout=20) as api:
        def area(name):
            r = api.post("regions", json={"name": name})
            r.raise_for_status()
            return r.json()
        small = area("简短对话")
        many = area(f"同一对话 · {rounds * len(SPECS)} 张图")
        start = time.monotonic()
        node = many["rootNodeId"]
        total = rounds * len(SPECS)
        for n in range(rounds):
            pieces = [f"第 {n + 1} 组。每张图保留独立的进度和参数。"]
            for idx, spec in enumerate(SPECS):
                if varied:
                    spec = varied_spec(spec, n)
                body = {**spec, "title": f"实验 {n * 8 + idx + 1} · {spec['kind']}"}
                pieces += ["```mindnova\n" + json.dumps(body, ensure_ascii=False) + "\n```", "切换到下一个实验，比较当前状态。"]
            engine.control("POST", "fault", {"point": "model.answer", "action": "answer", "task": "chat", "text": "\n\n".join(pieces)})
            response = api.post(f"nodes/{node}/messages?stream=v2", json={
                "request_id": str(uuid.uuid4()), "content": f"第 {n+1} 组交互演示，含自定义图示", "figures": "prefer",
            })
            response.raise_for_status()
            assert "event: done" in response.text, n
        rows = api.get(f"nodes/{node}/figures").raise_for_status().json()
        assert len({item["id"] for item in rows}) == total == len(rows), len(rows)
        if varied:
            assert len({item["spec"]["js"] for item in rows if item["spec"]["kind"] == "custom"}) == rounds
            print(f"已确认 {rounds} 段互不相同的自定义程序和不同实验参数。", flush=True)
        print(f"已通过真实本地对话接口构造 {total} 个不同图示 ID，{time.monotonic() - start:.2f} 秒。", flush=True)
        return {"small": small["id"], "many": many["id"], "total": total}


def malformed(engine: Engine) -> dict:
    """让合成提供方给出无效数据，测试预览和持久化的同一组界限。"""
    with httpx.Client(base_url=engine.base + "/api/v1", trust_env=False, timeout=20) as api:
        area = api.post("regions", json={"name": "损坏描述与隔离环境"}).raise_for_status().json()
        node = area["rootNodeId"]
        fixtures = [
            [
                '{"kind":"function","expression":"a*x",}',
                '{"kind":"solar","kind":"function"}',
                '{"kind":"gradient","params":{"rate":0.1,"rate":1.3}}',
                '{"kind":"network","nodes":["甲","乙"],"edges":[[0,3]]}',
                '{"kind":"solar","title":"' + "字" * 6000 + '"}',
                '{"kind":"function","expression":"1e5000+x"}',
                '{"kind":"neural","params":{"input":null}}',
                '{"kind":"chart","values":[3,5,8]}',
            ],
            [
                json.dumps({"kind": "custom", "js": code, "html": html, "css": css}, ensure_ascii=False)
                for code, html, css in [
                    ("circle(1,2,3,4);", '<img src="https://example.invalid/pixel">', ""),
                    ("circle(1,2,3,4);", "", "canvas{background:url(https://example.invalid/)}"),
                    ("while(true){}", "", ""),
                    ("for(let i=0;i<999999;i++){circle(i,i,3,1);}", "", ""),
                    ("fetch('https://example.invalid/');", "", ""),
                    ("localStorage.getItem('example');", "", ""),
                    ("window.dmqBridge.postMessage('example');", "", ""),
                    ("circle(w/2,h/2,40+8*cos(t),1);", "<p>仍可使用</p><canvas></canvas>", ""),
                ]
            ],
        ]
        for index, group in enumerate(fixtures):
            lead = "先看这一段说明，异常描述会在本地截断。"
            items = [lead] + ["```mindnova\n" + line + "\n```" for line in group]
            items += ["最后一幅图正常，这段正文也要保留。"]
            engine.control("POST", "fault", {"point": "model.answer", "action": "answer", "task": "chat", "text": "\n\n".join(items)})
            response = api.post(f"nodes/{node}/messages?stream=v2", json={
                "content": "自定义交互图示，演示边界条件 " + str(index), "figures": "prefer", "request_id": str(uuid.uuid4()),
            }).raise_for_status()
            assert "event: done" in response.text, index
        rows = api.get(f"nodes/{node}/figures").raise_for_status().json()
        assert sorted((r["spec"]["kind"], r["anchors"][0]["slot"]) for r in rows) == [("chart", 7), ("custom", 7)], [
            (r["spec"]["kind"], r["anchors"][0]["slot"]) for r in rows
        ]
        print("✓ 14 个异常描述未入库，保留后续 2 张有效图和原文。", flush=True)
        return {"area": area["id"]}


@contextmanager
def watch_graphics(folder: Path):
    """AGX 为整机统计，采样不保存其它系统信息。"""
    readings = []
    stop = threading.Event()

    def poll():
        if sys.platform != "darwin":
            return
        try:
            while not stop.is_set():
                raw = subprocess.check_output(["ioreg", "-a", "-r", "-c", "AGXAccelerator", "-d", "1"], timeout=2)
                item = plistlib.loads(raw)[0]["PerformanceStatistics"]
                readings.append(dict(
                    at=int(time.time() * 1000), device=item["Device Utilization %"], renderer=item["Renderer Utilization %"],
                    tiler=item["Tiler Utilization %"], systemInUse=item["In use system memory"],
                ))
                stop.wait(.2)
        except (IndexError, KeyError, OSError, subprocess.SubprocessError, ValueError):
            print("当前系统没有可用的 AGX 利用率计数器。", flush=True)

    task = threading.Thread(target=poll, daemon=True)
    task.start()
    try:
        yield
    finally:
        stop.set()
        task.join(timeout=3)
        (folder / "gpu.json").write_text(json.dumps(readings, separators=(",", ":")))
        print("AGX 整机采样", len(readings), "次", flush=True)


def measure():
    parser = argparse.ArgumentParser()
    parser.add_argument("case", choices=["latency", "stress", "mobile", "edge", "functional", "focus", "numeric", "grounded"])
    parser.add_argument("--rounds", type=int, default=24, choices=range(1, 101))
    parser.add_argument("--repeats", type=int, default=3, choices=range(1, 16))
    parser.add_argument("--varied", action="store_true")
    parser.add_argument("--software", action="store_true")
    args = parser.parse_args()
    folder = check_root(Path(os.environ["MINDNOVA_RECORD_DIR"]))
    box = Sandbox.create(folder, "figure-" + args.case)
    engine = Engine(box, pages=build(folder), FAKE_CHUNK_DELAY="0.018")
    context = {k: os.environ[k] for k in (*KEPT, "HOME", "PLAYWRIGHT_BROWSERS_PATH") if k in os.environ}
    try:
        engine.start()
        assert engine.control("GET", "hello")["provider"] == "fake"
        fixtures = populate(engine, args.rounds, args.varied) if args.case in ("stress", "mobile") else {}
        if args.case == "edge":
            fixtures = malformed(engine)
        options = dict(case=args.case, varied=args.varied, software=args.software, repeats=args.repeats, **fixtures)
        script = ["node", "testing/drivers/figure_lab.mjs"]
        scenario = {"FIGURE_URL": engine.base, "FIGURE_DIR": str(folder), "FIGURE_OPTIONS": json.dumps(options)}
        if args.case == "numeric":
            # 只重放原始合成测试的两条公开错误答复。其余六步走离线模型，不伪装为真实调用。
            for contains, wrong in (
                ("为什么现在出现了震荡", "当前 rate=0.2、curvature=1.5，倍率 1−0.2×1.5=0.7。|0.7|<1，轨迹单调衰减收敛，不会振荡；要振荡需 rate·curvature>2，即 rate>1.33。"),
                ("为什么地球质量达到原来的十倍", "二体公转周期取决于太阳与地球总质量 M+m。地球质量仅太阳的约三百万分之一，增至十倍后总质量仍几乎不变，故周期变化极小。"),
            ):
                engine.control("POST", "fault", {"point": "model.answer", "action": "answer",
                                                 "task": "chat", "contains": contains, "text": wrong})
        if args.case in ("focus", "numeric", "grounded"):
            suffix = "focus" if args.case == "focus" else "grounded"
            script = ["node", f"testing/live/figure_{suffix}.mjs", "figure-" + suffix]
            scenario = {"LIVE_URL": engine.base, "LIVE_RECORD": str(folder), "MINDNOVA_TOUR_MODE": "practice"}
        with watch_graphics(folder):
            result = subprocess.run(script, cwd=ROOT, timeout=600, env=context | scenario)
        seen = engine.control("GET", "seen", timeout=30)
        assert not seen["blocked"] and not any(call["physical"] for call in seen["calls"])
        print("已核对合成模型调用", len(seen["calls"]), "次，外发 0 次。", flush=True)
        if args.case in ("numeric", "grounded") and result.returncode == 0:
            report = json.loads((folder / "tour.json").read_text())
            assert report["localCorrections"] == (2 if args.case == "numeric" else 0)
            assert all(report["verified"].values())
            assert len(seen["calls"]) == 8
        return result.returncode
    finally:
        engine.stop()


if __name__ == "__main__":
    sys.exit(measure())
