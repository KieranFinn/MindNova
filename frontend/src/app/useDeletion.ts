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
  openNode: (nodeId: string) => void;
  /** 离开灵感胶囊之后回到哪个节点；没有打开的区域就没有。 */
  homeNode: () => string | null;
}

/** 删区域、删节点、删灵感胶囊：先问清楚，再停掉里面正在生成的，删成功了才丢草稿。 */
export function useDeletion({ workspace, capsuleBox, chat, dropDrafts, openNode, homeNode }: DeletionOptions) {
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const askNode = useEvent((node: ConversationNode) => {
    setDeletion({ type: 'node', node, subtree: subtreeIds(workspace.nodes, node.id) });
  });

  async function confirm(target: Deletion) {
    const { activeRegionId, activeNodeId, selectNode } = useAppStore.getState();
    if (target.type === 'region') {
      const own = target.region.id === activeRegionId ? Object.keys(workspace.nodes) : [];
      chat.forget(own);
      await workspace.removeRegion(target.region);
      dropDrafts(own);
    } else if (target.type === 'node') {
      chat.forget(target.subtree);
      await workspace.removeNodes(target.node, target.subtree);
      dropDrafts(target.subtree);
    } else {
      const own = [target.capsule.id];
      chat.forget(own);
      await capsuleBox.remove(target.capsule);
      dropDrafts(own);
      if (activeNodeId !== target.capsule.id) return;
      const home = homeNode();
      if (home) openNode(home);
      else selectNode(null);
    }
  }

  return { deletion, setDeletion, askNode, confirm };
}
