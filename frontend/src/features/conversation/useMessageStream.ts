import { useCallback, useEffect, useRef, useState } from 'react';
import { createStore } from 'zustand';
import { ApiError, errorText, getMessages, isLost, sendMessage } from '../../shared/api';
import { modelVersion } from '../../shared/modelIntent';
import { CreationFailed, isCreating } from '../../shared/pending';
import type { ConversationNode, FigureIntent, Message, StreamState } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { rememberPage, type ThreadPage, type ThreadPages } from './pages';
import { retainRows, without } from '../../shared/retain';
import { checkReply } from './thread';
import { settlePractice } from '../practice/sync';
import { omit, restoreSelection } from '../../shared/studySelection';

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
  review?: (version: number) => import('../../shared/api').ReviewBudget | undefined;
  retain: (nodeId: string) => boolean;
  owner: (nodeId:string) => string|undefined;
  /** 持久化的消息与轮数在同一帧显示，避免图谱仍以旧轮次开始预览。 */
  onRounds: (nodeId: string, rounds: number) => void;
  /** 一次生成结束，不管成功还是失败。 */
  onSettled: () => void;
  /** 本机未收下的提问只退回空白输入框。已有草稿时单独保留。 */
  onRejected: (nodeId: string, content: string, requestId: string) => boolean;
  /** 在此窗口发问时绑定可选回调，只在同一请求已成功保存的那次回读触发。 */
  forAnswer?: (id: string, version: number) => ((message: Message) => void) | undefined;
}

