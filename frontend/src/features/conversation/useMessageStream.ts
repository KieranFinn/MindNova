import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, getMessages, isLost, sendMessage } from '../../shared/api';
import { modelVersion } from '../../shared/modelIntent';
import { CreationFailed, isCreating } from '../../shared/pending';
import type { FigureIntent, Message, SelectedReferences, StreamState } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { checkReply } from './thread';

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
      const busy = error instanceof ApiError && error.status === 409 && !error.code && error.message.includes('正在生成回答');
      if (!busy || signal.aborted || Date.now() > giveUp) throw error;
      await new Promise((done) => { setTimeout(done, BUSY_RETRY_MS); });
    }
  }
}

/** 乐观显示的提问：后端确认之前先画出来，没有正式编号。 */
export const isPending = (message: Message) => message.id.startsWith('pending-');

export const completedRounds = (messages: Message[]) =>
  messages.filter(item => item.role === 'assistant' && item.status === 'completed').length;

interface StreamCallbacks {
  /** 持久化的消息与轮数在同一帧显示，避免图谱仍以旧轮次开始预览。 */
  onRounds: (nodeId: string, rounds: number) => void;
  /** 一次生成结束，不管成功还是失败。 */
  onSettled: () => void;
  /** 后端明确拒绝了问题（如字数超限），把原文还给输入框。 */
  onRejected: (nodeId: string, content: string) => void;
}

/** 各节点的消息和正在生成的回答。每个节点各管各的，切到别处不会中断，也不会串。 */
export function useMessageStream({ onRounds, onSettled, onRejected }: StreamCallbacks) {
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
      onRounds(nodeId, completedRounds(messages));
      const active = live.current[nodeId];
      if (active?.status === 'error' && (active.checkReply || active.retryable)) {
        const checked = checkReply(active, messages);
        if (checked !== active) setStream(nodeId, checked);
      }
      const keep = active && (active.status === 'generating' || active.checkReply)
        && !messages.some(item => item.requestId === active.requestId);
      setMessagesByNode((current) => {
        const pending = keep && current[nodeId]?.find(item => isPending(item) && item.requestId === active.requestId);
        return { ...current, [nodeId]: pending ? [...messages, pending] : messages };
      });
      // 后端还在生成，但不是本窗口发起的（刚刷新过，或开了两个窗口）：隔一会儿再看，直到有结果
      clearTimeout(rechecks.current.get(nodeId));
      const elsewhere = messages.some((message) => message.status === 'generating')
        && live.current[nodeId]?.status !== 'generating';
      if (elsewhere) rechecks.current.set(nodeId, setTimeout(() => void loadMessages(nodeId), RECHECK_MS));
      return true;
    } catch (error) {
      if (latest()) {
        const stream = live.current[nodeId];
        if (stream?.checkReply) setStream(nodeId, { ...stream, retryable: false, error: '请先重试读取对话，核对这次提问。' });
        setLoadErrors((current) => ({ ...current, [nodeId]: errorText(error, '消息加载失败') }));
      }
      return false;
    } finally {
      if (latest()) setLoading((current) => ({ ...current, [nodeId]: false }));
    }
  }, [onRounds, setStream]);

  const send = useEvent(async (nodeId: string, prompt: string, existingRequestId?: string, picked?: SelectedReferences, intent?: FigureIntent) => {
    const content = prompt.trim();
    if (!content || live.current[nodeId]?.status === 'generating') return;
    const requestId = existingRequestId ?? crypto.randomUUID();
    const isQuestion = (message: Message) => message.requestId === requestId && message.role === 'user';
    const alreadySaved = (messagesByNode[nodeId] ?? []).some((message) => isQuestion(message) && !isPending(message));
    const controller = new AbortController();
    controllers.current.set(nodeId, controller);
    let stream: StreamState = {
      nodeId, requestId, prompt: content, content: '', status: 'generating', retryable: true, referenceIds: picked?.selectedIds, figureIntent: intent,
    };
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
      const version = modelVersion();
      await whenFree(() => sendMessage(nodeId, content, requestId, text => {
        stream = { ...stream, content: stream.content + text };
        if (live.current[nodeId]?.requestId === requestId) setStream(nodeId, stream);
      }, controller.signal, version, picked, intent), controller.signal);
      // 先读到存好的回答再撤掉临时那份，中间不会闪一下空白
      const loaded = await loadMessages(nodeId);
      if (live.current[nodeId]?.requestId !== requestId) return;
      setStream(nodeId, loaded ? null : {
        ...stream, status: 'error', checkReply: 'saved', retryable: false, error: '回答已经保存，请重试读取对话。',
      });
    } catch (error) {
      if (error instanceof CreationFailed || !live.current[nodeId]) {
        // 目标已经回滚或被移除，不能再去读它。由草稿或追问入口保留排队中的文字。
        setMessagesByNode(current => {
          const next = { ...current };
          delete next[nodeId];
          return next;
        });
        if (live.current[nodeId]?.requestId === requestId) setStream(nodeId, null);
        return;
      }
      // 本机连接中断时，即使收到外壳的 503，引擎也可能已完成。先读回，不把原问题塞进下一句草稿。
      const uncertain = !controller.signal.aborted && (isLost(error) || !(error instanceof ApiError));
      const refused = !uncertain && error instanceof ApiError && error.status !== 200 && !alreadySaved;
      if (refused) {
        setMessagesByNode((current) => ({
          ...current, [nodeId]: (current[nodeId] ?? []).filter((message) => !isQuestion(message)),
        }));
        onRejected(nodeId, content);
      }
      setStream(nodeId, {
        ...stream,
        status: 'error',
        retryable: !refused && !uncertain,
        checkReply: uncertain ? 'uncertain' : undefined,
        error: uncertain ? '连接中断，正在核对这次提问。'
          : controller.signal.aborted ? '已停止生成，可以用原问题重试' : errorText(error, '生成失败，请重试'),
        errorCode: error instanceof ApiError ? error.code : undefined,
      });
      await loadMessages(nodeId);
    } finally {
      if (controllers.current.get(nodeId) === controller) controllers.current.delete(nodeId);
      onSettled();
    }
  });

  const cancel = useCallback((nodeId: string) => controllers.current.get(nodeId)?.abort(), []);

  /** 重新授权和实际发送复用同一份原提问，避免引用节点中后来的一轮对话。 */
  const prepareRetry = useEvent((nodeId: string, requestId?: string) => {
    const stream = live.current[nodeId];
    const id = requestId ?? stream?.requestId;
    if (!id) return;
    const same = stream?.requestId === id ? stream : undefined;
    const question = (messagesByNode[nodeId] ?? []).find((item) => item.requestId === id && item.role === 'user');
    const prompt = question?.content ?? same?.prompt;
    if (!prompt) return;
    const prior = question?.context;
    const ids = prior?.referenceIds ?? same?.referenceIds ?? [];
    const intent: FigureIntent = same?.figureIntent ?? (prior?.figureId && prior.figureRevision
      ? { figures: 'auto', figure: { id: prior.figureId, revision: prior.figureRevision } }
      : { figures: 'off' as const });
    return {
      requestId: id, prompt, ids, intent,
      onConfirm: (picked?: SelectedReferences) => { void send(nodeId, prompt, id, picked, intent); },
    };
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

  return { messagesByNode, streams, loading, loadErrors, loadMessages, send, cancel, prepareRetry, forget };
}
