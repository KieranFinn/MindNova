import assert from 'node:assert/strict';
import test from 'node:test';
import { newBranch, newNode } from '../../src/app/drawn.ts';
import { NODE_SIZE, clearSpot, opening, type Point, type Size, type Topic } from '../../src/features/graph/layout.ts';
import { originalPoint, overviewCamera, prepareOverview } from '../../src/features/graph/mapOverview.ts';
import { neighbor, reveal, zoomAt } from '../../src/features/graph/navigation.ts';
import { stableMap, type MapFrame } from '../../src/features/graph/stableMap.ts';
import { isInView } from '../../src/features/graph/viewport.ts';
import { available, zoneAt, zonesFor } from '../../src/features/merge/meeting.ts';
import { dragOrders } from '../../src/features/space/model.ts';
import type { LayoutPosition } from '../../src/shared/types/index.ts';

const root = newNode('root', 'demo', '初始主题');
const peers = Array.from({ length: 12 }, (_, i) => newBranch('b' + i, root, 'answer', '主题' + i));
const nodes = Object.fromEntries([root, ...peers].map(item => [item.id, item]));
const compare = (before: MapFrame, after: MapFrame, except?: string) => {
  for (const [id, point] of before.places) {
    if (id !== except) assert.deepEqual(after.places.get(id), point, '原位 ' + id);
  }
  const points = [...after.places.values()];
  points.forEach((a, index) => {
    for (const b of points.slice(index + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= NODE_SIZE.width || Math.abs(a.y - b.y) >= NODE_SIZE.height, '卡片不得相交');
    }
  });
};

function setup(size: Size, list: Record<string, Topic> = nodes, saved: LayoutPosition[] = []) {
  const overview = prepareOverview(list, saved)(size, false)!;
  return { size, frame: size.width + '/' + size.height, overview, nodes: list, saved,
    camera: overviewCamera(overview, overview.places.get('root'), size) };
}

test('13 项的侧栏与全屏按尺寸换列，分支、收纳胶囊、自由区与刷新均不挪旧项', () => {
  let frame: MapFrame | undefined;
  for (const width of [268, 328, 540, 960, 1450]) {
    const size = { width, height: 580 };
    const first = setup(size);
    frame = stableMap(frame, first);
    assert.deepEqual(frame.places, first.overview.places);
    const child = newBranch('nested', peers[2], 'reply', '从子项分支');
    const add = { ...nodes, nested: child };
    const next = stableMap(frame, { ...setup(size, add), camera: first.camera });
    compare(frame, next);
    const spot = clearSpot({ x: 60, y: 220 }, next.places.values());
    const pin = { nodeId: 'paper', ...originalPoint(add, [], next.overview!, spot) };
    const adopted = { ...add, paper: newNode('paper', 'demo', '收纳的胶囊') };
    const input = { ...setup(size, adopted, [pin]), drop: { stored: pin, shown: spot }, camera: first.camera };
    const received = stableMap(next, input);
    compare(next, received);
    assert.deepEqual(received.places.get('paper'), spot);
    assert.equal(stableMap(received, { ...input, nodes: structuredClone(adopted) }), received);
    const parked = stableMap(received, { ...setup(size, add, [pin]), size: { width, height: 504 } });
    compare(received, parked, 'paper');
    compare(parked, stableMap(parked, input));
    const moved = stableMap(received, { ...input, frame: 'resized', drop: undefined });
    assert.deepEqual(moved.places, input.overview.places);
    compare(moved, moved);
  }
});

test('从单节点长到十三项，即使跨过换列阈值也只把新卡放到空位；直接重新整理仍会整体换列', () => {
  const size = { width: 320, height: 540 };
  const first = { ...setup(size, { root }), overview: undefined, camera: { x: 72, y: 36, zoom: 1 } };
  let map = stableMap(undefined, first);
  const shown: Record<string, Topic> = { root };
  for (const peer of peers) {
    shown[peer.id] = peer;
    const next = stableMap(map, { ...setup(size, shown), camera: first.camera });
    compare(map, next);
    map = next;
  }
  assert.equal(map.places.size, 13);
  assert.ok([...map.places.values()].some(p => !isInView(p, first.camera, size)), '无法容纳时允许向左右或下方延伸');
  assert.notDeepEqual(stableMap(undefined, setup(size)).places, map.places);
});

