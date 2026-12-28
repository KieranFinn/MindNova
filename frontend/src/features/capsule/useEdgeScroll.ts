import { useEffect, type RefObject } from 'react';

const EDGE = 30;
const SPEED = 420; // 每秒像素，刷新率不同也保持相同速度
const DWELL_MS = 260;

/** 只有停在边缘且列表还能滚动时才申请下一帧。 */
export function useEdgeScroll(list: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let [direction, frame, last] = [0, 0, 0];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      last = 0;
    };
    const run = (now: number) => {
      const el = list.current;
      if (!el || !direction) return;
      const before = el.scrollTop;
      el.scrollTop += direction * SPEED * (last ? Math.min(.05, (now - last) / 1000) : 1 / 60);
      last = now;
      if (before === el.scrollTop) return;
      frame = requestAnimationFrame(run);
    };
    const watch = (event: PointerEvent) => {
      const { clientX: x, clientY: y } = event;
      const box = list.current?.getBoundingClientRect();
      const inside = box && x > box.left && x < box.right && y > box.top && y < box.bottom;
      const next = !inside ? 0 : y < box.top + EDGE ? -1 : y > box.bottom - EDGE ? 1 : 0;
      if (direction === next) return;
      stop();
      direction = next;
      if (next) timer = setTimeout(() => { frame = requestAnimationFrame(run); }, DWELL_MS);
    };
    window.addEventListener('pointermove', watch);
    return () => {
      window.removeEventListener('pointermove', watch);
      stop();
    };
  }, [list, active]);
}
