"""应用和离线网页共用几何布局。模型不能传入路径、颜色或任何标记。"""

import math
import re
from collections import defaultdict
from collections.abc import Iterator
from html import escape
from unicodedata import category, east_asian_width

from domain.diagrams import TITLES

_BOX = 216
_GAP = 32
_ROW = 64
_PAD = 20


def _groups(text: str) -> Iterator[str]:
    """把组合附标、肤色、旗帜和用零宽连接符拼成的表情留在同一行。"""
    current = ""
    for char in text:
        flag = "\U0001f1e6" <= char <= "\U0001f1ff"
        suffix = category(char) in {"Mn", "Mc", "Me", "Cf"} or "\U0001f3fb" <= char <= "\U0001f3ff"
        pair = flag and len(current) == 1 and "\U0001f1e6" <= current <= "\U0001f1ff"
        if current and not suffix and not pair and not current.endswith("\u200d"):
            yield current
            current = ""
        current += char
    if current:
        yield current


def _units(group: str) -> float:
    char = group[0]
    if east_asian_width(char) in "WFA" or char in "WM@%" or any(ord(c) >= 0x1F000 for c in group):
        return 2
    return 1.5 if char.isupper() or char in "wm" else 1


def wrap(text: str, width: int = 22) -> list[str]:
    """东亚宽字符占两格，留出宽字母的余量。没有空格的长词也能换行。"""
    lines = []
    line = ""
    used = 0
    for char in _groups(text):
        size = _units(char)
        if line and used + size > width:
            lines.append(line.rstrip())
            used, line = 0, ""
        if line or char != " ":
            used += size
            line += char
    if line:
        lines.append(line)
    return lines or [text]


def _rows(spec: dict) -> list[list[str]]:
    """每项都在其上游的下一层或更低。已校验过无环。"""
    keys = [item["id"] for item in spec["items"]]
    parents: defaultdict[str, set[str]] = defaultdict(set)
    for edge in spec["edges"]:
        parents[edge["to"]].add(edge["from"])
    result = []
    placed: set[str] = set()
    while len(placed) < len(keys):
        row = [key for key in keys if key not in placed and parents[key] <= placed]
        if not row:
            raise ValueError("图中有环，请改用关系图")
        result.append(row)
        placed.update(row)
    return result


