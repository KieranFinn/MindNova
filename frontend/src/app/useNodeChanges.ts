import {
  applyAbstraction, confirmNode, createChild, createRoot, deleteNode, dissolveMerge, extendNode, updateNode,
} from '../shared/api';
import { rememberedNode, rememberNode, useAppStore } from '../shared/store';
import { LEAF_ONLY, parentIds } from '../shared/structureGuard';
import type { AbstractionPreview, Anchor, ConversationNode, Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { lifted, newBranch, newExtension, newNode, undoLift } from './drawn';
import { indexed, type RegionMap } from './useRegionMap';

/**
 * 分支、延伸、起点、抽象、确认、改名、删除、消解：点下去图上马上变，后台同时去存。
 * 新建的要先发出去、再打开：发出去才登记成“正在建”，打开时就不会去读一个还不存在的节点。
 */
export function useNodeChanges({ nodes, setNodes, positions, setPositions, setRegions, refresh, touched, saved, add, takeBack, openNode, onError }: RegionMap,
  restoreCapsule: (id: string) => boolean) {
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
    (child) => createChild(child, anchor.messageId, anchor.selection),
  ));
  /** 延伸：也是分支，另外连一条线说明参考了谁。 */
  const extend = useEvent((anchor: Anchor, title: string, referenceId: string) => {
    const parents = parentIds(nodes);
    if (parents.has(anchor.nodeId) || parents.has(referenceId)) {
      onError(LEAF_ONLY);
      return null;
    }
    return grow(anchor,
      (parent) => newExtension(crypto.randomUUID(), parent, anchor.messageId, title, referenceId),
      (child) => extendNode(child, anchor.messageId, referenceId));
  });

  /** 消解融合：两个来源马上能继续聊。 */
  const release = useEvent((mergeId: string) => {
    const list = Object.values(nodes);
    const held = list.filter((node) => node.lockedBy === mergeId);
    const result = list.find((node) => node.mergeId === mergeId);
    if (!held.length) return Promise.resolve(true);
    // 历史融合可能锁住一对祖孙。只校验结果，释放来源不会移动它们的归属。
    if (result && parentIds(nodes).has(result.id)) {
      onError(LEAF_ONLY);
      return Promise.resolve(false);
    }
    const hold = (lockedBy: string | null) => setNodes((current) => ({
      ...current, ...indexed(held.filter((node) => current[node.id]).map((node) => ({ ...current[node.id], lockedBy }))),
    }));
    hold(null);
    const touches = [...held, ...(result ? [result] : [])].map((node) => node.id);
    return saved(dissolveMerge(held[0].regionId, mergeId, touches), () => hold(mergeId), '没有消解成，请重试');
  });

  /** 只有还停在刚画出的节点上才回到原处，不能抢走用户在等待时选中的对话。 */
  const backFrom = (region: Region, pending: string[]) => {
    const back = useAppStore.getState().activeNodeId;
    const previous = rememberedNode(region.id);
    return () => {
      const here = useAppStore.getState();
      if (here.activeRegionId !== region.id) return;
      // 如果期间点进胶囊，也要清除记在区域里的临时编号。
      const last = rememberedNode(region.id);
      if (last && pending.includes(last)) rememberNode(region.id, previous);
      if (!here.activeNodeId || !pending.includes(here.activeNodeId)) return;
      if (back && !nodes[back] && restoreCapsule(back)) return;
      openNode(back && nodes[back] ? back : region.rootNodeId);
    };
  };

  const addRoot = useEvent((region: Region, title: string) => {
    const root = newNode(crypto.randomUUID(), region.id, title);
    const back = backFrom(region, [root.id]);
    const work = createRoot(root);
    add([root]);
    openNode(root.id);
    const ready = saved(work, () => {
      takeBack(new Set([root.id]));
      back();
    }, '起点没建成，请重试');
    return { root,ready };
  });

  const adopt = useEvent(async (region: Region, preview: AbstractionPreview) => {
    const parents = parentIds(nodes);
    if (Object.values(nodes).some(node => !node.parentId && parents.has(node.id))) return onError(LEAF_ONLY);
    const before = nodes;
    const [parentId] = preview.nodeIds;
    const back = backFrom(region, preview.nodeIds);
    const work = applyAbstraction(region.id, preview);
    const rootAt = (rootNodeId: string) => setRegions((current) => current.map((item) => (
      item.id === region.id ? { ...item, rootNodeId } : item)));
    rootAt(parentId);
    setNodes(lifted(before, region.id, preview));
    openNode(parentId);
    await saved(work, () => {
      rootAt(region.rootNodeId);
      if (useAppStore.getState().activeRegionId !== region.id) return;
      setNodes(current => undoLift(current, before, preview.nodeIds));
      back();
    }, '归纳没有保存，请重试');
    // 其他窗口可能改过结构，重新读取已提交的快照。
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

  const renameNode = useEvent(async (node: ConversationNode, title: string) => {
    const updated = await updateNode(node.id, title);
    touched();
    setNodes((current) => (current[node.id]
      ? { ...current, [node.id]: { ...current[node.id], title: updated.title } }
      : current));
  });

  const removeNode = useEvent(async (node: ConversationNode) => {
    const gone = nodes[node.id];
    if (!gone || parentIds(nodes).has(node.id)) {
      onError(gone ? LEAF_ONLY : '这个节点不在了');
      return false;
    }
    const places = positions.filter((item) => item.nodeId === node.id);
    const nextRoot = Object.values(nodes).find((item) => !item.parentId && item.id !== node.id);
    const swapRoot = (from: string, to: string) => setRegions((current) => current.map((region) => (
      region.rootNodeId === from ? { ...region, rootNodeId: to } : region)));
    if (!node.parentId && nextRoot) swapRoot(node.id, nextRoot.id);
    takeBack(new Set([node.id]), node.parentId ?? nextRoot?.id);
    const done = await saved(deleteNode(node), () => {
      if (!node.parentId && nextRoot) swapRoot(nextRoot.id, node.id);
      if (useAppStore.getState().activeRegionId !== node.regionId) return;
      add([gone]);
      setPositions((current) => [...current, ...places]);
    }, `「${node.title}」没删掉，请重试`);
    // 删除落盘后再清理其他节点的来源。失败回滚时原来的连线仍然在。
    if (done && useAppStore.getState().activeRegionId === node.regionId) {
      setNodes((current) => {
        const affected = Object.values(current).filter((item) => item.sources.some((link) => link.sourceId === node.id));
        return affected.length ? { ...current, ...indexed(affected.map((item) => ({
          ...item, sources: item.sources.filter((link) => link.sourceId !== node.id),
        }))) } : current;
      });
    }
    return done;
  });

  /** 胶囊已在引擎里撤回。此处只移出当前区域，保留对话和草稿。 */
  const releaseCapsule = useEvent((node: ConversationNode) => {
    if (useAppStore.getState().activeRegionId !== node.regionId) return;
    touched();
    takeBack(new Set([node.id]));
    void refresh();
  });

  return { addChild, extend, release, addRoot, adopt, receive, releaseCapsule, confirmVirtual, renameNode, removeNode };
}
