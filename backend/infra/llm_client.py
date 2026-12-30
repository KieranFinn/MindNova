import asyncio
import json
import logging
import re
from typing import AsyncIterator
from urllib.parse import urlsplit

from httpx2 import AsyncClient, EventSource, RequestError, Response, Timeout, TimeoutException

from app.config import settings
from domain.abstraction import title_key
from domain.message import OFFLINE_NOTE, LLMMessage
from domain.model_settings import ModelSettings, origin_of
from domain.ports import LLMClient, LLMError, LLMOutputLimit
from infra.thinking_filter import ThinkingFilter

logger = logging.getLogger(__name__)
_INTERRUPTED = "和模型的连接中途断了，回答不完整，请重试"
# 官方文档写明支持“只输出 JSON”的服务，2026-12-22 核对；别家不确定，不传这个参数
_JSON_MODE = {"https://api.deepseek.com", "https://api.openai.com"}
_INTENT_TASKS = ("INTENT_CHAT_JSON", "INTENT_BRANCH_JSON", "INTENT_BRANCHES_JSON",
                 "INTENT_COMBINED_JSON", "INTENT_NAME_JSON", "INTENT_OPENING_JSON")
_JSON_TASKS = ("ABSTRACTION_JSON", "FOLLOW_UPS_JSON", "BIGBANG_JSON", "MERGE_POINTS_JSON", "MERGE_JSON",
               *_INTENT_TASKS)
_SINGLE_CALL = tuple(task + "\n" for task in (*_JSON_TASKS, "RELATION_JUDGE_JSON", "GROUP_JSON", "DIAGRAM_JSON",
                                              "NODE_BASIS_JSON", "PRACTICE_COACH_JSON",
                                              "DIAGRAM_REVIEW_JSON", "DIAGRAM_CASE_JSON", "PRACTICE_JSON", "PRACTICE_PATHS_JSON"))


