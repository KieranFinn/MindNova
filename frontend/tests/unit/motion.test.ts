import assert from 'node:assert/strict';
import test from 'node:test';
import { pull, resting, tilt, type Body } from '../../src/features/capsule/spring.ts';
import { originOf, plan, positionsAt } from '../../src/features/graph/glide.ts';
import { GAP, NODE_SIZE, clearSpot, type Topic } from '../../src/features/graph/layout.ts';
import { EMPTY_STAGE, UNFOLD_DELAY, advance, isBusy, settle } from '../../src/features/graph/stage.ts';
import { BURST_SECONDS, motes, orbit } from '../../src/shared/nova.ts';
import { mergePresent, type Present } from '../../src/shared/usePresence.ts';

const topic = (id: string, parentId: string | null = null, more: Partial<Topic> = {}): Topic => ({
  id, parentId, title: id, createdAt: '2026-01-01T00:00:00Z', forkMessageId: null, legacyUnanchored: false,
  virtual: false, abstractionReason: null, rounds: 0, knowledgeCount: 0, ...more,
});
const cast = (...nodes: Topic[]) => Object.fromEntries(nodes.map((node) => [node.id, node]));
const entrance = (stage: ReturnType<typeof advance>, id: string) => stage.births.get(id)?.entrance;

test('打开区域一层层浮现，新建的区域等画布展开再绽开', () => {
  const nodes = cast(topic('r'), topic('a', 'r'), topic('b', 'a'));
  const opened = advance(EMPTY_STAGE, nodes, '区域');
  assert.deepEqual([...opened.births.values()].map((birth) => birth.entrance), ['cascade', 'cascade', 'cascade']);
  const delays = [...opened.births.values()].map((birth) => birth.delay);
  assert.ok(delays[0] === 0 && delays[0] < delays[1] && delays[1] < delays[2]);
  assert.deepEqual(advance(EMPTY_STAGE, cast(topic('r')), '区域', { unfolding: true }).births.get('r'), { entrance: 'bloom', delay: UNFOLD_DELAY });
});

test('新节点从它的来处登场：分支从父节点，抽象从孩子上方，起点自己绽开，胶囊落下', () => {
  const before = advance(EMPTY_STAGE, cast(topic('r')), '区域');
  const branched = advance(before, cast(topic('r'), topic('a', 'r')), '区域');
  assert.equal(entrance(branched, 'a'), 'sprout');
  assert.deepEqual([...branched.reaching], ['r']);
  const lifted = advance(before, cast(topic('r', 't'), topic('t'), topic('s', 't', { virtual: true })), '区域');
  assert.equal(entrance(lifted, 't'), 'rise');
  assert.equal(entrance(lifted, 's'), 'sprout');
  assert.ok(lifted.births.get('s')!.delay > 0, '建议的方向等上层站稳了再出来');
  assert.equal(entrance(advance(before, cast(topic('r'), topic('p')), '区域'), 'p'), 'bloom');
  assert.equal(entrance(advance(before, cast(topic('r'), topic('c')), '区域', { landed: 'c' }), 'c'), 'land');
});

test('已经在场的不会再登场一遍，换了区域不算有人离场', () => {
  const first = advance(EMPTY_STAGE, cast(topic('r'), topic('a', 'r')), '甲');
  const refreshed = advance(first, cast(topic('r', null, { rounds: 3 }), topic('a', 'r')), '甲');
  assert.deepEqual([...refreshed.births], [...first.births]);
  assert.equal(isBusy(refreshed), false);
  assert.deepEqual(advance(first, cast(topic('x')), '乙').leaving, {});
});

test('删掉的先退场，由虚转实的亮一下，放完就都清掉', () => {
  const before = advance(EMPTY_STAGE, cast(topic('r'), topic('a', 'r'), topic('v', 'r', { virtual: true })), '区域');
  const after = advance(before, cast(topic('r'), topic('v', 'r')), '区域');
  assert.deepEqual(Object.keys(after.leaving), ['a']);
  assert.deepEqual([...after.solid], ['v']);
  assert.ok(isBusy(after) && !isBusy(settle(after)));
  assert.deepEqual(advance(after, cast(topic('r'), topic('a', 'r'), topic('v', 'r')), '区域').leaving, {}, '又回来的不再算离场');
});

const at = (x: number, y: number) => ({ x, y });
const births = (id: string, kind: 'sprout' | 'rise' | 'bloom', delay = 0) => new Map([[id, { entrance: kind, delay }]]);

