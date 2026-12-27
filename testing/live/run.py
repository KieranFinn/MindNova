"""与离线入口隔开，只跑经过确认的合成案例。调用方必须明确选择真实模型和本次共用的预算账本。"""
import argparse
import json
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path

import httpx

from testing.live.guard import Budget, MAX_CALLS
from testing.runner.pages import build
from testing.runner.sandbox import KEPT, PYTHON, ROOT, Sandbox, check_root, free_port

SCENARIOS = ["roots", "analysis", "discovery", "quality", "figures", "figure-extras", "figure-focus", "figure-grounded"]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--allow-live", action="store_true", required=True)
    parser.add_argument("--scenario", choices=SCENARIOS, required=True)
    options = parser.parse_args()
    folder = check_root(Path(os.environ["MINDNOVA_RECORD_DIR"]))
    ledger = check_root(Path(os.environ["MINDNOVA_LIVE_LEDGER"]))
    key = os.environ.pop("DEEPSEEK_API_KEY", "")
    if not key or not options.allow_live:
        print("未调用真实模型，缺少测试凭据或授权")
        return 2
    if ledger.is_symlink() or not ledger.parent.is_dir():
        return 2
    budget = Budget(ledger, folder.name)
    if options.scenario == "quality":
        from testing.live.batches import evaluate
        return evaluate(folder, key, budget)
    return tour(folder, options.scenario, budget=budget, credential=key)


def tour(folder: Path, scenario: str, *, budget: Budget | None = None, credential: str = "",
         recording: Path | None = None, rate: float = 0) -> int:
    if recording:
        if budget or credential:
            raise ValueError("回放不能带真实账户或预算")
        from testing.recording.bundle import load
        from testing.live.guard import MODEL, ORIGIN
        checksum, tapes = load(recording, scenario, MODEL, ORIGIN)
        mode = "replay"
        note = f"核对 {len(tapes)} 次物理请求 · 禁止外发"
        source = ["--recording", str(recording), "--rate", str(rate)]
        auth = {}
    elif budget and credential:
        used = budget.summary()["calls"]
        mode = "live"
        note = f"累计已发 {used} / {MAX_CALLS}"
        source = ["--ledger", str(budget.ledger)]
        auth = {"LIVE_MODEL_CREDENTIAL": credential}
    else:
        raise ValueError("必须指定录制目录，或显式授权真实模型")
    pages = build(folder)
    secret = secrets.token_hex(24)
    run = Sandbox.create(folder, mode + "-" + scenario)
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    cmd = [str(PYTHON), "-u", "-m", "testing.live.server", "--pages", str(pages),
           "--port", str(port), "--scenario", scenario, *source]
    server = subprocess.Popen(cmd, cwd=ROOT, env=run.environment(LIVE_HEADER=secret, **auth))
    try:
        with httpx.Client(base_url=base, headers={"x-live-check": secret}, trust_env=False) as client:
            for _ in range(200):
                try:
                    state = client.get("/health")
                    if state.is_success and state.json().get("llm_provider") == "openai":
                        break
                except httpx.HTTPError:
                    pass
                if server.poll() is not None:
                    raise RuntimeError("测试引擎已退出")
                time.sleep(.1)
            else:
                raise RuntimeError("测试引擎未能就绪")
        print(f"{mode.upper()} · {scenario} · 已隔离的测试引擎 · 仅合成样本 · {note}", flush=True)
        environment = {k: os.environ[k] for k in (*KEPT, "HOME", "PLAYWRIGHT_BROWSERS_PATH") if k in os.environ}
        script = {
            "figures": "figures.mjs", "figure-extras": "figures.mjs",
            "figure-focus": "figure_focus.mjs", "figure-grounded": "figure_grounded.mjs",
        }.get(scenario, "tour.mjs")
        result = subprocess.run(
            ["node", str(ROOT / "testing/live" / script), scenario], cwd=ROOT, timeout=900,
            env=environment | {"LIVE_HEADER": secret, "LIVE_URL": base, "LIVE_RECORD": str(folder), "MINDNOVA_TOUR_MODE": mode},
        )
    finally:
        server.terminate()
        try:
            server.wait(8)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()
        if budget:
            report = budget.summary(used, own=True)
            (folder / "live.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
            print("本次 " + " · ".join(f"{k}={v}" for k, v in report.items() if k != "items"))
            print(f"本轮累计 {budget.summary()['calls']} / {MAX_CALLS}，按最高单价估算不超过 {budget.summary()['ceiling']:.6f} 元")
    if recording:
        file = folder / "replay.json"
        if not file.is_file():
            print("没有得到完整的回放结果")
            return 1
        report = json.loads(file.read_text())
        print("样本回放 " + " · ".join(f"{k}={v}" for k, v in report.items() if k not in ("manifest", "events")))
        return result.returncode or int(not report["complete"] or report["blocked"] or report["manifest"] != checksum)
    return result.returncode or int(not report["calls"] or report["pending"] > 0)


if __name__ == "__main__":
    sys.exit(main())
