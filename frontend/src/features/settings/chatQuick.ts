import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { getModelCatalog } from '../../shared/api';
import { timing } from '../../shared/motion';
import { useRead } from '../../shared/useRead';
import type { ModelCatalog, ModelSettings } from '../../shared/types';

const names: Record<string, string> = {
  none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大',
};
export const effortName = (level?: string) => level ? names[level] ?? level : '默认';

export function amount(value: number) {
  if (value % 1048576 === 0) return value / 1048576 + 'M';
  if (value % 1024 === 0) return value / 1024 + 'K';
  return value.toLocaleString();
}

// 只有点过入口的当前连接才能查目录。临时缓存不跨模板、凭据版本或组件生命周期。
export function useQuickCatalog(settings: ModelSettings, open: boolean) {
  const key = JSON.stringify([settings.chatQuick?.profileId, settings.baseUrl, settings.version]);
  const cache = useRef<{ key: string; time: number; data: ModelCatalog }>();
  const result = useRead([key, open], async signal => {
    if (cache.current?.key === key && Date.now() - cache.current.time < 60000) return cache.current.data;
    const data = await getModelCatalog({
      scope: 'chat', baseUrl: settings.baseUrl, expectedVersion: settings.version!,
    }, signal);
    if (!signal.aborted) cache.current = { key, data, time: Date.now() };
    return data;
  }, '读取模型列表失败，请刷新重试。', !open);
  return { ...result, refresh: () => { cache.current = undefined; result.retry(); } };
}

// 鼠标短暂停留才展开。横穿其他行去子菜单时，沿途的行不应抢走当前选项。
export function useQuickHover<T extends string>(active: T | undefined, navigate: (tab: T) => void) {
  const pending = useRef<number>();
  function cancel() {
    window.clearTimeout(pending.current);
    pending.current = undefined;
  }
  useLayoutEffect(() => cancel, [active]);
  return (tab: T) => {
    function schedule(e: PointerEvent<HTMLButtonElement>) {
      if (e.pointerType !== 'mouse' || e.buttons || tab === active || e.currentTarget.disabled) return;
      cancel();
      pending.current = window.setTimeout(() => navigate(tab), timing.quick);
    }
    return {
      onPointerEnter: schedule,
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        if (!active || pending.current == null) return;
        const direction = e.currentTarget.closest('.cq-menus')?.getAttribute('data-direction');
        const toward = direction === 'left' ? -e.movementX : direction === 'right' ? e.movementX
          : direction === 'up' ? -e.movementY : e.movementY;
        if (toward > 0) schedule(e);
      },
      onPointerLeave: cancel,
      onPointerDown: cancel,
      onClick: () => { cancel(); navigate(tab); },
    };
  };
}

// 先为子菜单留好位置，展开时鼠标下的入口不会移动。窄窗改为上下排列。
export function useQuickPopup(host: RefObject<HTMLDivElement>, open: string | undefined, close: () => void) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = host.current;
    const panel = popup.current;
    const field = bar?.parentElement;
    if (!open || !bar || !panel || !field) return;
    const viewport = window.visualViewport;
    function place() {
      const anchor = field!.getBoundingClientRect();
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const above = anchor.top - y - 16, below = y + height - anchor.bottom - 16;
      const up = above >= below;
      const space = Math.max(80, above, below);
      const main = Math.min(286, width - 16), detail = Math.min(340, width - 16), gap = 6;
      const total = main + detail + gap;
      const stacked = total > width - 16;
      const flip = !stacked && anchor.left + total > x + width - 8 && anchor.left - detail - gap >= x + 8;
      const left = Math.max(x + 8, Math.min(anchor.left, x + width - 8 - (stacked ? detail : total)));
      panel!.dataset.direction = stacked ? (up ? 'up' : 'down') : flip ? 'left' : 'right';
      panel!.toggleAttribute('data-single', stacked && space < 280);
      panel!.style.setProperty('--cq-home', main + 'px');
      panel!.style.setProperty('--cq-detail', detail + 'px');
      Object.assign(panel!.style, {
        left: flip ? 'auto' : left + 'px',
        right: flip ? Math.max(window.innerWidth - x - width + 8, window.innerWidth - anchor.left - main) + 'px' : 'auto',
        gap: gap + 'px',
        alignItems: stacked || !up ? 'flex-start' : 'flex-end',
        maxHeight: space + 'px',
        top: up ? 'auto' : anchor.bottom + 6 + 'px',
        bottom: up ? window.innerHeight - anchor.top + 6 + 'px' : 'auto',
      });
    }
    const outside = (e: Event) => {
      if (!bar.contains(e.target as Node)) close();
    };
    const observer = new ResizeObserver(place);
    observer.observe(field);
    place();
    panel.querySelector<HTMLElement>('[data-page="' + open + '"]')?.focus({preventScroll:true});
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside, true);
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside, true);
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [host, open, close]);
  return popup;
}
