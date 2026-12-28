import { useMemo } from 'react';
import { moveSpace, resetLayout } from '../shared/api';
import { useAppStore } from '../shared/store';
import type { LayoutPosition, SpaceMove } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { canShift, entryAfter, movedNodes, reverse } from '../features/space/model';
import { PendingPlaces } from './pendingPlaces';
import type { RegionMap } from './useRegionMap';

/** 拖动、移出自由区和层级调整沿用同一份坐标，写入失败一起回退。 */
export function usePlaces({ nodes, setNodes, positions, setPositions, regions, setRegions, saved, onError, refresh }: RegionMap) {
  const region = useAppStore(state => state.activeRegionId);
  const pending = useMemo(() => new PendingPlaces<LayoutPosition | null>(), [region]);

  function stagePoints(next: Map<string, LayoutPosition | null>) {
    const before = new Map(positions.map(point => [point.nodeId, point]));
    return pending.stage(next, id => before.get(id) ?? null, patch => {
      if (useAppStore.getState().activeRegionId !== region) return;
      // 只改这次涉及的坐标，等待期间别的节点可能已拖动、删除或刚加入。
      setPositions(current => [
        ...current.filter(item => !patch.has(item.nodeId)),
        ...[...patch.values()].filter((point): point is LayoutPosition => point !== null),
      ]);
    });
  }

  const tidy = useEvent(async () => {
    if (!region) return;
    const keys = [...positions.map(point => point.nodeId), ...pending.keys()];
    const finish = stagePoints(new Map(keys.map(id => [id, null])));
    return pending.enqueue(async () => {
      try {
        await resetLayout(region);
        finish(true);
      } catch (error) {
        finish(false);
        throw error;
      }
    });
  });

  /** 左边、画布、自由区共用一条写入。撤销必须与当前的父级、收纳批次、坐标完全相符。 */
  const shift = useEvent(async (change: SpaceMove) => {
    const { regionId, nodeId: id, before, after } = change;
    const owner = regions.find(r => r.id === regionId);
    if (!owner || regionId !== region || !canShift(nodes, positions, owner, change)) {
      onError('节点已移动或收纳记录已改变，保留最新状态');
      return null;
    }
    const entry = entryAfter(nodes, owner, change);
    const patch = (step: SpaceMove, currentEntry: string, nextEntry: string) => {
      if (useAppStore.getState().activeRegionId !== regionId) return;
      setNodes(current => movedNodes(current, step));
      if (currentEntry !== nextEntry) setRegions(current => current.map(r => (
        r.id === regionId && r.rootNodeId === currentEntry ? { ...r, rootNodeId: nextEntry } : r
      )));
    };
    const finish = stagePoints(new Map([[id, after.point ? { nodeId: id, ...after.point } : null]]));
    patch(change, owner.rootNodeId, entry);
    return pending.enqueue(async () => {
      // 整理失败时，前一帧显示的空坐标并未提交。只用本窗口上次保存的值，保留后端对并发修改的检查。
      const prior = pending.saved(id);
      const point = prior ? { x: prior.x, y: prior.y } : null;
      const changed = point?.x !== before.point?.x || point?.y !== before.point?.y;
      const keep = changed && before.point?.x === after.point?.x && before.point?.y === after.point?.y;
      const step = changed ? { ...change, before: { ...before, point }, after: keep ? { ...after, point } : after } : change;
      const ok = await saved(moveSpace(step), () => {
        patch(reverse(step, entry), entry, owner.rootNodeId);
        finish(false);
      }, '暂时无法移动，已还原原位置');
      if (ok) finish(true, keep ? new Map([[id, prior ?? null]]) : undefined);
      if (!ok || before.parent !== after.parent) void refresh(!ok);
      return ok ? { entry, change: step } : null;
    });
  });

  return { tidy, shift };
}
