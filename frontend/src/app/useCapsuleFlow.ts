import { useRef, useState } from 'react';
import { useCapsuleDrag, type Spot } from '../features/capsule/useCapsuleDrag';
import type { Locate } from '../features/graph/GraphView';
import type { Point } from '../features/graph/layout';
import { errorText } from '../shared/api';
import { useAppStore } from '../shared/store';
import { shortTitle } from '../shared/text';
import type { ConversationNode } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { useCapsules } from './useCapsules';
import type { useWorkspace } from './useWorkspace';

interface CapsuleFlowOptions {
  box: Pick<ReturnType<typeof useCapsules>, 'add' | 'adopt'>;
  workspace: ReturnType<typeof useWorkspace>;
  openCapsule: (capsuleId: string) => void;
  send: (nodeId: string, content: string) => Promise<void>;
  onError: (message: string) => void;
}

/** 灵感胶囊和别处的来往：记下就问，拖进区域或图谱就变成那里的节点。 */
export function useCapsuleFlow({ box, workspace, openCapsule, send, onError }: CapsuleFlowOptions) {
  // 图谱告诉拖动的手：松在这里会落到哪个空位
  const locate = useRef<Locate | null>(null);
  const [landedId, setLandedId] = useState<string | null>(null);

  const ask = useEvent(async (question: string) => {
    const capsule = await box.add(shortTitle(question));
    openCapsule(capsule.id);
    void send(capsule.id, question);
  });

  const adopt = useEvent(async (capsule: ConversationNode, regionId: string, place?: Point) => {
    try {
      const node = await box.adopt(capsule, regionId, place);
      if (place) setLandedId(node.id);
      workspace.receive(node, place);
      // 正开着这段对话，就跟着它一起过去
      const { activeNodeId, activeRegionId, selectNode } = useAppStore.getState();
      if (activeNodeId !== node.id) return;
      const target = workspace.regions.find((region) => region.id === regionId);
      if (regionId === activeRegionId) selectNode(node.id);
      else if (target) void workspace.openRegion(target, node.id);
    } catch (error) {
      onError(errorText(error, '没放进去，请重试'));
      throw error;
    }
  });

  const drag = useCapsuleDrag(locate, useEvent(async (capsule: ConversationNode, spot: Spot, place?: Point) => {
    if (spot.kind === 'region') return adopt(capsule, spot.id);
    const { activeRegionId, selectPanel } = useAppStore.getState();
    selectPanel('graph');
    if (activeRegionId) await adopt(capsule, activeRegionId, place);
  }));

  return { ask, adopt, drag, locate, landedId };
}
