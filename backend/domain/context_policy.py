"""原生提问的本轮范围。资料从已验证的可见路径读取，不从旧摘要反推原文。"""
from dataclasses import dataclass, replace
import re

from domain.evidence import completed_turns, content_revision
from domain.figure_blocks import for_context
from domain.knowledge_search import extract_keywords
from domain.message import ContextTrace, Message
from domain.node import Node
from domain.study import StudyChoice

STRATEGY = "local-turns-2"
_SWITCH = re.compile(r"换(?:一?个|下)?(?:新)?(?:话题|主题|问题)|另(?:外)?一(?:个)?(?:话题|问题)|先不(?:谈|说|讨论)|与前面无关|new topic|change (?:the )?subject", re.I)
_RESUME = re.compile(r"回到|继续之前|接着上次|回顾|还记得|刚才那|resume|back to", re.I)
_PAST = re.compile(r"当时|曾经|原先|为什么否决|最初|此前版本|previous version", re.I)
_ANCHOR = re.compile(r"(?:^|\s|第|答复|回答|消息)#\s*(\d{1,9})(?!\d)")
_DIGIT = "[一二三四五六七八九]"
_TURN = re.compile(rf"第\s*(\d{{1,6}}|{_DIGIT}?十{_DIGIT}?|{_DIGIT})\s*轮")
_CODE = re.compile(r"(?:修改|改写|改下|编辑|补全|原始|完整|调试|修复|展示|贴出|解释|看一下).{0,22}(?:源?代码|实现|源码|html|脚本|程序)|"
                   r"(?:代码|源码|html|脚本|程序).{0,30}(?:调试|修改|改成|修复|报错|原文)|debug|source code|edit (?:the )?code", re.I)
_INTERACTIVE = re.compile(r"html|javascript|webgl|css|canvas|svg|网页|页面|页面上|交互|小游戏|动画|控件|练习|测验|试题|检测页|答题|出题|测试题|小测|计算器|模拟器|播放器|按钮|滑块|互动|演示|仿真|小工具|quiz|interactive", re.I)
_FENCE = re.compile(r"(?m)^[ \t]{0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]{0,3}\1[ \t]*$|\Z)")
_HTML = re.compile(r"(?is)(?:<!doctype\s+html\b|<html[\s>]).*?(?:</html\s*>|\Z)")
_CORRECTION = re.compile(r"纠正|之前说错|更正|改口|修正|改为|改成|作废|否决|取消|替换|不再|现在起|从现在|不要|别再|必须|禁止|暂时不|更准确|instead|correction|supersede", re.I)
_EXACT = re.compile(r"逐字|精确引用|原话|原句|原文|一字不差|verbatim", re.I)
_FOLLOW = re.compile(r"继续|接着|刚才|前面|上面|上次|它|这个|这次|这样|那样|那么|这一步|这一|刚刚|上文|再说|基于|按你|再来|进一步|第二步|推导|证明|为什么还", re.I)
_REPHRASE = re.compile(
    r"举.{0,8}例|(?:再|换|另|用|拿|来|给).{0,14}(?:例子|示例|例题|案例|比喻|类比|说法|方式|角度|通俗|简单|直白)"
    r"|(?:再|重新|接着)(?:给我|帮我)?(?:说|讲|解释|演示|说明|描述|分析|举例)|换句话|换种说法|重述|没(?:听|看|弄|搞)?(?:懂|明白)|不(?:太|是很)?理解"
    r"|\b(?:rephrase|say that again|explain (?:it |that )?again|(?:an?|another|one more) example)\b", re.I)
_REVISION = re.compile(r"纠正|更正|修正|说错|写错|改口|改为|改成|有误|(?:前面|以上|刚才|你说的).{0,12}不对|correction", re.I)
_NEW_PROMPT = re.compile(r"(?:请|能否|帮我)?(?:解释|介绍|聊聊|说说|比较|画出|讲讲|什么是|如何设计|如何理解|分析一下)|^what is|^explain|^.{2,16}(?:的|是).{0,12}(?:如何|为什么|怎么|怎样)", re.I)
_WEAK = set("一个 为什么 怎么 这个 那个 一个 能不能 原因 什么 可以 现在 上面 这里 解释 还有 回到 继续 之前 话题 先前 刚才 如何 请问 我们 还是 问题 这样 说说 告诉 介绍 讲讲".split())


