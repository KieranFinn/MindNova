import type { LayoutPosition, RelationKind, SavedView, TopicGroup } from '../../shared/types';
import type { Topic } from '../graph/layout.ts';
import { relationLabels, symmetric } from '../relations/kinds.ts';
import { networkPlan, visiblePairs, type Connection, type Direction, type Pair } from './network.ts';

export interface Wire {
  id: string;
  source: string;
  target: string;
  start: boolean;
  end: boolean;
  label: string;
}
export interface Diagram {
  nodes: Record<string, Topic>;
  positions: LayoutPosition[];
  wires?: Wire[];
  pairs: Pair[];
  conflicts: string[];
  study?: boolean;
  total: number;
}
export interface Filter {
  groups?: boolean;
  tree?: boolean;
  direction?: Direction;
  kind?: RelationKind | 'all';
  anchor?: string | null;
  nearby?: boolean;
}

function wire({ id, a, b, members }: Pair): Wire {
  const forward = members.find(edge => !symmetric.has(edge.kind));
  const backwards = members.some(edge => !symmetric.has(edge.kind) && edge.fromId !== forward?.fromId);
  return {
    id, source: forward?.fromId ?? a, target: forward?.toId ?? b, start: backwards, end: Boolean(forward),
    label: members.length === 1 ? relationLabels[members[0].kind] : `${members.length} 种`,
  };
}

function projected(items: Topic[], parents: Map<string, string>): Record<string, Topic> {
  return Object.fromEntries(items.map(source => {
    const parentId = parents.get(source.id) ?? null;
    const item: Topic = {
      ...source, placement: 'main', parentId, abstractionReason: null,
      sources: parentId ? [{ sourceId: parentId, kind: 'lift', through: null }] : [],
    };
    return [source.id, item];
  }));
}

/** 视图用的是展示副本。选中只返回真实节点编号，主题组永远不会成为对话。 */
export function project(
  nodes: Record<string, Topic>, state: SavedView, relations: Connection[], filter: Filter = {},
): Diagram {
  const items = Object.values(nodes).filter(n => !n.virtual);
  const all = new Set(items.map(n => n.id));
  const known = relations.filter(edge => all.has(edge.fromId) && all.has(edge.toId));
  if (state.view === 'hierarchy') {
    const parents = new Map<string, string>();
    const valid = new Map(known.filter(edge => edge.status === 'active' && edge.kind === 'hierarchy').map(edge => [edge.id, edge]));
    for (const selected of state.primary) {
      const edge = valid.get(selected.id);
      if (filter.tree !== false && edge && edge.fromId === selected.parent && edge.toId === selected.child) {
        parents.set(edge.toId, edge.fromId);
      }
    }
    if (filter.groups !== false) for (const group of state.groups) {
      items.push({
        id: group.id, title: group.name, groupSize: group.members.length, parentId: null, sources: [],
        virtual: false, createdAt: '', rounds: 0, abstractionReason: null, placement: 'main', lockedBy: null,
      });
      for (const member of group.members) if (!parents.has(member)) parents.set(member, group.id);
    }
    return { nodes: projected(items, parents), positions: state.positions, pairs: [], conflicts: [], total: all.size };
  }
  const pairs = visiblePairs(known, state.template, filter.kind, filter.direction, filter.anchor);
  const study = state.template === 'study' || (state.template === 'all' && pairs.length > 0 &&
    pairs.every(pair => pair.members.every(m => m.kind === 'prerequisite')));
  const { positions, conflicts } = networkPlan([...all], pairs, state.positions, study);
  const anchor = filter.anchor;
  // 邻近模式只改变显示范围，坐标保留全网排版。缩放、点选不会让其他点突然跳动。
  const nearby = filter.nearby && anchor && all.has(anchor);
  const shown = nearby ? pairs.filter(p => p.a === anchor || p.b === anchor) : pairs;
  const include = nearby && new Set([anchor, ...shown.flatMap(p => [p.a, p.b])]);
  return {
    nodes: projected(include ? items.filter(n => include.has(n.id)) : items, new Map()),
    positions: include ? positions.filter(p => include.has(p.nodeId)) : positions,
    wires: shown.map(wire), pairs: shown, conflicts, study, total: items.length,
  };
}

export function trimView(view: SavedView, gone: Set<string>, relations: Record<string, Connection>): SavedView {
  const lost = view.primary.filter(edge => {
    const entry = relations[edge.id];
    return gone.has(edge.child) || gone.has(edge.parent) || !entry || entry.kind !== 'hierarchy' || entry.status !== 'active'
      || entry.fromId !== edge.parent || entry.toId !== edge.child;
  });
  const taken = new Set(lost.map(edge => edge.child));
  const groups = new Map(view.groups.map(group => [group.id, group]));
  function expand(id: string): string[] {
    if (gone.has(id)) return [];
    const group = groups.get(id);
    if (!group) return [id];
    const members = group.members.flatMap(expand);
    return members.length >= 2 ? [id] : members;
  }
  const primary = view.primary.filter(p => !taken.has(p.child));
  const kept = view.groups.map(group => ({ ...group, members: group.members.flatMap(expand) }))
    .filter(group => group.members.length >= 2);
  const children = new Map(kept.map(g => [g.id, g.members.slice()]));
  for (const edge of primary) {
    const list = children.get(edge.parent) ?? [];
    list.push(edge.child);
    children.set(edge.parent, list);
  }
  // 和引擎的 supported_groups 一致，也处理撤下包含关系后仍存在的节点。
  function supported(group: TopicGroup): TopicGroup {
    if (!group.refs && !group.reasons) return group;
    const reached = new Set(group.members);
    for (const key of reached) for (const child of children.get(key) ?? []) reached.add(child);
    for (const key of reached) if (groups.has(key)) reached.delete(key);
    const old = Object.entries(group.refs ?? {});
    const refs = Object.fromEntries(old.filter(([key]) => reached.has(key)));
    const unchanged = old.length === reached.size && Object.keys(refs).length === reached.size
      && Object.keys(group.reasons ?? {}).every(key => reached.has(key));
    return { ...group, refs, reasons: unchanged ? group.reasons : {} };
  }
  return {
    ...view, primary,
    pinned: Object.fromEntries(Object.entries(view.pinned).filter(([key, parent]) =>
      !gone.has(key) && !taken.has(key) && !(parent && gone.has(parent)))),
    roots: [...new Set([...view.roots, ...taken])].filter(key => !gone.has(key)).sort(),
    positions: view.positions.filter(p => !gone.has(p.nodeId)),
    groups: kept.map(supported),
  };
}
