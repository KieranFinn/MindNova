import { useLayoutEffect, useRef } from 'react';
import type { Panes } from '../shared/PaneButton';
import { bindSplitter, clampSize, ratio, reflect, saveRatio, type Range } from '../shared/splitter';

type Side = 'left' | 'right';
type Props = Pick<Panes, 'folded' | 'toggle' | 'drawer'> & { dock: boolean };

function edge(side: Side, closed: boolean, toggle: Props['toggle'], dock: boolean) {
  const left = side === 'left';
  const name = (closed ? '展开' : '收起') + (left ? '左侧栏' : '右侧栏');
  return <div className={'pane-boundary boundary-' + side} data-closed={closed || undefined}>
    <div className={'splitter column-split' + (dock && !left ? ' interaction-divider' : '')}
      role="separator" aria-orientation="vertical" aria-controls={side + '-sidebar'} tabIndex={0}
      aria-label={left ? '调整左栏与对话的宽度' : '调整对话与右栏的宽度'}
      aria-description="拖动或按左右方向键调整宽度，双击分隔线或按回车恢复默认" />
    <button className="edge-toggle" type="button" aria-expanded={!closed} aria-controls={side + '-sidebar'}
      aria-label={name} aria-description={closed ? undefined : '拖动调整宽度'} onClick={() => toggle(side)} />
  </div>;
}

/** 一次分配三栏。折叠、抽屉和窗口临时缩小都不改用户设定，也不移动交互页的 DOM。 */
export function InteractionDivider({ folded, drawer, toggle, dock }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const { left, right } = folded;
  useLayoutEffect(() => {
    const host = ref.current!;
    const root = host.closest<HTMLElement>('.app-shell')!;
    function setup(side: Side) {
      const box = host.querySelector<HTMLElement>('.boundary-' + side)!;
      const panel = root.querySelector<HTMLElement>('.' + side + '-sidebar')!;
      const grip = box.querySelector<HTMLElement>('.splitter')!;
      const key = side === 'right' && dock ? 'mindnova.interaction.width' : 'mindnova.pane.' + side;
      let saved = ratio(key), share = saved;
      let range: Range = { min: 0, max: 0, value: 0 };
      const release = bindSplitter(grip, {
        reverse: side === 'right',
        read: () => range,
        preview: pixels => { share = pixels / screenWidth; layout(); },
        finish: cancelled => {
          if (cancelled) { share = saved; layout(); }
          else if (share !== saved) { saved = share; saveRatio(key, saved); }
        },
        reset: () => { share = saved = undefined; saveRatio(key); layout(); },
      }, box.querySelector<HTMLElement>('.edge-toggle')!);
      const property = '--pane-' + side;
      return {
        measure(closed: boolean) {
          const floating = getComputedStyle(panel).position === 'fixed';
          if (box.hidden !== floating) box.hidden = floating;
          return !floating && !closed;
        },
        desired: (fallback: number) => share === undefined ? fallback : screenWidth * share,
        paint(value: number, min: number, max: number) {
          if (value !== range.value) root.style.setProperty(property, value + 'px');
          range = { min, max, value };
          reflect(grip, side === 'left' ? '左栏宽度' : '右栏宽度', range);
        },
        dispose() { release(); root.style.removeProperty(property); },
      };
    }
    let screenWidth = 0;
    const a = setup('left'), b = setup('right');
    function layout() {
      screenWidth = root.clientWidth;
      if (!screenWidth) return;
      const pinned = dock && screenWidth >= 720;
      const shownA = a.measure(left), shownB = b.measure(right);
      const minA = shownA ? (pinned ? 200 : 220) : 0;
      const minB = shownB ? (pinned ? 350 : 280) : 0;
      const space = Math.max(minA + minB, screenWidth - (pinned ? 350 : 400));
      const first = pinned ? clampSize(screenWidth * .15, 200, 262) : clampSize(screenWidth * .20, 232, 272);
      const last = pinned ? screenWidth / 2 : clampSize(screenWidth * .26, 300, 360);
      const l = shownA ? clampSize(a.desired(first), minA, space - minB) : 0;
      const r = shownB ? clampSize(b.desired(last), minB, space - l) : 0;
      a.paint(l, minA, shownA ? space - r : 0);
      b.paint(r, minB, shownB ? space - l : 0);
    }
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(root);
    return () => { observer.disconnect(); a.dispose(); b.dispose(); };
  }, [dock, left, right]);

  return <div className="pane-edges" ref={ref} hidden={!!drawer}>
    {edge('left', left, toggle, dock)}
    {edge('right', right, toggle, dock)}
  </div>;
}
