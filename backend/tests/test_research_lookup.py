"""本机研究选材的合成样例。检索不得读取授权外的摘要或原文。"""
import json

from domain.mtl_select import resolve


def note(key, title, summary, neighbors=(), *, user=False, topic='field'):
    return {
        'id': key, 'title': title, 'summary': summary, 'kind': 'direction' if user else 'observation',
        'topic': topic, 'links': [{'to': other, 'rel': 'responds'} for other in neighbors],
        'source': {'role': 'user' if user else 'assistant', 'turn': int(key[1:]),
                   'turnStartedAt': '2026-01-01T00:00:00Z', 'excerpt': '不可在摘要中搜到的水银标记'},
    }


def sample():
    return {'format': 'mindnova-mtl', 'version': '0.1', 'visibility': 'private',
            'batches': [{'changes': [
                note('n1', '花圃的沟槽', '安排右侧沟槽，先处理积水。', user=True),
                note('n2', '排水的位置', '在花圃南面排水。', ['n1']),
                note('n3', '排水完成', '沟槽未见积水。', ['n2', 'n1']),
                note('n4', '复测排水', '次日土壤温度降低。', ['n1', 'n3']),
                note('n5', '周末小结', '本周记录包含花圃排水、换土和调整室温。', topic='summary'),
            ]}]}


def ids(intent, **options):
    result = resolve(sample(), dict(intent=intent, **options))
    assert '水银' not in json.dumps(result, ensure_ascii=False)
    return [row['id'] for row in result['items']]


def test_complementary_evidence_and_time_limit():
    assert {'n1', 'n2'} <= set(ids('花圃排水'))
    assert ids('右边沟槽', limit=1) == ['n1']
    assert ids('花圃排水', topic='summary') == ['n5']
    assert not ids('花圃排水', topic='summary', throughTurn=4)
    assert ids('花圃排水', omitSources=['n1']) == ['n5']
    # 第二条同时提到两个词，第一条提供背景。后面的小结尚未出现。
    assert ids('花圃排水', throughTurn=2) == ['n2', 'n1']


def test_shared_suffix_and_private_excerpt_alone_are_not_evidence():
    assert ids('温度') and ids('温度的记录')
    assert not ids('光谱辐射温度')
    assert not ids('金属疲劳的记录')
    assert not ids('水银标记')
    assert not ids('为什么出现了水银标记')
