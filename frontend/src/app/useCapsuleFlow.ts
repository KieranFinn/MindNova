import { useRef, useState } from 'react';
import { useCapsuleDrag, type Spot } from '../features/capsule/useCapsuleDrag';
import type { Locate } from '../features/graph/GraphView';
import type { Point } from '../features/graph/layout';
import { getCapsules, isLost, returnCapsule } from '../shared/api';
import { useAppStore } from '../shared/store';
import { shortTitle } from '../shared/text';
import type { MoveRecord } from '../features/space/model';
import type { ConversationNode, Placement, ReferenceChoice } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { useCapsules } from './useCapsules';
import type { Workspace } from './useWorkspace';

interface CapsuleFlowOptions {
  remember: (entry: MoveRecord) => void;
  box: Pick<ReturnType<typeof useCapsules>, 'add' | 'adopt' | 'restore' | 'refresh'>;
  workspace: Workspace;
  openCapsule: (capsuleId: string) => void;
  /** 打开着的胶囊没了，回到区域里。 */
  leaveCapsule: (capsuleId: string) => void;
  send: (nodeId: string, content: string, requestId?: string, picked?: ReferenceChoice) => Promise<void>;
  latestCapsule: (held: ConversationNode) => ConversationNode;
  referenceState: (nodeId: string) => 'reading' | 'used' | undefined;
  onError: (message: string) => void;
  forget: (nodeIds: string[]) => void;
}

/** 灵感胶囊和别处的来往：记下就问，拖进区域或图谱就变成那里的节点。 */
export function useCapsuleFlow({ remember, box, workspace, openCapsule, leaveCapsule, send, forget, latestCapsule, referenceState, onError }: CapsuleFlowOptions) {
  // 图谱告诉拖动的手：松在这里会落到哪个空位
  const locate = useRef<Locate | null>(null);
  const [landedId, setLandedId] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<{ capsule: ConversationNode; regionId: string; place?: Point; placement: Placement; restored?: () => void }>();

  /** 返回有没有记成；没记成，输入框会把字还回来。 */
  const ask = useEvent(async (question: string, picked?: ReferenceChoice) => {
    const { capsule, saved } = box.add(shortTitle(question), picked);
    openCapsule(capsule.id);
    if (!picked) void send(capsule.id, question);
    const ok = await saved;
    if (ok && picked) void send(capsule.id, question, undefined, picked);
    if (!ok) {
      forget([capsule.id]);
      leaveCapsule(capsule.id);
    }
    return ok;
  });

  /** 一放手就去存；胶囊飞到了，再调 land 落进去。 */
  const adopt = useEvent((held: ConversationNode, regionId: string, place?: Point, confirmed: boolean = false,
    placement: Placement = 'main', restored?: () => void) => {
    const origin = useAppStore.getState().activeRegionId;
    const capsule = latestCapsule(held);
    const references = referenceState(capsule.id);
    if (references === 'reading') {
      onError('本轮正在参考研究区域，请等回答结束后再收纳。');
      return { land: () => undefined, saved: Promise.resolve(false) };
    }
    if ((capsule.hasReferences || references === 'used') && !confirmed) {
      setTransfer({ capsule, regionId, place, placement, restored });
      return { land: () => undefined, saved: Promise.resolve(false) };
    }
    const { saved, receipt, take } = box.adopt(capsule, regionId, place, confirmed, placement);
    let takeBack: (() => void) | null = null;
    const land = () => {
      const node = { ...latestCapsule(capsule), regionId, placement, createdAt: new Date().toISOString() };
      if (place) setLandedId(node.id);
      take();
      takeBack = workspace.receive(node, place);
      // 撤回凭证由提交时的真实步骤号给出，不能用界面猜测的编号。
      void saved.then(async (ok) => {
        if (!ok) return;
        const stored = await receipt;
        workspace.noteAdoption(stored);
        if (restored) restored();
        else remember({ kind: 'adopt', origin, node: stored, label: placement === 'independent' ? '已收进自由区' : '已收进研究区域' });
        void workspace.refresh();
      });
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
    if (!activeRegionId || (spot.regionId && spot.regionId !== activeRegionId)) {
      return { land: () => undefined, saved: Promise.resolve(false) };
    }
    if (spot.kind === 'graph') selectPanel('graph');
    return adopt(capsule, activeRegionId, place, false, spot.kind === 'shelf' ? 'independent' : 'main');
  }));

  const withdraw = useEvent(async (node: ConversationNode, requestId: string, undo: boolean = false) => {
    const point = workspace.positions.find(item => item.nodeId === node.id);
    const at = point ? { x: point.x, y: point.y } : undefined;
    const capsule = await returnCapsule(node, requestId).catch(async error => {
      // 提交成功但响应丢失时，只对照真实归属，不重复执行移动。
      if (isLost(error)) {
        const stored = await getCapsules().catch(() => []);
        const returned = stored.find(item => item.id === node.id && item.regionId === 'capsules');
        if (returned) return returned;
      }
      void workspace.refresh(true);
      void box.refresh();
      throw error;
    });
    if (!undo) remember({ kind: 'return', node, capsule, at, label: '已退回灵感胶囊 · 临时保存' });
    workspace.releaseCapsule(node);
    box.restore(capsule);
    if (useAppStore.getState().activeNodeId === node.id) openCapsule(node.id);
  });
  const confirmTransfer = useEvent(() => {
    if (transfer) adopt(transfer.capsule, transfer.regionId, transfer.place, true, transfer.placement, transfer.restored).land();
    setTransfer(undefined);
  });
  return { ask, adopt, drag, locate, landedId, withdraw, transfer, confirmTransfer, cancelTransfer: () => setTransfer(undefined) };
}
