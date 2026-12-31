import { autoSpots } from './autoSpots.ts';
import type { MapFrame } from './stableMap.ts';
import type { Viewport } from './viewport.ts';

export type MapScope = { side?: boolean; full?: boolean };
type Camera = { view: string; position: Viewport };
type Entry = {
  scope?: MapScope;
  side?: Camera; full?: Camera;
  sideFocus?: Camera; fullFocus?: Camera;
  sideMap?: MapFrame; fullMap?: MapFrame;
};

/** 侧栏和全屏分开，临时聚焦只在内存记镜头，不覆盖全图。尺寸只校验快照，拖宽不会增加条目。 */
const views = new Map<string, Entry>();

export function regionOf(view?: string) {
  return view?.endsWith(':explore') ? view.slice(0, -':explore'.length) : undefined;
}

export function readView(key?: string) {
  return key ? views.get(key) : undefined;
}

export function saveView(key: string | undefined, changes: Entry) {
  if (!key) return; // 回放不读写工作区的镜头。
  const previous = views.get(key);
  const next = { ...previous, ...changes };
  views.delete(key);
  if (views.size >= 120) views.delete(views.keys().next().value!);
  views.set(key, next);
  const region = regionOf(key);
  if (!region) return;
  for (const mode of ['side', 'full'] as const) {
    const slot = mode === 'side' ? 'sideMap' : 'fullMap';
    const map = next[slot], camera = next[mode];
    if (!map || (previous?.[slot] === map && previous[mode] === camera)) continue;
    const matching = camera?.view === key + ':' + map.frame;
    if (!matching && camera && !(slot in changes)) continue; // 临时聚焦的镜头不写回全图。
    autoSpots.remember(region, map, matching ? camera.position : undefined);
  }
}

/** 整理或删除后清掉旧坐标，另一种显示尺寸也不能恢复已删节点。 */
export function forgetMap(region: string, removed?: ReadonlySet<string>) {
  for (const layout of ['tree','down','orbit']) views.delete(region + ':stars:' + layout);
  autoSpots.forget(region, removed);
  const key = region + ':explore';
  if (!removed) { views.delete(key); return; }
  const entry = views.get(key);
  if (!entry) return;
  for (const slot of ['sideMap', 'fullMap'] as const) {
    const map = entry[slot];
    if (map && [...removed].some(id => map.places.has(id) || map.pins.has(id))) entry[slot] = undefined;
  }
}
