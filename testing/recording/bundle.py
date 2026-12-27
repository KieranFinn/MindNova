"""模型回放按场景封存。只接受审阅后的白名单字段，文件损坏、丢失或不匹配时停止。"""
import hashlib
import json
import re
from pathlib import Path

from testing.recording.cassette import ALIAS, ID, SECRET, THINKING, VERSION, NoRecording

ROOT = Path(__file__).resolve().parents[2]
FORMAT = "openai-chat-visible-sse/2"
PATH = re.compile(r"^([0-9]{3})-([0-9a-f]{12})\.json$")
LIMIT = 2_000_000
SCENARIOS = ("roots", "analysis", "discovery", "figures", "figure-extras", "figure-focus", "figure-grounded")
FIELDS = {"version", "fingerprint", "text", "status", "finish", "model", "usage", "recordedChunks"}


def digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def compatibility(scenario: str) -> dict:
    if scenario not in SCENARIOS:
        raise NoRecording("没有这个录制场景")
    files = ["backend/infra/llm_client.py", "backend/infra/thinking_filter.py", "testing/live/tour.mjs"]
    if scenario in ("figures", "figure-extras", "figure-focus", "figure-grounded"):
        focus = scenario in ("figure-focus", "figure-grounded")
        files[-1] = "testing/live/figure_focus.mjs" if focus else "testing/live/figures.mjs"
        files += ["backend/services/figure_prompt.py", "backend/domain/figure_intent.py"]
    if scenario == "figure-grounded":
        files += ["testing/live/figure_grounded.mjs", "backend/domain/figure_facts.py",
                  "backend/domain/figure_scope.py", "backend/services/figure_explanations.py"]
    if scenario == "figures":
        files.append("testing/recording/figure_prompts.py")
    if scenario == "discovery":
        files.append("testing/live/discovery.mjs")
    return {name: digest((ROOT / name).read_bytes()) for name in files}


def read(path: Path) -> tuple[dict, str]:
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= LIMIT:
        raise NoRecording("样本缺失、过大或位置不合法")
    data = path.read_bytes()
    try:
        result = json.loads(data)
    except (UnicodeError, ValueError, RecursionError):
        raise NoRecording("无法读取样本 JSON") from None
    if not isinstance(result, dict):
        raise NoRecording("样本应为 JSON 对象")
    return result, digest(data)


def validate(tape: dict, suffix: str, model: str) -> None:
    version = tape.get("version")
    if type(version) is not int or version not in (1, VERSION):
        raise NoRecording("不兼容的录制版本", "cassette_stale")
    if set(tape) != (FIELDS if version == 1 else FIELDS | {"chunks", "done"}):
        raise NoRecording("样本字段不在白名单内")
    if (tape["model"] != model or not re.fullmatch("[a-f0-9]{64}", str(tape["fingerprint"]))
            or not str(tape["fingerprint"]).startswith(suffix) or tape["status"] != 200
            or tape["finish"] not in ("stop", "length", "content_filter", None)):
        raise NoRecording("样本的模型、请求指纹或状态无效")
    text, usage = tape["text"], tape["usage"]
    if (not isinstance(text, str) or not 0 < len(text) <= 200000
            or SECRET.search(text) or ID.search(text) or THINKING.search(text)
            or any(hit[1] != "0" for hit in ALIAS.finditer(text))):
        raise NoRecording("样本包含不能回放的字段或内容")
    if (not isinstance(usage, dict) or set(usage) - {"prompt_tokens", "completion_tokens"}
            or any(type(n) is not int or not 0 <= n <= 2_000_000 for n in usage.values())):
        raise NoRecording("样本中的用量字段无效")
    if type(tape["recordedChunks"]) is not int or not 0 < tape["recordedChunks"] <= 100000:
        raise NoRecording("分块数量无效")
    if version > 1:
        chunks = tape["chunks"]
        if not isinstance(chunks, list) or len(chunks) != tape["recordedChunks"] or type(tape["done"]) is not bool:
            raise NoRecording("分块数据不全")
        last, total = 0, 0
        for pair in chunks:
            if (not isinstance(pair, list) or len(pair) != 2 or any(type(n) is not int for n in pair)
                    or not last <= pair[0] <= 900_000 or pair[1] < 0):
                raise NoRecording("分块时间戳或长度无效")
            last, total = pair[0], total + pair[1]
        if total != len(ALIAS.sub("0" * 36, text)):
            raise NoRecording("模型正文与分块长度不匹配")


def scan(folder: Path, scenario: str, model: str, origin: str) -> tuple[dict, list[dict]]:
    if not folder.is_dir():
        raise NoRecording("找不到模型样本目录", "cassette_miss")
    entries = sorted(p for p in folder.iterdir() if p.name not in (".DS_Store", "manifest.json"))
    if not 1 <= len(entries) <= 45:
        raise NoRecording("场景需要 1–45 份有序样本")
    seen, tapes = [], []
    for path in entries:
        match = PATH.fullmatch(path.name)
        if not match or (seen and seen[-1]["index"] + 1 != int(match[1])):
            raise NoRecording("录制顺序不连续或含未审阅的文件")
        tape, checksum = read(path)
        validate(tape, match[2], model)
        seen.append(dict(index=int(match[1]), file=path.name, sha256=checksum))
        tapes.append(tape)
    manifest = dict(format=FORMAT, scenario=scenario, model=model, origin=origin,
                    compatibility=compatibility(scenario), files=seen)
    return manifest, tapes


def seal(folder: Path, scenario: str, model: str, origin: str) -> None:
    manifest, _ = scan(folder, scenario, model, origin)
    with (folder / "manifest.json").open("x", encoding="utf-8") as stream:
        json.dump(manifest, stream, ensure_ascii=False, indent=2)


def load(folder: Path, scenario: str, model: str, origin: str) -> tuple[str, list[dict]]:
    old, checksum = read(folder / "manifest.json")
    current, tapes = scan(folder, scenario, model, origin)
    if old.get("files") != current["files"]:
        raise NoRecording("文件数量、顺序或校验值与原录制不符")
    if old != current:
        raise NoRecording("场景、模型或适配器已变化，请重新复核样本", "cassette_stale")
    return checksum, tapes
