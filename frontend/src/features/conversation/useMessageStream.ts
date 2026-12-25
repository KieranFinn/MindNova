import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, getMessages, sendMessage } from '../../shared/api';
import { isCreating } from '../../shared/pending';
import type { Message, StreamState } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';

const RECHECK_MS = 1000;
/** 刚停止时后端还在收尾，马上再发会被说“正在生成”。隔一会儿再试，最多等这么久。 */
const BUSY_RETRY_MS = 200;
const BUSY_LIMIT_MS = 4000;

/** 后端说这个节点正忙就等一等再发；等太久了才当成真的在别处生成。 */
async function whenFree(attempt: () => Promise<unknown>, signal: AbortSignal) {
  const giveUp = Date.now() + BUSY_LIMIT_MS;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      const busy = error instanceof ApiError && error.status === 409;
      if (!busy || signal.aborted || Date.now() > giveUp) throw error;
      await new Promise((done) => { setTimeout(done, BUSY_RETRY_MS); });
    }
  }
}

/** 乐观显示的提问：后端确认之前先画出来，没有正式编号。 */
export const isPending = (message: Message) => message.id.startsWith('pending-');

interface StreamCallbacks {
  /** 一次生成结束，不管成功还是失败。 */
  onSettled: () => void;
  /** 后端没有收下这个问题（太长、连不上……），把原文还给输入框。 */
  onRejected: (nodeId: string, content: string) => void;
}

