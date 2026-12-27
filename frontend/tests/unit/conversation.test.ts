import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptText } from '../../src/features/conversation/receipt.ts';
import { checkReply, threadItems } from '../../src/features/conversation/thread.ts';
import type { Message, StreamState } from '../../src/shared/types/index.ts';

const message = (id: string, role: Message['role'], requestId: string | null, status: Message['status'] = 'completed'): Message => ({
  id, role, requestId, status, nodeId: 'n', content: id, createdAt: '', seq: 1, context: null,
});
const stream = (overrides: Partial<StreamState>): StreamState => ({
  nodeId: 'n', requestId: 'r2', prompt: 'q2', content: '半截', status: 'generating', retryable: true, ...overrides,
});
const shape = (messages: Message[], current?: StreamState) =>
  threadItems(messages, current).map((item) => [item.message.id, item.retryRequestId]);

const done = [message('q1', 'user', 'r1'), message('a1', 'assistant', 'r1')];

test('正常对话不出现重试；没有请求编号的旧消息也不出现', () => {
  assert.deepEqual(shape(done), [['q1', null], ['a1', null]]);
  assert.deepEqual(shape([message('old', 'user', null)]), [['old', null]]);
});

test('正在重新生成时，不把上次的半截和这次的流同时画出来', () => {
  const messages = [...done, message('q2', 'user', 'r2'), message('half', 'assistant', 'r2', 'interrupted')];
  assert.deepEqual(shape(messages, stream({})), [['q1', null], ['a1', null], ['q2', null]]);
});

test('停止之后半截内容立刻可见，等后端存好就换成存好的那份', () => {
  const waiting = [...done, message('q2', 'user', 'r2'), message('gen', 'assistant', 'r2', 'generating')];
  const stopped = stream({ status: 'error', error: '已停止' });
  assert.deepEqual(shape(waiting, stopped).slice(2), [['q2', null], ['partial-r2', 'r2']]);
  const saved = [...done, message('q2', 'user', 'r2'), message('half', 'assistant', 'r2', 'interrupted')];
  assert.deepEqual(shape(saved, stopped).slice(2), [['q2', null], ['half', 'r2']]);
});

test('别的窗口正在生成时显示“正在生成”，不给重试，免得同一个问题问两遍', () => {
  const messages = [...done, message('q2', 'user', 'r2'), message('gen', 'assistant', 'r2', 'generating')];
  assert.deepEqual(shape(messages).slice(2), [['q2', null], ['gen', null]]);
});

test('刷新之后，没得到回答的提问仍然可以重试', () => {
  assert.deepEqual(shape([...done, message('q2', 'user', 'r2')]).slice(2), [['q2', 'r2']]);
});

test('重试较早的提问时，半截内容放在它自己的提问后面', () => {
  const messages = [message('q2', 'user', 'r2'), ...done];
  assert.deepEqual(shape(messages, stream({ status: 'error' })).map(([id]) => id), ['q2', 'partial-r2', 'q1', 'a1']);
});

test('小票只说真正用到的部分', () => {
  const empty = { ownMessages: 0, inheritedMessages: 0, summarizedNodes: [], knowledgeIds: [] };
  assert.equal(receiptText(empty), '依据：只有这个问题本身，没有带上文');
  assert.equal(
    receiptText({ ownMessages: 4, inheritedMessages: 2, summarizedNodes: ['根', '分支'], knowledgeIds: ['k'] }),
    '依据：本节点 4 条消息、来源路径 2 条消息、「根」「分支」较早内容的摘要、1 条相关知识',
  );
});

test('丢回执只认同一节点同一编号的原文和完整回复，其他轮次不代替', () => {
  const current = stream({ status: 'error', checkReply: 'uncertain', retryable: false });
  const q = message('q2', 'user', 'r2'), a = message('a2', 'assistant', 'r2');
  assert.equal(checkReply(current, [...done, q, a]), null);
  const stopped = stream({ status: 'error', error: '已停止' });
  assert.equal(checkReply(stopped, [q, a]), null);
  assert.equal(checkReply(stopped, [q, { ...a, status: 'interrupted' }]), stopped);
  assert.equal(checkReply(current, done)?.retryable, true);
  assert.equal(checkReply(current, [{ ...q, nodeId: 'another' }, { ...a, nodeId: 'another' }])?.retryable, true);
  for (const rows of [[a], [{ ...q, content: '其他内容' }, a]]) {
    const conflict = checkReply(current, rows);
    assert.equal(conflict?.retryable, false);
    assert.match(conflict?.error ?? '', /不符/);
  }
});

test('收到完成帧、仍生成或只剩本地半句时，禁止重复点击生成', () => {
  const current = stream({ status: 'error', checkReply: 'uncertain', retryable: false });
  const q = message('q2', 'user', 'r2');
  assert.equal(checkReply({ ...current, checkReply: 'saved' }, [q])?.retryable, false);
  const waiting = checkReply(current, [q, message('a2', 'assistant', 'r2', 'generating')]);
  assert.equal(waiting?.retryable, false);
  assert.deepEqual(shape([q], current), [['q2', null], ['partial-r2', null]]);
  assert.equal(checkReply(current, [q, message('a2', 'assistant', 'r2', 'interrupted')])?.retryable, true);
  assert.equal(checkReply(current, [q])?.retryable, true);
});
