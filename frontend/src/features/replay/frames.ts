import type { Asked, LayoutPosition, TimelineStep } from '../../shared/types';
import type { Topic } from '../graph/layout';

/** 走完某一步之后，区域是什么样子。 */
export interface Frame {
  step: TimelineStep;
  /** 这一步做了什么，一句话。 */
  headline: string;
  regionName: string;
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  /** 这一步发生在哪个节点；说的是整个区域时，沿用上一步的。 */
  focusId: string | null;
}

/** 时间轴上按这几类上色：聊、长、收获、删、小改动。 */
export type StepTone = 'talk' | 'grow' | 'gain' | 'cut' | 'minor';

const TONES: Record<TimelineStep['kind'], StepTone> = {
  start: 'grow', root: 'grow', capsule: 'grow', branch: 'grow', abstract: 'grow', confirm: 'grow', merge: 'grow', extend: 'grow',
  ask: 'talk',
  knowledge: 'gain', report: 'gain',
  delete: 'cut', forget: 'cut',
  rename: 'minor', rename_region: 'minor', dissolve: 'minor', move: 'minor', tidy: 'minor', placement: 'minor',
};

export const toneOf = (step: TimelineStep): StepTone => TONES[step.kind];

const topic = (id: string, title: string, createdAt: string, more: Partial<Topic> = {}): Topic => ({
  id, title, createdAt, parentId: null, sources: [],
  virtual: false, abstractionReason: null, rounds: 0, knowledgeCount: 0, lockedBy: null, placement: 'main', ...more,
});

