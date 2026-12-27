import { strict as assert } from 'node:assert';
import test from 'node:test';
import { trimView } from '../../src/features/views/projection.ts';
import type { SavedView } from '../../src/shared/types/views.ts';
import { networkLayout, studyLevels, visiblePairs } from '../../src/features/views/network.ts';
import type { Connection } from '../../src/features/views/network.ts';

const graph: Connection[] = [
  { id: '1', fromId: 'b', toId: 'a', kind: 'similar', status: 'active' },
  { id: '2', fromId: 'a', toId: 'b', kind: 'analogy', status: 'review' },
  { id: '3', fromId: 'c', toId: 'a', kind: 'prerequisite', status: 'active' },
  { id: '4', fromId: 'a', toId: 'b', kind: 'prerequisite', status: 'active' },
  { id: '5', fromId: 'c', toId: 'a', kind: 'causal', status: 'active' },
  { id: '6', fromId: 'a', toId: 'c', kind: 'causal', status: 'active' },
];

test('H06 前置关系分层稳定，因果反馈环不干扰学习顺序，同一对只画一条线', () => {
  const shown = visiblePairs(graph, 'study');
  assert.equal(shown.length, 2);
  const result = studyLevels(['b', 'a', 'c', 'd'], shown);
  assert.deepEqual(result.levels, [['c', 'd'], ['a'], ['b']]);
  const cycle = studyLevels(['b', 'a', 'c', 'd'], visiblePairs(graph, 'cause'));
  assert.ok(cycle.conflicts.length > 0);
  assert.equal(visiblePairs(graph, 'all').length, 2);
  assert.equal(visiblePairs(graph, 'analogy').length, 0);
  assert.equal(visiblePairs(graph, 'community')[0].members.length, 1);
  assert.deepEqual(visiblePairs(graph, 'all', 'all', 'out', 'c').map((p) => p.members.length), [2]);
});

test('R07 关系网不随选中项和输入顺序重排，固定位置保留，孤立点和同环不重叠', () => {
  const keys = Array.from({ length: 76 }, (_, n) => String(n));
  const pairs = visiblePairs(keys.slice(1, 58).map((id) => ({
    id, fromId: '0', toId: id, kind: 'complement', status: 'active',
  })), 'all');
  const pinned = [{ nodeId: '23', x: 0, y: 0 }];
  const a = networkLayout(keys, pairs, pinned, false);
  const b = networkLayout([...keys].reverse(), [...pairs].reverse(), pinned, false);
  assert.deepEqual(a, b);
  assert.equal(a.length, keys.length);
  assert.deepEqual(a.find(p => p.nodeId === '23'), pinned[0]);
  for (const [i, p] of a.entries()) {
    for (const q of a.slice(i + 1)) {
      assert.ok(Math.abs(p.x - q.x) >= 168 || Math.abs(p.y - q.y) >= 64, JSON.stringify({ p, q }));
    }
  }
});

test('撤销包含或改变方向后，仍在区域里但已脱离组的子主题不能继续充当证据', () => {
  const state: SavedView = {
    view: 'hierarchy', version: 3, template: 'all', positions: [], pinned: { b: 'a' }, roots: ['a', 'c'],
    primary: [{ id: 'e', parent: 'a', child: 'b', score: 1, direct: true, similarity: null }],
    groups: [{ id: 'g', name: '分组', members: ['a', 'c'], refs: { a: '1', b: '2', c: '3' }, reasons: { c: '曾关联' } }],
  };
  const kept = trimView(state, new Set(), { e: { id: 'e', kind: 'hierarchy', status: 'active', fromId: 'a', toId: 'b' } });
  assert.deepEqual(kept, state);
  const removed = trimView(kept, new Set(), {});
  assert.deepEqual(removed.groups[0].refs, { a: '1', c: '3' });
  assert.deepEqual(removed.groups[0].reasons, {});
  assert.deepEqual(removed.roots, ['a', 'b', 'c']);
  assert.deepEqual(removed.pinned, {});
  assert.deepEqual(trimView(removed, new Set(['c']), {}).groups, []);
});
