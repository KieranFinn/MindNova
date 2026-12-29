"""每个节点的一份持续总结。四项独立核对，给预测模型只传一段话。"""
from dataclasses import asdict, dataclass
import re

from domain.context_policy import correcting, rephrasing, terms
from domain.node_digest import LIMIT_NOTE, clean, segments, validated


@dataclass(frozen=True)
class Overview:
    goal: str = ""
    shift: str = ""
    known: str = ""
    open: str = ""

    def parts(self) -> dict:
        return asdict(self)

    def render(self) -> str:
        if not (self.goal or self.shift or self.open):
            return self.known
        english = bool(self.goal and self.goal.isascii())
        fact = self.known.rstrip()
        if fact and not fact.endswith((".", "。", "!", "！", "？", "?")):
            fact += "." if english else "。"
        if english:
            focus = self.shift.replace("、", ", then ")
            return " ".join(x for x in (f"We set out to explore {self.goal}." if self.goal else "",
                            f"The focus shifted to {focus}." if focus else "", fact,
                            f"It remains unclear {self.open}." if self.open else "") if x)
        focus = self.shift.split("、") if self.shift else []
        movement = ""
        if len(focus) >= 2:
            movement = "从" + focus[0] + "转向" + ("、".join(focus[1:-1]) + "和" if len(focus) > 2 else "") + focus[-1] + "。"
        elif focus:
            movement = f"进一步关注{focus[0]}。"
        return "".join((f"最初想弄清{self.goal}。" if self.goal else "", movement, fact,
                        f"还要确认{self.open}。" if self.open else ""))

    @classmethod
    def load(cls, value: dict):
        item = cls(**value)
        for field in item.parts().values():
            clean(field, 150, optional=True)
            if not isinstance(field, str):
                raise ValueError
        if len(item.render()) > 150:
            raise ValueError
        return item


# 只在原文明确提出待验证事项时记录。模型自己追加的反问和练习建议没有证据效力。
_PENDING = re.compile(
    r"(?:尚未|有待|仍(?:未|需|待)|待|还需要?)(?:解决|确认|验证|研究|回答|确定|明确|讨论|弄清)?|(?:尚|仍|还)不(?:确定|清楚|明确)"
    r"|留(?:待|到)|暂不(?:讨论|展开|回答)|下次(?:再|讨论)|remains? (?:open|unresolved|unclear)|not yet (?:known|clear|resolved)", re.I)
_LEAD = re.compile(r"^(?:(?:我(?:最初)?|我们)?(?:希望|想|要|打算)?(?:从零)?(?:搞清楚|弄清|理解|知道|研究|了解|探究|确认|关心)|请(?:问|解释|介绍)|关于|后来关注|关注|^那[， ]?)+")
_TRAIL = "。！？?!.，,；;：: \t\n"
_NEW_GOAL = re.compile(r"(?:(?:我的)?(?:研究|学习)?(?:目标|目的)(?:改为|改成|变为|其实是|换成)|真正想(?:问|知道|弄清)的?是)")
_META = re.compile(r"^(?:无|空|没有|不变|未变化|暂无|无变化|不适用|同上|未提及|无实质进展|null|none|N/A)[。.]?$", re.I)


def _plain(value: str) -> str:
    return re.sub(r"\s+", " ", value.replace("**", "").replace("`", "")).strip(_TRAIL)


def _subject(value: str, source: str, limit: int) -> str:
    text = _plain(value)
    if not text or _META.fullmatch(text) or text not in _plain(source):
        return ""
    text = _LEAD.sub("", text).strip(_TRAIL)
    if not text or len(text) > limit or "|" in text or "。" in text:
        return ""
    # 保留用户明确提问的对象，不能把模型自己的推测提升成研究目的。
    return text


def _short_subject(source: str, proposed: object, limit: int) -> str:
    selected = _subject(validated(proposed, 60, source), source, limit)
    if selected and len(selected) >= 3:
        return selected
    # 合并整理短问时不再让模型复写目标。逗号可能连接比较的两端，整句放得下就保留。
    whole = _subject(source, source, limit)
    if (len(whole) >= 3 and not re.search(r"[！？；?!\n]", whole) and not rephrasing(whole)
            and not _START.search(source)):
        return whole
    # 长问题开头常是背景说明。模型的措辞无法核实时，优先原文中明确陈述的研究目的。
    pieces = re.split(r"[。！？；?!\n]|[，,](?=\S{3,})", source[:480])
    for piece in sorted(pieces, key=lambda item: not _LEAD.match(item.strip())):
        value = _subject(piece, source, limit)
        if value and len(value) >= 3 and not rephrasing(value):
            return value
    return ""


def pending_evidence(question: str, answer: str) -> bool:
    return bool(_PENDING.search(question) or _PENDING.search(answer))