class FakeLLMClient:
    """固定输出供隔离测试与预览使用，Mac 正式应用不提供占位回答。"""

    def __init__(self, response: str | None = None, chunk_delay: float | None = None):
        self.response = response
        self.chunk_delay = settings.fake_chunk_delay if chunk_delay is None else chunk_delay

    async def chat_stream(self, messages: list[LLMMessage], json_output: bool = False) -> AsyncIterator[str]:
        system = next((m["content"] for m in messages if m["role"] == "system"), "")
        prompt = messages[-1]["content"] if messages else ""
        interrupted = "[模拟中断]" in prompt and not any(marker in system for marker in _JSON_TASKS)
        output = "这是一段未完成的回答。" if interrupted else self._answer(system, prompt)
        for offset in range(0, len(output), 8):
            if self.chunk_delay:
                await asyncio.sleep(self.chunk_delay)
            yield output[offset:offset + 8]
        if interrupted:
            raise LLMError("llm_interrupted", "离线演示：模拟回答中途断开")

    def _answer(self, system: str, prompt: str) -> str:
        if system.startswith("ABSTRACTION_JSON\n"):
            return _json(self._abstraction([item["title"] for item in json.loads(prompt)]))
        if "FOLLOW_UPS_JSON" in system:
            answer = prompt.split("ANSWER=", 1)[-1].strip()
            return _json({"questions": [f"如何进一步验证：{answer[:36]}？", "有哪些反例或边界条件？", "下一步可以探索什么？"]})
        if "BIGBANG_JSON" in system:
            line = prompt.split("SOURCE_IDS=", 1)[-1].splitlines()[0]
            return _json(self._report([item for item in line.split(",") if item]))
        if "MERGE_POINTS_JSON" in system:
            return _json(self._points(prompt))
        if "MERGE_JSON" in system:
            return _json(self._merged(prompt))
        if self.response is not None:
            return self.response
        if "摘要助手" in system:
            return f"离线摘要：原文共 {len(prompt)} 字，接入模型后会生成真正的摘要。"
        return f"离线回答：{prompt}\n\n{OFFLINE_NOTE}"

    @staticmethod
    def _abstraction(titles: list[str]) -> dict[str, object]:
        if any("[无关联]" in title for title in titles):
            return {"parent": None, "reason": "离线演示中，这些起点没有合适的共同主题。", "siblings": []}

        def suggest(questions: dict[str, str]) -> list[dict[str, str]]:
            return [{"title": title, "question": question} for title, question in questions.items()] if len(titles) == 1 else []

        examples = {
            "优化方法": {
                "梯度下降": "梯度下降的步长太大时，损失为什么会来回震荡？",
                "牛顿法": "牛顿法不用手动选步长，为什么离最低点远时还可能发散？",
                "坐标下降法": "坐标下降法每次只改一个变量，什么情况下会停在不是最低点的地方？",
            },
            "机器学习": {
                "优化方法": "训练同一个模型，换一种优化方法会让结果不同吗？",
                "模型评估": "只看准确率来评估模型，什么时候会被误导？",
                "特征工程": "特征工程做得好，简单模型能赶上复杂模型吗？",
            },
            "人工智能": {
                "机器学习": "机器学习能从没有标注的数据里学到规律吗？",
                "知识表示": "知识表示成图谱，比直接写成文字多了什么用处？",
                "自动推理": "自动推理遇到互相矛盾的前提会得出什么？",
            },
        }
        distinct = dict.fromkeys(titles)
        for parent, children in examples.items():
            if distinct.keys() <= set(children):
                return {
                    "parent": parent,
                    "reason": f"离线演示将「{'、'.join(distinct)}」归到「{parent}」下。",
                    "siblings": suggest({title: question for title, question in children.items() if title not in titles}),
                }
        # 只演示操作。使用占位标题，以免把固定规则说成模型的判断。
        existing = {title_key(title) for title in titles}
        index = 1
        while f"上层主题示例{index}" in existing:
            index += 1
        return {
            "parent": f"上层主题示例{index}",
            "reason": "离线演示使用示例标题。接入模型后会根据起点和问答判断是否能归到一起。",
            "siblings": suggest({name: f"（离线示例）接入模型后，这里是关于「{name}」的一个具体问题" for name in ("平行主题示例一", "平行主题示例二")}),
        }

    @staticmethod
    def _points(prompt: str) -> dict[str, object]:
        lines = re.findall(r"^\[([ab]\d+)] .：(.*)$", prompt, re.MULTILINE)
        return {
            side: [{"kind": "conclusion", "text": f"（离线示例）{text[:40]}", "refs": [key]} for key, text in lines if key[0] == side][:3]
            for side in "ab"
        }

    @staticmethod
    def _merged(prompt: str) -> dict[str, object]:
        points = re.findall(r"^\[([ab]\d+)] (.*)$", prompt, re.MULTILINE)
        titles = re.findall(r"^【来自「(.*)」】$", prompt, re.MULTILINE)
        return {
            "title": f"{titles[0][:8]}与{titles[1][:8]}",
            "sections": [{"text": f"（离线示例）{'；'.join(text for _, text in points)}"[:300], "refs": [key for key, _ in points]}],
            "disputes": [],
        }

    @staticmethod
    def _report(sources: list[str]) -> dict[str, object]:
        first, last = sources[0], sources[-1]
        return {
            "overview": f"（离线演示）基于 {len(sources)} 条完整消息生成的示例报告，用来预览版式，不是真正的分析。",
            "path": [
                {"step": "你从这里开始提问。", "source_ids": [first]},
                {"step": "你目前停在这里。", "source_ids": [last]},
            ],
            "patterns": [{"title": "示例：先提问再分叉", "evidence": "接入模型后，这里会写出你真实的提问习惯。", "source_ids": [first]}],
            "themes": [{"title": "核心主题", "summary": "汇总当前区域中的问题、结论与探索路径。", "source_ids": [first]}],
            "relations": [],
            "blind_spots": [{"title": "示例：没问过的反面", "why": "接入模型后，这里会指出你没碰到的地方。", "source_ids": []}],
            "unresolved_questions": [{"question": "哪些假设仍需要进一步验证？", "source_ids": [first]}],
            "next_steps": [{"question": "有没有能推翻这个结论的例子？", "why": "从最近的回答继续往下问。", "source_ids": [last]}],
            "source_ids": sources,
        }


