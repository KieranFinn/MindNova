import { useState } from 'react';
import { forgetMap } from '../features/graph/viewMemory';
import { LEAF_ONLY, parentIds } from '../shared/structureGuard';
import { pendingDrafts } from '../features/interactive/pendingDrafts';
import { isMerging } from '../features/merge/eligible';
import type { useMessageStream } from '../features/conversation/useMessageStream';
import { forgetRegion, useAppStore } from '../shared/store';
import { clearBackedUpRegion } from '../shared/api';
import type { ConversationNode } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { Deletion } from './Deletion';
import type { useCapsules } from './useCapsules';
import type { Workspace } from './useWorkspace';

interface DeletionOptions {
  workspace: Workspace;
  capsuleBox: Pick<ReturnType<typeof useCapsules>, 'remove'>;
  chat: Pick<ReturnType<typeof useMessageStream>, 'forget'>;
  dropDrafts: (nodeIds: Iterable<string>) => void;
  leaveCapsule: (capsuleId: string) => void;
  onError: (message: string) => void;
}

/** 删区域、删节点、删灵感胶囊：先问清楚，再停掉里面正在生成的。点了确认界面就先收走，删成功了才丢草稿。 */
export function useDeletion({ workspace, capsuleBox, chat, dropDrafts, leaveCapsule, onError }: DeletionOptions) {
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  const askNode = useEvent((node: ConversationNode) => {
    if (parentIds(workspace.nodes).has(node.id)) return onError(LEAF_ONLY);
    if (isMerging(node, workspace.nodes)) onError(`「${node.title}」正在一次融合里，先消解，再删除`);
    else {
      const retained = Object.values(workspace.nodes).filter((other) =>
        other.sources.some((source) => source.kind === 'merge' && source.sourceId === node.id)).length;
      setDeletion({ type: 'node', node, retained });
    }
  });

  async function confirm(target: Deletion) {
    let own: Iterable<string>;
    let done: Promise<boolean>;
    if (target.type === 'region') {
      own = target.region.id === useAppStore.getState().activeRegionId ? Object.keys(workspace.nodes) : [];
      chat.forget(own);
      done = workspace.removeRegion(target.region);
    } else if (target.type === 'node') {
      if (parentIds(workspace.nodes).has(target.node.id)) return onError(LEAF_ONLY);
      own = [target.node.id];
      chat.forget(own);
      done = workspace.removeNode(target.node);
    } else {
      own = [target.capsule.id];
      chat.forget(own);
      done = capsuleBox.remove(target.capsule);
      leaveCapsule(target.capsule.id);
    }
    if (await done) {
      if (target.type === 'region') forgetMap(target.region.id);
      if (target.type === 'node' && target.node.regionId) forgetMap(target.node.regionId, new Set(own));
      pendingDrafts.remove(own, target.type === 'region' ? target.region.id : undefined);
      dropDrafts(own);
    }
  }

  // 存储管理可以清理未打开过的区域。先核对备份版本，成功后只清除实际删除的节点草稿。
  const clean = useEvent(async (id: string, revision: string) => {
    const { nodeIds } = await clearBackedUpRegion(id, revision);
    chat.forget(nodeIds);
    workspace.hideRegion(id);
    forgetRegion(id);
    forgetMap(id);
    pendingDrafts.remove(nodeIds, id);
    dropDrafts(nodeIds);
  });
  return { deletion, setDeletion, askNode, confirm, clean };
}
