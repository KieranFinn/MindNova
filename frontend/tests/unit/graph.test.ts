import assert from 'node:assert/strict';
import test from 'node:test';
import { arrange, asideRoot, contains } from '../../src/features/graph/aside.ts';
import { prepareEdges } from '../../src/features/graph/edges.ts';
import { EMPTY_STAGE } from '../../src/features/graph/stage.ts';
import { NODE_SIZE, ancestorPath, placeNodes, subtreeIds, treeLayout, type Point } from '../../src/features/graph/layout.ts';
import { graphClass, reconcile } from '../../src/features/graph/reconcile.ts';
import { chooseViewport, focusViewport, hasUpwardCurve, isInView } from '../../src/features/graph/viewport.ts';
import type { ConversationNode, Source } from '../../src/shared/types/index.ts';

const from = (sourceId: string, kind: Source['kind'] = 'lift', through: string | null = null): Source[] => [{ sourceId, kind, through }];
const node = (id: string, parentId: string | null = null, order = 0): ConversationNode => ({
  id, parentId, regionId: 'r', sources: parentId ? from(parentId) : [], legacyUnanchored: false, title: id, depth: 0,
  createdAt: `2026-01-01T00:00:${String(order).padStart(2, '0')}Z`, lastActiveAt: null, rounds: 0,
  mergeId: null, lockedBy: null, placement: 'main',
});

const sample = [node('root'), node('b', 'root', 1), node('d', 'root', 2), node('c', 'b', 3), node('e', 'b', 4)];
const abstraction = (id: string, parent: string | null = null, order = 0): ConversationNode =>
  ({ ...node(id, parent, order), abstractionReason: '上层主题' });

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

test('连续向上延伸时以拖过的起点为准，上方有手动摆过的节点就继续往上让', () => {
  const nodes = [node('原起点', '上层'), node('分支', '原起点', 1), abstraction('上层', '新起点', 2), abstraction('新起点', null, 3)];
  const saved = [{ nodeId: '原起点', x: 700, y: -200 }, { nodeId: '分支', x: 700, y: -312 }];
  const result = placeNodes(nodes, saved);
  assert.deepEqual(result.get('原起点'), { x: 700, y: -200 });
  assert.deepEqual(result.get('分支'), { x: 700, y: -312 });
  assert.deepEqual(result.get('上层'), { x: 700, y: -424 });
  assert.deepEqual(result.get('新起点'), { x: 700, y: -536 });
  assertNoOverlap([...result.values()]);
});

test('向上延伸时只拖过个别分支，原树仍留在原地', () => {
  const saved = [{ nodeId: 'c', x: 240, y: 112 }];
  const before = placeNodes(sample, saved);
  const after = placeNodes([node('root', 'new'), ...sample.slice(1), abstraction('new', null, 5)], saved);
  before.forEach((point, id) => assert.deepEqual(after.get(id), point));
  const old = before.get('root')!;
  assert.deepEqual(after.get('new'), { x: old.x, y: old.y - 112 });
});

test('多起点抽象后，上层居中于所有原起点上方，手动坐标不变', () => {
  const peers = [node('甲'), node('乙', null, 1), node('丙', null, 2)];
  const saved = [{ nodeId: '乙', x: -420, y: -240 }, { nodeId: '丙', x: 700, y: 300 }];
  const before = placeNodes(peers, saved);
  const after = placeNodes([...peers.map((item) => ({ ...item, parentId: '上层', sources: from('上层') })), abstraction('上层')], saved);
  before.forEach((point, id) => assert.deepEqual(after.get(id), point));
  assert.deepEqual(after.get('上层'), { x: 140, y: -352 });
});

test('单起点抽象：候选排在原起点右侧，继续添加起点仍与上层同行', () => {
  for (const count of [1, 2]) {
    const candidates = ['a', 'b'].slice(0, count).map((id) => ({ ...node(id, 'top', 1), virtual: true }));
    const nodes = [abstraction('top'), ...candidates, node('z', 'top'), node('new', null, 2)];
    const points = placeNodes(nodes, [{ nodeId: 'z', x: 600, y: 350 }]);
    const last = points.get(candidates.at(-1)!.id)!;
    for (const item of candidates) {
      assert.equal(points.get(item.id)!.y, 350);
      assert.ok(points.get(item.id)!.x > 600);
    }
    assert.deepEqual(points.get('top'), { x: (600 + last.x) / 2, y: 238 });
    assert.equal(points.get('new')!.y, 238);
    assertNoOverlap([...points.values()]);
  }
});

