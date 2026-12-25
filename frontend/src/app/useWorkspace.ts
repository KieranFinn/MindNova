import { useEffect, useRef, useState } from 'react';
import {
  applyAbstraction,
  confirmNode,
  createChild,
  createRoot,
  createRegion,
  deleteNode,
  deleteRegion,
  dissolveMerge,
  errorText,
  extendNode,
  getLayout,
  getNodes,
  getRegions,
  resetLayout,
  saveLayout,
  updateNode,
  updateRegion,
} from '../shared/api';
import { settled } from '../shared/pending';
import { forgetRegion, rememberedNode, useAppStore } from '../shared/store';
import type { AbstractionPreview, ConversationNode, LayoutPosition, Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { lifted, newBranch, newExtension, newNode, newRegion, type NodeMap } from './drawn';

export interface Anchor {
  nodeId: string;
  messageId: string;
}

const indexed = (nodes: ConversationNode[]): NodeMap => Object.fromEntries(nodes.map((node) => [node.id, node]));

/** 新区域的画布展开完，就把标记收掉。 */
const UNFOLD_MS = 700;

const activeAt = (region: Region) => region.lastActiveAt ?? region.createdAt;
const byActivity = (regions: Region[]) => [...regions].sort((a, b) => activeAt(b).localeCompare(activeAt(a)));

const without = <T,>(map: Record<string, T>, ids: Set<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(map).filter(([id]) => !ids.has(id)));

/**
 * 区域、节点和坐标：从后端读。改动都是点下去界面马上变，后台同时去存；没存成就退回原样，并说明原因。
 * 新建的要先发出去、再打开：发出去才登记成“正在建”，打开时就不会去读一个还不存在的节点。
 */
export function useWorkspace(openNode: (nodeId: string) => void, onError: (message: string) => void) {
  const selectRegion = useAppStore((state) => state.selectRegion);
  const [regions, setRegions] = useState<Region[]>([]);
  const [nodes, setNodes] = useState<NodeMap>({});
  const [positions, setPositions] = useState<LayoutPosition[]>([]);
  const [regionsLoading, setRegionsLoading] = useState(true);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [regionError, setRegionError] = useState('');
  const [nodeError, setNodeError] = useState('');
  const [unfoldingId, setUnfoldingId] = useState<string | null>(null);
  // 只认最后一次打开的区域：先点 A 再点 B，A 的响应后到也不会盖住 B
  const opened = useRef(0);
  const changes = useRef(0);

  const openRegion = useEvent(async (region: Region, preferredId?: string) => {
    const current = ++opened.current;
    selectRegion(region.id);
    setNodes({});
    setPositions([]);
    setNodeError('');
    setNodesLoading(true);
    try {
      const [list, layout] = await Promise.all([getNodes(region.id), getLayout(region.id)]);
      if (current !== opened.current) return;
      const next = indexed(list);
      setNodes(next);
      setPositions(layout);
      const target = [preferredId, rememberedNode(region.id), region.rootNodeId, list[0]?.id].find((id) => id && next[id]);
      if (target) openNode(target);
    } catch (error) {
      if (current === opened.current) setNodeError(errorText(error, '区域加载失败'));
    } finally {
      if (current === opened.current) setNodesLoading(false);
    }
  });

  const closeRegion = useEvent(() => {
    opened.current += 1;
    selectRegion(null);
    setNodes({});
    setPositions([]);
    setNodesLoading(false);
  });

  const load = useEvent(async () => {
    setRegionsLoading(true);
    setRegionError('');
    try {
      const list = byActivity(await getRegions());
      setRegions(list);
      const stored = useAppStore.getState().activeRegionId;
      const target = list.find((region) => region.id === stored) ?? list[0];
      if (target) void openRegion(target);
      else closeRegion();
    } catch (error) {
      setRegionError(errorText(error, '区域加载失败'));
    } finally {
      setRegionsLoading(false);
    }
  });

  useEffect(() => { void load(); }, [load]);

  /** 回答完成、知识变化之后，重新读轮次、知识数和活动时间。读不到就保持原样，下次再读。 */
  const refresh = useEvent(async (): Promise<void> => {
    await settled();
    const started = { opened: opened.current, changes: changes.current };
    const regionId = useAppStore.getState().activeRegionId;
    try {
      const [regionList, nodeList] = await Promise.all([getRegions(), regionId ? getNodes(regionId) : []]);
      // 读的途中又新建或删除过，这份就旧了，重读一次，免得把刚建的分支刷没
      if (changes.current !== started.changes) return refresh();
      setRegions(byActivity(regionList));
      if (opened.current === started.opened) setNodes(indexed(nodeList));
    } catch {
      return;
    }
  });

  /** 界面已经变了，等后台存。返回有没有存成；没存成先退回去，再说原因。 */
  const saved = async (work: Promise<unknown>, undo: () => void, fallback: string): Promise<boolean> => {
    changes.current += 1;
    try {
      await work;
      return true;
    } catch (error) {
      undo();
      onError(errorText(error, fallback));
      return false;
    } finally {
      changes.current += 1;
    }
  };
  const add = (list: ConversationNode[]) => setNodes((current) => ({ ...current, ...indexed(list) }));
  /** 收回画出来的节点；人正停在上面，就回到 back。 */
  const takeBack = (ids: Set<string>, back?: string) => {
    setNodes((current) => without(current, ids));
    setPositions((current) => current.filter((item) => !ids.has(item.nodeId)));
    const { activeNodeId } = useAppStore.getState();
    if (activeNodeId && ids.has(activeNodeId) && back) openNode(back);
  };

  const addRegion = useEvent((name: string) => {
    const region = newRegion(crypto.randomUUID(), crypto.randomUUID(), name);
    const before = regions.find((item) => item.id === useAppStore.getState().activeRegionId);
    const work = createRegion(region);
    opened.current += 1;
    setRegions((current) => byActivity([...current, region]));
    setUnfoldingId(region.id);
    selectRegion(region.id);
    setNodes(indexed([newNode(region.rootNodeId, region.id, name)]));
    setPositions([]);
    setNodeError('');
    setNodesLoading(false);
    openNode(region.rootNodeId);
    void saved(work, () => {
      forgetRegion(region.id);
      setRegions((current) => current.filter((item) => item.id !== region.id));
      if (useAppStore.getState().activeRegionId !== region.id) return;
      if (before) void openRegion(before);
      else closeRegion();
    }, `「${region.name}」没建成，请重试`);
  });
  useEffect(() => {
    if (!unfoldingId) return;
    const timer = setTimeout(() => setUnfoldingId(null), UNFOLD_MS);
    return () => clearTimeout(timer);
  }, [unfoldingId]);

  const renameRegion = useEvent(async (region: Region, name: string) => {
    const updated = await updateRegion(region.id, name);
    changes.current += 1;
    setRegions((current) => current.map((item) => (item.id === region.id ? { ...item, name: updated.name } : item)));
  });

  const removeRegion = useEvent(async (region: Region) => {
    const rest = regions.filter((item) => item.id !== region.id);
    setRegions(rest);
    if (useAppStore.getState().activeRegionId === region.id) {
      if (rest.length) void openRegion(rest[0]);
      else closeRegion();
    }
    const done = await saved(
      deleteRegion(region.id), () => setRegions((current) => byActivity([...current, region])), `「${region.name}」没删掉，请重试`,
    );
    if (done) forgetRegion(region.id);
    return done;
  });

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
    changes.current += 1;
    add([node]);
    if (place) setPositions((current) => [...current, { nodeId: node.id, ...place }]);
    return () => {
      changes.current += 1;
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
    changes.current += 1;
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

  const savePosition = useEvent(async (position: LayoutPosition) => {
    const regionId = useAppStore.getState().activeRegionId;
    if (!regionId) return;
    // 先按手放下的地方画，保存失败再把这一个退回去
    const put = (next?: LayoutPosition) => setPositions((current) => [
      ...current.filter((item) => item.nodeId !== position.nodeId), ...(next ? [next] : []),
    ]);
    const before = positions.find((item) => item.nodeId === position.nodeId);
    put(position);
    try {
      await saveLayout(regionId, [position]);
    } catch (error) {
      put(before);
      throw error;
    }
  });

  const tidy = useEvent(async () => {
    const regionId = useAppStore.getState().activeRegionId;
    if (!regionId) return;
    const before = positions;
    setPositions([]);
    try {
      await resetLayout(regionId);
    } catch (error) {
      if (useAppStore.getState().activeRegionId === regionId) setPositions(before);
      throw error;
    }
  });

  return {
    regions, nodes, positions, regionsLoading, nodesLoading, regionError, nodeError, unfoldingId,
    load, refresh, openRegion, addRegion, renameRegion, removeRegion,
    addChild, extend, release, addRoot, adopt, receive, confirmVirtual, renameNode, removeNodes, savePosition, tidy,
  };
}
