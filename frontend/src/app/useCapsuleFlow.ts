import { useRef, useState } from 'react';
import { useCapsuleDrag, type Spot } from '../features/capsule/useCapsuleDrag';
import type { Locate } from '../features/graph/GraphView';
import type { Point } from '../features/graph/layout';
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
  /** 打开着的胶囊没了，回到区域里。 */
  leaveCapsule: (capsuleId: string) => void;
  send: (nodeId: string, content: string) => Promise<void>;
  forget: (nodeIds: string[]) => void;
}

/** 灵感胶囊和别处的来往：记下就问，拖进区域或图谱就变成那里的节点。 */
export function useCapsuleFlow({ box, workspace, openCapsule, leaveCapsule, send, forget }: CapsuleFlowOptions) {
  // 图谱告诉拖动的手：松在这里会落到哪个空位
  const locate = useRef<Locate | null>(null);
  const [landedId, setLandedId] = useState<string | null>(null);

  /** 返回有没有记成；没记成，输入框会把字还回来。 */
  const ask = useEvent(async (question: string) => {
    const { capsule, saved } = box.add(shortTitle(question));
    openCapsule(capsule.id);
    void send(capsule.id, question);
    const ok = await saved;
    if (!ok) {
      forget([capsule.id]);
      leaveCapsule(capsule.id);
    }
    return ok;
  });

  /** 一放手就去存；胶囊飞到了，再调 land 落进去。 */
  const adopt = useEvent((capsule: ConversationNode, regionId: string, place?: Point) => {
    const { saved, take } = box.adopt(capsule, regionId, place);
    let takeBack: (() => void) | null = null;
    const land = () => {
      const node = { ...capsule, regionId, createdAt: new Date().toISOString() };
      if (place) setLandedId(node.id);
      take();
      takeBack = workspace.receive(node, place);
      // 正开着这段对话，就跟着它一起过去
      const { activeNodeId, activeRegionId, selectNode } = useAppStore.getState();
      if (activeNodeId !== node.id) return;
      const target = workspace.regions.find((region) => region.id === regionId);
      if (regionId === activeRegionId) selectNode(node.id);
      else if (target) void workspace.openRegion(target, node.id);
    };
    void saved.then((ok) => {
      if (ok || !takeBack) return;
      const watching = useAppStore.getState().activeNodeId === capsule.id;
      takeBack();
      if (watching) openCapsule(capsule.id);
    });
    return { land, saved };
  });

  const drag = useCapsuleDrag(locate, useEvent((capsule: ConversationNode, spot: Spot, place?: Point) => {
    if (spot.kind === 'region') return adopt(capsule, spot.id);
    const { activeRegionId, selectPanel } = useAppStore.getState();
    selectPanel('graph');
    return adopt(capsule, activeRegionId!, place);
  }));

  return { ask, adopt, drag, locate, landedId };
}
