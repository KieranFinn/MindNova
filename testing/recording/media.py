"""将浏览器和原生测试画面归档为可直接观看的 MP4。保留 WebM 原件，原生录制带章节。"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path

from testing.recording.native import Sampling, encode, sampling


def hash_file(path: Path) -> str:
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def observe(video: Path) -> dict:
    meta = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=codec_name,pix_fmt,width,height,nb_frames:format=duration", "-of", "json", str(video),
    ]))
    stream = meta["streams"][0]
    seconds = float(meta["format"]["duration"])
    if stream["codec_name"] != "h264" or stream["pix_fmt"] != "yuv420p" or not seconds > 0:
        raise ValueError("视频没有可用的 H.264 画面")
    return {"seconds": seconds, "width": stream["width"], "height": stream["height"],
            "frames": int(stream["nb_frames"]), "bytes": video.stat().st_size, "sha256": hash_file(video)}


def _movie(path: Path, dest: Path, native: Sampling | None) -> None:
    if native:
        encode(path.parent, dest, native)
    else:
        subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2", "-i", str(path),
            "-map", "0:v:0", "-an", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2,setsar=1",
            "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-crf", "17",
            "-movflags", "+faststart", str(dest),
        ], check=True)


def media(path: Path, store: Path) -> dict:
    source_digest = hash_file(path)
    native = sampling(path.parent) if path.name == "chapters.json" else None
    if native:
        # 同一时刻的注记下也要比较每张源图。
        frames = native.frames
        source_digest = hashlib.sha256((source_digest + "".join(map(hash_file, frames))).encode()).hexdigest()
    key = source_digest[:24]
    dest = store / (key + ".mp4")
    note = dest.with_suffix(".json")
    if note.is_file() and dest.is_file():
        meta = json.loads(note.read_text())
        still = dest.with_suffix(".jpg")
        original = dest.with_suffix(".webm")
        if (meta["source"] == source_digest and meta["bytes"] == dest.stat().st_size
                and still.is_file() and still.stat().st_size and hash_file(dest) == meta["sha256"]
                and (native is None or (meta.get("captures") == len(native.frames)
                     and meta.get("trailingCaptures", 0) == native.trailing and meta["frames"] * 100 >= native.end))
                and (native or original.is_file() and hash_file(original) == source_digest)):
            return meta
    stage = store / f".{key}-{os.getpid()}.mp4"
    try:
        _movie(path, stage, native)
        info = observe(stage)
        still = dest.with_suffix(".jpg")
        subprocess.run([
            "ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-threads", "2", "-ss",
            str(max(0, min(info["seconds"] * .68, info["seconds"] - .16))), "-i", str(stage),
            "-vf", r"scale=min(1200\,iw):-2", "-frames:v", "1", "-q:v", "3", str(still),
        ], check=True)
        if not still.is_file() or not still.stat().st_size:
            raise ValueError("缺少视频封面")
        stage.replace(dest)
        result = {"source": source_digest, "file": dest.name, "poster": still.name, **info}
        if native:
            result["chapters"] = native.chapters
            result["captures"] = len(native.frames)
            result["missed"] = 0
            if native.trailing:
                result["trailingCaptures"] = native.trailing
        else:
            raw = dest.with_suffix(".webm")
            if not raw.is_file() or hash_file(raw) != source_digest:
                shutil.copyfile(path, raw)
            result["original"] = raw.name
        note.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        return result
    finally:
        stage.unlink(missing_ok=True)


def videos(folder: Path):
    return sorted(p for p in folder.rglob("*") if (p.suffix == ".webm" or p.name == "chapters.json")
                  and p.is_file() and not p.is_symlink()
                  and {"测试记录", "independent", "pages"}.isdisjoint(p.relative_to(folder).parts))


def batch(root: Path, store: Path) -> int:
    store.mkdir(parents=True, exist_ok=True)
    records = [status.parent for status in sorted(root.glob("*/status.json"))
               if not status.parent.is_symlink() and not status.is_symlink() and "exit" in json.loads(status.read_text())]
    paths = [video for run in records for video in videos(run)]
    print(f"共 {len(records)} 组，{len(paths)} 段测试窗口录像", flush=True)
    failures = 0
    for i, path in enumerate(paths, 1):
        try:
            meta = media(path, store)
            print(f"{i:03d} · {meta['seconds']:7.2f}s · {path.relative_to(root)}", flush=True)
        except Exception as exc:
            failures += 1
            print(f"未能归档 {path} · {exc}", flush=True)
    print(f"成功 {len(paths) - failures} · 失败 {failures}", flush=True)
    return int(failures != 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("records", type=Path)
    parser.add_argument("output", type=Path)
    opt = parser.parse_args()
    raise SystemExit(batch(opt.records, opt.output))
