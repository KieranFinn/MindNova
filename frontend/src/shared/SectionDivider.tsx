import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEvent } from './useEvent';
import { preferences } from './preferences';
import { bindSplitter, clampSize, ratio, reflect, saveRatio, type Range } from './splitter';

type Section = 'region' | 'capsule';
const heightKey = (part: Section) => 'mindnova.height.' + part;
export const rowTitle = '上下拖动或按方向键调整高度，双击或按回车恢复默认';

/** 沿用原先的默认收纳。手动调过高度后，重开应用也能回到上次的开合状态。 */
export function useListOpen(part: Section) {
  const key = heightKey(part);
  const state = useState(() => !!ratio(key) && preferences.getItem(key + '.closed') !== 'yes');
  const [open] = state;
  useEffect(() => {
    if (ratio(key)) preferences.setItem(key + '.closed', open ? 'no' : 'yes');
  }, [key, open]);
  return state;
}

function outer(el: Element) {
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.position === 'fixed' || style.position === 'absolute') return 0;
  return el.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
}

/** 标题折行、搜索框、待确认表单都要留出实高。活动列表最少保留一行。 */
function minimum(panel: HTMLElement, list: HTMLElement) {
  const style = getComputedStyle(panel);
  let space = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth);
  for (const el of Array.from(panel.children)) {
    if (el !== list) space += outer(el);
    else if (!list.hidden && list.childElementCount) space += list.matches('.region-list') ? 40 : 34;
  }
  return Math.ceil(space);
}

function treeFloor(tree: HTMLElement | null) {
  if (!tree) return 0;
  const header = tree.querySelector<HTMLElement>('.section-heading')!;
  const shelf = tree.querySelector<HTMLElement>('.tree-shelf')!;
  // 树的上下内边距、至少一行节点，以及自由区的标题和首行。
  return Math.ceil(24 + outer(header) + 36 + 8 + (shelf.querySelector('.node-tree') ? 68 : 36));
}

interface Props {
  part: Section;
  compact: boolean;
  expand: (open: boolean) => void;
}

/** 拖动清单下沿。另一清单保留原高，思维脉络获得剩余空间。收起清单时暂时让出其位置。 */
export function SectionDivider({part, compact, expand}: Props) {
  const handle = useRef<HTMLDivElement>(null);
  const show = useEvent(expand);
  const folded = useEvent(() => compact);
  const region = part === 'region';
  const name = region ? '研究区域' : '灵感胶囊';
  useLayoutEffect(() => {
    const grip = handle.current!;
    const side = grip.closest<HTMLElement>('.left-sidebar')!;
    const panel = grip.previousElementSibling as HTMLElement;
    const list = panel.querySelector<HTMLElement>('.' + part + '-list')!;
    // 分隔条只依赖自己的清单。相邻清单可能尚未装入，也可能在切换时卸载。
    let fixed: Element[] = [];
    let other: HTMLElement | null = null;
    const key = heightKey(part);
    let saved = ratio(key), share = saved, opened = false;
    let room = 0;
    let range: Range = { min: 0, max: 0, value: 0 };
    const measure = () => {
      if (!side.clientHeight || !side.clientWidth) return;
      const tree = side.querySelector<HTMLElement>('.tree-section');
      const floor = treeFloor(tree);
      // 底部状态栏的自动上边距是可分配空间，空工作区也允许调节。
      room = Math.floor(side.clientHeight - fixed.reduce((n, el) => n + el.getBoundingClientRect().height, 0));
      const min = minimum(panel, list);
      const max = Math.max(min, room - (other?.offsetHeight ?? 0) - floor);
      const manual = share !== undefined && (!folded() || opened);
      const value = manual ? clampSize(share! * room, min, max) : panel.offsetHeight;
      const height = manual ? value + 'px' : '';
      if (panel.style.getPropertyValue('--pane-height') !== height) {
        panel.style.setProperty('--pane-height', height);
        panel.toggleAttribute('data-height', manual);
      }
      if (tree && tree.style.getPropertyValue('--tree-floor') !== floor + 'px')
        tree.style.setProperty('--tree-floor', floor + 'px');
      range = { min: Math.min(min, value), max: Math.max(max, value), value };
      reflect(grip, name + '高度', range);
    };
    const unbind = bindSplitter(grip, {
      read: () => range,
      preview: pixels => {
        if (room <= 0) return;
        if (folded() && !opened && pixels > range.value) { opened = true; show(true); }
        share = pixels / room;
        measure();
      },
      finish: cancel => {
        if (cancel) { share = saved; if (opened) show(false); }
        else {
          saved = share;
          saveRatio(key, saved);
          if (opened) preferences.removeItem(key + '.closed');
        }
        opened = false;
        measure();
      },
      reset: () => { saved = share = undefined; saveRatio(key); preferences.removeItem(key + '.closed'); measure(); },
    });
    let frame = 0;
    const schedule = () => { frame ||= requestAnimationFrame(() => { frame = 0; measure(); }); };
    const observer = new ResizeObserver(schedule);
    const changes = new MutationObserver(observe);
    function observe() {
      observer.disconnect();
      changes.disconnect();
      fixed = Array.from(side.querySelectorAll(':scope > :is(.brand-row,.sidebar-foot,.settings-button)'));
      other = side.querySelector<HTMLElement>(region ? '.capsule-section' : '.region-section');
      if (other) observer.observe(other);
      for (const el of [side, panel, ...fixed, ...Array.from(panel.children),
        ...side.querySelectorAll('.tree-section > .section-heading,.tree-shelf')]) observer.observe(el);
      for (const el of [side, panel, list]) changes.observe(el, { childList: true, attributes: el === list, attributeFilter: el === list ? ['hidden'] : undefined });
      schedule();
    }
    observe();
    measure();
    return () => {
      unbind();
      observer.disconnect();
      changes.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [name, region, part, show, folded]);

  return <div className={'splitter row-split ' + part + '-split'} ref={handle}
    role="separator" aria-label={'调整' + name + '高度'} aria-controls={part + '-section'}
    aria-orientation="horizontal" tabIndex={0} title={rowTitle} />;
}
