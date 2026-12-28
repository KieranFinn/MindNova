import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useStoreApi } from '@xyflow/react';
import { watchDrag } from '../space/grab';
import type { Point } from '../graph/layout';
import { pointerOf } from '../space/targets';
import { HOLD_MS, cardAt, nodeUnder, screenBox, zoneAt, type Box, type DropAction, type MeetAction } from './meeting';

/** 图谱里能不能把一个拖到另一个上面，以及放下以后做什么。 */
export interface MeetRules {
  /** 不能的原因，能就是空。 */
  why: (draggedId: string, targetId: string) => string;
  whyOrder?: (child: string, parent: string) => string;
  onOrder?: (child: string, parent: string) => void;
  onQuick?: (source: string, at: Point, target: string) => void;
  onMeet: (draggedId: string, targetId: string, action: MeetAction) => void;
}

export interface Meeting {
  targetId: string;
  /** 停够了，落区已经展开。 */
  open: boolean;
  zone: DropAction | null;
  reasons: Record<DropAction, string>;
  /** 不能融合也不能延伸时，在落区的位置说明原因。 */
  reason: string;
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
    if (point.x < 0 || point.x >= area.width || point.y < 0 || point.y >= area.height) return leave();
    const { nodes, nodeLookup, transform: [x, y, zoom] } = store.getState();
    const camera = { x, y, zoom };
    const now = live.current;
    const target = now?.open && nodeLookup.get(now.targetId);
    if (now && target && !target.className?.includes('leaving')) {
      const box = screenBox(target, camera);
      const zone = zoneAt(point, box, area);
      if (zone !== false) {
        const over = now.reason ? null : zone;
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
    const merge = rules.why(hand.id, targetId);
    const above = rules.whyOrder?.(targetId, hand.id) ?? '暂时无法调整';
    const below = rules.whyOrder?.(hand.id, targetId) ?? '暂时无法调整';
    show({
      targetId, open: false, zone: null, reason: merge && above && below ? merge : '',
      reasons: { merge, extend: merge, above, below },
      box: screenBox(hit, camera), canvas: { width: area.width, height: area.height },
    });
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
    if (!hand || !now) return 'free';
    const area = canvas.current?.getBoundingClientRect();
    const at = pointerOf(event);
    const { nodeLookup, transform: [x, y, zoom] } = store.getState();
    const target = nodeLookup.get(now.targetId);
    if (!area || !at || !rules || !target || target.className?.includes('leaving')) return 'back';
    const point = { x: at.x - area.left, y: at.y - area.top };
    if (point.x < 0 || point.x >= area.width || point.y < 0 || point.y >= area.height) return 'back';
    const box = screenBox(target, { x, y, zoom });
    // 快放在一个已有节点上时，先回原位再让用户决定层级，避免挡住旧节点。
    if (!now.open) {
      if (!rules.onQuick) return 'free';
      if (!nodeUnder(point, [[target.id, box]], hand.id)) return 'back';
      rules.onQuick(hand.id, at, now.targetId);
      return 'back';
    }
    if (now.zone && !now.reasons[now.zone]) {
      const released = zoneAt(point, box, area);
      if (released !== now.zone) return 'back';
      if (released === 'above' || released === 'below') {
        const [child, parent] = released === 'above' ? [now.targetId, hand.id] : [hand.id, now.targetId];
        if (!rules.whyOrder?.(child, parent)) rules.onOrder?.(child, parent);
      } else if (!rules.why(hand.id, now.targetId)) rules.onMeet(hand.id, now.targetId, released);
    }
    return 'back';
  }, [canvas, leave, rules, store]);

  const cancelled = useCallback((id: string) => held.current?.id === id && held.current.drag.signal.aborted, []);
  return { meeting, start, drag, stop, cancelled };
}