def _fan(rows: list[list[str]], heights: dict[str, int]) -> tuple[int, int, dict[str, tuple[int, int]]]:
    """一级多分叉沿中央干线两侧排列，最多两列，窄窗口也能看清每一项。"""
    width = 2 * (_PAD + _BOX + _GAP)
    root, *children = rows[0] + rows[1]
    centers = {root: (width // 2, _PAD + heights[root] // 2)}
    top = _PAD + heights[root] + _GAP
    for index in range(0, len(children), 2):
        pair = children[index:index + 2]
        tallest = max(heights[key] for key in pair)
        for side, key in enumerate(pair):
            x = _PAD + _BOX // 2
            centers[key] = (x if side == 0 else width - x, top + tallest // 2)
        top += tallest + _GAP
    return width, top - _GAP + _PAD, centers


def layout(spec: dict) -> dict | None:
    """每个框按最长文字定高，网状图用不可相交的外接圆确定最小间距。"""
    if spec["type"] == "comparison":
        return None
    lines = {item["id"]: wrap(item["label"]) for item in spec["items"]}
    heights = {key: 42 + len(texts) * 21 for key, texts in lines.items()}
    centers: dict[str, tuple[int, int]] = {}
    radial = spec["type"] == "relation"
    rows = [] if radial else _rows(spec)
    fan = len(rows) == 2 and len(rows[0]) == 1 and len(rows[1]) >= 4
    levels: dict[str, tuple[int, int, int]] = {}
    if radial:
        n = len(lines)
        tallest = max(heights.values())
        radius = math.ceil((math.hypot(_BOX, tallest) + _GAP) / (2 * math.sin(math.pi / n)))
        width = 2 * radius + _BOX + 2 * _PAD
        height = 2 * radius + tallest + 2 * _PAD
        for index, key in enumerate(lines):
            angle = 2 * math.pi * index / n - math.pi / 2
            centers[key] = round(width / 2 + radius * math.cos(angle)), round(height / 2 + radius * math.sin(angle))
        left = min(x for x, _ in centers.values()) - _BOX // 2 - _PAD
        top = min(y - heights[key] // 2 for key, (_, y) in centers.items()) - _PAD
        centers = {key: (x - left, y - top) for key, (x, y) in centers.items()}
        width = max(x for x, _ in centers.values()) + _BOX // 2 + _PAD
        height = max(y + (heights[key] + 1) // 2 for key, (_, y) in centers.items()) + _PAD
    elif fan:
        width, height, centers = _fan(rows, heights)
    else:
        width = max(map(len, rows)) * (_BOX + _GAP) - _GAP + 2 * _PAD
        height = _PAD
        for level, row in enumerate(rows):
            tallest = max(heights[key] for key in row)
            for index, key in enumerate(row):
                x = width / 2 + (index - (len(row) - 1) / 2) * (_BOX + _GAP)
                centers[key] = round(x), height + tallest // 2
                levels[key] = (level, height, height + tallest)
            height += tallest + _ROW
        height += _PAD - _ROW

    boxes = []
    for index, (key, label) in enumerate(lines.items()):
        x, y = centers[key]
        boxes.append({
            "index": index, "x": x - _BOX // 2, "y": y - heights[key] // 2,
            "width": _BOX, "height": heights[key], "lines": label,
        })
    wires = []
    lanes: dict[str, int] = {}
    for index, edge in enumerate(spec["edges"]):
        a, b = edge["from"], edge["to"]
        x1, y1 = centers[a]
        x2, y2 = centers[b]
        show_label = False
        if radial:
            dx, dy = x2 - x1, y2 - y1

            def cut(height: int) -> float:
                return min(_BOX / 2 / (abs(dx) or .001), height / 2 / (abs(dy) or .001))

            start, end = cut(heights[a]), cut(heights[b])
            x1, y1 = round(x1 + dx * start), round(y1 + dy * start)
            x2, y2 = round(x2 - dx * end), round(y2 - dy * end)
            path = f"M{x1} {y1} L{x2} {y2}"
        elif fan:
            y1 += (heights[a] + 1) // 2
            x2 += _BOX // 2 if x2 < x1 else -_BOX // 2
            path = f"M{x1} {y1} V{y2} H{x2}"
        else:
            y1 += (heights[a] + 1) // 2
            y2 -= heights[b] // 2
            if levels[b][0] - levels[a][0] > 1:
                # 跨层边从最宽一层的外侧绕过，勿穿过中间框。来自同一处的边共用一条通道。
                lane = lanes.setdefault(a, width + 14 * len(lanes))
                path = f"M{x1} {y1} V{levels[a][2] + 16} H{lane} V{levels[b][1] - 16} H{x2} V{y2}"
            else:
                start, end = levels[a][2], levels[b][1]
                mid = round((start + end) / 2)
                path = f"M{x1} {y1} V{start} C{x1} {mid} {x2} {mid} {x2} {end}"
                if end != y2:
                    path += f" V{y2}"
                y1, y2 = start, end
                # 分叉时文字容易叠在一起，文字版始终保留标签。
                show_label = x1 == x2 and len(edge["label"]) <= 10
        wires.append({
            "index": index, "path": path, "x": round((x1 + x2) / 2), "y": round((y1 + y2) / 2),
            "label": edge["label"] if show_label else "",
        })
    return {"width": width + 14 * len(lanes), "height": height, "boxes": boxes, "wires": wires}


def _svg(spec: dict, plan: dict) -> str:
    width, height = plan["width"], plan["height"]
    parts = [
        f'<svg role="img" aria-label="{escape(spec["title"])}" viewBox="0 0 {width} {height}" width="{width}" height="{height}">',
        '<defs><marker id="head" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">'
        '<path class="arrow" d="M0 0L7 3.5L0 7Z"/></marker></defs>',
    ]
    marker = '' if spec["type"] == "relation" else ' marker-end="url(#head)"'
    for wire in plan["wires"]:
        parts.append(f'<path class="wire" fill="none" d="{wire["path"]}" stroke-width="1.6"{marker}/>')
        if wire["label"]:
            parts.append(f'<text class="edge" x="{wire["x"]}" y="{wire["y"] + 4}">{escape(wire["label"])}</text>')
    for box in plan["boxes"]:
        style = ' class="lead"' if not box["index"] else ''
        parts.append(f'<g transform="translate({box["x"]} {box["y"]})"{style}>')
        parts.append(f'<rect width="{box["width"]}" height="{box["height"]}" rx="12"/>')
        parts.append(f'<text class="number" x="18" y="20">{box["index"] + 1:02d}</text>')
        for index, line in enumerate(box["lines"]):
            parts.append(f'<text x="{_BOX // 2}" y="{43 + index * 21}">{escape(line)}</text>')
        parts.append('</g>')
    return "".join(parts) + "</svg>"


def _table(spec: dict) -> str:
    head = "".join(f'<th scope="col">{escape(column)}</th>' for column in spec["columns"])
    rows = []
    for item in spec["items"]:
        body = "".join(f"<td>{escape(value)}</td>" for value in item["cells"])
        rows.append(f'<tr><th scope="row">{escape(item["label"])}</th>{body}</tr>')
    return f'<table><thead><tr>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'


def _plain(spec: dict) -> str:
    labels = {item["id"]: item["label"] for item in spec["items"]}
    lines = []
    for edge in spec["edges"]:
        source, target = escape(labels[edge["from"]]), escape(labels[edge["to"]])
        connector = " — " if spec["type"] == "relation" else " → "
        note = f"（{escape(edge['label'])}）" if edge["label"] else ""
        lines.append(f"<li>{source}{connector}{target}{note}</li>")
    return '<h2>文字版</h2><ol>' + "".join(lines) + '</ol>'


_ROLES = ("bg", "card", "side", "ink", "accent", "on-accent", "accent-soft", "line", "line-strong")


def _screen(palette: str | None) -> str:
    """仅接受明暗标记和固定数量的十六进制色值。换主题不会修改图示数据，打印仍用浅色。"""
    if palette is None:
        return ""
    if len(palette) != 1 + 6 * len(_ROLES) or not re.fullmatch(r"[ld][0-9a-fA-F]+", palette):
        raise ValueError("图示配色格式不正确")
    scheme = "dark" if palette[0] == "d" else "light"
    colors = [palette[i:i + 6] for i in range(1, len(palette), 6)]
    props = "".join(f"--{role}:#{value};" for role, value in zip(_ROLES, colors))
    return "@media screen{:root{color-scheme:" + scheme + ";" + props + "}}"


_PRINT = """
*{box-sizing:border-box}
html{background:var(--bg,white);color:var(--ink,#17352f)}
body{margin:auto;padding:32px 5%;max-width:1050px;font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}
header{border-bottom:1px solid var(--line,#d3e1dc);margin:0 0 24px}
small{letter-spacing:.08em;color:var(--accent,#23695e)}
h1{margin:.25em 0 .65em;font-size:1.55rem;line-height:1.5}
h2{font-size:1.12rem}
figure{margin:0;overflow:auto;background:var(--card,white)}
svg{display:block;margin:auto;font-size:15px}
.wire{stroke:var(--accent,#497c72)}
.arrow{fill:var(--accent,#497c72)}
text{text-anchor:middle;fill:var(--ink,#17352f)}
.number{font-size:12px;fill:var(--accent,#23695e);text-anchor:start}
.edge{font-size:13px;fill:var(--accent,#23695e);stroke:var(--card,white);stroke-width:8px;paint-order:stroke}
rect{fill:var(--side,#f4f9f7);stroke:var(--line-strong,#9cbbb3)}
.lead rect{fill:var(--accent,#12685c);stroke:var(--accent,#12685c)}
.lead text{fill:var(--on-accent,white)}
table{width:100%;border-collapse:collapse}
thead{background:var(--accent-soft,#eaf4ef);color:var(--accent,#23695e)}
th,td{min-width:8em;vertical-align:top;padding:.7em;text-align:left;border-bottom:1px solid var(--line,#d3e1dc)}
@media print{body{padding:0}figure{overflow:visible}svg{width:100%;max-height:85vh;height:auto}th,td{min-width:0}tr,li{break-inside:avoid}}
"""


def export_html(spec: dict, palette: str | None = None) -> str:
    """仅输出内置无脚本模板、校验后的配色和转义文字。没有会话编号、原文副本或外部资源。"""
    title = escape(spec["title"])
    plan = layout(spec)
    drawing = _svg(spec, plan) if plan else _table(spec)
    text = _plain(spec) if plan else ""
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">'
        f'<title>{title}</title><style>{_PRINT}{_screen(palette)}</style></head><body><main>'
        f'<header><small>MindNova · {TITLES[spec["type"]]}</small><h1>{title}</h1></header>'
        f'<figure>{drawing}</figure>{text}</main></body></html>'
    )
