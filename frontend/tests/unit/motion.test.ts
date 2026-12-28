import assert from 'node:assert/strict';
import test from 'node:test';
import { perFrame, timing } from '../../src/shared/motion.ts';
import { originOf, plan, positionsAt } from '../../src/features/graph/glide.ts';
import { GAP, NODE_SIZE, clearSpot, type Topic } from '../../src/features/graph/layout.ts';
import { EMPTY_STAGE, advance } from '../../src/features/graph/stage.ts';
import { REST, timeStage } from '../../src/features/graph/stageClock.ts';
import { mergePresent, rowMotion, type Present } from '../../src/shared/usePresence.ts';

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
  const updated = advance(first, cast(topic('r', null, { rounds: 3 }), topic('a', 'r')), '甲');
  assert.equal(timeStage(updated, REST, 0, timing.move).next, Infinity);
  assert.deepEqual(advance(first, cast(topic('x')), '乙').leaving, {});
});

test('镜头移走又移回来，既有节点不会重放登场动画', () => {
  const first = advance(EMPTY_STAGE, cast(topic('r')), '甲');
  const next = advance(first, cast(topic('r'), topic('a', 'r')), '甲');
  const playing = timeStage(next, REST, 0, timing.move);
  assert.equal(playing.next, timing.move);
  const done = timeStage(playing, playing, playing.next, timing.move);
  assert.equal(done.next, Infinity);
  assert.equal(done.births.size, 0);
  assert.equal(advance(done, next.nodes, '甲').births.get('a'), 'still');
});

test('删掉的先退场，由虚转实的记一下，放完就都清掉', () => {
  const before = advance(EMPTY_STAGE, cast(topic('r'), topic('a', 'r'), topic('v', 'r', { virtual: true })), '区域');
  const after = advance(before, cast(topic('r'), topic('v', 'r')), '区域');
  assert.deepEqual(Object.keys(after.leaving), ['a']);
  assert.deepEqual([...after.solid], ['v']);
  const playing = timeStage(after, REST, 0, timing.move);
  const closed = timeStage(playing, playing, timing.quick, timing.move);
  assert.deepEqual(closed.leaving, {});
  assert.ok(closed.solid.has('v'));
  const done = timeStage(closed, closed, timing.move, timing.move);
  assert.equal(done.solid.size, 0);
  assert.equal(done.next, Infinity);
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

test('连续拖动只预览最后一个落点，取消后不回放旧帧', () => {
  const raf = globalThis.requestAnimationFrame, cancel = globalThis.cancelAnimationFrame;
  const pending = new Map<number, FrameRequestCallback>();
  let issued = 0;
  globalThis.requestAnimationFrame = fn => { pending.set(++issued, fn); return issued; };
  globalThis.cancelAnimationFrame = id => { pending.delete(id); };
  try {
    const seen: number[] = [];
    const preview = perFrame((x: number) => seen.push(x));
    for (let x = 0; x <= 300; x++) preview(x);
    assert.equal(issued, 1);
    const first = pending.get(1)!;
    pending.delete(1);
    first(3000);
    assert.deepEqual(seen, [300]);
    preview(350);
    preview.cancel();
    assert.equal(pending.size, 0);
    preview(12);
    preview.flush();
    assert.deepEqual(seen, [300, 12]);
  } finally {
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancel;
  }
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
  const list = (...ids: string[]): Present<string>[] => ids.map((item) => ({ item, leaving: false }));
  const say = (entries: Present<string>[]) => entries.map((entry) => `${entry.item}${entry.leaving ? '-' : ''}${entry.enterBy ? '+' : ''}`);
  const same = (item: string) => item;
  assert.deepEqual(say(mergePresent(list('a', 'b', 'c'), ['a', 'c'], same)), ['a', 'b-', 'c']);
  assert.deepEqual(say(mergePresent(list('a', 'b'), ['n', 'a', 'b'], same)), ['n+', 'a', 'b']);
  assert.deepEqual(say(mergePresent(list('a', 'b'), ['b'], same)), ['a-', 'b']);
  assert.deepEqual(say(mergePresent([], ['a', 'b'], same)), ['a', 'b'], '一打开就有的不用挨个登场');
  const first = mergePresent(list('a', 'b', 'c'), ['b', 'c'], same, 140);
  const second = mergePresent(first, ['c'], same, 225);
  assert.deepEqual(second.map(item => item.until), [140, 225, undefined], '连续移除按各自的剩余时间收尾');
  const back = mergePresent(second, ['a', 'c'], same, 300);
  assert.deepEqual(back.map(item => item.until), [undefined, 225, undefined], '中途撤销不受旧定时器影响');
  assert.equal(rowMotion(false, performance.now() - 5), '', '旧行滚回视图不重复登场');
  assert.equal(rowMotion(true, performance.now() + 500), 'leaving');
  assert.equal(rowMotion(false, performance.now() + 500), 'entering');
  const ids = Array.from({length: 1000}, (_, i) => String(i));
  const replaced = mergePresent(list(...ids), ids.map(id => 'new-' + id), same, 200);
  assert.equal(replaced.length, ids.length);
  assert.ok(replaced.every(row => !row.leaving && !row.enterBy), '等量整体换批也不逐行做动画');
});
