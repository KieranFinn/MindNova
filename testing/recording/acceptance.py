"""综合实测与验收表逐条对照。只使用同一批保存的实际输出，其他批次可单独在回放库查阅。"""
import json
import re
from collections import Counter
from html import escape
from pathlib import Path
from urllib.parse import urlencode

from testing.recording.criteria import CRITERIA, SECTIONS

STATUS = {"passed": "通过", "incomplete": "部分未验证", "failed": "未通过", "unverified": "缺少证据",
          "cancelled": "中断", "timedOut": "超时", "skipped": "跳过", "interrupted": "中断"}
MEDIUM = {"b": "引擎", "r": "自检", "n": "Mac", "a": "场景", "v": "录像"}
HERE = Path(__file__).resolve().parent


def replay(key: str, **query) -> str:
    return "测试回放.html#" + urlencode({"id": key, "view": "all", **query})


class Evidence:
    def __init__(self, group: dict, report: dict, location: str):
        self.group = group
        self.report = report
        self.location = location
        self.tasks = {task["task"]: task for task in report["tasks"]}
        self.logs = {log["name"]: log for log in group["logs"]}
        self.lines = {key: "".join(event[1] for event in log["events"]).splitlines() for key, log in self.logs.items()}

    def log(self, kind: str, key: str) -> dict | None:
        name = "backend" if kind == "b" else "runner"
        prefix = "::test_" + key
        matches = [line for line in self.lines.get(name, ()) if prefix in line and re.search(r"\b(PASSED|FAILED|ERROR|SKIPPED|XFAIL)\b", line)]
        if not matches:
            return None
        names = {line.split(prefix)[1].split("[")[0].split(" ")[0] for line in matches}
        if len(names) != 1:
            return None
        passed = all(re.search(r"\bPASSED\b", line) for line in matches)
        failed = any(re.search(r"\b(FAILED|ERROR)\b", line) for line in matches)
        state = "passed" if passed else "failed" if failed else "unverified"
        title = matches[0].split(prefix)[0] + prefix + names.pop()
        return dict(title=title, state=state, url=replay(self.logs[name]["key"], find=prefix), count=len(matches))

    def video(self, kind: str, key: str) -> dict | None:
        for item in self.group["items"]:
            if kind == "v" and item["kind"] == "video" and key in item["title"]:
                return dict(title=item["title"], state=item["state"], url=replay(item["id"]))
            if kind == "n" and item["kind"] == "native":
                for chapter in item["chapters"]:
                    if key in chapter["name"]:
                        return dict(title=chapter["name"], state=item["state"],
                                    url=replay(item["id"], t=round(max(0, chapter["time"] - .25), 2)))
        return None

    def case(self, key: str) -> dict | None:
        for item in self.report["cases"]:
            if item["caseId"] == key and item["platform"] == "api":
                anchor = "-".join((key, "api", item["attempt"]))
                return dict(title=item["title"], state=item["status"], url=self.location + "#" + anchor)
        return None

    def resolve(self, condition: str) -> dict:
        kind, key = condition.split(" ", 1)
        if kind == "a":
            result = self.case(key)
        elif kind in ("b", "r"):
            result = self.log(kind, key)
        else:
            result = self.video(kind, key)
        return dict(kind=kind, **(result or {"title": key, "url": "", "state": "unverified"}))

    def row(self, key: str, description: str, *conditions: str) -> dict:
        proof = [self.resolve(condition) for condition in conditions]
        kinds = Counter(item["state"] for item in proof)
        status = "failed" if kinds["failed"] else "passed" if proof and len(proof) == kinds["passed"] else "unverified"
        groups = Counter(item["kind"] for item in proof)
        index = Counter()
        for item in proof:
            name = item["kind"]
            index[name] += 1
            item["label"] = MEDIUM[name] + (f" {index[name]}" if groups[name] > 1 else "")
        return dict(id=key, text=description, status=status, evidence=proof)

    def assemble(self) -> dict:
        report = self.report
        rows = [self.row(*item) for item in CRITERIA]
        suites = []
        for name, task in self.tasks.items():
            key = self.logs.get(name, {}).get("key")
            suites.append(dict(title=task["title"], status=task["status"], count=task["count"], url=replay(key) if key else ""))
        return dict(run=report["runId"], report=self.location, items=rows, tasks=suites, app=report["app"],
                    status=report["overall"], started=report["startedAt"], actions=report["actions"],
                    cases=report["scenarios"], missing=report["plan"]["missingPlatforms"],
                    coverage=report.get("coverage", {}).get("summary", ""), calls=report["model"]["externalCalls"])


