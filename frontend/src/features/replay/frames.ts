import { trimView } from '../views/projection.ts';
import { diagramLabels } from '../diagrams/presentation.ts';
import type { Lens, SavedView, Asked, LayoutPosition, RelationOutline, TimelineStep } from '../../shared/types';
import { relationLabels, symmetric } from '../relations/kinds.ts';
import type { Topic } from '../graph/layout';
import { NodeHistory } from './nodeHistory.ts';

/** 走完某一步之后，区域是什么样子。 */
export interface Frame {
  step: TimelineStep;
  /** 这一步做了什么，一句话。 */
  headline: string;
  regionName: string;
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  views: Partial<Record<Lens, SavedView>>;
  relations: Record<string, RelationOutline>;
  diagrams: Record<string, string>;
  /** 这一步发生在哪个节点；说的是整个区域时，沿用上一步的。 */
  focusId: string | null;
}

/** 时间轴上按这几类上色：聊、长、收获、删、小改动。 */
export type StepTone = 'talk' | 'grow' | 'gain' | 'cut' | 'minor';

const TONES: Record<TimelineStep['kind'], StepTone> = {
  capsule_return: 'cut',
  start: 'grow', root: 'grow', capsule: 'grow', branch: 'grow', abstract: 'grow', confirm: 'grow', merge: 'grow', extend: 'grow',
  ask: 'talk', sent: 'talk', study: 'gain',
  view_tree: 'gain', group: 'gain', view_move: 'minor', view_tidy: 'minor',
  knowledge: 'gain', report: 'gain', diagram: 'gain',
  relation_save: 'gain', relation_remove: 'cut',
  delete: 'cut', forget: 'cut',
  rename: 'minor', rename_region: 'minor', dissolve: 'minor', move: 'minor', tidy: 'minor', placement: 'minor', reparent: 'minor',
};

export const toneOf = (step: TimelineStep): StepTone => TONES[step.kind] ?? 'minor';

const topic = (id: string, title: string, createdAt: string, more: Partial<Topic> = {}): Topic => ({
  id, title, createdAt, parentId: null, sources: [],
  virtual: false, abstractionReason: null, rounds: 0, lockedBy: null, placement: 'main', ...more,
});

