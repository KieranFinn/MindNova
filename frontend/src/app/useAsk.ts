import { useRef } from 'react';
import { shortTitle } from '../shared/text';
import type { ConversationNode } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { Anchor, useWorkspace } from './useWorkspace';

interface AskOptions {
  nodes: Record<string, ConversationNode>;
  addChild: ReturnType<typeof useWorkspace>['addChild'];
  openNode: (nodeId: string) => void;
  send: (nodeId: string, content: string, requestId?: string) => Promise<void>;
  /** 分支没建成：停掉它的提问，把问题还到原来那个节点的输入框。 */
  onFailed: (childId: string, anchor: Anchor, question: string) => void;
}

/** 从某条回答分叉并马上提问。点下去分支就长出来、问题就在上面。同一个问题点几次，都只建一个分支、只问一次。 */
export function useAsk({ nodes, addChild, openNode, send, onFailed }: AskOptions) {
  const asked = useRef(new Map<string, { nodeId: string; requestId: string }>());
  const busy = useRef(new Set<string>());

  return useEvent(async (anchor: Anchor, question: string) => {
    const key = `${anchor.messageId}:${question}`;
    if (busy.current.has(key)) return;
    const before = asked.current.get(key);
    if (before && nodes[before.nodeId]) {
      openNode(before.nodeId);
      void send(before.nodeId, question, before.requestId);
      return;
    }
    const branch = addChild(anchor, shortTitle(question));
    if (!branch) return;
    const target = { nodeId: branch.child.id, requestId: crypto.randomUUID() };
    asked.current.set(key, target);
    busy.current.add(key);
    openNode(target.nodeId);
    void send(target.nodeId, question, target.requestId);
    if (!(await branch.saved)) {
      asked.current.delete(key);
      onFailed(target.nodeId, anchor, question);
    }
    busy.current.delete(key);
  });
}