class OpenAILLMClient:
    """OpenAI 兼容接口：DeepSeek、OpenAI、本机 Ollama 等都走这一个适配器。"""

    def __init__(
        self, api_key: str, model: str, base_url: str,
        output_limit: int | None = None, use_stream: bool = True, probe: bool = False,
    ):
        self.api_key = api_key
        self.model = model
        self.base_url = base_url
        self.output_limit = output_limit
        self.use_stream = use_stream
        self.probe = probe

    async def chat_stream(self, messages: list[LLMMessage], json_output: bool = False) -> AsyncIterator[str]:
        payload = {"model": self.model, "messages": normalize_messages(messages), "stream": self.use_stream}
        # 推理模型还会从输出预算扣除思考词元。遵守用户的模板上限，未设置时交给服务商。
        if self.output_limit is not None:
            payload["max_tokens"] = self.output_limit
        strict = json_output and origin_of(self.base_url) in _JSON_MODE
        if strict:
            payload["response_format"] = {"type": "json_object"}
        one_call = self.probe or any(m["role"] == "system" and m["content"].startswith(_SINGLE_CALL) for m in messages)
        local = urlsplit(self.base_url).hostname in {"127.0.0.1", "localhost", "::1"}
        url = self.base_url.rstrip("/") + "/chat/completions"
        headers = {"Authorization": "Bearer " + self.api_key,
                   "Accept": "text/event-stream" if self.use_stream else "application/json"}
        try:
            # 不自动重试，不跟着重定向发送正文和密钥，本机模型不走代理。
            timeout = Timeout(settings.llm_read_timeout, connect=10.0)
            async with AsyncClient(follow_redirects=False, trust_env=not local, timeout=timeout) as client:
                attempts = 2 if strict and not one_call else 1
                for attempt in range(1, attempts + 1):
                    async with client.stream("POST", url, headers=headers, json=payload) as response:
                        # 仅当格式不受支持、且未承诺只发一次时，允许去掉格式再发一次。
                        if response.status_code == 400 and attempt < attempts:
                            del payload["response_format"]
                            continue
                        if not response.is_success:
                            raise _readable(response.status_code, self.model)
                        if self.use_stream:
                            async for text in _read(response, whole=json_output):
                                yield text
                        else:
                            await response.aread()
                            data = response.json()
                            choices = data.get("choices")
                            if (not data.get("error") and choices and choices[0].get("finish_reason") == "length"
                                    and messages and messages[0]["role"] == "system"
                                    and messages[0]["content"].partition("\n")[0] in _INTENT_TASKS):
                                content = (choices[0].get("message") or {}).get("content")
                                if isinstance(content, str) and (text := ThinkingFilter().feed(content)):
                                    yield text
                                raise LLMOutputLimit("预测达到模型的输出上限。")
                            yield _complete(data)
                        return
        except TimeoutException:
            raise LLMError("llm_timeout", "模型太久没有回应，请稍后重试") from None
        except RequestError as error:
            logger.warning("Cannot reach model: %s", type(error).__name__)
            raise LLMError("llm_unreachable", "连不上模型服务，请检查网络和「设置」里的接口地址") from None
        except LLMError:
            raise
        except Exception:
            raise LLMError("llm_invalid", "模型服务没有返回可识别的回答") from None


def _complete(response: dict) -> str:
    choices = response.get("choices")
    if response.get("error") or not choices or choices[0].get("finish_reason") != "stop":
        raise LLMError("llm_interrupted", _INTERRUPTED)
    content = choices[0]["message"].get("content")
    thinking = ThinkingFilter()
    answer = thinking.feed(content or "") + thinking.flush()
    if not answer.strip():
        raise LLMError("llm_empty", "模型没有返回内容")
    return answer


