import { useLayoutEffect, useRef } from 'react';
import { preferences } from '../shared/preferences';
import { isSubmitKey } from '../shared/keyboard';
import { perFrame } from '../shared/motion';

const KEY = 'mindnova.interaction.width';
const MIN = 350;

/** 连续拖动只更新实际宽度。首选比例独立保存，不让窄窗口的临时限制覆盖它。 */
export function InteractionDivider() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const grip = ref.current;
    const root = grip?.closest<HTMLElement>('.app-shell');
    if (!grip || !root) return;
    const saved = Number(preferences.getItem(KEY));
    let share = saved > 0 && saved < 1 ? saved : 0.5;
    let committed = share;
    let drag: { id: number; offset: number; initial: number } | undefined;
    let screen = 0, edge = 0, max = 0, width = 0;
    const clamp = (n: number) => Math.max(MIN, Math.min(Math.round(n), max));
    const reflect = (pixels = clamp(screen * share)) => {
      if (pixels === width) return;
      width = pixels;
      root.style.setProperty('--dock-width', width + 'px');
      grip.setAttribute('aria-valuenow', String(width));
      grip.setAttribute('aria-valuetext', '右栏宽度 ' + width + ' 像素');
    };
    const measure = () => {
      const box = root.getBoundingClientRect();
      const left = root.querySelector<HTMLElement>('.left-sidebar');
      const occupied = left && getComputedStyle(left).position !== 'fixed' ? left.getBoundingClientRect().width : 0;
      screen = box.width;
      edge = box.right;
      const limit = Math.max(MIN, Math.floor(screen - occupied - MIN));
      if (limit !== max) grip.setAttribute('aria-valuemax', String(limit));
      max = limit;
      reflect();
    };
    const save = () => {
      if (committed === share) return;
      committed = share;
      preferences.setItem(KEY, String(share));
    };
    const setWidth = (pixels: number) => {
      const next = clamp(pixels);
      if (!screen || next === width) return;
      share = next / screen;
      reflect(next);
    };
    const paint = perFrame((x: number) => {
      if (drag) setWidth(edge - x + drag.offset);
    });
    const reset = () => { share = 0.5; reflect(); save(); };
    const finish = (revert = false) => {
      if (!drag) return;
      const { id, initial } = drag;
      if (revert) paint.cancel(); else paint.flush();
      drag = undefined;
      delete root.dataset.sizing;
      if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
      if (revert) { share = initial; reflect(); }
      else save();
    };
    const stop = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) finish(e.type === 'pointercancel');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    const events = new AbortController();
    const { signal } = events;
    window.addEventListener('blur', () => finish(), { signal });
    grip.addEventListener('pointerdown', e => {
      if (drag || e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, offset: e.clientX - edge + width, initial: share };
      root.dataset.sizing = 'true';
    }, { signal });
    grip.addEventListener('pointermove', e => {
      if (drag?.id === e.pointerId) paint(e.clientX);
    }, { signal });
    grip.addEventListener('pointerup', stop, { signal });
    grip.addEventListener('pointercancel', stop, { signal });
    grip.addEventListener('lostpointercapture', stop, { signal });
    grip.addEventListener('dblclick', reset, { signal });
    grip.addEventListener('keydown', e => {
      if (e.key === 'Escape' && drag) { e.preventDefault(); finish(true); return; }
      if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
      const step = e.shiftKey ? 64 : 16;
      if (e.key === 'ArrowLeft') setWidth(width + step);
      else if (e.key === 'ArrowRight') setWidth(width - step);
      else if (e.key === 'Home') setWidth(MIN);
      else if (e.key === 'End') setWidth(max);
      else if (isSubmitKey(e)) { e.preventDefault(); reset(); return; }
      else return;
      e.preventDefault();
      save();
    }, { signal });
    return () => {
      events.abort();
      observer.disconnect();
      finish();
      root.style.removeProperty('--dock-width');
    };
  }, []);
  return <div className="interaction-divider" role="separator" tabIndex={0} ref={ref}
    aria-label="调整对话与右栏的宽度" aria-orientation="vertical" aria-valuemin={MIN}
    title="拖动或按左右方向键调整宽度，双击或按回车恢复默认" />;
}
