import { useLayoutEffect, useRef } from 'react';
import { calm, play, timing } from '../../shared/motion';

export interface ReadingPosition {
  top: number | null;
  messageId?: string;
  offset?: number;
}

/** 查原文时另存阅读锚点。同一对话内的高亮滚动也会更新日常位置，不能用它返回。 */
export function capturePosition(root: HTMLElement | null): ReadingPosition | undefined {
  const box = root?.querySelector<HTMLElement>('.conversation-seat:not([hidden]) .message-scroll');
  if (!box?.clientHeight) return;
  if (box.scrollHeight - box.clientHeight - box.scrollTop <= 2) return { top: null };
  const edge = box.getBoundingClientRect().top;
  const message = Array.from(box.querySelectorAll<HTMLElement>('[data-message-id]'))
    .find(item => item.getBoundingClientRect().bottom > edge);
  return { top: box.scrollTop, messageId: message?.dataset.messageId,
    offset: message && message.getBoundingClientRect().top - edge };
}

/** 栏宽改变会让前面的长文重新换行。记住正在读的文字和它距阅读区上沿的距离。 */
function readingSpot(box: HTMLElement, column: HTMLElement) {
  const view = box.getBoundingClientRect();
  const x = view.left + view.width / 2, y = view.top + view.height / 3;
  const page = box.ownerDocument;
  const at = page.caretRangeFromPoint?.(x, y);
  const el = page.elementFromPoint(x, y);
  const mark = at && at.startContainer.nodeType === Node.TEXT_NODE && column.contains(at.startContainer)
    ? at : el && el !== column && column.contains(el) ? el : null;
  if (!mark) return;
  const rect = mark.getBoundingClientRect();
  if (!rect.height) return;
  const offset = rect.top - view.top;
  return () => {
    const next = mark.getBoundingClientRect();
    if (next.height) return box.scrollTop + next.top - box.getBoundingClientRect().top - offset;
  };
}

/** 同一轮输出中，浏览器派发 scroll 时正文可能已长了几行。按实际写入的位置辨别主动翻阅。 */
export function useReadingPosition(nodeId: string, ready: boolean, highlight: unknown, request?: string, reading?: ReadingPosition) {
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const places = useRef(new Map<string, number>());
  const active = useRef(nodeId);
  const jump = useRef<() => void>();

  useLayoutEffect(() => {
    const box = scroller.current, text = column.current;
    if (!ready || !box || !text) return;
    if (reading) {
      const message = reading.messageId && text.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(reading.messageId)}"]`);
      if (reading.top === null) places.current.delete(nodeId);
      else places.current.set(nodeId, message && reading.offset !== undefined
        ? box.scrollTop + message.getBoundingClientRect().top - box.getBoundingClientRect().top - reading.offset
        : reading.top);
    }
    let frame = 0, last = 0;
    let following = !highlight && !places.current.has(nodeId);
    let written = box.scrollTop;
    let previousEnd = box.scrollHeight - box.clientHeight;
    let width = box.clientWidth;
    let spot: ReturnType<typeof readingSpot>;
    function stop() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
    const write = (at: number) => {
      box.scrollTop = at;
      written = box.scrollTop;
    };
    jump.current = () => {
      stop();
      following = true;
      spot = undefined;
      places.current.delete(nodeId);
      write(box.scrollHeight);
    };
    if (!highlight) {
      write(places.current.get(nodeId) ?? box.scrollHeight);
      if (!following && written > 0) spot = readingSpot(box, text);
      play(text, [{ opacity: .76 }, { opacity: 1 }], { duration: timing.quick });
    }
    const moved = (event?: Event) => {
      const at = box.scrollTop;
      // 练习和图解主动定位后会同步通知滚动。新卡片常在旧文末之后，此时保留定位，
      // 不能把越过旧末尾的距离当作用户松手返回末尾。
      const located = event?.isTrusted === false;
      // 突然收起侧栏时浏览器会先把过大的 scrollTop 夹到新末尾，再通知改宽。
      // 这次滚动不能当作主动回到底部，否则会丢掉原来的阅读锚点。
      if ((!located && written === at) || !box.clientHeight || box.clientWidth !== width) return;
      stop();
      // 松手时到达上一帧末尾也算回到底部，新的段落可能先于 scroll 事件到达。
      const returning = !located && at > written;
      const end = box.scrollHeight - box.clientHeight;
      following = end - at <= 2 || (returning && Math.min(previousEnd, end) - at <= 36);
      if (following) places.current.delete(nodeId);
      else places.current.set(nodeId, Math.max(0, at));
      spot = !following && at > 0 ? readingSpot(box, text) : undefined;
      written = at;
    };
    const step = (now: number) => {
      frame = 0;
      if (!following || !box.clientHeight) return;
      if (box.scrollTop !== written) moved();
      if (!following) return;
      const end = box.scrollHeight - box.clientHeight, gap = end - written;
      if (gap <= 2 || gap > box.clientHeight / 2 || calm()) {
        if (gap) write(end);
        return;
      }
      // 连续换行时追随最新的末尾，一次只走剩余路程的一部分，不排队、不重启动画。
      const dt = Math.max(0, now - last);
      last = now;
      if (dt) write(end - gap * Math.exp(-dt / (timing.quick / 5)));
      frame = requestAnimationFrame(step);
    };
    const watch = new ResizeObserver(() => {
      if (!box.clientHeight || !box.clientWidth) return;
      if (width !== box.clientWidth) {
        width = box.clientWidth;
        const location = spot?.();
        if (location !== undefined) {
          write(location);
          places.current.set(nodeId, written);
        } else if (following) write(box.scrollHeight);
      }
      moved();
      previousEnd = box.scrollHeight - box.clientHeight;
      if (!following || frame) return;
      if (calm()) return write(previousEnd);
      last = performance.now();
      frame = requestAnimationFrame(step);
    });
    watch.observe(text);
    watch.observe(box);
    box.addEventListener('scroll', moved);
    return () => {
      stop();
      watch.disconnect();
      box.removeEventListener('scroll', moved);
      jump.current = undefined;
    };
  }, [nodeId, ready, highlight, reading]);

  // 在别处等待回答后回到此节点，应当保留离开前的阅读位置。
  useLayoutEffect(() => {
    if (active.current === nodeId && request) jump.current?.();
    active.current = nodeId;
  }, [nodeId, request]);
  return { scroller, column };
}
