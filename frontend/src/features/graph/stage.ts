import type { Topic } from './layout.ts';

/**
 * 节点登场的几种方式。规矩只有一条：新东西要从它的来处出来。
 * cascade 打开区域，一层层浮现；bloom 新的起点，从一点光里绽开；sprout 分支，从父节点往下长；
 * rise 抽象出的上层，从下面升起来；land 灵感胶囊落下，人已经看着它过来，只需要落定。
 */
export type Entrance = 'cascade' | 'bloom' | 'sprout' | 'rise' | 'land';

export interface Birth { entrance: Entrance; delay: number }

export interface Stage {
  /** 换了这个就是换了一台戏，不算有人进出。 */
  cast: string;
  nodes: Record<string, Topic>;
  births: Map<string, Birth>;
  /** 正在退场的节点。 */
  leaving: Record<string, Topic>;
  /** 刚往下伸出新分支的节点。 */
  reaching: Set<string>;
  /** 刚由虚转实的节点。 */
  solid: Set<string>;
}

export const EMPTY_STAGE: Stage = {
  cast: '', nodes: {}, births: new Map(), leaving: {}, reaching: new Set(), solid: new Set(),
};

/** 打开区域时每一层晚多少，毫秒；再深也不超过上限，不让人等。 */
const LEVEL_DELAY = 55;
const MAX_CASCADE = 330;
/** 画布展开到能看见起点，要这么久。 */
export const UNFOLD_DELAY = 520;
/** 和父节点一起出现的，等父节点站稳了再出来。 */
const AFTER_PARENT = 240;

export function advance(
  stage: Stage, nodes: Record<string, Topic>, cast: string, { unfolding = false, landed = null as string | null } = {},
): Stage {
  if (stage.cast !== cast || !Object.keys(stage.nodes).length) {
    const births = new Map(Object.values(nodes).map((node): [string, Birth] => [node.id, unfolding
      ? { entrance: 'bloom', delay: UNFOLD_DELAY }
      : { entrance: 'cascade', delay: Math.min(MAX_CASCADE, levelOf(nodes, node) * LEVEL_DELAY) }]));
    return { ...EMPTY_STAGE, cast, nodes, births };
  }

  const births = new Map<string, Birth>();
  const reaching = new Set<string>();
  const solid = new Set<string>();
  const covered = new Set(Object.values(nodes).filter((node) => stage.nodes[node.id]).map((node) => node.parentId));
  const born = (node: Topic): Birth => {
    const known = births.get(node.id);
    if (known) return known;
    const parent = node.parentId ? nodes[node.parentId] : undefined;
    let birth: Birth;
    if (node.id === landed) birth = { entrance: 'land', delay: 0 };
    else if (covered.has(node.id)) birth = { entrance: 'rise', delay: 0 };
    else if (!parent) birth = { entrance: 'bloom', delay: 0 };
    else {
      reaching.add(parent.id);
      birth = { entrance: 'sprout', delay: stage.nodes[parent.id] ? 0 : Math.min(720, born(parent).delay + AFTER_PARENT) };
    }
    births.set(node.id, birth);
    return birth;
  };
  for (const node of Object.values(nodes)) {
    const before = stage.nodes[node.id];
    if (!before) born(node);
    else {
      births.set(node.id, stage.births.get(node.id) ?? { entrance: 'cascade', delay: 0 });
      if (before.virtual && !node.virtual) solid.add(node.id);
    }
  }
  const leaving = Object.fromEntries(
    Object.entries({ ...stage.leaving, ...stage.nodes }).filter(([id]) => !nodes[id]),
  );
  return { cast, nodes, births, leaving, reaching, solid };
}

/** 一段动画放完之后，把一次性的痕迹清掉。 */
export const settle = (stage: Stage): Stage =>
  ({ ...stage, leaving: {}, reaching: new Set(), solid: new Set() });

export const isBusy = (stage: Stage): boolean =>
  stage.reaching.size > 0 || stage.solid.size > 0 || Object.keys(stage.leaving).length > 0;

function levelOf(nodes: Record<string, Topic>, node: Topic): number {
  const seen = new Set<string>();
  let level = 0;
  for (let at = node; at.parentId && nodes[at.parentId] && !seen.has(at.id); at = nodes[at.parentId]) {
    seen.add(at.id);
    level += 1;
  }
  return level;
}
