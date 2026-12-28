"""向上概括只用本次选出的起点，不写数据或调用真实服务。"""

import json
import uuid

import pytest

from app.deps import get_analysis_service
from domain.abstraction import Suggestion, clean_abstraction
from domain.datetime_utils import utc_now
from domain.message import Message
from domain.model_profiles import ModelProfiles
from domain.model_settings import ModelSettings
from domain.node import Node
from infra.llm_client import FakeLLMClient
from services.errors import AnalysisValidationError, ConflictError, InvalidReferenceError
from tests.bigbang_helpers import ReportModel, recorded_pair
from tests.conftest import history_for


async def analysis_with(db, model):
    # 绕过 FastAPI 时显式传入所有依赖，保持这一批测试共用同一个离线客户端。
    profiles = ModelProfiles.single(ModelSettings("fake", "offline", ""))
    return await get_analysis_service(db=db, llm_client=model, profiles=profiles, history=history_for(db))


class Model:
    def __init__(self, answer):
        self.answer = answer
        self.calls = []

    async def chat_stream(self, messages, json_output=False):
        assert json_output
        self.calls.append(messages)
        yield json.dumps(self.answer, ensure_ascii=False)


async def exchange(repo, node, question, answer, status="completed"):
    await repo.save(Message(str(uuid.uuid4()), node.id, "user", question, utc_now()))
    await repo.save(Message(str(uuid.uuid4()), node.id, "assistant", answer, utc_now(), status=status))


async def test_uses_only_complete_root_examples_and_one_model_call(db, message_repo):
    left = Node.create_root("left", "region", "梯度下降")
    right = Node.create_root("right", "region", "牛顿法")
    child = Node("child", "region", left.id, "分支", 1, utc_now())
    other = Node.create_root("other", "other-region", "另一个区域")
    await exchange(message_repo, child, "PRIVATE_CHILD", "PRIVATE_CHILD")
    await exchange(message_repo, other, "PRIVATE_REGION", "PRIVATE_REGION")
    await exchange(message_repo, left, "PRIVATE_QUESTION", "PRIVATE_ANSWER", "interrupted")
    await exchange(message_repo, left, "第一问", "第一答")
    await exchange(message_repo, left, "中间问题", "中间答复")
    await exchange(message_repo, left, "最后一问", "最后一答")
    await exchange(message_repo, right, "另一个起点的问题", "另一个起点的答案")
    model = Model({"parent": " 优化方法 ", "reason": "都用来求极值。", "siblings": [{"title": "多余的建议", "question": "多余的问题？"}]})
    service = await analysis_with(db, model)
    result = await service.abstract_roots([left, right])
    assert result.parent == "优化方法" and result.siblings == []
    assert len(model.calls) == 1
    user = model.calls[0][-1]["content"]
    assert all(s in user for s in [
        left.title, right.title, "第一问", "第一答", "最后一问", "最后一答", "另一个起点的问题", "另一个起点的答案",
    ])
    assert "PRIVATE" not in user and "中间" not in user


async def test_long_histories_leave_room_for_every_root(db, message_repo):
    roots = [Node.create_root(str(i), "region", f"主题{i}号") for i in range(15)]
    for node in roots:
        await exchange(message_repo, node, f"问{node.id}号" + "长" * 5000, f"答{node.id}号" + "长" * 5000)
    model = Model({"parent": None, "reason": "各自探索的问题没有共同机制。", "siblings": []})
    service = await analysis_with(db, model)
    result = await service.abstract_roots(roots)
    assert result.parent is None and result.siblings == [] and "没有共同机制" in result.reason
    user = model.calls[0][-1]["content"]
    assert len(user) <= 6000
    for node in roots:
        assert node.title in user and f"问{node.id}号" in user and f"答{node.id}号" in user


async def test_too_many_titles_never_causes_a_partial_model_call(db):
    model = Model({})
    service = await analysis_with(db, model)
    roots = [Node.create_root(str(i), "region", "旧" * 100) for i in range(61)]
    with pytest.raises(ConflictError, match="起点太多"):
        await service.abstract_roots(roots)
    assert model.calls == []


async def test_single_root_suggestions_are_distinct_and_keep_their_own_question(db):
    names = ["优化方法", " 梯度下降 ", "牛顿法", "牛顿法", "坐标下降法"]
    model = Model({
        "parent": "优化方法", "reason": "用于迭代求解。",
        "siblings": [{"title": name, "question": f" 第{index}个\n问题？ "} for index, name in enumerate(names)],
    })
    service = await analysis_with(db, model)
    result = await service.abstract_roots([Node.create_root("n", "r", "梯度下降")])
    assert result.siblings == [Suggestion("牛顿法", "第2个 问题？"), Suggestion("坐标下降法", "第4个 问题？")]
    assert len(model.calls) == 1


