"""同一回答内可比较的尝试。只产生本次阅读所需的解释，不能更改资料或决定下一条消息。"""
from dataclasses import dataclass
from datetime import datetime, timedelta
from math import isfinite
import re
from unicodedata import normalize

from domain.bigbang_material import excerpt, terms
from domain.datetime_utils import naive_utc
from domain.operation import fingerprint_of
from domain.study import StudyFact

STRATEGY = 1
KINDS = ("practice.answered", "practice.hint", "practice.revealed", "practice.disputed", "figure.experiment")
WINDOW = timedelta(days=3)
# 只识别用户明确表达的研究意图，命中不会提高建议权重。
_DEEP = re.compile(r"反例|证伪|推翻|验证|刻意|特例|反过来|反向|假设|假如|例外|如果|我猜|"
                   r"继续(研究|推导|练习|按|沿)|深入|特意|再试|复习|再练|换一种语言|收集|先别|不需要|不要提示|"
                   r"(?:counterexample|disprove|what if|hypothes\w*|review|practi[cs]e|try again|translate)\b", re.I)
_REVIEW = re.compile(r"(?<!我的)(?<!我)(?:题目|试题|答案|题干|选项|材料|讲解|解析|教材|图解|原文|标注).{0,20}"
                     r"(?:写错|出错|不对|有误|错误|矛盾|错了|不一致|有问题|缺少|漏了|错的)|"
                     r"(?:answer|question|explanation|source).{0,20}(?:wrong|incorrect|unclear|inconsistent)", re.I)
_CONFUSED = re.compile(r"没明白|没想明白|没看懂|没懂|不明白|搞不清|没弄清|搞不懂|不清楚|不懂|分不清|还是不|"
                       r"卡住|卡在|混淆|confused|still stuck|don't understand", re.I)
_SOLVED = re.compile(r"明白了|搞懂了|想通了|我懂了|会了|已经解决|understood|makes sense|got it", re.I)
_SENSITIVE = re.compile(r"(?:https?://|[@<>]|[a-z\d_-]{30,}|密码|密钥|身份证|电话|手机号|口令|"
                        r"api[_ -]?key|pass(word|phrase)|token\s*[=:]|(?:\d[\s-]*){8})", re.I)


@dataclass(frozen=True)
class TurnHint:
    seq: int
    question: str
    answer_id: str
    answer: str


@dataclass(frozen=True)
class Assessment:
    token: str
    scope: str
    source: str
    latest: int
    at: datetime
    topic: str
    state: str
    observed: str
    inference: str
    check: str
    support: tuple[StudyFact, ...]
    counter: tuple[StudyFact, ...]
    title: str = ""
    prompt: str = ""

    @property
    def refs(self) -> list[int]:
        return sorted({f.seq for f in (*self.support, *self.counter)})


def canonical(text: str) -> str:
    return "".join(re.findall(r"\w+", normalize("NFKC", text).casefold()))


def group(fact: StudyFact) -> str:
    topic = fact.evidence.get("concept")
    if not isinstance(topic, str) or not canonical(topic):
        return ""
    return fingerprint_of({"node": fact.node_id, "region": fact.region_id, "source": fact.message_id,
                           "version": fact.source_revision, "concept": canonical(topic)})


_PREFIX = re.compile(r"^\s*(?:(?:第|题目?|问题|q(?:uestion)?)\s*[一二三四五六七八九十\d]+\s*题?|"
                     r"[\(（]\d+[\)）]|\d+[、.)）])[\s:：.、]*", re.I)
_WORD = re.compile(r"[a-z]+|\d+(?:\.\d+)?|[\u3400-\u9fff]", re.I)


def distinct(a: StudyFact, b: StudyFact) -> bool:
    x, y = a.evidence, b.evidence
    if a.subject_id == b.subject_id and x.get("questionId") == y.get("questionId"):
        return False
    left, right = [_PREFIX.sub("", normalize("NFKC", q["prompt"]).casefold()) for q in (x, y)]
    if min(len(canonical(left)), len(canonical(right))) < 4 or canonical(left) == canonical(right):
        return False
    # 选项和题干骨架不变，只替换一个名字时不足以说明迁移到新情境。
    if sorted(map(canonical, x.get("options", []))) == sorted(map(canonical, y.get("options", []))):
        one, two = _WORD.findall(left), _WORD.findall(right)
        if len(one) == len(two) and sum(i != j for i, j in zip(one, two)) <= 1:
            return False
    return True


