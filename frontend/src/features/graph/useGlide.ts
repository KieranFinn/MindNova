import { useLayoutEffect, useRef, useState } from 'react';
import type { Point } from './layout';

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 让节点滑到新位置，而不是跳过去；新长出来的从父节点那里出发。
 * 逐帧算坐标而不用样式过渡，是因为连线要跟着节点走。duration 为 0 就直接到位。
 */
export function useGlide(target: Map<string, Point>, parentOf: (id: string) => string | null, duration: number): Map<string, Point> {
  const [shown, setShown] = useState(target);
  const latest = useRef(target);

  useLayoutEffect(() => {
    const show = (next: Map<string, Point>) => {
      latest.current = next;
      setShown(next);
    };
    const before = latest.current;
    if (!duration || calm()) return show(target);
    const from = new Map([...target].map(([id, end]) => [id, before.get(id) ?? before.get(parentOf(id) ?? '') ?? end]));
    const started = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const rest = (1 - Math.min(1, Math.max(0, now - started) / duration)) ** 3;
      if (!rest) return show(target);
      show(new Map([...target].map(([id, end]) => {
        const begin = from.get(id)!;
        return [id, { x: end.x + (begin.x - end.x) * rest, y: end.y + (begin.y - end.y) * rest }];
      })));
      frame = requestAnimationFrame(step);
    };
    step(started);
    return () => cancelAnimationFrame(frame);
    // parentOf 只在目标变化的那一刻用一次
  }, [target, duration]);

  return duration ? shown : target;
}
