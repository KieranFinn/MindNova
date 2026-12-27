"""独立进程树的资源曲线和硬上限。只取 pid、父 pid、驻留内存和累计 CPU 时间。"""

import math
import os
import platform
import shutil
import statistics
import subprocess
import sys
import time
from typing import Any

from testing.drivers.ui_rpc import BROWSERS, CHROMIUM
from testing.runner.journal import Journal
from testing.runner.sandbox import KEPT, PYTHON, ROOT, Blocked, Sandbox


def summary(samples: list[int | float]) -> dict[str, int | float]:
    values = sorted(samples)
    return {
        "count": len(values), "p50": round(statistics.median(values), 3),
        "p95": values[math.ceil(.95 * len(values)) - 1], "max": values[-1],
    }


def _clock(text: str) -> int:
    """macOS 的 MM:SS.ss 和 Linux 的 [[dd-]hh:]mm:ss。"""
    days, sep, clock = text.rpartition("-")
    seconds = 0.0
    for piece in clock.split(":"):
        seconds = seconds * 60 + float(piece)
    return round(((86400 * int(days) if sep else 0) + seconds) * 1000)


def _tree(sample: str, worker: int) -> dict[int, tuple[int, int]]:
    children: dict[int, list[int]] = {}
    rows: dict[int, tuple[int, int]] = {}
    for row in sample.splitlines():
        if not row.strip():
            continue
        try:
            pid, parent, kb, clock = row.split()
            rows[int(pid)] = int(kb), _clock(clock)
            children.setdefault(int(parent), []).append(int(pid))
        except ValueError:
            continue
    pending = [worker]
    selected = {}
    while pending:
        pid = pending.pop()
        if pid in rows and pid not in selected:
            selected[pid] = rows[pid]
            pending.extend(children.get(pid, []))
    return selected


def process_usage(sample: str, worker: int, cumulative: dict[int, int] | None = None) -> dict[str, int]:
    selected = _tree(sample, worker)
    # 已结束的子进程不再占内存，之前用过的 CPU 时间仍保留。
    cpu = cumulative if cumulative is not None else {}
    for pid, (_, elapsed) in selected.items():
        cpu[pid] = max(cpu.get(pid, 0), elapsed)
    return {"processes": len(selected), "rssKiB": sum(mem for mem, _ in selected.values()), "cpuMs": sum(cpu.values())}


def _command(*args: str) -> str:
    return subprocess.check_output(
        list(args), timeout=3, text=True, stderr=subprocess.DEVNULL,
        env={**{key: os.environ[key] for key in KEPT if key in os.environ}, "LC_ALL": "C"},
    ).strip()


def _snapshot() -> str:
    return _command("ps", "-axo", "pid=,ppid=,rss=,time=")


def ram_mib() -> int:
    try:
        if sys.platform == "darwin":
            amount = int(_command("sysctl", "-n", "hw.memsize"))
        else:
            amount = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
        return amount // 2**20
    except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
        return 0


def device() -> dict[str, Any]:
    if os.name != "posix" or not shutil.which("ps"):
        raise Blocked("没有可用的进程树内存监测，本机不启动压力测试")
    try:
        usage = process_usage(_snapshot(), os.getpid())
        if not usage["rssKiB"] or not ram_mib():
            raise Blocked("无法核对内存，压力测试未启动")
        return {
            "cpu": _command("sysctl", "-n", "machdep.cpu.brand_string") if sys.platform == "darwin" else platform.processor() or platform.machine(),
            "machine": platform.machine(), "cores": os.cpu_count(), "ramMiB": ram_mib(),
            "os": platform.platform(), "python": platform.python_version(), "node": _command("node", "--version"),
            "shell": "Playwright Chromium", "initialLoadAvg": list(os.getloadavg()),
        }
    except (OSError, subprocess.SubprocessError) as exc:
        raise Blocked(f"无法监测本次运行的资源：{exc}") from exc


def _stop(process: subprocess.Popen) -> None:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(12)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(3)


def watch(box: Sandbox, config: dict[str, Any], deadline: float) -> dict[str, Any]:
    """监视器和被测程序隔离，页面卡住或子程序崩溃也能记录和停止。"""
    journal = Journal(box.path("evidence"))
    journal.keep("schedule.json", config)
    environment = box.environment(
        PLAYWRIGHT_BROWSERS_PATH=BROWSERS, MINDNOVA_CHROMIUM=CHROMIUM,
        MINDNOVA_RECORD_DIR=str(box.path("evidence")) if os.environ.get("MINDNOVA_RECORD_DIR") else "",
    )
    with box.path("logs", "worker.log").open("xb") as log:
        process = subprocess.Popen(
            [str(PYTHON), "-m", "testing.runner.stress_worker", str(box.folder)], cwd=ROOT,
            env=environment, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )
    cumulative: dict[int, int] = {}
    peak = count = sampled = 0
    reason = None
    try:
        while process.poll() is None:
            usage = process_usage(_snapshot(), process.pid, cumulative)
            if not usage["processes"] and process.poll() is None:
                reason = "无法监测本次进程的内存"
                break
            journal.write("resources.jsonl", **usage)
            peak = max(peak, usage["rssKiB"])
            count = max(count, usage["processes"])
            sampled += 1
            if usage["rssKiB"] > 1024 * config["budget"]["maxRssMiB"]:
                reason = f"进程树占用超过 {config['budget']['maxRssMiB']} MiB"
                break
            if time.monotonic() >= deadline:
                reason = "超过整次压力测试时间上限"
                break
            try:
                process.wait(min(.25, max(0, deadline - time.monotonic())))
            except subprocess.TimeoutExpired:
                pass
    except (OSError, subprocess.SubprocessError) as error:
        reason = f"资源记录中断：{error}"
    finally:
        _stop(process)
    if not reason and process.returncode:
        reason = f"测试进程退出码为 {process.returncode}，详见 logs/worker.log"
    return {
        "limit": reason,
        "metrics": {"peakRssMiB": round(peak / 1024, 2), "sampledCpuMs": sum(cumulative.values()),
                    "peakProcesses": count, "samples": sampled},
    }
