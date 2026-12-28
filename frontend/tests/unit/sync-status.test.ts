import assert from 'node:assert/strict';
import test from 'node:test';
import type { Connection, SyncBinding } from '../../src/shared/api/research.ts';
import { bindCommand, pairedForSync, scopedBindings, syncStatus, validSource } from '../../src/features/research/syncStatus.ts';

const binding: SyncBinding = {
  id: 'local-test', connectionId: 'pair-a', host: 'codex', threadTag: 'abc123abc123', mode: 'on_demand',
  state: 'active', startTurn: 3, observed: 3, checked: 3, confirmed: 0, pending: 0, staged: 0, waitingReceipt: 0,
  excluded: 0, gapCount: 0, gaps: [], unresolved: 0, pendingTurns: [], recovery: false, paused: false,
  connectionPaused: false, excludeNext: false, revision: 1, cursor: 4, lastSuccess: null, lastReceipt: null,
  lastAccepted: 0, lastDelayMs: null,
};
const paired: Connection = {
  id: binding.connectionId, stream: 'stream-a', alias: 'alias-a', client: '助手', paired: true, state: 'active',
  permissions: ['read', 'append'], expiresAt: '2031-01-01T00:00:00Z',
};

test('仅已配对且同时拥有读取背景、追加权限的连接可绑定会话', () => {
  assert.ok(pairedForSync(paired));
  assert.ok(!pairedForSync({ ...paired, paired: false }));
  assert.ok(!pairedForSync({ ...paired, permissions: ['append'] }));
  assert.ok(!pairedForSync({ ...paired, permissions: ['read', 'source'] }));
  assert.ok(!pairedForSync({ ...paired, state: 'revoked' }));
});

test('标识只接受非空的 Codex UUID，拒绝目录、标题和占位符', () => {
  assert.ok(validSource('11111111-2222-4333-8444-555555555555'));
  for (const bad of ['code', '/tmp/example', '00000000-0000-0000-0000-000000000000',
    '11111111-2222-4333-8444-555555555555x', '11111111-2222-4333-8444-55555555zzzz']) {
    assert.ok(!validSource(bad));
  }
});

test('错误脉络、未知触发模式或缺口格式不明时拒绝回显', () => {
  const result = { stream: paired.stream, bindings: [binding] };
  assert.deepEqual(scopedBindings(result, paired.stream), [binding]);
  assert.throws(() => scopedBindings(result, 'stream-b'));
  assert.throws(() => scopedBindings({ ...result, bindings: [{ ...binding, mode: 'automatic' as never }] }, paired.stream));
  assert.throws(() => scopedBindings({ ...result, bindings: [{ ...binding, gaps: null as never }] }, paired.stream));
});

test('空进度、未定位轮次、未核对和缺回执各自显示，不把绑定或检查当作已保存', () => {
  assert.equal(syncStatus(binding, 'active', true).label, '按需检查');
  for (const change of [{ unresolved: 2 }, { gapCount: 1, gaps: [5] }]) {
    assert.equal(syncStatus({ ...binding, ...change }, 'active', true).label, '等待核对');
  }
  const pending = syncStatus({ ...binding, pending: 1, waitingReceipt: 1 }, 'active', true);
  assert.equal(pending.label, '等待核对回执');
  assert.ok(pending.canRetry && !pending.canFlush);
  const staged = syncStatus({ ...binding, pending: 1, staged: 1, recovery: true }, 'active', true);
  assert.ok(staged.canFlush && !staged.canRetry);
});

test('到期、撤权、离线、冲突和两种暂停都不允许继续提交', () => {
  const waiting = { ...binding, pending: 2, staged: 1 };
  for (const blocked of [
    syncStatus(waiting, 'expired', true), syncStatus(waiting, 'revoked', true), syncStatus(waiting, 'paused', true),
    syncStatus({ ...waiting, state: 'denied' }, 'active', true),
    syncStatus({ ...waiting, connectionPaused: true }, 'active', true),
  ]) {
    assert.ok(!blocked.canRetry && !blocked.canFlush && !blocked.canResume && !blocked.canExclude);
  }
  const offline = syncStatus(waiting, 'active', false);
  assert.ok(!offline.canRetry && !offline.canFlush && offline.canExclude);
  const conflict = syncStatus({ ...waiting, state: 'conflict' }, 'active', true);
  assert.ok(conflict.conflict && !conflict.canRetry && !conflict.canFlush);
  const paused = syncStatus({ ...waiting, paused: true, state: 'paused' }, 'active', true);
  assert.ok(paused.canResume && !paused.canRetry && !paused.canFlush && !paused.canExclude);
});

test('只为当前安全别名和来源显示命令，暂存必须明确选中', () => {
  const expected = 'app.research sync bind alias-a --stream stream-a --consent';
  assert.ok(bindCommand(paired.alias, paired.stream, false).endsWith(expected));
  assert.ok(bindCommand(paired.alias, paired.stream, true).endsWith(expected + ' --recovery'));
  for (const bad of ['bad name', 'stream; other', '--another', 'other\nline', 'a|b', '$(whoami)']) {
    assert.equal(bindCommand(bad, paired.stream, false), '');
    assert.equal(bindCommand(paired.alias, bad, false), '');
  }
  assert.equal(bindCommand(paired.alias, undefined, true), '');
});


test('冲突时按原请求核对新批次，明确解绑清待办和单轮排除的顺序', () => {
  const conflict = { ...binding, state: 'conflict' as const, pending: 2, staged: 1, waitingReceipt: 1, pendingTurns: [4, 5] };
  const state = syncStatus(conflict, 'active', true);
  assert.ok(state.canExclude && !state.canRetry && !state.canFlush);
  const guidance = state.guidance.join('');
  assert.match(guidance, /重试不会自动合并.*原请求号.*回执.*最新批次/);
  assert.match(guidance, /尚未入库.*单轮不记/);
  assert.match(guidance, /原材料另有保留.*解除绑定.*最新批次重新绑定.*清除本会话待办/);
  const noTurn = syncStatus({ ...conflict, pendingTurns: [], pending: 0, staged: 0, waitingReceipt: 0 }, 'active', true);
  assert.doesNotMatch(noTurn.guidance.join(''), /单轮不记/);
  assert.deepEqual(syncStatus(binding, 'active', true).guidance, []);
  assert.deepEqual(syncStatus(conflict, 'expired', true).guidance, []);
  assert.deepEqual(syncStatus(conflict, 'paused', true).guidance, []);
});
