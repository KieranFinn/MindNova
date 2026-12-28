import assert from 'node:assert/strict';
import test from 'node:test';
import { focusCamera, focusTree, wholeMove } from '../../src/features/graph/focusTree.ts';
import { NODE_SIZE, placeNodes, type Topic, type Size } from '../../src/features/graph/layout.ts';
import { isInView, zoomViewport } from '../../src/features/graph/viewport.ts';

const box = { width: 327, height: 459 };

function tree(count: number, parent: (idx: number) => number | null) {
  const all: Record<string, Topic> = {};
  for (let i = 0; i < count; i++) {
    const id = 'n' + i;
    const up = parent(i);
    const parentId = up === null ? null : 'n' + up;
    all[id] = {
      id, title: '条目 ' + i, createdAt: new Date(i).toISOString(), parentId, placement: 'main',
      rounds: 0, lockedBy: null, knowledgeCount: 0,
      sources: parentId ? [{ sourceId: parentId, kind: 'lift', through: null }] : [],
    };
  }
  return all;
}
const sample = tree(55, i => !i ? null : (i - 1) % 6 ? i - (i - 1) % 6 : 0);

function assertVisible(nodes: Record<string, Topic>, active: string, size: Size) {
  const placed = focusTree(nodes, active, size)!;
  const points = placed.positions;
  const current = points.find(p => p.nodeId === active);
  assert.ok(current);
  assert.equal(points.length + placed.hidden, Object.keys(nodes).length);
  const camera = focusCamera(points, current, size);
  points.forEach((point, i) => {
    assert.ok(isInView(point, camera, size));
    const top = point.y * camera.zoom + camera.y;
    const left = point.x * camera.zoom + camera.x;
    assert.ok(top >= 8 - 1e-6 && top + NODE_SIZE.height * camera.zoom <= size.height - 8 + 1e-6);
    assert.ok(left >= 8 - 1e-6 && left + NODE_SIZE.width * camera.zoom <= size.width - 8 + 1e-6);
    for (const other of points.slice(i + 1)) {
      assert.ok(Math.abs(point.x - other.x) >= NODE_SIZE.width || Math.abs(point.y - other.y) >= NODE_SIZE.height);
    }
  });
  const bottom = Math.max(...points.map(p => p.y + NODE_SIZE.height)) * camera.zoom + camera.y;
  assert.ok(Math.abs(size.height - bottom - camera.y) < 1e-6);
  return placed;
}

test('初次打开聚焦首级，切换同组叶子时保留位置与上级', () => {
  const original = structuredClone(sample);
  const first = assertVisible(sample, 'n0', box);
  assert.equal(first.positions.length, 10);
  assert.equal(first.shown.n1.foldedCount, 5);
  const end = assertVisible(sample, 'n54', box);
  assert.equal(end.positions.length, 7);
  assert.equal(end.shown.n0.foldedCount, 8);
  assert.deepEqual(end.positions, assertVisible(sample, 'n50', box).positions);
  assert.deepEqual(sample, original);
});

test('短窗口、全屏、长链、多个起点和一层五十余个子项都能定位，缩放栏移出画布后上下留白一致', () => {
  const chain = tree(56, i => i ? i - 1 : null);
  assert.ok(assertVisible(chain, 'n0', box).positions.length >= 5);
  for (const nodes of [sample, chain, tree(56, () => null), tree(56, i => i ? 0 : null)]) {
    for (const size of [box, { width: 266, height: 177 }, { width: 367, height: 183 }, { width: 367, height: 403 }, { width: 1408, height: 558 }]) {
      for (const id of Object.keys(nodes)) assertVisible(nodes, id, size);
    }
  }
});

test('逐组浏览不丢失节点，切换到末项自动选择所在分组', () => {
  const all = tree(56, i => i ? 0 : null);
  const first = focusTree(all, 'n0', box)!;
  const seen = new Set<string>();
  for (let i = 0; i < first.pages; i++) {
    for (const id of Object.keys(focusTree(all, 'n0', box, i)!.shown)) seen.add(id);
  }
  assert.equal(seen.size, 56);
  assert.equal(first.pages - 1, focusTree(all, 'n55', box)!.page);
});

test('移动以完整图的原坐标为基准，不把预览坐标写回，不改其他手动位置', () => {
  const saved = [{ nodeId: 'n54', x: 20100, y: 400 }, { nodeId: 'n1', x: -800, y: 20 }];
  const before = structuredClone(saved);
  const local = focusTree(sample, 'n54', box)!;
  const start = local.positions.find(p => p.nodeId === 'n54')!;
  const final = wholeMove(sample, saved, local, { ...start, x: start.x + 80 })!;
  assert.deepEqual(final, { nodeId: 'n54', x: 20180, y: 400 });
  assert.deepEqual(saved, before);
  assert.deepEqual(placeNodes(Object.values(sample), [...saved, final]).get('n1'), { x: -800, y: 20 });
});

test('已有资料的主题保留真实条数，折叠数量和问答轮数相互独立', () => {
  const nodes = tree(51, i => !i ? null : (i - 1) % 5 ? i - (i - 1) % 5 : 0);
  nodes.n0.researchCount = 200;
  nodes.n1.researchCount = 999;
  nodes.n2.rounds = 3;
  nodes.n2.researchCount = 108;
  const section = focusTree(nodes, 'n2', box)!;
  assert.equal(section.shown.n0.foldedCount, 9);
  assert.equal(section.shown.n0.researchCount, 200);
  assert.equal(section.shown.n0.rounds, 0);
  assert.equal(section.shown.n1.researchCount, 999);
  assert.equal(section.shown.n2.rounds, 3);
  assert.equal(section.shown.n2.researchCount, 108);
  assert.equal(nodes.n0.foldedCount, undefined);
});

test('窄窗口逐页阅读，连续放大保住边缘选中项，回到原窗口布局不漂移', () => {
  const nodes = tree(45, i => !i ? null : (i - 1) % 8 ? i - (i - 1) % 8 : 0);
  const side = { width: 367, height: 403 };
  const first = assertVisible(nodes, 'n4', side);
  assert.equal(first.positions.length, 9);
  for (const size of [side, { width: 367, height: 183 }, { width: 327, height: 582 }, { width: 327, height: 1103 }]) {
    for (const active of ['n0', 'n1', 'n2', 'n4', 'n8']) {
      const { positions } = assertVisible(nodes, active, size);
      const point = positions.find(p => p.nodeId === active)!;
      let camera = focusCamera(positions, point, size);
      for (const zoom of [.9, 1.2, 1.5, 1.8, .8]) {
        camera = zoomViewport(camera, zoom, size, point);
        assert.ok(isInView(point, camera, size));
      }
    }
  }
  assert.deepEqual(assertVisible(nodes, 'n4', side).positions, first.positions);
  // 用户已将当前项移开时，继续以画布中心缩放，不抢回焦点。
  assert.deepEqual(zoomViewport({ x: -50, y: -25, zoom: .5 }, 1, { width: 300, height: 200 }),
    { x: -250, y: -150, zoom: 1 });
});
