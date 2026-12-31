import assert from 'node:assert/strict';
import test from 'node:test';
import { answerTime, lastTiming, previewLine, receiptText, scopeNotice } from '../../src/features/conversation/receipt.ts';
import { checkReply, replyFeedback, threadItems } from '../../src/features/conversation/thread.ts';
import { retainRows, without } from '../../src/shared/retain.ts';
import { rememberPage, type ThreadPages } from '../../src/features/conversation/pages.ts';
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

test('只淘汰可再读的闲置页，正在读、对话中和固定页不受影响，重访可续留', () => {
  const ready = { messages: done, loading: false };
  const protectedIds = new Set(['active', 'dock', 'writing', 'capsule']);
  const keep = (key: string) => protectedIds.has(key);
  let pages: ThreadPages = { reading: { messages: [], loading: true } };
  for (const key of protectedIds) pages = rememberPage(pages, key, ready, keep);
  for (let i = 0; i < 69; i++) pages = rememberPage(pages, 'node-' + i, ready, keep);
  assert.equal(Object.keys(pages).length, 18);
  assert.equal(pages['node-55'], undefined);
  assert.equal(pages['node-56'], ready);
  pages = rememberPage(pages, 'node-56', ready, keep);
  pages = rememberPage(pages, 'new', ready, keep);
  assert.equal(pages['node-56'], ready);
  assert.equal(pages['node-57'], undefined);
  const long = { ...done[0], content: '句'.repeat(1_200_001) };
  pages = rememberPage(pages, 'long', { messages: [long], loading: false }, keep);
  assert.equal(pages.long.messages[0], long);
  pages = rememberPage(pages, 'next', ready, keep);
  assert.equal(pages.long, undefined);
  assert.equal(pages.reading.loading, true);
  for (const id of protectedIds) assert.equal(pages[id], ready);
  assert.equal(without(pages, new Set(['nothing'])), pages);
  assert.equal(without(pages, protectedIds).active, undefined);
  assert.equal(pages.active, ready);
});

test('重读同一轮保留消息身份，末尾追加、修改回执和旧版无版本正文都不能漏掉', () => {
  const context = { ownMessages: 2, inheritedMessages: 0, summarizedNodes: [], knowledgeIds: [],
    mergeIds: [], used: 79, limit: 256, shortened: [], referenceIds: ['a'] };
  const before = [done[0], { ...done[1], context }];
  assert.equal(retainRows(before, structuredClone(before)), before);
  const added = message('q2', 'user', 'r2');
  const after = retainRows(before, [...structuredClone(before), added]);
  assert.equal(after[0], before[0]);
  assert.equal(after[1], before[1]);
  assert.equal(after[2], added);
  const changed = structuredClone(before);
  changed[1].context!.referenceIds![0] = 'b';
  assert.equal(retainRows(before, changed)[1], changed[1]);
  const updated = { ...before[0], content: '新提问' };
  assert.deepEqual(retainRows(before, [updated]), [updated]);
  assert.deepEqual(retainRows(before, []), []);
});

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

test('明确被拒给单个修复动作，改完设置后只能本人用原编号再发', () => {
  for (const [errorCode, field] of [['llm_auth_failed', 'secret'], ['llm_forbidden', 'secret'], ['llm_model_not_found', 'model']]) {
    const issue = stream({status: 'error', errorCode, content: '', modelVersion: 5});
    const question = message('q2', 'user', 'r2');
    const failed = replyFeedback(question, issue, 5);
    assert.equal(failed.field, field);
    assert.doesNotMatch(failed.reason, /计费|重试/);
    assert.equal(replyFeedback(question, issue, 6).action, '重试原请求');
    const partial = replyFeedback(message('a2', 'assistant', 'r2', 'interrupted'), issue, 5);
    assert.match(partial.reason, /计费/);
    assert.equal(partial.field, undefined);
  }
});

test('预览条一直展示用量，超出预算另行提醒', () => {
  const view = { used: 80, limit: 100, missing: 0, parts: [] };
  assert.equal(previewLine(view), '80 / 100');
  assert.equal(previewLine({...view, used: 1404, limit: 16000}), '1,404 / 16,000');
  assert.match(scopeNotice({...view, used: 110, missing: 10}), /10 token，无法发送/);
});

test('首字和全程仅来自本节点上次完整回执，未测量或旧消息不补数字', () => {
  const prior = {...done[1], seq:2, context:{audit:{firstTokenMs:1200,elapsedMs:4312}}} as Message;
  const newer = {...prior, seq:4, context:null};
  assert.equal(lastTiming([prior], 'another'),undefined);
  assert.equal(lastTiming([prior,newer], 'n'),undefined);
  const actual = lastTiming([prior,{...newer,status:'generating'}], 'n');
  assert.deepEqual([actual?.seq,actual?.first,actual?.elapsed], [2,'1.20 秒','4.31 秒']);
});

test('用量条只给一个整轮用时：一位小数，满一分钟按分秒，新一问还没答完时不冒充本次', () => {
  const took = (elapsedMs?:number) => answerTime([{...done[1], seq:2, context:{audit:{firstTokenMs:12,elapsedMs}}} as Message], 'n');
  assert.deepEqual([took(4312),took(26),took(59_960),took(83_400),took()], ['4.3 秒','0.1 秒','1 分 0 秒','1 分 23 秒','']);
  const answer = {...done[1], seq:2, context:{audit:{elapsedMs:4312}}} as Message;
  assert.equal(answerTime([answer,{...done[0],seq:3,context:null}], 'n'), '');
  assert.equal(answerTime([answer], 'another'), '');
});

test('推理明细显示中断和拒绝的实际用时，未发送不计，收起时仍读最近完成的回答', () => {
  const ok = {...done[1], seq:2, context:{audit:{firstTokenMs:170,elapsedMs:312}}} as Message;
  const fail = {...done[0], seq:3, context:{audit:{status:'rejected',chatCalls:1,elapsedMs:89}}} as Message;
  assert.equal(lastTiming([ok,fail], 'n')?.seq, 2);
  const detail = lastTiming([ok,fail], 'n', true);
  assert.deepEqual([detail?.issue,detail?.first,detail?.elapsed], ['已拒绝','','89 ms']);
  const partial = {...done[1],status:'interrupted',seq:4,
    context:{audit:{status:'partial',chatCalls:1,firstTokenMs:191,elapsedMs:480}}} as Message;
  assert.equal(lastTiming([ok,fail,partial], 'n', true)?.issue,'已中断');
  assert.equal(lastTiming([partial], 'other', true),undefined);
  const unsent = {...fail,context:{audit:{status:'notSent',chatCalls:0,elapsedMs:12}}} as Message;
  assert.equal(lastTiming([ok,unsent], 'n', true)?.seq,2);
});
