#!/usr/bin/env python3
"""冻结样本上离线比较 E0/E1/E2/E2b，按相同批次回放 E3。脚本本身不会连接模型。

backend/.venv/bin/python scripts/eval_matching.py --requests requests.json --report metrics.json
backend/.venv/bin/python scripts/eval_matching.py --answers answers.json --report results.json

默认用确定性的字对频次向量联调，不代表语义模型实测。可用 --texts 导出合成文本，
把独立生成的 {"model": "...", "vectors": {"原文": [分量...]}} 传给 --vectors。
E3 每区只导出一次最多八对，回答文件格式为 [{"id":"导出的批次编号","answer":{"pairs":[...]}}]。
"""

import argparse
import hashlib
import json
import platform
import re
import sys
import threading
import time
from collections import Counter
from itertools import combinations
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from eval_relations import AT, SAMPLES, by_title, by_words, cell, lineage, messages_of  # noqa: E402
from domain.evidence import Evidence, TERMS_VERSION, content_revision, flatten  # noqa: E402
from domain.match_features import Measures, vector_texts  # noqa: E402
from domain.match_ranking import candidates, reciprocal_rank  # noqa: E402
from domain.matching import PairKey, VERSION, compare_vectors, unit_vector  # noqa: E402
from domain.model_json import read_object  # noqa: E402
from domain.node import Node  # noqa: E402
from domain.relation_judge import MAX_PAIRS, SYSTEM, Selection, findings, materials as batch  # noqa: E402
from domain.semantic import SYMMETRIC  # noqa: E402
from services.discovery_service import Corpus, _explain, materials  # noqa: E402
from services.relation_service import Proposal, _proposal  # noqa: E402

BASELINE = "本机字对频次对照（非语义模型）"


def _load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _write(path: Path | None, payload: object) -> None:
    if path:
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _snapshot(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:20]


def corpus(region: dict) -> Corpus:
    nodes = {
        row["id"]: Node(row["id"], region["id"], None, row["title"], 0, AT)
        for row in region["nodes"]
    }
    messages = [msg for row in region["nodes"] for msg in messages_of(row)]
    return materials(nodes, messages, set(nodes), threading.Event())


def texts(data: Corpus) -> list[str]:
    sentences = [data.messages[p.message_id].content[p.start:p.end] for pieces in data.fragments.values() for p in pieces]
    return sorted(set(sentences + vector_texts(data.features)))


def lexical_vectors(content: list[str]) -> dict:
    """零调参对照。只用眼前这些句子中的二元组，不能读取区域、标签或样例答案。"""
    def counts(text: str):
        cleaned = re.sub(r"[^\w]+", "", flatten(text)[0])
        return Counter(cleaned[i:i + 2] for i in range(len(cleaned) - 1)) or Counter([cleaned])

    terms = {item: counts(item) for item in content}
    vocab = sorted({key for row in terms.values() for key in row})
    return {item: unit_vector([row[key] for key in vocab]) for item, row in terms.items()}


def nearest(data: Corpus, vectors: dict, every: set[PairKey]) -> dict[PairKey, Proposal]:
    def evidence(piece):
        msg = data.messages[piece.message_id]
        return Evidence(piece.node_id, msg.id, msg.seq, msg.role, piece.start, piece.end,
                        content_revision(msg.content), msg.content[piece.start:piece.end])

    rows = {k: [(p.turn_id, vectors[evidence(p).quote]) for p in pieces] for k, pieces in data.fragments.items()}
    result = {}
    for a, b in sorted(every):
        comparison = compare_vectors(rows[a], rows[b], independent=True)
        if comparison.score:
            result[a, b] = Proposal(
                f"{a}:{b}", a, b, comparison.score, [], "",
                [evidence(data.fragments[a][i]) for i, _ in comparison.matches],
                [evidence(data.fragments[b][j]) for _, j in comparison.matches],
            )
    return result


def rank(region: dict, data: Corpus, vectors: dict, every: set[PairKey]) -> dict:
    local = by_words(region)
    terms = {(p.left_id, p.right_id): p for p in local.related()}
    text_scores = {k: p.score for k, p in terms.items()}
    primary = {k: _proposal(local, p, data.messages) for k, p in terms.items()}
    measured = Measures(data.features, vectors)
    pool = candidates(measured.all_pairs(apart=lambda a, b: (a, b) in every), text_scores, "general")
    advanced = {item.pair: _explain(item, measured, terms.get(item.pair), local, None, "general", data.messages)
                for item in pool}
    assert all(advanced.values())
    near = nearest(data, vectors, every)
    merged = reciprocal_rank(text_scores, {k: p.rank_score for k, p in near.items()})
    return {
        "E0": {(p.left_id, p.right_id): (p.score, None) for p in by_title(region).related()
               if (p.left_id, p.right_id) in every},
        "E1": {k: (text_scores[k], p) for k, p in primary.items()},
        "E2": {k: (merged[k], primary.get(k) or near[k]) for k in sorted(merged, key=lambda k: (-merged[k], k))},
        "E2b": {k: (p.rank_score, p) for k, p in advanced.items()},
    }


