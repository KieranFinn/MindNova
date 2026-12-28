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
  return { ...row, revision: row.revision + 1, version: row.version + Number(change.action !== 'draft'),
    state: change.action === 'restore' ? state(.1) : change.state };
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

test('保存版本无论有没有本地改动，失败均保留请求正文和编号，自动落盘不得替代手动操作', async () => {
  for (const dirty of [false, true]) {
    const { sent, session } = channel([1, 2]);
    if (dirty) session.change(state(.8));
    await assert.rejects(session.save(), /连接中断/);
    assert.equal(session.get().retryAction, 'save');
    session.settle();
    await assert.rejects(session.flush());
    assert.equal(sent.length, 1);
    await assert.rejects(session.retry(), /连接中断/);
    await session.retry();
    assert.equal(sent.length, 3);
    assert.ok(sent[0].requestId);
    assert.deepEqual(sent[0], sent[1]);
    assert.deepEqual(sent[0], sent[2]);
    assert.equal(session.get().record.version, 4);
    assert.equal(session.get().record.revision, 5);
    assert.equal(session.get().dirty, false);
    assert.equal(session.get().error, undefined);
    assert.equal(session.get().retryAction, undefined);
  }
});

test('保存失败后继续调参，先重试原始版本再单独存新草稿', async () => {
  const { sent, session } = channel([1]);
  session.change(state(.75));
  await assert.rejects(session.save());
  session.change(state(1.15));
  await session.retry();
  await session.flush();
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[1].action, { action: 'save', state: state(.75) });
  assert.deepEqual(sent[2].action, { action: 'draft', state: state(1.15) });
  assert.notEqual(sent[1].requestId, sent[2].requestId);
  assert.equal(sent[2].revision, 5);
  assert.equal(session.get().state.params.rate, 1.15);
});

test('恢复前草稿或恢复本身失败，重试从断点继续，并且只恢复原先选择的版本', async () => {
  for (const fail of [1, 2]) {
    const { sent, session } = channel([fail]);
    session.change(state(1.1));
    await assert.rejects(session.restore(2), /连接中断/);
    assert.equal(session.get().restoring, false);
    assert.equal(session.get().retryAction, 'restore');
    assert.equal(session.get().state.params.rate, 1.1);
    await session.retry();
    assert.deepEqual(sent[fail - 1], sent[fail]);
    assert.equal(sent.length, 3);
    assert.ok(sent[0].requestId);
    assert.notEqual(sent[0].requestId, sent[2].requestId);
    assert.equal(sent[2].revision, 5);
    assert.deepEqual(sent[2].action, { action: 'restore', version: 2 });
    assert.equal(session.get().dirty, false);
    assert.equal(session.get().state.params.rate, .1);
    assert.equal(session.get().restoring, false);
  }
});

test('恢复从暂存起锁住该图的所有入口，拒绝滞后的拖动和重入，其他图保持响应', async () => {
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const steps: string[] = [];
  const session = new FigureSession(record(), async (row, action) => {
    steps.push(action.action);
    await barrier;
    return ack(row, action);
  });
  const other = new FigureSession({ ...record(), id: 'other' }, async (row, action) => ack(row, action));
  session.change(state(.8));
  const operation = session.restore(1);
  try {
    assert.ok(session.get().restoring);
    session.change(state(.95));
    assert.equal(session.get().state.params.rate, .8);
    await assert.rejects(session.save());
    await assert.rejects(session.restore(2));
    other.change(state(1.25));
    await other.flush();
    assert.equal(other.get().state.params.rate, 1.25);
    assert.deepEqual(steps, ['draft']);
  } finally { release(); }
  await operation;
  assert.deepEqual(steps, ['draft', 'restore']);
  assert.ok(!session.get().restoring && !session.get().dirty);
  assert.equal(session.get().state.params.rate, .1);
});

test('普通草稿断线重试仍使用原编号，冲突读取新版后不会重复之前的请求', async () => {
  const { session, sent } = channel([1, 3]);
  session.change(state(.4));
  await assert.rejects(session.flush());
  await session.flush();
  assert.ok(sent[0].requestId);
  assert.deepEqual(sent[0], sent[1]);
  await assert.rejects(session.restore(1));
  session.receive({ ...record(), revision: 9 }, true);
  await session.retry();
  assert.equal(sent.length, 3);
  assert.equal(session.get().record.revision, 9);
  assert.equal(session.get().retryAction, undefined);
});

test('回执丢失后重新读取已提交的同版记录，仍由原编号核对，不按新编号再存一份', async () => {
  const { sent, session } = channel([1]);
  await assert.rejects(session.save());
  session.receive(ack(record(), sent[0].action));
  assert.equal(session.get().retryAction, 'save');
  assert.ok(!session.get().conflict);
  await session.retry();
  assert.deepEqual(sent, [sent[0], sent[0]]);
  assert.equal(session.get().record.version, 4);
  assert.ok(!session.get().error);
});

test('恢复失败时选择暂不恢复，不重放旧操作，新调整可以作为普通草稿保存', async () => {
  const { session, sent } = channel([1]);
  await assert.rejects(session.restore(2));
  assert.equal(session.get().retryVersion, 2);
  session.cancelRetry();
  assert.equal(session.get().error, undefined);
  assert.equal(session.get().retryAction, undefined);
  session.change(state(1.2));
  await session.flush();
  assert.deepEqual(sent.map(item => item.action.action), ['restore', 'draft']);
  assert.equal(session.get().state.params.rate, 1.2);
  assert.equal(session.get().record.version, 3);
});

test('请求失败前已排队的草稿不会替手动保存清除错误', async () => {
  let abort!: () => void;
  const incomplete = new Promise<void>(resolve => { abort = resolve; });
  const actions: string[] = [];
  const session = new FigureSession(record(), async (row, request) => {
    actions.push(request.action);
    if (actions.length > 1) return ack(row, request);
    await incomplete;
    throw new Error('连接中断');
  });
  const failed = assert.rejects(session.save(), /连接中断/);
  session.change(state(.92));
  const pending = assert.rejects(session.flush(), /连接中断/);
  abort();
  await Promise.all([failed, pending]);
  assert.deepEqual(actions, ['save']);
  assert.equal(session.get().retryAction, 'save');
  await session.retry();
  await session.flush();
  assert.deepEqual(actions, ['save', 'save', 'draft']);
  assert.equal(session.get().state.params.rate, .92);
});
