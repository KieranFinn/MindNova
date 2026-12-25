import { useEffect, useRef, useState } from 'react';
import { estimateContext } from '../../shared/api';
import type { ContextEstimate } from '../../shared/types';

/** 停下来不打字这么久，才去算一次。 */
const PAUSE_MS = 350;

/**
 * 这一问会带上什么。只读，不调模型。
 * version 变了（答完一轮、换了节点）马上重算，打字时等停下来再算；迟到的旧结果丢掉。
 */
export function useEstimate(nodeId: string, question: string, version: string): ContextEstimate | null {
  const [found, setFound] = useState<{ nodeId: string; estimate: ContextEstimate } | null>(null);
  const computed = useRef('');
  useEffect(() => {
    const controller = new AbortController();
    const typing = computed.current === `${nodeId}:${version}`;
    computed.current = `${nodeId}:${version}`;
    const timer = setTimeout(() => {
      estimateContext(nodeId, question, controller.signal).then(
        (estimate) => { if (!controller.signal.aborted) setFound({ nodeId, estimate }); },
        () => { if (!controller.signal.aborted) setFound(null); }, // 算不出来就不显示，不耽误提问
      );
    }, typing ? PAUSE_MS : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [nodeId, question, version]);
  return found?.nodeId === nodeId ? found.estimate : null;
}
