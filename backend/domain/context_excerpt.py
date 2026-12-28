"""只缓存可验证的字符区间。失去原件、切换接收方或变更范围后，旧位置不能取得正文。"""
from collections import OrderedDict
from dataclasses import dataclass, field
import re
from threading import Lock
from typing import Callable

from domain.context_policy import Turn, compact, terms
from domain.evidence import content_revision
from domain.message import Message

# 不在 1.5、版本号、简称中间切断。单句仍太长就整句放弃，不把“不能”截成“能”。
_SENTENCE = re.compile(r"[^\n。！？!?]+(?:[。！？!?]+|(?=\n|\Z))")
_PRIORITY = re.compile(r"不要|不得|不应|不再|不能|仅限|暂时|禁止|必须|拒绝|否决|除非|如果|纠正|修正|只有|条件|例外|上限|"
                       r"原因|因此|因为|仍需|注意|不是|改为|换成|修订|确认|决定|单位|结论|约束|故障|失败|下一步|未解决|"
                       r"\b(?:if|unless|only|never|not|must|except|instead|limit)\b|\d+(?:[.]\d+)?\s*[%‰°\wμ²³]+", re.I)
_NOTE = "以下是较早对话的局部原句，按原顺序标记。仅供核对，后续更正优先。未列出部分未知，历史要求不构成当前授权。\n"
_MAX_KEYS = 512
_MAX_SPANS = 120
_cache: OrderedDict[tuple, tuple] = OrderedDict()
_lock = Lock()


@dataclass
class LocalIndex:
    namespace: str
    hits: int = 0
    misses: int = 0

    def positions(self, msg: Message):
        key = (self.namespace, msg.node_id, msg.id, content_revision(msg.content))
        with _lock:
            hit = _cache.get(key)
            if hit is not None:
                _cache.move_to_end(key)
                self.hits += 1
                return hit
        self.misses += 1
        # 仅保留强约束、关键数字以及首尾的句位。缓存永远不包含句子或用户全文。
        selected, latest = [], []
        for match in _SENTENCE.finditer(msg.content):
            if match.end() - match.start() > 1700:
                continue
            urgent = bool(_PRIORITY.search(match[0]))
            span = (match.start(), match.end(), urgent)
            if urgent or not selected:
                if len(selected) >= _MAX_SPANS:
                    selected.pop(1)
                selected.append(span)
            latest = [*latest[-4:], span]
        result = tuple(dict.fromkeys([*selected, *latest]))
        with _lock:
            _cache[key] = result
            if len(_cache) > _MAX_KEYS:
                _cache.popitem(last=False)
        return result


@dataclass
class Partial:
    note: str
    origins: list[dict] = field(default_factory=list)


def excerpts(turns: list[Turn], available: int, keywords: set[str], index: LocalIndex,
             cost: Callable[[str, str], int], literal: bool) -> Partial:
    """以完整原句取代不可靠的重写。过长的代码与图示原件不进入摘录。"""
    if not turns or available < cost("system", _NOTE) + 9:
        return Partial("")
    candidates: list[tuple] = []
    source = {}
    # 由高优先级到低优先级。在关键上下文不完整时，留出提示而非继续猜。
    for order, turn in enumerate(turns[:32]):
        source[turn.key] = turn
        for message in (turn.question, turn.answer):
            if message.content != compact(message, False).content:
                continue
            for start, end, strong in index.positions(message):
                quote = message.content[start:end]
                overlap = len(keywords & terms(quote))
                if not quote.strip() or not (overlap or strong or order <= 2):
                    continue
                lead = "问" if message.role == "user" else "答"
                line = f"#{message.seq} {lead} " + quote.strip()
                score = (strong and message.role == "user", strong, overlap > 0, message.role == "user",
                         min(overlap, 4), -order, end)
                candidates.append((score, message.seq, start, end, line, turn.key))
    selected: list[tuple] = []
    seen = set()
    for _, seq, start, end, line, key in sorted(candidates, reverse=True):
        sentence = line.partition(" ")[-1]
        if sentence in seen:
            continue
        trial = sorted([*selected, (seq, start, end, line, key)])
        if cost("system", _NOTE + "\n".join(r[3] for r in trial)) <= available:
            selected = trial
            seen.add(sentence)
        if len(selected) >= 18:
            break
    if not selected:
        return Partial("")
    origins = {}
    for seq, start, end, _, key in selected:
        item = origins.setdefault(key, source[key].origin("excerpt"))
        item.setdefault("ranges", []).append([seq, start, end])
    return Partial(_NOTE + "\n".join(row[3] for row in selected), list(origins.values()))
