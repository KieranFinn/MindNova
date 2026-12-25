import {
  applyAbstraction, confirmNode, createChild, createRoot, deleteNode, dissolveMerge, extendNode, placeNode, saveLayout, updateNode,
} from '../shared/api';
import { useAppStore } from '../shared/store';
import type { AbstractionPreview, Anchor, ConversationNode, Placement, Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { lifted, newBranch, newExtension, newNode } from './drawn';
import { indexed, type RegionMap } from './useRegionMap';

/**
 * 分支、延伸、起点、抽象、确认、改名、删除、消解：点下去图上马上变，后台同时去存。
 * 新建的要先发出去、再打开：发出去才登记成“正在建”，打开时就不会去读一个还不存在的节点。
 */
export function useNodeChanges({ nodes, setNodes, positions, setPositions, setRegions, refresh, touched, saved, add, takeBack, openNode, onError }: RegionMap) {
  /** 从一条回答分出去。节点马上就在，返回的 saved 说后台有没有建成。 */
  const grow = (anchor: Anchor, draw: (parent: ConversationNode) => ConversationNode, save: (child: ConversationNode) => Promise<unknown>) => {
    const parent = nodes[anchor.nodeId];
    if (!parent) {
      onError('这条回答所在的节点不在了，可能已被删除');
      return null;
    }
    const child = draw(parent);
    add([child]);
    return { child, saved: saved(save(child), () => takeBack(new Set([child.id]), parent.id), '分支没建成，请重试') };
  };
  const addChild = useEvent((anchor: Anchor, title: string) => grow(
    anchor,
    (parent) => newBranch(crypto.randomUUID(), parent, anchor.messageId, title),
    (child) => createChild(child, anchor.messageId),
  ));
  /** 延伸：也是分支，另外连一条线说明参考了谁。 */
  const extend = useEvent((anchor: Anchor, title: string, referenceId: string) => grow(
    anchor,
    (parent) => newExtension(crypto.randomUUID(), parent, anchor.messageId, title, referenceId),
    (child) => extendNode(child, anchor.messageId, referenceId),
  ));

  /** 消解融合：两个来源马上能继续聊。 */
  const release = useEvent((mergeId: string) => {
    const list = Object.values(nodes);
    const held = list.filter((node) => node.lockedBy === mergeId);
    const result = list.find((node) => node.mergeId === mergeId);
    if (!held.length) return Promise.resolve(true);
    const hold = (lockedBy: string | null) => setNodes((current) => ({
      ...current, ...indexed(held.filter((node) => current[node.id]).map((node) => ({ ...current[node.id], lockedBy }))),
    }));
    hold(null);
    const touches = [...held, ...(result ? [result] : [])].map((node) => node.id);
    return saved(dissolveMerge(held[0].regionId, mergeId, touches), () => hold(mergeId), '没有消解成，请重试');
  });

  const addRoot = useEvent((region: Region, title: string) => {
    const root = newNode(crypto.randomUUID(), region.id, title);
    const back = useAppStore.getState().activeNodeId ?? region.rootNodeId;
    const work = createRoot(root);
    add([root]);
    openNode(root.id);
    void saved(work, () => takeBack(new Set([root.id]), back), '起点没建成，请重试');
  });

  const adopt = useEvent(async (region: Region, preview: AbstractionPreview) => {
    const before = nodes;
    const [parentId] = preview.nodeIds;
    const back = useAppStore.getState().activeNodeId ?? region.rootNodeId;
    const work = applyAbstraction(region.id, preview);
    const rootAt = (rootNodeId: string) => setRegions((current) => current.map((item) => (
      item.id === region.id ? { ...item, rootNodeId } : item)));
    rootAt(parentId);
    setNodes(lifted(before, region.id, preview));
    openNode(parentId);
    await saved(work, () => {
      rootAt(region.rootNodeId);
      if (useAppStore.getState().activeRegionId !== region.id) return;
      setNodes(before);
      openNode(before[back] ? back : region.rootNodeId);
    }, '抽象没有保存，请重试');
    // 预设提问由后台来写；没存成多半是别处改过，也要读一次新的
    void refresh();
  });

  /** 灵感胶囊落进了打开着的区域。返回怎样收回去。 */
  const receive = useEvent((node: ConversationNode, place?: { x: number; y: number }) => {
    if (useAppStore.getState().activeRegionId !== node.regionId) return () => undefined;
    touched();
    add([node]);
    if (place) setPositions((current) => [...current, { nodeId: node.id, ...place }]);
    return () => {
      touched();
      takeBack(new Set([node.id]));
    };
  });

  const confirmVirtual = useEvent((node: ConversationNode) => {
    const set = (change: Partial<ConversationNode>) => setNodes((current) => (
      current[node.id] ? { ...current, [node.id]: { ...current[node.id], ...change } } : current));
    set({ virtual: false, suggestedQuestion: null });
    void saved(confirmNode(node), () => set({ virtual: true, suggestedQuestion: node.suggestedQuestion }), '关联没有确认成，请重试');
  });

  /** 放到独立区，或者放回来。at 是拖出来放手的地方。 */
  const place = useEvent((nodeIds: string[], to: Placement, at?: { x: number; y: number }) => {
    const list = nodeIds.map((id) => nodes[id]).filter((node) => node && node.placement !== to);
    if (!list.length) return;
    const put = (placement: Placement) => setNodes((current) => ({
      ...current, ...indexed(list.filter((node) => current[node.id]).map((node) => ({ ...current[node.id], placement }))),
    }));
    const places = positions;
    const [first] = list;
    put(to);
    if (at) setPositions((current) => [...current.filter((item) => item.nodeId !== first.id), { nodeId: first.id, ...at }]);
    void saved((async () => {
      for (const node of list) await placeNode(node.id, node.regionId, to);
      if (at) await saveLayout(first.regionId, [{ nodeId: first.id, ...at }]);
    })(), () => {
      put(to === 'main' ? 'independent' : 'main');
      if (at) setPositions(places);
    }, '没有放成，请重试');
  });

  const renameNode = useEvent(async (node: ConversationNode, title: string) => {
    const updated = await updateNode(node.id, title);
    touched();
    setNodes((current) => (current[node.id]
      ? { ...current, [node.id]: { ...current[node.id], title: updated.title } }
      : current));
  });

  const removeNodes = useEvent((node: ConversationNode, subtree: Set<string>) => {
    const gone = Object.values(nodes).filter((item) => subtree.has(item.id));
    const places = positions.filter((item) => subtree.has(item.nodeId));
    const nextRoot = Object.values(nodes).find((item) => !item.parentId && !subtree.has(item.id));
    const swapRoot = (from: string, to: string) => setRegions((current) => current.map((region) => (
      region.rootNodeId === from ? { ...region, rootNodeId: to } : region)));
    if (!node.parentId && nextRoot) swapRoot(node.id, nextRoot.id);
    takeBack(subtree, node.parentId ?? nextRoot?.id);
    return saved(deleteNode(node), () => {
      if (!node.parentId && nextRoot) swapRoot(nextRoot.id, node.id);
      if (useAppStore.getState().activeRegionId !== node.regionId) return;
      add(gone);
      setPositions((current) => [...current, ...places]);
    }, `「${node.title}」没删掉，请重试`);
  });

  return { addChild, extend, release, addRoot, adopt, receive, confirmVirtual, place, renameNode, removeNodes };
}
