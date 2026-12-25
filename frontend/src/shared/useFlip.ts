import { useLayoutEffect, useRef, type RefObject } from 'react';
import { play } from './motion';

/** 列表换了顺序、中间多了少了一项，其余的滑到新位置，而不是跳过去。每一项要写 data-flip。 */
export function useFlip(list: RefObject<HTMLElement | null>): void {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const before = places.current;
    const after = new Map<string, number>();
    for (const child of Array.from(list.current?.children ?? []) as HTMLElement[]) {
      const id = child.dataset.flip;
      if (!id) continue;
      const top = child.offsetTop;
      after.set(id, top);
      const old = before.get(id);
      if (old !== undefined && old !== top) {
        play(child, [{ transform: `translateY(${old - top}px)` }, { transform: 'none' }], { duration: 380 });
      }
    }
    places.current = after;
  });
}
