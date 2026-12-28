import assert from 'node:assert/strict';
import test from 'node:test';
import { newBranch, newNode } from '../../src/app/drawn.ts';
import { plan, positionsAt, relocate } from '../../src/features/graph/glide.ts';
import { NODE_SIZE } from '../../src/features/graph/layout.ts';
import { advance } from '../../src/features/graph/stage.ts';
import { REST, timeStage } from '../../src/features/graph/stageClock.ts';
import { timing } from '../../src/shared/motion.ts';

const point = (x: number) => ({ x, y: 0 });
const still = { births: new Map(), parentOf: () => null };

test('换速时每个节点都保留各自的进度，反复换档到终点也不回放', () => {
  const start = new Map([['a', point(0)], ['b', point(0)]]);
  const one = new Map([['a', point(360)], ['b', point(0)]]);
  const target = new Map([['a', point(360)], ['b', point(120)]]);
  const a = plan(new Map(), start, one, 0, still);
  let flights = plan(a, positionsAt(a, one, 45, 90).points, target, 45, still);
  for (const [now, from, to] of [[60, 90, 360], [90, 360, 180], [120, 180, 45]]) {
    const at = positionsAt(flights, target, now, from);
    flights = plan(flights, at.points, target, now, still, to / from);
    const next = positionsAt(flights, target, now, to);
    for (const [id, p] of at.points) assert.ok(Math.abs(next.points.get(id)!.x - p.x) < 1e-6);
  }
  const end = positionsAt(flights, target, 170, 45);
  assert.equal(end.moving, false);
  assert.equal(end.points, target);
  assert.equal(plan(new Map(), end.points, target, 210, still, 4).size, 0);
  assert.equal(positionsAt(flights, target, 10, 0).points, target);
});

test('只有新长出的分支读取父节点，已移出的节点不再占用动画帧', () => {
  const shown = new Map(Array.from({length: 1600}, (_, i) => [String(i), point(i)]));
  const target = new Map(shown).set('branch', point(200)).set('free', point(20));
  const reads: string[] = [];
  const flights = plan(new Map(), shown, target, 0, {
    births: new Map([['branch', 'grow'], ['free', 'appear']]),
    parentOf: id => { reads.push(id); return '12'; },
  });
  assert.deepEqual(reads, ['branch']);
  assert.deepEqual(flights.get('branch')?.from, { x: 12, y: NODE_SIZE.height });
  assert.equal(positionsAt(flights, shown, 20, 140).moving, false);
});

test('位移保留手持节点、退场节点和测量结果，静止帧复用整个列表', () => {
  const nodes = ['same', 'move', 'held', 'out'].map(id => ({
    id, position: point(1), measured: NODE_SIZE, dragging: id === 'held', data: { title: id },
  }));
  const points = new Map([['same', point(1)], ['move', point(80)], ['held', point(5)]]);
  const moved = relocate(nodes, points);
  for (const index of [0, 2, 3]) assert.equal(moved[index], nodes[index]);
  assert.equal(moved[1].position.x, 80);
  assert.equal(nodes[1].position.x, 1);
  assert.equal(moved[1].data, nodes[1].data);
  assert.equal(moved[1].measured, nodes[1].measured);
  assert.equal(relocate(moved, points), moved);
});

const root = newNode('root', 'local', '起点');
const b = newBranch('b', root, 'm', '分支');
const c = newBranch('c', root, 'm', '更晚的分支');
const first = timeStage(advance(REST, { root, b }, 'scene'), REST, 0, timing.move);

test('刷新和晚到的新节点不会延长前一张卡片的退场，也不提前清掉新节点', () => {
  const leaving = timeStage(advance(first, { root }, 'scene'), first, 100, timing.move);
  const changed = timeStage(advance(leaving, { root: { ...root, title: '更新' }, c }, 'scene'), leaving, 180, timing.move);
  assert.equal(changed.next, 100 + timing.quick);
  const after = timeStage(changed, changed, changed.next, timing.move);
  assert.deepEqual(after.leaving, {});
  assert.equal(after.births.get('c'), 'grow');
  assert.equal(after.next, 180 + timing.move);
  assert.equal(timeStage(after, after, after.next, timing.move).next, Infinity);
});

test('回放快档下，退场途中立即撤销保留原位，淡完再出现才从父级长出', () => {
  const gone = timeStage(advance(first, { root }, 'scene'), first, 100, 45);
  assert.equal(gone.next, 145);
  const returned = timeStage(advance(gone, { root, b }, 'scene'), gone, 120, 45);
  assert.deepEqual(returned.leaving, {});
  assert.equal(returned.next, Infinity);
  assert.equal(returned.births.has('b'), false);
  const later = timeStage(advance(gone, { root, b }, 'scene'), gone, 146, 45);
  assert.equal(later.births.get('b'), 'grow');
  assert.equal(later.next, 191);
  assert.equal(timeStage(later, later, 150, 0).next, Infinity);
  assert.equal(timeStage(advance(later, { root, b }, 'other'), later, 150, 45).next, Infinity);
});

test('虚转实的轮廓在刷新后继续闭合，切回虚影立即结束', () => {
  const hint = { ...b, virtual: true };
  const before = timeStage(advance(REST, { root, b: hint }, 'scene'), REST, 0, timing.move);
  const solid = timeStage(advance(before, { root, b }, 'scene'), before, 10, timing.move);
  const fresh = timeStage(advance(solid, { root, b: { ...b, rounds: 1 } }, 'scene'), solid, 30, timing.move);
  assert.equal(fresh.solid.has('b'), true);
  assert.equal(fresh.next, 10 + timing.move);
  assert.equal(timeStage(advance(fresh, { root, b: hint }, 'scene'), fresh, 40, timing.move).next, Infinity);
});