def link(label: str, url: str, title: str = "", css: str = "") -> str:
    if not url:
        return f'<span title="{escape(title)}" class="missing">{escape(label)}缺失</span>'
    return f'<a class="{css}" href="{escape(url)}" title="{escape(title)}">{escape(label)}</a>'


def row_html(item: dict) -> str:
    proof = "".join(link(p["label"], p["url"], p["title"], p["state"]) for p in item["evidence"])
    return (f'<li id="{item["id"]}"><b>{item["id"]}</b><div>{escape(item["text"])}<div class="refs">{proof}</div></div>'
            f'<span class="state {item["status"]}">{STATUS[item["status"]]}</span></li>')


def summary(rows: list[dict]) -> str:
    return f'{sum(row["status"] == "passed" for row in rows)}/{len(rows)}'


def render(data: dict) -> str:
    items, app = data["items"], data["app"]
    def task_link(task: dict) -> str:
        passed = f'通过 {task["count"]} 项' if task["count"] else ""
        result = "" if task["status"] == "passed" else " · " + STATUS.get(task["status"], "未验证")
        return link(f'{task["title"]}　{passed}{result}', task["url"], "", task["status"])

    tasks = "".join(task_link(task) for task in data["tasks"])
    nav, parts = [], []
    for key, title in SECTIONS.items():
        rows = [item for item in items if item["id"].startswith(key)]
        nav.append(f'<a href="#{key}">{title}<b>{summary(rows)}</b></a>')
        parts.append(f'<section id="{key}"><h2>{title}</h2><ul>{"".join(map(row_html, rows))}</ul></section>')
    actions = data["actions"]
    stats = [
        (summary([r for r in items if r["id"][0] == "A"]), "起点专项"),
        (summary([r for r in items if r["id"][0] != "A"]), "图谱验收"),
        (f'{data["cases"]["passed"]}/{data["cases"]["planned"]}', "固定场景"),
        (f'{actions["passed"]}/{actions["planned"]}', "场景动作"),
    ]
    cards = "".join(f"<div><strong>{number}</strong><span>{name}</span></div>" for number, name in stats)
    places = "、".join({"windows": "Windows", "android": "Android"}.get(p, p) for p in data["missing"])
    missing = f"本轮未验证 {places} 安装包。" if places else ""
    status = STATUS.get(data["status"], "未验证")
    home = "本地预览.html" if data.get("hub") else "#top"
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<title>MindNova {escape(app['version'])} · 本机验收</title><style>{(HERE / 'acceptance.css').read_text(encoding='utf-8')}</style>
</head><body><header><div><a href="{home}" translate="no">MindNova <small>{escape(app['version'])}</small></a>
<a href="测试回放.html">打开测试回放 ↗</a></div></header><main id="top"><aside><nav aria-label="按功能查阅">
<h2>按功能查阅</h2>{''.join(nav)}</nav></aside><article>
<div class="overline">MindNova {escape(app["version"])}　·　{escape(data['started'][:10])}　·　{status}</div>
<h1>本机验收结果</h1><p>每项可直接打开对应的操作录像、Mac 章节、测试输出或场景详情。只有同一批次的指定证据全部通过，才计为通过。</p>
<div class="stats">{cards}</div>
<p class="scope">{escape(missing)}这轮综合检查使用离线模型，实际外发 {int(data['calls'])} 次。真实模型实测请在回放页选择「真实 API」。</p>
<div class="refs">{tasks}</div><p>{escape(data["coverage"])}</p>
<div class="jump">{link("逐步报告 ↗", data["report"])}　<a href="测试记录/验收证据.json">证据清单 ↗</a></div>
{''.join(parts)}<footer><a href="#top">返回顶部 ↑</a><span>{escape(data["run"])} · {escape(app["worktreeDigest"])}</span></footer>
</article></main></body></html>"""


def save_if_present(db: dict, output: Path) -> bool:
    """只选最近的完整套件，不能拿不同日期的单项成功拼接。"""
    for run in sorted(db["runs"], key=lambda item: item["at"], reverse=True):
        for report in run["reports"]:
            if report["title"] != "全量离线检查" or not re.fullmatch("[0-9a-f]{15}", report["path"]):
                continue
            prefix = "测试记录/报告/" + report["path"]
            raw = json.loads((output / (prefix + ".json")).read_text(encoding="utf-8"))
            if raw["plan"]["suite"] != "full-offline":
                continue
            data = Evidence(run, raw, prefix + ".html").assemble()
            data["hub"] = db.get("hub", False)
            (output / "测试记录/验收证据.json").write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            stage = output / ".验收.tmp"
            stage.write_text(render(data), encoding="utf-8")
            stage.replace(output / "验收结果.html")
            return True
    return False
