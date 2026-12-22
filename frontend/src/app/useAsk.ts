import { useRef } from 'react';
import { useAppStore } from '../shared/store';
import { shortTitle } from '../shared/text';
import type { ConversationNode } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { Anchor } from './useWorkspace';

interface AskOptions {
  nodes: Record<string, ConversationNode>;
  addChild: (anchor: Anchor, title: string) => Promise<ConversationNode>;
  openNode: (nodeId: string) => void;
  send: (nodeId: string, content: string, requestId?: string) => Promise<void>;
}

/** 从某条回答分叉并马上提问。同一个问题点几次，都只建一个分支、只问一次。 */
export function useAsk({ nodes, addChild, openNode, send }: AskOptions) {
  const asked = useRef(new Map<string, { nodeId: string; requestId: string }>());
  const busy = useRef(new Set<string>());

  return useEvent(async (anchor: Anchor, question: string) => {
    const key = `${anchor.messageId}:${question}`;
    if (busy.current.has(key)) return;
    busy.current.add(key);
    try {
      const regionId = useAppStore.getState().activeRegionId;
      let target = asked.current.get(key);
      if (!target || !nodes[target.nodeId]) {
        const child = await addChild(anchor, shortTitle(question));
        target = { nodeId: child.id, requestId: crypto.randomUUID() };
        asked.current.set(key, target);
      }
      // 建分支的时候切走了，就让它在后台回答，不把人拽回来
      if (useAppStore.getState().activeRegionId === regionId) openNode(target.nodeId);
      void send(target.nodeId, question, target.requestId);
    } finally {
      busy.current.delete(key);
    }
  });
}
