import assert from 'node:assert/strict';
import test from 'node:test';
import { describeLoad, receiptText } from '../../src/features/conversation/receipt.ts';
import { askedBy, buildFrames, toneOf } from '../../src/features/replay/frames.ts';
import type { TimelineStep } from '../../src/shared/types/index.ts';

const done = { question: 'q', answer: 'a', status: 'completed' as const };
const story = [
  { kind: 'start', nodeId: 'r', data: { title: '原起点', name: '研究' } },
  { kind: 'capsule', nodeId: 'c', data: { title: '胶囊', asked: [done], position: { nodeId: 'c', x: 60, y: 4 } } },
  { kind: 'placement', nodeId: 'c', data: { to: 'independent' } },
  { kind: 'capsule_return', nodeId: 'c', data: { nodes: ['c'], title: '胶囊', rootNodeId: 'r', regionId: 'region', adoptionVersion: 2 } },
  { kind: 'capsule', nodeId: 'c', data: { title: '胶囊', asked: [done], position: null } },
].map((step, seq) => ({ ...step, seq, at: '', inferred: false, texts: [] })) as TimelineStep[];

test('回撤保留之前的画面、去掉节点和坐标，之后再次收纳仅重放这次携带的对话', () => {
  const frames = buildFrames(story);
  assert.deepEqual(Object.keys(frames[3].nodes), ['r']);
  assert.equal(frames[2].nodes.c.placement, 'independent');
  assert.equal(frames[2].positions[0].nodeId, 'c');
  assert.equal(toneOf(frames[3].step), 'cut');
  assert.equal(frames[3].focusId, 'r');
  assert.match(frames[3].headline, /撤回/);
  assert.deepEqual(frames[3].positions, []);
  assert.deepEqual(askedBy(frames, 3, 'c'), []);
  assert.deepEqual(askedBy(frames, 4, 'c'), [done]);
  assert.equal(frames[4].nodes.c.rounds, 1);
  assert.equal(frames[4].nodes.c.placement, 'main');
});

test('手动参考和自动知识分开显示，超预算时可减少勾选项', () => {
  const receipt = receiptText({
    ownMessages: 0, inheritedMessages: 0, summarizedNodes: [], knowledgeIds: ['k'],
    mergeIds: [], referenceIds: ['a', 'b'], used: 35, limit: 90, shortened: [],
  });
  assert.match(receipt, /1 条相关知识/);
  assert.match(receipt, /2 张.*参考/);
  const line = describeLoad({
    used: 88, limit: 70, missing: 18, parts: [{
      kind: 'reference', count: 2, tokens: 40, title: '原区域', through: null, seq: null, nodeId: null, ready: true,
    }],
  });
  assert.match(line, /18/);
  assert.match(line, /少选/);
});
