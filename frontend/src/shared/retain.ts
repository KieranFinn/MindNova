import { dequal } from 'dequal/lite';

/** 接口返回完整清单时沿用没变的记录。保留顺序，正文、来源或状态变化都以新值为准。 */
export function retainRows<T>(before: T[] | undefined, next: T[]): T[] {
  if (!before) return next;
  let changed = next.length !== before.length;
  const rows = next.map((item, i) => {
    if (dequal(item, before[i])) return before[i];
    changed = true;
    return item;
  });
  return changed ? rows : before;
}

/** 批量移除一组键，未命中时无需复制整个目录。 */
export function without<T>(map: Record<string, T>, ids: ReadonlySet<string>): Record<string, T> {
  let next = map;
  for (const id of ids) {
    if (!Object.prototype.hasOwnProperty.call(map, id)) continue;
    if (next === map) next = { ...map };
    delete next[id];
  }
  return next;
}