def fresh(f: StudyFact) -> bool:
    e = f.evidence
    return e.get("assistance") == "none" and type(e.get("attempt")) is int and e["attempt"] == 1


def _correct(f: StudyFact) -> bool:
    return f.evidence["correct"] == f.evidence["choice"]


def _why(f: StudyFact) -> str:
    return " ".join(excerpt(f.evidence.get(k), 240) for k in ("explanation", "caseWhy", "answerWhy"))


_NO_CLUE = frozenset("正确 答案 选项 错误 应该 符合 描述 忽略 无法 题意 题干 本题 观察 注意 选择 排除 知识"
                     " 原因 首先 其次 最后 得出 判断 这里 直接 这一 上述 考虑 包含 需要 必须 判断题 说明 无关"
                     " answer correct incorrect option because should choose this that".split())


_FILLER = re.compile("|".join(re.escape(word) if not word.isascii() else rf"\b{word}\b"
                             for word in sorted(_NO_CLUE, key=lambda value: (-len(value), value))), re.I)


def common_clue(a: StudyFact, b: StudyFact) -> str | None:
    # 同名知识点并不足够。还需要在两道题的判据或实际走错的分支上相遇。
    x, y = a.evidence, b.evidence
    # 旧分组指纹会略掉运算符。保留已有反馈的归属，但必须再核对实际判据和方向。
    if "".join(normalize("NFKC", x["concept"]).split()) != "".join(normalize("NFKC", y["concept"]).split()):
        return None
    one, two = (_FILLER.sub(" ", _why(f)) for f in (a, b))
    shared = terms(one) & terms(two)
    topic = terms(excerpt(x["concept"], 60))
    # 只把完整判据或考点中出现的词组写进提示，避免把任意两个相邻汉字当作术语。
    overlap = shared & topic
    if overlap:
        return min(overlap, key=lambda s: (-len(s), x["concept"].find(s), s))
    if (x.get("figureId") and x["figureId"] == y.get("figureId")
            and x.get("framework") and x["framework"] == y.get("framework") and x.get("caseTargets")
            and x["caseTargets"] == y.get("caseTargets")):
        return excerpt(x.get("concept"), 18)
    if len(shared) >= 2 or any(len(w) >= 4 for w in shared):
        phrases = [w for w in shared if len(w) > 2 and (w.isascii() or w in re.split(r"\W+", one))]
        if phrases:
            return min(phrases, key=lambda s: (-len(s), s))
        # 没有可信的独立术语，允许对照两题，避免误报其共同原因。
        if len(shared) >= 3:
            return ""
    return None


def _example(fact: StudyFact) -> str:
    return excerpt(fact.evidence.get("prompt"), 64).rstrip("。？！?! ")


def _setting(fact: StudyFact) -> str:
    e = fact.evidence
    if fact.kind == "practice.hint":
        return "看了提示，尚无独立结果"
    if fact.kind == "practice.revealed":
        return "看了解析，尚无独立结果"
    if fact.kind == "practice.disputed":
        return "已标记题目存疑"
    help_kind = e.get("assistance")
    label = "首次独立" if fresh(fact) else {
        "hint": "看提示后", "revealed": "看解析后", "reveal": "看解析后", "retry": "重做时",
    }.get(help_kind, "辅助情况不详，")
    return label + ("答对" if _correct(fact) else ("作答" if fresh(fact) else "") + "与题解不同")


def anchor(fact: StudyFact) -> dict:
    if fact.kind == "figure.experiment":
        return {"seq": fact.seq, "label": "实验 · " + excerpt(fact.evidence.get("title"), 18)}
    detail = [f"第 {n} {unit}" for key, unit in (("group", "组"), ("round", "轮"), ("number", "题"))
              if type(n := fact.evidence.get(key)) is int and (key == "number" or n > 1)]
    return {"seq": fact.seq, "label": " · ".join([*detail, _setting(fact)])}


