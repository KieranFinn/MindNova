import { useStore, type StoreApi } from 'zustand';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { noteIdea, readIdea, suggestIdea, type Activity, type Idea, type Scope } from '../../shared/api/inspiration';
import { useAppStore } from '../../shared/store';
import { watchStudy } from '../../shared/studySelection';
import type { ConversationNode } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import { useQuiet } from './useQuiet';
import { ready, mark } from './interval';

type Suggestion = { title:string; question:string };

interface Options {
  /** 同一轮的模型联想只可借用空闲展示位，不能替代有证据的候选。 */
  related?: { cached?: Suggestion | null; notice: boolean; open: (item:Suggestion) => void; dismiss: () => void };
  regionId: string | null;
  node?: ConversationNode;
  drafts: StoreApi<Record<string, string>>;
  paused: boolean;
  // 回答的实际编号随重试变化。收纳批次与节点编号一样重要。
  answer?: string;
  receiver?: string;
  version: number;
  focus: () => void;
  setDraft: (nodeId: string, text: string) => void;
  canPrefill: (nodeId: string) => boolean;
}

interface Ticket extends Scope {
  key: string;
  idea: Idea;
  deadline: number;
}

export interface Preview {
  idea: Idea;
  filled: boolean;
  complete: () => void;
  typed: (value: string) => void;
  close: () => void;
  dismiss: () => void;
  reject: () => void;
  replay: (seq: number) => void;
}

function sameView(ticket: Scope) {
  const current = useAppStore.getState();
  return ticket.regionId === current.activeRegionId && ticket.nodeId === current.activeNodeId;
}

/** 仅接受带有本次读取范围内真实出处的短问题。接口异常时，普通聊天仍然可用。 */
function valid(idea: Idea, through: number) {
  return typeof idea.token === 'string' && /^[a-f0-9]{32}$/.test(idea.token)
    && (idea.kind === 'contrast' || idea.kind === 'transfer') && !!idea.title.trim() && !!idea.prompt.trim()
    && typeof idea.why === 'string' && typeof idea.check === 'string' && Number.isSafeInteger(through)
    && Array.isArray(idea.evidence) && idea.evidence.length >= 2
    && new Set(idea.evidence.map(e => e.seq)).size === idea.evidence.length
    && idea.evidence.every(e => Number.isSafeInteger(e.seq) && e.seq > 0 && e.seq <= through
      && typeof e.label === 'string' && !!e.label);
}

