"""把测试证据整理成脱机可浏览的目录。只导出白名单文件，不打包测试库、环境、trace 或测试用户目录。"""
import hashlib
import json
import re
import shutil
from collections import Counter
from pathlib import Path

from testing.recording.agent_report import export as export_agent
from testing.recording.media import hash_file, media, videos
from testing.recording.redact import clean, clean_json, portable
from testing.runner.page import render

TITLES = {
    "figure-focus": "解释现象与连续局部修改",
    "figure-grounded": "逐轮核算学习率和日地质量比",
    "figures": "七项图示真实模型互动", "figure-extras": "扩展画布、流程和文字对照",
    "roots": "起点抽象、改写虚影与确认关联", "analysis": "知识卡、追问与三轮区域报告",
    "discovery": "找联系、分组、图示与融合", "quality": "五组关系标注及对照题",
    "rules": "工程规矩", "runner": "测试系统自测", "backend": "引擎测试",
    "unit": "界面单元测试", "browser": "浏览器回归", "native": "macOS 应用自检",
}
SUITES = {"full-offline": "全量离线检查", "regression": "固定回归", "stress": "压力测试",
          "explore": "随机探索", "model-smoke": "模型回放", "smoke": "分支检查", "custom": "指定案例"}


def _read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _write(file: Path, content: str) -> None:
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(content, encoding="utf-8")


def _key(name: str) -> str:
    return hashlib.sha256(name.encode()).hexdigest()[:15]


def _playwright(item, mapping: dict):
    for suite in item.get("suites", []):
        _playwright(suite, mapping)
    for spec in item.get("specs", []):
        for test in spec.get("tests", []):
            for result in test.get("results", []):
                for attachment in result["attachments"]:
                    if "path" in attachment:
                        key = Path(attachment["path"]).resolve()
                        note = attachment.get("name", "")
                        part = f" · {note}" if note and note != "video" and attachment.get("contentType") == "video/webm" else ""
                        mapping[key] = dict(title=spec["title"] + part, file=spec["file"], state=result["status"])


def _source(path: Path) -> str:
    key = path.stem
    if key.startswith(("video", "test-failed", "page@")):
        key = path.parent.name
    if key == "main" and path.parent.name == "evidence":
        key = f"{path.parents[3].name} · {path.parents[1].name}"
    return key


def _report(source: Path, dest: Path, mapping: dict, tag: str) -> dict:
    data = clean_json(_read(source))
    for case in data["cases"]:
        if case.get("evidence"):
            root = Path(case["evidence"]).resolve()
            mapping[root] = {"title": case["title"], "file": case["caseId"] + " / " + case["attempt"], "state": case["status"]}
    summary = data["plan"]["suite"]
    title = SUITES.get(summary, summary)
    # 先用授权目录找图，再改导出件中的路径。绝不读写改名后的路径。
    page = render(data, source.parent)
    def relative(text: str) -> str:
        for path in (str(source.parent.resolve()), str(source.parent)):
            text = text.replace(path, ".")
        return portable(text)

    _write(dest / (tag + ".html"), relative(page))
    _write(dest / (tag + ".json"), json.dumps(clean_json(data, relative), ensure_ascii=False, indent=1))
    return dict(path=tag, title=title, status=data["overall"], cases=data["scenarios"], actions=data["actions"])