def _number(value) -> bool:
    return type(value) in (int, float) and -1e100 < value < 1e100 and isfinite(value)


def measured(e: dict) -> bool:
    before, after = e.get("baseline"), e.get("params")
    return (isinstance(before, dict) and isinstance(after, dict) and isinstance(e.get("changes"), list)
            and any(isinstance(k, str) and _number(before.get(k)) and _number(after.get(k)) and before[k] != after[k]
                    for k in e["changes"]) and isinstance(e.get("outputs"), list)
            and any(isinstance(r, dict) and excerpt(r.get("label"), 48) and _number(r.get("value"))
                    for r in e["outputs"]))


def _after_experiment(facts: list[StudyFact], first: StudyFact, last: StudyFact) -> tuple[StudyFact, str] | None:
    # 不能仅凭时间接近认定实验相关，更不能把“先后”说成“促成”。
    for f in reversed(facts):
        e = f.evidence
        if not (f.message_id == last.message_id and f.source_revision == last.source_revision and f.seq < first.seq
                and e.get("figureId") and measured(e)):
            continue
        labels = [excerpt(r.get("label"), 22) for r in e["outputs"] if isinstance(r, dict) and _number(r.get("value"))]
        topics = [terms(_why(item) + " " + _example(item)) for item in (first, last)]
        match = next((label for label in labels if all(terms(label) & t for t in topics)), "")
        related = [q.evidence for q in (first, last) if q.evidence.get("figureId")]
        if any(i["figureId"] != e["figureId"] or i.get("framework") != e.get("framework") for i in related):
            continue
        if len(related) == 2 and e.get("framework"):
            return f, match or (labels[0] if len(labels) == 1 else "")
        if match and all(t & terms(excerpt(e.get("title"), 64)) for t in topics):
            return f, match
    return None


def _intent(turns: list[TurnHint], last: StudyFact, topic: str) -> str:
    if not turns:
        return ""
    latest = turns[-1]
    question = latest.question
    if _REVIEW.search(question):
        return "review"
    if _DEEP.search(question) or (_SOLVED.search(question) and not _CONFUSED.search(question)):
        return "active"
    if latest.seq <= last.seq:
        return ""
    if not _CONFUSED.search(question):
        return "covered"
    # 追问须有同一概念或同一判断线索。不要把之前另一个主题带回来。
    if not (terms(question) & (terms(topic) | terms(_why(last)) | terms(_example(last)))):
        return "elsewhere"
    if len(turns) >= 2 and latest.answer and canonical(latest.answer) == canonical(turns[-2].answer):
        return "review"
    return ""


