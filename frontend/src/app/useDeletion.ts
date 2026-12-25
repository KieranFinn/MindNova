import { useState } from 'react';
import { subtreeIds } from '../features/graph/layout';
import type { useMessageStream } from '../features/conversation/useMessageStream';
import { useAppStore } from '../shared/store';
import type { ConversationNode } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { Deletion } from './Deletion';
import type { useCapsules } from './useCapsules';
import type { useWorkspace } from './useWorkspace';

interface DeletionOptions {
  workspace: ReturnType<typeof useWorkspace>;
  capsuleBox: Pick<ReturnType<typeof useCapsules>, 'remove'>;
  chat: Pick<ReturnType<typeof useMessageStream>, 'forget'>;
  dropDrafts: (nodeIds: Iterable<string>) => void;
  leaveCapsule: (capsuleId: string) => void;
}

/** 删区域、删节点、删灵感胶囊：先问清楚，再停掉里面正在生成的。点了确认界面就先收走，删成功了才丢草稿。 */
export function useDeletion({ workspace, capsuleBox, chat, dropDrafts, leaveCapsule }: DeletionOptions) {
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const askNode = useEvent((node: ConversationNode) => {
    setDeletion({ type: 'node', node, subtree: subtreeIds(workspace.nodes, node.id) });
  });

  async function confirm(target: Deletion) {
    let own: Iterable<string>;
    let done: Promise<boolean>;
    if (target.type === 'region') {
      own = target.region.id === useAppStore.getState().activeRegionId ? Object.keys(workspace.nodes) : [];
      chat.forget(own);
      done = workspace.removeRegion(target.region);
    } else if (target.type === 'node') {
      own = target.subtree;
      chat.forget(own);
      done = workspace.removeNodes(target.node, target.subtree);
    } else {
      own = [target.capsule.id];
      chat.forget(own);
      done = capsuleBox.remove(target.capsule);
      leaveCapsule(target.capsule.id);
    }
    if (await done) dropDrafts(own);
  }

  return { deletion, setDeletion, askNode, confirm };
}
