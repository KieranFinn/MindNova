import assert from 'node:assert/strict';
import test from 'node:test';
import { PendingPlaces } from '../../src/app/pendingPlaces.ts';
import { lifted, newBranch, newExtension, newNode, newRegion, undoLift } from '../../src/app/drawn.ts';
import { arrange, asideRoot } from '../../src/features/graph/aside.ts';
import { plan, positionsAt } from '../../src/features/graph/glide.ts';
import { ancestorPath, family, GAP, NODE_SIZE, placeNodes, treeLayout, type Topic } from '../../src/features/graph/layout.ts';
import { prepareOverview } from '../../src/features/graph/mapOverview.ts';
import { advance, EMPTY_STAGE } from '../../src/features/graph/stage.ts';
import { REST, timeStage } from '../../src/features/graph/stageClock.ts';
import { cardAt, screenBox } from '../../src/features/merge/meeting.ts';
import { evidenceSource } from '../../src/features/relations/spans.ts';
import {
  canDetach, canShift, entryAfter, groupBySpace, latestMove, movedNodes, pose, reverse, whyParent, type MoveRecord,
} from '../../src/features/space/model.ts';
import { project } from '../../src/features/views/projection.ts';
import { LEAF_ONLY } from '../../src/shared/structureGuard.ts';
import type { Message, SavedView, SpaceMove } from '../../src/shared/types/index.ts';

const first = newNode('a', 'local', '起点');
const branch = newBranch('b', first, 'answer', '原有分支');
const region = newRegion('local', first.id, '本地');
const peer = newNode('c', region.id, '新思路');
const nodes = { a: first, b: branch, c: peer };
const saved = [{ nodeId: first.id, x: 320, y: 88 }, { nodeId: peer.id, x: -75, y: 88 }];
const attach: SpaceMove = {
  regionId: region.id, nodeId: first.id, adoption: null, expectedEntry: first.id,
  before: pose(first, saved), after: { placement: 'main', parent: peer.id, point: { x: -75, y: 200 } },
};

test('已有后代不能改挂。旧结构回滚仍只删归属线，保留原始回答与延伸来源', () => {
  const after = movedNodes(nodes, attach);
  const extension = newExtension('x', branch, 'reply', '延伸', peer.id);
  assert.equal(whyParent(nodes, 'a', 'c'), LEAF_ONLY);
  assert.equal(whyParent(nodes, 'c', 'a'), '');
  assert.equal(canDetach(after.a), true);
  assert.deepEqual(after.a.sources, [{ sourceId: 'c', kind: 'lift', through: null }]);
  assert.deepEqual(after.b.sources, branch.sources);
  assert.equal(after.b.depth, 2);
  assert.equal(whyParent(after, 'c', 'b'), LEAF_ONLY);
  assert.equal(canDetach(extension), false);
  assert.equal(whyParent({ ...nodes, x: extension }, 'x', 'c'), '保留原分支和来源回答');
  assert.deepEqual(movedNodes(after, reverse(attach, 'c')), nodes);
});

test('撤销更换区域起点时同时核对旧作用域、手动坐标与收纳批次', () => {
  const nodes = { a: first, c: peer };
  assert.ok(canShift(nodes, saved, region, attach));
  assert.ok(!canShift(nodes, [], region, attach));
  assert.ok(!canShift(nodes, saved, { ...region, id: 'other' }, attach));
  assert.ok(!canShift({ ...nodes, a: { ...first, adoptionVersion: 2 } }, saved, region, attach));
  assert.ok(!canShift({ ...nodes, c: { ...peer, regionId: 'other' } }, saved, region, attach));
  const entry = entryAfter(nodes, region, attach);
  const current = { ...region, rootNodeId: entry };
  const after = movedNodes(nodes, attach);
  const layout = [{ nodeId: 'a', ...attach.after.point! }];
  const undo = reverse(attach, entry);
  assert.equal(entry, peer.id);
  assert.equal(canShift(after, layout, current, undo), true);
  assert.equal(canShift({ ...after, b: branch }, layout, current, undo), false);
  assert.equal(canShift(after, layout, region, undo), false);
  assert.equal(entryAfter(after, current, undo), first.id);
  assert.deepEqual(undo.after.point, { x: 320, y: 88 });
});

