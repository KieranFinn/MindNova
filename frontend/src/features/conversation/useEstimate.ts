import { useEffect, useRef, useState } from 'react';
import { estimateContext } from '../../shared/api';
import { useModelRevision } from '../../shared/modelRevision';
import { watchStudy } from '../../shared/studySelection';
import type { ContextEstimate, FigureIntent, SelectedReferences } from '../../shared/types';

/** 停下来不打字这么久，才去算一次。 */
const PAUSE_MS = 350;

/**
 * 这一问会带上什么。只读，不调模型。
 * version 变了（答完一轮、换了节点）马上重算，打字时等停下来再算；迟到的旧结果丢掉。
 */
export function useEstimate(nodeId: string, question: string, version?: string, picked?: SelectedReferences, intent?: FigureIntent) {
  const [found, setFound] = useState<{ nodeId: string; model: number; picked?: SelectedReferences; intent?: FigureIntent; estimate: ContextEstimate } | null>();
  const [change, revise] = useState(0);
  useEffect(() => watchStudy(() => revise(value => value + 1), 'mindnova:selection'), []);
  const computed = useRef('');
  const model = useModelRevision();
  useEffect(() => {
    // 消息回读期间保留同一节点、同一授权范围的估算，沿用已打开的明细。
    if (!version) return;
    const controller = new AbortController();
    const key = `${nodeId}:${version}:${model}:${change}:${picked?.referenceDraftId ?? ''}:${intent?.figures}:${intent?.figure?.id}:${intent?.figure?.revision}`;
    const typing = computed.current === key;
    computed.current = key;
    const timer = setTimeout(() => {
      estimateContext(nodeId, question, controller.signal, picked, undefined, undefined, intent).then(
        (estimate) => { if (!controller.signal.aborted) setFound({ nodeId, model, picked, intent, estimate }); },
        () => { if (!controller.signal.aborted) setFound(null); }, // 算不出来就不显示，不耽误提问
      );
    }, typing ? PAUSE_MS : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [nodeId, question, version, model, picked, intent, change]);
  if (!found) return found;
  if (found.nodeId === nodeId && found.model === model && found.picked === picked && found.intent === intent) return found.estimate;
}
