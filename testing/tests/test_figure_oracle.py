"""校验器要能发现正文缺失、误传脚本和吞掉用户代码三种不同的回归。"""

from testing.oracles.context import check, expected_text
from testing.oracles.world import World

BLOCK = '```mindnova\n{"kind":"custom","js":"DENY_PRIVATE"}\n```'
SOURCE = "开头 ALLOW_START\n\n" + BLOCK + "\n\n结尾 ALLOW_END"
CLEAN = "开头 ALLOW_START\n\n〔交互图示〕\n\n结尾 ALLOW_END"


def test_only_the_assistants_own_example_is_removed():
    assert expected_text("user", SOURCE) == SOURCE
    assert expected_text("assistant", SOURCE) == CLEAN
    assert expected_text("assistant", SOURCE + "\n" + BLOCK) == CLEAN + "\n〔交互图示〕"
    assert expected_text("assistant", "普通例子\n```json\n{}\n```") == "普通例子\n```json\n{}\n```"


def test_exact_prose_is_required_and_unrequested_data_is_forbidden():
    world = World()
    world.start("area", "root", "测试")
    world.messages["root"] = [
        dict(role=role, id=name, seq=n, request="first" if n < 3 else "second", status="completed")
        for n, (role, name) in enumerate([("user", "q"), ("assistant", "a"), ("user", "next")], 1)
    ]
    texts = dict(q="演示图示", a=SOURCE, next="继续聊天")

    def audit(response):
        spoken = [dict(role=role, content=text) for role, text in
                  [("user", texts["q"]), ("assistant", response), ("user", texts["next"])]]
        return check(world, dict(messages=spoken), "root", "next", texts, [], True)

    assert not audit(CLEAN)
    assert len(audit(SOURCE)) == 2
    assert audit(CLEAN.replace("开头", ""))
    assert audit(CLEAN.replace("结尾 ALLOW_END", ""))
    assert audit(CLEAN.replace("〔交互图示〕", ""))