/** 不创建临时对话、节点或草稿。只有主动补全会调用 setDraft，撤销关联永远不改正文。 */
export function useInspiration({ node, regionId, drafts, answer, receiver, version, paused, focus, setDraft, canPrefill, related }: Options) {
  const nodeId = node?.id;
  const key = regionId && nodeId && answer && regionId === node?.regionId && !node.virtual && !node.lockedBy
    ? JSON.stringify([regionId, nodeId, node.adoptionVersion, node.parentId, node.sources, node.rounds, answer, receiver]) : '';
  const [result, set] = useState<{ key: string; ticket?: Ticket; available?: boolean; spark?:Suggestion }>();
  const [stage, enter] = useState<'rest' | 'preview' | 'draft'>('rest');
  // 常态只看有没有草稿。补全后才逐字核对，保证引用的确是用户自己编辑的这一份。
  const draft = useStore(drafts, texts => {
    const value = nodeId && texts[nodeId];
    return stage === 'draft' ? value : !!value;
  });
  const [revision, refresh] = useState(0);
  const linked = useRef<{ ticket: Ticket; text: string }>();
  const seen = useRef(new Set<string>());
  const pending = useRef(new Map<string, Promise<void>>());
  const ticket = key && result?.key === key ? result.ticket : undefined;
  const suggested = result?.key === key && result.available ? result.spark ?? related?.cached : undefined;
  const waiting = result?.key !== key || !!ticket || !!(related && suggested);
  const { rail, composing, idle, defer } = useQuiet(Boolean(key && waiting && !paused && !draft && stage === 'rest'));
  const notify = useEvent((item: Ticket, action: Activity) => {
    const { token } = item.idea;
    const id = action + '/' + token;
    const memory = seen.current;
    if (memory.has(id)) return;
    memory.add(id);
    if (memory.size > 128) memory.delete(memory.keys().next().value ?? '');
    // 按真实操作顺序送达。控制记录没有权限发送正式提问，也不让聊天等待它。
    const queue = pending.current;
    const sent = (queue.get(token) ?? Promise.resolve()).then(async () => {
      try {
        await noteIdea(item, token, action);
        if ((action === 'dismiss' || action === 'reject') && sameView(item)) {
          window.dispatchEvent(new Event('mindnova:inspiration'));
        }
      } catch {
        forget(item);
      }
    });
    queue.set(token, sent);
    void sent.finally(() => { if (queue.get(token) === sent) queue.delete(token); });
  });
  const forget = useEvent((item: Ticket) => {
    if (ticket !== item) return;
    linked.current = undefined;
    enter('rest');
    set({ key: item.key });
  });
  const invalidate = useEvent(() => {
    linked.current = undefined;
    enter('rest');
    set(undefined);
    refresh(value => value + 1);
  });
  useLayoutEffect(invalidate, [key, invalidate]);
  useEffect(() => watchStudy(invalidate, 'mindnova:inspiration', 'focus'), [invalidate]);
  useEffect(() => {
    const reviewed = (event:Event) => {
      if ((event as CustomEvent).detail === nodeId && !ticket && !result?.spark) {
        set(undefined);
        refresh(n=>n+1);
      }
    };
    window.addEventListener('mindnova:node-reviewed', reviewed);
    return () => window.removeEventListener('mindnova:node-reviewed', reviewed);
  },[nodeId,ticket,result?.spark]);

  useEffect(() => {
    if (!idle || !regionId || !nodeId || !node || !answer || version < 0 || !key || result?.key === key || !canPrefill(nodeId)) return;
    const controller = new AbortController();
    const scope = { regionId, nodeId };
    const current = () => !controller.signal.aborted && sameView(scope);
    let timer:number | undefined;
    const load = async (attempt=0) => {
      try {
        const { enabled, candidate: idea, through, eligible, pending } = await readIdea(scope, controller.signal);
        if (!current()) return;
        const deadline = idea && Date.parse(idea.expiresAt);
        if (enabled === true && !idea && !eligible) {
          if (pending && attempt < 12) {
            timer = window.setTimeout(() => void load(attempt+1), Math.min(1600,350+attempt*200));
            return;
          }
          set({ key, available:true });
          return;
        }
        const permitted = idea ? deadline && deadline > Date.now() && valid(idea, through) &&
          !['dismiss', 'reject', 'sent'].some(event => seen.current.has(event + '/' + idea.token)) : eligible === answer;
        if (enabled === true && permitted && ready(node, idea?.token ?? answer) && canPrefill(nodeId)) {
          const spark = await suggestIdea(scope, answer, version, idea?.token, controller.signal);
          if (!current()) return;
          if (spark.answer === answer && (spark.token ?? undefined) === idea?.token &&
              spark.title?.trim() && spark.question?.trim() && canPrefill(nodeId)) {
            const { title, question } = spark;
            if (idea && deadline && deadline > Date.now()) {
              set({ key, ticket: { ...scope, key, idea:{...idea,title,prompt:question}, deadline } });
              return;
            }
            if (!idea) {
              set({ key, available:true, spark:{ title, question } });
              return;
            }
          }
        }
      } catch { /* 暂时读不到可靠依据时安静退出。 */ }
      if (current()) set({ key });
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [idle, key, regionId, nodeId, result?.key, revision, canPrefill,answer,version,node]);

  useEffect(() => {
    if (!ticket) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const left = ticket.deadline - Date.now();
      if (left <= 0) forget(ticket);
      else timer = setTimeout(check, Math.min(left, 2147483647));
    };
    check();
    window.addEventListener('visibilitychange', check);
    return () => { clearTimeout(timer); window.removeEventListener('visibilitychange', check); };
  }, [ticket, forget]);

  const validNow = useEvent((item: Ticket) => sameView(item) && item === ticket && item.deadline > Date.now());
  const close = useEvent(() => {
    linked.current = undefined;
    enter('rest');
  });
  // 草稿被摘引、恢复或其他工具替换时，不能把关联带到一段新的话里。
  useLayoutEffect(() => {
    if ((stage === 'preview' && !!draft) || (stage === 'draft' && draft !== linked.current?.text)) close();
  }, [draft, stage, close]);

  const shown = useEvent((item: Ticket) => { if (idle && validNow(item)) notify(item, 'shown'); });
  const open = useEvent((item: Ticket) => {
    if (!idle || !validNow(item) || composing.current || draft || paused) return;
    if (!canPrefill(item.nodeId)) return forget(item);
    notify(item, 'shown');
    notify(item, 'open');
    enter('preview');
    focus();
  });
  const remove = useEvent((item: Ticket, action: 'dismiss' | 'reject') => {
    if (!validNow(item)) return;
    notify(item, action);
    forget(item);
  });
  const complete = useEvent((item: Ticket) => {
    if (paused || draft || composing.current || stage !== 'preview' || !validNow(item)) return;
    if (!canPrefill(item.nodeId)) return forget(item);
    const text = item.idea.prompt.trim();
    linked.current = { ticket: item, text };
    enter('draft');
    setDraft(item.nodeId, text);
    notify(item, 'fill');
  });
  const typed = useEvent((item: Ticket, text: string) => {
    if (ticket !== item) return;
    if (stage === 'draft' && linked.current?.ticket === item && text.trim()) linked.current.text = text;
    else close();
  });

  /** 限定为刚补全、之后仍由用户直接编辑且来自当前窗口的这一份文本。 */
  const take = useEvent((node: string, content: string) => {
    const mark = linked.current;
    close();
    if (!mark || mark.ticket.nodeId !== node || mark.text !== content || !validNow(mark.ticket)) return;
    const token = mark.ticket.idea.token;
    seen.current.add('sent/' + token);
    forget(mark.ticket);
    return token;
  });
  const preview = useMemo<Preview | undefined>(() => {
    if (!ticket || stage === 'rest' || paused || ticket.deadline <= Date.now()) return;
    return {
      idea: ticket.idea, filled: stage === 'draft', close,
      complete: () => complete(ticket), typed: text => typed(ticket, text),
      dismiss: () => remove(ticket, 'dismiss'), reject: () => remove(ticket, 'reject'),
      replay: seq => {
        if (!validNow(ticket) || !ticket.idea.evidence.some(e => e.seq === seq)) return;
        window.dispatchEvent(new CustomEvent('mindnova:replay', { detail: { regionId: ticket.regionId, seq } }));
      },
    };
  }, [ticket, stage, paused, close, complete, typed, remove, validNow]);
  const offer = useMemo(() => {
    if (!idle || !node) return;
    if (related && suggested && !ticket && answer && ready(node,answer)) {
      return { id:result?.spark || related.notice ? key + '/' + suggested.title : undefined, title: suggested.title, defer,
        shown: () => mark(node,answer), dismiss: () => { mark(node,answer,true); related.dismiss(); },
        open: () => {
          if (!composing.current && nodeId && canPrefill(nodeId)) {
            mark(node,answer,true);
            related.open(suggested);
          }
        } };
    }
    if (!ticket || ticket.deadline <= Date.now() || !ready(node,ticket.idea.token)) return;
    return {
      id:ticket.idea.token, title: ticket.idea.title, defer,
      shown: () => { mark(node,ticket.idea.token); shown(ticket); },
      open: () => { mark(node,ticket.idea.token); open(ticket); },
      dismiss: () => { mark(node,ticket.idea.token,true); remove(ticket, 'dismiss'); },
    };
  }, [ticket, idle, shown, open, remove, defer, related, suggested, key, result, nodeId, composing, canPrefill,node,answer]);
  return { rail, offer, preview, close, take };
}
export type Inspiration = ReturnType<typeof useInspiration>;
