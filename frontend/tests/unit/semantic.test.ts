import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFrames } from '../../src/features/replay/frames.ts';
import type { RelationOutline, TimelineStep } from '../../src/shared/types/index.ts';

const initial: RelationOutline = { id: 's', fromId: 'a', toId: 'b', kind: 'hierarchy', status: 'active', version: 1 };
const change: RelationOutline = { ...initial, fromId: 'b', toId: 'a', kind: 'prerequisite', version: 2 };
const other: RelationOutline = { ...initial, id: 't', kind: 'complement' };
const waiting: RelationOutline = { ...other, status: 'review', version: 2 };
const base = { at: '2026-02-01T00:00:00.000Z', inferred: false, texts: [] };
const relation = (seq: number, edge: RelationOutline, affected: RelationOutline[] = []): TimelineStep => ({
  ...base, seq, kind: 'relation_save', nodeId: edge.fromId, data: { relation: edge, affected },
});

test('R05 · 回放里的语义关系可以同时有多种，改向、撤下、删除不会改变早期画面和分支来源', () => {
  const frames = buildFrames([
    { ...base, seq: 1, kind: 'start', nodeId: 'a', data: { title: '优化', name: '学习' } },
    { ...base, seq: 2, kind: 'branch', nodeId: 'b', data: { parent: 'a', fork: 'answer', title: '梯度下降' } },
    relation(3, initial), relation(4, other), relation(5, change, [waiting]),
    { ...base, seq: 6, kind: 'relation_remove', nodeId: change.fromId, data: { relation: change, affected: [] } },
    { ...base, seq: 7, kind: 'delete', nodeId: 'b', data: { title: '梯度下降', nodes: ['b'] } },
  ]);
  assert.deepEqual(frames.map((frame) => frame.relations), [
    {}, {}, { s: initial }, { s: initial, t: other }, { s: change, t: waiting }, { t: waiting }, {},
  ]);
  assert.equal(frames[5].nodes.b.parentId, 'a');
  assert.deepEqual(frames[5].nodes.b.sources, [{ kind: 'branch', sourceId: 'a', through: 'answer' }]);
  assert.match(frames[2].headline, /包含/);
  assert.match(frames[3].headline, /互补/);
  assert.match(frames[4].headline, /前置/);
  assert.match(frames[5].headline, /撤下/);
});
