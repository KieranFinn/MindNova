"""受限探索有独立的小报告。只记录执行结果，不能用它替代人工审核的固定验收。"""
import json
from html import escape
from pathlib import Path

from testing.recording.redact import clean_json, portable
from testing.runner.page import STYLE, WORDS

TITLES = {"branch": "分支拖动", "peers": "同级起点", "virtual": "虚节点转实", "CORE-BRANCH-001": "固定分支案例"}
NAMES = {
    "region.create": "创建区域", "region.addRoot": "添加同级起点", "node.select": "选择节点",
    "chat.send": "提问", "branch.create": "从回答创建分支", "graph.move": "拖动图谱节点",
    "abstract.preview": "预览抽象", "abstract.apply": "采用抽象", "abstract.cancel": "取消抽象",
    "node.rename": "改名", "virtual.fill": "补全虚影提问", "virtual.confirm": "确认关联",
    "test.checkpoint": "核对末帧",
}


def describe(source: Path, mapping: dict, data: dict, title: str) -> None:
    """只给当前试验已有的素材起名，报告里的路径不能用来打开任何文件。"""
    root = source.parent.resolve()
    checks = {row["id"]: NAMES.get(row["type"], row["type"]) for row in data["checks"]}
    for name in data["evidence"]:
        if not isinstance(name, str):
            continue
        path = Path(name)
        if path.is_absolute() or ".." in path.parts or path.suffix not in (".webm", ".png"):
            continue
        task = checks.get(path.stem)
        label = f"{title} · {path.stem} {task}" if task else title
        mapping[root / path] = {"title": label, "state": data["status"], "agent": True}


def export(source: Path, folder: Path, mapping: dict, tag: str, raw: dict) -> dict:
    data = clean_json(clean_json(raw), portable)
    plan = data["plan"] or {}
    rows = data["checks"]
    n = sum(row.get("status") == "passed" for row in rows)
    requested = plan.get("steps", [])
    size = max(len(rows), len(requested) if isinstance(requested, list) else 0)
    status = data["status"]
    suite = TITLES.get(plan.get("suite"), "逐步操作")
    reviewed = data.get("business") == "reviewed"
    title = ("已审核案例" if reviewed else "离线探索") + " · " + suite
    limit = "已审核的固定案例。" if reviewed else "业务语义未验证。只核对已执行动作的基础约束，未计入固定验收。"
    describe(source, mapping, data, title)
    steps = []
    for row in rows:
        what = row["type"]
        driver = {"ui": "界面", "api": "接口", "runner": "测试器"}.get(row.get("driver"), "未记录")
        outcome = WORDS.get(row.get("status"), "未验证")
        steps.append(f'<tr><td>{escape(row["id"])}</td><td>{escape(NAMES.get(what, what))}</td>'
                     f'<td>{driver}</td><td>{outcome}</td></tr>')
    platform = {"browser": "浏览器", "api": "接口"}.get(data.get("platform"), "未标注平台")
    page = f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>{title} · MindNova</title><style>{STYLE}main{{overflow-wrap:anywhere}}</style>
<main><h1>{title}</h1><p class="muted">{platform}　·　{escape(data['runId'])}</p>
<p>{limit}</p><div class="cards"><div><b>{WORDS.get(status, "未验证")}</b>执行情况</div>
<div><b>{n}/{size}</b>步骤通过</div><div><b>{int(data["logicalCalls"])}</b>离线模型调用</div>
<div><b>{int(data["externalCalls"])}</b>外部请求</div></div>
<h2>已执行步骤</h2><div class="box wide"><table><tr><th>编号</th><th>操作</th><th>方式</th><th>检查</th></tr>
{''.join(steps)}</table></div></main></html>"""
    folder.mkdir(exist_ok=True, parents=True)
    (folder / (tag + ".html")).write_text(page, encoding="utf-8")
    (folder / (tag + ".json")).write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"path": tag, "title": title, "status": status, "cases": {}, "actions": {"passed": n, "planned": size}}
