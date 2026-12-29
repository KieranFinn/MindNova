import assert from 'node:assert/strict';
import test from 'node:test';
import { motion, studyEvents } from '../graphics.ts';
import { PendingDrafts } from '../../src/features/interactive/pendingDrafts.ts';
import { FigureSession } from '../../src/features/interactive/session.ts';
import { startingState, type FigureRecord } from '../../src/features/interactive/state.ts';

studyEvents();
const row: FigureRecord = { id: 'one', nodeId: 'node', version: 1, revision: 1, spec: motion,
  state: {}, anchors: [{ messageId: 'message', slot: 0, version: 1 }] };
const known = new Map([['message', 'request']]);
const state = startingState(row.spec, { params: { rate: 1.2 } });

test('仅保留未落盘操作，以节点、区域、原始回答、槽位和图示内容共同核对', async () => {
  const cache = new PendingDrafts();
  const session = new FigureSession(row, async () => { throw new Error('断线'); });
  cache.remember(session, 'area');
  assert.equal(cache.take(row, 'area', known), undefined);
  session.change(state);
  await assert.rejects(session.flush(), /断线/);
  cache.remember(session, 'area');
  assert.ok(cache.hasErrors());
  assert.equal(cache.take(row, 'other', known), undefined);
  assert.equal(cache.take(row, 'area', new Map()), undefined);
  for (const wrong of [
    { ...row, nodeId: 'other' }, { ...row, id: 'two' }, { ...row, spec: { ...motion, duration: 6 } },
    { ...row, anchors: [] }, { ...row, anchors: [{ ...row.anchors[0], slot: 3 }] },
  ]) assert.equal(cache.take(wrong, 'area', known), undefined);
  assert.equal(cache.take(row, 'area', known), session);
  assert.equal(session.get().state, state);
  assert.equal(cache.take(row, 'area', known), undefined);
  assert.ok(!cache.hasErrors());
});

test('切到别处后写入返回即释放，且删除节点或区域时只清理所属草稿', async () => {
  const cache = new PendingDrafts();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const session = new FigureSession(row, async () => { await pending; return { ...row, state, revision: 2 }; });
  session.change(state);
  const saving = session.flush();
  cache.remember(session, 'area');
  release();
  await saving;
  assert.equal(cache.take(row, 'area', known), undefined);
  const failed = new FigureSession(row, async () => { throw new Error('断线'); });
  failed.change(state);
  await assert.rejects(failed.flush());
  cache.remember(failed, 'area');
  cache.remove(['other'], 'unknown');
  assert.ok(cache.hasErrors());
  cache.remove(['node']);
  assert.ok(!cache.hasErrors());
  cache.remember(failed, 'area');
  cache.remove([], 'area');
  assert.ok(!cache.hasErrors());
});

test('断线期间另一窗口更新相同图，回来后新下发的版本不能吞掉原草稿', async () => {
  const cache = new PendingDrafts();
  const session = new FigureSession(row, async () => { throw new Error('断线'); });
  session.change(state);
  session.receive({ ...row, revision: 3 });
  cache.remember(session, 'area');
  const restored = cache.take({ ...row, revision: 4 }, 'area', known);
  assert.equal(restored, session);
  assert.equal(restored.get().state, state);
  assert.equal(restored.get().conflict, true);
  await assert.rejects(restored.flush(), /更新/);
});