/** 从第一步开始依次重做，得到每一步之后的样子。和现在的区域无关，所以删掉的分支也会再长出来。 */
export function buildFrames(steps: TimelineStep[]): Frame[] {
  const frames: Frame[] = [];
  // 只有完整答完的才算一轮；同一个问题重新生成，不多算
  const answered = new Set<string>();
  const history = new NodeHistory();
  const nodes = history.current;
  let positions: LayoutPosition[] = [];
  let views: Frame['views'] = {};
  let relations: Record<string, RelationOutline> = {};
  let diagrams: Record<string, string> = {};
  let regionName = '';
  let focusId: string | null = null;

  const named = (id: string) => `「${nodes[id]?.title ?? '已删除的节点'}」`;
  const change = (id: string, more: Partial<Topic>) => {
    if (nodes[id]) history.set({ ...nodes[id], ...more });
  };
  const add = (...fresh: Topic[]) => {
    fresh.forEach((node) => history.set(node));
  };

  function redo(step: TimelineStep): string {
    switch (step.kind) {
      case 'start':
        regionName = step.data.name;
        add(topic(step.nodeId, step.data.title, step.at));
        return `建立区域「${step.data.name}」，从这里出发`;
      case 'root':
        if (step.data.splitFrom) {
          const origin = step.data.splitFrom;
          change(origin, { rounds:Math.max(0, (nodes[origin]?.rounds ?? 0) - 2) });
          add(topic(step.nodeId, step.data.title, step.at, { rounds:2, placement:'independent' }));
          return `从${named(origin)}分出两轮对话，暂存为「${step.data.title}」`;
        }
        add(topic(step.nodeId, step.data.title, step.at));
        return `开启新思路「${step.data.title}」`;
      case 'capsule': {
        const { title, asked, position } = step.data;
        const done = asked.filter((item) => item.status === 'completed');
        done.forEach((item) => answered.add(item.question));
        const rounds = step.data.withdrawnRounds ?? done.length;
        add(topic(step.nodeId, title, step.at, { rounds, placement: step.data.placement ?? 'main' }));
        if (position) positions = [...positions, position];
        return `把灵感胶囊「${title}」放进来${rounds ? `，带着 ${rounds} 轮对话` : ''}`;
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
        return `向上归纳，把${below}归到「${title}」下面`;
      }
      case 'confirm':
        change(step.nodeId, { virtual: false });
        return `确认「${step.data.title}」和上层有关，虚线变成实线`;
      case 'rename':
        change(step.nodeId, { title: step.data.title });
        return `把「${step.data.before}」改名为「${step.data.title}」`;
      case 'relation_save':
      case 'relation_remove': {
        const { relation, affected } = step.data;
        const { id, fromId, toId, kind, status } = relation;
        const remove = step.kind === 'relation_remove';
        const action = remove ? '撤下' : status === 'review' ? '待复核' : relations[id] ? '修改' : '保留';
        relations = { ...relations };
        if (remove) delete relations[id];
        else relations[id] = relation;
        for (const edge of affected) relations[edge.id] = edge;
        const connector = symmetric.has(kind) ? '和' : ' → ';
        return `${action}${named(fromId)}${connector}${named(toId)}的${relationLabels[kind]}联系`;
      }
      case 'capsule_return':
      case 'delete': {
        const gone = new Set(step.data.nodes);
        diagrams = Object.fromEntries(Object.entries(diagrams).filter(([, id]) => !gone.has(id)));
        relations = Object.fromEntries(Object.entries(relations).filter(([, edge]) =>
          !gone.has(edge.fromId) && !gone.has(edge.toId)));
        gone.forEach((id) => history.remove(id));
        positions = positions.filter((item) => !gone.has(item.nodeId));
        if (step.kind === 'capsule_return') return `把「${step.data.title}」撤回到灵感胶囊`;
        if (step.data.splitBack) {
          const origin = step.data.splitBack;
          change(origin, { rounds:(nodes[origin]?.rounds ?? 0) + 2 });
          return `撤销分离，将两轮对话放回${named(origin)}`;
        }
        return gone.size > 1
          ? `删掉「${step.data.title}」和它下面的 ${gone.size - 1} 个节点` : `删掉「${step.data.title}」`;
      }
      case 'sent':
        return step.data.withdrawn ? '已撤回的提问' : `向${named(step.nodeId)}提问`;
      case 'study':
        return step.data.label || '已撤回的学习记录';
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
        return step.kind === 'knowledge'
          ? `从${named(step.nodeId)}里记下 ${count} 条知识` : `删掉${named(step.nodeId)}里的 ${count} 条知识`;
      }
      case 'report':
        return '生成 Big Bang 洞见';
      case 'diagram':
        diagrams = { ...diagrams, [step.data.diagram]: step.nodeId };
        return `在${named(step.nodeId)}保存${diagramLabels[step.data.template]}`;
      case 'view_tree':
      case 'group':
      case 'view_move':
      case 'view_tidy': {
        const { view, version } = step.data;
        const previous = views[view] ?? {
          view, version: 0, template: 'all', positions: [], groups: [], primary: [], pinned: {}, roots: [],
        } satisfies SavedView;
        const name = view === 'network' ? '关系网' : '知识层级';
        if (step.kind === 'view_move' || step.kind === 'view_tidy') {
          const moved = new Map(step.kind === 'view_move' ? step.data.positions.map(p => [p.nodeId, p]) : []);
          const coords = step.kind === 'view_tidy' ? [] :
            [...previous.positions.filter(p => !moved.has(p.nodeId)), ...moved.values()];
          views = { ...views, [view]: { ...previous, version, positions: coords } };
          return step.kind === 'view_tidy' ? `整理${name}` : `在${name}中移动 ${moved.size} 个节点`;
        }
        views = { ...views, [view]: { ...step.data, positions: previous.positions } };
        if (step.kind === 'group') return `调整主题分组，现有 ${step.data.groups.length} 组`;
        return view === 'network' ? '切换关系网模板' : `采用分类树，保留 ${step.data.primary.length} 条上位关系`;
      }
      case 'move': {
        const moved = new Map(step.data.positions.map((item) => [item.nodeId, item]));
        positions = [...positions.filter((item) => !moved.has(item.nodeId)), ...moved.values()];
        return moved.size > 1 ? `挪动 ${moved.size} 个节点` : `挪动${named([...moved.keys()][0])}`;
      }
      case 'tidy':
        positions = [];
        return '重新整理图谱';
      case 'reparent':
      case 'placement': {
        const id = step.nodeId;
        if ('point' in step.data) {
          positions = positions.filter(item => item.nodeId !== id);
          if (step.data.point) positions = [...positions, { ...step.data.point, nodeId: id }];
        }
        if (step.kind === 'placement') {
          const same = nodes[id]?.placement === step.data.to;
          change(id, { placement: step.data.to });
          if (same) return `还原${named(id)}的位置`;
          return `把${named(id)}${step.data.to === 'independent' ? '移入自由区' : '移回思维星图'}`;
        }
        const { before, parent } = step.data;
        const sources = (nodes[id]?.sources ?? []).filter(link => !(link.sourceId === before && link.kind === 'lift'));
        if (parent) sources.push({ sourceId: parent, kind: 'lift', through: null });
        change(id, { parentId: parent, sources });
        return parent ? `把${named(id)}归到${named(parent)}下面` : `让${named(id)}成为独立思路`;
      }
      case 'rename_region':
        regionName = step.data.name;
        return `区域「${step.data.before}」改名为「${step.data.name}」`;
    }
  }

  for (const step of steps) {
    const parent: string | null = step.nodeId ? nodes[step.nodeId]?.parentId ?? null : null;
    const headline = redo(step) ?? '这一类历史步骤暂时无法还原';
    if (('nodes' in step.data && Array.isArray(step.data.nodes)) || step.kind === 'relation_remove' || step.kind === 'relation_save') {
      const gone = new Set<string>('nodes' in step.data ? step.data.nodes : []);
      views = Object.fromEntries(Object.entries(views).map(([name, view]) => [name, trimView(view, gone, relations)]));
    }
    const moved = step.kind === 'move' && step.data.positions.length === 1 ? step.data.positions[0].nodeId : null;
    const target = step.kind === 'capsule_return' ? step.data.rootNodeId : step.kind === 'delete' ? parent : step.nodeId ?? moved;
    const wanted: Array<string | null | undefined> = [target, focusId];
    focusId = wanted.find((id) => id && nodes[id]) ?? Object.values(nodes).find((node) => !node.parentId)?.id ?? null;
    const read = history.capture();
    frames.push({ step, headline, regionName, get nodes() { return read(); }, positions, views, relations, diagrams, focusId });
  }
  return frames;
}

