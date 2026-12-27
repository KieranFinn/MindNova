"""将多个本机录制目录整理为无需服务器的回放页。原日志、时间戳、逐项报告和画面均可独立打开。"""
import argparse
import base64
import hashlib
import json
from pathlib import Path

from testing.recording.library import collect
from testing.recording.acceptance import save_if_present

HERE = Path(__file__).resolve().parent


def render(db: dict) -> str:
    template = (HERE / "theater.html").read_text(encoding="utf-8")
    home = 'href="本地预览.html" aria-label="MindNova 本地预览"' if db.get("hub") else ""
    template = template.replace("__HOME__", home)
    css = (HERE / "theater.css").read_text(encoding="utf-8")
    js = (HERE / "player.js").read_text(encoding="utf-8")
    fingerprint = base64.b64encode(hashlib.sha256(js.encode()).digest()).decode()
    data = json.dumps(db, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c").replace(">", r"\u003e")
    return template.replace("__HASH__", fingerprint).replace("__STYLE__", css).replace("__PLAYER__", js).replace("__DATA__", data)


def save(source: Path, output: Path, labels: dict, ready: bool):
    folder = output / "测试记录"
    db = collect(source, folder, labels, videos_ready=ready)
    db.update(directory=folder.name, hub=(output / "本地预览.html").is_file(), version=(HERE.parents[1] / "VERSION").read_text().strip(),
              acceptance=save_if_present(db, output))
    print(db["counts"], "未完成", len(db["unfinished"]), "待转码", len(db["pending"]), flush=True)
    if not db["runs"]:
        raise ValueError("没有可显示的记录")
    (folder / "索引.json").write_text(json.dumps(db, ensure_ascii=False), encoding="utf-8")
    stage = output / ".本地测试回放.tmp"
    stage.write_text(render(db), encoding="utf-8")
    dest = output / "测试回放.html"
    stage.replace(dest)
    print(dest)
    return db


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path, help="各次运行的上级目录")
    parser.add_argument("output", type=Path, help="离线回放和媒体的存放目录")
    parser.add_argument("--labels", type=Path, help="简短标题、说明和精选排序")
    parser.add_argument("--ready-only", action="store_true", help="预览已完成转码的录像")
    options = parser.parse_args()
    info = json.loads(options.labels.read_text(encoding="utf-8")) if options.labels else {}
    save(options.source, options.output, info, options.ready_only)
