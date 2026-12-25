import { useEffect, useRef, useState } from 'react';
import { errorText, getLayout, getNodes, getRegions } from '../shared/api';
import { settled } from '../shared/pending';
import { rememberedNode, useAppStore } from '../shared/store';
import type { ConversationNode, LayoutPosition, Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { NodeMap } from './drawn';

export const indexed = (nodes: ConversationNode[]): NodeMap => Object.fromEntries(nodes.map((node) => [node.id, node]));

const activeAt = (region: Region) => region.lastActiveAt ?? region.createdAt;
export const byActivity = (regions: Region[]) => [...regions].sort((a, b) => activeAt(b).localeCompare(activeAt(a)));

const without = <T,>(map: Record<string, T>, ids: Set<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(map).filter(([id]) => !ids.has(id)));

/** 区域、节点和坐标：从后端读，以及“界面先变、后台再存、没存成就退回去”共用的那几步。怎么改在 useRegions、useNodeChanges、usePlaces 里。 */
export function useRegionMap(openNode: (nodeId: string) => void, onError: (message: string) => void) {
  const selectRegion = useAppStore((state) => state.selectRegion);
  const [regions, setRegions] = useState<Region[]>([]);
  const [nodes, setNodes] = useState<NodeMap>({});
  const [positions, setPositions] = useState<LayoutPosition[]>([]);
  const [regionsLoading, setRegionsLoading] = useState(true);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [regionError, setRegionError] = useState('');
  const [nodeError, setNodeError] = useState('');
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

  /** 打开刚画出来的区域：后台还没有它，不去读。 */
  const showNew = useEvent((region: Region, root: ConversationNode) => {
    opened.current += 1;
    selectRegion(region.id);
    setNodes(indexed([root]));
    setPositions([]);
    setNodeError('');
    setNodesLoading(false);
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

  /** 界面刚改过。正在读的那份就旧了，要重读。 */
  const touched = useEvent(() => { changes.current += 1; });

  /** 界面已经变了，等后台存。返回有没有存成；没存成先退回去，再说原因。 */
  const saved = useEvent(async (work: Promise<unknown>, undo: () => void, fallback: string): Promise<boolean> => {
    touched();
    try {
      await work;
      return true;
    } catch (error) {
      undo();
      onError(errorText(error, fallback));
      return false;
    } finally {
      touched();
    }
  });
  const add = useEvent((list: ConversationNode[]) => setNodes((current) => ({ ...current, ...indexed(list) })));
  /** 收回画出来的节点；人正停在上面，就回到 back。 */
  const takeBack = useEvent((ids: Set<string>, back?: string) => {
    setNodes((current) => without(current, ids));
    setPositions((current) => current.filter((item) => !ids.has(item.nodeId)));
    const { activeNodeId } = useAppStore.getState();
    if (activeNodeId && ids.has(activeNodeId) && back) openNode(back);
  });

  return {
    regions, setRegions, nodes, setNodes, positions, setPositions, regionsLoading, nodesLoading, regionError, nodeError,
    load, refresh, openRegion, showNew, closeRegion, touched, saved, add, takeBack, openNode, onError,
  };
}

export type RegionMap = ReturnType<typeof useRegionMap>;