test('分支从父节点下沿出发，走完正好停在自己的位置；中途改目标不会先跳回去', () => {
  assert.deepEqual(originOf(at(0, 112), { entrance: 'sprout', delay: 0 }, at(10, 0)), at(10, NODE_SIZE.height));
  assert.deepEqual(originOf(at(5, -112), { entrance: 'rise', delay: 0 }, undefined), at(5, -112 + GAP.y));
  const target = new Map([['r', at(0, 0)], ['a', at(0, 112)]]);
  const options = { births: births('a', 'sprout', 100), parentOf: (id: string) => (id === 'a' ? 'r' : null) };
  const flights = plan(new Map(), new Map([['r', at(0, 0)]]), target, 1000, options);
  assert.deepEqual([...flights.keys()], ['a'], '没动的不排');
  assert.deepEqual(positionsAt(flights, target, 1050, 500).points.get('a'), at(0, NODE_SIZE.height), '还没轮到它就等在起点');
  const middle = positionsAt(flights, target, 1350, 500);
  assert.ok(middle.moving && middle.points.get('a')!.y > NODE_SIZE.height && middle.points.get('a')!.y < 112);
  const done = positionsAt(flights, target, 1600, 500);
  assert.deepEqual([done.moving, done.points.get('a')], [false, at(0, 112)]);
  const turned = plan(flights, middle.points, new Map([['r', at(0, 0)], ['a', at(200, 112)]]), 1350, options);
  assert.deepEqual(turned.get('a')!.from, middle.points.get('a'));
  assert.deepEqual(plan(flights, middle.points, target, 1350, options).get('a'), flights.get('a'), '目的地没变就不打断');
});

test('弹簧跟得上手，会停稳，掉帧也不会飞出去', () => {
  let body: Body = { at: at(0, 0), speed: at(0, 0) };
  let furthest = 0;
  for (let frame = 0; frame < 60; frame += 1) {
    body = pull(body, at(300, 100), 1 / 60);
    furthest = Math.max(furthest, body.at.x);
  }
  assert.ok(resting(body, at(300, 100)), JSON.stringify(body));
  assert.ok(furthest < 320, `晃过头了：${furthest}`);
  const jump = pull({ at: at(0, 0), speed: at(0, 0) }, at(300, 0), 3);
  assert.ok(jump.at.x > 100 && jump.at.x < 330, `卡了三秒之后跑到了 ${jump.at.x}`);
  assert.ok(Math.abs(tilt({ at: at(0, 0), speed: at(99999, 0) })) <= 9);
});

test('胶囊落在离手最近的空位，不压着别的节点', () => {
  assert.deepEqual(clearSpot(at(500, 500), [at(0, 0)]), at(500, 500));
  const taken = [at(0, 0), at(194, 0), at(0, 112)];
  const spot = clearSpot(at(4, 6), taken);
  for (const other of taken) {
    assert.ok(Math.abs(spot.x - other.x) >= NODE_SIZE.width || Math.abs(spot.y - other.y) >= NODE_SIZE.height, JSON.stringify(spot));
  }
  assert.ok(Math.hypot(spot.x - 4, spot.y - 6) < 260);
});

test('离场的留在原来的位置，新来的才登场', () => {
  const list = (...ids: string[]): Present<string>[] => ids.map((item) => ({ item, leaving: false, entering: false }));
  const say = (entries: Present<string>[]) => entries.map((entry) => `${entry.item}${entry.leaving ? '-' : ''}${entry.entering ? '+' : ''}`);
  const same = (item: string) => item;
  assert.deepEqual(say(mergePresent(list('a', 'b', 'c'), ['a', 'c'], same)), ['a', 'b-', 'c']);
  assert.deepEqual(say(mergePresent(list('a', 'b'), ['n', 'a', 'b'], same)), ['n+', 'a', 'b']);
  assert.deepEqual(say(mergePresent(list('a', 'b'), ['b'], same)), ['a-', 'b']);
  assert.deepEqual(say(mergePresent([], ['a', 'b'], same)), ['a', 'b'], '一打开就有的不用挨个登场');
});

test('Nova：凝聚时只往里落，绽开时只往外走，到点收完', () => {
  for (const mote of motes(80)) {
    const early = orbit({ ...mote, phase: 0 }, 0.1, { mode: 'gather', energy: 0.5 }, 10, 200);
    const later = orbit({ ...mote, phase: 0 }, 0.9, { mode: 'gather', energy: 0.5 }, 10, 200);
    assert.ok(later.radius <= early.radius && later.radius >= 10);
    const out = [0, 0.4, 0.8].map((since) => orbit(mote, 0, { mode: 'burst', since }, 10, 200).radius);
    assert.ok(out[0] < out[1] && out[1] < out[2]);
    assert.equal(orbit(mote, 0, { mode: 'burst', since: BURST_SECONDS }, 10, 200).alpha, 0);
  }
});
