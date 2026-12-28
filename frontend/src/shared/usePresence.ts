import { useEffect, useMemo, useState } from 'react';
import { calm, timing } from './motion.ts';

export interface Present<T> { item: T; leaving: boolean; enterBy?: number; until?: number }
const LIMIT = 24;

/** 搜索和长列表会重新挂载旧行。仅在首次加入的动效时段内入场，不为此再触发一次渲染。 */
export function rowMotion(leaving: boolean, enterBy?: number) {
  return leaving ? 'leaving' : enterBy && enterBy > performance.now() ? 'entering' : '';
}

/** 连续移除的一组放在前一条保留项后方。一次扫描即可，收起整棵树也不逐行回查。 */
export function mergePresent<T>(before: Present<T>[], items: T[], idOf: (item: T) => string, until?: number): Present<T>[] {
  const delta = items.length - before.length;
  if (!before.length || Math.abs(delta) > LIMIT) return initial(items);
  let remaining = LIMIT - Math.max(0, delta);
  const enterBy = performance.now() + timing.move;
  const keep = new Set(items.map(idOf));
  const prior = new Map<string, Present<T>>();
  const result: Present<T>[] = [];
  const after = new Map<string, Present<T>[]>();
  let anchor: string | undefined;
  for (const row of before) {
    const id = idOf(row.item);
    if (keep.has(id)) {
      prior.set(id, row);
      anchor = id;
    } else {
      // 两批内容整体换掉时长度也可能相同。此时无须把上一批全部留在屏幕上。
      if (--remaining < 0) return initial(items);
      const group = anchor === undefined ? result : after.get(anchor) ?? [];
      if (!group.length && anchor !== undefined) after.set(anchor, group);
      group.push(row.leaving ? row : { item: row.item, leaving: true, until });
    }
  }
  for (const item of items) {
    const id = idOf(item);
    const old = prior.get(id);
    result.push(old && old.item === item && !old.leaving ? old : {
      item, leaving: false, enterBy: !old || old.leaving ? enterBy : old.enterBy,
    });
    const removed = after.get(id);
    if (removed) for (const row of removed) result.push(row);
  }
  return result;
}

function initial<T>(items: T[]): Present<T>[] {
  return items.map(item => ({ item, leaving: false }));
}

/** 只有新退场的条目才计时。刷新数据不推迟退场，期间重新出现的同名项也不被旧定时器带走。 */
export function usePresence<T>(items: T[], idOf: (item: T) => string, duration: number = timing.quick): Present<T>[] {
  const [shown, setShown] = useState(() => ({ source: items, list: initial(items) }));
  let current = shown;
  if (shown.source !== items) {
    const skip = !duration || calm();
    current = { source: items, list: skip ? initial(items) : mergePresent(shown.list, items, idOf, performance.now() + duration) };
    setShown(current);
  }
  const { list } = current;
  const next = useMemo(() => list.reduce((at, row) => Math.min(at, row.until ?? Infinity), Infinity), [list]);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setShown(now => ({
      ...now, list: now.list.filter(row => (row.until ?? Infinity) > next),
    })), Math.max(0, next - performance.now()));
    return () => clearTimeout(timer);
  }, [next]);
  return list;
}
