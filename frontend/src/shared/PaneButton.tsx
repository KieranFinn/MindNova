import { useLayoutEffect, useRef, useState } from 'react';
import { onPhone } from './shell';

type Side = 'left' | 'right';
export type Panes = {
  drawer: Side | null;
  folded: Record<Side,boolean>;
  toggle: (which: Side) => void;
  docked: boolean;
  search: (all:boolean) => void;
};

export function SearchButton({ panes }: {panes:Panes}) {
  return <button type="button" className="icon-button pane-switch" title="搜索全部对话" aria-label="搜索全部对话"
    aria-keyshortcuts="Meta+k Control+k" onClick={() => panes.search(true)}>
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" width="20" height="20" aria-hidden="true">
      <circle cx="8.5" cy="8.5" r="5.7" /><path d="m13 13 4.3 4.3" strokeLinecap="round" />
    </svg>
  </button>;
}

/** 让 CSS 决定何时变成抽屉。切换宽度或停靠时仍使用同一个键盘焦点。 */
export function PaneButton({ side, panes }: { side:Side; panes:Panes }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [floating, setFloating] = useState(false);
  useLayoutEffect(() => {
    const panel = ref.current?.closest('.app-shell')?.querySelector('.' + side + '-sidebar');
    if (!panel) return;
    const check = () => setFloating(getComputedStyle(panel).position === 'fixed');
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, [side, panes.docked]);
  const left = side === 'left';
  const expanded = floating ? panes.drawer === side : !panes.folded[side];
  const name = (expanded ? '收起' : '打开') + (left ? '区域栏' : '探索工具');
  return <button ref={ref} type="button" className={'icon-button pane-switch ' + (left ? 'regions-button' : 'tools-button')}
    title={name} aria-label={name} aria-expanded={expanded} aria-controls={side + '-sidebar'} onClick={() => panes.toggle(side)}>
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true" width="20" height="20">
      {onPhone && floating ? left
        ? <path d="M2 4.5h16M2 10h12M2 15.5h16" strokeLinecap="round" />
        : <>
          <path d="M10 6.5v3.25m-5 3L10 9.5l5 3.25" strokeLinecap="round" strokeLinejoin="round"/>
          <circle cx="10" cy="4.5" r="2.35"/><circle cx="4" cy="14.75" r="2.35"/><circle cx="16" cy="14.75" r="2.35"/>
        </>
        : <><rect x="1.75" y="3" width="16.5" height="14" rx="2.5" />
          <path d={left ? 'M7 3v14' : 'M13 3v14'} /></>}
      {expanded && <rect x={left ? 2 : 13} y="3.7" width="5" height="12.6" fill="currentColor" stroke="none" opacity=".22" />}
    </svg>
  </button>;
}
