import { useLayoutEffect, useRef } from 'react';
import { preferences } from '../shared/preferences';

const KEY = 'mindnova.interaction.width';
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

/** 仅持久化用户选定的比例。连续拖动只更新布局，不让对话、输入框与图谱跟着重渲染。 */
export function InteractionDivider() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const grip = ref.current;
    const root = grip?.closest<HTMLElement>('.app-shell');
    const side = root?.querySelector<HTMLElement>('.right-sidebar');
    if (!grip || !root || !side) return;
    const saved = Number(preferences.getItem(KEY));
    let share = Number.isFinite(saved) && saved > 0 && saved < 1 ? saved : 0.5;
    let drag: { id: number; offset: number; initial: number } | undefined;
    let ticket = 0, intent = 0;
    let screen = 0, edge = 0, min = 0, max = 0;
    const reflect = () => {
      const pixels = clamp(Math.round(screen * share), min, max);
      root.style.setProperty('--dock-width', pixels + 'px');
      grip.setAttribute('aria-valuemin', String(min));
      grip.setAttribute('aria-valuemax', String(max));
      grip.setAttribute('aria-valuenow', String(pixels));
      grip.setAttribute('aria-valuetext', '右栏宽度 ' + pixels + ' 像素');
    };
    const measure = () => {
      const box = root.getBoundingClientRect();
      const left = root.querySelector<HTMLElement>('.left-sidebar');
      const width = left && getComputedStyle(left).position !== 'fixed' ? left.getBoundingClientRect().width : 0;
      screen = box.width;
      edge = box.right;
      min = 350;
      max = Math.max(min, Math.floor(screen - width - 350));
      reflect();
    };
    const save = () => preferences.setItem(KEY, String(share));
    const setWidth = (pixels: number) => {
      if (!screen) return;
      share = clamp(pixels, min, max) / screen;
      reflect();
    };
    const paint = () => {
      ticket = 0;
      if (drag) setWidth(edge - intent + drag.offset);
    };
    const reset = () => {
      share = 0.5;
      reflect();
      save();
    };
    const start = (e: PointerEvent) => {
      if (drag || e.button !== 0 || !e.isPrimary) return;
      e.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, offset: e.clientX - side.getBoundingClientRect().left, initial: share };
      root.dataset.sizing = 'true';
    };
    const move = (e: PointerEvent) => {
      if (drag?.id !== e.pointerId) return;
      intent = e.clientX;
      if (!ticket) ticket = requestAnimationFrame(paint);
    };
    const finish = (revert: boolean) => {
      if (!drag) return;
      const { id, initial } = drag;
      if (ticket) { cancelAnimationFrame(ticket); paint(); }
      drag = undefined;
      delete root.dataset.sizing;
      if (grip.hasPointerCapture(id)) grip.releasePointerCapture(id);
      if (revert) { share = initial; reflect(); }
      else save();
    };
    const stop = (e: PointerEvent) => {
      if (drag?.id === e.pointerId) finish(e.type === 'pointercancel');
    };
    const blur = () => finish(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag) { finish(true); return; }
      if (drag || e.altKey || e.ctrlKey || e.metaKey) return;
      const step = e.shiftKey ? 64 : 16;
      const width = side.getBoundingClientRect().width;
      if (e.key === 'ArrowLeft') setWidth(width + step);
      else if (e.key === 'ArrowRight') setWidth(width - step);
      else if (e.key === 'Home') setWidth(min);
      else if (e.key === 'End') setWidth(max);
      else if (e.key === 'Enter') reset();
      else return;
      e.preventDefault();
      save();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener('resize', measure);
    window.addEventListener('blur', blur);
    grip.addEventListener('pointerdown', start);
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
    grip.addEventListener('lostpointercapture', stop);
    grip.addEventListener('dblclick', reset);
    grip.addEventListener('keydown', key);
    return () => {
      finish(false);
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('blur', blur);
      grip.removeEventListener('pointerdown', start);
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', stop);
      grip.removeEventListener('pointercancel', stop);
      grip.removeEventListener('lostpointercapture', stop);
      grip.removeEventListener('dblclick', reset);
      grip.removeEventListener('keydown', key);
      root.style.removeProperty('--dock-width');
    };
  }, []);
  return <div className="interaction-divider" role="separator" tabIndex={0} ref={ref}
    aria-label="调整对话与右栏的宽度" aria-orientation="vertical"
    title="拖动或按左右方向键调整宽度，双击或按回车恢复默认" />;
}
