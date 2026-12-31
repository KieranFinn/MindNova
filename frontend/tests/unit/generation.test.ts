import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Entry } from '../../src/features/practice/model.ts';
import { saveRevision } from '../../src/shared/api/core.ts';
import { drawWebDiagram } from '../../src/shared/api/figures.ts';
import { generatePractice, savePractice } from '../../src/shared/api/practice.ts';

const source = { regionId: 'r', messageId: 'm', revision: 'msg-3', modelVersion: 2 };
const attempt = { nodeId: 'n', id: 'p', revision: 7 } as Entry;

function intercept(t: TestContext, reply: (path: string, init: RequestInit) => Promise<Response>) {
  const calls: { path:string; method?:string; body?:BodyInit|null; keepalive?:boolean }[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    calls.push({ path, method: init.method, body: init.body, keepalive: init.keepalive });
    return reply(path, init);
  });
  return calls;
}

test('图解和出题各发一次，仅使用 Studio 入口',async t=>{
  const calls=intercept(t,async()=>Response.json({id:'result'}));
  await drawWebDiagram('n',source,new AbortController().signal);
  await generatePractice('n',source,new AbortController().signal);
  assert.deepEqual(calls.map(c=>c.path),['/api/v1/nodes/n/illustrations/studio','/api/v1/nodes/n/practices']);
});

test('生成回执丢失但已经提交，只读找回绑定在原消息上的练习', async t => {
  const calls = intercept(t, async (path, init) => {
    if (init.method === 'POST') throw new Error('lost');
    if (path.includes('/operations/')) return Response.json({ state: 'committed', resultId: 'p' });
    return Response.json({ ...attempt, messageId: 'm', sourceRevision: 'msg-3' });
  });
  const work = generatePractice('n', source, new AbortController().signal);
  assert.equal((await work).id, 'p');
  assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'GET']);
  assert.equal(calls[2].path, '/api/v1/nodes/n/practices/p?regionId=r');
});

test('保存作答回执丢失只原样补交一次',async t=>{
  const calls = intercept(t, async () => {
    if (calls.length % 2) {
      throw new Error('lost');
    }
    return Response.json({ revision: 8 });
  });
  await savePractice(attempt, 'r', { kind: 'hint', requestId: 'other' });
  assert.equal(calls.length, 2);
  for (const index of [0]) {
    assert.deepEqual(calls[index], calls[index + 1]);
    assert.equal(calls[index].method, 'PUT');
    assert.equal(calls[index].keepalive, true);
    assert.equal(JSON.parse(String(calls[index].body)).revision, 7);
  }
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
