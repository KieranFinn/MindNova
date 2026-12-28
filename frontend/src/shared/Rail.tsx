import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react';

/** 复用按钮的语义和实际位置。选中底色跟着标签走，不依赖标签数量、字体或固定宽度。 */
export const Rail = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<'div'>>(function Rail(
  { className, ...props }, ref,
) {
  const rail = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => rail.current!, []);
  useLayoutEffect(() => {
    const node = rail.current!;
    let last: { button: HTMLElement; x: number; y: number; width: number; height: number } | undefined;
    const align = () => {
      const button = node.querySelector<HTMLElement>(':scope > :is([aria-pressed="true"], [aria-selected="true"])');
      if (!button?.offsetWidth) {
        if (last) node.removeAttribute('data-aligned');
        last = undefined;
        return;
      }
      const { offsetLeft: x, offsetTop: y, offsetWidth: width, offsetHeight: height } = button;
      if (last?.button === button && x === last.x && y === last.y && width === last.width && height === last.height) return;
      // 只在选项之间滑动。窗口改变尺寸时底色直接贴住按钮，不能落后于鼠标。
      node.dataset.aligned = last && last.button !== button ? 'move' : '';
      last = { button, x, y, width, height };
      node.style.setProperty('--rail-at', `translate(${x}px,${y}px)`);
      node.style.setProperty('--rail-width', width + 'px');
      node.style.setProperty('--rail-height', height + 'px');
    };
    const size = new ResizeObserver(align);
    const observe = () => {
      size.disconnect();
      size.observe(node);
      for (const option of node.children) size.observe(option);
      align();
    };
    const changes = new MutationObserver(records => {
      if (records.some(entry => entry.type === 'childList' && entry.target === node)) observe();
      else align();
    });
    changes.observe(node, { attributes: true, attributeFilter: ['aria-pressed', 'aria-selected'], subtree: true, childList: true });
    observe();
    return () => { changes.disconnect(); size.disconnect(); };
  }, []);
  return <div ref={rail} className={'rail ' + (className ?? '')} {...props} />;
});