@dataclass(frozen=True)
class Restrictions:
    sources: tuple[str, ...] = ()
    items: tuple[str, ...] = ()

    @property
    def active(self) -> bool:
        return bool(self.sources or self.items)

    def saved(self, study: StudyChoice | None) -> dict | None:
        if self.active or (study and (study.omitted or study.skip)):
            return {"sources": list(self.sources), "items": list(self.items),
                    "omitStudy": list(study.omitted) if study else [], "skipStudy": bool(study and study.skip)}
        return None

    def retry(self, trace: ContextTrace | None, study: StudyChoice | None):
        """同一请求不能因为断线、重启或换窗口而把上次排除的材料重新交出去。"""
        saved = trace.restrictions if trace else None
        if not saved:
            return self, study
        scope = Restrictions(tuple(sorted(set(self.sources).union(saved["sources"]))),
                             tuple(sorted(set(self.items).union(saved["items"]))))
        choice = study or StudyChoice()
        return scope, replace(choice, omitted=tuple(sorted(set(choice.omitted).union(saved["omitStudy"]))),
                              skip=choice.skip or saved["skipStudy"])


def ordinal(value: str) -> int:
    """轮次与题号共用数字读法，匹配范围由各自的表达式限定。"""
    if value.isdigit():
        return int(value)
    chars = "零一二三四五六七八九"
    value = value.replace("两", "二")
    if "十" in value:
        tens, _, units = value.partition("十")
        return (chars.find(tens) if tens else 1) * 10 + chars.find(units)
    return chars.find(value)


def terms(text: str) -> set[str]:
    return {w for w in extract_keywords(text[:640]) if len(w) > 1 and w not in _WEAK}


def rephrasing(text: str) -> bool:
    return bool(_REPHRASE.search(text))


def correcting(text: str) -> bool:
    return bool(_REVISION.search(text))


def wants_page(question: str) -> bool:
    """无需 HTML 成品时不消耗聊天预算重复发送网页编写指令。"""
    return bool(_INTERACTIVE.search(question))


def task_kind(question: str, figure: bool = False) -> str:
    if figure:
        return "figure"
    if _CODE.search(question):
        return "code"
    if _EXACT.search(question):
        return "literal"
    if _PAST.search(question):
        return "history"
    if _SWITCH.search(question) and not _RESUME.search(question):
        return "new"
    if _RESUME.search(question) or _ANCHOR.search(question) or _TURN.search(question):
        return "resume"
    return "continue"


def without_html(text: str) -> str:
    return _HTML.sub("〔网页留在本机〕", text) if "<" in text else text


def compact(message: Message, keep_code: bool) -> Message:
    if keep_code:
        return message
    message = for_context(message)
    if not ("\x60\x60\x60" in message.content or "~~~" in message.content or "<" in message.content):
        return message
    text = _FENCE.sub("〔代码留在本机〕", message.content)
    text = without_html(text)
    return replace(message, content=text) if text != message.content else message


@dataclass(frozen=True)
class Turn:
    sector: int
    question: Message
    answer: Message
    order: int

    @property
    def key(self):
        return self.answer.id

    def origin(self, kind="turn") -> dict:
        return {"kind": kind, "nodeId": self.answer.node_id, "messageId": self.key,
                "seq": self.answer.seq, "revision": content_revision(self.answer.content),
                "questionId": self.question.id, "questionRevision": content_revision(self.question.content)}


def pairs(segments: list[tuple[Node, list[Message]]]) -> list[Turn]:
    result = []
    for i, (_, visible) in enumerate(segments):
        for turn in completed_turns(visible)[0]:
            q, a = turn.question, turn.answer
            if q.seq < a.seq:
                result.append(Turn(i, q, a, len(result)))
    return result


def study_links(turns: list[Turn]) -> dict[str, tuple[str, ...]]:
    """沿这次实际引用的消息递推。旧版没有标志时，同样识别间接带入的作答。"""
    result = {}
    for turn in turns:
        trace = turn.answer.context
        if not trace:
            continue
        audit = trace.audit or {}
        parents = tuple(dict.fromkeys(key for row in audit.get("items", ())
                                     for key in (row.get("messageId"), row.get("peerMessageId")) if key in result))
        if trace.study_seqs or parents or audit.get("studyLinked"):
            result[turn.key] = parents
    return result


