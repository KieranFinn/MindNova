import assert from 'node:assert/strict';
import test from 'node:test';
import { lifted, newBranch, newNode, undoLift } from '../../src/app/drawn.ts';
import { RELOAD_WINDOW_MS, isCreating, readAfterReload, ready, rememberSaving, settled, track, trackConfirmation } from '../../src/shared/pending.ts';

function later() {
  let done!: () => void;
  let fail!: (error: Error) => void;
  const work = new Promise<void>((resolve, reject) => { done = resolve; fail = reject; });
  return { work, done, fail };
}

test('提到正在建的东西，请求就等它建好；没提到的不耽误', async () => {
  const branch = later();
  void track(branch.work, ['区域1'], ['分支1']);
  assert.equal(isCreating('分支1'), true);
  assert.equal(isCreating('区域1'), false, '只是牵涉到，本来就有');
  assert.equal(ready('/nodes/别的/messages'), undefined);
  const order: string[] = [];
  const asking = ready('/nodes/分支1/messages')!.then(() => order.push('提问'));
  const reading = ready('/regions/区域1/nodes')!.then(() => order.push('读图'));
  await new Promise((resolve) => setTimeout(resolve, 5));
  order.push('建好');
  branch.done();
  await Promise.all([asking, reading]);
  assert.deepEqual(order, ['建好', '提问', '读图']);
  assert.equal(isCreating('分支1'), false);
  assert.equal(ready('/nodes/分支1/messages'), undefined);
});

test('新建回滚时拦住发给临时编号的请求，父区域、其他节点和正文提及该编号不受影响', async () => {
  const branch = later();
  const work = track(branch.work, ['区域2'], ['分支2']);
  const waiting = ready('/nodes/分支2/messages?stream=v2')!;
  const estimate = ready('/nodes/分支2/context/estimate')!;
  const reads = [ready('/regions/区域2/nodes'), ready('/nodes/分支21/messages'), ready('/nodes/前一个/messages "分支2"')];
  branch.fail(new Error('没建成'));
  await Promise.all([assert.rejects(waiting, /没有发出/), assert.rejects(estimate, /没有发出/), ...reads]);
  await assert.rejects(work, /没建成/);
  assert.equal(isCreating('分支2'), false);
});

test('全部存完才读列表，等的途中新加的也算', async () => {
  const [first, second] = [later(), later()];
  void track(first.work, ['甲']);
  let read = false;
  const reading = settled().then(() => { read = true; });
  void track(second.work, ['乙']);
  first.done();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(read, false);
  second.done();
  await reading;
  assert.equal(read, true);
});

test('刷新只复查刚在创建的编号，清单到达或用户已改选后就停止', async () => {
  const fresh = later();
  void track(fresh.work, ['已有的区域'], ['新分支']);
  rememberSaving('已有的区域', '新分支');
  fresh.done();
  await settled();
  const recent = [{ id: '新分支' }];
  let reads = 0;
  const read = async () => ++reads === 2 ? recent : [];
  assert.deepEqual(await readAfterReload(read, '新分支', () => true), recent);
  assert.equal(reads, 2);
  for (const id of ['已有的区域', '新分支的后代', null]) {
    reads = 0;
    assert.deepEqual(await readAfterReload(read, id, () => true), []);
    assert.equal(reads, 1);
  }
  reads = 0;
  let checks = 0;
  assert.deepEqual(await readAfterReload(read, '新分支', () => ++checks === 1), []);
  assert.equal(reads, 1, '等复查时切到了别处，不再读');
  rememberSaving('已有的区域', '新分支');
  reads = 0;
  assert.deepEqual(await readAfterReload(read, '新分支', () => true), []);
  assert.equal(reads, 1, '已无未完成的创建，不重复读取');
});

test('刷新复查共用时限，扣除清单读取时间，最后一次响应迟到就取消', async (t) => {
  const fresh = later();
  void track(fresh.work, [], ['新区域', '新起点']);
  rememberSaving('新区域', '新起点');
  fresh.done();
  await settled();
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const prior = [{ id: '已有的区域' }];
  let reads = 0;
  let aborted = false;
  const read = async (signal?: AbortSignal) => {
    reads++;
    if (!signal) {
      assert.ok(RELOAD_WINDOW_MS <= 4000);
      now = RELOAD_WINDOW_MS - 30;
      return prior;
    }
    return new Promise<typeof prior>((_, reject) => {
      signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); });
    });
  };
  assert.equal(await readAfterReload(read, '新区域', () => true), prior);
  assert.equal(aborted, true);
  assert.equal(reads, 2);
  now = RELOAD_WINDOW_MS + 100;
  assert.deepEqual(await readAfterReload(async () => { reads++; return []; }, '新起点', () => true), []);
  assert.equal(reads, 3, '区域和起点的复查不各领一份时限');
  rememberSaving();
});

