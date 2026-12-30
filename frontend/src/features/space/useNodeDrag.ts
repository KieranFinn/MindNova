import { useEffect, useMemo, useRef, useState, type PointerEvent as Press } from 'react';
import type { ConversationNode } from '../../shared/types';
import { LEAF_ONLY } from '../../shared/structureGuard';
import { PARKED_PARENT } from './model';
import { useEvent } from '../../shared/useEvent';
import type { Point } from '../graph/layout';
import { canGrab, grab } from './grab';
import { dropTarget, pointerOf, type Destination, type DropTarget, type FlowEvent } from './targets';

interface Drag {
  node: ConversationNode;
  over: Destination | null;
  blocked?: string;
  origin: 'flow' | 'list';
}

/** 左侧条目、右侧自由区都是同一个拖动源。主画布保留 React Flow 拖动，越过边界才接手。 */
export function useNodeDrag(
  regionId: string | null,
  onDrop: (node: ConversationNode, target: DropTarget, at: Point) => void,
  { parents, owners }: { parents: Set<string>; owners: Map<string, string> },
) {
  const [held, setHeld] = useState<Drag | null>(null);
  const shadow = useRef<HTMLDivElement | null>(null);
  const current = useRef<Drag | null>(null);
  const didDrag = useRef(false);
  const position = useRef<Point>({ x: 0, y: 0 });
  const cleanup = useRef<(() => void) | null>(null);
  const paint = useEvent((el: HTMLDivElement | null) => {
    shadow.current = el;
    if (el) el.style.transform = `translate3d(${position.current.x}px,${position.current.y}px,0)`;
  });
  const cancel = useEvent(() => {
    cleanup.current?.();
    cleanup.current = null;
    if (current.current) setHeld(null);
    current.current = null;
  });
  useEffect(() => cancel, [regionId, cancel]);

  const follow = useEvent((node: ConversationNode, page: Document, at: Point, origin: Drag['origin']) => {
    const target = dropTarget(page, at);
    const kind = !target?.regionId || target.regionId === node.regionId ? target?.kind ?? null : null;
    const owner = owners.get(node.id);
    const returning = owner && (kind === 'graph' || kind === 'tree');
    const blocked = (returning || kind === 'shelf' || kind === 'capsules') && parents.has(node.id) ? LEAF_ONLY
      : returning && owner !== node.id ? PARKED_PARENT : undefined;
    const over = blocked ? null : kind;
    position.current = at;
    paint(shadow.current);
    if (current.current?.node.id !== node.id || current.current.over !== over || current.current.blocked !== blocked) {
      const next = { node, over, origin, blocked };
      current.current = next;
      setHeld(next);
    }
  });

  const deliver = useEvent((node: ConversationNode, page: Document, at: Point) => {
    const target = dropTarget(page, at);
    cancel();
    if (!target || (target.regionId && target.regionId !== node.regionId) || node.regionId !== regionId) return;
    onDrop(node, target, at);
  });

  const press = useEvent((node: ConversationNode, event: Press<HTMLElement>) => {
    if (!canGrab(event) || node.regionId !== regionId) return;
    cancel();
    didDrag.current = false;
    const page = event.currentTarget.ownerDocument;
    const move = (at: Point) => follow(node, page, at, 'list');
    cleanup.current = grab(event, {
      capture: true, move,
      lift: at => { didDrag.current = true; move(at); },
      end: at => at ? deliver(node, page, at) : cancel(),
    });
  });

  const outside = (at: Point, box: DOMRect) => {
    return at.x < box.left || at.y < box.top || at.x >= box.right || at.y >= box.bottom;
  };
  const followGraph = useEvent((node: ConversationNode, page: Document, at: Point, area: DOMRect) => {
    if (outside(at, area)) follow(node, page, at, 'flow');
    else if (current.current?.origin === 'flow') cancel();
  });
  const finishGraph = useEvent((event: FlowEvent, node: ConversationNode, el: HTMLElement) => {
    const at = pointerOf(event);
    if (event.type.endsWith('cancel') || !at) { cancel(); return true; }
    if (!outside(at, el.getBoundingClientRect())) { cancel(); return false; }
    deliver(node, el.ownerDocument, at);
    return true;
  });
  const justDragged = useEvent(() => {
    const last = didDrag.current;
    didDrag.current = false;
    return last;
  });
  return useMemo(() => ({ held, paint, cancel, press, followGraph, finishGraph, justDragged }),
    [held, paint, cancel, press, followGraph, finishGraph, justDragged]);
}