def _open(old: str, proposed: object, question: str, answer: str) -> str:
    source = question + "\n" + answer
    quote = _plain(validated(proposed, 48, source))
    candidates = [s for s in segments(source) if _PENDING.search(s) and "|" not in s]
    for sentence in reversed(candidates):
        if quote and quote in sentence and not _META.fullmatch(quote) and len(quote) <= 31 and not _PENDING.search(quote):
            return quote
        # 前后两种写法都保留，如“仍需验证……”，“……，尚未确定”。
        options = [s for s in re.split("[，,。；：:]", sentence) if not _PENDING.search(s) and len(s) >= 4]
        parts = _PENDING.split(sentence, maxsplit=1)
        for text in (*options, *reversed(parts)):
            subject = _plain(text)
            if subject.startswith(("是否", "能否")) and len(subject) < 6:
                continue
            if 4 <= len(subject) <= 31 and not _PENDING.search(subject):
                return subject
    if old and not candidates:
        # 明确回问且答复给出同一对象的陈述时，不能因模型原样复述旧疑惑让它永久挂起。
        shared = terms(old) - {"是否", "成立", "仍然", "改变", "影响", "关系", "条件", "规律", "可以", "问题"}
        addressed = shared & terms(question) & terms(answer)
        uncertain = re.search(r"不确定|无法|不清楚|不一定|缺少|不够|待定|有争议|未必|unknown|insufficient", answer)
        if (addressed and not uncertain and not rephrasing(question)
                and any(not s.endswith(("?", "？")) for s in segments(answer))):
            return ""
    return old


_START = re.compile(r"(?:^|[。！？，,；\n])(?:先(?:来|从)?(?:看看|看|说|研究|讨论|谈谈|考虑|探究))([^，。！？,；\n]+)")


def _direction(text: str) -> str:
    text = re.sub(r"^(?:[那而再]|接着|继续|我们|如果|看看|再看|谈谈|对于|关于|讨论|考虑|比较|换成|说说|改问|先说)+", "", text)
    text = re.split(r"[，,。？?]|如何|怎么|为什么|怎样|有什么|有何|会不会|会改变|是否|对.{1,15}的影响|呢", text, maxsplit=1)[0]
    text = re.sub(r"(?:呢|吗|吧|的影响|的变化|的问题|又|会|的)$", "", _plain(text)).strip()
    return text if 2 <= len(text) <= 14 and not rephrasing(text) and not _META.fullmatch(text) else ""


def _shift(old: str, initial: str, question: str, guide: object) -> str:
    prior = old.split("、") if old else []
    if not prior and (first := _START.search(initial)):
        if field := _direction(first[1]):
            prior.append(field)
    guess = validated(guide, 48, question)
    # 只采用用户说出的研究对象，忽略建议中从回答臆测的下一步。
    candidates = [_direction(guess)] if guess else []
    candidates += [_direction(piece) for piece in re.split(r"[。！？；?!\n，,]", question)]
    for item in candidates:
        if (not item or item not in question or item in initial or item in old
                or re.search(r"回到|前面|刚才|举例|补充|改说|原先|原结论|原问题|原规律|这个|那个", item)):
            continue
        steps = [*prior, item]
        while len(steps) > 3 or len(steps) > 2 and len("、".join(steps)) > 28:
            steps.pop(1)
        return "、".join(steps)
    return old


def _facts(answer: str, guide: str, previous: str, room: int) -> str:
    """先核对条件和原句，再在剩余空间内保留仍有效的既有结论。"""
    facts = [s for s in segments(answer) if "|" not in s and not _PENDING.search(s)
             and not s.endswith(("?", "？", "：", ":"))]
    facts = [s for s in facts if len(s) >= 4 and not _META.fullmatch(s)]
    if not facts:
        facts = segments(previous)
    if guide:
        literal = [s for s in facts if _plain(s) and _plain(s) in guide]
        if literal:
            facts = literal
        goals = terms(guide)
        facts.sort(key=lambda s: (s.strip(_TRAIL) not in guide, -len(goals & terms(s))))
    next_lines = []
    for line in (*facts, *segments(previous)):
        text = _plain(line)
        if not text or "…" in text or text in "".join(next_lines):
            continue
        punctuated = line[-1] in "。！!." or bool(next_lines or previous)
        phrase = text + ((". " if text.isascii() else "。") if punctuated else "")
        if len(phrase.rstrip()) <= room:
            next_lines.append(phrase)
            room -= len(phrase)
    return "".join(next_lines).rstrip()


def maintain(previous: Overview | None, initial: str, question: str, answer: str, proposal: object,
             *, revisiting: bool, changed: bool) -> Overview:
    old = previous or Overview()
    update = proposal if isinstance(proposal, dict) else {"known": proposal}
    # 不让后续轮次的简短问题、举例或提问方式悄悄替换最初目的。
    goal = old.goal or _short_subject(initial, update.get("goal"), 30)
    if _NEW_GOAL.search(question):
        goal = _short_subject(question, update.get("goal"), 30) or goal
    shift = old.shift
    if previous and not revisiting and (changed or update.get("shift")) and proposal and not rephrasing(question):
        shift = _shift(old.shift, initial, question, update.get("shift"))
    unresolved = _open(old.open, update.get("open"), question, answer)
    # 英文句间空格和无标点原文的句号也必须计入长度。
    room = 150 - len(Overview(goal, shift, "", unresolved).render()) - 2
    previous_fact = "" if correcting(question) or re.search(r"前面说错|更正一下|此前的结论有误", answer) else old.known
    value = update.get("known")
    guide = validated(value, 150, answer + "\n" + previous_fact)
    advance = bool(isinstance(value, str) and value.strip() and not _META.fullmatch(value)
                   and not LIMIT_NOTE.search(value))
    if previous_fact and (not advance or revisiting and rephrasing(question) or not guide):
        if len(previous_fact) <= room:
            return Overview(goal, shift, previous_fact, unresolved)
        answer = previous_fact
    if not advance and not previous_fact and not isinstance(proposal, dict):
        answer = ""
    fact = _facts(answer, guide, previous_fact, room)
    return Overview(goal, shift, fact, unresolved)
