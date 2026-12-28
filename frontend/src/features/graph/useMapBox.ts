import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { play, timing } from '../../shared/motion';

/** 切换查看范围时整张画布轻淡入。已知节点重新可见不代表新增节点。 */
export function useScopeMotion(box: RefObject<HTMLElement>, scope: string) {
  const previous = useRef(scope);
  useLayoutEffect(() => {
    const canvas = box.current;
    if (previous.current !== scope && canvas && !canvas.getAnimations().some(a => a.id === 'focus')) {
      play(canvas, [{ opacity: .8 }, { opacity: 1 }], { id: 'focus', duration: timing.quick });
    }
    previous.current = scope;
  }, [box, scope]);
}

/** 按画布本身换列。缩放栏单独停靠，不占用节点空间。 */
export function useMapBox(enabled: boolean, full = false) {
  const box = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 330, height: 420 });
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!enabled || !element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width && height) resize(old => old.width === width && old.height === height ? old : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, full]);
  return { box, size, dock, setDock };
}