test('虚节点、暂存分支与普通分支同样阻止结构写入，仍可调整父项画布位置', () => {
  const adjust = { ...attach, after: { ...attach.after, parent: null } };
  for (const child of [branch, { ...branch, placement: 'independent' as const }, { ...branch, virtual: true }]) {
    const items = { ...nodes, b: child };
    assert.equal(canShift(items, saved, region, attach), false);
    assert.equal(canShift(items, saved, region, adjust), true);
    assert.equal(canShift(items, saved, region, { ...adjust, after: { ...adjust.after, placement: 'independent' } }), false);
  }
});

test('跨区收纳的短时撤销只属于出发和目标区域，切走后不会覆盖第三个区域的操作', () => {
  const adopted: MoveRecord = {
    kind: 'adopt', node: { ...peer, regionId: 'elsewhere', adoptionVersion: 4 }, origin: region.id, label: '',
  };
  const other: MoveRecord = { kind: 'move', label: '', entry: 'a', change: { ...attach, regionId: 'third' } };
  const history = [other, adopted];
  assert.equal(latestMove(history, adopted, region.id), adopted);
  assert.equal(latestMove(history, adopted, 'third'), other);
  assert.equal(latestMove(history, null, region.id), undefined);
  assert.equal(latestMove(history, adopted, 'elsewhere'), adopted);
  assert.equal(latestMove(history, adopted), undefined);
});

test('左右自由区共用最外层归属，整支展开后保留原先暂存的小分支', () => {
  const child = newBranch('x', branch, 'reply', '后续');
  const parked = groupBySpace({ ...nodes, a: { ...first, placement: 'independent' }, b: { ...branch, placement: 'independent' }, x: child });
  assert.deepEqual(parked.heads.map(n => n.id), ['a']);
  assert.equal(parked.sizes.get('a'), 3);
  assert.equal(parked.owners.get('x'), 'a');
  assert.deepEqual(parked.onMap, { c: peer });
  const restored = groupBySpace({ ...nodes, b: { ...branch, placement: 'independent' }, x: child });
  assert.equal(restored.owners.get('x'), 'b');
  assert.deepEqual(Object.keys(restored.onMap), ['a', 'c']);
  assert.deepEqual(placeNodes(Object.values(restored.onMap), saved).get('a'), { x: 320, y: 88 });
});

test('回放按清单的最外层自由区归属排版，乱序、同毫秒与隐藏父项不改变原来的分支', () => {
  const root = { ...first, placement: 'independent' as const };
  const child = { ...branch, placement: 'independent' as const };
  const older = newBranch('x', child, 'reply', '其一');
  const younger = { ...older, id: 'y', title: '其二' };
  const mixed = { y: younger, b: child, c: peer, x: older, a: root };
  const { owners } = groupBySpace(mixed);
  assert.equal(asideRoot(mixed, older.id), root.id);
  const layout = arrange(Object.values(mixed), saved);
  assert.deepEqual(layout.inside, new Set(owners.keys()));
  assert.equal(layout.places.size, 5);
  assert.ok(layout.places.get('y')!.x < layout.places.get('x')!.x);
  const next = { ...mixed, a: first };
  const { children, rootCount, roots } = family(Object.values(next), groupBySpace(next).owners);
  assert.equal(rootCount, 2);
  assert.deepEqual(new Set(roots.map(n => n.id)), new Set(['a', 'b', 'c']));
  assert.deepEqual(children.get('b'), [younger, older]);
  assert.deepEqual(arrange(Object.values(next), saved).places.get('a'), { x: 320, y: 88 });
});