test('手动点与历史基准分离，更新一项不牵动下级，撤销回到原位', () => {
  const size = { width: 980, height: 770 };
  const input = setup(size);
  const first = stableMap(undefined, input);
  const shown = { x: -199, y: -110 };
  const stored = originalPoint(nodes, [], first.overview!, shown, 'root');
  const next = stableMap(first, { ...input, saved: [{ nodeId: 'root', ...stored }], drop: { id: 'root', stored, shown } });
  compare(first, next, 'root');
  assert.deepEqual(next.places.get('root'), shown);
  assert.deepEqual(stableMap(next, input).places, first.places);
  assert.deepEqual(input.saved, []);
});

test('离手最近的矩形空位可贴边，原处挤满时不会落回冲突点', () => {
  const at = { x: 0, y: 0 };
  const dy = NODE_SIZE.height + 8;
  const dx = NODE_SIZE.width + 8;
  assert.deepEqual(clearSpot({ ...at, y: 4 }, [at]), { x: 0, y: dy });
  assert.deepEqual(clearSpot({ ...at, x: dx - 2 }, [at]), { x: dx, y: 0 });
  const bounds = { left: 0, right: dx, top: 0, bottom: dy };
  const packed = [at, { x: dx, y: 0 }, { x: 0, y: dy }];
  assert.deepEqual(opening(at, packed, bounds), { x: dx, y: dy });
  packed.push({ x: dx, y: dy });
  assert.equal(opening(at, packed, bounds), undefined);
  const more = clearSpot(at, packed);
  assert.ok(more.x < 0 || more.y < 0);
});

test('原回答分支不能以拖入方向改层级，只保留合法融合和延伸；隐藏的区域不拦截命中', () => {
  const peer = newNode('another', 'demo', '独立思路');
  const items = { ...nodes, another: peer };
  const fixed = dragOrders(items, peers[0].id, 'another');
  assert.deepEqual(available('没有内容', fixed), []);
  const both = available('', fixed);
  assert.deepEqual(both, ['merge', 'extend']);
  assert.deepEqual(available('没有内容', dragOrders(items, 'root', 'another')), ['above']);
  assert.deepEqual(available('没有内容', dragOrders(items, 'another', 'root')), ['below']);
  const target = { x: 60, y: 24, width: 100, height: 50 };
  const canvas = { width: 270, height: 410 };
  const { zones } = zonesFor(target, canvas, both);
  assert.deepEqual(Object.keys(zones), both);
  assert.equal(zoneAt({ x: zones.merge.x + 8, y: zones.merge.y + 9 }, target, canvas, both), 'merge');
  assert.equal(zoneAt({ x: zones.extend.x + 8, y: zones.extend.y + 67 }, target, canvas, both), false);
});

test('方向键沿图中位置逐项移动，平移只露出目标，围绕指针缩放并限制倍率', () => {
  const places = new Map<string, Point>([
    ['here', { x: 10, y: 10 }], ['below', { x: 10, y: 108 }], ['right', { x: 198, y: 10 }],
  ]);
  assert.equal(neighbor(places, 'here', 'ArrowDown'), 'below');
  assert.equal(neighbor(places, 'here', 'ArrowRight'), 'right');
  assert.equal(neighbor(places, 'below', 'ArrowUp'), 'here');
  assert.equal(neighbor(places, 'right', 'ArrowLeft'), 'here');
  assert.equal(neighbor(places, 'here', 'PageDown'), 'below');
  const camera = { x: 4, y: 8, zoom: 1 };
  const open = { width: 320, height: 580 };
  const by = reveal(places.get('right')!, camera, open);
  assert.ok(isInView(places.get('right')!, by, open));
  assert.equal(by.y, camera.y);
  assert.equal(by.zoom, camera.zoom);
  const point = { x: 96, y: 82 };
  const zoomed = zoomAt(camera, point, 2, .2, 1.8);
  assert.equal(zoomed.zoom, 1.8);
  assert.ok(Math.abs(zoomed.x + (point.x - camera.x) * zoomed.zoom - point.x) < 1e-6);
});