class UnconfiguredLLMClient:
    """选了真实模型却没有密钥时的占位：看旧内容不受影响，真要生成时才报错。"""

    async def chat_stream(self, messages: list[LLMMessage], json_output: bool = False) -> AsyncIterator[str]:
        raise LLMError("llm_not_configured", "还没有填写 API 密钥，请到「设置」里接入模型")
        yield ""  # 让函数成为异步生成器


def client_for(model_settings: ModelSettings) -> LLMClient:
    if model_settings.provider == "fake":
        if settings.mindnova_real_model_only:
            return UnconfiguredLLMClient()
        return FakeLLMClient()
    if not model_settings.ready:
        return UnconfiguredLLMClient()
    # 本机服务不校验密钥，但客户端要求非空
    return OpenAILLMClient(
        model_settings.api_key or "local", model_settings.model, model_settings.base_url,
        model_settings.output_limit, model_settings.use_stream,
    )


def normalize_messages(messages: list[LLMMessage]) -> list[LLMMessage]:
    """整理成各家都接受的形状：系统提示合并到最前面，相邻的同角色消息合并。

    有些模型只认开头的一条 system，或要求一问一答严格交替；
    而沿途摘要、知识，以及被中断的提问，都会打破这两点。
    """
    system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
    result: list[LLMMessage] = [LLMMessage(role="system", content=system)] if system else []
    for message in messages:
        if message["role"] == "system":
            continue
        if result and result[-1]["role"] == message["role"]:
            result[-1] = LLMMessage(
                role=message["role"], content=f"{result[-1]['content']}\n\n{message['content']}"
            )
        else:
            result.append(LLMMessage(role=message["role"], content=message["content"]))
    return result


async def _read(response: Response, whole: bool = False) -> AsyncIterator[str]:
    """逐段读出正文。没等到结束标志就断开的算中断，不能当成完整回答存下来。"""
    finished = ""
    spoken = False
    thinking = ThinkingFilter()
    try:
        async for event in EventSource(response):
            if event.event == "error":
                raise ValueError("error event")
            data = event.data.strip()
            if not data or event.event == "ping":
                continue
            if data == "[DONE]":
                break
            chunk = event.json()
            if chunk.get("error"):
                raise ValueError("error response")
            if "usage" in chunk and not chunk.get("choices"):
                continue
            for choice in chunk["choices"][:1]:
                content = (choice.get("delta") or {}).get("content")
                if content and (text := thinking.feed(content)):
                    spoken |= bool(text.strip())
                    yield text
                finished = finished or choice.get("finish_reason") or ""
    except TimeoutException:
        if not spoken:
            raise
        raise LLMError("llm_interrupted", _INTERRUPTED) from None
    except Exception:
        raise LLMError("llm_interrupted", _INTERRUPTED) from None
    if finished == "length":
        advice = "请缩小范围重试" if whole else "可以要求模型简短回答或调高输出上限"
        raise LLMOutputLimit(f"回答达到长度上限，内容不完整，{advice}")
    if finished != "stop":
        raise LLMError("llm_interrupted", _INTERRUPTED)
    if text := thinking.flush():
        spoken |= bool(text.strip())
        yield text
    if not spoken:
        raise LLMError("llm_empty", "模型没有返回内容")


def _readable(status: int, model: str) -> LLMError:
    # 不转述供应商原文，避免把密钥片段或对话内容带到界面和日志里。
    if status == 401:
        return LLMError("llm_auth_failed", "服务商提示 API 密钥无效")
    if status == 403:
        return LLMError("llm_forbidden", "当前账号没有访问这个模型的权限")
    if status == 402:
        return LLMError("llm_no_balance", "模型账户余额不足")
    if status == 404:
        return LLMError("llm_model_not_found", f"当前接口找不到模型「{model}」")
    if status == 429:
        return LLMError("llm_rate_limited", "请求太频繁或额度已用完，请稍后重试")
    if status in (400, 413, 422):
        return LLMError("llm_bad_request", "模型拒绝了这次请求，可能是内容太长或模型名称不对")
    return LLMError("llm_failed", f"模型服务出错（{status}），请稍后重试")


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)
