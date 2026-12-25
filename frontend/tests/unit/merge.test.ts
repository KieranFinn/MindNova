import assert from 'node:assert/strict';
import test from 'node:test';
import { newExtension, newMerged, newNode } from '../../src/app/drawn.ts';
import { NODE_SIZE, placeNodes, type Point } from '../../src/features/graph/layout.ts';
import { advance, EMPTY_STAGE, growsFrom } from '../../src/features/graph/stage.ts';
import { isMerging, whyNot } from '../../src/features/merge/eligible.ts';
import { nodeUnder, zoneAt, zonesFor, type Box } from '../../src/features/merge/meeting.ts';
import { buildFrames } from '../../src/features/replay/frames.ts';
import { ready, settled, track } from '../../src/shared/pending.ts';
import type { ConversationNode, TimelineStep } from '../../src/shared/types/index.ts';

const canvas = { width: 400, height: 600 };
const target: Box = { x: 150, y: 200, width: 104, height: 40 };
const middle = (box: Box): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

test('两个落区在对方正下方，下面放不下就到上面，左右不出画布', () => {
  const { above, zones } = zonesFor(target, canvas);
  assert.equal(above, false);
  assert.ok(zones.merge.y > target.y + target.height && zones.merge.x + zones.merge.width < zones.extend.x);
  assert.equal((zones.merge.x + zones.extend.x + zones.extend.width) / 2, middle(target).x);
  const low = zonesFor({ ...target, y: 550 }, canvas);
  assert.ok(low.above && low.zones.merge.y + low.zones.merge.height < 550);
  assert.ok(zonesFor({ ...target, x: -60 }, canvas).zones.merge.x >= 0);
  const right = zonesFor({ ...target, x: 380 }, canvas).zones.extend;
  assert.ok(right.x + right.width <= canvas.width);
});

test('从节点移到落区的路上不会断，离开了才收起', () => {
  const { zones } = zonesFor(target, canvas);
  assert.equal(zoneAt(middle(target), target, canvas), null);
  for (const action of ['merge', 'extend'] as const) {
    const [from, to] = [middle(target), middle(zones[action])];
    for (let step = 0; step <= 20; step += 1) {
      const point = { x: from.x + ((to.x - from.x) * step) / 20, y: from.y + ((to.y - from.y) * step) / 20 };
      assert.notEqual(zoneAt(point, target, canvas), false, `${action} 走到 ${step} 时断了`);
    }
    assert.equal(zoneAt(to, target, canvas), action);
  }
  assert.equal(zoneAt({ x: 20, y: 40 }, target, canvas), false);
  assert.equal(nodeUnder(middle(target), [['a', target], ['b', target]], 'a'), 'b');
  assert.equal(nodeUnder({ x: 0, y: 0 }, [['b', target]], 'a'), null);
});

const talked = (id: string, more: Partial<ConversationNode> = {}) => newNode(id, 'r', id, { rounds: 1, ...more });

test('不能融合时说得出原因', () => {
  const nodes = Object.fromEntries([
    talked('好'), talked('空', { rounds: 0 }), talked('虚', { virtual: true }), talked('占', { lockedBy: 'm' }), talked('果', { mergeId: 'm' }),
    talked('旧果', { mergeId: 'old' }),
  ].map((node) => [node.id, node]));
  const busy = new Set(['忙']);
  assert.equal(whyNot(nodes['好'], nodes, busy), '');
  assert.match(whyNot(nodes['空'], nodes, busy), /还没聊过/);
  assert.match(whyNot(nodes['虚'], nodes, busy), /还没确认/);
  assert.match(whyNot(nodes['占'], nodes, busy), /已经在一次融合里/);
  assert.match(whyNot(nodes['果'], nodes, busy), /已经在一次融合里/);
  assert.match(whyNot(talked('忙'), nodes, busy), /正在回答/);
  assert.equal(isMerging(nodes['旧果'], nodes), false); // 消解过的，又能融合了
});

const merged = (id: string, sources: ConversationNode[], at: string) => ({ ...newMerged(id, sources), createdAt: at });
const at = (order: number) => `2026-01-01T00:00:${String(order).padStart(2, '0')}Z`;
const child = (id: string, parentId: string | null, order: number) => ({
  ...talked(id), parentId, createdAt: at(order), sources: parentId ? [{ sourceId: parentId, kind: 'branch' as const, through: 'x' }] : [],
});