def valid(data: Corpus, pair: PairKey, left: list[Evidence], right: list[Evidence]) -> bool:
    def located(node, item):
        message = data.messages.get(item.message_id)
        return (message and node == item.node_id == message.node_id and message.status == "completed"
                and 0 <= item.start < item.end <= len(message.content) and message.content[item.start:item.end] in item.quote
                and item.quote in message.content and item.revision == content_revision(message.content))

    return bool(left and right and all(located(key, item) for key, side in zip(pair, (left, right)) for item in side))


def supported(label: dict, left: list[Evidence], right: list[Evidence]) -> bool:
    """只核对人工标注的两处原句。是否真的支持一条新解释仍应人工复核。"""
    marked = dict(zip(label["pair"], (label["from"], label["to"])))
    return all(any(item.node_id in marked and marked[item.node_id] in item.quote for item in side) for side in (left, right))


def evaluate(data: Corpus, ranked: dict, labels: dict, every: set, unknown: set) -> dict:
    useful, pool = set(labels), set(ranked)
    assert useful <= every and not useful & unknown and pool <= every
    nodes = sorted({node for pair in every for node in pair})
    top = {node: [key for key in ranked if node in key][:3] for node in nodes}
    shown = [key for keys in top.values() for key in keys]
    adjudicated = [key for key in shown if key not in unknown]
    wanted = {node for key in useful for node in key}
    lonely = set(nodes) - wanted - {node for key in unknown for node in key}
    proofs = {key: result[1] for key, result in ranked.items() if result[1]}
    traced = sum(valid(data, key, p.from_evidence, p.to_evidence) for key, p in proofs.items())
    assert traced == len(proofs)
    matches = [k for k, p in proofs.items() if k in labels and supported(labels[k], p.from_evidence, p.to_evidence)]
    tags = {tag for item in labels.values() for tag in item["cases"]}
    tagged = {tag: {k for k, item in labels.items() if tag in item["cases"]} for tag in sorted(tags)}
    return {
        "召回": [len(pool & useful), len(useful)],
        "前三有效": [sum(key in useful for key in adjudicated), len(adjudicated)],
        "节点覆盖": [sum(bool(set(top[k]) & useful) for k in wanted), len(wanted)],
        "孤立误推": [sum(bool(top[k]) for k in lonely), len(lonely)],
        "双侧可定位": [traced, len(proofs)],
        "与标注引文一致": [len(matches), len(proofs)],
        "未裁决展示数": len(shown) - len(adjudicated),
        "平均展示": round(len(shown) / len(nodes), 3) if nodes else None,
        "难例召回": {k: [len(keys & pool), len(keys)] for k, keys in tagged.items()},
        "漏检": sorted(useful - pool),
        "误推": sorted(pool - useful - unknown),
        "排序": [{"pair": key, "score": round(value, 8)} for key, (value, _) in ranked.items()],
    }


def _batch(region_id: str, ranked: dict):
    pairs = [Selection(item.id, item.from_evidence, item.to_evidence)
             for _, item in list(ranked.values())[:MAX_PAIRS]]
    messages = [{"role": "system", "content": SYSTEM}, {"role": "user", "content": batch(pairs)}]
    return pairs, {"id": _snapshot([region_id, messages]), "region": region_id, "messages": messages}


