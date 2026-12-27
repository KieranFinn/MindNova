import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { useReactFlow } from '@xyflow/react';
import { windowShown } from '../../shared/shell';
import { NODE_SIZE, type Point } from '../graph/layout';
import { HOLD_MS, nodeUnder, zoneAt, type Box, type MeetAction } from './meeting';

/** 图谱里能不能把一个拖到另一个上面，以及放下以后做什么。 */
export interface MeetRules {
  /** 不能的原因，能就是空。 */
  why: (draggedId: string, targetId: string) => string;
  onMeet: (draggedId: string, targetId: string, action: MeetAction) => void;
}

export interface Meeting {
  targetId: string;
  /** 停够了，落区已经展开。 */
  open: boolean;
  zone: MeetAction | null;
  /** 不能融合也不能延伸时，在落区的位置说明原因。 */
  reason: string;
  box: Box;
  canvas: { width: number; height: number };
}

interface Options {
  flow: ReturnType<typeof useReactFlow>;
  canvas: RefObject<HTMLDivElement>;
  rules?: MeetRules;
  /** 按了 Esc：手还没松，节点先回去。 */
  onCancel: (draggedId: string) => void;
  /** 换了区域，手里拿着的就不算了。 */
  scene: string;
}

const pointOf = (event: MouseEvent | TouchEvent): Point | null => {
  const at = 'clientX' in event ? event : event.touches[0] ?? event.changedTouches[0];
  return at ? { x: at.clientX, y: at.clientY } : null;
};

/** 拖着一个节点停在另一个上面：停满一秒展开两个落区，离开就收起。拖动本身不发任何请求。 */
export function useMeet({ flow, canvas, rules, onCancel, scene }: Options) {
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const live = useRef<Meeting | null>(null);
  const held = useRef<{ id: string; cancelled: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const show = useCallback((next: Meeting | null) => {
    live.current = next;
    setMeeting(next);
  }, []);
  const leave = useCallback(() => {
    clearTimeout(timer.current);
    if (live.current) show(null);
  }, [show]);
  useEffect(() => () => {
    if (held.current) held.current.cancelled = true;
    leave();
  }, [scene, leave]);

  const drag = useCallback((event: MouseEvent | TouchEvent) => {
    const hand = held.current;
    const area = canvas.current?.getBoundingClientRect();
    const at = pointOf(event);
    if (!rules || !hand || hand.cancelled || !area || !at) return;
    const point = { x: at.x - area.left, y: at.y - area.top };
    const zoom = flow.getZoom();
    const boxes = flow.getNodes().filter((node) => !node.className?.includes('leaving')).map((node): [string, Box] => {
      const corner = flow.flowToScreenPosition(node.position);
      return [node.id, { x: corner.x - area.left, y: corner.y - area.top, width: NODE_SIZE.width * zoom, height: NODE_SIZE.height * zoom }];
    });
    const now = live.current;
    const box = now && boxes.find(([id]) => id === now.targetId)?.[1];
    if (now?.open && box) {
      const zone = zoneAt(point, box, area);
      if (zone !== false) {
        if (zone !== now.zone || box.x !== now.box.x || box.y !== now.box.y) show({ ...now, box, zone: now.reason ? null : zone });
        return;
      }
    }
    const targetId = nodeUnder(point, boxes, hand.id);
    if (targetId === now?.targetId && !now?.open) return;
    leave();
    if (!targetId) return;
    show({
      targetId, open: false, zone: null, reason: rules.why(hand.id, targetId),
      box: boxes.find(([id]) => id === targetId)![1], canvas: { width: area.width, height: area.height },
    });
    // 手停着不动也要到点，所以靠计时，不靠移动
    timer.current = setTimeout(() => { if (live.current) show({ ...live.current, open: true }); }, HOLD_MS);
  }, [canvas, flow, leave, rules, show]);

  const cancel = useCallback(() => {
    if (!held.current || held.current.cancelled) return;
    held.current.cancelled = true;
    leave();
    onCancel(held.current.id);
  }, [leave, onCancel]);

  const start = useCallback((id: string) => {
    leave();
    held.current = { id, cancelled: false };
  }, [leave]);

  /** 松手。free 照常放下；back 要回到拖之前的地方；done 是早就按 Esc 回去了。 */
  const stop = useCallback((event: MouseEvent | TouchEvent): 'free' | 'back' | 'done' => {
    const hand = held.current;
    const now = live.current;
    held.current = null;
    leave();
    if (hand?.cancelled) return 'done';
    if (event.type === 'touchcancel' || event.type === 'pointercancel') return 'back';
    if (!hand || !now?.open) return 'free';
    const area = canvas.current?.getBoundingClientRect();
    const at = pointOf(event);
    if (now.zone && area && at && rules && !rules.why(hand.id, now.targetId)) {
      const released = zoneAt({ x: at.x - area.left, y: at.y - area.top }, now.box, area);
      if (released === now.zone) rules.onMeet(hand.id, now.targetId, now.zone);
    }
    return 'back';
  }, [canvas, leave, rules]);

  useEffect(() => {
    if (!rules) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !held.current || held.current.cancelled) return;
      // 只取消这一次拖动，不顺带退出全屏
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    const back = (event: Event) => {
      if ((event as CustomEvent).detail !== 'back' || !held.current || held.current.cancelled) return;
      event.stopImmediatePropagation();
      cancel();
    };
    const secondFinger = (event: TouchEvent) => { if (event.touches.length > 1) cancel(); };
    const hidden = () => { if (!windowShown()) cancel(); };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('shell', back, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('touchcancel', cancel, true);
    window.addEventListener('touchstart', secondFinger, true);
    window.addEventListener('visibilitychange', hidden, true);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('shell', back, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('touchcancel', cancel, true);
      window.removeEventListener('touchstart', secondFinger, true);
      window.removeEventListener('visibilitychange', hidden, true);
    };
  }, [rules, cancel]);

  const cancelled = useCallback((id: string) => held.current?.id === id && held.current.cancelled, []);
  return { meeting, start, drag, stop, cancelled };
}
