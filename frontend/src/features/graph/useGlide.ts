import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { calm } from '../../shared/motion';
import { plan, positionsAt, type Flight } from './glide';
import type { Point } from './layout';
import type { Stage } from './stage';
import type { Growth } from './growth';

interface GlideOptions {
  onFrame: (points: Map<string, Point>) => void;
  births: Stage['births'];
  growth: Map<string, Growth>;
  parentOf: (id: string) => string | null;
  /** 走完一段要多久，毫秒。 */
  duration: number;
  /** 排版换了坐标系时直接落位，不从旧列横穿整张图。 */
  plane: string;
}

/**
 * 让节点滑到新位置，而不是跳过去。逐帧算坐标而不用样式过渡，是因为连线要跟着节点走。
 * place：手已经把节点放到这里了，从这里算起，不要再从原处滑过来。
 */
export function useGlide(target: Map<string, Point>, options: GlideOptions) {
  const [returns, retry] = useState(0);
  const shown = useRef(target);
  const flights = useRef(new Map<string, Flight>());
  const { duration, plane, onFrame } = options;
  const previous = useRef({ plane, duration });

  useLayoutEffect(() => {
    const old = previous.current;
    const animate = duration > 0 && !calm() && old.plane === plane;
    flights.current = !animate || shown.current === target ? new Map()
      : plan(flights.current, shown.current, target, performance.now(), options, old.duration ? duration / old.duration : 1);
    previous.current = { plane, duration };
    let frame = 0;
    const step = () => {
      const { points, moving } = positionsAt(flights.current, target, performance.now(), calm() ? 0 : duration);
      if (shown.current !== points) {
        shown.current = points;
        onFrame(points);
      }
      if (moving) frame = requestAnimationFrame(step);
      else flights.current.clear();
    };
    step();
    return () => cancelAnimationFrame(frame);
    // 登场方式和父子关系只在目标变化的那一刻用一次
  }, [target, duration, plane, returns, onFrame]);

  const place = useCallback((id: string, point: Point, back = false) => {
    flights.current.delete(id);
    shown.current = new Map(shown.current).set(id, point);
    if (back) retry(count => count + 1);
  }, []);
  return { shown, place };
}
