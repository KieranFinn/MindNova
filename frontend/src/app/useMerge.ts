import { useEffect, useMemo, useRef, useState } from 'react';
import type { MergeSession } from '../features/merge/MergeDialog';
import type { MergeSide } from '../features/merge/MergeCard';
import { whyNot } from '../features/merge/eligible';
import type { MeetAction } from '../features/merge/meeting';
import type { MeetRules } from '../features/merge/useMeet';
import { ApiError, applyMerge, distillMerge, errorText, getMerge, previewMerge } from '../shared/api';
import { useAppStore } from '../shared/store';
import { LEAF_ONLY, parentIds } from '../shared/structureGuard';
import type { ConversationNode, EvidenceSpan, Merge } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { newMerged, type NodeMap } from './drawn';
import type { Workspace } from './useWorkspace';

interface MergeOptions {
  workspace: Workspace;
  activeNodeId: string | null;
  generating: Set<string>;
  openNode: (nodeId: string) => void;
  visit: (nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => void;
  /** 把想弄清的问题放进新节点的输入框，由人来发。 */
  putDraft: (nodeId: string, text: string) => void;
  onError: (message: string) => void;
}

/** 还在写的新节点：后台没有它，单独画在图上。 */
interface Writing { node: ConversationNode; count: number; stop: () => void }

/** 已经画出来、还没写好的新节点，用这个占着：不能改名、删除，也不能再拿去融合。 */
const WRITING = 'writing';

/**
 * 融合和延伸：选谁、挑哪几条、生成、消解。
 * 点了生成，新节点马上长出来，摘要写好再填进去；没写成就收回去，挑好的都还在。
 */
export function useMerge({ workspace, activeNodeId, generating, openNode, visit, putDraft, onError }: MergeOptions) {
  const { nodes: saved, refresh, release } = workspace;
  const [partnerFor, setPartnerFor] = useState<ConversationNode | null>(null);
  const [session, setSession] = useState<MergeSession | null>(null);
  const [extending, setExtending] = useState<[ConversationNode, ConversationNode] | null>(null);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [merges, setMerges] = useState<Record<string, Merge>>({});
  const reading = useRef<AbortController | null>(null);

  const regionId = useAppStore((state) => state.activeRegionId);
  // 区域切换后不保留另一张图中仍在读取的选择器。后台已提交的融合单独跟踪。
  useEffect(() => {
    setPartnerFor(null);
    setSession(null);
    setExtending(null);
    return () => reading.current?.abort();
  }, [regionId]);
  const drawn = writing?.node.regionId === regionId ? writing : null;
  // 存好的那份一到，就换成它
  const nodes = useMemo<NodeMap>(() => {
    if (!drawn) return saved;
    // 写的这几秒来源也先占住：这时再聊一句，写好的就作废了
    const held = drawn.node.sources.filter((source) => saved[source.sourceId])
      .map(({ sourceId }) => [sourceId, { ...saved[sourceId], lockedBy: saved[sourceId].lockedBy ?? WRITING }]);
    return { [drawn.node.id]: drawn.node, ...saved, ...Object.fromEntries(held) as NodeMap };
  }, [drawn, saved]);
  const parents = useMemo(() => parentIds(nodes), [nodes]);

  const load = useEvent(async (sources: MergeSession['sources'], recent?: number[], before?: MergeSession) => {
    if (sources.some(node => parents.has(node.id))) {
      if (before) setSession({ ...before, error: LEAF_ONLY });
      else onError(LEAF_ONLY);
      return;
    }
    if (recent && !before?.recipient?.ready) return;
    reading.current?.abort();
    const mine = new AbortController();
    reading.current = mine;
    const start: MergeSession = {
      sources, draftId: '', options: [], turns: [], error: '', picked: [], question: before?.question ?? '',
      distilled: Boolean(recent), loading: recent ? 'model' : 'local',
    };
    setSession(start);
    const ids = sources.map((node) => node.id);
    try {
      const found = recent && before
        ? await distillMerge(sources[0].regionId, ids, before.draftId, recent, mine.signal)
        : await previewMerge(sources[0].regionId, ids, mine.signal);
      if (mine.signal.aborted) return;
      setSession((now) => now && {
        ...now, loading: null, draftId: found.draftId, options: found.options, recipient: found.recipient,
        turns: found.sources,
      });
    } catch (error) {
      if (mine.signal.aborted) return;
      // 模型没提炼成，原来那份还能用
      const failed = errorText(error, '没有读出来，请重试');
      setSession((now) => now && { ...(recent && before ? before : now), question: now.question, loading: null, error: failed });
    }
  });
  const closeSession = useEvent(() => {
    reading.current?.abort();
    setSession(null);
  });

  const meet = useEvent((draggedId: string, targetId: string, action: MeetAction) => {
    const [dragged, target] = [nodes[draggedId], nodes[targetId]];
    if (!dragged || !target || draggedId === targetId || dragged.regionId !== regionId || target.regionId !== regionId) return;
    if (parents.has(draggedId) || parents.has(targetId)) return onError(LEAF_ONLY);
    setPartnerFor(null);
    if (action === 'extend') setExtending([dragged, target]);
    else void load([dragged, target]);
  });
  // 弹窗渲染时直接看本次的图谱。useEvent 在布局完成后才换回调，只给拖动事件用。
  const why = (nodeId: string, otherId?: string) => (writing ? '上一次融合还没写完，等它好了再来'
    : whyNot(nodes[nodeId], nodes, generating, parents) || (otherId ? whyNot(nodes[otherId], nodes, generating, parents) : ''));
  const whyOnDrag = useEvent(why);
  const rules = useMemo<MeetRules>(() => ({ why: whyOnDrag, onMeet: meet }), [whyOnDrag, meet]);

  const pick = useEvent((id: string) => setSession((now) => now && {
    ...now, picked: now.picked.includes(id) ? now.picked.filter((item) => item !== id) : [...now.picked, id],
  }));

  const generate = useEvent(async () => {
    if (!session?.recipient?.ready || session.loading || writing) return;
    if (session.sources.some(node => !nodes[node.id] || node.regionId !== regionId || why(node.id))) {
      setSession({ ...session, error: '来源状态已改变，请重新核对。' });
      return;
    }
    const order = { id: crypto.randomUUID(), nodeId: crypto.randomUUID(), draftId: session.draftId, selectedIds: session.picked, question: session.question.trim() };
    const node = { ...newMerged(order.nodeId, session.sources), lockedBy: WRITING };
    const controller = new AbortController();
    const back = activeNodeId;
    const work = applyMerge(node.regionId, order, controller.signal);
    setWriting({ node, count: order.selectedIds.length, stop: () => controller.abort() });
    setSession(null);
    openNode(node.id);
    try {
      const merge = await work;
      setMerges((now) => ({ ...now, [merge.id]: merge }));
      if (order.question) putDraft(node.id, order.question);
      await refresh();
    } catch (error) {
      const here = useAppStore.getState();
      if (here.activeNodeId === node.id && back) openNode(back);
      const failed = error instanceof ApiError && error.code === 'operation_cancelled' ? '' : errorText(error, '没有融合成，请重试');
      // 人还在这个区域，就把刚才挑好的原样摆回来；已经走开的只说一声
      if (here.activeRegionId === node.regionId) setSession({ ...session, error: failed });
      else if (failed) onError(failed);
    } finally {
      setWriting(null);
    }
  });

  const active = activeNodeId ? nodes[activeNodeId] : undefined;
  // 来源删掉以后要重读：指向它的原话已经不在了
  const known = active?.mergeId && merges[active.mergeId]?.resultId === active.id ? merges[active.mergeId] : undefined;
  const stale = active?.mergeId && (!known || known.sources.some((source) =>
    (source.title !== null) !== Boolean(nodes[source.nodeId] && active.sources.some((link) =>
      link.kind === 'merge' && link.sourceId === source.nodeId))));
  const wanted = stale && active ? active.mergeId : null;
  useEffect(() => {
    if (!wanted || !regionId) return;
    let current = true;
    getMerge(regionId, wanted).then(
      (merge) => { if (current) setMerges((now) => ({ ...now, [merge.id]: merge })); },
      (error) => { if (current) onError(errorText(error, '融合摘要没有读出来')); },
    );
    return () => { current = false; };
  }, [wanted, regionId, onError]);

  function sideOf(node: ConversationNode | undefined): MergeSide | undefined {
    if (!node) return undefined;
    const { mergeId, lockedBy } = node;
    const list = Object.values(nodes);
    if (writing && lockedBy === WRITING) {
      return node.id === writing.node.id ? { kind: 'writing', count: writing.count, onStop: writing.stop }
        : { kind: 'held', result: writing.node, writing: true, onOpen: openNode, onRelease: writing.stop };
    }
    const group = lockedBy || mergeId;
    if (!group) return undefined;
    const result = lockedBy ? list.find(other => other.mergeId === group) : node;
    const reason = result && parents.has(result.id) ? `「${result.title}」有子节点，请先处理子节点再消解融合。` : undefined;
    if (lockedBy) {
      return { kind: 'held', reason, result, onOpen: openNode, onRelease: () => void release(lockedBy) };
    }
    // 有没有消解以图上为准：别的窗口也可能消解
    const active = list.some((other) => other.lockedBy === group);
    return {
      kind: 'born', reason, merge: !stale && known ? {
        ...known, active,
        sources: known.sources.map((source) => source.title === null ? source : {
          ...source, title: nodes[source.nodeId]?.title ?? source.title,
        }),
      } : undefined, onVisit: visit, onDissolve: () => void release(group),
    };
  }

  return {
    nodes, writingId: drawn?.node.id ?? null, side: sideOf(active), rules, why,
    partnerFor, setPartnerFor, meet, session, pick, generate, closeSession, extending, setExtending,
    setQuestion: (question: string) => setSession((now) => now && { ...now, question }),
    reload: (recent?: number[]) => { if (session) void load(session.sources, recent, { ...session, error: '' }); },
  };
}
