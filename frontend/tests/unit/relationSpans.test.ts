import assert from 'node:assert/strict';
import test from 'node:test';
import { findQuote } from '../../src/features/conversation/locate.ts';
import { choices } from '../../src/features/relations/spans.ts';

test('首个片段之外的原话可以精确选择，单段不超过四百个码点，不会拆开代理对', () => {
  const content = '🌱'.repeat(401) + '原话。\n原话。最后一行';
  const options = choices({ content, revision: 'v' });
  for (const { text, span } of options) {
    assert.equal(text, Array.from(content).slice(span.start, span.end).join(''));
    assert.equal(span.revision, 'v');
    assert.ok(text.trim() && span.end - span.start <= 400);
    assert.ok(!text.includes('\uFFFD'));
  }
  assert.ok(options.some(option => option.text === '原话。' && option.span.start === 405));
  assert.deepEqual(choices({ content: '  简单  ', revision: 'v' }), [
    { text: '简单', span: { start: 2, end: 4, revision: 'v' } },
  ]);
});

test('打开既有手选片段时，优先保留同一版本上选过的范围', () => {
  const current = { content: '完整句子。', revision: 'a' };
  const previous = { start: 1, end: 3, revision: 'a' };
  assert.equal(choices(current, previous)[0].text, '整句');
  assert.equal(choices(current, { ...previous, revision: 'b' })[0].text, '完整句子。');
});

test('重复的原文跳到被选中的那一处，渲染后丢了对应句子就放弃定位', () => {
  const original = '🌱 **同一句**。另一条。\n同一句。';
  const shown = '🌱 同一句。另一条。同一句。';
  const start = Array.from(original.slice(0, original.lastIndexOf('同一句'))).length;
  const scope = { original, start, end: start + 3 };
  assert.equal(findQuote(shown, '同一句', scope)?.[0], shown.lastIndexOf('同一句'));
  assert.equal(findQuote('🌱 同一句。另一条。', '同一句', scope), null);
  assert.equal(findQuote(shown, '同一句', { ...scope, start: 1000 }), null);
  const mixed = '前文𠀀';
  assert.equal(mixed.slice(...findQuote(mixed, '𠀀')!), '𠀀');
});
