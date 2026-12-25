import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { calm } from '../../shared/motion';
import { plan, positionsAt, type Flight } from './glide';
import type { Point } from './layout';
import type { Entrance } from './stage';

interface GlideOptions {
  births: Map<string, Entrance>;
  parentOf: (id: string) => string | null;
  /** 走完一段要多久，毫秒。 */
  duration: number;
}

/**
 * 让节点滑到新位置，而不是跳过去。逐帧算坐标而不用样式过渡，是因为连线要跟着节点走。
 * place：手已经把节点放到这里了，从这里算起，不要再从原处滑过来。
 */
export function useGlide(target: Map<string, Point>, options: GlideOptions) {
  const [shown, setShown] = useState(target);
  const latest = useRef(target);
  const flights = useRef(new Map<string, Flight>());
  const { duration } = options;

  useLayoutEffect(() => {
    const show = (points: Map<string, Point>) => {
      latest.current = points;
      setShown(points);
    };
    flights.current = calm() ? new Map() : plan(flights.current, latest.current, target, performance.now(), options);
    let frame = 0;
    const step = () => {
      const { points, moving } = positionsAt(flights.current, target, performance.now(), duration);
      if (moving) {
        show(points);
        frame = requestAnimationFrame(step);
      } else {
        flights.current = new Map();
        show(target);
      }
    };
    step();
    return () => cancelAnimationFrame(frame);
    // 登场方式和父子关系只在目标变化的那一刻用一次
  }, [target, duration]);

  const place = useCallback((id: string, point: Point) => {
    flights.current.delete(id);
    latest.current = new Map(latest.current).set(id, point);
  }, []);
  return { shown, place };
}