/** 各节点的消息和正在生成的回答。每个节点各管各的，切到别处不会中断，也不会串。 */
export function useMessageStream({ onRounds, onSettled, onRejected, forAnswer, retain, owner, review }: StreamCallbacks) {
  const [pages, setPages] = useState<ThreadPages>({});
  const [streams, setStreams] = useState<Record<string, StreamState>>({});
  // 真正的流状态放在 ref 里，逻辑随时读得到最新值；state 只是给界面看的副本
  const live = useRef<Record<string, StreamState>>({});
  const controllers = useRef(new Map<string, AbortController>());
  const loads = useRef(new Map<string, AbortController>());
  const rechecks = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const update = useCallback((id: string, edit: (page: ThreadPage) => ThreadPage) => {
    setPages(before => {
      const page = edit(before[id] ?? { messages: [], loading: false });
      return page === before[id] ? before : rememberPage(before, id, page, key => !!live.current[key] || retain(key));
    });
  }, [retain]);

  const endRead = useCallback((id: string) => {
    loads.current.get(id)?.abort();
    loads.current.delete(id);
    clearTimeout(rechecks.current.get(id));
    rechecks.current.delete(id);
  }, []);

  const forget = useCallback((nodeIds: Iterable<string>) => {
    const ids = new Set(nodeIds);
    for (const id of ids) {
      endRead(id);
      controllers.current.get(id)?.abort();
    }
    live.current = without(live.current, ids);
    setStreams(live.current);
    setPages(current => without(current, ids));
  }, [endRead]);

  const setStream = useCallback((nodeId: string, stream: StreamState | null) => {
    const next = { ...live.current };
    if (stream) next[nodeId] = stream;
    else delete next[nodeId];
    live.current = next;
    setStreams(next);
  }, []);

  /** 读一个节点的消息。返回是否成功，失败原因放在 loadErrors 里。 */
  const loadMessages = useCallback(async (nodeId: string, saved?: (last: Message | undefined) => void,
    regionId = owner(nodeId), verified?:Message[]): Promise<boolean> => {
    endRead(nodeId);
    if (isCreating(nodeId)) {
      update(nodeId, page => ({ messages: page.messages, loading: false }));
      return true;
    }
    const read = new AbortController();
    loads.current.set(nodeId, read);
    update(nodeId, page => ({ messages: page.messages, loading: true }));
    try {
      const messages = verified ?? await getMessages(nodeId, regionId, read.signal);
      if (read.signal.aborted) return true;
      // 刚打开就发问时，读到的可能还是发问之前的样子，不能把刚画出来的提问盖掉
      onRounds(nodeId, completedRounds(messages));
      const active = live.current[nodeId];
      if (active?.status === 'error' && !active.returned) {
        const checked = checkReply(active, messages);
        if (checked !== active) setStream(nodeId, checked);
      }
      const keep = active && !active.returned
        && !messages.some(item => item.requestId === active.requestId);
      update(nodeId, page => {
        const pending = keep && page.messages.find(item => isPending(item) && item.requestId === active.requestId);
        return { messages: retainRows(page.messages, pending ? [...messages, pending] : messages), loading: false };
      });
      // 后端还在生成，但不是本窗口发起的（刚刷新过，或开了两个窗口）：隔一会儿再看，直到有结果
      const elsewhere = messages.some((message) => message.status === 'generating')
        && live.current[nodeId]?.status !== 'generating';
      if (elsewhere) rechecks.current.set(nodeId, setTimeout(() => void loadMessages(nodeId,undefined,regionId), RECHECK_MS));
      else saved?.(messages[messages.length - 1]);
      return true;
    } catch (error) {
      if (read.signal.aborted) return true;
      const stream = live.current[nodeId];
      if (stream?.checkReply) setStream(nodeId, { ...stream, retryable: false, error: '请先重试读取对话，核对这次提问。' });
      update(nodeId, page => ({ ...page, loading: false, error: errorText(error, '消息加载失败') }));
      return false;
    } finally {
      if (loads.current.get(nodeId) === read) loads.current.delete(nodeId);
    }
  }, [endRead, onRounds, setStream, update, owner]);

  const send = useEvent(async (nodeId: string, prompt: string, existingRequestId?: string,
    intent?: FigureIntent, inspiration?: StreamState['inspiration']) => {
    const content = prompt.trim();
    if (!content || live.current[nodeId]?.status === 'generating') return;
    const requestId = existingRequestId ?? crypto.randomUUID();
    const isQuestion = (message: Message) => message.requestId === requestId && message.role === 'user';
    const alreadySaved = (pages[nodeId]?.messages ?? []).some((message) => isQuestion(message) && !isPending(message));
    const controller = new AbortController();
    controllers.current.set(nodeId, controller);
    const output = createStore(() => '');
    const stream: StreamState = {
      nodeId, requestId, prompt: content, content: '', status: 'generating', retryable: true, figureIntent: intent, inspiration,
    };
    setStream(nodeId, { ...stream, output });
    update(nodeId, page => {
      const { messages } = page;
      if (messages.some(isQuestion)) return page;
      const pending: Message = {
        id: `pending-${requestId}`, nodeId, role: 'user', content, requestId,
        createdAt: new Date().toISOString(), seq: 0, status: 'completed', context: null,
      };
      return { ...page, messages: [...messages, pending] };
    });

    let versionAtSend: number | undefined;
    try {
      const version = modelVersion();
      versionAtSend = version;
      const onAnswer = forAnswer?.(nodeId, version);
      if (!await settlePractice(nodeId)) {
        omit(nodeId);
        window.dispatchEvent(new CustomEvent('mindnova:study-delay', { detail: nodeId }));
      }
      if (controller.signal.aborted || live.current[nodeId]?.requestId !== requestId) throw new DOMException('已停止', 'AbortError');
      await whenFree(() => {
        const budget = review?.(version);
        const nodeReview = budget && { ...budget, joinPrediction:onAnswer ? true : undefined,
          readAhead:onAnswer ? budget.readAhead : undefined };
        return sendMessage(nodeId, content, requestId, text => {
          output.setState(value => value + text);
        }, controller.signal, version, intent, inspiration?.token, nodeReview);
      }, controller.signal);
      if (live.current[nodeId]?.output !== output) return;
      restoreSelection(nodeId);
      // 先读到存好的回答再撤掉临时那份，中间不会闪一下空白
      let confirmed: Message | undefined;
      const loaded = await loadMessages(nodeId, last => {
        if (last?.requestId === requestId && last.role === 'assistant' && last.status === 'completed') confirmed = last;
      });
      if (live.current[nodeId]?.output !== output) return;
      setStream(nodeId, loaded ? null : {
        ...stream, content: output.getState(), status: 'error', checkReply: 'saved', retryable: false, error: '回答已经保存，请重试读取对话。',
      });
      if (loaded && confirmed && !controller.signal.aborted) onAnswer?.(confirmed);
    } catch (error) {
      if (live.current[nodeId]?.output !== output) return;
      if (error instanceof CreationFailed) return forget([nodeId]);
      // 本机连接中断时，即使收到外壳的 503，引擎也可能已完成。先读回，不把原问题塞进下一句草稿。
      const uncertain = !controller.signal.aborted && (isLost(error) || !(error instanceof ApiError)
        || (error.status >= 500 && !error.code?.startsWith('llm_')));
      const refused = !uncertain && error instanceof ApiError && error.status !== 200
        && !error.code?.startsWith('llm_') && !alreadySaved;
      const returned = refused && onRejected(nodeId, content, requestId);
      if (returned) {
        update(nodeId, page => ({ ...page, messages: page.messages.filter(message => !isQuestion(message)) }));
      }
      setStream(nodeId, {
        ...stream,
        content: output.getState(),
        status: 'error',
        returned,
        retryable: !refused && !uncertain,
        checkReply: uncertain ? 'uncertain' : undefined,
        error: uncertain ? '连接中断，正在核对这次提问。'
          : controller.signal.aborted ? '已停止生成。' : errorText(error, '回答没有完成。')
            + (refused && !returned ? ' 原问题已单独保留在「未发送的草稿」。' : ''),
        errorCode: controller.signal.aborted ? 'stopped' : error instanceof ApiError ? error.code : undefined,
        modelVersion: versionAtSend,
      });
      await loadMessages(nodeId);
    } finally {
      if (controllers.current.get(nodeId) === controller) controllers.current.delete(nodeId);
      onSettled();
    }
  });

  const cancel = useCallback((nodeId: string) => controllers.current.get(nodeId)?.abort(), []);

  /** 同一次重试复用原提问，历史手动引用交由上层拒绝，避免引用节点中后来的一轮对话。 */
  const prepareRetry = useEvent((nodeId: string, requestId?: string, owner?: ConversationNode) => {
    const stream = live.current[nodeId];
    const id = requestId ?? stream?.requestId;
    if (!id || owner && owner.id !== nodeId || stream?.status === 'generating') return;
    const same = stream?.requestId === id ? stream : undefined;
    const page = pages[nodeId];
    if (page?.error || (same && !same.retryable)) return;
    const history = (page?.messages ?? []).filter(item => item.nodeId === nodeId && item.requestId === id);
    if (history.some(item => item.role === 'assistant' && item.status === 'completed')) return;
    const question = history.find(item => item.role === 'user');
    if (question && same && question.content !== same.prompt) return;
    const prompt = question?.content ?? same?.prompt;
    if (!prompt) return;
    const prior = question?.context;
    if (prior?.referenceIds?.length) return { restricted: true } as const;
    const intent: FigureIntent = same?.figureIntent ?? (prior?.figureId && prior.figureRevision
      ? { figures: 'auto', figure: { id: prior.figureId, revision: prior.figureRevision } }
      : { figures: 'off' as const });
    const source = same?.inspiration;
    const inspiration = source && owner?.id === nodeId && owner.regionId === source.regionId
      && (owner.adoptionVersion ?? null) === source.adoptionVersion ? source : undefined;
    return {
      restricted: false as const,
      onConfirm: () => { void send(nodeId, prompt, id, intent, inspiration); },
    };
  });

  useEffect(() => {
    const running = controllers.current;
    const waiting = rechecks.current, reading = loads.current;
    return () => {
      running.forEach((controller) => controller.abort());
      reading.forEach(controller => controller.abort());
      waiting.forEach((timer) => clearTimeout(timer));
    };
  }, []);

  return { pages, streams, loadMessages, send, cancel, prepareRetry, forget };
}
