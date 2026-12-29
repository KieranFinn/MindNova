#!/usr/bin/env python3
"""用标注过的合成区域检查“寻找联系”找得准不准，结果直接贴进 docs/archive/evaluations/relations-eval.md。

    backend/.venv/bin/python scripts/eval_relations.py [--pairs]

不联网，不调模型。--pairs 把每一对的分数也列出来，方便看错在哪。
"""

import json
import sys
from datetime import datetime
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from domain.evidence import completed_turns, fragments_of  # noqa: E402
from domain.message import Message  # noqa: E402
from domain.relation_search import Pair, RelationIndex  # noqa: E402

SAMPLES = ROOT / "backend" / "tests" / "samples" / "relations.json"
SHOWN = 3
AT = datetime(2026, 1, 1)


def messages_of(node: dict) -> list[Message]:
    texts = [text for turn in node["turns"] for text in turn]
    return [
        Message(f"{node['id']}-{seq}", node["id"], "user" if seq % 2 else "assistant", text, AT, seq=seq)
        for seq, text in enumerate(texts, start=1)
    ]


def lineage(nodes: list[dict]) -> set[tuple[str, str]]:
    """同一条路上的上下级，对话本来就连着，不推荐也不评。"""
    parent = {node["id"]: node.get("parent") for node in nodes}
    result = set()
    for node_id in parent:
        above = parent[node_id]
        while above:
            result.add(tuple(sorted((node_id, above))))
            above = parent[above]
    return result


def judged(region: dict) -> tuple[set[tuple[str, str]], set[tuple[str, str]]]:
    """（值得放在一起看的，要评的全部）。没有完整问答的节点不参加。"""
    spoken = [node["id"] for node in region["nodes"] if node["turns"]]
    every = set(combinations(sorted(spoken), 2)) - lineage(region["nodes"])
    return {tuple(sorted(item["pair"])) for item in region["useful"]}, every


def by_words(region: dict) -> RelationIndex:
    together = lineage(region["nodes"])
    fragments = {node["id"]: fragments_of(node["id"], completed_turns(messages_of(node))[0]) for node in region["nodes"]}
    return RelationIndex(fragments, apart=lambda a, b: (a, b) not in together)


def by_title(region: dict) -> RelationIndex:
    """对照：只看标题。"""
    together = lineage(region["nodes"])
    titled = {
        node["id"]: fragments_of(node["id"], completed_turns([
            Message(node["id"], node["id"], "user", f"{node['title']}。{node['title']}", AT, seq=1),
            Message(f"{node['id']}-a", node["id"], "assistant", "。", AT, seq=2),
        ])[0]) for node in region["nodes"] if node["turns"]
    }
    return RelationIndex(titled, apart=lambda a, b: (a, b) not in together)


def grounded(region: dict, pair: Pair) -> bool:
    """给出的两句原话，是不是标注的人说的那两句。蒙对了节点、理由却不相干的不算。"""
    texts = {message.id: message.content for node in region["nodes"] for message in messages_of(node)}
    label = next(item for item in region["useful"] if tuple(sorted(item["pair"])) == (pair.left_id, pair.right_id))
    quotes = dict(zip(label["pair"], (label["from"], label["to"])))
    said = lambda piece: texts[piece.message_id][piece.start:piece.end]  # noqa: E731
    if pair.matches[0].left.message_id not in texts:
        return False
    return any(quotes[match.left.node_id] in said(match.left) and quotes[match.right.node_id] in said(match.right) for match in pair.matches)


