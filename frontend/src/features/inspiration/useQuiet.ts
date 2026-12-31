import { useCallback, useEffect, useRef, useState } from 'react';
import { windowShown } from '../../shared/shell';

const GAP = 1600;
const tools = '.practice-card,.interactive-board,.figure-body,.html-page';
const editor = 'input, textarea, [contenteditable=true], [role=textbox]';

/** 列表本身可滚动。只要放下虚影后还看得见一整行真实记录，就能显示。 */
export function crowded(rail: Element) {
  const list = rail.querySelector('.capsule-list:not([hidden])');
  const row = list?.querySelector<HTMLElement>('.capsule-row:not(.leaving)');
  return !!list && !!row && list.clientHeight < row.offsetHeight;
}

/** 只在间歇检查当前操作面，跳过离屏题、隐藏的固定对话和非全屏 HTML。 */
function occupied(rail: HTMLElement) {
  const page = rail.ownerDocument;
  if (!windowShown() || !page.hasFocus() || page.fullscreenElement || !rail.isConnected || crowded(rail)) return true;
  const app = rail.closest('.app-shell');
  const seat = app?.querySelector('.conversation-seat:not([hidden])');
  if (!app || !seat || app.querySelector('dialog:modal, .graph-full, .space-menu') ||
      seat.querySelector('.figure-attachment, .figure-pending, .practice-pending, .figure-body[data-playing=true][data-in-view=true]')) return true;
  const active = page.activeElement;
  if (active?.closest(tools)) return true;
  // 发送后空框通常仍有焦点，允许在旁边显示一行，不改输入焦点。
  if (active?.matches(editor) && !(active instanceof HTMLTextAreaElement &&
      active.closest('.composer') && !active.value)) return true;
  for (const task of seat.querySelectorAll('.practice-task, .practice-body[aria-busy=true]')) {
    if (task.closest('[aria-hidden=true], [data-frozen=true]')) continue;
    const box = task.getBoundingClientRect();
    if (!box.height) continue;
    const frame = task.closest('.interaction-sheet, .message-scroll')?.getBoundingClientRect();
    if (!frame) continue;
    const overlap = Math.min(frame.bottom, box.bottom) - Math.max(frame.top, box.top);
    // 滚回对话后留在边缘的几像素题卡不应一直压住提示。答题焦点仍优先。
    if (overlap > Math.min(box.height * 0.4, frame.height * 0.3, 80)) return true;
  }
  return false;
}

/** 用户操作优先。只在一次输入、滚动或交互结束后检查，不在每一帧测量。 */
export function useQuiet(watching: boolean) {
  const rail = useRef<HTMLElement>(null);
  const composing = useRef(false);
  const [idle, setIdle] = useState(false);
  const defer = useCallback(() => setIdle(false), []);
  useEffect(() => {
    const mark = () => { composing.current = true; };
    const end = () => { composing.current = false; };
    window.addEventListener('compositionstart', mark, true);
    window.addEventListener('compositionend', end, true);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('compositionstart', mark, true);
      window.removeEventListener('compositionend', end, true);
      window.removeEventListener('blur', end);
    };
  }, []);
  useEffect(() => {
    const section = rail.current;
    setIdle(false);
    if (!section || !watching) return;
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true, passive: true };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let visible = false, blurred = false;
    const pause = (event?: Event) => {
      if (event?.type === 'blur' && event.target !== window) return;
      if (event?.target instanceof Element) {
        const el = event.target;
        // 列表中的拖放和键盘导航不应因为虚影先移走，而命中下一条真实胶囊。
        if (el.closest('.idea-chip') || (el.closest('.left-sidebar') && !el.matches(editor))) return;
      }
      if (event?.type === 'blur' && event.target === window) blurred = true;
      if (event?.type === 'focus') blurred = false;
      clearTimeout(timer);
      setIdle(false);
      // 收起左栏后仍可在空闲时读取本机候选。是否已读仍由真实可见面积决定。
      if ((visible || getComputedStyle(section).visibility === 'hidden') && !blurred && windowShown()) {
        timer = setTimeout(() => {
          if (!composing.current && !occupied(section)) setIdle(true);
        }, GAP);
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      pause();
    });
    observer.observe(section);
    for (const type of ['visibilitychange', 'fullscreenchange', 'blur', 'focus', 'input',
      'compositionstart', 'compositionend', 'pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart', 'resize',
      'mindnova:study', 'mindnova:inspiration']) {
      window.addEventListener(type, pause, options);
    }
    return () => {
      listeners.abort();
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [watching]);
  return { rail, composing, idle: watching && idle, defer };
}
