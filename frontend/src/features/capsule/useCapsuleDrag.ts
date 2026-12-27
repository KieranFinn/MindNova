import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent as Press, type RefObject } from 'react';
import { calm } from '../../shared/motion';
import type { ConversationNode } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import type { Locate } from '../graph/GraphView';
import type { Point, Size } from '../graph/layout';
import { pull, resting, type Body } from './spring';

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
  /** 落下与保存分开显示。最终状态跟随这一次收纳的回执。 */
  receipt: { regionId: string; saved: boolean } | null;
  ghost: RefObject<HTMLDivElement>;
  grab: (capsule: ConversationNode, event: Press<HTMLElement>) => void;
  /** 胶囊列表要挂上它：拿起来以后，手指移动就不再是滚动列表。 */
  guard: (list: HTMLElement | null) => void;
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
  /** 放手的那一刻就去存；飞到了调 land。没存成时 saved 是 false。 */
  onDrop: (capsule: ConversationNode, spot: Spot, place?: Point) => { land: () => void; saved: Promise<boolean> },
): CapsuleDrag {
  const [held, setHeld] = useState<Held | null>(null);
  const [receipt, setReceipt] = useState<CapsuleDrag['receipt']>(null);
  const [takenId, setTakenId] = useState<string | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const pointer = useRef<Point>({ x: 0, y: 0 });
  const over = useRef<{ spot: Spot; element: HTMLElement } | null>(null);
  const dragged = useRef(false);
  const holding = useRef(false);
  const guarded = useRef<AbortController | null>(null);
  const stop = useRef<() => void>(() => undefined);

  useEffect(() => () => stop.current(), []);
  useEffect(() => {
    if (!receipt?.saved) return;
    const timer = setTimeout(() => setReceipt(current => current === receipt ? null : current), ABSORB_MS);
    return () => clearTimeout(timer);
  }, [receipt]);

  // 踩过：按下之后才登记，浏览器已经决定了可以直接滚动，拦不住，胶囊会从手里掉下去。所以列表一出现就登记好
  const guard = useCallback((list: HTMLElement | null) => {
    guarded.current?.abort();
    guarded.current = new AbortController();
    list?.addEventListener('touchmove', (touch) => { if (holding.current) touch.preventDefault(); }, {
      signal: guarded.current.signal, passive: false,
    });
  }, []);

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
        ghost.current.style.transform = `translate(${body.at.x}px, ${body.at.y}px) translate(-50%, -50%)`;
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
      holding.current = false;
      stop.current = () => undefined;
      setHeld(null);
    };
    const lift = () => {
      lifted = true;
      holding.current = true;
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
      // 飞过去的同时就去存，不让人多等；存得慢也不耽误落下
      const drop = onDrop(capsule, target.spot, landing?.place);
      let refused = false;
      void drop.saved.then((ok) => {
        refused = !ok;
        if (refused) setTakenId(current => current === capsule.id ? null : current);
      });
      await travel(spot);
      if (refused) return goHome(); // 原因由 onDrop 说明
      drop.land();
      if (target.spot.kind === 'region') {
        const pending = { regionId: target.spot.id, saved: false };
        setReceipt(pending);
        void drop.saved.then(ok => {
          setReceipt(current => current !== pending ? current : ok ? { ...pending, saved: true } : null);
        });
      }
      finish();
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
    // 按得久了，手机会想弹出菜单
    if (byTouch) window.addEventListener('contextmenu', (menu) => menu.preventDefault(), { signal });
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

  return { held, takenId, receipt, ghost, guard, grab, justDragged, enter, leave };
}
