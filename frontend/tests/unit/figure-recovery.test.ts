import assert from 'node:assert/strict';
import test from 'node:test';
import { motion, studyEvents } from '../graphics.ts';
import { FigureSession } from '../../src/features/interactive/session.ts';
import { startingState, type FigureRecord } from '../../src/features/interactive/state.ts';
import type { FigureChange } from '../../src/shared/api/figures.ts';

studyEvents();
function state(rate: number) {
  return startingState(motion, { params: { rate } });
}
function record(): FigureRecord {
  return { id: 'a', nodeId: 'n', revision: 4, version: 3, anchors: [], spec: motion, state: state(.6) };
}
function ack(row: FigureRecord, change: FigureChange): FigureRecord {
  return { ...row, revision: row.revision + 1,
    state: change.state };
}
function channel(failAt: number[]) {
  const sent: { revision: number; action: FigureChange; requestId: string }[] = [];
  const session = new FigureSession(record(), async (row, action, requestId) => {
    sent.push({ revision: row.revision, action, requestId });
    if (failAt.includes(sent.length)) throw new Error('连接中断');
    return ack(row, action);
  });
  return { sent, session };
}

test('普通草稿断线重试仍使用原编号，冲突读取新版后不会重复之前的请求', async () => {
  const { session, sent } = channel([1, 3]);
  session.change(state(.4));
  await assert.rejects(session.flush());
  await session.flush();
  assert.ok(sent[0].requestId);
  assert.deepEqual(sent[0], sent[1]);
  session.change(state(.91));
  await assert.rejects(session.flush());
  session.receive({ ...record(), revision: 9 }, true);
  await session.retry();
  assert.equal(sent.length, 3);
  assert.equal(session.get().record.revision, 9);
  assert.equal(session.get().retryable, false);
});

test('回执丢失后重新读取已提交的同版记录，仍由原编号核对，不按新编号再存一份', async () => {
  const { sent, session } = channel([1]);
  session.change(state(.97));
  await assert.rejects(session.flush());
  session.receive(ack(record(), sent[0].action));
  assert.equal(session.get().retryable, true);
  assert.ok(!session.get().conflict);
  await session.retry();
  assert.deepEqual(sent, [sent[0], sent[0]]);
  assert.equal(session.get().record.version, 3);
  assert.ok(!session.get().error);
});

test('断线期间继续调参，核对上次回执后只写最新现场', async () => {
  const { sent, session } = channel([1]);
  session.change(state(.4));
  await assert.rejects(session.flush());
  session.change(state(.6));
  session.change(state(.7));
  const latest = await session.flush();
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent.map(s => s.action.state.params.rate), [.4, .4, .7]);
  assert.equal(latest.version, 3);
  assert.equal(latest.revision, 6);
  assert.equal(latest.state.params?.rate, .7);
});
