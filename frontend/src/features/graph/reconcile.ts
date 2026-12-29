import type { StarVisual } from './starLayout';

interface FlowLike {
  id: string;
  position: { x: number; y: number };
  data: Record<string, unknown> & { star?: StarVisual };
  className?: string;
  selected?: boolean;
  dragging?: boolean;
}

/** 节点和通往它的线共用这几种互相独立的状态。 */
export function graphClass(onPath: boolean, virtual = false, leaving = false): string {
  return [onPath && 'active-path', virtual && 'virtual', leaving && 'leaving'].filter(Boolean).join(' ');
}

// 每次换焦点都会重新避让星图标题。几何参数没变的星点沿用原对象，避免整图重绘。
const sameStar = (a?: StarVisual, b?: StarVisual) => {
  if (!a || !b) return false;
  const keys = Object.keys(a) as (keyof StarVisual)[];
  return keys.length === Object.keys(b).length && keys.every(key => key in b && a[key] === b[key]);
};

const sameData = (a: FlowLike['data'], b: FlowLike['data']) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key =>
    key in b && (a[key] === b[key] || (key === 'star' && sameStar(a.star, b.star))));
};

/**
 * 增量更新图谱：没变化的节点沿用原来的对象，画布就只重画真正变了的那几个。
 * 正在拖动的节点保留手里的位置，不会因为别处刷新而跳回去。
 */
export function reconcile<T extends FlowLike>(current: T[], next: T[]): T[] {
  // 换选中项、改标题、拖动时顺序都不变。第一次错位后才需要查表。
  let previous: Map<string, T> | undefined;
  let changed = current.length !== next.length;
  const merged = next.map((node, index) => {
    let old: T | undefined = current[index];
    if (old?.id !== node.id) {
      changed = true;
      if (!old && !previous) return node;
      previous ??= new Map(current.map(item => [item.id, item]));
      old = previous.get(node.id);
      if (!old) return node;
    }
    const position = old.dragging ? old.position : node.position;
    const same = old.position.x === position.x && old.position.y === position.y
      && old.className === node.className && Boolean(old.selected) === Boolean(node.selected)
      && sameData(old.data, node.data);
    if (same) return old;
    changed = true;
    // 保留画布量出来的尺寸等内部字段
    return { ...old, ...node, position };
  });
  return changed ? merged : current;
}
