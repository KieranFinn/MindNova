import type { Point } from '../graph/layout';

export type Destination = 'graph' | 'shelf' | 'tree' | 'capsules';
export interface DropTarget {
  kind: Destination;
  regionId?: string;
  targetId?: string;
  element: HTMLElement;
}

/** 指针捕获时 event.target 始终是起点。落点用窗口坐标，和星图的平移、缩放分开。 */
export function dropTarget(page: Document, at: Point): DropTarget | null {
  return spaceAt(page.elementFromPoint(at.x, at.y));
}

export function spaceAt(hit: Element | null): DropTarget | null {
  if (!hit || hit.closest('dialog, .relations, .map-scope, .react-flow__controls, .react-flow__minimap')) return null;
  const element = hit.closest<HTMLElement>('[data-space]');
  const key = element?.dataset.space;
  if (!element || (key !== 'tree' && key !== 'shelf' && key !== 'graph' && key !== 'capsules')) return null;
  const regionId = element.closest<HTMLElement>('[data-region-id]')?.dataset.regionId;
  const targetId = hit.closest<HTMLElement>('[data-space-node]')?.dataset.spaceNode;
  return { kind: key, regionId, targetId, element };
}

export type FlowEvent = MouseEvent | TouchEvent;

export function pointerOf(event: FlowEvent) {
  const p = 'clientX' in event ? event : event.touches[0] ?? event.changedTouches[0];
  return p ? { x: p.clientX, y: p.clientY } : null;
}
