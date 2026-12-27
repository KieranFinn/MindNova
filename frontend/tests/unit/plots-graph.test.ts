import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, connections, skipAxis, type GraphType } from '../../src/features/interactive/plots/layout.ts';

test('层级图根据真实边分层，即便父节点在数组末尾；同级顺序稳定', () => {
  const edges = [[5, 0], [5, 3], [0, 1], [0, 2], [3, 4]];
  const plan = layout('tree', 6, edges, 420, 280);
  for (const [a, b] of edges) assert.ok(plan.spots[a].y < plan.spots[b].y);
  assert.deepEqual(plan.order, [5, 0, 3, 1, 2, 4]);
  assert.deepEqual(plan, layout('tree', 6, edges, 420, 280));
});

test('关系网络的相邻节点按无向连接去重，流程图保留方向', () => {
  const edges = [[0, 1], [1, 0], [0, 2], [1, 2], [2, 3], [3, 0]];
  assert.deepEqual(connections('network', edges, 0), { outgoing: [1,2,3], incoming: [] });
  assert.deepEqual(connections('flow', edges, 0), { outgoing: [1,2], incoming: [1,3] });
});

test('流程图的跨级连接绕过中间卡片，不会和相邻箭头重合', () => {
  const edges = [[0, 1], [1, 2], [0, 2]];
  for (const w of [240, 500]) {
    const { spots } = layout('flow', 3, edges, w, 284);
    assert.equal(skipAxis(spots, 0, 1), undefined);
    assert.equal(skipAxis(spots, 0, 2), w < 300 ? 'vertical' : 'horizontal');
    assert.equal(skipAxis(spots, 2, 0), w < 300 ? 'vertical' : 'horizontal');
  }
});

test('长链、回路、星形、孤立分量和最密图在初始视野内不遮挡节点，也不改写原始边', () => {
  for (const [w,h] of [[220,240],[320,264],[680,320],[1120,650]]) {
    for (const n of [2, 5, 6, 12, 16, 24, 32]) {
      const chain = Array.from({ length: n - 1 }, (_, i) => [i, i + 1]);
      for (const edges of [chain, [...chain, [n-1,0]], chain.map((_, i) => [0, i + 1]), [[0,1]],
        Array.from({ length: 64 }, (_, i) => [i%n, (i*7+3)%n])]) {
        const before = JSON.stringify(edges);
        for (const kind of ['tree','network','flow'] as GraphType[]) {
          const plan = layout(kind, n, edges, w, h);
          assert.equal(plan.spots.length, n);
          assert.equal(new Set(plan.order).size, n);
          for (let i = 0; i < n; i++) {
            const a = plan.spots[i];
            const describe = kind + ' ' + w + '×' + h + ' ' + n + ' ' + i;
            assert.ok(a.x >= plan.width / 2 && a.x + plan.width / 2 <= w, describe);
            assert.ok(a.y >= 28 + plan.height / 2 && a.y + plan.height / 2 <= h, describe);
            for (let j = i + 1; j < n; j++) {
              const b = plan.spots[j];
              assert.ok(Math.abs(a.x-b.x) >= plan.width || Math.abs(a.y-b.y) >= plan.height, describe + ' vs ' + j);
            }
          }
        }
        assert.equal(JSON.stringify(edges), before);
      }
    }
  }
});
