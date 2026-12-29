import { useRef, useState } from 'react';
import type { Highlight } from '../features/conversation/MessageList';
import type { SearchTarget } from '../features/conversation/searchTarget';
import { useAppStore } from '../shared/store';
import type { EvidenceSpan, Message } from '../shared/types';
import { useEvent } from '../shared/useEvent';

/**
 * 打开哪个节点、跳到哪句话。
 * 顺着报告或清单里的引用出去逛（visit），关掉时能回到出发的节点；自己点开别的节点，就不回了。
 */
export function useNavigation(arrived: (nodeId:string, regionId:string|undefined, messages?:Message[]) => void) {
  const { activeNodeId, selectNode, selectCapsule } = useAppStore();
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const start = useRef<string | null>(null);

  const visit = useEvent((nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    selectNode(nodeId);
    setHighlight(messageId ? { messageId, quote, span, at: Date.now() } : null);
    arrived(nodeId, useAppStore.getState().activeRegionId ?? undefined);
  });
  const openNode = useEvent((nodeId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    start.current = null;
    visit(nodeId, messageId, quote, span);
  });
  const openCapsule = useEvent((capsuleId: string, messageId?: string, quote?: string, span?: EvidenceSpan) => {
    start.current = null;
    selectCapsule(capsuleId);
    setHighlight(messageId ? { messageId, quote, span, at: Date.now() } : null);
    arrived(capsuleId, 'capsules');
  });
  const locate = useEvent(({node,region,messageId,quote,span,messages}:SearchTarget) => {
    start.current = null;
    (region ? selectNode : selectCapsule)(node.id);
    setHighlight({messageId,quote,span,at:Date.now()});
    arrived(node.id,node.regionId,messages);
  });
  const setOut = useEvent(() => { start.current = activeNodeId; });
  const comeBack = useEvent((exists: (nodeId: string) => boolean) => {
    const back = start.current;
    if (back && back !== activeNodeId && exists(back)) openNode(back);
  });
  return { highlight, openNode, openCapsule, locate, visit, setOut, comeBack };
}