def assess(attempts: list[StudyFact], experiments: list[StudyFact], turns: list[TurnHint]) -> Assessment | None:
    """输入仅含同一出处同一概念，按真实提交时间升序，时间上界由读者截定。"""
    if not attempts:
        return None
    current = attempts[-1]
    scope = group(current)
    topic = excerpt(current.evidence.get("concept"), 54)
    if not scope or not topic or any(group(a) != scope for a in attempts):
        return None
    intent = _intent(turns, current, topic)
    disputed = [a for a in attempts if a.kind == "practice.disputed"]
    blocked = {(a.subject_id, a.evidence.get("questionId")) for a in disputed}
    valid = [a for a in attempts if (a.subject_id, a.evidence.get("questionId")) not in blocked]
    picks = [a for a in valid if a.kind == "practice.answered"]
    negatives: list[StudyFact] = []

    def outcome(state: str, observed: str, why: str, check: str, support: list[StudyFact],
                title: str = "", prompt: str = "") -> Assessment:
        if intent or _SENSITIVE.search(title + prompt) or len(canonical(topic)) < 2:
            title, prompt = "", ""
        token = fingerprint_of({"scope": scope, "policy": STRATEGY, "kind": state,
                                "support": [f.seq for f in support], "through": current.seq})
        return Assessment(token, scope, current.message_id, current.seq, naive_utc(current.at), topic, state,
                          observed, why, check, tuple(support), tuple(negatives), title, prompt)

    if current in disputed or intent == "review":
        if picks:
            negatives.append(picks[-1])
        return outcome("review", "题目被标记为存疑。" if current in disputed else "最近的提问涉及材料核对。",
                       "先核对原文和判断条件。这组记录暂不用于判断理解变化。",
                       "对照原回答、题干和选项，先确认它们使用的是同一前提。", [current])
    if disputed:
        negatives.append(disputed[-1])
    if current.kind != "practice.answered" or not fresh(current):
        if picks and picks[-1] != current:
            negatives.append(picks[-1])
        return outcome("assisted", _setting(current) + "。", "还缺一次无提示的新尝试。",
                       "换一个条件，先独立判断，再对照理由。", [current])
    prior = [a for a in picks[:-1] if distinct(a, current)]
    last = prior[-1] if prior else None
    clue = common_clue(last, current) if last else None
    if _correct(current) and last and clue is not None and (not fresh(last) or not _correct(last)):
        return outcome("resolved", f"上一次{_setting(last)}，这次在另一题首次独立答对。",
                       "这次出现了新的独立应用证据。换到更远的情境还需验证。",
                       "隔一段时间，换个例子再用一次。", [last, current])
    if last and fresh(last) and _correct(last) == _correct(current) and clue is not None:
        short = excerpt(topic, 18)
        left, right = _example(last), _example(current)
        if left == right or not left or not right:
            return None
        if not _correct(current):
            negatives.extend([a for a in prior[:-1] if _correct(a) and fresh(a)][-1:])
            if intent == "active":
                return outcome("unknown", "两次选择都与题解不同。", "正在比较条件，暂不推断原因。",
                               "可回看两道题各自的判断条件。", [last, current])
            link = f"两处解析都提到「{clue}」。" if clue else ""
            return outcome("contrast", "两道不同的题首次独立作答时，选择都与题解不同。",
                           link + "可能需要对照同一个条件，也可能是题意有歧义。",
                           "只改一个条件，先判断结论会不会变化。", [last, current],
                           f"「{short}」在哪一步分岔？",
                           f"关于「{topic}」，把「{left}」和「{right}」放在一起，从哪一步开始要检查同一个条件？"
                           "请只改其中一个条件，先让我判断，再解释为什么。")
        variation = current.evidence.get("mode") in ("变式", "迁移", "探索", "辨析", "复验")
        independent = len(terms(left) ^ terms(right)) >= 3
        if variation and independent:
            experiment = _after_experiment(experiments, last, current)
            negatives.extend([a for a in prior[:-1] if not _correct(a)][-1:])
            support = [last, current]
            reason = "已在两个情境中独立应用。是否能说清适用边界，还需要一个对照。"
            title = f"「{short}」换个条件还成立吗？"
            prompt = f"以「{right}」为起点，给我一个只改变「{topic}」适用条件的近似情境。先让我预测，再用反例核对。"
            if experiment:
                event, label = experiment
                support.insert(0, event)
                reason = "在相关实验之后出现了两次独立应用。还不能确定是否与实验有关。"
                if label:
                    title = f"换一组条件，{label}会怎么变？"
                    prompt = f"围绕「{topic}」，沿用「{right}」的条件，只换一个量。先让我预测{label}的变化，再说明怎么用实验核对。"
            return outcome("transfer", "两次首次独立答对，后一次换了情境。", reason,
                           "换个前提，先预测，再核对。", support, title, prompt)
    if last and _correct(last) != _correct(current):
        negatives.append(last)
    return outcome("unknown", _setting(current) + "。", "可直接比较的证据不足，暂时无法判断变化。",
                   "保留这次尝试，等一个不同的例子再比较。", [current])


def relevant_edit(item: Assessment, text: str) -> bool:
    """用户已明确补全，后续改问无关问题时，宁可放弃来源关联。"""
    if not item.prompt or not text.strip():
        return False
    if canonical(text) == canonical(item.prompt):
        return True
    if re.search(r"换个?话题|改问|先不谈|不讲这个|不要回答上面|另一个问题|new topic|instead of this",
                 text.replace(item.prompt, ""), re.I):
        return False
    shared = terms(text) & terms(item.prompt)
    subject = terms(item.topic) | terms(" ".join(_example(f) for f in item.support))
    return bool(shared & subject and len(shared) >= 2 and len(shared) * 3 >= len(terms(text)))
