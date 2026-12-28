import { useLayoutEffect, useRef, type RefObject } from 'react';
import { calm, play, timing } from './motion';

/** 排列变化才量位置。先读后写，连续重排从正在经过的位置接着走。 */
export function useFlip(list: RefObject<HTMLElement | null>, order: unknown, axis: 'x' | 'y' = 'y'): void {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const box = list.current;
    const horizontal = axis === 'x';
    const length = box && (horizontal ? box.clientWidth : box.clientHeight);
    if (!box || !length || calm()) { places.current.clear(); return; }
    const before = places.current;
    const next = new Map<string, number>();
    const moves: Array<[HTMLElement, number]> = [];
    const offset = horizontal ? 'offsetLeft' : 'offsetTop';
    const scroll = horizontal ? box.scrollLeft : box.scrollTop;
    const start = scroll + ((box.firstElementChild as HTMLElement | null)?.offsetParent === box ? 0 : box[offset]);
    for (const row of Array.from(box.children) as HTMLElement[]) {
      const key = row.dataset.flip;
      if (!key) continue;
      const at = row[offset];
      next.set(key, at);
      const was = before.get(key);
      if (was === undefined || at === was || at > start + length) continue;
      if (at < start && at + (horizontal ? row.offsetWidth : row.offsetHeight) < start) continue;
      const live = row.getAnimations().some(animation => animation.id === 'list');
      const shift = live ? parseFloat(getComputedStyle(row).translate.split(' ')[horizontal ? 0 : 1]) || 0 : 0;
      const delta = was - at + shift;
      if (Math.abs(delta) >= 1 && Math.abs(delta) < length) moves.push([row, delta]);
    }
    places.current = next;
    for (const [row, delta] of moves) {
      const translate = horizontal ? delta + 'px' : '0 ' + delta + 'px';
      play(row, [{ translate }, { translate: '0 0' }], { id: 'list', duration: timing.move });
    }
  }, [list, order, axis]);
}