def review(data: Corpus, pairs: list[Selection], labels: dict, replay: dict) -> dict:
    answer = replay.get("answer")
    if isinstance(answer, str):
        answer = read_object(answer)
    rows = findings(pairs, answer if isinstance(answer, dict) else {})
    judged = sum(row.judged for row in rows)
    typed = [label for row in rows for label in row.labels]
    known = correct = quotes = matched_quotes = 0
    details = []
    for label in typed:
        idea = label.idea
        direction = idea.from_id, idea.to_id
        assert valid(data, direction, label.left, label.right)
        marking = labels.get(tuple(sorted(direction)))
        agreed = False
        if marking:
            known += 1
            agreed = idea.kind == marking["kind"] and (idea.kind in SYMMETRIC or direction == tuple(marking["pair"]))
            correct += agreed
            aligned = supported(marking, label.left, label.right)
            quotes += aligned
            matched_quotes += agreed and aligned
        details.append({"direction": direction, "kind": idea.kind, "matched": agreed, "reason": idea.reason})
    return {
        "候选判断": [judged, len(pairs)],
        "弃权": sum(row.judged and not row.labels for row in rows),
        "未核对通过": len(pairs) - judged,
        "类型方向": [correct, known],
        "非正例上的建议": len(typed) - known,
        "双侧可定位": [len(typed), len(typed)],
        "与标注引文一致": [quotes, len(typed)],
        "类型与两侧引文同时一致": [matched_quotes, len(typed)],
        "逐对核对": [{"pair": row.id, "decision": "typed" if row.labels else "abstain" if row.judged else "invalid"}
                  for row in rows],
        "实际建议": details,
        "调用": {k: replay.get(k) for k in ("model", "inputTokens", "outputTokens", "elapsedMs")},
    }


def controls():
    """手动指定的困难对照，不参与召回排序。前九对取自冻结样本，另补七对。"""
    rows = _load(SAMPLES)["short"] + [
        ["本模型的隐藏层含激活函数", "该层用 ReLU 将负值置零", "component"],
        ["在此二次函数的迭代实验中，非零误差每次乘上小于负一的更新因子",
         "在同一实验中，误差于是逐步反向放大", "causal"],
        ["梯度下降沿负梯度更新参数", "训练这张神经网络时我们用梯度下降更新权重", "application"],
        ["五月商场的冰淇淋销量增长", "同月游泳馆的入场人数也增长，两项统计均未研究因果", "none"],
        ["电脑的内存条需要兼容主板", "比赛前需要训练短期记忆的容量", "none"],
        ["镜头的大光圈能让背景显得虚", "用较小的光圈数值更容易得到浅景深", "similar"],
        ["演出时舞台的灯光一度熄灭", "同一时间隔壁礼堂有人鼓掌，未调查熄灯的原因", "none"],
    ]
    for offset in range(0, len(rows), MAX_PAIRS):
        group = f"短例{1 + offset // MAX_PAIRS}"
        region = {"id": group, "nodes": []}
        labels, ranked = {}, {}
        for i, (left, right, kind) in enumerate(rows[offset:offset + MAX_PAIRS], start=offset + 1):
            a, b = f"x{i:02}a", f"x{i:02}b"
            evidence = []
            for key, quote in ((a, left), (b, right)):
                region["nodes"].append({"id": key, "title": key, "turns": [[quote, "。"]]})
                evidence.append([Evidence(key, f"{key}-1", 1, "user", 0, len(quote), content_revision(quote), quote)])
            if kind != "none":
                labels[a, b] = {"pair": [a, b], "from": left, "to": right, "kind": kind}
            ranked[a, b] = (0., Proposal(f"{a}:{b}", a, b, 0., [], "", *evidence))
        yield group, corpus(region), labels, ranked


def run(regions: list[dict], supplied: dict | None = None, replays: list[dict] | None = None):
    requests, reports, all_text = [], [], set()
    answers = {entry["id"]: entry for entry in replays or []}
    if len(answers) != len(replays or []):
        raise ValueError("同一批次有多份回答，请分别评测")
    for region in regions:
        started = time.perf_counter()
        data = corpus(region)
        messages = texts(data)
        all_text.update(messages)
        if supplied is None:
            vectors = lexical_vectors(messages)
        else:
            vectors = {text: unit_vector(supplied["vectors"][text]) for text in messages}
            if len({len(v) for v in vectors.values()}) != 1:
                raise ValueError("禁止混用不同维度的向量")
        eligible = sorted(k for k, pieces in data.fragments.items() if pieces)
        every = set(combinations(eligible, 2)) - lineage(region["nodes"])
        labels = {tuple(sorted(row["pair"])): row for row in region["useful"]}
        unknown = {tuple(sorted(row)) for row in region.get("unknown", [])} & every
        ranking = rank(region, data, vectors, every)
        metrics = {name: evaluate(data, ranking[name], labels, every, unknown) for name in ranking}
        pairs, pending = _batch(region["id"], ranking["E2b"])
        if pairs:
            requests.append(pending)
        if answer := answers.pop(pending["id"], None):
            metrics["E3"] = review(data, pairs, labels, answer)
        reports.append({
            "id": region["id"], "purpose": region["用途"], "snapshot": _snapshot(region), "eligible": len(eligible),
            "pairs": len(every), "unknown": len(unknown), "unlabeled": 0, "fragments": sum(map(len, data.fragments.values())),
            "vectors": len(vectors), "dimensions": len(next(iter(vectors.values()), ())),
            "elapsedMs": round((time.perf_counter() - started) * 1000, 1), "metrics": metrics,
            "batchId": pending["id"], "selected": [pair.id for pair in pairs],
        })
    control_results = []
    for group, data, labels, ranked in controls():
        pairs, pending = _batch(group, ranked)
        requests.append(pending)
        if answer := answers.pop(pending["id"], None):
            control_results.append({"id": group, "batchId": pending["id"], "marks": list(labels.values()),
                                    "metrics": review(data, pairs, labels, answer)})
    if answers:
        raise ValueError("回答与冻结批次不一致，请检查向量、提示词和样本版本")
    report = {
        "algorithm": [TERMS_VERSION, VERSION], "embedding": supplied["model"] if supplied else BASELINE,
        "machine": f"{platform.system()} {platform.machine()} Python {platform.python_version()}",
        "liveCalls": 0, "replays": len(replays or []), "results": reports, "controls": control_results,
    }
    return report, requests, sorted(all_text)


