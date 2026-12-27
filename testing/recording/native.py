"""按 WKWebView 采样时刻存成普通 MP4，只处理测试窗口，保留章节。"""
import json
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Sampling:
    frames: list[Path]
    chapters: list[dict]
    end: int
    trailing: int

    def playback(self) -> Iterator[Path]:
        index = 0
        for stamp in range(0, self.end, 100):
            while index + 1 < len(self.frames) and int(self.frames[index + 1].stem) <= stamp:
                index += 1
            yield self.frames[index]


def sampling(source: Path) -> Sampling:
    # 测试硬退出时，章节只写到了上个检查点。读取实际时戳，原始注记、通过项与失败状态都不改。
    path = source / "chapters.json"
    if path.is_symlink():
        raise ValueError("不能从链接读取章节")
    note = json.loads(path.read_text(encoding="utf-8"))
    frames = sorted((f for f in source.glob("*.jpg") if f.stem.isdecimal() and not f.is_symlink() and f.is_file()),
                    key=lambda f: int(f.stem))
    if not frames or note["missed"] or not 0 <= note["frames"] <= len(frames):
        raise ValueError("原生应用录制缺帧")
    steps = [step for step in note["steps"] if step["phase"] == "start"]
    # 最后一次截屏可能正好落在两次 10 Hz 采样之间。让末帧也能在视频里出现。
    end = max(round(1000 * note["duration"]), int(frames[-1].stem) + 100)
    return Sampling(frames, steps, end, len(frames) - note["frames"])


def encode(source: Path, dest: Path, film: Sampling | None = None) -> None:
    film = film or sampling(source)
    steps, end = film.chapters, film.end
    with tempfile.TemporaryDirectory() as scratch:
        labels = Path(scratch) / "chapters.ffmeta"
        with labels.open("w") as stream:
            print(";FFMETADATA1", file=stream)
            for item, next_step in zip(steps, steps[1:] + [{"time": end / 1000}]):
                start, until = [round(1000 * s["time"]) for s in (item, next_step)]
                title = item["name"].replace("\n", " ").replace("=", " ")
                if start < until:
                    print(f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={start}\nEND={until}\ntitle={title}", file=stream)
        # 用单调时钟决定每帧停留多久。10 帧每秒，检查器偶尔忙时沿用上一帧。
        with subprocess.Popen([
            "ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-framerate", "10", "-vcodec", "mjpeg",
            "-reinit_filter", "0", "-i", "pipe:0", "-i", str(labels), "-map", "0:v", "-map_chapters", "1", "-an",
            "-vf", "scale=1440:960:force_original_aspect_ratio=decrease:out_range=tv:eval=frame,"
            "pad=1440:960:(ow-iw)/2:(oh-ih)/2:color=#1b1c20:eval=frame,setsar=1",
            "-c:v", "libx264", "-threads", "4", "-preset", "fast", "-pix_fmt", "yuv420p",
            "-crf", "17", "-movflags", "+faststart", str(dest),
        ], stdin=subprocess.PIPE) as encoder:
            for frame in film.playback():
                encoder.stdin.write(frame.read_bytes())
            encoder.stdin.close()
            if encoder.wait():
                raise RuntimeError("应用录制转码失败")


if __name__ == "__main__":
    encode(Path(sys.argv[1]), Path(sys.argv[2]))
