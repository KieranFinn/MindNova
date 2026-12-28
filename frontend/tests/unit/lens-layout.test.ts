import assert from 'node:assert/strict';
import test from 'node:test';
import { newBranch, newNode } from '../../src/app/drawn.ts';
import { NODE_SIZE, type Point } from '../../src/features/graph/layout.ts';
import { originalPoint, overviewCamera } from '../../src/features/graph/mapOverview.ts';
import { isInView } from '../../src/features/graph/viewport.ts';
import { prepareLens } from '../../src/features/views/lensLayout.ts';
import type { Connection } from '../../src/features/views/network.ts';
import { project } from '../../src/features/views/projection.ts';
import type { SavedView } from '../../src/shared/types/views.ts';

const narrow = {width: 318, height: 557};
const wide = {width: 1260, height: 720};
const base: SavedView = { view: 'hierarchy', template: 'all', version: 1,
  primary: [], roots: [], positions: [], groups: [], pinned: {} };
const topics = (count: number) => {
  const root = newNode('a0', 'local', '起点');
  const list = Array.from({ length: count }, (_, i) => i ? newBranch('a' + i, root, 'm', '候选' + i) : root);
  return Object.fromEntries(list.map((topic, i) => [topic.id, { ...topic, createdAt: new Date(1000 * i).toISOString() }]));
};
const relation = (fromId: string, toId: string): Connection =>
  ({ id: fromId + toId, fromId, toId, kind: 'hierarchy', status: 'active' });
const parents = (edges: Connection[]) => edges.map(({id, fromId, toId}) => ({
  id, parent: fromId, child: toId, score: 1, direct: true, similarity: null,
}));
function apart(points: Map<string, Point>) {
  const all = [...points.values()];
  for (const [i, a] of all.entries()) for (let j = i + 1; j < all.length; j++) {
    const b = all[j];
    assert.ok(Math.abs(a.x - b.x) >= NODE_SIZE.width || Math.abs(a.y - b.y) >= NODE_SIZE.height);
  }
}

test('没有分类的正式节点只排成矩阵，不继承原分支、自由区归属或虚影', () => {
  for (const n of [5, 17, 43, 74, 323, 1600]) {
    const nodes = topics(n + 1);
    nodes['a' + n].virtual = true;
    nodes.a2.placement = 'independent';
    const diagram = project(nodes, base, [relation('a1', 'a2')]);
    const layout = prepareLens(diagram, base);
    assert.equal(diagram.total, n);
    assert.ok(Object.values(diagram.nodes).every(item => !item.parentId && !item.sources.length && item.placement === 'main'));
    const small = layout(narrow)!;
    assert.equal(small.places.size, n);
    assert.equal(small.parents.size, 0);
    assert.ok(small.columns <= 2 && small.height > NODE_SIZE.height);
    assert.equal(layout(narrow), small);
    const full = layout(wide)!;
    if (n >= 17) assert.ok(full.columns > small.columns);
    for (const [view, size] of [[small, narrow], [full, wide]] as const) {
      const last = view.places.get('a' + (n - 1))!;
      const camera = overviewCamera(view, last, size);
      assert.ok(isInView(last, camera, size));
      if (size === wide && n <= 74) assert.ok([...view.places.values()].every(p => isInView(p, camera, size)));
      if (n <= 323) apart(view.places);
    }
    assert.deepEqual(layout(narrow)?.places, small.places);
    assert.equal(nodes.a2.parentId, 'a0');
    assert.equal(nodes.a2.placement, 'independent');
  }
});

test('仅采用仍有效且确认过的包含关系，保留组和嵌套组，隐藏开关不修改原始分类', () => {
  const nodes = topics(37);
  const edges = [relation('a5', 'a3'), relation('a3', 'a4'), relation('a2', 'a1'), relation('a9', 'a8')];
  const state: SavedView = { ...base, primary: parents(edges), groups: [
    { id: 'g', name: '展示组', members: ['a5', 'a12'] },
    { id: 'gg', name: '外组', members: ['g', 'a15'] },
  ] };
  edges[2].status = 'review';
  edges[3].kind = 'similar';
  const drawing = project(nodes, state, edges);
  assert.deepEqual(Object.values(drawing.nodes).flatMap(n => n.sources.map(s => [s.sourceId, n.id])), [
    ['a5', 'a3'], ['a3', 'a4'], ['g', 'a5'], ['g', 'a12'], ['gg', 'a15'], ['gg', 'g'],
  ]);
  for (const size of [narrow, wide, {width: 560, height: 280}]) {
    const view = prepareLens(drawing, state)(size)!;
    apart(view.places);
    for (const n of Object.values(drawing.nodes)) if (n.parentId) {
      assert.ok(view.places.get(n.parentId)!.y < view.places.get(n.id)!.y);
    }
  }
  const plain = project(nodes, state, edges, {tree: false, groups: false});
  assert.equal(prepareLens(plain, state)(wide)?.parents.size, 0);
  assert.equal(state.primary.length, 4);
  assert.equal(state.groups.length, 2);
});

test('分类和关系网各自的原坐标可逆，换宽度和定位不改手动位置', () => {
  const nodes = topics(53);
  for (const state of [base, { ...base, view: 'network' as const }, { ...base, view: 'network' as const, template: 'study' as const }]) {
    const drawing = project(nodes, state, []);
    const layout = prepareLens(drawing, state);
    const start = layout(narrow)!;
    const local = start.places.get('a0')!;
    const moved = {x: local.x - 19, y: local.y - 12};
    const at = originalPoint(drawing.nodes, [], start, moved, 'a0');
    const pinned = { ...state, positions: [{nodeId: 'a0', ...at}] };
    const after = prepareLens(project(nodes, pinned, []), pinned);
    for (const size of [narrow, wide, narrow]) {
      const expected = layout(size)!;
      const view = after(size)!;
      const point = view.places.get('a0')!;
      const natural = expected.places.get('a0')!;
      assert.deepEqual(point, {x: natural.x - 19, y: natural.y - 12});
      assert.deepEqual(originalPoint(drawing.nodes, pinned.positions, view, point, 'a0'), at);
      for (const [key, place] of expected.places) if (key !== 'a0') assert.deepEqual(view.places.get(key), place);
      apart(view.places);
    }
    assert.deepEqual(pinned.positions, [{nodeId: 'a0', ...at}]);
  }
});

test('混合关系网只重排独立节点，前置方向、连线和邻近范围保持不变', () => {
  const state: SavedView = { ...base, view: 'network', template: 'study' };
  const nodes = topics(55);
  const edges: Connection[] = [relation('a0', 'a3'), relation('a3', 'a4')].map(e => ({...e, kind: 'prerequisite'}));
  const all = project(nodes, state, edges);
  const layout = prepareLens(all, state);
  for (const size of [narrow, wide]) {
    const view = layout(size)!;
    const y = (id: string) => view.places.get(id)!.y;
    assert.ok(y('a0') < y('a3') && y('a3') < y('a4') && y('a4') < y('a1'));
    apart(view.places);
    assert.equal(all.wires?.length, 2);
  }
  const close = project(nodes, state, edges, { nearby: true, anchor: 'a3' });
  assert.equal(prepareLens(close, state)(wide), null);
  assert.deepEqual(close.positions, all.positions.filter(p => ['a0','a3','a4'].includes(p.nodeId)));
});
