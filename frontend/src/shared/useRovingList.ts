import { useLayoutEffect, useRef, type RefObject } from 'react';
import { isComposingKey } from './keyboard';

const row = '[data-roving-item]';
const controls = 'button:not(form button),a[href],[role="button"][tabindex],summary[data-roving-item]';
const unavailable = '[aria-hidden="true"],[hidden],[inert],.leaving';
function attach(root: HTMLElement) {
  const items = () => Array.from(root.querySelectorAll<HTMLElement>(row))
    .filter(el => !el.closest(unavailable));
  const buttons = (el: HTMLElement) => (el.matches(controls) ? [el] : Array.from(el.querySelectorAll<HTMLElement>(controls)))
    .filter(b => b.closest(row) === el && !b.matches(':disabled') && !b.closest(unavailable));
  const primary = (el?: HTMLElement) => {
    if (!el) return;
    const choices = buttons(el);
    return choices.find(b=>b.hasAttribute('data-roving-primary')) ?? choices[0];
  };
  let tab: HTMLElement | undefined;
  const decide = (target?: HTMLElement) => {
    if (tab && tab !== target && tab.tabIndex !== -1) tab.tabIndex = -1;
    tab = target;
    if (tab && tab.getAttribute('tabindex') !== '0') tab.tabIndex = 0;
  };
  const refresh = () => {
    const list = items();
    const focused = root.ownerDocument.activeElement;
    const active = focused instanceof HTMLElement && root.contains(focused) && focused.matches(controls)
      && focused.closest(row) && !focused.closest(unavailable) && !focused.matches(':disabled') ? focused : undefined;
    const target = active ?? primary(list.find(el => el.dataset.selected === 'true')) ?? primary(list[0]);
    for (const button of root.querySelectorAll<HTMLElement>(controls)) {
      if (button !== target && button.tabIndex !== -1 && button.closest(row)) button.tabIndex = -1;
    }
    decide(target);
  };
  const focus = (event: FocusEvent) => {
    const current = event.target;
    if (current instanceof HTMLElement && current.matches(controls) && current.closest(row)) decide(current);
  };
  const key = (event: KeyboardEvent) => {
    const current = event.target;
    if (event.defaultPrevented || isComposingKey(event) || event.metaKey || event.ctrlKey || event.altKey ||
        !(current instanceof HTMLElement) || !current.matches(controls)) return;
    const here = current.closest<HTMLElement>(row);
    if (!here) return;
    if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      const rect = current.getBoundingClientRect();
      const menu = new MouseEvent('contextmenu',{ bubbles:true, cancelable:true, clientX:rect.left+12, clientY:rect.bottom });
      if (!current.dispatchEvent(menu)) event.preventDefault();
      return;
    }
    if (event.shiftKey) return;
    let next: HTMLElement | undefined;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const choices = buttons(here);
      const i = choices.indexOf(current);
      next = choices[(i + (event.key === 'ArrowLeft' ? -1 : 1) + choices.length) % choices.length];
    } else if (['ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
      const list = items();
      const i = list.indexOf(here);
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : i + (event.key === 'ArrowUp' ? -1 : 1);
      next = primary(list[Math.min(Math.max(0, to), list.length - 1)]);
    } else return;
    if (!next) return;
    event.preventDefault();
    next.focus({preventScroll:true});
    next.scrollIntoView({block:'nearest',inline:'nearest'});
  };
  const observer = new MutationObserver(refresh);
  refresh();
  observer.observe(root, { childList:true, subtree:true, attributes:true,
    attributeFilter:['data-selected', 'hidden', 'aria-hidden', 'disabled', 'inert'] });
  root.addEventListener('focusin', focus);
  root.addEventListener('keydown', key);
  return () => {
    observer.disconnect();
    root.removeEventListener('focusin', focus);
    root.removeEventListener('keydown', key);
  };
}

/** 每个列表只占一次 Tab。上下换行，左右访问本行操作，编辑框仍用自己的键盘行为。 */
export function useRovingList<T extends HTMLElement = HTMLDivElement>(existing?: RefObject<T>) {
  const inner = useRef<T>(null);
  const list = existing ?? inner;
  const active = useRef<{ element: T; detach: () => void }>();
  useLayoutEffect(() => {
    const element = list.current;
    if (active.current?.element === element) return;
    active.current?.detach();
    active.current = element ? { element, detach:attach(element) } : undefined;
  });
  useLayoutEffect(() => () => { active.current?.detach(); active.current = undefined; }, []);
  return list;
}
