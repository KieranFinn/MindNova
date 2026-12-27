"""给人看的报告：一个文件，断网也能打开，不带脚本，里面的文字都当文字，不当代码。"""

import base64
from html import escape
from pathlib import Path
from typing import Any

from testing.runner.panels import extra

WORDS = {"passed": "通过", "failed": "没通过", "incomplete": "没测全", "cancelled": "中途停了", "skipped": "跳过", "unverified": "没测", "not_applicable": "不适用"}
STYLE = """
:root{color-scheme:light dark;--ink:#1d2a28;--soft:#5d6b68;--line:#d5dedb;--card:#fff;--bg:#f6f9f8;--ok:#0f6b5c;--bad:#b3261e;--warn:#8a5a00}
@media(prefers-color-scheme:dark){:root{--ink:#e4ecea;--soft:#9fb0ac;--line:#33413e;--card:#1b2422;--bg:#131a19;--ok:#6fd0bb;--bad:#ff9d94;--warn:#e8b963}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.7 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:960px;margin:0 auto;padding:32px 20px 80px}h1{font-size:24px;margin:0}h2{font-size:17px;margin:36px 0 12px}p{margin:4px 0}
.muted{color:var(--soft)}.passed{color:var(--ok)}.failed{color:var(--bad)}.incomplete,.unverified,.cancelled{color:var(--warn)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin-top:20px}.cards div{padding:14px 16px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.cards b{display:block;font-size:22px;font-variant-numeric:tabular-nums}details,.box{margin:8px 0;padding:10px 16px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
details:target{outline:3px solid var(--ok);scroll-margin:32px}summary{cursor:pointer}summary:focus-visible{outline:3px solid var(--ok)}td,th{overflow-wrap:anywhere}th{font-weight:600}.wide table{min-width:560px}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}td,th{padding:5px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
.wide{overflow-x:auto}code{font-size:13px;overflow-wrap:anywhere}img{max-width:100%;border:1px solid var(--line);border-radius:8px}
"""


def _word(status: str) -> str:
    return f'<span class="{escape(status)}">{WORDS.get(status, escape(status))}</span>'


def _card(number: object, label: str) -> str:
    return f"<div><b>{escape(str(number))}</b>{escape(label)}</div>"


def _picture(item: dict[str, Any], root: Path | None) -> str:
    """只有实际运行目录授权读取截图。报告里的字符串本身不能指定任意图片。"""
    key = item["actionId"]
    if root is None or not key or "/" in key or "\\" in key or "\0" in key or ":" in key:
        return ""
    path = Path(item["evidenceRoot"]) / "failure" / f"{key}.png"
    try:
        shot = path.resolve(strict=True)
        if not shot.is_relative_to(root.resolve()) or path.is_symlink() or not shot.is_file():
            return ""
        if shot.stat().st_size >= 1_500_000:
            return ""
        data = shot.read_bytes()
    except (OSError, ValueError):
        return ""
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ""
    return f'<img alt="出错时的界面" src="data:image/png;base64,{base64.b64encode(data).decode()}">'


def _failure(item: dict[str, Any], number: int, root: Path | None) -> str:
    picture = _picture(item, root)
    lines = "".join(f"<li>{escape(text)}</li>" for text in item["all"])
    return (
        f'<div class="box"><p><b>{number}. {escape(item["caseId"])} · {escape(item["platform"])} · {escape(item["actionId"])} {escape(item["type"])}</b></p>'
        f'<p>哪一层：{escape(item["layer"])}　检查：{escape(item["checkId"])}　上一个好的步骤：{escape(str(item["lastGoodAction"]))}</p>'
        f'<p>应为 <code>{escape(item["expected"])}</code></p><p>实际 <code>{escape(item["actual"])}</code></p><ul>{lines}</ul>'
        f'<p>再跑这一条：<code>{escape(item["rerun"])}</code></p><p class="muted">证据：<code>{escape(item["evidenceRoot"])}</code></p>{picture}</div>'
    )


