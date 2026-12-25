import { resetLayout, saveLayout } from '../shared/api';
import { useAppStore } from '../shared/store';
import type { LayoutPosition } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import type { RegionMap } from './useRegionMap';

/** 图谱上手动摆放的位置。 */
export function usePlaces({ positions, setPositions }: RegionMap) {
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

  return { savePosition, tidy };
}
