"""独立作答、同题复练与跨题核验共用的事实判断。不会生成学习者标签。"""
import re
from unicodedata import normalize

from domain.operation import fingerprint_of
from domain.study import StudyFact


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


def _eligible(fact: StudyFact):
    data = fact.evidence
    options = data.get("options")
    return (fact.kind == "practice.answered" and fact.actor == "user" and data.get("questionId")
            and isinstance(data.get("prompt"), str) and isinstance(data.get("concept"), str)
            and isinstance(options, list) and all(isinstance(t, str) for t in options)
            and all(type(data.get(k)) is int and 0 <= data[k] < len(options) for k in ("choice", "correct")))


def topic_key(fact: StudyFact):
    # 不把另一条回答或只差运算符的考点当作同一条证据链。
    concept = str(fact.evidence.get("concept") or "")
    return fact.node_id, fact.message_id, fact.source_revision, "".join(normalize("NFKC", concept).split())


def changes(allowed: list[StudyFact]) -> list[tuple[str, StudyFact, StudyFact]]:
    """就已获准的记录增量归并。原始行动表就是日志，排除某条后无需维护第二套计数。"""
    previous: dict[tuple, list[StudyFact]] = {}
    seen = set()
    latest = {}
    for fact in sorted(allowed, key=lambda f: f.seq):
        e = fact.evidence
        if not _eligible(fact) or fact.seq in seen:
            continue
        seen.add(fact.seq)
        key = topic_key(fact)
        if not key[-1]:
            continue
        trail = previous.setdefault(key, [])
        success = e["choice"] == e["correct"]
        for last in reversed(trail):
            old = last.evidence
            was_right = old["choice"] == old["correct"]
            same = fact.subject_id == last.subject_id and old["questionId"] == e["questionId"]
            if same:
                if success and not was_right:
                    latest[key] = "同题纠正，仍属复练", last, fact
                break
            if not fresh(fact) or not fresh(last) or not distinct(last, fact):
                continue
            if success:
                label = "不同题独立答对" if was_right else "另题独立答对，有新的验证"
            elif was_right:
                label = "不同题的结果有变化"
            else:
                label = "不同题都出现偏差"
            latest[key] = label, last, fact
            break
        trail.append(fact)
    return sorted(latest.values(), key=lambda pair: pair[2].seq, reverse=True)
