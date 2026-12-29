"""只在新库中跑经过核对的合成案例。用应用的真实 模型客户端 和浏览器消费录制。"""
import json
import math
import secrets
import shutil
import subprocess
import time
from datetime import datetime
from pathlib import Path

from testing.live.guard import MODEL, ORIGIN
from testing.live.run import tour
from testing.recording.bundle import load, read
from testing.recording.cassette import NoRecording
from testing.runner import plan as planning
from testing.runner import report
from testing.runner.journal import now
from testing.runner.sandbox import Blocked, check_root, inside

EXPECTED = {
    "figure-focus": ("只解释不改动，连续修改保留其他条件", tuple(range(1, 9))),
    "figure-grounded": ("核验当前图示的倍率、收敛性和日地质量比", tuple(range(1, 9))),
    "figures": ("交互图示七例，生成、追问、保存、导出与恢复", tuple(range(1, 22))),
    "figure-extras": ("扩展画布、流程、树图、统计和不配图", tuple(range(1, 15))),
    "roots": ("起点抽象与虚节点确认", (1, 2, 3, 4, 5, 6, 7, 8)),
    "analysis": ("三轮提问、追问建议、学习记录与报告引用", (1, 2, 3, 4, 5)),
    "discovery": ("寻找联系、分组命名、图示与融合", (1, 2, 3, 4, 5, 7, 8, 9)),
}


def plan(source: Path, rate: float = 0) -> dict:
    if not math.isfinite(rate) or (rate != 0 and not .1 <= rate <= 100):
        raise ValueError("速度 0 为即时回放，计时回放支持 0.1–100 倍")
    info, _ = read(source / "manifest.json")
    scenario = info.get("scenario")
    if not isinstance(scenario, str) or scenario not in EXPECTED:
        raise ValueError("只能回放现有的合成场景")
    checksum, tapes = load(source, scenario, MODEL, ORIGIN)
    if rate and any(tape["version"] == 1 for tape in tapes):
        raise ValueError("早期录制没有分块时间，只支持即时回放")
    spec = {"caseId": "RECORDED-" + scenario.upper(), "platform": "browser", "attempt": "a1"}
    return {
        "suite": "model-smoke", "mode": "replay", "scenario": scenario, "manifest": checksum, "rate": rate,
        "physicalRequests": len(tapes), "instances": [spec], "tasks": [], "leftOut": [], "missingPlatforms": [],
        "blocked": planning.missing_tools(True), "budget": {"externalCalls": 0, "seconds": 900},
        "app": planning.version(),
    }


def _stage(source: Path, folder: Path, spec: dict) -> None:
    # 固定这一次真正使用的文件和指纹。复跑不从报告里的任意目录加载文件。
    manifest, checksum = read(source / "manifest.json")
    if checksum != spec["manifest"]:
        raise NoRecording("运行计划制定后样本发生变化", "cassette_stale")
    folder.mkdir(mode=0o700)
    for name in ["manifest.json", *(item["file"] for item in manifest["files"])]:
        p = source / name
        if not p.is_file() or p.is_symlink() or p.parent != source or p.stat().st_size > 2_000_000:
            raise NoRecording("样本路径无效")
        shutil.copyfile(p, folder / name)
    actual, _ = load(folder, spec["scenario"], MODEL, ORIGIN)
    if actual != checksum:
        raise NoRecording("样本读取结果不一致")


def _result(spec: dict, folder: Path, code: int, elapsed: int) -> dict:
    scenario = spec["scenario"]
    title, checkpoints = EXPECTED[scenario]
    evidence = folder / "evidence"
    browser, transport = {}, {}
    if (evidence / "tour.json").is_file():
        browser = json.loads((evidence / "tour.json").read_text())
    if (evidence / "replay.json").is_file():
        transport = json.loads((evidence / "replay.json").read_text())
    actual = browser.get("completed", [])
    calls = transport.get("consumed", 0)
    success = (code == 0 and browser.get("mode") == "REPLAY" and browser.get("scenario") == scenario
               and not browser.get("errors") and not browser.get("outside") and len(actual) == len(checkpoints)
               and calls == spec["physicalRequests"] and transport.get("complete")
               and transport.get("blocked") == 0 and transport.get("externalCalls") == 0
               and transport.get("manifest") == spec["manifest"])
    actions, failure, previous = [], None, 0
    for n, number in enumerate(checkpoints):
        key = f"{number:02d}"
        current = actual[n] if n < len(actual) else {}
        label = current.get("label", "")
        good = label.startswith(key + " ") and (evidence / (label + ".png")).is_file()
        status = "passed" if good else "failed" if n == len(actual) else "unverified"
        tick = current.get("ms", previous)
        actions.append(dict(id=key, type="browser.check", ms=max(0, tick - previous), status=status, note=label))
        previous = tick
    if not success or any(item["status"] != "passed" for item in actions):
        failed = next((item["id"] for item in actions if item["status"] != "passed"), "请求核对")
        reason = next((step["status"] for step in transport.get("events", [])
                       if step["status"] != "delivered"), f"浏览器退出码 {code}，已匹配 {calls} 份响应")
        failure = dict(actionId=failed, type="browser.check", layer="replay", path=scenario, checkId="recorded.response",
                       expected=f"{len(checkpoints)} 个界面检查，{spec['physicalRequests']} 个匹配，未外发",
                       actual=reason, all=[reason], evidence=[], lastGoodAction=None)
    return {
        **spec["instances"][0], "title": title, "mode": "replay", "digest": spec["manifest"],
        "actions": actions, "failure": failure, "status": "failed" if failure else "passed", "durationMs": elapsed,
        "model": {"logicalCalls": calls, "physicalCalls": calls + transport.get("misses", 0), "externalCalls": 0},
        "evidence": str(evidence), "transport": transport,
    }


def run(spec: dict, root: Path, source: Path) -> dict:
    run_id = f"{datetime.now():%Y%m%d-%H%M%S}-{secrets.token_hex(3)}"
    target = check_root(root) / run_id
    target.mkdir(mode=0o700, parents=True)
    start, at = now(), time.monotonic()
    results = []
    if not spec["blocked"]:
        samples = target / "cassettes"
        _stage(source, samples, spec)
        try:
            code = tour(target / "evidence", spec["scenario"], recording=samples, rate=spec["rate"])
        except Blocked as exc:
            spec["blocked"].append(str(exc))
        except subprocess.TimeoutExpired:
            code = 124
        if not spec["blocked"]:
            results = [_result(spec, target, code, round((time.monotonic() - at) * 1000))]
    output = report.build(run_id, spec, results, [], start, round((time.monotonic() - at) * 1000), True)
    output["model"]["cost"]["note"] = "仅回放审核过的供应商正文，零外发。不能用于判断今天的模型质量。"
    return output


def reproduce(run_id: str, root: Path) -> dict:
    source = inside(root / run_id / "cassettes", root)
    old = report.find(root, run_id)
    spec = plan(source, old["plan"]["rate"])
    if old["plan"]["manifest"] != spec["manifest"]:
        raise NoRecording("样本已变化", "cassette_stale")
    return run(spec, root, source)
