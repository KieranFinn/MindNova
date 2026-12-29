"""与每次启动相关的值可以变化，来源和发送次数必须逐项核对。"""

from testing.oracles.compare import differences
from testing.oracles.receipt import expected, observed
from testing.oracles.world import World


def test_delivery_is_single_and_an_interrupted_question_stays_out_of_later_context():
    book = World()
    book.start("r", "n", "样本")
    book.ask("n", "r1", "q1", None, "一", "interrupted")
    assert book.messages["n"][0]["receipt"]["audit"]["status"] == "unknown"
    book.ask("n", "r2", "q2", "a2", "二", "completed")
    assert book.messages["n"][-1]["receipt"]["own_messages"] == 0
    book.ask("n", "r1", "q1", "a1", "一", "completed")
    assert book.messages["n"][0]["receipt"] is None
    assert [entry["data"]["question"] for entry in book.steps if entry["kind"] == "sent"] == ["q1", "q2"]


def test_bad_clocks_and_unexpected_sources_are_not_normalized_away():
    wanted = expected([], [], "completed", "核对提问")
    raw = dict(wanted, outputEstimate=8, scope="a" * 32, receiverKey="b" * 32,
               prepareMs=1, beforeSendMs=2, firstTokenMs=5, modelWaitMs=3, elapsedMs=9)
    del raw["timing"]
    def check(**override):
        return differences("receipt", wanted, observed({"audit": {**raw, **override}})["audit"])
    assert not check()
    assert check(modelWaitMs=5)
    assert check(elapsedMs=1)
    assert check(receiverKey="")
    assert check(promptRevision="0" * 16)
    assert check(chatCalls=2)
    assert check(items=[{"kind": "turn", "nodeId": "outside"}])