test('融合长出来的在两个来源下面，不挤进起点那一排，也不压住别的', () => {
  const [root, a, b, under] = [child('root', null, 0), child('a', 'root', 1), child('b', 'root', 2), child('under', 'a', 3)];
  const before = placeNodes([root, a, b, under], []);
  const c = merged('c', [a, b], at(4));
  const nodes = [root, a, b, under, c, child('c1', 'c', 5), child('c2', 'c', 6)];
  const placed = placeNodes(nodes, []);
  for (const [id, point] of before) assert.deepEqual(placed.get(id), point, `${id} 不该动`);
  const spot = placed.get('c')!;
  assert.ok(spot.y > placed.get('a')!.y && spot.y > placed.get('b')!.y);
  assert.ok(placed.get('c1')!.y > spot.y);
  const points = [...placed.values()];
  points.forEach((one, index) => points.slice(index + 1).forEach((other) => {
    assert.ok(Math.abs(one.x - other.x) >= NODE_SIZE.width || Math.abs(one.y - other.y) >= NODE_SIZE.height);
  }));
  // 手摆过的照手摆的；来源删光了，就是普通的起点
  assert.deepEqual(placeNodes(nodes, [{ nodeId: 'c', x: 7, y: 8 }]).get('c'), { x: 7, y: 8 });
  assert.equal(placeNodes([root, c], []).get('c')!.y, placed.get('root')!.y);
});

test('一层层融合下去，每一个都在自己的来源下面', () => {
  const nodes: ConversationNode[] = [0, 1, 2, 3].map((index) => child(`n${index}`, null, index));
  for (let index = 4; index < 12; index += 1) nodes.push(merged(`n${index}`, [nodes[index - 4], nodes[index - 1]], at(index)));
  const placed = placeNodes(nodes, []);
  for (const node of nodes.slice(4)) {
    for (const source of node.sources) assert.ok(placed.get(node.id)!.y > placed.get(source.sourceId)!.y);
  }
});

test('新节点从被放上去的那个下面长出来', () => {
  const [a, b] = [talked('a'), talked('b')];
  const c = newMerged('c', [a, b]);
  assert.equal(growsFrom(c, { a, b }), 'b');
  assert.equal(growsFrom(c, { a }), 'a');
  assert.equal(growsFrom(a, { a, b }), null);
  const stage = advance(advance(EMPTY_STAGE, { a, b }, 'r'), { a, b, c }, 'r');
  assert.equal(stage.births.get('c'), 'grow');
  assert.deepEqual(newExtension('d', b, 'm1', 'd', 'a').sources, [
    { sourceId: 'b', kind: 'branch', through: 'm1' }, { sourceId: 'a', kind: 'related', through: null },
  ]);
});

test('回放：融合长出新节点并占住来源，消解放开，延伸多一条线', () => {
  const step = (kind: string, nodeId: string, data: object, order: number) =>
    ({ seq: order, kind, nodeId, data, at: at(order), inferred: false, texts: [] }) as unknown as TimelineStep;
  const frames = buildFrames([
    step('start', 'a', { title: 'A', name: '区域' }, 0), step('root', 'b', { title: 'B' }, 1),
    step('merge', 'c', { title: 'C', merge: 'm', sources: ['a', 'b'] }, 2),
    step('dissolve', 'c', { merge: 'm', sources: ['a', 'b'] }, 3),
    step('extend', 'd', { title: 'D', parent: 'b', fork: 'x', reference: 'a' }, 4),
  ]);
  assert.deepEqual(frames.map((frame) => frame.headline).slice(2), [
    '把「A」和「B」融合成「C」', '消解「C」的融合，「A」和「B」又能继续聊', '参考「A」，从「B」延伸出「D」',
  ]);
  assert.deepEqual(['a', 'b', 'c'].map((id) => frames[2].nodes[id].lockedBy), ['m', 'm', null]);
  assert.deepEqual(frames[2].nodes.c.sources.map((source) => source.sourceId), ['a', 'b']);
  assert.deepEqual(['a', 'b'].map((id) => frames[3].nodes[id].lockedBy), [null, null]);
  assert.equal(frames[4].nodes.d.sources.length, 2);
});

test('等模型写摘要的时候，别的读取不用等，提到新节点的才等', async () => {
  let finish = () => undefined as void;
  void track(new Promise<void>((done) => { finish = done; }), [], ['new'], true);
  await settled(); // 不会卡住
  assert.equal(ready('/nodes/other'), undefined);
  const waiting = ready('/nodes/new/messages');
  assert.ok(waiting);
  finish();
  await waiting;
});
