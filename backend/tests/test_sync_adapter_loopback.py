"""每一步启动独立 app.research 进程，用真实套接字和临时研究库验证回调到回执。"""
import asyncio
import json
from pathlib import Path
import shlex
import subprocess
import sys
import tomllib

from domain.mtl import canonical
from tests.test_sync_adapter import OTHER, SECRET, STOP, SUBMIT, THREAD
from tests.test_sync_core import QUOTE, TOKEN, local as paired, material  # noqa: F401


async def test_processes_share_only_the_authorized_private_queue(paired):
    async def run(*argv, data=None, who=THREAD):
        env = {"HOME": str(paired.root.parent.parent), "CODEX_THREAD_ID": who, "CODEX_SESSION_ID": who}
        result = await asyncio.to_thread(subprocess.run, [sys.executable, "-B", "-m", "app.research", *argv],
                                         cwd=Path(__file__).parents[1], env=env,
                                         input=canonical(data or {}).encode(), capture_output=True, timeout=10)
        assert result.returncode == 0 and not result.stderr, result.stdout[:150]
        assert not any(s.encode() in result.stdout for s in (SECRET, THREAD, OTHER, QUOTE, TOKEN))
        parsed = json.loads(result.stdout)
        return parsed.get("result", parsed)

    bound = await run("sync", "bind", "garden", "--stream", "spring", "--consent", "--recovery")
    assert bound["state"] == "active" and bound["observed"] == 1
    identity = await run("sync", "identity")
    assert identity["threadTag"] == bound["threadTag"]
    for event in (SUBMIT, STOP):
        assert await run("sync", "probe", identity["sourceTag"], data=event) == {}
    profile = await run("sync", "plan", "--observe")
    handler = tomllib.loads(profile["profileToml"])["hooks"]["UserPromptSubmit"][0]["hooks"][0]
    hook = shlex.split(handler["command"])[2:]
    assert await run(*hook, who=OTHER, data={**SUBMIT, "session_id": OTHER}) == {}
    assert not (await run("sync", "status"))["unresolved"]
    message = await run(*hook, data=SUBMIT)
    token = (await run("sync", "status"))["unassignedTurns"][0]["turnId"]
    assert token in message["hookSpecificOutput"]["additionalContext"]
    assert await run(*hook, data=SUBMIT) == {}
    payload = {"turn": 2, "turnId": token, "document": material(2)}
    queued = await run("sync", "stage", "--input", "-", data=payload)
    assert queued["staged"] == 1 and not queued["lastReceipt"]
    assert await run(*hook, data=STOP) == {}
    done = await run("sync", "flush")
    assert done["accepted"] == 1 and done["checked"] == done["confirmed"] == 2
    receipt = await run("research.receipt", "garden", "--request", done["lastRequest"])
    assert receipt["receipt"] == done["lastReceipt"]
    assert (await run("sync", "submit", "--input", "-", data=payload))["accepted"] == 0
    next_event = {**SUBMIT, "turn_id": "fresh-turn", "prompt": "谢谢。"}
    await run(*hook, data=next_event)
    next_token = (await run("sync", "status"))["unassignedTurns"][0]["turnId"]
    nothing = await run("sync", "unchanged", "--turn", "3", "--turn-id", next_token)
    assert nothing["checked"] == 3 and nothing["cursor"] == nothing["confirmed"] == 2
    assert nothing["lastReceipt"] == done["lastReceipt"] and nothing["modelCalls"] == 0
    stored = await paired.service.detail(paired.stream)
    assert stored["revision"] == 2 and stored["document"]["batches"][-1] == payload["document"]["batches"][0]
    assert SECRET not in canonical(stored)
    for path in paired.root.rglob("*"):
        if path.is_file() and path != paired.client:
            assert all(s.encode() not in path.read_bytes() for s in (SECRET, THREAD, OTHER, QUOTE, TOKEN))
