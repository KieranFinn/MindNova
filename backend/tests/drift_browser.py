"""只给浏览器隔离库注入可重复的模型分类，后续查询、拆分和撤回使用真实服务。"""
import asyncio
import os
from pathlib import Path
import sys


async def seed(node_id, answer_id, case):
    directory = Path(os.environ["MINDNOVA_RECORD_DIR"]).resolve()
    db_path = directory / "e2e.db"
    if not db_path.is_file() or db_path.is_symlink() or not os.environ.get("E2E_ENGINE_PORT"):
        raise ValueError("需要独立浏览器测试库")
    os.environ.update(ENV_FILE="", LLM_PROVIDER="fake", DATABASE_URL="sqlite+aiosqlite:///" + str(db_path))
    from domain.context_policy import pairs
    from domain.node_basis import Snapshot, recipient
    from infra.db import AsyncSessionLocal, engine
    from infra.repositories import MessageRepository, NodeRepository
    from infra.repositories.node_basis import BasisRepository
    async with AsyncSessionLocal() as db:
        node = await NodeRepository(db).get_by_id(node_id, for_update=True)
        turns = pairs([(node, await MessageRepository(db).get_by_node(node_id))])
        if node.title != "本机控制" or turns[-1].key != answer_id or len(turns) != int(case):
            raise ValueError("测试轮次不符")
        store = BasisRepository(db)
        prior, _ = await store.read(node.id)
        target = turns[-1]
        q = target.question.content
        label = ["主线", "偏移", "同向偏移"][len(turns)-1]
        state = Snapshot(node, target, recipient("0"*31+"1","",0), (), prior).advance(
            {"topic":q,"match":0,"cue":q[:4],"drift":label,"direction":"机械传动"})
        if not await store.advance(node.id, state):
            raise ValueError("测试上下文已过期")
        await db.commit()
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(seed(*sys.argv[1:]))