def _log(file: Path, dest: Path, root: Path) -> dict:
    meta = _read(file)
    folder = file.parent
    name = meta["name"]
    label = meta.get("title", TITLES.get(name, name))
    log = folder / "console.log"
    if not log.is_file():
        log = folder.parent / (name + ".log")
    text = portable(clean(log.read_text(encoding="utf-8", errors="replace"))) if log.is_file() and not log.is_symlink() else ""
    timeline = folder / "timeline.jsonl"
    events = []
    if timeline.is_file() and not timeline.is_symlink():
        for row in timeline.read_text(encoding="utf-8", errors="replace").splitlines():
            time, value = json.loads(row)
            events.append([time, portable(clean(value))])
    key = _key(str(file.relative_to(root)))
    _write(dest / (key + ".txt"), text)
    _write(dest / (key + ".jsonl"), "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in events))
    code = meta.get("exit")
    command = meta.get("command", [])
    shown = " ".join(command)
    if "-c" in command and len(shown) > 190:
        shown = " ".join(command[:command.index("-c")]) + " · 内联检查"
    entry = {"name": name, "title": label, "exit": code, "at": meta["at"], "seconds": meta.get("seconds", 0),
             "state": meta.get("state", "passed" if code == 0 else "failed"),
             "command": portable(clean(shown)), "key": key, "lines": len(events)}
    _write(dest / (key + ".json"), json.dumps(entry, ensure_ascii=False, indent=1))
    return {**entry, "events": events}


def _state(name: str, code: int, reports: list[dict]) -> str:
    kinds = [r["status"] for r in reports]
    if code == 2 and "incomplete" in kinds:
        return "incomplete"
    if code is None or code == 4:
        return "cancelled"
    if code != 0:
        return "failed"
    if "failed" in kinds:
        return "observed"
    return "passed"


def _mode(name: str) -> str:
    name = name.removeprefix("v13-")
    if name.startswith("android-local-"):
        return "android"
    if name.startswith(("live-roots", "live-analysis", "live-discovery", "live-quality", "live-figure")):
        return "live"
    if name.startswith(("model-replay", "offline-")):
        return "replay"
    if "stress" in name or "baseline-" in name and "capsules" in name or "viewport" in name or "capsules-final-" in name:
        return "stress"
    if name.startswith(("native-", "preview-native", "preview-clipped")):
        return "mac"
    return "local"


def _files(folder: Path, pattern: str):
    # 测试器的自测会故意构造损坏的报告、失败日志和假截图，不能记成另一轮实测。
    for source in sorted(folder.rglob(pattern)):
        if {"independent", "测试记录", "pages"}.isdisjoint(source.relative_to(folder).parts):
            if source.is_file() and not source.is_symlink():
                yield source


def _group(folder: Path, root: Path, target: Path, labels: dict, *, videos_ready: bool) -> dict:
    info = _read(folder / "status.json")
    name = info["name"]
    mapping, items, reports = {}, [], []
    for source in _files(folder, "playwright.json"):
        _playwright(_read(source), mapping)
    for source in _files(folder, "report.json"):
        raw = _read(source)
        if not isinstance(raw, dict) or "runId" not in raw or "plan" not in raw:
            continue
        tag = _key(str(source.relative_to(root)))
        if {"cases", "scenarios", "actions", "failures"} <= raw.keys():
            reports.append(_report(source, target / "报告", mapping, tag))
        elif source.parent.name.startswith("agent-") and {"checks", "business", "evidence"} <= raw.keys():
            reports.append(export_agent(source, target / "报告", mapping, tag, raw))
    console = _log(folder / "status.json", target / "日志", root)
    title = labels.get(name, {}).get("title", info.get("title", ""))
    mode = labels.get(name, {}).get("mode", info.get("mode", _mode(name)))
    sub = {s: _log(s, target / "日志", root) for s in _files(folder, "tasks/*/status.json")}
    for source in videos(folder):
        native = source.name == "chapters.json"
        if videos_ready and not native and not (target / "媒体" / (hash_file(source)[:24] + ".json")).is_file():
            raise FileNotFoundError(source)
        meta = media(source, target / "媒体")
        label = mapping.get(source.resolve()) or mapping.get(source.parent.resolve()) or {}
        if not label:
            owner = next((s for s in sub if source.is_relative_to(s.parent)), None)
            if owner:
                entry = _read(owner)
                fallback = "passed" if entry.get("exit") == 0 else "failed"
                label["state"] = entry.get("state", fallback)
        caption = label.get("title", TITLES.get(source.stem, "原生窗口检查" if native else _source(source)))
        file = label.get("file") or source.relative_to(folder).as_posix()
        detail = {k: v for k, v in meta.items() if k not in ("source", "sha256", "bytes")}
        if source.name in {"roots.webm", "analysis.webm", "discovery.webm", "figures.webm", "figure-extras.webm", "figure-focus.webm", "figure-grounded.webm"} and console["exit"] == 0:
            steps = [(t, line[2:].strip()) for t, line in console["events"] if re.match(r"✓ [0-9]{2} ", line)]
            if steps:
                # 检查点在截图结束时记录。以最后一张和停录时间对齐，提前半秒方便看操作。
                end = steps[-1][0]
                detail["chapters"] = [dict(time=round(max(0, t - end + meta["seconds"] - .6), 3),
                                           name=name[3:]) for t, name in steps]
        items.append({"id": _key(str(source.relative_to(root))), "kind": "native" if native else "video",
                      "title": caption, "state": label.get("state", ""), "tag": file, **detail})
    pictures = []
    for source in _files(folder, "*.png"):
        with source.open("rb") as stream:
            if stream.read(8) != b"\x89PNG\r\n\x1a\n":
                continue
        dest = target / "截图" / (hash_file(source)[:24] + ".png")
        if not dest.exists():
            dest.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(source, dest)
        label = mapping.get(source.resolve()) or mapping.get(source.parent.resolve()) or {}
        caption = label.get("title") if label.get("agent") or source.stem.startswith("test-failed") else source.stem
        pictures.append({"file": dest.name, "title": caption or _source(source),
                         "tag": source.relative_to(folder).as_posix()})
    opts = labels.get(name, {})
    match = opts.get("match", "")
    featured = next((i for i in items if match and match in (i["tag"] + " " + i["title"])), None)
    if not match and items and "title" not in info:
        featured = items[0]
    cover = opts.get("cover", "")
    if cover and featured:
        featured["cover"] = next((p["file"] for p in pictures if cover in p["title"]), "")
    for row in [console, *sub.values()]:
        items.append({"id": row["key"], "kind": "console", "tag": row["name"], "title": row["title"],
                      "seconds": row["seconds"], "state": row["state"]})
    if not title:
        if len(items) == 2 and items[0]["kind"] != "console":
            title = items[0]["title"]
        else:
            title = name
    code = console["exit"]
    return {
        "id": folder.name, "name": name, "title": title, "at": console["at"], "mode": mode,
        "featured": featured["id"] if featured else console["key"],
        "status": _state(name, code, reports), "exit": code, "seconds": console["seconds"],
        "items": items, "logs": [console, *sub.values()], "pictures": pictures, "reports": reports,
        "stage": labels.get(name, {}).get("stage", "development"), "note": labels.get(name, {}).get("note", ""),
        "rank": labels.get(name, {}).get("rank", 999),
    }


def collect(root: Path, target: Path, labels: dict, *, videos_ready: bool = False) -> dict:
    (target / "媒体").mkdir(mode=0o700, parents=True, exist_ok=True)
    runs, unfinished, pending = [], [], []
    for status in sorted(root.glob("*/status.json"), reverse=True):
        if status.is_symlink() or status.parent.is_symlink():
            continue
        if "exit" not in _read(status):
            unfinished.append(status.parent.name)
            continue
        try:
            runs.append(_group(status.parent, root, target, labels, videos_ready=videos_ready))
        except FileNotFoundError as exc:
            if not videos_ready:
                raise
            pending.append(str(exc))
    counts = Counter({"video": 0, "native": 0, "console": 0})
    counts.update(item["kind"] for run in runs for item in run["items"])
    counts["pictures"] = sum(len(run["pictures"]) for run in runs)
    counts["runs"] = len(runs)
    counts["reports"] = sum(len(run["reports"]) for run in runs)
    return {"runs": runs, "pending": pending, "unfinished": unfinished, "counts": dict(counts)}
