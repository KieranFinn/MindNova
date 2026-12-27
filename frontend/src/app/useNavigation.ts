import { useRef, useState } from 'react';
import type { Highlight } from '../features/conversation/MessageList';
import { useAppStore } from '../shared/store';
import type { EvidenceSpan } from '../shared/types';
import { useEvent } from '../shared/useEvent';

/**
 * 打开哪个节点、跳到哪句话。
 * 顺着报告或清单里的引用出去逛（visit），关掉时能回到出发的节点；自己点开别的节点，就不回了。
 */
export function useNavigation(arrived: (nodeId: string) => void) {
  const { activeNodeId, selectNode, selectCapsule } = useAppStore();
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const start = useRef<string | null>(null);

  const visit = useEvent((nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    selectNode(nodeId);
    setHighlight(messageId ? { messageId, quote, span, at: Date.now() } : null);
    arrived(nodeId);
  });
  const openNode = useEvent((nodeId: string, messageId?: string, quote?: string) => {
    start.current = null;
    visit(nodeId, messageId, quote);
  });
  const openCapsule = useEvent((capsuleId: string) => {
    selectCapsule(capsuleId);
    setHighlight(null);
    arrived(capsuleId);
  });
  const setOut = useEvent(() => { start.current = activeNodeId; });
  const comeBack = useEvent((exists: (nodeId: string) => boolean) => {
    const back = start.current;
    if (back && back !== activeNodeId && exists(back)) openNode(back);
  });
  return { highlight, openNode, openCapsule, visit, setOut, comeBack };
}
