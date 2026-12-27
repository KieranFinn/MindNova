import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFrames } from '../../src/features/replay/frames.ts';
import { diagramSources, diagramText } from '../../src/features/diagrams/presentation.ts';
import { completeMessages } from '../../src/shared/completeMessages.ts';
import type { Diagram, Message, TimelineStep } from '../../src/shared/types/index.ts';

const base = { at: '2026-02-01T00:00:00.000Z', inferred: false, texts: [] };

test('P01 · 回放仅记图示的编号和模板，删掉节点时清理其实际引用', () => {
  const story: TimelineStep[] = [
    { ...base, seq: 1, kind: 'start', nodeId: 'a', data: { title: '优化', name: '学习' } },
    { ...base, seq: 2, kind: 'root', nodeId: 'b', data: { title: '微积分' } },
    { ...base, seq: 3, kind: 'diagram', nodeId: 'b', data: { template: 'flow', diagram: 'one' } },
    { ...base, seq: 4, kind: 'diagram', nodeId: 'a', data: { template: 'hierarchy', diagram: 'two' } },
    { ...base, seq: 5, kind: 'delete', nodeId: 'b', data: { title: '微积分', nodes: ['b'] } },
  ];
  const frames = buildFrames(story);
  assert.deepEqual(frames.map((frame) => frame.diagrams), [{}, {}, { one: 'b' }, { one: 'b', two: 'a' }, { two: 'a' }]);
  assert.match(frames[2].headline, /流程图/);
  assert.match(frames[3].headline, /层级图/);
  assert.equal(frames[2].nodes.b.rounds, 0);
});

test('选择原文 · 只列已配对的问答，半截回答和没有编号的孤立旧消息不能混进来', () => {
  const message = (id: string, role: Message['role'], requestId: string | null, status: Message['status'] = 'completed'): Message => ({
    id, role, nodeId: 'root', content: '问答', seq: Number(id), status, createdAt: base.at, requestId, context: null,
  });
  const options = completeMessages([
    message('1', 'user', null), message('2', 'assistant', null),
    message('3', 'user', 'half'), message('4', 'assistant', 'half', 'interrupted'),
    message('5', 'user', null), message('6', 'assistant', 'other'),
    message('7', 'user', 'good'), message('8', 'system', 'good'), message('9', 'assistant', 'good'),
    message('10', 'user', 'blank'), { ...message('11', 'assistant', 'blank'), content: '  ' },
  ]);
  assert.deepEqual(options.map((item) => item.id), ['1', '2', '7', '9']);
});

test('图示阅读 · 合并重复出处，不展示无关消息，文字版保留方向、标签与特殊字符', () => {
  const sample: Diagram = {
    id: 'first', nodeId: 'a', createdAt: base.at, layout: null,
    spec: {
      version: 1, title: '速度', type: 'flow',
      items: [{ id: 'a', label: '采样 & 记录', refs: ['m1'] }, { id: 'b', label: '比较', refs: ['m1', 'm2'] }],
      edges: [{ from: 'a', to: 'b', label: '先后' }],
    },
    sources: [
      { key: 'm1', available: true, messageId: 'q', seq: 1, role: 'user', start: 0, end: 4 },
      { key: 'm2', available: false, messageId: null, seq: null, role: null, start: null, end: null },
      { key: 'm3', available: true, messageId: 'z', seq: 4, role: 'assistant', start: 0, end: 3 },
    ],
  };
  assert.deepEqual(diagramSources(sample).map(({ positions, available }) => ({ positions, available })), [
    { positions: [1, 2], available: true }, { positions: [2], available: false },
  ]);
  assert.deepEqual(diagramText(sample.spec), ['采样 & 记录 → 比较（先后）']);
  assert.deepEqual(diagramText({ ...sample.spec, type: 'relation' }), ['采样 & 记录 — 比较（先后）']);
});
