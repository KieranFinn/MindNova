import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  applyAbstraction,
  confirmNode,
  createChild,
  createRoot,
  createRegion,
  deleteNode,
  deleteRegion,
  errorText,
  getLayout,
  getNodes,
  getRegions,
  resetLayout,
  saveLayout,
  updateNode,
  updateRegion,
} from '../shared/api';
import { forgetRegion, rememberedNode, useAppStore } from '../shared/store';
import type { ConversationNode, LayoutPosition, Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';

export interface Anchor {
  nodeId: string;
  messageId: string;
}

type NodeMap = Record<string, ConversationNode>;

const indexed = (nodes: ConversationNode[]): NodeMap => Object.fromEntries(nodes.map((node) => [node.id, node]));

/** 新区域的画布展开、起点绽开，一共这么久；放完就把标记收掉。 */
const UNFOLD_MS = 1600;

const activeAt = (region: Region) => region.lastActiveAt ?? region.createdAt;
const byActivity = (regions: Region[]) => [...regions].sort((a, b) => activeAt(b).localeCompare(activeAt(a)));

/** 区域、节点和坐标：从后端读，改动成功后再合并到界面。 */
export function useWorkspace(openNode: (nodeId: string) => void) {
  const selectRegion = useAppStore((state) => state.selectRegion);
  const selectNode = useAppStore((state) => state.selectNode);
  const [regions, setRegions] = useState<Region[]>([]);
  const [nodes, setNodes] = useState<NodeMap>({});
  const [positions, setPositions] = useState<LayoutPosition[]>([]);
  const [regionsLoading, setRegionsLoading] = useState(true);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [regionError, setRegionError] = useState('');
  const [nodeError, setNodeError] = useState('');
  const [growingId, setGrowingId] = useState<string | null>(null);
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

  const addRegion = useEvent(async (name: string) => {
    const region = await createRegion(name);
    changes.current += 1;
    setRegions((current) => byActivity([...current, region]));
    setUnfoldingId(region.id);
    await openRegion(region);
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
    await deleteRegion(region.id);
    changes.current += 1;
    forgetRegion(region.id);
    const rest = regions.filter((item) => item.id !== region.id);
    setRegions(rest);
    if (useAppStore.getState().activeRegionId !== region.id) return;
    if (rest.length) await openRegion(rest[0]);
    else closeRegion();
  });

  const addChild = useEvent(async (anchor: Anchor, title: string) => {
    setGrowingId(anchor.nodeId); // 从点下去的那一刻起，图谱上的父节点就开始往下伸
    const child = await createChild(anchor.nodeId, title, anchor.messageId).finally(() => setGrowingId(null));
    changes.current += 1;
    // 创建期间可能已经切到别的区域，那边的树里不能混进这个节点
    setNodes((current) => (current[anchor.nodeId] ? { ...current, [child.id]: child } : current));
    return child;
  });

  const addRoot = useEvent(async (region: Region, title: string) => {
    const root = await createRoot(region.id, title);
    changes.current += 1;
    if (useAppStore.getState().activeRegionId !== region.id) return;
    setNodes((current) => ({ ...current, [root.id]: root }));
    openNode(root.id);
  });

  const adopt = useEvent(async (region: Region, draftId: string) => {
    const parent = await applyAbstraction(region.id, draftId).catch((error) => {
      if (error instanceof ApiError && error.status === 409) void refresh();
      throw error;
    });
    changes.current += 1;
    setRegions((current) => current.map((item) => item.id === region.id
      ? { ...item, rootNodeId: parent.id } : item));
    if (useAppStore.getState().activeRegionId !== region.id) return;
    // 层数、同级候选和坐标以引擎保存的完整图谱为准。不先清空，图谱才能从原来的样子长成新的样子。
    const current = ++opened.current;
    try {
      const [list, layout] = await Promise.all([getNodes(region.id), getLayout(region.id)]);
      if (current !== opened.current) return;
      setNodes(indexed(list));
      setPositions(layout);
      setNodesLoading(false);
      openNode(parent.id);
    } catch {
      if (current === opened.current) await openRegion({ ...region, rootNodeId: parent.id }, parent.id);
    }
  });

  /** 灵感胶囊放进了打开着的区域。 */
  const receive = useEvent((node: ConversationNode, place?: { x: number; y: number }) => {
    if (useAppStore.getState().activeRegionId !== node.regionId) return;
    changes.current += 1;
    setNodes((current) => ({ ...current, [node.id]: node }));
    if (place) setPositions((current) => [...current, { nodeId: node.id, ...place }]);
  });

  const confirmVirtual = useEvent(async (node: ConversationNode) => {
    const updated = await confirmNode(node.id);
    changes.current += 1;
    setNodes((current) => (current[node.id]
      ? { ...current, [node.id]: {
        ...current[node.id], virtual: updated.virtual, suggestedQuestion: updated.suggestedQuestion,
      } }
      : current));
  });

  const renameNode = useEvent(async (node: ConversationNode, title: string) => {
    const updated = await updateNode(node.id, title);
    changes.current += 1;
    setNodes((current) => (current[node.id]
      ? { ...current, [node.id]: { ...current[node.id], title: updated.title } }
      : current));
  });

  const removeNodes = useEvent(async (node: ConversationNode, subtree: Set<string>) => {
    await deleteNode(node.id);
    changes.current += 1;
    setNodes((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !subtree.has(id))));
    setPositions((current) => current.filter((item) => !subtree.has(item.nodeId)));
    const nextRoot = Object.values(nodes).find((item) => !item.parentId && !subtree.has(item.id));
    if (!node.parentId && nextRoot) {
      setRegions((current) => current.map((region) => region.rootNodeId === node.id
        ? { ...region, rootNodeId: nextRoot.id } : region));
    }
    const { activeNodeId } = useAppStore.getState();
    if (activeNodeId && subtree.has(activeNodeId)) {
      const target = node.parentId ?? nextRoot?.id;
      if (target) openNode(target);
      else selectNode(null);
    }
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
    await resetLayout(regionId);
    if (useAppStore.getState().activeRegionId === regionId) setPositions([]);
  });

  return {
    regions, nodes, positions, regionsLoading, nodesLoading, regionError, nodeError, growingId, unfoldingId,
    load, refresh, openRegion, addRegion, renameRegion, removeRegion,
    addChild, addRoot, adopt, receive, confirmVirtual, renameNode, removeNodes, savePosition, tidy,
  };
}
