import assert from 'node:assert/strict';
import test from 'node:test';
import { motion, studyEvents, example, path } from '../graphics.ts';
import { FigureSession, sameSpec } from '../../src/features/interactive/session.ts';
import { startingState, type FigureRecord } from '../../src/features/interactive/state.ts';
import type { FigureChange } from '../../src/shared/api/figures.ts';

const study = studyEvents();
function initial(changes: Partial<FigureRecord> = {}): FigureRecord {
  return { id: 'chart', nodeId: 'here', revision: 1, version: 1, anchors: [], spec: motion, state: {}, ...changes };
}
function change(rate: number) { return startingState(motion, { params: { rate } }); }
function deferred() {
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  return { finish, waiting };
}
function ack(row: FigureRecord, action: FigureChange) {
  return { ...structuredClone(row), revision: row.revision + 1, version: row.version + Number(action.action !== 'draft'),
    state: action.action === 'restore' ? change(.2) : action.state };
}

test('未入库操作不能写库或替换身份，已入库的版本单独核对草稿和场景引用', async () => {
  const actions: string[] = [];
  const draft = initial({ id: '', revision: 0, version: 0 });
  const session = new FigureSession(draft, async (r, a) => { actions.push(a.action); return ack(r, a); });
  const value = change(.4);
  session.change(value);
  session.settle();
  await assert.rejects(session.save(), /没有保存/);
  await assert.rejects(session.flush(), /没有保存/);
  assert.equal(actions.length, 0);
  for (const other of [initial(), initial({ revision:2 }), initial({version:3}), initial({nodeId:'elsewhere'}),
    initial({spec:path}), initial({state:change(.8)})]) session.receive(other);
  assert.equal(session.get().record, draft);
  assert.equal(session.get().state, value);
  const saved = new FigureSession(initial(), async (r,a)=>{ actions.push(a.action); return ack(r,a); });
  let events = 0;
  study.addEventListener('mindnova:study', ()=>events++, {once:true});
  saved.change(value);
  saved.settle();
  await saved.flush();
  assert.equal(saved.get().record.spec, motion);
  assert.equal(saved.get().state, value);
  assert.equal(saved.get().dirty, false);
  assert.equal(events, 1);
  assert.deepEqual(actions, ['draft']);
});

test('参数键顺序不影响场景，增减字段和数组重排必须重新核对', () => {
  assert.ok(sameSpec({ ...motion, vars: { velocity:1, speed:2 } }, { ...motion, vars: { speed:2, velocity:1 } }));
  assert.ok(!sameSpec({ ...motion, vars: { speed:2 } }, motion));
  assert.ok(!sameSpec({ kind: 'chart', values: [2, 5] }, { kind: 'chart', values: [5, 2] }));
});

test('升级讲解先保存再核对原图和修订，异常回执保留旧图，审核期间不可覆盖', async () => {
  const history: string[] = [];
  const session = new FigureSession(initial({spec:path}),async (r,a)=>{ history.push(a.action); return ack(r,a); });
  const tuned = startingState(path,{params:{spacing:1.2}});
  session.change(tuned);
  for (const wrong of [{id:'else'}, {nodeId:'else'}, {revision:2}, {version:1}, {spec:path},
    {spec:{...example,walk:{...example.walk!,steps:[]}}}]) {
    await assert.rejects(session.teach(async saved=>{
      assert.equal(saved.revision,2);
      assert.equal(saved.state,tuned);
      session.change(startingState(path));
      assert.equal(session.get().teaching,true);
      return {...saved, revision:3, version:2, spec:example, ...wrong};
    }),/原图/);
    assert.equal(session.get().state,tuned);
    assert.equal(session.get().teaching,false);
  }
  await session.teach(async saved=>({...saved,version:2,revision:3,spec:example}));
  assert.deepEqual(history,['draft']);
  assert.equal(session.get().record.spec,example);
  assert.equal(session.get().state.params.spacing,1.2);
});

