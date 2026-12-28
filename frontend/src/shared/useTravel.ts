import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { calm, play, timing } from './motion';

/** 切换前记住内容在屏幕里的位置。布局一次到位，只有合成层沿着来路缓停。 */
export function useTravel(ref: RefObject<HTMLElement>, expanded: boolean) {
  const origin = useRef<DOMRect>();
  const capture = useCallback(() => {
    const element = ref.current;
    origin.current = element && !calm() ? element.getBoundingClientRect() : undefined;
    return origin.current;
  }, [ref]);

  useLayoutEffect(() => {
    const start = origin.current;
    origin.current = undefined;
    const element = ref.current;
    if (!element || !start?.width || !start.height || calm()) return;
    const end = element.getBoundingClientRect();
    if (!end.width || !end.height) return;
    // 只做平移。整层缩放会让过渡中挂载的连线和画布量到错误尺寸，停稳后仍然错位。
    const shift = (distance: number, side: number) =>
      Math.round(Math.tanh(distance / 400) * Math.min(side * .16, 88));
    const x = shift(start.left - end.left + (start.width - end.width) / 2, end.width);
    const y = shift(start.top - end.top + (start.height - end.height) / 2, end.height);
    const run = play(element, [
      { translate: `${x}px ${y}px`, opacity: .82 },
      { translate: '0px 0px', opacity: 1 },
    ], { id: 'travel', duration: expanded ? timing.travel : timing.move });
    return () => run?.cancel();
  }, [ref, expanded]);
  return capture;
}
