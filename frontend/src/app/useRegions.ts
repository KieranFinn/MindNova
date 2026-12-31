import { useEffect, useState } from 'react';
import { createRegion, deleteRegion, updateRegion } from '../shared/api';
import { forgetRegion, useAppStore } from '../shared/store';
import type { Region } from '../shared/types';
import { useEvent } from '../shared/useEvent';
import { newNode, newRegion } from './drawn';
import { byActivity, type RegionMap } from './useRegionMap';

/** 新区域的画布展开完，就把标记收掉。 */
const UNFOLD_MS = 700;

/** 建、改名、删区域。 */
export function useRegions({ regions, setRegions, openRegion, showNew, closeRegion, touched, saved, openNode }: RegionMap) {
  const [unfoldingId, setUnfoldingId] = useState<string | null>(null);

  const addRegion = useEvent((name: string) => {
    const region = newRegion(crypto.randomUUID(), crypto.randomUUID(), name);
    const before = regions.find((item) => item.id === useAppStore.getState().activeRegionId);
    const work = createRegion(region);
    setRegions((current) => byActivity([...current, region]));
    setUnfoldingId(region.id);
    showNew(region, newNode(region.rootNodeId, region.id, name));
    openNode(region.rootNodeId);
    const ready = saved(work, () => {
      forgetRegion(region.id);
      setRegions((current) => current.filter((item) => item.id !== region.id));
      if (useAppStore.getState().activeRegionId !== region.id) return;
      if (before) void openRegion(before);
      else closeRegion();
    }, `「${region.name}」没建成，请重试`);
    return { rootNodeId:region.rootNodeId, ready };
  });
  useEffect(() => {
    if (!unfoldingId) return;
    const timer = setTimeout(() => setUnfoldingId(null), UNFOLD_MS);
    return () => clearTimeout(timer);
  }, [unfoldingId]);

  const renameRegion = useEvent(async (region: Region, name: string) => {
    const updated = await updateRegion(region.id, name);
    touched();
    setRegions((current) => current.map((item) => (item.id === region.id ? { ...item, name: updated.name } : item)));
  });

  const hideRegion = useEvent((id: string) => {
    const rest = regions.filter((item) => item.id !== id);
    touched();
    setRegions(rest);
    if (useAppStore.getState().activeRegionId === id) {
      if (rest.length) void openRegion(rest[0]);
      else closeRegion();
    }
  });
  const removeRegion = useEvent(async (region: Region) => {
    hideRegion(region.id);
    const done = await saved(
      deleteRegion(region.id), () => setRegions((current) => byActivity([...current, region])), `「${region.name}」没删掉，请重试`,
    );
    if (done) forgetRegion(region.id);
    return done;
  });

  return { unfoldingId, addRegion, renameRegion, removeRegion, hideRegion };
}
