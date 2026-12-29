import { useLayoutEffect, useRef } from 'react';
import { bindSplitter, clampSize, ratio, reflect, saveRatio, type Range } from './splitter';
import { rowTitle } from './SectionDivider';

type Slot = 'tree' | 'map' | 'full';

/** 自由区从下边缘量起。左侧清单、右侧星图、全屏各自记住比例，不改图谱坐标。 */
export function ShelfDivider({slot}: {slot: Slot}) {
  const ref = useRef<HTMLDivElement>(null);
  const tree = slot === 'tree';
  const name = tree ? '左栏自由区' : '图谱自由区';
  useLayoutEffect(() => {
    const grip = ref.current!;
    const host = grip.parentElement!;
    const shelf = grip.nextElementSibling as HTMLElement;
    const main = grip.previousElementSibling as HTMLElement;
    const key = 'mindnova.shelf.' + slot;
    let saved = ratio(key), share = saved;
    let total = 0;
    let range: Range = { min: 0, max: 0, value: 0 };
    const measure = () => {
      if (!host.clientWidth || !host.clientHeight) return;
      total = main.offsetHeight + shelf.offsetHeight;
      const min = tree ? (shelf.querySelector('.node-tree') ? 68 : 36) : shelf.querySelector('.shelf-empty') ? 46 : 54;
      const max = Math.max(min, Math.min(Math.floor(total * (tree ? .8 : .6)), total - (tree ? 40 : 152)));
      const value = share === undefined ? shelf.offsetHeight : clampSize(share * total, min, max);
      const height = share === undefined ? '' : value + 'px';
      if (shelf.style.flexBasis !== height) {
        shelf.style.flexBasis = height;
        shelf.toggleAttribute('data-sized', share !== undefined);
      }
      if (!tree) shelf.toggleAttribute('data-slim', share !== undefined && value < 94);
      range = { min: Math.min(value, min), max: Math.max(value, max), value };
      reflect(grip, name + '高度', range);
    };
    const unbind = bindSplitter(grip, {
      reverse: true,
      read: () => range,
      preview: n => { if (total) { share = n / total; measure(); } },
      finish: cancel => {
        if (cancel) { share = saved; measure(); }
        else { saved = share; saveRatio(key, saved); }
      },
      reset: () => { saved = share = undefined; saveRatio(key); measure(); },
    });
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(main);
    observer.observe(shelf);
    measure();
    return () => {
      unbind();
      observer.disconnect();
      shelf.style.removeProperty('flex-basis');
      shelf.removeAttribute('data-sized');
      shelf.removeAttribute('data-slim');
    };
  }, [slot, name, tree]);
  return <div className="splitter row-split shelf-split" ref={ref} role="separator"
    aria-orientation="horizontal" aria-label={'调整' + name + '高度'} title={rowTitle} tabIndex={0} />;
}
