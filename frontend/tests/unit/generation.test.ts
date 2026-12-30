import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { FigureRecord, FigureState } from '../../src/features/interactive/state.ts';
import type { CaseRecord } from '../../src/features/practice/cases.ts';
import type { Entry } from '../../src/features/practice/model.ts';
import { saveRevision } from '../../src/shared/api/core.ts';
import { editFigure, illustrateAnswer, teachFigure } from '../../src/shared/api/figures.ts';
import { generatePractice, savePosition, savePractice } from '../../src/shared/api/practice.ts';

const source = { regionId: 'r', messageId: 'm', revision: 'msg-3', modelVersion: 2 };
const figure = { nodeId: 'n', id: 'f', revision: 7, version: 3 } as FigureRecord;
const attempt = { nodeId: 'n', id: 'p', revision: 7 } as Entry;
const row = { id: 'c', practiceId: 'p', revision: 7 } as CaseRecord;
const next = () => new Promise<void>(resolve => setImmediate(resolve));

function intercept(t: TestContext, reply: (path: string, init: RequestInit) => Promise<Response>) {
  const calls: { path:string; method?:string; body?:BodyInit|null; keepalive?:boolean }[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push({ path, method: init.method, body: init.body, keepalive: init.keepalive });
    return reply(path, init);
  });
  return calls;
}

for (const [phase, state] of [['drawn', 'running'], ['drawn', 'committed'], ['paths', 'running']] as const) {
  test(phase + '（回执 ' + state + '）只查看本次进度，丢了进度回执或收到无关阶段不重发，进入下阶段即停查', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answer = Promise.withResolvers<Response>();
    const phases: string[] = [];
    let reads = 0;
    const calls = intercept(t, async (_, init) => {
      if (init.method === 'POST') return answer.promise;
      if (++reads === 1) throw new Error('disconnected');
      return Response.json(reads === 2 ? { state: 'running', phase: 'other' } : { state, phase });
    });
    const { signal } = new AbortController();
    const note = () => phases.push(phase);
    const work = phase === 'paths' ? generatePractice('n', source, signal, note)
      : illustrateAnswer('n', source, signal, note);
    for (const ms of [1200, 600, 600, 5000]) {
      t.mock.timers.tick(ms);
      await next();
    }
    answer.resolve(Response.json({ id: 'result' }));
    assert.equal((await work).id, 'result');
    const id = JSON.parse(String(calls[0].body)).requestId;
    assert.ok(id);
    assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'GET', 'GET']);
    assert.ok(calls.slice(1).every(c => c.path === '/api/v1/operations/' + id));
    assert.deepEqual(phases, [phase]);
  });
}

test('补写、重建、出题和关联各发一次，没有阶段可看就不查进度', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = intercept(t, async () => Response.json({ ...figure, version: 4 }));
  for (const part of ['story', 'rebuild', 'probes', 'paths'] as const) {
    await teachFigure(figure, 'r', 2, new AbortController().signal, part);
    t.mock.timers.tick(5000);
    assert.equal(calls.pop()?.path, '/api/v1/nodes/n/figures/f/lesson?part=' + part);
    assert.equal(calls.length, 0);
  }
});

test('停止时只发一次取消，迟到的进度不能替换停止结果', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const progress = Promise.withResolvers<Response>();
  let reported = 0;
  const calls = intercept(t, async (path, init) => {
    if (path.endsWith('/cancel') || controller.signal.aborted) return Response.json({ state: 'cancelled' });
    if (init.method === 'GET') return progress.promise;
    return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
  });
  const work = generatePractice('n', source, controller.signal, () => ++reported);
  t.mock.timers.tick(1200);
  await next();
  controller.abort();
  progress.resolve(Response.json({ state: 'running', phase: 'paths' }));
  await assert.rejects(work, { code: 'operation_cancelled' });
  t.mock.timers.tick(5000);
  assert.equal(reported, 0);
  assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'POST', 'GET']);
  assert.equal(calls[2].path, calls[1].path + '/cancel');
});

test('生成回执丢失但已经提交，只读找回绑定在原消息上的练习', async t => {
  const calls = intercept(t, async (path, init) => {
    if (init.method === 'POST') throw new Error('lost');
    if (path.includes('/operations/')) return Response.json({ state: 'committed', resultId: 'p' });
    return Response.json({ ...attempt, messageId: 'm', sourceRevision: 'msg-3' });
  });
  const work = generatePractice('n', source, new AbortController().signal, () => {});
  assert.equal((await work).id, 'p');
  assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'GET']);
  assert.equal(calls[2].path, '/api/v1/nodes/n/practices/p?regionId=r');
});

test('保存图、题和播放位置时回执丢失，只能原样补交一次，期间继续拖动不污染原操作', async t => {
  const state = { time: 1 } as FigureState;
  const calls = intercept(t, async () => {
    if (calls.length % 2) {
      state.time += 1;
      throw new Error('lost');
    }
    return Response.json({ revision: 8 });
  });
  await editFigure(figure, { action: 'draft', state }, 'same');
  await savePractice(attempt, 'r', { kind: 'hint', requestId: 'other' });
  await savePosition('n', 'r', row, state);
  assert.equal(calls.length, 6);
  for (const index of [0, 2, 4]) {
    assert.deepEqual(calls[index], calls[index + 1]);
    assert.equal(calls[index].method, 'PUT');
    assert.equal(calls[index].keepalive, true);
    assert.equal(JSON.parse(String(calls[index].body)).revision, 7);
  }
  assert.equal(JSON.parse(String(calls[0].body)).state.time, 1);
});

test('冲突、已中止、连续断线不会无限补交', async t => {
  const stop = new AbortController();
  const calls = intercept(t, async path => {
    if (path.endsWith('/conflict')) return Response.json({}, { status: 409 });
    if (path.endsWith('/cancelled')) stop.abort();
    throw new Error('offline');
  });
  await assert.rejects(saveRevision('/conflict', { revision: 7 }), { status: 409 });
  await assert.rejects(saveRevision('/cancelled', { revision: 7 }, stop.signal));
  await assert.rejects(saveRevision('/lost', { revision: 7 }));
  assert.deepEqual(calls.map(c => c.path.split('/').pop()), ['conflict', 'cancelled', 'lost', 'lost']);
});
