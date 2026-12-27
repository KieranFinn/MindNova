import { useMemo } from 'react';
import { placeNode, resetLayout, saveLayout } from '../shared/api';
import { useAppStore } from '../shared/store';
import type { LayoutPosition, Placement } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { PendingPlaces } from './pendingPlaces';
import type { RegionMap } from './useRegionMap';

/** 手动坐标和独立区都影响节点位置，拖出独立区时需要一起保存、一起回退。 */
export function usePlaces({ nodes, setNodes, positions, setPositions, saved }: RegionMap) {
  const region = useAppStore(state => state.activeRegionId);
  const pending = useMemo(() => ({
    placement: new PendingPlaces<Placement>(),
    point: new PendingPlaces<LayoutPosition | null>(),
  }), [region]);

  function stagePoints(next: Map<string, LayoutPosition | null>) {
    const before = new Map(positions.map(point => [point.nodeId, point]));
    return pending.point.stage(next, id => before.get(id) ?? null, patch => {
      if (useAppStore.getState().activeRegionId !== region) return;
      // 只改这次涉及的坐标，等待期间别的节点可能已拖动、删除或刚加入。
      setPositions(current => [
        ...current.filter(item => !patch.has(item.nodeId)),
        ...[...patch.values()].filter((point): point is LayoutPosition => point !== null),
      ]);
    });
  }

  const place = useEvent((ids: string[], to: Placement, at?: { x: number; y: number }) => {
    if (!region || !ids.length || ids.length > 2 || ids.some(id => nodes[id]?.regionId !== region)) return;
    if (ids.every(id => nodes[id].placement === to)) return;
    const [first, companion] = ids;
    const finish = pending.placement.stage(new Map(ids.map(id => [id, to])), id => nodes[id].placement, patch => {
      if (useAppStore.getState().activeRegionId !== region) return;
      setNodes(current => {
        const next = { ...current };
        for (const [id, placement] of patch) {
          if (current[id]?.regionId === region) next[id] = { ...current[id], placement };
        }
        return next;
      });
    });
    const moved = at && stagePoints(new Map([[first, { nodeId: first, ...at }]]));
    const done = (ok: boolean) => {
      finish(ok);
      moved?.(ok);
    };
    const work = placeNode(first, region, to, companion, at).then(() => done(true));
    void saved(work, () => done(false), '没有放成，请重试');
  });

  const savePosition = useEvent(async (position: LayoutPosition) => {
    if (!region || nodes[position.nodeId]?.regionId !== region) return;
    const finish = stagePoints(new Map([[position.nodeId, position]]));
    try {
      await saveLayout(region, [position]);
      finish(true);
    } catch (error) {
      finish(false);
      throw error;
    }
  });

  const tidy = useEvent(async () => {
    if (!region) return;
    const keys = [...positions.map(point => point.nodeId), ...pending.point.keys()];
    const finish = stagePoints(new Map(keys.map(id => [id, null])));
    try {
      await resetLayout(region);
      finish(true);
    } catch (error) {
      finish(false);
      throw error;
    }
  });

  return { place, savePosition, tidy };
}
