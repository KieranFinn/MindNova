import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { play, timing } from '../../shared/motion';
import { onPhone } from '../../shared/shell';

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
export function useMapBox(enabled: boolean, full = false, stablePanel = false) {
  const box = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 330, height: 420 });
  const [frame, setFrame] = useState('');
  const [visible, setVisible] = useState(!onPhone);
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!enabled || !element) return;
    const section = element.closest<HTMLElement>('.graph-section');
    // 侧栏的对照提示是图谱的兄弟节点。展开时只改变可视范围，避免把临时高度记成另一种窗口布局。
    const panel = full ? section : section?.closest<HTMLElement>('.tool-body') ?? section;
    const sidebar = onPhone && !full ? section?.closest<HTMLElement>('.right-sidebar') : null;
    let measured = '';
    const measure = () => {
      // 软键盘会多次压缩整个 WebView。隐藏的抽屉沿用上一次可见尺寸，打开再量。
      if (sidebar && !sidebar.classList.contains('drawer-open') && getComputedStyle(sidebar).position === 'fixed') {
        if (stablePanel) setVisible(false);
        return;
      }
      const { clientWidth: width, clientHeight: height } = element;
      // 自由区、底部提示变高时，用户并没有调整窗宽或窗高。
      if (width && height && panel?.clientWidth && panel.clientHeight) {
        if (stablePanel) setVisible(true);
        const next = [panel.clientWidth, panel.clientHeight, full].join('/');
        // 对照提示占用的高度也会影响自由区比例。保留原布局，真实窗口变化仍立即重排。
        if (stablePanel && !full && section && measured === next && panel.clientHeight > section.offsetHeight + 1) return;
        measured = next;
        setFrame(next);
      }
      if (width && height) resize(old => old.width === width && old.height === height ? old : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (panel) observer.observe(panel);
    const reopen = sidebar && new MutationObserver(measure);
    if (sidebar && reopen) reopen.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    return () => { observer.disconnect(); reopen?.disconnect(); };
  }, [enabled, full, stablePanel]);
  return { box, size, frame, visible, dock, setDock };
}
