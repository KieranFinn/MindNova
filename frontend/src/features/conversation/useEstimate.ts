import { useEffect, useRef, useState } from 'react';
import { estimateContext } from '../../shared/api';
import { useModelRevision } from '../../shared/modelRevision';
import type { ContextEstimate, FigureIntent, SelectedReferences } from '../../shared/types';

/** 停下来不打字这么久，才去算一次。 */
const PAUSE_MS = 350;

/**
 * 这一问会带上什么。只读，不调模型。
 * version 变了（答完一轮、换了节点）马上重算，打字时等停下来再算；迟到的旧结果丢掉。
 */
export function useEstimate(nodeId: string, question: string, version: string, picked?: SelectedReferences, intent?: FigureIntent): ContextEstimate | null {
  const [found, setFound] = useState<{ nodeId: string; picked?: SelectedReferences; intent?: FigureIntent; estimate: ContextEstimate } | null>(null);
  const computed = useRef('');
  const model = useModelRevision();
  useEffect(() => {
    const controller = new AbortController();
    const key = `${nodeId}:${version}:${model}:${picked?.referenceDraftId ?? ''}:${intent?.figures}:${intent?.figure?.id}:${intent?.figure?.revision}`;
    const typing = computed.current === key;
    computed.current = key;
    const timer = setTimeout(() => {
      estimateContext(nodeId, question, controller.signal, picked, undefined, undefined, intent).then(
        (estimate) => { if (!controller.signal.aborted) setFound({ nodeId, picked, intent, estimate }); },
        () => { if (!controller.signal.aborted) setFound(null); }, // 算不出来就不显示，不耽误提问
      );
    }, typing ? PAUSE_MS : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [nodeId, question, version, model, picked, intent]);
  return found?.nodeId === nodeId && found.picked === picked && found.intent === intent ? found.estimate : null;
}
