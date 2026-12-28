import type { PointerEvent as Press } from 'react';
import { isComposingKey } from '../../shared/keyboard';
import { windowShown } from '../../shared/shell';
import type { Point } from '../graph/layout';

const SLOP = 6;
const HOLD = 280;

interface Drag {
  lift: (at: Point) => void;
  move: (at: Point) => void;
  end: (at?: Point) => void;
  capture?: boolean;
}

export const canGrab = (event: Press) => event.isPrimary && event.button === 0 && !event.ctrlKey;

/** 只在拿起期间接管取消。输入法保留自己的 Esc，全屏和菜单不随拖动一起关闭。 */
export function watchDrag(signal: AbortSignal, cancel: () => void, active = () => true) {
  const options = { signal, capture: true };
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || isComposingKey(e)) return;
    if (active()) { e.preventDefault(); e.stopPropagation(); }
    cancel();
  }, options);
  window.addEventListener('shell', e => {
    if ((e as CustomEvent).detail !== 'back') return;
    if (active()) e.stopImmediatePropagation();
    cancel();
  }, options);
  window.addEventListener('visibilitychange', () => { if (!windowShown()) cancel(); }, options);
  window.addEventListener('touchstart', e => { if (e.touches.length > 1) cancel(); }, options);
}

/** 列表和胶囊共用一个手势。轻点不拦截，触摸先区分长按和滚动，取消时不给落点。 */
export function grab(event: Press<HTMLElement>, drag: Drag) {
  const { currentTarget: el, pointerId, pointerType, clientX: x, clientY: y } = event;
  const touch = pointerType === 'touch';
  const pressed = event.target as Element;
  if (!drag.capture && pressed.hasPointerCapture(pointerId)) pressed.releasePointerCapture(pointerId);
  const listeners = new AbortController();
  const { signal } = listeners;
  let lifted = false;
  const lift = (at: Point) => {
    if (!el.isConnected || signal.aborted) return clean();
    lifted = true;
    if (drag.capture && !el.hasPointerCapture(pointerId)) {
      try { el.setPointerCapture(pointerId); } catch { /* 窗口事件仍会接管。 */ }
    }
    drag.lift(at);
  };
  const timer = touch ? setTimeout(() => lift({ x, y }), HOLD) : undefined;
  const clean = () => {
    clearTimeout(timer);
    listeners.abort();
    if (drag.capture && el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
  };
  const finish = (at?: Point) => {
    if (signal.aborted) return;
    clean();
    if (lifted) drag.end(at);
  };
  const cancel = () => finish();
  watchDrag(signal, cancel, () => lifted);
  window.addEventListener('pointermove', point => {
    if (point.pointerId !== pointerId) return;
    const at = { x: point.clientX, y: point.clientY };
    if (lifted) return drag.move(at);
    if (Math.hypot(at.x - x, at.y - y) < SLOP) return;
    if (touch) clean();
    else lift(at);
  }, { signal });
  window.addEventListener('pointerup', point => {
    if (point.pointerId !== pointerId) return;
    if (lifted) point.preventDefault();
    finish({ x: point.clientX, y: point.clientY });
  }, { signal });
  window.addEventListener('pointercancel', point => { if (point.pointerId === pointerId) cancel(); }, { signal });
  window.addEventListener('blur', cancel, { signal });
  window.addEventListener('pagehide', cancel, { signal });
  if (touch) {
    window.addEventListener('contextmenu', e => { if (lifted) e.preventDefault(); }, { signal });
    if (drag.capture) window.addEventListener('touchmove', e => { if (lifted) e.preventDefault(); }, { signal, passive: false });
  }
  return clean;
}
