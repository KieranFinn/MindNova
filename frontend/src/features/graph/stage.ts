import type { Topic } from './layout.ts';

/**
 * 节点怎么登场。still 本来就在；grow 从父节点下沿长出来；rise 从孩子头顶升起来；appear 没有来处，淡入。
 */
export type Entrance = 'still' | 'grow' | 'rise' | 'appear';

export interface Stage {
  /** 换了这个就是换了一台戏，不算有人进出。 */
  cast: string;
  nodes: Record<string, Topic>;
  births: Map<string, Entrance>;
  /** 正在退场的节点。 */
  leaving: Record<string, Topic>;
  /** 刚由虚转实的节点。 */
  solid: Set<string>;
}

/** 从谁下面长出来：分支是父节点；融合是被放上去的那个，也就是后一个来源。 */
export function growsFrom(node: Topic, nodes: Record<string, unknown>): string | null {
  if (node.parentId && nodes[node.parentId]) return node.parentId;
  return node.sources.filter((source) => source.kind === 'merge' && nodes[source.sourceId]).pop()?.sourceId ?? null;
}

export const EMPTY_STAGE: Stage = { cast: '', nodes: {}, births: new Map(), leaving: {}, solid: new Set() };

export function advance(stage: Stage, nodes: Record<string, Topic>, cast: string, landed: string | null = null): Stage {
  if (stage.cast !== cast || !Object.keys(stage.nodes).length) {
    return { ...EMPTY_STAGE, cast, nodes, births: new Map(Object.keys(nodes).map((id) => [id, 'still'])) };
  }
  const list = Object.values(nodes);
  const covered = new Set(list.filter((node) => stage.nodes[node.id]).map((node) => node.parentId));
  const enter = (node: Topic): Entrance => {
    if (stage.nodes[node.id]) return stage.births.get(node.id) ?? 'still';
    if (node.id === landed) return 'still'; // 人看着它从手里落下来的，不用再出现一次
    if (covered.has(node.id)) return 'rise';
    return growsFrom(node, nodes) ? 'grow' : 'appear';
  };
  return {
    cast,
    nodes,
    births: new Map(list.map((node) => [node.id, enter(node)])),
    leaving: Object.fromEntries(Object.entries({ ...stage.leaving, ...stage.nodes }).filter(([id]) => !nodes[id])),
    solid: new Set(list.filter((node) => stage.nodes[node.id]?.virtual && !node.virtual).map((node) => node.id)),
  };
}

/** 动作放完之后清掉一次性标记。镜头移开再移回来，老节点无需再次登场。 */
export const settle = (stage: Stage): Stage => ({ ...stage, births: new Map(), leaving: {}, solid: new Set() });

export function isBusy(stage: Stage): boolean {
  if (stage.solid.size > 0 || Object.keys(stage.leaving).length > 0) return true;
  for (const kind of stage.births.values()) if (kind !== 'still') return true;
  return false;
}
