import { isSubmitKey } from './keyboard';
import { perFrame } from './motion';
import { preferences } from './preferences';

/** 存比例，像素上下限只在当前窗口生效。未设置时仍使用跟随内容的自然高度。 */
export function ratio(key: string) {
  const value = Number(preferences.getItem(key));
  return value > 0 && value < 1 ? value : undefined;
}

export function saveRatio(key: string, value?: number) {
  if (value === undefined) preferences.removeItem(key);
  else preferences.setItem(key, String(value));
}

export type Range = { min: number; max: number; value: number };
export function clampSize(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** 将键盘、指针与辅助功能读到的界限保持一致。 */
export function reflect(grip: HTMLElement, name: string, { min, max, value }: Range) {
  const put = (key: string, next: number | string) => {
    if (grip.getAttribute(key) !== String(next)) grip.setAttribute(key, String(next));
  };
  put('aria-valuemin', min);
  put('aria-valuemax', max);
  put('aria-valuenow', value);
  put('aria-valuetext', name + ' ' + value + ' 像素');
}

interface Split {
  reverse?: boolean;
  read: () => Range;
  preview: (pixels: number) => void;
  finish: (cancelled: boolean) => void;
  reset: () => void;
}

/** 四周的分隔线共享手势。只捕获正在拖动的指针，每帧最多更新一次，松手才写入偏好。 */
export function bindSplitter(grip: HTMLElement, split: Split, toggle?: HTMLElement) {
  const root = grip.closest<HTMLElement>('.app-shell')!;
  const across = grip.getAttribute('aria-orientation') === 'vertical';
  const axis = across ? 'clientX' : 'clientY';
  const sign = split.reverse ? -1 : 1;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let drag: { id: number; start: number; initial: Range; owner: HTMLElement } | undefined;
  let moved = false;
  const paint = perFrame((at: number) => {
    if (!drag) return;
    const { start, initial } = drag;
    const next = clampSize(initial.value + sign * (at - start), initial.min, initial.max);
    if (next !== split.read().value) split.preview(next);
  });
  const end = (cancelled: boolean) => {
    if (!drag) return;
    const { id, initial, owner } = drag;
    if (cancelled) paint.cancel(); else paint.flush();
    drag = undefined;
    delete root.dataset.sizing;
    delete grip.dataset.active;
    if (owner.hasPointerCapture(id)) owner.releasePointerCapture(id);
    split.finish(cancelled || initial.value === split.read().value);
  };
  const cancel = () => end(true);
  const begin = (e: PointerEvent) => {
    if (drag || e.button !== 0 || !e.isPrimary || root.dataset.sizing || root.classList.contains('dragging')) return;
    moved = false;
    const initial = split.read();
    if (initial.min >= initial.max || !grip.getClientRects().length) return;
    e.preventDefault();
    grip.focus({ preventScroll: true });
    const owner = e.currentTarget as HTMLElement;
    owner.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, start: e[axis], initial, owner };
    root.dataset.sizing = across ? 'width' : 'height';
    grip.dataset.active = '';
  };
  const move = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    if (Math.abs(e[axis] - drag.start) >= 3) moved = true;
    if (moved || drag.owner === grip) paint(e[axis]);
  };
  const up = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    move(e);
    end(false);
  };
  const interrupt = (e: PointerEvent) => { if (drag?.id === e.pointerId) cancel(); };
  // 短条和分隔线共用一次拖动。只有轻点短条才开合侧栏。
  for (const el of toggle ? [grip, toggle] : [grip]) {
    el.addEventListener('pointerdown', begin, options);
    el.addEventListener('pointermove', move, options);
    el.addEventListener('pointerup', up, options);
    el.addEventListener('pointercancel', interrupt, options);
    el.addEventListener('lostpointercapture', interrupt, options);
  }
  toggle?.addEventListener('click', e => {
    if (moved && e.detail) { e.preventDefault(); e.stopPropagation(); }
  }, options);
  window.addEventListener('blur', cancel, options);
  window.addEventListener('pagehide', cancel, options);
  window.addEventListener('resize', cancel, options);
  grip.addEventListener('dblclick', e => {
    if (e.button === 0 && !drag) split.reset();
  }, options);
  grip.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drag) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
      return;
    }
    if (root.dataset.sizing || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const { min, max, value } = split.read();
    const step = sign * (e.shiftKey ? 64 : 16);
    let next: number;
    if (e.key === (across ? 'ArrowRight' : 'ArrowDown')) next = value + step;
    else if (e.key === (across ? 'ArrowLeft' : 'ArrowUp')) next = value - step;
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    else if (isSubmitKey(e)) { e.preventDefault(); split.reset(); return; }
    else return;
    e.preventDefault();
    const size = clampSize(next, min, max);
    if (size !== value) { split.preview(size); split.finish(false); }
  }, options);
  return () => { controller.abort(); cancel(); };
}
