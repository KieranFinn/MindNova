import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { isComposingKey } from '../shared/keyboard';
import { usePresent } from '../shared/Linger';
import { preferences } from '../shared/preferences';
import type { Drawer } from '../shared/types';

type Side = NonNullable<Drawer>;
const pref = (side: Side) => 'mindnova.fold.' + side;
const initial = (side: Side) => preferences.getItem(pref(side)) === 'yes';

/** 只有主动开过的抽屉才滑出。切换栏数直接就位，退场第一帧就交还键盘和指针。 */
export function useDrawerSide(side: NonNullable<Drawer>, active: Drawer) {
  const open = active === side;
  const covered = !!active && !open;
  const closing = usePresent(open) && !open;
  const ref = useCallback((el: HTMLElement | null) => {
    if (el) el.inert = covered || (closing && getComputedStyle(el).position === 'fixed');
  }, [closing, covered]);
  return { ref, id: side + '-sidebar', className: side + '-sidebar' + (open ? ' drawer-open' : closing ? ' drawer-closing' : '') };
}

/** 侧栏是否悬浮由布局决定。常驻栏不盖遮罩，窗口变宽后也不保留失效的打开状态。 */
export function useDrawer() {
  const shell = useRef<HTMLDivElement>(null);
  const [drawer, set] = useState<Drawer>(null);
  const [folded, setFolded] = useState(() => ({ left:initial('left'), right:initial('right') }));
  const fold = useCallback((side: Side, value: boolean) => {
    setFolded(before => before[side] === value ? before : { ...before, [side]:value });
    preferences.setItem(pref(side), value ? 'yes' : 'no');
  }, []);
  const origin = useRef<HTMLElement>();
  const show = useCallback((side: Drawer) => {
    const panel = side && shell.current?.querySelector('.' + side + '-sidebar');
    const floating = panel && getComputedStyle(panel).position === 'fixed';
    const trigger = floating && shell.current?.querySelector<HTMLElement>('.regions-button:focus,.tools-button:focus');
    if (trigger) origin.current = trigger;
    if (side && !floating) fold(side, false);
    set(floating ? side : null);
  }, [fold]);
  const toggle = useCallback((side: Side) => {
    const panel = shell.current?.querySelector('.' + side + '-sidebar');
    if (!panel) return;
    if (getComputedStyle(panel).position === 'fixed') show(drawer === side ? null : side);
    else fold(side, !folded[side]);
  }, [drawer, fold, folded, show]);
  useLayoutEffect(() => {
    // 只接管从入口按钮进来的键盘焦点。新建、引用、回到网页已有自己的焦点，不争抢。
    if (!drawer) {
      const active = origin.current && shell.current?.querySelector(':focus');
      if (!active || active.closest('aside,.drawer-scrim')) origin.current?.focus({ preventScroll: true });
      origin.current = undefined;
      return;
    }
    if (origin.current && !shell.current?.querySelector('dialog:focus-within,.drawer-open:focus-within')) {
      shell.current?.querySelector<HTMLElement>('.drawer-open .drawer-close')?.focus({ preventScroll: true });
    }
    const resize = () => show(drawer);
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (event.target instanceof Element && event.target.closest('dialog, input, textarea, select, [contenteditable]')) return;
      set(null);
    };
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', key);
    };
  }, [drawer, show]);
  return [drawer, show, shell, { drawer, folded, toggle, fold }] as const;
}