test('五千五百层向上归纳，手动摆放、路径和回放都能定位到两端', () => {
  const count = 5500;
  const chain: Topic[] = Array.from({ length: count }, (_, i) => {
    const parentId = i ? 'n' + (i - 1) : null;
    return { ...first, id: 'n' + i, parentId, abstractionReason: '归纳',
      sources: parentId ? [{ sourceId: parentId, kind: 'lift', through: null }] : [] };
  });
  const lookup = Object.fromEntries(chain.map(n => [n.id, n]));
  const depth = (count - 1) * (NODE_SIZE.height + GAP.y);
  const end = 'n' + (count - 1);
  const path = ancestorPath(lookup, end);
  assert.equal(path.length, count);
  assert.equal(path[0].id, 'n0');
  assert.equal(path.at(-1)?.id, end);
  assert.deepEqual(treeLayout(chain)[0], { nodeId: end, x: 0, y: depth });
  const pins = [{ nodeId: end, x: -28, y: 14 }];
  assert.deepEqual(placeNodes(chain, pins).get('n0'), { x: -28, y: 14 - depth });
  assert.equal(prepareOverview(lookup, pins)({ width: 1200, height: 760 }, true)?.places.size, count);
  const away = arrange([{ ...chain[0], placement: 'independent' }, ...chain.slice(1)], pins);
  assert.equal(away.inside.size, count);
  assert.equal(away.places.get(end)!.y - away.places.get('n0')!.y, depth);
});

test('坐标分格只缩小检查范围，负数、小数和正好八点留白保持相同判定', () => {
  const dx = NODE_SIZE.width + 8, dy = NODE_SIZE.height + 8;
  const at = (x: number, y: number) => placeNodes([first, peer], [{ nodeId: peer.id, x, y }]).get(first.id)!;
  assert.deepEqual(at(-dx, -dy + .1), { x: 0, y: 0 });
  assert.deepEqual(at(dx - .1, -dy), { x: 0, y: 0 });
  assert.deepEqual(at(-dx + .1, -dy + .1), { x: (NODE_SIZE.width + GAP.x) / 2, y: 0 });
  assert.deepEqual(at(dx - .1, dy - .1), { x: 2 * (NODE_SIZE.width + GAP.x), y: 0 });
});

test('看全部时只重投本次手动位置，撤销与重新整理不沿用上一次落点', () => {
  const size = { width: 910, height: 720 };
  const pins = [{ nodeId: 'b', x: 12, y: 160 }];
  const project = prepareOverview(nodes);
  const natural = project(size, true)!;
  const moved = project(size, true, pins)!;
  assert.equal(moved.home, natural.home);
  assert.notDeepEqual(moved.places.get('b'), natural.places.get('b'));
  assert.deepEqual(moved, prepareOverview(nodes, pins)(size, true));
  assert.equal(project(size, true, pins), moved);
  assert.deepEqual(project(size, true), natural);
  assert.equal(project(size, true, pins)?.home, moved.home);
  assert.deepEqual(project(size, false, []), prepareOverview(nodes)(size, false));
});

test('多个起点向上归纳后仍能回退，保留中途改名和原回答权限', () => {
  const preview = { draftId: 'd', nodeIds: ['root'], reason: '共性', parent: '共同主题', siblings: [] };
  const next = lifted(nodes, region.id, preview);
  assert.deepEqual(next.b.sources, branch.sources);
  for (const node of [next.a, next.c]) {
    assert.equal(node.parentId, 'root');
    assert.equal(node.sources[0].through, null);
  }
  const renamed = { ...next.c, title: '新标题' };
  const back = undoLift({ ...next, c: renamed }, nodes, preview.nodeIds);
  assert.deepEqual(back, { ...nodes, c: { ...peer, title: renamed.title } });
});

test('虚线建议不抢占正式投影，确认后的标记只显示一次', () => {
  const before = lifted({ a: first }, region.id, {
    draftId: 'd', nodeIds: ['root', 'v'], reason: '共性', parent: '父题', siblings: ['候选'], siblingQuestions: ['备选问题'],
  });
  const start = advance(EMPTY_STAGE, before, 'local');
  assert.equal(before.v.suggestedQuestion, '备选问题');
  assert.ok(whyParent(before, 'v', 'a'));
  for (const view of ['hierarchy', 'network'] as const) {
    const data: SavedView = { view, version: 1, template: 'all', primary: [], roots: [], pinned: {}, groups: [], positions: [] };
    assert.equal(project(before, data, []).nodes.v, undefined);
  }
  const after = advance(start, { ...before, v: { ...before.v, virtual: false } }, 'local');
  assert.ok(after.solid.has('v'));
  assert.equal(timeStage(after, REST, 0, 0).solid.size, 0, '减弱动态效果时立即转实');
});

