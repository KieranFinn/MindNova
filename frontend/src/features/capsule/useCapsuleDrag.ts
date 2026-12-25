import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as Press, type RefObject } from 'react';
import { calm } from '../../shared/motion';
import type { ConversationNode } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import type { Locate } from '../graph/GraphView';
import type { Point, Size } from '../graph/layout';
import { pull, resting, tilt, type Body } from './spring';

export type Spot = { kind: 'region'; id: string } | { kind: 'graph' };

interface Held {
  capsule: ConversationNode;
  /** held 在手里；landing 正落进去；returning 没放成，飞回原处。 */
  phase: 'held' | 'landing' | 'returning';
  over: Spot | null;
  size: Size;
}

export interface CapsuleDrag {
  held: Held | null;
  /** 已经放出去的那条：列表里只剩一个空位在收拢，不要再显出文字。 */
  takenId: string | null;
  /** 刚收下胶囊的区域，给它一点反应。 */
  absorbedBy: string | null;
  ghost: RefObject<HTMLDivElement>;
  grab: (capsule: ConversationNode, event: Press<HTMLElement>) => void;
  /** 刚拖过，这一下点击不算“打开”。 */
  justDragged: () => boolean;
  enter: (spot: Spot, element: HTMLElement) => void;
  leave: () => void;
}

/** 鼠标移开这么多像素才算拖，免得点一下就飞起来。 */
const SLOP = 6;
/** 手指要按住一会儿才拿起来，直接划是滚动列表。 */
const HOLD_MS = 280;
const ABSORB_MS = 1100;

const centerOf = (rect: Point & Size): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

/**
 * 把灵感胶囊拖进区域或图谱。胶囊的影子由弹簧拉着跟手走，每帧直接改位置，不经过 React；
 * 只有拿起、经过谁、落下这几个时刻才更新界面。
 */
export function useCapsuleDrag(
  locate: MutableRefObject<Locate | null>,
  onDrop: (capsule: ConversationNode, spot: Spot, place?: Point) => Promise<void>,
): CapsuleDrag {
  const [held, setHeld] = useState<Held | null>(null);
  const [absorbedBy, setAbsorbedBy] = useState<string | null>(null);
  const [takenId, setTakenId] = useState<string | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const pointer = useRef<Point>({ x: 0, y: 0 });
  const over = useRef<{ spot: Spot; element: HTMLElement } | null>(null);
  const dragged = useRef(false);
  const stop = useRef<() => void>(() => undefined);

  useEffect(() => () => stop.current(), []);
  useEffect(() => {
    if (!absorbedBy) return;
    const timer = setTimeout(() => setAbsorbedBy(null), ABSORB_MS);
    return () => clearTimeout(timer);
  }, [absorbedBy]);

  const grab = useEvent((capsule: ConversationNode, event: Press<HTMLElement>) => {
    if (event.button !== 0 || held) return;
    const pill = event.currentTarget;
    const byTouch = event.pointerType === 'touch';
    // 手指按下时，浏览器会把后面的事件都算给按到的那个元素（可能是里面的文字）；放开它，才知道经过了谁
    const pressed = event.target as Element;
    if (pressed.hasPointerCapture(event.pointerId)) pressed.releasePointerCapture(event.pointerId);
    const listeners = new AbortController();
    const start = { x: event.clientX, y: event.clientY };
    const home = () => pill.getBoundingClientRect();
    const size = { width: home().width, height: home().height };
    let body: Body = { at: centerOf(home()), speed: { x: 0, y: 0 } };
    let goal: () => Point = () => pointer.current;
    let arrived: (() => void) | null = null;
    let lifted = false;
    let frame = 0;
    let before = 0;
    pointer.current = start;
    dragged.current = false;

    const animate = (now: number) => {
      const target = goal();
      body = calm() ? { at: target, speed: { x: 0, y: 0 } } : pull(body, target, before ? (now - before) / 1000 : 1 / 60);
      before = now;
      if (ghost.current) {
        ghost.current.style.transform = `translate(${body.at.x}px, ${body.at.y}px) translate(-50%, -50%) rotate(${tilt(body)}deg)`;
      }
      if (arrived && resting(body, target)) arrived();
      frame = requestAnimationFrame(animate);
    };
    const travel = (to: () => Point) => new Promise<void>((done) => {
      goal = to;
      arrived = done;
    });
    const finish = () => {
      cancelAnimationFrame(frame);
      listeners.abort();
      over.current = null;
      stop.current = () => undefined;
      setHeld(null);
    };
    const lift = () => {
      lifted = true;
      dragged.current = true;
      setHeld({ capsule, phase: 'held', over: null, size });
      frame = requestAnimationFrame(animate);
    };
    const goHome = async () => {
      setHeld((now) => now && { ...now, phase: 'returning', over: null, size });
      await travel(() => centerOf(home()));
      finish();
    };
    const release = async () => {
      clearTimeout(timer);
      if (!lifted) return finish();
      listeners.abort();
      const target = over.current;
      if (!target) return goHome();
      const landing = target.spot.kind === 'graph' ? locate.current?.(pointer.current.x, pointer.current.y) : undefined;
      setHeld((now) => now && { ...now, phase: 'landing', size: landing?.rect ?? now.size });
      setTakenId(capsule.id);
      const spot = () => (landing ? centerOf(landing.rect) : centerOf(target.element.getBoundingClientRect()));
      try {
        // 飞过去的同时就去保存，不让人多等
        await Promise.all([onDrop(capsule, target.spot, landing?.place), travel(spot)]);
        if (target.spot.kind === 'region') setAbsorbedBy(target.spot.id);
        finish();
      } catch {
        setTakenId(null);
        await goHome(); // 原因由 onDrop 说明
      }
    };
    const timer = byTouch ? setTimeout(lift, HOLD_MS) : undefined;
    stop.current = finish;

    const { signal } = listeners;
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== event.pointerId) return;
      pointer.current = { x: move.clientX, y: move.clientY };
      if (lifted || Math.hypot(move.clientX - start.x, move.clientY - start.y) < SLOP) return;
      if (byTouch) void release();
      else lift();
    }, { signal });
    window.addEventListener('pointerup', (up) => { if (up.pointerId === event.pointerId) void release(); }, { signal });
    window.addEventListener('pointercancel', () => {
      over.current = null;
      void release();
    }, { signal });
    window.addEventListener('keydown', (key) => {
      if (key.key !== 'Escape' || !lifted) return;
      key.preventDefault();
      over.current = null;
      void release();
    }, { signal, capture: true });
    // 拿起来以后，手指移动就不再是滚动页面
    window.addEventListener('touchmove', (touch) => { if (lifted) touch.preventDefault(); }, { signal, passive: false });
  });

  const enter = useEvent((spot: Spot, element: HTMLElement) => {
    if (held?.phase !== 'held') return;
    over.current = { spot, element };
    // 到了图谱上方就变成节点的大小，松手前就看得到它会是什么样
    const node = spot.kind === 'graph' ? locate.current?.(pointer.current.x, pointer.current.y).rect : undefined;
    setHeld({ ...held, over: spot, size: node ?? held.size });
  });
  const leave = useEvent(() => {
    if (held?.phase !== 'held') return;
    over.current = null;
    setHeld({ ...held, over: null });
  });
  const justDragged = useEvent(() => dragged.current);

  return { held, takenId, absorbedBy, ghost, grab, justDragged, enter, leave };
}
