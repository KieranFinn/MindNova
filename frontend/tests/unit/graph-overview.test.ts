import assert from 'node:assert/strict';
import test from 'node:test';
import { originalPoint, overviewCamera, prepareOverview, type Overview } from '../../src/features/graph/mapOverview.ts';
import { NODE_SIZE, placeNodes, type Topic, type Size } from '../../src/features/graph/layout.ts';
import { isInView } from '../../src/features/graph/viewport.ts';

function tree(parents: (number | null)[]) {
  const all: Record<string, Topic> = {};
  parents.forEach((p, i) => {
    const id = 'n' + i, parentId = p === null ? null : 'n' + p;
    all[id] = {
      id, title: '题目 ' + i, createdAt: new Date(i).toISOString(), parentId, placement: 'main',
      rounds: 2, lockedBy: null, knowledgeCount: 0, virtual: false, abstractionReason: null,
      sources: parentId ? [{ sourceId: parentId, kind: 'lift', through: null }] : [],
    };
  });
  return all;
}

function survey() {
  const list: (number | null)[] = [null];
  for (const size of [5, 6, 8, 7, 7, 5, 6, 7, 8]) {
    const head = list.length;
    list.push(0, ...Array(size).fill(head));
  }
  return tree(list);
}

function verify(view: Overview, count: number) {
  assert.equal(view.places.size, count);
  const points = [...view.places.values()];
  points.forEach((p, i) => {
    assert.ok(p.x >= view.left && p.y >= view.top);
    assert.ok(p.x + NODE_SIZE.width <= view.left + view.width + .001);
    assert.ok(p.y + NODE_SIZE.height <= view.top + view.height + .001);
    for (const q of points.slice(i + 1)) {
      assert.ok(Math.abs(q.x - p.x) >= NODE_SIZE.width || Math.abs(q.y - p.y) >= NODE_SIZE.height);
    }
  });
}
const dimensions: [number, number][] = [[2528,1203], [1408,675], [1248,550], [1120,550], [992,1063], [828,883]];

test('多专题随实际可用面积重排。宽屏、短窗与竖屏首尾都在画布中', () => {
  const nodes = survey();
  const before = structuredClone(nodes);
  const natural = placeNodes(Object.values(nodes), []);
  const pins = ['n0','n3'].map(nodeId => {
    const at = natural.get(nodeId)!;
    return { nodeId, x: at.x + (nodeId === 'n3' ? 5 : 0), y: at.y };
  });
  const prior = structuredClone(pins);
  const prepare = prepareOverview(nodes, pins);
  const columns = [];
  for (const [width, height] of dimensions) {
    const size = {width, height}, view = prepare(size, true)!;
    verify(view, 69);
    columns.push(view.columns);
    for (const id of ['n0','n3','n68']) {
      const camera = overviewCamera(view, view.places.get(id), size);
      assert.ok(camera.zoom >= .62);
      for (const p of view.places.values()) assert.ok(isInView(p, camera, size), width + '×' + height);
    }
    assert.equal(view.home.get('n3')!.x + 5, view.places.get('n3')!.x);
  }
  assert.ok(columns[0] > columns.at(-1)!);
  assert.equal(columns[0], 9);
  assert.deepEqual(nodes, before);
  assert.deepEqual(pins, prior);
});

test('同一档位复用坐标，换宽高后无论选中哪个节点，返回原尺寸得到同一张图', () => {
  const layout = prepareOverview(survey(), []);
  const wide = layout({width: 1640, height: 970}, true)!;
  assert.equal(wide, layout({width: 1641, height: 970}, true));
  assert.notEqual(wide, layout({width: 920, height: 1200}, true));
  assert.deepEqual(wide, layout({width: 1640, height: 970}, true));
  assert.equal(layout({width: 0, height: 60}), null);
  assert.equal(prepareOverview({}, [])({width: 1440, height: 750}), null);
});

test('窄栏、单一父题、多个起点和多级不等深的树，列内无碰撞，最后一项能定位', () => {
  const variants = [
    tree(Array(78).fill(null)), tree([null, ...Array(77).fill(0)]),
    tree(Array.from({length: 86}, (_, i) => i > 0 ? i - 1 : null)),
    tree(Array.from({length: 142}, (_, i) => i > 0 ? Math.floor((i-1)/3) : null)),
    tree([null, 0, 0, 2, 2, 4, 1, 1, 1, 3, 3, 3, 3, null, 13, 14, 15, 15]),
  ];
  for (const nodes of variants) {
    const ids = Object.keys(nodes), choose = prepareOverview(nodes, []);
    for (const [width, height] of [[327,536], [590,245], [816,720], [1600,1000], [2110,670]]) {
      const size = {width, height}, view = choose(size, width >= 560)!;
      verify(view, ids.length);
      for (const id of ids) {
        const selected = view.places.get(id)!;
        const camera = overviewCamera(view, selected, size);
        assert.ok(isInView(selected, camera, size));
        if (!view.docked) assert.ok((selected.y + NODE_SIZE.height) * camera.zoom + camera.y < height - 48);
      }
    }
  }
});

test('拖动生成原坐标系中的位移，重新排版后仍相对同一分支，返回起点不动其他节点', () => {
  const nodes = survey(), id = 'n68';
  const size: Size = {width: 1408, height: 675};
  const first = prepareOverview(nodes, [])(size, true)!;
  const start = first.places.get(id)!;
  const end = {x: start.x, y: start.y + 128};
  const moved = {nodeId: id, ...originalPoint(nodes, [], first, end, id)};
  const saved = prepareOverview(nodes, [moved]);
  const after = saved(size, true)!;
  assert.deepEqual(after.places.get(id), end);
  for (const [key, at] of first.places) if (key !== id) assert.deepEqual(after.places.get(key), at);
  const taller = saved({width: 992, height: 1120}, true)!;
  assert.equal(taller.places.get(id)!.y - taller.home.get(id)!.y, 128);
  const back = originalPoint(nodes, [moved], after, start, id);
  assert.deepEqual(back, placeNodes(Object.values(nodes), []).get(id));
});

test('长链可以折返，乱序、悬空和环形引用不丢项不无限递归', () => {
  const size = {width: 1280, height: 670};
  const long = tree(Array.from({length: 5000}, (_, i) => i ? i - 1 : null));
  const view = prepareOverview(long, [])(size, true)!;
  assert.equal(view.places.size, 5000);
  assert.ok(view.columns > 1);
  assert.ok(view.places.get('n' + view.columns)!.x === view.places.get('n' + (view.columns-1))!.x);
  const broken = tree([1,2,0,2,7,99,6,1]);
  verify(prepareOverview(broken, [])(size, true)!, 8);
});
