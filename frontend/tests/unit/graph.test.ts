import assert from 'node:assert/strict';
import test from 'node:test';
import { NODE_SIZE, ancestorPath, placeNodes, subtreeIds, treeLayout, type Point } from '../../src/features/graph/layout.ts';
import { reconcile } from '../../src/features/graph/reconcile.ts';
import { chooseViewport, focusViewport, isInView } from '../../src/features/graph/viewport.ts';
import type { ConversationNode } from '../../src/shared/types.ts';

const node = (id: string, parentId: string | null = null, order = 0): ConversationNode => ({
  id, parentId, regionId: 'r', forkMessageId: null, legacyUnanchored: false, title: id, depth: 0,
  createdAt: `2026-01-01T00:00:${String(order).padStart(2, '0')}Z`, lastActiveAt: null, rounds: 0, knowledgeCount: 0,
});

const sample = [node('root'), node('b', 'root', 1), node('d', 'root', 2), node('c', 'b', 3), node('e', 'b', 4)];

function assertNoOverlap(points: Point[]) {
  points.forEach((a, i) => points.slice(i + 1).forEach((b) => {
    assert.ok(Math.abs(a.x - b.x) >= NODE_SIZE.width || Math.abs(a.y - b.y) >= NODE_SIZE.height, `${JSON.stringify([a, b])} 重叠`);
  }));
}

function randomTree(size: number, seed: number): ConversationNode[] {
  let state = seed;
  const next = (limit: number) => { state = (state * 1103515245 + 12345) % 2147483648; return state % limit; };
  return Array.from({ length: size }, (_, index) => node(`n${index}`, index ? `n${next(index)}` : null, index % 60));
}

test('父节点居中于子节点，子节点在父节点下方', () => {
  const at = new Map(treeLayout(sample).map((item) => [item.nodeId, item]));
  assert.equal(at.get('b')!.x, (at.get('c')!.x + at.get('e')!.x) / 2);
  assert.equal(at.get('root')!.x, (at.get('b')!.x + at.get('d')!.x) / 2);
  assert.ok(at.get('c')!.y > at.get('b')!.y && at.get('b')!.y > at.get('root')!.y);
});

test('随机的树怎么长都不会重叠，拖乱之后加新节点也不会', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const nodes = randomTree(5 + seed * 3, seed);
    const tidy = treeLayout(nodes);
    assertNoOverlap(tidy);
    // 把一半节点当成用户拖过的，剩下的由程序安排
    const saved = tidy.filter((_, index) => index % 2).map((item) => ({ ...item, x: item.x * 1.5 }));
    const placed = placeNodes(nodes, saved);
    assert.equal(placed.size, nodes.length);
    const fixed = new Set(saved.map((item) => item.nodeId));
    for (const item of nodes) {
      if (fixed.has(item.id)) continue;
      const own = placed.get(item.id)!;
      placed.forEach((other, id) => {
        if (id !== item.id) assertNoOverlap([own, other]);
      });
    }
  }
});

test('200 个节点排版不超过 100 毫秒', () => {
  const nodes = randomTree(200, 7);
  const started = performance.now();
  placeNodes(nodes, []);
  assert.ok(performance.now() - started < 100);
});

test('拖过的位置原样保留，没拖过的子树跟着父节点走', () => {
  const moved = placeNodes(sample, [{ nodeId: 'b', x: 1000, y: 500 }]);
  assert.deepEqual(moved.get('b'), { x: 1000, y: 500 });
  const ideal = new Map(treeLayout(sample).map((item) => [item.nodeId, item]));
  assert.equal(moved.get('c')!.x - 1000, ideal.get('c')!.x - ideal.get('b')!.x);
  assert.deepEqual(moved.get('root'), { x: ideal.get('root')!.x, y: ideal.get('root')!.y });
});

test('祖先路径和子树范围，遇到坏数据里的环也会停下', () => {
  const byId = Object.fromEntries(sample.map((item) => [item.id, item]));
  assert.deepEqual(ancestorPath(byId, 'c').map((item) => item.id), ['root', 'b', 'c']);
  assert.deepEqual(ancestorPath(byId, null), []);
  assert.deepEqual([...subtreeIds(byId, 'b')].sort(), ['b', 'c', 'e']);
  const loop = { x: node('x', 'y'), y: node('y', 'x') };
  assert.equal(ancestorPath(loop, 'x').length, 2);
  assert.equal(subtreeIds(loop, 'x').size, 2);
});

const flow = (id: string, overrides: object = {}) => ({ id, position: { x: 0, y: 0 }, data: { title: id }, className: '', ...overrides });

test('切换当前节点只更新受影响的节点', () => {
  const before = ['a', 'b', 'c'].map((id) => flow(id));
  const after = reconcile(before, [flow('a', { className: 'active-path' }), flow('b'), flow('c')]);
  assert.notEqual(after[0], before[0]);
  assert.equal(after[1], before[1]);
  assert.equal(after[2], before[2]);
  assert.equal(reconcile(before, ['a', 'b', 'c'].map((id) => flow(id))), before, '完全没变就沿用整个数组');
});

test('正在拖动的节点不会被别处的刷新拽回去', () => {
  const dragging = flow('a', { position: { x: 90, y: 60 }, dragging: true, measured: { width: 168 } });
  const [result] = reconcile([dragging], [flow('a', { data: { title: '新名字' } })]);
  assert.deepEqual(result.position, { x: 90, y: 60 });
  assert.deepEqual(result.data, { title: '新名字' });
  assert.deepEqual((result as { measured?: object }).measured, { width: 168 });
});

test('小树整棵显示，大树以当前节点为中心且字看得清', () => {
  const panel = { width: 330, height: 760 };
  const small = chooseViewport([{ x: 0, y: 0 }, { x: 0, y: 112 }], undefined, panel);
  assert.equal(small.zoom, 1);
  const wide = Array.from({ length: 12 }, (_, index) => ({ x: index * 194, y: 112 }));
  const large = chooseViewport(wide, wide[9], panel);
  assert.ok(large.zoom >= 0.6);
  assert.equal(isInView(wide[9], large, panel), true);
  assert.equal(isInView(wide[0], large, panel), false);
  assert.equal(isInView(wide[0], focusViewport(wide[0], panel), panel), true);
  const centerOf = (point: Point, view: typeof large) => (point.x + NODE_SIZE.width / 2) * view.zoom + view.x;
  assert.ok(Math.abs(centerOf(wide[9], large) - panel.width / 2) < 1);
  // 当前节点在最右边时，画布右侧不留大片空白
  const edge = chooseViewport(wide, wide[11], panel);
  assert.equal(isInView(wide[11], edge, panel), true);
  assert.ok(centerOf(wide[11], edge) > panel.width / 2 + 40);
});