/** 展示归属以当时为准，查找原文以最后一步为准。两者都使用原提问编号。 */
export function splitOwners(frames: Frame[], index = frames.length - 1) {
  const owners = new Map<string, string>();
  const moved = new Map<string, string[]>();
  for (let i = 0; i <= index && i < frames.length; i++) {
    const { step } = frames[i];
    if (step.kind === 'root' && step.data.splitQuestions) {
      moved.set(step.nodeId, step.data.splitQuestions);
      for (const q of step.data.splitQuestions) owners.set(q, step.nodeId);
    } else if (step.kind === 'delete' && step.data.splitBack) {
      for (const q of moved.get(step.nodeId) ?? []) owners.set(q, step.data.splitBack);
    }
  }
  return owners;
}

/** 到某一步为止，这个节点里聊过的问题；重新生成过的只算一次，以最后那次为准。 */
export function askedBy(frames: Frame[], index: number, nodeId: string) {
  const asked = new Map<string, Asked>();
  const owners = splitOwners(frames, index);
  for (let i = 0; i <= index && i < frames.length; i += 1) {
    const { step } = frames[i];
    if (step.kind === 'capsule_return' && step.nodeId === nodeId) asked.clear();
    if (step.kind !== 'ask' && step.kind !== 'capsule') continue;
    for (const item of step.kind === 'ask' ? [step.data] : step.data.asked) {
      if ((owners.get(item.question) ?? step.nodeId) === nodeId) asked.set(item.question, item);
    }
  }
  return [...asked.values()];
}

/** 播放时一步停多久，毫秒。步数多就走快些，几百步也能在两分钟左右看完；再快就看不清了。 */
export const stayOn = (count: number) => Math.max(250, Math.min(1600, 120_000 / Math.max(1, count)));
