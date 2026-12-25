import { useEffect, type RefObject } from 'react';
import { useEvent } from '../../shared/useEvent';

const EDGE = 30;
const SPEED = 7;
/** 在边上停这么久才开始滚，只是路过不算。 */
const DWELL_MS = 260;

/**
 * 拿着东西停在列表的上下边缘时，列表自己滚，够得到被挡住的那几行。
 * 列表在动、手没动的时候，浏览器不会说“经过了谁”，所以每滚一下就自己看看手底下是哪一行。
 */
export function useEdgeScroll(list: RefObject<HTMLElement | null>, active: boolean, onUnder: (row: HTMLElement) => void): void {
  const under = useEvent(onUnder);
  useEffect(() => {
    if (!active) return;
    let [direction, since, y, frame] = [0, 0, 0, 0];
    const watch = (event: PointerEvent) => {
      const box = list.current?.getBoundingClientRect();
      const inside = box && event.clientX > box.left && event.clientX < box.right
        && event.clientY > box.top && event.clientY < box.bottom;
      const next = !inside ? 0 : event.clientY < box.top + EDGE ? -1 : event.clientY > box.bottom - EDGE ? 1 : 0;
      if (next !== direction) since = performance.now();
      direction = next;
      y = event.clientY;
    };
    const run = (now: number) => {
      const element = list.current;
      if (element && direction && now - since > DWELL_MS) {
        const before = element.scrollTop;
        element.scrollTop += direction * SPEED;
        if (element.scrollTop !== before) {
          const row = ([...element.children] as HTMLElement[]).find((child) => {
            const rect = child.getBoundingClientRect();
            return rect.top <= y && y < rect.bottom;
          });
          if (row) under(row);
        }
      }
      frame = requestAnimationFrame(run);
    };
    window.addEventListener('pointermove', watch);
    frame = requestAnimationFrame(run);
    return () => {
      window.removeEventListener('pointermove', watch);
      cancelAnimationFrame(frame);
    };
  }, [list, active, under]);
}