/** 各节点的消息和正在生成的回答。每个节点各管各的，切到别处不会中断，也不会串。 */
export function useMessageStream({ onSettled, onRejected }: StreamCallbacks) {
  const [messagesByNode, setMessagesByNode] = useState<Record<string, Message[]>>({});
  const [streams, setStreams] = useState<Record<string, StreamState>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [loadErrors, setLoadErrors] = useState<Record<string, string>>({});
  // 真正的流状态放在 ref 里，逻辑随时读得到最新值；state 只是给界面看的副本
  const live = useRef<Record<string, StreamState>>({});
  const controllers = useRef(new Map<string, AbortController>());
  const loads = useRef(new Map<string, number>());
  const rechecks = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const setStream = useCallback((nodeId: string, stream: StreamState | null) => {
    const next = { ...live.current };
    if (stream) next[nodeId] = stream;
    else delete next[nodeId];
    live.current = next;
    setStreams(next);
  }, []);

  /** 读一个节点的消息。返回是否成功，失败原因放在 loadErrors 里。 */
  const loadMessages = useCallback(async (nodeId: string): Promise<boolean> => {
    // 刚画出来、后台还在建的节点，里面一定是空的，不用读，也就不用等
    if (isCreating(nodeId)) {
      setMessagesByNode((current) => (current[nodeId] ? current : { ...current, [nodeId]: [] }));
      setLoading((current) => ({ ...current, [nodeId]: false }));
      return true;
    }
    const version = (loads.current.get(nodeId) ?? 0) + 1;
    loads.current.set(nodeId, version);
    const latest = () => loads.current.get(nodeId) === version;
    setLoading((current) => ({ ...current, [nodeId]: true }));
    setLoadErrors((current) => ({ ...current, [nodeId]: '' }));
    try {
      const messages = await getMessages(nodeId);
      if (!latest()) return true;
      // 刚打开就发问时，读到的可能还是发问之前的样子，不能把刚画出来的提问盖掉
      const saved = new Set(messages.map((message) => message.requestId));
      const asking = live.current[nodeId]?.status === 'generating';
      setMessagesByNode((current) => ({
        ...current,
        [nodeId]: [...messages, ...(asking ? (current[nodeId] ?? []).filter((item) => isPending(item) && !saved.has(item.requestId)) : [])],
      }));
      // 后端还在生成，但不是本窗口发起的（刚刷新过，或开了两个窗口）：隔一会儿再看，直到有结果
      clearTimeout(rechecks.current.get(nodeId));
      const elsewhere = messages.some((message) => message.status === 'generating')
        && live.current[nodeId]?.status !== 'generating';
      if (elsewhere) rechecks.current.set(nodeId, setTimeout(() => void loadMessages(nodeId), RECHECK_MS));
      return true;
    } catch (error) {
      if (latest()) setLoadErrors((current) => ({ ...current, [nodeId]: errorText(error, '消息加载失败') }));
      return false;
    } finally {
      if (latest()) setLoading((current) => ({ ...current, [nodeId]: false }));
    }
  }, []);

  const send = useEvent(async (nodeId: string, prompt: string, existingRequestId?: string) => {
    const content = prompt.trim();
    if (!content || live.current[nodeId]?.status === 'generating') return;
    const requestId = existingRequestId ?? crypto.randomUUID();
    const isQuestion = (message: Message) => message.requestId === requestId && message.role === 'user';
    const alreadySaved = (messagesByNode[nodeId] ?? []).some((message) => isQuestion(message) && !isPending(message));
    const controller = new AbortController();
    controllers.current.set(nodeId, controller);
    let stream: StreamState = { nodeId, requestId, prompt: content, content: '', status: 'generating', retryable: true };
    setStream(nodeId, stream);
    setMessagesByNode((current) => {
      const messages = current[nodeId] ?? [];
      if (messages.some(isQuestion)) return current;
      const pending: Message = {
        id: `pending-${requestId}`, nodeId, role: 'user', content, requestId,
        createdAt: new Date().toISOString(), seq: 0, status: 'completed', context: null,
      };
      return { ...current, [nodeId]: [...messages, pending] };
    });

    try {
      await whenFree(() => sendMessage(nodeId, content, requestId, (text) => {
        stream = { ...stream, content: stream.content + text };
        if (live.current[nodeId]?.requestId === requestId) setStream(nodeId, stream);
      }, controller.signal), controller.signal);
      // 先读到存好的回答再撤掉临时那份，中间不会闪一下空白
      if (await loadMessages(nodeId)) setStream(nodeId, null);
      else setStream(nodeId, { ...stream, status: 'error', error: '回答已经保存，但读取失败，重试即可看到' });
    } catch (error) {
      const refused = error instanceof ApiError && error.status !== 200 && !alreadySaved;
      if (refused) {
        setMessagesByNode((current) => ({
          ...current, [nodeId]: (current[nodeId] ?? []).filter((message) => !isQuestion(message)),
        }));
        onRejected(nodeId, content);
      }
      setStream(nodeId, {
        ...stream,
        status: 'error',
        retryable: !refused,
        error: controller.signal.aborted ? '已停止生成，可以用原问题重试' : errorText(error, '生成失败，请重试'),
        errorCode: error instanceof ApiError ? error.code : undefined,
      });
      await loadMessages(nodeId);
    } finally {
      if (controllers.current.get(nodeId) === controller) controllers.current.delete(nodeId);
      onSettled();
    }
  });

  const cancel = useCallback((nodeId: string) => controllers.current.get(nodeId)?.abort(), []);

  /** 用原来的请求编号重试：已经存好的直接取回，没存好的重新生成，不会多出一条提问。 */
  const retry = useEvent((nodeId: string, requestId?: string) => {
    const stream = live.current[nodeId];
    const id = requestId ?? stream?.requestId;
    const question = (messagesByNode[nodeId] ?? []).find((item) => item.requestId === id && item.role === 'user');
    const prompt = question?.content ?? stream?.prompt;
    if (id && prompt) void send(nodeId, prompt, id);
  });

  const forget = useCallback((nodeIds: Iterable<string>) => {
    for (const id of nodeIds) {
      controllers.current.get(id)?.abort();
      clearTimeout(rechecks.current.get(id));
      if (live.current[id]) setStream(id, null);
    }
  }, [setStream]);

  useEffect(() => {
    const running = controllers.current;
    const waiting = rechecks.current;
    return () => {
      running.forEach((controller) => controller.abort());
      waiting.forEach((timer) => clearTimeout(timer));
    };
  }, []);

  return { messagesByNode, streams, loading, loadErrors, loadMessages, send, cancel, retry, forget };
}
