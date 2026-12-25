import assert from 'node:assert/strict';
import test from 'node:test';
import { regionColor } from '../../src/shared/color.ts';
import { isCompletionKey, isSubmitKey } from '../../src/shared/keyboard.ts';
import { readSSE, type SSEEvent } from '../../src/shared/sse.ts';
import { hardBreaks, normalizeMath, quote, shortTitle } from '../../src/shared/text.ts';
import { relativeTime } from '../../src/shared/time.ts';

const key = (overrides: object) => ({ key: 'Enter', keyCode: 13, shiftKey: false, isComposing: false, ...overrides });

test('输入法选字时按 Enter 不会把消息发出去', () => {
  assert.equal(isSubmitKey(key({})), true);
  assert.equal(isSubmitKey(key({ shiftKey: true })), false);
  assert.equal(isSubmitKey(key({ isComposing: true })), false, 'Chrome、Firefox');
  assert.equal(isSubmitKey(key({ keyCode: 229 })), false, 'Safari');
});

test('只有单独按 Tab 或 Enter 会补全，输入法选字和快捷键都留给系统', () => {
  for (const name of ['Tab', 'Enter']) {
    assert.equal(isCompletionKey(key({ key: name })), true);
    for (const modifier of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
      assert.equal(isCompletionKey(key({ key: name, [modifier]: true })), false);
    }
    assert.equal(isCompletionKey(key({ key: name, keyCode: 229 })), false);
  }
  assert.equal(isCompletionKey(key({ key: ' ' })), false);
});

async function collect(bytes: Uint8Array, size: number): Promise<SSEEvent[]> {
  const events: SSEEvent[] = [];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  });
  await readSSE(stream, (event) => events.push(event));
  return events;
}

test('推送流不管怎么切包都能还原，包括切开的汉字、表情和回车换行', async () => {
  const text = 'event: delta\r\ndata: {"text":"光合作用🌱"}\r\n\r\ndata: 第一行\ndata: 第二行\n\nevent: done\ndata: {}';
  const expected = [
    { event: 'delta', data: '{"text":"光合作用🌱"}' },
    { event: 'message', data: '第一行\n第二行' },
    { event: 'done', data: '{}' },
  ];
  const bytes = new TextEncoder().encode(text);
  for (let size = 1; size <= bytes.length; size += 1) {
    assert.deepEqual(await collect(bytes, size), expected, `每包 ${size} 字节`);
  }
});

test('推送流里的心跳注释和空帧会被忽略', async () => {
  assert.deepEqual(await collect(new TextEncoder().encode(': ping\n\n\n\ndata: x\n\n'), 5), [{ event: 'message', data: 'x' }]);
});

test('公式写法统一成渲染器认识的，代码里的不动', () => {
  assert.equal(normalizeMath('质能方程 \\(E=mc^2\\) 成立'), '质能方程 $E=mc^2$ 成立');
  assert.equal(normalizeMath('\\[ a+b \\]'), '$$\na+b\n$$');
  assert.equal(normalizeMath('  $$ a+b $$'), '  $$\n  a+b\n  $$');
  assert.equal(normalizeMath('1. 公式\n   \\[\n   x\n   \\]'), '1. 公式\n   $$\n   x\n   $$');
  assert.equal(normalizeMath('用 `\\(x\\)` 表示'), '用 `\\(x\\)` 表示');
  assert.equal(normalizeMath('```\n\\[x\\]\n```'), '```\n\\[x\\]\n```');
  assert.equal(normalizeMath('```\n\\(还没写完'), '```\n\\(还没写完');
  assert.equal(normalizeMath('价格 $5，反斜杠 \\n'), '价格 $5，反斜杠 \\n');
});

test('分支标题按字符截断，引用保留每一行', () => {
  assert.equal(shortTitle('  这是\n一个 标题 '), '这是 一个 标题');
  assert.equal(Array.from(shortTitle('🌱'.repeat(30))).length, 20);
  assert.equal(quote(' 第一行\n第二行 '), '> 第一行\n> 第二行\n\n');
  assert.equal(hardBreaks('一\n二\n\n三'), '一  \n二\n\n三');
});

test('相对时间', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  assert.equal(relativeTime('2026-12-22T11:59:30Z', now), '刚刚');
  assert.equal(relativeTime('2026-12-22T11:15:00Z', now), '45 分钟前');
  assert.equal(relativeTime('2026-12-22T03:00:00Z', now), '9 小时前');
  assert.equal(relativeTime('2026-12-19T03:00:00Z', now), '3 天前');
  assert.match(relativeTime('2026-05-02T03:00:00Z', now), /^2026-05-0\d$/);
  assert.equal(relativeTime(null, now), '');
  assert.equal(relativeTime('不是时间', now), '');
});

test('区域颜色稳定，且不接受奇怪的旧值', () => {
  assert.equal(regionColor({ id: 'a', color: '#d4a574' }), '#d4a574');
  assert.match(regionColor({ id: 'a', color: 'blue; background: url(x)' }), /^var\(--region-[1-6]\)$/);
  assert.equal(regionColor({ id: 'abc', color: null }), regionColor({ id: 'abc', color: null }));
  const used = new Set(Array.from({ length: 60 }, (_, index) => regionColor({ id: `region-${index}`, color: null })));
  assert.equal(used.size, 6);
});
