import assert from 'node:assert/strict';
import test from 'node:test';
import { channelFetch } from '../../src/shared/transport.ts';

function fakeShell() {
  const sent: Array<Record<string, unknown>> = [];
  let deliver: (text: string) => void = () => undefined;
  const fetcher = channelFetch({ post: (text) => sent.push(JSON.parse(text)), listen: (onText) => { deliver = onText; } });
  return { sent, fetcher, reply: (message: object) => deliver(JSON.stringify(message)) };
}

test('经由外壳的请求：状态、内容、逐段到达都和 fetch 一样', async () => {
  const { sent, fetcher, reply } = fakeShell();
  const first = fetcher('/api/v1/a', { method: 'POST', body: '{}' });
  const second = fetcher('/api/v1/b');
  assert.deepEqual(sent.map((item) => [item.id, item.method, item.path, item.body]), [[1, 'POST', '/api/v1/a', '{}'], [2, 'GET', '/api/v1/b', null]]);
  reply({ id: 2, status: 404, headers: { 'content-type': 'application/json' } });
  reply({ id: 1, status: 200, headers: {} });
  reply({ id: 2, text: '{"detail":"没有"}' });
  const reader = (await first).body!.getReader();
  reply({ id: 1, text: '第一段' });
  assert.equal(new TextDecoder().decode((await reader.read()).value), '第一段');
  reply({ id: 1, text: '第二段' });
  reply({ id: 1, end: true });
  assert.equal(new TextDecoder().decode((await reader.read()).value), '第二段');
  assert.equal((await reader.read()).done, true);
  reply({ id: 2, end: true });
  assert.deepEqual([(await second).status, await (await second).json()], [404, { detail: '没有' }]);
});

test('中途停止会通知引擎，之后迟到的内容不再理会', async () => {
  const { sent, fetcher, reply } = fakeShell();
  const stop = new AbortController();
  const pending = fetcher('/a', { signal: stop.signal });
  reply({ id: 1, status: 200, headers: {} });
  const reader = (await pending).body!.getReader();
  stop.abort();
  await assert.rejects(reader.read(), { name: 'AbortError' });
  assert.deepEqual(sent[1], { id: 1, cancel: true });
  reply({ id: 1, text: '迟到' });
  reply({ id: 1, end: true });
});

test('引擎出错时请求失败，不会一直等', async () => {
  const { fetcher, reply } = fakeShell();
  const pending = fetcher('/a');
  reply({ id: 1, error: '程序内部出错' });
  await assert.rejects(pending, /程序内部出错/);
});
