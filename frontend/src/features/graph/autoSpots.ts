import { preferences } from '../../shared/preferences.ts';
import { clearSpot, nodeSlots, type Point } from './layout.ts';
import type { MapFrame } from './stableMap.ts';
import type { Viewport } from './viewport.ts';

// 本机偏好只缓存主图的显示坐标。使用固定长度元组，避免把节点对象、标题或问题写入偏好。
type Spot = [id: string, x: number, y: number];
type Shot = [region: string, frame: string, time: number, points: Spot[], camera: [number, number, number] | null];
type Pending = { region: string; map: Pick<MapFrame,'frame'|'places'|'pins'>; camera?: Viewport };
export const SPOT_KEY = 'mindnova_map_spots_v1';
export const MAX_SPOT_AGE = 30 * 86400000;
const MAX_CHARS = 180000;
const MAX_POINTS = 1200;
const MAX_VIEWS = 24;
const MAX_SIZES = 2;
const validId = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(id);
const validFrame = (id: unknown) => typeof id === 'string' && /^(?:(?:tree|down|orbit)\/)?\d{1,5}\/\d{1,5}\/(true|false)$/.test(id);
const valid = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e7;
const panel = (region: string, frame: string) => region + ':' + (frame.match(/^(tree|down|orbit)\//)?.[1]??'cards') + ':' + frame.split('/').pop();

function current(row: unknown, now: number): row is Shot {
  if (!Array.isArray(row) || row.length !== 5) return false;
  const [region, frame, time, points, camera] = row;
  return validId(region) && validFrame(frame) && Number.isSafeInteger(time) && now >= time && now - time < MAX_SPOT_AGE
    && Array.isArray(points) && points.length > 0 && points.length <= MAX_POINTS
    && points.every(p => Array.isArray(p) && p.length === 3 && validId(p[0]) && valid(p[1]) && valid(p[2]))
    && (camera === null || (Array.isArray(camera) && camera.length === 3 && camera.every(valid) && camera[2] >= .2 && camera[2] <= 1.8));
}

export function createSpotCache(store: typeof preferences, clock = Date.now) {
  const pending = new Map<string, Pending>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function read(): Shot[] {
    const raw = store.getItem(SPOT_KEY);
    if (!raw || raw.length > MAX_CHARS) return [];
    try {
      const list = JSON.parse(raw);
      const now = clock();
      return Array.isArray(list) ? list.slice(0, MAX_VIEWS).filter(row => current(row, now)) : [];
    } catch { return []; }
  }
  function write(rows: Shot[]) {
    const sizes = new Map<string, number>();
    const kept: string[] = [];
    let left = MAX_CHARS - 2;
    for (const row of rows) {
      const key = panel(row[0], row[1]);
      const n = sizes.get(key) ?? 0;
      if (n >= MAX_SIZES) continue;
      const entry = JSON.stringify(row);
      if (entry.length + 1 > left) continue;
      kept.push(entry);
      left -= entry.length + 1;
      sizes.set(key, n + 1);
      if (kept.length >= MAX_VIEWS) break;
    }
    if (kept.length) store.setItem(SPOT_KEY, '[' + kept.join(',') + ']');
    else store.removeItem(SPOT_KEY);
  }
  function flush() {
    clearTimeout(timer);
    if (!pending.size) return;
    let rows = read();
    const now = clock();
    for (const { region, map, camera } of pending.values()) {
      rows = rows.filter(row => row[0] !== region || row[1] !== map.frame);
      if (map.places.size < 2 || map.places.size > MAX_POINTS) continue;
      const points: Spot[] = [];
      for (const [id, p] of map.places) if (!map.pins.has(id)) points.push([id, p.x, p.y]);
      const shot: Shot = [region, map.frame, now, points, camera ? [camera.x, camera.y, camera.zoom] : null];
      if (current(shot, now)) rows.unshift(shot);
    }
    pending.clear();
    write(rows);
  }
  function remember(region: string, map: Pending['map'], camera?: Viewport) {
    if (!map.places.size || !validId(region) || !validFrame(map.frame)) return;
    const key = panel(region, map.frame);
    const origin = key + ':first';
    const last = pending.get(key);
    // 连续调整尺寸只保留开始和结束两份。短时间内折叠又展开时，起始坐标仍然可读。
    if (pending.get(origin)?.map.frame === map.frame) pending.delete(origin);
    else if (last && last.map.frame !== map.frame && !pending.has(origin)) {
      pending.delete(key);
      pending.set(origin, last);
    }
    pending.set(key, { region, map, camera });
    clearTimeout(timer);
    timer = setTimeout(flush, 180);
  }
  function restore(region: string, frame: string) {
    const latest = [...pending.values()].find(item => item.region === region && item.map.frame === frame);
    if (latest) {
      const { map, camera } = latest;
      if (map.places.size < 2 || map.places.size > MAX_POINTS) return;
      return { places: new Map([...map.places].filter(([id]) => !map.pins.has(id))), camera };
    }
    const match = read().find(row => row[0] === region && row[1] === frame);
    if (!match) return;
    const [, , , points, view] = match;
    const places = new Map<string, Point>(points.map(([id, x, y]) => [id, { x, y }]));
    const camera = view ? { x: view[0], y: view[1], zoom: view[2] } : undefined;
    return { places, camera };
  }
  function forget(region: string, removed?: ReadonlySet<string>) {
    flush();
    const entries = read().filter(row => {
      if (row[0] !== region) return true;
      if (!removed) return false;
      row[3] = row[3].filter(([id]) => !removed.has(id));
      return row[3].length > 0;
    });
    write(entries);
  }
  return { remember, restore, flush, forget };
}

export const autoSpots = createSpotCache(preferences);

/** 先确定后端的手调点，再保留每个仍可用的自动点。新项和冲突项最后找空位。 */
export function recoverPlaces(current: Map<string, Point>, manual: ReadonlyMap<string, Point>,
  cached?: ReadonlyMap<string, Point>) {
  if (!cached?.size || ![...cached.keys()].some(id => current.has(id) && !manual.has(id))) return current;
  const taken = nodeSlots(), reserved = new Map<string, Point>();
  const put = (id: string, at: Point) => { reserved.set(id, at); taken.add(at); };
  for (const [id, point] of current) if (manual.has(id)) put(id, point);
  for (const [id, point] of cached) {
    if (current.has(id) && !manual.has(id) && !taken.occupied(point)) put(id, point);
  }
  const result = new Map<string, Point>();
  let changed = false;
  for (const [id, fallback] of current) {
    if (!reserved.has(id)) {
      const preferred = cached.get(id) ?? fallback;
      put(id, taken.occupied(preferred) ? clearSpot(preferred, reserved.values()) : preferred);
    }
    const point = reserved.get(id)!;
    result.set(id, point);
    changed ||= point.x !== fallback.x || point.y !== fallback.y;
  }
  return changed ? result : current;
}
