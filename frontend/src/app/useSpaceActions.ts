import { useEffect, useMemo, useRef, useState } from 'react';
import { clearSpot, GAP, NODE_SIZE, placeNodes, type Point } from '../features/graph/layout';
import type { MeetRules } from '../features/merge/useMeet';
import { canDetach, canShift, dragOrders, groupBySpace, latestMove, matches, PARKED_PARENT, pose, reverse, whyParent } from '../features/space/model';
import { useNodeDrag } from '../features/space/useNodeDrag';
import type { DropTarget } from '../features/space/targets';
import { errorText } from '../shared/api';
import type { ConversationNode, Placement, Pose, Region, SpaceMove } from '../shared/types';
import { isComposingKey } from '../shared/keyboard';
import { useAppStore } from '../shared/store';
import { LEAF_ONLY, structuralMove } from '../shared/structureGuard';
import { useEvent } from '../shared/useEvent';
import type { useCapsuleFlow } from './useCapsuleFlow';
import type { MoveLog } from './useMoveLog';
import type { Workspace } from './useWorkspace';

interface Options {
  workspace: Workspace;
  meet: MeetRules;
  region?: Region;
  nodes: Record<string, ConversationNode>;
  capsules: ConversationNode[];
  flow: Omit<ReturnType<typeof useCapsuleFlow>, 'drag'>;
  log: MoveLog;
  onError: (text: string) => void;
}

interface ActionMenu extends Point {
  id: string;
  otherId?: string;
}

