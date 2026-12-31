import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useStoreApi } from '@xyflow/react';
import { LEAF_ONLY } from '../../shared/structureGuard';
import { watchDrag } from '../space/grab';
import type { Point } from '../graph/layout';
import { pointerOf } from '../space/targets';
import { HOLD_MS, available, cardAt, nodeUnder, screenBox, zoneAt, type Box, type DropAction, type MeetAction } from './meeting';

/** 图谱里能不能把一个拖到另一个上面，以及放下以后做什么。 */
export interface MeetRules {
  /** 不能的原因，能就是空。 */
  why: (draggedId: string, targetId: string) => string;
  orders?: (source: string, target: string) => { above: string; below: string };
  onOrder?: (child: string, parent: string) => void;
  onQuick?: (source: string, at: Point, target: string) => void;
  onMeet: (draggedId: string, targetId: string, action: MeetAction) => void;
}

export interface Meeting {
  sourceId: string;
  targetId: string;
  /** 停够了，落区已经展开。 */
  open: boolean;
  zone: DropAction | null;
  actions: DropAction[];
  blocked?: string;
  box: Box;
  canvas: { width: number; height: number };
}

interface Options {
  canvas: RefObject<HTMLDivElement>;
  rules?: MeetRules;
  /** 按了 Esc：手还没松，节点先回去。 */
  onCancel: (draggedId: string) => void;
  /** 换了区域，手里拿着的就不算了。 */
  scene: string;
}

/** 拖着一个节点停在另一个上面：短暂停留后展开操作区，离开就收起。拖动本身不发任何请求。 */
export function useMeet({ canvas, rules, onCancel, scene }: Options) {
  const store = useStoreApi();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const live = useRef<Meeting | null>(null);
  const held = useRef<{ id: string; drag: AbortController; cancel: () => void } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const show = useCallback((next: Meeting | null) => {
    live.current = next;
    setMeeting(next);
  }, []);
  const leave = useCallback(() => {
    clearTimeout(timer.current);
    if (live.current) show(null);
  }, [show]);
  // 切换整图和当前分支会改变坐标系。沿用取消手势的清理，不能把原来的落点或悬浮影带过去。
  useLayoutEffect(() => () => held.current?.cancel(), [scene]);

  const drag = useCallback((at: Point, area: DOMRect) => {
    const hand = held.current;
    if (!rules || !hand || hand.drag.signal.aborted) return;
    const point = { x: at.x - area.left, y: at.y - area.top };
    if (point.x < 0 || point.x >= area.width || point.y < 0 || point.y >= area.height) { leave(); return; }
    const { nodes, nodeLookup, transform: [x, y, zoom] } = store.getState();
    const camera = { x, y, zoom };
    const now = live.current;
    const target = now?.open && nodeLookup.get(now.targetId);
    if (now && target && !target.className?.includes('leaving')) {
      const box = screenBox(target, camera);
      const zone = zoneAt(point, box, area, now.actions);
      if (zone !== false) {
        const over = zone;
        if (over !== now.zone || box.x !== now.box.x || box.y !== now.box.y || box.width !== now.box.width)
          show({ ...now, box, zone: over, canvas: { width: area.width, height: area.height } });
        return;
      }
    }
    const hit = cardAt(point, nodes, hand.id, camera);
    if (hit?.id === now?.targetId && !now?.open) return;
    leave();
    if (!hit) return;
    const targetId = hit.id;
    const reason = rules.why(hand.id, targetId);
    const orders = rules.orders?.(hand.id, targetId);
    const actions = available(reason, orders);
    const blocked = !actions.length && [reason, orders?.above, orders?.below].includes(LEAF_ONLY) ? LEAF_ONLY : undefined;
    show({
      sourceId: hand.id, targetId, open: false, zone: null, actions, blocked,
      box: screenBox(hit, camera), canvas: { width: area.width, height: area.height },
    });
    // 不可操作的目标也要看得见，但不高亮、不开计时器、松手不改位置。
    if (!actions.length) return;
    // 手停着不动也要到点，所以靠计时，不靠移动
    timer.current = setTimeout(() => { if (live.current) show({ ...live.current, open: true }); }, HOLD_MS);
  }, [store, leave, rules, show]);

  const start = useCallback((id: string) => {
    held.current?.drag.abort();
    leave();
    const drag = new AbortController();
    const cancel = () => {
      if (drag.signal.aborted) return;
      drag.abort();
      leave();
      onCancel(id);
    };
    held.current = { id, drag, cancel };
    watchDrag(drag.signal, cancel);
    const options = { signal: drag.signal, capture: true };
    window.addEventListener('blur', cancel, { signal: drag.signal });
    window.addEventListener('pagehide', cancel, options);
    window.addEventListener('pointercancel', cancel, options);
    window.addEventListener('touchcancel', cancel, options);
  }, [leave, onCancel]);

  /** 松手。free 照常放下；back 要回到拖之前的地方；done 是早就按 Esc 回去了。 */
  const stop = useCallback((event: MouseEvent | TouchEvent): 'free' | 'back' | 'done' => {
    const hand = held.current;
    const now = live.current;
    held.current = null;
    leave();
    if (hand?.drag.signal.aborted) return 'done';
    hand?.drag.abort();
    if (event.type === 'touchcancel' || event.type === 'pointercancel') return 'back';
    if (!hand || !rules) return 'free';
    const area = canvas.current?.getBoundingClientRect();
    const at = pointerOf(event);
    if (!area || !at) return 'back';
    const point = { x: at.x - area.left, y: at.y - area.top };
    if (point.x < 0 || point.x >= area.width || point.y < 0 || point.y >= area.height) return 'back';
    const { nodes, nodeLookup, transform: [x, y, zoom] } = store.getState();
    // 无合法操作时既不点亮目标，也不能把源节点直接压在目标上。
    if (!now) return cardAt(point, nodes, hand.id, { x, y, zoom }) ? 'back' : 'free';
    if (!now.actions.length) return 'back';
    const target = nodeLookup.get(now.targetId);
    if (!target || target.className?.includes('leaving')) return 'back';
    const allowed = available(rules.why(hand.id, now.targetId), rules.orders?.(hand.id, now.targetId));
    if (!allowed.length) return 'back';
    const box = screenBox(target, { x, y, zoom });
    // 快放在一个已有节点上时，先回原位再让用户决定层级，避免挡住旧节点。
    if (!now.open) {
      if (!rules.onQuick) return 'free';
      if (!nodeUnder(point, [[target.id, box]], hand.id)) return 'back';
      rules.onQuick(hand.id, at, now.targetId);
      return 'back';
    }
    if (now.zone && allowed.includes(now.zone)) {
      const released = zoneAt(point, box, area, now.actions);
      if (released !== now.zone) return 'back';
      if (released === 'above' || released === 'below') {
        const [child, parent] = released === 'above' ? [now.targetId, hand.id] : [hand.id, now.targetId];
        rules.onOrder?.(child, parent);
      } else if (!rules.why(hand.id, now.targetId)) rules.onMeet(hand.id, now.targetId, released);
    }
    return 'back';
  }, [canvas, leave, rules, store]);

  const cancelled = useCallback((id: string) => held.current?.id === id && held.current.drag.signal.aborted, []);
  return { meeting, start, drag, stop, cancelled };
}
