import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as Press, type RefObject } from 'react';
import { spaceAt } from '../space/targets';
import { canGrab, grab as begin } from '../space/grab';
import { calm, perFrame, play, timing } from '../../shared/motion';
import type { ConversationNode } from '../../shared/types';
import { useEvent } from '../../shared/useEvent';
import type { Locate } from '../graph/GraphView';
import type { Point, Size } from '../graph/layout';

export type Spot = { kind: 'region'; id: string } | { kind: 'graph' | 'shelf' | 'tree'; regionId?: string };

/** 经过与松手只认同一组目标。指针捕获、列表滚动时也按此刻屏幕上的位置判断。 */
function destination(page: Document, at: Point): { spot: Spot; element: HTMLElement } | null {
  const hit = page.elementFromPoint(at.x, at.y);
  const row = hit?.closest<HTMLElement>('.region-row:not(.leaving)');
  if (row?.dataset.flip) return { spot: { kind: 'region', id: row.dataset.flip }, element: row };
  const space = spaceAt(hit);
  if (!space || space.kind === 'capsules') return null;
  return { spot: { kind: space.kind, regionId: space.regionId }, element: space.element };
}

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
  guard: (list: HTMLElement) => () => void;
  /** 刚拖过，这一下点击不算“打开”。 */
  justDragged: () => boolean;
  refresh: () => void;
}

const ABSORB_MS = 1100;

const translate = ({ x, y }: Point) => `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
const centerOf = (rect: Point & Size): Point => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

/** 影子随指针直接移动。落点预览每帧最多查一次，松手仍按当下位置判定。 */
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
  const size = useRef<Size>({ width: 0, height: 0 });
  const dragged = useRef(false);
  const holding = useRef(false);
  const stop = useRef<() => void>(() => undefined);

  const refresh = useEvent(() => {
    if (!holding.current || !ghost.current || held?.phase !== 'held') return;
    const at = pointer.current;
    const over = destination(ghost.current.ownerDocument, at)?.spot ?? null;
    const previous = held.over;
    if (over?.kind === 'region' ? previous?.kind === 'region' && over.id === previous.id : over?.kind === previous?.kind) return;
    const node = over?.kind === 'graph' ? locate.current?.(at.x, at.y).rect : undefined;
    setHeld({ ...held, over, size: node ?? size.current });
  });
  useEffect(() => () => stop.current(), []);
  useLayoutEffect(() => {
    if (ghost.current) ghost.current.style.transform = translate(pointer.current);
    refresh();
  }, [held?.capsule.id, refresh]);
  useEffect(() => {
    if (!takenId || held) return;
    const timer = setTimeout(() => setTakenId(null), timing.move);
    return () => clearTimeout(timer);
  }, [takenId, held]);
  useEffect(() => {
    if (!receipt?.saved) return;
    const timer = setTimeout(() => setReceipt(current => current === receipt ? null : current), ABSORB_MS);
    return () => clearTimeout(timer);
  }, [receipt]);

  // 按下后才登记会来不及阻止触屏滚动，随清单一起挂载和移除。
  const guard = useCallback((list: HTMLElement) => {
    const prevent = (touch: TouchEvent) => { if (holding.current) touch.preventDefault(); };
    list.addEventListener('touchmove', prevent, { passive: false });
    return () => list.removeEventListener('touchmove', prevent);
  }, []);

  const grab = useEvent((capsule: ConversationNode, event: Press<HTMLElement>) => {
    if (!canGrab(event) || held?.phase === 'held' || held?.phase === 'landing') return;
    stop.current();
    const pill = event.currentTarget;
    const home = () => pill.getBoundingClientRect();
    const { width, height } = home();
    size.current = { width, height };
    dragged.current = false;
    const preview = perFrame<void>(refresh);
    let travel: Animation | undefined;
    let done = false;
    const finish = () => {
      done = true;
      preview.cancel();
      travel?.cancel();
      clean();
      holding.current = false;
      stop.current = () => undefined;
      setHeld(null);
    };
    const fly = (to: Point, arrived: () => void) => {
      const el = ghost.current;
      const from = el ? getComputedStyle(el).transform : translate(pointer.current);
      const target = translate(to);
      if (el) el.style.transform = target;
      const next = play(el, [{ transform: from }, { transform: target }], { id: 'capsule', duration: timing.quick });
      travel = next;
      const settle = () => { if (!done && travel === next) arrived(); };
      if (next) void next.finished.then(settle, settle);
      else settle();
    };
    const back = () => {
      if (!pill.isConnected || calm()) return finish();
      setHeld(now => now && { ...now, phase: 'returning', over: null, size: size.current });
      fly(centerOf(home()), finish);
    };
    const release = (at?: Point) => {
      preview.cancel();
      holding.current = false;
      if (!at) return back();
      // 松手时以实际落点为准，越过工具栏、弹窗和空白均不收纳。
      const hit = destination(pill.ownerDocument, at);
      if (!hit) return back();
      const { spot, element } = hit;
      const landing = spot.kind === 'graph' ? locate.current?.(at.x, at.y) : undefined;
      const target = landing?.rect ?? element.getBoundingClientRect();
      setHeld(now => now && { ...now, over: spot, phase: 'landing', size: landing?.rect ?? size.current });
      setTakenId(capsule.id);
      const drop = onDrop(capsule, spot, landing?.place);
      let refused = false;
      void drop.saved.then(ok => {
        if (ok) return;
        refused = true;
        setTakenId(current => current === capsule.id ? null : current);
        if (!done) back();
      });
      // 即时拒绝（需确认参考来源等）先处理。落点只量一次，切勿逐帧等待变化中的目标。
      queueMicrotask(() => {
        if (refused || done) return;
        fly(centerOf(target), () => {
          if (refused) return;
          drop.land();
          if (spot.kind === 'region') {
            const pending = { regionId: spot.id, saved: false };
            setReceipt(pending);
            void drop.saved.then(ok => {
              setReceipt(current => current !== pending ? current : ok ? { ...pending, saved: true } : null);
            });
          }
          finish();
        });
      });
    };
    const clean = begin(event, {
      lift: at => {
        holding.current = dragged.current = true;
        pointer.current = at;
        setHeld({ capsule, phase: 'held', over: null, size: size.current });
      },
      move: at => {
        pointer.current = at;
        if (ghost.current) ghost.current.style.transform = translate(at);
        preview();
      },
      end: release,
    });
    stop.current = finish;
  });

  const justDragged = useEvent(() => dragged.current);

  return useMemo(() => ({ held, takenId, receipt, ghost, guard, grab, justDragged, refresh }),
    [held, takenId, receipt, guard, grab, justDragged, refresh]);
}
