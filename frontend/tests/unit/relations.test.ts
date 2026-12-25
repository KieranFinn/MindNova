import assert from 'node:assert/strict';
import test from 'node:test';
import { findQuote } from '../../src/features/conversation/locate.ts';
import { isInView, uncovered } from '../../src/features/graph/viewport.ts';
import { excerpt } from '../../src/features/relations/excerpt.ts';
import { flatten } from '../../src/shared/text.ts';

const shown = (pieces: ReturnType<typeof excerpt>) => pieces.map((piece) => (piece.hit ? `[${piece.text}]` : piece.text)).join('');

test('共有的词标出来，全角、大小写不同也认得', () => {
  assert.equal(shown(excerpt('😀 ＡＤＡＭ 能压住震荡，震荡变小', ['adam', '震荡'])), '😀 [ＡＤＡＭ] 能压住[震荡]，[震荡]变小');
  assert.equal(shown(excerpt('没有这个词', ['震荡'])), '没有这个词');
});

test('太长的话只留共有的词附近，表情不会切成两半', () => {
  const pieces = excerpt(`${'😀'.repeat(200)}震荡${'乙'.repeat(200)}`, ['震荡']);
  assert.equal(shown(pieces), `…${'😀'.repeat(20)}[震荡]${'乙'.repeat(68)}…`);
  assert.equal(shown(excerpt('甲'.repeat(120), [])), `${'甲'.repeat(90)}…`);
  assert.equal(shown(excerpt(`${'甲'.repeat(118)}震荡`, ['震荡'])), `…${'甲'.repeat(88)}[震荡]`);
});

test('原文里的加粗和列表符号排版后不见了，照样找得到那一句', () => {
  const page = '第一段。\n步长太大会反复越过最低点，损失震荡。\n第三段';
  const found = findQuote(page, '**步长太大**会反复越过`最低点`，损失震荡。');
  assert.equal(page.slice(...found!), '步长太大会反复越过最低点，损失震荡');
  assert.equal(findQuote(page, '没说过的话'), null);
  assert.equal(findQuote(page, '。。'), null);
});

test('每个字都指得回原文的位置', () => {
  assert.deepEqual(flatten('😀Ａb'), { flat: '😀ab', at: [0, 0, 2, 3, 4] });
});

test('被清单盖住的节点算看不见', () => {
  const size = { width: 400, height: 600 };
  const low = { x: 0, y: 300 };
  const viewport = { x: 0, y: 0, zoom: 1 };
  assert.equal(isInView(low, viewport, uncovered(size, null)), true);
  assert.equal(isInView(low, viewport, uncovered(size, 'bottom')), false);
  assert.equal(uncovered({ width: 1400, height: 800 }, 'right').width, 1000);
});
