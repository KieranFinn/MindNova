import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { calm, timing } from '../../shared/motion';
import { windowShown } from '../../shared/shell';
import { glideEase } from './glide';
import type { Viewport } from './viewport';

/** 镜头和节点使用相同的减速曲线。连续缩放累计目标倍率，手势开始时以屏幕上实际看到的位置接手。 */
const same = (a: Viewport, b: Viewport) =>
  a.zoom === b.zoom && Math.abs(a.x - b.x) < .01 && Math.abs(a.y - b.y) < .01;

export function useCamera(flow: ReactFlowInstance, glide: number) {
  const pending = useRef<{ target: Viewport; until: number; duration?: number } | null>(null);
  const current = useCallback(() => pending.current?.target ?? flow.getViewport(), [flow]);
  const travel = useCallback((target: Viewport, milliseconds: number, duration?: number) => {
    const flight = { target, until: performance.now() + milliseconds, duration };
    pending.current = milliseconds ? flight : null;
    void flow.setViewport(target, { duration: milliseconds, interpolate: 'linear', ease: glideEase }).finally(() => {
      if (pending.current === flight) pending.current = null;
    });
  }, [flow]);
  const move = useCallback((target: Viewport, duration?: number) => {
    const live = pending.current;
    const instant = !windowShown() || calm();
    if (live && same(live.target, target) && duration !== 0 && !instant) return;
    if (!live && same(flow.getViewport(), target)) return;
    travel(target, instant ? 0 : duration ?? timing.move, duration);
  }, [flow, travel]);
  // 自动跟随回放的镜头只走剩余路程。手动缩放不跟着播放速度变。
  useLayoutEffect(() => {
    const live = pending.current;
    if (!live?.duration || live.duration === glide) return;
    const left = Math.max(0, live.until - performance.now()) / live.duration;
    travel(live.target, !windowShown() || calm() ? 0 : left * glide, glide);
  }, [travel, glide]);
  const interrupt = useCallback((drag = false) => {
    if (!pending.current) return;
    pending.current = null;
    // 平移或滚轮会由画布自行打断，拖节点时要显式停在当前帧。
    if (!drag) return;
    const at = flow.getViewport();
    void flow.setViewport(at);
    return at;
  }, [flow]);
  useEffect(() => () => { interrupt(true); }, [interrupt]);
  return { current, move, interrupt };
}

export type Camera = ReturnType<typeof useCamera>;
