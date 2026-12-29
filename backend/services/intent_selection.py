"""对照当前回答的可见文字核验划词。Markdown 只解析，不生成或运行 HTML。"""

import re
from dataclasses import dataclass

from domain.context_policy import without_html
from domain.figure_blocks import for_context
from domain.message import Message, OFFLINE_NOTE
from domain.intent import Prediction
from services.drafts import Drafts
from services.errors import ConflictError, InvalidReferenceError


class SelectionMismatch(InvalidReferenceError):
    def __init__(self):
        super().__init__("选区与当前回答不一致，请重新选择原文。")


_TASK = re.compile(r"^\[[ xX]\]\s+")
_PAGE = re.compile(r"(?i)<(?:!doctype\s+html|html|script|iframe|svg)\b")
_EMBED = re.compile(r"(?is)<(script|style|svg|iframe)\b.*?(?:</\1\s*>|\Z)")


@dataclass(frozen=True)
class Focus:
    """选区和同一回答中能解释选区的结构。只在本次请求内使用。"""
    offset: int
    kind: str = ""
    detail: str = ""


def _render(source: str) -> tuple[str, list[tuple[int, int]], list[tuple[int, int]]]:
    # 每个位置都由正文重建。浏览器不能以结构提示为由添加文本。
    from io import StringIO
    from markdown_it import MarkdownIt

    parser = MarkdownIt("commonmark", {"html": False}).enable(["table", "strikethrough"])
    out = StringIO()
    tables: list[tuple[int, int]] = []
    headings: list[tuple[int, int]] = []
    in_row = first_cell = task = False
    start = 0
    for token in parser.parse(source):
        if token.type == "table_open":
            start = out.tell()
        elif token.type == "table_close":
            tables.append((start, out.tell()))
        elif token.type == "heading_open":
            headings.append((out.tell(), int(token.tag[1:])))
        elif token.type == "tr_open":
            in_row = first_cell = True
        elif token.type == "tr_close":
            in_row = False
            out.write("\n")
        elif token.type == "list_item_open":
            task = True
        elif token.type == "inline":
            if in_row and not first_cell:
                out.write("\t")
            first_cell = False
            for child in token.children or ():
                if child.type in ("text", "code_inline"):
                    out.write(_TASK.sub("", child.content, count=1) if task and child.type == "text" else child.content)
                elif child.type in ("hardbreak", "softbreak"):
                    out.write("\n")
                elif child.type == "image":
                    out.write("图片：" + (child.content or "未命名") + " ↗")
                task = False
            if not in_row:
                out.write("\n")
        elif token.type in ("fence", "code_block"):
            lang = token.info.lower().partition(" ")[0].strip()
            if lang in ("mindnova", "html", "html5", "htm", "svg") or _PAGE.search(token.content):
                out.write("〔交互内容〕\n")
            else:
                out.write(token.content + "\n")
    return out.getvalue(), tables, headings


def _focus(text, start, end, tables, headings) -> Focus:
    # 表头关联本列的所有非空单元格。单元格只引用本行及列名，避免把其他行误作子主题。
    for left, right in tables:
        if not left <= start < end <= right:
            continue
        row = text.count("\n", left, start)
        rows = text[left:right].rstrip("\n").split("\n")
        headers = rows[0].split("\t")
        if row == 0 and end <= left + len(rows[0]):
            col = text.count("\t", left, start)
            last = text.count("\t", left, end)
            values = [" · ".join(line.split("\t")[col:last + 1]).strip() for line in rows[1:]]
            if any(values):
                return Focus(start, "表头对应列", "\n".join(v for v in values if v))
        if 0 < row < len(rows) and "\n" not in text[start:end]:
            pairs = zip(headers, rows[row].split("\t"))
            return Focus(start, "选中行", "\n".join(f"{k}：{v}" for k, v in pairs if v))
        return Focus(start)

    for i, (left, level) in enumerate(headings):
        line_end = text.find("\n", left)
        if left <= start < end <= line_end:
            stop = next((pos for pos, depth in headings[i+1:] if depth <= level), len(text))
            section = text[line_end:stop].strip()
            if section:
                return Focus(start, "标题下的内容", section)
            break
    return Focus(start)


def locate_selection(answer: Message, selected: str, occurrence: int = 0) -> tuple[str, Focus]:
    """只允许连续片段。重复出现的短词按所选位置区分，不将后文或别的回答带进来。"""
    source = without_html(for_context(answer).content.removesuffix(OFFLINE_NOTE))
    fragment = selected.strip()
    if not fragment or occurrence < 0:
        raise SelectionMismatch()
    visible, tables, headings = _render(_EMBED.sub("〔交互内容〕", source))
    start = 0
    for index in range(occurrence + 1):
        start = visible.find(fragment, start)
        if start < 0:
            break
        end = start + len(fragment)
        if index == occurrence:
            return visible, _focus(visible, start, end, tables, headings)
        start = end
    # WebKit 和 Chromium 在单元格、列表项、段落边界分别使用制表符、空格或换行。
    if occurrence:
        raise SelectionMismatch()
    before, match, after = " ".join(visible.split()).partition(" ".join(fragment.split()))
    if not match:
        raise SelectionMismatch()
    return before + fragment + after, Focus(len(before))


def verify_selection(answer: Message, selected: str) -> str:
    return locate_selection(answer, selected)[0]


@dataclass(frozen=True)
class _Preview:
    result: Prediction
    source: str
    note: tuple[str, str] | None


class SelectionPreview:
    """一次划词一份临时回执。新选区先占位，迟到的旧请求不能把它换回去。"""
    def __init__(self):
        self._slot: Drafts[_Preview] = Drafts()
        self._ticket = None
        self._id = ""

    def begin(self):
        self._ticket = object()
        self._slot.kept.clear()
        self._id = ""
        return self._ticket

    def finish(self, ticket, region, result, source, note):
        if ticket is self._ticket:
            self._id = result.id
            self._slot.keep(region, result.id, _Preview(result, source, note))

    def recall(self, region, key):
        return self._slot.recall(region, key).result

    def background(self, region, source):
        try:
            entry = self._slot.find(region, self._id)
        except ConflictError:
            return None
        return entry.note if source == entry.source else None


selection_preview = SelectionPreview()