test('先画出来的抽象和后台将要建的一样：起点归到上层，层数加一，建议的方向是虚的', () => {
  const root = newNode('r', '区', '梯度下降');
  const child = newBranch('c', root, '答1', '  学习率 ');
  assert.deepEqual([child.title, child.depth, child.sources], ['学习率', 1, [{ sourceId: 'r', kind: 'branch', through: '答1' }]]);
  const after = lifted({ r: root, c: child }, '区', {
    draftId: 'd', nodeIds: ['t', 's1'], parent: '优化方法', reason: '都求极值', siblings: ['牛顿法'],
  });
  const lift = [{ sourceId: 't', kind: 'lift', through: null }];
  assert.deepEqual([after.t.parentId, after.t.depth, after.t.abstractionReason], [null, 0, '都求极值']);
  assert.deepEqual([after.r.parentId, after.r.depth, after.r.sources], ['t', 1, lift]);
  assert.deepEqual([after.c.parentId, after.c.depth, after.c.sources], ['r', 2, child.sources]);
  assert.deepEqual([after.s1.title, after.s1.virtual, after.s1.sources], ['牛顿法', true, lift]);
});

test('确认关联后立即刷新只核对同一区域的虚实状态，不重发写入，不拖慢其他区域和已删除的候选', async () => {
  const write = later();
  void trackConfirmation(write.work, '区域', '候选');
  assert.equal(isCreating('候选'), false);
  rememberSaving('区域', '另一个节点');
  write.done();
  await settled();
  const old = [{ id: '候选', virtual: true }];
  const updated = [{ id: '候选', virtual: false }];
  let times = 0;
  const list = async () => (++times <= 2 ? old : updated);
  assert.equal(await readAfterReload(list, '另一个节点', () => true, '别区'), old);
  assert.equal(times, 1);
  assert.equal(await readAfterReload(list, '另一个节点', () => true, '区域'), updated);
  assert.equal(times, 3);
  const removed = async () => { times += 1; return []; };
  assert.deepEqual(await readAfterReload(removed, '候选', () => true, '区域'), []);
  assert.equal(times, 4);
  rememberSaving();
});

test('撤销未保存的抽象只移除本次虚影，保留同时发生的改名、新起点与删除', () => {
  const root = newNode('root', '区', '问题');
  const child = newBranch('child', root, '答一', '追问');
  const before = { root, child, gone: newBranch('gone', root, '答二', '后来删除') };
  const nodeIds = ['p', 'candidate'];
  const shown = lifted(before, '区', {
    draftId: 'd', nodeIds, parent: '父主题', reason: '同类', siblings: ['候选'], siblingQuestions: ['换个角度？'],
  });
  assert.equal(shown.candidate.suggestedQuestion, '换个角度？');
  shown.extra = newNode('extra', '区', '新起点');
  shown.root.title = '改过的';
  shown.child.placement = 'independent';
  delete shown.gone;
  assert.deepEqual(undoLift(shown, before, nodeIds), {
    root: { ...root, title: '改过的' }, child: { ...child, placement: 'independent' }, extra: shown.extra,
  });
  assert.equal(undoLift(before, before, nodeIds), before);
});

test('等待同一节点保存时可以取消本次读取，原写入与其他读取不受影响', async () => {
  const work = later();
  const save = track(work.work, ['待确认']);
  const cancelled = new AbortController();
  const other = new AbortController();
  let allowed = false;
  const kept = ready('/nodes/待确认', other.signal)!.then(() => { allowed = true; });
  const stopped = ready('/nodes/待确认', cancelled.signal)!;
  cancelled.abort();
  try {
    const result = await Promise.race([
      stopped.then(() => 'sent', error => error.name),
      new Promise(resolve => setTimeout(() => resolve('timeout'), 65)),
    ]);
    assert.equal(result, 'AbortError');
    assert.equal(allowed, false);
    await assert.rejects(ready('/nodes/待确认', cancelled.signal)!, { name: 'AbortError' });
  } finally {
    work.done();
    await Promise.all([save, kept]);
  }
  other.abort();
  assert.equal(allowed, true);
});
