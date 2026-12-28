import type { SavedView } from '../../shared/types';
import { NODE_SIZE, STEP, type Size } from '../graph/layout.ts';
import { prepareOverview, projectOverview, type Overview } from '../graph/mapOverview.ts';
import { networkLayout } from './network.ts';
import type { Diagram } from './projection.ts';

/** 只接收投影后的节点。真实分类与展示组沿用原有连线，独立节点没有父级，只分列。 */
export function prepareLens(drawing: Diagram, state: SavedView): (size: Size) => Overview | null {
  const { nodes, pairs, wires } = drawing;
  const keys = Object.keys(nodes);
  if (keys.length < 3) return () => null;
  if (!wires) {
    const tree = prepareOverview(nodes, state.positions);
    return size => tree(size, true);
  }

  // 邻近模式保留全网坐标。看全部时，仅把没有可见联系的节点装入单独的矩阵。
  const linked = new Set(pairs.flatMap(pair => [pair.a, pair.b]));
  if (keys.length !== drawing.total || keys.length - linked.size < 3) return () => null;
  const islands = Object.fromEntries(Object.entries(nodes).filter(([id]) => !linked.has(id)));
  const matrix = prepareOverview(islands);
  const study = state.template === 'study';
  const standard = state.positions.length ? networkLayout(keys, pairs, [], study) : drawing.positions;
  const basis = new Map(standard.map(p => [p.nodeId, p]));
  const graph = networkLayout([...linked], pairs, [], study);
  const left = Math.min(0, ...graph.map(p => p.x));
  const width = graph.length ? Math.max(...graph.map(p => p.x)) - left + NODE_SIZE.width : 0;
  const offset = graph.length ? Math.max(...graph.map(p => p.y)) + STEP.y : 0;
  let last: { grid: Overview; result: Overview } | undefined;
  return size => {
    const grid = matrix(size, true);
    if (!grid) return null;
    if (grid === last?.grid) return last.result;
    const span = Math.max(width, grid.width);
    const places = new Map(graph.map(p => [p.nodeId, { x: p.x - left + (span - width) / 2, y: p.y }]));
    for (const [id, p] of grid.places) places.set(id, { x: p.x + (span - grid.width) / 2, y: p.y + offset });
    const plan = { ...grid, places, width: span, height: grid.height + offset };
    const result = projectOverview(plan, state.positions, basis, true);
    result.basis = basis;
    last = { grid, result };
    return result;
  };
}