test('从屏幕坐标命中缩放后的节点，不选正在拖动或退场的节点', () => {
  const target = { id: 'hit', position: { x: -42.5, y: 65.25 } };
  const cards = [{ ...target, id: 'drag' }, { ...target, id: 'gone', className: 'active-path leaving' }, target];
  for (const zoom of [.2, .62, 1.1, 1.8]) {
    const view = { x: 230, y: -2.5, zoom };
    const box = screenBox(target, view);
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    assert.equal(box.width, NODE_SIZE.width * zoom);
    assert.equal(cardAt(center, cards, 'drag', view)?.id, target.id);
    assert.equal(cardAt({ ...center, x: box.x - 1 }, cards, 'drag', view), undefined);
    assert.equal(cardAt({ ...center, y: box.y + box.height + 1 }, cards, 'drag', view), undefined);
  }
});

test('减少动态效果直接落位，连续移动只从当前帧接续', () => {
  const start = new Map([['x', { x: 20, y: 30 }]]);
  const end = new Map([['x', { x: 80, y: 120 }]]);
  const options = { births: new Map(), parentOf: () => null };
  const flights = plan(new Map(), start, end, 50, options);
  const immediate = positionsAt(flights, end, 50, 0);
  assert.equal(immediate.moving, false);
  assert.deepEqual(immediate.points, end);
  const midway = positionsAt(flights, end, 86, 240);
  assert.equal(plan(flights, midway.points, start, 86, options).get('x')?.from, midway.points.get('x'));
});

test('融合原文按码点核对引文、来源、版本与完整状态，允许联系高亮句中片段', () => {
  const message: Message = {
    id: 'm', nodeId: first.id, role: 'assistant', status: 'completed', revision: 'rev',
    content: '🌟同句。同句。', seq: 2, createdAt: '', requestId: null, context: null,
  };
  const span = { start: 4, end: 6, revision: 'rev' };
  const lookup = (source: Message, exact?: string) => evidenceSource([source], first.id, message.id, span, exact);
  assert.equal(lookup(message), message);
  assert.equal(lookup(message, '同句'), message);
  assert.equal(lookup(message, '不同'), undefined);
  assert.equal(lookup({ ...message, nodeId: 'x' }, '同句'), undefined);
  assert.equal(lookup({ ...message, revision: 'new' }, '同句'), undefined);
  assert.equal(lookup({ ...message, status: 'interrupted' }, '同句'), undefined);
  assert.equal(evidenceSource([message], first.id, message.id, { ...span, end: 999 }), undefined);
});

test('整理失败期间继续拖动，立即显示新位置，提交和撤销都保留上一个有效坐标', async () => {
  const queue = new PendingPlaces<number | null>();
  let shown: number | null = 48;
  const stage = (value: number | null) => queue.stage(new Map([['x', value]]),
    () => shown, patch => { shown = patch.get('x')!; });
  const settle = stage(null);
  const reset = queue.enqueue(async () => {
    await Promise.resolve();
    settle(false);
    throw new Error('未整理');
  });
  const first = stage(108);
  const restore = queue.enqueue(async () => {
    const previous = queue.saved('x');
    first(true);
    return previous;
  });
  const last = stage(216);
  const prior = queue.enqueue(async () => {
    const previous = queue.saved('x');
    last(false);
    return previous;
  });
  assert.equal(shown, 216);
  await assert.rejects(reset, /未整理/);
  assert.equal(await restore, 48);
  assert.equal(await prior, 108);
  assert.equal(shown, 108);
  assert.equal(queue.saved('x'), undefined);
});

test('整理失败后只改归属，沿用已保存坐标且不得覆盖下一次手动移动', () => {
  const queue = new PendingPlaces<number | null>();
  let shown: number | null = 32;
  const stage = (value: number | null) => queue.stage(new Map([['x', value]]),
    () => shown, patch => { shown = patch.get('x')!; });
  for (const moving of [false, true]) {
    const reset = stage(null);
    const park = stage(null);
    const next = moving ? stage(100) : null;
    reset(false);
    park(true, new Map([['x', 32]]));
    assert.equal(shown, moving ? 100 : 32);
    next?.(false);
    assert.equal(shown, 32);
  }
});
