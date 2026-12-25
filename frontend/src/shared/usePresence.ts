import { useEffect, useState } from 'react';

/** entering：列表已经有东西之后才加进来的；一打开就有的不算，不用挨个登场。 */
export interface Present<T> { item: T; leaving: boolean; entering: boolean }

/**
 * 列表里去掉的那一项先留一会儿，让它自己退场，再真的拿走。
 * 退场的时候还在原来的位置，后面的不会一下子跳上来。
 */
export function usePresence<T>(items: T[], idOf: (item: T) => string, duration: number): Present<T>[] {
  const [shown, setShown] = useState<{ source: T[]; list: Present<T>[] }>(() => ({
    source: items, list: items.map((item) => ({ item, leaving: false, entering: false })),
  }));
  let current = shown;
  if (shown.source !== items) {
    current = { source: items, list: mergePresent(shown.list, items, idOf) };
    setShown(current);
  }
  const anyLeaving = current.list.some((entry) => entry.leaving);
  useEffect(() => {
    if (!anyLeaving) return;
    const timer = setTimeout(() => setShown((now) => ({ ...now, list: now.list.filter((entry) => !entry.leaving) })), duration);
    return () => clearTimeout(timer);
  }, [anyLeaving, current, duration]);
  return current.list;
}

/** 新的顺序为准；离场的插回它原来前一项的后面。 */
export function mergePresent<T>(before: Present<T>[], items: T[], idOf: (item: T) => string): Present<T>[] {
  const kept = new Set(items.map(idOf));
  const known = new Map(before.map((entry) => [idOf(entry.item), entry]));
  const result: Present<T>[] = items.map((item) => ({
    item, leaving: false, entering: before.length > 0 && (known.get(idOf(item))?.entering ?? true),
  }));
  before.forEach((entry, index) => {
    if (kept.has(idOf(entry.item))) return;
    const previous = before.slice(0, index).reverse().map((other) => idOf(other.item));
    const after = previous.map((id) => result.findIndex((other) => idOf(other.item) === id)).find((at) => at >= 0) ?? -1;
    result.splice(after + 1, 0, { item: entry.item, leaving: true, entering: false });
  });
  return result;
}