/** 从第一步开始依次重做，得到每一步之后的样子。和现在的区域无关，所以删掉的分支也会再长出来。 */
export function buildFrames(steps: TimelineStep[]): Frame[] {
  const frames: Frame[] = [];
  // 只有完整答完的才算一轮；同一个问题重新生成，不多算
  const answered = new Set<string>();
  let nodes: Record<string, Topic> = {};
  let positions: LayoutPosition[] = [];
  let regionName = '';
  let focusId: string | null = null;

  const named = (id: string) => `「${nodes[id]?.title ?? '已删除的节点'}」`;
  const change = (id: string, more: Partial<Topic>) => {
    if (nodes[id]) nodes = { ...nodes, [id]: { ...nodes[id], ...more } };
  };
  const add = (...fresh: Topic[]) => {
    nodes = { ...nodes, ...Object.fromEntries(fresh.map((node) => [node.id, node])) };
  };

  function redo(step: TimelineStep): string {
    switch (step.kind) {
      case 'start':
        regionName = step.data.name;
        add(topic(step.nodeId, step.data.title, step.at));
        return `建立区域「${step.data.name}」，从这里出发`;
      case 'root':
        add(topic(step.nodeId, step.data.title, step.at));
        return `添加同级起点「${step.data.title}」`;
      case 'capsule': {
        const { title, asked, position } = step.data;
        const done = asked.filter((item) => item.status === 'completed');
        done.forEach((item) => answered.add(item.question));
        add(topic(step.nodeId, title, step.at, { rounds: done.length }));
        if (position) positions = [...positions, position];
        return `把灵感胶囊「${title}」放进来${done.length ? `，带着 ${done.length} 轮对话` : ''}`;
      }
      case 'branch':
        add(topic(step.nodeId, step.data.title, step.at, {
          parentId: step.data.parent, sources: [{ sourceId: step.data.parent, kind: 'branch', through: step.data.fork }],
        }));
        return nodes[step.data.parent]
          ? `从${named(step.data.parent)}分出「${step.data.title}」` : `分出「${step.data.title}」`;
      case 'merge': {
        const { title, merge, sources } = step.data;
        add(topic(step.nodeId, title, step.at, { sources: sources.map((sourceId) => ({ sourceId, kind: 'merge', through: null })) }));
        const from = sources.map(named).join('和');
        sources.forEach((id) => change(id, { lockedBy: merge }));
        return `把${from}融合成「${title}」`;
      }
      case 'dissolve':
        step.data.sources.forEach((id) => change(id, { lockedBy: null }));
        return `消解${named(step.nodeId)}的融合，${step.data.sources.map(named).join('和')}又能继续聊`;
      case 'extend': {
        const { title, parent, fork, reference } = step.data;
        add(topic(step.nodeId, title, step.at, {
          parentId: parent,
          sources: [{ sourceId: parent, kind: 'branch', through: fork }, { sourceId: reference, kind: 'related', through: null }],
        }));
        return `参考${named(reference)}，从${named(parent)}延伸出「${title}」`;
      }
      case 'abstract': {
        const { title, reason, children, suggestions } = step.data;
        const below = children.map(named).join('');
        const lifted = { parentId: step.nodeId, sources: [{ sourceId: step.nodeId, kind: 'lift' as const, through: null }] };
        children.forEach((id) => change(id, { ...lifted, sources: [...(nodes[id]?.sources ?? []), ...lifted.sources] }));
        add(
          topic(step.nodeId, title, step.at, { abstractionReason: reason }),
          ...suggestions.map((item) => topic(item.id, item.title, step.at, { ...lifted, virtual: true })),
        );
        return `往上抽象：把${below}归到「${title}」下面`;
      }
      case 'confirm':
        change(step.nodeId, { virtual: false });
        return `确认「${step.data.title}」和上层有关，虚线变成实线`;
      case 'rename':
        change(step.nodeId, { title: step.data.title });
        return `把「${step.data.before}」改名为「${step.data.title}」`;
      case 'delete': {
        const gone = new Set(step.data.nodes);
        nodes = Object.fromEntries(Object.entries(nodes).filter(([id]) => !gone.has(id)));
        positions = positions.filter((item) => !gone.has(item.nodeId));
        return gone.size > 1
          ? `删掉「${step.data.title}」和它下面的 ${gone.size - 1} 个节点` : `删掉「${step.data.title}」`;
      }
      case 'ask': {
        if (step.data.status !== 'completed') return `在${named(step.nodeId)}里提问，回答没有完成`;
        const again = answered.has(step.data.question);
        answered.add(step.data.question);
        const rounds = (nodes[step.nodeId]?.rounds ?? 0) + (again ? 0 : 1);
        change(step.nodeId, { rounds });
        return `在${named(step.nodeId)}里聊了第 ${rounds} 轮`;
      }
      case 'knowledge':
      case 'forget': {
        const count = step.data.cards.length;
        const total = (nodes[step.nodeId]?.knowledgeCount ?? 0) + (step.kind === 'knowledge' ? count : -count);
        change(step.nodeId, { knowledgeCount: Math.max(0, total) });
        return step.kind === 'knowledge'
          ? `从${named(step.nodeId)}里记下 ${count} 条知识` : `删掉${named(step.nodeId)}里的 ${count} 条知识`;
      }
      case 'report':
        return '生成 BigBang 报告';
      case 'move': {
        const moved = new Map(step.data.positions.map((item) => [item.nodeId, item]));
        positions = [...positions.filter((item) => !moved.has(item.nodeId)), ...moved.values()];
        return moved.size > 1 ? `挪动 ${moved.size} 个节点` : `挪动${named([...moved.keys()][0])}`;
      }
      case 'tidy':
        positions = [];
        return '重新整理图谱';
      case 'placement':
        change(step.nodeId, { placement: step.data.to });
        return `把${named(step.nodeId)}${step.data.to === 'independent' ? '放到独立区' : '放回图谱'}`;
      case 'rename_region':
        regionName = step.data.name;
        return `区域「${step.data.before}」改名为「${step.data.name}」`;
    }
  }

  for (const step of steps) {
    const parent: string | null = step.nodeId ? nodes[step.nodeId]?.parentId ?? null : null;
    const headline = redo(step);
    const moved = step.kind === 'move' && step.data.positions.length === 1 ? step.data.positions[0].nodeId : null;
    const root = Object.values(nodes).find((node) => !node.parentId)?.id;
    const wanted: Array<string | null | undefined> = [step.kind === 'delete' ? parent : step.nodeId ?? moved, focusId, root];
    focusId = wanted.find((id) => id && nodes[id]) ?? null;
    frames.push({ step, headline, regionName, nodes, positions, focusId });
  }
  return frames;
}

/** 到某一步为止，这个节点里聊过的问题；重新生成过的只算一次，以最后那次为准。 */
export function askedBy(frames: Frame[], index: number, nodeId: string) {
  const asked = new Map<string, Asked>();
  for (const { step } of frames.slice(0, index + 1)) {
    if (step.nodeId !== nodeId) continue;
    if (step.kind === 'ask') asked.set(step.data.question, step.data);
    else if (step.kind === 'capsule') step.data.asked.forEach((item) => asked.set(item.question, item));
  }
  return [...asked.values()];
}

/** 播放时一步停多久，毫秒。步数多就走快些，几百步也能在两分钟左右看完；再快就看不清了。 */
export const stayOn = (count: number) => Math.max(250, Math.min(1600, 120_000 / Math.max(1, count)));
