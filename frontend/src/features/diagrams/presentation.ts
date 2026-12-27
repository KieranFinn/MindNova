import type { Diagram, DiagramKind, Message } from '../../shared/types';

export const diagramKinds: DiagramKind[] = ['flow', 'hierarchy', 'comparison', 'relation'];

export const diagramLabels: Record<DiagramKind, string> = {
  flow: '流程图', hierarchy: '层级图', comparison: '对照表', relation: '关系图',
};

export const messageLabel = ({ seq, role }: { seq: number | null; role: Message['role'] | null }) =>
  `第 ${seq} 条${role === 'user' ? '提问' : '回答'}`;

/** 按图中的编号列出来源。定位和文字版都不能假设保存的原文始终存在。 */
export function diagramSources({ spec, sources }: Diagram) {
  return sources.map((item) => ({
    ...item,
    positions: spec.items.flatMap((row, index) => row.refs.includes(item.key) ? [index + 1] : []),
  })).filter((item) => item.positions.length);
}

export function diagramText({ items, edges, type }: Diagram['spec']): string[] {
  const names = new Map(items.map((row) => [row.id, row.label]));
  return edges.map((edge) => {
    const note = edge.label ? `（${edge.label}）` : '';
    return names.get(edge.from) + (type === 'relation' ? ' — ' : ' → ') + names.get(edge.to) + note;
  });
}