def _case(item: dict[str, Any]) -> str:
    rows = "".join(
        f'<tr><td>{escape(action["id"])}</td><td>{escape(action["type"])}</td><td>{_word(action["status"])}</td><td>{escape(str(action.get("ms", "")))}</td>'
        f'<td>{escape(str(action.get("calls") or ""))}</td><td class="muted">{escape(action.get("note") or action.get("reason", ""))}</td></tr>'
        for action in item["actions"]
    )
    key = "-".join(str(item[field]) for field in ("caseId", "platform", "attempt"))
    return (
        f'<details id="{escape(key)}"><summary>{_word(item["status"])}　{escape(item["title"])}　<span class="muted">{escape(item["caseId"])} · {escape(item["platform"])} · 第 {escape(item["attempt"][1:])} 次 · {item["durationMs"] / 1000:.1f} 秒</span></summary>'
        f'<div class="wide"><table><tr><th>步骤</th><th>动作</th><th>结果</th><th>毫秒</th><th>模型</th><th>说明</th></tr>{rows}</table></div></details>'
    )


def render(report: dict[str, Any], root: Path | None = None) -> str:
    scenarios, actions, plan, app = report["scenarios"], report["actions"], report["plan"], report["app"]
    replay = plan["mode"] == "replay"
    mode = "模型样本回放" if replay else "离线替身"
    label = "已匹配的响应" if replay else "模型替身调用"
    tasks = "".join(
        f'<tr><td>{escape(item["title"])}</td><td>{_word(item["status"])}</td><td>{escape(str(item["count"])) if item["count"] is not None else ""}</td><td class="muted">{escape(item.get("reason", "") or item.get("tail", ""))}</td></tr>'
        for item in report["tasks"]
    )
    missing = [f"没有在 {name} 上测" for name in plan["missingPlatforms"]] + plan["leftOut"] + plan["blocked"]
    compared = report.get("comparison", {})
    change = "" if compared.get("status") != "compared" else (
        f'<h2>和 {escape(compared["baselineRun"])} 比</h2><div class="box"><p>变坏 {len(compared["regressions"])}：{escape("、".join(compared["regressions"]) or "没有")}</p>'
        f'<p>修好 {len(compared["improvements"])}：{escape("、".join(compared["improvements"]) or "没有")}</p><p>新增 {len(compared["added"])}，少了 {len(compared["missing"])}，案例本身改过 {len(compared["changedCases"])}</p></div>'
    )
    if compared.get("status") == "no_comparable_baseline":
        reason = escape(str(compared.get("reason", "缺少条件一致的历史结果")))
        change = f'<h2>对照结果</h2><p>本次没有可比基线。{reason}</p>'
    failures = "".join(_failure(item, number, root) for number, item in enumerate(report["failures"], start=1))
    covered = report.get("coverage", {})
    parts = [
        f'<h1>MindNova 测试报告　{_word(report["overall"])}</h1>',
        f'<p class="muted">{escape(app["version"])} · {escape(app["commit"])} · 工作区 {escape(app["worktreeDigest"])} · {escape(report["startedAt"])} · 用时 {report["durationMs"] / 1000:.0f} 秒 · {mode}</p>',
        '<div class="cards">', _card(f'{scenarios["passed"]}/{scenarios["planned"]}', "案例通过"), _card(f'{actions["passed"]}/{actions["planned"]}', "动作通过"),
        _card(actions["skipped"], "动作跳过"), _card(actions["notApplicable"], "不适用"), _card(report["model"]["logicalCalls"], label), _card(report["model"]["externalCalls"], "真的发出去"), "</div>",
        f"<h2>没通过的</h2>{failures}" if failures else "",
        f'<h2>没测的</h2><div class="box">{"".join(f"<p>{escape(text)}</p>" for text in missing)}</div>' if missing else "",
        f'<h2>现成的检查</h2><div class="box wide"><table><tr><th>检查</th><th>结果</th><th>条数</th><th>说明</th></tr>{tasks}</table></div>' if tasks else "",
        change, f'<h2>功能覆盖</h2><div class="box"><p>{escape(covered["summary"])}</p></div>' if covered.get("summary") else "",
        extra(report), "<h2>逐条走读</h2>", *(_case(item) for item in report["cases"]),
    ]
    return (
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:\">"
        f'<title>MindNova 测试报告</title><style>{STYLE}</style><main>{"".join(parts)}</main></html>'
    )
