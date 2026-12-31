import { MarkerType, type Edge } from '@xyflow/react';
import type { Wire } from '../views/projection.ts';
import type { Overview } from './mapOverview.ts';
import { graphClass } from './reconcile.ts';
import type { Stage } from './stage.ts';
import type { Growth } from './growth.ts';
import type { StarPlane } from './starLayout.ts';

const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, width: 18, height: 18, color });
const activeArrow = arrow('var(--accent)'), plainArrow = arrow('var(--muted)');
const pair = (build: (on: boolean) => Edge) => [build(false), build(true)] as const;

/** 同一布局里复用每条线的常态、高亮和走线。切换路径时只让改变的线重画。 */
export function prepareEdges(
  { nodes, leaving, solid, growth }: Stage & {growth?:Map<string,Growth>}, inside: ReadonlySet<string>, wires?: Wire[],
  overview?: Pick<Overview, 'routes' | 'moved'>, rows = false, style?:StarPlane, cool?:Set<string>,
) {
  function trace(source:string,target:string) {
    const front = growth?.get(target);
    if (front?.line) return { growth:front };
    const back = growth?.get(source);
    if (back?.line) return { growth:back,reverse:true };
  }
  if (wires) {
    const lines = wires.map(({ id, source, target, label, start, end }) => pair(on => {
      const marker = on ? activeArrow : plainArrow;
      return {
        id, source, target, type:'network', data:trace(source,target), label:on || wires.length <= 24 ? label : undefined,
        className: on ? 'network-wire active-path' : 'network-wire',
        markerEnd: end ? marker : undefined, markerStart: start ? marker : undefined,
      };
    }));
    return (_: ReadonlySet<string>, current: string | null) => lines.map(([base, lit]) =>
      base.source === current || base.target === current ? lit : base);
  }
  const all = { ...leaving, ...nodes };
  const lines = Object.values(all).flatMap(node => node.sources.filter(s => all[s.sourceId]).map(({ sourceId, kind }) => {
    const parent = sourceId === node.parentId;
    const route = parent && !overview?.moved.has(node.id) && !overview?.moved.has(sourceId)
      ? overview?.routes.get(node.id) : undefined;
    const motion = trace(sourceId,node.id);
    const data = route ? {route,...motion} : motion;
    const out = !nodes[node.id] || !nodes[sourceId];
    const across = inside.has(node.id) !== inside.has(sourceId);
    const flags = (solid.has(node.id) ? ' solidifying' : '') + (kind === 'related' ? ' related' : '') + (across ? ' across' : '');
    return pair(on => ({
      id: `${sourceId}-${node.id}`, source: sourceId, target: node.id,
      type: style ?? (route ? 'branch' : rows && parent ? 'focus' : 'curve'), data,
      className: graphClass(on, node.virtual, out) + flags + (cool?.has(node.id) ? ' cool' : ''),
      zIndex: on ? 0 : -1, // 高亮盖住其他连线，不压住字。
    }));
  }));
  return (path: ReadonlySet<string>) => lines.map(([base, lit]) => path.has(base.source) && path.has(base.target) ? lit : base);
}
