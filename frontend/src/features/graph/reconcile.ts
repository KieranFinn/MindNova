interface FlowLike {
  id: string;
  position: { x: number; y: number };
  data: object;
  className?: string;
  selected?: boolean;
  dragging?: boolean;
}

/** 节点和通往它的线共用这几种互相独立的状态。 */
export function graphClass(onPath: boolean, virtual = false, leaving = false): string {
  return [onPath && 'active-path', virtual && 'virtual', leaving && 'leaving'].filter(Boolean).join(' ');
}

const sameData = (a: object, b: object) => {
  const left = Object.entries(a);
  return left.length === Object.keys(b).length
    && left.every(([key, value]) => (b as Record<string, unknown>)[key] === value);
};

/**
 * 增量更新图谱：没变化的节点沿用原来的对象，画布就只重画真正变了的那几个。
 * 正在拖动的节点保留手里的位置，不会因为别处刷新而跳回去。
 */
export function reconcile<T extends FlowLike>(current: T[], next: T[]): T[] {
  const previous = new Map(current.map((node) => [node.id, node]));
  let changed = current.length !== next.length;
  const merged = next.map((node, index) => {
    const old = previous.get(node.id);
    if (!old) {
      changed = true;
      return node;
    }
    const position = old.dragging ? old.position : node.position;
    const same = old.position.x === position.x && old.position.y === position.y
      && old.className === node.className && Boolean(old.selected) === Boolean(node.selected)
      && sameData(old.data, node.data);
    if (current[index]?.id !== node.id) changed = true;
    if (same) return old;
    changed = true;
    // 保留画布量出来的尺寸等内部字段
    return { ...old, ...node, position };
  });
  return changed ? merged : current;
}