test('保存时继续调参，回执不能覆盖后来的操作，串行写入使用新修订号', async () => {
  const { finish, waiting } = deferred();
  const writes: [number, string, number][] = [];
  const session = new FigureSession(initial(), async (row, a) => {
    writes.push([row.revision, a.action, a.action === 'restore' ? 0 : a.state.params.rate]);
    await waiting;
    return ack(row, a);
  });
  const old = change(.4), latest = change(.9);
  session.change(old);
  const save = session.save();
  session.change(latest);
  const commit = session.flush();
  assert.equal(session.get().writing, true);
  assert.deepEqual(writes, [[1, 'save', .4]]);
  finish();
  await save;
  const saved = await commit;
  assert.deepEqual(writes, [[1, 'save', .4], [2, 'draft', .9]]);
  assert.equal(saved.version, 2);
  assert.equal(saved.revision, 3);
  assert.equal(session.get().state, latest);
  assert.ok(!session.get().dirty);
});

test('恢复前保存未归档调整，恢复后才显示旧版本的参数', async () => {
  const writes: string[] = [];
  const session = new FigureSession(initial(), async (r, a) => { writes.push(a.action); return ack(r, a); });
  session.change(change(.8));
  await session.restore(1);
  assert.deepEqual(writes, ['draft', 'restore']);
  assert.equal(session.get().state.params.rate, .2);
  assert.equal(session.get().dirty, false);
});

test('读取不同节点、旧修订和相同回执不能倒退，发生并发时保留本地草稿', async () => {
  const initialRecord = initial({ revision: 5 });
  const session = new FigureSession(initialRecord, async (r, a) => ack(r, a));
  session.receive(initial({ revision: 6, nodeId: 'other' }));
  session.receive(initial({ revision: 6, id: 'other' }));
  session.receive(initial({ revision: 4 }));
  session.receive(initial({ revision: 5 }));
  assert.equal(session.get().record, initialRecord);
  session.change(change(2));
  session.receive(initial({ revision: 6 }));
  assert.ok(session.get().conflict);
  await assert.rejects(session.flush(), /已有更新/);
  assert.equal(session.get().state.params.rate, 2);
  session.receive(initial({ revision: 6 }), true);
  assert.ok(!session.get().conflict);
  assert.equal(session.get().dirty, false);
  assert.equal(session.get().record.revision, 6);
});

test('在途收到自身更新不误报冲突，更高远端修订和跳号回执必须核对', async () => {
  for (const [seen, reply, conflict] of [[2, 2, false], [3, 2, true], [1, 3, true]] as const) {
    const { finish, waiting } = deferred();
    const session = new FigureSession(initial(), async (r, a) => { await waiting; return { ...ack(r, a), revision: reply }; });
    session.change(change(.6));
    const saved = session.save();
    session.receive(initial({ revision: seen }));
    finish();
    if (conflict) await assert.rejects(saved, /已有更新/);
    else await saved;
    assert.equal(!!session.get().conflict, conflict);
    assert.equal(session.get().state.params.rate, .6);
    assert.equal(session.get().writing, false);
  }
});

test('回执身份错误或引擎忙时保留原值，重试能继续，冲突只能先读取', async () => {
  for (const cause of ['node', 'id', 'old', 'busy', 'changed']) {
    let visits = 0;
    const session = new FigureSession(initial(), async (r, a) => {
      visits++;
      const next = ack(r, a);
      if (visits > 1) return next;
      if (cause === 'node') return { ...next, nodeId: 'different' };
      if (cause === 'id') return { ...next, id: 'different' };
      if (cause === 'old') return r;
      throw Object.assign(new Error('测试中断'), { status: 409, code: 'figure_' + cause });
    });
    session.change(change(1.45));
    await assert.rejects(session.flush());
    assert.equal(session.get().state.params.rate, 1.45);
    assert.ok(session.get().dirty && !session.get().writing);
    if (cause === 'changed') {
      await assert.rejects(session.flush(), /已有更新/);
      assert.equal(visits, 1);
    } else {
      await session.flush();
      assert.ok(!session.get().dirty && !session.get().error);
      assert.equal(visits, 2);
    }
  }
});