def measure(region: dict, index: RelationIndex) -> dict[str, tuple[int, int]]:
    useful, every = judged(region)
    hits = [pair for pair in index.related() if (pair.left_id, pair.right_id) in useful]
    pool = {(pair.left_id, pair.right_id) for pair in index.related()}
    spoken = sorted({node_id for key in every for node_id in key})
    shown = {
        node_id: [(pair.left_id, pair.right_id) for pair in index.related(node_id)][:SHOWN] for node_id in spoken
    }
    wanted = {node_id for key in useful for node_id in key}
    lonely = [node_id for node_id in spoken if node_id not in wanted]
    return {
        "候选召回": (len(pool & useful), len(useful)),
        "前三条有效率": (sum(key in useful for keys in shown.values() for key in keys), sum(map(len, shown.values()))),
        "理由对得上": (sum(grounded(region, pair) for pair in hits), len(hits)),
        "有用节点覆盖率": (sum(any(key in useful for key in shown[node_id]) for node_id in wanted), len(wanted)),
        "无关节点误推率": (sum(bool(shown[node_id]) for node_id in lonely), len(lonely)),
    }


def short_cases(rows: list[list[str]]) -> list[str]:
    nodes = [
        {"id": f"{number:02}{side}", "turns": [[row[side == "b"], "。"]]} for number, row in enumerate(rows, start=1) for side in "ab"
    ]
    fragments = {
        node["id"]: fragments_of(node["id"], completed_turns([
            Message(node["id"], node["id"], "user", node["turns"][0][0], AT, seq=1), Message(node["id"] + "-a", node["id"], "assistant", "。", AT, seq=2),
        ])[0]) for node in nodes
    }
    found = {(pair.left_id, pair.right_id) for pair in RelationIndex(fragments).related()}
    lines = ["| 左 | 右 | 人工判断 | 找到了吗 |", "|---|---|---|---|"]
    for number, (left, right, kind) in enumerate(rows, start=1):
        hit = (f"{number:02}a", f"{number:02}b") in found
        lines.append(f"| {left} | {right} | {kind} | {'找到' if hit else '没找到'}{'' if hit == (kind != 'none') else ' ✗'} |")
    return lines


def cell(part: int, whole: int) -> str:
    return f"{part}/{whole}（{part / whole:.0%}）" if whole else "无可评样本"


def table(regions: list[dict], methods: dict) -> list[str]:
    names = ["候选召回", "前三条有效率", "理由对得上", "有用节点覆盖率", "无关节点误推率"]
    lines = ["| 方法 | 区域 | " + " | ".join(names) + " |", "|---|---|" + "---|" * len(names)]
    for method, build in methods.items():
        results = [(region["id"], measure(region, build(region))) for region in regions]
        if len(results) > 1:
            results.append(("合计", {name: tuple(map(sum, zip(*(item[name] for _, item in results)))) for name in names}))
        for region_id, item in results:
            lines.append(f"| {method} | {region_id} | " + " | ".join(cell(*item[name]) for name in names) + " |")
    return lines


def main() -> None:
    data = json.loads(SAMPLES.read_text(encoding="utf-8"))
    tuning = [region for region in data["regions"] if region["用途"] == "调参"]
    holdout = [region for region in data["regions"] if region["用途"] == "验收"]
    for region in data["regions"]:
        useful, every = judged(region)
        print(f"- {region['id']}（{region['用途']}）：{region['形态']}。{len(region['nodes'])} 个节点，评了 {len(every)} 对，{len(useful)} 对值得看")
    methods = {"E0 只比标题": by_title, "E1 比原话": by_words}
    print("\n### 调参用的区域\n\n" + "\n".join(table(tuning, methods)))
    print("\n### 没参与调参的区域\n\n" + "\n".join(table(holdout, methods)))
    print("\n### 文档 5.2 的短例（放在同一个区域里，互为背景）\n\n" + "\n".join(short_cases(data["short"])))
    if "--pairs" in sys.argv:
        for region in data["regions"]:
            useful, every = judged(region)
            found: dict[tuple[str, str], Pair] = {(pair.left_id, pair.right_id): pair for pair in by_words(region).related()}
            print(f"\n### {region['id']}\n")
            for key in sorted(every, key=lambda key: -(found[key].score if key in found else 0)):
                score = found[key].score if key in found else 0
                if score or key in useful:
                    print("·" if key in found and key in useful and not grounded(region, found[key]) else " ", f"{'✓' if key in useful else ' '} {score:.3f} {' '.join(key)}")


if __name__ == "__main__":
    main()
