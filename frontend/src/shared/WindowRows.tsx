import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

const refresh = new WeakMap<HTMLElement, () => void>();

type Props<T> = {
  list: RefObject<HTMLElement>;
  rows: readonly T[];
  pitch: number;
  keep: number[];
  threshold?: number;
  spacer?: 'li' | 'div';
  children: (item: T, position: number, total?: number) => ReactNode;
};

/** 只绘制视窗附近的普通行。当前、编辑和拖动中的行始终使用原 DOM，允许额外高度。 */
export function WindowRows<T>({ list, rows, pitch, keep, threshold = 320, spacer: Space = 'div', children }: Props<T>) {
  const count = rows.length;
  const long = count > threshold;
  const [view, set] = useState({ top: 0, end: 40, step: pitch });
  const [focus, pin] = useState(-1);
  // list 是父组件的 ref。等父节点挂好再订阅，首次打开对话框也能跟上滚动。
  useEffect(() => {
    const box = list.current;
    if (!box || !long) return;
    let step = pitch;
    let start = -1, stop = -1;
    const measure = (event?: Event) => {
      const height = box.clientHeight;
      if (!height) return;
      const extra = Math.max(0, box.scrollHeight - count * step);
      const pad = Math.max(20, Math.ceil(height * 2 / step));
      const offset = Math.max(0, Math.min(box.scrollHeight - height, box.scrollTop));
      const first = Math.max(0, Math.floor((offset - extra) / step));
      const last = Math.min(count, Math.ceil((offset + height) / step));
      // 保留一屏余量，短距离滚动只移动已有内容，不逐行触发 React 更新。
      if ((start === 0 || first >= start + pad / 2) && (stop === count || last <= stop - pad / 2)) return;
      const jumped = start >= 0 && (first < start || last > stop);
      start = Math.max(0, first - pad);
      stop = Math.min(count, last + pad);
      const next = { top: start, end: stop, step };
      const paint = () => set(old => old.top === next.top && old.end === next.end && old.step === next.step ? old : next);
      // 原生滚动一次跨出缓冲区时，在合成这帧之前填满。普通滚动保留异步调度。
      if (event?.isTrusted && jumped) flushSync(paint);
      else paint();
    };
    const resize = () => {
      const next = parseFloat(getComputedStyle(box).getPropertyValue('--row-step')) || pitch;
      if (step !== next) { step = next; stop = -1; }
      measure();
    };
    // 滚到另一端再用 Tab 或方向键，焦点仍接着原来的相邻行走。
    const follow = (event: FocusEvent) => {
      const target = event.type === 'focusin' ? event.target : event.relatedTarget;
      const row = target instanceof Element && box.contains(target) ? target.closest('[aria-posinset]') : null;
      pin(Number(row?.getAttribute('aria-posinset') ?? 0) - 1);
    };
    const size = new ResizeObserver(resize);
    size.observe(box);
    refresh.set(box, measure);
    box.addEventListener('scroll', measure, { passive: true });
    box.addEventListener('focusin', follow);
    box.addEventListener('focusout', follow);
    resize();
    return () => {
      size.disconnect();
      refresh.delete(box);
      box.removeEventListener('scroll', measure);
      box.removeEventListener('focusin', follow);
      box.removeEventListener('focusout', follow);
    };
  }, [list, long, count, pitch]);

  if (!long) return rows.map((item, i) => children(item, i));
  const rendered: ReactNode[] = [];
  let cursor = 0;
  function until(position: number) {
    if (position > cursor) rendered.push(<Space aria-hidden="true" key={'gap-' + cursor}
      style={{ height: (position - cursor) * view.step }} />);
    cursor = position;
  }
  const pinned = focus < 0 ? keep : [...keep, focus - 1, focus, focus + 1];
  const pins = pinned.filter(i => i >= 0 && i < count).sort((a, b) => a - b);
  function row(i: number) {
    if (i < cursor) return;
    until(i);
    rendered.push(children(rows[i], i, count));
    cursor++;
  }
  for (const i of pins) if (i < view.top) row(i);
  for (let i = view.top; i < Math.min(view.end, count); i++) row(i);
  for (const i of pins) if (i >= view.end) row(i);
  until(count);
  return rendered;
}

/** 仅移动指定栏。长标题比整栏高时固定上边缘，不在两个边缘来回校正。 */
export function revealRow(box: HTMLElement, row: HTMLElement) {
  const top = row.offsetParent === box ? row.offsetTop - box.scrollTop :
    row.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientTop;
  if (top < 0) box.scrollTop += Math.floor(top);
  else if (top + row.offsetHeight > box.clientHeight) {
    box.scrollTop += Math.ceil(top + Math.min(row.offsetHeight - box.clientHeight, 0));
  } else return;
  // 时间轴、键盘和树选择由布局阶段主动跳转，不等下一帧的原生滚动事件。
  refresh.get(box)?.();
}
