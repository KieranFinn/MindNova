import { useEffect, useRef, useState } from 'react';
import { retainRows, without } from '../shared/retain';
import { errorText, getLayout, getNodes, getRegions } from '../shared/api';
import { leavingPage, readAfterReload, rememberSaving, settled } from '../shared/pending';
import { rememberedNode, useAppStore } from '../shared/store';
import type { ConversationNode, LayoutPosition, Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { NodeMap } from './drawn';
import type { SearchTarget } from '../features/conversation/searchTarget';

export const indexed = (nodes: ConversationNode[]): NodeMap => Object.fromEntries(nodes.map((node) => [node.id, node]));

const activeAt = (region: Region) => region.lastActiveAt ?? region.createdAt;
export const byActivity = (regions: Region[]) => [...regions].sort((a, b) => activeAt(b).localeCompare(activeAt(a)));

/** 区域、节点和坐标：从后端读，以及“界面先变、后台再存、没存成就退回去”共用的那几步。怎么改在 useRegions、useNodeChanges、usePlaces 里。 */
export function useRegionMap(openNode: (nodeId: string, messageId?:string, quote?:string) => void,
  restoreNode: (nodeId: string, regionId: string) => void, onError: (message: string) => void) {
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
  // 不同节点的回答可能相继完成，旧快照后到时不能把已经显示的新轮次倒回去。
  const reads = useRef({ issued: 0, shown: 0 });
  const loading = useRef(0);
  useEffect(() => {
    // 刷新时在途的响应会被浏览器打断，此时页面仍可能是 visible。
    // 旧页不能覆盖新页即将恢复的停留位置，下一页会用真实区域和节点清单核对它。
    const leave = (event: PageTransitionEvent) => {
      if (event.persisted) return;
      const { activeRegionId, activeNodeId } = useAppStore.getState();
      rememberSaving(activeRegionId, activeNodeId);
    };
    window.addEventListener('pagehide', leave, true);
    return () => window.removeEventListener('pagehide', leave, true);
  }, []);

  const openRegion = useEvent(async (region: Region, preferredId?: string, restoring = false) => {
    const current = ++opened.current;
    selectRegion(region.id);
    setNodes({});
    setPositions([]);
    setNodeError('');
    setNodesLoading(true);
    try {
      const wanted = preferredId ?? rememberedNode(region.id);
      const [list, layout] = await Promise.all([
        readAfterReload(signal => getNodes(region.id, signal), wanted, () => current === opened.current, region.id),
        getLayout(region.id),
      ]);
      if (current !== opened.current) return;
      const next = indexed(list);
      setNodes(next);
      setPositions(layout);
      const target = [preferredId, rememberedNode(region.id), region.rootNodeId, list[0]?.id].find((id) => id && next[id]);
      // 等区域载入期间用户可能先打开了临时胶囊，不能自动把它切走。
      if (target && !useAppStore.getState().activeNodeId) {
        if (restoring) restoreNode(target, region.id);
        else openNode(target);
      }
    } catch (error) {
      if (current === opened.current) setNodeError(errorText(error, '区域加载失败'));
    } finally {
      if (current === opened.current) setNodesLoading(false);
    }
  });

  /** 搜索已核实原位置。仅在数据齐备时切区，迟到的旧读取不得覆盖它。 */
  const showResult = useEvent(({node,region}:SearchTarget) => {
    if (!region) {
      if (nodes[node.id]) {
        changes.current++;
        setNodes(current=>without(current,new Set([node.id])));
      }
      return;
    }
    opened.current++;
    loading.current++;
    reads.current.shown = ++reads.current.issued;
    const same = useAppStore.getState().activeRegionId===region.id;
    if (!same) selectRegion(region.id);
    setRegions(current=>retainRows(current,byActivity(region.regions)));
    setNodes(current=>indexed(retainRows(Object.values(current),region.nodes)));
    if (!same) setPositions(region.positions);
    setRegionError('');
    setNodeError('');
    setRegionsLoading(false);
    setNodesLoading(false);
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
    const request = ++loading.current;
    const before = { opened: opened.current, active: useAppStore.getState().activeNodeId };
    setRegionsLoading(true);
    setRegionError('');
    try {
      const list = byActivity(await readAfterReload(
        getRegions, useAppStore.getState().activeRegionId,
        () => request === loading.current && before.opened === opened.current,
      ));
      if (request !== loading.current || before.opened !== opened.current) return;
      setRegions(list);
      const { activeRegionId: stored, activeNodeId, selectCapsule } = useAppStore.getState();
      const target = list.find((region) => region.id === stored) ?? list[0];
      if (target) void openRegion(target, undefined, true);
      else closeRegion();
      if (activeNodeId && activeNodeId !== before.active) selectCapsule(activeNodeId);
    } catch (error) {
      if (request === loading.current && before.opened === opened.current) setRegionError(errorText(error, '区域加载失败'));
    } finally {
      if (request === loading.current) setRegionsLoading(false);
    }
  });

  useEffect(() => { void load(); }, [load]);

  /** 先同步实际读到的完整回答数，避免稍后返回的旧清单把轮次倒回去。 */
  const noteRounds = useEvent((id: string, rounds: number) => {
    if (!nodes[id] || nodes[id].rounds >= rounds) return;
    changes.current += 1;
    setNodes(current => !current[id] || current[id].rounds >= rounds
      ? current : { ...current, [id]: { ...current[id], rounds } });
  });

  /** 只更新这次收纳的凭证和轮次。回执晚到时保留后来的改名、撤回和其他编辑。 */
  const noteAdoption = useEvent((receipt: ConversationNode) => {
    if (useAppStore.getState().activeRegionId !== receipt.regionId) return;
    changes.current += 1;
    setNodes(current => {
      const node = current[receipt.id];
      if (!node || (node.adoptionVersion ?? 0) > (receipt.adoptionVersion ?? 0)) return current;
      return { ...current, [node.id]: { ...node, adoptionVersion: receipt.adoptionVersion,
        rounds: Math.max(node.rounds, receipt.rounds), hasReferences: receipt.hasReferences } };
    });
  });

  /** 重新读取轮次和活动时间。读不到就保持原样，下次再读。 */
  const refresh = useEvent(async (layout: boolean = false): Promise<void> => {
    await settled();
    const order = ++reads.current.issued;
    const started = { opened: opened.current, changes: changes.current };
    const regionId = useAppStore.getState().activeRegionId;
    try {
      const [regionList, nodeList, points] = await Promise.all([
        getRegions(), regionId ? getNodes(regionId) : [], layout && regionId ? getLayout(regionId) : undefined,
      ]);
      if (order < reads.current.shown) return;
      reads.current.shown = order;
      // 读的途中又新建或删除过，这份就旧了，重读一次，免得把刚建的分支刷没
      if (changes.current !== started.changes) return refresh(layout);
      setRegions(old => retainRows(old, byActivity(regionList)));
      if (opened.current === started.opened) {
        setNodes(current => {
          const before = Object.values(current);
          const rows = retainRows(before, nodeList);
          return rows === before ? current : indexed(rows);
        });
        if (points) setPositions(old => retainRows(old, points));
      }
    } catch {
      return;
    }
  });

  useEffect(() => {
    const recheck = () => { void refresh(); };
    window.addEventListener('mindnova:research-change', recheck);
    return () => window.removeEventListener('mindnova:research-change', recheck);
  }, [refresh]);

  /** 界面刚改过。正在读的那份就旧了，要重读。 */
  const touched = useEvent(() => { changes.current += 1; });

  /** 界面已经变了，等后台存。返回有没有存成；没存成先退回去，再说原因。 */
  const saved = useEvent(async (work: Promise<unknown>, undo: () => void, fallback: string): Promise<boolean> => {
    touched();
    try {
      await work;
      return true;
    } catch (error) {
      if (leavingPage()) return false;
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
    load, refresh, noteRounds, noteAdoption, openRegion, showResult, showNew, closeRegion, touched, saved, add, takeBack, openNode, onError,
  };
}

export type RegionMap = ReturnType<typeof useRegionMap>;