def main():
    parser = argparse.ArgumentParser(description="只在合成样本上运行，绝不联网")
    for name in ("requests", "answers", "texts", "vectors", "report"):
        parser.add_argument("--" + name, type=Path)
    options = parser.parse_args()
    read = lambda path: _load(path) if path else None
    report, requests, content = run(_load(SAMPLES)["regions"], read(options.vectors), read(options.answers))
    _write(options.requests, requests)
    _write(options.texts, content)
    _write(options.report, report)
    print(report["embedding"], report["machine"], "本轮外发 0 次，独立回答回放", report["replays"], "批")
    print("区域 方法 召回 前三有效 节点覆盖 孤立误推 双侧可定位 标注引文一致 平均展示")
    for region in report["results"]:
        print(f"{region['id']}（{region['purpose']}） {region['eligible']} 节点，{region['pairs']} 对，"
              f"{region['fragments']} 片段，未裁决 {region['unknown']}，未标注 {region['unlabeled']}，{region['elapsedMs']} ms")
        for name, row in region["metrics"].items():
            if name == "E3":
                print(f"  E3 判断 {cell(*row['候选判断'])}，弃权 {row['弃权']}，无效 {row['未核对通过']}，"
                      f"类型方向 {cell(*row['类型方向'])}，定位 {cell(*row['双侧可定位'])}，原句重合 {cell(*row['与标注引文一致'])}")
            else:
                columns = ("召回", "前三有效", "节点覆盖", "孤立误推", "双侧可定位", "与标注引文一致")
                print(" ", name, *(cell(*row[k]) for k in columns), row["平均展示"])
    for name in ("E0", "E1", "E2", "E2b"):
        grouped = [row["metrics"][name] for row in report["results"]]
        total = lambda field: [sum(row[field][i] for row in grouped) for i in (0, 1)]
        print(name, "全部区域", *(cell(*total(key)) for key in ("召回", "前三有效", "节点覆盖", "孤立误推", "双侧可定位")))
        tags = sorted({tag for group in grouped for tag in group["难例召回"]})
        for tag in tags:
            both = [sum(row["难例召回"].get(tag, (0, 0))[i] for row in grouped) for i in (0, 1)]
            print(" ", tag, cell(*both))
    checks = [item["metrics"]["E3"] for item in report["results"] if "E3" in item["metrics"]]
    for title, group in (("E3 固定候选", checks), ("E3 指定短例", [row["metrics"] for row in report["controls"]])):
        if not group:
            continue
        print(title, "弃权", sum(row["弃权"] for row in group), "未通过核对", sum(row["未核对通过"] for row in group))
        for column in ("候选判断", "类型方向", "双侧可定位", "与标注引文一致", "类型与两侧引文同时一致"):
            print(" ", column, cell(*[sum(row[column][i] for row in group) for i in (0, 1)]))
    for group in report["controls"]:
        row = group["metrics"]
        print(f"{group['id']} 判断 {cell(*row['候选判断'])}，弃权 {row['弃权']}，类型方向 {cell(*row['类型方向'])}，"
              f"非正例上的建议 {row['非正例上的建议']} 条")
    print("原句重合须另作语义复核。未导入实测向量时，结果仅用于检查检索和评测流程。")


if __name__ == "__main__":
    main()
