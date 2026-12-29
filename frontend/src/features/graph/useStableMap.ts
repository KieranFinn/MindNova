import { useLayoutEffect, useMemo, useRef } from 'react';
import type { LayoutPosition } from '../../shared/types';
import type { Size, Topic } from './layout';
import type { Overview } from './mapOverview';
import { stableMap, type DropPosition } from './stableMap';
import type { Viewport } from './viewport';
import { autoSpots } from './autoSpots';
import { readView, regionOf, saveView } from './viewMemory';

export type Frame = { key: string; full: boolean; tidy: number };

/** 仅主图使用。回放、局部树、预测和搜索遮挡时的临时排版均不覆盖稳定坐标。 */
export function useStableMap(viewKey: string | undefined, frame: Frame | undefined, nodes: Record<string, Topic>,
  positions: LayoutPosition[], overview: Overview | undefined, size: Size, camera: () => Viewport) {
  const drop = useRef<DropPosition>();
  const slot = frame?.full ? 'fullMap' : 'sideMap';
  const key = frame?.key;
  const result = useMemo(() => {
    if (!viewKey || !key || !size.width || !size.height) return;
    const before = readView(viewKey)?.[slot], region = regionOf(viewKey);
    const saved = region && (!before?.places.size || before.frame !== key) ? autoSpots.restore(region, key) : undefined;
    const map = stableMap(before, {
      frame: key, nodes, saved: positions, overview, size, camera: camera(), drop: drop.current, recovered: saved?.places,
    });
    const recovered = saved?.camera && [...saved.places.keys()].some(id => map.places.has(id) && !map.pins.has(id))
      ? { view: viewKey + ':' + key, position: saved.camera } : undefined;
    return { map, recovered };
  }, [viewKey, key, slot, nodes, positions, overview, size.width, size.height, camera, frame?.tidy]);
  const map = result?.map, recovered = result?.recovered;
  useLayoutEffect(() => {
    // 切换区域时先清空界面再读取清单。空帧不能替换缓存，也不能成为大图已展开的依据。
    if (!map?.places.size) return;
    const mode = slot === 'fullMap' ? 'full' : 'side';
    saveView(viewKey, { [slot]: map, ...(recovered && { [mode]: recovered }) });
    drop.current = undefined;
  }, [map, recovered, slot, viewKey]);
  useLayoutEffect(() => {
    if (!regionOf(viewKey)) return;
    window.addEventListener('pagehide', autoSpots.flush);
    return () => {
      window.removeEventListener('pagehide', autoSpots.flush);
      autoSpots.flush();
    };
  }, [viewKey]);
  return { map, drop };
}