test('同时生成的两个候选保持接口顺序，首次提问后不会交换位置', () => {
  const nodes = [
    abstraction('top'), node('origin', 'top'),
    { ...node('b', 'top', 1), virtual: true }, { ...node('a', 'top', 1), virtual: true },
  ];
  const before = placeNodes(nodes, []);
  assert.ok(before.get('b')!.x < before.get('a')!.x);
  const after = placeNodes(nodes.map((item) => item.id === 'a' ? { ...item, virtual: false } : item), []);
  assert.deepEqual(after, before);
});

test('从抽象主题继续向下分支，整齐排列时父节点仍居中', () => {
  const nodes = [abstraction('top'), node('origin', 'top'), { ...node('next', 'top', 1), sources: from('top', 'branch', 'answer') }];
  const points = placeNodes(nodes, []);
  assert.equal(points.get('top')!.x, (points.get('origin')!.x + points.get('next')!.x) / 2);
  assertNoOverlap([...points.values()]);
});

test('拖动普通分支、旧版节点或另有手动位置的原起点，都不会牵动父节点', () => {
  const root = abstraction('root', null, 1);
  const child = node('child', 'root');
  const saved = [{ nodeId: 'child', x: 600, y: 350 }];
  for (const item of [{ ...child, sources: from(child.parentId!, 'branch', 'answer') }, { ...child, sources: from(child.parentId!, 'branch') }]) {
    assert.deepEqual(placeNodes([root, item], saved).get('root'), { x: 0, y: 0 });
  }
  assert.deepEqual(placeNodes([node('root'), child], saved).get('root'), { x: 0, y: 0 });
  const moved = placeNodes([root, child], [...saved, { nodeId: 'root', x: 10, y: -30 }]);
  assert.deepEqual(moved.get('root'), { x: 10, y: -30 });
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

test('切换焦点重新排星图标签，只重画尺寸或避让位置发生变化的星点', () => {
  const dot = (id: string, side?: number) => flow(id, { data: {
    title: id, star: { radius: 8, hit: 36, shift: 0, width: 42, tier: 2, cool: false, side },
  } });
  const before = [dot('a'), dot('b', 12), dot('c', 16)];
  const next = reconcile(before, [dot('a'), dot('b', 12), dot('c', -16)]);
  assert.equal(next[0], before[0]);
  assert.equal(next[1], before[1]);
  assert.notEqual(next[2], before[2]);
  assert.deepEqual(next[2], dot('c', -16));
  assert.deepEqual(reconcile(next, [flow('a')]), [flow('a')]);
});

test('待探索节点与入边选中后仍有虚线，转为普通节点时保留路径高亮', () => {
  assert.equal(graphClass(false, true), 'virtual');
  assert.equal(graphClass(true, true), 'active-path virtual');
  const topic = (virtual: boolean) => flow('a', { className: graphClass(true, virtual), data: { virtual } });
  const [result] = reconcile([topic(true)], [topic(false)]);
  assert.equal(result.className, 'active-path');
  assert.deepEqual(result.data, { virtual: false });
});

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

test('同一节点重排后仍复用原对象，尾部追加、删除和字段变化不漏掉', () => {
  const [a, b, c] = ['a', 'b', 'c'].map(id => flow(id));
  const before = [a, b, c];
  const next = reconcile(before, ['b', 'd', 'a', 'c'].map(id => flow(id)));
  assert.equal(next[0], b);
  assert.equal(next[2], a);
  assert.equal(next[3], c);
  assert.deepEqual(reconcile(next, [a, c]), [a, c]);
  assert.deepEqual(reconcile([a], before), before);
  const old = flow('a', { data: { left: undefined } });
  assert.deepEqual(reconcile([old], [flow('a', { data: { right: undefined } })])[0].data, { right: undefined });
});

test('只切换两条路径间有变化的线，退场、虚线和手动挪动仍按当前布局画', () => {
  const nodes = { a: node('a'), b: node('b', 'a'), c: node('c', 'b'), d: { ...node('d', 'b'), virtual: true } };
  const stage = { ...EMPTY_STAGE, nodes, leaving: { e: node('e', 'b') } };
  const route = { kind: 'rail' } as const;
  const layout = { routes: new Map([['c', route]]), moved: new Set<string>() };
  const show = prepareEdges(stage, new Set(['d']), undefined, layout);
  const first = show(new Set(['a', 'b', 'c']), 'c');
  const other = show(new Set(['a', 'b', 'd']), 'd');
  const back = show(new Set(['a', 'b', 'c']), 'c');
  const to = (edges: typeof first, target: string) => edges.find(e => e.target === target)!;
  assert.equal(to(first, 'b'), to(other, 'b'));
  assert.notEqual(to(first, 'c'), to(other, 'c'));
  assert.equal(to(first, 'c').data, to(other, 'c').data);
  assert.equal(to(first, 'c').data?.route, route);
  assert.equal(to(other, 'd').className, 'active-path virtual across');
  assert.match(String(to(other, 'e').className), /leaving/);
  assert.ok(first.every((edge, i) => edge === back[i]));
  layout.moved.add('b');
  assert.equal(to(prepareEdges(stage, new Set(), undefined, layout)(new Set(), null), 'c').data, undefined);
});

test('关系网只亮直接相邻线，大图隐藏其余标签，复用时保留箭头朝向', () => {
  const links = Array.from({ length: 25 }, (_, i) => ({
    id: String(i), source: 'n' + i, target: 'n' + (i + 1), start: i === 0, end: true, label: '线' + i,
  }));
  const draw = prepareEdges(EMPTY_STAGE, new Set(), links);
  const a = draw(new Set(['n3', 'n4']), 'n1'), b = draw(new Set(), 'n2');
  assert.deepEqual(a.filter(e => e.label).map(e => e.label), ['线0', '线1']);
  assert.equal(a[1], b[1]);
  assert.equal(a[3], b[3]);
  assert.ok(a[0].markerStart && a[0].markerEnd);
  assert.equal(a[1].markerStart, undefined);
  assert.equal(prepareEdges(EMPTY_STAGE, new Set(), links.slice(0, 24))(new Set(), null)[3].label, '线3');
});

test('窄栏的三个同级节点都在画布内，切换选择不会裁掉两端', () => {
  const peers = [{ x: 0, y: 0 }, { x: 192, y: 0 }, { x: 384, y: 0 }];
  const points = [{ x: 192, y: -112 }, ...peers];
  for (const width of [270, 290, 320, 330, 355]) {
    const panel = { width, height: 560 };
    for (const focus of points) {
      const view = chooseViewport(points, focus, panel);
      assert.ok(view.zoom >= (width >= 320 ? 0.55 : 0.46));
      assert.ok(points.every((point) => isInView(point, view, panel)));
    }
  }
});

test('同一张小树随宽度逐步放大，回放和全屏靠近画面中心', () => {
  const points = [{ x: 0, y: -112 }, { x: -192, y: 0 }, { x: 0, y: 0 }, { x: 192, y: 0 }, { x: -192, y: 112 }];
  let scale = 0;
  for (const width of [330, 480, 680, 810, 1280, 2560]) {
    const size = { width, height: 820 };
    const view = chooseViewport(points, points[0], size);
    assert.ok(view.zoom >= scale && view.zoom <= 1.35);
    scale = view.zoom;
    assert.ok(points.every(point => isInView(point, view, size)));
    if (width > 800) {
      const center = view.y + NODE_SIZE.height * view.zoom / 2;
      assert.ok(center > .4 * size.height && center < .5 * size.height && view.zoom > 1.2);
    }
  }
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

const aside = (item: ConversationNode): ConversationNode => ({ ...item, placement: 'independent' });
const byId = (nodes: ConversationNode[]) => Object.fromEntries(nodes.map((item) => [item.id, item]));

test('手动反排和横跨独立区的曲线可能绕出端点外框，不能裁掉', () => {
  assert.equal(hasUpwardCurve(byId(sample), placeNodes(sample, [])), false);
  const moved = placeNodes(sample, [{ nodeId: 'c', x: -200, y: -500 }]);
  assert.equal(hasUpwardCurve(byId(sample), moved), true);
  const beside = sample.map(item => item.id === 'e' ? aside(item) : item);
  assert.equal(hasUpwardCurve(byId(beside), arrange(beside, []).places), true);
});

test('独立区：放到一边的连同它下面的，另排在右边的框里；主图和没有它们时一模一样', () => {
  const nodes = sample.map((item) => (item.id === 'b' ? aside(item) : item));
  const { places, area, inside } = arrange(nodes, []);
  assert.deepEqual([...inside].sort(), ['b', 'c', 'e'], '下面的跟着一起走');
  assert.equal(places.size, sample.length);
  assertNoOverlap([...places.values()]);
  const main = placeNodes(sample.filter((item) => !inside.has(item.id)), []);
  main.forEach((point, id) => assert.deepEqual(places.get(id), point));
  for (const [id, point] of places) assert.equal(contains(area!, point), inside.has(id), id);
  assert.ok(area!.x > Math.max(...[...main.values()].map((point) => point.x + NODE_SIZE.width)));
  assert.equal(asideRoot(byId(nodes), 'c'), 'b');
  assert.equal(asideRoot(byId(nodes), 'd'), null);
});

test('独立区：放得再多也往下排，不会拉成一长条；一个都没有时没有框', () => {
  assert.equal(arrange(sample, []).area, null);
  const many = Array.from({ length: 11 }, (_, index) => aside(node(`x${index}`, null, index)));
  const { places, area } = arrange([node('root'), ...many], []);
  assertNoOverlap([...places.values()]);
  assert.ok(area!.width < 4 * NODE_SIZE.width && area!.height > 3 * NODE_SIZE.height);
  // 全都放到一边也画得出来
  assert.equal(arrange(many, []).places.size, many.length);
});

test('独立区：以前拖过的位置只在主图里算数，放回来时还在原处', () => {
  const saved = [{ nodeId: 'b', x: 900, y: 900 }];
  const back = arrange(sample, saved).places.get('b');
  assert.deepEqual(back, { x: 900, y: 900 });
  const away = arrange(sample.map((item) => (item.id === 'b' ? aside(item) : item)), saved);
  assert.ok(contains(away.area!, away.places.get('b')!));
});

test('独立区：随机的树、随机放几个，都不重叠，都在该在的地方', () => {
  for (let seed = 1; seed <= 25; seed += 1) {
    const nodes = randomTree(4 + seed, seed).map((item, index) => ((index * seed) % 5 === 1 ? aside(item) : item));
    const { places, area, inside } = arrange(nodes, []);
    assertNoOverlap([...places.values()]);
    nodes.forEach((item) => assert.equal(Boolean(area && contains(area, places.get(item.id)!)), inside.has(item.id)));
  }
});

test('向上抽象时复用空位，三列内放下两层主题、一个同级和三个原方向', () => {
  const original = [node('梯度下降', '优化方法'), node('牛顿法', '优化方法', 1),
    { ...node('坐标下降', '优化方法', 1), virtual: true }];
  const root = abstraction('优化方法', null, 1);
  const extra = node('模型评估', null, 2);
  const together = [...original, root, extra];
  const lifted = [...original, abstraction(root.id, '机器学习', 1), node(extra.id, '机器学习', 2), abstraction('机器学习', null, 3)];
  const before = placeNodes([...original, root], []);
  const peers = placeNodes(together, []);
  const done = placeNodes(lifted, []);
  for (const [id, pos] of before) assert.deepEqual(peers.get(id), pos);
  for (const [id, pos] of peers) assert.deepEqual(done.get(id), pos);
  assert.equal(done.get('机器学习')!.x, (done.get(root.id)!.x + done.get(extra.id)!.x) / 2);
  for (const graph of [peers, done]) {
    const points = [...graph.values()];
    assertNoOverlap(points);
    for (const width of [270, 290, 320, 330, 355]) {
      const panel = { width, height: 420 };
      for (const active of points) {
        const view = chooseViewport(points, active, panel);
        assert.ok(points.every(point => isInView(point, view, panel)), '窄栏里早先的起点被挤掉了');
      }
    }
  }
  const saved = [{ nodeId: extra.id, x: 680, y: -304 }];
  const moved = placeNodes(lifted, saved);
  assert.deepEqual(moved.get(extra.id), { x: 680, y: -304 });
  assertNoOverlap([...moved.values()]);
});

test('复用空位的同级长出分支，给后代另留位置，保留其他节点和手动移动的坐标', () => {
  const tree = [abstraction('主题'), node('左', '主题', 1), node('中', '主题', 2), node('右', '主题', 3)];
  const extra = node('同级', null, 4);
  const old = placeNodes([...tree, extra], []);
  const grown = [...tree, extra, { ...node('新问题', '同级', 5), sources: from('同级', 'branch', '答复') }];
  const next = placeNodes(grown, []);
  assertNoOverlap([...next.values()]);
  for (const item of tree) assert.deepEqual(next.get(item.id), old.get(item.id));
  assert.ok(next.get('新问题')!.x > next.get('右')!.x);
  assert.equal(next.get('新问题')!.x, next.get('同级')!.x);
  const pinned = placeNodes(grown, [{ nodeId: extra.id, ...old.get(extra.id)! }]);
  assert.deepEqual(pinned.get(extra.id), old.get(extra.id));
  for (const item of tree) assert.deepEqual(pinned.get(item.id), old.get(item.id));
  assertNoOverlap([...pinned.values()]);
});