def permitted(turns: list[Turn], restrict: Restrictions, study: StudyChoice | None,
              study_allowed: bool, receiver_key: str) -> tuple[list[Turn], set[str]]:
    """来源排除向后传播，旧草稿中的单项排除仍然有效。"""
    blocked = set(restrict.sources)
    omitted = set(study.omitted if study else ())
    by_card = {s.removeprefix("card:") for s in restrict.items if s.startswith("card:")}
    for turn in turns:
        trace = turn.answer.context
        if not trace:
            continue
        audit = trace.audit or {}
        study_ids = set(trace.study_seqs)
        disclosed = bool(study_ids and (not study_allowed or (study and study.skip)
                         or study_ids.intersection(omitted) or audit.get("receiverKey") != receiver_key))
        if disclosed or (by_card and (not by_card.isdisjoint(trace.knowledge_ids)
                                      or not by_card.isdisjoint(trace.reference_ids))):
            blocked.add(turn.key)
            continue
        # 仅针对可追溯的实际读取关系递推。老版本没有细项时，宁可不带依赖不明的旧摘要。
        if blocked and (any(item.get("messageId") in blocked or item.get("peerMessageId") in blocked for item in audit.get("items", ()))
                        or not audit and (trace.summarized_nodes or trace.knowledge_ids or trace.inherited_messages or trace.own_messages)):
            blocked.add(turn.key)
    return [t for t in turns if t.key not in blocked], blocked


def select_task(turns: list[Turn], question: str, task: str) -> tuple[list[Turn], str, set[str]]:
    """只对明显的切题和回指分组。精确消息号指向可见范围里最近的对应节点。"""
    if not turns or task == "new":
        return [], task, set()
    anchor, number = _ANCHOR.search(question), _TURN.search(question)
    focus = set()
    if anchor or number:
        idx = ordinal((anchor or number)[1])
        find = next((t for t in reversed(turns) if idx in (t.question.seq, t.answer.seq)), None) if anchor else next(
            (t for t in reversed(turns) if (t.answer.seq + 1) // 2 == idx), None)
        if not find:
            return [], "missing", set()
        focus.add(find.key)
    kws = terms(question)
    # 换一种解释往往与原句没有任何相同的关键词。显式切题和指定轮次已单独处理。
    follow = _FOLLOW.search(question) or rephrasing(question) or correcting(question)
    def matches(t: Turn):
        return len(kws & terms(t.question.content + " " + t.answer.content[:240]))
    groups: list[list[Turn]] = [[]]
    lanes = {}
    for turn in turns:
        previous = turn.answer.context
        audit = (previous.audit or {}) if previous else {}
        ident = audit.get("taskAnchor")
        if ident in lanes and lanes[ident] is not groups[-1]:
            saved = lanes[ident]
            groups.remove(saved)
            groups.append(saved)
        elif ident not in lanes and groups[-1] and (audit.get("task") in ("new", "resume", "missing")
                                                    or _SWITCH.search(turn.question.content)):
            groups.append([])
        lanes[turn.key] = groups[-1]
        groups[-1].append(turn)
    if focus:
        return next(g for g in groups if any(t.key in focus for t in g)), task, focus
    if task in ("resume", "history", "literal", "code") or len(groups) > 1:
        target = max(reversed(turns), key=matches)
        if matches(target) and (task != "continue" or not follow):
            focus.add(target.key)
            chosen = next(g for g in groups if target in g)
            return chosen, "resume" if task == "continue" and chosen is not groups[-1] else task, focus
        if task == "resume" and len(groups) > 1:
            return groups[-2], task, focus
    if (task == "continue" and len(kws) >= 3 and _NEW_PROMPT.search(question) and not follow
            and not any(matches(t) for t in groups[-1][-3:])):
        return [], "new", set()
    return groups[-1], task, focus


def priority(turn: Turn, terms_now: set[str], focus: set[str], last: int, past: bool) -> tuple:
    text = turn.question.content
    score = len(terms_now & terms(text))
    correction = bool(_CORRECTION.search(text))
    return (turn.key in focus, turn.order == last, correction and not past, min(3, score), turn.order)
