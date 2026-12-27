import assert from 'node:assert/strict';
import test from 'node:test';
import { pull, resting, type Body } from '../../src/features/capsule/spring.ts';
import { originOf, plan, positionsAt } from '../../src/features/graph/glide.ts';
import { GAP, NODE_SIZE, clearSpot, type Topic } from '../../src/features/graph/layout.ts';
import { EMPTY_STAGE, advance, isBusy, settle } from '../../src/features/graph/stage.ts';
import { mergePresent, type Present } from '../../src/shared/usePresence.ts';

const topic = (id: string, parentId: string | null = null, more: Partial<Topic> = {}): Topic => ({
  id, parentId, title: id, createdAt: '2026-01-01T00:00:00Z', sources: [],
  virtual: false, abstractionReason: null, rounds: 0, knowledgeCount: 0, ...more,
});
const cast = (...nodes: Topic[]) => Object.fromEntries(nodes.map((node) => [node.id, node]));

test('打开区域时都已经在场，不逐个登场', () => {
  const opened = advance(EMPTY_STAGE, cast(topic('r'), topic('a', 'r')), '区域');
  assert.deepEqual([...opened.births.values()], ['still', 'still']);
});

test('新节点从它的来处出来：分支从父节点，抽象从孩子上方，没有来处的淡入，手里落下的不再出现一次', () => {
  const before = advance(EMPTY_STAGE, cast(topic('r')), '区域');
  assert.equal(advance(before, cast(topic('r'), topic('a', 'r')), '区域').births.get('a'), 'grow');
  const lifted = advance(before, cast(topic('r', 't'), topic('t'), topic('s', 't', { virtual: true })), '区域');
  assert.deepEqual([lifted.births.get('t'), lifted.births.get('s'), lifted.births.get('r')], ['rise', 'grow', 'still']);
  assert.equal(advance(before, cast(topic('r'), topic('p')), '区域').births.get('p'), 'appear');
  assert.equal(advance(before, cast(topic('r'), topic('c')), '区域', 'c').births.get('c'), 'still');
});

test('换了区域不算有人离场', () => {
  const first = advance(EMPTY_STAGE, cast(topic('r'), topic('a', 'r')), '甲');
  assert.equal(isBusy(advance(first, cast(topic('r', null, { rounds: 3 }), topic('a', 'r')), '甲')), false);
  assert.deepEqual(advance(first, cast(topic('x')), '乙').leaving, {});
});

test('镜头移走又移回来，既有节点不会重放登场动画', () => {
  const first = advance(EMPTY_STAGE, cast(topic('r')), '甲');
  const next = advance(first, cast(topic('r'), topic('a', 'r')), '甲');
  assert.ok(isBusy(next));
  const done = settle(next);
  assert.equal(isBusy(done), false);
  assert.equal(advance(done, next.nodes, '甲').births.get('a'), 'still');
});

test('删掉的先退场，由虚转实的记一下，放完就都清掉', () => {
  const before = advance(EMPTY_STAGE, cast(topic('r'), topic('a', 'r'), topic('v', 'r', { virtual: true })), '区域');
  const after = advance(before, cast(topic('r'), topic('v', 'r')), '区域');
  assert.deepEqual(Object.keys(after.leaving), ['a']);
  assert.deepEqual([...after.solid], ['v']);
  assert.ok(isBusy(after) && !isBusy(settle(after)));
  assert.deepEqual(advance(after, cast(topic('r'), topic('a', 'r'), topic('v', 'r')), '区域').leaving, {}, '又回来的不再算离场');
});

const at = (x: number, y: number) => ({ x, y });

test('分支从父节点下沿出发，走完正好停在自己的位置；中途改目标不会先跳回去', () => {
  assert.deepEqual(originOf(at(0, 112), 'grow', at(10, 0)), at(10, NODE_SIZE.height));
  assert.deepEqual(originOf(at(5, -112), 'rise', undefined), at(5, -112 + GAP.y));
  const target = new Map([['r', at(0, 0)], ['a', at(0, 112)]]);
  const options = { births: new Map([['a', 'grow' as const]]), parentOf: (id: string) => (id === 'a' ? 'r' : null) };
  const flights = plan(new Map(), new Map([['r', at(0, 0)]]), target, 1000, options);
  assert.deepEqual([...flights.keys()], ['a'], '没动的不排');
  const middle = positionsAt(flights, target, 1100, 500);
  assert.ok(middle.moving && middle.points.get('a')!.y > NODE_SIZE.height && middle.points.get('a')!.y < 112);
  const done = positionsAt(flights, target, 1500, 500);
  assert.deepEqual([done.moving, done.points.get('a')], [false, at(0, 112)]);
  const turned = plan(flights, middle.points, new Map([['r', at(0, 0)], ['a', at(200, 112)]]), 1100, options);
  assert.deepEqual(turned.get('a')!.from, middle.points.get('a'));
  assert.deepEqual(plan(flights, middle.points, target, 1100, options).get('a'), flights.get('a'), '目的地没变就不打断');
});

test('拖动跟得上手，不冲过头，掉帧也不会飞出去', () => {
  let body: Body = { at: at(0, 0), speed: at(0, 0) };
  let furthest = 0;
  for (let frame = 0; frame < 60; frame += 1) {
    body = pull(body, at(300, 100), 1 / 60);
    furthest = Math.max(furthest, body.at.x);
  }
  assert.ok(resting(body, at(300, 100)), JSON.stringify(body));
  assert.ok(furthest <= 300.5, `冲过头了：${furthest}`);
  const jump = pull({ at: at(0, 0), speed: at(0, 0) }, at(300, 0), 3);
  assert.ok(jump.at.x > 100 && jump.at.x < 330, `卡了三秒之后跑到了 ${jump.at.x}`);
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