@pytest.mark.parametrize("unusable", [
    "只有标题", {"title": "只有标题"}, *({"title": "问题不能用", "question": value} for value in ("", " \n ", None, 3, "长" * 101, "有\x00控制符")),
])
async def test_a_direction_without_a_usable_question_is_left_out_not_filled_in(db, unusable):
    model = Model({
        "parent": "优化方法", "reason": "用于迭代求解。",
        "siblings": [unusable, {"title": "牛顿法", "question": "离最低点远的时候会发散吗？"}],
    })
    service = await analysis_with(db, model)
    result = await service.abstract_roots([Node.create_root("n", "r", "梯度下降")])
    assert result.parent == "优化方法" and result.siblings == [Suggestion("牛顿法", "离最低点远的时候会发散吗？")]
    assert len(model.calls) == 1


async def test_the_prompt_asks_for_a_question_that_stands_on_its_own(db):
    model = Model({"parent": None, "reason": "材料太少。", "siblings": []})
    await (await analysis_with(db, model)).abstract_roots([Node.create_root("n", "r", "梯度下降")])
    system = model.calls[0][0]["content"]
    example = json.loads(next(line for line in system.splitlines() if line.startswith("例如 ")).removeprefix("例如 "))
    kept = clean_abstraction(example, [Node.create_root("n", "r", "梯度下降")])
    # 提示词里的例子自己也要过得了检查，否则等于教模型写错
    assert [(item.title, item.question) for item in kept.siblings] == [(item["title"], item["question"]) for item in example["siblings"]]


@pytest.mark.parametrize("malformed", [
    {}, {"parent": None, "reason": " ", "siblings": []},
    {"parent": None, "siblings": [{"title": "这个建议没有上层主题", "question": "问？"}]},
    {"parent": 1}, {"parent": " ＳＶＭ "}, {"parent": "大" * 21}, {"parent": ""},
    {"siblings": "其他"}, {"siblings": [False]}, {"siblings": [{"title": "长" * 21, "question": "问？"}]}, {"siblings": [{"question": "问？"}]},
    {"reason": 1}, {"reason": "长" * 201},
])
async def test_invalid_model_output_is_rejected(db, malformed):
    data = {"parent": "分类算法", "reason": "可以用于分类。", "siblings": []}
    model = Model({**data, **malformed} if malformed else {})
    service = await analysis_with(db, model)
    with pytest.raises(AnalysisValidationError):
        await service.abstract_roots([Node.create_root("n", "r", "SVM")])
    assert len(model.calls) == 1


async def test_invalid_root_sets_never_reach_model(db):
    model = Model({})
    service = await analysis_with(db, model)
    node = Node.create_root("n", "r", "起点")
    child = Node("x", "r", node.id, "子节点", 1, utc_now())
    other = Node.create_root("o", "another", "其它区域")
    for roots in ([], [node, other], [node, child], [node, node], [node.suggest_child("p", "待探索", "问？")]):
        with pytest.raises(InvalidReferenceError):
            await service.abstract_roots(roots)
    assert model.calls == []


async def test_offline_single_multiple_and_unrelated_roots(db):
    service = await analysis_with(db, FakeLLMClient(chunk_delay=0))
    left = Node.create_root("left", "region", "梯度下降")
    right = Node.create_root("right", "region", "牛顿法")
    single = await service.abstract_roots([left])
    assert single.parent == "优化方法" and "离线演示" in single.reason
    assert [item.title for item in single.siblings] == ["牛顿法", "坐标下降法"]
    assert len({item.question for item in single.siblings}) == 2
    multiple = await service.abstract_roots([left, right])
    assert multiple.parent == "优化方法" and multiple.siblings == []
    unrelated = await service.abstract_roots([left, right.rename("[无关联]")])
    assert unrelated.parent is None and unrelated.reason and unrelated.siblings == []


async def test_bigbang_ignores_virtual_placeholders(db, node_repo, message_repo, region_service):
    region = await region_service.create_region("主题")
    root = await node_repo.get_by_id(region.root_node_id)
    placeholder = root.suggest_child("p", "仅供参考的主题", "问？")
    await node_repo.save(placeholder)
    await recorded_pair(message_repo, root.region_id, root.id)
    model = ReportModel()
    service = await analysis_with(db, model)
    opportunity = (await service.bigbang.inspect(root.region_id))["opportunity"]
    report = await service.generate_bigbang(root.region_id, token=opportunity["token"])
    assert len(model.seen) == 1 and placeholder.title not in model.seen[0]
    assert report.content["stats"]["nodes"] == 1
    assert report.content["stats"]["max_depth"] == 0