export function useSpaceActions({ workspace, region, nodes, capsules, flow, log, meet, onError }: Options) {
  const spaces = useMemo(() => groupBySpace(nodes), [nodes]);
  const [menu, setMenu] = useState<ActionMenu | null>(null);
  const [blocked, setBlocked] = useState<{ id: string; message: string } | null>(null);
  const busy = useRef(false);
  const close = useEvent(() => setMenu(null));
  useEffect(() => {
    close();
    setBlocked(null);
    log.dismiss();
  }, [region?.id, close, log.dismiss]);

  const showMenu = useEvent((id: string, at: Point, otherId?: string) => {
    setMenu({ ...at, id, otherId });
  });
  const latest = latestMove(log.history, log.notice, region?.id);
  const undoBlocked = latest?.kind === 'adopt' ? spaces.parents.has(latest.node.id)
    : latest?.kind === 'move' && structuralMove(latest.change) && spaces.parents.has(latest.change.nodeId);

  const shift = useEvent(async (node: ConversationNode, next: Partial<Pose>, label: string) => {
    if (!region || node.regionId !== region.id || !workspace.nodes[node.id]) return;
    const before = pose(node, workspace.positions);
    const after = { ...before, ...next };
    if (matches(before, after)) return;
    const change: SpaceMove = {
      regionId: node.regionId, nodeId: node.id, adoption: node.adoptionVersion ?? null, before, after,
      expectedEntry: before.parent !== after.parent ? region.rootNodeId : undefined,
    };
    const receipt = await workspace.shift(change);
    if (receipt) log.remember({ kind: 'move', label, ...receipt });
  });

  const move = useEvent((id: string, placement: Placement, at?: Point) => {
    close();
    const owner = spaces.owners.get(id);
    const node = nodes[id];
    if (!node) return;
    if (owner && owner !== id) return onError(PARKED_PARENT);
    if (placement !== node.placement && spaces.parents.has(id)) return onError(LEAF_ONLY);
    if (node.virtual && placement !== node.placement) {
      onError('待探索方向跟随上层移动，确认后才能单独收起');
      return;
    }
    const point = at && { x: at.x, y: at.y };
    const label = placement === 'independent' ? '已移入自由区' : owner ? '已回到图谱' : '已调整位置';
    void shift(node, point ? { placement, point } : { placement }, label);
  });

  const connect = useEvent((childId: string, parentId: string | null) => {
    close();
    const child = nodes[childId];
    if (!child) return;
    if (spaces.parents.has(childId)) return onError(LEAF_ONLY);
    if (!parentId) {
      if (!canDetach(child)) return onError('保留原分支和来源回答');
      void shift(child, { parent: null }, '已成为独立思路');
      return;
    }
    const reason = whyParent(spaces.onMap, childId, parentId, spaces.parents);
    if (reason) return onError(reason);
    // 在目标上方或下方松手时，原有对话与其它节点的手动坐标都保留。
    const placed = placeNodes(Object.values(spaces.onMap), workspace.positions);
    const parent = placed.get(parentId);
    placed.delete(child.id);
    const point = parent
      ? clearSpot({ x: parent.x, y: parent.y + NODE_SIZE.height + GAP.y }, placed.values())
      : null;
    void shift(child, { parent: parentId, point }, '已调整层级，原对话各自保留');
  });

  const restoreCapsule = useEvent(async (node: ConversationNode, undo: boolean = false) => {
    close();
    if (spaces.parents.has(node.id)) {
      onError(LEAF_ONLY);
      return false;
    }
    if (!node.adoptionVersion) {
      setBlocked({ id: node.id, message: '这条思路没有可核对的胶囊来源' });
      return false;
    }
    try {
      await flow.withdraw(node, crypto.randomUUID(), undo);
      return true;
    } catch (error) {
      const message = errorText(error, '暂时无法退回，请重试');
      if (useAppStore.getState().activeRegionId === node.regionId) setBlocked({ id: node.id, message });
      else onError(message);
      return false;
    }
  });

  const adopt = useEvent((capsule: ConversationNode, placement: Placement) => {
    close();
    if (region) flow.adopt(capsule, region.id, undefined, false, placement).land();
  });

  const undo = useEvent(async () => {
    if (!latest || busy.current) return;
    close();
    if (undoBlocked) return onError(LEAF_ONLY);
    busy.current = true;
    try {
      if (latest.kind === 'adopt') {
        const node = nodes[latest.node.id] ?? latest.node;
        if (node.adoptionVersion === latest.node.adoptionVersion && !await restoreCapsule(node, true)) return;
      } else if (latest.kind === 'return') {
        const current = capsules.find(item => item.id === latest.node.id);
        if (!current || current.createdAt !== latest.capsule.createdAt || current.rounds !== latest.capsule.rounds ||
          current.lastActiveAt !== latest.capsule.lastActiveAt) {
          onError('这条胶囊已变化，请直接拖动最新的对话');
        } else {
          // 需要再次确认参考权限、取消或未存成时，都还可以重试撤销。
          const restore = flow.adopt(current, latest.node.regionId, latest.at, false, latest.node.placement,
            () => log.forget(latest));
          restore.land();
          await restore.saved;
          return;
        }
      } else {
        const change = reverse(latest.change, latest.entry);
        if (!region || !canShift(workspace.nodes, workspace.positions, region, change)) {
          onError('节点已移动或收纳记录已改变，保留最新状态');
        } else if (!await workspace.shift(change)) return;
      }
      log.forget(latest);
    } finally {
      busy.current = false;
    }
  });
  useEffect(() => {
    if (!latest || blocked || flow.transfer) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.shiftKey || event.altKey || isComposingKey(event) ||
        !((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z')) return;
      const target = event.target;
      if (target instanceof Element && target.closest(
        'input, textarea, select, dialog, [contenteditable], [role=textbox], .interactive-board, .app-shell.dragging, .replay',
      )) return;
      event.preventDefault();
      void undo();
    };
    window.addEventListener('keydown', keyDown);
    return () => window.removeEventListener('keydown', keyDown);
  }, [latest, undo, blocked, flow.transfer]);

  const drop = useEvent((held: ConversationNode, target: DropTarget, at: Point) => {
    const node = nodes[held.id];
    if (!node || node.regionId !== held.regionId || node.adoptionVersion !== held.adoptionVersion) return;
    if (target.kind === 'capsules') {
      void restoreCapsule(node);
      return;
    }
    if (target.kind === 'shelf') return move(node.id, 'independent');
    if (!spaces.owners.has(node.id) && target.targetId && target.targetId !== node.id && spaces.onMap[target.targetId]) {
      const { above, below } = dragOrders(spaces.onMap, node.id, target.targetId, spaces.parents);
      if (above && below && meet.why(node.id, target.targetId)) {
        if (spaces.parents.has(node.id) || spaces.parents.has(target.targetId)) onError(LEAF_ONLY);
        return;
      }
      return showMenu(node.id, at, target.targetId);
    }
    const spot = target.kind === 'graph' ? flow.locate.current?.(at.x, at.y).place : undefined;
    move(node.id, 'main', spot);
  });
  const drag = useNodeDrag(region?.id ?? null, drop, spaces);
  return useMemo(() => ({
    spaces, menu, showMenu, close, drag, move, connect, adopt, restoreCapsule, blocked, setBlocked,
    undo, undoBlocked, latest, notice: latest === log.notice ? log.notice : null, dismiss: log.dismiss,
  }), [spaces, menu, showMenu, close, drag, move, connect, adopt, restoreCapsule, blocked,
    undo, undoBlocked, latest, log.notice, log.dismiss]);
}
export type SpaceActions = ReturnType<typeof useSpaceActions>;

/** 同一节点在胶囊列表、思维脉络和星图上共用选中、生成和拖放状态。 */
export interface SpaceViewProps {
  activeNodeId: string | null;
  generating: Set<string>;
  actions: SpaceActions;
  drag: ReturnType<typeof useCapsuleFlow>['drag'];
}
